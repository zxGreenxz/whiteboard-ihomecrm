// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ReservationSettlementDialog } from "../ReservationSettlementDialog";
import { ReservationRefundDialog } from "../ReservationRefundDialog";
import { invokeReservationSettlementRpc, reservationSettlementSchema } from "@/lib/reservationSettlementRpc";

const state = vi.hoisted(() => ({
  canRefundNow: true,
  canSettle: true,
  blockers: [] as string[],
  previewError: null as Error | null,
  accountError: null as Error | null,
  settleCalls: [] as unknown[],
  payCalls: [] as unknown[],
  payResult: "PAID" as "PAID" | "PENDING",
  closeCalls: [] as boolean[],
  failure: null as unknown,
}));

vi.mock("@/hooks/useReservationSettlement", () => ({
  useReservationSettlementPreview: () => ({
    data: state.previewError ? undefined : {
      voucherId: "00000000-0000-4000-8000-000000000001",
      depositAmount: 3_000_000,
      fingerprint: "basis:v1",
      canSettle: state.canSettle,
      canRefundNow: state.canRefundNow,
      blockers: state.blockers,
      roomBlockers: [],
      voucherCode: "PT-DEMO-01",
      payerName: "Khách Demo",
      roomName: "101",
      buildingName: "Tòa DEMO",
      voucherDate: "2026-09-01",
    },
    isLoading: false,
    error: state.previewError,
  }),
  useSettleReservationDeposit: () => ({
    isPending: false,
    mutate: (input: unknown, callbacks: { onError: (error: unknown) => void }) => { state.settleCalls.push(input); if (state.failure) callbacks.onError(state.failure); },
  }),
  usePayReservationRefund: () => ({
    isPending: false,
    mutate: (input: unknown, callbacks: { onSuccess: (result: unknown) => void; onError: (error: unknown) => void }) => {
      state.payCalls.push(input);
      if (state.failure) { callbacks.onError(state.failure); return; }
      callbacks.onSuccess({ refundState: state.payResult, refundRemaining: state.payResult === "PAID" ? 0 : 1_000_000 });
    },
  }),
}));

vi.mock("@/hooks/useMyPermissions", () => ({
  useMyPermissions: () => ({ data: { deposits: { refund: true }, income_expenses: { approve: true } } }),
}));
vi.mock("@/contexts/OrganizationContext", () => ({ useOrganization: () => ({ selectedOrganizationId: "org-demo" }) }));
vi.mock("@/hooks/thu-chi/useSoMinhGiu", () => ({
  useSoMinhGiu: () => ({
    so: state.accountError ? [] : [{ id: "00000000-0000-4000-8000-000000000010", name: "Sổ DEMO" }],
    truyVan: [{ isError: !!state.accountError, isLoading: false, refetch: vi.fn() }, { isError: false, isLoading: false, refetch: vi.fn() }],
  }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ data: { id: "00000000-0000-4000-8000-000000000099" } }) }));
const proof = "https://tryymsxyyckgbrmmvozx.supabase.co/storage/v1/object/public/income-expense-attachments/00000000-0000-4000-8000-000000000099/proof.png";
vi.mock("@/components/income-expenses/AttachmentUpload", () => ({
  default: ({ onChange, onUploadingChange, onPendingChange }: {
    onChange: (urls: string[]) => void;
    onUploadingChange: (busy: boolean) => void;
    onPendingChange?: (pending: boolean) => void;
  }) => <div>
    <button onClick={() => onChange([proof])}>Thêm ảnh thử</button>
    <button onClick={() => onUploadingChange(true)}>Đang tải ảnh thử</button>
    <button onClick={() => onPendingChange?.(true)}>Ảnh thứ hai lỗi</button>
    <button onClick={() => onPendingChange?.(false)}>Bỏ ảnh lỗi</button>
  </div>,
}));

