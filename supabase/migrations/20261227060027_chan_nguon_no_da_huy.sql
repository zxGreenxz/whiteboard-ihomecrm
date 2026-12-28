-- Kiểm lại và giữ khoá nguồn nợ trước khi ghi hoá đơn.
-- FOR SHARE chặn cả UPDATE chỉ đổi status. Nếu ghi nợ trước, chốt cuối giao dịch
-- của 060005 sẽ thấy hoá đơn gánh nợ và từ chối huỷ nguồn.
DO $va_than_ham$
DECLARE
  r record;
  fn oid;
  body_hash text;
  ddl text;
  i integer;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('app_private.assert_previous_debt_sources_v1(uuid,uuid,uuid,jsonb)', '8dc21ee774aca6e35848d09c3b7525de', '4ba9b366a2218c9fe60b021c367d17d5', ARRAY[
ARRAY[$v0a$    SELECT * INTO v_nguon FROM public.invoices
     WHERE id = v_src.raw_id::uuid AND deleted_at IS NULL;$v0a$,
$v0b$    SELECT * INTO v_nguon FROM public.invoices
     WHERE id = v_src.raw_id::uuid AND deleted_at IS NULL FOR SHARE;$v0b$],
ARRAY[$v1a$    IF v_nguon.contract_id IS DISTINCT FROM p_contract_id THEN
      RAISE EXCEPTION 'Nguồn nợ cũ không thuộc hợp đồng của hoá đơn này'
        USING ERRCODE = '42501';
    END IF;$v1a$,
$v1b$    IF v_nguon.contract_id IS DISTINCT FROM p_contract_id THEN
      RAISE EXCEPTION 'Nguồn nợ cũ không thuộc hợp đồng của hoá đơn này'
        USING ERRCODE = '42501';
    END IF;
    IF v_nguon.status = 'CANCELLED' THEN
      RAISE EXCEPTION 'Hoá đơn tháng % đã huỷ. Tải lại trang rồi lập lại hoá đơn.',
        v_nguon.billing_month USING ERRCODE = 'PT409', HINT = 'job_rule:invoice_debt_source_cancelled';
    END IF;$v1b$]
    ])
  ) AS t(signature, before_hash, after_hash, edits) LOOP
    fn := pg_catalog.to_regprocedure(r.signature);
    SELECT md5(replace(p.prosrc, chr(13), '')) INTO body_hash FROM pg_catalog.pg_proc p WHERE p.oid = fn;
    IF (SELECT provolatile FROM pg_catalog.pg_proc WHERE oid = fn) IS DISTINCT FROM 'v' THEN
      RAISE EXCEPTION 'Hàm % phải là VOLATILE', r.signature USING ERRCODE = '55000';
    END IF;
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
