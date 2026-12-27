import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * Migration 20261222231543 — ba RPC công khai mở bằng mã / PIN không cho biết đúng hay sai trước khi lượt thử được ghi.
 * Chạy THẬT trên PostgreSQL nhúng, dùng lại định nghĩa bảng và hàm phụ của các migration gốc. Cùng một bộ đòn được bắn vào
 * thân CŨ trước (phải thấy lỗ) rồi thân mới (phải kín), để bài kiểm không xanh rỗng. Mã, PIN, mật khẩu đều là giả.
 */
const thuMuc = "supabase/migrations/";
const doc = (ten: string) => readFileSync(thuMuc + ten, "utf8").replace(/\r\n/g, "\n");
const MOI = process.env.DEM_LAN_SAI_MIGRATION_FILE ?? `${thuMuc}20261222231543_va_dem_lan_sai_rpc_cong_khai.sql`;
const GOC_DEM = doc("20260808130000_gdr_rate_limit_ma_cong_khai.sql");
const GOC_HOA_DON = doc("20260808140000_gdr_tra_ve_429_thay_vi_500.sql");
const GOC_PIN = doc("20261024072823_quyet_toan_link_ten_mien_pin.sql");
const GOC_CAMERA = doc("20261110070438_network_center_camera_share_v1.sql");

function ham(sql: string, ten: string) {
  const dau = sql.indexOf(`CREATE OR REPLACE FUNCTION ${ten}(`);
  if (dau < 0) throw new Error(`không thấy ${ten}`);
  const mo = /\bAS\s+(\$[A-Za-z_]*\$)/iu.exec(sql.slice(dau));
  if (!mo) throw new Error(`${ten}: không thấy thân hàm`);
  const than = dau + mo.index + mo[0].length;
  return sql.slice(dau, sql.indexOf(";", sql.indexOf(mo[1], than)) + 1);
}
function bang(sql: string, ten: string) {
  const dau = sql.indexOf(`CREATE TABLE IF NOT EXISTS ${ten} (`);
  if (dau < 0) throw new Error(`không thấy bảng ${ten}`);
  return sql.slice(dau, sql.indexOf("\n);", dau) + 3);
}

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const db = new PGlite({ extensions: { pgcrypto } });
type KetQua = Record<string, unknown> | null;

const MAT_KHAU = ["k7m2", "p9qx"].join("");
/** Mỗi cửa: cách gọi bước một với bí mật đúng / sai, cách đổi vé ở bước hai, và số lần sai đã ghi. */
const CUA = [
  {
    ten: "hoá đơn bằng mã", goi: "public.get_public_latest_invoice_by_code($1)", dung: ["abc234"], sai: ["zzz999"], ve: "ticket",
    doi: "public.get_public_latest_invoice_by_code($1)", dem: "SELECT coalesce(sum(so_lan), 0)::int AS n FROM app_private.public_code_probe",
  },
  {
    ten: "PIN chủ nhà", goi: "public.landlord_portal_login_v1($1, $2)", dung: ["agiang", "482916"], sai: ["agiang", "502817"], ve: "session",
    doi: "app_private.landlord_portal_viewer_v1('agiang', $1)", dem: "SELECT count(*)::int AS n FROM app_private.landlord_portal_login_failures",
  },
  {
    ten: "mật khẩu camera", goi: "public.camera_share_login_v1($1, $2)", dung: ["ABCD2345", MAT_KHAU], sai: ["ABCD2345", "wrongpw2"], ve: "session",
    doi: "app_private.camera_share_of_session_v1($1)", dem: "SELECT count(*)::int AS n FROM app_private.camera_share_login_failures",
  },
];
type Cua = typeof CUA[number];

