-- =============================================================================
-- Việc máy đóng / chủ đóng không tính là việc xong; việc đang giữ (nghỉ phép…) không tính trễ, không nhắc người nhận
-- (dự án «việc tự sinh vào Hôm nay», đợt 1 — review 18/12: S2, rồi B1 ở review lượt 2).
--
-- Hai đường đóng việc của đợt 1 đặt jobs.status = 'COMPLETED' kèm system_close_reason:
--   SOURCE_GONE  — bộ sinh việc đóng việc kiểm tra nhà khi toà hết nguồn (20261218103059);
--   OWNER_CLOSED — chủ đóng việc đang giữ ở hộp chờ quyết (20261218103101).
-- Cả hai đều đặt exclude_from_salary = true. Mọi chỗ ĐẾM việc xong / LẦN GHÉ toà mà chỉ đọc status = 'COMPLETED' sẽ coi
-- việc đó là nhân viên đã làm. Migration này thêm đúng một điều kiện `system_close_reason IS NULL` vào các chỗ đó:
--   - public.building_coverage (view): lần ghé gần nhất (touches, nhánh việc) và số việc 30 ngày (jobs30);
--   - app_private.staff_day_events_v1: sự kiện «xong việc» trong ngày (Hôm nay / hành trình);
--   - public.staff_day_team_v1: ngày làm gần nhất của từng người trong 30 ngày;
--   - public.staff_day_calendar_v1: lượt chạm toà theo ngày trong lịch tháng;
--   - app_private.staff_period_overdue_v1: lần ghé gần nhất khi tính toà quá hạn của kỳ;
--   - public.staff_period_report_v1: số việc xong / đúng hạn của kỳ.
-- (public.v5_route_candidates đã lọc ở 20261218092728.)
--
-- B1 (review lượt 2): việc IN_PROGRESS đang giữ (held_reason khác NULL — nghỉ phép, chưa có người phụ trách) nằm ở hộp
-- chờ quyết của chủ, hạn không đổi. Không được tính là việc trễ của người nhận, không được nhắc người đang nghỉ:
--   - public.staff_period_report_v1: nhánh việc đang làm đã quá hạn thêm `held_reason IS NULL` (jobs_total);
--   - app_private.task_reminder_jobs_v1: tin nhắc việc hạn hôm nay / quá hạn bỏ việc đang giữ (task_reminder_body_v1
--     không trả dòng khi 0 việc ⇒ không gửi tin rỗng);
--   - public.staff_day_summary_v1: «Việc đang mở» của người đó trả thêm `held_reason` để màn hiện «giữ vì nghỉ phép»
--     thay cho «trễ hạn» (chỉ hiển thị, vẫn đếm là việc đang mở).
-- Bảng quét mọi chỗ đếm/báo việc quá hạn ở _goi-ban-giao-hom-nay/tien-do/D1C.md mục 6.
--
-- KHÔNG đổi (lý do ghi ở _goi-ban-giao-hom-nay/tien-do/D1C.md):
--   award_job_bonus, v5_tick_from_job — chỉ web gọi sau khi người nhận bấm Hoàn thành; đường đóng của máy/chủ không gọi;
--   salary_work_ledger — exclude_from_salary = true ⇒ dòng việc 0 đ, không cộng tiền;
--   day_work_v1, jobs_board_v1, hermes_* , copilot_tasks_v1 — đọc trạng thái để hiện / lọc, không đếm công.
--
-- Cờ tắt ⇒ không đổi gì: chưa bật bộ sinh việc / hộp chờ quyết thì không có dòng nào mang system_close_reason hay
-- held_reason, điều kiện mới luôn đúng. Hai cột chỉ có từ 20261218092556 nên migration này phải chạy sau sổ nguồn việc.
--
-- Dựng từ THÂN ĐANG CHẠY trên production (đọc 18/12/2026): đọc thân từ catalog, ghim md5 thân production, thay đúng
-- một đoạn (đếm số lần xuất hiện = 1), EXECUTE, rồi $verify$ md5 thân mới. Thân khác ⇒ dừng (55000). Chạy lại: thân
-- đã mang md5 mới thì bỏ qua. TEST đang mang thân thử của staff_day_team_v1 (md5 e7d74e9a…) ⇒ trả thân production
-- trước khi áp lên TEST, như tuyến kiểm tra.
-- =============================================================================
BEGIN;

SET LOCAL lock_timeout = '5s';

