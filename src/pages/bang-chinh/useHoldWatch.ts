import { useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useRoomSaleLocks } from '@/hooks/useRoomSaleLocks';
import { HELD_ROOMS } from './tileReadings';

/** Hai danh sách ngắn, mỗi lần đọc chỉ vài trăm mili giây. */
const HOLD_POLL_MS = 10_000;

/**
 * Giữ chỗ chưa có tiền và khoá phòng tạm không phát tín hiệu tức thời, nên bảng tự hỏi lại hai danh sách đó
 * khi đang hiện. Kho phòng nặng hơn nhiều: chỉ tải lại khi danh sách khoá thật sự khác lần trước.
 */
export function useHoldWatch(organizationId: string | null, enabled: boolean): void {
  const client = useQueryClient();
  const watching = enabled && !!organizationId;
  const { data } = useRoomSaleLocks(watching, { inlineErrors: true });
  const signature = data ? data.locks.map((lock) => lock.id).sort().join() : null;
  const known = useRef<{ organizationId: string | null; signature: string } | null>(null);

  useEffect(() => {
    if (signature === null) return;
    const before = known.current;
    known.current = { organizationId, signature };
    if (before?.organizationId !== organizationId || before.signature === signature) return;
    void client.invalidateQueries({ queryKey: ['sale-room-inventory', organizationId] });
  }, [client, organizationId, signature]);

  useEffect(() => {
    if (!watching) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      for (const queryKey of [['room-sale-locks', organizationId], ['room-reservations', organizationId, HELD_ROOMS]]) {
        // Đang lỗi (máy chủ hỏng, không có quyền) thì thôi hỏi dồn: để nhịp 60 giây của chính hai danh sách thử lại.
        // Mạng chậm hơn nhịp hỏi thì chờ lần đang chạy, không huỷ để hỏi lại từ đầu.
        void client.refetchQueries(
          { queryKey, type: 'active', predicate: (query) => query.state.status !== 'error' }, { cancelRefetch: false },
        );
      }
    }, HOLD_POLL_MS);
    return () => window.clearInterval(timer);
  }, [client, organizationId, watching]);
}
