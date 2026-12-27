// Hộp hỏi lý do trước khi HUỶ hoặc HOÀN TÁC một phiếu: mọi loại phiếu, mọi nguồn (lương, hoa hồng, hoàn khách, chia lợi
// nhuận…) đều dùng hộp này. Làm được không, vì sao, những gì đổi theo đều do máy chủ trả lời (useThuChiNut), hiện nguyên câu.
import { useMemo, useRef, useState } from 'react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import type { IncomeExpenseWithRelations } from '@/hooks/income-expenses/types';
import { usePhienBanLucMo } from '@/hooks/thu-chi/usePhienBanLucMo';
import { useThuChiHoanTac } from '@/hooks/thu-chi/useThuChiHoanTac';
import { useThuChiHuy } from '@/hooks/thu-chi/useThuChiHuy';
import { useThuChiNut } from '@/hooks/thu-chi/useThuChiNut';
import { FinancialAlreadyRecordedError } from '@/lib/financialWorkflow';
import { focusFirstError } from '@/lib/formErrors';
import { ledgerAwareVoucherFailure } from '@/lib/profitLedger/voucherFailure';
import { duLyDo, LY_DO_TOI_THIEU } from '@/lib/thuChi/hopDong';

export interface VoucherReasonDialogProps {
  viec: 'HUY' | 'HOAN_TAC';
  /** Phiếu như màn gọi đang thấy. Chỉ có mã phiếu cũng được: phiên bản gửi kèm lấy theo câu trả lời của máy chủ (`usePhienBanLucMo`). */
  voucher: Pick<IncomeExpenseWithRelations, 'id'> & Partial<IncomeExpenseWithRelations>;
  onClose: () => void;
  /** Đã ghi xong (hoặc máy báo phiếu đã xong từ trước): nơi gọi đóng hộp và làm mới số riêng của nó. */
  onDone: () => void;
}

