// Khung thử các hàm material_* trên PGlite. Kiểu cột, ràng buộc, trigger, chính sách RLS và quyền bảng chép theo
// pg_catalog của database (đọc 31/12/2026); thân các hàm có sẵn lấy bằng thanHamSong nên luôn là bản đang chạy.
// Bản giả chỉ có ba chỗ hỏi «người này có quyền gì»: auth.uid(), app_private.has_any_scope_v3, app_private.buildings_for_v3,
// đọc bảng thu.quyen và thu.toa. Bảng tiền và công việc giữ đủ các cột mà luồng này có thể đọc.
// Mọi mã, tên, số tiền ở đây là giả.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { thanHamSong } from '../../../scripts/lib/than-ham-song.mjs';

const MIG_DIR = 'supabase/migrations';
export const MIGRATION = readdirSync(MIG_DIR).filter((f) => f.endsWith('_kho_vat_tu_tu_phieu_chi.sql')).sort().at(-1) ?? '';
if (!MIGRATION) throw new Error('Chưa thấy migration *_kho_vat_tu_tu_phieu_chi.sql');
export const migrationSql = readFileSync(join(MIG_DIR, MIGRATION), 'utf8').replace(/\r\n/g, '\n');

export const ma = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

export const CTY = ma(1);
export const CTY_KHAC = ma(2);

/** Mỗi người một bộ quyền thường gặp. */
export const NGUOI = {
  /** Đủ quyền kho, xem được danh mục, mọi toà. */
  chu: ma(11),
  /** Như quản lý thật: xem/thêm/sửa kho, KHÔNG xoá, KHÔNG xem danh mục loại chi và loại việc, chỉ Toà 12AB và kho ảo. */
  quanLy: ma(12),
  /** Chỉ xem và thêm. */
  chiThem: ma(13),
  chiXem: ma(14),
  /** Cùng công ty, không có quyền kho nào. */
  khongKho: ma(15),
  /** Đủ quyền, ở công ty khác. */
  ngoai: ma(16),
  sieu: ma(17),
  /** Thợ: không đăng nhập trong bài thử, chỉ để có tên. */
  tho: ma(18),
} as const;

export const TOA = { ab: ma(21), xy: ma(22), kho: ma(23), khac: ma(24) } as const;
export const PHONG = { g03: ma(31), g04: ma(32), xy302: ma(33), khac: ma(34) } as const;
export const LOAI_CHI = { dienNuoc: ma(41), dienMay: ma(42), khac: ma(43), thu: ma(44), cuaCtyKhac: ma(45) } as const;
export const LOAI_VIEC = { suaNuoc: ma(51), thayDen: ma(52), tamTru: ma(53), cuaCtyKhac: ma(54) } as const;
export const NHOM = { nuoc: ma(61), cuaCtyKhac: ma(62) } as const;
export const MON = { xa: ma(71), sen: ma(72), oCam: ma(73), daXoa: ma(74), cuaCtyKhac: ma(75) } as const;

const QUYEN: Record<keyof typeof NGUOI, string[]> = {
  chu: ['materials.view', 'materials.create', 'materials.edit', 'materials.delete', 'categories.view', 'task_types.view', 'income_expenses.view', 'income_expenses.create', 'tasks.view', 'suppliers.view'],
  quanLy: ['materials.view', 'materials.create', 'materials.edit', 'income_expenses.view', 'income_expenses.create', 'tasks.view'],
  chiThem: ['materials.view', 'materials.create', 'categories.view', 'task_types.view', 'income_expenses.view', 'tasks.view'],
  chiXem: ['materials.view', 'categories.view', 'task_types.view', 'income_expenses.view', 'tasks.view'],
  khongKho: ['categories.view', 'task_types.view', 'income_expenses.view', 'tasks.view'],
  ngoai: ['materials.view', 'materials.create', 'materials.edit', 'materials.delete', 'categories.view', 'task_types.view', 'income_expenses.view', 'tasks.view'],
  sieu: [],
  tho: [],
};