beforeAll(() => {
  Object.defineProperty(window, "matchMedia", { value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { value() {} });
  Object.defineProperty(HTMLElement.prototype, "hasPointerCapture", { value() { return false; } });
  Object.defineProperty(HTMLElement.prototype, "setPointerCapture", { value() {} });
  Object.defineProperty(HTMLElement.prototype, "releasePointerCapture", { value() {} });
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
});

beforeEach(() => {
  state.canRefundNow = true; state.canSettle = true; state.blockers = []; state.previewError = null; state.accountError = null;
  state.failure = null; state.settleCalls = []; state.payCalls = []; state.payResult = "PAID"; state.closeCalls = [];
});
afterEach(cleanup);

it.each([false, true])("chờ thử lại hoặc bỏ tệp lỗi khi chỉ tải được một phần chứng từ, hoàn sau=%s", async deferred => {
  const id = "00000000-0000-4000-8000-000000000001";
  render(deferred
    ? <ReservationRefundDialog settlementId={id} amount={100} open onOpenChange={() => {}} />
    : <ReservationSettlementDialog voucherId={id} open onOpenChange={() => {}} />);
  if (!deferred) fireEvent.change(screen.getByLabelText("Hoàn lại khách"), { target: { value: "1000000" } });
  fireEvent.change(screen.getByLabelText("Sổ quỹ đã chi"), { target: { value: "00000000-0000-4000-8000-000000000010" } });
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByText("Thêm ảnh thử"));
  fireEvent.click(screen.getByText("Ảnh thứ hai lỗi"));
  const submit = screen.getByRole("button", { name: deferred ? "Ghi nhận hoàn tiền" : "Xác nhận xử lý" });
  const calls = deferred ? state.payCalls : state.settleCalls;
  expect(submit).toHaveProperty("disabled", true);
  expect(screen.getByText("Bỏ ảnh lỗi").closest("fieldset")).toHaveProperty("disabled", false);
  fireEvent.click(submit);
  expect(calls).toHaveLength(0);
  fireEvent.click(screen.getByText("Bỏ ảnh lỗi"));
  fireEvent.click(submit);
  await waitFor(() => expect(calls[0]).toMatchObject({ refundAttachments: [proof] }));
});

// 28/12/2026: câu báo mất kết nối bị đổi thành câu tiếng Việt mà bỏ mất lỗi gốc, nên hộp không biết là chưa rõ kết quả và vẫn cho
// bấm tiếp. Máy chủ chỉ cho xử lý / hoàn một lần, nên đóng rồi mở lại hộp thì được bấm lại.
it.each([
  ["xử lý bỏ cọc", "settle_reservation_deposit_v1", "Xác nhận xử lý"],
  ["hoàn tiền cọc", "pay_reservation_refund_v1", "Ghi nhận hoàn tiền"],
] as const)("mất phản hồi khi %s: khoá để đối chiếu; mở lại hộp thì bấm được", async (_name, rpcName, buttonName) => {
  state.failure = await invokeReservationSettlementRpc(
    async () => ({ data: null, error: { message: "TypeError: Load failed", details: "", hint: "", code: "" } }),
    rpcName, {}, reservationSettlementSchema,
  ).catch((error: unknown) => error);
  const id = "00000000-0000-4000-8000-000000000001";
  const refund = rpcName === "pay_reservation_refund_v1";
  const dialog = (open: boolean) => refund
    ? <ReservationRefundDialog settlementId={id} amount={100} open={open} onOpenChange={() => {}} />
    : <ReservationSettlementDialog voucherId={id} open={open} onOpenChange={() => {}} />;
  const fill = () => {
    if (!refund) return;
    fireEvent.change(screen.getByLabelText("Sổ quỹ đã chi"), { target: { value: "00000000-0000-4000-8000-000000000010" } });
    fireEvent.click(screen.getByText("Thêm ảnh thử"));
    fireEvent.click(screen.getByRole("checkbox"));
  };
  const view = render(dialog(true));
  fill();
  fireEvent.click(screen.getByRole("button", { name: buttonName }));
  expect((await screen.findByRole("alert")).textContent).toMatch(/^Chưa xác nhận được kết quả xử lý cọc/);
  expect(screen.getByRole("button", { name: buttonName })).toHaveProperty("disabled", true);
  view.rerender(dialog(false));
  view.rerender(dialog(true));
  fill();
  expect(screen.queryByText(/Chưa xác nhận được kết quả xử lý cọc/)).toBeNull();
  expect(screen.getByRole("button", { name: buttonName })).toHaveProperty("disabled", false);
});

