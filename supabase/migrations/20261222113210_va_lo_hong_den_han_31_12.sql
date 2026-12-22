-- Vá năm lỗ hổng ghi sổ tới hạn 31/12/2026 và gia hạn miễn trừ của sổ thu chi cá nhân (hết hạn 05/01/2027).
--
-- 1. Cổ đông thiếu quyền xem tỷ lệ hoặc số của toà (hermes-profit-my-share…, copilot-shareholder-profit…)
--    profit_my_share_v1 đọc qua policy nên trả danh sách rỗng, Hermes nói như thể người đó không có phần chia. Nay báo 42501.
--    copilot_shareholder_profit_v1 là SECURITY DEFINER, còn giữ điều kiện của policy trước X5 (20261115113532) nên trả cả thứ màn hình
--    đã chặn. Nay theo đúng X5: phần của mình cần view_percent, số của toà cần thêm view_building_totals.
-- 2. Thiết bị nhận thông báo của người đã rời công ty (thiet-bi-push-cong-ty-da-roi-bi-an)
--    Dòng thiết bị mang công ty lúc bật. Rời công ty đó thì RLS ẩn dòng, chủ máy không thấy và không gỡ được máy của mình. Hàm bảo trì
--    chạy mỗi 15 phút chuyển dấu sang công ty còn hoạt động của họ. Không nới RLS.
-- 3. Cảnh báo worker Zalo gửi hỏng thì không gửi lại (zalo-canh-gac-push-khong-gui-lai)
--    Hàm báo tự gọi send-push một lần rồi thôi. Nay xếp vào hàng đợi chung (thử lại, giờ yên, biên nhận sẵn có) và gọi drain ngay.
-- 4. Khách chưa đăng nhập nghe được sự kiện xoá (realtime-delete-cong-to-toi-anon)
--    Realtime không lọc RLS cho DELETE nên gửi mã dòng bị xoá tới mọi người nghe đọc được bảng. Đo 22/12/2026: 17 trong 28 bảng đang
--    phát còn cấp SELECT cho anon. Trang công khai chỉ gọi RPC riêng, không đọc bảng nào trong số này.
-- 5. Sổ thu chi cá nhân riêng tư theo người, không theo công ty: gia hạn, sau khi kiểm hàng rào theo người còn nguyên.
--
-- LÙI LẠI: mục 1, 2: thay đoạn mới bằng đoạn cũ trong bảng $va$. Mục 3: thân gốc ở 20261009171352, rồi bốn bản vá hàm này ở
--   20261021171253, 20261219082946, 20261219105635, 20261220021839. Mục 4: GRANT SELECT cho anon trên accounts, building_fee_accounts,
--   building_utility_accounts, buildings, cash_handovers, contract_terminations, contract_transfers, contracts, customers,
--   income_expense_items, income_expenses, invoices, jobs, meter_readings, meters, payments, rooms; GRANT EXECUTE hai hàm. Mục 5: đặt
--   lại expires_at. Không bước nào đổi hay xoá dữ liệu của người dùng, trừ dấu công ty của thiết bị ở mục 2.
-- CHẠY LẠI: vô hại.

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';

-- 1 và 2. Chỉ thay đoạn cần thay trong thân đang chạy. Thân khác bản đã đo thì dừng, không đè lên bản vá của người khác.
DO $va$
DECLARE r record; v_chay text; v_goc text; v_moi text; i integer;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.profit_my_share_v1(uuid,uuid[])', 'c25bde455ec33af95187965515e763e2',
      ARRAY[$cu$'payouts','[]'::jsonb); END IF;
$cu$],
      ARRAY[$moi$'payouts','[]'::jsonb); END IF;
  IF NOT public.is_super_admin()
     AND public.finance_my_scope_v1(p_organization_id,'shareholder_profit.view_percent')->'orgWide' IS DISTINCT FROM 'true'::jsonb THEN
    RAISE EXCEPTION 'profit_share_denied' USING ERRCODE='42501';
  END IF;
