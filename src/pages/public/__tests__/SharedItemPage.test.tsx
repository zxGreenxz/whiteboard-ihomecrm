// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import SharedItemPage from "../SharedItemPage";

const open = vi.hoisted(() => vi.fn());
const auth = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/useAuth", () => ({ useAuth: auth }));
vi.mock("@/hooks/usePersonalBox", () => ({ useOpenShared: () => ({ mutateAsync: open, isPending: false }) }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@/lib/storage", () => ({}));

function mount(path: string, signedIn = false) {
  auth.mockReturnValue({ data: signedIn ? { id: "demo" } : null, isPending: false });
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes><Route path="/xem-file/:code?" element={<SharedItemPage />} /></Routes>
    </MemoryRouter>,
  );
}

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

describe("Mở file được chia sẻ", () => {
  it("che mặc định, hiện và ẩn không gửi, vẫn chuẩn hóa mã và che lại sau lần sai", async () => {
    open.mockResolvedValue({ status: "INVALID" });
    mount("/xem-file/abc");
    const password = screen.getByLabelText<HTMLInputElement>("Mật khẩu");
    expect(document.activeElement).toBe(password);
    expect(password.type).toBe("password");
    fireEvent.change(password, { target: { value: "d-e9x" } });
    const show = screen.getByRole("button", { name: "Hiện mật khẩu" });
    expect(show.getAttribute("aria-controls")).toBe(password.id);
    fireEvent.click(show);
    expect(password.type).toBe("text");
    expect(password.value).toBe("DE9");
    fireEvent.click(screen.getByRole("button", { name: "Ẩn mật khẩu" }));
    expect(password.type).toBe("password");
    fireEvent.click(show);
    expect(open).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Mở" }));
    await screen.findByRole("alert");
    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith({ code: "ABC", password: "DE9" });
    expect(password.value).toBe("");
    expect(password.type).toBe("password");
  });

  it("không gọi máy chủ nếu thiếu mã", () => {
    mount("/xem-file");
    expect(document.activeElement).toBe(screen.getByLabelText("ID"));
    fireEvent.click(screen.getByRole("button", { name: "Mở" }));
    expect(screen.getByRole("alert").textContent).toContain("3 ký tự");
    expect(open).not.toHaveBeenCalled();
  });

  it("vẫn thử mở đúng một lần bằng phiên đăng nhập khi có ID", async () => {
    open.mockResolvedValue({ status: "INVALID" });
    mount("/xem-file/abc", true);
    await waitFor(() => expect(open).toHaveBeenCalledWith({ code: "ABC", password: "" }));
    expect(open).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText<HTMLInputElement>("Mật khẩu").type).toBe("password");
  });
});
