// @vitest-environment jsdom
// Tuyến đi (v5-my-missions) và thẻ Cả đội (staff-day) không có tín hiệu realtime; nhịp hỏi lại nay là 5 phút và 2 phút.
// Lưu trên chính máy này thì phải làm mới ngay, không chờ nhịp.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ row: vi.fn(), rpc: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => {
  const chain = { update: () => chain, delete: () => chain, eq: () => chain, select: () => chain, single: () => m.row() };
  return { supabase: { from: () => chain, rpc: m.rpc } };
});
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { useSetBuildingDuty } from "@/hooks/staff-day/useBuildingDuties";
import { useDeleteJob, useUpdateJob, useUpdateJobStatus } from "@/hooks/useJobs";

function setup<T>(useHook: () => T) {
  const client = new QueryClient();
  client.setQueryData(["v5-my-missions", "u1"], []);
  client.setQueryData(["staff-day", "team", "u1"], []);
  client.setQueryData(["building-duties"], {});
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const stale = (key: unknown[]) => client.getQueryState(key)?.isInvalidated;
  return { hook: renderHook(useHook, { wrapper }).result, client, stale };
}

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe("lưu xong thì màn Hôm nay làm mới ngay", () => {
  it("sửa, đổi trạng thái, xoá việc: tuyến đi đọc lại", async () => {
    m.row.mockResolvedValue({ data: { id: "j1", title: "Việc A", status: "IN_PROGRESS" }, error: null });
    const update = setup(useUpdateJob);
    await update.hook.current.mutateAsync({ id: "j1", patch: { title: "Việc A" } });
    expect(update.stale(["v5-my-missions", "u1"])).toBe(true);

    const status = setup(useUpdateJobStatus);
    await status.hook.current.mutateAsync({ id: "j1", status: "IN_PROGRESS" });
    expect(status.stale(["v5-my-missions", "u1"])).toBe(true);

    const remove = setup(useDeleteJob);
    await remove.hook.current.mutateAsync("j1");
    expect(remove.stale(["v5-my-missions", "u1"])).toBe(true);
  });

  it("đổi người phụ trách toà: thẻ Cả đội đọc lại, form không đứng chờ nó", async () => {
    m.rpc.mockResolvedValue({ data: {}, error: null });
    const duty = setup(useSetBuildingDuty);
    const wait = vi.spyOn(duty.client, "invalidateQueries");
    wait.mockImplementation((filters) => (filters?.queryKey?.[0] === "staff-day" ? new Promise(() => undefined) : Promise.resolve()));
    await duty.hook.current.mutateAsync({ buildingId: "b1", managerUserId: "u2", crewId: null, excluded: false, reason: null, expectedVersion: 1 });
    expect(wait.mock.calls.map(([filters]) => filters?.queryKey?.[0])).toEqual(["staff-day", "building-duties"]);
  });
});
