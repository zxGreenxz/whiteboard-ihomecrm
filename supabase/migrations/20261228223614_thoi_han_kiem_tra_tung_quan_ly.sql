-- =====================================================================
-- Thời hạn kiểm tra nhà (FULL) đặt riêng cho từng quản lý; chỉ chủ công ty đặt được.
--
-- CHỦ YÊU CẦU (29/12/2026): trước đây mọi quản lý của đội vận hành đều 3 ngày một lần (20261228051919). Nay chủ đặt cho từng
--   người, từ 1 tới 30 ngày; ai chưa đặt thì vẫn 3 ngày. Chủ nhật, ngày nghỉ công ty, ngày nghỉ khai muộn: tính như trước.
--
-- LUẬT
--   Hạn của một toà theo người đang phụ trách toà đó (building_duties). Toà chưa giao ai: 3 ngày.
--   Đổi thời hạn là áp dụng ngay cho mọi toà của người đó, kể cả kỳ đang chạy:
--     - dài ra: hạn mới tính từ lần FULL gần nhất, kỳ đang quá hạn mà còn trong hạn mới thì hết quá hạn;
--     - ngắn lại: hạn sớm nhất là ngày làm kế tiếp sau ngày đổi, và không muộn hơn hạn cũ. Không ai thành trễ vì luật mới tính
--       ngược về trước. Giao toà sang người có thời hạn ngắn hơn cũng vậy.
--   Mỗi lần đổi giữ một dòng theo ngày, nên báo cáo của kỳ đã qua không tính lại theo thời hạn mới.
--
-- SỬA
--   app_private.full_cycle_days              MỚI, thời hạn từng người theo ngày hiệu lực. Chỉ vào qua hai RPC dưới.
--   app_private.full_cycle_days_v1           MỚI, số ngày đang áp dụng cho một người vào một ngày.
--   app_private.full_due_in_days_v1          thân của full_cycle_due_v1 cũ, số 3 thành tham số.
--   app_private.full_building_due_v1         MỚI, nguồn hạn duy nhất của đội vận hành, thay full_cycle_due_v1 (bỏ hẳn).
--   Bảy hàm vá tại chỗ sang nguồn mới: tuyến, máy giao việc, dời phiếu khi bỏ ngày nghỉ (hai hàm), báo cáo kỳ, và lượt quét dời
--     hạn khỏi ngày nghỉ. Nới thời hạn làm phiếu đang mở có hạn ở ngày tới; chủ khai nghỉ đúng ngày đó thì phiếu về cùng ngày với
--     tuyến, không nhảy sang ngày làm sau.
--   public.get_full_cycle_days_v1, public.set_full_cycle_days_v1   MỚI, cho mục «Thời hạn kiểm tra nhà» ở nút Cài đặt.
--
-- KHÔNG ĐỔI: công ty khác, người ngoài đội, công thức lương, cách chấm một lần FULL.
-- CHẠY LẠI: vô hại. LÙI: chạy lại định nghĩa full_cycle_due_v1 trong 20261228051919, đổi ngược các đoạn vá, bỏ hai RPC.
-- =====================================================================
BEGIN;
SET LOCAL lock_timeout = '5s';

-- 1. Thời hạn của từng người. Đổi nhiều lần trong một ngày thì giữ lần cuối.
CREATE TABLE IF NOT EXISTS app_private.full_cycle_days (
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  effective_from date NOT NULL,
  days integer NOT NULL CHECK (days BETWEEN 1 AND 30),
  updated_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, user_id, effective_from)
);
ALTER TABLE app_private.full_cycle_days ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app_private.full_cycle_days FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION app_private.full_cycle_days_v1(p_org uuid, p_user uuid, p_day date)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $fn$
  SELECT COALESCE((SELECT c.days FROM app_private.full_cycle_days c
                    WHERE c.organization_id = p_org AND c.user_id = p_user AND c.effective_from <= p_day
                    ORDER BY c.effective_from DESC LIMIT 1), 3);
$fn$;