describe("ReservationSettlementDialog (mock RPC transport, real UI)", () => {
  it("includes transfer evidence for NOW, excludes it after switching to LATER", async () => {
    render(<ReservationSettlementDialog voucherId="00000000-0000-4000-8000-000000000001" open onOpenChange={() => {}} />);
    fireEvent.change(screen.getByLabelText("Hoàn lại khách"), { target: { value: "1000000" } });
    fireEvent.change(screen.getByLabelText("Sổ quỹ đã chi"), { target: { value: "00000000-0000-4000-8000-000000000010" } });
    fireEvent.click(screen.getByText("Thêm ảnh thử"));
    fireEvent.click(screen.getByRole("checkbox", { name: "Xác nhận đã trả tiền cho khách" }));
    fireEvent.click(screen.getByRole("button", { name: "Xác nhận xử lý" }));
    await waitFor(() => expect(state.settleCalls[0]).toMatchObject({ refundAttachments: [proof] }));
    fireEvent.change(screen.getByLabelText("Cách hoàn"), { target: { value: "LATER" } });
    fireEvent.click(screen.getByRole("button", { name: "Xác nhận xử lý" }));
    await waitFor(() => expect(state.settleCalls[1]).toMatchObject({ refundAttachments: [] }));
  });

  it("waits for uploads before accepting a refund", () => {
    render(<ReservationRefundDialog settlementId="00000000-0000-4000-8000-000000000002" amount={100} open onOpenChange={() => {}} />);
    fireEvent.change(screen.getByLabelText("Sổ quỹ đã chi"), { target: { value: "00000000-0000-4000-8000-000000000010" } });
    fireEvent.click(screen.getByRole("checkbox", { name: "Xác nhận đã trả toàn bộ tiền hoàn" }));
    fireEvent.click(screen.getByText("Đang tải ảnh thử"));
    expect(screen.getByRole("button", { name: "Ghi nhận hoàn tiền" })).toHaveProperty("disabled", true);
    expect(screen.getByLabelText("Sổ quỹ đã chi").closest("fieldset")).toHaveProperty("disabled", true);
    expect(screen.getByLabelText("Ngày chi").closest("fieldset")).toHaveProperty("disabled", true);
  });

  it("locks mode and amount while transfer proof uploads so the uploader cannot be remounted", () => {
    render(<ReservationSettlementDialog voucherId="00000000-0000-4000-8000-000000000001" open onOpenChange={() => {}} />);
    fireEvent.change(screen.getByLabelText("Hoàn lại khách"), { target: { value: "1000000" } });
    fireEvent.click(screen.getByText("Đang tải ảnh thử"));
    expect(screen.getByLabelText("Cách hoàn").closest("fieldset")).toHaveProperty("disabled", true);
    expect(screen.getByLabelText("Hoàn lại khách").closest("fieldset")).toHaveProperty("disabled", true);
  });
  it("submits the full retained deposit with NONE and no cashbook", async () => {
    render(<ReservationSettlementDialog voucherId="00000000-0000-4000-8000-000000000001" open onOpenChange={(v) => state.closeCalls.push(v)} />);
    fireEvent.click(screen.getByRole("button", { name: "Xác nhận xử lý" }));
    await waitFor(() => expect(state.settleCalls[0]).toMatchObject({ refundAmount: 0, refundMode: "NONE", refundAccountId: null }));
  });

  it("supports a partial deferred refund without an actual-payment confirmation", async () => {
    render(<ReservationSettlementDialog voucherId="00000000-0000-4000-8000-000000000001" open onOpenChange={() => {}} />);
    fireEvent.change(screen.getByLabelText("Hoàn lại khách"), { target: { value: "1000000" } });
    fireEvent.change(screen.getByLabelText("Cách hoàn"), { target: { value: "LATER" } });
    fireEvent.click(screen.getByRole("button", { name: "Xác nhận xử lý" }));
    await waitFor(() => expect(state.settleCalls[0]).toMatchObject({ refundAmount: 1_000_000, refundMode: "LATER", refundAccountId: null }));
  });

  it("requires a custodian cashbook and actual-payment checkbox for NOW", async () => {
    render(<ReservationSettlementDialog voucherId="00000000-0000-4000-8000-000000000001" open onOpenChange={() => {}} />);
    fireEvent.change(screen.getByLabelText("Hoàn lại khách"), { target: { value: "1000000" } });
    const submit = screen.getByRole("button", { name: "Xác nhận xử lý" });
    expect(submit).toHaveProperty("disabled", true);
    fireEvent.change(screen.getByLabelText("Sổ quỹ đã chi"), { target: { value: "00000000-0000-4000-8000-000000000010" } });
    fireEvent.click(screen.getByRole("checkbox", { name: "Xác nhận đã trả tiền cho khách" }));
    expect(submit).toHaveProperty("disabled", false);
    fireEvent.click(submit);
    expect(await screen.findByText("Thêm ít nhất một ảnh chứng từ.")).toBeTruthy();
    expect(state.settleCalls).toHaveLength(0);
    fireEvent.click(screen.getByText("Thêm ảnh thử"));
    await waitFor(() => expect(screen.queryByText("Thêm ít nhất một ảnh chứng từ.")).toBeNull());
    fireEvent.click(submit);
    await waitFor(() => expect(state.settleCalls[0]).toMatchObject({ refundMode: "NOW", refundAccountId: "00000000-0000-4000-8000-000000000010" }));
  });

  it("blocks invalid amounts and server/permission blockers", () => {
    state.canSettle = false; state.blockers = ["NOT_RECEIVED"];
    render(<ReservationSettlementDialog voucherId="00000000-0000-4000-8000-000000000001" open onOpenChange={() => {}} />);
    expect(screen.getByText("Phiếu chưa có bằng chứng tiền đã vào quỹ.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Hoàn lại khách"), { target: { value: "3000001" } });
    expect(screen.getByRole("button", { name: "Xác nhận xử lý" })).toHaveProperty("disabled", true);
  });

  it("does not render a fake zero when preview fails", () => {
    state.previewError = new Error("Không thể tải");
    render(<ReservationSettlementDialog voucherId="00000000-0000-4000-8000-000000000001" open onOpenChange={() => {}} />);
    expect(screen.getByText(/Không tải được số tiền đã đối chiếu/)).toBeTruthy();
    expect(screen.queryByText(/Cọc thực nhận:/)).toBeNull();
  });
});

