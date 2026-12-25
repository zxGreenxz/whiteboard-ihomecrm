// Số dư, số đếm, chênh lệch của một sổ quỹ chỉ dành cho người GIỮ sổ (CUSTODIAN), chủ công ty và quản trị hệ thống, như trang
// Sổ quỹ (20261225115007). Người chỉ BIẾT sổ (KNOWER) thì không. Riêng chốt sổ: hai bên của việc chốt vẫn thấy.
//
// Một PGlite cho cả file; mỗi ca BEGIN…ROLLBACK. Thân hàm lấy từ thư mục migration (thanHamSong): nạp bản TRƯỚC bản vá, đo chỗ
// lộ, chạy nguyên tệp migration hai lượt rồi đo lại. Chỉ giả các hàm quyền chung; ai giữ sổ, ai biết sổ là dữ liệu thật trong
// cashbook_possession_bindings.
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { thanHamSong } from '../lib/than-ham-song.mjs';

const TEP = '20261225115007_so_du_so_quy_chi_nguoi_giu_so.sql';
const BAN_VA = readFileSync(new URL(`../../supabase/migrations/${TEP}`, import.meta.url), 'utf8');

const LIST = 'public.list_cashbook_closings_v1', SO_DU = 'public.cashbook_balance_as_of_v1', THANG = 'public.cashbook_closing_monthly_status_v1';
const DOI = [LIST, SO_DU, THANG, 'app_private.assert_cashbook_readable_v1', 'public.cashbook_opening_balance_v2',
  'public.cashbook_period_totals_v2', 'public.cashflow_by_day_v2', 'public.cashbook_daily_v1'];
const NEN = ['app_private.my_possessed_cashbook_ids_v1', 'app_private.my_custodian_cashbook_ids_v1', 'app_private.my_company_owner_org_ids_v1',
  'app_private.ie_visible_cashbook_ids_v1', 'app_private.cashbook_balance_as_of_v1', 'app_private.cashbook_closed_through_v1'];

const CTY = 'a0000000-0000-4000-8000-000000000001', CTY_KHAC = 'a0000000-0000-4000-8000-000000000002';
const ng = (n) => `c0000000-0000-4000-8000-00000000000${n}`;
const NGUOI = { giu: ng(1), biet: ng(2), ky: ng(3), dungTen: ng(4), chu: ng(5), quanTri: ng(6), thuong: ng(7), roi: ng(8), chuNoiKhac: ng(9) };
const A = 'b0000000-0000-4000-8000-00000000000a'; // giu giữ, biet và ky biết, đứng tên dungTen
const B = 'b0000000-0000-4000-8000-00000000000b'; // biet giữ
const C = 'b0000000-0000-4000-8000-00000000000c'; // sổ của công ty khác, không ai giữ
const ma = (n) => `e0000000-0000-4000-8000-00000000000${n}`;
const [CHOT, CHOT_CU] = ['2026-10-31', '2026-09-30'];
const DU = { [A]: 1500, [B]: 70 }, DAU_KY = { [A]: 1000, [B]: 50 };

