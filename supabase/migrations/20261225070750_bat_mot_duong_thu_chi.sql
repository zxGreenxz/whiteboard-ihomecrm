-- =============================================================================
-- BẬT «MỘT ĐƯỜNG THU CHI»: công tắc thu_chi.mot_duong.v1 từ OFF sang ON, cho mọi công ty.
--
-- ĐIỀU KIỆN ÁP: web biết luật mới đã chạy trên production, và ba migration nền đã áp:
--   20261224204937 (lợi nhuận theo tháng phát sinh), 20261224204938 (một đường thu chi), 20261224204939 (bot theo một đường).
--
-- KHI BẬT, ĐỔI GÌ
--   Phiếu chi không còn bước Duyệt. Người giữ sổ lập phiếu kèm ảnh thì phiếu Đã chi ngay; phiếu máy sinh (hoa hồng, hoàn khách, phí định kỳ)
--   nằm ở Chưa chi, để trống sổ, tới khi người trả tiền chọn sổ, thêm ảnh và bấm Chi. Vượt mức chỉ cảnh báo và báo chủ.
--
-- CHẠY LẠI: thấy công tắc đang ON với đúng commit thì bỏ qua. Đã lùi về OFF thì ĐỪNG chạy lại tệp này, vì nó sẽ bật lại.
-- Restore Drill không có các hàm nền nên tệp dừng ở câu kiểm đầu tiên, chưa đổi gì.
-- LÙI: app_private.set_feature_route_v1(khoá, version, 'OFF', …), truyền đủ 14 tham số như lệnh bật bên dưới.
--   Phiếu đã sinh khi BẬT vẫn chi được khi TẮT, người chi phải có quyền duyệt và giữ sổ đó.
-- =============================================================================

BEGIN;

SET LOCAL lock_timeout = '15s';

SELECT set_config('ihomecrm.mdc_commit_sha', '0049ff101a7985e3fc26fb26efa2166a25bab3dd', true);

DO $bat$
DECLARE
  c_org   constant uuid := 'aaaa0000-0000-4000-8000-000000000001';
  c_khoa  constant text := 'thu_chi.mot_duong.v1';
  -- sha256 nội dung supabase/migrations/20261224204938_mot_duong_thu_chi.sql (LF, trùng migration-provenance.json).
  c_nen   constant text := 'f8e4789740db81b542ef9ef256dd60eaa3e3df4c5f57b2248bfe6813a4d5f1e4';
  c_duyet constant text := 'chủ duyệt plan Một đường thu chi 25/12/2026';
  v_sha   text := current_setting('ihomecrm.mdc_commit_sha', true);
  v_mw    text := 'MW-' || to_char(now() AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD"T"HH24:MI') || '-mot-duong-thu-chi';
  v_thieu text;
  v_actor uuid;
  v_ver   bigint;
  f       app_private.server_feature_flags%ROWTYPE;
BEGIN
  IF v_sha IS NULL OR v_sha !~ '^[0-9a-f]{40}$' OR c_nen !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Chưa điền commit web đang chạy hoặc sha256 của migration nền, xem đầu file.' USING ERRCODE = '55000';
  END IF;
  SELECT string_agg(x.ten, ', ' ORDER BY x.ten) INTO v_thieu
    FROM unnest(ARRAY[
      'public.thu_chi_chi_v1(jsonb)', 'public.thu_chi_chi_nhieu_v1(jsonb)', 'public.thu_chi_hoan_tac_v1(jsonb)',
      'public.thu_chi_huy_v1(jsonb)', 'public.thu_chi_thao_tac_v1(uuid[])', 'public.thu_chi_tra_luong_v1(jsonb)',
      'app_private.thu_chi_mot_duong_v1(uuid)',
      'app_private.ie_expense_pay_delta_ok_v1(public.income_expenses,public.income_expenses)',
      'app_private.salary_chan_hoa_hong_chua_chi_v1(uuid,date,jsonb)'
    ]) AS x(ten)
   WHERE to_regprocedure(x.ten) IS NULL;
  IF v_thieu IS NOT NULL THEN
    RAISE EXCEPTION 'Chưa áp đủ ba migration nền, thiếu: %', v_thieu USING ERRCODE = '55000';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.organizations o WHERE o.id = c_org) THEN
    RAISE NOTICE 'Không có công ty thật (database dùng một lần), bỏ qua.';
    RETURN;
  END IF;

  SELECT * INTO f FROM app_private.server_feature_flags WHERE feature_key = c_khoa FOR UPDATE;
  IF NOT FOUND OR f.force_freeze THEN
    RAISE EXCEPTION 'Công tắc % chưa có hoặc đang đóng băng.', c_khoa USING ERRCODE = '55000';
  END IF;
  IF f.mode = 'ON' AND f.commit_sha = v_sha THEN
    RETURN;  -- lượt hai
  END IF;
  IF f.mode <> 'OFF' THEN
    RAISE EXCEPTION 'Công tắc % phải đang OFF, thấy %.', c_khoa, f.mode USING ERRCODE = '55000';
  END IF;

  -- Người bật: tài khoản chủ công ty (vai TENANT_OWNER) kích hoạt sớm nhất.
  SELECT m.user_id INTO v_actor
    FROM public.organization_memberships m
    JOIN public.role_bindings rb ON rb.membership_id = m.id
    JOIN public.organization_roles r2 ON r2.id = rb.role_id AND r2.organization_id = m.organization_id
   WHERE m.organization_id = c_org AND m.status = 'ACTIVE' AND m.activated_at IS NOT NULL
     AND (m.valid_to IS NULL OR m.valid_to > now())
     AND (rb.valid_from IS NULL OR rb.valid_from <= now()) AND (rb.valid_to IS NULL OR rb.valid_to > now())
     AND r2.system_key = 'TENANT_OWNER' AND r2.status = 'ACTIVE'
   ORDER BY m.activated_at, m.user_id
   LIMIT 1;
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'Không tìm thấy tài khoản chủ công ty để ghi người bật.' USING ERRCODE = '55000';
  END IF;

  v_ver := app_private.set_feature_route_v1(c_khoa, f.config_version, 'ON', NULL, NULL, 0, 0, 0,
             v_sha, c_nen, v_mw, c_duyet, v_actor, 'Bật một đường thu chi cho mọi công ty');

  SELECT * INTO f FROM app_private.server_feature_flags WHERE feature_key = c_khoa;
  IF v_ver IS DISTINCT FROM f.config_version OR f.mode <> 'ON' OR f.commit_sha IS DISTINCT FROM v_sha
     OR NOT app_private.thu_chi_mot_duong_v1(c_org) THEN
    RAISE EXCEPTION 'Bật không thành: công tắc % chưa có hiệu lực.', c_khoa USING ERRCODE = '55000';
  END IF;
END
$bat$;

COMMIT;
