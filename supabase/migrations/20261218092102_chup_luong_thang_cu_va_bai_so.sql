-- =============================================================================
-- Bảng chụp lương tháng cũ + bài so giữ cách tính cũ (dự án «Hôm nay», mục 4.1).
--
-- VÌ SAO. Số chuyên cần + thưởng chuỗi của một tháng CHƯA khoá được tính lại mỗi lần mở
-- màn lương (`public.v5_month_money_bulk` → `app_private.v5_month_money_for_user_v1`),
-- theo cấu hình lương HIỆN TẠI của công ty. Đo production (chỉ đọc) 18/12/2026: chỉ tháng
-- 05/2026 đã khoá trong `salary_monthly`; 06 đến 10/2026 có dòng DRAFT, 11 và 12/2026 chưa
-- có dòng. Đổi công thức (đợt 6) hay đổi cấu hình lúc này sẽ làm đổi số của các tháng đã
-- qua mà không ai thấy. File này cho máy chủ:
--   1. Chụp: lưu nguyên kết quả của hàm tính cho từng người, từng tháng, vào bảng riêng
--      trong `app_private`. Chụp lại cùng tháng KHÔNG ghi đè: thêm bản mới có số thứ tự.
--   2. So: tính lại bây giờ và so với bản chụp mới nhất. Không lệch thì 0 dòng.
--   3. Một RPC cho chủ công ty đọc KẾT QUẢ SO (số người lệch, ai lệch, khoá nào lệch),
--      không trả số tiền.
--
-- VÌ SAO GỌI HÀM LÕI, KHÔNG GỌI `v5_month_money_bulk`. Hàm bulk đòi JWT người dùng
-- (`auth.uid()` NULL ⇒ 42501) và bỏ qua người mà người gọi không được xem, nên không chạy
-- được ở lane/máy chủ. Thân bulk (md5 51f7b4b3…, đã so production 18/12) chỉ là
-- `jsonb_object_agg(user, app_private.v5_month_money_for_user_v1(user, month))` lọc theo
-- quyền: giá trị của từng người TRÙNG ĐÚNG giá trị hàm lõi. Bài PGlite kiểm điều đó.
--
-- NGƯỜI ĐƯỢC CHỤP của một (công ty, tháng): người có `manager_salary_config` đang bật và
-- hiệu lực tại ngày đầu tháng (đúng bộ lọc của màn lương, `useManagerSalary.ts`), HỢP với
-- người đã có dòng `salary_monthly` của tháng đó.
--
-- KHÔNG làm ở đây: không chụp tháng nào, không khoá tháng nào (đó là ghi production, chờ
-- chủ đồng ý), không đổi công thức lương, không đổi `lock_salary_month_v2`.
--
-- Idempotent: IF NOT EXISTS, CREATE OR REPLACE, trigger/policy tạo lại có điều kiện.
-- Không DROP bảng, không xoá dữ liệu.
-- =============================================================================

BEGIN;
SET LOCAL lock_timeout = '15s';

DO $requires$
DECLARE
  v_sig text;
BEGIN
  FOREACH v_sig IN ARRAY ARRAY[
    'app_private.v5_month_money_for_user_v1(uuid,date)',
    'app_private.v5_salary_org_of_user_v1(uuid)',
    'app_private.v5_salary_config_for_org_v1(uuid)',
    'app_private.v5_n_chuan_for_org_v1(date,uuid,uuid)',
    'app_private.vn_workdays_for_org_v1(date,uuid)',
    'app_private.staff_day_viewer_org_v1(uuid)',
    'public.is_super_admin()',
    'public.sandbox_org_ids()'
  ] LOOP
    IF to_regprocedure(v_sig) IS NULL THEN
      RAISE EXCEPTION 'salary_snapshot_requires_missing: %', v_sig USING ERRCODE = '55000';
    END IF;
  END LOOP;
  IF to_regclass('public.manager_salary_config') IS NULL
     OR to_regclass('public.salary_monthly') IS NULL
     OR to_regclass('public.organizations') IS NULL THEN
    RAISE EXCEPTION 'salary_snapshot_requires_missing: bang luong' USING ERRCODE = '55000';
  END IF;
END
$requires$;

