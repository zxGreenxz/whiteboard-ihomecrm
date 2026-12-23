// @vitest-environment jsdom
import { useEffect, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import SupervisorDay from "../SupervisorDay";

const state = vi.hoisted(() => ({ org: "A" as string | null, orgLoading: false, me: "owner", owner: true, rpc: vi.fn(), boardMounted: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: state.rpc } }));
vi.mock("@/contexts/OrganizationContext", () => ({ useOrganization: () => ({ selectedOrganizationId: state.org, isLoading: state.orgLoading }) }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ data: { id: state.me } }) }));
vi.mock("@/hooks/staff-day/useStaffViewer", () => ({ useStaffViewer: () => ({ canView: true, isOwner: state.owner }) }));
vi.mock("@/components/my-day/WorkAIEntry", () => ({ default: () => null }));
vi.mock("@/components/my-day/DayBoard", () => ({
  default: function Board({ notice }: { notice: ReactNode }) {
    useEffect(() => { state.boardMounted(); }, []);
    return <div data-testid="board">{notice}</div>;
  },
}));
vi.mock("@/components/staff-day/LeaveApprovalCard", () => ({ LeaveApprovalCard: () => null }));

const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
const page = (archive = false) => (
  <QueryClientProvider client={client}>
    <MemoryRouter><SupervisorDay archive={archive} owner={state.owner} /></MemoryRouter>
  </QueryClientProvider>
);
const tick = (ms = 10) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const key = ["staff-day", "team"];
beforeEach(() => {
  vi.useFakeTimers();
  state.me = "owner";
  state.org = "A";
  state.orgLoading = false;
  state.owner = true;
  state.boardMounted.mockReset();
  state.rpc.mockReset().mockImplementation(async (_name, { p_org }) => ({
    data: {
      date: "2026-12-20", is_today: true, as_of: "2026-12-20T09:00:00Z",
      organization_id: p_org, members: [], overdue_buildings: [],
    },
    error: null,
  }));
});
afterEach(() => { cleanup(); client.clear(); vi.useRealTimers(); });

describe("Truy vấn cả đội trên màn của người giám sát", () => {
  it("một bộ theo dõi cho cả màn và bộ chọn người, không đọc hành trình mặc định", async () => {
    render(page());
    await tick();
    const query = client.getQueryCache().findAll({ queryKey: key });
    expect(query).toHaveLength(1);
    expect(query[0]?.state.status).toBe("success");
    expect(query[0]?.getObserversCount()).toBe(1);
    expect(state.rpc.mock.calls).toEqual([["staff_day_team_v1", { p_org: "A" }]]);
  });

  it("dừng lấy dữ liệu khi xem kho phiếu, mở lại bắt kịp và làm mới ngay sau giao việc", async () => {
    const view = render(page());
    await tick();
    await tick(119_000);
    expect(state.rpc).toHaveBeenCalledTimes(1);
    await tick(1_000);
    expect(state.rpc).toHaveBeenCalledTimes(2);
    view.rerender(page(true));
    await tick(240_000);
    expect(state.rpc).toHaveBeenCalledTimes(2);
    view.rerender(page());
    await tick();
    expect(state.rpc).toHaveBeenCalledTimes(3);
    await act(async () => { await client.invalidateQueries({ queryKey: ["staff-day"] }); });
    expect(state.rpc).toHaveBeenCalledTimes(4);
  });

  it("đổi phạm vi công ty, người xem hoặc vai trò đều đọc lại dữ liệu", async () => {
    const view = render(page());
    await tick();
    state.org = "B";
    view.rerender(page());
    await tick();
    state.me = "someone";
    view.rerender(page());
    await tick();
    state.owner = false;
    view.rerender(page());
    await tick();
    expect(state.rpc.mock.calls.map(([, args]) => args.p_org)).toEqual(["A", "B", "B", "B"]);
  });

  it("chưa biết công ty thì chờ, biết rồi mới mở bảng đúng một lần", async () => {
    state.org = null;
    state.orgLoading = true;
    const view = render(page());
    await tick();
    expect(screen.getByRole("status").textContent).toBe("Đang tải công việc…");
    expect(state.boardMounted).not.toHaveBeenCalled();
    state.org = "A";
    state.orgLoading = false;
    view.rerender(page());
    await tick();
    expect(screen.getByTestId("board")).toBeTruthy();
    // Kiểm lại quyền ở nền: công ty vẫn đó thì bảng đang làm dở phải đứng yên.
    state.orgLoading = true;
    view.rerender(page());
    await tick();
    expect(screen.getByTestId("board")).toBeTruthy();
    expect(state.boardMounted).toHaveBeenCalledTimes(1);
  });

  it("không đọc được công ty hoặc chưa chọn công ty thì vẫn mở bảng để hiện lời nhắc", async () => {
    state.org = null;
    render(page());
    await tick();
    expect(screen.getByTestId("board")).toBeTruthy();
  });
});
