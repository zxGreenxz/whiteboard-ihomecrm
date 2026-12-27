-- =============================================================================
-- SỐ DƯ, SỐ ĐẾM, CHÊNH LỆCH CỦA SỔ QUỸ CHỈ DÀNH CHO NGƯỜI GIỮ SỔ (25/12/2026)
--
-- VÌ SAO
--   Trang Sổ quỹ giấu số dư với người chỉ biết sổ (KNOWER): list_cashbook_visibility_v2 chỉ trả balance_visible cho người giữ sổ
--   (CUSTODIAN). Nhưng các hàm trả số tiền lại lọc bằng app_private.ie_visible_cashbook_ids_v1, tập này gồm cả người biết sổ. Vì
--   vậy mục «Đề nghị chốt sổ đang chờ» cho người biết sổ thấy số đã đếm, và gọi thẳng hàm thì ra số dư.
--
-- LÀM GÌ
--   1. public.so_xem_duoc_so_du_v1: các sổ người gọi được xem số dư. Người giữ sổ, chủ công ty, quản trị hệ thống. Cùng luật
--      với copilot_cashbook_settlement_v2 và copilot_report_handover_v1 (20261225070946). Người đứng tên sổ (accounts.user_id) mà
--      không giữ sổ thì không có trong tập này, như trang Sổ quỹ.
--   2. Tám hàm chuyển sang tập đó:
--        list_cashbook_closings_v1            đề nghị và biên bản chốt sổ. Hai bên của việc chốt vẫn thấy.
--        cashbook_balance_as_of_v1            số dư tới một ngày. Hai bên của đề nghị đang chờ vẫn đọc được, đúng ngày chốt: hộp ký
--                                             nhận phải tính lại số dư, mà người ký thường chỉ là người biết sổ.
--        cashbook_closing_monthly_status_v1   vẫn trả đủ dòng (tháng này sổ nào chưa chốt), riêng số dư cuối tháng để NULL.
--        assert_cashbook_readable_v1, cashbook_opening_balance_v2, cashbook_period_totals_v2, cashflow_by_day_v2
--                                             số dư đầu kỳ, và tổng thu, tổng chi không giới hạn ngày thì cũng ra số dư.
--        cashbook_daily_v1                    báo cáo Sổ quỹ ngày của Hermes: gọi ba hàm trên theo từng sổ, nên phải bỏ trước sổ
--                                             không xem được số dư, không thì cả báo cáo báo lỗi quyền.
--
-- GIỮ NGUYÊN
--   ie_visible_cashbook_ids_v1 và các báo cáo phát sinh thu chi dùng nó (Dòng tiền, copilot_report_cash_flow_v1,
--   copilot_report_daily_cashbook_v1, copilot_report_collection_cycle_v1): không trả số dư hay số đếm.
--   cashbook_reopening_state_v1: chỉ trả ngày khoá và lịch sử mở khoá, không có tiền.
--
-- AN TOÀN CHẠY LẠI: hàm mới CREATE OR REPLACE; hàm cũ vá có ghim md5 trước và sau, thân lạ thì dừng. Không đổi dữ liệu, chữ ký
--   hay quyền gọi của hàm cũ.
-- =============================================================================

BEGIN;

SET LOCAL lock_timeout = '15s';

