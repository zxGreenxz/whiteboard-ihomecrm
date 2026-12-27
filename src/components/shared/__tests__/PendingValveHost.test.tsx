// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const loaded = vi.hoisted(() => ({ count: 0 }));
const recovery = vi.hoisted(() => ({ toast: vi.fn(), reload: vi.fn() }));
vi.mock("sonner", () => ({ toast: { error: recovery.toast } }));
vi.mock("../PendingValveDialog", () => {
  loaded.count += 1;
  return { PendingValveDialog: () => <div role="alertdialog">hộp cảnh báo</div> };
});

import { PendingValveHost } from "../PendingValveHost";
import { raisePendingValveSignal } from "@/lib/pendingValveSignal";

afterEach(cleanup);

describe("PendingValveHost", () => {
  it("không nạp hộp cảnh báo khi chưa có lần ghi nào bị chặn; có tín hiệu thì nạp và hiện", async () => {
    render(<PendingValveHost />);
    await act(async () => { await Promise.resolve(); });
    expect(loaded.count).toBe(0);
    expect(screen.queryByRole("alertdialog")).toBeNull();

    act(() => { raisePendingValveSignal(); });
    expect(await screen.findByRole("alertdialog")).toBeTruthy();
    expect(loaded.count).toBe(1);
  });

  it("tín hiệu bật trước khi gốc ứng dụng dựng xong vẫn được báo khi chỗ gắn đăng ký", async () => {
    cleanup();
    raisePendingValveSignal();
    render(<PendingValveHost />);
    expect(await screen.findByRole("alertdialog")).toBeTruthy();
  });

  it("hộp cảnh báo nạp hỏng: không im lặng, mời tải lại trang", async () => {
    vi.resetModules();
    const stale = new Error("Failed to fetch dynamically imported module: https://crm.example/assets/PendingValveDialog-a1.js");
    vi.doMock("@/lib/chunkReload", () => ({ importInBackground: () => Promise.reject(stale), reloadBustingChunkCache: recovery.reload }));
    const { PendingValveHost: Host } = await import("../PendingValveHost");
    const { raisePendingValveSignal: raise } = await import("@/lib/pendingValveSignal");
    render(<Host />);
    act(() => { raise(); });
    await vi.waitFor(() => expect(recovery.toast).toHaveBeenCalledOnce());
    const { action } = recovery.toast.mock.calls[0][1] as { action: { label: string; onClick: () => void } };
    expect(action.label).toBe("Tải lại");
    action.onClick();
    expect(recovery.reload).toHaveBeenCalledExactlyOnceWith(stale);
    vi.doUnmock("@/lib/chunkReload");
  });
});
