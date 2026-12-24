import { useRef } from 'react';
import { useMutation } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useOrganization } from '@/contexts/OrganizationContext';
import { payloadFingerprint } from '@/lib/financialPending';
import { FinancialWorkflowError } from '@/lib/financialWorkflow';
import { persistentFinancialWorkflow } from '@/lib/persistentFinancialWorkflow';
import { ledgerAwareWorkflowError } from '@/lib/profitLedger/voucherFailure';
import { goiHoanTac } from '@/lib/thuChi/cuaMayChu';
import { duLyDo, LY_DO_TOI_THIEU, type ThuChiHoanTacInput, type ThuChiHoanTacResult } from '@/lib/thuChi/hopDong';
import { batBuocMaPhieu, congTyCuaLanBam, dauNoiDung, doiChieuPhieu, type TuyChonThuChi } from './doiChieu';
import { useInvalidateMoney } from './lamMoi';

const VIEC = 'hoàn tác phiếu';

export interface ThuChiHoanTacVars extends ThuChiHoanTacInput {
  /** Công ty của phiếu. Không đưa thì dùng công ty đang chọn; lệch công ty đang chọn thì từ chối trước khi gửi. */
  organizationId?: string | null;
}

/** Thân duy nhất của cửa Hoàn tác; hook tên cũ `useReversePostingV2` dùng chung, chỉ khác hình dạng đầu vào. */
export function useCuaHoanTac<V>(doc: (vars: V) => ThuChiHoanTacVars, options: TuyChonThuChi = {}) {
  const lamMoi = useInvalidateMoney();
  const { selectedOrganizationId } = useOrganization();
  const workflow = useRef(persistentFinancialWorkflow('thu-chi-hoan-tac', options));
  return useMutation({
    mutationFn: async (vars: V): Promise<ThuChiHoanTacResult> => {
      const { organizationId, voucherId, reason, expectedPostingVersion } = doc(vars);
      batBuocMaPhieu(voucherId);
      if (!duLyDo(reason)) throw new FinancialWorkflowError(`Nhập lý do hoàn tác có ít nhất ${LY_DO_TOI_THIEU} ký tự.`, 'failure', []);
      const congTy = congTyCuaLanBam(organizationId, selectedOrganizationId, options);
      const noiDung: ThuChiHoanTacInput = { voucherId, reason: reason.trim(), expectedPostingVersion };
      const payload = payloadFingerprint(noiDung);
      return workflow.current.run(voucherId, VIEC, async progress => {
        const ketQua = await goiHoanTac(noiDung, progress.requestKey);
        progress.completed.push({ id: voucherId, label: `Đã ${VIEC}` });
        return ketQua;
      }, doiChieuPhieu<ThuChiHoanTacResult>({
        voucherId, payload, viec: VIEC,
        daXong: row => row.posting_status !== 'POSTED',
        conLamDuoc: () => true,
      }), congTy, dauNoiDung(payload));
    },
    onSuccess: () => {
      if (options.deferFeedback) return;
      lamMoi();
      toast.success('Đã hoàn tác. Sổ quỹ đã cập nhật, phiếu chưa bị huỷ.');
    },
    onError: (error: unknown) => {
      if (options.deferFeedback) return;
      lamMoi();
      toast.error(ledgerAwareWorkflowError(error, VIEC));
    },
  });
}

/** Đưa phiếu Đã chi về Chưa chi (phiếu thu về Chờ thu): tiền về đúng sổ cũ, phiếu còn nguyên để làm lại hoặc Huỷ. */
export const useThuChiHoanTac = (options?: TuyChonThuChi) => useCuaHoanTac<ThuChiHoanTacVars>(vars => vars, options);
