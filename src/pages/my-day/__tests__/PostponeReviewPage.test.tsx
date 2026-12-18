// @vitest-environment jsdom
import { fireEvent, render, screen, cleanup, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, afterEach, vi, describe, it, expect } from "vitest";
import PostponeReviewPage from "../PostponeReviewPage";

const h = vi.hoisted(() => ({
  owner: true, enabled: true, error: null as { code: string } | null,
  query: vi.fn(), send: vi.fn(), refresh: vi.fn(),
}));
vi.mock("@/hooks/staff-day/useStaffViewer", () => ({ useStaffViewer: () => ({ isOwner: h.owner }) }));
vi.mock("@/hooks/staff-day/useJobRules", () => ({
  useWorkSwitches: () => ({ postpone: h.enabled, ready: true }),
  useOwnerPostponeQueue: (enabled: boolean) => {
    h.query(enabled);
    return { isSuccess: true, status: "success", error: h.error, data: { items: [
      { job_title: "Thay bóng đèn", change_id: "a", review_state: "WAITING_REVIEW", postpone_no: 1 },
      { job_title: "Sửa vòi", change_id: "b", review_state: "FOURTH_REQUEST", postpone_no: 4 },
    ] } };
  },
  decideJobPostpone: h.send, refreshPostponeQueue: h.refresh,
}));
function open() {
  return render(<MemoryRouter><QueryClientProvider client={new QueryClient()}><PostponeReviewPage /></QueryClientProvider></MemoryRouter>);
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  h.error = null;
  h.owner = h.enabled = true;
});
afterEach(() => { cleanup(); vi.useRealTimers(); });
describe("chủ xem lý do dời", () => {
  it.each([[true,false],[false,true]])("quyền %s và công tắc %s", (owner,enabled) => {
    h.owner = owner; h.enabled = enabled;
    open();
    expect(h.query).toHaveBeenCalledWith(false);
    expect(screen.queryByText("Sửa vòi")).toBeNull();
  });
  it("42501 không lộ dữ liệu cũ", () => {
    h.error = { code: "42501" }; open();
    expect(screen.queryByText("Sửa vòi")).toBeNull();
  });
  it("xếp yêu cầu trước, hoàn tác riêng, hết 5 giây chỉ gửi lý do còn lại", async () => {
    open();
    expect(screen.getAllByRole("article")[0].textContent).toContain("Sửa vòi");
    fireEvent.click(screen.getByText("Cho dời thêm"));
    fireEvent.click(screen.getByText("Hoàn tác"));
    fireEvent.click(screen.getByText("Không chấp nhận"));
    expect(h.send).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(h.send).toHaveBeenCalledTimes(1);
    expect(h.send).toHaveBeenCalledWith({ changeId: "a", accept: false });
    expect(h.refresh).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByText("Tất cả · 2"));
    expect(screen.queryByText("Cho dời thêm")).toBeNull();
  });
});
