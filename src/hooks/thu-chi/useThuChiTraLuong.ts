import { useRef } from 'react';
import { useMutation } from '@tanstack/react-query';
import { toast } from 'sonner';
import { formatPendingTime, payloadFingerprint } from '@/lib/financialPending';
import { FinancialAlreadyRecordedError, FinancialWorkflowError, type FinancialWorkflowProgress } from '@/lib/financialWorkflow';
import { persistentFinancialWorkflow } from '@/lib/persistentFinancialWorkflow';
import { quoteSalaryProfitPayout, salaryQuoteKey } from '@/lib/profitLedger/salaryProfitApi';
import { ledgerAwareWorkflowError } from '@/lib/profitLedger/voucherFailure';
import { salaryProfitFailure, salaryQuoteProblem, salaryVoucherTotal, type SalaryProfitQuoteSelection } from '@/lib/salaryProfit';
import { goiTraLuong, laTrungMaKhacNoiDung } from '@/lib/thuChi/cuaMayChu';
import type { ThuChiTraLuongInput, ThuChiTraLuongResult } from '@/lib/thuChi/hopDong';
import { formatVND } from '@/lib/utils';
import { GUI_LAI, type TuyChonThuChi } from './doiChieu';
import { useInvalidateMoney } from './lamMoi';

const VIEC = 'trả lương';

export interface ThuChiTraLuongVars extends ThuChiTraLuongInput {
  /** Tên nhân viên, chỉ để viết câu báo. */
  staffName: string;
  /**
   * Phần lợi nhuận của cổ đông nằm trong phiếu lương (dựng bằng salaryProfitQuoteFor). Có thì hook ghi trước phần đó ngay
   * trước khi trả, cùng mã yêu cầu. null hoặc thiếu: nhân viên thường.
   */
  profitQuote?: SalaryProfitQuoteSelection | null;
  /** Nợ còn của hoá đơn tiền phòng lúc tải bảng lương; máy chủ kẹp tiền phòng theo số này. Chỉ dùng cho `profitQuote`. */
  rentRemaining?: number | null;
}

/**
 * Ghi trước phần lợi nhuận trong phiếu lương, ngay trước khi trả. Khoá trả lương = mã yêu cầu của lần bấm (máy chủ nối
 * phiếu lương với phần lợi nhuận theo đúng khoá này); khoá báo giá mới mỗi lần. Hỏng thì dừng, chưa trả đồng nào.
 */
async function ghiTruocLoiNhuan(vars: ThuChiTraLuongVars, chon: SalaryProfitQuoteSelection, progress: FinancialWorkflowProgress): Promise<void> {
  const quote = await quoteSalaryProfitPayout({
    staffId: vars.staffId,
    periodMonth: vars.periodMonth,
    investmentSelected: chon.investmentSelected,
    offsetSelected: chon.offsetSelected,
    expectedVoucherAmount: salaryVoucherTotal(vars.takeHome, vars.rentInvoiceId ? { amount: vars.rentAmount ?? 0, remaining: vars.rentRemaining } : null),
    payoutKey: progress.requestKey,
    idempotencyKey: salaryQuoteKey(progress.requestKey),
  }).catch((error: unknown) => { throw salaryProfitFailure(error, 'salary_quote', vars.staffName); });
  const problem = salaryQuoteProblem(quote, vars.staffName);
  if (problem) throw problem;
}

