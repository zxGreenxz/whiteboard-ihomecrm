// @vitest-environment jsdom
// Kênh realtime Zalo (A8, 21/10/2026 — RT-OTHER-2/3/7).
import { renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type StatusCallback = (status: string, err?: Error) => void;
type Handler = (event?: { eventType: string; new: { id: string; organization_id: string } }) => void;

const harness = vi.hoisted(() => {
  const channels: Array<{
    topic: string;
    bindings: Array<{ table: string; filter?: string; handler: Handler }>;
    on: ReturnType<typeof vi.fn>;
    subscribe: ReturnType<typeof vi.fn>;
    cb?: StatusCallback;
  }> = [];
  return {
    channels,
    from: vi.fn(),
    org: { id: "org-a" } as { id: string } | null,
    channelFactory: vi.fn((topic: string) => {
      const channel = {
        topic,
        bindings: [] as Array<{ table: string; filter?: string; handler: Handler }>,
        on: vi.fn((event: string, cfg: { table: string; filter?: string }, handler: Handler) => {
          // Listener `system` của subscribeResilient (RT-CLIENT-1) không phải bảng.
          if (event === "system") return channel;
          channel.bindings.push({ table: cfg.table, filter: cfg.filter, handler });
          return channel;
        }),
        subscribe: vi.fn((cb: StatusCallback) => {
          channel.cb = cb;
          return channel;
        }),
        cb: undefined as StatusCallback | undefined,
      };
      channels.push(channel);
      return channel;
    }),
    removeChannel: vi.fn(() => Promise.resolve("ok")),
  };
});

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { from: harness.from, channel: harness.channelFactory, removeChannel: harness.removeChannel },
}));
vi.mock("@/contexts/OrganizationContext", () => ({
  useOrganization: () => ({ organization: harness.org }),
}));

import { CONV_COLS, mapConv, QK, useZaloConversations, useZaloRealtime, ZALO_REALTIME_DEBOUNCE_MS, ZALO_REALTIME_MAX_WAIT_MS } from "@/hooks/useZaloChat";
import type { ZaloConversation } from "@/components/chat-zalo/types";
import { __resetChannelHealthForTest } from "@/lib/realtime/channelHealth";

function setVisibility(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
  document.dispatchEvent(new Event("visibilitychange"));
}

