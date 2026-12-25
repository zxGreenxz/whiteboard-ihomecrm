import { useRef } from 'react';
import { useMutation } from '@tanstack/react-query';
import { toast } from 'sonner';
import { formatPendingTime, payloadFingerprint } from '@/lib/financialPending';
import { FinancialAlreadyRecordedError, FinancialWorkflowError } from '@/lib/financialWorkflow';
import { persistentFinancialWorkflow } from '@/lib/persistentFinancialWorkflow';
import { ledgerAwareWorkflowError } from '@/lib/profitLedger/voucherFailure';
import { goiChuyenSo, type ThuChiChuyenSoInput, type ThuChiChuyenSoResult } from '@/lib/thuChi/chuyenSo';
import { laTrungMaKhacNoiDung } from '@/lib/thuChi/cuaMayChu';
import { formatVND } from '@/lib/utils';
import { GUI_LAI } from './doiChieu';
import { useInvalidateMoney } from './lamMoi';

const VIEC = 'chuyển tiền';

export interface ThuChiChuyenSoVars extends ThuChiChuyenSoInput {
  /** Tên hai sổ, chỉ để viết câu báo. */
  fromName: string;
  toName: string;
}

/** Chuyển tiền giữa hai sổ quỹ bằng một lần bấm. */
export function useThuChiChuyenSo() {
  const lamMoi = useInvalidateMoney();
  // Hai lần chuyển giống nhau trong ngày là chuyện thường nên máy chủ không chặn lần thứ hai: lần chưa rõ kết quả phải giữ dấu
  // theo sổ đi và gửi lại đúng mã cũ.
  const workflow = useRef(persistentFinancialWorkflow('thu-chi-chuyen-so', { scope: 'actor' }));
  return useMutation({
    meta: { handlesFeedback: true },
    mutationFn: async ({ fromCashbookId, toCashbookId, amount, movedOn, note, fromName, toName }: ThuChiChuyenSoVars): Promise<ThuChiChuyenSoResult> => {
      const noiDung: ThuChiChuyenSoInput = { fromCashbookId, toCashbookId, amount, movedOn, note: note?.trim() || null };
      const payload = payloadFingerprint({ ...noiDung });
      let guiLai = false;
      return workflow.current.run(fromCashbookId, VIEC, async progress => {
        let ketQua: ThuChiChuyenSoResult;
        try { ketQua = await goiChuyenSo(noiDung, progress.requestKey); }
        catch (error) {
          // Gửi lại mà máy chủ nói mã đã dùng với nội dung khác: lần trước đã ghi xong.
          const goc = error instanceof FinancialWorkflowError ? error.cause : error;
          if (guiLai && laTrungMaKhacNoiDung(goc)) throw new FinancialAlreadyRecordedError(`Lần chuyển trước từ sổ ${fromName} đã ghi xong. Không chuyển lại; xem ở trang Thu chi.`);
          throw error;
        }
        progress.completed.push({ id: ketQua.transferId, label: 'Đã chuyển tiền' });
        return ketQua;
      }, async () => { guiLai = true; return GUI_LAI; }, undefined, {
        meta: { payload, lan: `${formatVND(amount)} sang sổ ${toName}, ngày ${movedOn.split('-').reverse().join('/')}` },
        // Đổi nội dung trong lúc lần trước chưa rõ: không đoán hộ, nói lại lần trước để người bấm nhập đúng như vậy.
        priorMismatch: pending => pending.meta?.payload === payload ? null
          : `Lần chuyển trước từ sổ ${fromName} (${pending.meta?.lan ?? 'chưa rõ nội dung'}, gửi lúc ${formatPendingTime(pending.startedAt)}) chưa rõ kết quả. Xem ở trang Thu chi; chưa thấy thì nhập lại đúng như lần đó rồi bấm Chuyển.`,
      });
    },
    onSuccess: (_ketQua, { amount, fromName, toName }) => {
      lamMoi();
      toast.success(`Đã chuyển ${formatVND(amount)} từ ${fromName} sang ${toName}.`);
    },
    onError: (error: unknown) => {
      lamMoi();
      toast.error(ledgerAwareWorkflowError(error, VIEC));
    },
  });
}
