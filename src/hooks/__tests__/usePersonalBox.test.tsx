// @vitest-environment jsdom
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useBoxItems, useShareBoxItem } from "@/hooks/usePersonalBox";
import { __resetTabNghiForTest } from "@/lib/realtime/tabNghi";

const box = vi.hoisted(() => ({
  list: vi.fn(), share: vi.fn(), send: vi.fn(), removeChannel: vi.fn(),
  channels: [] as { subTopic: string; send: ReturnType<typeof vi.fn>; changed?: () => void }[],
}));
vi.mock("@/lib/personalBox", () => ({
  listBox: box.list, shareBoxItem: box.share, sendBoxItem: vi.fn(), deleteBoxItem: vi.fn(),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    channel(subTopic: string) {
      const channel = {
        subTopic, send: box.send, subscribe: vi.fn(), changed: undefined as (() => void) | undefined,
        on(type: string, filter: { event: string }, fn: () => void) {
          if (type === "broadcast" && filter.event === "changed") this.changed = fn;
          return this;
        },
      };
      box.channels.push(channel);
      return channel;
    },
    getChannels: () => box.channels, removeChannel: box.removeChannel,
  },
}));

let client: QueryClient;
const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
const tick = () => act(() => vi.advanceTimersByTimeAsync(300));

beforeEach(() => {
  vi.useFakeTimers();
  client = new QueryClient({ defaultOptions: { queries: { staleTime: 60_000 } } });
  box.channels.length = 0;
  box.list.mockResolvedValue({ items: [], total: 0 });
  box.send.mockResolvedValue("ok");
});
afterEach(() => {
  cleanup();
  client.clear();
  __resetTabNghiForTest();
  vi.clearAllMocks();
  vi.useRealTimers();
});

it("gom tín hiệu, đọc lại đúng trang đang mở kể cả khi lượt đọc đầu chưa xong", async () => {
  let finish!: () => void;
  box.list.mockReturnValueOnce(new Promise(resolve => { finish = () => resolve({ items: [], total: 0 }); }));
  const other = ["personal-box", "b", "items", 50];
  const urls = ["personal-box", "a", "urls", ["file"]];
  client.setQueryData(other, {});
  client.setQueryData(urls, {});
  const view = renderHook((limit) => useBoxItems("a", limit), { initialProps: 50, wrapper });
  const channel = box.channels[0];
  expect(channel.subTopic).toBe("personal-box-a");
  box.list.mockResolvedValue({ items: [{ id: "new" }], total: 1 });
  channel.changed!();
  channel.changed!();
  await tick();
  finish();
  await tick();
  expect(box.list).toHaveBeenCalledTimes(2);
  expect(view.result.current.data?.total).toBe(1);
  expect(client.getQueryState(other)?.isInvalidated).toBe(false);
  expect(client.getQueryState(urls)?.isInvalidated).toBe(false);
  view.rerender(100);
  await tick();
  channel.changed!();
  await tick();
  expect(box.channels).toHaveLength(1);
  expect(box.list.mock.calls).toEqual([[50], [50], [100], [100]]);
  channel.changed!();
  view.unmount();
  channel.changed!();
  await tick();
  expect(box.removeChannel).toHaveBeenCalledWith(channel);
  expect(box.list).toHaveBeenCalledTimes(4);
});

it("chỉ gửi tín hiệu trống sau khi ghi thành công và không làm hỏng kết quả nếu mất kênh", async () => {
  const { result } = renderHook(() => useShareBoxItem("a"), { wrapper });
  const change = { id: "item", days: 7 };
  const saved = { share: { code: "ABC", password: "XYZ" } };
  const wrong = vi.fn();
  box.channels.push({ subTopic: "personal-box-b", send: wrong }, { subTopic: "personal-box-a", send: box.send });
  box.share.mockRejectedValueOnce(new Error("failed")).mockResolvedValue(saved);
  await expect(result.current.mutateAsync(change)).rejects.toThrow("failed");
  expect(box.send).not.toHaveBeenCalled();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  try {
    box.send.mockRejectedValueOnce(new Error("offline"));
    await expect(result.current.mutateAsync(change)).resolves.toEqual(saved);
    expect(warn).toHaveBeenCalledOnce();
    expect(wrong).not.toHaveBeenCalled();
    expect(box.send.mock.calls).toEqual([[{ type: "broadcast", event: "changed", payload: {} }]]);
  } finally {
    warn.mockRestore();
  }
});