const BANG = `
CREATE TABLE public.organizations (id uuid PRIMARY KEY, slug text NOT NULL, name text NOT NULL, status text NOT NULL DEFAULT 'ACTIVE');
CREATE TABLE public.organization_memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL REFERENCES public.organizations(id),
  user_id uuid NOT NULL, member_type text NOT NULL DEFAULT 'STAFF', status text NOT NULL DEFAULT 'ACTIVE');
CREATE TABLE public.super_admins (user_id uuid PRIMARY KEY);
CREATE TABLE public.profiles (
  id uuid PRIMARY KEY, full_name text NOT NULL, phone text, email text, created_at timestamptz NOT NULL DEFAULT now(),
  organization_id uuid);
CREATE TABLE public.buildings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, name text NOT NULL, code text,
  is_virtual boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(), deleted_at timestamptz, organization_id uuid NOT NULL);
CREATE TABLE public.rooms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), building_id uuid NOT NULL REFERENCES public.buildings(id), name text NOT NULL,
  code text, floor integer NOT NULL DEFAULT 1, created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(), deleted_at timestamptz, organization_id uuid);
CREATE TABLE public.job_types (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, name text NOT NULL, description text,
  is_active boolean DEFAULT true, created_at timestamptz NOT NULL DEFAULT now(), is_repair boolean NOT NULL DEFAULT false,
  is_contract boolean NOT NULL DEFAULT false, organization_id uuid NOT NULL, system_key text);
CREATE TABLE public.jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, code text NOT NULL UNIQUE, title text NOT NULL,
  description text, building_id uuid, room_id uuid, job_type_id uuid, priority text NOT NULL DEFAULT 'NORMAL', assignee_id uuid,
  deadline timestamptz, status text NOT NULL DEFAULT 'IN_PROGRESS', attachments jsonb, completion_time timestamptz,
  completion_description text, completion_attachments jsonb, created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now(), assignee_name text, organization_id uuid, source_kind text NOT NULL DEFAULT 'OTHER');
CREATE INDEX idx_jobs_building_id ON public.jobs (building_id);
CREATE TABLE public.income_expense_types (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL, type text NOT NULL, description text,
  is_default boolean DEFAULT false, user_id uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), category text,
  is_restricted boolean NOT NULL DEFAULT false, organization_id uuid NOT NULL, system_only boolean NOT NULL DEFAULT false,
  archived_at timestamptz, merged_into_id uuid, rule_key text);
CREATE TABLE public.income_expenses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, code text, type text NOT NULL, name text NOT NULL,
  building_id uuid NOT NULL, room_id uuid, tenant_id uuid, voucher_date date NOT NULL,
  total_amount numeric(15,2) NOT NULL DEFAULT 0, approval_status text NOT NULL DEFAULT 'APPROVED', approved_by uuid,
  approved_at timestamptz, notes text, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz, payer_name text, account_id uuid, contract_id uuid, attachments jsonb NOT NULL DEFAULT '[]'::jsonb,
  creator_name text, has_restricted_item boolean NOT NULL DEFAULT false, system_source text, organization_id uuid NOT NULL,
  posting_status text, cancellation_kind text);
CREATE INDEX idx_income_expenses_voucher_date ON public.income_expenses (voucher_date);
CREATE INDEX idx_ie_active_voucher_date ON public.income_expenses (voucher_date DESC) WHERE (deleted_at IS NULL);
CREATE INDEX idx_income_expenses_room_id ON public.income_expenses (room_id);
CREATE INDEX idx_income_expenses_building_id ON public.income_expenses (building_id);
CREATE TABLE public.income_expense_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), income_expense_id uuid NOT NULL REFERENCES public.income_expenses(id) ON DELETE CASCADE,
  income_expense_type_id uuid NOT NULL REFERENCES public.income_expense_types(id), description text,
  quantity numeric(15,4) NOT NULL DEFAULT 1, unit_price numeric(15,2) NOT NULL DEFAULT 0, amount numeric(15,2), notes text,
  created_at timestamptz NOT NULL DEFAULT now(), organization_id uuid, accounting_class text NOT NULL DEFAULT 'PNL');
CREATE INDEX idx_income_expense_items_income_expense_id ON public.income_expense_items (income_expense_id);
CREATE INDEX idx_income_expense_items_income_expense_type_id ON public.income_expense_items (income_expense_type_id);
CREATE TABLE public.income_expense_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, name text NOT NULL, type text NOT NULL, payer_name text,
  attachments jsonb NOT NULL DEFAULT '[]'::jsonb, notes text, created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(), deleted_at timestamptz, organization_id uuid);
CREATE TABLE public.income_expense_batch_items (
  batch_id uuid NOT NULL REFERENCES public.income_expense_batches(id) ON DELETE CASCADE,
  income_expense_id uuid NOT NULL REFERENCES public.income_expenses(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(), organization_id uuid, PRIMARY KEY (batch_id, income_expense_id));
CREATE UNIQUE INDEX idx_ie_batch_items_voucher_unique ON public.income_expense_batch_items (income_expense_id);
CREATE TABLE public.suppliers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, name text NOT NULL, phone text, email text, address text,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), deleted_at timestamptz,
  organization_id uuid NOT NULL);

CREATE TABLE public.material_categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) > 0), description text, created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(), organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT);
CREATE TABLE public.materials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE, code text,
  name text NOT NULL CHECK (char_length(name) > 0), category_id uuid REFERENCES public.material_categories(id) ON DELETE SET NULL,
  unit text NOT NULL DEFAULT 'cái', image_url text, description text, reorder_level numeric(12,2) NOT NULL DEFAULT 0,
  on_hand numeric(12,2) NOT NULL DEFAULT 0, avg_unit_cost numeric(15,2) NOT NULL DEFAULT 0, deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT);
CREATE TABLE public.material_purchases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  code text NOT NULL UNIQUE, purchase_date date NOT NULL DEFAULT CURRENT_DATE,
  supplier_id uuid REFERENCES public.suppliers(id) ON DELETE SET NULL, total numeric(15,2) NOT NULL DEFAULT 0, notes text,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT);
CREATE TABLE public.material_purchase_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), purchase_id uuid NOT NULL REFERENCES public.material_purchases(id) ON DELETE CASCADE,
  material_id uuid NOT NULL REFERENCES public.materials(id) ON DELETE RESTRICT, quantity numeric(12,2) NOT NULL CHECK (quantity > 0),
  unit_price numeric(15,2) NOT NULL CHECK (unit_price >= 0), line_total numeric(15,2) GENERATED ALWAYS AS (quantity * unit_price) STORED,
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT);
CREATE INDEX idx_material_purchase_items_purchase ON public.material_purchase_items (purchase_id);
CREATE INDEX idx_material_purchase_items_material ON public.material_purchase_items (material_id);
CREATE TABLE public.material_usages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  code text NOT NULL UNIQUE, usage_date date NOT NULL DEFAULT CURRENT_DATE, job_id uuid REFERENCES public.jobs(id) ON DELETE CASCADE,
  notes text, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT);
CREATE UNIQUE INDEX uq_material_usages_job ON public.material_usages (job_id) WHERE (job_id IS NOT NULL);
CREATE TABLE public.material_usage_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), usage_id uuid NOT NULL REFERENCES public.material_usages(id) ON DELETE CASCADE,
  material_id uuid NOT NULL REFERENCES public.materials(id) ON DELETE RESTRICT, quantity numeric(12,2) NOT NULL CHECK (quantity > 0),
  unit_cost_at_usage numeric(15,2) NOT NULL DEFAULT 0,
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT);
CREATE INDEX idx_material_usage_items_usage ON public.material_usage_items (usage_id);
CREATE INDEX idx_material_usage_items_material ON public.material_usage_items (material_id);
CREATE TABLE public.material_adjustments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, code text NOT NULL,
  adjustment_date date NOT NULL DEFAULT CURRENT_DATE, type text NOT NULL, reason text, created_at timestamptz NOT NULL DEFAULT now(),
  organization_id uuid NOT NULL);
CREATE TABLE public.material_adjustment_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), adjustment_id uuid NOT NULL REFERENCES public.material_adjustments(id) ON DELETE CASCADE,
  material_id uuid NOT NULL REFERENCES public.materials(id), quantity numeric(12,2) NOT NULL, organization_id uuid NOT NULL);
`;

