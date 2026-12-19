import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { ID, docMigration, maLoi, taoDbThongBao, trichHam, voiVai } from "./fixtures/notificationPipelineDb";

const sql = docMigration("supabase/migrations/20261219082946_thong_bao_theo_thanh_vien.sql");
const { org, orgKhac, chu, nhanVien, nguoiNgoai } = ID;
let db: PGlite;
const list = (actor: string, company = org) => voiVai(db, "authenticated", actor, () =>
  db.query<{ result: { members: { user_id: string; preferences: Record<string, { updated_at: string | null }> }[] } }>(
    "SELECT public.list_notification_members_v1($1) result", [company]));
const save = (actor: string, target: string, patch: unknown, expected: unknown) => voiVai(db, "authenticated", actor, () =>
  db.query("SELECT public.set_member_notification_preferences_v1($1,$2,$3,$4)", [org, target, patch, expected]));
const insert = (metadata: object, type = "CUSTOM", push: string | null = null) =>
  db.query<{ status: string; push_state: string | null }>(`INSERT INTO public.notifications(organization_id,user_id,type,channel,content,metadata,push_state)
    VALUES ($1,$2,$3,'IN_APP','test',$4,$5) RETURNING status,push_state`, [org, nhanVien, type, metadata, push]);

beforeAll(async () => {
  db = await taoDbThongBao();
  await db.exec(`
    CREATE TABLE public.profiles(id uuid PRIMARY KEY, full_name text);
    CREATE TABLE app_private.hermes_schedule_incidents(id uuid);
    CREATE TABLE app_private.hermes_schedule_grants(id uuid);
    CREATE TABLE app_private.camera_alert_settings(organization_id uuid, push_enabled boolean);
    INSERT INTO public.test_permissions VALUES ('${chu}','${org}',null,'settings.view',true),
      ('${chu}','${org}',null,'settings.edit',true), ('${nhanVien}','${org}',null,'settings.view',true);
    INSERT INTO public.organization_memberships(organization_id,user_id,status) VALUES ('${orgKhac}','${nguoiNgoai}','ACTIVE');
  `);
  for (const [file, name] of [
    ["20261021171252_sua_producer_v5_thong_bao_v1","public.v5_run_digest"],
    ["20261124171943_network_center_camera_alerts_v2","app_private.camera_alert_send_bell_v1"],
    ["20261015100000_hermes_schedule_health_v1","app_private.hermes_schedule_notify_v1"],
    ["20261015185559_hermes_notify_retry_digest_v1","app_private.hermes_schedule_notify_v2"],
    ["20261009171352_zalo_canh_gac_worker","app_private.zalo_canh_gac_bao_v1"],
  ]) await db.exec(trichHam("supabase/migrations/" + file + ".sql", name));
  const quiet = docMigration("supabase/migrations/20261021171253_hoan_push_gio_yen_lane_thang_v1.sql");
  await db.exec(quiet.slice(quiet.indexOf("DO $va_lane_thang$"), quiet.indexOf("END $va_lane_thang$;") + "END $va_lane_thang$;".length));
  await db.exec(sql);
  await db.exec(sql);
}, 45000);
afterAll(async () => { await db?.close(); });

