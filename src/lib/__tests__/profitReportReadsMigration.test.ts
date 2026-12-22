import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseAccrualMonthVouchers, parseProfitReportRooms } from "@/lib/profitReportReads";
import { docMigration, trichHam } from "./fixtures/notificationPipelineDb";

/**
 * Migration 20261222172435: năm lệnh ĐỌC gộp của Báo cáo Lợi Nhuận.
 *
 * Chạy thật trên PostgreSQL nhúng, migration hai lượt, vai authenticated / anon, RLS theo công ty và toà. Hàm đọc chi tiết phiếu là bản
 * thật (20260928091816). Phần tách tiền hoá đơn của cùng migration do quyetToanVanHanhMigration.test.ts chạy trên dữ liệu quyết toán.
 * Mọi con số là giả.
 */
const M = "supabase/migrations/";
const sql = docMigration(`${M}20261222172435_bao_cao_loi_nhuan_doc_gop.sql`);
const u = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [ORG, ORG_B, CHU, QUAN_LY, CHU_B] = [1, 2, 3, 4, 5].map(u);
const [TOA_1, TOA_2, TOA_B] = [11, 12, 13].map(u);
const [P1, P2, P3, PB] = [21, 22, 23, 24].map(u);
const [C1, C2, C3, CB, C_NHAP] = [31, 32, 33, 34, 35].map(u);
const [HD, HD_TRUOC, HD_HUY, HD_B] = [41, 42, 43, 44].map(u);
const [LOAI, LOAI_COC, LOAI_B] = [51, 52, 53].map(u);
const [BT, BT_B] = [61, 62].map(u);
const V = (n: number) => u(100 + n);
const db = new PGlite();

type Json = Record<string, unknown>;
const rows = async <T = Json>(q: string, p: unknown[] = []) => (await db.query<T>(q, p)).rows;
/** Chạy như PostgREST trong giao dịch riêng rồi lùi. */
async function vai<T>(uid: string | null, fn: () => Promise<T>): Promise<T> {
  await db.exec("BEGIN");
  try {
    await db.query("SELECT set_config('test.actor',$1,true)", [uid ?? ""]);
    await db.exec(`SET LOCAL ROLE ${uid ? "authenticated" : "anon"}`);
    return await fn();
  } finally { await db.exec("ROLLBACK"); }
}
const goi = <T = Json>(uid: string | null, cau: string, p: unknown[] = []) => vai(uid, async () => (await rows<{ r: T }>(`SELECT ${cau} AS r`, p))[0].r);
const ma = (p: Promise<unknown>) => p.then(() => null, (e: { code?: string }) => e.code ?? String(e));
const thang = (uid: string, them = "") => goi(uid, `public.profit_report_month_rows_v1('2026-09'${them})`);
const nhanh = (d: unknown) => Object.fromEntries(parseAccrualMonthVouchers(d, "2026-09").map((v) => [Number(v.id.slice(-3)) - 100, v.branch]));

