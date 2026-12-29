// @vitest-environment node
// Thời hạn kiểm tra nhà đặt riêng từng quản lý (migration 20261228223614). Chạy NGUYÊN tệp trên PGlite, trên các thân của
// 20261228051919; báo cáo kỳ dùng thân rút gọn mang đúng đoạn cần vá, md5 đổi theo. Hạn được đối chiếu với một bộ lịch viết
// riêng ở đây, đi từng ngày một, không lấy lại công thức của SQL.
import { createHash } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { mauVaCua } from "../../../scripts/lib/than-ham-song.mjs";
import { doc, FULL_CYCLE_SCHEMA, ham } from "./fixtures/fullCycleDb";

const TRUOC = "20261228051919_full_toi_da_3_ngay";
const MOI = doc("20261228223614_thoi_han_kiem_tra_tung_quan_ly");
const md5 = (s: string) => createHash("md5").update(s).digest("hex");
const cong = (d: string, n: number) => new Date(Date.parse(d + "T00:00Z") + n * 864e5).toISOString().slice(0, 10);
const HOM_NAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Ho_Chi_Minh" }).format(new Date());

// ---- Bộ lịch đối chiếu -------------------------------------------------------------------------------------------------
type Nghi = Record<string, string>; // ngày nghỉ → ngày khai
const chuNhat = (d: string) => new Date(d + "T00:00Z").getUTCDay() === 0;
const diLam = (d: string, nghi: Nghi) => !chuNhat(d) && !nghi[d];
const ngayLamTu = (d: string, nghi: Nghi): string => (diLam(d, nghi) ? d : ngayLamTu(cong(d, 1), nghi));
/** Hạn khi thời hạn đứng yên. Chỉ dùng cho FULL từ 29/12/2026, sau đoạn chuyển tiếp của luật 3 ngày. */
function hanThang(full: string, soNgay: number, nghi: Nghi) {
  const trong = Array.from({ length: soNgay }, (_, i) => cong(full, soNgay - i));
  const cuoi = trong.find((d) => diLam(d, nghi));
  const biet = cuoi && trong.every((d) => d <= cuoi || chuNhat(d) || nghi[d] < cuoi);
  return biet ? cuoi : ngayLamTu(cong(full, soNgay + 1), nghi);
}
/** Hạn thật tới hết ngày `den`, khi thời hạn của toà vào từng ngày là `soNgay(ngày)`. */
function hanToa(full: string, soNgay: (d: string) => number, den: string, nghi: Nghi = {}) {
  let han = hanThang(full, soNgay(full), nghi);
  for (let d = cong(full, 1); d <= den; d = cong(d, 1)) {
    if (soNgay(d) === soNgay(cong(d, -1))) continue;
    const thang = hanThang(full, soNgay(d), nghi);
    if (thang >= han) han = thang;
    else han = [han, [thang, ngayLamTu(cong(d, 1), nghi)].sort()[1]].sort()[0];
  }
  return han;
}

const CTY = "aaaa0000-0000-4000-8000-000000000001", CTY2 = "bbbb0000-0000-4000-8000-000000000002";
const id = (k: number, n: number) => `${String(k).repeat(8)}-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [A, B, CHU, NGOAI, KHAC, CHU2] = [1, 2, 3, 4, 5, 6].map((n) => id(1, n));

const db = new PGlite();
const mot = async <T>(sql: string, tham: unknown[] = []) => (await db.query<{ v: T }>(sql, tham)).rows[0].v;
const datNghi = async (nghi: Nghi) => {
  await db.exec("DELETE FROM public.salary_holidays");
  for (const [d, khai] of Object.entries(nghi)) await db.exec(`INSERT INTO public.salary_holidays VALUES ('${CTY}','${d}','${khai} 08:00+07')`);
};
const datNgay = (d: string) => db.exec(`SELECT set_config('test.today','${d}',false)`);
const datHan = (ai: string, tu: string, ngay: number, cty = CTY) =>
  db.exec(`INSERT INTO app_private.full_cycle_days VALUES ('${cty}','${ai}','${tu}',${ngay},'${CHU}') ON CONFLICT (organization_id,user_id,effective_from) DO UPDATE SET days=EXCLUDED.days`);

const NGAY = Array.from({ length: 9 }, (_, i) => cong("2026-12-28", i));
/** Tuyến của mọi người và toà máy giao, qua chín ngày và hai lịch nghỉ. */
async function chup() {
  const kq: Record<string, unknown> = {};
  for (const [l, nghi] of ([{}, { "2027-01-01": "2026-12-20", "2027-01-05": "2027-01-04" }] as Nghi[]).entries()) {
    await datNghi(nghi);
    for (const d of NGAY) {
      await datNgay(d);
      for (const ai of [A, B, CHU, NGOAI, KHAC]) kq[`${l}|${d}|${ai}`] = (await db.query("SELECT * FROM public.v5_route_candidates($1)", [ai])).rows;
      for (const c of [CTY, CTY2]) kq[`${l}|${d}|${c}`] = (await db.query("SELECT * FROM app_private.inspection_due_buildings_v1($1,$2::date)", [c, d])).rows;
    }
  }
  await datNghi({});
  return kq;
}

const BAO_CAO_CU = (() => {
  const goc = /\$new\$('full_late_cycles', CASE[\s\S]*?\) END,\n)/.exec(doc("20261217050059_full_visit_six_days"))![1];
  const cap = [...doc(TRUOC).matchAll(/ARRAY\[\$cu\$([\s\S]*?)\$cu\$,\n\$moi\$([\s\S]*?)\$moi\$\]/g)];
  return `
