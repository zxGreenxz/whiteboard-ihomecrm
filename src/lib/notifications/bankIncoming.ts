import { onlineManager, type Query, type QueryClient } from '@tanstack/react-query';
import { khiDuocXem } from '@/lib/realtime/tabNghi';
import type { NotificationChangePayload } from './realtimeSignal';

/** Chỉ nhận tín hiệu. Mọi số tiền và quyền xem đều do RPC của trang đối soát kiểm lại. */
export function incomingOrg(payload: NotificationChangePayload, uid: string): string | null {
  const row = payload.new;
  if (!row || row.user_id !== uid || typeof row.organization_id !== 'string' ||
    row.status !== 'PENDING' || row.channel !== 'IN_APP' || row.type !== 'CUSTOM' ||
    typeof row.metadata !== 'object' || !row.metadata || !('event' in row.metadata) ||
    row.metadata.event !== 'BANK_INCOMING') return null;
  // Khi nhiều tin đến liền nhau, máy chủ dời giờ của một chuông chưa đọc.
  if (payload.eventType === 'INSERT' || (payload.eventType === 'UPDATE' &&
    typeof row.created_at === 'string' && payload.old?.created_at !== row.created_at)) return row.organization_id;
  return null;
}

// Cùng nhịp với bank_rec_incoming_notice_v1. Đọc cuối nhịp để thấy cả những
// khoản đến sau chuông đầu, kể cả khi máy chủ không ghi thêm một UPDATE.
export const BANK_NOTICE_MS = 15_000;

/** Chỉ làm mới danh sách đang mở. Không đụng vào hộp thoại xác nhận. */
export function createBankPageRefresh(client: QueryClient, uid: string) {
  const pending = new Map<Query, () => void>();
  function schedule(page: Query, delay: number) {
    if (pending.has(page)) return;
    const timer = setTimeout(() => {
      const cancel = khiDuocXem(() => {
        pending.delete(page);
        // Có thể đã chuyển trang, đổi quyền, đổi người, tắt đối soát hoặc vừa tải tay.
        if (!page.isActive() || client.getQueryCache().get(page.queryHash) !== page ||
          page.state.status === 'error' || !onlineManager.isOnline()) return;
        const remaining = BANK_NOTICE_MS - (Date.now() - page.state.dataUpdatedAt);
        if (remaining > 0) {
          schedule(page, Math.min(remaining, BANK_NOTICE_MS));
          return;
        }
        if (page.state.fetchStatus === 'idle') {
          void client.invalidateQueries({ type: 'active', queryKey: page.queryKey, exact: true }, { cancelRefetch: false });
        }
      });
      if (cancel) pending.set(page, cancel);
    }, delay);
    pending.set(page, () => clearTimeout(timer));
  }
  return {
    refresh(orgs?: ReadonlySet<string>) {
      for (const page of client.getQueryCache().findAll({ type: 'active', queryKey: ['bank-reconcile-ledger'] })) {
        const [, org, actor, , tab] = page.queryKey;
        if (actor === uid && typeof org === 'string' && (!orgs || orgs.has(org)) &&
          (tab === 'incoming' || tab === 'vouchers')) schedule(page, orgs ? BANK_NOTICE_MS : 0);
      }
    },
    stop() {
      for (const cancel of pending.values()) cancel();
      pending.clear();
    },
  };
}
