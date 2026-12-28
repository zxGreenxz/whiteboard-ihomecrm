-- Kỳ hoá đơn đã chốt thì tiền phòng trừ từ lương và khoản hoàn cho khách vào kỳ phiếu.
DO $va_than_ham$
DECLARE
  r record;
  fn oid;
  body_hash text;
  ddl text;
  i integer;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('app_private.stamp_invoice_month_v1()', '23dd5c8f5d4ddb9faaa992bcc16c72b8', 'dd21b20c3bb6e5cef041e4f5e04f83ea', ARRAY[
ARRAY[$v0a$IF NEW.system_source = 'invoice.collection.v5' AND NEW.type = 'INCOME'
     AND NEW.invoice_id IS NOT NULL AND NEW.approval_status = 'APPROVED' AND NEW.deleted_at IS NULL THEN$v0a$,
$v0b$IF NEW.invoice_id IS NOT NULL AND NEW.deleted_at IS NULL AND (
       (NEW.type = 'INCOME' AND NEW.approval_status = 'APPROVED'
        AND (NEW.system_source = 'invoice.collection.v5'
             OR (NEW.system_source IS NULL AND NEW.payment_id IS NOT NULL)))
       OR (NEW.type = 'EXPENSE' AND NEW.system_source = 'invoice.refund'
           AND NEW.approval_status IN ('UNAPPROVED', 'APPROVED'))
     ) THEN$v0b$]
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