$moi$]),
    -- profit_my_share_v1 chạy bằng quyền người gọi, không vào được schema app_private, nên hỏi quyền qua hàm công khai này.
    ('public.finance_my_scope_v1(uuid,text)', 'f1f9d5b47400697de6fb47047a0bda7c',
      ARRAY[$cu$'shareholder_profit.manage_shareholders']) THEN$cu$],
      ARRAY[$moi$'shareholder_profit.manage_shareholders','shareholder_profit.view_percent']) THEN$moi$]),
    ('public.copilot_shareholder_profit_v1(uuid,text,integer)', 'd19c97f67bbafad976a9206ea4e24292',
      ARRAY[$cu$  v_quan_ly_ln_id uuid;
$cu$,
$cu$    v_quan_ly_ln_id := public.current_profit_manager_id();
$cu$,
$cu$      -- Mirrors profit_monthly_self_select + profit_monthly_self_manager.
      AND (
        v_quan_ly
        OR EXISTS ($cu$,
$cu$      -- Same restriction as the CTE above; the two must not drift apart.
$cu$,
$cu$    'tong_hop', COALESCE($cu$,
$cu$'so_toa_can_tinh_lai', 0)),
$cu$],
      ARRAY[$moi$  v_quan_ly_ln_id uuid;
  v_xem_so_toa boolean := false;
$moi$,
$moi$    v_quan_ly_ln_id := public.current_profit_manager_id();
    -- Same two keys as profit_alloc_self_select and profit_monthly_self_select after X5 (20261115113532).
    IF v_co_dong_id IS NOT NULL
       AND NOT app_private.profit_viewer_can_v1(p_organization_id, 'shareholder_profit.view_percent') THEN
      IF v_quan_ly_ln_id IS NULL THEN
        RAISE EXCEPTION 'not_permitted' USING ERRCODE = '42501';
      END IF;
      v_co_dong_id := NULL;
    END IF;
    v_xem_so_toa := v_co_dong_id IS NOT NULL
      AND app_private.profit_viewer_can_v1(p_organization_id, 'shareholder_profit.view_building_totals');
$moi$,
$moi$      -- Mirrors profit_monthly_self_select + profit_monthly_self_manager.
      AND (
        v_quan_ly
        OR v_xem_so_toa AND EXISTS ($moi$,
$moi$      -- My own allocations: view_percent is enough here, only the building figures above need view_building_totals.
$moi$,
$moi$    -- NULL, not zeros, when the caller may not see building figures: zeros would read as "no profit".
    'tong_hop', CASE WHEN v_quan_ly OR v_xem_so_toa OR v_quan_ly_ln_id IS NOT NULL THEN COALESCE($moi$,
$moi$'so_toa_can_tinh_lai', 0)) END,
$moi$]),
    ('public.notification_maintenance_v1()', '7edf05d26c044d5dca986183c493997c',
      ARRAY[$cu$  v_deleted integer := 0;
$cu$,
$cu$  SELECT s.last_run_at INTO v_last
$cu$,
$cu$'push_log_deleted', v_deleted);$cu$],
      ARRAY[$moi$  v_deleted integer := 0;
  v_devices integer;
$moi$,
$moi$  -- Thiết bị mang dấu công ty mà chủ máy đã rời: RLS ẩn dòng khỏi chính họ. Chuyển sang công ty còn hoạt động của họ. Gửi chọn thiết bị
  -- theo user_id nên không ai nhận thêm hay mất thông báo. Super admin thấy mọi dòng nên không cần chuyển.
  UPDATE public.push_subscriptions p SET organization_id = c.organization_id
    FROM (SELECT DISTINCT ON (m.user_id) m.user_id, m.organization_id
            FROM public.organization_memberships m
           WHERE m.status = 'ACTIVE' ORDER BY m.user_id, m.organization_id) c
   WHERE c.user_id = p.user_id
     AND NOT EXISTS (SELECT FROM public.organization_memberships m
                      WHERE m.user_id = p.user_id AND m.organization_id = p.organization_id AND m.status = 'ACTIVE')
     AND NOT EXISTS (SELECT FROM public.super_admins s WHERE s.user_id = p.user_id);
  GET DIAGNOSTICS v_devices = ROW_COUNT;

  SELECT s.last_run_at INTO v_last
$moi$,
$moi$'push_log_deleted', v_deleted, 'devices_moved', v_devices);$moi$])
  ) AS x(ham, md5_cu, cu, moi)
  LOOP
    SELECT replace(p.prosrc, chr(13), ''), replace(pg_get_functiondef(p.oid), chr(13), '') INTO STRICT v_chay, v_moi
      FROM pg_proc p WHERE p.oid = r.ham::regprocedure;
    v_goc := v_chay;
    FOR i IN 1 .. cardinality(r.cu) LOOP v_goc := replace(v_goc, r.moi[i], r.cu[i]); END LOOP;
    IF md5(v_goc) <> r.md5_cu THEN RAISE EXCEPTION '% không phải bản đã đo (md5 %)', r.ham, md5(v_goc) USING ERRCODE = '55000'; END IF;
    CONTINUE WHEN v_goc <> v_chay;
    FOR i IN 1 .. cardinality(r.cu) LOOP
      IF (length(v_moi) - length(replace(v_moi, r.cu[i], ''))) <> length(r.cu[i]) THEN
        RAISE EXCEPTION '%: đoạn thứ % không xuất hiện đúng một lần', r.ham, i USING ERRCODE = '55000';
      END IF;
      v_moi := replace(v_moi, r.cu[i], r.moi[i]);
    END LOOP;
    EXECUTE v_moi;
  END LOOP;
