-- =============================================================================
-- LƯƠNG: CHỈ QUẢN TRỊ HỆ THỐNG VÀ CHỦ CÔNG TY GHI ĐƯỢC BẢNG LUẬT LƯƠNG, CỔ ĐÔNG VÀ LƯƠNG ĐIỀU HÀNH
--
-- VÌ SAO
--   Tám bảng dưới đây dùng chung một luật ghi: «dòng mang tên mình thì ghi được» (auth.uid() = user_id). Dòng ghi vào lại
--   có hiệu lực cho CẢ công ty: máy chủ đọc theo công ty, không theo người ghi. Một nhân viên gọi thẳng API là tự chèn
--   được bộ luật lương mới (hàm tính lấy dòng sửa sau cùng), tự ghi tỷ lệ cổ đông hay mức lương điều hành cho mình.
--   Trang web không mở các màn đó cho nhân viên, nhưng máy chủ không chặn.
--
-- LÀM GÌ
--   1. salary_bonus_rules, salary_holidays, shareholders, building_shareholders, profit_managers, profit_manager_salaries,
--      profit_manager_salary_buildings: ghi được là quản trị hệ thống, hoặc Chủ công ty của đúng công ty ghi trên dòng.
--      Cùng khuôn với salary_adjustments (20261225071345).
--   2. salary_work_ledger_snapshot (bảng kê đóng băng lúc chốt kỳ): như trên, thêm điều kiện dòng do chính chủ đứng tên,
--      cùng khuôn với salary_monthly. Bảng kê của kỳ đã chốt chỉ đổi qua hàm chốt và mở khoá kỳ (SECURITY DEFINER, không
--      đi qua luật này), không sửa thẳng được.
--   Quyền ĐỌC không đổi: Chủ công ty và người có tên trên dòng vẫn đọc qua các policy SELECT riêng.
--
-- ĐƯỜNG LÙI: ALTER POLICY từng tên về USING/WITH CHECK (auth.uid() = user_id OR (SELECT public.is_admin()) OR (SELECT public.is_super_admin())).
-- AN TOÀN CHẠY LẠI: chỉ nhận luật cũ đã rà hoặc luật mới; gặp luật lạ thì DỪNG, không đè. KHÔNG sửa dòng dữ liệu nào.
-- =============================================================================

BEGIN;

SET LOCAL lock_timeout = '15s';

DO $ghim$
DECLARE r record; v_u text; v_c text; v_dang text;
  c_cu   constant text := '((auth.uid()=user_id)OR(SELECTis_admin()ASis_admin)OR(SELECTis_super_admin()ASis_super_admin))';
  c_moi  constant text := '((SELECTis_super_admin()ASis_super_admin)OR(organization_idIN(SELECTapp_private.my_company_owner_org_ids_v1()ASmy_company_owner_org_ids_v1)))';
  c_kyte constant text := '((SELECTis_super_admin()ASis_super_admin)OR((auth.uid()=user_id)AND(organization_idIN(SELECTapp_private.my_company_owner_org_ids_v1()ASmy_company_owner_org_ids_v1))))';
BEGIN
  IF pg_catalog.to_regprocedure('app_private.my_company_owner_org_ids_v1()') IS NULL THEN
    RAISE EXCEPTION 'Thiếu app_private.my_company_owner_org_ids_v1' USING ERRCODE = '55000';
  END IF;
  FOR r IN SELECT * FROM (VALUES
    ('salary_bonus_rules', 'sbr_owner_all', c_moi), ('salary_holidays', 'sh_owner_all', c_moi), ('salary_work_ledger_snapshot', 'sws_owner_all', c_kyte),
    ('shareholders', 'shareholders_owner_all', c_moi), ('building_shareholders', 'bldg_sh_owner_all', c_moi),
    ('profit_managers', 'profit_managers_owner_all', c_moi), ('profit_manager_salaries', 'pms_owner_all', c_moi),
    ('profit_manager_salary_buildings', 'pmsb_owner_all', c_moi)) AS t(bang, luat, moi)
  LOOP
    SELECT replace(regexp_replace(p.qual, '\s', '', 'g'), 'public.', ''), replace(regexp_replace(p.with_check, '\s', '', 'g'), 'public.', ''),
           concat_ws(' ', p.cmd, p.permissive, p.roles::text)
      INTO v_u, v_c, v_dang
      FROM pg_catalog.pg_policies p WHERE p.schemaname = 'public' AND p.tablename = r.bang AND p.policyname = r.luat;
    IF v_dang IS DISTINCT FROM 'ALL PERMISSIVE {authenticated}' OR v_u IS DISTINCT FROM v_c OR v_u NOT IN (c_cu, r.moi) THEN
      RAISE EXCEPTION 'Luật % của % không phải bản đã rà (%, %), không đè', r.luat, r.bang, v_dang, v_u USING ERRCODE = '55000';
    END IF;
  END LOOP;
