-- =============================================================================
-- MỘT CHỖ ĐỌC CHO TRANG THU CHI: danh sách, số đếm và ô tổng (25/12/2026, Đợt 2)
--
-- VÌ SAO
--   Trang Thu chi lọc theo «phiếu nội bộ» và «ngày tiền vào sổ». Cả hai nằm ở bảng khác nên từng được hỏi bằng một hàm cho MỖI dòng:
--   danh sách 6.000 phiếu mất 100–140 ms. Danh sách và ô tổng lại đi hai đường, và người quản trị thấy lẫn phiếu công ty khác.
--
-- LÀM GÌ
--   View phieu_thu_chi_v1: mọi cột của phiếu, thêm
--     ngay_tien       ngày tiền vào sổ; phiếu chưa vào sổ thì là ngày ghi trên phiếu.
--     phieu_noi_bo    phiếu gắn sổ ảo, không có tiền ra vào. Phiếu Chưa chi (sổ trống) KHÔNG phải nội bộ.
--     thu_chi_co_canh_bao_v1   lần chi đang còn trong sổ có cảnh báo (20261225071527).
--     building, room, tenant, account   tên đi kèm, theo quyền của người đọc.
--   Hai cột đầu tra trong một danh sách lấy MỘT lần cho cả câu. View chạy bằng quyền người đọc (RLS của income_expenses giữ nguyên) và chỉ
--   có phiếu của công ty mình.
--   get_income_expense_layer_stats đọc cùng view. Nhánh p_posting (trang Thu chi) lọc theo ngay_tien và bỏ phieu_chuyen_so_v1, nên tổng
--   tháng bằng Dòng tiền. Đang lọc đúng một sổ, một hạng mục hay một nhóm nguồn thì cộng đủ, để khớp sổ đó. Báo cáo gọi hàm này mà không
--   gửi p_posting thì lọc theo ngày ghi trên phiếu như cũ.
--
-- THỨ TỰ: chạy SAU 20261225070946 (phieu_chuyen_so_v1) và 20261225071527 (thu_chi_co_canh_bao_v1).
-- AN TOÀN CHẠY LẠI: CREATE OR REPLACE; cột tính đứng trước ie.* nên bảng phiếu thêm cột thì chạy lại vẫn được. Hàm cũ vá có ghim md5 trước
--   và sau, thân lạ thì dừng. Không đổi dữ liệu.
-- =============================================================================

BEGIN;

SET LOCAL lock_timeout = '15s';

-- ---------------------------------------------------------------------------
-- 1. HAI DANH SÁCH LẤY MỘT LẦN CHO CẢ CÂU
-- DEFINER vì người xem được phiếu có thể không xem được bút toán hay sổ ảo của nó. Chỉ gọi được qua view: người dùng không có USAGE trên
-- schema app_private.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_private.phieu_lech_ngay_tien_v1()
RETURNS TABLE (phieu uuid, ngay date) LANGUAGE sql STABLE SECURITY DEFINER ROWS 1000 SET search_path TO 'pg_catalog', 'public'
AS $fn$
  SELECT ie.id, x.posted_on
    FROM public.income_expenses ie JOIN public.income_expense_postings x ON x.id = ie.active_posting_id_v2
   WHERE ie.posting_status = 'POSTED' AND x.posted_on <> ie.voucher_date
     AND ie.organization_id = ANY ((SELECT public.my_org_ids())::uuid[]);
$fn$;

CREATE OR REPLACE FUNCTION app_private.so_ao_v1()
RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER ROWS 50 SET search_path TO 'pg_catalog', 'public'
AS $fn$
  SELECT a.id FROM public.accounts a WHERE a.is_virtual AND a.organization_id = ANY ((SELECT public.my_org_ids())::uuid[]);
$fn$;

REVOKE ALL ON FUNCTION app_private.phieu_lech_ngay_tien_v1(), app_private.so_ao_v1() FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION app_private.phieu_lech_ngay_tien_v1(), app_private.so_ao_v1() TO authenticated;

-- ---------------------------------------------------------------------------
-- 2. VIEW
-- Ngày tiền gom vào MỘT dòng jsonb rồi tra theo mã phiếu, không ghép theo phiếu: ô tổng có 18 tham số nên Postgres đoán sai số dòng, phép ghép
-- thành quét lồng (45 ms lên 220 ms). MATERIALIZED để dòng đó chỉ dựng một lần dù được đọc lại cho từng phiếu.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE VIEW public.phieu_thu_chi_v1 WITH (security_invoker = true) AS
SELECT COALESCE((l.ngay ->> ie.id::text)::date, ie.voucher_date) AS ngay_tien,
       COALESCE(ie.account_id IN (SELECT app_private.so_ao_v1()), false) AS phieu_noi_bo,
       public.thu_chi_co_canh_bao_v1(ie) AS thu_chi_co_canh_bao_v1,
       (SELECT jsonb_build_object('id', b.id, 'name', b.name) FROM public.buildings b WHERE b.id = ie.building_id) AS building,
       (SELECT jsonb_build_object('id', r.id, 'name', r.name) FROM public.rooms r WHERE r.id = ie.room_id) AS room,
       (SELECT jsonb_build_object('id', t.id, 'full_name', t.full_name) FROM public.tenants t WHERE t.id = ie.tenant_id) AS tenant,
       (SELECT jsonb_build_object('id', a.id, 'name', a.name, 'is_virtual', a.is_virtual) FROM public.accounts a WHERE a.id = ie.account_id) AS account,
       ie.*
  FROM public.income_expenses ie
  LEFT JOIN (WITH d AS MATERIALIZED (SELECT jsonb_object_agg(x.phieu, x.ngay) AS ngay FROM app_private.phieu_lech_ngay_tien_v1() x)
             SELECT d.ngay FROM d) l ON true
 WHERE ie.organization_id = ANY ((SELECT public.my_org_ids())::uuid[]);

