// @vitest-environment node
// Kiểm tra FULL tối đa 3 ngày (migration 20261228051919). Chạy NGUYÊN tệp trên PGlite:
//   - thân cũ của tuyến và nguồn máy giao việc lấy từ kho, chụp kết quả trước rồi so sau khi áp;
//   - hai hàm vá trên thân đang chạy (tóm tắt đội, báo cáo) được thay bằng thân rút gọn mang đúng đoạn cần vá, md5 đổi theo.
// Kết quả của đội vận hành được đối chiếu với một bộ lịch viết riêng ở đây, không lấy lại công thức của SQL.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { thanHamSong } from "../../../scripts/lib/than-ham-song.mjs";

const doc = (ten: string) => readFileSync(`supabase/migrations/${ten}.sql`, "utf8").replace(/\r/g, "");
const MOI = doc("20261228051919_full_toi_da_3_ngay");
const md5 = (s: string) => createHash("md5").update(s).digest("hex");
function ham(ten: string, dau: string) {
  const t = doc(ten), i = t.indexOf("CREATE OR REPLACE FUNCTION " + dau);
  if (i < 0) throw new Error(dau);
  const the = /AS\s+(\$\w*\$)/.exec(t.slice(i))![1], a = t.indexOf(the, i) + the.length;
  return t.slice(i, t.indexOf(the, a) + the.length) + ";";
}

// ---- Bộ lịch đối chiếu -------------------------------------------------------------------------------------------------
const E = /han >= DATE '(\d{4}-\d\d-\d\d)'/.exec(MOI)![1];
const cong = (d: string, n: number) => new Date(Date.parse(d + "T00:00Z") + n * 864e5).toISOString().slice(0, 10);
const cach = (a: string, b: string) => Math.round((Date.parse(a) - Date.parse(b)) / 864e5);
/** Ngày công ty nghỉ → ngày khai. */
type Nghi = Record<string, string>;
const khaiSom = (...ngay: string[]): Nghi => Object.fromEntries(ngay.map((d) => [d, "2026-12-01"]));
const chuNhat = (d: string) => new Date(d + "T00:00Z").getUTCDay() === 0;
const diLam = (d: string, nghi: Nghi) => !chuNhat(d) && !nghi[d];
const ngayLamTu = (d: string, nghi: Nghi): string => (diLam(d, nghi) ? d : ngayLamTu(cong(d, 1), nghi));
function hanDung(full: string, nghi: Nghi) {
  const trong = [3, 2, 1].map((n) => cong(full, n));
  const cuoi = trong.find((d) => diLam(d, nghi));
  const biet = cuoi && trong.every((d) => d <= cuoi || chuNhat(d) || nghi[d] < cuoi);
  const moi = biet ? cuoi : ngayLamTu(cong(full, 4), nghi);
  return moi >= E ? moi : [ngayLamTu(cong(full, 6), nghi), ngayLamTu(E, nghi)].sort()[0];
}

const CTY = "aaaa0000-0000-4000-8000-000000000001", CTY2 = "bbbb0000-0000-4000-8000-000000000002";
const id = (k: number, n: number) => `${String(k).repeat(8)}-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [A, B, CHU, NGOAI, KHAC, KHONG_CTY] = [1, 2, 3, 4, 5, 6].map((n) => id(1, n));
const NGAY = Array.from({ length: 16 }, (_, i) => cong("2026-12-26", i));
const LICH: Nghi[] = [
  {}, khaiSom("2026-12-31", "2027-01-01", "2027-01-02"),
  { "2026-12-31": "2026-12-31", "2027-01-01": "2026-12-20", "2027-01-05": "2027-01-04", "2027-01-08": "2027-01-06" },
  { [E]: E, "2027-01-04": "2027-01-04" },
];

const DOAN_BAO_CAO = /\$new\$('full_late_cycles', CASE[\s\S]*?\) END,\n)/.exec(doc("20261217050059_full_visit_six_days"))![1];
const THAN_DOI = `
DECLARE
  v_route jsonb := current_setting('test.tuyen')::jsonb;
  v_today date := current_setting('test.today')::date;
  v_date date := COALESCE(p_date, v_today);
BEGIN
  RETURN jsonb_build_object(
      'due_remaining', (
        SELECT count(*)
        FROM jsonb_array_elements(v_route) r
        WHERE (r->>'priority_bucket')::int IN (0, 1)
          AND NOT (r->>'visited_today')::boolean
      ));
END `;
const THAN_BAO_CAO = `
DECLARE
  v_org uuid := p_org; v_to date := p_to;
  v_buildings uuid[] := current_setting('test.toa')::uuid[];
  v_route jsonb := (SELECT jsonb_agg(jsonb_build_object('building_id', x)) FROM unnest(current_setting('test.toa')::uuid[]) x);
BEGIN
  RETURN jsonb_build_object(
        ${DOAN_BAO_CAO}'xong', true);
END `;
/** Tệp migration với md5 của hai hàm vá trỏ vào thân rút gọn (hai đoạn thay lấy đúng trong tệp). */
function banThu() {
  const cap = [...MOI.matchAll(/ARRAY\[\$cu\$([\s\S]*?)\$cu\$,\n\$moi\$([\s\S]*?)\$moi\$\]/g)];
  const va = (than: string) => cap.reduce((t, [, cu, moi]) => t.replace(cu, () => moi), than);
  let sql = MOI;
  for (const [ten, than] of [["staff_day_team_v1(date,uuid)", THAN_DOI], ["staff_period_report_v1(date,date,uuid)", THAN_BAO_CAO]]) {
    const dong = sql.split("\n").find((d) => d.includes(`'public.${ten}', '`))!;
    const [cu, moi] = dong.match(/[0-9a-f]{32}/g)!;
    sql = sql.replace(cu, md5(than)).replace(moi, md5(va(than)));
  }
  return { sql, soCap: cap.length };
}

type Dong = {
  building_id: string; last_full_date: string | null; days_since_full: number | null; full_interval_days: number;
  priority_bucket: number; priority_label: string; color: string; touch_sla_days: number;
};
type DenHan = { building_id: string; manager_user_id: string | null; full_days: number };
type Anh = Record<string, { tuyen: Record<string, Dong[]>; giao: Record<string, DenHan[]> }>;