END
$ghim$;

-- ---------------------------------------------------------------------------
-- 1. LUẬT LƯƠNG VÀ NGÀY LỄ
-- ---------------------------------------------------------------------------
ALTER POLICY sbr_owner_all ON public.salary_bonus_rules
  USING ((SELECT public.is_super_admin()) OR organization_id IN (SELECT app_private.my_company_owner_org_ids_v1()))
  WITH CHECK ((SELECT public.is_super_admin()) OR organization_id IN (SELECT app_private.my_company_owner_org_ids_v1()));

ALTER POLICY sh_owner_all ON public.salary_holidays
  USING ((SELECT public.is_super_admin()) OR organization_id IN (SELECT app_private.my_company_owner_org_ids_v1()))
  WITH CHECK ((SELECT public.is_super_admin()) OR organization_id IN (SELECT app_private.my_company_owner_org_ids_v1()));

-- ---------------------------------------------------------------------------
-- 2. BẢNG KÊ ĐÓNG BĂNG CỦA KỲ ĐÃ CHỐT
-- ---------------------------------------------------------------------------
ALTER POLICY sws_owner_all ON public.salary_work_ledger_snapshot
  USING ((SELECT public.is_super_admin()) OR (auth.uid() = user_id AND organization_id IN (SELECT app_private.my_company_owner_org_ids_v1())))
  WITH CHECK ((SELECT public.is_super_admin()) OR (auth.uid() = user_id AND organization_id IN (SELECT app_private.my_company_owner_org_ids_v1())));

-- ---------------------------------------------------------------------------
-- 3. CỔ ĐÔNG, TỶ LỆ VÀ LƯƠNG ĐIỀU HÀNH (vào lương qua phần đầu tư, vào lợi nhuận lúc chốt tháng)
-- ---------------------------------------------------------------------------
ALTER POLICY shareholders_owner_all ON public.shareholders
  USING ((SELECT public.is_super_admin()) OR organization_id IN (SELECT app_private.my_company_owner_org_ids_v1()))
  WITH CHECK ((SELECT public.is_super_admin()) OR organization_id IN (SELECT app_private.my_company_owner_org_ids_v1()));

ALTER POLICY bldg_sh_owner_all ON public.building_shareholders
  USING ((SELECT public.is_super_admin()) OR organization_id IN (SELECT app_private.my_company_owner_org_ids_v1()))
  WITH CHECK ((SELECT public.is_super_admin()) OR organization_id IN (SELECT app_private.my_company_owner_org_ids_v1()));

ALTER POLICY profit_managers_owner_all ON public.profit_managers
  USING ((SELECT public.is_super_admin()) OR organization_id IN (SELECT app_private.my_company_owner_org_ids_v1()))
  WITH CHECK ((SELECT public.is_super_admin()) OR organization_id IN (SELECT app_private.my_company_owner_org_ids_v1()));

ALTER POLICY pms_owner_all ON public.profit_manager_salaries
  USING ((SELECT public.is_super_admin()) OR organization_id IN (SELECT app_private.my_company_owner_org_ids_v1()))
  WITH CHECK ((SELECT public.is_super_admin()) OR organization_id IN (SELECT app_private.my_company_owner_org_ids_v1()));

ALTER POLICY pmsb_owner_all ON public.profit_manager_salary_buildings
  USING ((SELECT public.is_super_admin()) OR organization_id IN (SELECT app_private.my_company_owner_org_ids_v1()))
  WITH CHECK ((SELECT public.is_super_admin()) OR organization_id IN (SELECT app_private.my_company_owner_org_ids_v1()));

-- ---------------------------------------------------------------------------
-- TỰ KIỂM: không còn luật ghi nào trên tám bảng bỏ qua vai Chủ công ty
-- ---------------------------------------------------------------------------
DO $tu_kiem$
DECLARE v_ho text;
BEGIN
  SELECT string_agg(p.tablename || '.' || p.policyname, ', ') INTO v_ho
    FROM pg_catalog.pg_policies p
   WHERE p.schemaname = 'public' AND p.permissive = 'PERMISSIVE' AND p.cmd <> 'SELECT'
     AND p.tablename IN ('salary_bonus_rules', 'salary_holidays', 'salary_work_ledger_snapshot', 'shareholders', 'building_shareholders',
                         'profit_managers', 'profit_manager_salaries', 'profit_manager_salary_buildings')
     AND (COALESCE(p.qual, p.with_check) !~ 'my_company_owner_org_ids_v1' OR COALESCE(p.with_check, p.qual) !~ 'my_company_owner_org_ids_v1');
  IF v_ho IS NOT NULL THEN
    RAISE EXCEPTION 'Còn luật ghi chưa xét vai Chủ công ty: %', v_ho USING ERRCODE = '55000';
  END IF;
END
$tu_kiem$;

COMMIT;
