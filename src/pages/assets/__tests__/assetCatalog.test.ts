// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeRecordServer } from "@/hooks/__tests__/fakeRecordServer";
import { assetChoiceError, conflict, phoneDigits, useAssetCatalog, useChangeCatalog } from "@/hooks/useAssetCatalog";
import { bankSummary } from "@/hooks/useBankCashbooks";
import { historyMatches } from "@/hooks/useAssets";
import { renderHook } from "@testing-library/react";
import type { AssetMovementWithRelations, AssetMaintenanceWithRelations } from "@/hooks/useAssets";

const io = vi.hoisted(() => ({ from: vi.fn(), org: "org-1" }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: io.from } }));
vi.mock("@/contexts/OrganizationContext", () => ({ useOrganization: () => ({ selectedOrganizationId: io.org }) }));
vi.mock("@/lib/authSession", () => ({ getSessionUser: async () => ({ id: "user-1" }) }));
vi.mock("@tanstack/react-query", async original => ({
  ...await original<typeof import("@tanstack/react-query")>(),
  useQuery: (config: unknown) => config, useMutation: (config: unknown) => config,
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));

const entry = { id: "one", name: "Điện Máy", phone: "0901234567", updated_at: "v1", organization_id: "org-1" };
async function load(inactive = false) {
  const query = renderHook(() => useAssetCatalog("suppliers", true, inactive)).result.current as unknown as { queryFn: () => Promise<unknown> };
  return query.queryFn();
}
function save(value: unknown) {
  const mutation = renderHook(() => useChangeCatalog("suppliers")).result.current as unknown as { mutationFn: (value: unknown) => Promise<unknown> };
  return mutation.mutationFn(value);
}
describe("Danh mục tài sản", () => {
  beforeEach(() => { io.org = "org-1"; io.from.mockReset(); });
  it("phát hiện tên tiếng Việt và số điện thoại tương đương, cho phép sửa cùng mã", () => {
    expect(conflict([entry], { name: " DIEN   may " }, "other")).toBe(entry);
    expect(conflict([entry], { name: "Mới", phone: "+84 901-234-567" }, "other")).toBe(entry);
    expect(conflict([entry], entry, "one")).toBeUndefined();
    expect(phoneDigits(" 090.123 4567 ")).toBe("0901234567");
  });
  it("danh sách chọn loại nhà cung cấp ngừng dùng và công ty khác", async () => {
    const server = fakeRecordServer();
    io.from.mockImplementation(server.from);
    const inactive = { ...entry, id: "old", deleted_at: "2026-12-01" };
    server.rows.suppliers = [entry, inactive, { ...entry, id: "foreign", organization_id: "org-2" }];
    expect(await load()).toEqual([entry]);
    expect(await load(true)).toEqual([inactive, entry]);
    io.org = "";
    await expect(load()).rejects.toThrow("chọn công ty");
  });
  it("không ghi đè phiên bản mới hoặc cập nhật bản ghi công ty khác", async () => {
    const server = fakeRecordServer();
    io.from.mockImplementation(server.from);
    server.rows.suppliers = [{ ...entry, updated_at: "v2" }];
    await expect(save({ action: "toggle", previous: entry })).rejects.toThrow("Trạng thái đã đổi");
    io.org = "org-2";
    await expect(save({ action: "toggle", previous: { ...entry, updated_at: "v2" } })).rejects.toThrow("Trạng thái đã đổi");
    expect(server.rows.suppliers[0].deleted_at).toBeUndefined();
  });
  it("không thêm trùng sau khi kiểm danh sách mới nhất", async () => {
    const server = fakeRecordServer();
    io.from.mockImplementation(server.from);
    server.rows.suppliers = [entry];
    await expect(save({ action: "save", id: "new", input: { name: "Dien May" } })).rejects.toThrow("đã dùng");
    expect(server.inserts).toHaveLength(0);
  });
  it("chỉ giữ nhà cung cấp cũ trên tài sản đã gắn và kiểm căn hộ đúng tòa", () => {
    const options = { categories: [{ id: "type" }], suppliers: [], buildings: [{ id: "a" }, { id: "b" }], rooms: [{ id: "room", building_id: "a" }] };
    const draft = { category_id: "type", supplier_id: "old", building_id: "a", room_id: "room" };
    expect(assetChoiceError(draft, options)).toContain("Nhà cung cấp");
    expect(assetChoiceError(draft, options, "old")).toBeUndefined();
    expect(assetChoiceError({ ...draft, building_id: "b" }, options, "old")).toContain("căn hộ");
    expect(assetChoiceError({ ...draft, building_id: "other" }, options, "old")).toContain("tòa nhà");
    expect(assetChoiceError({ ...draft, category_id: "other" }, options, "old")).toContain("loại tài sản");
  });
  it("không khôi phục trùng liên hệ của nhà cung cấp đang dùng", async () => {
    const server = fakeRecordServer();
    io.from.mockImplementation(server.from);
    const previous = { ...entry, id: "old", deleted_at: "2026-11-01" };
    server.rows.suppliers = [previous, entry];
    await expect(save({ action: "toggle", previous })).rejects.toThrow("trước khi khôi phục");
    expect(server.rows.suppliers[0].deleted_at).toBe(previous.deleted_at);
  });
  it("sổ ngân hàng không giữ số đầy đủ, số ngắn bị ẩn", () => {
    const book = { id: "a", name: "Sổ", code: "Q", bank_name: "TEST", branch: null, account_number: "0900 5678" };
    expect(bankSummary(book).suffix).toBe("5678");
    expect(bankSummary(book)).not.toHaveProperty("account_number");
    expect(bankSummary({ ...book, account_number: "1234" }).suffix).toBe("");
  });
  it("lọc lịch sử theo nhà đi hoặc đến, tên không dấu và hai đầu mốc ngày", () => {
    const row = { asset: { name: "Điều hòa", code: "DH" }, from_room: { building: { id: "a" } }, to_room: { building: { id: "b" } }, movement_date: "2026-12-01" } as AssetMovementWithRelations;
    for (const id of ["a", "b"]) expect(historyMatches(row, "dieu hoa", "2026-12-01", "2026-12-01", id, "")).toBe(true);
    expect(historyMatches(row, "DH", "", "", "c", "")).toBe(false);
    expect(historyMatches(row, "", "2026-12-02", "", "", "")).toBe(false);
    const repair = { status: "PENDING", maintenance_date: "2026-12-01" } as AssetMaintenanceWithRelations;
    expect(historyMatches(repair, "", "", "", "", "COMPLETED")).toBe(false);
    expect(historyMatches(repair, "", "", "", "", "PENDING")).toBe(true);
  });
});