export function VoucherReasonDialog({ viec, voucher, onClose, onDone }: VoucherReasonDialogProps) {
  const huy = viec === 'HUY';
  const hoi = useThuChiNut(useMemo(() => [voucher.id], [voucher.id]));
  const nut = hoi.data?.[voucher.id];
  // Khi vừa Chi, bộ nút trong cache có thể vẫn cho Hoàn tác nhưng dòng phiếu
  // chưa có phiên bản mới. Chỉ chốt sau lần kiểm thành công đầu tiên.
  const { phienBan, nutLucMo, chotLai } = usePhienBanLucMo(voucher, hoi.isError ? {} : hoi);
  const luat = huy ? nut?.cancel : nut?.undo;
  const choPhepGui = !!nutLucMo && !hoi.isError && !!luat?.allowed;
  // Phiếu nằm trong phiên bàn giao đã nhận: bấm Huỷ mới là gửi yêu cầu, chờ bên kia đồng ý.
  const chiGuiYeuCau = huy && nut?.cancel.mode === 'BAN_GIAO';
  const laThu = voucher.type === 'INCOME';
  const lenhHuy = useThuChiHuy();
  const lenhHoanTac = useThuChiHoanTac();
  const dangGui = lenhHuy.isPending || lenhHoanTac.isPending;

  const hopRef = useRef<HTMLDivElement>(null);
  const [lyDo, setLyDo] = useState('');
  const [thieuLyDo, setThieuLyDo] = useState(false);
  const [loiGui, setLoiGui] = useState<string | null>(null);

  // Dòng danh sách chưa kịp tải lại sau lần Chi vừa rồi thì tên sổ trên đó có thể là của lần trước: không nêu tên.
  const dongCu = nut?.postingVersion != null && voucher.posting_version != null && nut.postingVersion !== voucher.posting_version;
  const soTien = voucher.account_name && !dongCu ? `sổ «${voucher.account_name}»` : 'sổ quỹ cũ';
  const cacCau = !huy
    ? [laThu ? `Tiền trừ khỏi ${soTien}, phiếu về Chờ thu.` : `Tiền trả lại ${soTien}, phiếu về Chưa chi.`, ...(nut?.undo.effects ?? [])]
    : nut?.cancel.effects.length ? nut.cancel.effects : ['Phiếu chuyển sang Đã huỷ và vẫn còn trong lịch sử.'];

  const bam = async () => {
    if (dangGui || !choPhepGui) return;
    if (!duLyDo(lyDo)) { setThieuLyDo(true); void focusFirstError({ lyDo: 'Thiếu lý do' }, { root: hopRef.current }); return; }
    setLoiGui(null);
    try {
      if (huy) await lenhHuy.mutateAsync({ voucherId: voucher.id, reason: lyDo, ...phienBan });
      else await lenhHoanTac.mutateAsync({ voucherId: voucher.id, reason: lyDo, expectedPostingVersion: phienBan.expectedPostingVersion, organizationId: voucher.organization_id });
      onDone();
    } catch (error) {
      // Máy đối chiếu thấy lần bấm trước đã ghi: hook đã báo, chỉ còn đóng hộp và làm mới.
      if (error instanceof FinancialAlreadyRecordedError) { onDone(); return; }
      chotLai();
      setLoiGui(ledgerAwareVoucherFailure(error, huy ? 'huỷ phiếu' : 'hoàn tác phiếu', 'cancel'));
    }
  };

  const tenPhieu = [voucher.code, voucher.name].filter(Boolean).join(' · ');
  return (
    // Đang gửi thì không cho đóng: chưa biết đã ghi hay chưa.
    <AlertDialog open onOpenChange={next => { if (!next && !dangGui) onClose(); }}>
      <AlertDialogContent ref={hopRef} className="max-h-[90dvh] overflow-y-auto">
        <AlertDialogHeader className="text-left">
          <AlertDialogTitle>{huy ? 'Huỷ phiếu' : laThu ? 'Hoàn tác lần thu' : 'Hoàn tác lần chi'}</AlertDialogTitle>
          <AlertDialogDescription className="[overflow-wrap:anywhere]">{tenPhieu || 'Xem kỹ trước khi bấm.'}</AlertDialogDescription>
        </AlertDialogHeader>

        {(hoi.isPending || (!nutLucMo && hoi.isFetching)) && <p role="status" className="text-sm text-muted-foreground">Đang kiểm tra phiếu…</p>}
        {hoi.isError && (
          <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
            <span>Chưa kiểm được phiếu.</span>
            <Button type="button" variant="outline" size="sm" className="min-h-11 text-foreground sm:min-h-9" onClick={() => void hoi.refetch()}>Thử lại</Button>
          </div>
        )}
        {hoi.data && !luat && <p role="alert" className="text-sm text-destructive">Bạn không có quyền xem phiếu này.</p>}
        {luat && !luat.allowed && (
          <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{luat.reason ?? (huy ? 'Phiếu này không huỷ được.' : 'Phiếu này không hoàn tác được.')}</p>
        )}

        {luat?.allowed && (
          <>
            <div className="space-y-1 text-sm">
              {huy && <p className="font-medium">Huỷ phiếu này thì:</p>}
              <ul className="list-disc space-y-1 pl-5">{cacCau.map(cau => <li key={cau}>{cau}</li>)}</ul>
              {chiGuiYeuCau && <p className="text-amber-700">Phiếu nằm trong phiên bàn giao đã nhận. Bấm nút dưới là gửi yêu cầu, bên kia đồng ý thì phiếu mới huỷ.</p>}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="voucher-reason">Lý do <span className="text-destructive">*</span></Label>
              <Textarea
                id="voucher-reason"
                name="lyDo"
                rows={2}
                maxLength={1000}
                className="text-base sm:text-sm"
                value={lyDo}
                disabled={dangGui}
                aria-invalid={thieuLyDo}
                onChange={event => { setLyDo(event.target.value); setThieuLyDo(false); }}
                placeholder={huy ? 'Ví dụ: ghi nhầm số tiền, khách đổi ý…' : 'Ví dụ: chọn nhầm sổ quỹ…'}
              />
              <p role={thieuLyDo ? 'alert' : undefined} className={thieuLyDo ? 'text-sm text-destructive' : 'text-xs text-muted-foreground'}>
                {thieuLyDo ? `Nhập lý do có ít nhất ${LY_DO_TOI_THIEU} ký tự.` : 'Lý do được lưu trong lịch sử phiếu.'}
              </p>
            </div>
          </>
        )}
        {loiGui && <p role="alert" className="text-sm text-destructive">{loiGui}</p>}

        <AlertDialogFooter>
          <AlertDialogCancel className="min-h-11 sm:min-h-10" disabled={dangGui}>Đóng</AlertDialogCancel>
          <AlertDialogAction
            className={huy ? 'min-h-11 bg-red-600 hover:bg-red-700 sm:min-h-10' : 'min-h-11 bg-violet-600 hover:bg-violet-700 sm:min-h-10'}
            disabled={dangGui || !choPhepGui}
            onClick={event => { event.preventDefault(); void bam(); }}
          >
            {dangGui ? 'Đang ghi…' : !huy ? 'Hoàn tác' : chiGuiYeuCau ? 'Gửi yêu cầu huỷ' : 'Huỷ phiếu'}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
