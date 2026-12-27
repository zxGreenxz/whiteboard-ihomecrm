// @vitest-environment jsdom
// Màn Cài đặt «Người phụ trách và bên vệ sinh theo toà» (D1A): hiện đúng hai bảng, toà chưa giao có nhãn, bấm Đổi
// gửi đúng phiên bản đang xem, bỏ toà ra ngoài bắt buộc lý do, đổi tên bên vệ sinh gửi phiên bản của bên đó.
// Thông báo PT409 / 42501 và schema đọc dùng module thật.
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  duties: {} as Record<string, unknown>,
  setDuty: vi.fn(),
  rename: vi.fn(),
}));

vi.mock("@/hooks/staff-day/useBuildingDuties", () => ({
  useBuildingDuties: () => m.duties,
  useSetBuildingDuty: () => ({ mutate: m.setDuty, isPending: false }),
  useRenameCleaningCrew: () => ({ mutate: m.rename, isPending: false }),
}));

import { BuildingDutiesPanel } from "../BuildingDutiesPanel";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ORG = id(100);
const MGR_A = id(1);
const MGR_B = id(2);
const VS1 = id(11);
const VS4 = id(14);
const B1 = id(21);
const B2 = id(22);
const B3 = id(23);

const data = {
  organization_id: ORG,
  can_edit: true,
  buildings: [
    { building_id: B1, building_name: "Toà A1", manager_user_id: MGR_A, cleaning_crew_id: VS1, excluded: false, excluded_reason: null, version: 3, updated_at: null },
    { building_id: B2, building_name: "Toà B2", manager_user_id: null, cleaning_crew_id: VS4, excluded: false, excluded_reason: null, version: 1, updated_at: null },
    { building_id: B3, building_name: "Toà C3", manager_user_id: null, cleaning_crew_id: null, excluded: true, excluded_reason: "Chủ tự lo", version: 1, updated_at: null },
  ],
  crews: [
    { id: VS1, code: "VS-1", display_name: "VS-1", is_active: true, version: 1 },
    { id: VS4, code: "VS-4", display_name: "VS-4", is_active: true, version: 2 },
  ],
  people: [
    { user_id: MGR_A, name: "Quản lý A", team: true },
    { user_id: MGR_B, name: "Quản lý B", team: true },
  ],
};
const loaded = (value: unknown) => ({
  data: value, status: "success", fetchStatus: "idle", isLoading: false, isError: false, error: null, refetch: vi.fn(),
});

afterEach(cleanup);
beforeEach(() => {
  vi.clearAllMocks();
  m.duties = loaded(data);
  // Lưu thành công thì khung sửa đóng lại (onSuccess của lời gọi).
  const ok = (_args: unknown, opts?: { onSuccess?: () => void }) => opts?.onSuccess?.();
  m.setDuty.mockImplementation(ok);
  m.rename.mockImplementation(ok);
});

