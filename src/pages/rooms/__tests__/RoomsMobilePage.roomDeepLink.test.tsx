// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router-dom";

// `/apartments?room=<id>` — đích của một dòng phòng trong ô tìm ở trang chủ di động: mở thẳng tấm
// chi tiết của phòng đó rồi gỡ tham số.
type Query = {
  data: unknown;
  status: "pending" | "error" | "success";
  fetchStatus: "fetching" | "paused" | "idle";
  isLoading: boolean;
  isError: boolean;
  error: unknown;
  refetch: () => unknown;
};
const loaded = (data: unknown): Query => ({
  data, status: "success", fetchStatus: "idle", isLoading: false, isError: false, error: null, refetch: () => undefined,
});
const pending = (): Query => ({
  data: undefined, status: "pending", fetchStatus: "fetching", isLoading: true, isError: false, error: null, refetch: () => undefined,
});

const io = vi.hoisted(() => ({
  rooms: null as unknown,
  contracts: null as unknown,
  buildings: null as unknown,
}));

vi.mock("@/hooks/useRooms", () => ({ useRooms: () => io.rooms }));
vi.mock("@/hooks/useRoomsWithContracts", () => ({ useRoomsWithActiveContracts: () => io.contracts }));
vi.mock("@/hooks/useBuildings", () => ({ useBuildings: () => io.buildings }));
vi.mock("@/components/rooms/RoomTurnoverQueue", () => ({ RoomTurnoverQueue: () => null }));
vi.mock("@/components/rooms/RoomFormDialog", () => ({ default: () => null }));

import RoomsMobilePage from "@/pages/rooms/RoomsMobilePage";

const BUILDING = { id: "b1", name: "44TL", code: "44" };
const ROOMS = [
  { id: "r1", name: "101", code: null, floor: 1, status: "AVAILABLE", rent_price: 4_000_000, building_id: "b1", building: BUILDING },
  { id: "r2", name: "102", code: null, floor: 1, status: "AVAILABLE", rent_price: 4_200_000, building_id: "b1", building: BUILDING },
];
const CONTRACTS = [
  { id: "r2", name: "102", activeContract: { id: "k1", end_date: "2099-12-31", rent_price: 3_900_000, tenant: { full_name: "Trần Thị B" } } },
];

const Probe = () => {
  const location = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <span data-testid="url">{location.pathname + location.search}</span>
      <button type="button" onClick={() => navigate(-1)}>probe-back</button>
    </>
  );
};

const tree = (entries: string[]) => (
  <MemoryRouter initialEntries={entries} initialIndex={entries.length - 1}>
    <Probe />
    <Routes>
      <Route path="/apartments" element={<RoomsMobilePage />} />
      <Route path="*" element={<p>trang chủ</p>} />
    </Routes>
  </MemoryRouter>
);

const url = () => screen.getByTestId("url").textContent;
const sheetTitle = (name: string) => screen.queryByText(`CĂN HỘ · ${name}`);

describe("RoomsMobilePage — mở thẳng một phòng bằng ?room=", () => {
  afterEach(cleanup);
  beforeEach(() => {
    window.sessionStorage.clear();
    io.rooms = loaded(ROOMS);
    io.contracts = loaded(CONTRACTS);
    io.buildings = loaded([BUILDING]);
  });

  it("mở tấm chi tiết đúng phòng (trạng thái + giá theo hợp đồng), gỡ tham số, Back về lại màn tìm", async () => {
    render(tree(["/?q=102", "/apartments?room=r2"]));
    await waitFor(() => expect(sheetTitle("102")).toBeTruthy());
    const sheet = document.querySelector(".sheet") as HTMLElement;
    expect(sheet.querySelector(".cdh-name")?.textContent).toBe("Phòng 102");
    // Trạng thái suy từ hợp đồng đang hiệu lực (cột status của phòng vẫn là AVAILABLE).
    expect(sheet.querySelector(".cdh-sub .rst")?.textContent).toBe("Đang thuê");
    // Giá in đậm là giá trong hợp đồng (3,9 tr), giá niêm yết của phòng (4,2 tr) chỉ là chú thích.
    expect(sheet.textContent).toContain("3.9 tr / tháng");
    expect(sheet.textContent).toContain("niêm yết 4.2 tr");
    expect(sheet.textContent).toContain("Trần Thị B");
    // Tham số được gỡ bằng replace: mục lịch sử phía trước vẫn là màn tìm.
    await waitFor(() => expect(url()).toBe("/apartments"));

    fireEvent.click(screen.getByRole("button", { name: "probe-back" }));
    await waitFor(() => expect(url()).toBe("/?q=102"));
  });

  it("đóng tấm chi tiết thì không tự bật lại", async () => {
    render(tree(["/apartments?room=r1"]));
    await waitFor(() => expect(sheetTitle("101")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Đóng" }));
    expect(sheetTitle("101")).toBeNull();
    await waitFor(() => expect(url()).toBe("/apartments"));
    expect(sheetTitle("101")).toBeNull();
  });

  it("chờ đủ phòng và hợp đồng rồi mới mở (không hiện trạng thái/giá sai trong lúc chờ)", async () => {
    io.contracts = pending();
    const view = render(tree(["/apartments?room=r2"]));
    expect(sheetTitle("102")).toBeNull();
    expect(url()).toBe("/apartments?room=r2");

    io.contracts = loaded(CONTRACTS);
    view.rerender(tree(["/apartments?room=r2"]));
    await waitFor(() => expect(sheetTitle("102")).toBeTruthy());
    await waitFor(() => expect(url()).toBe("/apartments"));
  });

  it("phòng không còn trong danh sách: không mở gì, vẫn gỡ tham số", async () => {
    render(tree(["/apartments?room=khong-co"]));
    await waitFor(() => expect(url()).toBe("/apartments"));
    expect(screen.queryByText(/^CĂN HỘ · /)).toBeNull();
  });

  it("giữ nguyên tham số khác trên URL (building_id)", async () => {
    render(tree(["/apartments?building_id=b1&room=r1"]));
    await waitFor(() => expect(sheetTitle("101")).toBeTruthy());
    await waitFor(() => expect(url()).toBe("/apartments?building_id=b1"));
  });

  it("không có ?room= thì không mở tấm chi tiết nào", () => {
    render(tree(["/apartments"]));
    expect(screen.queryByText(/^CĂN HỘ · /)).toBeNull();
    expect(url()).toBe("/apartments");
  });
});