beforeAll(async () => {
  await db.exec(`
    CREATE ROLE authenticated; CREATE ROLE anon; CREATE ROLE service_role; CREATE ROLE ie_detail_reader; GRANT authenticated TO ie_detail_reader;
    CREATE SCHEMA auth; CREATE SCHEMA app_private; GRANT USAGE ON SCHEMA public, auth, app_private TO authenticated, anon, ie_detail_reader;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.actor',true),'')::uuid $$;
    CREATE TABLE buildings(id uuid PRIMARY KEY, organization_id uuid, name text);
    -- Chủ thấy mọi toà của công ty mình; quản lý chỉ thấy toà 1.
    CREATE FUNCTION public.can_access_building(b uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
      SELECT CASE auth.uid() WHEN '${QUAN_LY}'::uuid THEN b = '${TOA_1}'::uuid
        ELSE EXISTS (SELECT 1 FROM buildings x WHERE x.id = b AND x.organization_id = CASE auth.uid() WHEN '${CHU}'::uuid THEN '${ORG}'::uuid WHEN '${CHU_B}'::uuid THEN '${ORG_B}'::uuid END) END $$;
    CREATE TABLE rooms(id uuid PRIMARY KEY, building_id uuid, name text, status text, deleted_at timestamptz);
    CREATE TABLE contracts(id uuid PRIMARY KEY, organization_id uuid, room_id uuid, contract_number text, status text, start_date date, signed_date date, start_billing_date date,
      end_date date, actual_end_date date, total_deposit numeric DEFAULT 0, deposit_paid numeric DEFAULT 0, deleted_at timestamptz);
    CREATE TABLE invoices(id uuid PRIMARY KEY, organization_id uuid, contract_id uuid, building_id uuid, billing_month text, status text, kind text, notes text, issue_date date, due_date date,
      total_amount numeric, paid_amount numeric, remaining_amount numeric, discount_amount numeric DEFAULT 0, previous_debt numeric DEFAULT 0, deleted_at timestamptz);
    CREATE FUNCTION public.is_overdue(public.invoices) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT $1.due_date < date '2026-09-20' $$;
    CREATE TABLE services(id uuid PRIMARY KEY, name text);
    CREATE TABLE invoice_items(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), invoice_id uuid, service_id uuid, type text, description text, from_date date, to_date date, amount numeric, accounting_class text);
    CREATE TABLE contract_terminations(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), contract_id uuid, termination_type text, termination_date date, actual_move_out_date date, status text);
    CREATE TABLE contract_transfers(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), old_room_id uuid, transfer_type text, transfer_date date, status text);
    CREATE TABLE income_expense_types(id uuid PRIMARY KEY, organization_id uuid, name text, category text, is_deposit boolean);
    CREATE TABLE income_expenses(id uuid PRIMARY KEY, organization_id uuid, building_id uuid, room_id uuid, contract_id uuid, invoice_id uuid, code text, name text, type text, voucher_date date,
      approval_status text DEFAULT 'APPROVED', posting_status text, active_posting_id_v2 uuid, business_result_accounting boolean, commission_kind text, system_source text,
      has_restricted_item boolean DEFAULT false, total_amount numeric, kqkd_amount numeric, deleted_at timestamptz);
    CREATE TABLE income_expense_items(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), income_expense_id uuid, organization_id uuid, income_expense_type_id uuid, quantity numeric DEFAULT 1,
      unit_price numeric, amount numeric, accounting_class text DEFAULT 'PNL', start_date date, end_date date);
    CREATE TABLE income_expense_postings(id uuid PRIMARY KEY, organization_id uuid, posted_on date);
    -- Các hàm thống kê mà gói kiểm chứng gọi lại: bản giả ghi lại tham số nhận được.
    CREATE FUNCTION public.get_income_expense_layer_stats(p_building_ids uuid[] DEFAULT NULL, p_type text DEFAULT NULL, p_start_date date DEFAULT NULL, p_end_date date DEFAULT NULL,
      p_internal_sources text[] DEFAULT NULL, p_approval text DEFAULT NULL, p_kqkd_only boolean DEFAULT false) RETURNS TABLE(goi jsonb, so integer) LANGUAGE sql STABLE AS $$
      SELECT jsonb_build_object('b', p_building_ids, 't', p_type, 'tu', p_start_date, 'den', p_end_date, 'n', p_internal_sources, 'd', p_approval, 'k', p_kqkd_only), 7 $$;
    CREATE FUNCTION public.fa_monthly_pnl_accrual(p_start_date date, p_end_date date, p_building_ids uuid[]) RETURNS TABLE(tu date, den date) LANGUAGE sql STABLE AS $$ SELECT p_start_date, p_end_date $$;
    CREATE FUNCTION public.get_invoice_statistics_v2(p_billing_month text, p_building_ids uuid[]) RETURNS TABLE(ky text, toa uuid[]) LANGUAGE sql STABLE AS $$ SELECT p_billing_month, p_building_ids $$;
    CREATE FUNCTION public.get_my_permissions_v2(p_org uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$
      SELECT '{"contracts":{"view":{"org_wide":true},"edit":{"org_wide":true}},"buildings":{"view":{"org_wide":true}},"income_expenses":{"view":{"org_wide":false}},"khac":{"bi_mat":true}}'::jsonb $$;
    CREATE FUNCTION public.can_view_restricted_ie() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT auth.uid() <> '${QUAN_LY}'::uuid $$;
    CREATE FUNCTION public.list_contract_commission_followups_v2(p_organization_id uuid, p_contract_ids uuid[], p_kind text, p_limit integer, p_offset integer, p_unresolved_only boolean) RETURNS jsonb
      LANGUAGE sql STABLE AS $$ SELECT jsonb_build_object('ids', p_contract_ids, 'kind', p_kind, 'limit', p_limit) $$;
    -- Hai hàm thuần của phần tách tiền: chỉ cần có mặt để migration tạo được.
    CREATE FUNCTION public.invoice_item_column_v1(text, text, text) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT $1 $$;
    CREATE FUNCTION public.invoice_amount_split_v1(numeric, numeric, numeric, numeric, numeric, numeric, numeric, numeric, numeric, numeric) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$ SELECT '{}'::jsonb $$;

    INSERT INTO buildings VALUES ('${TOA_1}','${ORG}','Toà Một'), ('${TOA_2}','${ORG}','Toà Hai'), ('${TOA_B}','${ORG_B}','Toà Bê');
    INSERT INTO rooms(id, building_id, name, status) VALUES ('${P1}','${TOA_1}','101','OCCUPIED'), ('${P2}','${TOA_1}','102','AVAILABLE'), ('${P3}','${TOA_2}','201','OCCUPIED'), ('${PB}','${TOA_B}','B1','OCCUPIED');
    INSERT INTO rooms(id, building_id, name, status, deleted_at) VALUES ('${u(29)}','${TOA_1}','đã xoá','AVAILABLE',now());
    INSERT INTO contracts(id, organization_id, room_id, contract_number, status, start_date, signed_date, start_billing_date, end_date) VALUES
      ('${C1}','${ORG}','${P1}','HD1','ACTIVE','2026-09-05','2026-09-01','2026-09-05','2027-09-04'), ('${C2}','${ORG}','${P2}','HD2','TERMINATED','2026-01-01',null,'2026-01-01','2026-09-10'),
      ('${C3}','${ORG}','${P3}','HD3','ACTIVE','2026-09-30',null,'2026-09-30','2027-09-29'), ('${CB}','${ORG_B}','${PB}','HDB','ACTIVE','2026-09-05',null,'2026-09-05','2027-09-04'),
      ('${C_NHAP}','${ORG}','${P2}','NHAP','DRAFT','2026-09-06',null,null,'2027-09-05');
    INSERT INTO contract_terminations(contract_id, termination_type, termination_date, status) VALUES ('${C2}','NORMAL','2026-09-10','COMPLETED'), ('${C1}','NORMAL','2026-09-30','DRAFT');
    INSERT INTO contract_transfers(old_room_id, transfer_type, transfer_date, status) VALUES ('${P2}','ROOM','2026-09-02','COMPLETED'), ('${P1}','ROOM','2026-09-02','DRAFT');
    INSERT INTO invoices(id, organization_id, contract_id, building_id, billing_month, status, kind, issue_date, due_date, total_amount, paid_amount, remaining_amount) VALUES
      ('${HD}','${ORG}','${C1}','${TOA_1}','2026-09','PARTIAL','MONTHLY','2026-09-05','2026-09-10',700,500,200), ('${HD_TRUOC}','${ORG}','${C2}','${TOA_1}','2026-08','PAID','MONTHLY','2026-08-01','2026-08-10',300,300,0),
      ('${HD_HUY}','${ORG}','${C2}','${TOA_1}','2026-09','CANCELLED','MONTHLY','2026-09-01','2026-09-10',900,0,900), ('${HD_B}','${ORG_B}','${CB}','${TOA_B}','2026-09','PAID','MONTHLY','2026-09-01','2026-09-10',50,50,0);
    INSERT INTO invoice_items(invoice_id, type, description, from_date, to_date, amount) VALUES ('${HD}','RENT','Tiền phòng','2026-09-05','2026-09-30',600), ('${HD}','OTHER','Tiền cọc',null,null,100);
    INSERT INTO income_expense_types VALUES ('${LOAI}','${ORG}','Sửa chữa','Khác',false), ('${LOAI_COC}','${ORG}','Tiền cọc','Cọc',true), ('${LOAI_B}','${ORG_B}','Thu B','Khác',false);
    INSERT INTO income_expense_postings VALUES ('${BT}','${ORG}','2026-10-02'), ('${BT_B}','${ORG_B}','2026-10-02');
  `);
  const phieu = async (n: number, c: Json, muc: (Json | null)[] = [{}]) => {
    const p: Json = { id: V(n), organization_id: ORG, building_id: TOA_1, code: `P${n}`, name: `Phiếu ${n}`, type: "EXPENSE", voucher_date: "2026-09-15", total_amount: 100, ...c };
    const k = Object.keys(p);
    await db.query(`INSERT INTO income_expenses(${k}) VALUES (${k.map((_, i) => `$${i + 1}`)})`, Object.values(p));
    for (const m of muc) {
      const i: Json = { income_expense_id: V(n), organization_id: p.organization_id, income_expense_type_id: p.organization_id === ORG_B ? LOAI_B : LOAI, unit_price: 100, amount: 100, ...m };
      const ik = Object.keys(i);
      await db.query(`INSERT INTO income_expense_items(${ik}) VALUES (${ik.map((_, j) => `$${j + 1}`)})`, Object.values(i));
    }
  };
  const ky = (tu: string, den: string) => ({ start_date: tu, end_date: den });
  await phieu(1, { type: "INCOME", invoice_id: HD, room_id: P1, voucher_date: "2026-10-03" });                 // theo tháng hoá đơn, ngày phiếu tháng sau
  await phieu(2, { type: "INCOME", invoice_id: HD_TRUOC, voucher_date: "2026-09-10" });                        // hoá đơn tháng trước ⇒ không thuộc 09
  await phieu(3, { voucher_date: "2026-07-01" }, [ky("2026-07-01", "2026-12-31")]);                            // kỳ chạm tháng 09
  await phieu(4, { voucher_date: "2026-09-02" }, [{}]);                                                       // không kỳ, ngày phiếu trong tháng
  await phieu(5, { voucher_date: "2026-09-03" }, []);                                                         // trống hạng mục
  await phieu(6, { voucher_date: "2026-09-04" }, [ky("2026-11-01", "2026-11-30")]);                            // ngày trong tháng, kỳ tháng khác
  await phieu(7, { voucher_date: "2026-08-31" }, [{}]);                                                       // ngoài tháng
  await phieu(8, { approval_status: "UNAPPROVED" });
  await phieu(9, { approval_status: "CANCELLED" });
  await phieu(10, { business_result_accounting: false });
  await phieu(11, { deleted_at: "2026-09-16" });
  await phieu(12, { building_id: TOA_2, room_id: P3 });
  await phieu(13, { organization_id: ORG_B, building_id: TOA_B });
  // Hoa hồng: gắn hợp đồng (mọi kỳ), cùng phòng chưa gắn, thu, và của công ty khác.
  await phieu(20, { contract_id: C1, commission_kind: "broker", voucher_date: "2026-01-02", posting_status: "POSTED", active_posting_id_v2: BT }, [{}, {}]);
  await phieu(21, { room_id: P1, commission_kind: "broker", voucher_date: "2026-01-03" });
  await phieu(22, { type: "INCOME", contract_id: C1, voucher_date: "2026-01-04" });
  await phieu(23, { organization_id: ORG_B, building_id: TOA_B, contract_id: CB, voucher_date: "2026-01-05", posting_status: "POSTED", active_posting_id_v2: BT_B });
  await phieu(24, { contract_id: C2, voucher_date: "2026-01-06" });
  await db.exec(`
    GRANT SELECT ON ALL TABLES IN SCHEMA public TO authenticated;
    ${["income_expenses", "invoices"].map((t) => `ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY; CREATE POLICY p ON ${t} FOR SELECT TO authenticated USING (public.can_access_building(building_id));`).join("\n")}
    ALTER TABLE buildings ENABLE ROW LEVEL SECURITY; CREATE POLICY p ON buildings FOR SELECT TO authenticated USING (public.can_access_building(id));
    ALTER TABLE rooms ENABLE ROW LEVEL SECURITY; CREATE POLICY p ON rooms FOR SELECT TO authenticated USING (public.can_access_building(building_id));
    ALTER TABLE contracts ENABLE ROW LEVEL SECURITY; CREATE POLICY p ON contracts FOR SELECT TO authenticated USING (EXISTS (SELECT 1 FROM rooms r WHERE r.id = room_id));
    ALTER TABLE invoice_items ENABLE ROW LEVEL SECURITY; CREATE POLICY p ON invoice_items FOR SELECT TO authenticated USING (EXISTS (SELECT 1 FROM invoices i WHERE i.id = invoice_id));
    ALTER TABLE income_expense_items ENABLE ROW LEVEL SECURITY; CREATE POLICY p ON income_expense_items FOR SELECT TO authenticated USING (EXISTS (SELECT 1 FROM income_expenses v WHERE v.id = income_expense_id));
    ${trichHam(`${M}20260928091816_align_voucher_detail_read.sql`, "app_private.ie_detail_metadata_v1")}
    ${trichHam(`${M}20260928091816_align_voucher_detail_read.sql`, "public.read_income_expense_details_v1")}
    GRANT CREATE ON SCHEMA public TO ie_detail_reader; ALTER FUNCTION public.read_income_expense_details_v1(uuid,uuid[]) OWNER TO ie_detail_reader; REVOKE CREATE ON SCHEMA public FROM ie_detail_reader;
  `);
  await db.exec(sql);
  await db.exec(sql);
}, 60000);
afterAll(() => db.close());

