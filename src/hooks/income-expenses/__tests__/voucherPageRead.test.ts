import { beforeEach, describe, expect, it, vi } from "vitest";
import { incomeExpensesListQuery, incomeExpenseStatsQuery, useIncomeExpenseBatches } from "../queries";
import type { IncomeExpenseFilters, IncomeExpenseWithRelations } from "../types";

const io = vi.hoisted(() => ({
  from: vi.fn(),
  details: vi.fn(),
  supplements: vi.fn(),
  creators: vi.fn(),
  search: vi.fn(),
  select: vi.fn(),
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: io.from } }));
vi.mock("@tanstack/react-query", () => ({ useQuery: (options: unknown) => options, keepPreviousData: vi.fn() }));
vi.mock("../detailRead", () => ({ enrichIncomeExpenseDetails: io.details }));
vi.mock("../supplements", () => ({ hydrateIncomeExpenseSupplements: io.supplements }));
vi.mock("../reservationCreators", () => ({ hydrateReservationCreators: io.creators }));

type Row = Record<string, string | number | boolean | null>;
const filters: IncomeExpenseFilters = {
  type: "EXPENSE", approval_status: "DA_CHI", business_result_only: true,
  start_date: "2026-08-01", end_date: "2026-08-31",
};
const voucher = (id: string, amount: number, date = "2026-08-01") => ({
  id, organization_id: "org", type: "EXPENSE", approval_status: "APPROVED", posting_status: "POSTED", deleted_at: null,
  voucher_date: date, building_id: "a", total_amount: amount, kqkd_amount: 1,
});

