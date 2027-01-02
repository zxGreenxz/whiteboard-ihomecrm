// @vitest-environment jsdom
import { useState } from "react";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { viec } from "@/lib/materials/__tests__/mauKhoVatTu";
import { datLaiMayChu, giuCuaGhi, hien, mayChu } from "@/components/materials/flow/__tests__/mayChuKhoGia";
import { JobMaterials } from "../JobMaterials";

vi.mock("@/lib/materials/flowApi", async () => (await import("@/components/materials/flow/__tests__/mayChuKhoGia")).flowApiGia);
vi.mock("@/contexts/OrganizationContext", async () => (await import("@/components/materials/flow/__tests__/mayChuKhoGia")).congTyGia);
vi.mock("sonner", async () => (await import("@/components/materials/flow/__tests__/mayChuKhoGia")).thongBaoGia);
vi.mock("@/hooks/materials/useMaterialFlow", async goc => ({
  ...(await goc<typeof import("@/hooks/materials/useMaterialFlow")>()),
  useMaterialFlowAccess: (await import("@/components/materials/flow/__tests__/mayChuKhoGia")).quyenGia,
}));
vi.mock("@/components/materials/MaterialUsageSection", () => ({
  default: ({ onState }: { onState: (state: "saving" | "saved" | "draft") => void }) => (
    <>
      <button onClick={() => onState("saving")}>Lưu vật tư</button>
      <button onClick={() => onState("saved")}>Đã lưu</button>
      <button onClick={() => onState("draft")}>Lưu hỏng</button>
    </>
  ),
}));

const dong = vi.fn();

function ManHoanThanh({ id }: { id: string }) {
  const [ban, baoBan] = useState(false);
  return (
    <>
      <JobMaterials id={id} onBusyChange={baoBan} onDone={dong} />
      <button type="button" disabled={ban} onClick={dong}>Xong</button>
    </>
  );
}

beforeEach(() => {
  datLaiMayChu();
  dong.mockClear();
  mayChu.viec = [viec({ title: "thay bóng đèn nhà vệ sinh" }), viec({ id: "cv-2", eligible: false })];
});
afterEach(cleanup);

async function batDauGhi() {
  const { doi } = hien(<ManHoanThanh id="cv-1" />);
  const xong = screen.getByRole("button", { name: "Xong" });
  const tha = giuCuaGhi();
  fireEvent.click(await screen.findByRole("button", { name: "Lưu 1 món và xong" }));
  await waitFor(() => expect(mayChu.goi.viec).toHaveLength(1));
  expect(xong).toHaveProperty("disabled", true);
  fireEvent.click(xong);
  expect(dong).not.toHaveBeenCalled();
  return { xong, tha, doi };
}

it("khoá Xong khi đang lưu, mở lại và chỉ đóng một lần khi ghi xong", async () => {
  const { xong, tha } = await batDauGhi();
  await act(async () => tha());
  await waitFor(() => expect(dong).toHaveBeenCalledOnce());
  expect(xong).toHaveProperty("disabled", false);
});

it("mở lại Xong khi ghi lỗi và giữ màn để sửa", async () => {
  mayChu.loiGhi = ["Kho đang bận."];
  const { xong, tha } = await batDauGhi();
  await act(async () => tha());
  expect((await screen.findByRole("alert")).textContent).toContain("Kho đang bận.");
  expect(xong).toHaveProperty("disabled", false);
  expect(dong).not.toHaveBeenCalled();
});

it("đổi việc giữa lúc lưu không kẹt Xong, kết quả cũ không đóng hay mở khoá việc mới", async () => {
  const { xong, tha, doi } = await batDauGhi();
  doi(<ManHoanThanh id="cv-2" />);
  const sua = await screen.findByRole("button", { name: "Thêm / sửa vật tư" });
  expect(xong).toHaveProperty("disabled", false);
  fireEvent.click(sua);
  fireEvent.click(await screen.findByRole("button", { name: "Lưu vật tư" }));
  expect(xong).toHaveProperty("disabled", true);
  await act(async () => tha());
  await waitFor(() => expect(mayChu.thongBao).toHaveLength(1));
  expect(dong).not.toHaveBeenCalled();
  expect(xong).toHaveProperty("disabled", true);
  fireEvent.click(screen.getByRole("button", { name: "Đã lưu" }));
  expect(xong).toHaveProperty("disabled", false);
});

it("ghi theo cách cũ mở lại Xong sau lỗi, đổi việc bỏ hộp sửa cũ", async () => {
  const { doi } = hien(<ManHoanThanh id="cv-2" />);
  const xong = screen.getByRole("button", { name: "Xong" });
  fireEvent.click(await screen.findByRole("button", { name: "Thêm / sửa vật tư" }));
  fireEvent.click(await screen.findByRole("button", { name: "Lưu vật tư" }));
  expect(xong).toHaveProperty("disabled", true);
  fireEvent.click(screen.getByRole("button", { name: "Lưu hỏng" }));
  expect(xong).toHaveProperty("disabled", false);
  doi(<ManHoanThanh id="cv-1" />);
  expect(await screen.findByRole("region", { name: "Vật tư đã dùng" })).toBeTruthy();
  expect(screen.queryByRole("dialog", { name: "Vật tư công việc" })).toBeNull();
});
