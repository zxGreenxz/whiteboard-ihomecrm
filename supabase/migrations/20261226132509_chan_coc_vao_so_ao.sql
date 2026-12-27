-- Chỉ kiểm sổ khi sắp tạo phiếu, để gửi lại yêu cầu đã ghi vẫn nhận được phiếu cũ.
DO $va_than_ham$
DECLARE
  r record; v_oid oid; v_md5 text; v_def text; i int;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('app_private.write_deposit_income_v1(uuid,text,jsonb,jsonb,jsonb,uuid,uuid)', '60e0c66ae2800594c73e39eda3e9abf8', 'b9ec734906ca160307f523e3923c5b7d', ARRAY[
ARRAY[$v0a$    hold:=req.reservation_id;
  ELSE$v0a$, $v0b$    hold:=req.reservation_id;
  ELSE
    IF book IS NOT NULL AND EXISTS (
      SELECT FROM public.accounts a WHERE a.id=book AND a.organization_id=p_organization_id AND a.is_virtual
    ) THEN
      RAISE EXCEPTION 'Sổ này là sổ nội bộ, không nhận tiền cọc. Chọn sổ có tiền thật.' USING ERRCODE='22023';
    END IF;$v0b$]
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