-- 2. Hạn khi mọi thứ đứng yên: FULL ngày p_last_full, thời hạn p_days. Giữ nguyên công thức của full_cycle_due_v1.
--    lui.ngay: ngày làm cuối cùng trong thời hạn. Ngày nghỉ khai muộn (khai từ đúng ngày đó trở đi) thì không kéo hạn về ngày đã
--    qua: hạn sang ngày làm kế tiếp, trùng ngày máy dời phiếu đang mở. Chủ nhật ai cũng biết trước nên không xét.
CREATE OR REPLACE FUNCTION app_private.full_due_in_days_v1(p_org uuid, p_last_full date, p_days integer)
RETURNS date
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $fn$
  WITH lui AS (
    SELECT max(p_last_full + n) AS ngay FROM generate_series(1, p_days) n
     WHERE app_private.org_is_workday_v1(p_org, p_last_full + n)
  ), moi AS (
    SELECT CASE
      WHEN l.ngay IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM public.salary_holidays h
         WHERE h.organization_id = p_org AND h.holiday_date > l.ngay AND h.holiday_date <= p_last_full + p_days
           AND EXTRACT(dow FROM h.holiday_date) <> 0
         GROUP BY h.holiday_date
        HAVING min(public.vn_local_date(h.created_at)) >= l.ngay)
      THEN l.ngay
      ELSE COALESCE(app_private.org_next_workday_v1(p_org, p_last_full + p_days + 1), p_last_full + p_days) END AS han
      FROM lui l WHERE p_last_full IS NOT NULL
  )
  SELECT CASE WHEN han >= DATE '2026-12-29' THEN han
              ELSE app_private.org_next_workday_v1(p_org, LEAST(p_last_full + 6, DATE '2026-12-29')) END
    FROM moi;
$fn$;

-- 3. Hạn FULL của một toà trong đội vận hành, theo người phụ trách và các lần đổi thời hạn. Chưa từng FULL ⇒ NULL.
--    p_until: chỉ kể các lần đổi tới hết ngày này (báo cáo của kỳ đã qua); NULL là tới hiện tại.
CREATE OR REPLACE FUNCTION app_private.full_building_due_v1(p_org uuid, p_building uuid, p_last_full date, p_until date DEFAULT NULL)
RETURNS date
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_tz constant text := app_private.org_timezone_v1(p_org);
  v_han date;
  v_moi date;
  r record;
BEGIN
  -- Mỗi mốc là một ngày thời hạn có thể đã đổi: ngày FULL, ngày chủ đổi thời hạn, ngày toà đổi người phụ trách.
  -- Người phụ trách cuối ngày mốc: trạng thái ngay trước lần đổi đầu tiên sau ngày đó, không có thì là người hiện tại.
  FOR r IN
    SELECT m.ngay,
           app_private.full_cycle_days_v1(p_org,
             CASE WHEN sau.id IS NULL THEN d.manager_user_id ELSE (sau.before_state->>'manager_user_id')::uuid END, m.ngay) AS songay
      FROM (SELECT p_last_full AS ngay
             UNION
            SELECT c.effective_from FROM app_private.full_cycle_days c WHERE c.organization_id = p_org
             UNION
            SELECT (e.created_at AT TIME ZONE v_tz)::date FROM public.building_duty_events e WHERE e.building_id = p_building) m
      LEFT JOIN public.building_duties d ON d.building_id = p_building
      LEFT JOIN LATERAL (SELECT e.id, e.before_state FROM public.building_duty_events e
                          WHERE e.building_id = p_building AND (e.created_at AT TIME ZONE v_tz)::date > m.ngay
                          ORDER BY e.version LIMIT 1) sau ON true
     WHERE m.ngay >= p_last_full AND (m.ngay = p_last_full OR p_until IS NULL OR m.ngay <= p_until)
     ORDER BY m.ngay
  LOOP
    v_moi := app_private.full_due_in_days_v1(p_org, p_last_full, r.songay);
    v_han := CASE WHEN v_han IS NULL OR v_moi >= v_han THEN v_moi
                  ELSE LEAST(v_han, GREATEST(v_moi, app_private.org_next_workday_v1(p_org, r.ngay + 1))) END;
  END LOOP;
  RETURN v_han;
