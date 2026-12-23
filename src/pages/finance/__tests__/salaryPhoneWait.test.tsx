import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { StaticRouter } from "react-router-dom";
import { onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import ManagerSalaryPage from "../ManagerSalaryPage";

// Mở Lương trên điện thoại: khung chờ lúc mở màn đứng yên tới khi màn điện thoại hiện, không chen khung của máy tính vào giữa.
const state = vi.hoisted(() => ({ admin: true, phone: true, permissionsKnown: true }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ data: { id: "viewer" } }) }));
vi.mock("@/hooks/use-mobile", () => ({ usePhoneViewport: () => state.phone }));
vi.mock("@/hooks/useMyPermissions", () => ({
  useMyPermissions: () => state.permissionsKnown
    ? { data: { __superadmin: state.admin }, isSuccess: true, isPending: false, isError: false }
    : { data: undefined, isSuccess: false, isPending: true, isError: false },
}));
vi.mock("@/hooks/usePersistedState", () => ({
  usePersistedState: (key: string, fallback: unknown) => [key === "flt:salary-manager:period" ? "2026-12-01" : fallback, vi.fn()],
}));
vi.mock("@/components/layout/MainLayout", () => ({ default: ({ children }: { children: ReactNode }) => <main>khung máy tính{children}</main> }));
vi.mock("@/components/salary/SalaryAdminMobile", () => ({
  default: ({ loading, refreshing, managers }: { loading: boolean; refreshing: boolean; managers: unknown[] }) =>
    <main>quản trị: {loading ? "đang chờ" : `${managers.length} người`}{refreshing ? ", khoá trả lương" : ""}</main>,
}));
vi.mock("@/components/salary/SalarySelfView", () => ({ default: () => <main>lương của tôi</main> }));

const month = { managers: [{ id: "staff", ledger: [], adjustments: [], status: "OPEN" }] };
const common: [readonly unknown[], unknown][] = [
  [["v5-config-salary-engine"], { system_v5: { salary_engine: "v5", effective_from: "2026-11-01" } }],
  [["salary-bonus-rules"], { id: null, rules: {} }],
  [["manager-salary", "2026-12-01", "v5"], month],
];
const adminSources: typeof common = [...common, [["salary-accounts"], []], [["salary-pending-payouts", "2026-12-01"], []]];
const staffSources: typeof common = [...common, [["my-manager-config"], { staff_id: "staff" }], [["salary-staff-month", "staff"], "2026-12-01"]];

function show(known: typeof common, failed?: readonly unknown[]) {
  const client = new QueryClient({ defaultOptions: { queries: { retryOnMount: false, staleTime: Infinity } } }); // giữ nguồn đã lỗi ở trạng thái lỗi, nguồn đã có thì không tải lại
  for (const [key, value] of known) client.setQueryData(key, value);
  if (failed) client.getQueryCache().build(client, { queryKey: failed }).setState({ status: "error", error: new Error("hỏng"), fetchStatus: "idle", errorUpdateCount: 1 });
  const html = renderToStaticMarkup(
    <QueryClientProvider client={client}><StaticRouter location="/"><ManagerSalaryPage /></StaticRouter></QueryClientProvider>);
  client.clear();
  return html;
}

/** Chỉ có khung sáu dòng của PageSkeleton, không có khung nào bọc ngoài. */
const OPENING = /^<div class="ld-page [^>]*><div role="status"[^>]*><span class="sr-only">Đang tải bảng lương…/;

beforeEach(() => { Object.assign(state, { admin: true, phone: true, permissionsKnown: true }); });

describe("Mở Lương trên điện thoại", () => {
  it("chưa biết quyền: giữ khung chờ lúc mở màn", () => {
    state.permissionsKnown = false;
    expect(show([])).toMatch(OPENING);
  });

  it("quản trị: màn điện thoại hiện ngay và tự chờ, thiếu nguồn nào cũng chưa mở số", () => {
    for (const [missing] of adminSources) expect(show(adminSources.filter(([key]) => key !== missing))).toBe("<main>quản trị: đang chờ, khoá trả lương</main>");
    expect(show(adminSources)).toBe("<main>quản trị: 1 người</main>");
  });

  it("rớt mạng khi bảng lương đã về mà phiếu chờ duyệt chưa về: vẫn chờ, không mở nút trả lương", () => {
    onlineManager.setOnline(false);
    try {
      expect(show(adminSources.filter(([key]) => key[0] !== "salary-pending-payouts"))).toBe("<main>quản trị: đang chờ, khoá trả lương</main>");
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it("nhân viên: giữ khung chờ lúc mở màn tới khi đủ nguồn rồi mới ra lương của mình", () => {
    state.admin = false;
    for (const [missing] of staffSources) expect(show(staffSources.filter(([key]) => key !== missing))).toMatch(OPENING);
    expect(show(staffSources)).toContain("lương của tôi");
  });

  it("nguồn lỗi thì vẫn có chỗ bấm tải lại, không kẹt ở khung chờ", () => {
    const html = show(adminSources.filter(([key]) => key[0] !== "salary-pending-payouts"), ["salary-pending-payouts", "2026-12-01"]);
    expect(html).toContain("khung máy tính");
    expect(html).toMatch(/Tải lại|Thử lại/);
  });

  it("máy tính giữ khung của mình lúc chờ", () => {
    state.phone = false;
    expect(show([])).toContain("khung máy tính");
  });
});
