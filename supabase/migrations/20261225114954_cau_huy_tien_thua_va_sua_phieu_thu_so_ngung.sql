-- =============================================================================
-- HAI CÂU BÁO TRƯỚC KHI BẤM TRÊN PHIẾU THU (25/12/2026)
--
-- VÌ SAO (thấy khi bấm thử trên TEST)
--   1. Huỷ lần thu có tiền thừa: hộp xác nhận ghi «Hoá đơn nợ lại số tiền này» với cả số đã thu. Thật ra hoá đơn chỉ nợ lại
--      phần đã áp vào hoá đơn; phần thừa đang ghi cho khách cũng bị rút.
--   2. Phiếu thu lập tay nằm ở sổ đã ngưng: ô số tiền, sổ quỹ, ngày vẫn mở, bấm Lưu mới bị từ chối.
--
-- LÀM GÌ
--   1. thu_chi_xet_huy_v1: phiếu thuộc một lần thu hoá đơn thì nói đúng số hoá đơn nợ lại, và số tiền thừa bị rút nếu có.
--      Khoản thu cũ không có hồ sơ lần thu giữ câu cũ.
--   2. thu_chi_xet_sua_v1: sổ đã ngưng thì khoá ba ô tiền của phiếu thu, cùng câu với Hoàn tác và Huỷ. Phiếu chi đã có sẵn câu này
--      qua thu_chi_xet_hoan_tac_v1.
--   Chỉ đổi câu trả lời cho màn hình. Phần ghi của Huỷ và Sửa giữ nguyên.
--
-- THỨ TỰ: sau 20261225072740 (thân thu_chi_xet_huy_v1) và 20261225063436 (thân thu_chi_xet_sua_v1), 20261225064701 (thu_chi_phieu_so_ngung_v1).
-- AN TOÀN CHẠY LẠI: vá có ghim md5 trước và sau; thân đã là bản mới thì bỏ qua, thân lạ thì dừng.
-- =============================================================================
BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DO $va_than_ham$
DECLARE
  r record; v_oid oid; v_md5 text; v_def text; i int;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    -- Huỷ lần thu hoá đơn: nói riêng phần hoá đơn nợ lại và phần tiền thừa của khách.
    ('app_private.thu_chi_xet_huy_v1(income_expenses,jsonb)', 'd4a111837cdb3f8c995b8451ca4165a1', '74bb80f59877dd555db55f40bbc9dc83', ARRAY[
ARRAY[$v0a$      IF p_ie.invoice_id IS NOT NULL THEN
        v_ef := v_ef || 'Hoá đơn nợ lại số tiền này.'::text;
$v0a$,
$v0b$      IF p_ie.invoice_id IS NOT NULL THEN
        SELECT c.applied_amount, c.credit_amount INTO r FROM public.invoice_payment_collections c WHERE c.id = p_ie.payment_collection_id;
        IF NOT FOUND THEN
          v_ef := v_ef || 'Hoá đơn nợ lại số tiền này.'::text;
        ELSE
          IF r.applied_amount > 0 THEN
            v_ef := v_ef || format('Hoá đơn nợ lại %s.', app_private.thu_chi_tien_v1(r.applied_amount));
          END IF;
          IF r.credit_amount > 0 THEN
            v_ef := v_ef || format('Rút lại %s tiền thừa đang ghi cho khách.', app_private.thu_chi_tien_v1(r.credit_amount));
          END IF;
        END IF;
$v0b$]
    ]),
    -- Sửa phiếu thu ở sổ đã ngưng: khoá số tiền, sổ quỹ, ngày. Đặt trước câu «đã chốt» vì mở khoá kỳ cũng phải mở lại sổ trước.
    ('app_private.thu_chi_xet_sua_v1(income_expenses,jsonb,jsonb)', 'b2ed78c711fe0494ebf98ad3dbfa0161', 'b2e8bd1054cf56961c42830835f614f5', ARRAY[
ARRAY[$v0a$    v_tien := 'Phiếu đang là căn cứ của hồ sơ khác nên không đổi số tiền, sổ quỹ, ngày.';
$v0a$,
$v0b$    v_tien := 'Phiếu đang là căn cứ của hồ sơ khác nên không đổi số tiền, sổ quỹ, ngày.';
  ELSIF app_private.thu_chi_phieu_so_ngung_v1(ARRAY[p_ie.id]) IS NOT NULL THEN
    v_tien := app_private.thu_chi_phieu_so_ngung_v1(ARRAY[p_ie.id]);
$v0b$]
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

COMMIT;