REVOKE ALL ON public.phieu_thu_chi_v1 FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.phieu_thu_chi_v1 TO authenticated;
COMMENT ON VIEW public.phieu_thu_chi_v1 IS 'Phiếu thu chi của công ty mình kèm ngày tiền vào sổ, dấu nội bộ, dấu cảnh báo và tên toà, phòng, khách, sổ. Danh sách và ô tổng của trang Thu chi cùng đọc ở đây.';

-- ---------------------------------------------------------------------------
-- 3. Ô TỔNG THU, TỔNG CHI ĐỌC CÙNG VIEW (ghim md5 trước và sau; mỗi đoạn neo xuất hiện đúng một lần)
-- ---------------------------------------------------------------------------
DO $va_than_ham$
DECLARE
  r record; v_oid oid; v_md5 text; v_def text; i int;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.get_income_expense_layer_stats(uuid[],uuid[],uuid,text,date,date,text,uuid,numeric,numeric,text,uuid[],uuid[],text[],boolean,text[],boolean,text)', 'a025efce8f3c900c5403f2af8c7073a0', '2755c15fb6e7e0c3e8c4a0cec08b6841', ARRAY[
ARRAY[$v0a$WITH base AS (
$v0a$,
$v0b$WITH base AS MATERIALIZED ( -- tính một lần: mỗi ô tổng bên dưới đều hỏi lại phiếu có phải nội bộ không
$v0b$],
ARRAY[$v1a$         COALESCE(a.is_virtual, FALSE) AS acc_virtual
  FROM public.income_expenses ie
  LEFT JOIN public.accounts a ON a.id = ie.account_id
$v1a$,
$v1b$         ie.phieu_noi_bo AS acc_virtual
  FROM public.phieu_thu_chi_v1 ie
$v1b$],
ARRAY[$v2a$    AND (p_start_date IS NULL OR ie.voucher_date >= p_start_date)
    AND (p_end_date   IS NULL OR ie.voucher_date <= p_end_date)
$v2a$,
$v2b$    AND (p_start_date IS NULL OR CASE WHEN p_posting IS NULL THEN ie.voucher_date ELSE ie.ngay_tien END >= p_start_date)
    AND (p_end_date   IS NULL OR CASE WHEN p_posting IS NULL THEN ie.voucher_date ELSE ie.ngay_tien END <= p_end_date)
$v2b$],
ARRAY[$v3a$    AND (NOT p_kqkd_only OR ie.kqkd_amount > 0)
$v3a$,
$v3b$    AND (NOT p_kqkd_only OR ie.kqkd_amount > 0)
    -- Tổng chung chỉ là tiền với bên ngoài; đang lọc một sổ, một hạng mục hay một nhóm nguồn thì cộng đủ phiếu của bộ lọc đó.
    AND (p_posting IS DISTINCT FROM 'POSTED' OR p_account_id IS NOT NULL OR p_item_type_ids IS NOT NULL OR p_sources IS NOT NULL
         OR ie.id NOT IN (SELECT public.phieu_chuyen_so_v1()))
$v3b$]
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

-- ---------------------------------------------------------------------------
-- 4. TỰ KIỂM
-- ---------------------------------------------------------------------------
DO $tu_kiem$
BEGIN
  IF NOT has_table_privilege('authenticated', 'public.phieu_thu_chi_v1', 'SELECT') OR has_table_privilege('authenticated', 'public.phieu_thu_chi_v1', 'INSERT, UPDATE, DELETE')
     OR has_table_privilege('anon', 'public.phieu_thu_chi_v1', 'SELECT')
     OR has_function_privilege('anon', 'app_private.phieu_lech_ngay_tien_v1()', 'EXECUTE') OR has_function_privilege('anon', 'app_private.so_ao_v1()', 'EXECUTE') THEN
    RAISE EXCEPTION 'Quyền đọc phieu_thu_chi_v1 không đúng' USING ERRCODE = '55000';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class c, pg_catalog.pg_options_to_table(c.reloptions) o
                  WHERE c.oid = 'public.phieu_thu_chi_v1'::regclass AND o.option_name = 'security_invoker' AND o.option_value = 'true') THEN
    RAISE EXCEPTION 'phieu_thu_chi_v1 phải chạy bằng quyền người đọc' USING ERRCODE = '55000';
  END IF;
END
$tu_kiem$;

NOTIFY pgrst, 'reload schema';

COMMIT;