END
$fn$;

-- 4. Các hàm đang đọc hạn cũ.
DO $va_than_ham$
DECLARE
  r record; v_oid oid; v_md5 text; v_def text; i int;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('app_private.inspection_full_interval_v1(uuid,uuid,date)', 'f2480fa2fbcb7f61deaf97c7ca4ca215', '98afc2aa2b3b06af62da629b033b4dd5', ARRAY[
ARRAY[$v0a$  RETURN CASE WHEN v_cycle THEN 3
$v0a$, $v0b$  RETURN CASE WHEN v_cycle THEN app_private.full_cycle_days_v1(p_org, p_user, p_day)
$v0b$]
    ]),
    ('app_private.inspection_due_buildings_v1(uuid,date)', '43cdb8e4bdd820a32d3561ee60f73da2', '42de9c02228233ac9b57ffa35f66fb2a', ARRAY[
ARRAY[$v0a$  -- Đội vận hành, kể cả toà chưa có người phụ trách: hạn 3 ngày. Người ngoài đội và công ty khác giữ luật cũ.
$v0a$, $v0b$  -- Đội vận hành: hạn theo người phụ trách toà, toà chưa có người phụ trách là 3 ngày. Người ngoài đội và công ty khác giữ luật cũ.
$v0b$],
ARRAY[$v1a$THEN app_private.full_cycle_due_v1(p_org, a.last_full) - a.last_full$v1a$, $v1b$THEN app_private.full_building_due_v1(p_org, a.bid, a.last_full, p_day) - a.last_full$v1b$]
    ]),
    ('app_private.full_ticket_follow_due_v1(uuid,timestamptz)', 'f4639d278feeec21184db9a7f4c782e1', '1aabda10a7e3e9a32fd51e2dbaa4d16c', ARRAY[
ARRAY[$v0a$app_private.full_cycle_due_v1(p_org, (s.meta->>'last_full')::date)$v0a$, $v0b$app_private.full_building_due_v1(p_org, s.source_ref_id, (s.meta->>'last_full')::date)$v0b$],
ARRAY[$v1a$'Công ty bỏ ngày nghỉ, hạn kiểm tra FULL chuyển từ '$v1a$, $v1b$'Lịch nghỉ hoặc người phụ trách toà đổi, hạn kiểm tra FULL chuyển từ '$v1b$]
    ]),
    ('app_private.job_holiday_shift_v1(uuid,timestamptz)', '60d6d71adfdc746bf10d4bfa9a625758', 'd585e4e7c4d747b50a6723bc142cd645', ARRAY[
ARRAY[$v0a$      v_next := app_private.org_next_workday_v1(p_org, r.d);
      IF v_next IS NOT NULL AND v_next > r.d THEN
$v0a$, $v0b$      -- Phiếu kiểm tra nhà của đội vận hành về đúng hạn của kỳ như trên tuyến: ngày nghỉ khai trước thì hạn là ngày làm liền trước.
      -- Toà đã giao người khác thì phiếu của người cũ chỉ sang ngày làm sau: hạn trên tuyến lúc này là của người mới.
      v_next := COALESCE((
        SELECT h.han FROM public.job_sources s
         CROSS JOIN LATERAL (SELECT app_private.full_building_due_v1(p_org, s.source_ref_id, (s.meta->>'last_full')::date) AS han) h
         WHERE p_org = 'aaaa0000-0000-4000-8000-000000000001'::uuid
           AND s.job_id = r.id AND s.organization_id = p_org AND s.source_type = 'INSPECTION_DUE' AND s.state = 'OPEN' AND h.han >= v_day
           AND app_private.building_manager_v1(s.source_ref_id) IS NOT DISTINCT FROM (SELECT j.assignee_id FROM public.jobs j WHERE j.id = r.id)
           AND NOT EXISTS (SELECT 1 FROM public.job_deadline_changes c WHERE c.job_id = r.id AND c.kind <> 'HOLIDAY_SHIFT')
         LIMIT 1), app_private.org_next_workday_v1(p_org, r.d));
      IF v_next IS NOT NULL AND v_next <> r.d THEN
$v0b$]
    ]),
    ('app_private.salary_holiday_removed_v1()', 'b722eb0e606fc16a2624698c3bdd2c19', '19f683c1e934a2a2810e3b9245b38d5e', ARRAY[
ARRAY[$v0a$app_private.full_cycle_due_v1(OLD.organization_id, (s.meta->>'last_full')::date)$v0a$, $v0b$app_private.full_building_due_v1(OLD.organization_id, s.source_ref_id, (s.meta->>'last_full')::date)$v0b$]
    ]),
    ('public.v5_route_candidates(uuid)', 'ca213bffe5dbfaf946cded9f8dbe9614', '039f8f87113f137a04936d862697b727', ARRAY[
ARRAY[$v0a$  v_full_interval INT := CASE WHEN v_cycle THEN 3
$v0a$, $v0b$  v_full_interval INT := CASE WHEN v_cycle THEN app_private.full_cycle_days_v1(v_org, p_user, public.vn_local_date(now()))
$v0b$],
ARRAY[$v1a$Đội vận hành: hạn lấy ở full_cycle_due_v1.$v1a$, $v1b$Đội vận hành: hạn lấy ở full_building_due_v1.$v1b$],
ARRAY[$v2a$app_private.full_cycle_due_v1(v_org, x.last_full_date) - x.last_full_date$v2a$, $v2b$app_private.full_building_due_v1(v_org, x.building_id, x.last_full_date) - x.last_full_date$v2b$]
    ]),
    ('public.staff_period_report_v1(date,date,uuid)', 'db70f8ec3edb1cd381d5026679ad860c', '8ad1839826a6f4abd478f3972a6823de', ARRAY[
ARRAY[$v0a$          -- han: ngày cuối còn đúng hạn. Kỳ đã sang ngày 7 trước khi có luật 3 ngày thì giữ cách đếm cũ.
          CROSS JOIN LATERAL (SELECT CASE WHEN s.session_date+7 < date '2026-12-29' THEN s.session_date+6
            ELSE app_private.full_cycle_due_v1(v_org,s.session_date) END AS han) h
$v0a$, $v0b$          -- sau: lần FULL kế tiếp. Lần đó nằm trước kỳ báo cáo thì chu kỳ này không thể trễ trong kỳ, khỏi tính hạn.
          CROSS JOIN LATERAL (SELECT min(n.session_date) AS sau FROM public.inspection_sessions n WHERE n.type='FULL' AND n.status='passed'
            AND n.building_id=s.building_id AND n.session_date>s.session_date) k
          -- han: ngày cuối còn đúng hạn. Kỳ đã sang ngày 7 trước khi có luật 3 ngày thì giữ cách đếm cũ. Thời hạn đổi sau lần FULL
          -- kế tiếp hoặc sau kỳ báo cáo thì không tính lại kỳ đã qua.
          CROSS JOIN LATERAL (SELECT CASE WHEN k.sau < greatest(p_from,date '2026-12-18') THEN NULL
            WHEN s.session_date+7 < date '2026-12-29' THEN s.session_date+6
            ELSE app_private.full_building_due_v1(v_org,s.building_id,s.session_date,LEAST(k.sau,v_to)) END AS han) h
$v0b$],
ARRAY[$v1a$-373 -- org_next_workday_v1 dò tối đa 366 ngày sau FULL+4
$v1a$, $v1b$-400 -- org_next_workday_v1 dò tối đa 366 ngày sau FULL+31
$v1b$]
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

DROP FUNCTION IF EXISTS app_private.full_cycle_due_v1(uuid, date);

-- 5. Màn cài đặt của chủ. Chỉ đội vận hành của iHome dùng hạn này; công ty khác nhận danh sách rỗng.
CREATE OR REPLACE FUNCTION public.get_full_cycle_days_v1(p_org uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_day constant date := (pg_catalog.now() AT TIME ZONE app_private.org_timezone_v1(p_org))::date;
BEGIN
  IF auth.uid() IS NULL OR NOT COALESCE(app_private.ie_actor_is_company_owner_v1(p_org, auth.uid()), false) THEN
    RAISE EXCEPTION 'Chỉ chủ công ty xem và đổi được thời hạn kiểm tra nhà' USING ERRCODE = '42501';
  END IF;
  RETURN jsonb_build_object('organization_id', p_org, 'default_days', 3, 'min_days', 1, 'max_days', 30, 'people', COALESCE((
    SELECT jsonb_agg(jsonb_build_object('user_id', x.uid, 'name', x.name, 'buildings', x.toa, 'days', x.days) ORDER BY x.name, x.uid)
      FROM (
        SELECT t.uid, app_private.staff_day_user_v1(t.uid)->>'name' AS name, app_private.full_cycle_days_v1(p_org, t.uid, v_day) AS days,
               (SELECT count(*) FROM public.building_duties d JOIN public.buildings b ON b.id = d.building_id
                 WHERE d.organization_id = p_org AND d.manager_user_id = t.uid AND NOT d.excluded AND b.deleted_at IS NULL
                   AND NOT COALESCE(b.is_virtual, false) AND b.status::text = 'ACTIVE') AS toa
          FROM app_private.staff_day_member_ids_v1(p_org, v_day) t(uid)
         WHERE p_org = 'aaaa0000-0000-4000-8000-000000000001'::uuid
      ) x
     -- Chủ công ty chỉ hiện khi tự phụ trách toà.
     WHERE x.toa > 0 OR NOT app_private.ie_actor_is_company_owner_v1(p_org, x.uid)), '[]'::jsonb));
END
$fn$;

CREATE OR REPLACE FUNCTION public.set_full_cycle_days_v1(p_org uuid, p_user uuid, p_days integer, p_expected_days integer)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
SET lock_timeout = '5s'
AS $fn$
DECLARE
  v_uid constant uuid := auth.uid();
  v_tz constant text := app_private.org_timezone_v1(p_org);
  v_day constant date := (pg_catalog.now() AT TIME ZONE app_private.org_timezone_v1(p_org))::date;
  v_cu integer;
  v_moved integer := 0;
  r record;
BEGIN
  IF v_uid IS NULL OR NOT COALESCE(app_private.ie_actor_is_company_owner_v1(p_org, v_uid), false) THEN
    RAISE EXCEPTION 'Chỉ chủ công ty xem và đổi được thời hạn kiểm tra nhà' USING ERRCODE = '42501';
  END IF;
  IF p_days IS NULL OR p_days NOT BETWEEN 1 AND 30 THEN
    RAISE EXCEPTION 'Thời hạn phải từ 1 tới 30 ngày' USING ERRCODE = '22023', HINT = 'full_cycle_days_invalid';
  END IF;
  IF p_org <> 'aaaa0000-0000-4000-8000-000000000001'::uuid
     OR p_user IS NULL OR p_user NOT IN (SELECT app_private.staff_day_member_ids_v1(p_org, v_day)) THEN
    RAISE EXCEPTION 'Người này không còn trong đội vận hành' USING ERRCODE = '22023', HINT = 'full_cycle_days_invalid';
  END IF;

  -- Cùng khoá với bước máy sinh phiếu và thao tác xoá ngày nghỉ (20261228051919): phiếu vừa sinh phải ghi xong mới dời được.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('full_ticket_v1:' || p_org::text, 0));
  v_cu := app_private.full_cycle_days_v1(p_org, p_user, v_day);
  IF v_cu IS DISTINCT FROM p_expected_days THEN
    RAISE EXCEPTION 'Thời hạn vừa được đổi ở nơi khác — tải lại rồi sửa tiếp' USING ERRCODE = 'PT409', HINT = 'full_cycle_days_stale';
  END IF;
  IF v_cu = p_days THEN
    RETURN jsonb_build_object('user_id', p_user, 'days', v_cu, 'moved', 0);
  END IF;
  INSERT INTO app_private.full_cycle_days AS c (organization_id, user_id, effective_from, days, updated_by)
  VALUES (p_org, p_user, v_day, p_days, v_uid)
  ON CONFLICT (organization_id, user_id, effective_from)
  DO UPDATE SET days = EXCLUDED.days, updated_by = EXCLUDED.updated_by, updated_at = pg_catalog.now();

  -- Phiếu máy đã giao đi theo hạn mới ngay, để danh sách việc và tuyến không nói hai ngày khác nhau. Phiếu đã quá hạn chỉ dời khi
  -- hạn mới chưa qua. Phiếu đã lùi ra sau mà hạn mới đã qua (chủ nới nhầm rồi đổi lại) thì về ngày làm gần nhất tính từ hôm nay.
  -- Phiếu có người đã dời hạn, phiếu của toà chưa từng FULL thì để nguyên.
  FOR r IN
    SELECT j.id, j.deadline, (j.deadline AT TIME ZONE v_tz)::date AS d, h.han
      FROM public.job_sources s
      JOIN public.building_duties bd ON bd.building_id = s.source_ref_id AND bd.manager_user_id = p_user AND NOT bd.excluded
      JOIN public.jobs j ON j.id = s.job_id
      CROSS JOIN LATERAL (SELECT app_private.full_building_due_v1(p_org, s.source_ref_id, (s.meta->>'last_full')::date) AS han) h
     WHERE s.organization_id = p_org AND s.source_type = 'INSPECTION_DUE' AND s.state = 'OPEN'
       AND j.organization_id = p_org AND j.status = 'IN_PROGRESS' AND j.deadline IS NOT NULL
       AND h.han IS NOT NULL AND (h.han >= v_day OR (j.deadline AT TIME ZONE v_tz)::date > v_day)
       AND NOT EXISTS (SELECT 1 FROM public.job_deadline_changes c WHERE c.job_id = j.id AND c.kind <> 'HOLIDAY_SHIFT')
     ORDER BY j.id
       FOR UPDATE OF j
  LOOP
    IF r.han < v_day THEN
      r.han := COALESCE(app_private.org_next_workday_v1(p_org, v_day), v_day);
    END IF;
    IF r.han <> r.d AND app_private.job_deadline_shift_v1(
         r.id, app_private.job_deadline_on_day_v1(p_org, r.deadline, r.han), 'HOLIDAY_SHIFT', v_uid, 'FULL_DAYS',
         'Thời hạn kiểm tra nhà đổi từ ' || v_cu || ' sang ' || p_days || ' ngày, hạn chuyển từ ' || to_char(r.d, 'DD/MM/YYYY')
           || ' sang ' || to_char(r.han, 'DD/MM/YYYY') || '.') THEN
      v_moved := v_moved + 1;
    END IF;
  END LOOP;
  RETURN jsonb_build_object('user_id', p_user, 'days', p_days, 'moved', v_moved);
END
$fn$;

ALTER FUNCTION app_private.full_cycle_days_v1(uuid, uuid, date) OWNER TO postgres;
ALTER FUNCTION app_private.full_due_in_days_v1(uuid, date, integer) OWNER TO postgres;
ALTER FUNCTION app_private.full_building_due_v1(uuid, uuid, date, date) OWNER TO postgres;
ALTER FUNCTION public.get_full_cycle_days_v1(uuid) OWNER TO postgres;
ALTER FUNCTION public.set_full_cycle_days_v1(uuid, uuid, integer, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.full_cycle_days_v1(uuid, uuid, date) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION app_private.full_due_in_days_v1(uuid, date, integer) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION app_private.full_building_due_v1(uuid, uuid, date, date) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.get_full_cycle_days_v1(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.set_full_cycle_days_v1(uuid, uuid, integer, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_full_cycle_days_v1(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.set_full_cycle_days_v1(uuid, uuid, integer, integer) TO authenticated;

COMMIT;
