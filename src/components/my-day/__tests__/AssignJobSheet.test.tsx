// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AssignJobSheet } from "../AssignJobSheet";

const mutate = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/useJobs", () => ({ useCreateJob: () => ({ mutate, isPending: false }) }));
vi.mock("@/hooks/staff-day/useBuildingDuties", () => ({
  useBuildingDuties: () => ({ data: { buildings: [
    { building_id: "a", building_name: "Toà A", manager_user_id: "staff" },
    { building_id: "b", building_name: "Toà B", manager_user_id: "staff", excluded: true },
    { building_id: "c", building_name: "Toà C", manager_user_id: "other" },
  ] } }),
}));

afterEach(cleanup);
it("chỉ giao đúng toà phụ trách, hạn cuối ngày Việt Nam và bắt buộc tên việc", () => {
  const close = vi.fn();
  render(<AssignJobSheet name="An" person="staff" day="2026-12-31" onClose={close} />);
  const submit = screen.getByRole("button", { name: "Giao việc" });
  fireEvent.change(screen.getByLabelText("Tên việc"), { target: { value: "  " } });
  fireEvent.click(submit);
  expect(mutate).not.toHaveBeenCalled();
  expect(screen.queryByText("Toà B")).toBeNull();
  expect(screen.queryByText("Toà C")).toBeNull();
  fireEvent.change(screen.getByLabelText("Tên việc"), { target: { value: "  Kiểm điện " } });
  fireEvent.click(screen.getByText("Toà A"));
  fireEvent.click(screen.getByLabelText("Gấp"));
  fireEvent.click(submit);
  expect(mutate).toHaveBeenCalledWith(expect.objectContaining({
    assignee_id: "staff", assignee_name: "An", title: "Kiểm điện", building_id: "a",
    deadline: "2026-12-31T16:59:59.999Z", priority: "URGENT", status: "IN_PROGRESS",
    visible_to_customer: false,
  }), expect.anything());
  expect(close).not.toHaveBeenCalled();
  mutate.mock.calls[0][1].onSuccess();
  expect(close).toHaveBeenCalledTimes(1);
});