const BANG_KHO = ['material_categories', 'materials', 'material_purchases', 'material_purchase_items', 'material_usages', 'material_usage_items', 'material_adjustments', 'material_adjustment_items'];
const BANG_KHAC = ['organizations', 'organization_memberships', 'super_admins', 'profiles', 'buildings', 'rooms', 'job_types', 'jobs', 'income_expense_types', 'income_expenses', 'income_expense_items', 'income_expense_batches', 'income_expense_batch_items', 'suppliers'];

const TRONG_CTY = '(SELECT public.is_super_admin()) OR organization_id IN (SELECT unnest(public.my_org_ids()))';
const TRONG_CTY_HOAC_TRONG = `organization_id IS NULL OR ${TRONG_CTY}`;
const GIAU_SANDBOX = 'NOT ((SELECT public.is_super_admin()) AND COALESCE(organization_id = ANY (public.sandbox_org_ids()), false))';
const THEO_TOA = '(SELECT public.has_full_building_scope()) OR %COT% IN (SELECT public.accessible_building_ids())';

function chinhSach(): string {
  const cau: string[] = [];
  const them = (bang: string, ten: string, lenh: string, kieu: string, q: string | null, w: string | null) =>
    cau.push(`CREATE POLICY ${bang}_${ten} ON public.${bang} AS ${kieu} FOR ${lenh}${kieu === 'RESTRICTIVE' ? ' TO authenticated' : ''}${q ? ` USING (${q})` : ''}${w ? ` WITH CHECK (${w})` : ''};`);
  const kho = (hanhDong: string) => `public.can_access_org_entity('materials', '${hanhDong}')`;
  for (const bang of BANG_KHO) {
    const laDong = bang.endsWith('_items');
    them(bang, 'select_rbac', 'SELECT', 'PERMISSIVE', kho('view'), null);
    them(bang, 'insert_rbac', 'INSERT', 'PERMISSIVE', null, kho('create'));
    them(bang, 'update_rbac', 'UPDATE', 'PERMISSIVE', kho('edit'), kho('edit'));
    them(bang, 'delete_rbac', 'DELETE', 'PERMISSIVE', kho(laDong ? 'edit' : 'delete'), null);
    them(bang, 'super_admin_all', 'ALL', 'PERMISSIVE', '(SELECT public.is_super_admin())', '(SELECT public.is_super_admin())');
    them(bang, 'org_boundary', 'ALL', 'RESTRICTIVE', TRONG_CTY, TRONG_CTY);
    them(bang, 'hide_sandbox_admin', 'SELECT', 'RESTRICTIVE', GIAU_SANDBOX, null);
  }
  const xem = (bang: string, q: string, bien = TRONG_CTY_HOAC_TRONG) => {
    them(bang, 'select_rbac', 'SELECT', 'PERMISSIVE', q, null);
    them(bang, 'org_boundary', 'ALL', 'RESTRICTIVE', bien, bien);
    them(bang, 'hide_sandbox_admin', 'SELECT', 'RESTRICTIVE', GIAU_SANDBOX, null);
  };
  xem('buildings', THEO_TOA.replace('%COT%', 'id'), TRONG_CTY);
  xem('rooms', THEO_TOA.replace('%COT%', 'building_id'));
  xem('job_types', "(SELECT public.is_super_admin()) OR (SELECT public.can_access_org_entity('task_types', 'view'))", TRONG_CTY);
  xem('income_expense_types', "(SELECT public.can_access_org_entity('categories', 'view'))");
  xem('income_expense_batches', "public.can_access_org_entity('income_expenses', 'view')");
  xem('income_expense_batch_items', "public.can_access_org_entity('income_expenses', 'view')");
  xem('profiles', '(SELECT auth.uid()) IS NOT NULL'); // rút gọn: cùng công ty thì thấy tên nhau
  xem('jobs', `(SELECT public.is_super_admin()) OR (building_id IS NOT NULL AND (${THEO_TOA.replace('%COT%', 'building_id')})) OR (building_id IS NULL AND (SELECT public.can_access_org_entity('tasks', 'view')))`);
  cau.push('CREATE POLICY jobs_select_own_assignee ON public.jobs FOR SELECT TO authenticated USING (assignee_id = (SELECT auth.uid()));');
  xem('income_expenses', `(SELECT public.is_super_admin()) OR (SELECT public.is_admin()) OR (building_id IS NOT NULL AND (${THEO_TOA.replace('%COT%', 'building_id')}))`);
  cau.push('CREATE POLICY income_expenses_select_maker ON public.income_expenses FOR SELECT TO authenticated USING (deleted_at IS NULL AND user_id = (SELECT auth.uid()));');
  cau.push('CREATE POLICY income_expenses_restricted_select ON public.income_expenses AS RESTRICTIVE FOR SELECT TO authenticated USING (has_restricted_item = false OR user_id = (SELECT auth.uid()) OR (SELECT public.can_view_restricted_ie()));');
  xem('income_expense_items', 'EXISTS (SELECT 1 FROM public.income_expenses v WHERE v.id = income_expense_items.income_expense_id AND v.organization_id = income_expense_items.organization_id)');
  xem('suppliers', "(SELECT public.can_access_org_entity('suppliers', 'view'))", TRONG_CTY);
  return cau.join('\n');
}

