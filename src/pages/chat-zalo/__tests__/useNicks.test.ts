// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ZaloAccount } from '@/components/chat-zalo/types';
import { ZaloActionUnknownError } from '@/lib/zaloActionFeedback';

const server = vi.hoisted(() => ({ accounts: [] as { id: string; name: string; status: string }[], unreadable: false, request: vi.fn(), remove: vi.fn() }));
vi.mock('@/hooks/useZaloChat', () => ({
  useZaloAccounts: () => ({ data: server.accounts, refetch: async () => server.unreadable ? { data: undefined, isError: true } : { data: server.accounts, isError: false } }),
  useZaloWorkerStatus: () => ({ data: undefined }),
  useRequestConnect: () => ({ mutateAsync: server.request, isPending: false }),
  useDisconnectAccount: () => ({ mutateAsync: server.remove }),
}));
import { useNicks } from '../useNicks';

const nick = (id: string, status: ZaloAccount['status'] = 'connected') => ({ id, name: `Nick ${id}`, status });
beforeEach(() => { server.accounts = [nick('a'), nick('b')]; server.unreadable = false; server.request.mockReset(); server.remove.mockReset(); });

describe('đang xem nick nào', () => {
  it('lúc đầu xem hết; bỏ một nick, chọn đúng một nick, rồi xem lại hết', () => {
    const { result } = renderHook(useNicks);
    expect(result.current.selectedIds).toEqual(['a', 'b']);
    act(() => result.current.toggle('a')); expect(result.current.selectedIds).toEqual(['b']);
    act(() => result.current.only('a')); expect(result.current.selectedIds).toEqual(['a']);
    act(() => result.current.all()); expect(result.current.selectedIds).toEqual(['a', 'b']);
  });
});

describe('nối nick', () => {
  it('chưa rõ kết quả thì bấm nối lần nữa chỉ mở lại hộp; đọc lại thấy nick mới thì hiện nick đó', async () => {
    server.request.mockRejectedValue(new ZaloActionUnknownError('khởi tạo kết nối Zalo'));
    const { result } = renderHook(useNicks);
    await act(() => result.current.connect());
    expect(result.current.connecting.failure).toBeInstanceOf(ZaloActionUnknownError);
    act(() => result.current.connecting.setOpen(false));
    await act(() => result.current.connect());
    expect(server.request).toHaveBeenCalledTimes(1); expect(result.current.connecting.open).toBe(true);

    server.accounts = [nick('a'), nick('b'), nick('moi', 'connecting')];
    await act(() => result.current.connecting.readAgain());
    expect(result.current.connecting.failure).toBeNull(); expect(result.current.connecting.account?.id).toBe('moi');
  });

  it('đọc lại mà máy chủ chưa có lượt nối nào thì cho xin mã lần nữa', async () => {
    server.request.mockRejectedValueOnce(new ZaloActionUnknownError('khởi tạo kết nối Zalo')).mockResolvedValueOnce(nick('a', 'connecting'));
    server.accounts = [nick('a', 'disconnected'), nick('b')];
    const { result } = renderHook(useNicks);
    await act(() => result.current.connect('a'));
    await act(() => result.current.connecting.readAgain());
    expect(String(result.current.connecting.failure)).toContain('chưa tới máy chủ');
    await act(async () => result.current.connecting.retry());
    expect(server.request).toHaveBeenLastCalledWith({ accountId: 'a' }); expect(server.request).toHaveBeenCalledTimes(2);
    expect(result.current.connecting.failure).toBeNull(); expect(result.current.connecting.account?.id).toBe('a');
  });
});

it('gỡ nick chỉ báo xong khi đọc lại thấy nick đã ngắt', async () => {
  const { result } = renderHook(useNicks);
  expect(await result.current.disconnect('b')).toBe(false);
  server.accounts = [nick('a'), nick('b', 'disconnected')];
  expect(await result.current.disconnect('b')).toBe(true);
  server.unreadable = true;
  expect(await result.current.disconnect('b')).toBe(false);
});