const db = new PGlite();
const NGUOI = { A, B, CHU, NGOAI, KHAC, KHONG_CTY };
async function datLich(nghi: Nghi) {
  await db.exec("DELETE FROM public.salary_holidays");
  for (const [d, khai] of Object.entries(nghi))
    await db.exec(`INSERT INTO public.salary_holidays SELECT c, '${d}', '${khai} 08:00+07' FROM unnest('{${CTY},${CTY2}}'::uuid[]) c`);
}
async function chup(nguoi: (keyof typeof NGUOI)[]) {
  const kq: Anh = {};
  for (const [l, nghi] of LICH.entries()) {
    await datLich(nghi);
    for (const d of NGAY) {
      await db.exec(`SELECT set_config('test.today','${d}',false)`);
      const o: Anh[string] = { tuyen: {}, giao: {} };
      for (const t of nguoi)
        o.tuyen[t] = (await db.query<Dong>("SELECT c.*, c.last_full_date::text FROM public.v5_route_candidates($1) c", [NGUOI[t]])).rows;
      for (const c of [CTY, CTY2])
        o.giao[c] = (await db.query<DenHan>("SELECT building_id, manager_user_id, full_days FROM app_private.inspection_due_buildings_v1($1,$2::date)", [c, d])).rows;
      kq[`${l}|${d}`] = o;
    }
  }
  return kq;
}
let truoc: Anh, sau: Anh;

beforeAll(async () => {
  await db.exec(`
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
CREATE FUNCTION public.staff_day_team_v1(p_date date, p_org uuid) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path TO 'pg_catalog','public','app_private' SET plan_cache_mode TO 'force_generic_plan' AS $function$${THAN_DOI}$function$;
CREATE FUNCTION public.staff_period_report_v1(p_from date, p_to date, p_org uuid) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path TO 'pg_catalog','public','app_private' AS $function$${THAN_BAO_CAO}$function$;
CREATE FUNCTION app_private.staff_day_events_v1(uuid,date,uuid[]) RETURNS jsonb LANGUAGE sql STABLE AS
  $$ SELECT COALESCE(jsonb_agg(jsonb_build_object('kind', CASE status WHEN 'open' THEN 'session_open' ELSE 'session_done' END, 'building_id', building_id)), '[]')
     FROM public.inspection_sessions WHERE user_id=$1 AND session_date=$2 $$;
REVOKE ALL ON FUNCTION public.staff_period_report_v1(date,date,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.staff_period_report_v1(date,date,uuid) TO authenticated;
`);
  for (const [tep, dau] of [
    ["20261218092724_lich_ngay_lam_va_cai_dat_cong_ty", "app_private.org_is_workday_v1("],
    ["20261218092724_lich_ngay_lam_va_cai_dat_cong_ty", "app_private.org_next_workday_v1("],
    ["20261218103059_nguon_kiem_tra_nha_den_han", "app_private.inspection_full_interval_v1("],
    ["20261218103059_nguon_kiem_tra_nha_den_han", "app_private.inspection_full_days_v1("],
    ["20261218103059_nguon_kiem_tra_nha_den_han", "app_private.inspection_due_buildings_v1("],
    ["20261218103059_nguon_kiem_tra_nha_den_han", "app_private.job_autogen_inspection_due_v1("],
    ["20261223024715_tuyen_va_quyen_nhanh_hon", "public.v5_route_candidates("],
    ["20261109042700_staff_day_xem_theo_nguoi_v1", "app_private.staff_day_route_items_v1("],
    ["20260731061000_org_timezone_today", "app_private.org_timezone_v1("],
    ["20261218103057_bo_sinh_viec_lich_su_doi_han", "app_private.job_autogen_log_error_v1("],
    ["20261218103057_bo_sinh_viec_lich_su_doi_han", "app_private.job_deadline_shift_v1("],
    ["20261218103057_bo_sinh_viec_lich_su_doi_han", "app_private.job_deadline_on_day_v1("],
    ["20261218103101_nghi_phep_giu_viec_va_hop_chu", "app_private.job_holiday_shift_v1("],
    ["20261220021257_dong_bo_kpi_hom_nay", "app_private.work_items_v1("],
    ["20261220021257_dong_bo_kpi_hom_nay", "app_private.work_outcomes_v1("],
  ]) await db.exec(ham(tep, dau));

  // Mỗi nhóm 13 toà: FULL lần trước từ 17/12 tới 28/12, một nửa có thêm lần nữa quanh năm mới, một toà chưa từng FULL.
  await db.exec(`INSERT INTO public.nguoi VALUES ('${A}','${CTY}'),('${B}','${CTY}'),('${CHU}','${CTY}'),('${NGOAI}','${CTY}'),('${KHAC}','${CTY2}');
    INSERT INTO app_private.doi VALUES ('${CTY}','${A}'),('${CTY}','${B}'),('${CTY2}','${KHAC}');`);
  let n = 0;
  for (const [nguoi, cty] of [[A, CTY], [B, CTY], [NGOAI, CTY], [KHAC, CTY2], [null, CTY]] as const)
    for (let k = 0; k <= 12; k++) {
      const toa = id(2, ++n), ai = nguoi ? `'${nguoi}'` : "NULL";
      await db.exec(`INSERT INTO public.buildings(id,organization_id,name) VALUES ('${toa}','${cty}','Toa ${n}${"x".repeat(k % 3)}');
        INSERT INTO public.rooms(building_id,organization_id) VALUES ('${toa}','${cty}');
        INSERT INTO public.building_duties VALUES ('${cty}','${toa}',${ai},false);
        INSERT INTO public.staff_assignments(staff_id,building_id) VALUES ('${CHU}','${toa}'),('${KHONG_CTY}','${toa}');`);
      const lan = k === 12 ? [] : [cong("2026-12-17", k), ...(k % 2 ? [cong("2026-12-30", k % 5)] : [])];
      for (const d of lan) await db.exec(`INSERT INTO public.inspection_sessions(building_id,user_id,session_date,type,status) VALUES ('${toa}',${ai},'${d}','FULL','passed')`);
      if (k % 4 === 1) await db.exec(`INSERT INTO public.inspection_sessions(building_id,user_id,session_date,type,status) VALUES ('${toa}',${ai},'2026-12-29','QUICK','quick_done')`);
    }
  // Toà loại trừ: không ai phải kiểm.
  await db.exec(`INSERT INTO public.buildings(id,organization_id,name) VALUES ('${id(3, 1)}','${CTY}','Toa loai tru'); INSERT INTO public.rooms(building_id) VALUES ('${id(3, 1)}');
    INSERT INTO public.building_duties VALUES ('${CTY}','${id(3, 1)}','${A}',true);`);

  truoc = await chup(["CHU", "NGOAI", "KHAC", "KHONG_CTY"]);
  const { sql } = banThu();
  await db.exec(sql);
  await db.exec(sql);
  sau = await chup(["A", "B", "CHU", "NGOAI", "KHAC", "KHONG_CTY"]);
}, 120_000);
afterAll(() => db.close());