let db;
beforeAll(async () => {
  db = new PGlite();
  const roles = ['anon', 'authenticated', 'service_role'];
  const tv = Object.entries(NGUOI).filter(([t]) => t !== 'chuNoiKhac').map(([t, u]) => `('${u}','${u}','${CTY}','${t === 'roi' ? 'REMOVED' : 'ACTIVE'}')`);
  await db.exec(`${roles.map((r) => `CREATE ROLE ${r};`).join('')}
    CREATE SCHEMA auth; CREATE SCHEMA app_private;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    CREATE TABLE public.accounts(id uuid PRIMARY KEY, organization_id uuid, user_id uuid, name text, bank_name text, initial_amount numeric DEFAULT 0,
      is_virtual boolean DEFAULT false, lock_date date, deleted_at timestamptz);
    CREATE TABLE public.profiles(id uuid PRIMARY KEY, full_name text);
    CREATE TABLE public.organization_memberships(id uuid PRIMARY KEY, user_id uuid, organization_id uuid, status text);
    CREATE TABLE public.cashbook_possession_bindings(organization_id uuid, cashbook_id uuid, membership_id uuid, possession_kind text,
      valid_from timestamptz DEFAULT now() - interval '1 day', valid_to timestamptz);
    CREATE TABLE public.income_expenses(id uuid PRIMARY KEY, organization_id uuid, building_id uuid);
    CREATE TABLE public.income_expense_postings(id uuid PRIMARY KEY, organization_id uuid, voucher_id uuid, event_kind text, posted_on date, reversal_of_id uuid);
    CREATE TABLE public.income_expense_posting_lines(posting_id uuid, organization_id uuid, account_id uuid, signed_amount numeric);
    CREATE TABLE app_private.cashbook_closure_requests(id uuid PRIMARY KEY, organization_id uuid, cashbook_id uuid, status text,
      closed_through date, counted_balance numeric, system_balance numeric, note text, created_at timestamptz DEFAULT now(), proposed_by uuid, confirmer_user_id uuid);
    CREATE TABLE app_private.cashbook_closures(id bigint PRIMARY KEY, organization_id uuid, cashbook_id uuid, closed_through date,
      counted_balance numeric, system_balance numeric, basis text, confirmed_at timestamptz DEFAULT now(), proposed_by uuid, confirmed_by uuid);
    CREATE TABLE app_private.cashbook_reopenings(cashbook_id uuid, last_closure_id bigint);
    CREATE TABLE app_private.vai(user_id uuid, organization_id uuid, vai text);
    CREATE FUNCTION public.org_today_v1(uuid) RETURNS date LANGUAGE sql STABLE AS $$ SELECT date '2026-11-15' $$;
    CREATE FUNCTION public.is_super_admin() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$ SELECT EXISTS (SELECT 1 FROM app_private.vai WHERE user_id = auth.uid() AND vai = 'QUAN_TRI') $$;
    CREATE FUNCTION public.my_org_ids() RETURNS uuid[] LANGUAGE sql STABLE SECURITY DEFINER AS $$
      SELECT coalesce(array_agg(organization_id), '{}') FROM public.organization_memberships WHERE user_id = auth.uid() AND status = 'ACTIVE' $$;
    CREATE FUNCTION app_private.ie_actor_is_company_owner_v1(p_org uuid, p_actor uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$
      SELECT EXISTS (SELECT 1 FROM app_private.vai WHERE user_id = p_actor AND organization_id = p_org AND vai = 'CHU') $$;
    CREATE FUNCTION app_private.authorize_tenant_action_v3(uuid, uuid, text, uuid, uuid) RETURNS TABLE(allowed boolean) LANGUAGE sql STABLE AS $$ SELECT true $$;
    CREATE FUNCTION public.finance_my_scope_v1(uuid, text) RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT '{"allowed":true,"orgWide":true,"buildingIds":[]}'::jsonb $$;
    INSERT INTO accounts(id, organization_id, user_id, name, initial_amount) VALUES ('${A}','${CTY}','${NGUOI.dungTen}','Sổ A',${DU[A] - DAU_KY[A]}), ('${B}','${CTY}','${NGUOI.biet}','Sổ B',${DU[B] - DAU_KY[B]}),
      ('${C}','${CTY_KHAC}',NULL,'Sổ C',0);
    INSERT INTO profiles SELECT u, 'Người ' || u FROM unnest(ARRAY['${Object.values(NGUOI).join("','")}']::uuid[]) u;
    INSERT INTO organization_memberships(id, user_id, organization_id, status) VALUES ${tv.join(',')}, ('${NGUOI.chuNoiKhac}','${NGUOI.chuNoiKhac}','${CTY_KHAC}','ACTIVE'),
      ('${ma(9)}','${NGUOI.ky}','${CTY_KHAC}','ACTIVE'); -- ky ở hai công ty: báo cáo Sổ quỹ ngày khi đó hỏi từng sổ
    INSERT INTO app_private.vai VALUES ('${NGUOI.chu}','${CTY}','CHU'), ('${NGUOI.quanTri}',NULL,'QUAN_TRI'), ('${NGUOI.chuNoiKhac}','${CTY_KHAC}','CHU');
    INSERT INTO cashbook_possession_bindings(organization_id, cashbook_id, membership_id, possession_kind) VALUES
      ('${CTY}','${A}','${NGUOI.giu}','CUSTODIAN'), ('${CTY}','${A}','${NGUOI.biet}','KNOWER'), ('${CTY}','${A}','${NGUOI.ky}','KNOWER'), ('${CTY}','${B}','${NGUOI.biet}','CUSTODIAN');
    INSERT INTO income_expense_postings(id, organization_id, event_kind, posted_on) VALUES ('${ma(1)}','${CTY}','POSTING','2026-09-10'), ('${ma(2)}','${CTY}','POSTING','2026-09-10');
    INSERT INTO income_expense_posting_lines VALUES ('${ma(1)}','${CTY}','${A}',${DAU_KY[A]}), ('${ma(2)}','${CTY}','${B}',${DAU_KY[B]});
    INSERT INTO app_private.cashbook_closure_requests(id, organization_id, cashbook_id, status, closed_through, counted_balance, system_balance, proposed_by, confirmer_user_id) VALUES
      ('${ma(3)}','${CTY}','${A}','PENDING','${CHOT}',1490,1500,'${NGUOI.giu}','${NGUOI.ky}'), ('${ma(4)}','${CTY}','${B}','PENDING','${CHOT}',70,70,'${NGUOI.biet}','${NGUOI.roi}'),
      ('${ma(5)}','${CTY}','${A}','CONFIRMED','${CHOT_CU}',1400,1400,'${NGUOI.giu}','${NGUOI.ky}');
    INSERT INTO app_private.cashbook_closures(id, organization_id, cashbook_id, closed_through, counted_balance, system_balance, basis, proposed_by, confirmed_by) VALUES
      (1,'${CTY}','${A}','${CHOT_CU}',1400,1400,'COUNT','${NGUOI.giu}','${NGUOI.ky}'), (2,'${CTY}','${B}','${CHOT_CU}',60,60,'COUNT','${NGUOI.biet}','${NGUOI.roi}');`);
  for (const h of [...NEN, ...DOI.slice(0, -1)]) await db.exec(thanHamSong(h, { truoc: TEP }).sql);
  // Hai vỏ của Hermes gọi, rồi tới cashbook_daily_v1; quyền gọi như production.
  await db.exec(['public.cashbook_opening_balance', 'public.cashflow_by_day', 'public.cashbook_daily_v1'].map((h) => thanHamSong(h, { truoc: TEP }).sql).join('\n'));
  await db.exec(`REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public, app_private FROM PUBLIC;
    GRANT USAGE ON SCHEMA public, auth TO authenticated; -- production cũng không cho authenticated vào app_private
    GRANT EXECUTE ON FUNCTION public.org_today_v1(uuid), public.is_super_admin(), public.my_org_ids(), public.finance_my_scope_v1(uuid, text), public.cashbook_opening_balance(date, uuid, uuid),
      public.cashflow_by_day(date, date, uuid, uuid), app_private.my_possessed_cashbook_ids_v1(), app_private.my_custodian_cashbook_ids_v1(), app_private.my_company_owner_org_ids_v1(),
      ${DOI.filter((h) => h.startsWith('public.')).join(', ')} TO authenticated;
    ALTER TABLE public.accounts ENABLE ROW LEVEL SECURITY; GRANT SELECT ON public.accounts TO authenticated;
    CREATE POLICY xem ON public.accounts FOR SELECT TO authenticated USING (public.is_super_admin() OR user_id = auth.uid()
      OR id IN (SELECT app_private.my_possessed_cashbook_ids_v1()) OR organization_id IN (SELECT app_private.my_company_owner_org_ids_v1()));`);
}, 90_000);
afterAll(async () => { await db?.close(); });

