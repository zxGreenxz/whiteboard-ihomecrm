// @vitest-environment jsdom
// Lượt tải lại nền của bảng lương hỏng thì trang vẫn đứng yên: gỡ trang là ô trả lương đang nhập mất sổ và ảnh.
import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import ManagerSalaryPage from "../ManagerSalaryPage";

const h = vi.hoisted(() => {
  const ok = (data: unknown) => ({ data, status: "success", fetchStatus: "idle", isLoading: false, isPending: false, isFetching: false,
    isSuccess: true, isError: false, error: null as unknown, refetch: () => undefined });
  return { ok, phone: false, salary: ok(null), rules: ok(null), soQuy: ok([]) };
});
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@/hooks/use-mobile", () => ({ usePhoneViewport: () => h.phone }));
vi.mock("@/hooks/useMyPermissions", () => ({ useMyPermissions: () => h.ok({ __superadmin: true }) }));
vi.mock("@/hooks/useSalaryV5Config", () => ({ useSalaryV5Config: () => h.ok({}) }));
vi.mock("@/hooks/useSalaryConfig", () => ({ useBonusRules: () => h.rules }));
vi.mock("@/hooks/useManagerSalary", () => {
  const write = () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false });
  return {
    useManagerSalary: () => h.salary, useSalaryFundPeriod: () => h.ok([]), useMyManagerConfig: () => h.ok(null), useStaffDisplayMonth: () => h.ok(null),
    useSaveSalaryAdjustment: write, useDeleteSalaryAdjustment: write, useLockSalaryMonth: write, useUnlockSalaryMonth: write, useToggleJobExcluded: write,
  };
});
vi.mock("@/hooks/useSalaryPayment", () => ({ useSalaryPayment: () => ({ payOne: vi.fn(), payMany: vi.fn(), paying: false }) }));
vi.mock("@/hooks/thu-chi/useSoMinhGiu", () => ({ useSoMinhGiu: () => ({ so: [{ id: "so", name: "Sổ A" }], truyVan: [h.soQuy, h.ok([])] }) }));
vi.mock("@/hooks/useMyDay", () => ({ usePendingLeaveRequests: () => h.ok([]) }));
vi.mock("@/hooks/useSalaryFund", () => ({ useSalaryFeeFund: () => ({ ...h.ok([]), rows: [], total: 0, unpublished: 0 }), useSalaryPendingPayouts: () => h.ok([]) }));
vi.mock("@/hooks/useSalaryExtras", () => ({ useSalaryCanEditAmounts: () => h.ok(false) }));
vi.mock("@/hooks/useCommissionManager", () => ({ useAssignCommissionManager: () => ({ mutate: vi.fn(), isPending: false }) }));
vi.mock("@/hooks/usePersistedState", () => ({ usePersistedState: (key: string) => [key.endsWith(":tab") ? "people" : "2026-12-01", vi.fn()] }));
vi.mock("@/components/layout/MainLayout", () => ({ default: ({ children }: { children: React.ReactNode }) => <main>{children}</main> }));
const BieuMau = ({ refreshing, notice }: { refreshing?: boolean; notice?: React.ReactNode }) => {
  const [so, setSo] = useState("");
  return <><input aria-label="Chi từ sổ" value={so} onChange={(event) => setSo(event.target.value)} /><button disabled={refreshing}>Chi</button>{notice}</>;
};
vi.mock("@/components/salary/SalaryIncomePay", () => ({ default: (props: { refreshing?: boolean }) => <BieuMau {...props} /> }));
vi.mock("@/components/salary/SalaryAdminMobile", () => ({
  default: ({ person, onPersonSeen, ...props }: { refreshing?: boolean; notice?: React.ReactNode; person?: string | null; onPersonSeen?: () => void }) => (
    <><BieuMau {...props} />{person && <button onClick={onPersonSeen}>Đóng tấm của {person}</button>}</>
  ),
}));
vi.mock("@/components/salary/SalaryFundOverview", () => ({ default: () => null }));
vi.mock("@/components/salary/SalaryLedger", () => ({ default: () => null }));
vi.mock("@/components/salary/SalaryConfig", () => ({ default: () => null }));

const bangLuong = { managers: [{ id: "nv", name: "Nhân viên", short: "NV", organizationId: "org", ledger: [], adjustments: [], status: "DRAFT" }], ownerId: "chu",
  period: { label: "Tháng 12", year: 2026, periodMonth: "2026-12-01", lockedAt: null } };
