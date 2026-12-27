import { useMemo } from 'react';
import { useNotifications, type Notification } from '@/hooks/useNotifications';
import type { TileId } from './types';

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

/** Thông báo thuộc về ô nào. Loại không thuộc chỉ số nào trên bảng vẫn nằm ở chuông như cũ. */
export function tileOfNotification(notification: Pick<Notification, 'type' | 'metadata'>): TileId | null {
  const event = text(notification.metadata?.event);
  if (event === 'LIFECYCLE' || event === 'EXIT_HOLD') return 'phong-trong';
  if (event === 'DEPOSIT') return 'cho-coc';
  if (event === 'CONTRACT_EXPIRY') return 'het-han';
  if (event === 'BILLING' || event === 'E5') return 'chua-thu';
  if (event === 'E1' || event.startsWith('E2') || event === 'E3') return 'phieu-duyet';
  const type: string = notification.type;
  if (type === 'CONTRACT_EXPIRING') return 'het-han';
  if (type === 'DEPOSIT_SHORTFALL') return 'cho-coc';
  if (type === 'OVERDUE_INVOICE' || type === 'PAYMENT_REMINDER') return 'chua-thu';
  return null;
}

export interface TileNotices {
  list: Notification[];
  unread: number;
}
const NONE: TileNotices = { list: [], unread: 0 };

/** Gom thông báo của người đang xem về từng ô. Đọc lỗi thì ô vẫn chạy, chỉ thiếu phần thông báo. */
export function useTileNotifications(): { of: (id: TileId) => TileNotices; failed: boolean } {
  const { data, isError } = useNotifications();
  const byTile = useMemo(() => {
    const map = new Map<TileId, TileNotices>();
    for (const notification of data ?? []) {
      const id = tileOfNotification(notification);
      if (!id) continue;
      const entry = map.get(id) ?? { list: [], unread: 0 };
      entry.list.push(notification);
      if (notification.status !== 'READ') entry.unread += 1;
      map.set(id, entry);
    }
    return map;
  }, [data]);
  return { of: (id) => byTile.get(id) ?? NONE, failed: isError };
}