-- ---------------------------------------------------------------------------
-- 1. Bảng. Một lượt chụp (đầu) + kết quả từng người (thân). Tách đầu ra để một lượt chụp
--    không có ai vẫn để lại dấu, và để md5 của bộ hàm tính chỉ ghi một lần mỗi lượt.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS app_private.salary_month_snapshot_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  period_month date NOT NULL CHECK (period_month = date_trunc('month', period_month)::date),
  capture_no integer NOT NULL CHECK (capture_no >= 1),
  people_count integer NOT NULL CHECK (people_count >= 0),
  -- md5 của jsonb {người: kết quả} cả lượt; jsonb in khoá theo thứ tự cố định nên ổn định.
  set_md5 text NOT NULL CHECK (set_md5 ~ '^[0-9a-f]{32}$'),
  -- md5 của bộ hàm tính lúc chụp (app_private.salary_snapshot_calc_md5_v1).
  calc_md5 text NOT NULL CHECK (calc_md5 ~ '^[0-9a-f]{32}$'),
  captured_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- auth.uid() lúc chụp; NULL khi chạy ở lane / máy chủ.
  captured_by uuid,
  note text CHECK (note IS NULL OR length(note) <= 500),
  UNIQUE (organization_id, period_month, capture_no),
  UNIQUE (id, organization_id, period_month, capture_no)
);

CREATE TABLE IF NOT EXISTS app_private.salary_month_snapshots (
  run_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  period_month date NOT NULL,
  capture_no integer NOT NULL,
  user_id uuid NOT NULL,
  -- Nguyên kết quả của app_private.v5_month_money_for_user_v1(user_id, period_month).
  result jsonb NOT NULL CHECK (jsonb_typeof(result) = 'object'),
  result_md5 text NOT NULL CHECK (result_md5 ~ '^[0-9a-f]{32}$'),
  PRIMARY KEY (run_id, user_id),
  FOREIGN KEY (run_id, organization_id, period_month, capture_no)
    REFERENCES app_private.salary_month_snapshot_runs (id, organization_id, period_month, capture_no)
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS salary_month_snapshots_org_month_user
  ON app_private.salary_month_snapshots (organization_id, period_month, user_id, capture_no DESC);

-- Không ai đọc/ghi trực tiếp: chỉ chủ bảng (postgres) và các hàm SECURITY DEFINER dưới đây.
REVOKE ALL ON TABLE app_private.salary_month_snapshot_runs FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE app_private.salary_month_snapshots FROM PUBLIC, anon, authenticated, service_role;
ALTER TABLE app_private.salary_month_snapshot_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.salary_month_snapshots ENABLE ROW LEVEL SECURITY;

-- Bảng mới có organization_id: policy giấu sandbox theo DATA_ENVIRONMENTS.md. Không có policy
-- PERMISSIVE nào nên vai ứng dụng vẫn không đọc được dòng nào; policy này chỉ giữ khuôn.
DO $policies$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['salary_month_snapshot_runs', 'salary_month_snapshots'] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
       WHERE schemaname = 'app_private' AND tablename = t AND policyname = t || '_hide_sandbox_admin'
    ) THEN
      EXECUTE format(
        'CREATE POLICY %I ON app_private.%I AS RESTRICTIVE FOR ALL TO authenticated
           USING (NOT COALESCE(public.is_super_admin() AND organization_id = ANY (public.sandbox_org_ids()), false))
           WITH CHECK (NOT COALESCE(public.is_super_admin() AND organization_id = ANY (public.sandbox_org_ids()), false))',
        t || '_hide_sandbox_admin', t);
    END IF;
  END LOOP;
END
$policies$;

-- Chỉ thêm: bản chụp là bằng chứng, không sửa, không xoá (kể cả service_role).
CREATE OR REPLACE FUNCTION app_private.salary_snapshot_append_only_v1()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $fn$
BEGIN
  RAISE EXCEPTION 'salary_snapshot_append_only: % % bi chan, ban chup luong chi duoc them', TG_OP, TG_TABLE_NAME
    USING ERRCODE = '55000';
END;
$fn$;

REVOKE ALL ON FUNCTION app_private.salary_snapshot_append_only_v1() FROM PUBLIC, anon, authenticated, service_role;