const loi = (data: unknown, error: unknown) => ({ ...h.ok(data), status: "error", isSuccess: false, isError: true, error });
const trang = () => <MemoryRouter><ManagerSalaryPage /></MemoryRouter>;
const oSo = () => screen.getByLabelText("Chi từ sổ") as HTMLInputElement;
const nutChi = () => screen.getByRole("button", { name: "Chi" }) as HTMLButtonElement;

beforeEach(() => { h.phone = false; h.salary = h.ok(bangLuong); h.rules = h.ok({ rules: {} }); h.soQuy = h.ok([]); });
afterEach(cleanup);

it.each([
  ["máy tính", "bảng lương", false, () => { h.salary = loi(bangLuong, { message: "canceling statement due to statement timeout", code: "57014" }); }],
  ["máy tính", "quy tắc thưởng (lỗi không rõ loại)", false, () => { h.rules = loi({ rules: {} }, new Error("Chưa tải đủ dữ liệu")); }],
  ["máy tính", "danh sách sổ quỹ (lỗi khác mạng)", false, () => { h.soQuy = loi([], { message: "canceling statement due to statement timeout", code: "57014" }); }],
  ["điện thoại", "danh sách sổ quỹ (lỗi khác mạng)", true, () => { h.soQuy = loi([], { message: "canceling statement due to statement timeout", code: "57014" }); }],
  ["điện thoại", "bảng lương", true, () => { h.salary = loi(bangLuong, new TypeError("Failed to fetch")); }],
] as const)("%s: tải lại %s hỏng thì giữ sổ đã chọn, khoá nút Chi và báo số cũ", (_may, _nguon, phone, hong) => {
  h.phone = phone;
  const { rerender } = render(trang());
  fireEvent.change(oSo(), { target: { value: "Sổ A" } });
  expect(nutChi().disabled).toBe(false);
  hong();
  rerender(trang());
  expect(oSo().value).toBe("Sổ A");
  expect(nutChi().disabled).toBe(true);
  expect(screen.getByRole("button", { name: "Tải lại" })).toBeTruthy();
  h.salary = h.ok(bangLuong); h.rules = h.ok({ rules: {} }); h.soQuy = h.ok([]);
  rerender(trang());
  expect(oSo().value).toBe("Sổ A");
  expect(nutChi().disabled).toBe(false);
});

it("điện thoại: tấm của người mở từ Bảng chính đã đóng thì đổi tháng, hay sang trang khác rồi quay lại, không bật lên nữa", () => {
  h.phone = true;
  sessionStorage.setItem("flt:salary-manager:person", '"nv"');
  const { rerender, unmount } = render(trang());
  const doiThang = () => {
    h.salary = { ...h.ok(undefined), status: "pending", isLoading: true, isPending: true, isSuccess: false, fetchStatus: "fetching" };
    rerender(trang());
    expect(screen.queryByLabelText("Chi từ sổ")).toBeNull();
    h.salary = h.ok(bangLuong);
    rerender(trang());
  };
  doiThang();
  fireEvent.click(screen.getByRole("button", { name: "Đóng tấm của nv" }));
  doiThang();
  expect(oSo()).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Đóng tấm/ })).toBeNull();
  unmount();
  render(trang());
  expect(screen.queryByRole("button", { name: /Đóng tấm/ })).toBeNull();
});

it("chưa có số nào hoặc vừa mất quyền thì vẫn chặn cả trang", () => {
  h.salary = loi(undefined, new TypeError("Failed to fetch"));
  const { rerender } = render(trang());
  expect(screen.queryByLabelText("Chi từ sổ")).toBeNull();
  h.salary = loi(bangLuong, { message: "Không có quyền", code: "42501" });
  rerender(trang());
  expect(screen.queryByLabelText("Chi từ sổ")).toBeNull();
});

it("máy tính: chưa có danh sách sổ nào hoặc vừa mất quyền xem sổ thì không cho trả lương", () => {
  h.soQuy = loi(undefined, { message: "timeout", code: "57014" });
  const { rerender } = render(trang());
  expect(screen.queryByLabelText("Chi từ sổ")).toBeNull();
  h.soQuy = loi([], { message: "Không có quyền", code: "42501" });
  rerender(trang());
  expect(screen.queryByLabelText("Chi từ sổ")).toBeNull();
  expect(screen.getByRole("button", { name: "Tải lại" })).toBeTruthy();
});
