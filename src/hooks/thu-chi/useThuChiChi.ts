import { useRef } from 'react';
import { useMutation } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useOrganization } from '@/contexts/OrganizationContext';
import { payloadFingerprint } from '@/lib/financialPending';
import { persistentFinancialWorkflow } from '@/lib/persistentFinancialWorkflow';
import { ledgerAwareWorkflowError } from '@/lib/profitLedger/voucherFailure';
import { goiChi } from '@/lib/thuChi/cuaMayChu';
import { gopCau, type ThuChiCanhBao, type ThuChiChiInput, type ThuChiChiResult } from '@/lib/thuChi/hopDong';
import { batBuocMaPhieu, congTyCuaLanBam, dauNoiDung, doiChieuPhieu, type TuyChonThuChi } from './doiChieu';
import { useInvalidateMoney } from './lamMoi';

export interface ThuChiChiVars extends ThuChiChiInput {
  /** Công ty của phiếu. Không đưa thì dùng công ty đang chọn; lệch công ty đang chọn thì từ chối trước khi gửi. */
  organizationId?: string | null;
}

interface CuaChi {
  /** Tên việc trong câu báo. */
  viec: string;
  /** Câu báo xong. */
  xong: string;
}

/** Câu báo chi xong. Có cảnh báo thì nói ngay cho người vừa bấm, ở dòng dưới: tiền vẫn đã vào sổ. */
export function baoDaChi(xong: string, canhBao: readonly ThuChiCanhBao[], dau = 'Cảnh báo'): void {
  if (canhBao.length) toast.warning(xong, { description: `${dau}: ${gopCau(canhBao.map(item => item.text))}` });
  else toast.success(xong);
}

/** Thân duy nhất của cửa Chi. Hộp Chi dùng thẳng thân này để đổi chữ khi phiếu là phiếu thu. */
export function useCuaChi({ viec, xong }: CuaChi, options: TuyChonThuChi = {}) {
  const lamMoi = useInvalidateMoney();
  const { selectedOrganizationId } = useOrganization();
  const workflow = useRef(persistentFinancialWorkflow('thu-chi-chi', options));
  return useMutation({
    mutationFn: async (vars: ThuChiChiVars): Promise<ThuChiChiResult> => {
      const { organizationId, voucherId, cashbookId, postedOn, evidenceIds, attachmentUrls, expectedApprovalVersion, expectedPostingVersion } = vars;
      batBuocMaPhieu(voucherId);
      const congTy = congTyCuaLanBam(organizationId, selectedOrganizationId, options);
      const noiDung: ThuChiChiInput = { voucherId, cashbookId, postedOn, evidenceIds, attachmentUrls, expectedApprovalVersion, expectedPostingVersion };
      const payload = payloadFingerprint(noiDung);
      return workflow.current.run(voucherId, viec, async progress => {
        const ketQua = await goiChi(noiDung, progress.requestKey);
        progress.completed.push({ id: voucherId, label: `Đã ${viec}` });
        return ketQua;
      }, doiChieuPhieu<ThuChiChiResult>({
        voucherId, payload, viec,
        daXong: row => row.posting_status === 'POSTED',
        conLamDuoc: row => row.approval_status !== 'CANCELLED',
      }), congTy, dauNoiDung(payload));
    },
    onSuccess: ketQua => {
      if (options.deferFeedback) return;
      lamMoi();
      baoDaChi(xong, ketQua.warnings);
    },
    onError: (error: unknown) => {
      if (options.deferFeedback) return;
      lamMoi();
      toast.error(ledgerAwareWorkflowError(error, viec));
    },
  });
}

/** Chi một phiếu: phiếu thành Đã chi và sổ quỹ trừ tiền trong cùng một lần. */
export const useThuChiChi = (options?: TuyChonThuChi) =>
  useCuaChi({ viec: 'chi phiếu', xong: 'Đã chi. Sổ quỹ đã trừ tiền.' }, options);