DO $requires$
BEGIN
  IF to_regclass('public.building_coverage') IS NULL
    OR to_regprocedure('app_private.staff_day_events_v1(uuid,date,uuid[])') IS NULL
    OR to_regprocedure('public.staff_day_team_v1(date,uuid)') IS NULL
    OR to_regprocedure('public.staff_day_calendar_v1(uuid,date)') IS NULL
    OR to_regprocedure('app_private.staff_period_overdue_v1(jsonb,date,date)') IS NULL
    OR to_regprocedure('public.staff_period_report_v1(date,date,uuid)') IS NULL
    OR to_regprocedure('public.staff_day_summary_v1(uuid,date)') IS NULL
    OR to_regprocedure('app_private.task_reminder_jobs_v1(uuid,uuid,text,date,integer)') IS NULL
    OR (SELECT count(*) FROM pg_attribute a WHERE a.attrelid = 'public.jobs'::regclass
          AND a.attname IN ('system_close_reason', 'held_reason') AND NOT a.attisdropped) <> 2 THEN
    RAISE EXCEPTION 'viec_may_dong_requires_missing' USING ERRCODE = '55000';
  END IF;
END $requires$;

-- Bảy hàm: (hàm, md5 thân production, md5 thân mới, đoạn cũ, đoạn mới).
DROP TABLE IF EXISTS pg_temp.viec_may_dong_fn;
CREATE TEMP TABLE viec_may_dong_fn ON COMMIT DROP AS
SELECT * FROM (VALUES
    ('app_private.staff_day_events_v1(uuid,date,uuid[])',
     '2e7dc7dcccf0468ed34b80686675b3f3', '6bec5394813254364a7c9f6d2254585a',
     $o$      AND j.status = 'COMPLETED'
      AND j.completion_time >= bounds.t0$o$,
     $n$      AND j.status = 'COMPLETED'
      AND j.system_close_reason IS NULL
      AND j.completion_time >= bounds.t0$n$),
    ('public.staff_day_team_v1(date,uuid)',
     'e98711a9bfca2a4d19c44c30819c5f89', 'f3fcec90c1337c00214b65e3e48f6e09',
     $o$          AND j.status = 'COMPLETED'
          AND j.completion_time < (v_date::timestamp$o$,
     $n$          AND j.status = 'COMPLETED'
          AND j.system_close_reason IS NULL
          AND j.completion_time < (v_date::timestamp$n$),
    ('public.staff_day_calendar_v1(uuid,date)',
     'bfd8cc5c808c4773e4c38a8157473498', '518272400c308a73ab93926c064b3b53',
     $o$      AND j.status = 'COMPLETED'
      AND j.completion_time >= (v_month::timestamp$o$,
     $n$      AND j.status = 'COMPLETED'
      AND j.system_close_reason IS NULL
      AND j.completion_time >= (v_month::timestamp$n$),
    ('app_private.staff_period_overdue_v1(jsonb,date,date)',
     '1c4003a8cd89725c93d3b2bc0582336f', 'ad9b9576176268c3c3f2b674e81b942a',
     $o$    WHERE j.status = 'COMPLETED'
      AND j.completion_time >= ((p_from - 365)$o$,
     $n$    WHERE j.status = 'COMPLETED'
      AND j.system_close_reason IS NULL
      AND j.completion_time >= ((p_from - 365)$n$),
    ('public.staff_period_report_v1(date,date,uuid)',
     '51436b98531d47a7eac90b6b3c57866a', '1c6f331163015d72f65abb14c0c2ef29',
     $o$      AND (j.building_id IS NULL OR j.building_id = ANY (v_buildings))
      AND (
        (j.status = 'COMPLETED'
         AND j.completion_time >= (p_from::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')
         AND j.completion_time < ((v_to + 1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'))
        -- Việc đang làm chỉ tính khi đã thật sự quá hạn, không tính từ sáng của ngày đến hạn.
        OR (j.status = 'IN_PROGRESS'
            AND j.deadline >= (p_from::timestamp$o$,
     $n$      AND (j.building_id IS NULL OR j.building_id = ANY (v_buildings))
      AND j.system_close_reason IS NULL
      AND (
        (j.status = 'COMPLETED'
         AND j.completion_time >= (p_from::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')
         AND j.completion_time < ((v_to + 1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'))
        -- Việc đang làm chỉ tính khi đã thật sự quá hạn, không tính từ sáng của ngày đến hạn.
        OR (j.status = 'IN_PROGRESS'
            AND j.held_reason IS NULL
            AND j.deadline >= (p_from::timestamp$n$),
    ('public.staff_day_summary_v1(uuid,date)',
     'f9eb2c6ee4c23cc41f47aba6654ebca1', 'ff58e6ff6e32a1e6d6b812b3a409c43d',
     $o$                 'deadline', j.deadline, 'priority', j.priority
$o$,
     $n$                 'deadline', j.deadline, 'priority', j.priority, 'held_reason', j.held_reason
$n$),
    ('app_private.task_reminder_jobs_v1(uuid,uuid,text,date,integer)',
     'f56377d49d6ae10d2db9a9843661876f', 'f34290f29f7e016b769ca3b5e9e36ea5',
     $o$j.status='IN_PROGRESS' AND j.deadline IS NOT NULL
    AND CASE p_kind$o$,
     $n$j.status='IN_PROGRESS' AND j.deadline IS NOT NULL AND j.held_reason IS NULL
    AND CASE p_kind$n$)
) v(fn, old_md5, new_md5, old_txt, new_txt);

DO $fn$
DECLARE
  e record;
  v_body text;
  v_def text;
  v_n int;
BEGIN
  FOR e IN SELECT * FROM viec_may_dong_fn ORDER BY fn LOOP
    SELECT replace(p.prosrc, chr(13), ''), replace(pg_get_functiondef(p.oid), chr(13), '')
      INTO STRICT v_body, v_def
      FROM pg_proc p WHERE p.oid = e.fn::regprocedure;
    CONTINUE WHEN md5(v_body) = e.new_md5;
    IF md5(v_body) <> e.old_md5 THEN
      RAISE EXCEPTION 'viec_may_dong_body_drift: % md5 %', e.fn, md5(v_body) USING ERRCODE = '55000';
    END IF;
    v_n := (length(v_def) - length(replace(v_def, e.old_txt, ''))) / length(e.old_txt);
    IF v_n <> 1 THEN
      RAISE EXCEPTION 'viec_may_dong_anchor: % xuất hiện % lần', e.fn, v_n USING ERRCODE = '55000';
    END IF;
    EXECUTE replace(v_def, e.old_txt, e.new_txt);
  END LOOP;
END $fn$;

-- View lần ghé: hai chỗ `(j.status = 'COMPLETED'::text)` (touches, jobs30) thêm `AND (j.system_close_reason IS NULL)`.
-- CREATE OR REPLACE VIEW thay reloptions ⇒ ghi lại security_invoker = true (20260704180000); quyền giữ nguyên.
DO $view$
DECLARE
  v_def text := pg_get_viewdef('public.building_coverage'::regclass);
  v_old text := $o$(j.status = 'COMPLETED'::text)$o$;
  v_n int;
BEGIN
  IF md5(v_def) = '47f1d8d3fb6faf21f02fb938fb2e52ff' THEN
    RETURN;
  END IF;
  IF md5(v_def) <> '33b69c32764eda6ef42716ba1001f9a8' THEN
    RAISE EXCEPTION 'viec_may_dong_view_drift: md5 %', md5(v_def) USING ERRCODE = '55000';
  END IF;
  v_n := (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old);
  IF v_n <> 2 THEN
    RAISE EXCEPTION 'viec_may_dong_view_anchor: % lần', v_n USING ERRCODE = '55000';
  END IF;
  EXECUTE 'CREATE OR REPLACE VIEW public.building_coverage WITH (security_invoker = true) AS '
    || replace(v_def, v_old, $n$((j.status = 'COMPLETED'::text) AND (j.system_close_reason IS NULL))$n$);
END $view$;

DO $verify$
DECLARE
  e record;
  v_md5 text;
BEGIN
  FOR e IN SELECT * FROM viec_may_dong_fn LOOP
    SELECT md5(replace(p.prosrc, chr(13), '')) INTO STRICT v_md5 FROM pg_proc p WHERE p.oid = e.fn::regprocedure;
    IF v_md5 <> e.new_md5 THEN
      RAISE EXCEPTION 'viec_may_dong_verify: % md5 %', e.fn, v_md5 USING ERRCODE = '55000';
    END IF;
  END LOOP;
  IF md5(pg_get_viewdef('public.building_coverage'::regclass)) <> '47f1d8d3fb6faf21f02fb938fb2e52ff'
    OR NOT EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = 'public.building_coverage'::regclass
                     AND 'security_invoker=true' = ANY (c.reloptions)) THEN
    RAISE EXCEPTION 'viec_may_dong_verify: building_coverage' USING ERRCODE = '55000';
  END IF;
END $verify$;

COMMIT;