describe("BuildingDutiesPanel", () => {
  it("hai bảng, toà chưa giao có nhãn, toà bỏ ra ngoài hiện lý do và không có ở bảng bên vệ sinh", () => {
    render(<BuildingDutiesPanel />);
    const managers = screen.getByRole("region", { name: "Người phụ trách theo toà" });
    expect(within(managers).getByText("Quản lý A")).toBeTruthy();
    expect(within(managers).getByText("1 toà chưa giao")).toBeTruthy();
    expect(within(managers).getByText("Chưa giao")).toBeTruthy();
    expect(within(managers).getByText("Bỏ ra ngoài")).toBeTruthy();
    expect(within(managers).getByText("Chủ tự lo")).toBeTruthy();
    const crews = screen.getByRole("region", { name: "Bên vệ sinh theo toà" });
    expect(within(crews).queryByText("Toà C3")).toBeNull();
    expect(within(crews).getAllByText("VS-4").length).toBeGreaterThan(0);
  });

  it("Đổi người phụ trách gửi phiên bản đang xem, giữ bên vệ sinh", () => {
    render(<BuildingDutiesPanel />);
    fireEvent.click(screen.getByRole("button", { name: "Đổi người phụ trách Toà A1" }));
    fireEvent.change(screen.getByLabelText("Người phụ trách Toà A1"), { target: { value: MGR_B } });
    fireEvent.click(screen.getByRole("button", { name: "Lưu" }));
    expect(m.setDuty).toHaveBeenCalledTimes(1);
    expect(m.setDuty.mock.calls[0][0]).toEqual({
      buildingId: B1, managerUserId: MGR_B, crewId: VS1, excluded: false, reason: null, expectedVersion: 3,
    });
  });

  it("bỏ toà ra ngoài: chưa ghi lý do thì không gửi; có lý do thì gửi không người, giữ bên vệ sinh cũ", () => {
    render(<BuildingDutiesPanel />);
    fireEvent.click(screen.getByRole("button", { name: "Đổi người phụ trách Toà B2" }));
    fireEvent.click(screen.getByRole("checkbox"));
    const save = screen.getByRole("button", { name: "Lưu" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Lý do bỏ toà Toà B2 ra ngoài"), { target: { value: "Đang sửa toàn toà" } });
    fireEvent.click(screen.getByRole("button", { name: "Lưu" }));
    expect(m.setDuty.mock.calls[0][0]).toEqual({
      buildingId: B2, managerUserId: null, crewId: VS4, excluded: true, reason: "Đang sửa toàn toà", expectedVersion: 1,
    });
  });

  it("thôi loại trừ: toà về đúng bên vệ sinh đang gắn, không về trống", () => {
    m.duties = loaded({
      ...data,
      buildings: data.buildings.map((b) => (b.building_id === B3 ? { ...b, cleaning_crew_id: VS1 } : b)),
    });
    render(<BuildingDutiesPanel />);
    fireEvent.click(screen.getByRole("button", { name: "Đổi người phụ trách Toà C3" }));
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Lưu" }));
    expect(m.setDuty.mock.calls[0][0]).toEqual({
      buildingId: B3, managerUserId: null, crewId: VS1, excluded: false, reason: null, expectedVersion: 1,
    });
  });

  it("Đổi bên vệ sinh giữ người phụ trách; đổi tên bên vệ sinh gửi phiên bản của bên đó", () => {
    render(<BuildingDutiesPanel />);
    fireEvent.click(screen.getByRole("button", { name: "Đổi bên vệ sinh Toà A1" }));
    fireEvent.change(screen.getByLabelText("Bên vệ sinh của Toà A1"), { target: { value: VS4 } });
    fireEvent.click(screen.getByRole("button", { name: "Lưu" }));
    expect(m.setDuty.mock.calls[0][0]).toEqual({
      buildingId: B1, managerUserId: MGR_A, crewId: VS4, excluded: false, reason: null, expectedVersion: 3,
    });
    fireEvent.click(screen.getByRole("button", { name: "Đổi tên VS-4" }));
    fireEvent.change(screen.getByLabelText("Tên mới của VS-4"), { target: { value: "Bên bốn" } });
    fireEvent.click(screen.getByRole("button", { name: "Lưu" }));
    expect(m.rename.mock.calls[0][0]).toEqual({ crewId: VS4, displayName: "Bên bốn", expectedVersion: 2 });
  });

  it("không có quyền sửa: không có nút Đổi", () => {
    m.duties = loaded({ ...data, can_edit: false });
    render(<BuildingDutiesPanel />);
    expect(screen.queryAllByRole("button", { name: /^Đổi/ })).toHaveLength(0);
  });
});

describe("useBuildingDuties — module thật", () => {
  it("thông báo PT409 / 42501 và schema đọc", async () => {
    const real = await vi.importActual<typeof import("@/hooks/staff-day/useBuildingDuties")>(
      "@/hooks/staff-day/useBuildingDuties",
    );
    const denied = { code: "22023", hint: "building_duty_invalid", message: "Chưa có quyền xem toà." };
    expect(real.buildingDutyErrorMessage(denied, "x")).toBe(denied.message);
    expect(real.buildingDutyErrorMessage({ code: "PT409" }, "x")).toContain("tải lại");
    expect(real.buildingDutyErrorMessage({ code: "42501" }, "x")).toContain("Chỉ chủ công ty");
    expect(real.buildingDutiesSchema.parse(data).buildings).toHaveLength(3);
    expect(() => real.buildingDutiesSchema.parse({ ...data, buildings: [{ ...data.buildings[0], version: "3" }] })).toThrow();
  });
});
