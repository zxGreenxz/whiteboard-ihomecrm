// DB nhúng PGlite giống production cho các test kế toán CHẠY THẬT (accountingChainBehaviorMigration.test.ts).
//
// Dựng: supabase/baseline (chụp tới 20260806013156) → áp lại quyền tới mốc đó → phát lại MỌI migration sau mốc theo thứ
// tự tên. Thân hàm vì thế luôn là định nghĩa cuối cùng, kể cả bản vá bằng khối DO; không chép tay, không trích từng file.
// Đo 23/12/2026 so với production: trùng thân 2.883 trên 2.886 hàm (ba hàm lệch không dính hoá đơn hay phiếu thu chi); trùng
// cột, ràng buộc, chỉ mục, policy, trigger của 31 bảng tiền và phân quyền; trùng quyền của vai authenticated trên 637 bảng và
// mọi hàm gọi được, trừ một hàm Storage mà không migration nào cấp quyền gọi. Chưa so quyền của anon và service_role, quyền
// theo cột và quyền trên sequence.
//
// Migration có bước kiểm dữ liệu thật (đếm dòng, công ty DEMO, pg_cron…) dừng trên DB rỗng: khi đó chạy lại từng câu, và chỉ
// được bỏ câu có tên trong danh sách đã soát. Thân hàm viết sai cú pháp thì không lộ lúc dựng (Migration Restore Drill bắt),
// chỉ lộ khi có tình huống gọi tới.

import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { uuid_ossp } from '@electric-sql/pglite/contrib/uuid_ossp';
import { chonFileForwardLane, docCutoff } from '../../../../scripts/dien-tap-forward-lane.mjs';
import { splitSqlStatements } from '../../../../scripts/network-center-function-bodies.mjs';

const doc = (path: string) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n');

const tenMigration = readdirSync('supabase/migrations').filter((ten) => /^\d{14}_.+\.sql$/.test(ten)).sort();

/**
 * Câu hỏng trên database rỗng và được bỏ, ghi dạng «loại câu + đoạn đầu lý do». Đã soát từng câu: đếm, tự kiểm, dọn dữ liệu công ty
 * thật, khoá bảng, pg_cron, pg_net; bỏ đi thì schema và quyền không đổi. Câu hỏng ngoài danh sách là dựng hỏng; soát xong mới thêm.
 */
const DA_SOAT = JSON.parse(doc('src/lib/__tests__/fixtures/accounting-chain-skipped-statements.json')) as Record<string, string[]>;

/** Baseline cắt theo từng mục của pg_dump; bỏ phần nền tảng PGlite không có. */
function cauBaseline(): string[] {
  const phan = doc('supabase/baseline/schema.sql').replace(/^\\(un)?restrict .*$/gm, '')
    .split(/^--\n-- Name: [^\n]+; Type: ([^;]+); Schema: [^\n]*\n--\n/gm);
  const cau: string[] = [];
  for (let i = 1; i < phan.length; i += 2) {
    const [loai, sql] = [phan[i], phan[i + 1]];
    if (loai === 'EXTENSION' || loai === 'EVENT TRIGGER' || (loai === 'COMMENT' && sql.includes('ON EXTENSION'))) continue;
    cau.push(sql);
  }
  // pg_dump xếp hai hàm này theo tên, còn cột sinh tự động cần natural_sort_key có trước.
  const viTri = (ten: string) => cau.findIndex((sql) => sql.includes(`CREATE FUNCTION public.${ten}(`));
  const [goc] = cau.splice(viTri('natural_sort_key'), 1);
  cau.splice(viTri('room_sort_key'), 0, goc);
  return cau;
}

