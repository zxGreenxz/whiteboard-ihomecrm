// @vitest-environment jsdom
// Danh sách việc của Hôm nay: công tắc hoặc kế hoạch về sau quyền không được tải lại phiếu, việc máy giữ luôn ẩn,
// và nhịp tự đọc chỉ là lưới an toàn (realtime đã phủ `jobs`).
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ rows: [] as Record<string, unknown>[], read: vi.fn(), rpc: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: state.rpc,
    from: (table: string) => {
      let dem = false;
      const doc = {
        select: (_cols: string, options?: { count?: string }) => { dem = options?.count === "exact"; return doc; },
        eq: () => doc,
        or: () => doc,
        order: () => doc,
        range: async (from: number, to: number) => {
          state.read(table, from);
          return { data: state.rows.slice(from, to + 1), error: null, count: dem ? state.rows.length : null };
        },
      };
      return doc;
    },
  },
}));
vi.mock("@/contexts/OrganizationContext", () => ({ useOrganization: () => ({ selectedOrganizationId: "org" }) }));
vi.mock("@/hooks/useMyPermissions", () => ({
  useMyPermissions: () => ({ isSuccess: true, data: { tasks: { view: true } } }),
}));

import { useDayWork } from "../useDayWork";

const TODAY = "2026-12-23";
const job = (id: string, patch: Record<string, unknown> = {}) => ({
  id, code: id, title: "Việc " + id, description: null, building_id: null, room_id: null, job_type_id: null,
  assignee_id: "toi", assignee_name: null, completion_description: null, created_at: "2026-12-23T01:00:00Z",
  deadline: null, completion_time: null, priority: "NORMAL", status: "IN_PROGRESS", attachments: null,
  rooms: null, job_types: null, buildings: null, profiles: null, user_id: "chu", updated_at: "2026-12-23T01:00:00Z",
  held_reason: null, source_kind: "MANUAL", postpone_count: 0, system_close_reason: null, sys_type: null, ...patch,
});
const client = new QueryClient();
const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={client}>{children}</QueryClientProvider>
);
const tick = (ms = 10) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const open = (day = TODAY, planner = false) => renderHook(
  ({ show }) => useDayWork("toi", "toi", day, TODAY, !planner, show),
  { wrapper, initialProps: { show: false } },
);

beforeEach(() => {
  vi.useFakeTimers();
  state.read.mockReset();
  state.rpc.mockReset();
  state.rows = [
    job("a"),
    job("kiem-tra", { source_kind: "SYSTEM", sys_type: { system_key: "kiem_tra_nha" } }),
    job("dang-giu", { held_reason: "LEAVE" }),
    job("may-dong", { system_close_reason: "SOURCE_GONE" }),
  ];
});
afterEach(() => { cleanup(); client.clear(); vi.useRealTimers(); });

describe("useDayWork: danh sách việc trong ngày", () => {
  it("công tắc về sau chỉ lọc lại ở máy, không tải lại và không làm danh sách trống", async () => {
    const { result, rerender } = open();
    await tick();
    expect(result.current.tickets.data?.map((row) => row.id)).toEqual(["a"]);
    rerender({ show: true });
    expect(result.current.tickets.data?.map((row) => row.id)).toEqual(["a", "kiem-tra"]);
    await tick();
    expect(state.read.mock.calls).toEqual([["jobs", 0]]);
  });

  it("kế hoạch về sau danh sách thì phiếu chỉ được đọc một lần", async () => {
    state.rpc.mockImplementation(() => new Promise((xong) => setTimeout(() => xong({
      data: {
        today: TODAY, who: "toi", owner: false, confirmed: null, summary: null,
        contacts: [], members: [], rules: [], items: [], followups: [],
      },
      error: null,
    }), 500)));
    const { result } = open(TODAY, true);
    await tick();
    expect(result.current.tickets.isSuccess).toBe(true);
    await tick(600);
    expect(result.current.planner.isSuccess).toBe(true);
    expect(state.read).toHaveBeenCalledTimes(1);
  });

  it("hôm nay đọc lại sau 5 phút, ngày cũ thì không", async () => {
    open();
    await tick();
    await tick(4 * 60_000);
    expect(state.read).toHaveBeenCalledTimes(1);
    await tick(60_000);
    expect(state.read).toHaveBeenCalledTimes(2);
    cleanup();
    client.clear();
    state.read.mockReset();
    open("2026-12-22");
    await tick();
    await tick(10 * 60_000);
    expect(state.read).toHaveBeenCalledTimes(1);
  });
});
