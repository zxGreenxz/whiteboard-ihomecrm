// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkOverdueOnce } from "@/lib/invoiceOverdueCheck";
import { useCheckOverdueInvoices } from "../useInvoices";

const h = vi.hoisted(() => ({
  zone: vi.fn(async () => "Asia/Ho_Chi_Minh"), rpc: vi.fn(), update: vi.fn(), invalidateQueries: vi.fn(), read: vi.fn(),
}));
vi.mock("@tanstack/react-query", () => ({
  useMutation: (options: unknown) => options,
  useQueryClient: () => ({ invalidateQueries: h.invalidateQueries, fetchQuery: h.zone }),
}));
vi.mock("@/lib/authSession", () => ({ getSessionUser: async () => ({ id: "actor" }) }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: h.rpc,
    from: (table: string) => {
      const builder: Record<string, unknown> = {};
      builder.update = (...args: unknown[]) => { h.update(table, ...args); return builder; };
      for (const op of ["eq", "is", "lt"]) {
        builder[op] = (...args: unknown[]) => { h.read(op, ...args); return builder; };
      }
      builder.then = (resolve: (result: unknown) => void) =>
        Promise.resolve({ error: null, count: 3 }).then(resolve);
      return builder;
    },
  },
}));

const key = "invoices:overdue-checked-at:actor:org";
const scope = { actorId: "actor", organizationId: "org" };
function useOverdueFixture() {
  return useCheckOverdueInvoices() as unknown as {
    mutationFn: (input: typeof scope) => Promise<number>;
    onSuccess: (count: number) => void;
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  localStorage.clear();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Kiểm tra quá hạn khi mở danh sách", () => {
  it.each(["Asia/Ho_Chi_Minh", "Asia/Tokyo"])("mở 00:02 quét lại sau 23:58 ở %s kể cả khác tab", async (timeZone) => {
    const offset = timeZone === "Asia/Tokyo" ? "+09:00" : "+07:00";
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-31T23:58:00" + offset));
    const sweep = vi.fn(async (_day: string) => 1);
    const run = () => checkOverdueOnce("actor", "org", sweep, timeZone);
    await run();
    clock.mockReturnValue(Date.parse("2027-01-01T00:02:00" + offset));
    if (timeZone === "Asia/Tokyo") sessionStorage.clear();
    await run();
    await run();
    expect(sweep.mock.calls).toEqual([["2026-12-31"], ["2027-01-01"]]);
  });

  it("không ghi mốc lúc đang chạy, khi lỗi mạng hoặc khi phản hồi chưa xác nhận", async () => {
    const check = useOverdueFixture();
    h.rpc.mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ data: null, error: null })
      .mockResolvedValueOnce({ data: -1, error: null })
      .mockResolvedValueOnce({ data: 0, error: null });
    for (let attempt = 0; attempt < 3; attempt++) {
      await expect(check.mutationFn(scope)).rejects.toThrow();
      expect(sessionStorage.getItem(key)).toBeNull();
      expect(localStorage.getItem(key)).toBeNull();
    }
    await expect(check.mutationFn(scope)).resolves.toBe(0);
    expect(Number(sessionStorage.getItem(key))).toBeGreaterThan(0);
    expect(h.update).not.toHaveBeenCalled();
    check.onSuccess(0);
    expect(h.invalidateQueries).not.toHaveBeenCalled();
  });

  it("gộp lần mở trùng, kiểm lại đúng 10 phút sau khi hoàn tất", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_900_000_000_000);
    const sweep = vi.fn(async () => {
      expect(sessionStorage.getItem(key)).toBeNull();
      clock.mockReturnValue(1_900_000_002_000);
      return 2;
    });
    const run = () => checkOverdueOnce("actor", "org", sweep);
    await expect(Promise.all([run(), run()])).resolves.toEqual([2, 0]);
    expect(sessionStorage.getItem(key)).toBe("1900000002000");
    clock.mockReturnValue(1_900_000_601_999);
    await run();
    expect(sweep).toHaveBeenCalledTimes(1);
    clock.mockReturnValue(1_900_000_602_000);
    sweep.mockResolvedValueOnce(0);
    await run();
    expect(sweep).toHaveBeenCalledTimes(2);
  });

  it("tab thứ hai đọc mốc dưới khoá, công ty và tài khoản khác có mốc riêng", async () => {
    const request = vi.fn(async (_name: string, run: () => Promise<number>) => run());
    vi.stubGlobal("navigator", { locks: { request } });
    const sweep = vi.fn(async () => 1);
    await checkOverdueOnce("actor", "org", sweep);
    sessionStorage.clear();
    await checkOverdueOnce("actor", "org", sweep);
    expect(request).toHaveBeenCalledTimes(2);
    expect(sweep).toHaveBeenCalledTimes(1);
    await checkOverdueOnce("actor", "org2", sweep);
    await checkOverdueOnce("actor2", "org", sweep);
    expect(sweep).toHaveBeenCalledTimes(3);
  });

  it("không dùng fallback khi bị chặn quyền hoặc khi đã đổi tài khoản", async () => {
    const check = useOverdueFixture();
    const denied = { code: "42501", message: "denied" };
    h.rpc.mockResolvedValueOnce({ data: null, error: denied });
    await expect(check.mutationFn(scope)).rejects.toBe(denied);
    await expect(check.mutationFn({ ...scope, actorId: "other" })).rejects.toThrow("Not authenticated");
    expect(h.rpc).toHaveBeenCalledExactlyOnceWith("mark_overdue_invoices_v1");
    expect(h.update).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(key)).toBeNull();
  });

  it("vẫn gọi RPC khi thiếu múi giờ, không ghi mốc hay cập nhật theo ngày đoán", async () => {
    const check = useOverdueFixture();
    h.zone.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce("invalid/zone");
    h.rpc.mockResolvedValueOnce({ data: 2, error: null })
      .mockResolvedValueOnce({ data: null, error: { code: "PGRST202" } });
    await expect(check.mutationFn(scope)).resolves.toBe(2);
    expect(localStorage.getItem(key)).toBeNull();
    expect(sessionStorage.getItem(key)).toBeNull();
    await expect(check.mutationFn(scope)).rejects.toMatchObject({ code: "PGRST202" });
    expect(h.rpc).toHaveBeenCalledTimes(2);
    expect(h.update).not.toHaveBeenCalled();
  });

  it("fallback giữ điều kiện chưa thu và đã duyệt ngay lúc cập nhật trong đúng công ty", async () => {
    const check = useOverdueFixture();
    h.rpc.mockResolvedValueOnce({ data: null, error: { code: "PGRST202" } });
    const count = await check.mutationFn(scope);
    expect(count).toBe(3);
    expect(h.update).toHaveBeenCalledExactlyOnceWith("invoices", { status: "OVERDUE" }, { count: "exact" });
    expect(h.read.mock.calls).toEqual([
      ["eq", "organization_id", "org"],
      ["is", "deleted_at", null],
      ["eq", "status", "APPROVED"],
      ["eq", "paid_amount", 0],
      ["lt", "due_date", expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/)],
    ]);
    check.onSuccess(count);
    expect(h.invalidateQueries).toHaveBeenCalledTimes(3);
  });
});
