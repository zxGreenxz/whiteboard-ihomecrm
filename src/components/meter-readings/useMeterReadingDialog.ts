import { useCallback, useState } from 'react';
import { useOpenedOnce } from '@/lib/openedWith';
import { meterReadingStart } from './meterReadingFormUtils';

/**
 * Hộp «Thêm chỉ số» của trang Ghi chỉ số. Bảng chính mở trang này từ một toà còn công tơ chưa ghi thì hộp bật sẵn, đã chọn
 * toà, tháng và loại công tơ; đóng hộp thì không chọn sẵn nữa (bản nhập dở do chính form giữ).
 */
export function useMeterReadingDialog(filters: Parameters<typeof meterReadingStart>[1]) {
  const type = useOpenedOnce('flt:meter-readings:new');
  const [start, setStart] = useState(() => meterReadingStart(type, filters));
  const [isFormOpen, setOpen] = useState(!!start);
  const setIsFormOpen = useCallback((open: boolean) => {
    setOpen(open);
    if (!open) setStart(undefined);
  }, []);
  return { start, isFormOpen, setIsFormOpen };
}
