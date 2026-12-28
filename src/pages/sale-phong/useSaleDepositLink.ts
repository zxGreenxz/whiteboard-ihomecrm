import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';

// Mỗi lần bấm chuông có một location.key riêng, kể cả khi đang ở hộp thư.
// Chờ quyền chủ và thao tác đang lưu. Không mở lại sau khi người dùng đã rời tab.
export function useSaleDepositLink(canRead: boolean, busy: boolean, open: () => void) {
  const { key, search } = useLocation();
  const handled = useRef<string | null>(null);
  const inbox = new URLSearchParams(search).get('tab') === 'deposits';
  useEffect(() => {
    if (!inbox) {
      handled.current = null;
      return;
    }
    if (!canRead || busy || handled.current === key) return;
    handled.current = key;
    open();
  }, [key, inbox, canRead, busy, open]);
  return inbox ? key : undefined;
}
