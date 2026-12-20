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
  { ...common, kind: "customer", id: "00000000-0000-4000-8000-000000000001" },
  { ...common, kind: "lead", id: "00000000-0000-4000-8000-000000000037" },
  { ...common, kind: "lead", id: "00000000-0000-4000-8000-000000000038" },
];
afterEach(() => { cleanup(); vi.resetAllMocks(); });

it.each([
  ["Khách hẹn", "lead", 2, "leadId"],
  ["Khách hàng", "customer", 0, "customerId"],
] as const)("gắn đúng %s dù trùng tên, điện thoại và phần đầu mã", (label, kind, index, field) => {
  mocks.search.mockImplementation((term: string, _org: string, filter: string) => ({
    data: term ? hits.filter(hit => filter === "all" || hit.kind === filter) : [],
    status: "success", fetchStatus: "idle", isFetching: false, isError: false, isLoading: false,
  }));
  render(<LinkCustomerDialog open onOpenChange={vi.fn()} conv={conv} />);
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "An" } });
  expect(screen.getAllByText(common.full_name)).toHaveLength(3);
  fireEvent.click(screen.getByRole("button", { name: label }));
  expect(mocks.search).toHaveBeenLastCalledWith("An", "org", kind);
  fireEvent.click(screen.getByText("Mã " + hits[index].id.slice(-8)));
  expect(mocks.link.mock.calls[0][0]).toEqual({ conversationId: "conv", [field]: hits[index].id });
});