const goi = async <T = KetQua>(bieuThuc: string, tham: unknown[]) => (await db.query<{ r: T }>(`SELECT ${bieuThuc} AS r`, tham)).rows[0].r;
const dem = async (cua: Cua) => (await db.query<{ n: number }>(cua.dem)).rows[0].n;
const doiVe = (cua: Cua, ve: unknown) => goi<unknown>(cua.doi, [ve]);
const che = (x: unknown) => JSON.stringify(x).replace(/(?:iv_|cs_)?[A-Za-z0-9_-]{43}/gu, "<vé>");
/** Người dò đọc được câu trả lời hoặc câu lỗi, còn giao dịch luôn bị huỷ. */
async function luotBiHuy(mo: string, bieuThuc: string, tham: unknown[]) {
  await db.exec(mo);
  try { return { thay: che(await goi(bieuThuc, tham)) }; }
  catch (e) { return { thay: che([(e as { code?: string }).code, (e as Error).message]) }; }
  finally { await db.exec("ROLLBACK"); }
}
const DON: [string, string, (goiHam: string) => string][] = [
  ["GET (giao dịch chỉ đọc)", "BEGIN READ ONLY", (g) => g],
  ["ép kiểu lỗi trên status", "BEGIN", (g) => `(${g}->>'status')::int`],
  ["đọc trọn câu trả lời rồi huỷ", "BEGIN", (g) => g],
];
async function banThu(cua: Cua) {
  const truoc = await dem(cua);
  const lo: string[] = [];
  for (const [ten, mo, boc] of DON) {
    const dung = await luotBiHuy(mo, boc(cua.goi), cua.dung);
    const sai = await luotBiHuy(mo, boc(cua.goi), cua.sai);
    if (dung.thay !== sai.thay) lo.push(ten);
  }
  expect(await dem(cua)).toBe(truoc);
  return lo;
}
const donLuotThu = () => db.exec(`DELETE FROM app_private.public_code_probe; DELETE FROM app_private.landlord_portal_login_failures;
  DELETE FROM app_private.camera_share_login_failures;`);
const tuIp = (ip: string) => db.query("SELECT set_config('request.headers', $1, false)", [JSON.stringify({ "cf-connecting-ip": ip })]);

const loThanCu: Record<string, string[]> = {};
beforeAll(async () => {
  await db.exec(`
    CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN;
    CREATE SCHEMA extensions; CREATE SCHEMA app_private; CREATE EXTENSION pgcrypto SCHEMA extensions;
    CREATE TABLE public.organizations (id uuid PRIMARY KEY);
    CREATE TABLE public.contracts (id uuid PRIMARY KEY, public_code text UNIQUE, deleted_at timestamptz);
    CREATE TABLE public.camera_recorders (id uuid PRIMARY KEY, organization_id uuid NOT NULL, building_id uuid NOT NULL, enabled boolean NOT NULL,
      UNIQUE (organization_id, building_id, id));
    CREATE FUNCTION public.get_public_latest_invoice_by_contract(p uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT jsonb_build_object('invoice', p) $$;
    ${bang(GOC_DEM, "app_private.public_code_probe")}
    ${ham(GOC_DEM, "app_private.ip_dang_tin")}
    ${["landlord_portals", "landlord_portal_users", "landlord_portal_sessions", "landlord_portal_login_failures"].map((t) => bang(GOC_PIN, `app_private.${t}`)).join("\n")}
    ${ham(GOC_PIN, "app_private.landlord_portal_viewer_v1")}
    ${["camera_shares", "camera_share_sessions", "camera_share_login_failures"].map((t) => bang(GOC_CAMERA, `app_private.${t}`)).join("\n")}
    ${ham(GOC_CAMERA, "app_private.camera_share_of_session_v1")}
    ${ham(GOC_CAMERA, "app_private.camera_share_payload_v1").replace(/AS \$fn\$[\s\S]*\$fn\$/u, "AS $fn$ SELECT '{}'::jsonb $fn$")}
    ${ham(GOC_HOA_DON, "public.get_public_latest_invoice_by_code")}
    ${ham(GOC_PIN, "public.landlord_portal_login_v1")}
    ${ham(GOC_CAMERA, "public.camera_share_login_v1")}
    GRANT EXECUTE ON FUNCTION public.get_public_latest_invoice_by_code(text), public.landlord_portal_login_v1(text, text),
      public.camera_share_login_v1(text, text) TO anon;
    INSERT INTO public.organizations VALUES ('${id(1)}');
    INSERT INTO public.contracts VALUES ('${id(2)}', 'abc234', NULL), ('${id(3)}', 'xoa234', now());
    INSERT INTO app_private.landlord_portals (slug, organization_id, created_by, updated_by) VALUES ('agiang', '${id(1)}', '${id(4)}', '${id(4)}');
    INSERT INTO app_private.landlord_portal_users (portal_slug, label, pin_hash, created_by)
      VALUES ('agiang', 'Người xem A', extensions.crypt('482916', extensions.gen_salt('bf', 4)), '${id(4)}');
    INSERT INTO public.camera_recorders VALUES ('${id(5)}', '${id(1)}', '${id(6)}', true);
    INSERT INTO app_private.camera_shares (organization_id, building_id, recorder_id, channel, window_start, window_end, code, password_hash, created_by, expires_at)
      VALUES ('${id(1)}', '${id(6)}', '${id(5)}', 1, now() - interval '2 hours', now() - interval '1 hour', 'ABCD2345',
              extensions.crypt('${MAT_KHAU}', extensions.gen_salt('bf', 4)), '${id(4)}', now() + interval '1 day');
  `);
  await tuIp("203.0.113.7");
  for (const cua of CUA) loThanCu[cua.ten] = await banThu(cua);
  // hai lượt: migration phải chạy lại được
  for (let i = 0; i < 2; i += 1) await db.exec(readFileSync(MOI, "utf8"));
}, 120_000);
afterAll(() => db.close());

