-- =============================================================================
-- LƯƠNG: NICK «CHỦ CÔNG TY» THẤY ĐÚNG SỐ NHƯ NICK QUẢN TRỊ
--
-- VÌ SAO
--   1. public.salary_work_ledger (bảng kê công việc tính thưởng) chỉ cho quản trị hệ thống xem cả đội; mọi người khác
--      bị ép về «việc của chính mình». Từ khi vai Chủ công ty tách khỏi quản trị (20260811030000) chủ mở trang Lương
--      thì bảng kê rỗng: thưởng việc, Chủ nhật / lễ và ký hợp đồng của mọi nhân viên bằng 0. Số chốt kỳ do màn hình
--      gửi lên, nên chủ bấm «Chốt kỳ» là chốt số thiếu.
--   2. Chủ công ty không đọc được hồ sơ của nhân viên hưởng lương, nên trang Lương chỉ còn biệt danh. Phiếu hoa hồng
--      chưa gắn quản lý được ghép theo tên người nhận: thiếu tên thì có thể ghép sót.
--
-- LÀM GÌ
--   1. Bảng kê: người gọi là Chủ công ty thì xem mọi nhân viên có cấu hình lương đang bật ở công ty mình, và chỉ những
--      việc, phiếu thu thuộc công ty đó. Công ty lấy từ app_private.my_company_owner_org_ids_v1() ở máy chủ, không nhận
--      từ người gọi. Nhân viên thường vẫn chỉ thấy của mình. Nhánh quản trị giữ nguyên. Luật thưởng không đổi.
--      Ngày lễ dò theo công ty của việc, không theo người thêm: trước đây chỉ ngày lễ do quản trị thêm mới được tính, ngày
--      lễ Chủ công ty thêm hiện trên màn Lương nhưng không ra phụ cấp.
--   2. Hồ sơ: thêm một policy CHỈ ĐỌC cho Chủ công ty, giới hạn ở người vừa có hồ sơ thuộc công ty vừa có cấu hình
--      lương ở công ty đó. Đường lùi: DROP POLICY profiles_company_owner_select ON public.profiles.
--
-- AN TOÀN CHẠY LẠI: ghim md5 thân trước và sau, thân lạ thì DỪNG, không đè; CREATE OR REPLACE giữ chữ ký và ACL.
-- KHÔNG sửa dòng dữ liệu nào.
-- =============================================================================

BEGIN;

SET LOCAL lock_timeout = '15s';

DO $ghim$
DECLARE v_md5 text;
BEGIN
  IF pg_catalog.to_regprocedure('app_private.my_company_owner_org_ids_v1()') IS NULL THEN
    RAISE EXCEPTION 'Thiếu app_private.my_company_owner_org_ids_v1' USING ERRCODE = '55000';
  END IF;
  SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_md5 FROM pg_catalog.pg_proc p
   WHERE p.oid = pg_catalog.to_regprocedure('public.salary_work_ledger(date,uuid)');
  IF v_md5 IS NULL OR v_md5 NOT IN ('871d1a5410449a380e26d4ae6338b85e', '792fe4e6272498f1921459a9013ec7ad') THEN
    RAISE EXCEPTION 'Thân salary_work_ledger không phải bản đã rà (đang có %), không đè', v_md5 USING ERRCODE = '55000';
  END IF;
END
$ghim$;

