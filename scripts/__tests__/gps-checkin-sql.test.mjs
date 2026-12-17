// Điểm danh GPS: chạy chính migration trên PGlite với bộ khung tối thiểu rồi đo hành vi.
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { PGlite } from '@electric-sql/pglite';

const migration = readFileSync(new URL('../../supabase/migrations/20261109042309_gps_checkin_v1.sql', import.meta.url), 'utf8');
// Bản sửa sau buổi chạy thật đầu tiên, áp đè lên bản đầu theo đúng thứ tự database nhận.
const migrationDiag = readFileSync(new URL('../../supabase/migrations/20261110115408_gps_checkin_capture_diag_v1.sql', import.meta.url), 'utf8');
// Nhật ký cuộc gọi: thêm bảng, cổng nhận `call.log`, công tắc công ty và dựng lại hàm cài đặt gửi xuống máy.
const migrationCallLog = readFileSync(new URL('../../supabase/migrations/20261208161102_staff_call_log_v1.sql', import.meta.url), 'utf8');
// Hàm chuẩn hoá số dùng chung, lấy nguyên văn từ migration đã có trên production.
const phoneDigitsFn = readFileSync(new URL('../../supabase/migrations/20260813120000_zalo_tien_ich_rpc.sql', import.meta.url), 'utf8')
  .match(/^CREATE OR REPLACE FUNCTION public\.phone_digits\(p text\)[\s\S]*?^\$\$;/m)?.[0];