const HAM_THAT = [
  'public.is_super_admin', 'public.is_admin', 'public.my_org_ids', 'public.sandbox_org_ids', 'public.demo_user_ids',
  'public.can_access_org_entity', 'public.has_full_building_scope', 'public.accessible_building_ids', 'public.can_view_restricted_ie',
  'public.hermes_name_fold_v1', 'public.recompute_material_stock', 'public.material_items_after_change',
  'public.material_purchase_recompute_total', 'public.set_user_id_from_auth', 'public.set_material_purchase_code',
  'public.set_material_usage_code', 'public.update_updated_at_column', 'app_private.autofill_org_strict',
  'app_private.khoa_organization_id_v1', 'public.save_job_material_usage_v1', 'public.replace_material_purchase_v1',
];

const TRIGGER = [
  ...['material_categories', 'materials', 'material_purchases', 'material_usages'].map((b) => `
    CREATE TRIGGER ${b}_set_user_id_audit BEFORE INSERT ON public.${b} FOR EACH ROW EXECUTE FUNCTION public.set_user_id_from_auth();
    CREATE TRIGGER set_${b}_updated_at BEFORE UPDATE ON public.${b} FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();`),
  ...['material_categories', 'materials', 'material_purchases', 'material_purchase_items', 'material_usages', 'material_usage_items'].map((b) => `
    CREATE TRIGGER trg_autofill_org_strict BEFORE INSERT ON public.${b} FOR EACH ROW EXECUTE FUNCTION app_private.autofill_org_strict();
    CREATE TRIGGER zz_khoa_organization_id BEFORE UPDATE OF organization_id ON public.${b} FOR EACH ROW EXECUTE FUNCTION app_private.khoa_organization_id_v1('chan');`),
  `CREATE TRIGGER trg_mp_code BEFORE INSERT ON public.material_purchases FOR EACH ROW EXECUTE FUNCTION public.set_material_purchase_code();
   CREATE TRIGGER trg_mu_code BEFORE INSERT ON public.material_usages FOR EACH ROW EXECUTE FUNCTION public.set_material_usage_code();
   CREATE TRIGGER trg_mpi_recompute AFTER INSERT OR DELETE OR UPDATE ON public.material_purchase_items FOR EACH ROW EXECUTE FUNCTION public.material_items_after_change();
   CREATE TRIGGER trg_mpi_total AFTER INSERT OR DELETE OR UPDATE ON public.material_purchase_items FOR EACH ROW EXECUTE FUNCTION public.material_purchase_recompute_total();
   CREATE TRIGGER trg_mui_recompute AFTER INSERT OR DELETE OR UPDATE ON public.material_usage_items FOR EACH ROW EXECUTE FUNCTION public.material_items_after_change();`,
].join('\n');