-- ---------------------------------------------------------------------------
-- 1. SỔ NGƯỜI GỌI ĐƯỢC XEM SỐ DƯ
-- Trả một tập để truy vấn hỏi một lần rồi nối, không gọi theo từng dòng. Nằm ở schema public vì cashbook_daily_v1 chạy bằng quyền
-- người gọi, mà authenticated không có USAGE trên app_private. Hàm không nhận tham số, chỉ trả mã sổ của chính người gọi.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.so_xem_duoc_so_du_v1()
 RETURNS TABLE(cashbook_id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'app_private', 'public'
AS $fn$
  SELECT a.id
  FROM public.accounts a
  WHERE a.deleted_at IS NULL
    AND a.organization_id = ANY (public.my_org_ids())
    AND (
      public.is_super_admin()
      OR a.id IN (SELECT app_private.my_custodian_cashbook_ids_v1())
      OR a.organization_id IN (SELECT app_private.my_company_owner_org_ids_v1())
    );
$fn$;

REVOKE ALL ON FUNCTION public.so_xem_duoc_so_du_v1() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.so_xem_duoc_so_du_v1() TO authenticated;

COMMENT ON FUNCTION public.so_xem_duoc_so_du_v1() IS
  'Sổ quỹ người gọi được xem SỐ DƯ, số đếm, chênh lệch: người giữ sổ, chủ công ty, quản trị hệ thống. Người chỉ biết sổ thì không.';
COMMENT ON FUNCTION app_private.ie_visible_cashbook_ids_v1() IS
  'Sổ quỹ người gọi được xem phát sinh thu chi, gồm cả người biết sổ và người đứng tên sổ. Trả số dư hay số đếm thì dùng public.so_xem_duoc_so_du_v1.';

-- ---------------------------------------------------------------------------
-- 2. VÁ TÁM HÀM ĐANG CHẠY (ghim md5 trước và sau; mỗi đoạn neo xuất hiện đúng một lần)
-- ---------------------------------------------------------------------------
DO $va_than_ham$
DECLARE
  r record; v_oid oid; v_md5 text; v_def text; i int;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    -- Đề nghị và biên bản chốt sổ.
    ('public.list_cashbook_closings_v1(uuid)', '04b0c90263ed0e6fb471b2b08c0718af', '40d0aa79232496d321353eb99d77e1cf', ARRAY[
ARRAY[$v0a$r.cashbook_id IN (SELECT v.cashbook_id FROM app_private.ie_visible_cashbook_ids_v1() v)$v0a$,
$v0b$r.cashbook_id IN (SELECT v.cashbook_id FROM public.so_xem_duoc_so_du_v1() v)$v0b$],
ARRAY[$v1a$c.cashbook_id IN (SELECT v.cashbook_id FROM app_private.ie_visible_cashbook_ids_v1() v)$v1a$,
$v1b$c.cashbook_id IN (SELECT v.cashbook_id FROM public.so_xem_duoc_so_du_v1() v)$v1b$]
    ]),
    -- Số dư tới một ngày.
    ('public.cashbook_balance_as_of_v1(uuid,date)', '983ca3a208268ef68afd30175068bb19', '6788d72dba2925e31a43ae075dd206a7', ARRAY[
ARRAY[$v0a$  -- phạm vi nhìn. Dùng ĐÚNG helper mà Đợt 0 đã lập cho việc này —
  -- assert_cashbook_access_v2(...,'KNOWER',...) KHÔNG dùng được ở đây vì nó so
  -- possession_kind CHÍNH XÁC, nên người đang GIỮ sổ (CUSTODIAN) lại trượt.
  IF NOT EXISTS (SELECT 1 FROM app_private.ie_visible_cashbook_ids_v1() v
                  WHERE v.cashbook_id = p_cashbook) THEN
$v0a$,
$v0b$  -- phạm vi nhìn: người giữ sổ, chủ công ty. Thêm hai bên của đề nghị chốt ĐANG
  -- CHỜ, đúng ngày chốt của đề nghị đó: hộp ký nhận phải tính lại số dư, mà người
  -- ký thường chỉ biết sổ chứ không giữ.
  IF NOT EXISTS (SELECT 1 FROM public.so_xem_duoc_so_du_v1() v
                  WHERE v.cashbook_id = p_cashbook)
     AND NOT EXISTS (SELECT 1 FROM app_private.cashbook_closure_requests r
                      WHERE r.cashbook_id = p_cashbook AND r.status = 'PENDING'
                        AND auth.uid() IN (r.proposed_by, r.confirmer_user_id)
                        AND r.closed_through = COALESCE(p_as_of, public.org_today_v1(NULL))) THEN
$v0b$]
    ]),
    -- Sổ nào chưa chốt trong tháng: giữ dòng, giấu số dư.
    ('public.cashbook_closing_monthly_status_v1(uuid,date)', '345991954718e8fa1a0df5a502f858fb', 'e0e69053dbf78a6d98e33f2039387a81', ARRAY[
ARRAY[$v0a$    e.act,
    e.bal,
$v0a$,
$v0b$    e.act,
    -- Người chỉ biết sổ vẫn cần biết sổ nào chưa chốt, nhưng không được xem số dư.
    CASE WHEN e.id IN (SELECT x.cashbook_id FROM public.so_xem_duoc_so_du_v1() x) THEN e.bal END,
$v0b$]
    ]),
    -- Ba hàm cộng bút toán của sổ, và cửa kiểm dùng chung của chúng.
    ('app_private.assert_cashbook_readable_v1(uuid)', '7a1e22ccd38af6cda6761658a2b4f0c0', '5b7b9ff6ab12d5ef0d982dfd34f6e4c5', ARRAY[
ARRAY[$v0a$app_private.ie_visible_cashbook_ids_v1()$v0a$,
$v0b$public.so_xem_duoc_so_du_v1()$v0b$]
    ]),
    ('public.cashbook_opening_balance_v2(date,uuid,uuid)', '181b2da48c96bcb6b382933135b7d491', '96353bc5ee281570d03e39e4cf2130fb', ARRAY[
ARRAY[$v0a$app_private.ie_visible_cashbook_ids_v1()$v0a$,
$v0b$public.so_xem_duoc_so_du_v1()$v0b$]
    ]),
    ('public.cashbook_period_totals_v2(date,date,uuid,uuid)', '9523378894bda25ff0e6307c003f1175', '99858acc2dbfce2e651f1c2cbd2288eb', ARRAY[
ARRAY[$v0a$app_private.ie_visible_cashbook_ids_v1()$v0a$,
$v0b$public.so_xem_duoc_so_du_v1()$v0b$]
    ]),
    ('public.cashflow_by_day_v2(date,date,uuid,uuid)', 'd2c168c61796543633bc586c92de526e', 'cee4f81f40ac211740e858d2da0054d1', ARRAY[
ARRAY[$v0a$app_private.ie_visible_cashbook_ids_v1()$v0a$,
$v0b$public.so_xem_duoc_so_du_v1()$v0b$]
    ]),
    -- Sổ quỹ ngày của Hermes.
    ('public.cashbook_daily_v1(uuid,date,date,uuid,uuid[])', '155d9d98483f3aa180363dc9c8027a5e', 'ae0115c90eec52e3738945e7b18716ff', ARRAY[
ARRAY[$v0a$    WHERE a.organization_id=p_organization_id AND a.deleted_at IS NULL;
$v0a$,
$v0b$    WHERE a.organization_id=p_organization_id AND a.deleted_at IS NULL
      AND a.id IN (SELECT s.cashbook_id FROM public.so_xem_duoc_so_du_v1() s);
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

-- ---------------------------------------------------------------------------
-- 3. TỰ KIỂM: hàm tập sổ mới chỉ người đăng nhập gọi được; tám hàm vá giữ kiểu chạy quyền cao (CREATE OR REPLACE không đụng ACL)
-- ---------------------------------------------------------------------------
DO $tu_kiem$
DECLARE
  r record;
BEGIN
  IF NOT has_function_privilege('authenticated', 'public.so_xem_duoc_so_du_v1()', 'EXECUTE') OR has_function_privilege('anon', 'public.so_xem_duoc_so_du_v1()', 'EXECUTE') THEN
    RAISE EXCEPTION 'Quyền gọi public.so_xem_duoc_so_du_v1 không đúng' USING ERRCODE = '55000';
  END IF;
  FOR r IN SELECT * FROM (VALUES
    ('public.so_xem_duoc_so_du_v1()', true), ('public.list_cashbook_closings_v1(uuid)', true), ('public.cashbook_balance_as_of_v1(uuid,date)', true),
    ('public.cashbook_closing_monthly_status_v1(uuid,date)', true), ('app_private.assert_cashbook_readable_v1(uuid)', true),
    ('public.cashbook_opening_balance_v2(date,uuid,uuid)', true), ('public.cashbook_period_totals_v2(date,date,uuid,uuid)', true),
    ('public.cashflow_by_day_v2(date,date,uuid,uuid)', true), ('public.cashbook_daily_v1(uuid,date,date,uuid,uuid[])', false)
  ) AS t(ham, quyen_cao) LOOP
    IF (SELECT p.prosecdef FROM pg_catalog.pg_proc p WHERE p.oid = pg_catalog.to_regprocedure(r.ham)) IS DISTINCT FROM r.quyen_cao THEN
      RAISE EXCEPTION 'Kiểu chạy của % không đúng', r.ham USING ERRCODE = '55000';
    END IF;
  END LOOP;
END
$tu_kiem$;

COMMIT;
