// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  invalidateQueries: vi.fn(),
  rpc: vi.fn(),
  toast: vi.fn(),
  useMutation: vi.fn((options: unknown) => options),
}));

// Hook được gọi thẳng như hàm (không render): guard nằm trong useRef từ đợt 2.
vi.mock("react", async (original) => ({ ...(await original<typeof import("react")>()), useRef: (current: unknown) => ({ current }) }));

vi.mock("@tanstack/react-query", () => ({
  useMutation: mocks.useMutation,
  useQueryClient: vi.fn(() => ({ invalidateQueries: mocks.invalidateQueries })),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: mocks.from,
    rpc: mocks.rpc,
  },
}));

vi.mock("@/hooks/use-toast", () => ({
  useToast: vi.fn(() => ({ toast: mocks.toast })),
}));

vi.mock('@/contexts/OrganizationContext',()=>({useOrganization:()=>({selectedOrganizationId:'org1'})}));
vi.mock('@/lib/authSession',()=>({getSessionUser:async()=>({id:'u1'})}));

// useMutation được mock thành hàm trả options, nên gọi ngoài component chỉ để lấy mutationFn.
import { undoErrorText, useDeletePayment as optionsHoanTac } from "../useDeletePayment";

const LY_DO = "Thu trùng với anh Hiển lúc 14:05";

beforeEach(() => {
  vi.clearAllMocks();localStorage.clear();localStorage.setItem('ihomecrm.selectedOrganizationId','org1');
  mocks.rpc.mockImplementation((_name,args)=>Promise.resolve({data:{payment_id:args.p_payment_id,mode:"DELETED"},error:null}));
});

const ghi = (input: { payment_id: string; reason: string }) =>
  (optionsHoanTac() as unknown as { mutationFn: (value: typeof input) => Promise<unknown> }).mutationFn(input);

describe("useDeletePayment — chỉ cho thanh toán kiểu cũ", () => {
  it("đi đúng cửa của thanh toán cũ, không gọi cửa hoàn tác lần thu", async () => {
    await expect(ghi({ payment_id: "payment-1", reason: LY_DO })).resolves.toEqual({ payment_id: "payment-1" });
    expect(mocks.rpc.mock.calls.map(([name]) => name)).toEqual(["undo_invoice_payment_compat_v1"]);
    expect(mocks.rpc.mock.calls[0][1]).toMatchObject({ p_payment_id: "payment-1", p_reason: LY_DO });
    expect(mocks.from).not.toHaveBeenCalled();
  });
});

describe("useDeletePayment — lý do hoàn tác do người bấm gõ (đợt 1 sửa phiếu)", () => {
  it("thiếu lý do / dưới 8 ký tự: chặn trước mọi lời gọi mạng", async () => {
    await expect(ghi({ payment_id: "p1", reason: "" })).rejects.toThrow(
      "Phải ghi lý do hoàn tác (ít nhất 8 ký tự).",
    );
    await expect(ghi({ payment_id: "p1", reason: "  ngắn   " })).rejects.toThrow(/ít nhất 8 ký tự/);
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it("gửi đúng lý do đã gõ (bỏ khoảng trắng hai đầu), không còn câu điền sẵn", async () => {
    await ghi({ payment_id: "p1", reason: `   ${LY_DO}   ` });
    const args = mocks.rpc.mock.lastCall?.[1] as { p_reason: string };
    expect(args.p_reason).toBe(LY_DO);
    expect(args.p_reason).not.toMatch(/từ giao diện hóa đơn/);
  });
});

describe("useDeletePayment — câu báo tháng đã chốt lợi nhuận", () => {
  it("máy chủ còn trả câu cũ ('liên hệ quản trị') thì thay bằng câu mới", () => {
    expect(
      undoErrorText("[PROFIT_LOCKED] Lợi nhuận của tháng chứa khoản thu này đã chốt — hãy liên hệ quản trị để lập phiếu chi đối ứng ở kỳ hiện tại."),
    ).toBe("Tháng của khoản thu này đã chốt lợi nhuận — mọi phiếu của tháng bị khoá; nhờ chủ công ty mở khoá tháng.");
  });

  it("máy chủ đã nói câu mới (kèm tháng + toà) thì giữ nguyên, chỉ bỏ tiền tố", () => {
    const moi = "Tháng 07/2026 của toà 15KV đã chốt lợi nhuận — mọi phiếu của tháng này bị khoá, không hoàn tác được. Nhờ chủ công ty mở khoá tháng.";
    expect(undoErrorText(`[PROFIT_LOCKED] ${moi}`)).toBe(moi);
  });

  it("lỗi khác giữ nguyên câu máy chủ", () => {
    expect(undoErrorText("Chỉ người đã thu khoản này mới hoàn tác được.")).toBe("Chỉ người đã thu khoản này mới hoàn tác được.");
    expect(undoErrorText("[HANDOVER_LOCKED] Phiếu nằm trong phiên bàn giao")).toBe("Phiếu nằm trong phiên bàn giao");
  });
});
