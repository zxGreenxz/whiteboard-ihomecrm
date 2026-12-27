// Ngày lễ dò theo công ty (20261225122618): thông báo thưởng, chuỗi ngày làm, kho khiên và lịch ngày làm phải ra một số dù quản trị hay Chủ công ty
// thêm ngày lễ. Bảng kê công việc kiểm ở luong-chu-cong-ty-sql. Một PGlite cho cả tệp, thân hàm lấy từ repo; mỗi lần đo là một giao dịch ROLLBACK.
// Mọi id, tên, số đều là GIẢ. Tháng 10/2026 là kỳ đã qua nên kết quả không phụ thuộc ngày chạy.
import { readFileSync, readdirSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { thanHamSong } from '../lib/than-ham-song.mjs';

const THU_MUC = new URL('../../supabase/migrations/', import.meta.url);
const TEP = readdirSync(THU_MUC).find((f) => f.endsWith('_ngay_le_theo_cong_ty.sql'));
const VA = readFileSync(new URL(TEP, THU_MUC), 'utf8').replaceAll('\r', '');
const DOI = ['public.award_job_bonus', 'public.v5_recompute_streak', 'public.v5_shield_bank', 'public.get_salary_progress_v5'];

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [A, B] = [id(1), id(2)];
const [QUAN_TRI, CHU_A, CHU_B, AN, XUAN] = [11, 12, 13, 21, 22].map(id);
const VIEC = id(501);
const LUAT = JSON.stringify({ weekendRepair: 7000, afterHourMark: '18:00', weekendDays: [0], attendance_v5: {}, coverage_v5: {},
  streak_v5: { shields_free: 1, milestones: [4, 'n_top'], deltas: [100, 200], budget: 300 }, system_v5: { config_version: 1, shield_bank_from: '2026-09-01' } });

let db;
beforeAll(async () => {
  db = new PGlite();
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE SCHEMA auth; CREATE SCHEMA app_private;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT 'authenticated'::text $$;
    CREATE FUNCTION app_private.authorized_scope_v3(p_key text, p_org uuid) RETURNS TABLE(org_wide boolean) LANGUAGE sql STABLE AS $$ SELECT false WHERE false $$;
    CREATE FUNCTION public.v5_month_money(p_user uuid, p_month date) RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT '{}'::jsonb $$;
    CREATE TABLE super_admins(user_id uuid, created_at timestamptz DEFAULT now());
    CREATE TABLE organization_memberships(id uuid DEFAULT gen_random_uuid(), organization_id uuid, user_id uuid, status text DEFAULT 'ACTIVE');
    CREATE TABLE profiles(id uuid PRIMARY KEY, organization_id uuid);
    CREATE TABLE salary_bonus_rules(id uuid DEFAULT gen_random_uuid(), user_id uuid, organization_id uuid, rules jsonb, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
    CREATE TABLE salary_holidays(user_id uuid, organization_id uuid, holiday_date date, UNIQUE (user_id, holiday_date));
    CREATE TABLE salary_shield_seed(user_id uuid PRIMARY KEY, perfect_seed int);
    CREATE TABLE salary_attendance_day(user_id uuid, work_date date, status text, tick_source text);
    CREATE TABLE salary_streak_state(user_id uuid, period_month date, current_streak int, best_streak int, milestones_banked jsonb, breaks_no_leave int, shields_free_left int, shields_reserve int,
      shields_reserve_used int, sim_cap2 jsonb, shields_perfect int, sunday_points numeric, last_active_date date, reset_from_date date, updated_at timestamptz, organization_id uuid, UNIQUE (user_id, period_month));
    CREATE TABLE buildings(id uuid PRIMARY KEY, code text, name text); CREATE TABLE rooms(id uuid PRIMARY KEY, name text);
    CREATE TABLE job_types(id uuid PRIMARY KEY, name text, bonus_amount numeric, is_repair boolean, is_contract boolean, counts_for_salary boolean);
    CREATE TABLE jobs(id uuid PRIMARY KEY, organization_id uuid, assignee_id uuid, job_type_id uuid, building_id uuid, room_id uuid, title text, status text, completion_time timestamptz, completion_attachments jsonb, attachments jsonb);
    CREATE TABLE notifications(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, type text, channel text, status text, subject text, content text, job_id uuid, metadata jsonb);`);
  for (const ham of ['public.vn_local_date', 'public.vn_local_dow', 'public.vn_local_time', 'public.job_photo_ok', 'public.fmt_bonus_k', 'app_private.single_org_of_user_v1',
    'app_private.v5_salary_org_of_user_v1', 'app_private.trusted_server_caller_v1', 'app_private.v5_salary_config_for_org_v1', 'public.get_salary_v5_config', 'app_private.v5_can_view_salary_v1',
    'app_private.vn_workdays_for_org_v1', 'app_private.v5_n_chuan_for_org_v1', 'public.v5_n_chuan', 'public.public_v5_effective_milestones']) await db.exec(thanHamSong(ham).sql);
  for (const ham of DOI) await db.exec(thanHamSong(ham, { truoc: TEP }).sql);
  // An (công ty A) đi làm mọi ngày thường của tháng 9 và 10, trừ 16/09, 07/10 và 14/10. Xuân (công ty B) y như vậy.
  await db.exec(`INSERT INTO super_admins VALUES('${QUAN_TRI}');
    INSERT INTO organization_memberships(organization_id,user_id) VALUES('${A}','${QUAN_TRI}'),('${A}','${CHU_A}'),('${B}','${CHU_B}'),('${A}','${AN}'),('${B}','${XUAN}');
    INSERT INTO profiles VALUES('${AN}','${A}'),('${XUAN}','${B}');
    INSERT INTO salary_bonus_rules(user_id,organization_id,rules) VALUES('${QUAN_TRI}','${A}','${LUAT}'),('${CHU_B}','${B}','${LUAT}');
    INSERT INTO salary_attendance_day SELECT u, d::date, 'ticked', 'x' FROM unnest(ARRAY['${AN}','${XUAN}']::uuid[]) u, generate_series('2026-09-01'::date,'2026-10-31','1 day') d
      WHERE extract(dow FROM d) <> 0 AND d::date NOT IN ('2026-09-16','2026-10-07','2026-10-14');
    INSERT INTO job_types VALUES('${id(401)}','Ký hợp đồng',5000,false,true,true);
    INSERT INTO jobs(id,organization_id,assignee_id,job_type_id,title,status,completion_time) VALUES('${VIEC}','${A}','${AN}','${id(401)}','Việc','COMPLETED','2026-10-07 10:00+07'),
      ('${id(502)}','${B}','${XUAN}','${id(401)}','Việc','COMPLETED','2026-10-07 10:00+07');`);
}, 90_000);
afterAll(async () => { await db?.close(); });

const le = (nguoi, cty) => `INSERT INTO salary_holidays VALUES('${nguoi}','${cty}','2026-09-16'),('${nguoi}','${cty}','2026-10-07');`;
/** Mọi con số của một nhân viên sau khi chạy `sua`. */
async function so(nguoi, sua = '') {
  await db.exec('BEGIN');
  try {
    if (sua) await db.exec(sua);
    await db.query("SELECT set_config('request.jwt.claim.sub', $1, true)", [nguoi]);
    const mot = async (q, ts) => (await db.query(q, ts)).rows;
    const [{ k }] = await mot("SELECT v5_shield_bank($1,'2026-10-01') k", [nguoi]);
    const [{ c }] = await mot("SELECT v5_recompute_streak($1,'2026-10-01') c", [nguoi]);
    const [{ l }] = await mot("SELECT get_salary_progress_v5('2026-10-01')->'days' l");
    const thuong = await mot('SELECT bonus_kind, amount::int a, label, time_context t FROM award_job_bonus($1) ORDER BY 1', [nguoi === AN ? VIEC : id(502)]);
    return { khien: k.perfect, dutChuoi: c.breaks_no_leave, chuoiDaiNhat: c.best, khienConLai: c.shields_free_left, ngayPhaiLam: l.filter((d) => d.is_workday).length, thuong: thuong.map((t) => `${t.label} ${t.a} ${t.t}`) };
  } finally { await db.exec('ROLLBACK'); }
}
const KHONG_LE = { khien: 0, dutChuoi: 2, chuoiDaiNhat: 15, khienConLai: 0, ngayPhaiLam: 27, thuong: [] };
const CO_LE = { khien: 1, dutChuoi: 1, chuoiDaiNhat: 25, khienConLai: 0, ngayPhaiLam: 26, thuong: ['Phụ cấp ngày Lễ 7000 HOLIDAY', 'Ký hợp đồng 5000 HOLIDAY'] };

describe('trước khi đổi', () => {
  it('ngày lễ Chủ thêm không có tác dụng; ngày lễ quản trị thêm cho công ty A lại tính cho cả công ty B', async () => {
    expect(await so(AN)).toEqual(KHONG_LE);
    expect(await so(AN, le(CHU_A, A))).toEqual(KHONG_LE);
    expect(await so(AN, le(QUAN_TRI, A))).toEqual(CO_LE);
    expect(await so(XUAN, le(QUAN_TRI, A))).toEqual(CO_LE);
  });
});

describe('sau khi đổi', () => {
  beforeAll(async () => { await db.exec(VA); await db.exec(VA); }); // hai lượt: chạy lại được

  it('quản trị thêm, Chủ thêm hay cả hai cùng thêm đều ra một số', async () => {
    expect(await so(AN)).toEqual(KHONG_LE);
    for (const them of [le(QUAN_TRI, A), le(CHU_A, A), le(QUAN_TRI, A) + le(CHU_A, A)]) expect(await so(AN, them)).toEqual(CO_LE);
  });

  it('ngày lễ của công ty khác không ảnh hưởng', async () => {
    expect(await so(AN, le(CHU_B, B))).toEqual(KHONG_LE);
    expect(await so(XUAN, le(QUAN_TRI, A) + le(CHU_A, A))).toEqual(KHONG_LE);
    expect(await so(XUAN, le(CHU_B, B))).toEqual(CO_LE);
  });

  it('người đã nghỉ (không còn là thành viên) vẫn giữ ngày lễ của công ty ghi trên hồ sơ khi tính lại tháng cũ', async () => {
    const nghi = `UPDATE organization_memberships SET status = 'REVOKED' WHERE user_id = '${AN}';`;
    const con = ({ khien, dutChuoi, chuoiDaiNhat, ngayPhaiLam }) => ({ khien, dutChuoi, chuoiDaiNhat, ngayPhaiLam });
    expect(con(await so(AN, nghi + le(CHU_A, A)))).toEqual(con(CO_LE));
    expect(con(await so(AN, nghi + le(CHU_B, B)))).toEqual(con(KHONG_LE));
  });

  it('thân lạ thì migration dừng, không đè', async () => {
    for (const ham of DOI) {
      const moi = thanHamSong(ham).sql, la = moi.replace(/\bBEGIN\n/, 'BEGIN\n  -- bản khác\n');
      expect(la, ham).not.toBe(moi);
      await db.exec(la);
      await expect(db.exec(VA), ham).rejects.toMatchObject({ code: '55000' });
      await db.exec('ROLLBACK');
      await db.exec(moi);
    }
  });
});
