import { useCallback, useMemo, useRef, useState } from 'react';
import { selectedZaloAccounts } from '@/components/chat-zalo/conversationState';
import type { ZaloAccount } from '@/components/chat-zalo/types';
import { useDisconnectAccount, useRequestConnect, useZaloAccounts, useZaloWorkerStatus } from '@/hooks/useZaloChat';
import { isZaloActionUnconfirmed, ZaloActionFailureError } from '@/lib/zaloActionFeedback';

const NONE: ZaloAccount[] = [];
/** Lượt nối đang hiện trong hộp quét mã. `id` trống khi thêm nick mới mà máy chủ chưa trả mã. */
interface Connecting { open: boolean; id: string | null; failure: unknown }

/** Các nick Zalo của công ty: đang xem nick nào, và việc nối, gỡ từng nick. */
export function useNicks() {
  const query = useZaloAccounts();
  const accounts = query.data ?? NONE;
  // Không đọc được nhịp tim thì để trống, đừng kết luận chương trình giữ phiên Zalo đã dừng.
  const { data: worker } = useZaloWorkerStatus();

  const [picked, setPicked] = useState<string[] | null>(null);
  const selected = useMemo(() => selectedZaloAccounts(accounts, picked), [accounts, picked]);
  const selectedIds = useMemo(() => selected.map(account => account.id), [selected]);

  const { mutateAsync: request, isPending: requesting } = useRequestConnect();
  const { mutateAsync: remove } = useDisconnectAccount();
  const [connecting, setConnecting] = useState<Connecting>({ open: false, id: null, failure: null });
  const known = useRef<ReadonlySet<string>>(new Set());
  const setOpen = useCallback((open: boolean) => setConnecting(now => ({ ...now, open })), []);

  /** Nối lại nick đã có, hoặc thêm nick mới khi bỏ trống mã. */
  const connect = async (id?: string) => {
    // Lượt trước chưa rõ kết quả thì chỉ mở lại hộp để đọc lại, không xin mã lần nữa.
    if (requesting || isZaloActionUnconfirmed(connecting.failure)) { setOpen(true); return; }
    known.current = new Set(accounts.map(account => account.id));
    setConnecting({ open: true, id: id ?? null, failure: null });
    try {
      const account = await request(id ? { accountId: id } : {});
      setConnecting(now => ({ ...now, id: account.id }));
    } catch (failure) {
      setConnecting(now => ({ ...now, failure }));
    }
  };
  /** Đọc lại sau một lượt nối chưa rõ kết quả: nick đã vào hàng chờ quét thì hiện mã, chưa thì cho xin lại. */
  const readAgain = async () => {
    const { data, isError } = await query.refetch();
    if (isError || !data) return;
    const started = (account: ZaloAccount) => account.status !== 'disconnected' && (connecting.id ? account.id === connecting.id : !known.current.has(account.id));
    const id = data.find(started)?.id;
    setConnecting(now => ({ ...now, id: id ?? now.id, failure: id ? null : new ZaloActionFailureError('Lượt nối vừa rồi chưa tới máy chủ. Bấm Thử lại để lấy mã.') }));
  };
  /** Trả false khi chưa đọc lại được là nick đã ngắt. */
  const disconnect = async (id: string) => {
    await remove(id);
    const { data, isError } = await query.refetch();
    return !isError && data?.some(account => account.id === id && account.status === 'disconnected') === true;
  };

  return {
    query, accounts, selected, selectedIds, disconnect, connect, worker, workerOffline: worker ? !worker.online : false,
    toggle: (id: string) => setPicked(now => {
      const shown = now ?? accounts.map(account => account.id);
      return shown.includes(id) ? shown.filter(other => other !== id) : [...shown, id];
    }),
    only: (id: string) => setPicked([id]),
    all: () => setPicked(null),
    connecting: {
      open: connecting.open, setOpen, failure: connecting.failure, pending: requesting, readAgain,
      account: accounts.find(account => account.id === connecting.id) ?? null,
      retry: () => void connect(connecting.id ?? undefined),
    },
  };
}