const org = 'a0000000-0000-4000-8000-000000000001';
const owner = 'c0000000-0000-4000-8000-000000000001';
const staff = 'c0000000-0000-4000-8000-000000000002';
const other = 'c0000000-0000-4000-8000-000000000003';
const demoOrg = 'a0000000-0000-4000-8000-000000000002';
const demoOwner = 'c0000000-0000-4000-8000-000000000004';
const building = 'b0000000-0000-4000-8000-000000000001';
const device = 'd0000000-0000-4000-8000-000000000001';
// 05/01/2026 là Thứ Hai; 04/01/2026 là Chủ nhật.
const monday = '2026-01-05';
// Ngày cố định sẽ rơi ra ngoài hạn lưu; ca cần toạ độ dùng Thứ Hai cách đây trên một tuần.
const recentMonday = (() => {
  const d = new Date(Date.now() + 7 * 3_600_000);
  d.setUTCDate(d.getUTCDate() - 7 - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
})();
const hex = (ch) => ch.repeat(64);
const vn = (date, hhmm) => `${date}T${hhmm}:00+07:00`;

let db;

async function as(user) {
  await db.query(`SELECT set_config('request.jwt.claim.sub', $1, false)`, [user ?? '']);
}
const one = async (sql, params = []) => (await db.query(sql, params)).rows[0];
const json = async (sql, params = []) => Object.values(await one(sql, params))[0];
async function fails(sql, params, code) {
  let caught;
  try { await db.query(sql, params); } catch (error) { caught = error; }
  expect(caught, `không báo lỗi: ${sql}`).toBeDefined();
  expect(caught.code).toBe(code);
}

async function setSettings({ version = 1, from = '2026-01-01T00:00:00+07:00', enabled = true, interval = 30, tolerance = 10,
  windows = [{ from: '08:00', to: '09:00' }, { from: '13:30', to: '14:00' }], skipSunday = true, skipHolidays = true, skipLeave = true, retention = 180 } = {}) {
  await db.query(`INSERT INTO app_private.gps_checkin_settings
    (organization_id, version, effective_from, enabled, interval_min, late_tolerance_min, windows, skip_sunday, skip_holidays, skip_approved_leave, retention_days, created_by)
    VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11,$12)`,
  [org, version, from, enabled, interval, tolerance, JSON.stringify(windows), skipSunday, skipHolidays, skipLeave, retention, owner]);
}

async function pairDevice({ paired = '2026-01-01T00:00:00+07:00', credential = hex('a'), id = 'e0000000-0000-4000-8000-000000000001' } = {}) {
  await db.query(`INSERT INTO app_private.gps_checkin_devices (id, organization_id, user_id, device_id, credential_digest, fingerprint, paired_at)
    VALUES ($1,$2,$3,$4,$5,'sha256:x',$6)`, [id, org, staff, device, credential, paired]);
}

const setApplies = (applies, from) => db.query(
  `INSERT INTO app_private.gps_checkin_members (organization_id, user_id, applies, effective_from, created_by) VALUES ($1,$2,$3,$4,$5)`,
  [org, staff, applies, from, owner],
);

const ping = (id, slotAt, recordedAt, fix = { status: 'fresh', lat: 10.001, lng: 106.001, accuracyM: 12, provider: 'fused', ageMs: 800, mock: false }, reason = null) => ({
  schemaVersion: 1, event: 'location.ping', id, deviceId: device, slotAt, recordedAt, settingsVersion: 1, fix, reason, device: { batteryPct: 64 },
});
const ingest = (event, hash = hex('1'), credential = hex('a')) =>
  json(`SELECT public.gps_checkin_ingest_v1($1, $2::jsonb, $3)`, [credential, JSON.stringify(event), hash]);
const expected = async (date) => (await db.query(
  `SELECT to_char(slot_at AT TIME ZONE 'Asia/Ho_Chi_Minh','HH24:MI') AS t FROM app_private.gps_checkin_expected_slots_v1($1,$2,$3::date)`, [org, staff, date],
)).rows.map((r) => r.t);
const day = (date) => json(`SELECT app_private.gps_checkin_day_v1($1,$2,$3::date)`, [org, staff, date]);

// --- Nhật ký cuộc gọi ---
const deviceRef = 'e0000000-0000-4000-8000-000000000001';
const otherDeviceRef = 'e0000000-0000-4000-8000-000000000003';
/** Mã sự kiện thứ n: 64 ký tự hex, sinh lúc chạy. */
const cid = (n) => n.toString(16).padStart(64, '0');
const callEvent = (id, { startedAt = new Date(Date.now() - 60_000).toISOString(), type = 'incoming', durationSec = 42,
  number = '+84 378 160 165', deviceId = device, call } = {}) => ({
  schemaVersion: 1, event: 'call.log', id, deviceId, recordedAt: new Date().toISOString(),
  call: call ?? { startedAt, type, durationSec, number },
});
const ingestCall = (event, hash = hex('1'), credential = hex('a')) =>
  json(`SELECT public.staff_call_log_ingest_v1($1, $2::jsonb, $3)`, [credential, JSON.stringify(event), hash]);
const setCallLog = (enabled, organization = org) => db.query(
  `INSERT INTO app_private.staff_call_log_settings (organization_id, enabled) VALUES ($1,$2)
   ON CONFLICT (organization_id) DO UPDATE SET enabled = EXCLUDED.enabled`, [organization, enabled]);
const callRows = async () => (await one(`SELECT count(*)::int AS n FROM app_private.staff_call_logs`)).n;
const READ_CALLS = `SELECT public.staff_call_logs_v1($1::date,$2::date,$3::uuid)`;
const readCalls = (from, to, user = null) => json(READ_CALLS, [from, to, user]);
let callSeq = 0;
/** Ghi thẳng một cuộc gọi cho ngày cố định, vì cổng nhận bỏ qua cuộc quá 14 ngày. */
async function insertCall(user, ref, startedAt, type = 'incoming', duration = 60, number = '0901234567') {
  callSeq += 1;
  await db.query(`INSERT INTO app_private.staff_call_logs
    (organization_id, user_id, device_ref, external_id, payload_hash, started_at, call_type, duration_sec, phone_number, phone_digits, recorded_at)
    VALUES ($1,$2,$3,$4,repeat('1',64),$5,$6,$7,$8::text,public.phone_digits($8::text),$5)`,
  [org, user, ref, cid(callSeq), startedAt, type, duration, number]);
}
async function pairOther() {
  await db.query(`INSERT INTO app_private.gps_checkin_devices (id, organization_id, user_id, device_id, credential_digest, fingerprint, paired_at)
    VALUES ($1,$2,$3,'d0000000-0000-4000-8000-000000000003',$4,'sha256:y','2026-01-01T00:00:00+07:00')`, [otherDeviceRef, org, other, hex('5')]);
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA auth; CREATE SCHEMA app_private;
    CREATE TABLE auth.users(id uuid PRIMARY KEY);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    CREATE TABLE public.organizations(id uuid PRIMARY KEY);
    CREATE TABLE public.profiles(id uuid PRIMARY KEY, full_name text);
    CREATE TABLE public.organization_memberships(user_id uuid, organization_id uuid, status text);
    CREATE TABLE public.manager_salary_config(staff_id uuid, organization_id uuid, is_active boolean, effective_from date, effective_to date, alias text, role_title text);
    CREATE TABLE public.salary_attendance_day(user_id uuid, organization_id uuid, work_date date, status text);
    CREATE TABLE public.salary_holidays(organization_id uuid, holiday_date date);
    CREATE TABLE public.buildings(id uuid PRIMARY KEY, organization_id uuid, name text, latitude double precision, longitude double precision, deleted_at timestamptz, is_virtual boolean);
    CREATE FUNCTION public.vn_local_date(ts timestamptz) RETURNS date LANGUAGE sql IMMUTABLE AS $$ SELECT (ts AT TIME ZONE 'Asia/Ho_Chi_Minh')::date $$;
    CREATE FUNCTION public.v5_distance_m(a double precision, b double precision, c double precision, d double precision) RETURNS int LANGUAGE sql IMMUTABLE AS $$ SELECT round(sqrt(power((a-c)*111000,2)+power((b-d)*109000,2)))::int $$;
    CREATE FUNCTION public.is_super_admin() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
    CREATE FUNCTION public.my_org_ids() RETURNS uuid[] LANGUAGE sql STABLE AS $$ SELECT coalesce(array_agg(organization_id),'{}') FROM public.organization_memberships WHERE user_id = auth.uid() AND status='ACTIVE' $$;
    CREATE FUNCTION app_private.ie_actor_is_company_owner_v1(p_org uuid, p_actor uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
      SELECT (p_actor = '${owner}'::uuid AND p_org = '${org}'::uuid) OR (p_actor = '${demoOwner}'::uuid AND p_org = '${demoOrg}'::uuid) $$;
    CREATE FUNCTION app_private.v5_salary_org_of_user_v1(p_user uuid) RETURNS uuid LANGUAGE plpgsql STABLE AS $$
      DECLARE v uuid;
      BEGIN
        IF p_user = NULLIF(current_setting('test.ambiguous', true), '')::uuid THEN
          RAISE EXCEPTION 'v5_salary_org_ambiguous: % thuoc 2 to chuc', p_user USING ERRCODE = 'P0001';
        END IF;
        SELECT organization_id INTO v FROM public.organization_memberships WHERE user_id = p_user AND status='ACTIVE'
        ORDER BY (organization_id = '${org}'::uuid) DESC LIMIT 1;
        RETURN v;
      END $$;
  `);
  expect(phoneDigitsFn).toBeDefined();
  await db.exec(phoneDigitsFn);
  await db.exec(migration);
  await db.exec(migrationDiag);
  await db.exec(migrationCallLog);
  await db.query(`INSERT INTO public.organizations VALUES ($1)`, [org]);
  for (const id of [owner, staff, other]) {
    await db.query(`INSERT INTO auth.users VALUES ($1)`, [id]);
    await db.query(`INSERT INTO public.organization_memberships VALUES ($1,$2,'ACTIVE')`, [id, org]);
  }
  await db.query(`INSERT INTO public.organizations VALUES ($1)`, [demoOrg]);
  await db.query(`INSERT INTO auth.users VALUES ($1)`, [demoOwner]);
  await db.query(`INSERT INTO public.organization_memberships VALUES ($1,$2,'ACTIVE')`, [demoOwner, demoOrg]);
  await db.query(`INSERT INTO public.profiles VALUES ($1,'QUẢN LÝ A')`, [staff]);
  await db.query(`INSERT INTO public.manager_salary_config VALUES ($1,$2,true,'2026-01-01',NULL,'Quản lý A','Quản lý')`, [staff, org]);
  await db.query(`INSERT INTO public.buildings VALUES ($1,$2,'Toà A',10,106,NULL,false)`, [building, org]);
});
afterAll(async () => { await db.close(); });
beforeEach(async () => {
  await db.exec(`
    TRUNCATE app_private.gps_checkin_pings, app_private.gps_checkin_pair_codes, app_private.gps_checkin_devices,
      app_private.gps_checkin_members, app_private.gps_checkin_settings,
      app_private.staff_call_logs, app_private.staff_call_log_settings;
    UPDATE public.organization_memberships SET status = 'ACTIVE';
    DELETE FROM public.salary_holidays; DELETE FROM public.salary_attendance_day;
    DELETE FROM public.organization_memberships WHERE organization_id = '${demoOrg}' AND user_id <> '${demoOwner}';
    DELETE FROM public.manager_salary_config WHERE organization_id = '${demoOrg}';
  `);
  await as(null);
});

test('khoá ACL: bảng kín với mọi vai, cổng nhận chỉ service_role, hàm nội bộ không ai gọi được', async () => {
  const row = await one(`SELECT
    has_table_privilege('authenticated','app_private.gps_checkin_pings','SELECT') AS a,
    has_table_privilege('service_role','app_private.gps_checkin_devices','SELECT') AS b,
    has_function_privilege('authenticated','public.gps_checkin_ingest_v1(text,jsonb,text)','EXECUTE') AS c,
    has_function_privilege('service_role','public.gps_checkin_ingest_v1(text,jsonb,text)','EXECUTE') AS d,
    has_function_privilege('anon','public.gps_checkin_slots_v1(uuid,date)','EXECUTE') AS e,
    has_function_privilege('authenticated','app_private.staff_day_can_view_v1(uuid)','EXECUTE') AS f,
    has_function_privilege('authenticated','public.gps_checkin_slots_v1(uuid,date)','EXECUTE') AS g`);
  expect(row).toEqual({ a: false, b: false, c: false, d: true, e: false, f: false, g: true });
});

test('chuẩn hoá khung giờ: sắp xếp, từ chối sai dạng, ngược, chồng và chạm nhau', async () => {
  const fn = `SELECT app_private.gps_checkin_normalize_windows_v1($1::jsonb)`;
  expect(await json(fn, [JSON.stringify([{ from: '13:30', to: '17:30' }, { from: '08:00', to: '11:30' }])]))
    .toEqual([{ from: '08:00', to: '11:30' }, { from: '13:30', to: '17:30' }]);
  for (const [windows, message] of [
    [[], 'count'],
    [Array.from({ length: 7 }, (_, i) => ({ from: `0${i}:00`, to: `0${i}:30` })), 'count'],
    [[{ from: '8:00', to: '09:00' }], 'format'],
    [[{ from: '08:03', to: '09:00' }], 'format'],
    [[{ from: '09:00', to: '08:00' }], 'order'],
    [[{ from: '08:00', to: '10:00' }, { from: '09:00', to: '11:00' }], 'overlap'],
    [[{ from: '08:00', to: '10:00' }, { from: '10:00', to: '11:00' }], 'overlap'],
  ]) {
    await expect(db.query(fn, [JSON.stringify(windows)])).rejects.toThrow(`gps_windows_${message}`);
  }
});

test('mốc mong đợi: nhiều khung, không vượt cuối khung, bỏ ngày nghỉ theo công tắc', async () => {
  await setSettings({ windows: [{ from: '08:00', to: '08:45' }, { from: '13:30', to: '14:00' }] });
  expect(await expected(monday)).toEqual(['08:00', '08:30', '13:30', '14:00']);
  expect(await expected('2026-01-04')).toEqual([]);

  await db.query(`INSERT INTO public.salary_holidays VALUES ($1,'2026-01-06')`, [org]);
  expect(await expected('2026-01-06')).toEqual([]);
  await db.query(`INSERT INTO public.salary_attendance_day VALUES ($1,$2,'2026-01-07','leave_approved')`, [staff, org]);
  expect(await expected('2026-01-07')).toEqual([]);
  await db.query(`INSERT INTO public.salary_attendance_day VALUES ($1,$2,'2026-01-08','pending_leave')`, [staff, org]);
  expect(await expected('2026-01-08')).toHaveLength(4);
});

test('tắt công tắc nghỉ thì ngày đó vẫn có mốc; tắt tính năng hoặc tắt theo người thì không', async () => {
  await setSettings({ skipSunday: false });
  expect(await expected('2026-01-04')).not.toEqual([]);
  await db.exec(`UPDATE app_private.gps_checkin_settings SET enabled = false`);
  expect(await expected(monday)).toEqual([]);
  await db.exec(`UPDATE app_private.gps_checkin_settings SET enabled = true`);
  await setApplies(false, '2026-01-01T00:00:00+07:00');
  expect(await expected(monday)).toEqual([]);
});

test('tắt theo người chỉ có hiệu lực từ lúc tắt: ngày trước vẫn còn mốc, bật lại thì có mốc tiếp', async () => {
  await setSettings({ windows: [{ from: '08:00', to: '09:00' }] });
  await setApplies(false, vn('2026-01-06', '00:00'));
  await setApplies(true, vn('2026-01-08', '08:15'));
  expect(await expected(monday)).toEqual(['08:00', '08:30', '09:00']);
  expect(await expected('2026-01-07')).toEqual([]);
  expect(await expected('2026-01-08')).toEqual(['08:30', '09:00']);
});

test('đổi cài đặt giữa ngày: mốc trước theo bản cũ, mốc sau theo bản mới', async () => {
  await setSettings({ version: 1, windows: [{ from: '08:00', to: '09:00' }] });
  await setSettings({ version: 2, from: vn(monday, '08:15'), interval: 15, windows: [{ from: '08:00', to: '08:45' }] });
  expect(await expected(monday)).toEqual(['08:00', '08:15', '08:30', '08:45']);
});

test('trạng thái từng mốc: có dấu, đứng yên, mất tín hiệu, đã tắt, chưa tới', async () => {
  await setSettings({ windows: [{ from: '08:00', to: '10:30' }] });
  await pairDevice();
  const d = recentMonday;
  const stale = { status: 'stale', lat: 10.001, lng: 106.001, accuracyM: 30, provider: 'network', ageMs: 1_800_000, mock: false };
  const tooOld = { ...stale, ageMs: 7_200_000 };
  await ingestRaw(hex('b'), vn(d, '08:00'), vn(d, '08:00'));
  await ingestRaw(hex('c'), vn(d, '08:30'), vn(d, '08:31'), stale, null, true);
  await ingestRaw(hex('d'), vn(d, '09:00'), vn(d, '09:00'), tooOld, null, true);
  await ingestRaw(hex('e'), vn(d, '09:30'), vn(d, '09:30'), { status: 'none' }, 'location_off');
  await ingestRaw(hex('f'), vn(d, '10:00'), vn(d, '10:00'), { status: 'none' }, 'paused');
  await ingestRaw(hex('7'), vn(d, '10:30'), vn(d, '10:30'), stale, null, false);

  const result = await day(d);
  expect(result.slots.map((s) => s.status)).toEqual(['ok', 'ok_stationary', 'missing', 'missing', 'paused', 'missing']);
  expect(result.slots[2].reason).toBe('timeout');
  expect(result.slots[3].reason).toBe('location_off');
  expect(result.slots[5].reason).toBe('timeout');
  expect(result.counts).toMatchObject({ ok: 1, stationary: 1, missing: 3, paused: 1, mock: 0 });
  expect(result.slots[0].nearest_building_name).toBe('Toà A');
  expect(result.slots[0].lat).not.toBeNull();
  // Mốc mất tín hiệu có toạ độ cũ trong dòng nhưng không được trả ra để vẽ.
  expect(result.slots[2].lat).toBeNull();
  expect(result.slots[2].nearest_building_id).toBeNull();

  const future = await day('2099-01-05');
  expect(future.slots.every((s) => s.status === 'future')).toBe(true);
});

/** Ghi thẳng một dấu cho ngày đã qua, vì cổng nhận từ chối dấu quá 14 ngày. */
async function ingestRaw(id, slotAt, recordedAt, fix = { status: 'fresh', lat: 10.001, lng: 106.001, accuracyM: 12, provider: 'fused', ageMs: 800, mock: false }, reason = null, idle = false) {
  await db.query(`INSERT INTO app_private.gps_checkin_pings
    (organization_id, user_id, device_ref, external_id, payload_hash, slot_at, recorded_at, fix_status, lat, lng, accuracy_m, fix_age_ms, reason, nearest_building_id, nearest_distance_m, device_idle)
    VALUES ($1,$2,'e0000000-0000-4000-8000-000000000001',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,50,$14)`,
  [org, staff, id, hex('1'), slotAt, recordedAt, fix.status, fix.lat ?? null, fix.lng ?? null, fix.accuracyM ?? null, fix.ageMs ?? null, reason, building, idle]);
}

test('mốc trước khi ghép máy không tính vào mẫu số', async () => {
  await setSettings({ windows: [{ from: '08:00', to: '10:00' }] });
  await pairDevice({ paired: vn(monday, '09:05') });
  const result = await day(monday);
  // 09:00 đã qua lúc ghép nên không tính, dù ghép trong hạn trễ của mốc đó.
  expect(result.slots.map((s) => s.at).length).toBe(2);
  expect(result.paired).toBe(true);
  const noDevice = await json(`SELECT app_private.gps_checkin_day_v1($1,$2,$3::date)`, [org, other, monday]);
  expect(noDevice.slots).toEqual([]);
  expect(noDevice.paired).toBe(false);
});

test('mốc trong khoảng máy đã thu hồi mà chưa ghép máy mới không tính', async () => {
  await setSettings({ windows: [{ from: '08:00', to: '10:00' }] });
  await pairDevice();
  await db.query(`UPDATE app_private.gps_checkin_devices SET revoked_at = $1`, [vn(monday, '08:45')]);
  await pairDevice({ paired: vn(monday, '09:20'), credential: hex('b'), id: 'e0000000-0000-4000-8000-000000000002' });
  const result = await day(monday);
  expect(result.slots.map((s) => new Date(s.at).toISOString())).toEqual(
    ['08:00', '08:30', '09:30', '10:00'].map((t) => new Date(vn(monday, t)).toISOString()),
  );
});

test('một người ở hai tổ chức: chủ tổ chức kia không xem được, không thu hồi được máy', async () => {
  await setSettings({ windows: [{ from: '08:00', to: '09:00' }] });
  await pairDevice();
  await db.query(`INSERT INTO public.organization_memberships VALUES ($1,$2,'ACTIVE')`, [staff, demoOrg]);
  await as(demoOwner);
  await fails(`SELECT public.gps_checkin_slots_v1($1)`, [staff], '42501');
  await fails(`SELECT public.gps_checkin_device_revoke_v1('e0000000-0000-4000-8000-000000000001')`, [], '42501');
  await as(owner);
  expect(await json(`SELECT public.gps_checkin_slots_v1($1)`, [staff])).toMatchObject({ enabled: true });
});

test('người ở hai tổ chức cùng có luật lương: người ngoài nhận 42501, không thấy lỗi kèm UUID', async () => {
  await db.query(`SELECT set_config('test.ambiguous', $1, false)`, [staff]);
  try {
    await as(owner);
    await fails(`SELECT public.gps_checkin_slots_v1($1)`, [staff], '42501');
  } finally {
    await db.query(`SELECT set_config('test.ambiguous', '', false)`);
  }
});

test('cổng nhận: nhận, trùng, trùng khác nội dung, ngoài khung, ngày nghỉ, sai máy, sai bearer', async () => {
  const now = new Date();
  await setSettings({ windows: [{ from: '00:00', to: '23:55' }], interval: 15, skipSunday: false });
  await pairDevice();
  const slot = new Date(Math.floor(now.getTime() / 900_000) * 900_000).toISOString();

  const first = await ingest(ping(hex('b'), slot, slot));
  expect(first.status).toBe('accepted');
  expect(first.settings).toMatchObject({ version: 1, enabled: true, applies: true, intervalMin: 15 });
  const stored = await one(`SELECT count(*)::int AS n, max(nearest_distance_m) AS d FROM app_private.gps_checkin_pings`);
  expect(stored.n).toBe(1);
  expect(stored.d).toBeGreaterThan(0);

  expect((await ingest(ping(hex('b'), slot, slot))).status).toBe('duplicate');
  await expect(ingest(ping(hex('b'), slot, slot), hex('2'))).rejects.toMatchObject({ code: 'PT409' });
  await expect(ingest(ping(hex('c'), slot, slot), hex('1'), hex('9'))).rejects.toMatchObject({ code: '28000' });
  await expect(ingest({ ...ping(hex('c'), slot, slot), deviceId: 'd0000000-0000-4000-8000-00000000000f' })).rejects.toMatchObject({ code: 'PT409' });

  // Mốc thứ hai của cùng máy cho cùng giờ mốc: chỉ được một dấu, dù id khác.
  await expect(ingest(ping(hex('c'), slot, slot), hex('7'))).rejects.toMatchObject({ code: 'PT409' });

  // slotAt không phải mốc mong đợi thì không lưu, dù giờ ghi vẫn trong hạn của một mốc khác.
  const offGrid = new Date(new Date(slot).getTime() + 7 * 60_000).toISOString();
  expect((await ingest(ping(hex('6'), offGrid, slot))).status).toBe('ignored_out_of_window');

  // Khung giờ đặt cách giờ hiện tại 6 tiếng: mốc đang xét nằm ngoài khung ở bất kỳ giờ nào trong ngày.
  const vnHour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', hour12: false }).format(now)) % 24;
  const elsewhere = String((vnHour + 6) % 24).padStart(2, '0');
  await db.query(`UPDATE app_private.gps_checkin_settings SET windows = $1::jsonb`, [JSON.stringify([{ from: `${elsewhere}:00`, to: `${elsewhere}:05` }])]);
  expect((await ingest(ping(hex('d'), slot, slot))).status).toBe('ignored_out_of_window');
  expect((await one(`SELECT count(*)::int AS n FROM app_private.gps_checkin_pings`)).n).toBe(1);

  await db.exec(`UPDATE app_private.gps_checkin_settings SET enabled = false`);
  expect((await ingest(ping(hex('e'), slot, slot))).status).toBe('ignored_off_day');
});

test('chặn tần suất: quá trần một phút thì PT429 và không thêm dòng', async () => {
  await setSettings({ windows: [{ from: '00:00', to: '23:55' }], interval: 15, skipSunday: false });
  await pairDevice();
  const slot = new Date(Math.floor(Date.now() / 900_000) * 900_000).toISOString();
  await db.exec(`INSERT INTO app_private.gps_checkin_pings
    (organization_id, user_id, device_ref, external_id, payload_hash, slot_at, recorded_at, fix_status)
    SELECT '${org}', '${staff}', 'e0000000-0000-4000-8000-000000000001', lpad(to_hex(n), 64, '0'), repeat('1', 64),
           '2026-01-05T00:00:00Z'::timestamptz + n * interval '1 minute', '2026-01-05T00:00:00Z', 'none'
    FROM generate_series(1, 120) AS n`);
  await expect(ingest(ping(hex('b'), slot, slot))).rejects.toMatchObject({ code: 'PT429' });
  expect((await one(`SELECT count(*)::int AS n FROM app_private.gps_checkin_pings`)).n).toBe(120);
});

test('tình trạng máy được gộp, không làm mất model đã báo lúc ghép', async () => {
  await setSettings({ windows: [{ from: '00:00', to: '23:55' }], interval: 15, skipSunday: false });
  await pairDevice();
  await db.exec(`UPDATE app_private.gps_checkin_devices SET state = '{"model":"Thu"}'`);
  const slot = new Date(Math.floor(Date.now() / 900_000) * 900_000).toISOString();
  await ingest(ping(hex('b'), slot, slot));
  expect((await one(`SELECT state FROM app_private.gps_checkin_devices`)).state).toEqual({ model: 'Thu', batteryPct: 64 });
});

test('cổng nhận từ chối giờ vô lý và toạ độ thiếu', async () => {
  await setSettings({ windows: [{ from: '00:00', to: '23:55' }], interval: 15, skipSunday: false });
  await pairDevice();
  const slot = new Date(Math.floor(Date.now() / 900_000) * 900_000).toISOString();
  const later = new Date(Date.now() + 3_600_000).toISOString();
  const old = new Date(Date.now() - 15 * 86_400_000).toISOString();
  await expect(ingest(ping(hex('b'), later, later))).rejects.toMatchObject({ code: '22023' });
  await expect(ingest(ping(hex('c'), old, old))).rejects.toMatchObject({ code: '22023' });
  await expect(ingest(ping(hex('d'), slot, slot, { status: 'fresh' }))).rejects.toMatchObject({ code: '22023' });
  await expect(ingest({ ...ping(hex('e'), slot, slot), event: 'weird' })).rejects.toMatchObject({ code: '22023' });
});

test('máy đã thu hồi hoặc người đã nghỉ thì không gửi được', async () => {
  await setSettings({ windows: [{ from: '00:00', to: '23:55' }], interval: 15, skipSunday: false });
  await pairDevice();
  const slot = new Date(Math.floor(Date.now() / 900_000) * 900_000).toISOString();
  await db.exec(`UPDATE public.organization_memberships SET status='LEFT' WHERE user_id='${staff}'`);
  await expect(ingest(ping(hex('b'), slot, slot))).rejects.toMatchObject({ code: '42501' });
  await db.exec(`UPDATE public.organization_memberships SET status='ACTIVE' WHERE user_id='${staff}'`);
  await db.exec(`UPDATE app_private.gps_checkin_devices SET revoked_at = now()`);
  await expect(ingest(ping(hex('b'), slot, slot))).rejects.toMatchObject({ code: '28000' });
});

test('hết hạn lưu thì xoá toạ độ nhưng giữ dòng để còn đếm', async () => {
  await setSettings({ windows: [{ from: '00:00', to: '23:55' }], interval: 15, skipSunday: false, retention: 30 });
  await pairDevice();
  await ingestRaw(hex('b'), '2025-06-02T08:00:00+07:00', '2025-06-02T08:00:00+07:00');
  const slot = new Date(Math.floor(Date.now() / 900_000) * 900_000).toISOString();
  await ingest(ping(hex('c'), slot, slot));
  const oldRow = await one(`SELECT lat, nearest_building_id, coords_purged_at FROM app_private.gps_checkin_pings WHERE external_id=$1`, [hex('b')]);
  expect(oldRow.lat).toBeNull();
  expect(oldRow.nearest_building_id).toBeNull();
  expect(oldRow.coords_purged_at).not.toBeNull();
  const fresh = await one(`SELECT lat FROM app_private.gps_checkin_pings WHERE external_id=$1`, [hex('c')]);
  expect(fresh.lat).not.toBeNull();
});

test('toạ độ quá hạn không đọc được dù chưa tới lần dọn; báo tình trạng máy cũng kích hoạt dọn', async () => {
  await setSettings({ from: '2025-01-01T00:00:00+07:00', windows: [{ from: '08:00', to: '09:00' }], retention: 30 });
  await pairDevice({ paired: '2025-01-01T00:00:00+07:00' });
  await ingestRaw(hex('b'), '2025-06-02T08:00:00+07:00', '2025-06-02T08:00:00+07:00');
  const before = await one(`SELECT lat FROM app_private.gps_checkin_pings`);
  expect(before.lat).not.toBeNull();
  const old = await day('2025-06-02');
  expect(old.slots[0].status).toBe('ok');
  expect(old.slots[0].lat).toBeNull();
  expect(old.slots[0].nearest_building_name).toBeNull();

  await ingest({ schemaVersion: 1, event: 'device.state', id: hex('9'), deviceId: device, recordedAt: new Date().toISOString(), device: { batteryPct: 50 } });
  expect((await one(`SELECT lat, coords_purged_at FROM app_private.gps_checkin_pings`)).lat).toBeNull();
});

test('lưu cài đặt không gửi hạn lưu thì giữ hạn đang có', async () => {
  await setSettings({ retention: 90 });
  await as(owner);
  const saved = await json(`SELECT public.gps_checkin_settings_set_v1($1::jsonb)`, [JSON.stringify({ enabled: true, interval_min: 60, late_tolerance_min: 10, windows: [{ from: '08:00', to: '09:00' }] })]);
  expect(saved).toMatchObject({ version: 2, unchanged: false });
  expect((await one(`SELECT retention_days FROM app_private.gps_checkin_settings WHERE version = 2`)).retention_days).toBe(90);
});

test('ghép máy: mã một lần, phát lại được, hết hạn và máy khác bị từ chối, máy mới thu hồi máy cũ', async () => {
  await setSettings();
  await as(staff);
  const start = await json(`SELECT public.gps_checkin_pair_start_v1()`);
  expect(start.code).toMatch(/^[A-HJ-NP-Z2-9]{10}$/);
  const digest = (await one(`SELECT encode(sha256(convert_to($1,'UTF8')),'hex') AS d`, [start.code])).d;
  await as(null);
  const pair = (credential, code = digest) => json(`SELECT public.gps_checkin_pair_v1($1,$2,'fp',$3::jsonb)`,
    [code, credential, JSON.stringify({ id: hex('c'), deviceId: device, device: { model: 'Thu' } })]);

  const paired = await pair(hex('a'));
  expect(paired.status).toBe('paired');
  expect(paired.user.name).toBe('QUẢN LÝ A');
  expect((await pair(hex('a'))).status).toBe('paired');
  await expect(pair(hex('b'))).rejects.toMatchObject({ code: '28000' });
  await expect(pair(hex('b'), hex('9'))).rejects.toMatchObject({ code: '28000' });

  await as(staff);
  const again = await json(`SELECT public.gps_checkin_pair_start_v1()`);
  const digest2 = (await one(`SELECT encode(sha256(convert_to($1,'UTF8')),'hex') AS d`, [again.code])).d;
  await as(null);
  await pair(hex('b'), digest2);
  const devices = (await db.query(`SELECT credential_digest, revoked_at FROM app_private.gps_checkin_devices ORDER BY paired_at`)).rows;
  expect(devices).toHaveLength(2);
  expect(devices[0].revoked_at).not.toBeNull();
  expect(devices[1].revoked_at).toBeNull();

  await db.exec(`UPDATE app_private.gps_checkin_pair_codes SET used_at = NULL, used_device_ref = NULL, expires_at = now() - interval '1 minute'`);
  await expect(pair(hex('c'), digest2)).rejects.toMatchObject({ code: '28000' });
});

test('chỉ người trong danh sách và đang được áp dụng mới tạo được mã ghép', async () => {
  await setSettings();
  await as(other);
  await fails(`SELECT public.gps_checkin_pair_start_v1()`, [], '42501');
  await as(null);
  await setApplies(false, '2026-01-01T00:00:00+07:00');
  await as(staff);
  await fails(`SELECT public.gps_checkin_pair_start_v1()`, [], '42501');
});

test('quyền: chỉ chủ đổi được cài đặt; người ngoài không xem được mốc của người khác', async () => {
  const patch = JSON.stringify({ enabled: true, interval_min: 30, late_tolerance_min: 10, windows: [{ from: '08:00', to: '09:00' }] });
  await as(staff);
  await fails(`SELECT public.gps_checkin_settings_set_v1($1::jsonb)`, [patch], '42501');
  await fails(`SELECT public.gps_checkin_settings_get_v1()`, [], '42501');
  await fails(`SELECT public.gps_checkin_member_set_v1($1,false)`, [other], '42501');
  await as(other);
  await fails(`SELECT public.gps_checkin_slots_v1($1)`, [staff], '42501');
  await as(staff);
  expect(await json(`SELECT public.gps_checkin_slots_v1($1)`, [staff])).toMatchObject({ enabled: false });
  await as(null);
  await fails(`SELECT public.gps_checkin_slots_v1($1)`, [staff], '42501');

  await as(owner);
  const saved = await json(`SELECT public.gps_checkin_settings_set_v1($1::jsonb)`, [patch]);
  expect(saved).toMatchObject({ version: 1, unchanged: false });
  expect(await json(`SELECT public.gps_checkin_settings_set_v1($1::jsonb)`, [patch])).toMatchObject({ version: 1, unchanged: true });
  expect(await json(`SELECT public.gps_checkin_slots_v1($1)`, [staff])).toMatchObject({ enabled: true });
  const doc = await json(`SELECT public.gps_checkin_settings_get_v1()`);
  expect(doc.configured).toBe(true);
  expect(doc.members.map((m) => m.user.name)).toEqual(['QUẢN LÝ A']);
});

// --- Bản sửa 20261110115408: luật chấm vị trí có sẵn, khối chẩn đoán, báo cáo tình trạng đầu tiên. ---

const staleFix = (ageMs) => ({ status: 'stale', lat: 10.001, lng: 106.001, accuracyM: 30, provider: 'network', ageMs, mock: false });

test('vị trí có sẵn chưa quá 2 phút là dấu thật dù máy đang đi; quá 2 phút thì vẫn theo luật cũ', async () => {
  await setSettings({ windows: [{ from: '08:00', to: '10:00' }] });
  await pairDevice();
  const d = recentMonday;
  await ingestRaw(hex('b'), vn(d, '08:00'), vn(d, '08:00'), staleFix(120_000), null, false);
  await ingestRaw(hex('c'), vn(d, '08:30'), vn(d, '08:30'), staleFix(120_001), null, false);
  await ingestRaw(hex('d'), vn(d, '09:00'), vn(d, '09:00'), staleFix(120_001), null, true);
  await ingestRaw(hex('e'), vn(d, '09:30'), vn(d, '09:30'), staleFix(60_000), null, true);
  // Máy không báo tuổi vị trí: không có căn cứ để coi là mới.
  await ingestRaw(hex('f'), vn(d, '10:00'), vn(d, '10:00'), { status: 'stale', lat: 10.001, lng: 106.001 }, null, false);

  const result = await day(d);
  expect(result.slots.map((s) => s.status)).toEqual(['ok', 'missing', 'ok_stationary', 'ok', 'missing']);
  expect(result.slots.map((s) => s.reason)).toEqual([null, 'timeout', null, null, 'timeout']);
  expect(result.counts).toEqual({ ok: 2, stationary: 1, missing: 2, paused: 0, pending: 0, future: 0, mock: 0 });
  // Mốc được chấm thì có chỗ trên bản đồ như dấu vừa đo; mốc thiếu thì không.
  expect(result.slots[0]).toMatchObject({ lat: 10.001, lng: 106.001, nearest_building_name: 'Toà A', nearest_distance_m: 50 });
  expect(result.slots[1]).toMatchObject({ lat: null, lng: null, nearest_building_id: null });
});

test('hết hạn lưu xoá toạ độ không lật mốc đã chấm bằng vị trí có sẵn còn mới', async () => {
  await setSettings({ from: '2025-01-01T00:00:00+07:00', windows: [{ from: '08:00', to: '09:00' }], retention: 30 });
  await pairDevice({ paired: '2025-01-01T00:00:00+07:00' });
  const at = '2025-06-02T08:00:00+07:00';
  await ingestRaw(hex('b'), at, at, staleFix(90_000));
  expect((await day('2025-06-02')).slots.map((s) => s.status)).toEqual(['ok', 'missing', 'missing']);

  expect(await json(`SELECT app_private.gps_checkin_purge_v1($1)`, [org])).toBe(1);
  const row = await one(`SELECT lat, lng, fix_status, fix_age_ms::int AS age, coords_purged_at FROM app_private.gps_checkin_pings`);
  expect(row).toMatchObject({ lat: null, lng: null, fix_status: 'stale', age: 90_000 });
  expect(row.coords_purged_at).not.toBeNull();

  const after = await day('2025-06-02');
  expect(after.slots.map((s) => s.status)).toEqual(['ok', 'missing', 'missing']);
  expect(after.slots[0]).toMatchObject({ reason: null, lat: null, lng: null });
  expect(after.counts).toMatchObject({ ok: 1, stationary: 0, missing: 2 });
});

test('khối chẩn đoán: lưu khi là object vừa cỡ; thiếu, sai dạng hoặc quá cỡ thì bỏ khối chứ không bỏ dấu', async () => {
  await setSettings({ windows: [{ from: '00:00', to: '23:55' }], interval: 15, skipSunday: false });
  await pairDevice();
  const base = Math.floor(Date.now() / 900_000) * 900_000;
  const valid = {
    v: 1, path: 'service', end: 'settled', alarmLateMs: 1250, startMs: 310, captureMs: 8420, awakeMs: 9100, procAgeMs: 5_400_000,
    screenOn: false, bucket: 10, foreground: true, lastKnownAgeMs: 282_000,
    sources: { fused: { on: true, n: 3, firstMs: 2100, bestM: 18.5 }, gps: { on: true, n: 0, firstMs: null, bestM: null } },
  };
  // jsonb in `{"pad": "…"}`: 11 byte khung cộng độ dài chuỗi, nên 4085 ký tự là vừa đúng trần 4096 byte.
  const cases = [
    ['hợp lệ', { diag: valid }, valid],
    ['không gửi', {}, null],
    ['mảng', { diag: [valid] }, null],
    ['chuỗi', { diag: 'service' }, null],
    ['số', { diag: 1 }, null],
    ['null', { diag: null }, null],
    ['đúng trần', { diag: { pad: 'x'.repeat(4085) } }, { pad: 'x'.repeat(4085) }],
    ['quá trần một byte', { diag: { pad: 'x'.repeat(4086) } }, null],
  ];
  for (const [index, [name, extra, stored]] of cases.entries()) {
    const slot = new Date(base - index * 900_000).toISOString();
    const id = hex(String(index + 1));
    expect((await ingest({ ...ping(id, slot, slot), ...extra })).status, name).toBe('accepted');
    const row = await one(`SELECT capture_diag, octet_length(capture_diag::text)::int AS size FROM app_private.gps_checkin_pings WHERE external_id = $1`, [id]);
    expect(row.capture_diag, name).toEqual(stored);
    if (name === 'đúng trần') expect(row.size).toBe(4096);
  }
  expect((await one(`SELECT count(*)::int AS n FROM app_private.gps_checkin_pings`)).n).toBe(cases.length);

  // Ràng buộc của cột chắn cả đường ghi không qua cổng nhận.
  const update = `UPDATE app_private.gps_checkin_pings SET capture_diag = $1::jsonb WHERE external_id = $2`;
  await fails(update, [JSON.stringify([1]), hex('1')], '23514');
  await fails(update, [JSON.stringify({ pad: 'x'.repeat(4086) }), hex('1')], '23514');
});

test('báo cáo tình trạng đầy đủ đầu tiên ngay sau khi ghép được lưu; báo cáo kế trong 60 giây vẫn bị hãm', async () => {
  await setSettings();
  await as(staff);
  const start = await json(`SELECT public.gps_checkin_pair_start_v1()`);
  const digest = (await one(`SELECT encode(sha256(convert_to($1,'UTF8')),'hex') AS d`, [start.code])).d;
  await as(null);
  const pairBlock = { manufacturer: 'Hang', model: 'Thu', sdkInt: 34, appVersion: '1.0.1' };
  const paired = await json(`SELECT public.gps_checkin_pair_v1($1,$2,'fp',$3::jsonb)`,
    [digest, hex('a'), JSON.stringify({ id: hex('c'), deviceId: device, device: pairBlock })]);
  expect(paired.status).toBe('paired');
  const stored = () => one(`SELECT state, last_state_at::text AS at, (last_state_at > now() - interval '60 seconds') AS recent FROM app_private.gps_checkin_devices`);
  // Đúng tình huống gây lỗi: vừa ghép xong, `last_state_at` còn mới mà `state` chưa có tình trạng nào.
  const before = await stored();
  expect(before.state).toEqual(pairBlock);
  expect(before.recent).toBe(true);

  const full = { batteryPct: 80, charging: false, idle: false, powerSave: false, locationEnabled: true, locationPermission: 'always',
    batteryOptimizationIgnored: true, exactAlarmAllowed: true, paused: false };
  const report = (id, block) => ingest({ schemaVersion: 1, event: 'device.state', id, deviceId: device, recordedAt: new Date().toISOString(), device: block });
  expect((await report(hex('d'), full)).status).toBe('state');
  const first = await stored();
  expect(first.state).toEqual({ ...pairBlock, ...full });

  // Đã có báo cáo đầy đủ: bộ hãm 60 giây giữ nguyên tác dụng.
  expect((await report(hex('e'), { ...full, batteryPct: 79, powerSave: true })).status).toBe('state');
  expect(await stored()).toEqual(first);

  await db.exec(`UPDATE app_private.gps_checkin_devices SET last_state_at = now() - interval '61 seconds'`);
  expect((await report(hex('f'), { ...full, batteryPct: 78, powerSave: true })).status).toBe('state');
  expect((await stored()).state).toEqual({ ...pairBlock, ...full, batteryPct: 78, powerSave: true });
});

test('bản sửa chạy lại không lỗi, không nhân đôi ràng buộc, không đụng dữ liệu; khối tự kiểm bắt được ACL lệch', async () => {
  await setSettings({ windows: [{ from: '08:00', to: '09:00' }] });
  await pairDevice();
  const d = recentMonday;
  await ingestRaw(hex('b'), vn(d, '08:00'), vn(d, '08:00'), staleFix(90_000));
  await db.query(`UPDATE app_private.gps_checkin_pings SET capture_diag = $1::jsonb`, [JSON.stringify({ v: 1, path: 'direct' })]);

  const state = () => one(`SELECT
    (SELECT count(*)::int FROM pg_constraint WHERE conrelid = 'app_private.gps_checkin_pings'::regclass AND conname = 'gps_checkin_pings_capture_diag_check') AS constraints,
    (SELECT count(*)::int FROM pg_attribute WHERE attrelid = 'app_private.gps_checkin_pings'::regclass AND attname = 'capture_diag' AND NOT attisdropped) AS columns,
    has_function_privilege('anon','app_private.gps_checkin_day_v1(uuid,uuid,date)','EXECUTE') AS day_anon,
    has_function_privilege('authenticated','app_private.gps_checkin_day_v1(uuid,uuid,date)','EXECUTE') AS day_authenticated,
    has_function_privilege('service_role','app_private.gps_checkin_day_v1(uuid,uuid,date)','EXECUTE') AS day_service,
    has_function_privilege('anon','public.gps_checkin_ingest_v1(text,jsonb,text)','EXECUTE') AS ingest_anon,
    has_function_privilege('authenticated','public.gps_checkin_ingest_v1(text,jsonb,text)','EXECUTE') AS ingest_authenticated,
    has_function_privilege('service_role','public.gps_checkin_ingest_v1(text,jsonb,text)','EXECUTE') AS ingest_service,
    has_column_privilege('authenticated','app_private.gps_checkin_pings','capture_diag','SELECT') AS column_authenticated,
    has_column_privilege('service_role','app_private.gps_checkin_pings','capture_diag','SELECT') AS column_service,
    (SELECT capture_diag FROM app_private.gps_checkin_pings) AS diag`);
  const intact = {
    constraints: 1, columns: 1, day_anon: false, day_authenticated: false, day_service: false,
    ingest_anon: false, ingest_authenticated: false, ingest_service: true, column_authenticated: false, column_service: false,
    diag: { v: 1, path: 'direct' },
  };

  await db.exec(migrationDiag);
  await db.exec(migrationDiag);
  // Lane áp migration bỏ cặp BEGIN/COMMIT của file rồi chạy thân hai lượt trong cùng một giao dịch.
  const body = migrationDiag.replace(/^BEGIN;$/m, '').replace(/^COMMIT;$/m, '');
  expect(body).not.toMatch(/^(BEGIN|COMMIT);$/m);
  try {
    await db.exec(`BEGIN;\n${body}\n${body}`);
  } finally {
    await db.exec('ROLLBACK;');
  }
  expect(await state()).toEqual(intact);
  expect((await day(d)).slots[0].status).toBe('ok');

  // Khối tự kiểm phải có răng: làm lệch từng thứ thì nó báo, chạy lại cả bản sửa thì lành.
  const selfCheck = migrationDiag.match(/^DO \$check\$$[\s\S]*?^END \$check\$;$/m)?.[0];
  expect(selfCheck).toBeDefined();
  await db.exec(selfCheck);
  try {
    for (const [tamper, failure] of [
      [`GRANT EXECUTE ON FUNCTION app_private.gps_checkin_day_v1(uuid,uuid,date) TO authenticated`, 'acl_day_failed'],
      [`GRANT EXECUTE ON FUNCTION public.gps_checkin_ingest_v1(text,jsonb,text) TO PUBLIC`, 'acl_public_failed'],
      [`GRANT EXECUTE ON FUNCTION public.gps_checkin_ingest_v1(text,jsonb,text) TO authenticated`, 'acl_ingest_failed'],
      [`GRANT SELECT (capture_diag) ON TABLE app_private.gps_checkin_pings TO service_role`, 'acl_table_failed'],
      [`ALTER FUNCTION public.gps_checkin_ingest_v1(text,jsonb,text) SECURITY INVOKER`, 'function_failed'],
      [`ALTER FUNCTION app_private.gps_checkin_day_v1(uuid,uuid,date) VOLATILE`, 'volatility_failed'],
      [`ALTER TABLE app_private.gps_checkin_pings DROP CONSTRAINT gps_checkin_pings_capture_diag_check`, 'column_failed'],
    ]) {
      await db.exec(tamper);
      await expect(db.exec(selfCheck), tamper).rejects.toThrow(`gps_checkin_capture_diag_${failure}`);
      await db.exec(migrationDiag);
      expect(await state(), tamper).toEqual(intact);
    }
  } finally {
    await db.exec(migrationDiag);
  }
});

// --- Nhật ký cuộc gọi 20261208161102 ---

test('nhật ký cuộc gọi: ACL — bảng kín, cổng nhận chỉ service_role, màn xem và công tắc chỉ authenticated', async () => {
  const row = await one(`SELECT
    has_table_privilege('authenticated','app_private.staff_call_logs','SELECT') AS a,
    has_table_privilege('service_role','app_private.staff_call_log_settings','SELECT') AS b,
    has_function_privilege('service_role','public.staff_call_log_ingest_v1(text,jsonb,text)','EXECUTE') AS c,
    has_function_privilege('authenticated','public.staff_call_log_ingest_v1(text,jsonb,text)','EXECUTE') AS d,
    has_function_privilege('anon','public.staff_call_logs_v1(date,date,uuid)','EXECUTE') AS e,
    has_function_privilege('authenticated','public.staff_call_logs_v1(date,date,uuid)','EXECUTE') AS f,
    has_function_privilege('service_role','public.staff_call_log_settings_set_v1(boolean)','EXECUTE') AS g,
    has_function_privilege('authenticated','public.staff_call_log_settings_set_v1(boolean)','EXECUTE') AS h,
    has_function_privilege('authenticated','app_private.staff_call_log_enabled_v1(uuid)','EXECUTE') AS i`);
  expect(row).toEqual({ a: false, b: false, c: true, d: false, e: false, f: true, g: false, h: true, i: false });
});

test('nhật ký cuộc gọi: công ty tắt thì bỏ qua và không lưu; bật thì nhận, trùng, trùng khác nội dung', async () => {
  await pairDevice();
  const off = await ingestCall(callEvent(cid(1)));
  expect(off).toMatchObject({ status: 'ignored_disabled', externalId: cid(1), settings: { callLog: { enabled: false } } });
  expect(await callRows()).toBe(0);
  expect((await one(`SELECT last_seen_at FROM app_private.gps_checkin_devices`)).last_seen_at).not.toBeNull();

  await setCallLog(true);
  const event = callEvent(cid(1));
  const first = await ingestCall(event);
  expect(first).toMatchObject({ status: 'accepted', externalId: cid(1), settings: { callLog: { enabled: true }, tz: 'Asia/Ho_Chi_Minh' } });
  expect(first.acceptedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  const row = await one(`SELECT organization_id, user_id, device_ref, call_type, duration_sec, phone_number, phone_digits, started_at
    FROM app_private.staff_call_logs`);
  expect(row).toMatchObject({ organization_id: org, user_id: staff, device_ref: deviceRef, call_type: 'incoming', duration_sec: 42,
    phone_number: '+84 378 160 165', phone_digits: '0378160165' });
  expect(new Date(row.started_at).toISOString()).toBe(event.call.startedAt);

  expect((await ingestCall(event)).status).toBe('duplicate');
  await expect(ingestCall(event, hex('2'))).rejects.toMatchObject({ code: 'PT409' });
  expect(await callRows()).toBe(1);

  // Tắt lại: bản gửi sau không lưu, bản đã lưu vẫn còn.
  await setCallLog(false);
  expect((await ingestCall(callEvent(cid(2)))).status).toBe('ignored_disabled');
  expect(await callRows()).toBe(1);
});

test('nhật ký cuộc gọi: cài đặt gửi xuống máy mang callLog ở mọi biên nhận; khối tình trạng máy nhận callLog', async () => {
  await pairDevice();
  const state = (id, block) => ingest({ schemaVersion: 1, event: 'device.state', id, deviceId: device, recordedAt: new Date().toISOString(), device: block });
  const r1 = await state(hex('b'), { callLog: 'denied', batteryPct: 50 });
  expect(r1.status).toBe('state');
  expect(r1.settings.callLog).toEqual({ enabled: false });
  expect((await one(`SELECT state FROM app_private.gps_checkin_devices`)).state).toMatchObject({ callLog: 'denied' });
  await setCallLog(true);
  expect((await json(`SELECT app_private.gps_checkin_device_settings_v1($1,$2)`, [org, staff])).callLog).toEqual({ enabled: true });
  // Công ty khác chưa bật thì máy của công ty đó vẫn thấy tắt.
  expect((await json(`SELECT app_private.gps_checkin_device_settings_v1($1,$2)`, [demoOrg, demoOwner])).callLog).toEqual({ enabled: false });
});

test('nhật ký cuộc gọi: chuẩn hoá số, số ẩn, giờ quá cũ, giờ tương lai, dữ liệu sai bị từ chối', async () => {
  await pairDevice();
  await setCallLog(true);
  const numbers = [['0901-234-567', '0901234567'], ['84901234567', '0901234567'], ['*31#', '31'], ['Private', null], [null, null]];
  for (const [index, [number, digits]] of numbers.entries()) {
    const id = cid(10 + index);
    expect((await ingestCall(callEvent(id, { number }))).status, String(number)).toBe('accepted');
    const row = await one(`SELECT phone_number, phone_digits FROM app_private.staff_call_logs WHERE external_id = $1`, [id]);
    expect(row, String(number)).toEqual({ phone_number: number, phone_digits: digits });
  }
  const stored = await callRows();

  const ago = (ms) => new Date(Date.now() - ms).toISOString();
  expect((await ingestCall(callEvent(cid(20), { startedAt: ago(15 * 86_400_000) }))).status).toBe('ignored_too_old');
  expect((await ingestCall(callEvent(cid(21), { startedAt: ago(14 * 86_400_000 - 60_000) }))).status).toBe('accepted');
  expect((await ingestCall(callEvent(cid(22), { startedAt: ago(-10 * 60_000) }))).status).toBe('accepted');
  await expect(ingestCall(callEvent(cid(23), { startedAt: ago(-16 * 60_000) }))).rejects.toMatchObject({ code: '22023' });
  expect(await callRows()).toBe(stored + 2);

  const good = { startedAt: ago(60_000), type: 'outgoing', durationSec: 5, number: '0901234567' };
  const bad = [
    ['loại lạ', { ...good, type: 'weird' }],
    ['quá một ngày', { ...good, durationSec: 86_401 }],
    ['âm', { ...good, durationSec: -1 }],
    ['lẻ', { ...good, durationSec: 1.5 }],
    ['chuỗi số', { ...good, durationSec: '5' }],
    ['số rỗng', { ...good, number: '' }],
    ['số quá dài', { ...good, number: '1'.repeat(65) }],
    ['số có dấu', { ...good, number: 'số' }],
    ['số là con số', { ...good, number: 901234567 }],
    ['thừa khoá', { ...good, name: 'A' }],
    ['thiếu khoá', { startedAt: good.startedAt, type: good.type, durationSec: good.durationSec }],
    ['giờ sai', { ...good, startedAt: 'hôm qua' }],
  ];
  for (const [index, [name, call]] of bad.entries()) {
    await expect(ingestCall(callEvent(cid(30 + index), { call })), name).rejects.toMatchObject({ code: expect.stringMatching(/^22/) });
  }
  await expect(ingestCall({ ...callEvent(cid(50)), event: 'location.ping' })).rejects.toMatchObject({ code: '22023' });
  await expect(ingestCall({ ...callEvent(cid(51)), call: [good] })).rejects.toMatchObject({ code: '22023' });
  expect(await callRows()).toBe(stored + 2);
});

test('nhật ký cuộc gọi: sai bearer, máy thu hồi, sai máy, người đã nghỉ, quá tần suất', async () => {
  await pairDevice();
  await setCallLog(true);
  await expect(ingestCall(callEvent(cid(1)), hex('1'), hex('9'))).rejects.toMatchObject({ code: '28000' });
  await expect(ingestCall(callEvent(cid(1)), hex('1'), 'abc')).rejects.toMatchObject({ code: '28000' });
  await expect(ingestCall(callEvent(cid(1), { deviceId: 'd0000000-0000-4000-8000-00000000000f' }))).rejects.toMatchObject({ code: 'PT409' });

  // Đã nghỉ ở công ty của máy nhưng vẫn còn hoạt động ở công ty khác: vẫn bị chặn.
  await db.query(`INSERT INTO public.organization_memberships VALUES ($1,$2,'ACTIVE')`, [staff, demoOrg]);
  await db.exec(`UPDATE public.organization_memberships SET status='LEFT' WHERE user_id='${staff}' AND organization_id='${org}'`);
  await expect(ingestCall(callEvent(cid(1)))).rejects.toMatchObject({ code: '42501' });
  expect(await callRows()).toBe(0);
  await db.exec(`UPDATE public.organization_memberships SET status='ACTIVE' WHERE user_id='${staff}'`);

  await db.exec(`INSERT INTO app_private.staff_call_logs
    (organization_id, user_id, device_ref, external_id, payload_hash, started_at, call_type, duration_sec, recorded_at)
    SELECT '${org}', '${staff}', '${deviceRef}', lpad(to_hex(n), 64, '0'), repeat('1', 64), now(), 'missed', 0, now()
    FROM generate_series(1, 120) AS n`);
  await expect(ingestCall(callEvent(cid(500)))).rejects.toMatchObject({ code: 'PT429' });
  expect(await callRows()).toBe(120);

  await db.exec(`UPDATE app_private.gps_checkin_devices SET revoked_at = now()`);
  await expect(ingestCall(callEvent(cid(501)))).rejects.toMatchObject({ code: '28000' });
});

test('công tắc nhật ký cuộc gọi: chỉ Chủ công ty đặt được, đặt lặp không đổi, đọc lại đúng, mỗi công ty một công tắc', async () => {
  const SET = `SELECT public.staff_call_log_settings_set_v1($1::boolean)`;
  const GET = `SELECT public.staff_call_log_settings_get_v1()`;
  for (const user of [null, staff, other]) {
    await as(user);
    await fails(SET, [true], '42501');
    await fails(GET, [], '42501');
  }
  expect(await callLogEnabled(org)).toBe(false);

  await as(owner);
  expect(await json(GET)).toMatchObject({ organization_id: org, enabled: false, configured: false, updated_by: null, updated_at: null });
  expect(await json(SET, [true])).toMatchObject({ organization_id: org, enabled: true, changed: true });
  const stamp = (await one(`SELECT updated_at FROM app_private.staff_call_log_settings`)).updated_at;
  expect(await json(SET, [true])).toMatchObject({ enabled: true, changed: false });
  expect((await one(`SELECT updated_at FROM app_private.staff_call_log_settings`)).updated_at).toEqual(stamp);
  expect(await json(GET)).toMatchObject({ enabled: true, configured: true, updated_by: { id: owner } });
  await fails(SET, [null], '22023');

  await as(demoOwner);
  expect(await json(SET, [true])).toMatchObject({ organization_id: demoOrg, enabled: true, changed: true });
  await as(owner);
  expect(await json(SET, [false])).toMatchObject({ organization_id: org, enabled: false, changed: true });
  expect(await callLogEnabled(org)).toBe(false);
  expect(await callLogEnabled(demoOrg)).toBe(true);
  // Mỗi chủ đọc đúng công tắc của công ty mình. Hai công ty đang mang giá trị và người đổi khác nhau,
  // nên đọc nhầm dòng của công ty kia là đỏ.
  expect(await json(GET)).toMatchObject({ organization_id: org, enabled: false, configured: true, updated_by: { id: owner } });
  await as(demoOwner);
  expect(await json(GET)).toMatchObject({ organization_id: demoOrg, enabled: true, configured: true, updated_by: { id: demoOwner } });
});
const callLogEnabled = (organization) => json(`SELECT app_private.staff_call_log_enabled_v1($1)`, [organization]);

test('xem nhật ký: nhân viên chỉ của mình, chủ cả công ty, chủ công ty khác không thấy gì', async () => {
  await pairDevice();
  await pairOther();
  await setCallLog(true);
  await insertCall(staff, deviceRef, vn(monday, '08:00'), 'incoming', 125);
  await insertCall(staff, deviceRef, vn(monday, '09:00'), 'outgoing', 30, '+84 901 234 567');
  await insertCall(staff, deviceRef, vn(monday, '10:00'), 'missed', 0, null);
  await insertCall(staff, deviceRef, vn(monday, '11:00'), 'rejected', 0);
  // 00:30 sáng 06/01 giờ VN vẫn là 05/01 theo UTC: phải thuộc ngày 06/01.
  await insertCall(staff, deviceRef, vn('2026-01-06', '00:30'), 'incoming', 10);
  await insertCall(other, otherDeviceRef, vn(monday, '12:00'), 'answered_elsewhere', 0);

  await as(staff);
  const mine = await readCalls(monday, monday);
  expect(mine).toMatchObject({ scope: 'self', can_manage: false, enabled: true, organization_id: org, truncated: false, limit: 2000,
    range: { from: monday, to: monday, tz: 'Asia/Ho_Chi_Minh' } });
  expect(mine.calls.map((c) => c.type)).toEqual(['rejected', 'missed', 'outgoing', 'incoming']);
  expect(mine.calls[1]).toMatchObject({ user_id: staff, number: null, duration_sec: 0 });
  expect(mine.calls[2]).toMatchObject({ number: '+84 901 234 567', duration_sec: 30 });
  expect(mine.members).toEqual([expect.objectContaining({
    id: staff, name: 'QUẢN LÝ A', role_title: 'Quản lý', paired: true, call_log: null, talk_seconds: 155,
    counts: { incoming: 1, outgoing: 1, missed: 1, rejected: 1, blocked: 0, voicemail: 0, answered_elsewhere: 0, other: 0, total: 4 },
  })]);
  expect((await readCalls(monday, monday, staff)).calls).toHaveLength(4);
  expect((await readCalls('2026-01-06', '2026-01-06')).calls.map((c) => c.duration_sec)).toEqual([10]);
  await fails(READ_CALLS, [monday, monday, other], '42501');

  await as(owner);
  const team = await readCalls(monday, monday);
  expect(team).toMatchObject({ scope: 'team', can_manage: true, enabled: true, organization_id: org });
  expect(team.members.map((m) => m.id).sort()).toEqual([staff, other].sort());
  expect(team.calls.map((c) => c.user_id)).toEqual([other, staff, staff, staff, staff]);
  const single = await readCalls(monday, '2026-01-06', staff);
  expect(single).toMatchObject({ scope: 'user', can_manage: true });
  expect(single.calls).toHaveLength(5);
  expect(single.calls.every((c) => c.user_id === staff)).toBe(true);

  // Chủ công ty khác. `staff` có mặt thật trong danh sách của công ty đó (thành viên, có cấu hình lương ở
  // đó) và có cuộc gọi ở công ty này: phải hiện với số đếm 0, không cuộc gọi nào. `other` cũng là thành
  // viên ở đó và có cuộc gọi ở đây nhưng không có máy hay cấu hình lương ở đó, nên không được vào danh sách.
  // Bỏ bất kỳ điều kiện `organization_id = v_org` nào trong `staff_call_logs_v1` thì ca này đỏ.
  await db.query(`INSERT INTO public.organization_memberships VALUES ($1,$3,'ACTIVE'), ($2,$3,'ACTIVE')`, [staff, other, demoOrg]);
  await db.query(`INSERT INTO public.manager_salary_config VALUES ($1,$2,true,'2026-01-01',NULL,'Quản lý A','Quản lý')`, [staff, demoOrg]);
  await as(demoOwner);
  const foreign = await readCalls(monday, monday);
  expect(foreign).toMatchObject({ scope: 'team', organization_id: demoOrg, enabled: false, calls: [] });
  expect(foreign.members).toEqual([expect.objectContaining({
    id: staff, paired: false, talk_seconds: 0,
    counts: { incoming: 0, outgoing: 0, missed: 0, rejected: 0, blocked: 0, voicemail: 0, answered_elsewhere: 0, other: 0, total: 0 },
  })]);
  await fails(READ_CALLS, [monday, monday, staff], '42501');
  // Đối chứng: cùng lúc đó chủ công ty này vẫn thấy đúng các cuộc gọi ấy.
  await as(owner);
  const home = await readCalls(monday, monday);
  expect(home.calls.map((c) => c.user_id)).toEqual([other, staff, staff, staff, staff]);
  expect(home.members.find((m) => m.id === staff)).toMatchObject({ talk_seconds: 155, counts: { total: 4 } });

  // Người đã nghỉ không còn trong danh sách của chủ và không đọc được của chính mình. Chỉ cho nghỉ ở
  // công ty này: `other` vẫn còn hoạt động ở DEMO, nên phép kiểm thành viên phải theo đúng công ty.
  await db.exec(`UPDATE public.organization_memberships SET status='LEFT' WHERE user_id='${other}' AND organization_id='${org}'`);
  await as(owner);
  expect((await readCalls(monday, monday)).calls.map((c) => c.user_id)).toEqual([staff, staff, staff, staff]);
  await as(other);
  expect(await readCalls(monday, monday)).toMatchObject({ scope: 'self', organization_id: null, calls: [] });

  await as(null);
  await fails(READ_CALLS, [monday, monday, null], '42501');
});

test('xem nhật ký: khoảng tối đa 31 ngày, trần 2000 cuộc, trạng thái công tắc trên máy', async () => {
  await pairDevice();
  await setCallLog(true);
  await as(staff);
  await fails(READ_CALLS, ['2026-01-05', '2026-01-04', null], '22023');
  await fails(READ_CALLS, ['2026-01-01', '2026-02-01', null], '22023');
  await fails(READ_CALLS, [null, '2026-01-01', null], '22023');
  expect((await readCalls('2026-01-01', '2026-01-31')).calls).toEqual([]);

  await db.exec(`INSERT INTO app_private.staff_call_logs
    (organization_id, user_id, device_ref, external_id, payload_hash, started_at, call_type, duration_sec, recorded_at)
    SELECT '${org}', '${staff}', '${deviceRef}', lpad(to_hex(n), 64, '0'), repeat('1', 64),
           '2026-01-05T08:00:00+07:00'::timestamptz + n * interval '1 second', 'outgoing', 1, now()
    FROM generate_series(1, 2001) AS n`);
  const big = await readCalls(monday, monday);
  expect(big.calls).toHaveLength(2000);
  expect(big.truncated).toBe(true);
  expect(big.calls[0].id).toBeGreaterThan(big.calls[1999].id);
  expect(big.members[0].counts.total).toBe(2001);
  expect(big.members[0].talk_seconds).toBe(2001);

  for (const [value, shown] of [['on', 'on'], ['off', 'off'], ['denied', 'denied'], ['bật', null]]) {
    await db.query(`UPDATE app_private.gps_checkin_devices SET state = jsonb_build_object('callLog', $1::text, 'appVersion', '1.2.0')`, [value]);
    expect((await readCalls(monday, monday)).members[0], value).toMatchObject({ paired: true, call_log: shown, app_version: '1.2.0' });
  }
  await db.exec(`UPDATE app_private.gps_checkin_devices SET revoked_at = now()`);
  expect((await readCalls(monday, monday)).members[0]).toMatchObject({ paired: false, call_log: null, last_seen_at: null });
});

test('migration nhật ký cuộc gọi chạy lại không lỗi, giữ dữ liệu; khối tự kiểm bắt được lệch; thân hàm cài đặt bị đổi thì dừng', async () => {
  await pairDevice();
  await setCallLog(true);
  await insertCall(staff, deviceRef, vn(monday, '08:00'));
  const state = () => one(`SELECT
    (SELECT count(*)::int FROM app_private.staff_call_logs) AS calls,
    (SELECT enabled FROM app_private.staff_call_log_settings) AS enabled,
    app_private.gps_checkin_device_settings_v1('${org}', '${staff}')->'callLog' AS call_log,
    has_function_privilege('authenticated','public.staff_call_logs_v1(date,date,uuid)','EXECUTE') AS read_authenticated,
    has_function_privilege('anon','public.staff_call_logs_v1(date,date,uuid)','EXECUTE') AS read_anon,
    has_function_privilege('authenticated','public.staff_call_log_ingest_v1(text,jsonb,text)','EXECUTE') AS ingest_authenticated,
    has_table_privilege('authenticated','app_private.staff_call_logs','SELECT') AS table_authenticated,
    (SELECT relrowsecurity FROM pg_class WHERE oid = 'app_private.staff_call_log_settings'::regclass) AS rls`);
  const intact = { calls: 1, enabled: true, call_log: { enabled: true }, read_authenticated: true, read_anon: false,
    ingest_authenticated: false, table_authenticated: false, rls: true };

  await db.exec(migrationCallLog);
  await db.exec(migrationCallLog);
  const body = migrationCallLog.replace(/^BEGIN;$/m, '').replace(/^COMMIT;$/m, '');
  expect(body).not.toMatch(/^(BEGIN|COMMIT);$/m);
  try {
    await db.exec(`BEGIN;\n${body}\n${body}`);
  } finally {
    await db.exec('ROLLBACK;');
  }
  expect(await state()).toEqual(intact);

  const selfCheck = migrationCallLog.match(/^DO \$check\$$[\s\S]*?^END \$check\$;$/m)?.[0];
  expect(selfCheck).toBeDefined();
  await db.exec(selfCheck);
  try {
    for (const [tamper, failure] of [
      [`GRANT EXECUTE ON FUNCTION public.staff_call_logs_v1(date,date,uuid) TO anon`, 'acl_public_failed'],
      [`REVOKE EXECUTE ON FUNCTION public.staff_call_log_settings_set_v1(boolean) FROM authenticated`, 'acl_public_failed'],
      [`GRANT EXECUTE ON FUNCTION public.staff_call_log_ingest_v1(text,jsonb,text) TO authenticated`, 'acl_ingest_failed'],
      [`GRANT EXECUTE ON FUNCTION app_private.staff_call_log_enabled_v1(uuid) TO PUBLIC`, 'acl_default_failed'],
      [`ALTER FUNCTION public.staff_call_log_settings_set_v1(boolean) SECURITY INVOKER`, 'function_failed'],
      [`ALTER FUNCTION public.staff_call_log_ingest_v1(text,jsonb,text) RESET search_path`, 'function_failed'],
      [`ALTER FUNCTION public.staff_call_logs_v1(date,date,uuid) VOLATILE`, 'volatility_failed'],
      [`GRANT EXECUTE ON FUNCTION app_private.gps_checkin_device_settings_v1(uuid,uuid) TO service_role`, 'acl_private_failed'],
      [`GRANT SELECT ON TABLE app_private.staff_call_logs TO authenticated`, 'acl_table_failed'],
      [`ALTER TABLE app_private.staff_call_log_settings DISABLE ROW LEVEL SECURITY`, 'rls_failed'],
    ]) {
      await db.exec(tamper);
      await expect(db.exec(selfCheck), tamper).rejects.toThrow(`staff_call_log_${failure}`);
      await db.exec(migrationCallLog);
      expect(await state(), tamper).toEqual(intact);
    }
  } finally {
    await db.exec(migrationCallLog);
  }

  // Có migration khác vừa thay hàm cài đặt: dừng thay vì chép đè.
  try {
    await expect(db.exec(`BEGIN;
      CREATE OR REPLACE FUNCTION app_private.gps_checkin_device_settings_v1(p_org uuid, p_user uuid) RETURNS jsonb
        LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, app_private AS $fn$ SELECT '{}'::jsonb $fn$;
      ${body}`)).rejects.toThrow('staff_call_log_device_settings_drifted');
  } finally {
    await db.exec('ROLLBACK;');
  }
  expect(await state()).toEqual(intact);
});
