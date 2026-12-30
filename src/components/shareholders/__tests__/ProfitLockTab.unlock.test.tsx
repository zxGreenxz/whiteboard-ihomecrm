// @vitest-environment jsdom
// Màn Chốt lợi nhuận: mở khoá tháng phải qua hộp xác nhận có ô "Lý do mở khoá"
// 8–1000 ký tự. Mã phiếu chỉ hiện từ bản xem trước đã phân quyền.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useSyncExternalStore, type ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ProfitCloseOrganizationScope,
  ProfitClosePreview,
  ProfitCloseState,
  ProfitCloseStateRow,
} from "@/hooks/useShareholderProfit";
import {
  FIXED_FEE_KINDS,
  computeProfitReportChecks,
  type ProfitReportChecksResult,
} from "@/lib/profitReportChecks";
import { UNLOCK_REASON_SYSTEM_MESSAGE, type TotalGroupPeerMap } from "@/lib/profitClose";
import type { CloseMark, CloseTask } from "@/lib/profitCloseTasks";
import type { ProfitReviewIssue } from "@/lib/profitLockPrecheck";
import { readProfitState } from "@/lib/profitReadModels";

const state = vi.hoisted(() => ({
  unlockCalls: [] as unknown[],
  unlockFails: false,
  operationError: null as Error | null,
  closeError: null as Error | null,
  closeVariables: null as { organizationId: string; periodMonth: string } | null,
  profitState: null as unknown,
  stateFetching: false,
  stateError: false,
  closingStatus: [] as unknown[],
  preview: undefined as ProfitClosePreview | undefined,
  closeCalls: [] as unknown[],
  lockChecks: {
    checks: null as ProfitReportChecksResult | null,
    isLoading: false,
    isError: false,
    operatedBuildingIds: new Set<string>() as ReadonlySet<string>,
    issues: [] as ProfitReviewIssue[],
    errors: [] as string[],
  },
  // Các mục đã xác nhận giữ nguyên, thay cho bảng ở máy chủ.
  marks: [] as CloseMark[],
  marksError: false,
  markCalls: [] as { buildingId: string; keys: string[]; kept: boolean }[],
  onMarks: new Set<() => void>(),
  peers: {} as TotalGroupPeerMap,
  // F06: gói RPC phát sinh sau chốt (undefined = chưa có / lỗi).
  postLock: undefined as unknown,
  postLockArgs: null as unknown,
  // Đối số adjustments mỗi lần render gọi useProfitClosePreview (JSON) + preview đang tải lần đầu.
  previewArgs: [] as string[],
  previewPending: false,
  // D2.11: ảnh hưởng tới lương và sổ tổng (E14) khi mở khoá / đặt lại / chốt lại.
  impact: { data: undefined as unknown, isLoading: false, isFetching: false, isError: false, error: null as unknown },
  impactArgs: [] as { organizationId: string | null; periodMonth: string | null; buildingIds: readonly string[] | null; enabled?: boolean }[],
  impactRefetch: (() => undefined) as () => unknown,
  resetCalls: [] as unknown[],
}));

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/pages/reports/finance/ProfitHubShell", () => ({
  ProfitHubSlot: ({ children }: { children?: ReactNode }) => <>{children}</>,
}));
vi.mock("@/hooks/useCashbookClosing", () => ({
  useCashbookMonthlyClosingStatus: () => ({ data: state.closingStatus }),
}));
vi.mock("@/hooks/useShareholderProfit", () => ({
  useCloseProfitPeriod: () => ({
    isPending: false,
    isError: state.closeError !== null,
    error: state.closeError,
    variables: state.closeVariables,
    mutateAsync: async (input: unknown) => { state.closeCalls.push(input); },
  }),
  useResetProfitPeriod: () => ({ isPending: false, mutateAsync: async (input: unknown) => {
    state.resetCalls.push(input);
    if (state.operationError) throw state.operationError;
  } }),
  useUnlockProfitMonth: () => ({
    isPending: false,
    mutateAsync: async (input: unknown) => {
      state.unlockCalls.push(input);
      if (state.operationError) throw state.operationError;
      if (state.unlockFails) throw new Error("máy chủ từ chối");
      return { run_id: "run-1", affected_buildings: 2, idempotent_replay: false };
    },
  }),
  useProfitClosePreview: (_organizationId?: string, _periodMonth?: string, adjustments: unknown[] = []) => {
    state.previewArgs.push(JSON.stringify(adjustments));
    return state.previewPending
      ? { data: undefined, status: "pending", fetchStatus: "fetching", isLoading: true, isFetching: true, isError: false, error: null, refetch: vi.fn() }
      : {
          data: state.preview,
          isLoading: false,
          isFetching: false,
          isError: false,
          error: null,
          refetch: vi.fn(),
        };
  },
  useProfitCloseState: (organizationId?: string) => ({
    data: organizationId ? state.profitState : undefined,
    isLoading: false,
    isFetching: state.stateFetching,
    isError: state.stateError,
    error: null,
    refetch: vi.fn(),
  }),
  useProfitTotalGroupPeers: () => ({ data: state.peers, status: "success", fetchStatus: "idle", isLoading: false, isError: false, error: null, refetch: vi.fn() }),
}));
// Bộ dò chi cố định + toà vận hành (rà 21/10 F20/F07) — mock gọn một chỗ.
vi.mock("@/hooks/useProfitLockChecks", () => ({
  useProfitLockChecks: () => state.lockChecks,
}));
vi.mock("@/hooks/useProfitCloseMarks", () => ({
  useProfitCloseMarks: () => {
    const marks = useSyncExternalStore(notify => {
      state.onMarks.add(notify);
      return () => { state.onMarks.delete(notify); };
    }, () => state.marks);
    return {
      query: { data: marks, isError: state.marksError, isFetching: false, refetch: vi.fn() },
      mutation: { isPending: false, mutate: ({ buildingId, tasks, kept }: { buildingId: string; tasks: CloseTask[]; kept: boolean }) => {
        const keys = tasks.map(t => t.key);
        state.markCalls.push({ buildingId, keys, kept });
        state.marks = [...state.marks.filter(m => m.building_id !== buildingId || !keys.includes(m.key)),
          ...(kept ? tasks.map(t => ({ building_id: buildingId, key: t.key, stamp: t.stamp, answer: t.keep ?? null, by: "Kế toán A", at: "2026-10-22T02:30:00Z" })) : [])];
        state.onMarks.forEach(notify => notify());
      } },
    };
  },
}));
vi.mock("@/hooks/useProfitPostLock", () => ({
  useProfitPostLock: (o: unknown) => {
    state.postLockArgs = o;
    return { data: state.postLock };
  },
}));
vi.mock("@/hooks/profit-ledger/useProfitLedgerQueries", () => ({
  useProfitUnlockSalaryImpact: (input: (typeof state.impactArgs)[number]) => {
    state.impactArgs.push(input);
    if (!input.enabled) return { data: undefined, isLoading: false, isFetching: false, isError: false, error: null, refetch: vi.fn() };
    return { ...state.impact, refetch: state.impactRefetch };
  },
}));

import ProfitLockTab from "../ProfitLockTab";
import { periodOf } from "../shareholderUtils";

const ORG = "dddd0000-0000-4000-8000-000000000001";
const B1 = "bbbb0000-0000-4000-8000-000000000001";
const B2 = "bbbb0000-0000-4000-8000-000000000002";
const now = new Date();
const KY = periodOf(now.getFullYear(), now.getMonth() + 1);

const ORGS: ProfitCloseOrganizationScope[] = [
  {
    organization_id: ORG,
    organization_name: "Công ty DEMO",
    organization_slug: "demo",
    // Chỉ có quyền mở khoá: bảng dựng từ snapshot, không cần preview.
    can_lock: false,
    can_unlock: true,
  },
];

const dong = (buildingId: string, buildingName: string): ProfitCloseStateRow => ({
  id: `snap-${buildingName}`,
  building_id: buildingId,
  building_name: buildingName,
  is_virtual: false,
  building_deleted: false,
  is_settlement: false,
  status: "LOCKED",
  computed_profit: 1_000_000,
  adjusted_profit: 1_000_000,
  adjustment_amount: 0,
  adjustment_reason: null,
  management_salary: 0,
  distributable_profit: 1_000_000,
  shareholder_percent_total: 100,
  shareholder_allocated_amount: 1_000_000,
  unallocated_profit: 0,
  unallocated_disposition: null,
  unallocated_disposition_reason: null,
  source_revenue: 2_000_000,
  source_expense: 1_000_000,
  source_hash: "b".repeat(32),
  is_stale: false,
  stale_reason: null,
  revision_number: 1,
  locked_at: "2026-08-02T00:00:00Z",
});

// Dữ liệu GIẢ của E14 (không phải số production).
function impactOf(paid: unknown[], effects: unknown[]) {
  return { organization_id: ORG, period_month: KY, building_ids: null, paid_via_salary: paid, ledger_effects: effects };
}
const DA_TRA_QUA_LUONG = {
  shareholder_id: "sh-1", name: "Cổ đông A", staff_id: "u-1", investment: 2_000_000, advance_offset: 0,
  salary_voucher_ids: ["sv-1"], salary_voucher_codes: ["PC0001"],
  voucher_states: [{ salary_voucher_id: "sv-1", approval_status: "APPROVED", posting_status: "POSTED" }],
  needs_review_count: 0, offset_conflict: false, paid_offset: 0, advance_offset_month: 0, sheet_status: "LOCKED",
};
const SO_TONG_DOI = {
  shareholder_id: "sh-1", name: "Cổ đông A", staff_id: "u-1", balance_now: 1_000_000, allocations_in_scope: 3_000_000,
  allocations_removed: 3_000_000, balance_after: -2_000_000, becomes_advance: true, advance_after: true, settled_by_marker: false,
};

