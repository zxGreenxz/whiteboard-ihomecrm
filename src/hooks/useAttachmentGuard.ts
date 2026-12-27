import { useCallback, useState } from 'react';

/** Một phiếu có thể có nhiều vùng đính kèm, kể cả các dòng cọc thêm/bớt lúc nhập. */
export function useAttachmentGuard() {
  const [count, setCount] = useState(0);
  const trackAttachment = useCallback((pending: boolean) => {
    setCount(current => current + (pending ? 1 : -1));
  }, []);
  return { attachmentsBlocked: count > 0, trackAttachment };
}
