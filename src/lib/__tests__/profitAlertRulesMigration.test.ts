import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { thanHamSong } from '../../../scripts/lib/than-ham-song.mjs';

// Chạy nguyên migration và các hàm chủ công ty, quy tắc theo kỳ, tên người sửa từ nguồn.
// Chỉ dựng dữ liệu giả, phạm vi xem nhà và công tắc bật bộ máy chi cho công ty thử.
const db = new PGlite();
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const owner = id(1), staff = id(2), otherOwner = id(3), restrictedOwner = id(4), admin = id(5);
const org = id(11), otherOrg = id(12), house = id(21), second = id(22), foreign = id(23), virtual = id(24), deleted = id(25);
const month = '2026-12-01', prior = '2026-11-01', future = '2027-01-01';
const initial = readFileSync('supabase/migrations/20261230171522_lich_su_canh_bao_loi_nhuan.sql', 'utf8');
const historyFix = readFileSync('supabase/migrations/20261230174748_bo_nhac_thua_ky_chua_chot.sql', 'utf8');
async function installMigrations() {
  await db.exec(initial);
  await db.exec(historyFix);
}
const login = (user: string) => db.exec(`RESET ROLE; SET test.uid='${user}'; SET ROLE authenticated`);
type Rule = {
  buildingId: string; feeCategory: string; dueDay: number | null; applicable: boolean | null; defaultAmount: number | null;
  ruleId: string; basis: string; amount: number | null; canReadLimits: boolean; version: string; locked: boolean;
  historyIncomplete: boolean;
};
type Settings = { org: string; month: string; canManage: boolean; rows: Rule[]; history: Record<string, unknown>[] };
async function read(building: string | null = house, period = month, company = org) {
  const result = await db.query<{ data: Settings }>('SELECT public.profit_alert_settings_v1($1,$2,$3) AS data', [company, period, building]);
  return result.rows[0].data;
}
const rule = (data: Settings, fee: string) => data.rows.find(r => r.feeCategory === fee)!;
async function save({
  company = org, building = house, period = month, fee = 'rac', day = 31, amount = 120000, active = true,
  reason = 'Áp dụng từ kỳ này', expected = '0',
}: Partial<{ company: string; building: string; period: string; fee: string; day: number | null; amount: number | null;
  active: boolean | null; reason: string; expected: string | null }> = {}) {
  const result = await db.query<{ revision: string }>(
    'SELECT public.profit_alert_rule_save_v1($1,$2,$3,$4,$5,$6,$7,$8,$9) AS revision',
    [company, building, period, fee, day, amount, active, reason, expected],
  );
  return result.rows[0].revision;
}
async function revise(operation: 'CLOSE' | 'RECLOSE' | 'UNLOCK' | 'BASELINE' | 'RESET', n: number,
  at = operation === 'BASELINE' ? '2026-12-02 06:00+00' : '2026-12-20 06:00+00') {
  await db.exec('RESET ROLE');
  await db.query('INSERT INTO public.profit_close_revisions(organization_id,building_id,period_month,operation,revision_number,created_at) VALUES($1,$2,$3,$4,$5,$6)',
    [org, house, month, operation, n, at]);
  await login(owner);
}

// Chỉ dịch thời điểm của các dòng vừa được trigger thật ghi trong DB giả.
// Dùng giờ UTC để bắt sai lệch ngay ranh giới cuối tháng ở Việt Nam.
async function legacyChange(change: string, at: string) {
  await db.exec("RESET ROLE; SET test.uid=''");
  const last = await db.query<{ id: number }>('SELECT coalesce(max(id),0) AS id FROM app_private.profit_alert_legacy_changes');
  await db.exec(change);
  const moved = await db.query('UPDATE app_private.profit_alert_legacy_changes SET changed_at=$1 WHERE id>$2 RETURNING actor_id',
    [at, last.rows[0].id]);
  await login(owner);
  return moved.rows;
}