/** Một ca = một giao dịch: (tuỳ) thay thân hàm hay dữ liệu, đổi sang người gọi, hỏi, ROLLBACK. Bị chặn thì trả mã lỗi. */
async function hoi(nguoi, sql, thamSo = [], truoc = null) {
  await db.exec('BEGIN');
  try {
    if (truoc) await db.exec(truoc);
    await db.query("SELECT set_config('request.jwt.claim.sub', $1, true)", [NGUOI[nguoi] ?? '']);
    await db.exec('SET LOCAL ROLE authenticated');
    try { return (await db.query(sql, thamSo)).rows; } catch (e) { return e.code; }
  } finally { await db.exec('ROLLBACK'); }
}
const mot = (r) => (Array.isArray(r) ? r[0].r : r), so = (r) => (Array.isArray(r) ? (r[0].r === null ? null : Number(r[0].r)) : r);
const chotSo = async (nguoi, truoc, soQuy = null) => {
  const r = mot(await hoi(nguoi, `SELECT ${LIST}($1) r`, [soQuy], truoc));
  const ten = (id) => (id === A ? 'A' : 'B');
  return `${r.pending.map((x) => ten(x.cashbook_id)).sort().join('')}|${r.closures.map((x) => ten(x.cashbook_id)).sort().join('')}`;
};
const soDu = async (nguoi, soQuy, ngay, truoc) => so(await hoi(nguoi, `SELECT ${SO_DU}($1, $2) r`, [soQuy, ngay], truoc));
const thang = async (nguoi, truoc) => Object.fromEntries((await hoi(nguoi, `SELECT cashbook_id, balance_at_month_end::int r, needs_closing FROM ${THANG}($1, '2026-10-01')`, [CTY], truoc))
  .map((x) => [x.cashbook_id === A ? 'A' : 'B', [x.r, x.needs_closing]]));
