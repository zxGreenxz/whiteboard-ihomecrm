import { useRef } from 'react';
import { useMutation } from '@tanstack/react-query';
import { toast } from 'sonner';
import { payloadFingerprint } from '@/lib/financialPending';
import { FinancialWorkflowError } from '@/lib/financialWorkflow';
import { persistentFinancialWorkflow } from '@/lib/persistentFinancialWorkflow';
import { ledgerAwareWorkflowError } from '@/lib/profitLedger/voucherFailure';
import { goiHuy } from '@/lib/thuChi/cuaMayChu';
import { duLyDo, gopCau, LY_DO_TOI_THIEU, type ThuChiHuyInput, type ThuChiHuyResult } from '@/lib/thuChi/hopDong';
import { batBuocMaPhieu, dauNoiDung, doiChieuPhieu, type TuyChonThuChi } from './doiChieu';
import { useInvalidateMoney } from './lamMoi';

const VIEC = 'huỷ phiếu';

/** Câu báo sau khi huỷ. Câu tác động của máy chủ (bảng lương, hoá đơn, phiếu huỷ theo) hiện nguyên văn ở dòng dưới. */
function baoDaHuy(ketQua: ThuChiHuyResult): void {
  const tacDong = gopCau(ketQua.effects);
  if (ketQua.pending) { toast.info('Đã gửi yêu cầu huỷ, chờ bên kia đồng ý.', { description: tacDong || undefined }); return; }
  if (!ketQua.changed) { toast.info('Phiếu đã được huỷ trước đó. Không có thay đổi mới.'); return; }
  const huyTheo = ketQua.alsoCancelled.map(phieu => phieu.code ?? phieu.voucherId);
  toast.success('Đã huỷ phiếu.', { description: tacDong || (huyTheo.length ? `Huỷ theo: ${huyTheo.join(', ')}` : undefined) });
}

/** Thân duy nhất của cửa Huỷ; ba hook tên cũ (statusMutations, flexMutations, incomeVoucherCancel) dùng chung. */
export function useCuaHuy<V>(doc: (vars: V) => ThuChiHuyInput, options: Pick<TuyChonThuChi, 'deferFeedback'> = {}) {
  const lamMoi = useInvalidateMoney();
  // Khoá theo phiếu, không theo công ty đang chọn: huỷ được mở từ cả màn xem nhiều công ty. Dấu khoá chung bản trước của
  // đúng phiếu này vẫn chặn và mở hộp cảnh báo (`legacy`).
  const workflow = useRef(persistentFinancialWorkflow('thu-chi-huy', { scope: 'actor', legacy: 'voucher-lifecycle' }));
  return useMutation({
    mutationFn: async (vars: V): Promise<ThuChiHuyResult> => {
      const { voucherId, reason, expectedApprovalVersion, expectedPostingVersion } = doc(vars);
      batBuocMaPhieu(voucherId);
      if (!duLyDo(reason)) throw new FinancialWorkflowError(`Nhập lý do huỷ có ít nhất ${LY_DO_TOI_THIEU} ký tự.`, 'failure', []);
      const noiDung: ThuChiHuyInput = { voucherId, reason: reason.trim(), expectedApprovalVersion, expectedPostingVersion };
      const payload = payloadFingerprint(noiDung);
      return workflow.current.run(voucherId, VIEC, async progress => {
        const ketQua = await goiHuy(noiDung, progress.requestKey);
        progress.completed.push({ id: voucherId, label: ketQua.pending ? 'Đã gửi yêu cầu huỷ phiếu' : 'Đã huỷ phiếu' });
        return ketQua;
      }, doiChieuPhieu<ThuChiHuyResult>({
        voucherId, payload, viec: VIEC,
        daXong: row => row.approval_status === 'CANCELLED',
        conLamDuoc: () => true,
        khiDaXong: () => ({ result: { voucherId, changed: false, pending: false, mode: null, effects: [], alsoCancelled: [] } }),
      }), undefined, dauNoiDung(payload));
    },
    onSuccess: ketQua => {
      if (options.deferFeedback) return;
      lamMoi();
      baoDaHuy(ketQua);
    },
    onError: (error: unknown) => {
      if (options.deferFeedback) return;
      lamMoi();
      toast.error(ledgerAwareWorkflowError(error, VIEC, 'cancel'));
    },
  });
}

/** Huỷ một phiếu, mọi loại (thu, chi), mọi nguồn (lương, hoa hồng, hoàn khách, bỏ cọc…). */
export const useThuChiHuy = (options?: Pick<TuyChonThuChi, 'deferFeedback'>) => useCuaHuy<ThuChiHuyInput>(vars => vars, options);
