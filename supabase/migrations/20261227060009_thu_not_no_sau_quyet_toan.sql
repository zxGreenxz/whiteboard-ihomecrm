-- Thu phần còn nợ sau trả phòng. Phân biệt phiếu của cả lần quyết toán với phần đã cấn trên từng tờ.
DO $va_than_ham$
DECLARE
  r record;
  fn oid;
  body_hash text;
  ddl text;
  i integer;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.record_invoice_collection_v5(uuid,date,jsonb,text,boolean,text,text,numeric,text)', '3b4efb3de1355954dba2090b50caea87', 'b72a7cac9a91ba49729e21a4dd8422b9', ARRAY[
ARRAY[$v0a$  v_revenue_covered numeric := 0;$v0a$,
$v0b$  v_revenue_covered numeric := 0;
  v_settled numeric;
  v_settled_revenue numeric;$v0b$],
ARRAY[$v1a$    AND (voucher.payment_id IS NULL OR source_payment.reversed_at IS NULL);$v1a$,
$v1b$    AND (voucher.payment_id IS NULL OR source_payment.reversed_at IS NULL)
    AND (voucher.system_source IS NULL OR voucher.system_source NOT IN (
      'termination.revenue', 'termination.rent_refund_revenue', 'termination.extra_receipt'
    ));

  -- Thanh lý ghi một khoản cấn CT trên từng tờ. CT trừ lương đã có phiếu riêng ở trên.
  SELECT COALESCE(sum(p.amount), 0) INTO v_settled
  FROM public.payments p
  WHERE p.invoice_id = p_invoice_id
    AND p.payment_method = 'CT' AND p.reversed_at IS NULL AND p.collection_id IS NULL
    AND p.notes LIKE 'Quyết toán khi thanh lý%'
    AND NOT EXISTS (SELECT FROM public.income_expenses v WHERE v.payment_id = p.id);

  v_settled_revenue := LEAST(v_settled, GREATEST(v_revenue_due - v_revenue_covered, 0));
  v_revenue_covered := v_revenue_covered + v_settled_revenue;
  v_deposit_covered := v_deposit_covered + (v_settled - v_settled_revenue);$v1b$]
    ])
  ) AS t(signature, before_hash, after_hash, edits) LOOP
    fn := pg_catalog.to_regprocedure(r.signature);
    SELECT md5(replace(p.prosrc, chr(13), '')) INTO body_hash FROM pg_catalog.pg_proc p WHERE p.oid = fn;
    CONTINUE WHEN body_hash = r.after_hash;
    IF body_hash IS DISTINCT FROM r.before_hash THEN
      RAISE EXCEPTION 'Thiếu hàm hoặc thân hàm đã đổi: %', r.signature USING ERRCODE = '55000';
    END IF;

    ddl := replace(pg_catalog.pg_get_functiondef(fn), chr(13), '');
    FOR i IN 1 .. array_length(r.edits, 1) LOOP
      IF (length(ddl) - length(replace(ddl, r.edits[i][1], ''))) / length(r.edits[i][1]) <> 1 THEN
        RAISE EXCEPTION 'Đoạn neo % của % không xuất hiện đúng một lần', i, r.signature USING ERRCODE = '55000';
      END IF;
      ddl := replace(ddl, r.edits[i][1], r.edits[i][2]);
    END LOOP;
    EXECUTE ddl;

    SELECT md5(replace(p.prosrc, chr(13), '')) INTO body_hash FROM pg_catalog.pg_proc p WHERE p.oid = fn;
    IF body_hash IS DISTINCT FROM r.after_hash THEN
      RAISE EXCEPTION 'Thân hàm sau khi vá không khớp: %', r.signature USING ERRCODE = '55000';
    END IF;
  END LOOP;
END
$va_than_ham$;
