import { beforeEach, describe, expect, it, vi } from "vitest";
import { incomeExpensesListQuery, useIncomeExpenseBatches } from "../queries";
import type { IncomeExpenseFilters, IncomeExpenseWithRelations } from "../types";

const io = vi.hoisted(() => ({
  from: vi.fn(),
  details: vi.fn(),
  supplements: vi.fn(),
  creators: vi.fn(),
  search: vi.fn(),
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: io.from } }));
vi.mock("@tanstack/react-query", () => ({ useQuery: (options: unknown) => options, keepPreviousData: vi.fn() }));
vi.mock("../detailRead", () => ({ enrichIncomeExpenseDetails: io.details }));
vi.mock("../supplements", () => ({ hydrateIncomeExpenseSupplements: io.supplements }));
vi.mock("../reservationCreators", () => ({ hydrateReservationCreators: io.creators }));

type Row = Record<string, string | number | null>;
const filters: IncomeExpenseFilters = {
  type: "EXPENSE", approval_status: "APPROVED", business_result_only: true,
  start_date: "2026-08-01", end_date: "2026-08-31",
};
const voucher = (id: string, amount: number, date = "2026-08-01") => ({
  id, organization_id: "org", type: "EXPENSE", approval_status: "APPROVED", deleted_at: null,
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
    query.select = () => query;
    query.ilike = (...args: string[]) => { io.search(table, "ilike", ...args); return query; };
    query.limit = (n: number) => { end = n; return query; };
    query.or = (params: string) => { io.search(table, "or", params); return query; };
    query.order = (column: string, opts: { ascending: boolean }) => {
      order.push([column, opts.ascending ? 1 : -1]);
      return query;
    };
    query.range = (from: number, to: number) => { start = from; end = to + 1; return query; };
    for (const op of ["eq", "is", "gt", "gte", "lte", "in"]) {
      query[op] = (name: string, target: string | number | null | string[]) => {
        rows = rows.filter((row) => {
          const field = row[name];
          if (Array.isArray(target)) return target.includes(String(field));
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

const top = (building_ids?: string[]) => incomeExpensesListQuery(
  { ...filters, building_ids }, { page: 1, pageSize: 10 }, undefined, "org", "top-expenses",
);

describe("Top 10 chi phí", () => {
  it("xếp theo tiền toàn kỳ rồi mới cắt trang, không phụ thuộc 100 phiếu gần nhất", async () => {
    const large = Array.from({ length: 10 }, (_, i) => voucher("large-" + i, 1_000 - i));
    const recent = Array.from({ length: 292 }, (_, i) => voucher("recent-" + i, i + 1, "2026-08-31"));
    const excluded = { ...voucher("outside", 2_000) };
    mockTables({ income_expenses: [
      ...recent, ...large,
      { ...excluded, deleted_at: "2026-08-30" }, { ...excluded, approval_status: "UNAPPROVED" },
      { ...excluded, type: "INCOME" }, { ...excluded, kqkd_amount: 0 },
      { ...excluded, organization_id: "other" }, { ...excluded, voucher_date: "2026-07-31" },
      { ...excluded, voucher_date: "2026-09-01" },
    ] });
    const before = await incomeExpensesListQuery(filters, { page: 1, pageSize: 100 }, undefined, "org").queryFn();
    const after = await top().queryFn();
    expect(before.data.filter((row) => row.id.startsWith("large-"))).toHaveLength(0);
    expect(after.data.map((row) => row.id)).toEqual(large.map((row) => row.id));
    expect(after.totalCount).toBe(302);
    expect(io.details.mock.calls.map(([rows]) => rows.length)).toEqual([100, 10]);
    expect(io.supplements).toHaveBeenCalledTimes(1);
    expect(io.creators).toHaveBeenCalledTimes(1);
    expect(io.from.mock.calls).toEqual([["income_expenses"], ["income_expenses"]]);
  });

  it("giữ phiếu không gắn toà khi không lọc, đồng hạng theo ngày rồi id, cache riêng", async () => {
    mockTables({ income_expenses: [
      { ...voucher("shared", 20), building_id: null }, voucher("z", 10), voucher("a", 10),
      voucher("newer", 10, "2026-08-02"), { ...voucher("other", 30), building_id: "b" },
    ] });
    const ordinary = incomeExpensesListQuery(filters, { page: 1, pageSize: 10 }, undefined, "org");
    expect(top().queryKey).not.toEqual(ordinary.queryKey);
    expect((await ordinary.queryFn()).data.map((r) => r.id)).toEqual(["newer", "z", "shared", "other", "a"]);
    expect((await top().queryFn()).data.map((r) => r.id)).toEqual(["other", "shared", "newer", "a", "z"]);
    expect((await top(["a"]).queryFn()).data.map((r) => r.id)).toEqual(["newer", "a", "z"]);
  });

  it("thiếu công ty hoặc mất quyền xem chi tiết không trả bảng rỗng", async () => {
    await expect(incomeExpensesListQuery(filters, { page: 1, pageSize: 10 }, undefined, undefined, "top-expenses")
      .queryFn()).rejects.toThrow("Chưa chọn tổ chức");
    mockTables({ income_expenses: [voucher("restricted", 10)] });
    const denied = { code: "42501" };
    io.details.mockRejectedValueOnce(denied);
    await expect(top().queryFn()).rejects.toBe(denied);
  });
});

describe("Thu chi", () => {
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