describe("quyền", () => {
  it("mọi hàm là INVOKER, chỉ người đăng nhập chạy được", async () => {
    const ds = await rows<{ proname: string; prosecdef: boolean; provolatile: string; khach: boolean; may: boolean; nguoi: boolean }>(`
      SELECT p.proname, p.prosecdef, p.provolatile, has_function_privilege('anon', p.oid, 'EXECUTE') khach, has_function_privilege('service_role', p.oid, 'EXECUTE') may,
             has_function_privilege('authenticated', p.oid, 'EXECUTE') nguoi FROM pg_proc p
       WHERE p.pronamespace = 'public'::regnamespace AND p.proname ~ '^(profit_|income_vouchers?_splittable|invoice_amount_(columns|parts))' ORDER BY 1`);
    expect(ds).toHaveLength(10);
    for (const h of ds) expect(h).toMatchObject({ prosecdef: false, provolatile: "s", khach: false, may: false, nguoi: true });
  });

  it.each([
    "profit_report_month_rows_v1('2026-09')", `profit_report_invoices_v1('${ORG}','2026-09')`, "profit_report_verification_v1('2026-09','{}')",
    "profit_report_rooms_v1('2026-09-30')", `profit_commission_checks_read_v1('${ORG}',ARRAY['${TOA_1}']::uuid[],'2026-09')`,
  ])("khách không gọi được %s", async (cau) => {
    expect(await ma(goi(null, `public.${cau}`))).toBe("42501");
  });

  it.each([
    "profit_report_month_rows_v1('2026-13')", "profit_report_month_rows_v1(null)", "profit_report_invoices_v1()", `profit_report_invoices_v1(null,'2026-09')`,
    `profit_report_invoices_v1('${ORG}','2026-09',ARRAY['${HD}']::uuid[])`, "profit_report_verification_v1('09-2026','{}')", "profit_report_rooms_v1(null)",
    `profit_commission_checks_read_v1('${ORG}','{}','2026-09')`, `profit_commission_checks_read_v1(null,ARRAY['${TOA_1}']::uuid[],'2026-09')`,
  ])("đầu vào sai bị từ chối: %s", async (cau) => {
    expect(await ma(goi(CHU, `public.${cau}`))).toBe("22023");
  });
});