DECLARE
  v_org uuid := p_org; v_to date := p_to;
  v_buildings uuid[] := current_setting('test.toa')::uuid[];
  v_route jsonb := (SELECT jsonb_agg(jsonb_build_object('building_id', x)) FROM unnest(current_setting('test.toa')::uuid[]) x);
BEGIN
  RETURN jsonb_build_object(
        ${cap.reduce((t, [, cu, moi]) => t.replace(cu, () => moi), goc)}'xong', true);
END `;
})();
/** Tệp migration, md5 của hàm báo cáo trỏ vào thân rút gọn. */
function banThu() {
  const va = mauVaCua(MOI).find((v) => v.ten === "public.staff_period_report_v1")!;
  const sau = va.cap.reduce((t, [cu, moi]) => t.replace(cu, () => moi), BAO_CAO_CU);
  return MOI.replace(va.md5Cu, md5(BAO_CAO_CU)).replace(va.md5Moi, md5(sau));
}

let truoc: Record<string, unknown>, sau: Record<string, unknown>;
beforeAll(async () => {
  await db.exec(`${FULL_CYCLE_SCHEMA}
CREATE TABLE public.organizations(id uuid PRIMARY KEY); INSERT INTO public.organizations VALUES ('${CTY}'),('${CTY2}');
CREATE TABLE public.building_duty_events(id uuid DEFAULT gen_random_uuid(), building_id uuid, version bigint, before_state jsonb, created_at timestamptz);
ALTER TABLE public.job_sources ADD COLUMN source_ref_id uuid;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('test.uid',true),'')::uuid $$;
CREATE FUNCTION app_private.ie_actor_is_company_owner_v1(uuid,uuid) RETURNS boolean LANGUAGE sql STABLE AS
  $$ SELECT ($1,$2) IN (('${CTY}'::uuid,'${CHU}'::uuid),('${CTY2}'::uuid,'${CHU2}'::uuid)) $$;