DO $append_only$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['salary_month_snapshot_runs', 'salary_month_snapshots'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = format('app_private.%I', t)::regclass
                    AND tgname = 'a00_append_only' AND NOT tgisinternal) THEN
      EXECUTE format('CREATE TRIGGER a00_append_only BEFORE UPDATE OR DELETE ON app_private.%I
                        FOR EACH ROW EXECUTE FUNCTION app_private.salary_snapshot_append_only_v1()', t);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = format('app_private.%I', t)::regclass
                    AND tgname = 'a00_append_only_truncate' AND NOT tgisinternal) THEN
      EXECUTE format('CREATE TRIGGER a00_append_only_truncate BEFORE TRUNCATE ON app_private.%I
                        FOR EACH STATEMENT EXECUTE FUNCTION app_private.salary_snapshot_append_only_v1()', t);
    END IF;
  END LOOP;
END
$append_only$;

-- ---------------------------------------------------------------------------
-- 2. Người được chụp của một (công ty, tháng).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_private.salary_snapshot_people_v1(p_org uuid, p_month date)
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
  SELECT c.staff_id
    FROM public.manager_salary_config c
   WHERE c.organization_id = p_org
     AND c.is_active
     AND c.effective_from <= date_trunc('month', p_month)::date
     AND (c.effective_to IS NULL OR c.effective_to >= date_trunc('month', p_month)::date)
  UNION
  SELECT sm.staff_id
    FROM public.salary_monthly sm
   WHERE sm.organization_id = p_org
     AND sm.period_month = date_trunc('month', p_month)::date;
$fn$;

COMMENT ON FUNCTION app_private.salary_snapshot_people_v1(uuid, date) IS
  'Nguoi duoc chup luong cua mot cong ty trong mot thang: cau hinh luong quan ly dang bat hieu luc ngay dau thang (bo loc man luong) hop voi nguoi da co salary_monthly thang do.';

REVOKE ALL ON FUNCTION app_private.salary_snapshot_people_v1(uuid, date) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. Dấu vân tay của bộ hàm tính. Đổi thân một hàm nào trong bộ là dấu đổi, kể cả khi số
--    tiền chưa đổi (ví dụ nhánh luật mới chỉ chạy cho tháng sau).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_private.salary_snapshot_calc_md5_v1()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
  SELECT md5(string_agg(f.sig || '=' || COALESCE(md5(replace(p.prosrc, chr(13), '')), 'missing'), ';' ORDER BY f.ord))
    FROM (VALUES
      (1, 'app_private.v5_month_money_for_user_v1(uuid,date)'),
      (2, 'app_private.v5_salary_org_of_user_v1(uuid)'),
      (3, 'app_private.v5_salary_config_for_org_v1(uuid)'),
      (4, 'app_private.v5_n_chuan_for_org_v1(date,uuid,uuid)'),
      (5, 'app_private.vn_workdays_for_org_v1(date,uuid)')
    ) AS f(ord, sig)
    LEFT JOIN pg_catalog.pg_proc p ON p.oid = to_regprocedure(f.sig);
$fn$;

COMMENT ON FUNCTION app_private.salary_snapshot_calc_md5_v1() IS
  'md5 cua than 5 ham tinh luong v5 (chuyen can + chuoi). Doi than mot ham la doi dau.';

REVOKE ALL ON FUNCTION app_private.salary_snapshot_calc_md5_v1() FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. Chụp. Gọi đúng hàm lõi mà v5_month_money_bulk gọi. Trả số người và dấu md5, KHÔNG trả
--    số tiền (kết quả lệnh lane in ra log).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_private.salary_snapshot_capture_v1(p_org uuid, p_month date, p_note text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_private
AS $fn$
DECLARE
  v_month date := date_trunc('month', p_month)::date;
  v_no integer;
  v_run uuid;
  v_all jsonb;
  v_n integer;
  v_set_md5 text;
  v_calc_md5 text;
  v_by uuid := (SELECT auth.uid());
BEGIN
  IF p_org IS NULL OR p_month IS NULL THEN
    RAISE EXCEPTION 'salary_snapshot_capture: thieu cong ty hoac thang' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.organizations o WHERE o.id = p_org) THEN
    RAISE EXCEPTION 'salary_snapshot_capture: khong co cong ty %', p_org USING ERRCODE = '22023';
  END IF;
  IF p_note IS NOT NULL AND length(p_note) > 500 THEN
    RAISE EXCEPTION 'salary_snapshot_capture: ghi chu qua 500 ky tu' USING ERRCODE = '22023';
  END IF;

  -- Hai lượt chụp cùng (công ty, tháng) chạy song song không được ra cùng số thứ tự.
  PERFORM pg_advisory_xact_lock(hashtextextended('salary_snapshot:' || p_org::text || ':' || v_month::text, 0));

  SELECT COALESCE(max(r.capture_no), 0) + 1
    INTO v_no
    FROM app_private.salary_month_snapshot_runs r
   WHERE r.organization_id = p_org AND r.period_month = v_month;

  -- Lỗi của hàm tính (ví dụ một người thuộc hai công ty cùng có luật lương) được để nổ:
  -- một bản chụp thiếu người im lặng tệ hơn một lần chụp hỏng ồn ào.
  SELECT COALESCE(jsonb_object_agg(p.user_id::text, app_private.v5_month_money_for_user_v1(p.user_id, v_month)), '{}'::jsonb),
         count(*)::int
    INTO v_all, v_n
    FROM (SELECT DISTINCT x AS user_id FROM app_private.salary_snapshot_people_v1(p_org, v_month) x WHERE x IS NOT NULL) p;

  v_set_md5 := md5(v_all::text);
  v_calc_md5 := app_private.salary_snapshot_calc_md5_v1();

  INSERT INTO app_private.salary_month_snapshot_runs
    (organization_id, period_month, capture_no, people_count, set_md5, calc_md5, captured_by, note)
  VALUES (p_org, v_month, v_no, v_n, v_set_md5, v_calc_md5, v_by, p_note)
  RETURNING id INTO v_run;

  INSERT INTO app_private.salary_month_snapshots
    (run_id, organization_id, period_month, capture_no, user_id, result, result_md5)
  SELECT v_run, p_org, v_month, v_no, e.key::uuid, e.value, md5(e.value::text)
    FROM jsonb_each(v_all) e;

  RETURN jsonb_build_object(
    'run_id', v_run,
    'organization_id', p_org,
    'period_month', v_month,
    'capture_no', v_no,
    'people_count', v_n,
    'set_md5', v_set_md5,
    'calc_md5', v_calc_md5
  );
END;
$fn$;

COMMENT ON FUNCTION app_private.salary_snapshot_capture_v1(uuid, date, text) IS
  'Chup ket qua v5_month_money_for_user_v1 cua moi nguoi trong mot (cong ty, thang). Chup lai them ban moi (capture_no + 1), khong ghi de. Chi may chu goi.';

REVOKE ALL ON FUNCTION app_private.salary_snapshot_capture_v1(uuid, date, text) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 5. So với bản chụp MỚI NHẤT. Không lệch thì 0 dòng. Chưa có bản chụp thì báo lỗi (P0002)
--    thay vì trả 0 dòng: một bài so không có gì để so không được phép trông như «xanh».
--    kind: LECH  — có trong bản chụp và trong danh sách người hiện tại, kết quả khác;
--          MOI   — người hiện tại chưa có trong bản chụp;
--          MAT   — có trong bản chụp nhưng không còn trong danh sách người hiện tại
--                  (changed_keys vẫn cho biết số có đổi không).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_private.salary_snapshot_diff_v1(p_org uuid, p_month date)
RETURNS TABLE (user_id uuid, kind text, changed_keys text[], snapshot_md5 text, current_md5 text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_private
AS $fn$
DECLARE
  v_month date := date_trunc('month', p_month)::date;
  v_run uuid;
BEGIN
  IF p_org IS NULL OR p_month IS NULL THEN
    RAISE EXCEPTION 'salary_snapshot_diff: thieu cong ty hoac thang' USING ERRCODE = '22023';
  END IF;

  SELECT r.id INTO v_run
    FROM app_private.salary_month_snapshot_runs r
   WHERE r.organization_id = p_org AND r.period_month = v_month
   ORDER BY r.capture_no DESC
   LIMIT 1;
  IF v_run IS NULL THEN
    RAISE EXCEPTION 'salary_snapshot_missing: chua co ban chup thang %', to_char(v_month, 'YYYY-MM')
      USING ERRCODE = 'P0002';
  END IF;

  RETURN QUERY
  WITH snap AS (
    SELECT s.user_id AS uid, s.result
      FROM app_private.salary_month_snapshots s
     WHERE s.run_id = v_run
  ), people AS (
    SELECT DISTINCT x AS uid
      FROM app_private.salary_snapshot_people_v1(p_org, v_month) x
     WHERE x IS NOT NULL
  ), cur AS (
    SELECT u.uid, app_private.v5_month_money_for_user_v1(u.uid, v_month) AS result
      FROM (SELECT snap.uid FROM snap UNION SELECT people.uid FROM people) u
  )
  SELECT c.uid,
         CASE
           WHEN s.uid IS NULL THEN 'MOI'
           WHEN NOT EXISTS (SELECT 1 FROM people p WHERE p.uid = c.uid) THEN 'MAT'
           ELSE 'LECH'
         END,
         ARRAY(
           SELECT k.key
             FROM (SELECT jsonb_object_keys(COALESCE(s.result, '{}'::jsonb)) AS key
                   UNION
                   SELECT jsonb_object_keys(c.result)) k
            WHERE (s.result -> k.key) IS DISTINCT FROM (c.result -> k.key)
            ORDER BY k.key
         ),
         CASE WHEN s.result IS NULL THEN NULL ELSE md5(s.result::text) END,
         md5(c.result::text)
    FROM cur c
    LEFT JOIN snap s ON s.uid = c.uid
   WHERE s.uid IS NULL
      OR s.result IS DISTINCT FROM c.result
      OR NOT EXISTS (SELECT 1 FROM people p WHERE p.uid = c.uid)
   ORDER BY c.uid;
END;
$fn$;

COMMENT ON FUNCTION app_private.salary_snapshot_diff_v1(uuid, date) IS
  'Dong lech giua so tinh bay gio (v5_month_money_for_user_v1) va ban chup moi nhat cua (cong ty, thang). 0 dong = giu dung cach tinh cu. P0002 neu chua chup.';

REVOKE ALL ON FUNCTION app_private.salary_snapshot_diff_v1(uuid, date) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 6. RPC cho chủ công ty: chỉ đọc KẾT QUẢ SO. Không trả số tiền.
--    Cổng quyền dùng lại app_private.staff_day_viewer_org_v1 (cổng của màn Cả đội): vai Chủ
--    công ty của đúng công ty, hoặc super admin là thành viên công ty đó; còn lại 42501.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.salary_snapshot_check_v1(p_month date, p_org uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_private
AS $fn$
DECLARE
  v_org uuid := app_private.staff_day_viewer_org_v1(p_org);
  v_month date := date_trunc('month', p_month)::date;
  v_run app_private.salary_month_snapshot_runs;
  v_users jsonb;
  v_count integer;
BEGIN
  IF p_month IS NULL THEN
    RAISE EXCEPTION 'salary_snapshot_check: thieu thang' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_run
    FROM app_private.salary_month_snapshot_runs r
   WHERE r.organization_id = v_org AND r.period_month = v_month
   ORDER BY r.capture_no DESC
   LIMIT 1;
  IF v_run.id IS NULL THEN
    RETURN jsonb_build_object('period_month', v_month, 'has_snapshot', false);
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object('user_id', d.user_id, 'kind', d.kind, 'changed_keys', to_jsonb(d.changed_keys))
                            ORDER BY d.user_id), '[]'::jsonb),
         count(*)::int
    INTO v_users, v_count
    FROM app_private.salary_snapshot_diff_v1(v_org, v_month) d;

  RETURN jsonb_build_object(
    'period_month', v_month,
    'has_snapshot', true,
    'capture_no', v_run.capture_no,
    'captured_at', v_run.captured_at,
    'people_count', v_run.people_count,
    'calc_changed', v_run.calc_md5 IS DISTINCT FROM app_private.salary_snapshot_calc_md5_v1(),
    'diff_count', v_count,
    'users', v_users
  );
END;
$fn$;

COMMENT ON FUNCTION public.salary_snapshot_check_v1(date, uuid) IS
  'Ket qua so luong thang voi ban chup moi nhat: so nguoi lech, ai lech, khoa nao lech, bo ham tinh co doi khong. Khong tra so tien. Chi Chu cong ty / super admin thanh vien cong ty.';

REVOKE ALL ON FUNCTION public.salary_snapshot_check_v1(date, uuid) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.salary_snapshot_check_v1(date, uuid) TO authenticated;

-- ---------------------------------------------------------------------------
-- 7. Tự kiểm sau khi tạo.
-- ---------------------------------------------------------------------------
DO $tu_kiem$
BEGIN
  IF has_table_privilege('authenticated', 'app_private.salary_month_snapshots', 'SELECT')
     OR has_table_privilege('authenticated', 'app_private.salary_month_snapshot_runs', 'SELECT')
     OR has_table_privilege('service_role', 'app_private.salary_month_snapshots', 'SELECT')
     OR has_function_privilege('authenticated', 'app_private.salary_snapshot_capture_v1(uuid,date,text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'app_private.salary_snapshot_diff_v1(uuid,date)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.salary_snapshot_check_v1(date,uuid)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.salary_snapshot_check_v1(date,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'salary_snapshot: quyen sau khi tao khong dung' USING ERRCODE = '55000';
  END IF;
  IF (SELECT count(*) FROM pg_trigger
       WHERE tgrelid IN ('app_private.salary_month_snapshot_runs'::regclass, 'app_private.salary_month_snapshots'::regclass)
         AND tgname IN ('a00_append_only', 'a00_append_only_truncate') AND NOT tgisinternal) <> 4 THEN
    RAISE EXCEPTION 'salary_snapshot: thieu trigger chi-them' USING ERRCODE = '55000';
  END IF;
END
$tu_kiem$;

COMMIT;
