// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import ShareConfigTab from "../ShareConfigTab";

const state = vi.hoisted(() => ({
  org: "org-a" as string | null,
  manage: true as boolean | { org_wide: boolean; building_ids: string[] },
  owner: true, distribute: true, pool: vi.fn(), extraShares: [] as unknown[],
  landlord: vi.fn(), retry: vi.fn(), remove: vi.fn(),
}));
const ok = (data: unknown) => ({
  data, status: "success", fetchStatus: "idle", isLoading: false, isError: false, error: null, refetch: vi.fn(),
});
const building = (id: string, name: string, organization_id = "org-a") =>
  ({ id, name, organization_id, is_virtual: false, deleted_at: null });
const person = (id: string, name: string, organization_id = "org-a") =>
  ({ id, name, organization_id, is_active: true, deleted_at: null, auth_user_id: null });
const share = (building_id: string, shareholder_id: string, percent: number, organization_id = "org-a") =>
  ({ building_id, shareholder_id, percent, organization_id });
const rule = (id: string, building_ids: string[]) => ({
  id, organization_id: "org-a", label: id, manager_id: "m1", basis: "TOTAL_GROUP", form: "PERCENT", percent: 5, is_active: true, building_ids,
});
const period = "2030-05-01";
const operated = (building_id: string, status = "OPEN", period_month = period) =>
  ({ building_id, status, period_month, profit: 7654321, manager_share: 1234567, landlord_share: 6419754 });

vi.mock("@/contexts/OrganizationContext", () => ({
  useOrganization: () => ({ selectedOrganizationId: state.org, organization: { id: state.org, name: `Công ty ${state.org}`, memberType: state.owner ? "OWNER" : "STAFF" } }),
}));
vi.mock("@/hooks/useMyPermissions", () => ({
  useMyPermissions: () => ok({ shareholder_profit: { manage_shareholders: state.manage, distribute: state.distribute } }),
}));
vi.mock("@/pages/reports/finance/ProfitHubShell", () => ({
  ProfitHubSlot: ({ children }: { children: ReactNode }) => <div data-testid="kpis">{children}</div>,
}));
vi.mock("@/hooks/useAdminUsers", () => ({ useAdminUsers: () => ok([]) }));
vi.mock("@/hooks/useBuildings", () => ({
  useBuildings: () => ok([
    building("empty", "Tòa trống"), building("partial", "Tòa thiếu"),
    building("full", "Tòa đủ"), building("over", "Tòa vượt"),
    building("open", "Tòa mở"), building("closed", "Tòa đã quyết toán"),
    { ...building("virtual", "Tòa ảo"), is_virtual: true },
    { ...building("deleted", "Tòa đã xóa"), deleted_at: "2029-02-01" },
    building("other", "Tòa B", "org-b"),
  ]),
}));
vi.mock("@/hooks/profit-ledger/useHousePool", () => ({ useHousePool: state.pool }));
vi.mock("@/hooks/useLandlordSettlement", () => ({ useLandlordIhomeProfit: state.landlord }));
vi.mock("@/hooks/useShareholders", () => ({
  useShareholders: () => ok([
    person("third", "Cổ đông thứ ba"), person("s1", "Cổ đông A1"), person("s2", "Cổ đông A2"), person("s3", "Cổ đông B", "org-b"),
    { ...person("paused", "Tạm ngừng"), is_active: false },
    { ...person("gone", "Đã xóa"), deleted_at: "2029-01-01" },
  ]),
  useBuildingShareholders: () => ok([
    ...state.extraShares,
    share("partial", "s1", 49), share("partial", "s2", 50),
    share("partial", "paused", 15), share("partial", "gone", 25), share("partial", "missing", 10),
    share("partial", "s3", 77), share("empty", "s1", 40, "org-b"),
    share("full", "s1", 33.33), share("full", "s2", 66.67),
    share("over", "s1", 70.01), share("over", "s2", 30.02),
    share("open", "s1", 60), share("open", "s2", 55),
    share("virtual", "s1", 90), share("deleted", "s1", 75), share("other", "s3", 65, "org-b"),
  ]),
  useDeleteShareholder: () => ({ mutate: state.remove }),
}));
vi.mock("@/hooks/useProfitManagers", () => ({
  useProfitManagers: () => ok([
    person("m1", "Quản lý A"), person("m2", "Quản lý B", "org-b"),
    { ...person("m3", "Quản lý cũ"), is_active: false },
  ]),
  useManagerSalaries: () => ok([
    rule("Nhóm hỗn hợp", ["partial", "open"]),
    rule("Nhóm thuê", ["partial", "full"]),
    rule("Nhóm vận hành", ["open", "closed", "other", "virtual", "deleted", "missing"]),
    { ...rule("Từng nhà", ["empty", "open"]), basis: "PER_BUILDING" },
    { ...rule("Quy tắc cũ", ["partial", "open"]), is_active: false },
    { ...rule("Đã nghỉ", ["partial", "closed"]), manager_id: "m3" },
    { ...rule("Nhóm B", ["other"]), manager_id: "m2", organization_id: "org-b" },
  ]),
  useDeleteProfitManager: () => ({ mutate: state.remove }),
}));
function FormScope({ open, scope }: { open: boolean; scope: { organizationId: string; buildings: { id: string }[] } }) {
  return open && <div role="dialog">{scope.organizationId} {scope.buildings.map(b => b.id).join(",")}</div>;
}
vi.mock("../ShareholderForm", () => ({ default: FormScope }));
vi.mock("../ProfitManagerForm", () => ({ default: FormScope }));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2030-04-30T17:05:00Z")); // Việt Nam đã sang tháng 5.
  state.org = "org-a";
  state.manage = true;
  state.owner = true;
  state.distribute = true;
  state.extraShares = [];
  state.pool.mockReturnValue(ok({ rules: [] }));
  state.landlord.mockReturnValue(ok([
    operated("open"), operated("closed", "CLOSED"), operated("partial", "CLOSED", "2030-04-01"), operated("other"),
  ]));
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.clearAllMocks(); });

