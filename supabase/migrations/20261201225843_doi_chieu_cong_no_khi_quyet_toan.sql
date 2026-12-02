-- Chốt cùng một tập hoá đơn cho số nợ hiển thị, tiền hoàn và bút toán cấn trừ.
DO $patch$
DECLARE
  fn regprocedure := 'public.terminate_contract_move_out_impl(uuid,date,numeric,numeric,numeric,numeric,text,jsonb,text,uuid,jsonb)'::regprocedure;
  body text := replace(pg_get_functiondef(fn), chr(13), '');
  original text;
  revised text;
BEGIN
  IF md5(body) = 'efe738b069153b409c101cc41d42694d' THEN RETURN; END IF;
  IF md5(body) <> '11af8545b0a165ab154865b864cc776d' THEN
    RAISE EXCEPTION 'Phiên bản hàm quyết toán khác bản đã đối chiếu' USING ERRCODE = '55000';
  END IF;
  FOR original, revised IN SELECT * FROM (VALUES
    ('  v_debt      numeric(15,2) := COALESCE(p_outstanding_debt, 0);',
     '  v_debt      numeric(15,2);
  v_collectible_ids uuid[];'),
    ('  v_charges     := v_debt + v_penalty + v_extra;', $sql$  -- Khoá cả hoá đơn nháp vì duyệt hoá đơn có thể chạy đồng thời với trả phòng.
  BEGIN
    SELECT COALESCE(array_agg(i.id) FILTER (WHERE i.collectible AND i.due > 0), '{}'::uuid[]),
           COALESCE(sum(i.due) FILTER (WHERE i.collectible AND i.due > 0), 0)
      INTO v_collectible_ids, v_debt
      FROM (
        SELECT inv.id, inv.status IN ('APPROVED','PARTIAL_PAID','OVERDUE') AS collectible,
               COALESCE(inv.total_amount,0) - COALESCE(inv.paid_amount,0) AS due
          FROM public.invoices inv
         WHERE inv.contract_id = p_contract_id AND inv.deleted_at IS NULL
         ORDER BY inv.id FOR UPDATE OF inv NOWAIT
      ) i;
  EXCEPTION WHEN lock_not_available THEN
    RAISE EXCEPTION 'Hoá đơn đang được cập nhật. Vui lòng kiểm tra lại công nợ.' USING ERRCODE = 'PT409';
  END;
  IF v_debt IS DISTINCT FROM COALESCE(p_outstanding_debt,0) THEN
    RAISE EXCEPTION 'Công nợ đã thay đổi. Vui lòng kiểm tra lại khoản hoàn trước khi quyết toán.' USING ERRCODE = 'PT409';
  END IF;
  v_charges     := v_debt + v_penalty + v_extra;$sql$),
    ($sql$    SELECT id, (total_amount - paid_amount) AS remaining FROM invoices
     WHERE contract_id = p_contract_id AND deleted_at IS NULL AND status <> 'CANCELLED'
       AND (total_amount - paid_amount) > 0
     ORDER BY billing_month, created_at$sql$,
     $sql$    SELECT id, COALESCE(total_amount,0) - COALESCE(paid_amount,0) AS remaining FROM public.invoices
     WHERE (id = ANY(v_collectible_ids) OR id = v_settle_inv)
       AND COALESCE(total_amount,0) - COALESCE(paid_amount,0) > 0
     ORDER BY billing_month, created_at, id$sql$)
  ) edits
  LOOP
    IF array_length(string_to_array(body,original),1) <> 2 THEN
      RAISE EXCEPTION 'Sai điểm nối quyết toán: %', left(original,50) USING ERRCODE = '55000';
    END IF;
    body := replace(body,original,revised);
  END LOOP;
  EXECUTE body;
  IF md5(pg_get_functiondef(fn)) <> 'efe738b069153b409c101cc41d42694d' THEN
    RAISE EXCEPTION 'Thân hàm quyết toán sau cập nhật sai digest' USING ERRCODE = '55000';
  END IF;
END
$patch$;
