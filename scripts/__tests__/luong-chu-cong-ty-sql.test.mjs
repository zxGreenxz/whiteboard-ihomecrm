// Bảng kê công việc tính lương theo người xem (20261225115743): Chủ công ty thấy đủ như quản trị nhưng chỉ công ty mình, nhân viên chỉ thấy của
// mình, quản trị như trước. Một PGlite cho cả tệp; mỗi lần xem là một giao dịch SET ROLE authenticated rồi ROLLBACK. Thân hàm lấy từ repo, không
// có bản chép tay: vai Chủ công ty do ie_actor_is_company_owner_v1 thật quyết. Mọi id, tên, số tiền đều là GIẢ.
import { readFileSync, readdirSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { thanHamSong } from '../lib/than-ham-song.mjs';

const THU_MUC = new URL('../../supabase/migrations/', import.meta.url);
const TEP = readdirSync(THU_MUC).find((f) => f.endsWith('_luong_chu_cong_ty_thay_du_doi.sql'));
const VA = readFileSync(new URL(TEP, THU_MUC), 'utf8').replaceAll('\r', '');
const RANH_GIOI = /CREATE POLICY manager_salary_config_org_boundary ON public\.manager_salary_config[\s\S]*?;\n/.exec(readFileSync(new URL('20260808010000_gd3_rao_bang_an_toan.sql', THU_MUC), 'utf8').replaceAll('\r', ''))[0];

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [A, B] = [id(1), id(2)];
const [QUAN_TRI, CHU_A, CHU_B, CHU_A_CU, AN, BINH, XUAN, LE_TAN] = [11, 12, 13, 14, 21, 22, 23, 24].map(id);
const KY = '2026-10-01';

let db;
beforeAll(async () => {
  db = new PGlite();
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE SCHEMA auth; CREATE SCHEMA app_private;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    CREATE TABLE super_admins(user_id uuid, created_at timestamptz DEFAULT now());
    CREATE TABLE organization_memberships(id uuid PRIMARY KEY, organization_id uuid, user_id uuid, status text DEFAULT 'ACTIVE', valid_from timestamptz, valid_to timestamptz);
    CREATE TABLE organization_roles(id uuid PRIMARY KEY, organization_id uuid, name text, system_key text, status text);
    CREATE TABLE role_bindings(membership_id uuid, organization_id uuid, role_id uuid, valid_from timestamptz, valid_to timestamptz);
    CREATE TABLE profiles(id uuid PRIMARY KEY, full_name text, organization_id uuid);
    CREATE TABLE manager_salary_config(id uuid DEFAULT gen_random_uuid(), user_id uuid, staff_id uuid, organization_id uuid, is_active boolean DEFAULT true);
    CREATE TABLE salary_bonus_rules(user_id uuid, organization_id uuid, rules jsonb);
    CREATE TABLE salary_holidays(user_id uuid, organization_id uuid, holiday_date date);
    CREATE TABLE buildings(id uuid PRIMARY KEY, code text, name text);
    CREATE TABLE rooms(id uuid PRIMARY KEY, name text);
    CREATE TABLE job_types(id uuid PRIMARY KEY, name text, bonus_amount numeric, is_repair boolean, is_contract boolean, counts_for_salary boolean);
    CREATE TABLE jobs(id uuid PRIMARY KEY, organization_id uuid, assignee_id uuid, job_type_id uuid, building_id uuid, room_id uuid, title text, status text DEFAULT 'COMPLETED',
      completion_time timestamptz, completion_attachments jsonb, attachments jsonb, exclude_from_salary boolean);
    CREATE TABLE income_expenses(id uuid PRIMARY KEY, organization_id uuid, type text DEFAULT 'INCOME', salary_role text DEFAULT 'CASH_COLLECTION', salary_staff_id uuid,
      voucher_date date, total_amount numeric, room_id uuid, building_id uuid, deleted_at timestamptz);
    CREATE FUNCTION my_org_ids() RETURNS uuid[] LANGUAGE sql STABLE SECURITY DEFINER AS $$ SELECT coalesce(array_agg(organization_id), '{}') FROM organization_memberships WHERE user_id = auth.uid() AND status = 'ACTIVE' $$;`);
  for (const ham of ['public.is_super_admin', 'public.is_admin', 'public.vn_local_date', 'public.vn_local_dow', 'public.vn_local_time', 'public.job_photo_ok',
    'app_private.ie_actor_is_company_owner_v1', 'app_private.my_company_owner_org_ids_v1']) await db.exec(thanHamSong(ham).sql);
  await db.exec(thanHamSong('public.salary_work_ledger', { truoc: TEP }).sql);
  // RLS của hồ sơ và cấu hình lương: các policy đang chạy mà phần tên nhân viên phụ thuộc.
  await db.exec(`REVOKE ALL ON FUNCTION public.salary_work_ledger(date, uuid) FROM PUBLIC, anon;
    GRANT EXECUTE ON FUNCTION public.salary_work_ledger(date, uuid) TO authenticated, service_role;
    GRANT USAGE ON SCHEMA public, auth, app_private TO authenticated;
    GRANT SELECT ON profiles, manager_salary_config TO authenticated;
    ALTER TABLE profiles ENABLE ROW LEVEL SECURITY; ALTER TABLE manager_salary_config ENABLE ROW LEVEL SECURITY;
    CREATE POLICY "Users can view own profile" ON profiles FOR SELECT USING (auth.uid() = id);
    CREATE POLICY profiles_super_admin_all ON profiles TO authenticated USING ((SELECT is_super_admin()));
    CREATE POLICY profiles_org_boundary ON profiles AS RESTRICTIVE TO authenticated
      USING (organization_id IS NULL OR (SELECT is_super_admin()) OR organization_id IN (SELECT unnest(my_org_ids())));
    CREATE POLICY msc_self_select ON manager_salary_config FOR SELECT TO authenticated USING (staff_id = auth.uid());
    CREATE POLICY manager_salary_config_company_owner_select ON manager_salary_config FOR SELECT TO authenticated
      USING (organization_id IN (SELECT app_private.my_company_owner_org_ids_v1()));
    ${RANH_GIOI}`);

  const nguoi = [[QUAN_TRI, 'Quản trị', A], [CHU_A, 'Chủ A', A], [CHU_B, 'Chủ B', B], [CHU_A_CU, 'Chủ A cũ', A], [AN, 'An', A], [BINH, 'Bình', A], [XUAN, 'Xuân', B], [LE_TAN, 'Lễ tân A', A]];
  for (const [i, [u, ten, cty]] of nguoi.entries()) {
    await db.query('INSERT INTO profiles VALUES($1,$2,$3)', [u, ten, cty]);
    await db.query('INSERT INTO organization_memberships(id,organization_id,user_id) VALUES($1,$2,$3)', [id(100 + i), cty, u]);
  }
  // Bình làm thêm ở công ty B: việc bên B không phải của Chủ A.
  await db.exec(`INSERT INTO super_admins VALUES('${QUAN_TRI}');
    INSERT INTO organization_memberships(id,organization_id,user_id) VALUES('${id(120)}','${B}','${BINH}');
    INSERT INTO organization_roles VALUES('${id(201)}','${A}','Chủ công ty','TENANT_OWNER','ACTIVE'),('${id(202)}','${B}','Chủ công ty','TENANT_OWNER','ACTIVE'),('${id(203)}','${A}','Quản lý toà',NULL,'ACTIVE');
    INSERT INTO role_bindings VALUES('${id(101)}','${A}','${id(201)}'),('${id(102)}','${B}','${id(202)}'),('${id(104)}','${A}','${id(203)}');
    INSERT INTO role_bindings VALUES('${id(103)}','${A}','${id(201)}',NULL,now() - interval '1 day');
    INSERT INTO manager_salary_config(user_id,staff_id,organization_id,is_active) VALUES
      ('${QUAN_TRI}','${AN}','${A}',true),('${QUAN_TRI}','${BINH}','${A}',true),('${QUAN_TRI}','${LE_TAN}','${A}',false),('${CHU_B}','${XUAN}','${B}',true);
    INSERT INTO salary_bonus_rules VALUES('${QUAN_TRI}','${A}','{"weekendRepair":7000,"afterHourMark":"18:00","weekendDays":[0]}');
    INSERT INTO salary_holidays VALUES('${QUAN_TRI}','${A}','2026-10-07');
    INSERT INTO buildings VALUES('${id(301)}','NHA1','Nhà 1'); INSERT INTO rooms VALUES('${id(302)}','P1');
    INSERT INTO job_types VALUES('${id(401)}','Sửa chữa',3000,true,false,true),('${id(402)}','Ký hợp đồng',5000,false,true,true);`);
  const SUA = id(401), KY_HD = id(402);
  let so = 500;
  const viec = (cty, nv, loai, luc, loaiTru = false) => db.query('INSERT INTO jobs(id,organization_id,assignee_id,job_type_id,building_id,room_id,title,completion_time,attachments,exclude_from_salary) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
    [id(++so), cty, nv, loai, id(301), id(302), `Việc ${so}`, `${luc}+07`, '["x"]', loaiTru]);
  await viec(A, AN, SUA, '2026-10-05 09:00');         // ngày thường
  await viec(A, AN, SUA, '2026-10-04 09:00');         // Chủ nhật: thêm phụ cấp
  await viec(A, AN, KY_HD, '2026-10-06 19:00');       // ký hợp đồng ngoài giờ
  await viec(A, AN, KY_HD, '2026-10-06 10:00');       // ký hợp đồng trong giờ: 0đ
  await viec(A, BINH, SUA, '2026-10-07 09:00');       // ngày lễ: thêm phụ cấp
  await viec(A, BINH, SUA, '2026-10-08 09:00', true); // bị loại khỏi lương: 0đ
  await viec(B, BINH, SUA, '2026-10-11 09:00');       // Bình làm ở công ty B, Chủ nhật
  await viec(B, XUAN, SUA, '2026-10-05 09:00');
  await viec(A, LE_TAN, SUA, '2026-10-05 09:00');     // cấu hình lương đã tắt
  await viec(A, CHU_A, SUA, '2026-10-05 09:00');      // chủ không hưởng lương
  await viec(A, AN, SUA, '2026-09-30 09:00');         // kỳ khác
  for (const [cty, nv] of [[A, AN], [A, BINH], [B, XUAN]]) await db.query('INSERT INTO income_expenses(id,organization_id,salary_staff_id,voucher_date,total_amount) VALUES($1,$2,$3,$4,1000)', [id(++so), cty, nv, '2026-10-09']);
}, 90_000);
afterAll(async () => { await db?.close(); });

/** Xem như một người đã đăng nhập (null: vai máy chủ, không có người dùng). `sua` chạy trước trong cùng giao dịch. */
async function xem(nguoi, hoi, thamSo = [], sua = null) {
  await db.exec('BEGIN');
  try {
    if (sua) await db.exec(sua);
    await db.query("SELECT set_config('request.jwt.claim.sub', $1, true)", [nguoi ?? '']);
    await db.exec(`SET LOCAL ROLE ${nguoi ? 'authenticated' : 'service_role'}`);
    return (await db.query(hoi, thamSo)).rows;
  } finally { await db.exec('ROLLBACK'); }
}
const bangKe = async (nguoi, nv = null, sua = null) => (await xem(nguoi, 'SELECT to_jsonb(l) d FROM public.salary_work_ledger($1::date, $2::uuid) l', [KY, nv], sua))
  .map((r) => r.d).sort((x, y) => JSON.stringify(x) < JSON.stringify(y) ? -1 : 1);
/** { người: 'số việc / tiền thưởng / số khoản thu tiền mặt' } */
const tom = (dong) => Object.fromEntries([...new Set(dong.map((d) => d.staff_id))].sort().map((nv) => {
  const cua = dong.filter((d) => d.staff_id === nv), dem = (loai) => cua.filter((d) => d.item_type === loai).length;
  return [nv, `${dem('JOB')} việc, ${dem('DAY_BONUS')} CN/lễ, ${dem('CASH')} thu tiền mặt, thưởng ${cua.reduce((t, d) => t + Number(d.bonus_amount ?? 0), 0)}`];
}));
const ten = async (nguoi, sua) => (await xem(nguoi, 'SELECT full_name t FROM public.profiles ORDER BY 1', [], sua)).map((r) => r.t).sort();

const AN_DU = '4 việc, 1 CN/lễ, 1 thu tiền mặt, thưởng 18000';
const BINH_A = '2 việc, 1 CN/lễ, 1 thu tiền mặt, thưởng 10000';
const BINH_CA_HAI = '3 việc, 2 CN/lễ, 1 thu tiền mặt, thưởng 20000';
const XUAN_DU = '1 việc, 0 CN/lễ, 1 thu tiền mặt, thưởng 3000';
let truocVa;

describe('trước khi vá', () => {
  it('Chủ công ty chỉ thấy việc của chính mình, còn hồ sơ nhân viên thì không đọc được', async () => {
    truocVa = {};
    for (const [n, nguoi] of Object.entries({ quanTri: QUAN_TRI, an: AN, binh: BINH, mayChu: null })) for (const nv of [null, AN, XUAN]) truocVa[`${n} ${nv}`] = await bangKe(nguoi, nv);
    expect(tom(await bangKe(CHU_A))).toEqual({ [CHU_A]: '1 việc, 0 CN/lễ, 0 thu tiền mặt, thưởng 3000' });
    expect(await ten(CHU_A)).toEqual(['Chủ A']);
    expect(tom(truocVa['quanTri null'])).toEqual({ [AN]: AN_DU, [BINH]: BINH_CA_HAI, [XUAN]: '0 việc, 0 CN/lễ, 1 thu tiền mặt, thưởng 0' });
  });
});

describe('sau khi vá', () => {
  beforeAll(async () => { await db.exec(VA); await db.exec(VA); }); // hai lượt: chạy lại được

  it('Chủ công ty thấy cả đội, từng dòng giống hệt quản trị, trừ việc thuộc công ty khác', async () => {
    const chu = await bangKe(CHU_A);
    expect(tom(chu)).toEqual({ [AN]: AN_DU, [BINH]: BINH_A });
    const viecB = new Set((await db.query('SELECT id FROM jobs WHERE organization_id=$1 UNION SELECT id FROM income_expenses WHERE organization_id=$1', [B])).rows.map((r) => r.id));
    const quanTri = (await bangKe(QUAN_TRI)).filter((d) => !viecB.has(d.source_id) && !(d.staff_id === BINH && d.occurred_date === '2026-10-11'));
    expect(chu).toEqual(quanTri);
    expect(await bangKe(CHU_A, AN)).toEqual(chu.filter((d) => d.staff_id === AN));
  });

  it('Chủ công ty không thấy gì của công ty khác, kể cả khi hỏi đích danh', async () => {
    expect(await bangKe(CHU_A, XUAN)).toEqual([]);
    expect(await bangKe(CHU_B, AN)).toEqual([]);
    expect(tom(await bangKe(CHU_B))).toEqual({ [XUAN]: XUAN_DU });
    expect(tom(await bangKe(CHU_B, BINH))).toEqual({ [BINH]: '1 việc, 1 CN/lễ, 0 thu tiền mặt, thưởng 10000' });
  });

  it('nhân viên thường và chủ đã hết hạn vai chỉ thấy của mình, dù hỏi người khác', async () => {
    for (const nv of [null, AN, XUAN]) {
      expect(await bangKe(AN, nv)).toEqual(truocVa[`an ${nv}`]);
      expect(await bangKe(BINH, nv)).toEqual(truocVa[`binh ${nv}`]);
      expect(await bangKe(CHU_A_CU, nv)).toEqual([]);
    }
    expect(tom(await bangKe(AN))).toEqual({ [AN]: AN_DU });
  });

  it('quản trị và vai máy chủ nhận đúng những dòng như trước', async () => {
    for (const nv of [null, AN, XUAN]) {
      expect(await bangKe(QUAN_TRI, nv)).toEqual(truocVa[`quanTri ${nv}`]);
      expect(await bangKe(null, nv)).toEqual(truocVa[`mayChu ${nv}`]);
    }
  });

  it('chủ công ty A cũng hưởng lương ở công ty B: thấy đội của A và việc của chính mình ở B, không thấy người khác của B', async () => {
    const them = `INSERT INTO organization_memberships(id,organization_id,user_id) VALUES('${id(130)}','${B}','${CHU_A}');
      INSERT INTO manager_salary_config(user_id,staff_id,organization_id) VALUES('${CHU_B}','${CHU_A}','${B}');
      INSERT INTO jobs(id,organization_id,assignee_id,job_type_id,completion_time) VALUES('${id(990)}','${B}','${CHU_A}','${id(401)}','2026-10-12 09:00+07');`;
    expect(tom(await bangKe(CHU_A, null, them))).toEqual({ [CHU_A]: '2 việc, 0 CN/lễ, 0 thu tiền mặt, thưởng 6000', [AN]: AN_DU, [BINH]: BINH_A });
  });

  it('chủ đọc được tên người hưởng lương ở công ty mình, không hơn', async () => {
    expect(await ten(CHU_A)).toEqual(['An', 'Bình', 'Chủ A', 'Lễ tân A'].sort());
    expect(await ten(CHU_B)).toEqual(['Chủ B', 'Xuân'].sort());
    expect(await ten(AN)).toEqual(['An']);
    expect(await ten(CHU_A_CU)).toEqual(['Chủ A cũ']);
    // Tự thêm cấu hình lương cho người ngoài công ty không mở được hồ sơ và bảng kê của họ.
    const them = `INSERT INTO manager_salary_config(user_id,staff_id,organization_id) VALUES('${CHU_A}','${XUAN}','${A}');`;
    expect(await ten(CHU_A, them)).not.toContain('Xuân');
    expect(tom(await bangKe(CHU_A, null, them))).toEqual({ [AN]: AN_DU, [BINH]: BINH_A });
  });

  it('ngày lễ ai trong công ty thêm cũng ra một số, hai người cùng thêm không tính hai lần, công ty khác thêm thì không ảnh hưởng', async () => {
    const le = (nguoi, cty, ngay = '2026-10-06') => `INSERT INTO salary_holidays VALUES('${nguoi}','${cty}','${ngay}');`;
    const quanTriThem = await bangKe(QUAN_TRI, AN, le(QUAN_TRI, A));
    // 06/10 thành ngày lễ: hợp đồng ký trong giờ có thưởng, thêm một phụ cấp Lễ.
    expect(tom(quanTriThem)).toEqual({ [AN]: '4 việc, 2 CN/lễ, 1 thu tiền mặt, thưởng 30000' });
    for (const them of [le(CHU_A, A), le(QUAN_TRI, A) + le(CHU_A, A)]) for (const nguoi of [QUAN_TRI, CHU_A, AN]) expect(await bangKe(nguoi, AN, them)).toEqual(quanTriThem);
    for (const them of [le(CHU_B, B), le(QUAN_TRI, B)]) expect(tom(await bangKe(QUAN_TRI, AN, them))).toEqual({ [AN]: AN_DU });
  });

  it('một ngày làm ở hai công ty mà chỉ một công ty nghỉ lễ thì vẫn một phụ cấp', async () => {
    const them = `INSERT INTO salary_holidays VALUES('${CHU_A}','${A}','2026-10-11');
      INSERT INTO jobs(id,organization_id,assignee_id,job_type_id,completion_time) VALUES('${id(991)}','${A}','${BINH}','${id(401)}','2026-10-11 08:00+07');`;
    const dong = (await bangKe(QUAN_TRI, BINH, them)).filter((d) => d.item_type === 'DAY_BONUS' && d.occurred_date === '2026-10-11');
    expect(dong.map((d) => d.day_label)).toEqual(['Lễ']);
    const tach = thanHamSong('public.salary_work_ledger').sql.replace('GROUP BY 1, 2', 'GROUP BY 1, 2, j.organization_id');
    expect((await bangKe(QUAN_TRI, BINH, them + tach)).filter((d) => d.item_type === 'DAY_BONUS' && d.occurred_date === '2026-10-11')).toHaveLength(2);
  });

  it('thân lạ thì migration dừng, không đè', async () => {
    const la = thanHamSong('public.salary_work_ledger').sql.replace("'Không tính thưởng'", "'Bản khác'");
    await db.exec(la);
    await expect(db.exec(VA)).rejects.toMatchObject({ code: '55000' });
    await db.exec('ROLLBACK');
    await db.exec(thanHamSong('public.salary_work_ledger').sql);
    await db.exec(VA);
  });

  it('đột biến: bỏ từng vế lọc thì phép kiểm phải đỏ', async () => {
    const goc = thanHamSong('public.salary_work_ledger').sql;
    const giong = async (sua) => JSON.stringify([tom(await bangKe(CHU_A, null, sua)), await bangKe(CHU_A, XUAN, sua), tom(await bangKe(CHU_B, null, sua)), await bangKe(AN, BINH, sua), tom(await bangKe(CHU_B, BINH, sua))]);
    const dung = await giong(goc);
    const locViec = 'AND (v_orgs IS NULL OR j.organization_id = ANY (v_orgs) OR j.assignee_id = auth.uid())';
    const lan = (chuoi, thu, moi) => { const p = goc.split(chuoi); expect(p.length).toBeGreaterThan(thu); return p.slice(0, thu).join(chuoi) + moi + p.slice(thu).join(chuoi); };
    const dotBien = {
      'việc không lọc công ty': lan(locViec, 1, ''),
      'phụ cấp CN/lễ không lọc công ty': lan(locViec, 2, ''),
      'thu tiền mặt không lọc công ty': lan('AND (v_orgs IS NULL OR ie.organization_id = ANY (v_orgs) OR ie.salary_staff_id = auth.uid())', 1, ''),
      'việc: đội lấy theo người đứng tên': lan('ELSE c.organization_id = ANY (v_orgs) OR c.staff_id = auth.uid() END', 1, 'ELSE c.user_id = v_owner END'),
      'nhân viên không bị ép về mình': goc.replace('v_staff := auth.uid();', 'NULL;'),
      'ai cũng là chủ': goc.replace('ARRAY(SELECT app_private.my_company_owner_org_ids_v1())', 'public.my_org_ids()'),
    };
    for (const [nhan, sua] of Object.entries(dotBien)) {
      expect(sua, nhan).not.toBe(goc);
      expect(await giong(sua), nhan).not.toBe(dung);
    }
  });
});