function duLieuGoc(): string {
  const nguoi = Object.entries(NGUOI) as Array<[keyof typeof NGUOI, string]>;
  const ten: Record<keyof typeof NGUOI, string> = { chu: 'Người Chủ', quanLy: 'Người Quản Lý', chiThem: 'Người Chỉ Thêm', chiXem: 'Người Chỉ Xem', khongKho: 'Người Không Kho', ngoai: 'Người Ngoài', sieu: 'Người Siêu', tho: 'Thợ Một' };
  return `
INSERT INTO public.organizations (id, slug, name) VALUES ('${CTY}', 'cty-a', 'Công ty A'), ('${CTY_KHAC}', 'cty-b', 'Công ty B');
INSERT INTO auth.users (id, email) VALUES ${nguoi.map(([k, id]) => `('${id}', '${k}@vi-du.test')`).join(', ')};
INSERT INTO public.profiles (id, full_name, organization_id) VALUES ${nguoi.map(([k, id]) => `('${id}', '${ten[k]}', '${k === 'ngoai' ? CTY_KHAC : CTY}')`).join(', ')};
INSERT INTO public.organization_memberships (organization_id, user_id) VALUES ${nguoi.map(([k, id]) => `('${k === 'ngoai' ? CTY_KHAC : CTY}', '${id}')`).join(', ')};
INSERT INTO public.super_admins VALUES ('${NGUOI.sieu}');
INSERT INTO thu.quyen (user_id, ma) VALUES ${nguoi.flatMap(([k, id]) => QUYEN[k].map((q) => `('${id}', '${q}')`)).join(', ')};
INSERT INTO public.buildings (id, user_id, name, code, is_virtual, organization_id) VALUES
  ('${TOA.ab}', '${NGUOI.chu}', 'Toà 12AB', '12ab,12 ab', false, '${CTY}'), ('${TOA.xy}', '${NGUOI.chu}', 'Toà 401XY', '401xy', false, '${CTY}'),
  ('${TOA.kho}', '${NGUOI.chu}', 'Kho Chung', 'kho', true, '${CTY}'), ('${TOA.khac}', '${NGUOI.ngoai}', 'Toà 7CD', '7cd', false, '${CTY_KHAC}');
INSERT INTO thu.toa (user_id, building_id)
  SELECT u.id::uuid, b.id FROM (VALUES ${['chu', 'chiThem', 'chiXem', 'khongKho'].map((k) => `('${NGUOI[k as keyof typeof NGUOI]}')`).join(', ')}) u(id) CROSS JOIN public.buildings b WHERE b.organization_id = '${CTY}';
INSERT INTO thu.toa (user_id, building_id) VALUES ('${NGUOI.quanLy}', '${TOA.ab}'), ('${NGUOI.quanLy}', '${TOA.kho}'), ('${NGUOI.ngoai}', '${TOA.khac}');
INSERT INTO public.rooms (id, building_id, name, code, organization_id) VALUES
  ('${PHONG.g03}', '${TOA.ab}', 'G03', 'G03', '${CTY}'), ('${PHONG.g04}', '${TOA.ab}', 'G04', 'G04', '${CTY}'),
  ('${PHONG.xy302}', '${TOA.xy}', '302', '302', '${CTY}'), ('${PHONG.khac}', '${TOA.khac}', '101', '101', '${CTY_KHAC}');
INSERT INTO public.income_expense_types (id, name, type, user_id, organization_id, rule_key) VALUES
  ('${LOAI_CHI.dienNuoc}', 'Mua đồ điện nước', 'expense', '${NGUOI.chu}', '${CTY}', 'vat_tu_dien_nuoc'),
  ('${LOAI_CHI.dienMay}', 'Mua đồ điện máy', 'expense', '${NGUOI.chu}', '${CTY}', 'dien_may'),
  ('${LOAI_CHI.khac}', 'Chi khác', 'expense', '${NGUOI.chu}', '${CTY}', NULL),
  ('${LOAI_CHI.thu}', 'Thu tiền phòng', 'income', '${NGUOI.chu}', '${CTY}', NULL),
  ('${LOAI_CHI.cuaCtyKhac}', 'Mua đồ điện nước', 'expense', '${NGUOI.ngoai}', '${CTY_KHAC}', 'vat_tu_dien_nuoc');
INSERT INTO public.job_types (id, name, user_id, organization_id, is_repair) VALUES
  ('${LOAI_VIEC.suaNuoc}', 'Sửa nước', '${NGUOI.chu}', '${CTY}', true), ('${LOAI_VIEC.thayDen}', 'Thay bóng đèn', '${NGUOI.chu}', '${CTY}', false),
  ('${LOAI_VIEC.tamTru}', 'Đăng ký tạm trú', '${NGUOI.chu}', '${CTY}', false), ('${LOAI_VIEC.cuaCtyKhac}', 'Sửa nước', '${NGUOI.ngoai}', '${CTY_KHAC}', true);
INSERT INTO public.material_categories (id, user_id, name, organization_id) VALUES ('${NHOM.nuoc}', '${NGUOI.chu}', 'Đồ nước', '${CTY}'), ('${NHOM.cuaCtyKhac}', '${NGUOI.ngoai}', 'Đồ nước', '${CTY_KHAC}');
INSERT INTO public.materials (id, user_id, code, name, unit, category_id, organization_id, deleted_at) VALUES
  ('${MON.xa}', '${NGUOI.chu}', 'VT-1', 'Bộ xả bồn rửa chén', 'bộ', '${NHOM.nuoc}', '${CTY}', NULL),
  ('${MON.sen}', '${NGUOI.chu}', 'VT-2', 'Dây sen', 'cái', '${NHOM.nuoc}', '${CTY}', NULL),
  ('${MON.oCam}', '${NGUOI.chu}', 'VT-3', 'Ổ cắm đôi', 'cái', NULL, '${CTY}', NULL),
  ('${MON.daXoa}', '${NGUOI.chu}', 'VT-4', 'Món đã xoá', 'cái', NULL, '${CTY}', now()),
  ('${MON.cuaCtyKhac}', '${NGUOI.ngoai}', 'VT-1', 'Bộ xả bồn rửa chén', 'bộ', NULL, '${CTY_KHAC}', NULL);
`;
}

export type Dong = Record<string, unknown>;
export interface Loi { code?: string; message: string }
export interface KetQua<T = Dong> { kq?: T; loi?: Loi }

export interface PhieuMoi {
  id?: string; code?: string; name?: string; type?: 'EXPENSE' | 'INCOME'; building_id?: string; room_id?: string | null; voucher_date?: string;
  total_amount?: number; approval_status?: string; notes?: string | null; attachments?: string[]; creator_name?: string | null; created_at?: string;
  user_id?: string; deleted?: boolean; organization_id?: string; loai?: string[];
}
export interface ViecMoi {
  id?: string; code?: string; title?: string; building_id?: string | null; room_id?: string | null; job_type_id?: string | null; status?: string;
  completion_time?: string | null; deadline?: string | null; created_at?: string; assignee_id?: string | null; assignee_name?: string | null; organization_id?: string;
}

/** Dòng nhập kho mặc định: một bộ xả, cất kho. */
export function dongNhap(them: Dong = {}): Dong {
  return { material_id: MON.xa, new_material: null, quantity: 1, line_total: 80_000, source_text: null, use: null, ...them };
}

let soMa = 1000;
/** Mã mới, không trùng, theo thứ tự tăng. */
export const maMoi = () => ma((soMa += 1));

export class MayChu {
  constructor(readonly db: PGlite) {}