describe("phiếu của tháng", () => {
  it("xếp đúng nhánh: theo tháng hoá đơn, theo kỳ, chỉ theo ngày phiếu; bỏ phiếu ngoài tháng, đã xoá, công ty khác", async () => {
    expect(nhanh(await thang(CHU))).toEqual({ 1: "INVOICE", 3: "PERIOD", 4: "PERIOD", 5: "DATED", 6: "DATED", 8: "PERIOD", 9: "PERIOD", 10: "PERIOD", 12: "PERIOD" });
  });

  it("chi tiết đủ để web tính: tên toà, tên phòng, hạng mục, số tiền", async () => {
    const v = parseAccrualMonthVouchers(await thang(CHU), "2026-09").find((x) => x.id === V(1))!;
    expect(v).toMatchObject({ building_name: "Toà Một", room_name: "101", invoice_id: HD, total_amount: 100, expected_item_count: 1 });
    expect(v.items).toEqual([expect.objectContaining({ type_name: "Sửa chữa", category: "Khác", is_deposit: false, accounting_class: "PNL", amount: 100, quantity: 1, unit_price: 100 })]);
  });

  it("bộ lọc trạng thái, KQKD, loại, toà, phòng", async () => {
    const co = async (them: string) => Object.keys(nhanh(await thang(CHU, them))).map(Number);
    expect(await co(", p_approval => 'ALL_ACTIVE'")).toEqual([1, 3, 4, 5, 6, 8, 10, 12]);
    expect(await co(", p_approval => 'APPROVED'")).toEqual([1, 3, 4, 5, 6, 10, 12]);
    expect(await co(", p_approval => 'CANCELLED'")).toEqual([9]);
    expect(await co(", p_approval => 'ALL_ACTIVE', p_business_result_only => true")).toEqual([1, 3, 4, 5, 6, 8, 12]);
    expect(await co(", p_type => 'INCOME'")).toEqual([1]);
    expect(await co(`, p_building_ids => ARRAY['${TOA_2}']::uuid[]`)).toEqual([12]);
    expect(await co(`, p_room_ids => ARRAY['${P1}']::uuid[]`)).toEqual([1]);
    expect(await co(", p_building_ids => '{}'")).toEqual(await co(""));
    expect(await co(", p_building_ids => ARRAY['00000000-0000-0000-0000-000000000000']::uuid[]")).toEqual([]);
  });

  it("quản lý một toà không thấy toà khác; công ty khác chỉ thấy phiếu của mình", async () => {
    expect(Object.keys(nhanh(await thang(QUAN_LY)))).not.toContain("12");
    expect(nhanh(await thang(CHU_B))).toEqual({ 13: "PERIOD" });
  });

  it("nhiều hơn một lô 200 phiếu vẫn đủ", async () => {
    await db.exec("BEGIN");
    try {
      await db.exec(`INSERT INTO income_expenses(id, organization_id, building_id, name, type, voucher_date, total_amount)
        SELECT ('00000000-0000-4000-9000-'||lpad(g::text,12,'0'))::uuid, '${ORG}', '${TOA_1}', 'x', 'EXPENSE', '2026-09-09', 1 FROM generate_series(1,450) g`);
      await db.query("SELECT set_config('test.actor',$1,true)", [CHU]);
      await db.exec("SET LOCAL ROLE authenticated");
      const [{ r }] = await rows<{ r: unknown }>("SELECT public.profit_report_month_rows_v1('2026-09') r");
      expect(parseAccrualMonthVouchers(r, "2026-09")).toHaveLength(459);
    } finally { await db.exec("ROLLBACK"); }
  });

  it("hạng mục bị RLS che thì báo thiếu, web dừng lại chứ không coi là phiếu trống hạng mục", async () => {
    await db.exec("BEGIN");
    try {
      await db.exec(`CREATE POLICY che ON income_expense_items AS RESTRICTIVE FOR SELECT TO authenticated USING (income_expense_id <> '${V(4)}')`);
      await db.query("SELECT set_config('test.actor',$1,true)", [CHU]);
      await db.exec("SET LOCAL ROLE authenticated");
      const [{ r }] = await rows<{ r: { rows: Json[] } }>("SELECT public.profit_report_month_rows_v1('2026-09') r");
      expect(r.rows.find((v) => v.id === V(4))).toMatchObject({ items_complete: false, expected_item_count: 1, items: [] });
      expect(() => parseAccrualMonthVouchers(r, "2026-09")).toThrow("Không tải đủ chi tiết phiếu");
    } finally { await db.exec("ROLLBACK"); }
  });
});