beforeAll(async () => {
  await db.exec(`
    CREATE ROLE authenticated; CREATE ROLE anon; CREATE ROLE service_role;
    CREATE SCHEMA auth; CREATE SCHEMA app_private;
    GRANT USAGE ON SCHEMA auth,app_private TO authenticated,anon;
    CREATE TABLE public.organizations(id uuid PRIMARY KEY, status text);
    INSERT INTO public.organizations VALUES ('${org}','ACTIVE'), ('${otherOrg}','ACTIVE');
    CREATE TABLE auth.users(id uuid PRIMARY KEY, email text);
    INSERT INTO auth.users VALUES ('${owner}','owner@example.test');
    CREATE TABLE public.profiles(id uuid PRIMARY KEY, full_name text, email text);
    INSERT INTO public.profiles VALUES ('${owner}','Chủ A',NULL);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$SELECT nullif(current_setting('test.uid',true),'')::uuid$$;
    CREATE TABLE public.organization_memberships(id uuid,organization_id uuid,user_id uuid,status text,valid_from timestamptz,valid_to timestamptz);
    INSERT INTO public.organization_memberships VALUES
      ('${id(31)}','${org}','${owner}','ACTIVE',NULL,NULL), ('${id(32)}','${org}','${staff}','ACTIVE',NULL,NULL),
      ('${id(33)}','${otherOrg}','${otherOwner}','ACTIVE',NULL,NULL), ('${id(34)}','${org}','${restrictedOwner}','ACTIVE',NULL,NULL);
    CREATE TABLE public.organization_roles(id uuid,organization_id uuid,status text,system_key text,name text);
    INSERT INTO public.organization_roles VALUES ('${id(40)}','${org}','ACTIVE','TENANT_OWNER','Chủ A'),
      ('${id(41)}','${otherOrg}','ACTIVE','TENANT_OWNER','Chủ B');
    CREATE TABLE public.role_bindings(membership_id uuid,role_id uuid,organization_id uuid,valid_from timestamptz,valid_to timestamptz);
    INSERT INTO public.role_bindings VALUES
      ('${id(31)}','${id(40)}','${org}',NULL,NULL), ('${id(33)}','${id(41)}','${otherOrg}',NULL,NULL),
      ('${id(34)}','${id(40)}','${org}',NULL,NULL);
    CREATE TABLE public.buildings(id uuid PRIMARY KEY, organization_id uuid, is_virtual boolean, deleted_at timestamptz,hidden_fixed_expenses text[]);
    INSERT INTO public.buildings VALUES
      ('${house}','${org}',false,NULL,ARRAY['rac']), ('${second}','${org}',false,NULL,NULL),
      ('${foreign}','${otherOrg}',false,NULL,NULL), ('${virtual}','${org}',true,NULL,NULL), ('${deleted}','${org}',false,now(),NULL);
    CREATE FUNCTION public.can_access_building(uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
      SELECT CASE WHEN auth.uid() IN ('${staff}','${restrictedOwner}') THEN $1='${house}'
        WHEN auth.uid()='${otherOwner}' THEN $1='${foreign}' ELSE true END $$;
    CREATE FUNCTION public.is_super_admin() RETURNS boolean LANGUAGE sql STABLE AS $$SELECT auth.uid()='${admin}'$$;

    CREATE TABLE public.profit_close_revisions(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid, building_id uuid,
      period_month date, operation text, revision_number bigint, created_at timestamptz DEFAULT clock_timestamp(),
      UNIQUE (organization_id,building_id,period_month,revision_number));
    CREATE FUNCTION app_private.profit_month_locked_v1(uuid,date) RETURNS boolean LANGUAGE sql STABLE AS $$
      SELECT coalesce((SELECT operation IN ('BASELINE','CLOSE','RECLOSE') FROM public.profit_close_revisions
        WHERE building_id=$1 AND period_month=$2 ORDER BY revision_number DESC LIMIT 1),false) $$;
    CREATE TABLE public.building_fee_accounts(organization_id uuid, building_id uuid, fee_category text, default_amount numeric, deleted_at timestamptz);
    INSERT INTO public.building_fee_accounts VALUES ('${org}','${house}','rac',90000,NULL), ('${org}','${house}','rac',30000,now());
    CREATE TABLE public.income_expense_types(organization_id uuid, type text, fee_category text, spend_mode text, name text, archived_at timestamptz);
    INSERT INTO public.income_expense_types VALUES ('${org}','expense','dien','TRAN','đóng tiền điện',NULL),
      ('${org}','expense','internet','CAM_KET','Internet',NULL), ('${org}','expense','internet','TRAN','Internet cũ',now());
    CREATE TABLE app_private.special_fee_price_versions(id uuid DEFAULT gen_random_uuid(), organization_id uuid, building_id uuid,
      fee_category text, effective_from_month date, amount numeric, status text);
    CREATE TABLE app_private.spend_commitments(id uuid DEFAULT gen_random_uuid(), organization_id uuid, building_id uuid,
      fee_category text, period_month date, amount numeric, status text);
    CREATE TABLE app_private.utility_ceiling_versions(id uuid DEFAULT gen_random_uuid(),organization_id uuid,building_id uuid,
      utility_type text,effective_from_month date,ceiling_amount numeric,max_ratio_to_billed numeric,status text);
    CREATE TABLE app_private.spend_policy_switches(organization_id uuid,building_id uuid,fee_category text,
      period_from date,period_to date,retired_at timestamptz);
    INSERT INTO app_private.spend_policy_switches VALUES ('${org}',NULL,'dien','${prior}',NULL,NULL),
      ('${org}','${house}','internet','${month}',NULL,NULL);
    CREATE FUNCTION app_private.evaluate_feature_route(text,uuid) RETURNS text LANGUAGE sql STABLE AS $$SELECT 'CANONICAL'::text$$;
    ${['public.nrm_vn', 'public.my_org_ids', 'app_private.autofill_org_strict', 'app_private.ie_actor_is_company_owner_v1',
    'app_private.ie_actor_display_name_v1', 'app_private.spend_route_v1', 'app_private.spend_switch_on_v1']
      .map(name => thanHamSong(name).sql).join(';\n')};
  `);
  await installMigrations();
  await installMigrations();
  expect((await db.query('SELECT * FROM app_private.profit_alert_legacy_changes')).rows).toEqual([]);
}, 30000);
beforeEach(async () => {
  await db.exec(`RESET ROLE;
    UPDATE public.buildings SET hidden_fixed_expenses=ARRAY['rac'] WHERE id='${house}';
    TRUNCATE public.building_fee_accounts;
    INSERT INTO public.building_fee_accounts VALUES ('${org}','${house}','rac',90000,NULL), ('${org}','${house}','rac',30000,now());
    UPDATE app_private.profit_alert_legacy_start SET started_at='2026-12-10 00:00:00+00';
    TRUNCATE app_private.profit_alert_rules,public.profit_close_revisions,app_private.profit_alert_snapshots,
      app_private.profit_alert_legacy_changes,
      app_private.special_fee_price_versions,app_private.spend_commitments,app_private.utility_ceiling_versions;
    INSERT INTO app_private.special_fee_price_versions(organization_id,building_id,fee_category,effective_from_month,amount,status)
      VALUES ('${org}','${house}','tien_nha','${month}',110000,'PUBLISHED'),
        ('${org}','${house}','tien_nha','${future}',220000,'PUBLISHED');
    INSERT INTO app_private.spend_commitments(organization_id,building_id,fee_category,period_month,amount,status)
      VALUES ('${org}','${house}','internet','${month}',345678,'PUBLISHED');
    INSERT INTO app_private.utility_ceiling_versions(organization_id,building_id,utility_type,effective_from_month,ceiling_amount,max_ratio_to_billed,status)
      VALUES ('${org}',NULL,'ELECTRIC','${month}',990000,NULL,'PUBLISHED'),
        ('${org}','${house}','ELECTRIC','${prior}',456789,1.3,'PUBLISHED');`);
  await login(owner);
});
afterAll(() => db.close());

