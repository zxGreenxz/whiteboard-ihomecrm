-- Vị trí của lần thu phải do đúng người đã thu ghi. Giữ quy tắc cũ cho phiếu không có lần thu.
DO $va_than_ham$
DECLARE
  r record;
  fn oid;
  body_hash text;
  ddl text;
  i integer;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.record_payment_gps(uuid,numeric,numeric)', 'b89828e612ec2805fda39288ed423db4', '11d403ee4ce2733e83be6ec42ab89d00', ARRAY[
ARRAY[$v0a$  IF v_ie.user_id IS DISTINCT FROM v_uid AND NOT public.is_admin() THEN$v0a$,
$v0b$  IF v_ie.payment_collection_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT FROM public.invoice_payment_collections c
      WHERE c.id = v_ie.payment_collection_id
        AND c.organization_id = v_ie.organization_id AND c.actor_id = v_uid
    ) THEN
      RETURN jsonb_build_object('action','none','reason','not_owner_of_receipt');
    END IF;
  ELSIF v_ie.user_id IS DISTINCT FROM v_uid AND NOT public.is_admin() THEN$v0b$]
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