describe("hoá đơn, phòng, kiểm chứng", () => {
  const hoaDon = (uid: string, cau: string) => goi<Json[]>(uid, `public.profit_report_invoices_v1(${cau})`);
  it("hoá đơn theo tháng của công ty, hoặc đúng danh sách id", async () => {
    const ds = await hoaDon(CHU, `'${ORG}','2026-09'`);
    expect(ds.map((x) => x.id)).toEqual([HD, HD_HUY]);
    expect(ds[0]).toMatchObject({ total_amount: 700, paid_amount: 500, remaining_amount: 200, contract: { id: C1, start_billing_date: "2026-09-05" } });
    expect((ds[0].invoice_items as Json[]).map((x) => [x.type, x.amount])).toEqual([["RENT", 600], ["OTHER", 100]]);
    expect(ds[1].invoice_items).toEqual([]);
    expect((await hoaDon(CHU, `p_invoice_ids => ARRAY['${HD_TRUOC}','${HD_B}']::uuid[]`)).map((x) => x.id)).toEqual([HD_TRUOC]);
    expect(await hoaDon(CHU, `'${ORG_B}','2026-09'`)).toEqual([]);
  });

  it("phòng: bỏ phòng đã xoá, hoá đơn huỷ và kỳ khác, chuyển phòng nháp; gói hợp lệ với web", async () => {
    const d = parseProfitReportRooms(await goi(CHU, "public.profit_report_rooms_v1('2026-09-30')"));
    expect(d.rooms.map((r) => [r.id, r.building_name])).toEqual([[P1, "Toà Một"], [P2, "Toà Một"], [P3, "Toà Hai"]]);
    expect(d.contracts.map((c) => c.id)).toEqual([C1, C2, C3, C_NHAP]);
    expect(d.invoices.map((i) => [i.id, i.is_overdue])).toEqual([[HD, true]]);
    expect(d.terminations.map((t) => t.contract_id)).toEqual([C2]);
    expect(d.transfers.map((t) => t.old_room_id)).toEqual([P2]);
    const mot = parseProfitReportRooms(await goi(CHU, `public.profit_report_rooms_v1('2026-09-30', ARRAY['${TOA_2}']::uuid[])`));
    expect(mot.rooms.map((r) => r.id)).toEqual([P3]);
  });

  it("kiểm chứng gọi đúng các hàm thống kê, đúng kỳ và bộ lọc", async () => {
    const goiChung = { b: [TOA_1], t: "INCOME", tu: "2026-09-01", den: "2026-09-30", n: ["x"] };
    expect(await goi(CHU, `public.profit_report_verification_v1('2026-09', ARRAY['x'], ARRAY['${TOA_1}']::uuid[], 'INCOME')`)).toEqual({
      draft: { goi: { ...goiChung, d: "UNAPPROVED", k: false }, so: 7 }, approved: { goi: { ...goiChung, d: "APPROVED", k: false }, so: 7 },
      kqkd: { goi: { ...goiChung, d: "APPROVED", k: true }, so: 7 }, cancelled: { goi: { ...goiChung, d: "CANCELLED", k: true }, so: 7 },
      engine: [{ tu: "2026-09-01", den: "2026-09-30" }], invoice: { ky: "2026-09", toa: [TOA_1] },
    });
    const bo = async (kq: boolean, ky: boolean) => { const r = await goi(CHU, `public.profit_report_verification_v1('2026-09', '{}', p_pnl_only => ${kq}, p_accrual => ${ky})`); return [r.kqkd === null, r.engine === null]; };
    expect([await bo(true, false), await bo(false, true), await bo(false, false)]).toEqual([[false, true], [true, true], [true, true]]);
  });
});

