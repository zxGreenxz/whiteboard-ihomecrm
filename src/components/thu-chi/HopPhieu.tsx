// Hộp Chi / Huỷ của MỘT phiếu thu chi, mở từ màn bất kỳ (lương, phí toà, quyết toán, hoàn tiền hoá đơn…).
//
// Không có logic riêng: đọc phiếu rồi giao cho đúng bộ thao tác của trang Thu chi (useVoucherActions và
// VoucherActionDialogs). Sửa hộp Chi hay hộp Huỷ thì sửa ở đó, mọi màn tự theo.
import { useEffect, useMemo, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import VoucherActionDialogs from '@/components/income-expenses/VoucherActionDialogs';
import { useIncomeExpenseDetail } from '@/hooks/income-expenses/detailRead';
import { useVoucherActions } from '@/hooks/income-expenses/useVoucherActions';
import { chuTrangThai, suyTrangThai } from '@/lib/thuChi/hopDong';

export type ViecPhieu = 'CHI' | 'HUY';

export interface HopPhieuProps {
  viec: ViecPhieu;
  voucherId: string;
  /** Công ty của phiếu nếu màn gọi đã biết: chỉ để đọc phiếu nhanh hơn. */
  organizationId?: string | null;
  /** Gọi sau mỗi lần đã ghi: màn gọi làm mới số riêng của nó. Danh sách tiền chung đã tự làm mới. */
  onChanged?: () => void;
  onClose: () => void;
}

export default function HopPhieu({ viec, voucherId, organizationId, onChanged, onClose }: HopPhieuProps) {
  const detail = useIncomeExpenseDetail(voucherId, true, organizationId);
  // Phiên bản phiếu gửi kèm lúc bấm phải là bản vừa đọc, không phải bản cũ còn trong bộ nhớ.
  const phieu = detail.isFetchedAfterMount && !detail.isError ? detail.data ?? null : null;
  const vouchers = useMemo(() => (phieu ? [phieu] : []), [phieu]);
  const actions = useVoucherActions({ vouchers, onChanged });
  const [daMo, setDaMo] = useState(false);

  // Người khác vừa làm xong đúng việc này: nói trạng thái thật, không mở hộp để rồi bấm vào mới biết.
  const trangThai = phieu ? suyTrangThai(phieu) : null;
  const daXong = trangThai !== null && (viec === 'CHI' ? !['CHUA_CHI', 'CHO_THU'].includes(trangThai) : trangThai === 'DA_HUY');

  useEffect(() => {
    if (daMo || !phieu || daXong) return;
    setDaMo(true);
    if (viec === 'CHI') actions.postApproved(phieu);
    else actions.cancel(phieu.id, phieu.type, phieu);
  }, [daMo, phieu, daXong, viec, actions]);

  // Hộp đã đóng (chi xong, huỷ xong, hoặc người dùng bấm Đóng) thì trả lại màn gọi.
  const conHop = actions.anyOpen;
  useEffect(() => { if (daMo && !conHop) onClose(); }, [daMo, conHop, onClose]);

  const cau = daXong && trangThai
    ? `Phiếu${phieu?.code ? ` ${phieu.code}` : ''} đang ở trạng thái «${chuTrangThai(trangThai)}», không cần ${viec === 'CHI' ? 'chi' : 'huỷ'} nữa.`
    : detail.isError ? 'Chưa tải được phiếu. Kiểm tra mạng rồi thử lại.'
      : detail.isFetchedAfterMount && !phieu ? 'Không tìm thấy phiếu, hoặc bạn không có quyền xem phiếu này.'
        : null;

  return (
    <>
      {!daMo && (
        <Dialog open onOpenChange={next => { if (!next) onClose(); }}>
          <DialogContent className="sm:max-w-[420px]">
            <DialogHeader>
              <DialogTitle>{viec === 'CHI' ? 'Chi phiếu' : 'Huỷ phiếu'}</DialogTitle>
              <DialogDescription role={cau ? 'alert' : 'status'}>
                {cau ?? <span className="inline-flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" />Đang mở phiếu…</span>}
              </DialogDescription>
            </DialogHeader>
            {detail.isError && <Button type="button" variant="outline" className="min-h-11" onClick={() => void detail.refetch()}>Thử lại</Button>}
          </DialogContent>
        </Dialog>
      )}
      <VoucherActionDialogs actions={actions} />
    </>
  );
}