const moiHam = async (nguoi, soQuy, truoc) => [
  so(await hoi(nguoi, "SELECT public.cashbook_opening_balance_v2('2099-01-01', NULL, $1) r", [soQuy], truoc)),
  so(await hoi(nguoi, "SELECT public.cashbook_period_totals_v2(NULL, NULL, NULL, $1)->>'income' r", [soQuy], truoc)),
  so(await hoi(nguoi, "SELECT coalesce(sum(income), 0) r FROM public.cashflow_by_day_v2('2026-01-01', '2026-12-31', NULL, $1)", [soQuy], truoc)),
  so(await hoi(nguoi, "SELECT closing r FROM public.cashbook_daily_v1($1, '2026-11-01', '2026-11-01', $2)", [CTY, soQuy], truoc)),
];

test('TRƯỚC bản vá: người chỉ biết sổ đọc được số đếm và số dư', async () => {
  expect(await chotSo('biet')).toBe('AB|AB');
  expect(await soDu('biet', A, null)).toBe(DU[A]);
  expect((await thang('biet')).A).toEqual([DU[A], true]);
  expect(await moiHam('biet', A)).toEqual([DAU_KY[A], DAU_KY[A], DAU_KY[A], DAU_KY[A]]);
});

test('bản vá chạy hai lượt; quyền gọi không đổi, hàm tập sổ mới chỉ người đăng nhập gọi được', async () => {
  await db.exec(BAN_VA);
  await db.exec(BAN_VA);
  const { rows } = await db.query(`SELECT p.oid::regproc::text ham, has_function_privilege('anon', p.oid, 'EXECUTE') a, has_function_privilege('service_role', p.oid, 'EXECUTE') s,
      has_function_privilege('authenticated', p.oid, 'EXECUTE') u FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname || '.' || p.proname = ANY ($1)`, [[...DOI, 'public.so_xem_duoc_so_du_v1']]);
  // app_private.cashbook_balance_as_of_v1 trùng tên với bản public nhưng khác schema nên không lẫn vào đây.
  expect(rows).toHaveLength(9);
  for (const r of rows) expect(r, r.ham).toMatchObject({ a: false, s: false, u: !r.ham.includes('assert_cashbook_readable_v1') });
});

