// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import LinkCustomerDialog from "../LinkCustomerDialog";
import type { ZaloConversation } from "../types";

const mocks = vi.hoisted(() => ({ link: vi.fn(), search: vi.fn() }));
vi.mock("@/hooks/useZaloChat", () => ({ useZaloOrgId: () => "org" }));
vi.mock("@/hooks/chat-zalo/useZaloCrmProfile", () => ({
  useSearchCustomers: mocks.search,
  useLinkConversation: () => ({ mutate: mocks.link, isPending: false }),
  useUnlinkConversation: () => ({ mutate: vi.fn(), isPending: false }),
}));

const conv = { id: "conv", name: "An" } as ZaloConversation;
const common = { full_name: "Nguyễn An", phone: "0900000000" };
const hits = [
  { ...common, id: "00000000-0000-4000-8000-000000000001" },
  { ...common, id: "00000000-0000-4000-8000-000000000037" },
];
afterEach(() => { cleanup(); vi.resetAllMocks(); });

it("gắn đúng khách hàng dù trùng tên, điện thoại và phần đầu mã; không còn lựa chọn khách hẹn", () => {
  mocks.search.mockImplementation((term: string) => ({
    data: term ? hits : [],
    status: "success", fetchStatus: "idle", isFetching: false, isError: false, isLoading: false,
  }));
  render(<LinkCustomerDialog open onOpenChange={vi.fn()} conv={conv} />);
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "An" } });
  expect(mocks.search).toHaveBeenLastCalledWith("An", "org");
  expect(screen.getAllByText(common.full_name)).toHaveLength(2);
  expect(screen.queryByText(/khách hẹn/i)).toBeNull();
  fireEvent.click(screen.getByText("Mã " + hits[1].id.slice(-8)));
  expect(mocks.link.mock.calls[0][0]).toEqual({ conversationId: "conv", customerId: hits[1].id });
});
