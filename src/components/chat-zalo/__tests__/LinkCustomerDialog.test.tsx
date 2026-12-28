// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ZaloActionUnknownError } from "@/lib/zaloActionFeedback";
import LinkCustomerDialog from "../LinkCustomerDialog";
import type { ZaloConversation } from "../types";

const mocks = vi.hoisted(() => ({ link: vi.fn(), unlink: vi.fn(), search: vi.fn() }));
vi.mock("@/hooks/useZaloChat", () => ({ useZaloOrgId: () => "org" }));
vi.mock("@/hooks/chat-zalo/useZaloCrmProfile", () => ({
  useSearchCustomers: mocks.search,
  useLinkConversation: () => ({ mutate: mocks.link, isPending: false }),
  useUnlinkConversation: () => ({ mutate: mocks.unlink, isPending: false }),
  useZaloCrmSummary: () => ({ data: { customer: { full_name: "Trần Mẫu" } }, isError: false }),
}));

const conv = { id: "conv", name: "An" } as ZaloConversation;
const common = { full_name: "Nguyễn An", phone: "0900000000" };
const hits = [
  { ...common, id: "00000000-0000-4000-8000-000000000001", room: "302", building: "32PVC", stay: "here" },
  { ...common, id: "00000000-0000-4000-8000-000000000037", stay: "left" },
] as const;
beforeEach(() => {
  mocks.search.mockImplementation((term: string) => ({
    data: term ? hits : [],
    status: "success", fetchStatus: "idle", isFetching: false, isError: false, isLoading: false,
  }));
});
afterEach(() => { cleanup(); vi.resetAllMocks(); });

it("gắn đúng khách hàng dù trùng tên, điện thoại và phần đầu mã; không còn lựa chọn khách hẹn", () => {
  render(<LinkCustomerDialog open onOpenChange={vi.fn()} conv={conv} />);
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "An" } });
  expect(mocks.search).toHaveBeenLastCalledWith("An", "org");
  expect(screen.getAllByText(common.full_name)).toHaveLength(2);
  expect(screen.queryByText(/khách hẹn/i)).toBeNull();
  expect(screen.getByText("Mã " + hits[1].id.slice(-8))).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: new RegExp("Mã " + hits[1].id.slice(-8)) }));
  expect(mocks.link.mock.calls[0]?.[0]).toEqual({ conversationId: "conv", customerId: hits[1].id });
});

it("chưa gõ gì thì gợi ý khách trùng số Zalo, kèm phòng và tình trạng thuê", () => {
  render(<LinkCustomerDialog open onOpenChange={vi.fn()} conv={{ ...conv, phone: "0900 000 000" }} />);
  expect(mocks.search).toHaveBeenLastCalledWith("0900 000 000", "org");
  expect(screen.getByText("Khách có cùng số điện thoại này:")).toBeTruthy();
  expect(screen.getByText("302 - 32PVC")).toBeTruthy();
  expect(screen.getByText(/Đang ở/)).toBeTruthy();
  expect(screen.getByText(/Đã trả phòng/)).toBeTruthy();
});

it("Zalo không cho thấy số thì mời gõ, không tự tìm", () => {
  render(<LinkCustomerDialog open onOpenChange={vi.fn()} conv={conv} />);
  expect(mocks.search).toHaveBeenLastCalledWith("", "org");
  expect(screen.getByText("Zalo không cho thấy số điện thoại")).toBeTruthy();
  expect(screen.getByText("Gõ từ 2 chữ để tìm khách trong CRM.")).toBeTruthy();
});

it("tháo hồ sơ phải hỏi lại, xong mới đóng hộp", () => {
  const close = vi.fn();
  render(<LinkCustomerDialog open onOpenChange={close} conv={{ ...conv, customerId: "customer" }} />);
  expect(screen.getByText("Trần Mẫu")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Tháo" }));
  fireEvent.click(screen.getByRole("button", { name: "Thôi, để vậy" }));
  expect(mocks.unlink).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Tháo" }));
  fireEvent.click(screen.getByRole("button", { name: "Tháo hồ sơ" }));
  expect(mocks.unlink.mock.calls[0]?.[0]).toEqual({ conversationId: "conv" });
  expect(close).not.toHaveBeenCalled();
  act(() => mocks.unlink.mock.calls[0]?.[1].onSuccess());
  expect(close).toHaveBeenCalledWith(false);
});

it("chưa rõ kết quả thì khoá mọi nút gắn, đóng rồi mở lại vẫn khoá", () => {
  mocks.link.mockImplementation((_value, options) => options.onError(new ZaloActionUnknownError("gắn hồ sơ khách")));
  const view = (open: boolean) => <LinkCustomerDialog open={open} onOpenChange={vi.fn()} conv={{ ...conv, phone: common.phone }} />;
  const ui = render(view(true));
  fireEvent.click(screen.getByRole("button", { name: /302 - 32PVC/ }));
  expect(screen.getByRole("alert").textContent).toContain("Chưa xác nhận");
  ui.rerender(view(false));
  ui.rerender(view(true));
  const buttons = screen.getAllByRole("button", { name: /^Gắn hồ sơ/ });
  expect(buttons).toHaveLength(2);
  expect(buttons.every(button => button.hasAttribute("disabled"))).toBe(true);
  fireEvent.click(buttons[1]!);
  expect(mocks.link).toHaveBeenCalledTimes(1);
});

it("lỗi rõ ràng thì gắn lại được, gắn xong câu lỗi cũ không còn", () => {
  mocks.link.mockImplementationOnce((_value, options) => options.onError(new Error("private sql")))
    .mockImplementationOnce((_value, options) => options.onSuccess());
  render(<LinkCustomerDialog open onOpenChange={vi.fn()} conv={{ ...conv, phone: common.phone }} />);
  fireEvent.click(screen.getByRole("button", { name: /302 - 32PVC/ }));
  expect(screen.getByRole("alert").textContent).not.toContain("private sql");
  fireEvent.click(screen.getByRole("button", { name: /302 - 32PVC/ }));
  expect(mocks.link).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("alert")).toBeNull();
});