/** Trước mốc, production còn thu quyền ngoài file migration (sửa tay) và bằng vòng lặp format(); đây là phần còn lệch, đo 23/12/2026. */
const THU_QUYEN_NGOAI_FILE = `
  REVOKE ALL ON public.demo_reset_log, public.demo_reset_tables, public.cashbook_possession_bindings FROM authenticated;
  REVOKE UPDATE, DELETE ON public.invoice_audit_log FROM authenticated;
  REVOKE INSERT, UPDATE, DELETE ON
    public.approval_decisions, public.approval_request_step_candidates, public.approval_request_steps, public.approval_requests,
    public.approval_rule_sets, public.approval_rule_steps, public.approval_rules, public.approval_step_approvers, public.authorization_audit_events,
    public.authorization_migration_exceptions, public.authorization_scopes, public.income_expense_audit_log, public.member_override_scopes,
    public.member_permission_overrides, public.organization_invitations, public.organization_invoice_settings, public.organization_memberships,
    public.organization_roles, public.organizations, public.permission_definitions, public.role_binding_scopes, public.role_bindings,
    public.role_permissions, public.room_reservation_holds FROM authenticated;
  REVOKE ALL ON FUNCTION public.demo_reset(), public.submit_financial_voucher(uuid,text,text,text) FROM PUBLIC, anon, authenticated;`;

/**
 * Bản chụp dump --no-acl nên mất hết quyền: chạy lại mọi câu GRANT/REVOKE của các migration tới mốc, kể cả câu nằm trong
 * EXECUTE '…'. Câu trỏ tới thứ đã gỡ thì hỏng và bỏ qua.
 */
async function apQuyenToiMoc(db: PGlite) {
  for (const file of tenMigration.filter((ten) => ten.slice(0, 14) <= docCutoff())) {
    const cau = [...doc(`supabase/migrations/${file}`).matchAll(/^[ \t]*((?:GRANT|REVOKE)\b[^;]*);|'((?:GRANT|REVOKE)\b[^'%]*)'/gim)].map(([, thuong, trongExecute]) => thuong ?? trongExecute);
    await db.exec(cau.join(';\n')).catch(async () => { for (const c of cau) await db.exec(c).catch(() => undefined); });
  }
  type Quyen = { acl: string | null };
  const daDo = JSON.parse(doc('supabase/baseline/restore-settlement-acl-fixture.json')) as { functions: { signature: string; before: Quyen; after: Quyen }[] };
  for (const { signature, before, after } of daDo.functions) {
    if (before.acl === after.acl) continue;
    const vai = after.acl!.match(/[a-z_]+(?==X)/g)!.join(', ');
    await db.exec(`REVOKE ALL ON FUNCTION ${signature} FROM PUBLIC, anon, authenticated, service_role; GRANT EXECUTE ON FUNCTION ${signature} TO ${vai};`);
  }
  await db.exec(THU_QUYEN_NGOAI_FILE);
}

async function phatLaiMigration(db: PGlite, file: string) {
  const sql = doc(`supabase/migrations/${file}`);
  const chay = (cau: string) => db.exec(cau).then(() => null, async (loi: Error) => { await db.exec('ROLLBACK'); return loi; });
  const loiCaFile = await chay(sql);
  if (!loiCaFile) return;
  let coCauHong = false;
  for (const tho of splitSqlStatements(sql) as string[]) {
    const cau = tho.replace(/^(?:\s|--[^\n]*(?:\n|$))*/, '');
    if (!cau || /^(BEGIN|COMMIT)\s*$/i.test(cau)) continue;
    const loi = await chay(cau);
    if (!loi) continue;
    coCauHong = true;
    const lyDo = `${cau.split(/\s/, 1)[0].toUpperCase()} ${loi.message}`;
    if (!DA_SOAT[file]?.some((daSoat) => lyDo.startsWith(daSoat))) throw new Error(`${file}: câu không chạy được trên DB test và chưa có trong danh sách đã soát. ${lyDo}\n${cau.slice(0, 160)}`);
  }
  // Production áp cả file trong một giao dịch, nên file kiểu này (thêm giá trị enum rồi dùng ngay, CREATE INDEX CONCURRENTLY) cũng hỏng ở đó.
  if (!coCauHong) throw new Error(`${file}: chạy cả file thì hỏng, tách từng câu lại chạy được. ${loiCaFile.message}`);
}

