// Chạy thật phần lương của migration 20261225071345 trên PGlite: số «đã trả» theo phiếu lương đã chi, và ai ghi được Thưởng/Trừ.
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const doc = (ten: string) => readFileSync(`supabase/migrations/${ten}.sql`, 'utf8').replace(/\r/g, '');
const doan = (sql: string, dau: string, cuoi: string) => {
  const a = sql.indexOf(dau);
  const b = sql.indexOf(cuoi, a);
  if (a < 0 || b < 0) throw new Error(`Không thấy đoạn «${dau}»`);
  return sql.slice(a, b + cuoi.length);
};
const moi = doc('20261225071345_thu_chi_chu_va_luong_dot_2');
const kyLuong = doan(doc('20261224204938_mot_duong_thu_chi'), 'CREATE OR REPLACE FUNCTION app_private.thu_chi_ky_luong_v1', '$function$;');
const congDaTra = doan(moi, 'CREATE OR REPLACE FUNCTION app_private.accrue_salary_paid_on_approve()', '$function$;');
const luatGhi = doan(moi, 'ALTER POLICY sa_owner_all', '-- ---').replace(/-- ---$/, '');

const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const [CTY, CTY_KHAC, NHAN_VIEN, DUNG_TEN, CHU, CHU_KHAC] = [1, 2, 11, 12, 13, 14].map(id);
const [T10, T11] = [101, 102].map(id);
const PHIEU = id(201);

const db = new PGlite();
beforeAll(async () => {
  await db.exec(`
    CREATE SCHEMA app_private; CREATE SCHEMA auth; CREATE ROLE authenticated;
    GRANT USAGE ON SCHEMA public, app_private, auth TO authenticated;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('t.uid', true), '')::uuid $$;
    CREATE FUNCTION public.is_super_admin() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
    CREATE FUNCTION app_private.my_company_owner_org_ids_v1() RETURNS SETOF uuid LANGUAGE sql STABLE AS
      $$ SELECT o FROM (VALUES ('${CHU}'::uuid, '${CTY}'::uuid), ('${CHU_KHAC}', '${CTY_KHAC}')) x(u, o) WHERE u = auth.uid() $$;
    CREATE FUNCTION public.salary_is_admin_v1(p_org uuid) RETURNS boolean LANGUAGE sql STABLE AS
      $$ SELECT p_org IN (SELECT app_private.my_company_owner_org_ids_v1()) $$;
    CREATE TABLE app_private.canonical_write_operations (organization_id uuid, operation text, subject_id uuid, subject_scope text);
    CREATE TABLE public.income_expenses (id uuid PRIMARY KEY, organization_id uuid, salary_staff_id uuid, salary_role text, voucher_date date,
      approval_status text, posting_status text, deleted_at timestamptz, total_amount numeric, note text);
    CREATE TABLE public.income_expense_items (income_expense_id uuid, description text, amount numeric);
    CREATE TABLE public.salary_monthly (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid, user_id uuid, staff_id uuid, period_month date,
      status text DEFAULT 'DRAFT', gross_total numeric DEFAULT 0, take_home numeric DEFAULT 0, paid numeric NOT NULL DEFAULT 0, payout_voucher_id uuid);
    CREATE TABLE public.salary_adjustments (id uuid DEFAULT gen_random_uuid(), organization_id uuid, user_id uuid, salary_monthly_id uuid, amount numeric);
    CREATE TABLE public.manager_salary_config (organization_id uuid, user_id uuid, staff_id uuid);
    GRANT ALL ON public.salary_monthly, public.salary_adjustments, public.manager_salary_config TO authenticated;
    ALTER TABLE public.salary_monthly ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.salary_adjustments ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.manager_salary_config ENABLE ROW LEVEL SECURITY;
    CREATE POLICY sa_owner_all ON public.salary_adjustments TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
    CREATE POLICY sm_owner_all ON public.salary_monthly TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
    CREATE POLICY msc_owner_all ON public.manager_salary_config TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
    ${kyLuong}
    ${congDaTra}
    CREATE TRIGGER a70_salary_paid_accrual AFTER UPDATE ON public.income_expenses FOR EACH ROW EXECUTE FUNCTION app_private.accrue_salary_paid_on_approve();
    ${luatGhi} ${luatGhi}
  `);
}, 60_000);
afterAll(() => db.close());
beforeEach(async () => {
  await db.exec(`
    TRUNCATE public.income_expenses, public.income_expense_items, public.salary_monthly, public.salary_adjustments, public.manager_salary_config,
      app_private.canonical_write_operations;
    INSERT INTO public.salary_monthly (id, organization_id, user_id, staff_id, period_month, paid) VALUES
      ('${T10}', '${CTY}', '${DUNG_TEN}', '${NHAN_VIEN}', '2026-10-01', 700), ('${T11}', '${CTY}', '${DUNG_TEN}', '${NHAN_VIEN}', '2026-11-01', 0);`);
});

