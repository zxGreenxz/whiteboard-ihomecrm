// @vitest-environment jsdom
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { PERSONAL_BOX_MAX_BYTES, PERSONAL_BOX_MAX_FILES } from "@/lib/personalBox";
import PersonalBoxPage from "../PersonalBoxPage";

const send = vi.hoisted(() => ({ isPending: false, mutateAsync: vi.fn() }));
const account = vi.hoisted(() => ({ id: "demo" }));
vi.mock("@/components/layout/MainLayout", () => ({ default: ({ children }: { children: ReactNode }) => <main>{children}</main> }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ data: account }) }));
vi.mock("@/hooks/usePersonalBox", () => ({
  useBoxItems: (userId: string) => userId === "first"
    ? { data: { items: [{ id: "old", body: "Riêng tư", files: [], share: null, created_at: "2026-01-01" }], total: 1 } }
    : { data: { items: [], total: 0 } },
  useBoxFileUrls: () => ({}),
  useSendBoxItem: () => send,
  useShareBoxItem: () => ({}),
  useDeleteBoxItem: () => ({}),
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@/lib/storage", () => ({}));
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));

const photo = new File(["png"], "anh.png", { type: "image/png" });
const pdf = new File(["pdf"], "hoso.pdf", { type: "application/pdf" });
const transfer = (...files: File[]) => ({
  types: ["Files"], files, items: files.map((file) => ({ kind: "file", getAsFile: () => file })),
});

beforeEach(() => {
  account.id = "demo";
  HTMLElement.prototype.scrollIntoView = vi.fn();
  URL.createObjectURL = vi.fn(() => "blob:preview");
  URL.revokeObjectURL = vi.fn();
  send.isPending = false;
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Lưu trữ của tôi", () => {
  it("đổi nick đóng hộp thoại và bỏ nội dung cùng bản nháp của nick trước", () => {
    account.id = "first";
    const view = render(<PersonalBoxPage />);
    expect(screen.getByText("Riêng tư")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Nội dung"), { target: { value: "Đang soạn" } });
    fireEvent.change(screen.getByTestId("box-photo-input"), { target: { files: [photo] } });
    fireEvent.click(screen.getByLabelText("Xoá"));
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    account.id = "second";
    view.rerender(<PersonalBoxPage />);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.queryByText("Riêng tư")).toBeNull();
    expect(screen.queryByText("anh.png")).toBeNull();
    expect(screen.getByLabelText<HTMLTextAreaElement>("Nội dung").value).toBe("");
  });

  it("tách nút chọn nhiều ảnh từ album và nút tệp, cho phép gửi chung một lần", async () => {
    render(<PersonalBoxPage />);
    const album = screen.getByTestId<HTMLInputElement>("box-photo-input");
    const picker = screen.getByTestId<HTMLInputElement>("box-file-input");
    const openAlbum = vi.spyOn(album, "click");
    const openPicker = vi.spyOn(picker, "click");
    expect(album.accept).toBe("image/*");
    expect(album.hasAttribute("capture")).toBe(false);
    expect(album.multiple).toBe(true);
    expect(picker.accept).toBe("");
    expect(picker.multiple).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Chọn ảnh từ album" }));
    expect(openAlbum).toHaveBeenCalledOnce();
    expect(openPicker).not.toHaveBeenCalled();
    const heic = new File(["heic"], "iphone.heic", { type: "image/heic" });
    fireEvent.change(album, { target: { files: [photo, heic] } });
    fireEvent.click(screen.getByRole("button", { name: "Chọn tệp" }));
    expect(openPicker).toHaveBeenCalledOnce();
    expect(openAlbum).toHaveBeenCalledOnce();
    fireEvent.change(picker, { target: { files: [pdf] } });
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
    expect(send.mutateAsync).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText("Gửi"));
    expect(send.mutateAsync).toHaveBeenCalledWith(expect.objectContaining({
      files: [photo, heic, pdf].map((file) => expect.objectContaining({ file })),
    }));
    await waitFor(() => expect(screen.queryByRole("listitem")).toBeNull());
  });

  it("bỏ tệp không phải ảnh khi chọn album, giữ ảnh hợp lệ và dùng chung giới hạn tệp", () => {
    render(<PersonalBoxPage />);
    const album = screen.getByTestId("box-photo-input");
    fireEvent.change(album, { target: { files: [photo, pdf] } });
    expect(screen.queryByText("hoso.pdf")).toBeNull();
    expect(screen.getByText("anh.png")).toBeTruthy();
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("album"));
    fireEvent.change(screen.getByTestId("box-file-input"), { target: { files: Array(PERSONAL_BOX_MAX_FILES).fill(pdf) } });
    expect(screen.getAllByRole("listitem")).toHaveLength(PERSONAL_BOX_MAX_FILES);
    expect(toast.error).toHaveBeenCalledTimes(2);
  });

  it("thả nhiều tệp vào danh sách, thêm ghi chú rồi mới gửi", async () => {
    render(<PersonalBoxPage />);
    const feed = screen.getByTestId("box-feed");
    const dataTransfer = transfer(photo, pdf);
    fireEvent.change(screen.getByLabelText("Nội dung"), { target: { value: "Ghi chú" } });
    fireEvent.dragEnter(feed, { dataTransfer });
    expect(fireEvent.dragOver(feed, { dataTransfer })).toBe(false);
    expect(screen.getByRole("status").textContent).toContain("Thả tệp");
    expect(fireEvent.drop(feed, { dataTransfer })).toBe(false);
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    expect(send.mutateAsync).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText("Gửi"));
    expect(send.mutateAsync).toHaveBeenCalledWith(expect.objectContaining({
      body: "Ghi chú", files: [expect.objectContaining({ file: photo }), expect.objectContaining({ file: pdf })],
    }));
    await waitFor(() => expect(screen.queryByRole("listitem")).toBeNull());
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:preview");
  });

  it("dán ngoài ô soạn, không nhân đôi ảnh và nhận cả clipboard chỉ có items", () => {
    render(<PersonalBoxPage />);
    expect(fireEvent.paste(document.body, { clipboardData: transfer(photo, pdf) })).toBe(false);
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    fireEvent.click(screen.getByLabelText("Bỏ anh.png"));
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:preview");
    const clipboardData = { ...transfer(photo), files: [] };
    expect(fireEvent.paste(screen.getByLabelText("Nội dung"), { clipboardData })).toBe(false);
    expect(screen.getAllByText("anh.png")).toHaveLength(1);
    expect(screen.getByText("hoso.pdf")).toBeTruthy();
  });

  it("nhận Ctrl+V trên chữ khi chưa chọn ô nhập, không lấy tệp dán trong hộp thoại", () => {
    render(<><span>Thông báo</span><div role="dialog"><span>Chia sẻ</span></div><PersonalBoxPage /></>);
    expect(fireEvent.paste(screen.getByText("Chia sẻ"), { clipboardData: transfer(pdf) })).toBe(true);
    expect(screen.queryByRole("listitem")).toBeNull();
    expect(fireEvent.paste(screen.getByText("Thông báo"), { clipboardData: transfer(pdf) })).toBe(false);
    expect(screen.getByText("hoso.pdf")).toBeTruthy();
  });

  it("giữ dán và thả chữ mặc định, không nhận tệp từ ô khác hoặc khi rời trang", () => {
    const view = render(<><input aria-label="Tìm" /><PersonalBoxPage /></>);
    const text = { types: ["text/plain"], files: [], items: [{ kind: "string" }] };
    const box = screen.getByLabelText("Nội dung");
    expect(fireEvent.paste(box, { clipboardData: text })).toBe(true);
    expect(fireEvent.dragOver(box, { dataTransfer: text })).toBe(true);
    expect(fireEvent.drop(box, { dataTransfer: text })).toBe(true);
    expect(fireEvent.paste(screen.getByLabelText("Tìm"), { clipboardData: transfer(pdf) })).toBe(true);
    expect(screen.queryByRole("listitem")).toBeNull();
    view.unmount();
    expect(fireEvent.paste(document.body, { clipboardData: transfer(pdf) })).toBe(true);
  });

  it("dùng chung giới hạn với nút chọn, bỏ tệp rỗng và quá cỡ", () => {
    render(<PersonalBoxPage />);
    fireEvent.change(screen.getByTestId("box-file-input"), { target: { files: [pdf] } });
    const large = new File(["x"], "large.zip");
    Object.defineProperty(large, "size", { value: PERSONAL_BOX_MAX_BYTES + 1 });
    fireEvent.paste(document.body, { clipboardData: transfer(large, new File([], "empty"), photo) });
    const more = Array.from({ length: PERSONAL_BOX_MAX_FILES }, (_, i) => new File(["x"], i + ".txt"));
    fireEvent.drop(screen.getByLabelText("Nội dung"), { dataTransfer: transfer(...more) });
    expect(screen.getAllByRole("listitem")).toHaveLength(PERSONAL_BOX_MAX_FILES);
    expect(screen.queryByText("large.zip")).toBeNull();
    expect(screen.queryByText("empty")).toBeNull();
    expect(screen.getByText("hoso.pdf")).toBeTruthy();
    expect(screen.getByText("anh.png")).toBeTruthy();
    expect(toast.error).toHaveBeenCalledTimes(2);
  });

  it("ẩn vùng thả khi kéo ra và chặn trình duyệt mở tệp khi đang gửi", () => {
    const view = render(<PersonalBoxPage />);
    const feed = screen.getByTestId("box-feed");
    const dataTransfer = transfer(pdf);
    fireEvent.dragEnter(feed, { dataTransfer });
    fireEvent.dragLeave(feed, { dataTransfer });
    expect(screen.queryByRole("status")).toBeNull();
    send.isPending = true;
    view.rerender(<PersonalBoxPage />);
    expect(screen.getByLabelText<HTMLButtonElement>("Chọn ảnh từ album").disabled).toBe(true);
    expect(screen.getByLabelText<HTMLButtonElement>("Chọn tệp").disabled).toBe(true);
    expect(screen.getByTestId<HTMLInputElement>("box-photo-input").disabled).toBe(true);
    expect(screen.getByTestId<HTMLInputElement>("box-file-input").disabled).toBe(true);
    expect(fireEvent.drop(feed, { dataTransfer })).toBe(false);
    fireEvent.paste(document.body, { clipboardData: dataTransfer });
    expect(screen.queryByRole("listitem")).toBeNull();
  });
});