// Dữ liệu giả sau RLS. Mô phỏng thứ tự PostgREST để đo chính số đầu phiếu
// chuyển qua bước đọc chi tiết, bao gồm các trang cuối rỗng của fetchAllRows.
function mockTables(tables: Record<string, Row[]>) {
  io.from.mockImplementation((table: string) => {
    if (!tables[table]) throw new Error("Unexpected table " + table);
    let rows = [...tables[table]!];
    const order: Array<[string, number]> = [];
    let start = 0, end = rows.length;
    const query: Record<string, unknown> = {};
    query.select = (columns: string) => { io.select(table, columns); return query; };
    query.ilike = (...args: string[]) => { io.search(table, "ilike", ...args); return query; };
    query.limit = (n: number) => { end = n; return query; };
    query.or = (params: string) => { io.search(table, "or", params); return query; };
    query.order = (column: string, opts: { ascending: boolean }) => {
      order.push([column, opts.ascending ? 1 : -1]);
      return query;
    };
    query.range = (from: number, to: number) => { start = from; end = to + 1; return query; };
    for (const op of ["eq", "neq", "is", "gt", "gte", "lte", "in"]) {
      query[op] = (name: string, target: string | number | boolean | null | string[]) => {
        rows = rows.filter((row) => {
          const field = row[name];
          if (Array.isArray(target)) return target.includes(String(field));
          if (op === "neq") return field !== target;
          if (op === "gt") return Number(field) > Number(target);
          if (op === "gte") return String(field) >= String(target);
          if (op === "lte") return String(field) <= String(target);
          return field === target;
        });
        return query;
      };
    }
    query.then = (resolve: (result: unknown) => void) => {
      rows.sort((a, b) => {
        for (const [field, direction] of order) {
          if (a[field] !== b[field]) return a[field]! > b[field]! ? direction : -direction;
        }
        return 0;
      });
      return Promise.resolve({ data: rows.slice(start, end), error: null, count: rows.length }).then(resolve);
    };
    return query;
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  io.details.mockImplementation(async (rows: IncomeExpenseWithRelations[]) => rows);
  io.creators.mockImplementation(async (rows: IncomeExpenseWithRelations[]) =>
    rows.map((row) => ({ ...row, creator_name: "Người tạo" })));
  io.supplements.mockImplementation(async (rows: IncomeExpenseWithRelations[]) =>
    rows.map((row) => ({ ...row, supplements: [] })));
});

describe("Thu chi", () => {
  it("xếp ngày mới trước rồi id giảm dần, giữ phiếu không gắn toà khi không lọc toà", async () => {
    mockTables({ income_expenses: [
      { ...voucher("shared", 20), building_id: null }, voucher("z", 10), voucher("a", 10),
      voucher("newer", 10, "2026-08-02"), { ...voucher("other", 30), building_id: "b" },
      { ...voucher("chua-chi", 10), posting_status: "UNPOSTED" }, { ...voucher("da-huy", 10), approval_status: "CANCELLED" },
    ] });
    const page = await incomeExpensesListQuery(filters, { page: 1, pageSize: 10 }, undefined, "org").queryFn();
    expect(page.data.map((row) => row.id)).toEqual(["newer", "z", "shared", "other", "a"]);
  });

  // Trang Thu chi gửi layer CASH. Phiếu gắn sổ ảo bị bỏ ở mọi tab; phiếu Chưa chi sổ trống thì không phải nội bộ nên vẫn hiện.
  it("trang Thu chi bỏ phiếu sổ ảo, giữ phiếu Chưa chi sổ trống, lọc và xếp theo ngày tiền", async () => {
    const dong = (id: string, them: Row) => ({ ...voucher(id, 10), phieu_noi_bo: false, ngay_tien: "2026-08-01", ...them });
    mockTables({ income_expenses: [
      dong("tra-muon", { voucher_date: "2026-07-05", ngay_tien: "2026-08-20" }),
      dong("sang-thang-sau", { voucher_date: "2026-08-05", ngay_tien: "2026-09-02" }),
      dong("chua-chi", { posting_status: "UNPOSTED", account_id: null, voucher_date: "2026-08-10", ngay_tien: "2026-08-10" }),
      dong("can-tru", { posting_status: "NOT_APPLICABLE", phieu_noi_bo: true }),
      dong("so-ao-da-huy", { approval_status: "CANCELLED", phieu_noi_bo: true }),
      dong("da-huy", { approval_status: "CANCELLED" }),
    ] });
    const doc = async (approval_status: IncomeExpenseFilters["approval_status"], layer: IncomeExpenseFilters["layer"]) => {
      const { data } = await incomeExpensesListQuery({ ...filters, approval_status, layer }, { page: 1, pageSize: 10 }).queryFn();
      return data.map((row) => row.id);
    };
    await expect(doc("ALL_ACTIVE", "CASH")).resolves.toEqual(["tra-muon", "chua-chi"]);
    await expect(doc("DA_HUY", "CASH")).resolves.toEqual(["da-huy"]);
    // Màn khác không gửi layer: đủ mọi phiếu, theo ngày ghi trên phiếu.
    await expect(doc("ALL_ACTIVE", undefined)).resolves.toEqual(["chua-chi", "sang-thang-sau", "can-tru"]);
  });

  it("mất quyền xem chi tiết không trả bảng rỗng", async () => {
    mockTables({ income_expenses: [voucher("restricted", 10)] });
    const denied = { code: "42501" };
    io.details.mockRejectedValueOnce(denied);
    await expect(incomeExpensesListQuery(filters, { page: 1, pageSize: 10 }).queryFn()).rejects.toBe(denied);
  });
  function useBatchFixture(search?: string, page = 2) {
    const query = useIncomeExpenseBatches({ approval_status: "ALL_ACTIVE" }, { page, pageSize: 1 }, search);
    return (query as unknown as { queryFn: () => Promise<unknown> }).queryFn();
  }
  it.each([null, "", "   "])("phiếu lẻ và tổng bổ sung tên người xử lý cọc khi tên cũ là %j", async (creator_name) => {
    const { hydrateReservationCreators } = await vi.importActual<typeof import("../reservationCreators")>("../reservationCreators");
    io.creators.mockImplementation(hydrateReservationCreators);
    mockTables({
      profiles: [{ id: "user", full_name: "Người xử lý" }],
      income_expense_batches: [{ id: "batch", name: "Cọc", deleted_at: null }],
      income_expense_batch_items: [{ batch_id: "batch", income_expense_id: "a" }],
      income_expenses: [{ ...voucher("a", 20), user_id: "user", system_source: "reservation.refund", creator_name }],
    });
    const list = await incomeExpensesListQuery({}, { page: 1, pageSize: 10 }).queryFn();
    const batch = await useBatchFixture(undefined, 1);
    expect(list.data[0]?.creator_name).toBe("Người xử lý");
    expect(batch).toMatchObject({
      data: [{ creator_name: "Người xử lý", vouchers: [{ creator_name: "Người xử lý" }] }],
    });
  });
  it("giữ tên hợp lệ từ chi tiết khi khác với tên hồ sơ", async () => {
    mockTables({ income_expenses: [{ ...voucher("a", 20), system_source: "reservation.refund", creator_name: "" }] });
    io.details.mockImplementationOnce(async (rows: IncomeExpenseWithRelations[]) =>
      rows.map((row) => ({ ...row, creator_name: "Tên ghi trên phiếu" })));
    const list = await incomeExpensesListQuery({}, { page: 1, pageSize: 10 }).queryFn();
    expect(list.data[0]?.creator_name).toBe("Tên ghi trên phiếu");
  });
  it("lọc phiếu tổng trước phân trang và chỉ đọc chi tiết, tên, chứng từ thuộc trang", async () => {
    mockTables({
      income_expense_batches: ["c", "b", "a"].map((id) => ({ id, name: id, deleted_at: null })),
      income_expense_batch_items: ["c", "b", "a", "x"].map((id) => ({
        batch_id: id === "x" ? "a" : id, income_expense_id: id,
      })),
      income_expenses: [
        { ...voucher("c", 10), approval_status: "CANCELLED" }, voucher("b", 30),
        voucher("a", 20), { ...voucher("x", 40), approval_status: "CANCELLED" },
      ],
    });
    await expect(useBatchFixture()).resolves.toMatchObject({
      totalCount: 2, data: [{
        id: "a", total_amount: 20, voucher_count: 2, creator_name: "Người tạo",
        vouchers: [{ id: "a", supplements: [] }, { id: "x", supplements: [] }],
      }],
    });
    for (const fn of [io.details, io.creators, io.supplements]) {
      expect(fn).toHaveBeenCalledTimes(1);
      expect(fn.mock.calls[0]![0].map((v: Row) => v.id)).toEqual(["a", "x"]);
    }
  });
  describe("lọc Có cảnh báo", () => {
    const canhBao = { approval_status: "CANH_BAO", layer: "CASH", start_date: "2026-08-01", end_date: "2026-08-31" } as const;
    const co = { thu_chi_co_canh_bao_v1: true }, khong = { thu_chi_co_canh_bao_v1: false };
    const phieu = [
      { ...voucher("co", 20), ...co }, { ...voucher("co-2", 30), ...co }, { ...voucher("khong", 40), ...khong },
      { ...voucher("thang-khac", 50, "2026-07-31"), ...co },
    ].map((row) => ({ ...row, phieu_noi_bo: false, ngay_tien: row.voucher_date }));
    it("danh sách và tổng tiền chỉ gồm phiếu đã chi có cảnh báo, trong khoảng ngày đang chọn", async () => {
      mockTables({ income_expenses: phieu });
      const page = await incomeExpensesListQuery(canhBao, { page: 1, pageSize: 10 }).queryFn();
      expect(page.data.map((row) => row.id)).toEqual(["co-2", "co"]);
      expect(page.totalCount).toBe(2);
      await expect(incomeExpenseStatsQuery(canhBao, false).queryFn()).resolves.toEqual({ totalIncome: 0, totalExpense: 50, difference: -50 });
    });
    it("phiếu tổng có mặt khi một phiếu con có cảnh báo và vẫn đủ phiếu con; lọc khác thì không đọc cột cảnh báo", async () => {
      mockTables({
        income_expense_batches: ["a", "b"].map((id) => ({ id, name: id, deleted_at: null })),
        income_expense_batch_items: [["a", "co"], ["a", "khong"], ["b", "khong"]].map(([batch_id, id]) => ({ batch_id: batch_id!, income_expense_id: id! })),
        income_expenses: phieu,
      });
      const useDoc = (loc: IncomeExpenseFilters) => (useIncomeExpenseBatches(loc, { page: 1, pageSize: 10 }) as unknown as { queryFn: () => Promise<unknown> }).queryFn();
      await expect(useDoc(canhBao)).resolves.toMatchObject({ totalCount: 1, data: [{ id: "a", voucher_count: 2 }] });
      const cot = () => io.select.mock.calls.filter(([table]) => table === "income_expenses").map(([, columns]) => String(columns));
      expect(cot().every((columns) => columns.includes("thu_chi_co_canh_bao_v1"))).toBe(true);
      io.select.mockClear();
      await useDoc({ approval_status: "ALL_ACTIVE" });
      expect(cot().some((columns) => columns.includes("thu_chi_co_canh_bao_v1"))).toBe(false);
    });
  });
  it("không tải liên kết, chi tiết hay chứng từ khi không có mã cần đọc", async () => {
    mockTables({ income_expense_batches: [{ id: "1", name: "abc", deleted_at: null }], income_expenses: [] });
    await expect(useBatchFixture("xyz")).resolves.toEqual({ data: [], totalCount: 0 });
    await expect(incomeExpensesListQuery({}, { page: 1, pageSize: 20 }).queryFn()).resolves.toEqual({ data: [], totalCount: 0 });
    for (const fn of [io.details, io.creators, io.supplements]) expect(fn).not.toHaveBeenCalled();
  });
  it.each([
    { tenants: [], condition: "name.ilike.%An%,code.ilike.%An%" },
    { tenants: [{ id: "old" }], condition: "name.ilike.%An%,code.ilike.%An%,tenant_id.in.(old)" },
  ])("giữ nhánh tìm người thuê cũ khi có id khớp: $condition", async ({ tenants, condition }) => {
    mockTables({ tenants, income_expenses: [] });
    await incomeExpensesListQuery({}, { page: 1, pageSize: 20 }, "An").queryFn();
    expect(io.search.mock.calls).toEqual([
      ["tenants", "ilike", "full_name", "%An%"],
      ["income_expenses", "or", condition],
    ]);
    expect(io.from.mock.calls).toEqual([["income_expenses"], ["tenants"]]);
  });
});