function cells(name: string) {
  const table = within(screen.getByRole("table", { name: "Tổng tỷ lệ theo tòa" }));
  const row = table.getByRole("row", { name: new RegExp(`^${name} `) });
  return within(row).getAllByRole("cell").map(cell => cell.textContent);
}

it("tính từ tòa thật, chỉ cộng cổ đông còn hiệu lực, giữ lại cả phần thiếu 1% và tòa chưa gán", () => {
  render(<ShareConfigTab />);
  expect(screen.getByText("Cài đặt hiện tại (tháng đang dùng) · 05/2030 · Công ty org-a")).toBeTruthy();
  expect(screen.getByRole("columnheader", { name: "Cài đặt hiện tại" })).toBeTruthy();
  expect(screen.getAllByRole("row")).toHaveLength(7); // 6 tòa và tiêu đề
  expect(cells("Tòa trống")).toEqual(["Tòa trống", "Chưa gán", "0%", "Giữ lại 100%"]);
  expect(cells("Tòa thiếu")).toEqual(["Tòa thiếu", "Cổ đông A1 49% · Cổ đông A2 50%", "99%", "Giữ lại 1%"]);
  expect(cells("Tòa đủ").slice(2)).toEqual(["100%", "Đã gán 100%"]);
  expect(screen.getByText(/quy tắc gom.*1%.*không chuyển vào quỹ chung/)).toBeTruthy();
  expect(screen.getByText(/Ngừng áp dụng · Không tính/)).toBeTruthy();
  expect(screen.queryByText(/Tòa ảo|Tòa đã xóa|Đã xóa|Tòa B|Cổ đông B|Quản lý B|Nhóm B/)).toBeNull();
  const kpis = within(screen.getByTestId("kpis"));
  expect(kpis.getByText("1/4 tòa")).toBeTruthy();
  expect(kpis.getByText("2 tòa giữ lại · 1 tòa vượt 100%")).toBeTruthy();
});