describe("hạn FULL của đội vận hành", () => {
  const han = async (full: string | null, nghi: Nghi = {}) => {
    await datLich(nghi);
    return (await db.query<{ h: string | null }>("SELECT app_private.full_cycle_due_v1($1,$2::date)::text h", [CTY, full])).rows[0].h;
  };

  it("đúng các câu chủ đã chốt", async () => {
    expect(await han("2026-12-28")).toBe("2026-12-31"); // thứ Hai → thứ Năm
    expect(await han("2027-01-07")).toBe("2027-01-09"); // +3 là Chủ nhật ⇒ về thứ Bảy
    expect(await han("2027-01-08")).toBe("2027-01-11"); // thứ Sáu → thứ Hai
    expect(await han("2026-12-28", khaiSom("2026-12-31"))).toBe("2026-12-30"); // công ty nghỉ 31/12 ⇒ về 30/12
  });

  it("ngày nghỉ khai muộn không kéo hạn về ngày đã qua", async () => {
    // FULL thứ Hai 04/01, hạn thường thứ Năm 07/01; chủ khai nghỉ 07/01 vào các ngày khác nhau.
    expect(await han("2027-01-04", { "2027-01-07": "2027-01-05" })).toBe("2027-01-06");
    for (const khai of ["2027-01-06", "2027-01-07", "2027-01-10"])
      expect(await han("2027-01-04", { "2027-01-07": khai }), khai).toBe("2027-01-08");
    // Chủ nhật luôn là ngày nghỉ, khai thêm lúc nào cũng không đổi hạn thứ Bảy.
    expect(await han("2027-01-07", { "2027-01-10": "2027-01-10" })).toBe("2027-01-09");
    // Hai người cùng khai một ngày: tính theo lần khai sớm nhất.
    await datLich({ "2027-01-07": "2027-01-07" });
    await db.exec(`INSERT INTO public.salary_holidays VALUES ('${CTY}','2027-01-07','2027-01-02 08:00+07')`);
    expect((await db.query<{ h: string }>(`SELECT app_private.full_cycle_due_v1('${CTY}','2027-01-04')::text h`)).rows[0].h).toBe("2027-01-06");
  });

  it("nghỉ dài hơn ba ngày thì hạn là ngày làm đầu tiên sau kỳ nghỉ; chưa từng FULL thì không có hạn", async () => {
    const tet = khaiSom(...Array.from({ length: 8 }, (_, i) => cong("2027-02-05", i)));
    expect(await han("2027-02-04", tet)).toBe("2027-02-13");
    expect(await han("2027-02-03", tet)).toBe("2027-02-04");
    expect(await han(null)).toBeNull();
  });

  it("chuyển tiếp: hạn mới đã qua thì dồn về ngày bắt đầu, không muộn hơn hạn cũ", async () => {
    expect(diLam(E, {})).toBe(true);
    expect(await han(cong(E, -5))).toBe(E);
    expect(await han(cong(E, -6))).toBe(E);
    expect((await han(cong(E, -8)))! < E).toBe(true);
    // Sau khi áp, công ty mới khai nghỉ đúng ngày bắt đầu: dồn sang ngày làm kế tiếp.
    expect(await han(cong(E, -5), { [E]: E })).toBe(ngayLamTu(cong(E, 1), {}));
  });

  it("khớp bộ lịch đối chiếu trên 14 tháng, mọi kiểu nghỉ", async () => {
    // Rải ngày nghỉ khai trước, khai đúng ngày và khai sau khắp năm, có cả cụm liền nhau và ngày rơi Chủ nhật.
    const rai = Object.fromEntries(Array.from({ length: 80 }, (_, i) => {
      const d = cong("2027-01-02", i * 5 + (i % 3));
      return [d, cong(d, [-9, -2, -1, 0, 3][i % 5])];
    }));
    for (const nghi of [...LICH, khaiSom(...Array.from({ length: 9 }, (_, i) => cong("2027-02-04", i))), rai]) {
      await datLich(nghi);
      const { rows } = await db.query<{ d: string; h: string }>(
        "SELECT d::date::text d, app_private.full_cycle_due_v1($1, d::date)::text h FROM generate_series(date '2026-12-15', date '2028-02-15', '1 day') d", [CTY]);
      expect(rows.filter((r) => r.h !== hanDung(r.d, nghi))).toEqual([]);
    }
  }, 30_000);
});

describe("tuyến và việc máy giao", () => {
  const moiAnh = () => Object.entries(sau).map(([k, anh]) => ({ nghi: LICH[+k.split("|")[0]], d: k.split("|")[1], k, anh }));

  it("người trong đội: nhóm, nhãn, màu và số ngày tới hạn đúng cho mọi toà mọi ngày", () => {
    const sai: unknown[] = [], nhan = new Set<string>();
    for (const { nghi, d, k, anh } of moiAnh())
      for (const t of ["A", "B"]) {
        expect(anh.tuyen[t]).toHaveLength(13);
        for (const r of anh.tuyen[t]) {
          const full = r.last_full_date, den = full && hanDung(full, nghi), lam = diLam(d, nghi);
          const nhom = full === d ? 4 : !den || d >= den ? (lam ? 0 : 2) : 3;
          const mong = {
            nhom, mau: nhom === 0 ? "red" : "green", ky: full && den ? cach(den, full) : 3,
            nhan: ({ 0: "mandatory_full", 2: "due_soon", 4: "checked_today" } as Record<number, string>)[nhom]
              ?? (lam && den! <= ngayLamTu(cong(d, 1), nghi) ? "full_upcoming" : "full_later"),
          };
          nhan.add(r.priority_label);
          const thay = { nhom: r.priority_bucket, mau: r.color, ky: r.full_interval_days, nhan: r.priority_label };
          if (JSON.stringify(thay) !== JSON.stringify({ nhom: mong.nhom, mau: mong.mau, ky: mong.ky, nhan: mong.nhan })) sai.push({ k, t, full, thay, mong });
        }
      }
    expect(sai).toEqual([]);
    expect([...nhan].sort()).toEqual(["checked_today", "due_soon", "full_later", "full_upcoming", "mandatory_full"]);
  });

  it("toà bắt buộc trên tuyến đúng bằng toà máy giao việc, kể cả toà chưa giao; toà loại trừ không có việc", () => {
    for (const { nghi, d, k, anh } of moiAnh()) {
      const giao = (ai: string | null) => anh.giao[CTY].filter((x) => x.manager_user_id === ai).map((x) => x.building_id).sort();
      for (const [t, ai] of [["A", A], ["B", B]] as const)
        expect(anh.tuyen[t].filter((r) => r.priority_bucket === 0).map((r) => r.building_id).sort(), k + t).toEqual(giao(ai));
      // Toà chưa giao (nhóm thứ năm, cùng dãy ngày FULL với nhóm A) vẫn sinh việc theo hạn 3 ngày cho hộp của chủ.
      expect(giao(null).length, k).toBe(giao(A).length);
      if (!diLam(d, nghi)) expect(anh.giao[CTY]).toEqual([]);
      expect(anh.giao[CTY].some((x) => x.building_id === id(3, 1))).toBe(false);
    }
  });

  it("chủ, người ngoài đội, công ty khác và người không có công ty: không đổi một dòng nào", () => {
    let dong = 0;
    for (const k of Object.keys(truoc)) {
      for (const t of ["CHU", "NGOAI", "KHAC", "KHONG_CTY"]) { expect(sau[k].tuyen[t], k + t).toEqual(truoc[k].tuyen[t]); dong += truoc[k].tuyen[t].length; }
      const ngoai = (x: DenHan) => x.manager_user_id === NGOAI;
      expect(sau[k].giao[CTY].filter(ngoai)).toEqual(truoc[k].giao[CTY].filter(ngoai));
      expect(sau[k].giao[CTY2]).toEqual(truoc[k].giao[CTY2]);
    }
    expect(dong).toBeGreaterThan(1000);
    expect(new Set(Object.values(truoc).flatMap((x) => x.tuyen.NGOAI.map((r) => r.priority_label)))).toContain("visit_due");
  });
});