describe("useZaloRealtime", () => {
  let qc: QueryClient;
  let invalidate: ReturnType<typeof vi.spyOn>;
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-21T08:00:00Z"));
    harness.channels.length = 0;
    harness.from.mockReset();
    harness.channelFactory.mockClear();
    harness.removeChannel.mockClear();
    harness.org = { id: "org-a" };
    __resetChannelHealthForTest();
    setVisibility("visible");
    warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    qc = new QueryClient();
    invalidate = vi.spyOn(qc, "invalidateQueries");
  });

  afterEach(() => {
    qc.clear();
    warn.mockRestore();
    vi.useRealTimers();
  });

  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
  const kenh = (prefix: string) => harness.channels.filter((c) => c.topic.startsWith(prefix));
  const fire = (topicPrefix: string, table: string) => {
    const channel = kenh(topicPrefix).at(-1)!;
    channel.bindings.find((b) => b.table === table)!.handler();
  };
  const keys = () => invalidate.mock.calls.map(([f]) => (f as { queryKey: unknown[] }).queryKey);

  const convKey = [...QK.conversations, "org-a"];
  const update = (id: string, eventType = "UPDATE") => {
    kenh("zalo-convs-")[0].bindings[0].handler({ eventType, new: { id, organization_id: "org-a" } });
  };
  const cached = () => qc.getQueryData<ZaloConversation[]>(convKey)!;
  const setupInbox = (count = 5000) => {
    const rows = Array.from({ length: count }, (_, index) => ({
      id: String(index).padStart(5, "0"), account_id: "nick", peer_name: "Nhóm",
      thread_type: "group", is_pinned: index === 0, last_message_at: "2026-10-21T07:00:00Z",
    }));
    qc.setDefaultOptions({ queries: { staleTime: Infinity } });
    qc.setQueryData(convKey, rows.map(mapConv));
    const query = {
      select: vi.fn(() => query), eq: vi.fn(() => query), order: vi.fn(() => query),
      in: vi.fn(async (_column: string, ids: string[]) => ({ data: rows.filter(row => ids.includes(row.id)), error: null })),
      range: vi.fn(async (start: number) => ({ data: start === 0 ? rows.slice(0, 2) : [], count: 2, error: null })),
    };
    harness.from.mockReturnValue(query);
    const hint = { current: null };
    const { unmount, rerender } = renderHook((access: string) => {
      const inbox = useZaloConversations(hint);
      useZaloRealtime(undefined, hint, access);
      return inbox;
    }, { wrapper, initialProps: 'view:nick' });
    return { rows, query, unmount, rerender };
  };

  it("mất A không có DELETE, cập nhật B rồi im lặng vẫn đối soát đúng một lần trong một phút", async () => {
    const { rows, query, unmount } = setupInbox(3);
    rows.shift();
    update("00001");
    await vi.advanceTimersByTimeAsync(ZALO_REALTIME_DEBOUNCE_MS);
    expect(cached()).toHaveLength(3);
    expect(query.in).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(30_000);
    update("00002");
    await vi.advanceTimersByTimeAsync(30_000);
    expect(cached().map(row => row.id)).toEqual(["00001","00002"]);
    expect(query.range).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(query.range).toHaveBeenCalledTimes(2);
    unmount();
  });

  it.each(["revoked:nick", "view:nick-2"])("đổi quyền hoặc tài khoản buộc tải đủ và huỷ hẹn cũ (%s)", async access => {
    const { rows, query, rerender, unmount } = setupInbox(3);
    update("00001");
    await vi.advanceTimersByTimeAsync(ZALO_REALTIME_DEBOUNCE_MS);
    rows.shift();
    rerender(access);
    await vi.advanceTimersByTimeAsync(ZALO_REALTIME_DEBOUNCE_MS);
    expect(cached().map(row => row.id)).toEqual(["00001","00002"]);
    expect(keys()).toContainEqual([...QK.accounts, "org-a"]);
    expect(keys()).toContainEqual([...QK.labels, "org-a"]);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(query.range).toHaveBeenCalledTimes(2);
    unmount();
  });

  it("huỷ hẹn khi rời hộp thư và đánh dấu cache cần làm mới", async () => {
    const { query, unmount } = setupInbox(3);
    update("00001");
    await vi.advanceTimersByTimeAsync(ZALO_REALTIME_DEBOUNCE_MS);
    unmount();
    expect(qc.getQueryState(convKey)?.isInvalidated).toBe(true);
    const calls = invalidate.mock.calls.length;
    await vi.advanceTimersByTimeAsync(120_000);
    expect(invalidate.mock.calls).toHaveLength(calls);
    expect(query.range).not.toHaveBeenCalled();
  });

  it("phản hồi từng dòng về sau khi rời hộp thư không đánh dấu cả danh sách là mới", async () => {
    const { rows, query, unmount } = setupInbox(3);
    const initial = qc.getQueryState(convKey)?.dataUpdatedAt;
    let finish!: () => void;
    query.in.mockImplementationOnce(async () => {
      await new Promise<void>(resolve => { finish = resolve; });
      return { data: [{ ...rows[1], peer_name: "Phản hồi muộn" }], error: null };
    });
    update("00001");
    await vi.advanceTimersByTimeAsync(ZALO_REALTIME_DEBOUNCE_MS);
    expect(qc.getQueryState(convKey)?.fetchStatus).toBe("fetching");
    unmount();
    finish();
    await vi.advanceTimersByTimeAsync(1);
    expect(qc.getQueryState(convKey)).toMatchObject({ isInvalidated: true, fetchStatus: "idle", dataUpdatedAt: initial });
    expect(cached()[1].name).toBe("Nhóm");
    expect(query.range).not.toHaveBeenCalled();
  });

  it("20 cập nhật cùng hội thoại chỉ tải một dòng qua RLS, giữ ghim, đồng hạng và dữ liệu lọc", async () => {
    const { rows, query, unmount } = setupInbox();
    Object.assign(rows[4999], { last_message_at: "2026-10-21T08:00:00Z", profile_room: "P.305",
      peer_phone: "123", label_ids: [7], is_sale_partner: true, unread_count: 5 });
    for (let n = 0; n < 20; n++) update("04999");
    await vi.advanceTimersByTimeAsync(ZALO_REALTIME_DEBOUNCE_MS);
    expect(harness.from).toHaveBeenCalledTimes(1);
    expect(harness.from).toHaveBeenCalledWith("zalo_conversations");
    expect(query.select).toHaveBeenCalledWith(CONV_COLS);
    expect(query.eq).toHaveBeenCalledWith("organization_id", "org-a");
    expect(query.in).toHaveBeenCalledWith("id", ["04999"]);
    expect(query.range).not.toHaveBeenCalled();
    expect(cached()).toHaveLength(5000);
    expect(cached().slice(0,4).map(c => c.id)).toEqual(["00000","04999","00001","00002"]);
    expect(cached()[1]).toMatchObject({ profile: { room: "P.305" }, phone: "123", labelIds: [7],
      accountId: "nick", isSalePartner: true, unread: 5 });
    rows[0].is_pinned = false;
    rows[4999].is_pinned = true;
    update("04999"); update("00000");
    await vi.advanceTimersByTimeAsync(ZALO_REALTIME_DEBOUNCE_MS);
    expect(query.in).toHaveBeenLastCalledWith("id", ["04999","00000"]);
    expect(cached().slice(0,3).map(c => c.id)).toEqual(["04999","00000","00001"]);
    // Không rò ID sang lần tải thủ công.
    await qc.invalidateQueries({ queryKey: convKey, exact: true });
    expect(query.range).toHaveBeenCalledTimes(2);
    unmount();
  });

  it.each(["mất quyền", "đổi tài khoản", "tin lùi mốc", "đổi cửa sổ", "thêm mới", "đồng bộ nhiều", "quá một phút"])(
    "đọc lại đầy đủ khi %s", async reason => {
      const { rows, query, unmount } = setupInbox();
      if (reason === "mất quyền") rows.pop();
      if (reason === "đổi tài khoản") rows[4999].account_id = "nick-2";
      if (reason === "tin lùi mốc") rows[4999].last_message_at = "2026-10-21T06:00:00Z";
      if (reason === "quá một phút") await vi.advanceTimersByTimeAsync(60_000);
      if (reason === "đồng bộ nhiều") rows.slice(0, 51).forEach(row => update(row.id));
      update(reason === "đổi cửa sổ" ? "05001" : "04999", reason === "thêm mới" ? "INSERT" : "UPDATE");
      await vi.advanceTimersByTimeAsync(ZALO_REALTIME_DEBOUNCE_MS);
      expect(query.range).toHaveBeenCalledTimes(2);
      expect(cached().map(row => row.id)).toEqual(["00000","00001"]);
      unmount();
    },
  );

  it("bắt kịp sự kiện đến giữa lúc tải mà không huỷ phân trang đang chạy", async () => {
    const { rows, query, unmount } = setupInbox(3);
    let finish!: () => void;
    query.in.mockImplementationOnce(async () => {
      await new Promise<void>(resolve => { finish = resolve; });
      return { data: [rows[0]], error: null };
    });
    update("00000");
    await vi.advanceTimersByTimeAsync(ZALO_REALTIME_DEBOUNCE_MS);
    rows[1].peer_name = "Tên vừa đổi";
    update("00001");
    await vi.advanceTimersByTimeAsync(ZALO_REALTIME_DEBOUNCE_MS);
    expect(query.range).not.toHaveBeenCalled();
    finish();
    await vi.advanceTimersByTimeAsync(1);
    expect(query.range).toHaveBeenCalledTimes(2);
    expect(cached()[1].name).toBe("Tên vừa đổi");
    unmount();
  });

  it("mở zalo-convs-<org> (3 bảng, lọc org) và zalo-msg-<hội thoại>", () => {
    const { unmount } = renderHook(() => useZaloRealtime("conv-1"), { wrapper });
    const convs = kenh("zalo-convs-")[0];
    expect(convs.topic).toBe("zalo-convs-org-a");
    expect(convs.bindings.map((b) => [b.table, b.filter])).toEqual([
      ["zalo_conversations", "organization_id=eq.org-a"],
      ["zalo_accounts", "organization_id=eq.org-a"],
      ["zalo_labels", "organization_id=eq.org-a"],
    ]);
    const msg = kenh("zalo-msg-")[0];
    expect(msg.topic).toBe("zalo-msg-conv-1");
    expect(msg.bindings.map((b) => [b.table, b.filter])).toEqual([
      ["zalo_messages", "conversation_id=eq.conv-1"],
    ]);
    unmount();
  });

  it("bão 20 sự kiện danh sách ⇒ MỘT lượt, key EXACT theo org (không kéo key thành viên)", () => {
    const { unmount } = renderHook(() => useZaloRealtime(undefined), { wrapper });
    for (let i = 0; i < 20; i += 1) {
      fire("zalo-convs-", "zalo_conversations");
      vi.advanceTimersByTime(100);
    }
    // 20 × 100 ms = 2 s < trần 2,5 s, chưa nhả vì bão chưa ngớt 800 ms.
    expect(invalidate).not.toHaveBeenCalled();
    vi.advanceTimersByTime(ZALO_REALTIME_MAX_WAIT_MS);
    expect(keys()).toEqual([[...QK.conversations, "org-a"]]);
    expect(invalidate.mock.calls[0][0]).toMatchObject({ exact: true });
    unmount();
  });

  it("sự kiện tin nhắn chỉ làm mới luồng tin đang mở, không tải lại danh sách", () => {
    const { unmount } = renderHook(() => useZaloRealtime("conv-1"), { wrapper });
    fire("zalo-msg-", "zalo_messages");
    vi.advanceTimersByTime(ZALO_REALTIME_DEBOUNCE_MS);
    expect(keys()).toEqual([QK.messages("conv-1")]);
    unmount();
  });

  it("tab ẩn: không tải gì; hiện lại thì tải MỘT lần cho cả quãng ẩn", () => {
    const { unmount } = renderHook(() => useZaloRealtime("conv-1"), { wrapper });
    setVisibility("hidden");
    for (let i = 0; i < 10; i += 1) {
      fire("zalo-convs-", "zalo_conversations");
      fire("zalo-msg-", "zalo_messages");
      vi.advanceTimersByTime(5_000);
    }
    expect(invalidate).not.toHaveBeenCalled();
    setVisibility("visible");
    vi.advanceTimersByTime(0);
    expect(keys().sort()).toEqual([[...QK.conversations, "org-a"], QK.messages("conv-1")].sort());
    unmount();
  });

  it("CHANNEL_ERROR → SUBSCRIBED trên zalo-convs: làm tươi danh sách, tài khoản, nhãn (active) một lần", () => {
    const { unmount } = renderHook(() => useZaloRealtime(undefined), { wrapper });
    const channel = kenh("zalo-convs-")[0];
    channel.cb!("SUBSCRIBED");
    channel.cb!("CHANNEL_ERROR", new Error("socket"));
    channel.cb!("SUBSCRIBED");
    expect(keys()).toEqual([
      [...QK.conversations, "org-a"],
      [...QK.accounts, "org-a"],
      [...QK.labels, "org-a"],
    ]);
    expect(invalidate.mock.calls.every(([f]) => (f as { refetchType?: string }).refetchType === "active")).toBe(true);
    unmount();
  });

  it("đổi hội thoại chỉ dựng lại kênh tin nhắn; kênh danh sách giữ nguyên", () => {
    const { rerender, unmount } = renderHook(({ id }) => useZaloRealtime(id), {
      wrapper,
      initialProps: { id: "conv-1" },
    });
    rerender({ id: "conv-2" });
    expect(kenh("zalo-convs-")).toHaveLength(1);
    expect(kenh("zalo-msg-").map((c) => c.topic)).toEqual(["zalo-msg-conv-1", "zalo-msg-conv-2"]);
    unmount();
    expect(harness.removeChannel).toHaveBeenCalledTimes(3);
  });
});
