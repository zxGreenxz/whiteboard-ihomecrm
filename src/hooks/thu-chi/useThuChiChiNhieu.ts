import { useRef } from 'react';
import { useMutation } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useOrganization } from '@/contexts/OrganizationContext';
import { payloadFingerprint, type FinancialPendingRecord, type PendingReconciliation } from '@/lib/financialPending';
import { FinancialWorkflowError, workflowErrorMessage } from '@/lib/financialWorkflow';
import { persistentFinancialWorkflow } from '@/lib/persistentFinancialWorkflow';
import { goiChiNhieu } from '@/lib/thuChi/cuaMayChu';
import { CHI_NHIEU_TOI_DA, type ThuChiChiNhieuInput, type ThuChiChiNhieuResult } from '@/lib/thuChi/hopDong';
import { congTyCuaLanBam, cungNoiDung, dauNoiDung, docCacPhieu, GUI_LAI, type TuyChonThuChi } from './doiChieu';
import { useInvalidateMoney } from './lamMoi';
import { baoDaChi } from './useThuChiChi';

const VIEC = 'chi nhiều phiếu';

export interface ThuChiChiNhieuVars extends ThuChiChiNhieuInput {
  /** Công ty của các phiếu. Không đưa thì dùng công ty đang chọn. */
  organizationId?: string | null;
}

/** Tất cả cùng vào sổ hoặc không phiếu nào, nên chỉ cần xem đã có phiếu nào Đã chi chưa. */
const doiChieu = (voucherIds: readonly string[], payload: string) => async (pending: FinancialPendingRecord): Promise<PendingReconciliation<ThuChiChiNhieuResult>> => {
  if (cungNoiDung(pending, payload)) return GUI_LAI;
  const rows = await docCacPhieu(voucherIds);
  if (rows.length < voucherIds.length) return null;
  const daChi = rows.filter(row => row.posting_status === 'POSTED').map(row => row.code ?? row.id);
  if (!daChi.length) return GUI_LAI;
  if (daChi.length === rows.length) return { outcome: 'already-written', message: `Cả ${rows.length} phiếu đã ở trạng thái Đã chi. Không gửi lại yêu cầu ${VIEC}.` };
  return { outcome: 'already-written', message: `${daChi.length} trong ${rows.length} phiếu đã ở trạng thái Đã chi. Không gửi lại; tải lại danh sách rồi chọn các phiếu còn Chưa chi.`, recordIds: daChi };
};

/** Chi nhiều phiếu một lần từ một sổ quỹ: cùng thành hoặc cùng không. */
export function useThuChiChiNhieu(options: TuyChonThuChi = {}) {
  const lamMoi = useInvalidateMoney();
  const { selectedOrganizationId } = useOrganization();
  const workflow = useRef(persistentFinancialWorkflow('thu-chi-chi-nhieu', options));
  return useMutation({
    mutationFn: async ({ organizationId, cashbookId, postedOn, evidenceIds, attachmentUrls, expectedTotal, expectedVersions, ...vars }: ThuChiChiNhieuVars): Promise<ThuChiChiNhieuResult> => {
      const voucherIds = [...new Set(vars.voucherIds)].sort();
      if (!voucherIds.length) throw new FinancialWorkflowError('Chọn ít nhất một phiếu để chi.', 'failure', []);
      if (voucherIds.length > CHI_NHIEU_TOI_DA) throw new FinancialWorkflowError(`Mỗi lần chi tối đa ${CHI_NHIEU_TOI_DA} phiếu. Bỏ bớt phiếu rồi bấm lại.`, 'failure', []);
      // Xếp theo thứ tự phiếu đã gửi: chọn phiếu theo thứ tự khác vẫn là cùng một nội dung khi bấm lại.
      const phienBan = expectedVersions && voucherIds.flatMap(id => expectedVersions.find(item => item.voucherId === id) ?? []);
      const noiDung: ThuChiChiNhieuInput = { voucherIds, cashbookId, postedOn, evidenceIds, attachmentUrls, expectedTotal, expectedVersions: phienBan };
      const payload = payloadFingerprint(noiDung);
      return workflow.current.run(payloadFingerprint(voucherIds), VIEC, async progress => {
        const ketQua = await goiChiNhieu(noiDung, progress.requestKey);
        progress.completed.push(...voucherIds.map(id => ({ id, label: 'Đã chi phiếu' })));
        return ketQua;
      }, doiChieu(voucherIds, payload), congTyCuaLanBam(organizationId, selectedOrganizationId, options), dauNoiDung(payload));
    },
    onSuccess: ketQua => {
      if (options.deferFeedback) return;
      lamMoi();
      const canhBao = ketQua.results.filter(item => item.warnings.length);
      baoDaChi(`Đã chi ${ketQua.count} phiếu. Sổ quỹ đã trừ tiền.`, canhBao.flatMap(item => item.warnings), `Cảnh báo ở ${canhBao.length} phiếu`);
    },
    onError: (error: unknown) => {
      if (options.deferFeedback) return;
      lamMoi();
      toast.error(workflowErrorMessage(error, VIEC));
    },
  });
}
