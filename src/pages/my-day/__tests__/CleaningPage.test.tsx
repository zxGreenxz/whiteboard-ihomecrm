// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import CleaningPage, { crewDate } from "../CleaningPage";
import { CrewRecorder } from "@/components/my-day/CrewAudio";

const api = vi.hoisted(() => ({ rpc: vi.fn(), functions: { invoke: vi.fn() } }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: api }));
const work = {
  id: "aaaa0000-0000-4000-8000-000000000001",
  room: "201",
  building: "111PVC",
  due: "2026-12-19",
};
const token = "x".repeat(72);
const image = new File(["test"], "room.jpg", { type: "image/jpeg" });
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
beforeEach(() => {
  window.history.replaceState({}, "", "/vs#" + token);
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL() {
        return "blob:mock";
      }
      static revokeObjectURL() {}
    },
  );
  api.rpc.mockImplementation(async (_: string, p: { p_action: string }) => ({
    data: p.p_action === "list"
      ? [work]
      : p.p_action === "upcoming"
      ? [{ ...work, room: "302", due: "2026-12-20" }]
      : { ok: true },
    error: null,
  }));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("Hiện thứ, ngày, tháng bằng tiếng Việt kể cả giao năm", () => {
  expect(crewDate("2026-12-19")).toBe("Thứ Bảy, ngày 19 tháng 12");
  expect(crewDate("2026-12-20")).toBe("Chủ nhật, ngày 20 tháng 12");
  expect(crewDate("2027-01-01")).toBe("Thứ Sáu, ngày 1 tháng 1");
});
it("Phòng đang giao có hai lối chọn ảnh. Lịch sắp tới chỉ để xem", async () => {
  render(<CleaningPage />);
  await screen.findByText("Phòng 201");
  const card = within(screen.getByRole("article"));
  const camera = card.getByLabelText("Máy ảnh");
  const gallery = card.getByLabelText("Thư viện ảnh");
  expect(camera.getAttribute("capture")).toBe("environment");
  expect(gallery.hasAttribute("capture")).toBe(false);
  const open = vi.spyOn(HTMLInputElement.prototype, "click");
  click("Chụp Ảnh");
  expect(open.mock.instances[0]).toBe(camera);
  click("Chọn Ảnh");
  expect(open.mock.instances[1]).toBe(gallery);
  const future = within(screen.getByRole("region", { name: "Sắp tới" }));
  expect(future.getByText("Phòng 302")).toBeTruthy();
  expect(future.queryByRole("button")).toBeNull();
});
it("Bản nháp dọn phòng tách khỏi ảnh và lời báo hư. Cần cả ảnh và mô tả", async () => {
  render(<CleaningPage />);
  await screen.findByText("Phòng 201");
  fireEvent.change(screen.getByLabelText("Máy ảnh"), { target: { files: [image] } });
  await screen.findByAltText("Ảnh phòng đã dọn");
  click("Báo món hư cần sửa");
  await waitFor(() => expect(screen.queryByRole("img")).toBeNull());
  const send = screen.getByRole("button", { name: "Gửi báo hư" }) as HTMLButtonElement;
  expect(send.disabled).toBe(true);
  fireEvent.change(screen.getByLabelText("Thư viện ảnh"), { target: { files: [image] } });
  expect(send.disabled).toBe(true);
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Vòi nước bị rò" } });
  expect(send.disabled).toBe(false);
  click("Về phần dọn phòng");
  expect(await screen.findByAltText("Ảnh phòng đã dọn")).toBeTruthy();
  expect(api.functions.invoke).not.toHaveBeenCalled();
});
it("Thiếu quyền micrô thì vẫn viết lời báo được", async () => {
  vi.stubGlobal("MediaRecorder", { isTypeSupported: () => true });
  const denied = vi.fn().mockRejectedValue(new Error("denied"));
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: denied } });
  render(<CleaningPage />);
  await screen.findByText("Phòng 201");
  click("Báo món hư cần sửa");
  expect(denied).not.toHaveBeenCalled();
  click("Ghi âm báo hư");
  expect((await screen.findByRole("alert")).textContent).toContain("gõ lời nhắn");
  expect((screen.getByRole("textbox") as HTMLTextAreaElement).disabled).toBe(false);
});
it("Đóng màn hình khi đang xin quyền thì micrô phải tắt ngay khi được cấp", async () => {
  const stop = vi.fn();
  let resolve!: (s: unknown) => void;
  const media = new Promise((r) => {
    resolve = r;
  });
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: () => media } });
  vi.stubGlobal("MediaRecorder", { isTypeSupported: () => true });
  const changed = vi.fn();
  const view = render(<CrewRecorder onChange={changed} onBusy={vi.fn()} />);
  click("Ghi âm báo hư");
  view.unmount();
  resolve({ getTracks: () => [{ stop }] });
  await waitFor(() => expect(stop).toHaveBeenCalledOnce());
  expect(changed).not.toHaveBeenCalled();
});
it("Đường dẫn hỏng không tải phòng", async () => {
  window.history.replaceState({}, "", "/vs#expired");
  render(<CleaningPage />);
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(api.rpc).not.toHaveBeenCalled();
});