/** Trả lương một lần bấm: lập phiếu lương và chi ngay, tiền phòng trừ vào lương gạch nợ hoá đơn trong cùng giao dịch. */
export function useThuChiTraLuong(options: Pick<TuyChonThuChi, 'deferFeedback'> = {}) {
  const lamMoi = useInvalidateMoney();
  // Một nhân viên có thể có nhiều phiếu lương trong kỳ nên máy chủ không chặn phiếu thứ hai: lần chưa rõ kết quả phải giữ dấu
  // và gửi lại đúng mã cũ. `legacy`: dấu còn lại của hook lập phiếu lương bản trước, cùng khoá.
  const workflow = useRef(persistentFinancialWorkflow('thu-chi-tra-luong', { scope: 'actor', legacy: 'salary-payout' }));
  return useMutation({
    mutationFn: async (vars: ThuChiTraLuongVars): Promise<ThuChiTraLuongResult> => {
      const { staffId, periodMonth, takeHome, expectedPaid, cashbookId, paidOn, note, evidenceIds, attachmentUrls, rentInvoiceId, rentAmount, staffName } = vars;
      const noiDung: ThuChiTraLuongInput = { staffId, periodMonth, takeHome, expectedPaid, cashbookId, paidOn, note, evidenceIds, attachmentUrls, rentInvoiceId, rentAmount };
      // Không tính ảnh chứng từ: bấm lại sau khi mất mạng thường phải tải ảnh lên lần nữa nên mã ảnh đổi, việc trả vẫn là một.
      // «Đã trả» cũng không: lần trước trả xong mà rớt mạng thì bảng lương tải lại đã cộng số đó.
      const payload = payloadFingerprint({ ...noiDung, evidenceIds: undefined, attachmentUrls: undefined, expectedPaid: undefined });
      let guiLai = false;
      return workflow.current.run(`${staffId}-${periodMonth}`, VIEC, async progress => {
        if (vars.profitQuote) {
          try { await ghiTruocLoiNhuan(vars, vars.profitQuote, progress); }
          catch (error) {
            // Lần gửi lại: bước ghi trước hỏng chưa nói được gì về lần gửi trước, có thể đã trả. Giữ dấu và đúng mã yêu cầu.
            if (guiLai) throw new FinancialWorkflowError('Chưa gửi lại được phần lợi nhuận trong phiếu lương; lần bấm trước có thể đã trả lương. Bấm lại để đối chiếu, hệ thống gửi lại đúng yêu cầu cũ nên không trả lần thứ hai.', 'unknown', [], error);
            throw error;
          }
        }
        let ketQua: ThuChiTraLuongResult;
        try { ketQua = await goiTraLuong(noiDung, progress.requestKey); }
        catch (error) {
          // Gửi lại mà máy chủ nói mã đã dùng với nội dung khác: lần trước đã trả xong (dòng giữ mã nằm trong cùng giao dịch).
          const goc = error instanceof FinancialWorkflowError ? error.cause : error;
          if (guiLai && laTrungMaKhacNoiDung(goc)) throw new FinancialAlreadyRecordedError(`Lương của ${staffName} trong kỳ này đã được trả ở lần bấm trước. Không trả lại; mở danh sách phiếu lương để xem.`);
          throw error;
        }
        progress.completed.push({ id: ketQua.voucherId, label: 'Đã trả lương' });
        return ketQua;
      }, async () => { guiLai = true; return GUI_LAI; }, undefined, {
        meta: { payload },
        // Bấm lại mà đổi số tiền, sổ quỹ, ngày chi hay ghi chú trong lúc lần trước chưa rõ: không đoán hộ, giữ dấu và nói cách gỡ.
        priorMismatch: pending => pending.meta?.payload === payload ? null
          : `Lần trả lương trước cho nhân viên này (gửi lúc ${formatPendingTime(pending.startedAt)}) chưa rõ kết quả. Chọn lại đúng như lần trước (số tiền, sổ quỹ, ngày chi, ghi chú) rồi bấm lại để đối chiếu; cần đổi thì xem danh sách phiếu lương trước.`,
      });
    },
    onSuccess: (ketQua, vars) => {
      if (options.deferFeedback) return;
      lamMoi();
      toast.success(`Đã trả lương cho ${vars.staffName}.`, { description: ketQua.rentOffset ? `Đã trừ ${formatVND(ketQua.rentOffset)} tiền phòng vào lương.` : undefined });
    },
    onError: (error: unknown) => {
      if (options.deferFeedback) return;
      lamMoi();
      toast.error(ledgerAwareWorkflowError(error, VIEC, 'salary_quote'));
    },
  });
}