describe("đối chiếu hoa hồng", () => {
  type HoaHong = { contracts: Json[]; vouchers: (Json & { items: Json[] })[]; followups: Json[]; postings: Json[]; permissions: Json; restricted: boolean };
  const doc = (uid: string, them = "", toa = `ARRAY['${TOA_1}','${TOA_2}']::uuid[]`) => goi<HoaHong>(uid, `public.profit_commission_checks_read_v1('${ORG}', ${toa}, '2026-09'${them})`);

  it("hợp đồng bắt đầu trong tháng, phiếu chi mọi kỳ của chúng và phiếu cùng phòng chưa gắn hợp đồng", async () => {
    const d = await doc(CHU);
    expect(d.contracts.map((c) => c.id)).toEqual([C1, C3]);
    expect(d.vouchers.map((v) => [v.id, v.contract_id])).toEqual([[V(12), null], [V(20), C1], [V(21), null]]);
    expect(d.vouchers[1].items).toHaveLength(2);
    expect(d.vouchers[1].items[0]).toMatchObject({ expense_type: { name: "Sửa chữa", category: "Khác", is_deposit: false } });
    expect(d.postings).toEqual([{ id: BT, posted_on: "2026-10-02" }]);
    expect(d.followups).toEqual([{ ids: [C1, C3], kind: "broker", limit: 100 }]);
  });

  it("chỉ trả ba quyền xem cần để kết luận, không lộ quyền khác", async () => {
    expect((await doc(CHU)).permissions).toEqual({ contracts: { view: { org_wide: true } }, buildings: { view: { org_wide: true } }, income_expenses: { view: { org_wide: false } } });
    expect((await doc(QUAN_LY)).restricted).toBe(false);
  });

  it("lọc theo phòng, theo một hợp đồng (mọi kỳ bắt đầu), theo toà", async () => {
    expect((await doc(CHU, `, '${P3}'`)).contracts.map((c) => c.id)).toEqual([C3]);
    expect((await doc(CHU, `, null, '${C2}'`)).contracts.map((c) => c.id)).toEqual([C2]);
    expect((await doc(CHU, "", `ARRAY['${TOA_2}']::uuid[]`)).contracts.map((c) => c.id)).toEqual([C3]);
    expect(await doc(CHU, `, null, '${C_NHAP}'`)).toMatchObject({ contracts: [], vouchers: [], followups: [], postings: [] });
  });

  it("quản lý một toà chỉ thấy toà mình; người công ty khác không thấy gì", async () => {
    expect((await doc(QUAN_LY)).contracts.map((c) => c.id)).toEqual([C1]);
    expect(await doc(CHU_B)).toMatchObject({ contracts: [], vouchers: [] });
  });

  it("không có quyền đọc bút toán thì ngày chi chưa rõ (null), phiếu vẫn còn", async () => {
    await db.exec("BEGIN");
    try {
      await db.exec("REVOKE SELECT ON income_expense_postings FROM authenticated");
      await db.query("SELECT set_config('test.actor',$1,true)", [CHU]);
      await db.exec("SET LOCAL ROLE authenticated");
      const [{ r }] = await rows<{ r: HoaHong }>(`SELECT public.profit_commission_checks_read_v1('${ORG}', ARRAY['${TOA_1}']::uuid[], '2026-09') r`);
      expect(r.postings).toBeNull();
      expect(r.vouchers.map((v) => v.id)).toContain(V(20));
    } finally { await db.exec("ROLLBACK"); }
  });
});