const BI_CHAN = '42501', DUOC = 'duoc';
/** Kỳ vọng sau bản vá, gom lại để đột biến dùng chung. Trả về danh sách chỗ sai (rỗng là đúng hết). */
async function choSai(truoc = null) {
  const sai = [], so2 = (ten, co, dung) => { if (JSON.stringify(co) !== JSON.stringify(dung)) sai.push(`${ten}: ${JSON.stringify(co)}`); };
  // Tập sổ xem được số dư. Quản trị cũng chỉ trong công ty mình đang ở.
  for (const [nguoi, dung] of Object.entries({ giu: 'A', biet: 'B', ky: '', dungTen: '', chu: 'AB', quanTri: 'AB', thuong: '', roi: '', chuNoiKhac: 'C' })) {
    const co = (await hoi(nguoi, 'SELECT cashbook_id r FROM public.so_xem_duoc_so_du_v1()', [], truoc)).map((x) => x.r.slice(-1).toUpperCase()).sort().join('');
    so2(`tập sổ, ${nguoi}`, co, dung);
  }
  // Đề nghị và biên bản: [chờ ký | đã ký].
  for (const [nguoi, dung] of Object.entries({ giu: 'A|A', biet: 'B|B', ky: 'A|A', dungTen: '|', chu: 'AB|AB', quanTri: 'AB|AB', thuong: '|', roi: '|', chuNoiKhac: '|' })) {
    so2(`chốt sổ, ${nguoi}`, await chotSo(nguoi, truoc), dung);
  }
  so2('chốt sổ, biet hỏi riêng sổ A', await chotSo('biet', truoc, A), '|');
  // Số dư sổ A: [đúng ngày chốt của đề nghị đang chờ, hôm nay, ngày của biên bản đã ký].
  for (const [nguoi, dung] of Object.entries({ giu: [DUOC, DUOC, DUOC], biet: [BI_CHAN, BI_CHAN, BI_CHAN], ky: [DUOC, BI_CHAN, BI_CHAN], dungTen: [BI_CHAN, BI_CHAN, BI_CHAN],
    chu: [DUOC, DUOC, DUOC], quanTri: [DUOC, DUOC, DUOC], thuong: [BI_CHAN, BI_CHAN, BI_CHAN], chuNoiKhac: [BI_CHAN, BI_CHAN, BI_CHAN] })) {
    const co = [];
    for (const ngay of [CHOT, null, CHOT_CU]) { const r = await soDu(nguoi, A, ngay, truoc); co.push(r === DU[A] ? DUOC : r); }
    so2(`số dư sổ A, ${nguoi}`, co, dung);
  }
  // Đề nghị đã huỷ thì người ký hết đọc được.
  so2('số dư sổ A, ky, đề nghị đã huỷ', await soDu('ky', A, CHOT, `${truoc ?? ''};UPDATE app_private.cashbook_closure_requests SET status = 'CANCELLED';`), BI_CHAN);
  // Tháng nào chưa chốt: người biết sổ còn dòng, không còn số.
  const DAY = [DU[A], true], GIAU = [null, true], SO_B = [DU[B], true];
  for (const [nguoi, dung] of Object.entries({ giu: { A: DAY }, biet: { A: GIAU, B: SO_B }, ky: { A: GIAU }, dungTen: { A: GIAU }, chu: { A: DAY, B: SO_B }, quanTri: { A: DAY, B: SO_B }, thuong: {} })) {
    so2(`chốt theo tháng, ${nguoi}`, await thang(nguoi, truoc), dung);
  }
  // Số dư đầu kỳ, tổng cả đời, theo ngày, và báo cáo Sổ quỹ ngày của Hermes. Không chỉ sổ nào thì chỉ cộng sổ xem được.
  const bon = (x) => [x, x, x, x], tong = DAU_KY[A] + DAU_KY[B];
  for (const [nguoi, soQuy, dung] of [['giu', A, DAU_KY[A]], ['biet', A, BI_CHAN], ['ky', A, BI_CHAN], ['dungTen', A, BI_CHAN], ['chu', A, DAU_KY[A]], ['quanTri', A, DAU_KY[A]], ['thuong', A, BI_CHAN],
    ['giu', null, DAU_KY[A]], ['biet', null, DAU_KY[B]], ['ky', null, 0], ['chu', null, tong], ['quanTri', null, tong]]) {
    so2(`phát sinh, ${nguoi}, ${soQuy ? 'sổ A' : 'mọi sổ'}`, await moiHam(nguoi, soQuy, truoc), bon(dung));
  }
  return sai;
}