describe("phiếu kiểm tra nhà khi chủ bỏ ngày nghỉ", () => {
  const VIEC = id(5, 1);
  /** Phiếu máy giao sáng ngày `han` cho lần FULL `full`; lịch nghỉ là `nghi`. */
  async function giao(full: string, han: string, nghi: Nghi, { cty = CTY, ai = A, doiTay = "" } = {}) {
    await datLich(nghi);
    await db.exec(`DELETE FROM public.job_deadline_changes; DELETE FROM public.job_sources; DELETE FROM public.jobs WHERE source_kind='SYSTEM';
      INSERT INTO public.jobs(id,organization_id,assignee_id,user_id,status,source_kind,deadline,created_at)
        VALUES ('${VIEC}','${cty}','${ai}','${ai}','IN_PROGRESS','SYSTEM','${han} 23:59:59.999+07','${han} 00:15+07');
      INSERT INTO public.job_sources VALUES ('${cty}','INSPECTION_DUE','${VIEC}','OPEN','{"last_full":"${full}"}');`);
    if (doiTay) await db.exec(`INSERT INTO public.job_deadline_changes(organization_id,job_id,seq,kind,status) VALUES ('${cty}','${VIEC}',1,'${doiTay}','APPLIED')`);
  }
  const hanPhieu = async (viec = VIEC) =>
    (await db.query<{ d: string }>(`SELECT (deadline AT TIME ZONE 'Asia/Ho_Chi_Minh')::text d FROM public.jobs WHERE id='${viec}'`)).rows[0].d;
  /** Giao phiếu, giữa trưa chủ đổi lịch nghỉ thành `nghi` rồi máy quét hai lượt. */
  async function quet(full: string, han: string, nghi: Nghi, { cty = CTY, ai = A, doiTay = "", trua = han } = {}) {
    await giao(full, han, nghi, { cty, ai, doiTay });
    const truocQuet = await chamNgay(han, ai, cty);
    const so = async () => (await db.query<{ n: number }>(`SELECT app_private.job_holiday_shift_v1('${cty}','${trua} 12:15+07') n`)).rows[0].n;
    const lan = [await so(), await so()];
    await db.exec(`UPDATE public.job_deadline_changes SET created_at='${trua} 12:15+07'`);
    return { lan, han: await hanPhieu(), truocQuet };
  }
  /** Kết quả máy chấm cho phiếu đó trong ngày. */
  const chamNgay = async (d: string, ai = A, cty = CTY) =>
    (await db.query<{ result: string }>(`SELECT result FROM app_private.work_outcomes_v1('${cty}','${ai}','${d}') WHERE job='${VIEC}'`)).rows.map((r) => r.result);

  it("hạn của kỳ lùi ra sau thì phiếu theo hạn mới; làm đúng hạn mới không bị tính bỏ việc", async () => {
    expect(hanDung("2027-03-01", khaiSom("2027-03-04"))).toBe("2027-03-03");
    const kq = await quet("2027-03-01", "2027-03-03", {});
    expect(kq).toEqual({ lan: [1, 0], han: "2027-03-04 23:59:59.999", truocQuet: ["ABANDONED"] });
    expect(await chamNgay("2027-03-03")).toEqual([]);
    const { rows } = await db.query("SELECT kind, status, reason_group, reason_text FROM public.job_deadline_changes");
    expect(rows).toEqual([{ kind: "HOLIDAY_SHIFT", status: "APPLIED", reason_group: "HOLIDAY",
      reason_text: "Công ty bỏ ngày nghỉ, hạn kiểm tra FULL chuyển từ 03/03/2027 sang 04/03/2027." }]);
    await db.exec(`UPDATE public.jobs SET status='COMPLETED', completion_time='2027-03-04 10:00+07' WHERE id='${VIEC}'`);
    expect(await chamNgay("2027-03-04")).toEqual(["DONE"]);
  });

  it("phiếu luôn trùng hạn trên tuyến sau lượt quét, dù bỏ ngày nghỉ nào", async () => {
    let doi = 0;
    for (const cum of [["2027-03-04"], ["2027-03-03", "2027-03-04"], ["2027-03-08", "2027-03-09", "2027-03-10"], ["2027-03-06", "2027-03-12"]])
      for (let k = 0; k < 14; k++) {
        const full = cong("2027-02-25", k), cu = khaiSom(...cum), han = hanDung(full, cu);
        for (const bo of cum) {
          const moi = khaiSom(...cum.filter((d) => d !== bo)), dung = hanDung(full, moi);
          const kq = await quet(full, han, moi);
          expect(kq.han.slice(0, 10), `${full} bỏ ${bo}`).toBe(dung > han ? dung : han);
          doi += kq.lan[0];
        }
      }
    expect(doi).toBeGreaterThan(5);
  }, 30_000);

  it("không đụng phiếu đã dời tay, phiếu quá hạn, phiếu theo luật cũ và công ty khác", async () => {
    for (const doiTay of ["POSTPONE", "OWNER_SET", "LEAVE_DEFER"])
      expect(await quet("2027-03-01", "2027-03-03", {}, { doiTay }), doiTay).toMatchObject({ lan: [0, 0], han: "2027-03-03 23:59:59.999" });
    expect((await quet("2027-03-01", "2027-03-03", {}, { trua: "2027-03-04" })).lan).toEqual([0, 0]);
    expect((await quet("2027-03-01", "2027-03-08", {}, { ai: NGOAI })).lan).toEqual([0, 0]);
    expect((await quet("2027-03-01", "2027-03-03", {}, { cty: CTY2, ai: KHAC })).lan).toEqual([0, 0]);
  });

  // Thao tác xoá dùng đồng hồ thật, nên lấy ngày xa: FULL thứ Hai 06/03/2090, nghỉ thứ Năm 09/03 thì hạn là thứ Tư 08/03.
  const FULL_XA = "2090-03-06", HAN_XA = "2090-03-08", NGHI_XA = "2090-03-09", HOM_SAU = "2090-03-10";
  const xoaNghi = (cty = CTY, ngay = NGHI_XA) => db.exec(`DELETE FROM public.salary_holidays WHERE organization_id='${cty}' AND holiday_date='${ngay}'`);

  it("xoá ngày nghỉ thì phiếu theo hạn mới ngay trong thao tác đó, không đợi lượt quét", async () => {
    await giao(FULL_XA, HAN_XA, khaiSom(NGHI_XA));
    expect(hanDung(FULL_XA, khaiSom(NGHI_XA))).toBe(HAN_XA);
    await xoaNghi();
    expect(await hanPhieu()).toBe(NGHI_XA + " 23:59:59.999");
    expect((await db.query("SELECT kind, created_at::date = now()::date hom_nay FROM public.job_deadline_changes")).rows).toEqual([{ kind: "HOLIDAY_SHIFT", hom_nay: true }]);
  });

  it("khai nhầm hai ngày rồi xoá từng ngày: phiếu FULL theo hạn của kỳ, việc máy giao khác giữ nguyên hạn", async () => {
    // Lượt quét chỉ dời việc có hạn trong 400 ngày tới, nên ca này lấy thứ Hai cách hôm nay ít nhất hai tuần.
    const { rows: [{ d: thuHai }] } = await db.query<{ d: string }>("SELECT (date_trunc('week', now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date + 21)::text d");
    const [thuTu, thuNam, thuSau] = [2, 3, 4].map((n) => cong(thuHai, n));
    await giao(thuHai, thuTu, khaiSom(thuNam, thuSau));
    const KHAC_LOAI = id(5, 2);
    await db.exec(`INSERT INTO public.jobs(id,organization_id,assignee_id,user_id,status,source_kind,deadline) VALUES ('${KHAC_LOAI}','${CTY}','${A}','${A}','IN_PROGRESS','SYSTEM','${thuNam} 23:59:59.999+07');
      INSERT INTO public.job_sources VALUES ('${CTY}','TURNOVER','${KHAC_LOAI}','OPEN','{}');`);
    const han = [];
    for (const ngay of [thuSau, thuNam]) {
      await xoaNghi(CTY, ngay);
      han.push([(await hanPhieu()).slice(0, 10), (await hanPhieu(KHAC_LOAI)).slice(0, 10)]);
    }
    expect(han).toEqual([[thuTu, thuNam], [thuNam, thuNam]]);
  });

  it("xoá rồi khai lại nhiều lần trong ngày hạn: đã báo hạn muộn hơn thì không rút lại", async () => {
    await giao(FULL_XA, HAN_XA, khaiSom(NGHI_XA, HOM_SAU));
    await xoaNghi();
    await db.exec(`INSERT INTO public.salary_holidays VALUES ('${CTY}','${NGHI_XA}','${HAN_XA} 09:00+07')`);
    await xoaNghi(CTY, HOM_SAU);
    expect((await hanPhieu()).slice(0, 10)).toBe(HOM_SAU);
    await xoaNghi();
    expect((await db.query(`SELECT app_private.full_cycle_due_v1('${CTY}','${FULL_XA}')::text han`)).rows).toEqual([{ han: NGHI_XA }]);
    expect((await hanPhieu()).slice(0, 10)).toBe(HOM_SAU);
  });

  it("máy giao việc đang tắt, hoặc ngày nghỉ của công ty khác: xoá không đụng phiếu", async () => {
    await giao(FULL_XA, HAN_XA, khaiSom(NGHI_XA));
    await db.exec("SELECT set_config('test.may','tat',false)");
    await xoaNghi();
    await db.exec("SELECT set_config('test.may','',false)");
    expect(await hanPhieu()).toBe(HAN_XA + " 23:59:59.999");
    // Công ty khác: việc máy giao rơi Chủ nhật sắp tới vẫn chờ lượt quét như trước.
    const nay = new Date().toISOString().slice(0, 10), cn = cong(nay, 7 - new Date(nay + "T00:00Z").getUTCDay());
    await giao(FULL_XA, cn, khaiSom(NGHI_XA), { cty: CTY2, ai: KHAC });
    await xoaNghi(CTY2);
    expect(await hanPhieu()).toBe(cn + " 23:59:59.999");
  });

  /** Hàm dời phiếu hỏng với mã lỗi `ma`; cả ca nằm trong giao dịch huỷ. */
  const hongVoi = (ma: string) => db.exec(`BEGIN; CREATE OR REPLACE FUNCTION app_private.full_ticket_follow_due_v1(p_org uuid, p_now timestamptz)
    RETURNS integer LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'hong thu' USING ERRCODE='${ma}'; END $$`);

  it("dời phiếu bị lỗi thì vẫn xoá được ngày nghỉ, lỗi nằm trong nhật ký của máy", async () => {
    await giao(FULL_XA, HAN_XA, khaiSom(NGHI_XA));
    await hongVoi("P0001");
    await xoaNghi();
    const con = await db.query(`SELECT 1 FROM public.salary_holidays WHERE organization_id='${CTY}'`);
    const nhatKy = await db.query("SELECT organization_id, source, message FROM app_private.job_autogen_errors");
    await db.exec("ROLLBACK");
    expect(con.rows).toEqual([]);
    expect(nhatKy.rows).toEqual([{ organization_id: CTY, source: "HOLIDAY_SHIFT", message: "hong thu" }]);
  });

  it("xoá ngày nghỉ chỉ giữ đúng phiếu sắp dời: phiếu khác để yên cho lượt quét dời khỏi ngày nghỉ", async () => {
    await giao(FULL_XA, HAN_XA, khaiSom(NGHI_XA));
    // Chưa từng FULL; đã dời tay; hạn đang bằng hoặc muộn hơn hạn mới của kỳ; đã quá hạn; đã xong. Mỗi phiếu: [lần FULL, hạn, trạng thái].
    const khac: Record<string, [string | null, string, string]> = {
      [id(5, 3)]: [null, HAN_XA, "IN_PROGRESS"], [id(5, 4)]: [FULL_XA, HAN_XA, "IN_PROGRESS"], [id(5, 5)]: [FULL_XA, NGHI_XA, "IN_PROGRESS"],
      [id(5, 6)]: [FULL_XA, HOM_SAU, "IN_PROGRESS"], [id(5, 7)]: ["2026-12-01", "2026-12-04", "IN_PROGRESS"], [id(5, 8)]: [FULL_XA, HAN_XA, "COMPLETED"],
    };
    for (const [viec, [full, han, tt]] of Object.entries(khac))
      await db.exec(`INSERT INTO public.jobs(id,organization_id,assignee_id,user_id,status,source_kind,deadline) VALUES ('${viec}','${CTY}','${A}','${A}','${tt}','SYSTEM','${han} 23:59:59.999+07');
        INSERT INTO public.job_sources VALUES ('${CTY}','INSPECTION_DUE','${viec}','OPEN','${JSON.stringify({ last_full: full })}');`);
    await db.exec(`INSERT INTO public.job_deadline_changes(organization_id,job_id,seq,kind,status) VALUES ('${CTY}','${id(5, 4)}',1,'POSTPONE','APPLIED')`);
    /** Dấu vết trên từng dòng việc: đổi khi dòng bị khoá hoặc bị sửa. */
    const vet = async () => Object.fromEntries((await db.query<{ id: string; v: string }>("SELECT id, xmin||'/'||xmax v FROM public.jobs WHERE source_kind='SYSTEM'")).rows.map((r) => [r.id, r.v]));
    await db.exec("BEGIN");
    const cu = await vet();
    await xoaNghi();
    const moi = await vet(), hanMoi = await hanPhieu();
    await db.exec("ROLLBACK");
    expect(Object.keys(cu).filter((k) => cu[k] !== moi[k])).toEqual([VIEC]);
    expect(hanMoi.slice(0, 10)).toBe(NGHI_XA);
  });

  it("phiếu đang bị giữ: đợi tối đa 5 giây, quá thì chưa xoá ngày nghỉ và báo lỗi để chủ thử lại", async () => {
    const { rows: [ham] } = await db.query<{ than: string; dat: string[] }>(
      "SELECT prosrc than, proconfig dat FROM pg_proc WHERE oid='app_private.salary_holiday_removed_v1()'::regprocedure");
    expect(ham.dat).toContain("lock_timeout=5s");
    // Chỉ dòng của iHome: công ty khác xoá ngày nghỉ không phải đợi khoá phiếu.
    const { rows: [trg] } = await db.query<{ d: string }>("SELECT pg_get_triggerdef(oid) d FROM pg_trigger WHERE tgname='z30_salary_holiday_removed'");
    expect(trg.d).toContain(`WHEN ((old.organization_id = '${CTY}'::uuid))`);
    // PGlite chỉ có một kết nối nên phần đợi thật thử trên TEST. Khoá sinh phiếu phải lấy trước khi đọc phiếu, nếu không thì phiếu
    // lượt quét vừa sinh mà chưa ghi xong sẽ bị sót. Phiếu đang bị giữ thì nhả hết rồi thử lại, không giữ phiếu này mà đợi phiếu kia.
    const gon = (than: string) => than.replace(/--.*/g, "").replace(/\s+/g, " ");
    const xoa = /PERFORM pg_catalog\.pg_advisory_xact_lock\(.*?\); LOOP BEGIN PERFORM 1 FROM public\.job_sources s (.*?) FOR UPDATE OF j NOWAIT; EXIT; EXCEPTION WHEN lock_not_available THEN IF pg_catalog\.clock_timestamp\(\) >= v_het THEN RAISE; END IF; END; PERFORM pg_catalog\.pg_sleep\(0\.1\); END LOOP; PERFORM app_private\.full_ticket_follow_due_v1\(/
      .exec(gon(ham.than))![1]!;
    expect(ham.than).toContain("v_het constant timestamptz := pg_catalog.clock_timestamp() + interval '5 seconds';");
    // Hai chỗ phải chọn đúng cùng một tập phiếu: sót thì có phiếu không được đợi, thừa thì giữ phiếu mình không dời.
    const { rows: [doi] } = await db.query<{ than: string }>(
      "SELECT prosrc than FROM pg_proc WHERE oid='app_private.full_ticket_follow_due_v1(uuid,timestamptz)'::regprocedure");
    expect(xoa.split("OLD.organization_id").join("p_org")).toBe(
      /FROM public\.job_sources s (.*?) FOR UPDATE OF j SKIP LOCKED/.exec(gon(doi.than))![1]!.replace(`p_org = '${CTY}'::uuid AND `, ""));
    for (const ma of ["55P03", "40P01"]) {
      await giao(FULL_XA, HAN_XA, khaiSom(NGHI_XA));
      await hongVoi(ma);
      await expect(xoaNghi(), ma).rejects.toMatchObject({ code: ma });
      await db.exec("ROLLBACK");
      expect((await db.query(`SELECT 1 FROM public.salary_holidays WHERE organization_id='${CTY}'`)).rows, ma).toHaveLength(1);
    }
  });

  it("xoá ngày nghỉ và bước sinh phiếu của lượt quét giữ cùng một khoá riêng, không giữ khoá của cả lượt quét", async () => {
    /** Các khoá mà `viec` giữ tới hết giao dịch. */
    const khoa = async (viec: () => Promise<unknown>) => {
      await db.exec("BEGIN");
      try {
        await viec();
        return (await db.query<{ k: string }>(
          "SELECT ((classid::bigint << 32) | objid::bigint)::text k FROM pg_locks WHERE locktype='advisory'")).rows.map((r) => r.k);
      } finally {
        await db.exec("ROLLBACK");
      }
    };
    await giao(FULL_XA, HAN_XA, khaiSom(NGHI_XA));
    const xoa = await khoa(() => xoaNghi());
    const sinh = await khoa(async () => {
      await db.exec(`DELETE FROM public.job_sources; ALTER TABLE public.job_sources ADD COLUMN id uuid, ADD COLUMN source_ref_id uuid, ADD COLUMN close_reason text;
        ALTER TABLE public.jobs ADD COLUMN assignee_name text;
        CREATE FUNCTION app_private.inspection_jobs_complete_v1(uuid,uuid) RETURNS integer LANGUAGE sql AS $$ SELECT 0 $$;
        CREATE FUNCTION app_private.building_excluded_v1(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
        CREATE FUNCTION app_private.staff_on_leave_v1(uuid,date) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
        CREATE FUNCTION app_private.job_system_type_id_v1(uuid,text) RETURNS uuid LANGUAGE sql AS $$ SELECT gen_random_uuid() $$;
        CREATE FUNCTION app_private.job_source_spawn_v1(uuid,text,text,uuid,text,uuid,uuid,uuid,uuid,timestamptz,text,text,text,jsonb,
          OUT o_created boolean, OUT o_job_id uuid) LANGUAGE sql AS $$ SELECT true, gen_random_uuid() $$;`);
      const { rows } = await db.query<{ r: Record<string, number> }>("SELECT app_private.job_autogen_inspection_due_v1($1,'2026-12-30 09:00+07') r", [CTY]);
      expect(rows[0].r.created).toBe(sau["0|2026-12-30"].giao[CTY].length);
      expect(rows[0].r.created).toBeGreaterThan(0);
    });
    // Biểu thức khoá lấy trong thân job_autogen_run_v1 đang sống: giữ khoá này thì lượt 23:45 bỏ luôn việc dời hạn của việc khác.
    const caLuot = /pg_try_advisory_xact_lock\((pg_catalog\.hashtextextended\('job_autogen_v1:' \|\| p_org::text, 0\))\)/
      .exec(thanHamSong("app_private.job_autogen_run_v1").than)![1]!.replace("p_org::text", `'${CTY}'`);
    expect(xoa).toHaveLength(1);
    expect(sinh).toEqual(xoa);
    expect((await db.query(`SELECT (${caLuot})::text k`)).rows).not.toEqual([{ k: xoa[0] }]);
    // Đang có người xoá thì lượt quét không đợi, và phải thử khoá trước khi đọc toà đến hạn: đọc trước thì còn theo lịch cũ.
    const than = /CREATE OR REPLACE FUNCTION app_private\.job_autogen_inspection_due_v1\([\s\S]*?\$fn\$;/.exec(MOI)![0].replace(/--.*/g, "").replace(/\s+/g, " ");
    expect(than).toMatch(/IF NOT pg_catalog\.pg_try_advisory_xact_lock\([^;]*\) THEN RETURN jsonb_build_object\([^;]*'skipped', 'busy'[^;]*; END IF; FOR r IN SELECT \* FROM app_private\.inspection_due_buildings_v1\(/);
  });

  it("khai nghỉ đúng ngày hạn vẫn dời như trước, trùng hạn trên tuyến", async () => {
    const nghi = { "2027-03-04": "2027-03-04" };
    expect(await quet("2027-03-01", "2027-03-04", nghi)).toMatchObject({ lan: [1, 0], han: hanDung("2027-03-01", nghi) + " 23:59:59.999" });
  });
});

describe("số đếm cho chủ", () => {
  it("chủ thấy việc còn dở ở toà chưa đến hạn: FULL kể cả tạm dừng, kiểm nhanh còn nợ; người ngoài đội giữ dòng cũ", async () => {
    const [dangLam, coMat, khac, nhanh, homQua, noThu] = [1, 2, 3, 4, 5, 7].map((n) => id(2, n));
    const ngoai = id(2, 27), daFull = [id(2, 6), id(2, 32)]; // toà đầu của NGOAI; hai toà đã FULL đúng 30/12 trong dữ liệu chung
    await datLich({});
    await db.exec(`BEGIN; SELECT set_config('test.today','2026-12-30',true);
      INSERT INTO public.inspection_sessions(building_id,user_id,session_date,type,status) VALUES
        ('${dangLam}','${A}','2026-12-30','FULL','open'), ('${coMat}','${A}','2026-12-30','FULL','presence'), ('${khac}','${B}','2026-12-30','FULL','open'),
        ('${nhanh}','${A}','2026-12-30','QUICK','open'), ('${homQua}','${A}','2026-12-29','FULL','open'), ('${ngoai}','${NGOAI}','2026-12-30','FULL','open');
      INSERT INTO public.salary_attendance_day VALUES
        ('${A}','2026-12-30','pending_check','[{"kind":"pending_check","building_id":"${noThu}"},{"kind":"khac","building_id":"${homQua}"}]'),
        ('${A}','2026-12-29','pending_check','[{"kind":"pending_check","building_id":"${homQua}"}]')`);
    type Tuyen = (Dong & { full_open?: boolean; quick_due?: boolean; visited_today: boolean })[];
    const doc = async (ai: string) => (await db.query<{ r: Tuyen }>(
      `SELECT app_private.staff_day_route_items_v1('${ai}','2026-12-30',ARRAY(SELECT id FROM public.buildings)) r`)).rows[0].r;
    const cuaA = await doc(A), cuaNgoai = await doc(NGOAI);
    // Đã có ngày công thì không còn nợ kiểm nhanh, giống pending_checks ở màn của người đó.
    await db.exec(`UPDATE public.salary_attendance_day SET status='ticked'`);
    const daCong = await doc(A);
    await db.exec("ROLLBACK");
    const toa = (r: Tuyen, dk: (x: Tuyen[number]) => unknown) => r.filter(dk).map((x) => x.building_id).sort();
    expect(cuaA).toHaveLength(13);
    expect(toa(cuaA, (r) => r.full_open)).toEqual([dangLam, coMat].sort());
    expect(toa(cuaA, (r) => r.quick_due)).toEqual([nhanh, noThu].sort());
    expect(toa(cuaA, (r) => r.visited_today)).toEqual([dangLam, coMat, nhanh, daFull[0]].sort());
    expect(toa(daCong, (r) => r.quick_due)).toEqual([nhanh]);
    expect(toa(cuaNgoai, (r) => r.visited_today)).toEqual([ngoai, daFull[1]].sort());
    expect(cuaNgoai.some((r) => "full_open" in r || "quick_due" in r)).toBe(false);
  });

  it("ghé toà không làm mất FULL bắt buộc khỏi số còn phải làm", async () => {
    const tuyen = [
      { priority_bucket: 0, priority_label: "mandatory_full", visited_today: true },
      { priority_bucket: 0, priority_label: "full_overdue", visited_today: true },
      { priority_bucket: 1, priority_label: "visit_due", visited_today: false },
      { priority_bucket: 3, priority_label: "full_upcoming", visited_today: false },
    ];
    await db.query("SELECT set_config('test.tuyen',$1,false), set_config('test.today',$2,false)", [JSON.stringify(tuyen), cong(E, 5)]);
    const conLai = async (ngay: string | null) =>
      (await db.query<{ n: number }>("SELECT (public.staff_day_team_v1($1::date,$2)->>'due_remaining')::int n", [ngay, CTY])).rows[0].n;
    expect(await conLai(null)).toBe(2);
    expect(await conLai(cong(E, 5))).toBe(2);
    expect(await conLai(E)).toBe(1); // xem ngày cũ: đếm như trước
  });

  let so = 0;
  async function tre(lan: string[], den: string, nghi: Nghi = {}, tu = "2026-12-01") {
    await datLich(nghi);
    const toa = id(4, ++so);
    for (const [i, d] of lan.entries())
      await db.exec(`INSERT INTO public.inspection_sessions(building_id,user_id,session_date,type,status) VALUES ('${toa}','${i % 2 ? B : A}','${d}','FULL','passed')`);
    await db.exec(`SELECT set_config('test.toa','{${toa}}',false)`);
    return (await db.query<{ n: number }>(`SELECT (public.staff_period_report_v1('${tu}','${den}','${CTY}')->>'full_late_cycles')::int n`)).rows[0].n;
  }

  it("luật mới: đúng hạn là 0, sang ngày sau hạn là 1 lần, kiểm bù muộn vẫn chỉ 1 lần", async () => {
    const full = cong(E, 6), h = hanDung(full, {}); // thứ Hai 04/01 ⇒ thứ Năm 07/01 khi E = 29/12
    expect(await tre([full, h], cong(h, 1))).toBe(0);
    expect(await tre([full], h)).toBe(0);
    expect(await tre([full], cong(h, 1))).toBe(1);
    expect(await tre([full, cong(h, 2)], cong(h, 3))).toBe(1);
    expect(await tre([full], cong(h, 9), {}, cong(h, 2))).toBe(0); // kỳ báo cáo bắt đầu sau ngày ghi trễ
  });

  it("kiểm đúng hạn rồi chủ mới khai nghỉ ngày đó: không thành trễ; chưa kiểm thì có thêm tới ngày làm kế tiếp", async () => {
    const nghi = { "2027-01-07": "2027-01-07" };
    expect(await tre(["2027-01-04", "2027-01-07"], "2027-01-09", nghi)).toBe(0);
    expect(await tre(["2027-01-04", "2027-01-08"], "2027-01-10", nghi)).toBe(0);
    expect(await tre(["2027-01-04"], "2027-01-08", nghi)).toBe(0);
    expect(await tre(["2027-01-04"], "2027-01-09", nghi)).toBe(1);
  });

  it.each([[41, "2027-03-15"], [130, "2027-06-12"], [365, "2028-02-02"]])(
    "nghỉ liền %i ngày: báo cáo riêng ngày ghi trễ và báo cáo cả kỳ cùng ra một lần", async (dai, han) => {
      const nghi = khaiSom(...Array.from({ length: dai }, (_, i) => cong("2027-02-02", i)));
      expect(hanDung("2027-02-01", nghi)).toBe(han);
      for (const tu of ["2027-02-01", cong(han, 1)]) expect(await tre(["2027-02-01"], cong(han, 1), nghi, tu), tu).toBe(1);
    }, 30_000);

  it("ranh giới ngày bắt đầu: hạn cũ bị đẩy tới đúng ngày bắt đầu, kiểm hôm đó không bị ghi trễ", async () => {
    const full = cong(E, -7), nghi = khaiSom(cong(E, -1));
    expect(hanDung(full, nghi)).toBe(E);
    expect(await tre([full, E], cong(E, 1), nghi)).toBe(0);
    expect(await tre([full], cong(E, 1), nghi)).toBe(1);
  });

  it("kỳ đã sang ngày 7 trước ngày bắt đầu giữ nguyên cách đếm cũ", async () => {
    const full = cong(E, -8);
    expect(await tre([full], cong(full, 6))).toBe(0);
    expect(await tre([full, cong(full, 7)], cong(full, 7))).toBe(1);
    expect(await tre([full, cong(full, 6)], cong(full, 7))).toBe(0);
  });
});

describe("tệp migration", () => {
  it("một ngày bắt đầu duy nhất, đủ bốn đoạn vá, giữ quyền và cấu hình hàm", async () => {
    expect([...MOI.matchAll(/session_date\+7 < date '(\d{4}-\d\d-\d\d)'/g)].map((m) => m[1])).toEqual([E]);
    expect([...MOI.matchAll(/DATE '(\d{4}-\d\d-\d\d)'/g)].every((m) => m[1] === E)).toBe(true);
    expect(banThu().soCap).toBe(4);
    const quyen = async (vai: string, fn: string) =>
      (await db.query<{ q: boolean }>("SELECT has_function_privilege($1,$2,'EXECUTE') q", [vai, fn])).rows[0].q;
    for (const vai of ["anon", "authenticated", "service_role"])
      for (const fn of ["app_private.full_cycle_due_v1(uuid,date)", "app_private.full_ticket_follow_due_v1(uuid,timestamptz)", "app_private.salary_holiday_removed_v1()"])
        expect(await quyen(vai, fn), fn).toBe(false);
    for (const vai of ["anon", "authenticated"]) expect(await quyen(vai, "public.v5_route_candidates(uuid)")).toBe(false);
    expect(await quyen("service_role", "public.v5_route_candidates(uuid)")).toBe(true);
    expect(await quyen("anon", "public.staff_period_report_v1(date,date,uuid)")).toBe(false);
    expect(await quyen("authenticated", "public.staff_period_report_v1(date,date,uuid)")).toBe(true);
    const { rows } = await db.query<{ proname: string }>("SELECT proname FROM pg_proc WHERE 'plan_cache_mode=force_generic_plan' = ANY (proconfig) ORDER BY 1");
    expect(rows.map((r) => r.proname)).toEqual(["staff_day_team_v1", "v5_route_candidates"]);
  });

  it("thân đang chạy khác bản đã rà thì dừng, không đè", async () => {
    await db.exec("BEGIN; CREATE OR REPLACE FUNCTION app_private.inspection_full_interval_v1(p_org uuid, p_user uuid, p_day date) RETURNS integer LANGUAGE sql AS $$ SELECT 9 $$;");
    await expect(db.exec(banThu().sql.replace("BEGIN;\nSET LOCAL", "SET LOCAL"))).rejects.toThrow(/khác bản đã rà/);
    await db.exec("ROLLBACK");
  });
});
