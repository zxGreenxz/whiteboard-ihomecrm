-- Mở lại nguồn nợ đã tất toán khi hoàn tiền trên hoá đơn vừa điều chỉnh tăng.
-- Giữ nguyên quy tắc thu theo hợp đồng và xử lý chuyển trạng thái đã thu đủ.
DO $va_than_ham$
DECLARE
  r record;
  fn oid;
  body_hash text;
  ddl text;
  i integer;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('app_private.reopen_invoice_sources_v1()', '8a9e2845352bdd182d6fbbea3f16ddfd', '4766ca0eae134e7ba7648ab706e3bdd0', ARRAY[
ARRAY[$v0a$DECLARE src uuid;$v0a$,
$v0b$DECLARE src uuid; v_doi boolean; v_tien_giam boolean;$v0b$],
ARRAY[$v1a$  IF (OLD.status='PAID' AND OLD.deleted_at IS NULL)=(NEW.status='PAID' AND NEW.deleted_at IS NULL)
    OR (OLD.status<>'PAID' AND NEW.deleted_at IS NULL) THEN RETURN NEW; END IF;$v1a$,
$v1b$  v_doi := NOT ((OLD.status='PAID' AND OLD.deleted_at IS NULL)=(NEW.status='PAID' AND NEW.deleted_at IS NULL)
    OR (OLD.status<>'PAID' AND NEW.deleted_at IS NULL));
  -- Hoàn sau khi tăng: tờ gánh chưa đủ, nhưng nợ nguồn từng được tất toán qua nó.
  -- Bỏ cọc giữ lại khoản đã thu, không mở thêm nợ khi huỷ hoặc lùi bỏ cọc.
  v_tien_giam := OLD.status<>'CANCELLED' AND NEW.status NOT IN ('PAID','CANCELLED') AND NEW.deleted_at IS NULL
    AND coalesce(NEW.paid_amount,0)<coalesce(OLD.paid_amount,0);
  IF NOT v_doi AND NOT v_tien_giam THEN RETURN NEW; END IF;$v1b$],
ARRAY[$v2a$i.id<>OLD.id AND i.deleted_at IS NULL$v2a$,
$v2b$i.id<>OLD.id AND i.deleted_at IS NULL AND (v_doi OR i.status='PAID')$v2b$]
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
