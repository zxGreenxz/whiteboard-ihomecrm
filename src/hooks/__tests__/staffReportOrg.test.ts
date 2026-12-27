// @vitest-environment jsdom
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const io = vi.hoisted(() => ({ rpc: vi.fn(), org: "B" }));
vi.mock("@tanstack/react-query", () => ({
  useQuery: (q: unknown) => q, useMutation: (q: unknown) => q, useQueryClient: () => ({}),
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: io }));
vi.mock("@/contexts/OrganizationContext", () => ({ useOrganization: () => ({ selectedOrganizationId: io.org }) }));
import { useSaveStaffReview, useStaffPeriodReport, type StaffReviewInput } from "../staff-day/useStaffDay";

const day = "2026-12-18";
const report = () => renderHook(() => useStaffPeriodReport(day, day)).result.current as unknown as {
  queryKey: string[]; enabled: boolean; queryFn: () => Promise<unknown>;
};
const input: StaffReviewInput = { organizationId: "B", userId: "user", from: day, to: day, note: "tốt", rating: "A" };
const save = () => renderHook(() => useSaveStaffReview()).result.current as unknown as { mutationFn: (v: StaffReviewInput) => Promise<unknown> };
afterEach(cleanup);
beforeEach(() => { io.rpc.mockReset(); io.org = "B"; });

it("báo cáo tách cache theo công ty và không nhận phản hồi sai phạm vi", async () => {
  const one = report();
  io.org = "A";
  expect(report().queryKey).not.toEqual(one.queryKey);
  io.org = "";
  expect(report().enabled).toBe(false);
  const data = { organization_id: "A", from: day, to: day, measured_to: day, is_month: false, as_of: day + "T01:00:00Z", members: [] };
  io.rpc.mockResolvedValueOnce({ data });
  await expect(one.queryFn()).rejects.toThrow("Sai công ty");
  expect(io.rpc).toHaveBeenCalledWith("staff_period_report_v1", { p_from: day, p_to: day, p_org: "B" });
});

it("không lưu khi đổi công ty, yêu cầu biên nhận đúng công ty và đúng nhân viên", async () => {
  const writer = save();
  await expect(writer.mutationFn({ ...input, organizationId: "A" })).rejects.toThrow("Công ty đã đổi");
  expect(io.rpc).not.toHaveBeenCalled();
  for (const data of [{ organization_id: "A", user_id: "user" }, { organization_id: "B", user_id: "other" }, {}]) {
    io.rpc.mockResolvedValueOnce({ data });
    await expect(writer.mutationFn(input)).rejects.toThrow("Chưa xác nhận");
  }
  io.rpc.mockResolvedValueOnce({ data: { organization_id: "B", user_id: "user" } });
  await expect(writer.mutationFn(input)).resolves.toMatchObject({ organization_id: "B" });
  expect(io.rpc).toHaveBeenLastCalledWith("staff_period_review_set_v2", expect.objectContaining({ p_org: "B", p_user: "user" }));
});