describe('Căn cứ rà trước chốt theo nhà và tháng', () => {
  it('tháng chưa chốt trước mốc triển khai vẫn dùng căn cứ cũ, không báo thiếu bản chụp', async () => {
    const data = await read(house, prior);
    expect(rule(data, 'rac')).toMatchObject({ defaultAmount: 90000, notApplicable: true, historyIncomplete: false });
    expect(rule(data, 'invoice').historyIncomplete).toBe(false);
    expect(rule(data, 'meter').historyIncomplete).toBe(false);
    expect(rule(await read(), 'rac').historyIncomplete).toBe(false);
    const first = await save({ period: prior, active: true, amount: null });
    expect(rule(await read(house, prior), 'rac')).toMatchObject({ historyIncomplete: false, defaultAmount: 90000 });
    await save({ period: prior, active: true, amount: 130000, expected: first });
    expect(rule(await read(house, prior), 'rac')).toMatchObject({ historyIncomplete: false, defaultAmount: 130000 });
  });

  it('triển khai ngày 2/1, tháng 12 chưa chốt, đã chốt có bản lưu và mở lại đều không báo thiếu', async () => {
    await db.exec("RESET ROLE; UPDATE app_private.profit_alert_legacy_start SET started_at='2027-01-02 00:00+07'");
    await login(owner);
    await legacyChange(`UPDATE public.building_fee_accounts SET default_amount=180000 WHERE deleted_at IS NULL;
      UPDATE public.buildings SET hidden_fixed_expenses='{}' WHERE id='${house}';`, '2027-01-02 06:00+07');
    const open = await read();
    expect(open.rows).toHaveLength(11);
    expect(open.rows.every(r => !r.locked && r.historyIncomplete === false)).toBe(true);
    expect(rule(open, 'rac')).toMatchObject({ defaultAmount: 90000, notApplicable: true });
    await revise('CLOSE', 1, '2027-01-03 09:00+07');
    const frozen = await read();
    expect(frozen.rows).toHaveLength(11);
    expect(frozen.rows.every(r => r.locked && r.historyIncomplete === false)).toBe(true);
    expect(rule(frozen, 'rac')).toMatchObject({ defaultAmount: 90000, notApplicable: true });
    await db.exec('RESET ROLE');
    expect((await db.query('SELECT revision_id FROM app_private.profit_alert_snapshots')).rows).toHaveLength(1);
    await revise('UNLOCK', 2, '2027-01-04 09:00+07');
    expect((await read()).rows).toEqual(open.rows);
  });

  it('lấy giá và khoản ẩn đúng cuối tháng Việt Nam, giữ mốc triển khai và lịch sử khi áp lại migration', async () => {
    const last = '2026-12-31 16:59:59.999999+00';
    const next = '2026-12-31 17:00:00+00';
    expect(await legacyChange(`UPDATE public.building_fee_accounts SET default_amount=100000 WHERE deleted_at IS NULL;
      UPDATE public.buildings SET hidden_fixed_expenses=NULL WHERE id='${house}';`, last))
      .toEqual([{ actor_id: null }, { actor_id: null }]);
    await legacyChange('UPDATE public.building_fee_accounts SET default_amount=105000 WHERE deleted_at IS NULL;', last);
    await legacyChange(`UPDATE public.building_fee_accounts SET default_amount=120000 WHERE deleted_at IS NULL;
      UPDATE public.buildings SET hidden_fixed_expenses=ARRAY['rac'] WHERE id='${house}';`, next);
    const prev = rule(await read(house, prior), 'rac');
    const current = rule(await read(), 'rac');
    expect(prev).toMatchObject({ defaultAmount: 90000, notApplicable: true, historyIncomplete: false });
    expect(current).toMatchObject({ defaultAmount: 105000, notApplicable: false, historyIncomplete: false });
    expect(rule(await read(house, future), 'rac')).toMatchObject({ defaultAmount: 120000, notApplicable: true, historyIncomplete: false });
    expect(await legacyChange('UPDATE public.building_fee_accounts SET default_amount=default_amount;', next)).toHaveLength(0);
    await db.exec('RESET ROLE');
    await installMigrations();
    expect((await db.query("SELECT count(*)::int AS n FROM app_private.profit_alert_legacy_start WHERE started_at='2026-12-10 00:00+00'")).rows)
      .toEqual([{ n: 1 }]);
    await login(owner);
    expect(rule(await read(), 'rac')).toEqual(current);
  });

  it('không đẩy giá mới ngược về tháng chưa khai, đã gỡ giá, xóa mềm hoặc xóa hẳn', async () => {
    await legacyChange(`INSERT INTO public.building_fee_accounts VALUES ('${org}','${second}','rac',70000,NULL);`, '2026-12-12');
    await legacyChange(`UPDATE public.building_fee_accounts SET deleted_at=now() WHERE building_id='${second}';`, '2027-01-15');
    await legacyChange(`UPDATE public.building_fee_accounts SET deleted_at=NULL WHERE building_id='${second}';`, '2027-02-15');
    await legacyChange(`UPDATE public.building_fee_accounts SET default_amount=NULL WHERE building_id='${second}';`, '2027-03-15');
    await legacyChange(`UPDATE public.building_fee_accounts SET default_amount=99000 WHERE building_id='${second}';`, '2027-04-15');
    await legacyChange(`DELETE FROM public.building_fee_accounts WHERE building_id='${second}';`, '2027-05-15');
    const periods = [prior, month, future, '2027-02-01', '2027-03-01', '2027-04-01', '2027-05-01'];
    const values = [];
    for (const p of periods) values.push(rule(await read(second, p), 'rac').defaultAmount);
    expect(values).toEqual([null, 70000, null, 70000, null, 99000, null]);
  });

  it('nhập nhiều dòng, đổi khóa hoặc công ty không mang giá cũ sang nhà mới', async () => {
    await legacyChange(`INSERT INTO public.building_fee_accounts VALUES
      ('${org}','${second}','internet',89000,NULL), ('${org}','${second}','dien',76000,NULL);`, '2026-12-13');
    await legacyChange(`UPDATE public.building_fee_accounts SET organization_id='${otherOrg}',building_id='${foreign}',
      default_amount=98000,fee_category='nuoc' WHERE building_id='${second}' AND fee_category='internet';`, '2027-01-02');
    expect(rule(await read(second), 'internet').defaultAmount).toBe(89000);
    expect(rule(await read(second, future), 'internet').defaultAmount).toBeNull();
    expect(rule(await read(second, future), 'dien').defaultAmount).toBe(76000);
    await login(otherOwner);
    expect(rule(await read(foreign, month, otherOrg), 'nuoc').defaultAmount).toBeNull();
    expect(rule(await read(foreign, future, otherOrg), 'nuoc').defaultAmount).toBe(98000);
  });

  it('ghi nối tiếp có lý do, người thay đổi và tháng hiệu lực, không dùng giá tháng sau cho tháng trước', async () => {
    const old = await read();
    const priorBeforeSave = await read(house, prior);
    expect(old.rows).toHaveLength(11);
    expect(rule(old, 'rac')).toMatchObject({ defaultAmount: 90000, notApplicable: true, ruleId: '0' });
    const first = await save({ reason: '  Đổi lịch  ' });
    const a = await read();
    expect(rule(a, 'rac')).toMatchObject({ dueDay: 31, defaultAmount: 120000, notApplicable: false, ruleId: first });
    expect(a.history).toMatchObject([{ reason: 'Đổi lịch', by: 'Chủ A', month }]);
    const next = await save({ period: future, expected: first, active: false, amount: 130000 });
    expect(rule(await read(house, future), 'rac')).toMatchObject({ defaultAmount: 130000, ruleId: next, notApplicable: true });
    expect(rule(await read(house, prior), 'rac')).toEqual(rule(priorBeforeSave, 'rac'));
    expect(rule(await read(), 'rac')).toEqual(rule(a, 'rac'));
    expect((await read()).history).toHaveLength(2);
    expect((await read(second)).history).toEqual([]);
  });

  it('hai lệnh cùng phiên bản chỉ lưu được một, tải lại để sửa tiếp', async () => {
    // PGlite xếp hàng trên một kết nối. Cả hai lệnh dùng cùng phiên bản trước khi ghi.
    const writes = await Promise.allSettled([save({ reason: 'A' }), save({ reason: 'B' })]);
    expect(writes.filter(w => w.status === 'fulfilled')).toHaveLength(1);
    expect(writes.find(w => w.status === 'rejected')).toMatchObject({ reason: { code: 'PT409' } });
    const a = await read();
    expect(a.history).toHaveLength(1);
    const current = rule(a, 'rac');
    const replacement = await save({ expected: current.ruleId });
    expect(replacement).not.toBe(current.ruleId);
    expect(rule(await read(), 'rac').version).not.toBe(current.version);
    await expect(save({ expected: current.ruleId })).rejects.toMatchObject({ code: 'PT409' });
    expect((await read()).history).toHaveLength(2);
  });

  it('chỉ chủ hoặc quản trị được lưu, vẫn phải xem được đúng nhà', async () => {
    await login(staff);
    await expect(save()).rejects.toMatchObject({ code: '42501' });
    expect((await read(null)).rows.map(r => r.buildingId)).toEqual(Array(11).fill(house));
    await login(restrictedOwner);
    await expect(save({ building: second })).rejects.toMatchObject({ code: '42501' });
    await expect(read(second)).rejects.toMatchObject({ code: '42501' });
    await login(admin);
    await save({ building: second });
    expect((await read(second)).canManage).toBe(true);
  });

  it('không thể xem hoặc lưu chéo công ty, nhà ảo hoặc đã xoá', async () => {
    for (const building of [foreign, virtual, deleted]) {
      await expect(read(building)).rejects.toMatchObject({ code: '42501' });
      await expect(save({ building })).rejects.toMatchObject({ code: '42501' });
    }
    await login(otherOwner);
    await expect(read(null)).rejects.toMatchObject({ code: '42501' });
    await expect(save()).rejects.toMatchObject({ code: '42501' });
    await expect(save({ company: otherOrg, building: house })).rejects.toMatchObject({ code: '42501' });
    await save({ company: otherOrg, building: foreign });
    expect((await read(foreign, month, otherOrg)).history).toHaveLength(1);
    await login(owner);
    expect((await read()).history).toEqual([]);
  });

  it('căn cứ cùng kỳ, trần đúng nhà ưu tiên hơn trần chung, người xem không đọc hạn mức hay lịch sử', async () => {
    await save();
    const a = await read();
    expect(rule(a, 'internet')).toMatchObject({ basis: 'COMMITMENT', amount: 345678 });
    expect(rule(a, 'dien')).toMatchObject({ basis: 'CEILING', amount: 456789, ceilingRatioPending: true });
    expect(rule(a, 'tien_nha')).toMatchObject({ basis: 'PUBLISHED', amount: 110000 });
    expect(rule(await read(house, future), 'tien_nha')).toMatchObject({ basis: 'PUBLISHED', amount: 220000 });
    expect(rule(await read(house, future), 'internet')).toMatchObject({ basis: 'SUGGESTION', amount: null });
    for (const frozen of [false, true]) {
      if (frozen) await revise('CLOSE', 1);
      await login(staff);
      const b = await read();
      expect(b).toMatchObject({ canManage: false, history: [] });
      for (const key of ['internet', 'dien']) {
        expect(rule(b, key)).toMatchObject({ basis: 'UNVERIFIED', amount: null, ceilingRatioPending: false, canReadLimits: false });
        expect(rule(b, key).version).toBe(rule(a, key).version);
      }
      expect(JSON.stringify(b)).not.toMatch(/sourceId|priceId|:(345678|456789)[,}]|Áp dụng từ kỳ này/);
    }
  });

  it('chốt giữ nguyên căn cứ, mở khoá lấy quy tắc mới, chốt lại tạo bản thứ hai, đặt lại không xoá lịch sử', async () => {
    const first = await save({ period: prior });
    await revise('CLOSE', 1);
    const locked = rule(await read(), 'rac');
    expect(locked).toMatchObject({ locked: true, historyIncomplete: false, ruleId: first });
    await expect(save({ expected: first })).rejects.toMatchObject({ code: '22023' });
    const backdated = await save({ period: prior, expected: first, amount: 199000 });
    expect(rule(await read(), 'rac')).toEqual(locked);
    await revise('UNLOCK', 2);
    expect(rule(await read(), 'rac')).toMatchObject({ locked: false, ruleId: backdated, defaultAmount: 199000 });
    await revise('RECLOSE', 3);
    expect(rule(await read(), 'rac')).toMatchObject({ locked: true, ruleId: backdated });
    await revise('RESET', 4);
    expect(rule(await read(), 'rac').locked).toBe(false);
    await db.exec('RESET ROLE');
    const frozen = await db.query<{ amount: string }>(`SELECT f->>'defaultAmount' AS amount
      FROM app_private.profit_alert_snapshots s JOIN public.profit_close_revisions r ON r.id=s.revision_id
      CROSS JOIN LATERAL jsonb_array_elements(s.rules) f WHERE f->>'feeCategory'='rac' ORDER BY r.revision_number`);
    expect(frozen.rows).toEqual([{ amount: '120000' }, { amount: '199000' }]);
  });

  it('chốt lại trực tiếp giữ đúng căn cứ đã rà dù có điều chỉnh hiệu lực từ tháng trước', async () => {
    const first = await save({ period: prior });
    await revise('CLOSE', 1);
    const reviewed = rule(await read(), 'rac');
    await save({ period: prior, expected: first, amount: 199000 });
    await revise('RECLOSE', 2);
    expect(rule(await read(), 'rac')).toEqual(reviewed);
    await revise('RECLOSE', 3);
    expect(rule(await read(), 'rac')).toEqual(reviewed);
  });

  it('kỳ cũ chưa có căn cứ phải được nhận diện và không cho sửa', async () => {
    await save({ fee: 'internet' });
    await revise('BASELINE', 1);
    const a = await read();
    expect(rule(a, 'rac')).toMatchObject({ locked: true, historyIncomplete: true });
    expect(rule(a, 'invoice').historyIncomplete).toBe(false);
    expect(rule(a, 'meter').historyIncomplete).toBe(false);
    expect(rule(a, 'internet').historyIncomplete).toBe(false);
    await expect(save()).rejects.toMatchObject({ code: '22023' });
  });

  it('lỗi ghi bản chụp không làm mất lần chốt, phải báo thiếu cả quy tắc riêng và hạn hóa đơn sau triển khai', async () => {
    await db.exec("RESET ROLE; UPDATE app_private.profit_alert_legacy_start SET started_at='2027-01-02 00:00+07'");
    await login(owner);
    await save();
    await save({ fee: 'invoice', amount: null, active: null, day: 5 });
    await db.exec('RESET ROLE; ALTER TABLE app_private.profit_alert_snapshots ADD CONSTRAINT test_reject_snapshot CHECK (false) NOT VALID');
    try {
      await revise('CLOSE', 1, '2027-01-03 09:00+07');
      const a = await read();
      expect(a.rows).toHaveLength(11);
      for (const item of a.rows) expect(item).toMatchObject({ locked: true, historyIncomplete: true });
      await expect(save()).rejects.toMatchObject({ code: '22023' });
      await db.exec('RESET ROLE');
      expect((await db.query('SELECT operation FROM public.profit_close_revisions')).rows).toEqual([{ operation: 'CLOSE' }]);
      expect((await db.query('SELECT * FROM app_private.profit_alert_snapshots')).rows).toEqual([]);
    } finally {
      await db.exec('RESET ROLE; ALTER TABLE app_private.profit_alert_snapshots DROP CONSTRAINT test_reject_snapshot');
    }
  });

  it('lịch hoá đơn chỉ nhận ngày. Chặn ngày, tiền, hạng mục hoặc lý do không hợp lệ', async () => {
    await save({ fee: 'invoice', amount: null, active: null, day: 5 });
    expect(rule(await read(), 'invoice')).toMatchObject({ dueDay: 5, applicable: null, defaultAmount: null });
    for (const invalid of [{ period: '2026-12-02' }, { amount: 125.2 }, { reason: ' ' }]) {
      await expect(save(invalid)).rejects.toMatchObject({ code: '22023' });
    }
    for (const invalid of [{ fee: 'meter' }, { fee: 'other' }, { amount: 0 }, { day: 0 }, { day: 32 }]) {
      await expect(save(invalid)).rejects.toMatchObject({ code: '23514' });
    }
    expect((await read()).history).toHaveLength(1);
  });

  it('không đọc bảng nội bộ hay gọi hàm nội bộ, khách chưa đăng nhập không được đọc hay ghi', async () => {
    for (const table of ['profit_alert_rules', 'profit_alert_snapshots', 'profit_alert_legacy_start', 'profit_alert_legacy_changes']) {
      await expect(db.query('SELECT * FROM app_private.' + table)).rejects.toMatchObject({ code: '42501' });
    }
    await expect(db.query("SELECT * FROM app_private.profit_alert_legacy_v1($1,$2,$3,'rac',1,false)", [org, house, month]))
      .rejects.toMatchObject({ code: '42501' });
    await expect(db.query('SELECT app_private.profit_alert_basis_v1($1,$2,$3)', [org, house, month])).rejects.toMatchObject({ code: '42501' });
    await db.exec("RESET ROLE; SET test.uid=''; SET ROLE anon");
    await expect(read()).rejects.toMatchObject({ code: '42501' });
    await expect(save()).rejects.toMatchObject({ code: '42501' });
  });
});
