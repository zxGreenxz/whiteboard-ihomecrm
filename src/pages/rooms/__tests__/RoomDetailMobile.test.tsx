// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import RoomDetailPage from "../RoomDetailPage";
import RoomsMobilePage from "../RoomsMobilePage";
import { formatCurrency } from "@/lib/utils";

const h = vi.hoisted(() => ({ denied: false, contractsFailed: false, assetsFailed: false }));
const room = {
  id: "r1", name: "101", building_id: "b", building: { id: "b", name: "Toà A" },
  floor: 1, status: "AVAILABLE", rent_price: 3000000, max_occupants: 3, deposit_amount: 1200000,
  description: "Ghi chú riêng", amenities: ["Bếp"], area: 25,
};
const tenant = { id: "t1", full_name: "Khách A", phone: "0900000000" };
const contract = {
  id: "c1", contract_number: "HD01", start_date: "2026-01-01", end_date: "2099-01-01",
  status: "ACTIVE", rent_price: 0, tenant,
};
const query = (data: unknown, failed = false) => ({
  data, error: failed ? { code: "42501", message: "denied" } : null,
  isError: failed, isLoading: false, status: failed ? "error" : "success", fetchStatus: "idle", refetch: vi.fn(),
});
vi.mock("@/hooks/use-mobile", () => ({ usePhoneViewport: () => true }));
vi.mock("@/hooks/useMyPermissions", () => ({ useMyPermissions: () => query({ rooms: { edit: false } }) }));
vi.mock("@/hooks/useRooms", () => ({ useRoom: () => query(room, h.denied), useRooms: () => query([room]) }));
vi.mock("@/hooks/useBuildings", () => ({ useBuildings: () => query([room.building]) }));
vi.mock("@/hooks/useRoomsWithContracts", () => ({
  useRoomsWithActiveContracts: () => query([{ ...room, activeContract: contract }]),
}));
vi.mock("@/hooks/usePropertyDetailQueries", () => ({
  useRoomDetailContracts: () => query([contract], h.contractsFailed),
  useRoomDetailTenants: () => query([tenant]),
  useRoomDetailAssets: () => query([{ id: "a1", name: "Bàn", quantity: 1, value: 0, condition: "FAIR" }], h.assetsFailed),
  useRoomDetailInvoices: () => query([{
    id: "i1", invoice_number: "INV01", due_date: "2026-03-10", total_amount: 90000,
    status: "PARTIAL_PAID", contract: { id: "c1", tenant: { full_name: "Tên cũ" } },
  }]),
}));
vi.mock("@/hooks/useAssetHandovers", () => ({
  HANDOVER_HISTORY_LIMIT: 100,
  useRoomAssetHandovers: () => query([{
    id: "bb1", contract_id: "c1", room_id: "r1", type: "CHECK_IN", handover_date: "2026-01-02", created_at: "2026-01-02T03:00:00Z",
    customer_name: "Khách A", actor_name: null, notes: null, lines: [], photos: [], voided_at: null, void_reason: null, exit_case_id: null,
  }]),
  useVoidAssetHandover: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/components/ui/attachment-lightbox", () => ({ AttachmentLightbox: () => null }));
vi.mock("@/components/layout/MainLayout", () => ({ default: () => null }));
vi.mock("@/components/rooms/EditRoomDialog", () => ({ EditRoomDialog: () => null }));
vi.mock("@/components/rooms/RoomTurnoverPanel", () => ({ RoomTurnoverPanel: () => <input aria-label="Dọn sửa" /> }));
vi.mock("@/components/rooms/RoomTurnoverQueue", () => ({ RoomTurnoverQueue: () => null }));
vi.mock("@/components/rooms/RoomFormDialog", () => ({ default: () => null }));
vi.mock("@/components/deposits/RoomReservationPanel", () => ({ RoomReservationPanel: () => null }));

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  h.denied = false;
  h.contractsFailed = false;
  h.assetsFailed = false;
});

function open(origin?: "search" | "list") {
  const detail = { pathname: "/apartments/r1", state: { roomOrigin: origin } };
  render(<MemoryRouter initialEntries={origin === "list" ? ["/apartments"] : ["/", detail]}>
    <Routes>
      <Route path="/" element={<p>Kết quả 101</p>} />
      <Route path="/apartments" element={<RoomsMobilePage />} />
      <Route path="/apartments/:id" element={<RoomDetailPage />} />
    </Routes>
  </MemoryRouter>);
}

function select(name: string) {
  fireEvent.mouseDown(screen.getByRole("tab", { name }), { button: 0, ctrlKey: false });
}

it("opens the full mobile view from the list and restores the filter and scroll position", async () => {
  open("list");
  fireEvent.change(screen.getByPlaceholderText("Tìm phòng, mã căn hộ…"), { target: { value: "101" } });
  const link = screen.getByRole("link", { name: /101/ });
  expect(link.getAttribute("href")).toBe("/apartments/r1");
  link.closest(".mbody")!.scrollTop = 164;
  fireEvent.click(link);
  await screen.findByRole("heading", { name: "Căn hộ 101" });
  expect(screen.getAllByRole("tab")).toHaveLength(5);
  expect(screen.getByText("Đang thuê")).toBeTruthy();
  expect(screen.getByText(formatCurrency(0), { normalizer: text => text })).toBeTruthy();
  expect(screen.getByText(/Niêm yết 3.000.000/)).toBeTruthy();
  expect(screen.getByText("Bếp")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Sửa căn hộ" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Quay lại" }));
  expect(screen.getByDisplayValue("101").closest(".mbody")!.scrollTop).toBe(164);
});