  /** Chạy một ca trong giao dịch luôn lùi lại. */
  async ca<T>(viec: () => Promise<T>): Promise<T> {
    await this.db.exec('BEGIN');
    try { return await viec(); } finally { await this.db.exec('ROLLBACK'); }
  }

  /** Đọc hoặc ghi bằng quyền chủ database, để dựng dữ liệu và soi kết quả. */
  async dong<T = Dong>(sql: string, thamSo: unknown[] = []): Promise<T[]> {
    return (await this.db.query<T>(sql, thamSo)).rows;
  }

  async mot<T = Dong>(sql: string, thamSo: unknown[] = []): Promise<T> {
    return (await this.dong<T>(sql, thamSo))[0];
  }

  /** Một lệnh như web gọi: vai authenticated (null = khách chưa đăng nhập). Lỗi thì lùi đúng lệnh đó và trả `loi`. */
  async nhu<T = Dong>(nguoi: string | null, sql: string, thamSo: unknown[] = []): Promise<KetQua<T[]>> {
    await this.db.exec('SAVEPOINT goi');
    await this.db.exec(`SELECT set_config('thu.nguoi', '${nguoi ?? ''}', true); SET LOCAL ROLE ${nguoi ? 'authenticated' : 'anon'};`);
    try {
      const kq = await this.dong<T>(sql, thamSo);
      await this.db.exec("RESET ROLE; SELECT set_config('thu.nguoi', '', true); RELEASE SAVEPOINT goi");
      return { kq };
    } catch (e) {
      await this.db.exec("ROLLBACK TO SAVEPOINT goi; RELEASE SAVEPOINT goi; RESET ROLE; SELECT set_config('thu.nguoi', '', true)");
      const loi = e as Loi;
      return { loi: { code: loi.code, message: loi.message } };
    }
  }

  private async ham<T>(nguoi: string | null, sql: string, thamSo: unknown[]): Promise<KetQua<T>> {
    const { kq, loi } = await this.nhu<{ r: T }>(nguoi, sql, thamSo);
    return loi ? { loi } : { kq: kq?.[0]?.r };
  }

  /* Các hàm của luồng. Trả nguyên jsonb của máy chủ. */
  hop(nguoi: string | null, luaChon: { phieu?: string[] | null; viec?: string[] | null; tran?: number; cty?: string } = {}) {
    return this.ham<Dong>(nguoi, 'SELECT public.material_flow_inbox_v1($1::uuid, $2::uuid[], $3::uuid[], $4::int) AS r', [luaChon.cty ?? CTY, luaChon.phieu ?? null, luaChon.viec ?? null, luaChon.tran ?? 60]);
  }
  danhMuc(nguoi: string | null, cty: string = CTY) {
    return this.ham<Dong>(nguoi, 'SELECT public.material_match_data_v1($1::uuid) AS r', [cty]);
  }
  nhap(nguoi: string | null, p: unknown) {
    return this.ham<Dong>(nguoi, 'SELECT public.material_receive_voucher_v1($1::jsonb) AS r', [JSON.stringify(p)]);
  }
  go(nguoi: string | null, phieu: string, phieuNhap: string | null) {
    return this.ham<Dong>(nguoi, 'SELECT public.material_unreceive_voucher_v1($1::uuid, $2::uuid) AS r', [phieu, phieuNhap]);
  }
  traLoiViec(nguoi: string | null, p: unknown) {
    return this.ham<Dong>(nguoi, 'SELECT public.material_job_answer_v1($1::jsonb) AS r', [JSON.stringify(p)]);
  }
  quyet(nguoi: string | null, p: unknown) {
    return this.ham<Dong>(nguoi, 'SELECT public.material_flow_decide_v1($1::jsonb) AS r', [JSON.stringify(p)]);
  }
  luuAi(nguoi: string | null, phieu: string, khoa: string, ai: unknown, model = 'may-thu') {
    return this.ham<Dong>(nguoi, 'SELECT public.material_ai_save_v1($1::uuid, $2, $3::jsonb, $4) AS r', [phieu, khoa, JSON.stringify(ai), model]);
  }
  caiDat(nguoi: string | null, cty: string = CTY) {
    return this.ham<Dong>(nguoi, 'SELECT public.material_flow_settings_v1($1::uuid) AS r', [cty]);
  }
  luuCaiDat(nguoi: string | null, tuNgay: string | null, loaiChi: string[], loaiViec: string[], cty: string = CTY) {
    return this.ham<Dong>(nguoi, 'SELECT public.material_flow_settings_save_v1($1::uuid, $2::date, $3::uuid[], $4::uuid[]) AS r', [cty, tuNgay, loaiChi, loaiViec]);
  }

  /* Dựng dữ liệu của một ca. */
  async phieu(them: PhieuMoi = {}): Promise<string> {
    const id = them.id ?? maMoi();
    const p = { code: `PC${id.slice(-6)}`, name: 'mua bộ xả bồn rửa chén G03-12AB', type: 'EXPENSE', building_id: TOA.ab, room_id: PHONG.g03 as string | null, voucher_date: '2027-01-05', total_amount: 80_000, approval_status: 'APPROVED', notes: null as string | null, attachments: [] as string[], creator_name: 'Người Lập' as string | null, created_at: '2027-01-05T03:00:00Z', user_id: NGUOI.chu as string, deleted: false, organization_id: CTY, loai: [LOAI_CHI.dienNuoc] as string[], ...them };
    await this.dong(`INSERT INTO public.income_expenses (id, user_id, code, type, name, building_id, room_id, voucher_date, total_amount, approval_status, notes, attachments, creator_name, created_at, deleted_at, organization_id)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13, $14::timestamptz, CASE WHEN $15::boolean THEN now() END, $16)`,
    [id, p.user_id, p.code, p.type, p.name, p.building_id, p.room_id, p.voucher_date, p.total_amount, p.approval_status, p.notes, JSON.stringify(p.attachments), p.creator_name, p.created_at, p.deleted, p.organization_id]);
    for (const loai of p.loai) {
      await this.dong('INSERT INTO public.income_expense_items (income_expense_id, income_expense_type_id, unit_price, amount, organization_id) VALUES ($1, $2, $3, $3, $4)', [id, loai, p.total_amount / p.loai.length, p.organization_id]);
    }
    return id;
  }

