-- Chỉ thay nguồn dự kiến của nhà chưa chốt. Vẫn đối chiếu toàn bộ số tiền
-- đã thu cho hóa đơn, tránh đưa khoản bỏ cọc trở lại phần chưa thu.
DO $migration$
DECLARE
  definition text := pg_get_functiondef('app_private.forecast_house_report_v1(uuid,uuid,date,boolean)'::regprocedure);
  patch record;
BEGIN
  FOR patch IN SELECT * FROM (VALUES
    ($a$v.name AS voucher_name FROM app_private.landlord_kqkd_lines_v2$a$,
     $b$v.name AS voucher_name,
    (l.side='INCOME' AND (coalesce(v.system_source,'') IN ('termination.forfeit_revenue','reservation.forfeit_revenue')
      OR EXISTS (SELECT FROM public.income_expense_types t
        WHERE t.organization_id=p_org AND t.id=l.type_id
          AND lower(btrim(t.name)) IN ('doanh thu bỏ cọc','doanh thu bỏ cọc giữ chỗ')))) AS forfeit_income
    FROM app_private.landlord_kqkd_lines_v2$b$),
    ($a$SELECT * FROM fee_history WHERE month=p_month$a$,
     $b$SELECT * FROM fee_history WHERE month=p_month AND NOT forfeit_income$b$),
    ($a$FROM lines l WHERE l.invoice_id=i.id AND l.side='INCOME'$a$,
     $b$FROM fee_history l WHERE l.month=p_month AND l.invoice_id=i.id AND l.side='INCOME'$b$)
  ) AS patches(anchor, updated)
  LOOP
    IF strpos(definition,patch.updated)>0 THEN CONTINUE; END IF;
    IF length(definition)-length(replace(definition,patch.anchor,'')) <> length(patch.anchor) THEN
      RAISE EXCEPTION 'Cần đối chiếu nguồn doanh thu dự kiến';
    END IF;
    definition := replace(definition,patch.anchor,patch.updated);
  END LOOP;
  EXECUTE definition;
END $migration$;

-- Nhận diện tòa theo quy tắc của tháng đã chọn, kể cả khi số tiền góp bằng 0.
DO $migration$
DECLARE
  definition text := pg_get_functiondef('public.shareholder_month_forecast_v1(uuid,date,uuid)'::regprocedure);
  anchor constant text := $a$'locked',s.snapshot IS NOT NULL,$a$;
  updated constant text := anchor || $b$'contributes_to_pool',s.first_shareholder IS NOT NULL,$b$;
BEGIN
  IF strpos(definition,updated)>0 THEN RETURN; END IF;
  IF length(definition)-length(replace(definition,anchor,'')) <> length(anchor) THEN
    RAISE EXCEPTION 'Cần đối chiếu quy tắc góp quỹ theo tòa';
  END IF;
  EXECUTE replace(definition,anchor,updated);
END $migration$;