const TRANG_THAI: ProfitCloseState = {
  organization_id: ORG,
  period_month: KY,
  can_lock: false,
  can_unlock: true,
  state_hash: "a".repeat(32),
  snapshot_ids: ["snap-15KV", "snap-102LVT"],
  snapshot_count: 2,
  locked_count: 2,
  draft_count: 0,
  real_building_count: 2,
  active_real_snapshot_count: 2,
  has_out_of_scope_snapshots: false,
  rows: [dong(B1, "15KV"), dong(B2, "102LVT")],
};

beforeAll(() => {
  Object.defineProperty(window, "matchMedia", {
    value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  });
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { value() {} });
  Object.defineProperty(HTMLElement.prototype, "hasPointerCapture", { value() { return false; } });
  Object.defineProperty(HTMLElement.prototype, "setPointerCapture", { value() {} });
  Object.defineProperty(HTMLElement.prototype, "releasePointerCapture", { value() {} });
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

beforeEach(() => {
  state.unlockCalls = [];
  state.unlockFails = false;
  state.operationError = null;
  state.closeError = null;
  state.closeVariables = null;
  state.profitState = TRANG_THAI;
  state.stateFetching = false;
  state.stateError = false;
  state.preview = undefined;
  state.closeCalls = [];
  state.postLock = undefined;
  state.postLockArgs = null;
  state.previewArgs = [];
  state.previewPending = false;
  // Mặc định: không ai nhận phần lợi nhuận tháng này qua lương, sổ tổng không đổi ⇒ hộp như cũ.
  state.impact = { data: impactOf([], []), isLoading: false, isFetching: false, isError: false, error: null };
  state.impactArgs = [];
  state.impactRefetch = () => undefined;
  state.resetCalls = [];
  // Mặc định: đã dò, không có khoản thiếu/trùng nào.
  state.lockChecks = {
    checks: computeProfitReportChecks({ rows: [], buildings: [], today: "2026-10-22" }),
    isLoading: false,
    isError: false,
    operatedBuildingIds: new Set<string>(),
    issues: [],
    errors: [],
  };
  state.marks = [];
  state.marksError = false;
  state.markCalls = [];
  state.peers = {};
});
afterEach(cleanup);

/** Người chốt mở màn ở kiểu từng nhà. Vùng chọn nhiều nhà nằm ở bảng số. */
const moBangSo = async () => fireEvent.click(await screen.findByRole("button", { name: "Bảng số" }));

/** Tick đủ hai nhà (không tin vào vùng chọn tự gợi ý). */
async function chonHetNha() {
  const tatCa = await screen.findByRole("checkbox", { name: "Chọn tất cả nhà" });
  if (tatCa.getAttribute("aria-checked") !== "true") fireEvent.click(tatCa);
  await screen.findByRole("button", { name: "Mở khoá 2 nhà đã chọn" });
}

async function moHopMoKhoa() {
  render(<ProfitLockTab organizations={ORGS} />);
  await chonHetNha();
  fireEvent.click(screen.getByRole("button", { name: "Mở khoá 2 nhà đã chọn" }));
  return screen.findByRole("alertdialog");
}

describe("ProfitLockTab — mở khoá tháng có lý do", () => {
  it("lý do thiếu thì đỏ và focus, đủ thì gửi đúng tổ chức, kỳ, nhà và lý do", async () => {
    const hop = await moHopMoKhoa();
    expect(within(hop).getByText("15KV · 102LVT")).toBeTruthy();
    expect(within(hop).getByText(/sẽ bị\s+XOÁ/)).toBeTruthy();

    const nut = within(hop).getByRole("button", { name: "Mở khoá 2 nhà" }) as HTMLButtonElement;
    expect(nut.disabled).toBe(false);
    fireEvent.click(nut);
    const oLyDo = within(hop).getByLabelText("Lý do mở khoá");
    await waitFor(()=>expect(document.activeElement).toBe(oLyDo));
    expect(oLyDo.getAttribute('aria-invalid')).toBe('true');
    expect(state.unlockCalls).toHaveLength(0);
    fireEvent.change(oLyDo, { target: { value: "   1234567   " } });
    fireEvent.click(nut);
    expect(state.unlockCalls).toHaveLength(0);
    expect(within(hop).getByText(/7\/1000 ký tự/)).toBeTruthy();

    fireEvent.change(oLyDo, { target: { value: "Sửa phiếu PC2607001 nhập sai số tiền" } });
    expect(nut.disabled).toBe(false);
    fireEvent.click(nut);

    await waitFor(() => expect(state.unlockCalls).toHaveLength(1));
    expect(state.unlockCalls[0]).toEqual({
      organizationId: ORG,
      periodMonth: KY,
      expectedStateHash: TRANG_THAI.state_hash,
      buildingIds: [B1, B2],
      reason: "Sửa phiếu PC2607001 nhập sai số tiền",
    });
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  it("máy chủ từ chối thì hộp vẫn mở và giữ nguyên lý do để thử lại", async () => {
    state.unlockFails = true;
    const hop = await moHopMoKhoa();
    const oLyDo = within(hop).getByLabelText("Lý do mở khoá") as HTMLTextAreaElement;
    fireEvent.change(oLyDo, { target: { value: "Sửa phiếu PC2607001 nhập sai số tiền" } });
    fireEvent.click(within(hop).getByRole("button", { name: "Mở khoá 2 nhà" }));

    await waitFor(() => expect(state.unlockCalls).toHaveLength(1));
    // Chờ lượt gọi thất bại xử lý xong rồi mới soi hộp — soi sớm là xanh giả.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    expect(oLyDo.value).toBe("Sửa phiếu PC2607001 nhập sai số tiền");
  });
});

describe("Phạm vi mở khoá và đặt lại", () => {
  it("chỉ có quyền mở vẫn loại nhà vận hành theo snapshot, kể cả khi không xem được danh sách nhà", async () => {
    state.profitState = readProfitState({
      ...TRANG_THAI, rows: TRANG_THAI.rows.map(row => ({ ...row, is_settlement: undefined })),
    }, ORG, KY);
    const { rerender } = render(<ProfitLockTab organizations={ORGS} />);
    expect(await screen.findByLabelText("Chọn 102LVT")).toBeTruthy();
    expect(screen.getByText(/chỉ có thể xem số liệu/)).toBeTruthy();
    for (const name of [/Mở khoá .* đã chọn/, /Đặt lại .* đã chọn/]) {
      const button = screen.getByRole("button", { name }) as HTMLButtonElement;
      expect(button.disabled).toBe(true);
      fireEvent.click(button);
    }
    expect(state.impactArgs.some(arg => arg.enabled)).toBe(false);

    state.profitState = readProfitState({ ...TRANG_THAI,
      rows: [TRANG_THAI.rows[0], { ...TRANG_THAI.rows[1], is_settlement: true }],
    }, ORG, KY);
    rerender(<ProfitLockTab organizations={ORGS} />);
    expect(screen.queryByLabelText("Chọn 102LVT")).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "Mở khoá 1 nhà đã chọn" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(state.impactArgs.at(-1)?.buildingIds).toEqual([B1]);
    fireEvent.change(within(dialog).getByLabelText("Lý do mở khoá"), { target: { value: "Sửa thu chi cho 15KV" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Mở khoá 1 nhà" }));
    await waitFor(() => expect(state.unlockCalls).toMatchObject([{
      buildingIds: [B1], expectedStateHash: TRANG_THAI.state_hash,
    }]));
  });

  it.each(["Mở khoá", "Đặt lại"])("%s huỷ xác nhận cũ khi nhà chuyển sang vận hành hộ", async action => {
    const { rerender } = render(<ProfitLockTab organizations={ORGS} />);
    fireEvent.click(await screen.findByRole("button", { name: action + " 2 nhà đã chọn" }));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "Kiểm tra lại cả hai nhà" } });
    state.profitState = { ...TRANG_THAI, rows: [TRANG_THAI.rows[0], { ...TRANG_THAI.rows[1], is_settlement: true }] };
    rerender(<ProfitLockTab organizations={ORGS} />);
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(state.impactArgs.at(-1)?.enabled).toBe(false);
    fireEvent.click(await screen.findByRole("button", { name: action + " 1 nhà đã chọn" }));
    expect(state.impactArgs.at(-1)?.buildingIds).toEqual([B1]);
    expect((within(await screen.findByRole("alertdialog")).getByRole("textbox") as HTMLTextAreaElement).value).toBe("");
    expect([...state.unlockCalls, ...state.resetCalls]).toEqual([]);
  });

  it.each(["Mở khoá", "Đặt lại"])("%s hiện đúng hướng dẫn khi máy chủ nhận ra nhà vận hành", async action => {
    const message = "Nhà vận hành hộ trong kỳ chỉ xử lý tại Quyết toán vận hành.";
    state.operationError = Object.assign(new Error(message), { code: "55000" });
    render(<ProfitLockTab organizations={ORGS} />);
    fireEvent.click(await screen.findByRole("button", { name: action + " 2 nhà đã chọn" }));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "Kiểm tra lại cả hai nhà" } });
    fireEvent.click(within(dialog).getByRole("button", { name: action + " 2 nhà" }));
    expect(await within(dialog).findByText(message)).toBeTruthy();
  });

  it("không dùng hash mới với bản chốt cũ còn trên bảng xem trước", async () => {
    state.profitState = { ...TRANG_THAI, can_lock: true };
    state.preview = { organization_id: ORG, period_month: KY, source_hash: "a".repeat(32), is_locked: true, is_stale: false,
      rows: [{ ...previewRow(), current_snapshot: { ...TRANG_THAI.rows[0], id: "snap-old" } }],
      blocking_vouchers: [], settlement_buildings: [] };
    render(<ProfitLockTab organizations={CLOSE_ORGS} />);
    expect((await screen.findByRole("button", { name: "Mở khoá 15KV" }) as HTMLButtonElement).disabled).toBe(true);
    await moBangSo();
    for (const action of ["Mở khoá", "Đặt lại"]) {
      expect((await screen.findByRole("button", { name: action + " 1 nhà đã chọn" }) as HTMLButtonElement).disabled).toBe(true);
    }
  });

  it.each(["Mở khoá", "Đặt lại"])("%s huỷ khi hash toàn kỳ đổi dù danh sách nhà giữ nguyên", async action => {
    const { rerender } = render(<ProfitLockTab organizations={ORGS} />);
    fireEvent.click(await screen.findByRole("button", { name: action + " 2 nhà đã chọn" }));
    await screen.findByRole("alertdialog");
    state.profitState = { ...TRANG_THAI, state_hash: "c".repeat(32) };
    rerender(<ProfitLockTab organizations={ORGS} />);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect([...state.unlockCalls, ...state.resetCalls]).toEqual([]);
  });

  it("không dùng cache đang tải lại hoặc lỗi để mở khoá hay đặt lại", async () => {
    state.stateFetching = true;
    const { rerender } = render(<ProfitLockTab organizations={ORGS} />);
    for (const action of ["Mở khoá", "Đặt lại"]) {
      expect((await screen.findByRole("button", { name: action + " 2 nhà đã chọn" }) as HTMLButtonElement).disabled).toBe(true);
    }
    state.stateFetching = false;
    state.stateError = true;
    rerender(<ProfitLockTab organizations={ORGS} />);
    for (const action of [/Mở khoá .* đã chọn/, /Đặt lại .* đã chọn/]) {
      expect((screen.getByRole("button", { name: action }) as HTMLButtonElement).disabled).toBe(true);
    }
  });

  it.each(["Mở khoá", "Đặt lại"])("report.blocked đóng hộp %s, giữ vùng chọn và buộc xác nhận mới", async action => {
    const report = { organizationId: ORG, period: KY, buildingIds: [B1, B2], partialView: false, filtered: false };
    const tab = (blocked: boolean) => <ProfitLockTab organizations={ORGS} report={{ ...report, blocked }} />;
    const { rerender } = render(tab(false));
    fireEvent.click(await screen.findByRole("checkbox", { name: "Chọn 102LVT", checked: true }));
    const name = action + " 1 nhà đã chọn";
    fireEvent.click(screen.getByRole("button", { name }));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "Đối chiếu lại tháng này" } });

    rerender(tab(true));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    const button = screen.getByRole("button", { name }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(state.impactArgs.at(-1)?.enabled).toBe(false);

    rerender(tab(false));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.getByRole("checkbox", { name: "Chọn 102LVT", checked: false })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name }));
    expect((within(await screen.findByRole("alertdialog")).getByRole("textbox") as HTMLTextAreaElement).value).toBe("");
    expect([...state.unlockCalls, ...state.resetCalls]).toEqual([]);
  });

  it("report.blocked đóng hộp chốt và giữ số điều chỉnh, lý do, ghi chú cùng vùng chọn", async () => {
    const report = { organizationId: ORG, period: KY, buildingIds: [B1, B2], partialView: false, filtered: false };
    const tab = (blocked: boolean) => <ProfitLockTab organizations={CLOSE_ORGS} report={{ ...report, blocked }} />;
    state.profitState = { ...TRANG_THAI, can_lock: true, rows: [], snapshot_count: 0, snapshot_ids: [], locked_count: 0 };
    state.preview = { organization_id: ORG, period_month: KY, source_hash: "c".repeat(32), is_locked: false,
      is_stale: false, rows: [previewRow(), { ...previewRow(), building_id: B2, building_name: "102LVT" }],
      blocking_vouchers: [], settlement_buildings: [] };
    const { rerender } = render(tab(false));
    await moBangSo();
    fireEvent.click(await screen.findByRole("checkbox", { name: "Chọn 102LVT", checked: true }));
    fireEvent.change(screen.getByLabelText("Điều chỉnh lợi nhuận 15KV"), { target: { value: "-25000" } });
    fireEvent.change(screen.getByLabelText("Lý do điều chỉnh 15KV"), { target: { value: "Sửa khoản chi 15KV" } });
    const name = "Chốt 1 nhà đã chọn";
    const button = screen.getByRole("button", { name }) as HTMLButtonElement;
    await waitFor(() => expect(button.disabled).toBe(false));
    fireEvent.click(button);
    fireEvent.change(within(await screen.findByRole("alertdialog")).getByLabelText("Ghi chú lần chốt (không bắt buộc)"), { target: { value: "Chốt riêng 15KV" } });

    rerender(tab(true));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(state.closeCalls).toEqual([]);

    rerender(tab(false));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.getByDisplayValue("-25000")).toBeTruthy();
    expect(screen.getByDisplayValue("Sửa khoản chi 15KV")).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: "Chọn 102LVT", checked: false })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Chốt 15KV" }));
    await waitFor(() => expect(state.closeCalls).toMatchObject([{ buildingIds: [B1], reason: "Chốt riêng 15KV" }]));
  });

  it.each([true, false])("thiếu mô hình ngoài bộ lọc chặn mọi thao tác ghi (canLock=%s)", async canLock => {
    state.profitState = { ...TRANG_THAI, can_lock: canLock,
      rows: [TRANG_THAI.rows[0], { ...TRANG_THAI.rows[1], is_settlement: undefined }] };
    state.preview = { organization_id: ORG, period_month: KY, source_hash: "c".repeat(32), is_locked: true,
      is_stale: false, rows: [{ ...previewRow(), current_snapshot: TRANG_THAI.rows[0] }],
      blocking_vouchers: [], settlement_buildings: [] };
    const report = { organizationId: ORG, period: KY, buildingIds: [B1], partialView: true, filtered: true };
    render(<ProfitLockTab organizations={canLock ? CLOSE_ORGS : ORGS} report={report} />);
    if (canLock) await moBangSo();
    expect(await screen.findByLabelText("Chọn 15KV")).toBeTruthy();
    const actions = canLock ? ["Chốt lại", "Mở khoá", "Đặt lại"] : ["Mở khoá", "Đặt lại"];
    for (const action of actions) {
      expect((await screen.findByRole("button", { name: action + " 1 nhà đã chọn" }) as HTMLButtonElement).disabled).toBe(true);
    }
  });

  it("nhà vận hành đã xoá mềm vắng ở preview không cản chốt chung hoặc bị đặt lại", async () => {
    const deleted = { ...TRANG_THAI.rows[1], building_deleted: true, is_settlement: true };
    state.profitState = { ...TRANG_THAI, can_lock: true, has_out_of_scope_snapshots: true,
      rows: [deleted], snapshot_ids: [deleted.id], snapshot_count: 1, locked_count: 1, active_real_snapshot_count: 0 };
    state.preview = { organization_id: ORG, period_month: KY, source_hash: "c".repeat(32), is_locked: false,
      is_stale: false, rows: [previewRow()], blocking_vouchers: [], settlement_buildings: [] };
    render(<ProfitLockTab organizations={CLOSE_ORGS} />);
    await moBangSo();
    fireEvent.click(await screen.findByRole("button", { name: "Chốt 1 nhà đã chọn" }));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Chốt 15KV" }));
    await waitFor(() => expect(state.closeCalls).toMatchObject([{ buildingIds: [B1] }]));
    expect(screen.queryByText(/nhà ảo hoặc đã xoá/)).toBeNull();
    expect((screen.getByRole("button", { name: "Đặt lại 0 nhà đã chọn" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("chỉ đặt lại nhà đã xoá ngoài bảng, kiểm hash và ID toàn kỳ, không đụng nhà vận hành hoặc nhà còn dùng", async () => {
    const deleted = { ...dong("old", "Nhà cũ"), building_deleted: true };
    const ids = [...TRANG_THAI.snapshot_ids, deleted.id];
    state.profitState = { ...TRANG_THAI, has_out_of_scope_snapshots: true,
      rows: [TRANG_THAI.rows[0], { ...TRANG_THAI.rows[1], is_settlement: true, building_deleted: true }, deleted],
      snapshot_count: 3, locked_count: 3, active_real_snapshot_count: 1, snapshot_ids: ids, can_lock: true };
    state.preview = { organization_id: ORG, period_month: KY, source_hash: "a".repeat(32), is_locked: true, is_stale: false,
      rows: [{ ...previewRow(), current_snapshot: TRANG_THAI.rows[0] }], blocking_vouchers: [],
      settlement_buildings: [] };
    const report = { organizationId: ORG, period: KY, buildingIds: [B1], partialView: false, filtered: true };
    const { rerender } = render(<ProfitLockTab organizations={CLOSE_ORGS} report={report} />);
    const button = await screen.findByRole("button", { name: "Đặt lại 1 nhà ảo hoặc đã xoá" });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    rerender(<ProfitLockTab organizations={CLOSE_ORGS} report={{ ...report, filtered: false, buildingIds: [B1, B2] }} />);
    fireEvent.click(button);
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText("Nhà cũ")).toBeTruthy();
    expect(state.impactArgs.at(-1)?.buildingIds).toEqual(["old"]);
    fireEvent.change(within(dialog).getByLabelText("Lý do đặt lại"), { target: { value: "Đối chiếu bản chốt của nhà đã xoá" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Đặt lại 1 nhà" }));
    await waitFor(() => expect(state.resetCalls).toMatchObject([{
      targetBuildingIds: ["old"], expectedSnapshotIds: ids, expectedStateHash: TRANG_THAI.state_hash,
      organizationId: ORG, periodMonth: KY,
    }]));
  });
});

describe("ProfitLockTab — lỗi chốt tháng", () => {
  const CAU_55000 =
    "Còn 2 phiếu chờ duyệt trong tháng 07/2026 của toà 15KV: PC2607001, PC2607002 — duyệt hoặc huỷ trước khi chốt.";

  it("câu 55000 chỉ hướng dẫn kiểm tra lại, không lộ mã phiếu", async () => {
    state.closeError = Object.assign(new Error(CAU_55000), { code: "55000" });
    state.closeVariables = { organizationId: ORG, periodMonth: KY };
    render(<ProfitLockTab organizations={ORGS} />);
    expect(await screen.findByText(/Còn phiếu chờ duyệt trong tháng/)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/PC260700[12]/);
  });

  it("lỗi của lượt chốt tháng khác không treo sang tháng đang xem", async () => {
    state.closeError = new Error(CAU_55000);
    state.closeVariables = { organizationId: ORG, periodMonth: "2000-01-01" };
    render(<ProfitLockTab organizations={ORGS} />);
    await screen.findByRole("checkbox", { name: "Chọn tất cả nhà" });
    expect(screen.queryByText(/Còn phiếu chờ duyệt trong tháng/)).toBeNull();
  });
});

describe("ProfitLockTab — tháng chốt kiểu cũ (N-A3-01)", () => {
  it("đọc bản chốt thiếu chi tiết nguồn, hiện Chưa lưu thay vì số 0", async () => {
    state.profitState = readProfitState({
      ...TRANG_THAI,
      rows: TRANG_THAI.rows.map(row => ({ ...row, source_revenue: null, source_expense: null, is_stale: true })),
    }, ORG, KY);
    render(<ProfitLockTab organizations={ORGS} />);
    const checkbox = await screen.findByRole('checkbox', { name: 'Chọn 15KV' });
    const cells = within(checkbox.closest('tr')!).getAllByRole('cell');
    expect(cells[2].textContent).toBe('Chưa lưu');
    expect(cells[3].textContent).toBe('Chưa lưu');
    expect(cells[4].textContent).toContain('1.000.000');
    expect(screen.queryByText('Chưa tải được số liệu chốt lợi nhuận.')).toBeNull();
    expect(state.closeCalls).toHaveLength(0);
    expect(state.unlockCalls).toHaveLength(0);
  });

  it.each(["CARRY_FORWARD", "RETAINED_EARNINGS"])("loại DRAFT %s khỏi KPI lịch sử và tổng chuyển kỳ", async disposition => {
    state.profitState = readProfitState({ ...TRANG_THAI, locked_count: 1, draft_count: 1, rows: [
      { ...TRANG_THAI.rows[0], shareholder_allocated_amount: 600_000, house_pool_amount: 100_000,
        unallocated_profit: 300_000, unallocated_disposition: "RETAINED_EARNINGS" },
      { ...TRANG_THAI.rows[1], status: "DRAFT", locked_at: null, shareholder_allocated_amount: 800_000,
        house_pool_amount: 50_000, unallocated_profit: 150_000, unallocated_disposition: disposition },
    ] }, ORG, KY);
    const { container } = render(<ProfitLockTab organizations={ORGS} />);
    expect(await screen.findByLabelText("Chọn 102LVT")).toBeTruthy();
    expect(screen.getByText(/1\/2 nhà/)).toBeTruthy();
    for (const selector of [".ph-kpi__value", ".ph-lock-total"]) {
      const values = Array.from(container.querySelectorAll(selector), el => el.textContent);
      expect(values.slice(-3)).toEqual([expect.stringMatching(/^1\.000\.000/), expect.stringMatching(/^700\.000/), expect.stringMatching(/^300\.000/)]);
    }
    expect(screen.queryByText(/^Chuyển kỳ sau 150\.000/)).toBeNull();
    expect(screen.queryByTitle(/15KV · 102LVT/)).toBeNull();
  });

  it("tách chuyển kỳ có dấu khỏi phần giữ lại, cộng góp theo nhà đúng một lần", async () => {
    state.profitState = { ...TRANG_THAI, rows: [
      { ...TRANG_THAI.rows[0], shareholder_allocated_amount: 1_120_000, unallocated_profit: -120_000,
        unallocated_disposition: "CARRY_FORWARD" },
      { ...TRANG_THAI.rows[1], shareholder_allocated_amount: 500_000, house_pool_amount: 200_000,
        unallocated_profit: 300_000, unallocated_disposition: "LEGACY_RETAINED_UNALLOCATED" },
    ] };
    render(<ProfitLockTab organizations={ORGS} />);
    const cells = within((await screen.findByLabelText("Chọn 15KV")).closest("tr")!).getAllByRole("cell");
    expect(cells[10].textContent).toMatch(/^0/);
    expect(cells[11].textContent).toMatch(/-120\.000.*Chuyển kỳ sau/);
    expect(screen.getByText(/^Chuyển kỳ sau -120\.000/)).toBeTruthy();
    expect(screen.getAllByText(/1\.820\.000/)).toHaveLength(2);
    expect(screen.getAllByText(/^300\.000/)).toHaveLength(3);
    expect(screen.queryByText(/180\.000/)).toBeNull();
  });

  it("lúc xem hiện 'Giữ lại (chốt kiểu cũ)', không gắn đỏ 'Chưa chọn'", async () => {
    const cu = {
      ...dong(B1, "15KV"),
      unallocated_profit: 100_000,
      shareholder_percent_total: 90,
      shareholder_allocated_amount: 900_000,
      unallocated_disposition: "LEGACY_RETAINED_UNALLOCATED",
      unallocated_disposition_reason: "Chốt trước V3",
    } as unknown as ProfitCloseStateRow;
    state.profitState = { ...TRANG_THAI, rows: [cu], snapshot_ids: ["snap-15KV"], snapshot_count: 1, locked_count: 1, real_building_count: 1, active_real_snapshot_count: 1 };
    render(<ProfitLockTab organizations={ORGS} />);
    expect((await screen.findAllByText(/Giữ lại \(chốt kiểu cũ\)/)).length).toBeGreaterThan(0);
    expect(screen.queryByText("Chưa chọn")).toBeNull();
  });
});

const CLOSE_ORGS = [{ ...ORGS[0], can_lock: true }];
const previewRow = (): ProfitClosePreview['rows'][number] => ({
 building_id: B1, building_name: '15KV', revenue: 2000000, expense: 1000000, computed_profit: 1000000, adjustment_amount: 0,
 management_salary: 0, distributable_profit: 1000000, shareholder_percent_total: 100, shareholder_allocated_amount: 1000000, unallocated_profit: 0, unallocated_disposition: null, unallocated_disposition_reason: null,
 source_hash: 'a'.repeat(32), is_stale: false, stale_reason: null, delta_profit: 0, shareholder_allocations: [], manager_allocations: [], current_snapshot: null,
});
/** Một nhà chưa chốt, mở ở kiểu từng nhà. */
async function moTungNha(rows = [previewRow()], report?: Parameters<typeof ProfitLockTab>[0]["report"], blockers: ProfitClosePreview['blocking_vouchers'] = []) {
 state.preview = { blocking_vouchers: blockers, settlement_buildings: [], organization_id: ORG, period_month: KY, source_hash: 'a'.repeat(32), is_locked: false, is_stale: false, rows };
 state.profitState = { ...TRANG_THAI, rows: [], snapshot_ids: [], snapshot_count: 0, locked_count: 0, can_lock: true };
 const tab = () => <MemoryRouter><ProfitLockTab organizations={CLOSE_ORGS} report={report} /></MemoryRouter>;
 const view = render(tab());
 const nha = await screen.findByRole("region", { name: "Chốt lợi nhuận 15KV" });
 return { nha, chot: within(nha).getByRole("button", { name: /^Chốt / }) as HTMLButtonElement, rerender: () => view.rerender(tab()) };
}
async function mountClose(rowPatch: Partial<ProfitClosePreview['rows'][number]> = {}, sourceHash='a'.repeat(32)) {
 state.preview = { blocking_vouchers: [], settlement_buildings: [], organization_id: ORG, period_month: KY, source_hash: sourceHash, is_locked: false, is_stale: false, rows: [{ ...previewRow(), ...rowPatch }] };
 state.profitState = { ...TRANG_THAI, rows: [], snapshot_ids: [], snapshot_count: 0, locked_count: 0, can_lock: true };
 render(<ProfitLockTab organizations={CLOSE_ORGS} />);
 await moBangSo();
 const all = await screen.findByRole('checkbox', { name: 'Chọn tất cả nhà' });
 if (all.getAttribute('aria-checked') !== 'true') fireEvent.click(all);
 const button = await screen.findByRole('button', { name: 'Chốt 1 nhà đã chọn' });
 await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
 return button;
}
it('cột tỷ lệ tính cả phần góp theo nhà và giữ nguyên phần còn lại', async () => {
  await mountClose({ shareholder_percent_total: 11, shareholder_allocated_amount: 110000,
    house_pool_percent: 88, house_pool_amount: 880000, unallocated_profit: 10000 });
  expect(screen.getByText('99%')).toBeTruthy();
  expect(screen.getByText('Trong đó góp theo nhà 88%')).toBeTruthy();
  expect(screen.queryByText('11%')).toBeNull();
});
it('vùng chọn trống hiện đỏ/focus checkbox, không disable toast-only', async () => {
 await mountClose(); const all = screen.getByRole('checkbox', { name: 'Chọn tất cả nhà' }); fireEvent.click(all);
 const button = screen.getByRole('button', { name: 'Chốt 0 nhà đã chọn' }) as HTMLButtonElement; expect(button.disabled).toBe(false); fireEvent.click(button);
 await waitFor(() => expect(document.activeElement).toBe(all)); expect(all.getAttribute('aria-invalid')).toBe('true'); expect(document.getElementById('profitBuildings-error')?.textContent).toMatch(/Chọn ít nhất một nhà/); expect(state.closeCalls).toHaveLength(0);
});
it.each(['abc', '-', '1,234'])('điều chỉnh draft %s giữ raw/đỏ/focus và không ghi giá trị cũ', async raw => {
 const button = await mountClose(); const amount = screen.getByLabelText('Điều chỉnh lợi nhuận 15KV') as HTMLInputElement;
 fireEvent.focus(amount); fireEvent.change(amount, { target: { value: raw } }); fireEvent.blur(amount); fireEvent.click(button);
 await waitFor(() => expect(document.activeElement).toBe(amount)); expect(amount.value).toBe(raw); expect(amount.getAttribute('aria-invalid')).toBe('true'); expect(state.closeCalls).toHaveLength(0); expect(screen.queryByRole('alertdialog')).toBeNull();
});
it('lý do điều chỉnh focus đúng ô dòng nhà, giữ số đã nhập', async () => {
 const button = await mountClose(); const amount = screen.getByLabelText('Điều chỉnh lợi nhuận 15KV') as HTMLInputElement; const reason = screen.getByLabelText('Lý do điều chỉnh 15KV');
 fireEvent.focus(amount); fireEvent.change(amount, { target: { value: '-123' } }); fireEvent.blur(amount); await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false)); fireEvent.click(button);
 await waitFor(() => expect(document.activeElement).toBe(reason)); expect(reason.getAttribute('aria-invalid')).toBe('true'); expect(amount.value).toBe('-123'); expect(state.closeCalls).toHaveLength(0);
});
it('phần giữ lại ghi theo tháng, không hỏi cách xử lý hay lý do riêng', async () => {
 const button = await mountClose({ unallocated_profit: 100000, shareholder_percent_total: 90, shareholder_allocated_amount: 900000 });
 expect(screen.queryByRole('combobox', { name: /Cách xử lý/ })).toBeNull();
 expect(screen.queryByLabelText(/Lý do xử lý phần chưa phân bổ/)).toBeNull();
 fireEvent.click(button);
 const hop = await screen.findByRole('alertdialog');
 expect(hop.textContent).toContain("Phần lợi nhuận giữ lại");
 fireEvent.click(within(hop).getByRole("button", { name: "Chốt 15KV" }));
 await waitFor(() => expect(state.closeCalls).toHaveLength(1));
 expect((state.closeCalls[0] as { adjustments: unknown[] }).adjustments).toEqual([
  { building_id: B1, adjustment_amount: 0, adjustment_reason: null, unallocated_disposition: 'RETAINED_EARNINGS', unallocated_disposition_reason: 'Tự động ghi phần lợi nhuận giữ lại theo tháng' },
 ]);
});

it("lọc một nhà theo báo cáo không mở rộng phạm vi lúc chọn tất cả hoặc xác nhận", async () => {
 state.preview = { blocking_vouchers: [], settlement_buildings: [], organization_id: ORG, period_month: KY, source_hash: "a".repeat(32),
  is_locked: false, is_stale: false, rows: [previewRow(), { ...previewRow(), building_id: B2, building_name: "Nhà khác" }] };
 render(<ProfitLockTab organizations={CLOSE_ORGS} report={{ organizationId:ORG, period:KY, filtered:true, partialView:true, buildingIds:[B1] }} />);
 expect(screen.queryByLabelText("Chọn tổ chức")).toBeNull();
 expect(screen.queryByLabelText("Chọn tháng")).toBeNull();
 expect(screen.queryByText("Nhà khác")).toBeNull();
 expect(screen.getByText(/Chốt đủ thu và chi/)).toBeTruthy();
 await moBangSo();
 const all = await screen.findByRole("checkbox", {name:"Chọn tất cả nhà"});
 fireEvent.click(all);
 fireEvent.click(all);
 fireEvent.click(await screen.findByRole("button",{name:"Chốt 1 nhà đã chọn"}));
 const hop = await screen.findByRole("alertdialog");
 fireEvent.click(within(hop).getByRole("button", { name: "Chốt 15KV" }));
 await waitFor(() => expect(state.closeCalls).toHaveLength(1));
 expect(state.closeCalls[0]).toMatchObject({organizationId:ORG,periodMonth:KY,buildingIds:[B1]});
});

describe("ProfitLockTab — rà 21/10 (F20 dò chi cố định, F07 nhãn, F60 lý do)", () => {
  const ALL_KEYS = FIXED_FEE_KINDS.map((k) => k.key);
  // 15KV chỉ bật Tiền nhà, mức giả 10tr/kỳ, tháng chưa có phiếu nào ⇒ THIẾU.
  const thieuTienNha = () =>
    computeProfitReportChecks({
      rows: [],
      buildings: [{ id: B1, name: "15KV", is_virtual: false, has_elevator: false, hidden_fixed_expenses: ALL_KEYS.filter((k) => k !== "tien_nha"), status: "ACTIVE" }],
      feeRates: [{ buildingId: B1, feeCategory: "tien_nha", defaultAmount: 10_000_000 }],
      expenseTypes: [],
      scopeBuildingIds: [B1],
      today: "2026-10-22",
    });

  it("còn khoản thiếu: phải xác nhận ngay tại mục, hộp chốt nhắc lại lựa chọn", async () => {
    state.lockChecks = { ...state.lockChecks, checks: thieuTienNha() };
    const { nha, chot } = await moTungNha();
    expect(within(nha).getByRole("button", { name: /Chưa có phiếu Tiền nhà/ }).getAttribute("aria-expanded")).toBe("true");
    expect(nha.textContent).toContain("có thể đang cao hơn thật khoảng 10.000.000");
    expect(chot.disabled).toBe(true);
    // Bảng số không phải đường vòng: bấm chốt thì quay về đúng nhà còn mục.
    await moBangSo();
    fireEvent.click(screen.getByRole("button", { name: "Còn 1 nhà chưa xong, mở nhà đầu tiên" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();

    fireEvent.click(await screen.findByRole("button", { name: "Tháng này không có khoản này" }));
    expect(state.markCalls).toEqual([{ buildingId: B1, keys: ["fixed:tien_nha"], kept: true }]);
    fireEvent.click(await screen.findByRole("button", { name: "Chốt 15KV" }));
    const hop = await screen.findByRole("alertdialog");
    expect(within(hop).getByText("1 mục giữ nguyên khi chốt")).toBeTruthy();
    expect(within(hop).getByText(/15KV: Chưa có phiếu Tiền nhà \(Tháng này không có khoản này\)/)).toBeTruthy();
    fireEvent.click(within(hop).getByRole("button", { name: "Chốt 15KV" }));
    await waitFor(() => expect(state.closeCalls).toMatchObject([{ buildingIds: [B1], reclose: false }]));
  });

  it("không có khoản thiếu: không bắt xác nhận gì, chốt được ngay", async () => {
    const { nha, chot } = await moTungNha();
    expect(within(nha).getByText("Máy không thấy mục nào cần xem")).toBeTruthy();
    fireEvent.click(chot);
    const hop = await screen.findByRole("alertdialog");
    expect(within(hop).queryByRole("checkbox")).toBeNull();
    fireEvent.click(within(hop).getByRole("button", { name: "Chốt 15KV" }));
    await waitFor(() => expect(state.closeCalls).toHaveLength(1));
  });

  it("lưu ghi chú cùng từng mục và ghi nhận mới khi thay phiên bản giá cùng số tiền", async () => {
    const config = thieuTienNha();
    state.lockChecks = { ...state.lockChecks, checks: config };
    const { nha, chot, rerender } = await moTungNha();
    const note = within(nha).getByLabelText("Ghi chú cho Chưa có phiếu Tiền nhà");
    fireEvent.change(note, { target: { value: "  Chủ nhà miễn tháng này  " } });
    fireEvent.click(within(nha).getByRole("button", { name: "Tháng này không có khoản này" }));
    expect(state.marks[0].answer).toBe("Tháng này không có khoản này · Chủ nhà miễn tháng này");
    expect(chot.disabled).toBe(false);
    config.fixedFees.issues[0].ruleVersion = "mức-mới";
    rerender();
    expect(chot.disabled).toBe(true);
    expect(within(nha).getByText(/Đã xác nhận nhưng số liệu vừa đổi/)).toBeTruthy();
    expect((within(nha).getByLabelText("Ghi chú cho Chưa có phiếu Tiền nhà") as HTMLInputElement).value).toBe("");
  });

  it("kiểm lại giữa lúc nhập ghi chú chỉ khóa nút xác nhận, giữ con trỏ và phần đang nhập", async () => {
    state.lockChecks = { ...state.lockChecks, checks: thieuTienNha() };
    const { nha, rerender } = await moTungNha();
    const note = within(nha).getByLabelText("Ghi chú cho Chưa có phiếu Tiền nhà") as HTMLInputElement;
    note.focus();
    fireEvent.change(note, { target: { value: "Chủ nhà" } });
    state.lockChecks = { ...state.lockChecks, isLoading: true, checks: null };
    rerender();
    const button = () => within(nha).getByRole("button", { name: "Tháng này không có khoản này" }) as HTMLButtonElement;
    expect(button().disabled).toBe(true);
    expect(note.disabled).toBe(false);
    expect(document.activeElement).toBe(note);
    fireEvent.change(note, { target: { value: "Chủ nhà miễn phí" } });
    state.lockChecks = { ...state.lockChecks, isLoading: false, checks: thieuTienNha() };
    rerender();
    expect(button().disabled).toBe(false);
    fireEvent.click(button());
    expect(state.marks[0].answer).toBe("Tháng này không có khoản này · Chủ nhà miễn phí");
  });

  it("nhà không đủ giá chỉ hỏi xác nhận giới hạn của nhà đang chốt", async () => {
    const config = thieuTienNha();
    Object.assign(config.fixedFees.issues[0], {
      status: "REVIEW", expected: null, actual: 500_000, profitAmount: 500_000, incomplete: true,
      vouchers: [{ voucherId: "v1", amount: 500_000, periods: [] }],
    });
    state.lockChecks = { ...state.lockChecks, checks: config };
    const { nha, chot } = await moTungNha([previewRow(), nhaKhac()]);
    expect(within(nha).getByText("Chưa kiểm đủ")).toBeTruthy();
    expect(within(nha).queryByText("Máy không thấy mục nào cần xem")).toBeNull();
    fireEvent.click(chot);
    const hop = await screen.findByRole("alertdialog");
    expect(within(hop).getByText(/15KV chưa kiểm đủ căn cứ cho Tiền nhà/)).toBeTruthy();
    expect((within(hop).getByRole("button", { name: "Chốt 15KV" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(hop).getByRole("button", { name: "Để sau" }));
    fireEvent.click(await screen.findByRole("button", { name: /^102LVT/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Chốt 102LVT" }));
    expect(within(await screen.findByRole("alertdialog")).queryByRole("checkbox")).toBeNull();
  });

  it("đang dò thì chờ; dò lỗi thì phải tự đối chiếu rồi tick (không chặn cứng)", async () => {
    state.lockChecks = { ...state.lockChecks, checks: null, isLoading: true };
    const dang = await moTungNha();
    expect(within(dang.nha).getByText("Đang kiểm tra")).toBeTruthy();
    expect(dang.chot.disabled).toBe(true);
    await moBangSo();
    expect((screen.getByRole("button", { name: "Chốt 1 nhà đã chọn" }) as HTMLButtonElement).disabled).toBe(true);
    cleanup();

    state.lockChecks = { ...state.lockChecks, checks: null, isLoading: false, isError: true };
    const { nha, chot } = await moTungNha();
    expect(within(nha).getByText("Chưa kiểm đủ")).toBeTruthy();
    expect(within(nha).queryByText("Máy không thấy mục nào cần xem")).toBeNull();
    fireEvent.click(chot);
    const hop = await screen.findByRole("alertdialog");
    expect(within(hop).getByText(/Chưa đối chiếu được chi cố định/)).toBeTruthy();
    const xacNhan = within(hop).getByRole("button", { name: "Chốt 15KV" }) as HTMLButtonElement;
    expect(xacNhan.disabled).toBe(true);
    fireEvent.click(within(hop).getByRole("checkbox", { name: "Đã tự đối chiếu phần máy chưa kiểm được" }));
    expect(xacNhan.disabled).toBe(false);
  });

  it.each([true, false])("nhà vận hành hộ tách khỏi chọn tất cả, không phụ thuộc quyền xem quyết toán (%s)", async (canView) => {
    state.lockChecks = { ...state.lockChecks, operatedBuildingIds: new Set(canView ? [B2] : []) };
    state.preview = { blocking_vouchers: [], settlement_buildings: [{building_id:B2,building_name:"Vận hành riêng",closed:true}], organization_id: ORG, period_month: KY,
      source_hash: "a".repeat(32), is_locked: false, is_stale: false, rows: [previewRow()] };
    render(<MemoryRouter><ProfitLockTab organizations={CLOSE_ORGS} /></MemoryRouter>);
    expect(await screen.findByText("Đã quyết toán")).toBeTruthy();
    const link = screen.queryByRole("link",{name: "Xem quyết toán vận hành"});
    if (canView) expect(link?.getAttribute("href")).toBe(`/reports/finance/quyet-toan-van-hanh?building=${B2}&month=${KY.slice(0,7)}`);
    else expect(link).toBeNull();
    await moBangSo();
    expect(screen.getByText("Đã quyết toán")).toBeTruthy();
    fireEvent.click(await screen.findByRole("button",{name:"Chốt 1 nhà đã chọn"}));
    const hop = await screen.findByRole("alertdialog");
    expect(hop.textContent).not.toContain("Vận hành riêng");
    fireEvent.click(within(hop).getByRole("button", { name: "Chốt 15KV" }));
    await waitFor(() => expect(state.closeCalls).toHaveLength(1));
    expect(state.closeCalls[0]).toMatchObject({buildingIds:[B1]});
  });

  it("F06: toà đã chốt có khoản phát sinh sau chốt ⇒ nhãn 'N khoản … (chưa cộng)'; không có thì không nhãn", async () => {
    const khoan = (voucher: string, building: string) => ({
      voucher_id: voucher, building_id: building, building_name: "x", month: KY, locked_at: "2026-08-02T00:00:00Z",
      code: "PT0001", name: "Thu HĐ", restricted: false, voucher_date: KY, type: "INCOME", invoice_month: KY.slice(0, 7),
      period_from: null, period_to: null, income: 1_000, expense: 0, created_at: "2026-08-05T00:00:00Z", approved_at: null,
    });
    state.postLock = {
      from: KY, to: KY, locked: [],
      after_lock: [khoan("v1", B1), khoan("v2", B1)],
    };
    render(<ProfitLockTab organizations={ORGS} />);
    const nhan = await screen.findAllByTestId("post-lock-label");
    expect(nhan).toHaveLength(1);
    expect(nhan[0]?.textContent).toBe("2 khoản phát sinh sau chốt (chưa cộng)");
    // chỉ hỏi các toà đang LOCKED của đúng tháng
    expect(state.postLockArgs).toMatchObject({ from: KY, to: KY, buildingIds: [B1, B2].sort(), enabled: true });
    cleanup();

    state.postLock = undefined;
    render(<ProfitLockTab organizations={ORGS} />);
    await screen.findByRole("checkbox", { name: "Chọn tất cả nhà" });
    expect(screen.queryByTestId("post-lock-label")).toBeNull();
  });

  it("lý do mở khoá là nguyên câu báo lỗi ⇒ không gửi, báo đúng lỗi", async () => {
    const hop = await moHopMoKhoa();
    const oLyDo = within(hop).getByLabelText("Lý do mở khoá");
    fireEvent.change(oLyDo, { target: { value: "Lý do mở khoá phải có 8–1000 ký tự" } });
    fireEvent.click(within(hop).getByRole("button", { name: "Mở khoá 2 nhà" }));
    expect(await within(hop).findByText(UNLOCK_REASON_SYSTEM_MESSAGE)).toBeTruthy();
    expect(state.unlockCalls).toHaveLength(0);
  });

  it("lý do giữ lại cũ là câu báo lỗi không được chép lại vào lần ghi", async () => {
    const button = await mountClose({unallocated_profit: 100000, unallocated_disposition: "RETAINED_EARNINGS",
      unallocated_disposition_reason: "Lý do xử lý phải có 8–500 ký tự", shareholder_percent_total: 90, shareholder_allocated_amount: 900000});
    fireEvent.click(button);
    const hop = await screen.findByRole("alertdialog");
    fireEvent.click(within(hop).getByRole("button", { name: "Chốt 15KV" }));
    await waitFor(() => expect(state.closeCalls).toHaveLength(1));
    expect(JSON.stringify(state.closeCalls[0])).not.toContain("8–500 ký tự");
  });
});

it('preview thiếu source hash hiện inline reload, giữ điều chỉnh và không mở xác nhận',async()=>{const button=await mountClose({},'');fireEvent.click(button);const alert=(await screen.findByText('Chưa xác nhận được dữ liệu nguồn. Tải lại số liệu trước khi chốt.')).closest('[role="alert"]') as HTMLElement;expect(alert).toBeTruthy();expect(within(alert).getByRole('button',{name:'Tải lại số liệu'})).toBeTruthy();expect(screen.queryByRole('alertdialog')).toBeNull();expect(state.closeCalls).toHaveLength(0);});

// Chủ báo 29/10 + 14/11: mỗi lần chọn cách xử lý / gõ lý do là "trang giựt một cái load màn
// hình" — khoá preview đổi theo từng phím ⇒ cả tab thành khung xương, ô đang gõ bị gỡ khỏi DOM.
describe("ProfitLockTab — không tải lại preview khi gõ lý do / chọn cách xử lý", () => {
  const residual = { unallocated_profit: 100000, shareholder_percent_total: 90, shareholder_allocated_amount: 900000 };
  const lastArgs = () => state.previewArgs[state.previewArgs.length - 1];

  it("gõ lý do điều chỉnh không tải lại hay mất focus", async () => {
    await mountClose(residual);
    const before = lastArgs();
    const reason = screen.getByLabelText("Lý do điều chỉnh 15KV") as HTMLInputElement;
    reason.focus();
    fireEvent.change(reason, { target: { value: "lý do điều chỉnh dài" } });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 400)); });
    expect(lastArgs()).toBe(before);
    expect(document.activeElement).toBe(reason);
    expect(reason.value).toBe("lý do điều chỉnh dài");
  });

  it("đổi số điều chỉnh mới gửi preview — chỉ số tiền, sau debounce", async () => {
    await mountClose(residual);
    const amount = screen.getByLabelText("Điều chỉnh lợi nhuận 15KV") as HTMLInputElement;
    amount.focus();
    fireEvent.change(amount, { target: { value: "150000" } });
    expect(JSON.parse(lastArgs())).toEqual([]);
    await waitFor(() => expect(JSON.parse(lastArgs())).toEqual([
      { building_id: B1, adjustment_amount: 150000, adjustment_reason: null, unallocated_disposition: null, unallocated_disposition_reason: null },
    ]));
    expect(document.activeElement).toBe(amount);
  });

  it("chốt ghi theo tháng kể cả khi có nháp chuyển kỳ cũ", async () => {
    const button = await mountClose({ ...residual, unallocated_disposition: "CARRY_FORWARD" });
    fireEvent.click(button);
    const hop = await screen.findByRole("alertdialog");
    fireEvent.click(within(hop).getByRole("button", { name: "Chốt 15KV" }));
    await waitFor(() => expect(state.closeCalls).toHaveLength(1));
    expect((state.closeCalls[0] as { adjustments: unknown[] }).adjustments).toEqual([
      { building_id: B1, adjustment_amount: 0, adjustment_reason: null, unallocated_disposition: "RETAINED_EARNINGS", unallocated_disposition_reason: "Tự động ghi phần lợi nhuận giữ lại theo tháng" },
    ]);
  });

  it("đang tải số liệu thì thanh chọn tổ chức/tháng vẫn hiện, chỉ vùng số liệu chờ", async () => {
    state.previewPending = true;
    state.profitState = { ...TRANG_THAI, rows: [], snapshot_ids: [], snapshot_count: 0, locked_count: 0, can_lock: true };
    render(<ProfitLockTab organizations={CLOSE_ORGS} />);
    expect(await screen.findByRole("combobox", { name: "Chọn tổ chức" })).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Chọn tháng" })).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: "Chọn tất cả nhà" })).toBeNull();
  });
});

// D2.11: mở khoá / đặt lại / chốt lại tháng lợi nhuận đã trả qua lương ⇒ liệt kê ai, bao nhiêu, phiếu
// lương nào, sổ tổng thành bao nhiêu; phải tick "tôi hiểu". E14 đang tải / lỗi ⇒ khoá nút (đóng an toàn).
describe("ProfitLockTab — ảnh hưởng tới lương và sổ tổng (D2.11)", () => {
  const LY_DO = "Sửa phiếu PC2607001 nhập sai số tiền";
  const ACK = "Đã hiểu ảnh hưởng tới lương và sổ tổng";

  it("mở khoá: có người nhận qua lương ⇒ liệt kê và khoá nút tới khi tick; gửi đúng phạm vi E14", async () => {
    state.impact = { ...state.impact, data: impactOf([DA_TRA_QUA_LUONG], [SO_TONG_DOI]) };
    const hop = await moHopMoKhoa();
    const muc = within(hop).getByTestId("profit-salary-impact");
    expect(muc.textContent).toMatch(/Cổ đông A đã nhận 2\.000\.000 đ lợi nhuận tháng này qua lương/);
    expect(muc.textContent).toMatch(/PC0001 \(đã chi\)/);
    // Số dư RÒNG của sổ tổng âm thì nói "âm" — "tạm ứng" là con số khác (đọc từ vị thế).
    expect(muc.textContent).toMatch(/sổ tổng 1\.000\.000 đ → âm 2\.000\.000 đ/);
    expect(within(muc).getByText("thành âm")).toBeTruthy();
    expect(state.impactArgs.at(-1)).toEqual({ organizationId: ORG, periodMonth: KY, buildingIds: [B1, B2], enabled: true });

    fireEvent.change(within(hop).getByLabelText("Lý do mở khoá"), { target: { value: LY_DO } });
    const nut = within(hop).getByRole("button", { name: "Mở khoá 2 nhà" }) as HTMLButtonElement;
    expect(nut.disabled).toBe(true);
    fireEvent.click(nut);
    expect(state.unlockCalls).toHaveLength(0);

    fireEvent.click(within(hop).getByRole("checkbox", { name: ACK }));
    await waitFor(() => expect(nut.disabled).toBe(false));
    fireEvent.click(nut);
    await waitFor(() => expect(state.unlockCalls).toHaveLength(1));
  });

  it("mở khoá: E14 lỗi ⇒ câu lỗi + Thử lại, nút khoá (không mở khoá mù)", async () => {
    const refetch = vi.fn();
    state.impactRefetch = refetch;
    state.impact = {
      data: undefined, isLoading: false, isFetching: false, isError: true,
      error: { code: "42501", message: "SALARY_PROFIT_DENIED: không có quyền" },
    };
    const hop = await moHopMoKhoa();
    fireEvent.change(within(hop).getByLabelText("Lý do mở khoá"), { target: { value: LY_DO } });
    const nut = within(hop).getByRole("button", { name: "Mở khoá 2 nhà" }) as HTMLButtonElement;
    expect(nut.disabled).toBe(true);
    expect(within(hop).getByText(/tạm khoá nút để an toàn/)).toBeTruthy();
    fireEvent.click(within(hop).getByRole("button", { name: "Thử lại" }));
    expect(refetch).toHaveBeenCalledTimes(1);
    fireEvent.click(nut);
    expect(state.unlockCalls).toHaveLength(0);
  });

  it("mở khoá: E14 đang tải ⇒ nút khoá", async () => {
    state.impact = { data: undefined, isLoading: true, isFetching: true, isError: false, error: null };
    const hop = await moHopMoKhoa();
    fireEvent.change(within(hop).getByLabelText("Lý do mở khoá"), { target: { value: LY_DO } });
    expect((within(hop).getByRole("button", { name: "Mở khoá 2 nhà" }) as HTMLButtonElement).disabled).toBe(true);
    expect(within(hop).getByText(/Đang kiểm ai đã nhận/)).toBeTruthy();
  });

  it("mở khoá: không ai nhận qua lương ⇒ như cũ, không ô tick", async () => {
    const hop = await moHopMoKhoa();
    expect(within(hop).getByTestId("profit-salary-impact-empty")).toBeTruthy();
    expect(within(hop).queryByRole("checkbox", { name: ACK })).toBeNull();
    fireEvent.change(within(hop).getByLabelText("Lý do mở khoá"), { target: { value: LY_DO } });
    fireEvent.click(within(hop).getByRole("button", { name: "Mở khoá 2 nhà" }));
    await waitFor(() => expect(state.unlockCalls).toHaveLength(1));
  });

  it("đặt lại: cùng luật — có ảnh hưởng ⇒ khoá tới khi tick, E14 theo đúng nhà đang đặt lại", async () => {
    state.impact = { ...state.impact, data: impactOf([DA_TRA_QUA_LUONG], [SO_TONG_DOI]) };
    render(<ProfitLockTab organizations={ORGS} />);
    await chonHetNha();
    fireEvent.click(screen.getByRole("button", { name: "Đặt lại 2 nhà đã chọn" }));
    const hop = await screen.findByRole("alertdialog");
    expect(state.impactArgs.at(-1)).toEqual({ organizationId: ORG, periodMonth: KY, buildingIds: [B1, B2].sort(), enabled: true });
    fireEvent.change(within(hop).getByLabelText("Lý do đặt lại"), { target: { value: LY_DO } });
    const nut = within(hop).getByRole("button", { name: "Đặt lại 2 nhà" }) as HTMLButtonElement;
    expect(nut.disabled).toBe(true);
    fireEvent.click(within(hop).getByRole("checkbox", { name: ACK }));
    await waitFor(() => expect(nut.disabled).toBe(false));
    fireEvent.click(nut);
    await waitFor(() => expect(state.resetCalls).toHaveLength(1));
  });

  it("chốt lại tháng đã chốt: có người nhận qua lương ⇒ hộp chốt lại liệt kê + bắt tick", async () => {
    state.impact = { ...state.impact, data: impactOf([DA_TRA_QUA_LUONG], [SO_TONG_DOI]) };
    const daChot = {
      id: "snap-15KV", status: "LOCKED" as const, computed_profit: 1_000_000, adjustment_amount: 0, adjustment_reason: null,
      adjusted_profit: 1_000_000, management_salary: 0, distributable_profit: 1_000_000, shareholder_percent_total: 100,
      shareholder_allocated_amount: 1_000_000, unallocated_profit: 0, unallocated_disposition: null,
      unallocated_disposition_reason: null, source_hash: "b".repeat(32), locked_at: "2026-08-02T00:00:00Z",
    };
    state.preview = { blocking_vouchers: [], settlement_buildings: [], organization_id: ORG, period_month: KY, source_hash: "a".repeat(32), is_locked: true, is_stale: false, rows: [{ ...previewRow(), current_snapshot: daChot }] };
    state.profitState = { ...TRANG_THAI, rows: [dong(B1, "15KV")], snapshot_ids: ["snap-15KV"], snapshot_count: 1, locked_count: 1, can_lock: true };
    render(<ProfitLockTab organizations={CLOSE_ORGS} />);
    await moBangSo();
    const nutChotLai = await screen.findByRole("button", { name: "Chốt lại 1 nhà đã chọn" });
    await waitFor(() => expect((nutChotLai as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(nutChotLai);
    const hop = await screen.findByRole("alertdialog");
    expect(within(hop).getByTestId("profit-salary-impact-paid").textContent).toMatch(/Cổ đông A đã nhận 2\.000\.000 đ/);
    expect(state.impactArgs.at(-1)).toEqual({ organizationId: ORG, periodMonth: KY, buildingIds: [B1], enabled: true });
    const chot = within(hop).getByRole("button", { name: "Chốt lại 15KV" }) as HTMLButtonElement;
    expect(chot.disabled).toBe(true);
    fireEvent.click(within(hop).getByRole("checkbox", { name: ACK }));
    await waitFor(() => expect(chot.disabled).toBe(false));
    // Lý do chốt lại nhập ngay trong hộp, thiếu thì đỏ và focus chứ không ghi.
    fireEvent.click(chot);
    const lyDo = within(hop).getByLabelText("Lý do chốt lại");
    await waitFor(() => expect(document.activeElement).toBe(lyDo));
    expect(lyDo.getAttribute("aria-invalid")).toBe("true");
    expect(state.closeCalls).toEqual([]);
    fireEvent.change(lyDo, { target: { value: "Sửa phiếu thu nhập sai rồi chốt lại" } });
    fireEvent.click(chot);
    await waitFor(() => expect(state.closeCalls).toHaveLength(1));
  });

  it("chốt lần đầu (chưa chốt) không hỏi E14", async () => {
    const button = await mountClose();
    fireEvent.click(button);
    const hop = await screen.findByRole("alertdialog");
    expect(within(hop).queryByTestId("profit-salary-impact")).toBeNull();
    expect(state.impactArgs.every((args) => !args.enabled)).toBe(true);
  });
});

const nhaKhac = () => ({ ...previewRow(), building_id: B2, building_name: "102LVT" });
const vanDe = (kind: ProfitReviewIssue["kind"], buildingId: string, key: string, them: Partial<ProfitReviewIssue> = {}): ProfitReviewIssue =>
  ({ kind, buildingId, key, label: "Cần xem", detail: "Chi tiết", ...them });

describe("Chốt theo từng nhà", () => {
  const report = { organizationId: ORG, period: KY, filtered: false, partialView: false };

  it("phiếu bắt buộc hiện đúng nhà, mở được phiếu và không có nút bỏ qua", async () => {
    const onVoucher = vi.fn();
    const { nha, chot } = await moTungNha([previewRow(), nhaKhac()], { ...report, filtered: true, buildingIds: [B1], onVoucher }, [
      { building_id: B1, type: "INCOME", voucher_id: "thu-1", code: "THU-01" },
      { building_id: B2, type: "EXPENSE", voucher_id: "chi-2", code: "CHI-02" },
    ]);
    expect(within(nha).getByText("Phiếu thu THU-01 chưa bấm Thu")).toBeTruthy();
    expect(screen.queryByText(/CHI-02/)).toBeNull();
    expect(chot.disabled).toBe(true);
    fireEvent.click(within(nha).getByRole("button", { name: "Mở phiếu thu" }));
    expect(onVoucher).toHaveBeenCalledWith("thu-1");
    // Từ bảng số, nút chốt đưa về đúng nhà còn phiếu.
    await moBangSo();
    const nut = screen.getByRole("button", { name: "Còn 1 nhà chưa xong, mở nhà đầu tiên" });
    expect(nut.title).toContain("THU-01");
    fireEvent.click(nut);
    await waitFor(() => expect(document.activeElement?.id).toBe("profit-close-house"));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect([...state.closeCalls, ...state.markCalls]).toEqual([]);
  });

  it("ẩn mã khi preview thiếu ID phiếu, cả ở danh sách, mục và gợi ý của nút", async () => {
    const { nha } = await moTungNha([previewRow()], undefined, [{ building_id: B1, type: "EXPENSE", voucher_id: null, code: "PC-PRIVATE" }]);
    expect(within(nha).getByText("Phiếu chi đang cần rà")).toBeTruthy();
    await moBangSo();
    expect(screen.getByRole("button", { name: /Còn 1 nhà chưa xong/ }).title).toContain("Phiếu chi");
    expect(document.body.innerHTML).not.toContain("PC-PRIVATE");
  });

  it.each([false, true])("lịch sử kỳ cũ không cần xác nhận, không lặp ghi chú đã hiện ở đầu báo cáo (%s)", async feeHistoryShown => {
    state.lockChecks.checks!.fixedFees.historyIncomplete = true;
    const { chot } = await moTungNha([previewRow()], { ...report, feeHistoryShown, buildingIds: [B1] });
    expect(screen.queryAllByText(/chưa lưu đủ quy tắc chi phí/)).toHaveLength(feeHistoryShown ? 0 : 1);
    expect(chot.disabled).toBe(false);
    fireEvent.click(chot);
    const hop = await screen.findByRole("alertdialog");
    expect(within(hop).queryByRole("checkbox")).toBeNull();
    expect((within(hop).getByRole("button", { name: "Chốt 15KV" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("công nợ, chỉ số và tỷ lệ cổ đông không cản chốt, chỉ nhắc lại ở hộp xác nhận", async () => {
    state.lockChecks = { ...state.lockChecks, issues: [
      vanDe("debt", B1, "no-1", { invoiceId: "hd-1", roomName: "101", amount: 1_500_000 }), vanDe("meter", B1, "so-1", { roomName: "102" }),
    ] };
    const { chot } = await moTungNha([{ ...previewRow(), shareholder_percent_total: 0, unallocated_profit: 1_000_000, shareholder_allocated_amount: 0 }]);
    expect(chot.disabled).toBe(false);
    fireEvent.click(chot);
    const hop = await screen.findByRole("alertdialog");
    expect(within(hop).getByText("3 mục giữ nguyên khi chốt")).toBeTruthy();
    expect(within(hop).getByText(/1 hoá đơn còn nợ 1\.500\.000/)).toBeTruthy();
    fireEvent.click(within(hop).getByRole("button", { name: "Chốt 15KV" }));
    await waitFor(() => expect(state.closeCalls).toHaveLength(1));
    expect(state.markCalls).toEqual([]);
  });

  it("số liệu đổi sau khi xác nhận thì phải xem lại, kể cả lúc hộp chốt đang mở", async () => {
    const thieu = vanDe("rent", B1, "p1", { label: "Cần đối chiếu tiền phòng", detail: "Thiếu 3 ngày", roomId: "r1", roomName: "102" });
    state.lockChecks = { ...state.lockChecks, issues: [thieu] };
    const { nha, chot, rerender } = await moTungNha();
    fireEvent.click(within(nha).getByRole("button", { name: "Phòng này được miễn giảm" }));
    expect(within(nha).getByText(/Kế toán A xác nhận lúc 09:30/)).toBeTruthy();
    fireEvent.click(chot);
    const hop = await screen.findByRole("alertdialog");
    const xacNhan = within(hop).getByRole("button", { name: "Chốt 15KV" }) as HTMLButtonElement;
    expect(xacNhan.disabled).toBe(false);

    state.lockChecks = { ...state.lockChecks, issues: [{ ...thieu, detail: "Thiếu 9 ngày" }] };
    rerender();
    expect(xacNhan.disabled).toBe(true);
    expect(within(hop).getByText(/15KV vừa có mục mới phải xem: Phòng 102/)).toBeTruthy();
    fireEvent.click(xacNhan);
    expect(state.closeCalls).toEqual([]);
    fireEvent.click(within(hop).getByRole("button", { name: "Để sau" }));
    expect(await screen.findByText("Đã xác nhận nhưng số liệu vừa đổi, cần xem lại")).toBeTruthy();
    expect(chot.disabled).toBe(true);
  });

  it("nút chốt đếm cả nhà chưa kiểm đủ, phần máy chưa kiểm đổi thì phải tick lại", async () => {
    state.lockChecks = { ...state.lockChecks, errors: ["Chưa đọc được chỉ số."], isError: true, issues: [vanDe("rent", B2, "p2", { roomName: "201" })] };
    const { rerender } = await moTungNha([previewRow(), nhaKhac()]);
    expect(screen.getByText("Có phần máy chưa kiểm được")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Chốt 1 nhà" }));
    const hop = await screen.findByRole("alertdialog");
    const xacNhan = within(hop).getByRole("button", { name: "Chốt 15KV" }) as HTMLButtonElement;
    fireEvent.click(within(hop).getByRole("checkbox"));
    expect(xacNhan.disabled).toBe(false);
    state.lockChecks = { ...state.lockChecks, errors: ["Chưa đọc được hoá đơn."] };
    rerender();
    expect(xacNhan.disabled).toBe(true);
    fireEvent.click(within(hop).getByRole("checkbox"));
    fireEvent.click(xacNhan);
    await waitFor(() => expect(state.closeCalls).toMatchObject([{ buildingIds: [B1] }]));
  });

  it("nhà chung lương điều hành chờ nhau rồi chốt cùng một lần ghi", async () => {
    state.peers = {
      [B1]: { peerIds: [B2], peerNames: "102LVT", ruleLabels: "Nhóm A" }, [B2]: { peerIds: [B1], peerNames: "15KV", ruleLabels: "Nhóm A" },
    } as unknown as TotalGroupPeerMap;
    state.lockChecks = { ...state.lockChecks, issues: [vanDe("return", B2, "tra-1", { roomName: "201" })] };
    const { nha, chot } = await moTungNha([previewRow(), nhaKhac()]);
    expect(chot.textContent).toBe("Chốt 15KV và 102LVT");
    expect(chot.disabled).toBe(true);
    expect(within(nha).getByText("Chờ 102LVT")).toBeTruthy();
    fireEvent.click(within(nha).getByRole("button", { name: "Sang 102LVT" }));
    fireEvent.click(await screen.findByRole("button", { name: "Để sang tháng sau" }));
    fireEvent.click(screen.getByRole("button", { name: "Chốt 15KV và 102LVT" }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Chốt 15KV và 102LVT" }));
    await waitFor(() => expect(state.closeCalls).toMatchObject([{ buildingIds: [B1, B2] }]));
  });

  it("tải lại các xác nhận bị lỗi thì chưa chốt được, dù còn bản tải trước", async () => {
    state.marksError = true;
    const { chot } = await moTungNha();
    expect(chot.disabled).toBe(true);
    expect(screen.getByText(/Chưa tải được các mục đã xác nhận/)).toBeTruthy();
  });

  it("nhà đã chốt có số đổi, nhà cùng nhóm lương bị lọc ẩn: nói rõ vì sao chưa chốt lại được", async () => {
    state.peers = { [B1]: { peerIds: [B2], peerNames: "102LVT", ruleLabels: "Nhóm A" } } as unknown as TotalGroupPeerMap;
    state.profitState = { ...TRANG_THAI, can_lock: true };
    state.preview = { organization_id: ORG, period_month: KY, source_hash: "a".repeat(32), is_locked: true, is_stale: true,
      rows: [{ ...previewRow(), is_stale: true, current_snapshot: TRANG_THAI.rows[0] }], blocking_vouchers: [], settlement_buildings: [] };
    render(<ProfitLockTab organizations={CLOSE_ORGS} />);
    const nha = await screen.findByRole("region", { name: "Chốt lợi nhuận 15KV" });
    expect((within(nha).getByRole("button", { name: "Chốt lại 15KV" }) as HTMLButtonElement).disabled).toBe(true);
    expect(within(nha).getByText(/Số liệu nguồn đã đổi\. Nhóm lương “Nhóm A” còn thiếu 102LVT/)).toBeTruthy();
    // Cả tháng đã chốt thì không còn nút chốt một lượt.
    expect(screen.queryByText("Chưa có nhà nào xong")).toBeNull();
  });

  it("nhà đã chốt: chỉ mở khoá đúng nhà đang xem", async () => {
    state.profitState = { ...TRANG_THAI, can_lock: true };
    state.preview = { organization_id: ORG, period_month: KY, source_hash: "a".repeat(32), is_locked: true, is_stale: false,
      rows: [{ ...previewRow(), current_snapshot: TRANG_THAI.rows[0] }, { ...nhaKhac(), current_snapshot: TRANG_THAI.rows[1] }],
      blocking_vouchers: [], settlement_buildings: [] };
    render(<ProfitLockTab organizations={CLOSE_ORGS} />);
    fireEvent.click(await screen.findByRole("button", { name: /^102LVT/ }));
    const nha = screen.getByRole("region", { name: "Chốt lợi nhuận 102LVT" });
    expect(within(nha).queryByRole("button", { name: /Chốt/ })).toBeNull();
    fireEvent.click(within(nha).getByRole("button", { name: "Mở khoá 102LVT" }));
    const hop = await screen.findByRole("alertdialog");
    fireEvent.change(within(hop).getByLabelText("Lý do mở khoá"), { target: { value: "Sửa phiếu chi của nhà này" } });
    fireEvent.click(within(hop).getByRole("button", { name: "Mở khoá 1 nhà" }));
    await waitFor(() => expect(state.unlockCalls).toMatchObject([{ buildingIds: [B2] }]));
  });
});