async function dungSchema(): Promise<PGlite> {
  const extensions = { btree_gist, pg_trgm, pgcrypto, uuid_ossp };
  const db = new PGlite({ extensions });
  await db.exec(doc('supabase/baseline/platform-shim.sql'));
  await db.exec(doc('supabase/baseline/roles.sql'));
  await db.exec(`
    CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions; CREATE EXTENSION IF NOT EXISTS "uuid-ossp" WITH SCHEMA extensions;
    CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public; CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA public;
    SET client_min_messages = error; SET check_function_bodies = false; SELECT set_config('search_path', '', false);`);
  const cau = cauBaseline();
  for (let i = 0; i < cau.length; i += 120) await db.exec(cau.slice(i, i + 120).join('\n'));
  await db.exec('SET search_path = "$user", public, extensions;');
  await apQuyenToiMoc(db);
  // Vẫn tắt kiểm thân hàm: production từng áp hai migration ngược thứ tự tên nên có hàm gọi tới hàm của file sau.
  for (const file of chonFileForwardLane(tenMigration, docCutoff()) as string[]) await phatLaiMigration(db, file);
  await db.exec('RESET check_function_bodies;');
  return db;
}

// ── Dữ liệu gốc: công ty A và công ty B ──

const id = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
/** Công ty A: chủ, hai nhân viên đủ quyền ở mọi toà, quản lý toà (đủ quyền, chỉ ở toà được giao), nhân viên hồ sơ (QUYEN_HO_SO), người đủ quyền trừ quyền thu tiền, nhân viên chưa được cấp quyền nào. Công ty B: chủ. */
export const NGUOI = { chu: id(1), nhanVien: id(2), khongQuyen: id(3), chuB: id(4), nhanVienKhac: id(7), hoSo: id(8), quanLyToa: id(9), khongThuTien: id(10) };
export const CTY = { a: id(5), b: id(6) };
export const SO = { tienMat: id(11), nganHang: id(12), noiBo: id(13), tienThoi: id(14), lamTron: id(15), ctyB: id(16), daXoa: id(17), chuaGiao: id(18) };
const THANH_VIEN = { chu: id(21), nhanVien: id(22), khongQuyen: id(23), chuB: id(24), nhanVienKhac: id(25), hoSo: id(26), quanLyToa: id(27), khongThuTien: id(28) };
const VAI = { chu: id(31), quanLy: id(32), chuB: id(33), hoSo: id(34), khongThuTien: id(35) };
const GAN_QUAN_LY_TOA = id(41);
const QUYEN = [
  'buildings.view', 'thu_tien.collect', 'thu_tien.undo', 'contracts.view', 'contracts.create', 'contracts.edit', 'contracts.terminate',
  'income_expenses.view', 'income_expenses.create', 'income_expenses.edit', 'income_expenses.approve',
  'excess_amounts.view', 'excess_amounts.edit', 'invoices.view', 'invoices.create', 'invoices.edit', 'invoices.cancel', 'invoices.delete',
];
const QUYEN_HO_SO = ['buildings.view', 'contracts.view', 'contracts.edit', 'income_expenses.view', 'invoices.view', 'invoices.create'];
const CO = [
  'contract.create.v1', 'contract.create.v2', 'customer.credit.apply.v1', 'customer.credit.reverse.v1', 'invoice.collection.v5',
  'invoice.collection.reverse.v5', 'invoice.create.v1', 'invoice.record_payment.v1', 'invoice.reverse_payment.v1',
  'income_expense.posting.v2', 'income_expense.read_semantics.v2', 'income_expense.workflow.v2', 'income_expense.create_draft.v1',
  'cashbook.access.v2',
];
const mang = (xs: string[]) => `ARRAY[${xs.map((x) => `'${x}'`).join(',')}]`;