-- ---------------------------------------------------------------------------
-- 1. BẢNG KÊ CÔNG VIỆC
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.salary_work_ledger(p_period_month date, p_staff_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(staff_id uuid, item_type text, source_id uuid, occurred_date date, day_label text, content text, place text, job_type_name text, is_repair boolean, is_contract boolean, base_amount numeric, weekend_amount numeric, after_amount numeric, cash_amount numeric, has_photo boolean, bonus_amount numeric, reason text, excluded boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_owner   uuid;
  v_start   date;
  v_end     date;
  v_staff   uuid := p_staff_id;
  v_orgs    uuid[];  -- công ty mà người gọi là Chủ công ty; NULL = không lọc theo công ty (quản trị, hoặc chỉ xem của mình)
  v_rules   jsonb;
  v_weekend int[];
  v_cutoff  time;
  v_wk_day  numeric;
  v_photo   boolean;
BEGIN
  v_owner := (SELECT sa.user_id FROM public.super_admins sa ORDER BY sa.created_at LIMIT 1);
  IF NOT (public.is_admin() OR public.is_super_admin()) THEN
    v_orgs := ARRAY(SELECT app_private.my_company_owner_org_ids_v1());
    IF cardinality(v_orgs) = 0 THEN
      v_orgs  := NULL;
      v_staff := auth.uid();
    END IF;
  END IF;

  v_start := date_trunc('month', p_period_month)::date;
  v_end   := (v_start + INTERVAL '1 month - 1 day')::date;

  SELECT r.rules INTO v_rules FROM public.salary_bonus_rules r WHERE r.user_id = v_owner;
  v_rules   := COALESCE(v_rules, '{}'::jsonb);
  v_wk_day  := COALESCE((v_rules->>'weekendRepair')::numeric, 20000);
  v_cutoff  := COALESCE((v_rules->>'afterHourMark'), '18:00')::time;
  v_photo   := COALESCE((v_rules->>'requirePhoto')::boolean, false);
  SELECT COALESCE(array_agg((e)::int), ARRAY[0]) INTO v_weekend
  FROM jsonb_array_elements_text(COALESCE(v_rules->'weekendDays', '[0]'::jsonb)) e;

  RETURN QUERY
  -- (A) JOB: viec ky HD (is_contract) chi +thuong khi sau gio/CN-Le;
  --     viec co exclude_from_salary → van hien dong nhung thuong = 0
  SELECT
    j.assignee_id,
    'JOB'::text,
    j.id,
    public.vn_local_date(j.completion_time),
    CASE
      WHEN EXISTS (SELECT 1 FROM public.salary_holidays h WHERE h.organization_id = j.organization_id AND h.holiday_date = public.vn_local_date(j.completion_time)) THEN 'Lễ'
      WHEN public.vn_local_dow(j.completion_time) = ANY(v_weekend) THEN 'CN'
      ELSE ''
    END,
    j.title,
    COALESCE(b.code, b.name, '') || COALESCE(' · ' || r.name, ''),
    jt.name,
    COALESCE(jt.is_repair, false),
    COALESCE(jt.is_contract, false),
    COALESCE(jt.bonus_amount, 0),
    0::numeric,
    0::numeric,
    NULL::numeric,
    public.job_photo_ok(j.completion_attachments, j.attachments),
    CASE
      WHEN COALESCE(jt.counts_for_salary, true)
       AND NOT COALESCE(j.exclude_from_salary, false)
       AND (NOT v_photo OR public.job_photo_ok(j.completion_attachments, j.attachments))
       AND (NOT COALESCE(jt.is_contract, false)
            OR public.vn_local_time(j.completion_time) >= v_cutoff
            OR public.vn_local_dow(j.completion_time) = ANY(v_weekend)
            OR EXISTS (SELECT 1 FROM public.salary_holidays h WHERE h.organization_id = j.organization_id AND h.holiday_date = public.vn_local_date(j.completion_time)))
      THEN COALESCE(jt.bonus_amount, 0) ELSE 0
    END,
    COALESCE(jt.name, 'Việc'),
    COALESCE(j.exclude_from_salary, false)
  FROM public.jobs j
  JOIN public.job_types jt ON jt.id = j.job_type_id
  LEFT JOIN public.buildings b ON b.id = j.building_id
  LEFT JOIN public.rooms r ON r.id = j.room_id
  WHERE j.status = 'COMPLETED'
    AND COALESCE(jt.counts_for_salary, true)
    AND (COALESCE(jt.bonus_amount, 0) > 0 OR COALESCE(jt.is_repair, false))
    AND j.assignee_id IS NOT NULL
    AND (v_staff IS NOT NULL AND j.assignee_id = v_staff
         OR v_staff IS NULL AND j.assignee_id IN (SELECT c.staff_id FROM public.manager_salary_config c WHERE c.is_active
              AND CASE WHEN v_orgs IS NULL THEN c.user_id = v_owner ELSE c.organization_id = ANY (v_orgs) OR c.staff_id = auth.uid() END))
    AND (v_orgs IS NULL OR j.organization_id = ANY (v_orgs) OR j.assignee_id = auth.uid())
    AND public.vn_local_date(j.completion_time) BETWEEN v_start AND v_end

  UNION ALL
  -- (B) DAY_BONUS: viec bi loai-tru KHONG kich hoat phu cap CN/Le.
  --     Mỗi người mỗi ngày MỘT dòng, kể cả khi hôm đó làm ở hai công ty mà chỉ một công ty nghỉ lễ.
  SELECT
    d.staff_id, 'DAY_BONUS'::text, NULL::uuid, d.ld,
    CASE WHEN d.is_holiday THEN 'Lễ' ELSE 'CN' END,
    CASE WHEN d.is_holiday THEN 'Ngày lễ có làm việc' ELSE 'Chủ nhật có làm việc' END,
    ''::text, NULL::text, true, false, 0::numeric, v_wk_day, 0::numeric, NULL::numeric, NULL::boolean,
    v_wk_day, 'CN/Lễ có sửa chữa hoặc ký HĐ'::text, false
  FROM (
    SELECT
      j.assignee_id AS staff_id,
      public.vn_local_date(j.completion_time) AS ld,
      bool_or(EXISTS (SELECT 1 FROM public.salary_holidays h WHERE h.organization_id = j.organization_id AND h.holiday_date = public.vn_local_date(j.completion_time))) AS is_holiday
    FROM public.jobs j
    JOIN public.job_types jt ON jt.id = j.job_type_id
    WHERE j.status = 'COMPLETED'
      AND (COALESCE(jt.is_repair, false) OR COALESCE(jt.is_contract, false))
      AND NOT COALESCE(j.exclude_from_salary, false)
      AND j.assignee_id IS NOT NULL
      AND (v_staff IS NOT NULL AND j.assignee_id = v_staff
           OR v_staff IS NULL AND j.assignee_id IN (SELECT c.staff_id FROM public.manager_salary_config c WHERE c.is_active
                AND CASE WHEN v_orgs IS NULL THEN c.user_id = v_owner ELSE c.organization_id = ANY (v_orgs) OR c.staff_id = auth.uid() END))
      AND (v_orgs IS NULL OR j.organization_id = ANY (v_orgs) OR j.assignee_id = auth.uid())
      AND public.vn_local_date(j.completion_time) BETWEEN v_start AND v_end
      AND (public.vn_local_dow(j.completion_time) = ANY(v_weekend)
           OR EXISTS (SELECT 1 FROM public.salary_holidays h WHERE h.organization_id = j.organization_id AND h.holiday_date = public.vn_local_date(j.completion_time)))
    GROUP BY 1, 2
  ) d

  UNION ALL
  -- (D) CASH: thu tien mat — hien thi minh bach, KHONG thuong
  SELECT
    ie.salary_staff_id, 'CASH'::text, ie.id, ie.voucher_date,
    ''::text,
    'Thu tiền mặt' || COALESCE(' ' || r.name, ''),
    COALESCE(b.code, b.name, '') || COALESCE(' · ' || r.name, ''),
    NULL::text, false, false, 0::numeric, 0::numeric, 0::numeric, ie.total_amount, NULL::boolean,
    NULL::numeric, 'Không tính thưởng'::text, false
  FROM public.income_expenses ie
  LEFT JOIN public.rooms r ON r.id = ie.room_id
  LEFT JOIN public.buildings b ON b.id = ie.building_id
  WHERE ie.type = 'INCOME'
    AND ie.salary_role = 'CASH_COLLECTION'
    AND ie.deleted_at IS NULL
    AND ie.salary_staff_id IS NOT NULL
    AND (v_staff IS NULL OR ie.salary_staff_id = v_staff)
    AND (v_orgs IS NULL OR ie.organization_id = ANY (v_orgs) OR ie.salary_staff_id = auth.uid())
    AND ie.voucher_date BETWEEN v_start AND v_end;
END;
$function$;

-- ---------------------------------------------------------------------------
-- 2. TÊN NHÂN VIÊN HƯỞNG LƯƠNG
-- ---------------------------------------------------------------------------
-- Xét cả công ty ghi trên hồ sơ: chủ tự thêm được cấu hình lương, nên chỉ dựa vào cấu hình thì thêm một người ngoài
-- công ty là đọc được hồ sơ của họ.
DROP POLICY IF EXISTS profiles_company_owner_select ON public.profiles;
CREATE POLICY profiles_company_owner_select ON public.profiles AS PERMISSIVE FOR SELECT TO authenticated
  USING (organization_id IN (SELECT app_private.my_company_owner_org_ids_v1())
         AND EXISTS (SELECT 1 FROM public.manager_salary_config c
                      WHERE c.staff_id = profiles.id AND c.organization_id = profiles.organization_id));

-- ---------------------------------------------------------------------------
-- TỰ KIỂM
-- ---------------------------------------------------------------------------
DO $tu_kiem$
DECLARE r record;
BEGIN
  SELECT md5(replace(p.prosrc, chr(13), '')) AS md5, p.prosecdef, p.provolatile, p.proconfig,
         has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_goi,
         has_function_privilege('authenticated', p.oid, 'EXECUTE') AS nguoi_dung_goi
    INTO r
    FROM pg_catalog.pg_proc p
   WHERE p.oid = pg_catalog.to_regprocedure('public.salary_work_ledger(date,uuid)');
  IF r.md5 IS DISTINCT FROM '792fe4e6272498f1921459a9013ec7ad' THEN
    RAISE EXCEPTION 'Sau khi thay, thân salary_work_ledger không đúng bản mới (%)', r.md5 USING ERRCODE = '55000';
  END IF;
  IF NOT r.prosecdef OR r.provolatile <> 's' OR r.proconfig IS DISTINCT FROM ARRAY['search_path=public']
     OR r.anon_goi OR NOT r.nguoi_dung_goi THEN
    RAISE EXCEPTION 'salary_work_ledger lệch thuộc tính hoặc quyền gọi' USING ERRCODE = '55000';
  END IF;
END
$tu_kiem$;

COMMIT;