  async viec(them: ViecMoi = {}): Promise<string> {
    const id = them.id ?? maMoi();
    const v = { code: `CV${id.slice(-6)}`, title: 'thay bộ xả bồn rửa chén', building_id: TOA.ab as string | null, room_id: PHONG.g03 as string | null, job_type_id: LOAI_VIEC.suaNuoc as string | null, status: 'COMPLETED', completion_time: '2027-01-06T04:00:00Z' as string | null, deadline: null as string | null, created_at: '2027-01-04T02:00:00Z', assignee_id: NGUOI.tho as string | null, assignee_name: null as string | null, organization_id: CTY, ...them };
    await this.dong(`INSERT INTO public.jobs (id, user_id, code, title, building_id, room_id, job_type_id, status, completion_time, deadline, created_at, assignee_id, assignee_name, organization_id)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::timestamptz, $10::timestamptz, $11::timestamptz, $12, $13, $14)`,
    [id, NGUOI.chu, v.code, v.title, v.building_id, v.room_id, v.job_type_id, v.status, v.completion_time, v.deadline, v.created_at, v.assignee_id, v.assignee_name, v.organization_id]);
    return id;
  }

  /** Phiếu xuất ghi tay cho một việc (hoặc không kèm việc). */
  async xuat(viec: string | null, mon: Array<[string, number, number?]>, them: { usage_date?: string; notes?: string | null; building_id?: string | null; room_id?: string | null } = {}): Promise<string> {
    const id = maMoi();
    await this.dong('INSERT INTO public.material_usages (id, user_id, job_id, usage_date, notes, organization_id) VALUES ($1, $2, $3, $4, $5, $6)', [id, NGUOI.chu, viec, them.usage_date ?? '2027-01-06', them.notes ?? null, CTY]);
    if (them.building_id !== undefined || them.room_id !== undefined) {
      await this.dong('UPDATE public.material_usages SET building_id = $2, room_id = $3 WHERE id = $1', [id, them.building_id ?? null, them.room_id ?? null]);
    }
    for (const [vatTu, so, gia] of mon) {
      await this.dong('INSERT INTO public.material_usage_items (usage_id, material_id, quantity, unit_cost_at_usage, organization_id) VALUES ($1, $2, $3, $4, $5)', [id, vatTu, so, gia ?? 0, CTY]);
    }
    return id;
  }

  /** Lời gọi nhập kho cho một phiếu, số tiền tự khớp khi không ghi đè. */
  async loiGoiNhap(phieu: string, dong: Dong[], them: Dong = {}): Promise<Dong> {
    const { total_amount } = await this.mot<{ total_amount: string }>('SELECT total_amount FROM public.income_expenses WHERE id = $1', [phieu]);
    return { request_id: maMoi(), voucher_id: phieu, expected_total: Number(total_amount), expected_purchase_id: null, purchase_date: '2027-01-05', vendor_name: null, notes: null, outside_amount: 0, lines: dong, ...them };
  }

  /** Người dùng sửa số ngay ở phiếu xuất của việc, qua đúng hàm mà màn đang chạy gọi. */
  async suaTay(viec: string, mon: Array<[string, number]>): Promise<void> {
    const dong = mon.map(([material_id, quantity]) => ({ material_id, quantity, unit_cost_at_usage: 0 }));
    const { loi } = await this.nhu(NGUOI.chu, "SELECT public.save_job_material_usage_v1($1, '2027-01-06', NULL, $2::jsonb)", [viec, JSON.stringify(dong)]);
    if (loi) throw new Error(loi.message);
  }
  async ton(mon: string): Promise<number> {
    return Number((await this.mot<{ on_hand: string }>('SELECT on_hand FROM public.materials WHERE id = $1', [mon])).on_hand);
  }

  /** Vật tư đã ghi của một việc, gộp theo món. */
  async daDung(viec: string): Promise<Record<string, number>> {
    const dong = await this.dong<{ material_id: string; so: string }>('SELECT i.material_id, sum(i.quantity) AS so FROM public.material_usages u JOIN public.material_usage_items i ON i.usage_id = u.id WHERE u.job_id = $1 GROUP BY 1', [viec]);
    return Object.fromEntries(dong.map((d) => [d.material_id, Number(d.so)]));
  }

  /** Dấu của bảng tiền và bảng việc: luồng kho không được đổi một chữ nào ở đó. */
  async dauTienVaViec(): Promise<string> {
    return (await this.mot<{ dau: string }>(`SELECT md5(concat(
      (SELECT string_agg(x::text, '|' ORDER BY x.id) FROM public.income_expenses x), (SELECT string_agg(x::text, '|' ORDER BY x.id) FROM public.income_expense_items x),
      (SELECT string_agg(x::text, '|' ORDER BY x.id) FROM public.jobs x))) AS dau`)).dau;
  }