const DU_LIEU_GOC = `
  CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS
    $$ SELECT coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb) $$;
  CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT (auth.jwt()->>'sub')::uuid $$;
  CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT auth.jwt()->>'role' $$;

  INSERT INTO auth.users (id, email) SELECT u, 'u' || row_number() OVER () || '@ke-toan.test' FROM unnest(${mang(Object.values(NGUOI))}::uuid[]) u;
  INSERT INTO public.organizations (id, slug, name, status) VALUES ('${CTY.a}', 'cong-ty-a', 'Công ty A', 'ACTIVE'), ('${CTY.b}', 'cong-ty-b', 'Công ty B', 'ACTIVE');
  INSERT INTO public.organization_invoice_settings (organization_id, auto_approve_invoice) VALUES ('${CTY.a}', true) ON CONFLICT (organization_id) DO UPDATE SET auto_approve_invoice = true;
  INSERT INTO public.permission_definitions (key, resource, action, sensitivity, permission_domain, scope_kinds, is_active, scope_match_mode, requires_cashbook_possession, accepted_possession_kinds, required_dimensions)
    SELECT k, split_part(k, '.', 1), split_part(k, '.', 2), 'MANAGE', 'TENANT', ARRAY['ORGANIZATION','AREA','BUILDING','CASHBOOK'], true, 'ANY_MATCH', false, '{}',
           CASE WHEN k LIKE 'income_expenses.%' AND k <> 'income_expenses.view' THEN ARRAY['BUILDING'] ELSE '{}'::text[] END
      FROM unnest(${mang(QUYEN)}) k ON CONFLICT (key) DO NOTHING;
  INSERT INTO public.organization_memberships (id, organization_id, user_id, member_type, status, activated_at) VALUES
    ('${THANH_VIEN.chu}', '${CTY.a}', '${NGUOI.chu}', 'OWNER', 'ACTIVE', now()), ('${THANH_VIEN.nhanVien}', '${CTY.a}', '${NGUOI.nhanVien}', 'STAFF', 'ACTIVE', now()),
    ('${THANH_VIEN.nhanVienKhac}', '${CTY.a}', '${NGUOI.nhanVienKhac}', 'STAFF', 'ACTIVE', now()), ('${THANH_VIEN.hoSo}', '${CTY.a}', '${NGUOI.hoSo}', 'STAFF', 'ACTIVE', now()),
    ('${THANH_VIEN.khongQuyen}', '${CTY.a}', '${NGUOI.khongQuyen}', 'STAFF', 'ACTIVE', now()), ('${THANH_VIEN.quanLyToa}', '${CTY.a}', '${NGUOI.quanLyToa}', 'STAFF', 'ACTIVE', now()),
    ('${THANH_VIEN.khongThuTien}', '${CTY.a}', '${NGUOI.khongThuTien}', 'STAFF', 'ACTIVE', now()),
    ('${THANH_VIEN.chuB}', '${CTY.b}', '${NGUOI.chuB}', 'OWNER', 'ACTIVE', now());
  INSERT INTO public.organization_roles (id, organization_id, name, is_system, system_key, status) VALUES
    ('${VAI.chu}', '${CTY.a}', 'Chủ sở hữu tổ chức', true, 'TENANT_OWNER', 'ACTIVE'), ('${VAI.quanLy}', '${CTY.a}', 'Quản lý toà', false, NULL, 'ACTIVE'),
    ('${VAI.hoSo}', '${CTY.a}', 'Nhân viên hồ sơ', false, NULL, 'ACTIVE'), ('${VAI.khongThuTien}', '${CTY.a}', 'Không thu tiền', false, NULL, 'ACTIVE'), ('${VAI.chuB}', '${CTY.b}', 'Chủ sở hữu tổ chức', true, 'TENANT_OWNER', 'ACTIVE');
  INSERT INTO public.role_permissions (organization_id, role_id, permission_key, effect)
    SELECT r.organization_id, r.id, k, 'ALLOW' FROM public.organization_roles r CROSS JOIN unnest(${mang(QUYEN)}) k
     WHERE (r.id <> '${VAI.hoSo}' OR k = ANY (${mang(QUYEN_HO_SO)})) AND (r.id <> '${VAI.khongThuTien}' OR k <> 'thu_tien.collect');
  WITH pham_vi AS (INSERT INTO public.authorization_scopes (organization_id, scope_type) VALUES ('${CTY.a}', 'ORGANIZATION'), ('${CTY.b}', 'ORGANIZATION') RETURNING id, organization_id),
       gan AS (INSERT INTO public.role_bindings (organization_id, membership_id, role_id) VALUES
         ('${CTY.a}', '${THANH_VIEN.chu}', '${VAI.chu}'), ('${CTY.a}', '${THANH_VIEN.nhanVien}', '${VAI.quanLy}'),
         ('${CTY.a}', '${THANH_VIEN.nhanVienKhac}', '${VAI.quanLy}'), ('${CTY.a}', '${THANH_VIEN.hoSo}', '${VAI.hoSo}'), ('${CTY.a}', '${THANH_VIEN.khongThuTien}', '${VAI.khongThuTien}'), ('${CTY.b}', '${THANH_VIEN.chuB}', '${VAI.chuB}') RETURNING id, organization_id)
    INSERT INTO public.role_binding_scopes (organization_id, role_binding_id, scope_id) SELECT gan.organization_id, gan.id, pham_vi.id FROM gan JOIN pham_vi USING (organization_id);
  INSERT INTO public.role_bindings (id, organization_id, membership_id, role_id) VALUES ('${GAN_QUAN_LY_TOA}', '${CTY.a}', '${THANH_VIEN.quanLyToa}', '${VAI.quanLy}');

  INSERT INTO public.accounts (id, user_id, organization_id, name, code, is_virtual, is_default, initial_date) VALUES
    ('${SO.tienMat}', '${NGUOI.chu}', '${CTY.a}', 'Tiền mặt A', 'TM-A', false, true, '2026-01-01'), ('${SO.nganHang}', '${NGUOI.chu}', '${CTY.a}', 'Ngân hàng A', 'TK-A', false, false, '2026-01-01'),
    ('${SO.noiBo}', '${NGUOI.chu}', '${CTY.a}', 'Cấn trừ thanh lý (nội bộ)', 'NB-A', true, false, '2026-01-01'), ('${SO.tienThoi}', '${NGUOI.chu}', '${CTY.a}', 'Tiền thối', 'TT-A', true, false, '2026-01-01'),
    ('${SO.lamTron}', '${NGUOI.chu}', '${CTY.a}', 'Làm tròn tiền thiếu', 'LT-A', true, false, '2026-01-01'),
    ('${SO.chuaGiao}', '${NGUOI.chu}', '${CTY.a}', 'Ngân hàng chưa giao ai', 'TK-C', false, false, '2026-01-01'), ('${SO.ctyB}', '${NGUOI.chuB}', '${CTY.b}', 'Tiền mặt B', 'TM-B', false, true, '2026-01-01');
  INSERT INTO public.accounts (id, user_id, organization_id, name, code, is_virtual, is_default, initial_date, deleted_at)
    VALUES ('${SO.daXoa}', '${NGUOI.chu}', '${CTY.a}', 'Ngân hàng đã xoá', 'TK-X', false, false, '2026-01-01', now());
  INSERT INTO public.cashbook_possession_bindings (organization_id, cashbook_id, membership_id, possession_kind)
    SELECT '${CTY.a}', so, nguoi, 'CUSTODIAN' FROM unnest(${mang([SO.tienMat, SO.nganHang])}::uuid[]) so CROSS JOIN unnest(${mang([THANH_VIEN.chu, THANH_VIEN.nhanVien, THANH_VIEN.nhanVienKhac, THANH_VIEN.quanLyToa, THANH_VIEN.khongThuTien])}::uuid[]) nguoi;
  INSERT INTO app_private.personal_cash_books (organization_id, membership_id, account_id) VALUES ('${CTY.a}', '${THANH_VIEN.chu}', '${SO.tienMat}');
  INSERT INTO public.income_expense_types (user_id, organization_id, name, type, is_default, is_deposit) VALUES
    ('${NGUOI.chu}', '${CTY.a}', 'Thu tiền hoá đơn', 'income', true, false), ('${NGUOI.chu}', '${CTY.a}', 'Tiền cọc', 'income', false, true), ('${NGUOI.chu}', '${CTY.a}', 'Chi khác', 'expense', true, false);

  -- Cờ kế toán: production đang BẬT hết. Phải có chứng thực trước khi bật, như trên production.
  INSERT INTO app_private.server_feature_flags (feature_key, domain, risk_class, mode, commit_sha, migration_sha256, maintenance_window_id, approval_reference)
    SELECT k, 'test', 'MONEY', 'OFF', 'test', 'test', 'test', 'test' FROM unnest(${mang(CO)}) k ON CONFLICT (feature_key) DO NOTHING;
  INSERT INTO app_private.finance_v2_activation_attestations (feature_key, config_version, gate_snapshot, release_digest)
    SELECT feature_key, config_version, '{}', 'test' FROM app_private.server_feature_flags WHERE feature_key = ANY (${mang(CO)});
  UPDATE app_private.server_feature_flags SET mode = 'ON' WHERE feature_key = ANY (${mang(CO)});
`;

