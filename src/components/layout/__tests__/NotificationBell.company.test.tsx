// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";

const io = vi.hoisted(() => ({ loading: true, recent: vi.fn(), count: vi.fn() }));
vi.mock("@/contexts/OrganizationContext", () => ({ useOrganization: () => ({ isLoading: io.loading }) }));
vi.mock("@/hooks/useMyPermissions", () => ({ useMyPermissions: () => ({ data: {} }) }));
vi.mock("@/components/notifications/PushSetupNotice", () => ({ PushSetupNotice: () => null }));
vi.mock("@/hooks/useNotifications", () => {
  const action = () => ({ mutate: vi.fn(), isPending: false });
  return {
    useRecentNotifications: () => { io.recent(); return { data: [] }; },
    useUnreadNotificationsCount: () => { io.count(); return { data: 7, isError: false }; },
    useNotificationConnectionStatus: () => "connected",
    useMarkAsRead: action, useMarkAllAsRead: action, useDeleteNotification: action, useDeleteAllRead: action,
  };
});
import NotificationBell from "../NotificationBell";

afterEach(cleanup);

it("chưa chốt công ty thì chưa hỏi thông báo; chốt xong mới hỏi và hiện số", () => {
  const page = () => <MemoryRouter><NotificationBell /></MemoryRouter>;
  const view = render(page());
  expect(screen.getAllByRole("button", { name: "Thông báo" })).toHaveLength(1);
  expect(io.recent).not.toHaveBeenCalled();
  expect(io.count).not.toHaveBeenCalled();
  io.loading = false;
  view.rerender(page());
  expect(screen.getAllByRole("button", { name: "Thông báo" })).toHaveLength(1);
  expect(screen.getByText("7")).toBeTruthy();
  expect(io.recent).toHaveBeenCalled();
});
