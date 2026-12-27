-- Vá sau ghép 2.3a–c, 2.5e trên thân sau N4 và C7. Giữ nguyên chữ ký, quyền và search_path.
-- Chỉ đổi xem trước, cách đọc giá tháng và lời nhắc nhập điện. Không sửa dữ liệu cũ.
BEGIN;
DO $va_than_ham$
DECLARE
  r record; f regprocedure; body_hash text; ddl text; i integer; anchor text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.preview_room_transfer_v1(uuid,uuid,uuid,date,numeric,numeric)', 'e6d87b787360c9384ea65ed9b810b4a8', '33fd3ea25dea05b04f919fcd0402184e', ARRAY[
ARRAY[$v1a$DECLARE source_building uuid; destination_building uuid; quote jsonb; allowed boolean;$v1a$, $v1b$DECLARE source_building uuid; destination_building uuid; quote jsonb; allowed boolean;
  credit numeric; future jsonb := '[]'::jsonb;$v1b$],
ARRAY[$v2a$  RETURN quote||jsonb_build_object('quote_key',md5(jsonb_build_array(p_org,p_contract_id,p_new_room_id,p_transfer_date,quote)::text));$v2a$, $v2b$  -- settle_room_transfer_invoice_v1 chỉ sửa dòng khi chênh lệch sau hoàn khác 0.
  -- Không so tổng đã làm tròn. Hai tổng có thể bằng nhau dù dòng tiền thuê phải đổi.
  -- Tờ nháp sửa bằng update_invoice_v1, đường đó nhận cả tờ đã trừ tiền dư.
  IF quote->>'invoice_id' IS NOT NULL AND quote->>'invoice_status' IS DISTINCT FROM 'DRAFT'
     AND (quote->>'rent_delta')::numeric <> 0
     AND (quote->>'rent_delta')::numeric + (quote->>'refund_pending')::numeric <> 0 THEN
    SELECT sum(ca.amount) INTO credit FROM public.customer_credit_applications ca
     WHERE ca.organization_id=p_org AND ca.invoice_id=(quote->>'invoice_id')::uuid AND ca.reversed_at IS NULL;
    IF credit>0 THEN
      RAISE EXCEPTION 'Hoá đơn tháng % đã trừ %đ tiền dư. Huỷ hoá đơn này, chuyển phòng, rồi lập lại.',
        right(quote->>'billing_month',2)||'/'||left(quote->>'billing_month',4),
        replace(to_char(round(credit),'FM999,999,999,999,999,990'),',','.')
        USING ERRCODE='55000', HINT='job_rule:transfer_applied_credit';
    END IF;
  END IF;

  -- Danh sách nhắc việc không tham gia khoá xác nhận và không sửa hoá đơn đã lập.
  IF (quote->>'new_rent')::numeric <> (quote->>'old_rent')::numeric
     AND coalesce(public.can_do_on_building('invoices','view',source_building),false) THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object('billing_month',i.billing_month,
           'rent_amount',rent.amount) ORDER BY i.billing_month,i.id),'[]'::jsonb)
      INTO future
      FROM public.invoices i
      CROSS JOIN LATERAL (SELECT sum(it.amount) AS amount,
          bool_and(it.unit_price=(quote->>'new_rent')::numeric OR it.amount=(quote->>'new_rent')::numeric) AS new_price
        FROM public.invoice_items it WHERE it.invoice_id=i.id AND it.type='RENT'
          AND coalesce(it.accounting_class,'REVENUE')='REVENUE') rent
     WHERE i.organization_id=p_org AND i.contract_id=p_contract_id AND i.building_id=source_building
       AND i.kind='MONTHLY' AND i.deleted_at IS NULL AND i.status<>'CANCELLED'
       AND i.billing_month > (quote->>'billing_month') AND i.id IS DISTINCT FROM (quote->>'invoice_id')::uuid
       AND rent.amount>0 AND NOT coalesce(rent.new_price,false);
  END IF;
  RETURN quote||jsonb_build_object('quote_key',md5(jsonb_build_array(p_org,p_contract_id,p_new_room_id,p_transfer_date,quote)::text),
    'future_invoices',future);$v2b$]
    ]),
    ('public.contract_rents_for_month_v1(uuid,text)', '705d2f17c736c04f169ba3d529628654', 'd8b101b7d28ebfc6067aa5680f6e2c8c', ARRAY[
ARRAY[$v3a$    SELECT c.id,app_private.renewal_prior_rent_v1(org,c.id,p_billing_month) AS rent
      FROM public.contracts c JOIN public.rooms r ON r.id=c.room_id AND r.organization_id=c.organization_id$v3a$, $v3b$    -- Giá trước lần thay đổi đầu tiên sau kỳ hỏi. Cùng tháng thì lần nào có giá mới bằng giá cũ
    -- của lần kia là lần trước. Không nối được giá thì so ngày hiệu lực.
    SELECT c.id,CASE WHEN mv.old_rent IS NOT NULL AND
       (ext.rent_effective_month IS NULL OR mv.month_key<ext.rent_effective_month
        OR (mv.month_key=ext.rent_effective_month AND CASE
              WHEN mv.new_rent=ext.old_rent_price AND ext.new_rent_price IS DISTINCT FROM mv.old_rent THEN true
              WHEN ext.new_rent_price=mv.old_rent AND mv.new_rent IS DISTINCT FROM ext.old_rent_price THEN false
              ELSE mv.move_date<ext.rent_effective_from END))
       THEN mv.old_rent ELSE app_private.renewal_prior_rent_v1(org,c.id,p_billing_month) END AS rent
      FROM public.contracts c JOIN public.rooms r ON r.id=c.room_id AND r.organization_id=c.organization_id
      LEFT JOIN LATERAL (
        SELECT e.old_rent,e.new_rent,e.move_date,coalesce(e.billing_month,to_char(e.move_date,'YYYY-MM')) AS month_key
          FROM app_private.room_transfer_rent_events e
         WHERE e.organization_id=org AND e.contract_id=c.id
           AND coalesce(e.billing_month,to_char(e.move_date,'YYYY-MM'))>p_billing_month
         ORDER BY month_key,e.move_date LIMIT 1
      ) mv ON true
      LEFT JOIN LATERAL (
        SELECT h.rent_effective_month,h.rent_effective_from,h.old_rent_price,h.new_rent_price
          FROM public.contract_extensions h
         WHERE h.organization_id=org AND h.contract_id=c.id AND h.status='COMPLETED'
           AND h.old_rent_price IS NOT NULL AND h.rent_effective_month>p_billing_month
         ORDER BY h.rent_effective_month,h.created_at,h.old_end_date,h.id LIMIT 1
      ) ext ON true$v3b$]
    ]),
    ('app_private.capture_room_transfer_electric_v1(uuid,uuid,uuid,date)', 'e81cad17a6146df1339196639fb23a28', '438a64fd11fc7c144ae8179a3c88e140', ARRAY[
ARRAY[$v4a$Chuyển phòng trên web để nhập số điện phòng cũ$v4a$, $v4b$Tải lại trang web, rồi vào Hợp đồng bấm Chuyển phòng để nhập số điện phòng cũ$v4b$]
    ])
  ) AS changes(signature, before_hash, after_hash, edits)
  LOOP
    f := pg_catalog.to_regprocedure(r.signature);
    IF f IS NULL THEN
      RAISE EXCEPTION 'Thiếu hàm % trên nền chuyển phòng', r.signature USING ERRCODE='55000';
    END IF;
    SELECT md5(replace(p.prosrc,chr(13),'')) INTO body_hash FROM pg_catalog.pg_proc p WHERE p.oid=f;
    CONTINUE WHEN body_hash=r.after_hash;
    IF body_hash IS DISTINCT FROM r.before_hash THEN
      RAISE EXCEPTION 'Thân % khác bản đã rà (%)', r.signature, body_hash USING ERRCODE='55000';
    END IF;
    ddl := replace(pg_catalog.pg_get_functiondef(f),chr(13),'');
    FOR i IN 1..array_length(r.edits,1) LOOP
      anchor := r.edits[i][1];
      IF length(ddl)-length(replace(ddl,anchor,'')) <> length(anchor) THEN
        RAISE EXCEPTION 'Đoạn neo % của % phải có đúng một lần', i,r.signature USING ERRCODE='55000';
      END IF;
      ddl := replace(ddl,anchor,r.edits[i][2]);
    END LOOP;
    EXECUTE ddl;
    SELECT md5(replace(p.prosrc,chr(13),'')) INTO body_hash FROM pg_catalog.pg_proc p WHERE p.oid=f;
    IF body_hash IS DISTINCT FROM r.after_hash THEN
      RAISE EXCEPTION 'Thân % sau vá sai dấu (%)', r.signature, body_hash USING ERRCODE='55000';
    END IF;
  END LOOP;
END
$va_than_ham$;
COMMIT;