describe("Cài thông báo theo thành viên", () => {
  it("chỉ xem thành viên cùng công ty, không cho vai chỉ xem ghi hoặc ghi sang công ty khác", async () => {
    expect((await list(chu)).rows[0].result.members.map(m => m.user_id)).toEqual([nhanVien]);
    expect(await maLoi(list(nhanVien, orgKhac))).toBe("42501");
    expect(await maLoi(voiVai(db, "anon", null, () => db.query("select public.list_notification_members_v1($1)", [org])))).toBe("42501");
    expect(await maLoi(save(nhanVien, chu, { LEAVE: { in_app: false } }, { LEAVE: null }))).toBe("42501");
    expect(await maLoi(save(chu, nguoiNgoai, { LEAVE: { in_app: false } }, { LEAVE: null }))).toBe("42501");
    await db.query("UPDATE public.organization_memberships SET revoked_at=now() WHERE user_id=$1", [nhanVien]);
    expect((await list(chu)).rows[0].result.members).toHaveLength(0);
    expect(await maLoi(save(chu, nhanVien, { LEAVE: { in_app: false } }, { LEAVE: null }))).toBe("42501");
    await db.query("UPDATE public.organization_memberships SET revoked_at=null WHERE user_id=$1", [nhanVien]);
  });

  it("chỉ ghi trường được gửi, xung đột một dòng hoàn tác cả nhóm", async () => {
    const read = async () => (await list(chu)).rows[0].result.members[0].preferences;
    expect(Object.keys(await read())).toHaveLength(21);
    expect(await maLoi(save(chu, nhanVien, { E2: { bad: false } }, { E2: null }))).toBe("22023");
    await save(chu, nhanVien, { E2: { push: false } }, { E2: null });
    expect(await maLoi(save(chu, nhanVien, { E1: { in_app: false }, E2: { push: true } }, { E1: null, E2: null }))).toBe("PT409");
    const first = await read();
    expect(first.E1.updated_at).toBeNull();
    expect(first.E2).toMatchObject({ push: false, in_app: true });
    await save(chu, nhanVien, { E2: { in_app: false } }, { E2: first.E2.updated_at });
    expect((await read()).E2).toMatchObject({ push: false, in_app: false });
    expect(await maLoi(save(chu, nhanVien, { E2: { push: true } }, { E2: first.E2.updated_at }))).toBe("PT409");
  });

  it("lọc nguồn ngoài E1–E6, không đụng dữ liệu thưởng và không gửi nhầm kênh", async () => {
    const keys = ["JOB_BLOCKED","CHECK","DEVICE","LEAVE","ATTENDANCE","BONUS","EXIT_HOLD","ROUTE","CAMERA","HERMES_SCHEDULE","ZALO"];
    await save(chu, nhanVien, Object.fromEntries(keys.map(k => [k, { in_app: false }])), Object.fromEntries(keys.map(k => [k, null])));
    for (const v5 of ["pending_check","device_issue","device_issue_result","leave_result","leave_request","flagged","appeal","verdict","digest","camera_alert","hermes_schedule","zalo_canh_gac"])
      expect((await insert({ v5 })).rows, v5).toHaveLength(0);
    for (const event of ["JOB_BLOCKED","EXIT_HOLD_EXPIRED"]) expect((await insert({ event })).rows).toHaveLength(0);
    expect((await insert({}, "SALARY_BONUS")).rows[0]).toEqual({ status: "CANCELLED", push_state: "SKIPPED" });
    expect((await insert({ v5: "other" })).rows[0].status).toBe("PENDING");
    await db.query("UPDATE public.notification_preferences SET in_app=true,push=false WHERE user_id=$1", [nhanVien]);
    for (const v5 of ["digest","camera_alert","hermes_schedule","zalo_canh_gac"])
      expect((await insert({ v5 }, "CUSTOM", "QUEUED")).rows[0]).toEqual({ status: "PENDING", push_state: "SKIPPED" });
    await db.query("INSERT INTO app_private.notification_org_config(organization_id,events) VALUES ($1,$2)", [org, { LEAVE: { enabled: false } }]);
    expect((await insert({ v5: "leave_result" })).rows).toHaveLength(0);
    expect((await list(chu)).rows[0].result.members[0].preferences.LEAVE).toMatchObject({ company_enabled: false, in_app: true });
  });

  it("hoãn thưởng trong giờ yên và kiểm tra lại công tắc lúc lấy hàng", async () => {
    await db.query("UPDATE public.notification_preferences SET push=true WHERE user_id=$1 AND event_key='BONUS'", [nhanVien]);
    await db.query("UPDATE app_private.notification_org_config SET quiet_start=extract(hour from clock_timestamp() at time zone 'UTC')::int, quiet_end=(extract(hour from clock_timestamp() at time zone 'UTC')::int+2)%24 WHERE organization_id=$1", [org]);
    const metadata = { bonus_kind: "JOB" };
    expect((await insert(metadata, "SALARY_BONUS")).rows[0]).toEqual({ status: "PENDING", push_state: "QUEUED" });
    expect((await db.query("SELECT app_private.notify_push_family_v1($1) family", [metadata])).rows[0]).toEqual({ family: "BONUS" });
  });

  it("kiểm lại khi đẩy cả bản tin sáng, phân biệt luồng được phép đẩy độc lập", async () => {
    await db.query("INSERT INTO public.notification_preferences(user_id,organization_id,event_key,in_app) VALUES ($1,$2,'E4',false),($1,$2,'BILLING',false)", [nhanVien, org]);
    for (const event of ["WORK_DAY","MORNING_JOBS","HERMES_TASK"]) {
      const result = await db.query("SELECT * FROM app_private.notify_gate_v1($1,$2,app_private.notify_push_family_v1($3),null)", [nhanVien, org, { event }]);
      expect(result.rows[0]).toEqual({ g_in_app: false, g_push: false });
    }
    expect((await db.query("SELECT * FROM app_private.notify_gate_v1($1,$2,'BILLING',null)", [nhanVien, org])).rows[0]).toEqual({ g_in_app: false, g_push: true });
  });
});