describe("ReservationRefundDialog (mock RPC transport, real UI)", () => {
  it("pays a pending refund only after selecting a custodian book and confirming payment", async () => {
    render(<ReservationRefundDialog settlementId="00000000-0000-4000-8000-000000000002" amount={1_000_000} open onOpenChange={(v) => state.closeCalls.push(v)} />);
    fireEvent.change(screen.getByLabelText("Sổ quỹ đã chi"), { target: { value: "00000000-0000-4000-8000-000000000010" } });
    fireEvent.click(screen.getByRole("checkbox", { name: "Xác nhận đã trả toàn bộ tiền hoàn" }));
    fireEvent.click(screen.getByText("Thêm ảnh thử"));
    fireEvent.click(screen.getByRole("button", { name: "Ghi nhận hoàn tiền" }));
    await waitFor(() => expect(state.payCalls).toHaveLength(1));
    expect(state.payCalls[0]).toMatchObject({ refundAttachments: [proof] });
    expect(state.closeCalls).toContain(false);
  });

  it("thiếu ảnh chứng từ thì báo tại ô ảnh và chưa gửi gì", async () => {
    render(<ReservationRefundDialog settlementId="00000000-0000-4000-8000-000000000002" amount={1_000_000} open onOpenChange={() => {}} />);
    expect(screen.queryByText(/Không bắt buộc/)).toBeNull();
    fireEvent.change(screen.getByLabelText("Sổ quỹ đã chi"), { target: { value: "00000000-0000-4000-8000-000000000010" } });
    fireEvent.click(screen.getByRole("checkbox", { name: "Xác nhận đã trả toàn bộ tiền hoàn" }));
    fireEvent.click(screen.getByRole("button", { name: "Ghi nhận hoàn tiền" }));
    expect(await screen.findByText("Thêm ít nhất một ảnh chứng từ.")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("region", { name: "Chứng từ hoàn tiền" }));
    expect(state.payCalls).toHaveLength(0);
  });

  it("keeps the dialog open when replay returns PENDING", async () => {
    state.payResult = "PENDING";
    render(<ReservationRefundDialog settlementId="00000000-0000-4000-8000-000000000002" amount={1_000_000} open onOpenChange={(v) => state.closeCalls.push(v)} />);
    fireEvent.change(screen.getByLabelText("Sổ quỹ đã chi"), { target: { value: "00000000-0000-4000-8000-000000000010" } });
    fireEvent.click(screen.getByRole("checkbox", { name: "Xác nhận đã trả toàn bộ tiền hoàn" }));
    fireEvent.click(screen.getByText("Thêm ảnh thử"));
    fireEvent.click(screen.getByRole("button", { name: "Ghi nhận hoàn tiền" }));
    await waitFor(() => expect(state.payCalls).toHaveLength(1));
    expect(state.closeCalls).not.toContain(false);
  });
});