export type LoiDb = { ma: string; loi: string } | null;
export type HopDong = { hopDong: string; phong: string; toa: string };
/** Các trường mà test đọc trong câu trả lời của RPC. */
export interface TraLoi {
  invoice_id: string; collection_id: string; tenders: { tender_id: string; payment_id: string; voucher_id: string }[];
  pending_income_voucher_id: string; pending_expense_voucher_id: string; settlement_invoice_id: string; result: { reversal_voucher_id: string };
}
/** Một chỗ sửa hỏng: đổi một đoạn trong thân hàm, hoặc chạy một lệnh mở quyền kèm lệnh thu lại. */
export type SuaHong = { ham: string; cu: string; moi: string } | { lenh: string; hoan: string };

/** Dựng mất khoảng nửa phút: gọi một lần ở beforeAll với trần thời gian dài. */
export async function dungDbKeToan() {
  const db = await dungSchema();
  await db.exec(DU_LIEU_GOC);
  let so = 0;
  const uuid = () => `20000000-0000-4000-8000-${String(++so).padStart(12, '0')}`;

  /** Đọc với quyền chủ database. */
  const doc_ = async <T = Record<string, unknown>>(sql: string, thamSo: unknown[] = []) => (await db.query<T>(sql, thamSo)).rows;

  /** Chạy câu lệnh như PostgREST: đúng role, đúng claims, mỗi lần gọi một giao dịch riêng được COMMIT. */
  const nhu = <T = Record<string, unknown>>(nguoi: string, sql: string, thamSo: unknown[] = []) => db.transaction(async (tx) => {
    await tx.query(`SELECT set_config('request.jwt.claims', $1, true), set_config('role', 'authenticated', true)`, [JSON.stringify({ sub: nguoi, role: 'authenticated' })]);
    return (await tx.query<T>(sql, thamSo)).rows;
  });

  return {
    db,
    doc: doc_,
    nhu,
    khoa: () => `ke-toan-test-${++so}`,
    /** Gọi một hàm public như web gọi RPC, bằng tài khoản của một người. */
    async goi<T = TraLoi>(nguoi: string, ham: string, thamSo: Record<string, unknown>): Promise<T> {
      const ten = Object.keys(thamSo);
      const [dong] = await nhu<{ kq: T }>(nguoi, `SELECT public.${ham}(${ten.map((t, i) => `${t} => $${i + 1}`).join(', ')}) AS kq`, Object.values(thamSo));
      return dong.kq;
    },
    /** Hợp đồng đang ở, chưa thu đồng nào. Mỗi hợp đồng một toà riêng nên lãi lỗ và khoá tháng của các ca không lẫn nhau. */
    async hopDong({ coc = 3_000_000, gia = 5_000_000 } = {}): Promise<HopDong> {
      const [toa, hopDong, phong, khach] = [uuid(), uuid(), uuid(), uuid()];
      await db.exec(`
        INSERT INTO public.buildings (id, user_id, organization_id, name, province, district, ward, default_account_id_tt, default_account_id_tk)
          VALUES ('${toa}', '${NGUOI.chu}', '${CTY.a}', 'Toà ${so}', 'HCM', 'Quận A', 'Phường A', '${SO.tienMat}', '${SO.nganHang}');
        INSERT INTO public.rooms (id, building_id, name, rent_price, deposit_amount, organization_id) VALUES ('${phong}', '${toa}', 'P${so}', ${gia}, ${coc}, '${CTY.a}');
        INSERT INTO public.customers (id, user_id, full_name, phone, organization_id) VALUES ('${khach}', '${NGUOI.chu}', 'Khách ${so}', '0900000000', '${CTY.a}');
        INSERT INTO public.contracts (id, user_id, room_id, status, signed_date, start_date, end_date, rent_price, total_deposit, organization_id)
          VALUES ('${hopDong}', '${NGUOI.chu}', '${phong}', 'ACTIVE', '2026-09-01', '2026-09-01', '2027-08-31', ${gia}, ${coc}, '${CTY.a}');
        INSERT INTO public.contract_customers (contract_id, customer_id, is_representative, organization_id) VALUES ('${hopDong}', '${khach}', true, '${CTY.a}');`);
      return { hopDong, phong, toa };
    },
    /** Hoá đơn tháng đã duyệt: `tien` là doanh thu, `coc` là tiền cọc. */
    async hoaDon(hd: HopDong, { ngay, tien = 5_000_000, coc = 0, nguoiLap = NGUOI.chu }: { ngay: string; tien?: number; coc?: number; nguoiLap?: string }) {
      const hoaDon = uuid();
      await db.exec(`
        INSERT INTO public.invoices (id, user_id, contract_id, building_id, room_id, kind, billing_month, issue_date, due_date, status, subtotal, total_amount, organization_id)
          VALUES ('${hoaDon}', '${nguoiLap}', '${hd.hopDong}', '${hd.toa}', '${hd.phong}', 'MONTHLY', '${ngay.slice(0, 7)}', '${ngay}', '${ngay}', 'APPROVED', ${tien + coc}, ${tien + coc}, '${CTY.a}');
        INSERT INTO public.invoice_items (invoice_id, type, description, unit_price, quantity, amount, organization_id, accounting_class)
          SELECT '${hoaDon}', loai, ten, tien, 1, tien, '${CTY.a}', lop FROM (VALUES ('RENT'::public.invoice_item_type, 'Tiền phòng', ${tien}, 'REVENUE'), ('OTHER', 'Tiền cọc', ${coc}, 'DEPOSIT')) v(loai, ten, tien, lop) WHERE tien > 0;`);
      return hoaDon;
    },
    /** Quản lý toà đang làm việc và được giao thêm toà này. */
    async giaoToa(toa: string) {
      await db.query(`UPDATE public.organization_memberships SET status = 'ACTIVE' WHERE id = $1`, [THANH_VIEN.quanLyToa]);
      await db.query(`INSERT INTO public.role_binding_scopes (organization_id, role_binding_id, scope_id) SELECT organization_id, $1, id FROM public.authorization_scopes WHERE building_id = $2`, [GAN_QUAN_LY_TOA, toa]);
    },
    quanLyToaNghiViec: () => db.query(`UPDATE public.organization_memberships SET status = 'SUSPENDED' WHERE id = $1`, [THANH_VIEN.quanLyToa]),
    /** Mã lỗi và câu báo của một lời gọi; null khi lời gọi chạy được. */
    loi: (viec: Promise<unknown>): Promise<LoiDb> => viec.then(() => null, (e: { code?: string; message: string }) => ({ ma: e.code ?? '', loi: e.message })),
    /** Sửa hỏng hàm đang chạy (đoạn `cu` phải có đúng một chỗ) hoặc mở quyền, chạy `viec`, rồi trả lại nguyên như cũ. */
    async lamHong<T>(sua: SuaHong[], viec: () => Promise<T>): Promise<T> {
      const hoan: string[] = [];
      try {
        for (const s of sua) {
          if ('lenh' in s) {
            await db.exec(s.lenh);
            hoan.unshift(s.hoan);
            continue;
          }
          const [{ than }] = await doc_<{ than: string }>('SELECT pg_get_functiondef($1::regproc) AS than', [s.ham]);
          const soCho = than.split(s.cu).length - 1;
          if (soCho !== 1) throw new Error(`${s.ham}: đoạn cần sửa hỏng có ${soCho} chỗ, cần đúng 1: ${s.cu}`);
          await db.exec(than.replace(s.cu, () => s.moi));
          hoan.unshift(than);
        }
        return await viec();
      } finally {
        for (const lenh of hoan) await db.exec(lenh);
      }
    },
  };
}

export type DbKeToan = Awaited<ReturnType<typeof dungDbKeToan>>;
