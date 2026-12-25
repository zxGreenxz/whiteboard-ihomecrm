// Quyền ghi tám bảng quyết định tiền lương và lợi nhuận (20261225121037): chỉ quản trị hệ thống và Chủ công ty của đúng công ty. Trước bản này
// nhân viên tự chèn được dòng mang tên mình mà có hiệu lực cho cả công ty. Một PGlite cho cả tệp; mỗi lần thử là một giao dịch SET ROLE
// authenticated rồi ROLLBACK. Thân hàm và luật cũ lấy từ repo, không chép tay. Mọi id, tên, số đều là GIẢ.
import { readFileSync, readdirSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { thanHamSong } from '../lib/than-ham-song.mjs';

const THU_MUC = new URL('../../supabase/migrations/', import.meta.url);
const doc = (f) => readFileSync(new URL(f, THU_MUC), 'utf8').replaceAll('\r', '');
const VA = doc(readdirSync(THU_MUC).find((f) => f.endsWith('_siet_quyen_ghi_bang_luong.sql')));
const LUAT_CU = doc('20260710140000_rls_initplan_wrap_remaining.sql');

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [A, B] = [id(1), id(2)];
const [QUAN_TRI, CHU_A, CHU_B, CHU_A_CU, AN] = [11, 12, 13, 14, 21].map(id);
const LUAT = {
  salary_bonus_rules: 'sbr_owner_all', salary_holidays: 'sh_owner_all', salary_work_ledger_snapshot: 'sws_owner_all', shareholders: 'shareholders_owner_all',
  building_shareholders: 'bldg_sh_owner_all', profit_managers: 'profit_managers_owner_all', profit_manager_salaries: 'pms_owner_all',
  profit_manager_salary_buildings: 'pmsb_owner_all',
};
const BANG = Object.keys(LUAT);
const NGUOI = { QUAN_TRI, CHU_A, CHU_B, CHU_A_CU, AN };
const luatLuong = (ngan) => JSON.stringify({ attendance_v5: { budget: ngan }, streak_v5: {}, coverage_v5: {}, system_v5: { config_version: 1 } });

let db, docTruoc;
beforeAll(async () => {
  db = new PGlite();
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE SCHEMA auth; CREATE SCHEMA app_private;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    CREATE TABLE super_admins(user_id uuid, created_at timestamptz DEFAULT now());
    CREATE TABLE organization_memberships(id uuid PRIMARY KEY, organization_id uuid, user_id uuid, status text DEFAULT 'ACTIVE', valid_from timestamptz, valid_to timestamptz);
    CREATE TABLE organization_roles(id uuid PRIMARY KEY, organization_id uuid, name text, system_key text, status text);
    CREATE TABLE role_bindings(membership_id uuid, organization_id uuid, role_id uuid, valid_from timestamptz, valid_to timestamptz);
    CREATE FUNCTION my_org_ids() RETURNS uuid[] LANGUAGE sql STABLE SECURITY DEFINER AS $$ SELECT coalesce(array_agg(organization_id), '{}') FROM organization_memberships WHERE user_id = auth.uid() AND status = 'ACTIVE' $$;`);
  for (const bang of BANG) {
    await db.exec(`CREATE TABLE ${bang}(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, organization_id uuid NOT NULL, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now(),
        rules jsonb DEFAULT '{}', staff_id uuid, auth_user_id uuid, deleted_at timestamptz);
      ALTER TABLE ${bang} ENABLE ROW LEVEL SECURITY;
      GRANT SELECT, INSERT, UPDATE, DELETE ON ${bang} TO authenticated;
      CREATE POLICY ${LUAT[bang]} ON ${bang} TO authenticated USING (false);
      CREATE POLICY ${bang}_company_owner_select ON ${bang} FOR SELECT TO authenticated USING (false);
      CREATE POLICY ${bang}_org_boundary ON ${bang} AS RESTRICTIVE TO authenticated
        USING ((SELECT false) OR organization_id IN (SELECT unnest(my_org_ids()))) WITH CHECK (organization_id IN (SELECT unnest(my_org_ids())));`);
  }
  for (const ham of ['public.is_super_admin', 'public.is_admin', 'public.vn_local_date', 'app_private.ie_actor_is_company_owner_v1', 'app_private.my_company_owner_org_ids_v1',
    'app_private.v5_salary_config_for_org_v1']) await db.exec(thanHamSong(ham).sql);
  await db.exec('GRANT USAGE ON SCHEMA public, auth, app_private TO authenticated;');
  for (const bang of BANG) {
    const cu = new RegExp(`ALTER POLICY ${LUAT[bang]} ON public\\.${bang} [^;]*;`).exec(LUAT_CU);
    await db.exec(`${cu[0]}
      ALTER POLICY ${bang}_company_owner_select ON ${bang} USING (organization_id IN (SELECT app_private.my_company_owner_org_ids_v1()));
      ALTER POLICY ${bang}_org_boundary ON ${bang} USING ((SELECT is_super_admin()) OR organization_id IN (SELECT unnest(my_org_ids())))
        WITH CHECK ((SELECT is_super_admin()) OR organization_id IN (SELECT unnest(my_org_ids())));`);
  }
  await db.exec(`CREATE POLICY sws_self_select ON salary_work_ledger_snapshot FOR SELECT TO authenticated USING (staff_id = auth.uid());
    CREATE POLICY shareholders_self_select ON shareholders FOR SELECT TO authenticated USING (auth_user_id = auth.uid() AND deleted_at IS NULL);
    CREATE POLICY profit_managers_self_select ON profit_managers FOR SELECT TO authenticated USING (auth_user_id = auth.uid() AND deleted_at IS NULL);
    INSERT INTO super_admins VALUES('${QUAN_TRI}');
    INSERT INTO organization_memberships(id,organization_id,user_id) VALUES('${id(101)}','${A}','${QUAN_TRI}'),('${id(102)}','${A}','${CHU_A}'),('${id(103)}','${B}','${CHU_B}'),('${id(104)}','${A}','${CHU_A_CU}'),('${id(105)}','${A}','${AN}');
    INSERT INTO organization_roles VALUES('${id(201)}','${A}','Chủ công ty','TENANT_OWNER','ACTIVE'),('${id(202)}','${B}','Chủ công ty','TENANT_OWNER','ACTIVE'),('${id(203)}','${A}','Quản lý toà',NULL,'ACTIVE');
    INSERT INTO role_bindings VALUES('${id(102)}','${A}','${id(201)}'),('${id(103)}','${B}','${id(202)}'),('${id(105)}','${A}','${id(203)}');
    INSERT INTO role_bindings VALUES('${id(104)}','${A}','${id(201)}',NULL,now() - interval '1 day');`);
  // Mỗi công ty một dòng do người đứng tên ghi: công ty A là quản trị (như thật), công ty B là Chủ B. Dòng của A mang tên An.
  for (const bang of BANG) await db.query(`INSERT INTO ${bang}(user_id,organization_id,rules,staff_id,auth_user_id,updated_at) VALUES($1,$2,$3,$4,$4,now() - interval '1 day'),($5,$6,$3,NULL,NULL,now() - interval '1 day')`,
    [QUAN_TRI, A, luatLuong(100), AN, CHU_B, B]);
  docTruoc = await docHet();
}, 90_000);
afterAll(async () => { await db?.close(); });

/** Chạy các lệnh như một người đã đăng nhập, trả kết quả từng lệnh; `sua` chạy trước bằng quyền gốc, `sau` chạy cuối bằng quyền gốc. */
async function lam(nguoi, lenh, { sua = null, sau = null } = {}) {
  await db.exec('BEGIN');
  try {
    if (sua) await db.exec(sua);
    await db.query("SELECT set_config('request.jwt.claim.sub', $1, true)", [nguoi]);
    await db.exec('SET LOCAL ROLE authenticated; SAVEPOINT thu');
    let kq;
    try { const r = await db.query(lenh); kq = r.rows.length ? r.rows : r.affectedRows; } catch (e) { kq = e.code; await db.exec('ROLLBACK TO thu'); }
    if (!sau) return kq;
    await db.exec('RESET ROLE');
    return [kq, (await db.query(sau)).rows];
  } finally { await db.exec('ROLLBACK'); }
}
async function docHet() {
  const ra = {};
  for (const [ten, u] of Object.entries(NGUOI)) for (const bang of BANG) ra[`${ten} ${bang}`] = await lam(u, `SELECT id, organization_id FROM ${bang} ORDER BY id`);
  return ra;
}
const chen = (bang, nguoi, cty) => `INSERT INTO ${bang}(user_id,organization_id,rules) VALUES('${nguoi}','${cty}','${luatLuong(999)}')`;
const NGAN_SACH = (cty) => `SELECT app_private.v5_salary_config_for_org_v1('${cty}')->'attendance_v5'->>'budget' b`;
/** Kết quả chèn / sửa / xoá của một người ở một công ty, trên cả tám bảng: '1/1/1' là ghi được, '42501/0/0' là bị chặn. */
async function ghi(nguoi, cty, dungTen = nguoi) {
  const ra = {};
  for (const bang of BANG) ra[bang] = [await lam(nguoi, chen(bang, dungTen, cty)), await lam(nguoi, `UPDATE ${bang} SET updated_at = now() WHERE organization_id = '${cty}'`),
    await lam(nguoi, `DELETE FROM ${bang} WHERE organization_id = '${cty}'`)].join('/');
  return ra;
}
const moi = (kq) => Object.fromEntries(BANG.map((b) => [b, kq]));

describe('trước khi vá', () => {
  it('nhân viên tự chèn được bộ luật và luật đó tính lương cho cả công ty', async () => {
    expect(await lam(AN, chen('salary_bonus_rules', AN, A), { sau: NGAN_SACH(A) })).toEqual([1, [{ b: '999' }]]);
    for (const bang of BANG) expect(await lam(AN, chen(bang, AN, A)), bang).toBe(1);
  });
});

describe('sau khi vá', () => {
  beforeAll(async () => { await db.exec(VA); await db.exec(VA); }); // hai lượt: chạy lại được

  it('nhân viên không chèn, sửa, xoá được dòng nào, kể cả dòng mang tên mình; luật lương không đổi', async () => {
    expect(await ghi(AN, A)).toEqual(moi('42501/0/0'));
    expect(await ghi(AN, A, QUAN_TRI)).toEqual(moi('42501/0/0'));
    expect(await lam(AN, chen('salary_bonus_rules', AN, A), { sau: NGAN_SACH(A) })).toEqual(['42501', [{ b: '100' }]]);
    // Dòng An lỡ chèn từ trước khi vá: không sửa tiếp, không xoá được.
    for (const bang of BANG) for (const lenh of [`UPDATE ${bang} SET rules = '{}' WHERE user_id = '${AN}'`, `DELETE FROM ${bang} WHERE user_id = '${AN}'`]) {
      expect(await lam(AN, lenh, { sua: chen(bang, AN, A) }), `${bang}: ${lenh}`).toBe(0);
    }
  });

  it('chủ đã hết hạn vai bị chặn như nhân viên', async () => {
    expect(await ghi(CHU_A_CU, A)).toEqual(moi('42501/0/0'));
  });

  it('quản trị ghi được mọi công ty', async () => {
    expect(await ghi(QUAN_TRI, A)).toEqual(moi('1/1/1'));
    expect(await ghi(QUAN_TRI, B)).toEqual(moi('1/1/1'));
  });

  it('Chủ công ty ghi được công ty mình, cả dòng do quản trị lập; luật mới có hiệu lực', async () => {
    // Bảng kê của kỳ đã chốt: chỉ dòng chính chủ đứng tên. Dòng quản trị đứng tên đổi qua hàm chốt / mở khoá kỳ.
    expect(await ghi(CHU_A, A)).toEqual({ ...moi('1/1/1'), salary_work_ledger_snapshot: '1/0/0' });
    expect(await ghi(CHU_A, A, QUAN_TRI)).toEqual({ ...moi('1/1/1'), salary_work_ledger_snapshot: '42501/0/0' });
    expect(await ghi(CHU_B, B)).toEqual(moi('1/1/1'));
    expect(await lam(CHU_A, `UPDATE salary_bonus_rules SET rules = '${luatLuong(200)}' WHERE organization_id = '${A}'`, { sau: NGAN_SACH(A) })).toEqual([1, [{ b: '200' }]]);
  });

  it('Chủ công ty không ghi được công ty khác, cũng không chuyển dòng sang đó, kể cả khi là thành viên ở đó', async () => {
    expect(await ghi(CHU_A, B)).toEqual(moi('42501/0/0'));
    expect(await ghi(CHU_B, A)).toEqual(moi('42501/0/0'));
    const thanhVienB = `INSERT INTO organization_memberships(id,organization_id,user_id) VALUES('${id(120)}','${B}','${CHU_A}');`;
    for (const bang of BANG) {
      expect(await lam(CHU_A, chen(bang, CHU_A, B), { sua: thanhVienB }), bang).toBe('42501');
      expect(await lam(CHU_A, `UPDATE ${bang} SET organization_id = '${B}' WHERE user_id = '${CHU_A}'`, { sua: thanhVienB + chen(bang, CHU_A, A) }), bang).toBe('42501');
    }
  });

  it('quyền đọc không đổi: từng người, từng bảng', async () => {
    expect(await docHet()).toEqual(docTruoc);
    expect(docTruoc['AN salary_work_ledger_snapshot']).toHaveLength(1);
    expect(docTruoc['CHU_A salary_bonus_rules']).toHaveLength(1);
    expect(docTruoc['AN salary_bonus_rules']).toBe(0);
  });
});

describe('migration tự dừng', () => {
  const chay = async (sua, va = VA) => {
    await db.exec('BEGIN');
    try { await db.exec(sua); await db.exec(va.replace(/^BEGIN;$/m, '').replace(/^COMMIT;$/m, '')); return 'chạy qua'; } catch (e) { return e.message; } finally { await db.exec('ROLLBACK'); }
  };
  it('gặp luật lạ thì không đè', async () => {
    expect(await chay('')).toBe('chạy qua');
    expect(await chay('ALTER POLICY sh_owner_all ON salary_holidays USING (true) WITH CHECK (true)')).toMatch(/sh_owner_all của salary_holidays không phải bản đã rà/);
    expect(await chay('DROP POLICY pms_owner_all ON profit_manager_salaries')).toMatch(/pms_owner_all .* không phải bản đã rà/);
  });
  it('sót một bảng, hoặc còn luật ghi lỏng khác, thì tự kiểm bắt được', async () => {
    for (const bang of BANG) {
      const cu = new RegExp(`ALTER POLICY ${LUAT[bang]} ON public\\.${bang} [^;]*;`).exec(LUAT_CU)[0];
      const sot = VA.replace(new RegExp(`ALTER POLICY ${LUAT[bang]} ON public\\.${bang}\\n[^;]*;`), '');
      expect(sot).not.toBe(VA);
      expect(await chay(cu, sot), bang).toMatch(new RegExp(`Còn luật ghi chưa xét vai Chủ công ty: ${bang}`));
    }
    expect(await chay('CREATE POLICY them ON shareholders FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id)')).toMatch(/Còn luật ghi chưa xét vai Chủ công ty: shareholders\.them/);
  });
});