describe.each(CUA)("RPC công khai: $ten", (cua) => {
  it("thân cũ lộ đúng/sai trong lượt bị huỷ (bộ đòn bắt được lỗ thật)", () => {
    expect(loThanCu[cua.ten]).toEqual(expect.arrayContaining(["đọc trọn câu trả lời rồi huỷ"]));
  });

  it("thân mới: mọi đòn huỷ giao dịch cho câu trả lời giống hệt nhau giữa đúng và sai", async () => {
    await donLuotThu();
    expect(await banThu(cua)).toEqual([]);
  });

  it("vé của lượt bị huỷ không đổi được, kể cả khi bí mật đúng", async () => {
    await db.exec("BEGIN");
    const r = await goi(cua.goi, cua.dung);
    await db.exec("ROLLBACK");
    expect(r?.status).toBe("TICKET");
    expect(await doiVe(cua, r?.[cua.ve])).toBeNull();
  });

  it("luồng đúng: vé của lượt đã ghi đổi ra kết quả; bí mật sai đổi ra NULL và bị đếm đúng một lần", async () => {
    await donLuotThu();
    const dung = await goi(cua.goi, cua.dung);
    expect(await dem(cua)).toBe(0);
    expect(await doiVe(cua, dung?.[cua.ve])).not.toBeNull();
    const sai = await goi(cua.goi, cua.sai);
    expect(await dem(cua)).toBe(1);
    expect(await doiVe(cua, sai?.[cua.ve])).toBeNull();
    expect(Object.keys(sai ?? {}).sort()).toEqual(Object.keys(dung ?? {}).sort());
  });

  it("một giao dịch chỉ được thử một lần, kể cả thử qua cửa khác", async () => {
    for (const khac of CUA) {
      await db.exec("BEGIN");
      await goi(cua.goi, cua.sai);
      await expect(goi(khac.goi, khac.dung)).rejects.toMatchObject({ code: "22023" });
      await db.exec("ROLLBACK");
    }
  });

  it("anon gọi được bằng chính vai của mình", async () => {
    await db.exec("SET ROLE anon");
    try { expect((await goi(cua.goi, cua.dung))?.status).toBe("TICKET"); } finally { await db.exec("RESET ROLE"); }
  });
});