  /** Dấu của toàn bộ kho, để biết một lần bị từ chối có để lại gì không. */
  async dauKho(): Promise<string> {
    return (await this.mot<{ dau: string }>(`SELECT md5(concat(
      (SELECT string_agg(concat_ws(',', x.id, x.name, x.on_hand, x.avg_unit_cost, x.deleted_at), '|' ORDER BY x.id) FROM public.materials x),
      (SELECT string_agg(concat_ws(',', x.id, x.purchase_date, x.total, x.notes, x.income_expense_id, x.outside_amount, x.request_id), '|' ORDER BY x.id) FROM public.material_purchases x),
      (SELECT string_agg(concat_ws(',', x.id, x.purchase_id, x.material_id, x.quantity, x.unit_price, x.used_usage_id, x.used_quantity, x.used_added), '|' ORDER BY x.id) FROM public.material_purchase_items x),
      (SELECT string_agg(concat_ws(',', x.id, x.job_id, x.usage_date, x.notes), '|' ORDER BY x.id) FROM public.material_usages x),
      (SELECT string_agg(concat_ws(',', x.id, x.usage_id, x.material_id, x.quantity, x.unit_cost_at_usage), '|' ORDER BY x.id) FROM public.material_usage_items x),
      (SELECT string_agg(concat_ws(',', x.alias_norm, x.material_id, x.hits), '|' ORDER BY x.alias_norm) FROM public.material_aliases x),
      (SELECT string_agg(concat_ws(',', x.income_expense_id, x.job_id, x.state, x.draft, x.expected_on), '|' ORDER BY x.id) FROM public.material_flow_reviews x))) AS dau`)).dau;
  }

  /** Khoá tư vấn đang giữ trong giao dịch này có gồm khoá của chuỗi `khoa` không. */
  async dangGiuKhoa(khoa: string): Promise<boolean> {
    return (await this.mot<{ co: boolean }>(`SELECT EXISTS (SELECT 1 FROM pg_locks l WHERE l.locktype = 'advisory' AND l.granted AND l.objsubid = 1
      AND ((l.classid::bigint << 32) | l.objid::bigint) = hashtextextended($1, 0)) AS co`, [khoa])).co;
  }
}

/** Dựng máy chủ thử. `dungMigration: false` để tự áp migration trong bài. */
export async function moMayChu({ dungMigration = true }: { dungMigration?: boolean } = {}): Promise<MayChu> {
  const db = new PGlite();
  const buoc = async (nhan: string, sql: string) => {
    try { await db.exec(sql); } catch (e) { throw new Error(`Dựng máy chủ thử, bước «${nhan}»: ${(e as Error).message}`); }
  };
  await buoc('vai và lược đồ', `
    CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
    CREATE SCHEMA auth; CREATE SCHEMA app_private; CREATE SCHEMA thu;
    GRANT USAGE ON SCHEMA public, auth TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
    CREATE TABLE auth.users (id uuid PRIMARY KEY, email text);
    CREATE TABLE thu.quyen (user_id uuid NOT NULL, ma text NOT NULL);
    CREATE TABLE thu.toa (user_id uuid NOT NULL, building_id uuid NOT NULL);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('thu.nguoi', true), '')::uuid $$;
    GRANT EXECUTE ON FUNCTION auth.uid() TO anon, authenticated, service_role;`);
  await buoc('bảng', BANG);
  await buoc('hàm hỏi quyền (giả)', `
    CREATE FUNCTION app_private.has_any_scope_v3(p_permission_key text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS
      $$ SELECT EXISTS (SELECT 1 FROM thu.quyen q WHERE q.user_id = auth.uid() AND q.ma = p_permission_key) $$;
    CREATE FUNCTION app_private.buildings_for_v3(p_permission_key text) RETURNS uuid[] LANGUAGE sql STABLE SECURITY DEFINER AS
      $$ SELECT coalesce(array_agg(t.building_id), '{}') FROM thu.toa t WHERE t.user_id = auth.uid() $$;`);
  for (const ten of HAM_THAT) await buoc(ten, thanHamSong(ten, { truoc: MIGRATION }).sql);
  // Quyền gọi các hàm có sẵn như trên database: chỉ postgres và authenticated.
  await buoc('quyền hàm', ['public.save_job_material_usage_v1(uuid,date,text,jsonb)', 'public.replace_material_purchase_v1(uuid,date,uuid,text,jsonb)']
    .map((h) => `REVOKE ALL ON FUNCTION ${h} FROM PUBLIC, anon, service_role; GRANT EXECUTE ON FUNCTION ${h} TO authenticated;`).join('\n'));
  await buoc('trigger', TRIGGER);
  await buoc('dữ liệu gốc', duLieuGoc());
  await buoc('RLS', [...BANG_KHO, ...BANG_KHAC].map((b) => `ALTER TABLE public.${b} ENABLE ROW LEVEL SECURITY;`).join('\n') + chinhSach());
  await buoc('quyền bảng tiền', `
    REVOKE ALL ON public.income_expenses, public.income_expense_items, public.organizations, public.organization_memberships FROM anon, authenticated;
    GRANT SELECT ON public.income_expenses, public.income_expense_items, public.organizations, public.organization_memberships TO authenticated;`);
  // Mỗi ca là một giao dịch nên now() đứng yên; trên database mỗi lần nhập kho là một giao dịch, phiếu mua sau có giờ sau.
  await buoc('giờ lập phiếu nhập', 'ALTER TABLE public.material_purchases ALTER COLUMN created_at SET DEFAULT clock_timestamp()');
  if (dungMigration) await buoc(MIGRATION, migrationSql);
  return new MayChu(db);
}
