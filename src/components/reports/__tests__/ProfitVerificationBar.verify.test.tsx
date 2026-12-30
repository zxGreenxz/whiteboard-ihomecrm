// @vitest-environment jsdom
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { it, expect, vi, afterEach, describe } from "vitest";
import type { ProfitVerificationData } from "@/hooks/useProfitVerification";

const m = vi.hoisted(() => ({
  data: undefined as unknown,
  error: undefined as unknown,
  lastOpts: undefined as unknown,
  invoicePaid: undefined as number | undefined,
  invoicePaidOpts: undefined as unknown,
}));

const settled = (data: unknown, enabled: boolean) => ({
  data: enabled ? data : undefined,
  status: enabled && data !== undefined ? "success" : "pending",
  fetchStatus: enabled && data === undefined ? "fetching" : "idle",
  isLoading: enabled && data === undefined,
  isError: false,
  error: null,
  refetch: vi.fn(),
});

vi.mock("@/hooks/useProfitVerification", () => ({
  useProfitVerification: (opts: { enabled?: boolean }) => {
    m.lastOpts = opts;
    return { ...settled(m.data, opts.enabled !== false), isError: Boolean(m.error), error: m.error };
  },
  useProfitInvoicePaid: (opts: { enabled: boolean }) => {
    m.invoicePaidOpts = opts;
    return settled(m.invoicePaid, opts.enabled);
  },
}));

import { ProfitVerificationBar } from "../ProfitVerificationBar";

afterEach(() => {
  m.error = undefined;
  cleanup();
  vi.clearAllMocks();
});

const baseData: ProfitVerificationData = {
  nonKqkdIncome: 0,
  nonKqkdExpense: 0,
  noBookCount: 0,
  noBookTotal: 0,
  noBookIncome: 0,
  noBookExpense: 0,
  fa: null,
  cancelled: null,
};

const baseProps = {
  ym: "2026-09",
  monthLabel: "9",
  accrualMode: true,
  pnlOnly: true,
  totalIncome: 1000,
  totalExpense: 400,
  shownIncomeSum: 1000,
  shownExpenseSum: 400,
  hiddenCount: 0,
  hiddenIncomeSum: 0,
  hiddenExpenseSum: 0,
};

const engine = (income: number, expense: number, extra: [string, { name: string; income: number; expense: number }][] = []) => ({
  income,
  expense,
  byBuilding: new Map([["b1", { name: "Toà A", income, expense }], ...extra]),
});