it("shows linked cards, retains an unfinished form and returns to search", async () => {
  open("search");
  const input = await screen.findByLabelText("Dọn sửa");
  fireEvent.change(input, { target: { value: "Nháp" } });
  select("Khách");
  expect(screen.getByRole("link", { name: /0900000000/ }).getAttribute("href")).toBe("/customers/t1");
  select("Hợp đồng");
  expect(screen.getByRole("link", { name: /^HD01/ }).getAttribute("href")).toBe("/contracts/c1");
  select("Tài sản");
  expect(screen.getByText("Bàn").closest(".cd-citem")!.textContent).toContain("Khá");
  expect(screen.getByText("Nhận phòng").closest("summary")!.textContent).toContain("Khách A");
  select("Hoá đơn");
  const invoice = screen.getByRole("link", { name: /INV01/ });
  expect(invoice.getAttribute("href")).toBe("/invoices/i1");
  expect(invoice.textContent).toContain("Khách A");
  expect(invoice.textContent).toContain("Đã thu một phần");
  expect(screen.queryByRole("table")).toBeNull();
  select("Tổng quan");
  expect(screen.getByDisplayValue("Nháp")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Quay lại" }));
  expect(screen.getByText("Kết quả 101")).toBeTruthy();
});

it("redacts a cached room after access is lost and opens the list for a direct link", async () => {
  h.denied = true;
  open();
  await screen.findByRole("alert");
  expect(document.body.textContent).not.toMatch(/101|Toà A|Ghi chú riêng|Khách A/);
  fireEvent.click(screen.getByRole("button", { name: "Quay lại" }));
  expect(screen.getByPlaceholderText("Tìm phòng, mã căn hộ…")).toBeTruthy();
});

it("still shows the handover history when the room asset list fails", async () => {
  h.assetsFailed = true;
  open("search");
  await screen.findByLabelText("Dọn sửa");
  select("Tài sản");
  expect(screen.getByText("Chưa tải được tài sản.")).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Lịch sử bàn giao" })).toBeTruthy();
  expect(screen.getByText("Nhận phòng")).toBeTruthy();
});

it("keeps basic details but hides contract, tenant and status if contract access fails", async () => {
  h.contractsFailed = true;
  open();
  await screen.findByRole("alert");
  expect(document.body.textContent).not.toMatch(/Trống|Đang thuê|HD01|Khách A/);
  expect(screen.getByText("25 m²")).toBeTruthy();
  select("Hoá đơn");
  const invoice = screen.getByRole("link", { name: /INV01/ });
  expect(invoice.textContent).not.toMatch(/Tên cũ|Khách A/);
});
