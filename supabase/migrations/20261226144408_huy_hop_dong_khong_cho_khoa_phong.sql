-- Khi ký hoặc giữ chỗ, phiên khác có thể đang giữ phòng và chờ công ty.
-- Huỷ giữ thứ tự công ty, hợp đồng, phòng. Báo bận trước khi đảo cọc, vẫn cho phép khoá ngoại đọc khoá phòng.
-- Lùi giao diện nếu cần thì rút quyền gọi hàm huỷ như hướng dẫn của 144407, giữ nguyên dữ liệu.
DO $va_than_ham$
DECLARE
  r record; v_oid oid; v_md5 text; v_def text; i int;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.cancel_mistaken_contract_v1(uuid,timestamp with time zone,text,text,boolean)', 'ff8e50e299cc4b18b5a69ef39eaddbeb', '48c007d2fa4f3cc53b7aa6330122fa5f', ARRAY[
ARRAY[$v0a$  SELECT * INTO r FROM public.rooms WHERE id=c.room_id AND organization_id=org AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Phòng không còn sử dụng' USING ERRCODE='55000'; END IF;$v0a$, $v0b$  BEGIN
    SELECT * INTO r FROM public.rooms WHERE id=c.room_id AND organization_id=org AND deleted_at IS NULL
      FOR NO KEY UPDATE NOWAIT;
  EXCEPTION WHEN lock_not_available THEN
    RAISE EXCEPTION 'Phòng đang có người thao tác. Đợi vài giây rồi thử lại.' USING ERRCODE='55000';
  END;
  IF r.id IS NULL THEN RAISE EXCEPTION 'Phòng không còn sử dụng' USING ERRCODE='55000'; END IF;$v0b$]
    ])
  ) AS t(ham, md5_cu, md5_moi, cap) LOOP
    v_oid := pg_catalog.to_regprocedure(r.ham);
    IF v_oid IS NULL THEN RAISE EXCEPTION 'Thiếu hàm %', r.ham USING ERRCODE = '55000'; END IF;
    SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_md5 FROM pg_catalog.pg_proc p WHERE p.oid = v_oid;
    CONTINUE WHEN v_md5 = r.md5_moi;
    IF v_md5 <> r.md5_cu THEN
      RAISE EXCEPTION 'Thân % không phải bản đã rà (đang có %, chờ %) — lấy lại định nghĩa rồi rà lại, không đè', r.ham, v_md5, r.md5_cu USING ERRCODE = '55000';
    END IF;
    v_def := replace(pg_catalog.pg_get_functiondef(v_oid), chr(13), '');
    FOR i IN 1 .. array_length(r.cap, 1) LOOP
      IF (length(v_def) - length(replace(v_def, r.cap[i][1], ''))) / length(r.cap[i][1]) <> 1 THEN
        RAISE EXCEPTION 'Đoạn neo % của % không xuất hiện đúng một lần', i, r.ham USING ERRCODE = '55000';
      END IF;
      v_def := replace(v_def, r.cap[i][1], r.cap[i][2]);
    END LOOP;
    EXECUTE v_def;
    SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_md5 FROM pg_catalog.pg_proc p WHERE p.oid = v_oid;
    IF v_md5 IS DISTINCT FROM r.md5_moi THEN
      RAISE EXCEPTION 'Sau khi vá, thân % không đúng bản mới (%)', r.ham, v_md5 USING ERRCODE = '55000';
    END IF;
  END LOOP;
END
$va_than_ham$;
