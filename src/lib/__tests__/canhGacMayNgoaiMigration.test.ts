import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ID, apChuoiThanhVien, docMigration, taoDbThongBao } from "./fixtures/notificationPipelineDb";

/** Báo chủ công ty khi giám sát mạng, camera im quá một giờ hoặc khoá của chúng sắp hết hạn. Chạy thật trên PostgreSQL nhúng. */
const sql = docMigration("supabase/migrations/20261223025321_canh_gac_may_ngoai.sql");
const { org, chu } = ID;
const u = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const WORKER = u(800), DAU_GHI = u(801), KHOA = u(802);

let db: PGlite;
const chay = async () => (await db.query<{ n: number }>("SELECT app_private.canh_gac_may_ngoai_v1() n")).rows[0].n;
const tin = async () => (await db.query<{ user_id: string; loai: string; push_state: string; subject: string; content: string }>(
  "SELECT user_id, metadata->>'loai' loai, push_state, subject, content FROM public.notifications WHERE metadata->>'loai' IS NOT NULL ORDER BY 2")).rows;
const mang = (truoc: string) => db.exec(`UPDATE app_private.network_worker_release_heartbeats SET heartbeat_at = now() - interval '${truoc}'`);
const camera = (truoc: string) => db.exec(`UPDATE public.camera_recorder_current SET received_at = now() - interval '${truoc}'`);
const khoa = (con: string) => db.exec(`UPDATE public.network_worker_credentials SET expires_at = now() + interval '${con}'`);
/** Mỗi ca chạy trong giao dịch riêng rồi lùi, nên không ca nào phụ thuộc ca khác. */
const rieng = (than: () => Promise<void>) => async () => {
  await db.exec("BEGIN");
  try { await than(); } finally { await db.exec("ROLLBACK"); }
};

beforeAll(async () => {
  db = await taoDbThongBao();
  await apChuoiThanhVien(db);
  await db.exec(`
    CREATE FUNCTION app_private.ie_actor_is_company_owner_v1(uuid, uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT $2 = '${chu}'::uuid $$;
    CREATE TABLE public.network_workers(id uuid PRIMARY KEY, status text);
    CREATE TABLE public.network_worker_assignments(organization_id uuid, worker_id uuid, can_poll boolean, active_from timestamptz, active_until timestamptz);
    CREATE TABLE app_private.network_worker_release_heartbeats(worker_id uuid, heartbeat_at timestamptz);
    CREATE TABLE public.camera_recorders(id uuid PRIMARY KEY, organization_id uuid, enabled boolean, created_at timestamptz NOT NULL DEFAULT now() - interval '30 days');
    CREATE TABLE public.camera_recorder_current(recorder_id uuid, received_at timestamptz);
    CREATE TABLE public.network_worker_credentials(id uuid PRIMARY KEY, worker_id uuid, expires_at timestamptz, revoked_at timestamptz, last_used_at timestamptz);
    INSERT INTO public.network_workers VALUES ('${WORKER}', 'ACTIVE');
    INSERT INTO public.network_worker_assignments VALUES ('${org}', '${WORKER}', true, now() - interval '30 days', null);
    INSERT INTO app_private.network_worker_release_heartbeats VALUES ('${WORKER}', now());
    INSERT INTO public.camera_recorders VALUES ('${DAU_GHI}', '${org}', true);
    INSERT INTO public.camera_recorder_current VALUES ('${DAU_GHI}', now());
    INSERT INTO public.network_worker_credentials VALUES ('${KHOA}', '${WORKER}', now() + interval '75 days', null, now());
    CREATE SCHEMA cron;
    CREATE TABLE cron.job(jobid bigserial PRIMARY KEY, jobname text UNIQUE, schedule text, command text);
    CREATE FUNCTION cron.schedule(text, text, text) RETURNS bigint LANGUAGE sql AS $$
      INSERT INTO cron.job(jobname, schedule, command) VALUES ($1, $2, $3)
      ON CONFLICT (jobname) DO UPDATE SET schedule = excluded.schedule, command = excluded.command RETURNING jobid $$;
  `);
  await db.exec(sql);
  await db.exec(sql);
}, 60000);
afterAll(async () => { await db?.close(); });