CREATE FUNCTION app_private.staff_day_user_v1(uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT jsonb_build_object('name', full_name) FROM public.profiles WHERE id=$1 $$;
CREATE FUNCTION public.staff_period_report_v1(p_from date, p_to date, p_org uuid) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path TO 'pg_catalog','public','app_private' AS $function$${BAO_CAO_CU}$function$;`);
  for (const [tep, dau] of [
    ["20261218092724_lich_ngay_lam_va_cai_dat_cong_ty", "app_private.org_is_workday_v1("],
    ["20261218092724_lich_ngay_lam_va_cai_dat_cong_ty", "app_private.org_next_workday_v1("],
    ["20260731061000_org_timezone_today", "app_private.org_timezone_v1("],
    ["20261218103059_nguon_kiem_tra_nha_den_han", "app_private.inspection_full_days_v1("],
    ["20261218103057_bo_sinh_viec_lich_su_doi_han", "app_private.job_autogen_log_error_v1("],
    ["20261218103057_bo_sinh_viec_lich_su_doi_han", "app_private.job_deadline_shift_v1("],
    ["20261218103057_bo_sinh_viec_lich_su_doi_han", "app_private.job_deadline_on_day_v1("],
    [TRUOC, "app_private.full_cycle_due_v1("], [TRUOC, "app_private.inspection_full_interval_v1("],
    [TRUOC, "app_private.inspection_due_buildings_v1("], [TRUOC, "public.v5_route_candidates("],
    [TRUOC, "app_private.full_ticket_follow_due_v1("], [TRUOC, "app_private.salary_holiday_removed_v1("], [TRUOC, "app_private.job_holiday_shift_v1("],
  ]) await db.exec(ham(tep, dau));
  await db.exec(`CREATE TRIGGER z30_salary_holiday_removed AFTER DELETE ON public.salary_holidays FOR EACH ROW EXECUTE FUNCTION app_private.salary_holiday_removed_v1();
    INSERT INTO public.nguoi VALUES ('${A}','${CTY}'),('${B}','${CTY}'),('${CHU}','${CTY}'),('${NGOAI}','${CTY}'),('${KHAC}','${CTY2}');
    INSERT INTO public.profiles VALUES ('${A}','An'),('${B}','Bình'),('${CHU}','Chủ');
    INSERT INTO app_private.doi VALUES ('${CTY}','${A}'),('${CTY}','${B}'),('${CTY}','${CHU}'),('${CTY2}','${KHAC}');`);
  // Mỗi nhóm 8 toà, FULL rải từ 21/12 tới 04/01, một toà chưa từng FULL. Nhóm thứ năm chưa giao ai.
  let n = 0;
  for (const [ai, cty] of [[A, CTY], [B, CTY], [NGOAI, CTY], [KHAC, CTY2], [null, CTY]] as const)
    for (let k = 0; k < 8; k++) {
      const toa = id(2, ++n), nguoi = ai ? `'${ai}'` : "NULL";
      await db.exec(`INSERT INTO public.buildings(id,organization_id,name) VALUES ('${toa}','${cty}','Toa ${n}');
        INSERT INTO public.rooms(building_id,organization_id) VALUES ('${toa}','${cty}');
        INSERT INTO public.building_duties VALUES ('${cty}','${toa}',${nguoi},false);
        INSERT INTO public.staff_assignments(staff_id,building_id) VALUES ('${CHU}','${toa}');`);
      if (k) await db.exec(`INSERT INTO public.inspection_sessions(building_id,user_id,session_date,type,status) VALUES ('${toa}',${nguoi},'${cong("2026-12-19", 2 * k)}','FULL','passed')`);
    }
  truoc = await chup();
  await db.exec(banThu());
  await db.exec(banThu());
  sau = await chup();
}, 60_000);
afterAll(() => db.close());
beforeEach(() => db.exec("DELETE FROM app_private.full_cycle_days; DELETE FROM public.building_duty_events; SELECT set_config('test.uid','',false)"));

describe("hạn theo người phụ trách", () => {
  it("chưa ai đổi thời hạn thì tuyến và việc máy giao giữ nguyên từng dòng, với mọi người và mọi công ty", () => {
    expect(sau).toEqual(truoc);
    expect(Object.values(truoc).reduce((s: number, r) => s + (r as unknown[]).length, 0)).toBeGreaterThan(500);
  });

  it("thời hạn đứng yên: khớp bộ lịch đối chiếu với mọi số ngày từ 1 tới 30", async () => {
    const rai = Object.fromEntries(Array.from({ length: 40 }, (_, i) => {
      const d = cong("2027-01-02", i * 5 + (i % 3));
      return [d, cong(d, [-9, -2, -1, 0, 3][i % 5])];
    }));
    const tet = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [cong("2027-02-04", i), "2027-01-01"]));
    for (const nghi of [{}, rai, tet]) {
      await datNghi(nghi);
      const { rows } = await db.query<{ d: string; n: number; h: string }>(`SELECT d::date::text d, n, app_private.full_due_in_days_v1('${CTY}', d::date, n)::text h
        FROM generate_series(date '2026-12-29', date '2027-07-01', '3 day') d, unnest('{1,2,3,4,5,7,10,14,21,30}'::int[]) n`);
      expect(rows.length).toBeGreaterThan(600);
      expect(rows.filter((r) => r.h !== hanThang(r.d, r.n, nghi))).toEqual([]);
    }
    await datNghi({});
  }, 30_000);

  it("đổi thời hạn và đổi người phụ trách nhiều lần: khớp bộ lịch đi từng ngày, không ai thành trễ ngược", async () => {
    let s = 7;
    const nguNhien = (n: number) => (s = (s * 48271) % 2147483647) % n;
    const nghi: Nghi = { "2027-03-10": "2027-03-01", "2027-03-18": "2027-03-18", "2027-03-25": "2027-03-20" };
    await datNghi(nghi);
    let doi = 0;
    for (let ca = 0; ca < 30; ca++) {
      await db.exec("DELETE FROM app_private.full_cycle_days; DELETE FROM public.building_duty_events");
      const han: [string, string, number][] = Array.from({ length: 1 + nguNhien(5) }, () => [[A, B][nguNhien(2)], cong("2027-03-01", nguNhien(30)), 1 + nguNhien(12)]);
      for (const h of han) await datHan(...h);
      const cuaNguoi = (ai: string | null, d: string) => // dòng ghi sau thay dòng ghi trước cùng ngày
        [...han].reverse().sort((x, y) => (x[1] < y[1] ? 1 : x[1] > y[1] ? -1 : 0)).find((h) => h[0] === ai && h[1] <= d)?.[2] ?? 3;
      // Toà bắt đầu chưa có người, rồi đổi tay tối đa ba lần, có lần trong cùng một ngày.
      const giao = Array.from({ length: nguNhien(4) }, () => [cong("2027-02-25", nguNhien(34)), [A, B, null][nguNhien(3)]] as const).sort((x, y) => (x[0] < y[0] ? -1 : 1));
      const toa = id(3, ca + 1);
      for (const [i, [d]] of giao.entries())
        await db.exec(`INSERT INTO public.building_duty_events(building_id,version,before_state,created_at) VALUES ('${toa}',${i + 1},
          ${i ? `'${JSON.stringify({ manager_user_id: giao[i - 1][1] })}'` : "NULL"},'${d} ${10 + i}:00+07')`);
      await db.query("INSERT INTO public.building_duties VALUES ($1,$2,$3,false)", [CTY, toa, giao.at(-1)?.[1] ?? null]);
      const soNgay = (d: string) => cuaNguoi(giao.filter((g) => g[0] <= d).at(-1)?.[1] ?? null, d);
      const { rows } = await db.query<{ f: string; u: string; h: string }>(`SELECT f::date::text f, u::date::text u, app_private.full_building_due_v1('${CTY}','${toa}',f::date,u::date)::text h
        FROM generate_series(date '2027-02-22', date '2027-03-26', '4 day') f, generate_series(f, f + interval '16 day', '4 day') u`);
      expect(rows.filter((r) => r.h !== hanToa(r.f, soNgay, r.u, nghi)).map((r) => ({ ca, ...r, dung: hanToa(r.f, soNgay, r.u, nghi) }))).toEqual([]);
      // Hôm trước còn trong hạn thì sang hôm sau, dù chủ vừa đổi, hạn không bao giờ nằm trước hôm đó.
      for (const f of ["2027-03-01", "2027-03-12"]) {
        const { rows: ngay } = await db.query<{ h: string; d: string }>(`SELECT d::date::text d, app_private.full_building_due_v1('${CTY}','${toa}','${f}',d::date)::text h
          FROM generate_series(date '${f}', date '${f}' + 20, '1 day') d`);
        for (let i = 1; i < ngay.length; i++) {
          if (ngay[i].h !== ngay[i - 1].h) doi++;
          if (ngay[i - 1].h >= ngay[i].d) expect(ngay[i].h >= ngay[i].d, `${ca} ${f} ${ngay[i].d}`).toBe(true);
        }
      }
    }
    expect(doi).toBeGreaterThan(20);
    await datNghi({});
  }, 60_000);

  it("chưa từng FULL thì không có hạn; người khác, công ty khác đổi thời hạn không ảnh hưởng", async () => {
    await datHan(B, "2027-03-02", 10);
    await datHan(A, "2027-03-02", 10, CTY2);
    const toaA = id(2, 1);
    expect(await mot(`SELECT app_private.full_building_due_v1('${CTY}','${toaA}',NULL) v`)).toBeNull();
    expect(await mot(`SELECT app_private.full_building_due_v1('${CTY}','${toaA}','2027-03-01')::text v`)).toBe("2027-03-04");
  });

  it("tuyến và việc máy giao cùng theo thời hạn riêng: người 7 ngày và người 2 ngày", async () => {
    await datHan(A, "2026-12-30", 7);
    await datHan(B, "2026-12-30", 2);
    let khac = 0;
    for (const d of NGAY.slice(2)) {
      await datNgay(d);
      const giao = (await db.query<{ building_id: string; full_days: number; manager_user_id: string | null }>(
        "SELECT building_id, full_days, manager_user_id FROM app_private.inspection_due_buildings_v1($1,$2::date)", [CTY, d])).rows;
      for (const [ai, n] of [[A, 7], [B, 2]] as const) {
        const { rows } = await db.query<{ building_id: string; f: string | null; k: number; b: number }>(
          "SELECT building_id, last_full_date::text f, full_interval_days k, priority_bucket b FROM public.v5_route_candidates($1)", [ai]);
        expect(rows).toHaveLength(8);
        for (const r of rows) {
          if (!r.f) { expect(r.k).toBe(n); continue; }
          if (r.f < "2026-12-29") continue; // đoạn chuyển tiếp của luật 3 ngày, có test riêng
          const han = hanToa(r.f, (x) => (x >= "2026-12-30" ? n : 3), d);
          expect(cong(r.f, r.k), `${d} ${r.f}`).toBe(han);
          if (han !== hanThang(r.f, 3, {})) khac++;
          if (r.f !== d) expect(r.b, `${d} ${r.f}`).toBe(d >= han ? (diLam(d, {}) ? 0 : 2) : 3);
        }
        expect(rows.filter((r) => r.b === 0).map((r) => r.building_id).sort()).toEqual(giao.filter((g) => g.manager_user_id === ai).map((g) => g.building_id).sort());
      }
      expect(giao.filter((g) => g.manager_user_id === null)).toEqual((sau[`0|${d}|${CTY}`] as typeof giao).filter((g) => g.manager_user_id === null)
        .map(({ building_id, full_days, manager_user_id }) => ({ building_id, full_days, manager_user_id })));
    }
    expect(khac).toBeGreaterThan(5);
  });
});

describe("chủ đổi thời hạn", () => {
  const dat = (ai: string, ngay: number | null, dangXem: number | null, cty = CTY) =>
    mot<{ days: number; moved: number }>("SELECT public.set_full_cycle_days_v1($1,$2,$3,$4) v", [cty, ai, ngay, dangXem]);
  const vai = (ai: string) => db.exec(`SELECT set_config('test.uid','${ai}',false)`);
  const LUI = Array.from({ length: 12 }, (_, i) => cong(HOM_NAY, -i));
  const NAY_LAM = ngayLamTu(HOM_NAY, {});
  const viecCua = (nhom: number, i: number) => id(nhom, i + 1);

  /** Mười hai toà của `ai`, FULL từ hôm nay lùi dần; toà nào đã tới hạn theo 3 ngày thì có phiếu máy giao đúng ngày hạn. */
  async function giaoPhieu(ai: string, nhom: number, goc: { doiTay?: string } = {}) {
    for (const [i, full] of LUI.entries()) {
      const toa = id(nhom, 100 + i), han = hanThang(full, 3, {});
      await db.query("INSERT INTO public.building_duties VALUES ($1,$2,$3,false) ON CONFLICT DO NOTHING", [CTY, toa, ai]);
      if (han > HOM_NAY) continue;
      await db.exec(`INSERT INTO public.jobs(id,organization_id,assignee_id,user_id,status,source_kind,deadline) VALUES ('${viecCua(nhom, i)}','${CTY}','${ai}','${ai}','IN_PROGRESS','SYSTEM','${han} 23:59:59.999+07');
        INSERT INTO public.job_sources(organization_id,source_type,job_id,state,meta,source_ref_id) VALUES ('${CTY}','INSPECTION_DUE','${viecCua(nhom, i)}','OPEN','{"last_full":"${full}"}','${toa}');`);
      if (goc.doiTay) await db.exec(`INSERT INTO public.job_deadline_changes(organization_id,job_id,seq,kind,status) VALUES ('${CTY}','${viecCua(nhom, i)}',1,'${goc.doiTay}','APPLIED')`);
    }
  }
  const hanPhieu = async (nhom: number) => Object.fromEntries((await db.query<{ id: string; d: string }>(
    `SELECT id, (deadline AT TIME ZONE 'Asia/Ho_Chi_Minh')::text d FROM public.jobs WHERE id::text LIKE '${String(nhom).repeat(8)}-%' ORDER BY id`)).rows.map((r) => [r.id, r.d]));

  beforeEach(async () => {
    await db.exec("DELETE FROM public.job_deadline_changes; DELETE FROM public.job_sources; DELETE FROM public.jobs");
    await datNgay(HOM_NAY);
    await vai(CHU);
  });

  it("phiếu đang mở theo hạn mới ngay, cả phiếu đã quá hạn; đổi nhầm rồi đổi lại trong ngày thì về như cũ", async () => {
    await giaoPhieu(A, 7);
    await giaoPhieu(B, 8);
    const dau = await hanPhieu(7), cuaB = await hanPhieu(8);
    expect(Object.keys(dau).length).toBeGreaterThan(6);
    const chay = async (ngay: number, dangXem: number) => {
      const cu = await hanPhieu(7), kq = await dat(A, ngay, dangXem), moi = await hanPhieu(7);
      let dem = 0;
      for (const [i, full] of LUI.entries()) {
        const viec = viecCua(7, i);
        if (!cu[viec]) continue;
        const han = hanToa(full, (d) => (d >= HOM_NAY ? ngay : 3), HOM_NAY), truocDo = cu[viec].slice(0, 10);
        // Hạn mới chưa qua thì phiếu đúng bằng hạn trên tuyến. Hạn đã qua: phiếu quá hạn để nguyên, phiếu đã lùi ra sau về ngày làm gần nhất.
        const mong = han >= HOM_NAY ? han : truocDo > HOM_NAY ? NAY_LAM : truocDo;
        expect(moi[viec], `${ngay} ngày, FULL ${full}`).toBe(mong + " 23:59:59.999");
        if (mong !== truocDo) dem++;
      }
      expect(kq).toEqual({ user_id: A, days: ngay, moved: dem });
      return dem;
    };
    expect(await chay(9, 3)).toBeGreaterThan(3);
    await chay(5, 9);
    await chay(30, 5);
    await chay(3, 30);
    const cuoi = await hanPhieu(7);
    for (const viec of Object.keys(dau)) expect(cuoi[viec].slice(0, 10)).toBe(dau[viec] > HOM_NAY ? dau[viec].slice(0, 10) : NAY_LAM);
    expect(await hanPhieu(8)).toEqual(cuaB);
    expect(await mot("SELECT count(*)::int v FROM app_private.full_cycle_days")).toBe(1);
    const { rows } = await db.query<{ kind: string; reason_group: string; actor_id: string }>("SELECT DISTINCT kind, reason_group, actor_id FROM public.job_deadline_changes");
    expect(rows).toEqual([{ kind: "HOLIDAY_SHIFT", reason_group: "FULL_DAYS", actor_id: CHU }]);
  });

  it("phiếu có người đã dời hạn và phiếu của toà chưa từng FULL thì để nguyên", async () => {
    await giaoPhieu(A, 7, { doiTay: "POSTPONE" });
    await db.exec(`INSERT INTO public.jobs(id,organization_id,assignee_id,user_id,status,source_kind,deadline) VALUES ('${id(7, 50)}','${CTY}','${A}','${A}','IN_PROGRESS','SYSTEM','${cong(HOM_NAY, 2)} 23:59:59.999+07');
      INSERT INTO public.job_sources(organization_id,source_type,job_id,state,meta,source_ref_id) VALUES ('${CTY}','INSPECTION_DUE','${id(7, 50)}','OPEN','{"last_full":null}','${id(2, 1)}');`);
    const dau = await hanPhieu(7);
    expect((await dat(A, 20, 3)).moved).toBe(0);
    expect(await hanPhieu(7)).toEqual(dau);
  });

  it("ngắn lại: toà đang còn hạn thì sớm nhất là ngày làm kế tiếp", async () => {
    await datHan(A, cong(HOM_NAY, -20), 14);
    await datHan(A, cong(HOM_NAY, -10), 15);
    await dat(A, 1, 15);
    const toa = id(7, 100);
    await db.query("INSERT INTO public.building_duties VALUES ($1,$2,$3,false) ON CONFLICT DO NOTHING", [CTY, toa, A]);
    expect(await mot(`SELECT app_private.full_building_due_v1('${CTY}','${toa}','${cong(HOM_NAY, -5)}')::text v`)).toBe(ngayLamTu(cong(HOM_NAY, 1), {}));
  });

  it("nới hạn rồi khai nghỉ trùng hạn mới: phiếu và tuyến cùng một ngày; phiếu đã dời tay và việc khác thì sang ngày làm sau", async () => {
    const quet = () => mot<number>("SELECT app_private.job_holiday_shift_v1($1, now()) v", [CTY]);
    const DOI_TAY = viecCua(8, 1), KHAC_LOAI = id(8, 50);
    let veTruoc = 0, raSau = 0;
    for (const ngay of [5, 9])
      for (let k = 1; k <= 9; k++) {
        const nghiNgay = cong(HOM_NAY, k), nghi = { [nghiNgay]: HOM_NAY };
        if (chuNhat(nghiNgay)) continue;
        await db.exec("DELETE FROM public.job_deadline_changes; DELETE FROM public.job_sources; DELETE FROM public.jobs; DELETE FROM app_private.full_cycle_days");
        await datNghi({});
        await giaoPhieu(A, 7);
        await dat(A, ngay, 3);
        const cu = await hanPhieu(7);
        await db.exec(`INSERT INTO public.jobs(id,organization_id,assignee_id,user_id,status,source_kind,deadline) SELECT x::uuid,'${CTY}','${A}','${A}','IN_PROGRESS','SYSTEM','${nghiNgay} 23:59:59.999+07' FROM unnest('{${DOI_TAY},${KHAC_LOAI}}'::text[]) x;
          INSERT INTO public.job_sources(organization_id,source_type,job_id,state,meta,source_ref_id) VALUES ('${CTY}','INSPECTION_DUE','${DOI_TAY}','OPEN','{"last_full":"${cong(HOM_NAY, -3)}"}','${id(7, 103)}'),('${CTY}','TURNOVER','${KHAC_LOAI}','OPEN','{}',NULL);
          INSERT INTO public.job_deadline_changes(organization_id,job_id,seq,kind,status) VALUES ('${CTY}','${DOI_TAY}',1,'POSTPONE','APPLIED')`);
        await datNghi(nghi);
        await quet();
        const moi = await hanPhieu(7);
        for (const [i, full] of LUI.entries()) {
          const viec = viecCua(7, i), truocDo = cu[viec]?.slice(0, 10);
          if (!truocDo || truocDo <= HOM_NAY) continue;
          const han = hanToa(full, (d) => (d >= HOM_NAY ? ngay : 3), HOM_NAY, nghi), nhan = `${ngay} ngày, FULL ${full}, nghỉ ${nghiNgay}`;
          expect(moi[viec], nhan).toBe(han + " 23:59:59.999");
          expect(await mot(`SELECT app_private.full_building_due_v1('${CTY}','${id(7, 100 + i)}','${full}')::text v`), nhan).toBe(han);
          if (han < truocDo) veTruoc++;
          if (han > truocDo) raSau++;
        }
        const sau = ngayLamTu(cong(nghiNgay, 1), nghi) + " 23:59:59.999";
        expect(await hanPhieu(8)).toEqual({ [DOI_TAY]: sau, [KHAC_LOAI]: sau });
        expect(await quet()).toBe(0);
      }
    expect(veTruoc).toBeGreaterThan(3);
    expect(raSau).toBeGreaterThan(0);
    // Toà vừa giao sang người khác: phiếu còn đứng tên người cũ chỉ sang ngày làm sau, không về hạn của người mới.
    await db.exec("DELETE FROM public.job_deadline_changes; DELETE FROM public.job_sources; DELETE FROM public.jobs; DELETE FROM app_private.full_cycle_days");
    await datNghi({});
    await giaoPhieu(A, 7);
    await datHan(A, cong(HOM_NAY, -10), 14);
    const viec = viecCua(7, 5), han = hanThang(LUI[5], 14, {}), nghi = { [han]: HOM_NAY };
    await db.exec(`UPDATE public.jobs SET deadline='${han} 23:59:59.999+07' WHERE id='${viec}'`);
    await db.exec(`UPDATE public.building_duties SET manager_user_id='${B}' WHERE building_id='${id(7, 105)}';
      INSERT INTO public.building_duty_events(building_id,version,before_state,created_at) VALUES ('${id(7, 105)}',2,'{"manager_user_id":"${A}"}',now())`);
    await datNghi(nghi);
    expect(await mot(`SELECT app_private.full_building_due_v1('${CTY}','${id(7, 105)}','${LUI[5]}')::text v`)).toBe(ngayLamTu(cong(HOM_NAY, 1), nghi));
    await quet();
    expect((await hanPhieu(7))[viec].slice(0, 10)).toBe(ngayLamTu(cong(han, 1), nghi));
    await db.query("UPDATE public.building_duties SET manager_user_id=$1 WHERE building_id=$2", [A, id(7, 105)]);
    await datNghi({});
  }, 60_000);

  it("chỉ chủ công ty; số ngày, người và bản đang xem đều được kiểm", async () => {
    const loi = (code: string) => expect.objectContaining({ code });
    for (const ai of [A, NGOAI, CHU2]) {
      await vai(ai);
      await expect(dat(A, 5, 3)).rejects.toEqual(loi("42501"));
      await expect(mot("SELECT public.get_full_cycle_days_v1($1) v", [CTY])).rejects.toEqual(loi("42501"));
    }
    await db.exec("SELECT set_config('test.uid','',false)");
    await expect(dat(A, 5, 3)).rejects.toEqual(loi("42501"));
    await vai(CHU);
    for (const ngay of [0, 31, -1, null]) await expect(dat(A, ngay, 3)).rejects.toEqual(loi("22023"));
    for (const ai of [NGOAI, KHAC]) await expect(dat(ai, 5, 3)).rejects.toEqual(loi("22023"));
    for (const xem of [4, null]) await expect(dat(A, 5, xem)).rejects.toEqual(loi("PT409"));
    await vai(CHU2);
    await expect(dat(KHAC, 5, 3, CTY2)).rejects.toEqual(loi("22023"));
    expect(await mot("SELECT count(*)::int v FROM app_private.full_cycle_days")).toBe(0);
  });

  it("danh sách: người trong đội, số toà, số ngày đang áp dụng; chủ không phụ trách toà thì không hiện", async () => {
    type Kq = { default_days: number; min_days: number; max_days: number; people: { user_id: string; name: string; buildings: number; days: number }[] };
    await db.exec("DELETE FROM public.building_duties WHERE building_id::text ~ '^(3|7|8)'");
    await dat(B, 6, 3);
    const doc = () => mot<Kq>("SELECT public.get_full_cycle_days_v1($1) v", [CTY]);
    expect(await doc()).toEqual({ organization_id: CTY, default_days: 3, min_days: 1, max_days: 30,
      people: [{ user_id: A, name: "An", buildings: 8, days: 3 }, { user_id: B, name: "Bình", buildings: 8, days: 6 }] });
    await db.exec(`UPDATE public.building_duties SET manager_user_id='${CHU}' WHERE building_id='${id(2, 33)}'`);
    expect((await doc()).people.map((p) => [p.name, p.buildings])).toEqual([["An", 8], ["Bình", 8], ["Chủ", 1]]);
    await db.exec(`UPDATE public.building_duties SET manager_user_id=NULL WHERE building_id='${id(2, 33)}'`);
    await vai(CHU2);
    expect((await mot<Kq>("SELECT public.get_full_cycle_days_v1($1) v", [CTY2])).people).toEqual([]);
  });

  it("bỏ ngày nghỉ: phiếu theo hạn riêng của người phụ trách, hai chỗ chọn phiếu vẫn cùng một điều kiện", async () => {
    await datHan(A, "2090-01-01", 5);
    const full = "2090-03-06", nghi = "2090-03-11"; // thứ Hai, hạn 5 ngày là thứ Bảy
    expect(hanThang(full, 5, { [nghi]: "2090-03-01" })).toBe("2090-03-10");
    await datNghi({ [nghi]: "2090-03-01" });
    await db.exec(`INSERT INTO public.jobs(id,organization_id,assignee_id,user_id,status,source_kind,deadline) VALUES ('${id(7, 1)}','${CTY}','${A}','${A}','IN_PROGRESS','SYSTEM','2090-03-10 23:59:59.999+07');
      INSERT INTO public.job_sources(organization_id,source_type,job_id,state,meta,source_ref_id) VALUES ('${CTY}','INSPECTION_DUE','${id(7, 1)}','OPEN','{"last_full":"${full}"}','${id(2, 1)}');`);
    await datNghi({});
    expect(Object.values(await hanPhieu(7))).toEqual([nghi + " 23:59:59.999"]);
    const gon = async (ten: string) => (await mot<string>(`SELECT prosrc v FROM pg_proc WHERE proname='${ten}'`)).replace(/--.*/g, "").replace(/\s+/g, " ");
    const xoa = /PERFORM 1 FROM public\.job_sources s (.*?) FOR UPDATE OF j NOWAIT/.exec(await gon("salary_holiday_removed_v1"))![1];
    const doi = /FROM public\.job_sources s (.*?) FOR UPDATE OF j SKIP LOCKED/.exec(await gon("full_ticket_follow_due_v1"))![1];
    expect(xoa.split("OLD.organization_id").join("p_org")).toBe(doi.replace(`p_org = '${CTY}'::uuid AND `, ""));
  });
});

describe("số chu kỳ quá hạn trong báo cáo", () => {
  let so = 0;
  async function toaMoi(lan: string[]) {
    const toa = id(9, ++so);
    await db.query("INSERT INTO public.building_duties VALUES ($1,$2,$3,false)", [CTY, toa, A]);
    for (const d of lan) await db.exec(`INSERT INTO public.inspection_sessions(building_id,user_id,session_date,type,status) VALUES ('${toa}','${A}','${d}','FULL','passed')`);
    await db.exec(`SELECT set_config('test.toa','{${toa}}',false)`);
  }
  const tre = (tu: string, den: string) => mot<number>(`SELECT (public.staff_period_report_v1('${tu}','${den}','${CTY}')->>'full_late_cycles')::int v`);

  it("đổi thời hạn không sửa số của kỳ đã qua", async () => {
    await toaMoi(["2027-01-26", "2027-02-10", "2027-02-20"]); // hạn 29/01, trễ từ 30/01
    expect(await tre("2027-01-01", "2027-01-31")).toBe(1);
    const thang2 = await tre("2027-02-01", "2027-02-28");
    await datHan(A, "2027-03-01", 30);
    expect(await tre("2027-01-01", "2027-01-31")).toBe(1);
    expect(await tre("2027-02-01", "2027-02-28")).toBe(thang2);
  });

  it("chủ nới thời hạn giữa chu kỳ thì chu kỳ đó tính theo hạn mới; rút ngắn thì không trễ ngược", async () => {
    await toaMoi(["2027-03-01", "2027-03-08"]); // 3 ngày: hạn 04/03
    expect(await tre("2027-03-01", "2027-03-10")).toBe(1);
    await datHan(A, "2027-03-03", 7);
    expect(await tre("2027-03-01", "2027-03-10")).toBe(0);
    await datHan(A, "2027-03-06", 2); // thứ Bảy: hạn mới là thứ Hai 08/03, đúng ngày đã kiểm
    expect(await tre("2027-03-01", "2027-03-10")).toBe(0);
  });

  it("khớp cách đếm từng chu kỳ trên nhiều kỳ báo cáo", async () => {
    await datHan(A, "2027-03-05", 6);
    await datHan(A, "2027-03-20", 2);
    const N = (d: string) => (d >= "2027-03-20" ? 2 : d >= "2027-03-05" ? 6 : 3);
    const lan = ["2027-02-01", "2027-02-04", "2027-02-12", "2027-02-25", "2027-03-02", "2027-03-09", "2027-03-18", "2027-03-22", "2027-03-30"];
    await toaMoi(lan);
    let tong = 0;
    for (const [tu, den] of [["2027-02-01", "2027-02-28"], ["2027-03-01", "2027-03-31"], ["2027-02-10", "2027-03-21"], ["2027-03-19", "2027-03-25"], ["2027-04-01", "2027-04-10"]]) {
      const dem = lan.filter((d, i) => {
        const ke = lan[i + 1], het = hanToa(d, N, ke && ke < den ? ke : den);
        return cong(het, 1) >= tu && cong(het, 1) <= den && !(ke && ke <= het);
      }).length;
      expect(await tre(tu, den), `${tu} ${den}`).toBe(dem);
      tong += dem;
    }
    expect(tong).toBeGreaterThan(5);
  });
});

describe("tệp migration", () => {
  it("quyền gọi, bảng khoá kín, hàm hạn cũ đã bỏ và không còn ai gọi", async () => {
    const quyen = (vai: string, fn: string) => mot<boolean>("SELECT has_function_privilege($1,$2,'EXECUTE') v", [vai, fn]);
    for (const fn of ["public.get_full_cycle_days_v1(uuid)", "public.set_full_cycle_days_v1(uuid,uuid,integer,integer)"]) {
      expect(await quyen("authenticated", fn)).toBe(true);
      for (const vai of ["anon", "service_role"]) expect(await quyen(vai, fn), vai + fn).toBe(false);
    }
    for (const fn of ["app_private.full_cycle_days_v1(uuid,uuid,date)", "app_private.full_due_in_days_v1(uuid,date,integer)", "app_private.full_building_due_v1(uuid,uuid,date,date)"])
      for (const vai of ["anon", "authenticated", "service_role"]) expect(await quyen(vai, fn), vai + fn).toBe(false);
    for (const vai of ["anon", "authenticated", "service_role"])
      expect(await mot("SELECT has_table_privilege($1,'app_private.full_cycle_days','SELECT,INSERT,UPDATE,DELETE') v", [vai])).toBe(false);
    expect(await mot("SELECT relrowsecurity v FROM pg_class WHERE oid='app_private.full_cycle_days'::regclass")).toBe(true);
    expect(await mot("SELECT count(*)::int v FROM pg_proc WHERE proname='full_cycle_due_v1' OR prosrc LIKE '%full_cycle_due_v1%'")).toBe(0);
  });

  it("thân đang chạy khác bản đã rà thì dừng, không đè", async () => {
    await db.exec("BEGIN; CREATE OR REPLACE FUNCTION app_private.inspection_full_interval_v1(p_org uuid, p_user uuid, p_day date) RETURNS integer LANGUAGE sql AS $$ SELECT 9 $$;");
    await expect(db.exec(banThu().replace("BEGIN;\nSET LOCAL", "SET LOCAL"))).rejects.toThrow(/không phải bản đã rà/);
    await db.exec("ROLLBACK");
  });
});