describe("ProfitVerificationBar", () => {
  it("F12: chưa có số engine ⇒ WARNING, không hiện khớp", () => {
    m.data = { ...baseData };
    const states: string[] = [];
    render(<ProfitVerificationBar {...baseProps} accrualMode={false} onStateChange={(s) => states.push(s)} />);
    const text = document.body.textContent ?? "";
    expect(text).toContain("Chưa đối chiếu engine");
    expect(text).not.toContain("Khớp engine");
    expect(states.at(-1)).toBe("WARNING");
  });

  it("F12: khớp engine ⇒ OK, nhãn nói rõ phần đã tính lợi nhuận, không chữ LỆCH/≠/UNAVAILABLE", () => {
    m.data = { ...baseData, fa: engine(1000, 400) };
    const states: string[] = [];
    render(<ProfitVerificationBar {...baseProps} onStateChange={(s) => states.push(s)} />);
    const btn = screen.getByRole("button", { name: /Kiểm chứng T9/ });
    expect(btn.textContent).toContain("Thu = Σ dòng ✓");
    expect(btn.textContent).toContain("Chi = Σ dòng ✓");
    expect(btn.textContent).toContain("Khớp engine (phần đã tính lợi nhuận)");
    expect(btn.textContent).not.toMatch(/UNAVAILABLE|LỆCH|≠/);
    expect(states.at(-1)).toBe("OK");
  });

  it("thiếu nguồn kiểm chi không báo xanh khi khớp và vẫn nhận ra chênh tiền thật", () => {
    m.data = { ...baseData, fa: engine(1000, 400) };
    const states: string[] = [];
    const issue = "Chưa tải được phí cố định";
    const comparison: string[] = [];
    const props = { ...baseProps, feeReviewIssue: issue, onStateChange: (s: string) => states.push(s),
      onComparisonChange: (value: string) => comparison.push(value) };
    const { rerender } = render(<ProfitVerificationBar {...props} />);
    expect(states.at(-1)).toBe("UNAVAILABLE");
    expect(comparison.at(-1)).toBe("OK");
    expect(screen.getByText("Chưa kiểm đủ · " + issue)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Kiểm chứng T9/ }).textContent).not.toMatch(/Khớp engine|LỆCH/);
    rerender(<ProfitVerificationBar {...props} totalExpense={470} shownExpenseSum={470} />);
    expect(states.at(-1)).toBe("ERROR");
    expect(comparison.at(-1)).toBe("ERROR");
    expect(screen.getByText("Chưa kiểm đủ · " + issue)).toBeTruthy();
  });

  it.each([
    [{ code: "42501" }, "Thiếu quyền xem số liệu đối chiếu"],
    [new Error("offline"), "Chưa tải được số liệu đối chiếu"],
  ] as const)("không báo lệch nếu chưa tải được nguồn so tổng %j", (error, message) => {
    m.error = error;
    m.data = { ...baseData, fa: engine(3000, 2000) };
    const comparison = vi.fn();
    render(<ProfitVerificationBar {...baseProps} onComparisonChange={comparison} />);
    expect(comparison).toHaveBeenLastCalledWith("UNAVAILABLE");
    expect(screen.getByRole("button", { name: /Kiểm chứng T9/ }).textContent).toContain(message);
    expect(document.body.textContent).not.toMatch(/LỆCH|Khớp engine/);
  });

  it("phần chưa tính lợi nhuận trừ ra khi so engine và gọi đúng tên phiếu; đã tính hết (T12) thì không có hàng này", () => {
    m.data = { ...baseData, fa: engine(1000, 400) };
    const states: string[] = [];
    const { rerender } = render(
      <ProfitVerificationBar {...baseProps} totalExpense={470} shownExpenseSum={470} pendingExpense={70} pendingCount={1} onStateChange={(s) => states.push(s)} />,
    );
    expect(states.at(-1)).not.toBe("ERROR");
    expect(document.body.textContent).toContain("phiếu chưa chi");
    m.data = { ...baseData, fa: engine(1000, 470) };
    rerender(<ProfitVerificationBar {...baseProps} totalExpense={470} shownExpenseSum={470} onStateChange={(s) => states.push(s)} />);
    expect(states.at(-1)).toBe("OK");
    expect(document.body.textContent).not.toContain("phiếu chưa chi");
  });

  it("F12: cảnh báo ngoài thanh đẩy OK lên WARNING", () => {
    m.data = { ...baseData, fa: engine(1000, 400) };
    const states: string[] = [];
    render(
      <ProfitVerificationBar
        {...baseProps}
        extraWarnings={["Thiếu chi cố định toà A"]}
        onStateChange={(s) => states.push(s)}
      />,
    );
    expect(states.at(-1)).toBe("WARNING");
    expect(document.body.textContent).toContain("Thiếu chi cố định toà A");
  });

  it("F34: ngoài-KQKD nêu cơ sở, giữ số âm, dồn tích ghi chú tham khảo", () => {
    m.data = { ...baseData, fa: engine(1000, 400), nonKqkdIncome: -5000, nonKqkdExpense: 0 };
    render(<ProfitVerificationBar {...baseProps} />);
    const text = document.body.textContent ?? "";
    expect(text).toContain("theo ngày phiếu, đã ghi nhận");
    expect(text).toMatch(/thu -5\.000 đ/);
    expect(text).toContain("tham khảo");
    expect(text).toContain("Số âm");
  });

  it("F35: lệch engine chỉ liệt kê đúng toà lệch kèm số chênh", () => {
    m.data = {
      ...baseData,
      fa: engine(900, 400, [["b2", { name: "Toà B", income: 100, expense: 0 }]]),
    };
    // Trang: b1 thu 1000 (engine 900 ⇒ lệch +100); b2 khớp 100.
    // totalIncome = 1100 để tổng cũng lệch tổng engine (1000).
    render(
      <ProfitVerificationBar
        {...baseProps}
        totalIncome={1100}
        shownIncomeSum={1100}
        accrualRows={[
          { buildingId: "b1", buildingName: "Toà A", income: 1000, expense: 0, countedInProfit: true },
          { buildingId: "b2", buildingName: "Toà B", income: 100, expense: 0, countedInProfit: true },
          { buildingId: "b1", buildingName: "Toà A", income: 0, expense: 400, countedInProfit: true },
        ]}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /Kiểm chứng T9/ }));
    const text = document.body.textContent ?? "";
    expect(text).toContain("Lệch theo toà");
    expect(text).toContain("Toà A (thu 100 đ / chi 0 đ)");
    expect(text).not.toContain("Toà B (");
  });

  it("F48: lọc chỉ khoản thu — chi không bị báo lệch, hook nhận voucherType", () => {
    m.data = { ...baseData, fa: engine(1000, 9999) };
    const states: string[] = [];
    render(
      <ProfitVerificationBar
        {...baseProps}
        voucherType="INCOME"
        totalExpense={0}
        shownExpenseSum={0}
        onStateChange={(s) => states.push(s)}
      />,
    );
    expect((m.lastOpts as { voucherType: string }).voucherType).toBe("INCOME");
    const btn = screen.getByRole("button", { name: /Kiểm chứng T9/ });
    expect(btn.textContent).not.toMatch(/LỆCH|≠/);
    expect(btn.textContent).toContain("Chi: không so");
    expect(states.at(-1)).toBe("OK");
  });

  it("F06: engine vẫn tính khoản phát sinh sau chốt ⇒ trừ đúng phần đó thì khớp (cả theo toà); không trừ thì LỆCH", () => {
    // Trang đã bỏ 300 thu + 50 chi của tháng đã chốt; engine (fa_*) vẫn có.
    m.data = { ...baseData, fa: engine(1300, 450) };
    const ex = {
      count: 2,
      income: 300,
      expense: 50,
      byBuilding: new Map([["b1", { income: 300, expense: 50 }]]),
    };
    const states: string[] = [];
    render(
      <ProfitVerificationBar
        {...baseProps}
        accrualRows={[{ buildingId: "b1", buildingName: "Toà A", income: 1000, expense: 400, countedInProfit: true }]}
        engineExclusions={ex}
        extraWarnings={["2 khoản phát sinh sau chốt chưa cộng"]}
        onStateChange={(s) => states.push(s)}
      />,
    );
    const btn = screen.getByRole("button", { name: /Kiểm chứng T9/ });
    expect(btn.textContent).toContain("Khớp engine");
    expect(document.body.textContent).toContain("Đối chiếu engine đã trừ:");
    expect(document.body.textContent).toMatch(/2 khoản phát sinh sau chốt \(thu 300 đ · chi 50 đ\)/);
    // có khoản sau chốt ⇒ "cần xem lại", không xanh
    expect(states.at(-1)).toBe("WARNING");
    cleanup();

    const states2: string[] = [];
    render(<ProfitVerificationBar {...baseProps} onStateChange={(s) => states2.push(s)} />);
    expect(screen.getByRole("button", { name: /Kiểm chứng T9/ }).textContent).toMatch(/LỆCH engine/);
    expect(states2.at(-1)).toBe("ERROR");
  });

  it("F36: hiện dòng phiếu đã huỷ trong kỳ khi có", () => {
    m.data = { ...baseData, fa: engine(1000, 400), cancelled: { income: 2000, expense: 300 } };
    render(<ProfitVerificationBar {...baseProps} />);
    const text = document.body.textContent ?? "";
    expect(text).toContain("Đã huỷ trong kỳ (theo ngày phiếu");
    expect(text).toMatch(/thu 2\.000 đ · chi 300 đ/);
  });

  it("chưa chốt phạm vi toà ⇒ không hỏi server, không báo lỗi, đang chờ", () => {
    m.data = { ...baseData, fa: engine(1000, 400) };
    const states: string[] = [];
    render(<ProfitVerificationBar {...baseProps} ready={false} onStateChange={(s) => states.push(s)} />);
    expect(m.lastOpts).toMatchObject({ enabled: false });
    expect(m.invoicePaidOpts).toMatchObject({ enabled: false });
    expect(document.body.textContent).not.toContain("Chưa tải được");
    expect(states.at(-1)).toBe("LOADING");
  });

  it("tiền đã thu của hoá đơn kỳ chỉ tải khi mở chi tiết", () => {
    m.data = { ...baseData, fa: engine(1000, 400) };
    m.invoicePaid = 700;
    render(<ProfitVerificationBar {...baseProps} />);
    expect(m.invoicePaidOpts).toMatchObject({ enabled: false });
    fireEvent.click(screen.getByRole("button", { name: /Kiểm chứng T9/ }));
    expect(m.invoicePaidOpts).toMatchObject({ enabled: true, ym: "2026-09" });
    expect(document.body.textContent).toMatch(/hoá đơn kỳ 9: 700 đ/);
    expect(document.body.textContent).toMatch(/ghi nhận: 300 đ/);
  });

  it("chưa đọc được tiền đã thu thì không hiện số 0", () => {
    m.data = { ...baseData, fa: engine(1000, 400) };
    m.invoicePaid = undefined;
    render(<ProfitVerificationBar {...baseProps} />);
    fireEvent.click(screen.getByRole("button", { name: /Kiểm chứng T9/ }));
    expect(document.body.textContent).not.toContain("Tiền đã thu THỰC");
  });

  it.each([
    [{ roomFiltered: true }, "PARTIAL", "Đang xem một phần"],
    [{ comparisonUnavailable: true }, "UNAVAILABLE", "Chưa kiểm đủ"],
  ] as const)("không đối chiếu khi khác phạm vi hoặc thiếu nguồn %j", (opts, state, label) => {
    m.data = { ...baseData, fa: engine(9876, 9999) };
    m.invoicePaid = 9000;
    const states: string[] = [];
    render(<ProfitVerificationBar {...baseProps} {...opts} onStateChange={s => states.push(s)} />);
    fireEvent.click(screen.getByRole("button", { name: /Kiểm chứng T9/ }));
    expect(m.lastOpts).toMatchObject({ enabled: false });
    expect(m.invoicePaidOpts).toMatchObject({ enabled: false });
    expect(document.body.textContent).toContain(label);
    expect(document.body.textContent).not.toMatch(/LỆCH|Khớp engine|9\.000|≠/);
    expect(states.at(-1)).toBe(state);
  });
});
