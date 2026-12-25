-- =============================================================================
-- Cài đặt cảnh báo thu chi: loại cảnh báo nào bật, ai nhận tin; và cờ «phiếu có cảnh báo» cho bộ lọc trang Thu chi.
--
-- LUẬT
--   * Cảnh báo chỉ để biết, không bao giờ chặn ghi phiếu.
--   * Công ty chưa cài gì thì mọi thứ như trước: hai loại cùng bật, người duyệt của toà và chủ công ty nhận tin.
--   * Tắt một loại: lần chi sau đó không ghi dòng cảnh báo loại ấy và không gửi tin. Cảnh báo cũ giữ nguyên.
--   * Ai nhận: chủ công ty luôn nhận. Người có quyền duyệt ở toà thì nhận, trừ người chủ đã TẮT (khong_nhan). Người không có
--     quyền duyệt thì không nhận, trừ người chủ BẬT THÊM (nhan_them). Chỉ lưu phần chủ đổi so với mặc định, nên người mới
--     được giao quyền duyệt vẫn tự nhận tin. Phiếu lương và phiếu có hạng mục hạn chế vẫn chỉ báo chủ.
--   * Mức tiền vẫn ở ie_auto_approve_config.threshold, đọc ghi bằng get/set_ie_auto_approve_threshold_v1 như cũ.
--
-- LÙI LẠI: chạy lại thân app_private.thu_chi_ghi_canh_bao_v1 của 20261224204938; bốn cột mới và ba hàm mới để yên là vô hại.
-- Chạy được hai lượt liền nhau.
-- =============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE app_private.ie_auto_approve_config
  ADD COLUMN IF NOT EXISTS bao_vuot_muc boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS bao_hoa_hong boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS khong_nhan   uuid[]  NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS nhan_them    uuid[]  NOT NULL DEFAULT '{}';
COMMENT ON COLUMN app_private.ie_auto_approve_config.bao_vuot_muc IS 'Cảnh báo khoản chi vượt mức tiền hoặc vượt cam kết chi.';
COMMENT ON COLUMN app_private.ie_auto_approve_config.bao_hoa_hong IS 'Cảnh báo hoa hồng do người không phải chủ công ty chi.';
COMMENT ON COLUMN app_private.ie_auto_approve_config.khong_nhan IS 'Người có quyền duyệt mà chủ đã tắt nhận tin cảnh báo.';
COMMENT ON COLUMN app_private.ie_auto_approve_config.nhan_them IS 'Người không có quyền duyệt mà chủ bật thêm cho nhận tin cảnh báo.';

-- ---------------------------------------------------------------------------
-- Ghi cảnh báo của một lần chi: thêm phần đọc cài đặt, phần còn lại giữ nguyên thân của 20261224204938.
-- ---------------------------------------------------------------------------
DO $ghim$
DECLARE
  v_md5 text;
BEGIN
  SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_md5
    FROM pg_proc p WHERE p.oid = 'app_private.thu_chi_ghi_canh_bao_v1(uuid, uuid, uuid)'::regprocedure;
  IF v_md5 NOT IN ('5a6758c225453d8acc964ad02ac69f8a', '0e28413190e146b9947b8ddb7a78bdf1') THEN
    RAISE EXCEPTION 'cai_dat_canh_bao_thu_chi: thân thu_chi_ghi_canh_bao_v1 không phải bản đã biết (%)', v_md5;
  END IF;
END
$ghim$;

