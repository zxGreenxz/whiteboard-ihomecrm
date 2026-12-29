// Nền PGlite cho các test về hạn kiểm tra FULL: bảng và hàm phụ mà tuyến, máy giao việc và báo cáo kỳ đọc tới.
// `public.vn_local_date(now())` trả ngày đặt ở `test.today` để thử được mọi ngày.
import { readFileSync } from "node:fs";

export const doc = (ten: string) => readFileSync(`supabase/migrations/${ten}.sql`, "utf8").replace(/\r/g, "");
/** Câu CREATE của một hàm, lấy nguyên trong tệp migration `ten`. */
export function ham(ten: string, dau: string) {
  const t = doc(ten), i = t.indexOf("CREATE OR REPLACE FUNCTION " + dau);
  if (i < 0) throw new Error(dau);
  const the = /AS\s+(\$\w*\$)/.exec(t.slice(i))![1], a = t.indexOf(the, i) + the.length;
  return t.slice(i, t.indexOf(the, a) + the.length) + ";";
}

export const FULL_CYCLE_SCHEMA = `
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA app_private; CREATE SCHEMA auth;
CREATE FUNCTION public.vn_local_date(timestamptz) RETURNS date LANGUAGE sql STABLE AS
  $$ SELECT CASE WHEN $1=now() THEN current_setting('test.today')::date ELSE ($1 AT TIME ZONE 'Asia/Ho_Chi_Minh')::date END $$;
CREATE TABLE public.salary_holidays(organization_id uuid, holiday_date date, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE app_private.doi(org uuid, user_id uuid);
CREATE FUNCTION app_private.staff_day_member_ids_v1(uuid,date) RETURNS SETOF uuid LANGUAGE sql STABLE AS $$ SELECT t.user_id FROM app_private.doi t WHERE t.org=$1 $$;
CREATE TABLE public.nguoi(id uuid, org uuid);
CREATE FUNCTION app_private.v5_salary_org_of_user_v1(uuid) RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT org FROM public.nguoi WHERE id=$1 $$;
CREATE FUNCTION app_private.org_active_member_v1(uuid,uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT EXISTS(SELECT 1 FROM public.nguoi WHERE org=$1 AND id=$2) $$;
CREATE FUNCTION app_private.v5_salary_config_for_org_v1(uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT '{"coverage_v5":{"full_interval_days":7}}'::jsonb $$;
CREATE FUNCTION public.get_salary_v5_config(uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT '{"coverage_v5":{"full_interval_days":7}}'::jsonb $$;
CREATE FUNCTION app_private.duty_can_view_v1(uuid,uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT true $$;
CREATE TABLE public.building_duties(organization_id uuid, building_id uuid PRIMARY KEY, manager_user_id uuid, excluded boolean DEFAULT false);
CREATE FUNCTION app_private.building_manager_v1(uuid) RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT manager_user_id FROM public.building_duties WHERE building_id=$1 AND NOT excluded $$;
CREATE TABLE public.staff_assignments(staff_id uuid, user_id uuid, area_id uuid, building_id uuid);
CREATE TABLE public.area_buildings(area_id uuid, building_id uuid);
CREATE TABLE public.buildings(id uuid PRIMARY KEY, organization_id uuid, name text, user_id uuid, latitude numeric, longitude numeric, street_address text,
  ward text, district text, province text, public_map_url text, deleted_at timestamptz, is_virtual boolean DEFAULT false, status text DEFAULT 'ACTIVE');
CREATE TABLE public.rooms(id uuid DEFAULT gen_random_uuid(), building_id uuid, deleted_at timestamptz, organization_id uuid);
CREATE TABLE public.contracts(room_id uuid, status text, deleted_at timestamptz, end_date date);
CREATE TABLE public.job_types(id uuid, organization_id uuid, on_site boolean);
CREATE TABLE public.jobs(id uuid DEFAULT gen_random_uuid(), building_id uuid, organization_id uuid, assignee_id uuid, job_type_id uuid, status text,
  deadline timestamptz, completion_time timestamptz, system_close_reason text, held_reason text, source_kind text, user_id uuid, title text, created_at timestamptz);
CREATE TABLE public.job_sources(organization_id uuid, source_type text, job_id uuid, state text, meta jsonb);
CREATE TABLE public.job_deadline_changes(id uuid DEFAULT gen_random_uuid(), organization_id uuid, job_id uuid, seq int, old_deadline timestamptz, new_deadline timestamptz, reason_group text,
  reason_text text, actor_id uuid, kind text, status text, owner_decision text, created_at timestamptz DEFAULT now());
CREATE TABLE app_private.job_autogen_errors(organization_id uuid, source text, run_at timestamptz, sqlstate text, message text, context text);
CREATE FUNCTION app_private.org_work_flag_v1(uuid,text) RETURNS boolean LANGUAGE sql STABLE AS
  $$ SELECT $2='autogen' AND COALESCE(current_setting('test.may',true),'')<>'tat' $$;
CREATE TABLE public.organization_timezones(organization_id uuid, timezone text);
CREATE TABLE public.salary_attendance_day(user_id uuid, work_date date, status text, evidence jsonb);
CREATE TABLE public.salary_monthly(organization_id uuid, user_id uuid, period_month date, locked_at timestamptz, paid numeric);
CREATE TABLE app_private.work_results(org uuid, person uuid, day date, job uuid, result text);
CREATE TABLE app_private.work_scores(org uuid, person uuid, day date, reply text);
CREATE TABLE app_private.work_weeks(org uuid, monday date);
CREATE TABLE public.profiles(id uuid, full_name text);
CREATE TABLE public.inspection_sessions(id uuid DEFAULT gen_random_uuid(), building_id uuid, user_id uuid, session_date date, type text, status text,
  started_at timestamptz DEFAULT now(), ended_at timestamptz);
CREATE TABLE app_private.full_visit_notes(organization_id uuid, actor uuid, building_id uuid, work_day date, early boolean, note text);
CREATE TABLE app_private.day_plans(id uuid, organization_id uuid, assignee uuid, title text, author uuid, starts date, first_min int, freq text,
  stopped_from date, paused_from date, created_at timestamptz);
CREATE FUNCTION app_private.day_due_v1(app_private.day_plans,date) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT true $$;
CREATE TABLE app_private.day_actions(organization_id uuid, plan uuid, work_day date, state text, job_id uuid, sender uuid, recipient uuid,
  job_completed timestamptz, happened timestamptz, seq bigint);
CREATE TABLE public.income_expenses(id uuid, organization_id uuid, user_id uuid, building_id uuid, room_id uuid, deleted_at timestamptz,
  collect_geofence_status text, created_at timestamptz, payment_collection_id uuid, reversal_of_income_expense_id uuid);
CREATE TABLE public.invoices(id uuid, organization_id uuid, building_id uuid, room_id uuid);
CREATE TABLE public.invoice_payment_collections(id uuid, organization_id uuid, invoice_id uuid, actor_id uuid, status text, collection_date date);
CREATE TABLE public.invoice_payment_tenders(organization_id uuid, collection_id uuid, voucher_id uuid, payment_method text);
CREATE TABLE app_private.gps_checkin_pings(organization_id uuid, user_id uuid, nearest_building_id uuid, nearest_distance_m int, is_mock boolean,
  fix_status text, recorded_at timestamptz);
CREATE VIEW public.building_coverage AS
  SELECT b.id building_id, b.name building_name, NULL::text cluster_id, l.ghe last_touch_date, l.full_cuoi last_full_date,
    public.vn_local_date(now())-l.ghe days_since_touch, public.vn_local_date(now())-l.full_cuoi days_since_full,
    (length(b.name)%2)::bigint vacant_rooms, 10::bigint rooms_total
  FROM public.buildings b, LATERAL (SELECT max(s.session_date) ghe, max(s.session_date) FILTER (WHERE s.type='FULL' AND s.status='passed') full_cuoi
    FROM public.inspection_sessions s WHERE s.building_id=b.id AND s.session_date<=public.vn_local_date(now())) l;
`;