test('SAU bản vá: người giữ sổ, chủ công ty, quản trị thấy số; người biết sổ và người đứng tên sổ thì không; hai bên chốt sổ vẫn ký được', async () => {
  expect(await choSai()).toEqual([]);
});

test('hộp ký nhận: số người ký đọc lại đúng bằng số người giữ sổ thấy', async () => {
  expect(await soDu('ky', A, CHOT)).toBe(DU[A]);
  expect(await soDu('ky', B, CHOT)).toBe(BI_CHAN);
});

test('chưa đăng nhập bị chặn 42501', async () => {
  expect(await hoi('khong-ai', `SELECT ${LIST}(null) r`)).toBe(BI_CHAN);
  expect(await hoi('khong-ai', `SELECT ${SO_DU}($1) r`, [A])).toBe(BI_CHAN);
});

test('đột biến: bỏ hay nới từng vế thì phép kiểm phải đỏ', async () => {
  const than = (h) => thanHamSong(h).sql.replace(/^CREATE FUNCTION/, 'CREATE OR REPLACE FUNCTION');
  const doi = (h, cu, moi) => { const goc = than(h), ra = goc.replaceAll(cu, moi); expect(ra, `${h}: ${cu}`).not.toBe(goc); return ra; };
  const MOI = 'public.so_xem_duoc_so_du_v1()', CU = 'app_private.ie_visible_cashbook_ids_v1()', TAP = 'public.so_xem_duoc_so_du_v1';
  const cac = {
    ...Object.fromEntries(DOI.filter((h) => h !== 'public.cashbook_daily_v1').map((h) => [`${h} quay lại tập gồm người biết sổ`, doi(h, MOI, CU)])),
    'Sổ quỹ ngày không bỏ trước sổ chỉ biết': doi('public.cashbook_daily_v1', /\s+AND a\.id IN \(SELECT s\.cashbook_id FROM public\.so_xem_duoc_so_du_v1\(\) s\)/g, ''),
    'tập sổ: bỏ chủ công ty': doi(TAP, 'OR a.organization_id IN (SELECT app_private.my_company_owner_org_ids_v1())', ''),
    'tập sổ: bỏ quản trị': doi(TAP, 'public.is_super_admin()', 'false'),
    'tập sổ: thêm người đứng tên sổ': doi(TAP, 'public.is_super_admin()', 'public.is_super_admin() OR a.user_id = auth.uid()'),
    'tập sổ: bỏ ranh giới công ty': doi(TAP, 'AND a.organization_id = ANY (public.my_org_ids())', ''),
    'chốt sổ: bỏ người ký': doi(LIST, 'v_actor IN (r.proposed_by, r.confirmer_user_id)', 'v_actor = r.proposed_by'),
    'chốt sổ: ai cũng là một bên': doi(LIST, 'v_actor IN (c.proposed_by, c.confirmed_by)', 'true'),
    'số dư: bỏ ngoại lệ người ký': doi(SO_DU, 'auth.uid() IN (r.proposed_by, r.confirmer_user_id)', 'false'),
    'số dư: người ký đọc được mọi ngày': doi(SO_DU, /\s+AND r\.closed_through = COALESCE\(p_as_of, public\.org_today_v1\(NULL\)\)/g, ''),
    'số dư: đề nghị đã huỷ vẫn mở': doi(SO_DU, " AND r.status = 'PENDING'", ''),
    'chốt theo tháng: hiện số cho mọi người': doi(THANG, /CASE WHEN e\.id IN \(SELECT x\.cashbook_id FROM public\.so_xem_duoc_so_du_v1\(\) x\) THEN e\.bal END/g, 'e.bal'),
  };
  const lot = [];
  for (const [ten, sql] of Object.entries(cac)) if ((await choSai(sql)).length === 0) lot.push(ten);
  expect(lot).toEqual([]);
}, 120_000);