CREATE OR REPLACE FUNCTION app_private.thu_chi_ghi_canh_bao_v1(p_voucher uuid, p_posting uuid, p_actor uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_ie     public.income_expenses;
  v_nguon  text;
  v_quyen  boolean;
  v_cd     app_private.ie_auto_approve_config;
  v_kq     jsonb;
  v_ly_do  text;
  v_ma     text;
  v_chu    text;
  v_so     text;
  v_ten    text;
  v_nhan   uuid[];
  v_u      uuid;
  v_dot    text := pg_current_xact_id()::text;
  v_trong  boolean;
  v_day    boolean;
  v_tb     public.notifications;
  v_n      integer;
  v_tong   numeric;
  v_nho    jsonb := COALESCE(NULLIF(current_setting('ihome.thu_chi_bao_ai', true), ''), '{}')::jsonb;
  v_o      text;
BEGIN
  SELECT * INTO v_ie FROM public.income_expenses WHERE id = p_voucher;
  IF NOT FOUND OR v_ie.type <> 'EXPENSE' THEN RETURN '[]'::jsonb; END IF;
  v_nguon := COALESCE(v_ie.system_source, '');
  IF v_nguon LIKE 'handover.%' OR v_nguon LIKE 'profit.%' OR v_nguon LIKE 'invoice.collection%' THEN RETURN '[]'::jsonb; END IF;

  -- Chủ công ty tự chi thì không phải báo ai; khoản vượt trần vẫn ghi trên phiếu. Quản lý có quyền duyệt vẫn là người
  -- chi hộ, nên vẫn báo.
  v_quyen := COALESCE(public.is_super_admin(), false)
             OR COALESCE(app_private.ie_actor_is_company_owner_v1(v_ie.organization_id, p_actor), false);
  -- Cài đặt cảnh báo của công ty (trang Cài đặt, mục Thu chi). Chưa cài thì mọi loại đều bật.
  SELECT * INTO v_cd FROM app_private.ie_auto_approve_config c WHERE c.organization_id = v_ie.organization_id;
  IF v_nguon = 'contract.commission' OR v_ie.commission_kind IS NOT NULL THEN
    IF v_quyen OR NOT COALESCE(v_cd.bao_hoa_hong, true) THEN RETURN '[]'::jsonb; END IF;
    v_ma := 'HOA_HONG';
    v_chu := 'Hoa hồng do người giữ sổ chi, không phải chủ công ty.';
  ELSIF COALESCE(v_cd.bao_vuot_muc, true) THEN
    IF app_private.spend_route_v1(v_ie.organization_id) = 'CANONICAL' THEN
      v_kq := app_private.ie_spend_decide_v1(app_private.ie_spend_facts_v1(
                v_ie.organization_id, v_ie.building_id, 'EXPENSE', 'thu_chi.chi.v1', v_ie.system_source, v_ie.account_id,
                v_ie.voucher_date, app_private.spend_lines_of_voucher_v1(p_voucher), p_voucher, false, NULL));
      v_ly_do := v_kq->>'reason';
      IF COALESCE((v_kq->>'all_switched')::boolean, false) AND v_ly_do IN ('OVER_COMMITMENT', 'NO_COMMITMENT', 'OVER_CEILING', 'NO_CEILING') THEN
        v_ma := 'VUOT_MUC';
        v_chu := upper(left(app_private.spend_reason_vi_v1(v_ly_do), 1)) || substr(app_private.spend_reason_vi_v1(v_ly_do), 2) || '.';
      END IF;
    END IF;
    IF v_ma IS NULL AND NOT v_quyen THEN
      IF v_cd.threshold IS NOT NULL AND v_ie.total_amount >= v_cd.threshold THEN
        v_ma := 'VUOT_MUC';
        v_chu := format('Khoản chi từ mức %s trở lên.', app_private.thu_chi_tien_v1(v_cd.threshold));
      END IF;
    END IF;
  END IF;
  IF v_ma IS NULL THEN RETURN '[]'::jsonb; END IF;
  INSERT INTO app_private.thu_chi_canh_bao (organization_id, voucher_id, posting_id, ma, noi_dung, so_tien, nguoi_chi)
  VALUES (v_ie.organization_id, p_voucher, p_posting, v_ma, v_chu, v_ie.total_amount, p_actor)
  ON CONFLICT (posting_id, ma) DO NOTHING;

  -- Gửi tin hỏng thì vẫn giữ dòng cảnh báo trên phiếu.
  BEGIN
    IF NOT v_quyen THEN
      SELECT a.name INTO v_so FROM public.accounts a WHERE a.id = v_ie.account_id;
      v_ten := COALESCE(app_private.notif_actor_label_v1(p_actor), 'Một người giữ sổ');
      -- Phiếu lương và phiếu có hạng mục hạn chế: chỉ báo chủ công ty.
      -- Chi cả loạt thì danh sách người nhận của một toà chỉ tính một lần trong giao dịch.
      v_o := concat_ws(':', v_dot, p_actor, v_ie.building_id, (v_ie.salary_staff_id IS NOT NULL OR COALESCE(v_ie.has_restricted_item, false)));
      IF v_nho ? v_o THEN
        SELECT COALESCE(array_agg(x.value::uuid), '{}') INTO v_nhan FROM jsonb_array_elements_text(v_nho->v_o) x(value);
      ELSE
        v_nhan := CASE WHEN v_ie.salary_staff_id IS NOT NULL OR COALESCE(v_ie.has_restricted_item, false) THEN '{}'::uuid[]
                       -- Người duyệt trừ người chủ đã tắt, cộng người chủ bật thêm. Chủ công ty nối vào ở dưới nên luôn nhận.
                       ELSE ARRAY(SELECT u.uid FROM unnest(app_private.ie_approver_ids_v1(v_ie.organization_id, v_ie.building_id, ARRAY[p_actor])) u(uid)
                                   WHERE u.uid <> ALL (COALESCE(v_cd.khong_nhan, '{}'))
                                  UNION
                                  SELECT m.user_id FROM public.organization_memberships m
                                   WHERE m.organization_id = v_ie.organization_id AND m.status = 'ACTIVE' AND m.user_id <> p_actor
                                     AND m.user_id = ANY (COALESCE(v_cd.nhan_them, '{}'))) END;
        SELECT COALESCE(array_agg(DISTINCT x.uid), '{}') INTO v_nhan
          FROM (SELECT unnest(v_nhan) AS uid
                UNION
                SELECT m.user_id FROM public.organization_memberships m
                 WHERE m.organization_id = v_ie.organization_id AND m.status = 'ACTIVE' AND m.user_id <> p_actor
                   AND app_private.ie_actor_is_company_owner_v1(v_ie.organization_id, m.user_id)) x
         WHERE x.uid IS NOT NULL;
        PERFORM set_config('ihome.thu_chi_bao_ai', (v_nho || jsonb_build_object(v_o, to_jsonb(v_nhan)))::text, true);
      END IF;
      FOREACH v_u IN ARRAY v_nhan LOOP
        SELECT g.g_in_app, g.g_push INTO v_trong, v_day FROM app_private.notify_gate_v1(v_u, v_ie.organization_id, 'E1', v_ie.total_amount) g;
        CONTINUE WHEN NOT COALESCE(v_trong, true);
        -- Chi nhiều phiếu trong một lần bấm thì gộp thành một tin.
        SELECT * INTO v_tb FROM public.notifications n
         WHERE n.user_id = v_u AND n.metadata->>'event' = 'THU_CHI_CANH_BAO' AND n.metadata->>'batch' = v_dot LIMIT 1;
        IF NOT FOUND THEN
          INSERT INTO public.notifications (user_id, organization_id, type, channel, status, subject, content, metadata, push_state)
          VALUES (v_u, v_ie.organization_id, 'APPROVAL_RESULT', 'IN_APP', 'PENDING',
            CASE WHEN v_ma = 'HOA_HONG' THEN 'Hoa hồng vừa được chi' ELSE 'Vừa có khoản chi vượt mức' END,
            format('%s chi %s từ sổ «%s»: %s. %s', v_ten, app_private.thu_chi_tien_v1(v_ie.total_amount), COALESCE(v_so, 'không rõ'),
                   concat_ws(' ', v_ie.code, left(v_ie.name, 80)), v_chu),
            jsonb_build_object('event', 'THU_CHI_CANH_BAO', 'batch', v_dot, 'count', 1, 'amount', v_ie.total_amount,
              'voucher_ids', jsonb_build_array(p_voucher), 'code', v_ie.code, 'warning', v_ma,
              'url', '/income-expense/voucher/' || p_voucher::text, 'actor_id', p_actor),
            CASE WHEN COALESCE(v_day, true) THEN 'QUEUED' ELSE 'SKIPPED' END);
        ELSE
          v_n := COALESCE((v_tb.metadata->>'count')::integer, 1) + 1;
          v_tong := COALESCE((v_tb.metadata->>'amount')::numeric, 0) + v_ie.total_amount;
          UPDATE public.notifications n
             SET subject = 'Vừa có các khoản chi cần xem lại',
                 content = format('%s chi %s phiếu cần xem lại từ sổ «%s», tổng %s.', v_ten, v_n, COALESCE(v_so, 'không rõ'), app_private.thu_chi_tien_v1(v_tong)),
                 metadata = n.metadata || jsonb_build_object('count', v_n, 'amount', v_tong, 'url', '/income-expense',
                              'voucher_ids', (n.metadata->'voucher_ids') || to_jsonb(p_voucher))
           WHERE n.id = v_tb.id;
        END IF;
      END LOOP;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'thu_chi_ghi_canh_bao_v1: không gửi được tin về phiếu %: % %', p_voucher, SQLSTATE, SQLERRM;
  END;
  RETURN jsonb_build_array(jsonb_build_object('code', v_ma, 'text', v_chu));
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'thu_chi_ghi_canh_bao_v1: bỏ qua cảnh báo của phiếu %: % %', p_voucher, SQLSTATE, SQLERRM;
  RETURN '[]'::jsonb;
END
$function$;
REVOKE ALL ON FUNCTION app_private.thu_chi_ghi_canh_bao_v1(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Đọc và lưu cài đặt: chỉ chủ công ty và super admin.
-- ---------------------------------------------------------------------------
-- VOLATILE: phép xét quyền duyệt bên trong khoá dòng công ty (FOR SHARE).
CREATE OR REPLACE FUNCTION public.thu_chi_canh_bao_cai_dat_v1(p_organization_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path TO ''
AS $fn$
DECLARE
  v_actor uuid := app_private.current_uid_v1();
  v_cd    app_private.ie_auto_approve_config;
BEGIN
  IF v_actor IS NULL OR p_organization_id IS NULL
     OR NOT (COALESCE(public.is_super_admin(), false)
             OR COALESCE(app_private.ie_actor_is_company_owner_v1(p_organization_id, v_actor), false)) THEN
    RAISE EXCEPTION 'Chỉ chủ công ty xem và đổi được cài đặt cảnh báo.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_cd FROM app_private.ie_auto_approve_config c WHERE c.organization_id = p_organization_id;
  RETURN jsonb_build_object(
    'overLimit', COALESCE(v_cd.bao_vuot_muc, true),
    'commission', COALESCE(v_cd.bao_hoa_hong, true),
    -- Mọi thành viên trừ chủ công ty (chủ luôn nhận). canApprove: có quyền duyệt ở ít nhất một toà.
    'people', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'userId', x.user_id, 'name', x.ten, 'canApprove', x.duyet,
               'receives', CASE WHEN x.duyet THEN x.user_id <> ALL (COALESCE(v_cd.khong_nhan, '{}'))
                                ELSE x.user_id = ANY (COALESCE(v_cd.nhan_them, '{}')) END)
             ORDER BY x.duyet DESC, x.ten, x.user_id)
        FROM (SELECT DISTINCT ON (m.user_id) m.user_id, COALESCE(NULLIF(btrim(p.full_name), ''), 'Chưa có tên') AS ten,
                     EXISTS (SELECT 1 FROM public.buildings b
                              WHERE b.organization_id = p_organization_id AND b.deleted_at IS NULL
                                AND (SELECT a.allowed FROM app_private.authorize_tenant_action_v3(
                                       m.user_id, p_organization_id, 'income_expenses.approve', b.id, NULL) a)) AS duyet
                FROM public.organization_memberships m
                LEFT JOIN public.profiles p ON p.id = m.user_id
               WHERE m.organization_id = p_organization_id AND m.status = 'ACTIVE'
                 AND NOT app_private.ie_actor_is_company_owner_v1(p_organization_id, m.user_id)
               ORDER BY m.user_id) x), '[]'::jsonb));