const lap = async (phieu: string, ky: string, thucNhan: number, tienPhong = 0) => {
  await db.query(`INSERT INTO public.income_expenses VALUES ($1, $2, $3, NULL, '2026-12-05', 'UNAPPROVED', 'UNPOSTED', NULL, $4, NULL)`,
    [phieu, CTY, NHAN_VIEN, thucNhan + tienPhong]);
  await db.query(`INSERT INTO public.income_expense_items VALUES ($1, 'Tiền thực nhận', $2), ($1, 'Tiền phòng (khấu trừ)', $3)`, [phieu, thucNhan, tienPhong]);
  await db.query(`INSERT INTO app_private.canonical_write_operations VALUES ($1, 'salary.payout.v1', $2, $3)`, [CTY, phieu, `${NHAN_VIEN}|${ky}`]);
};
const sua = (phieu: string, set: string) => db.exec(`UPDATE public.income_expenses SET ${set} WHERE id = '${phieu}'`);
const CHI = `approval_status = 'APPROVED', posting_status = 'POSTED'`;
const daTra = async () => (await db.query<{ paid: string }>(`SELECT paid::text FROM public.salary_monthly ORDER BY period_month`)).rows.map((r) => Number(r.paid));

describe('«đã trả» = tổng phiếu lương đã chi của đúng người, đúng kỳ', () => {
  it('chưa chi thì chưa tính; mỗi phiếu đã chi cộng phần thực nhận, không gồm tiền phòng', async () => {
    await lap(PHIEU, '2026-11-01', 500, 90);
    await lap(id(202), '2026-11-01', 300);
    expect(await daTra()).toEqual([700, 0]);
    await sua(PHIEU, CHI);
    expect(await daTra()).toEqual([700, 500]);
    await sua(id(202), CHI);
    expect(await daTra()).toEqual([700, 800]);
  });
  it.each([
    ['hoàn tác về Chưa chi', `approval_status = 'UNAPPROVED', posting_status = 'UNPOSTED'`],
    ['hoàn tác kiểu cũ (vẫn đã duyệt)', `posting_status = 'REVERSED'`],
    ['huỷ', `approval_status = 'CANCELLED', posting_status = 'REVERSED'`],
    ['xoá', `deleted_at = now()`],
    ['gắn thành phiếu ứng', `salary_role = 'ADVANCE'`],
  ])('%s thì trừ ra đúng một lần, làm lại thì cộng lại', async (_ten, set) => {
    await lap(PHIEU, '2026-11-01', 500);
    await sua(PHIEU, CHI);
    await sua(PHIEU, set);
    expect(await daTra()).toEqual([700, 0]);
    await sua(PHIEU, `note = 'x'`);
    expect(await daTra()).toEqual([700, 0]);
    await sua(PHIEU, `${CHI}, deleted_at = NULL, salary_role = NULL`);
    expect(await daTra()).toEqual([700, 500]);
  });
  it('duyệt mà tiền chưa ra sổ, phiếu ứng, sửa ghi chú phiếu đã chi: không đổi số', async () => {
    await lap(PHIEU, '2026-11-01', 500);
    await sua(PHIEU, `approval_status = 'APPROVED'`);
    expect(await daTra()).toEqual([700, 0]);
    await lap(id(202), '2026-11-01', 300);
    await sua(id(202), `salary_role = 'ADVANCE'`);
    await sua(id(202), CHI);
    expect(await daTra()).toEqual([700, 0]);
    await sua(PHIEU, CHI);
    await sua(PHIEU, `note = 'x'`);
    expect(await daTra()).toEqual([700, 500]);
  });
});

describe('quyền ghi lương', () => {
  const la = async (uid: string, sql: string) => {
    await db.exec(`SELECT set_config('t.uid', '${uid}', false); SET ROLE authenticated;`);
    try { return (await db.query(sql)).affectedRows; } finally { await db.exec('RESET ROLE'); }
  };
  const thuong = (uid: string, dungTen: string) => la(uid, `INSERT INTO public.salary_adjustments (organization_id, user_id, salary_monthly_id, amount) VALUES ('${CTY}', '${dungTen}', '${T11}', 1)`);
  const dongLuong = (uid: string, status: string, paid = 0) => la(uid, `INSERT INTO public.salary_monthly (organization_id, user_id, staff_id, period_month, status, paid) VALUES ('${CTY}', '${DUNG_TEN}', '${NHAN_VIEN}', '2026-12-01', '${status}', ${paid})`);

  it('Chủ công ty thêm được Thưởng/Trừ ở bảng lương do người khác đứng tên', async () => {
    expect(await thuong(CHU, DUNG_TEN)).toBe(1);
    expect(await la(CHU, `UPDATE public.salary_adjustments SET amount = 2`)).toBe(1);
    expect(await la(CHU, `DELETE FROM public.salary_adjustments`)).toBe(1);
    expect(await dongLuong(CHU, 'DRAFT')).toBe(1);
  });
  it('không tạo được dòng đã chốt hay đã trả sẵn', async () => {
    await expect(dongLuong(CHU, 'LOCKED')).rejects.toThrow(/row-level security/);
    await expect(dongLuong(CHU, 'DRAFT', 5)).rejects.toThrow(/row-level security/);
  });
  it('nhân viên và chủ công ty khác bị chặn, kể cả khi ghi tên chính mình', async () => {
    await expect(thuong(NHAN_VIEN, NHAN_VIEN)).rejects.toThrow(/row-level security/);
    await expect(thuong(CHU_KHAC, CHU_KHAC)).rejects.toThrow(/row-level security/);
    await expect(la(NHAN_VIEN, `INSERT INTO public.salary_monthly (organization_id, user_id, staff_id, period_month, status) VALUES ('${CTY}', '${NHAN_VIEN}', '${NHAN_VIEN}', '2026-12-01', 'LOCKED')`)).rejects.toThrow(/row-level security/);
    await expect(la(NHAN_VIEN, `INSERT INTO public.manager_salary_config VALUES ('${CTY}', '${NHAN_VIEN}', '${NHAN_VIEN}')`)).rejects.toThrow(/row-level security/);
  });
});