describe("Canh gác chương trình giám sát mạng và camera", () => {
  it("mọi thứ đang chạy thì không báo", rieng(async () => {
    expect(await chay()).toBe(0);
    expect(await tin()).toEqual([]);
  }));

  it("im quá một giờ: chủ nhận một tin mỗi loại kèm báo đẩy, nhân viên không nhận, chạy lại không báo lặp", rieng(async () => {
    await mang("61 minutes");
    await camera("59 minutes");
    expect(await chay()).toBe(1);
    await camera("61 minutes");
    expect(await chay()).toBe(1);
    expect(await chay()).toBe(0);
    expect(await tin()).toMatchObject([
      { user_id: chu, loai: "camera_im", push_state: "QUEUED", subject: "Giám sát camera đã ngừng", content: expect.stringMatching(/^Giám sát camera không báo về từ \d\d:\d\d \d\d\/\d\d\./) },
      { user_id: chu, loai: "mang_im", push_state: "QUEUED", subject: "Giám sát mạng đã ngừng", content: expect.stringMatching(/^Giám sát mạng không báo về từ /) },
    ]);
  }));

  it("vẫn im sau một ngày thì nhắc lại; sống lại thì thôi", rieng(async () => {
    await mang("2 hours");
    expect(await chay()).toBe(1);
    await db.exec("UPDATE public.notifications SET created_at = now() - interval '24 hours'");
    expect(await chay()).toBe(1);
    await db.exec("UPDATE public.notifications SET created_at = now() - interval '24 hours'");
    await mang("1 minute");
    expect(await chay()).toBe(0);
  }));

  it("sống lại rồi ngừng lần nữa trong ngày thì báo ngay, không bị tin lần trước nén", rieng(async () => {
    await mang("61 minutes");
    expect(await chay()).toBe(1);
    await db.exec("UPDATE public.notifications SET created_at = now() - interval '10 hours'");
    await mang("2 hours");
    expect(await chay()).toBe(1);
    expect(await chay()).toBe(0);
  }));

  it("máy được giao việc mà chưa báo về lần nào thì tính từ lúc giao", rieng(async () => {
    await db.exec("DELETE FROM app_private.network_worker_release_heartbeats; UPDATE public.network_worker_assignments SET active_from = now() - interval '30 minutes'");
    expect(await chay()).toBe(0);
    await db.exec("UPDATE public.network_worker_assignments SET active_from = now() - interval '2 hours'");
    expect(await chay()).toBe(1);
  }));

  it("đầu ghi mà camera chưa báo về lần nào thì tính từ lúc thêm đầu ghi", rieng(async () => {
    await db.exec("DELETE FROM public.camera_recorder_current; UPDATE public.camera_recorders SET created_at = now() - interval '30 minutes'");
    expect(await chay()).toBe(0);
    await db.exec("UPDATE public.camera_recorders SET created_at = now() - interval '2 hours'");
    expect(await chay()).toBe(1);
  }));

  it("mạng đã đổi sang khoá mới mà camera còn chạy khoá cũ sắp hết hạn thì vẫn nhắc; khoá cũ thôi dùng thì thôi", rieng(async () => {
    await khoa("5 days");
    await db.exec("UPDATE public.network_worker_credentials SET last_used_at = now() - interval '3 minutes'");
    await db.exec(`INSERT INTO public.network_worker_credentials VALUES ('${u(803)}', '${WORKER}', now() + interval '80 days', null, now())`);
    expect(await chay()).toBe(1);
    await db.exec(`DELETE FROM public.notifications; UPDATE public.network_worker_credentials SET last_used_at = now() - interval '2 hours' WHERE id = '${KHOA}'`);
    expect(await chay()).toBe(0);
  }));

  it("khoá đang dùng còn dưới 14 ngày thì báo; khoá mới phải cài vào máy mới hết nhắc, khoá thu hồi không tính", rieng(async () => {
    await khoa("15 days");
    expect(await chay()).toBe(0);
    await khoa("9 days");
    const nhacLai = async () => { await db.exec("UPDATE public.notifications SET created_at = now() - interval '24 hours'"); return chay(); };
    await db.exec(`INSERT INTO public.network_worker_credentials VALUES ('${u(803)}', '${WORKER}', now() + interval '80 days', now(), now())`);
    expect(await chay()).toBe(1);
    expect((await tin())[0]).toMatchObject({ loai: "khoa_sap_het", content: expect.stringMatching(/^Khoá hết hạn ngày \d\d\/\d\d\/\d{4}\./) });
    await db.exec("UPDATE public.network_worker_credentials SET last_used_at = null, revoked_at = null WHERE revoked_at IS NOT NULL");
    expect(await nhacLai()).toBe(1);
    await db.exec(`UPDATE public.network_worker_credentials SET last_used_at = now() + interval '2 hours' WHERE id = '${u(803)}'`);
    expect(await nhacLai()).toBe(0);
  }));

  it("worker không còn được giao và đầu ghi đã tắt thì không báo", rieng(async () => {
    await mang("5 days");
    await camera("5 days");
    await db.exec("UPDATE public.network_worker_assignments SET active_until = now(); UPDATE public.camera_recorders SET enabled = false");
    expect(await chay()).toBe(0);
  }));

  it("không vai nào của web gọi được hàm", rieng(async () => {
    const { rows } = await db.query<{ r: string }>(
      "SELECT r FROM unnest(ARRAY['anon','authenticated','service_role']) r WHERE has_function_privilege(r, 'app_private.canh_gac_may_ngoai_v1()', 'EXECUTE')");
    expect(rows).toEqual([]);
  }));

  it("áp hai lượt vẫn một lịch mỗi giờ; database TEST không đặt lịch", rieng(async () => {
    const lich = async () => (await db.query("SELECT jobname, schedule, command FROM cron.job")).rows;
    expect(await lich()).toEqual([{ jobname: "canh-gac-may-ngoai-1h", schedule: "37 * * * *", command: "SELECT app_private.canh_gac_may_ngoai_v1();" }]);
    await db.exec("DELETE FROM cron.job; CREATE SCHEMA test_env; CREATE TABLE test_env.danh_dau(id int)");
    await db.exec(sql);
    expect(await lich()).toEqual([]);
  }));
});