END
$fn$;
REVOKE ALL ON FUNCTION public.thu_chi_canh_bao_cai_dat_v1(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.thu_chi_canh_bao_cai_dat_v1(uuid) TO authenticated;

-- Đặt cả bốn giá trị một lượt, nên gửi lại cho cùng kết quả. p_muted: người duyệt bị tắt; p_extra: người khác được bật thêm.
-- Người ngoài công ty và chủ công ty bị bỏ qua.
CREATE OR REPLACE FUNCTION public.thu_chi_canh_bao_dat_v1(
  p_organization_id uuid, p_over_limit boolean, p_commission boolean, p_muted uuid[], p_extra uuid[])
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path TO ''
AS $fn$
DECLARE
  v_actor uuid := app_private.current_uid_v1();
  v_tat   uuid[];
  v_them  uuid[];
BEGIN
  IF v_actor IS NULL OR p_organization_id IS NULL
     OR NOT (COALESCE(public.is_super_admin(), false)
             OR COALESCE(app_private.ie_actor_is_company_owner_v1(p_organization_id, v_actor), false)) THEN
    RAISE EXCEPTION 'Chỉ chủ công ty xem và đổi được cài đặt cảnh báo.' USING ERRCODE = '42501';
  END IF;
  IF p_over_limit IS NULL OR p_commission IS NULL OR p_muted IS NULL OR p_extra IS NULL THEN
    RAISE EXCEPTION 'Thiếu cài đặt cảnh báo.' USING ERRCODE = '22023';
  END IF;
  SELECT COALESCE(array_agg(DISTINCT m.user_id ORDER BY m.user_id) FILTER (WHERE m.user_id = ANY (p_muted)), '{}'),
         COALESCE(array_agg(DISTINCT m.user_id ORDER BY m.user_id) FILTER (WHERE m.user_id = ANY (p_extra) AND m.user_id <> ALL (p_muted)), '{}')
    INTO v_tat, v_them
    FROM public.organization_memberships m
   WHERE m.organization_id = p_organization_id AND m.status = 'ACTIVE'
     AND NOT app_private.ie_actor_is_company_owner_v1(p_organization_id, m.user_id);
  INSERT INTO app_private.ie_auto_approve_config AS c (organization_id, bao_vuot_muc, bao_hoa_hong, khong_nhan, nhan_them, updated_by, updated_at)
  VALUES (p_organization_id, p_over_limit, p_commission, v_tat, v_them, v_actor, now())
  ON CONFLICT (organization_id) DO UPDATE
    SET bao_vuot_muc = EXCLUDED.bao_vuot_muc, bao_hoa_hong = EXCLUDED.bao_hoa_hong, khong_nhan = EXCLUDED.khong_nhan,
        nhan_them = EXCLUDED.nhan_them, updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at
    WHERE (c.bao_vuot_muc, c.bao_hoa_hong, c.khong_nhan, c.nhan_them)
          IS DISTINCT FROM (EXCLUDED.bao_vuot_muc, EXCLUDED.bao_hoa_hong, EXCLUDED.khong_nhan, EXCLUDED.nhan_them);
  RETURN jsonb_build_object('overLimit', p_over_limit, 'commission', p_commission, 'muted', to_jsonb(v_tat), 'extra', to_jsonb(v_them));
END
$fn$;
REVOKE ALL ON FUNCTION public.thu_chi_canh_bao_dat_v1(uuid, boolean, boolean, uuid[], uuid[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.thu_chi_canh_bao_dat_v1(uuid, boolean, boolean, uuid[], uuid[]) TO authenticated;

-- ---------------------------------------------------------------------------
-- Bộ lọc «Có cảnh báo»: cột tính của income_expenses, để danh sách lọc và phân trang ngay ở máy chủ
-- (…?thu_chi_co_canh_bao_v1=is.true). Cùng nghĩa với dấu cảnh báo trên dòng phiếu (thu_chi_thao_tac_v1): chỉ tính lần chi
-- đang còn trong sổ, hoàn tác rồi thì thôi. Dòng phiếu đã qua RLS của income_expenses trước khi tới đây; phép so công ty
-- chặn việc gọi thẳng hàm với một dòng tự dựng.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.thu_chi_co_canh_bao_v1(public.income_expenses)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $fn$
  SELECT EXISTS (
    SELECT 1 FROM app_private.thu_chi_canh_bao c
     WHERE c.posting_id = $1.active_posting_id_v2 AND c.voucher_id = $1.id
       AND c.organization_id = ANY (public.my_org_ids()))
$fn$;
REVOKE ALL ON FUNCTION public.thu_chi_co_canh_bao_v1(public.income_expenses) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.thu_chi_co_canh_bao_v1(public.income_expenses) TO authenticated;

-- ---------------------------------------------------------------------------
-- Tự kiểm.
-- ---------------------------------------------------------------------------
DO $kiem$
BEGIN
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p
       WHERE p.oid = 'app_private.thu_chi_ghi_canh_bao_v1(uuid, uuid, uuid)'::regprocedure) <> '0e28413190e146b9947b8ddb7a78bdf1' THEN
    RAISE EXCEPTION 'cai_dat_canh_bao_thu_chi: thân thu_chi_ghi_canh_bao_v1 sau khi thay không đúng';
  END IF;
  IF has_function_privilege('authenticated', 'app_private.thu_chi_ghi_canh_bao_v1(uuid, uuid, uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.thu_chi_canh_bao_cai_dat_v1(uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.thu_chi_canh_bao_dat_v1(uuid, boolean, boolean, uuid[], uuid[])', 'EXECUTE')
     OR has_function_privilege('anon', 'public.thu_chi_co_canh_bao_v1(public.income_expenses)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.thu_chi_co_canh_bao_v1(public.income_expenses)', 'EXECUTE') THEN
    RAISE EXCEPTION 'cai_dat_canh_bao_thu_chi: quyền của hàm chưa đúng';
  END IF;
END
$kiem$;

COMMIT;