describe("ngưỡng khoá sau khi đổi sang hai bước", () => {
  it("PIN: báo số lần còn, sai 10 lần thì khoá cả PIN đúng; link lạ NOT_FOUND", async () => {
    await donLuotThu();
    const [, pin] = CUA;
    for (let i = 0; i < 10; i += 1) expect((await goi(pin.goi, pin.sai))?.attempts_left).toBe(9 - i);
    expect((await goi(pin.goi, pin.dung))?.status).toBe("LOCKED");
    expect(await goi(pin.goi, ["khong-co", "482916"])).toEqual({ status: "NOT_FOUND" });
  });

  it("camera: sai 5 lần thì khoá cả mật khẩu đúng; đăng nhập đúng xoá số lần sai và giữ tối đa 5 phiên", async () => {
    await donLuotThu();
    const [, , cam] = CUA;
    for (let i = 0; i < 4; i += 1) expect((await goi(cam.goi, cam.sai))?.attempts_left).toBe(4 - i);
    await goi(cam.goi, cam.dung);
    expect(await dem(cam)).toBe(0);
    for (let i = 0; i < 6; i += 1) await goi(cam.goi, cam.dung);
    expect((await db.query<{ n: number }>("SELECT count(*)::int AS n FROM app_private.camera_share_sessions")).rows[0].n).toBe(5);
    for (let i = 0; i < 5; i += 1) await goi(cam.goi, cam.sai);
    expect((await goi(cam.goi, cam.dung))?.status).toBe("LOCKED");
    expect((await goi(cam.goi, ["ZZZZ2222", MAT_KHAU]))?.status).toBe("INVALID");
  });

  it("hoá đơn: 60 mã sai thì 429, đếm gộp cả dải IPv6 /64; dải khác và vé cũ không bị vạ lây", async () => {
    await donLuotThu();
    const [hd] = CUA;
    await tuIp("2001:db8:1:1::1");
    const cu = await goi(hd.goi, hd.dung);
    for (let i = 1; i <= 60; i += 1) { await tuIp(`2001:db8:1:1::${i.toString(16)}`); await goi(hd.goi, hd.sai); }
    await tuIp("2001:db8:1:1:ffff::1");
    await expect(goi(hd.goi, hd.dung)).rejects.toMatchObject({ code: "PT429" });
    expect(await doiVe(hd, cu?.ticket)).toEqual({ invoice: id(2) });
    await tuIp("2001:db8:1:2::1");
    expect((await goi(hd.goi, hd.dung))?.status).toBe("TICKET");
  });

  // PGlite chỉ có một kết nối nên không đo được thời gian chờ khoá; đo cái sinh ra nó: đúng và sai cùng ghi vào một dòng đếm.
  it("hoá đơn: mã đúng cũng chạm dòng đếm như mã sai (cộng 0), nên không lượt nào khỏi chờ khoá", async () => {
    await donLuotThu();
    const [hd] = CUA;
    const dong = async () => (await db.query<{ so_lan: number; ban: string }>("SELECT so_lan, xmin::text AS ban FROM app_private.public_code_probe")).rows;
    await goi(hd.goi, hd.dung);
    const [mot] = await dong();
    expect(mot?.so_lan).toBe(0);
    await goi(hd.goi, hd.sai);
    const [hai] = await dong();
    expect(hai?.so_lan).toBe(1);
    await goi(hd.goi, hd.dung);
    const sau = await dong();
    expect(sau).toHaveLength(1);
    expect(sau[0]?.so_lan).toBe(1);
    expect(new Set([mot?.ban, hai?.ban, sau[0]?.ban]).size).toBe(3);
  });

  it("hoá đơn: dọn vé cũ theo lô, vé còn mới giữ nguyên", async () => {
    await donLuotThu();
    const [hd] = CUA;
    await db.exec(`DELETE FROM app_private.public_invoice_tickets; INSERT INTO app_private.public_invoice_tickets
      SELECT encode(sha256(convert_to('cu' || g, 'UTF8')), 'hex'), NULL, now() - interval '2 hours' FROM generate_series(1, 150) g`);
    const con = async () => (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM app_private.public_invoice_tickets")).rows[0].n;
    const r = await goi(hd.goi, hd.dung);
    expect(await con()).toBe(51);
    await goi(hd.goi, hd.dung);
    expect(await con()).toBe(2);
    expect(await doiVe(hd, r?.ticket)).toEqual({ invoice: id(2) });
  });

  it("hoá đơn: vé quá 10 phút hết hiệu lực; hợp đồng đã xoá coi như mã sai", async () => {
    await donLuotThu();
    const [hd] = CUA;
    const r = await goi(hd.goi, hd.dung);
    await db.exec("UPDATE app_private.public_invoice_tickets SET created_at = created_at - interval '11 minutes'");
    expect(await doiVe(hd, r?.ticket)).toBeNull();
    expect(await doiVe(hd, (await goi(hd.goi, ["xoa234"]))?.ticket)).toBeNull();
    expect(await dem(hd)).toBe(1);
  });
});