END
$va$;

-- 3. Cảnh báo worker Zalo. p_khoa và p_tag không còn dùng, giữ chữ ký vì zalo_canh_gac_tick_v1 đang gọi.
DO $kiem$
DECLARE v_md5 text;
BEGIN
  SELECT md5(regexp_replace(replace(p.prosrc, chr(13), ''), 'https://[a-z0-9]{20}\.supabase\.co', 'https://<ref>.supabase.co', 'g')) INTO STRICT v_md5
    FROM pg_proc p WHERE p.oid = 'app_private.zalo_canh_gac_bao_v1(uuid,text,text,text,text,text)'::regprocedure;
  IF v_md5 NOT IN ('631426beedc9b833b3114bbf1843de41', '06028ae83eb02f17dcabba143bd66a61') THEN
    RAISE EXCEPTION 'zalo_canh_gac_bao_v1 không phải bản đã đo (md5 %)', v_md5 USING ERRCODE = '55000';
  END IF;
END
$kiem$;

CREATE OR REPLACE FUNCTION app_private.zalo_canh_gac_bao_v1(p_org uuid, p_tieu_de text, p_noi_dung text, p_khoa text, p_loai text, p_tag text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'app_private', 'public'
AS $fn$
DECLARE
  v_uid   uuid;
  v_nid   uuid;
  v_req   bigint;
  v_loi   text;
  v_nguoi integer := 0;
  v_cho   integer := 0;
BEGIN
  FOR v_uid IN
    SELECT DISTINCT m.user_id
      FROM public.organization_memberships m
     WHERE m.organization_id = p_org
       AND m.status = 'ACTIVE'
       AND app_private.ie_actor_is_company_owner_v1(p_org, m.user_id)
  LOOP
    INSERT INTO public.notifications (organization_id, user_id, type, channel, status, subject, content, metadata)
    VALUES (p_org, v_uid, 'CUSTOM', 'IN_APP', 'PENDING', p_tieu_de, p_noi_dung,
            jsonb_build_object('v5', 'zalo_canh_gac', 'loai', p_loai, 'url', '/chat-zalo'))
    RETURNING id INTO v_nid;
    CONTINUE WHEN v_nid IS NULL;
    v_nguoi := v_nguoi + 1;
    -- Người đã tắt loại này thì trigger đặt SKIPPED ngay lúc ghi, không xếp hàng.
    UPDATE public.notifications SET push_state = 'QUEUED' WHERE id = v_nid AND push_state IS NULL;
    IF FOUND THEN v_cho := v_cho + 1; END IF;
  END LOOP;

  -- Gọi drain ngay thay vì đợi lượt 15 phút. Gọi hỏng thì tin vẫn nằm trong hàng cho lượt sau, lý do ghi vào sổ sự cố.
  IF v_cho > 0 THEN
    BEGIN
      v_req := app_private.dispatch_lifecycle_reminders_v1();
    EXCEPTION WHEN OTHERS THEN
      v_loi := left(SQLSTATE || ': ' || SQLERRM, 300);
    END;
  END IF;

  RETURN jsonb_build_object('so_nguoi', v_nguoi, 'request_ids', to_jsonb(array_remove(ARRAY[v_req], NULL)), 'loi_jwt', v_loi);
END
$fn$;
REVOKE ALL ON FUNCTION app_private.zalo_canh_gac_bao_v1(uuid, text, text, text, text, text) FROM PUBLIC, anon, authenticated, service_role;

-- 4. Khách chưa đăng nhập không đọc bảng đang phát realtime. Lấy danh sách từ publication vì database dựng lại từ đầu mở nhiều bảng hơn
-- production. Hai hàm dưới đọc meters và meter_readings bằng quyền người gọi, chỉ màn hình sau đăng nhập dùng.
DO $anon$
DECLARE v_bang regclass;
BEGIN
  FOR v_bang IN SELECT r.prrelid::regclass FROM pg_publication_rel r JOIN pg_publication p ON p.oid = r.prpubid WHERE p.pubname = 'supabase_realtime' LOOP
    EXECUTE format('REVOKE SELECT ON %s FROM anon', v_bang);
  END LOOP;
END
$anon$;
REVOKE EXECUTE ON FUNCTION public.get_meter_reading_stats(uuid, text), public.get_meters_without_readings(uuid, uuid, uuid, text, text)
  FROM PUBLIC, anon;

-- 5. Sổ thu chi cá nhân.
UPDATE app_private.org_boundary_exemptions
   SET expires_at = DATE '2027-12-31',
       reason = 'Sổ thu chi cá nhân riêng tư theo người, không theo công ty. Policy personal_txn_own (user_id = auth.uid()) là hàng rào duy nhất, '
             || 'đo 22/12/2026 còn nguyên trên production và TEST; gate measure-org-leak đếm riêng bảng này ở mỗi lượt CI. '
             || 'organization_id chỉ là dấu lịch sử, người rời công ty vẫn đọc được sổ của mình.',
       decided_by = 'Chủ dự án duyệt thiết kế 05/10/2026; đồng ý gia hạn 22/12/2026'
 WHERE table_name = 'personal_transactions' AND expires_at < DATE '2027-12-31';

-- Tự kiểm: sai ở đâu thì lùi cả migration.
DO $sau$
DECLARE v_bang text;
BEGIN
  SELECT string_agg(c.oid::regclass::text, ', ') INTO v_bang
    FROM pg_publication_rel r
    JOIN pg_publication p ON p.oid = r.prpubid AND p.pubname = 'supabase_realtime'
    JOIN pg_class c ON c.oid = r.prrelid
   WHERE has_any_column_privilege('anon', c.oid, 'SELECT');
  IF v_bang IS NOT NULL THEN
    RAISE EXCEPTION 'Khách chưa đăng nhập vẫn đọc được bảng đang phát realtime: %', v_bang USING ERRCODE = '55000';
  END IF;
  IF has_function_privilege('anon', 'public.get_meter_reading_stats(uuid,text)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.get_meters_without_readings(uuid,uuid,uuid,text,text)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.get_meter_reading_stats(uuid,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Quyền chạy hai hàm chỉ số đồng hồ không như dự kiến' USING ERRCODE = '55000';
  END IF;
  IF NOT EXISTS (SELECT FROM pg_policy WHERE polrelid = 'public.personal_transactions'::regclass AND polname = 'personal_txn_own' AND polcmd = '*'
                  AND pg_get_expr(polqual, polrelid) = '(auth.uid() = user_id)' AND pg_get_expr(polwithcheck, polrelid) = '(auth.uid() = user_id)')
     OR (SELECT count(*) FROM pg_policy WHERE polrelid = 'public.personal_transactions'::regclass AND polpermissive) <> 1
     OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.personal_transactions'::regclass) THEN
    RAISE EXCEPTION 'Hàng rào theo người của sổ thu chi cá nhân đã đổi, không gia hạn miễn trừ' USING ERRCODE = '55000';
  END IF;
END
$sau$;

COMMIT;