it("nêu phần vượt trong cài đặt hiện tại, vẫn cho sửa cấu hình", () => {
  render(<ShareConfigTab />);
  expect(cells("Tòa vượt")).toEqual([
    "Tòa vượt", "Cổ đông A1 70,01% · Cổ đông A2 30,02%", "100,03%", "Vượt 0,03%",
  ]);
  expect(screen.getByText(/1 tòa vượt 100%.*Kiểm tra lại/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Sửa Cổ đông A1" }).hasAttribute("disabled")).toBe(false);
});

it("chỉ xét mô hình kỳ hiện tại, giữ cấu hình vận hành hộ và bỏ cả tòa vượt lẫn tòa 0% khỏi cảnh báo", () => {
  render(<ShareConfigTab />);
  expect(state.landlord).toHaveBeenCalledWith(period, period);
  expect(cells("Tòa mở").slice(2)).toEqual(["115%", expect.stringMatching(/Vận hành hộ.*Quyết toán riêng.*không chia cổ đông/)]);
  expect(cells("Tòa đã quyết toán").slice(2)).toEqual(["0%", expect.stringMatching(/Vận hành hộ/)]);
  expect(screen.getByText("4 chia cổ đông · 2 vận hành hộ")).toBeTruthy();
  expect(screen.getAllByText("Tòa mở · Vận hành hộ", { selector: ".ph-pct" })).toHaveLength(2);
  expect(document.body.textContent).not.toMatch(/7\.?654\.?321|1\.?234\.?567|6\.?419\.?754/);
  expect(state.remove).not.toHaveBeenCalled();
});

it("chỉ cảnh báo nhóm tính lương chung còn hiệu lực khi xác nhận được cả hai mô hình trong công ty", () => {
  render(<ShareConfigTab />);
  const warning = screen.getByText(/Nhóm lương gồm cả/);
  expect(warning.parentElement?.textContent).toContain("Nhóm hỗn hợp");
  expect(warning.parentElement?.textContent).toContain("Tòa mở · Vận hành hộ");
  expect(screen.getByText("4 quy tắc lương đang áp dụng")).toBeTruthy();
});

it("đổi công ty không còn tên, số hay cảnh báo của công ty trước, kể cả khi chỉ có nhà vận hành hộ", () => {
  const { rerender } = render(<ShareConfigTab />);
  state.org = "org-b";
  rerender(<ShareConfigTab />);
  expect(screen.getAllByRole("row")).toHaveLength(2);
  expect(cells("Tòa B")[2]).toBe("65%");
  expect(screen.getByText("Không có tòa chia cổ đông")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(document.body.textContent).not.toMatch(/Cổ đông A|Quản lý A|Tòa mở|Nhóm hỗn hợp|115%/);
});

it("không suy diễn mô hình khi đang tải hoặc khi có lỗi kèm dữ liệu cũ, cho tải lại", () => {
  state.landlord.mockReturnValue({ data: [], isFetching: true });
  const { rerender } = render(<ShareConfigTab />);
  expect(screen.getByRole("status").textContent).toContain("Đang kiểm tra");
  expect(cells("Tòa vượt")[3]).toBe("Chưa rõ mô hình");
  state.landlord.mockReturnValue({ data: [operated("open")], isError: true, refetch: state.retry });
  rerender(<ShareConfigTab />);
  expect(screen.getByRole("alert").textContent).toContain("Chưa tải được mô hình");
  expect(cells("Tòa mở")[3]).toBe("Chưa rõ mô hình");
  expect(screen.queryByText(/Không thể chốt|Nhóm lương gồm cả|Giữ lại 100%/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Tải lại" }));
  expect(state.retry).toHaveBeenCalledOnce();
  state.landlord.mockReturnValue(ok([]));
  rerender(<ShareConfigTab />);
  expect(cells("Tòa mở")[3]).toContain("Vượt 15%");
  expect(screen.getByText("1/6 tòa")).toBeTruthy();
});

it("quyền theo tòa giới hạn cả bảng, thẻ tỷ lệ và nhóm lương", () => {
  state.manage = { org_wide: false, building_ids: ["partial", "full"] };
  render(<ShareConfigTab />);
  expect(screen.getAllByRole("row")).toHaveLength(3);
  expect(screen.getByText("1/2 tòa")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(document.body.textContent).not.toMatch(/Tòa mở|Tòa vượt|Tòa trống|Tòa đã quyết toán|Nhóm vận hành/);
});

it.each(["Sửa Cổ đông A1", "Sửa Quản lý A", "＋ Thêm cổ đông", "＋ Thêm quản lý"])("%s chỉ nhận tòa của công ty trong quyền và đóng khi đổi công ty", name => {
  state.manage = { org_wide: false, building_ids: ["partial", "full", "other", "virtual", "deleted"] };
  const { rerender } = render(<ShareConfigTab />);
  fireEvent.click(screen.getByRole("button", { name }));
  expect(screen.getByRole("dialog").textContent).toBe("org-a partial,full");
  state.org = "org-b";
  rerender(<ShareConfigTab />);
  expect(screen.queryByRole("dialog")).toBeNull();
});

const poolRule = { building_id: "empty", from_month: period, share_percent: 44, retained_percent: 1 };

it("hoán đổi 44% và 11% vẫn chỉ hiển thị phép cộng, cần xem trước theo người góp và kỳ chọn", () => {
  state.pool.mockReturnValue(ok({ rules: [poolRule] }));
  state.extraShares = [share("empty", "s1", 44), share("empty", "s2", 11), share("empty", "third", 44)];
  render(<ShareConfigTab />);
  expect(cells("Tòa trống")[1]).toContain("Cổ đông A2 11% · Cổ đông thứ ba 44%");
  expect(cells("Tòa trống").slice(2)).toEqual(["99%", "Giữ lại 1% theo quy tắc"]);
  expect(screen.getByText("Xem trước khi chốt").parentElement?.textContent).toMatch(/đối chiếu người góp.*kỳ cụ thể/);
  expect(document.body.textContent).not.toMatch(/Khi chốt tháng|đúng hai người|hợp lệ|đủ điều kiện|có thể chốt|không thể chốt/i);
});

it("tách 44% × 2 khỏi trực tiếp đúng một lần và giữ 1% theo quy tắc hiệu lực", () => {
  state.pool.mockReturnValue(ok({ rules: [
    poolRule, { ...poolRule, from_month: "2030-03-01", share_percent: 40 },
    { ...poolRule, from_month: "2030-06-01", share_percent: 45 },
    { ...poolRule, building_id: "open" }, { ...poolRule, building_id: "other" },
  ] }));
  state.extraShares = [share("empty", "s1", 44), share("empty", "s2", 44), share("empty", "third", 11)];
  const { rerender } = render(<ShareConfigTab />);
  expect(state.pool).toHaveBeenCalledWith("org-a", 10000);
  expect(cells("Tòa trống")[1]).toContain("Trực tiếp ước tính 11% · Góp theo quy tắc 88% (44% × 2) · Giữ lại 1%");
  expect(cells("Tòa trống").slice(2)).toEqual(["99%", "Giữ lại 1% theo quy tắc"]);
  expect(cells("Tòa mở")[1]).not.toContain("Góp");
  expect(screen.queryByText(/chưa khớp quy tắc/)).toBeNull();
  state.extraShares[2] = share("empty", "third", 12);
  rerender(<ShareConfigTab />);
  expect(cells("Tòa trống").slice(2)).toEqual(["100%", "Thừa 1% sau khi tính phần giữ lại"]);
  expect(screen.getByText("1/4 tòa")).toBeTruthy();
  expect(screen.getByText(/1 tòa có tỷ lệ chưa khớp quy tắc/)).toBeTruthy();
  state.extraShares[2] = share("empty", "third", 10.99);
  rerender(<ShareConfigTab />);
  expect(cells("Tòa trống")[3]).toContain("Thiếu 0,01%");
  state.extraShares[1] = share("empty", "s2", 44.01);
  rerender(<ShareConfigTab />);
  expect(cells("Tòa trống")[3]).toContain("Cần hai tỷ lệ 44%");
  expect(cells("Tòa trống")[1]).toContain("Trực tiếp chưa rõ");
});

it.each([[false, true], [true, false]])("không đọc hay dùng cache quỹ khi chủ=%s, phân phối=%s", (owner, distribute) => {
  state.owner = owner;
  state.distribute = distribute;
  state.pool.mockReturnValue(ok({ rules: [poolRule] }));
  render(<ShareConfigTab />);
  expect(state.pool).toHaveBeenCalledWith("", 0);
  expect(cells("Tòa trống")[1]).not.toContain("Góp");
  expect(cells("Tòa đủ")[3]).toBe("Chưa đối chiếu phần góp");
  expect(screen.queryByText("1/4 tòa")).toBeNull();
  expect(screen.getByText(/Chỉ chủ công ty/)).toBeTruthy();
});

it("không dùng quy tắc góp cũ lúc lỗi hoặc đang tải và vẫn cho thử lại", () => {
  state.pool.mockReturnValue({ ...ok({ rules: [poolRule] }), isError: true, refetch: state.retry });
  const { rerender } = render(<ShareConfigTab />);
  expect(cells("Tòa trống")[1]).not.toContain("Góp");
  expect(cells("Tòa đủ")[3]).toBe("Chưa đối chiếu phần góp");
  fireEvent.click(screen.getByRole("button", { name: "Tải lại" }));
  expect(state.retry).toHaveBeenCalledOnce();
  state.pool.mockReturnValue({ ...ok({ rules: [] }), isFetching: true });
  rerender(<ShareConfigTab />);
  expect(screen.getByRole("status").textContent).toContain("Đang kiểm tra phần góp");
  expect(cells("Tòa đủ")[3]).toBe("Chưa đối chiếu phần góp");
});

it("chưa chọn công ty hoặc thiếu quyền quản lý cổ đông thì không đọc mô hình hay hiện cấu hình", () => {
  state.org = null;
  const { rerender } = render(<ShareConfigTab />);
  expect(screen.getByText(/Chọn công ty/)).toBeTruthy();
  state.org = "org-a";
  state.manage = false;
  rerender(<ShareConfigTab />);
  expect(screen.queryByRole("table")).toBeNull();
  expect(screen.queryByRole("button")).toBeNull();
  expect(state.landlord).not.toHaveBeenCalled();
});