describe("cọc: lỗi tại trường và lỗi tải nguồn", () => {
  it("focuses and marks the refund amount when it exceeds the received deposit", async () => {
    render(<ReservationSettlementDialog voucherId="00000000-0000-4000-8000-000000000001" open onOpenChange={() => {}} />);
    fireEvent.change(screen.getByLabelText("Hoàn lại khách"), { target: { value: "3000001" } });
    fireEvent.change(screen.getByLabelText("Cách hoàn"), { target: { value: "LATER" } });
    fireEvent.click(screen.getByRole("button", { name: "Xác nhận xử lý" }));
    await waitFor(() => expect(screen.getByLabelText("Hoàn lại khách").getAttribute("aria-invalid")).toBe("true"));
    expect(document.activeElement).toBe(screen.getByLabelText("Hoàn lại khách"));
    expect(screen.getByText("Tiền hoàn vượt tiền cọc")).toBeTruthy();
    expect(state.settleCalls).toHaveLength(0);
  });
  it("focuses the missing cashbook after actual payment is confirmed", async () => {
    render(<ReservationRefundDialog settlementId="00000000-0000-4000-8000-000000000002" amount={100} open onOpenChange={() => {}} />);
    fireEvent.click(screen.getByRole("checkbox", { name: "Xác nhận đã trả toàn bộ tiền hoàn" }));
    fireEvent.click(screen.getByRole("button", { name: "Ghi nhận hoàn tiền" }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("Sổ quỹ đã chi")));
    expect(screen.getByLabelText("Sổ quỹ đã chi").getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByText("Chọn sổ quỹ đã chi")).toBeTruthy();
    expect(state.payCalls).toHaveLength(0);
  });
  it("does not mistake a failed cashbook query for no custodian books", () => {
    state.accountError = new Error("network");
    render(<ReservationRefundDialog settlementId="00000000-0000-4000-8000-000000000002" amount={100} open onOpenChange={() => {}} />);
    expect(screen.getByText("Chưa tải được sổ quỹ hoàn tiền. Tải lại danh sách trước khi ghi nhận.")).toBeTruthy();
    expect(screen.queryByText("Bạn cần là Người giữ ít nhất một sổ quỹ để hoàn tiền.")).toBeNull();
    expect(screen.getByRole("button", { name: "Ghi nhận hoàn tiền" })).toHaveProperty("disabled", true);
  });
});
