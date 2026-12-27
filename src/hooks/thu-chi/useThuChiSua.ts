import { useRef } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useOrganization } from '@/contexts/OrganizationContext';
import { VOUCHER_QUERY_KEYS } from '@/hooks/income-expenses/revisions';
import { payloadFingerprint } from '@/lib/financialPending';
import { isStaleVersionError } from '@/lib/incomeExpenseRevision';
import { persistentFinancialWorkflow } from '@/lib/persistentFinancialWorkflow';
import { ledgerAwareWorkflowError } from '@/lib/profitLedger/voucherFailure';
import { goiSua } from '@/lib/thuChi/cuaMayChu';
import type { ThuChiSuaInput, ThuChiSuaResult } from '@/lib/thuChi/hopDong';
import { batBuocMaPhieu, congTyCuaLanBam, GUI_LAI, type TuyChonThuChi } from './doiChieu';
import { useInvalidateMoney } from './lamMoi';
import { baoDaChi } from './useThuChiChi';

const VIEC = 'sửa phiếu';

export interface ThuChiSuaVars extends ThuChiSuaInput {
  /** Công ty của phiếu. Không đưa thì dùng công ty đang chọn; lệch công ty đang chọn thì từ chối trước khi gửi. */
  organizationId?: string | null;
}

function baoDaSua({ changed, revisionNo, reversalPostingId, warnings }: ThuChiSuaResult): void {
  const lan = revisionNo ? ` (lần sửa ${revisionNo})` : '';
  if (!changed) toast.info('Nội dung phiếu không có thay đổi mới.');
  else baoDaChi(reversalPostingId ? `Đã sửa phiếu${lan}. Sổ quỹ đã cập nhật.` : `Đã lưu thay đổi phiếu${lan}.`, warnings);
}

/**
 * Sửa phiếu ở mọi trạng thái, một lần lưu. Phiếu đã vào sổ mà đổi số tiền, sổ quỹ hoặc ngày thì sổ quỹ đổi theo ngay.
 *
 * Mã gửi máy chủ là mã của lần bấm nối dấu nội dung, vì sửa đi sửa lại một phiếu là chuyện thường: bấm lại đúng nội dung cũ
 * thì trùng mã, máy chủ trả kết quả cũ; đổi nội dung thì là mã mới và máy chủ so phiên bản phiếu. Lần trước đã tới nơi thì
 * phiên bản đã đổi nên bị từ chối, vì vậy lần nào chưa rõ kết quả cũng gửi lại được ngay.
 */
export function useThuChiSua(options: TuyChonThuChi = {}) {
  const client = useQueryClient();
  const lamMoi = useInvalidateMoney();
  const { selectedOrganizationId } = useOrganization();
  const workflow = useRef(persistentFinancialWorkflow('thu-chi-sua', options));
  return useMutation({
    mutationFn: async ({ organizationId, ...vars }: ThuChiSuaVars): Promise<ThuChiSuaResult> => {
      batBuocMaPhieu(vars.voucherId);
      const congTy = congTyCuaLanBam(organizationId, selectedOrganizationId, options);
      const noiDung: ThuChiSuaInput = {
        ...vars,
        items: vars.items?.map(({ income_expense_type_id, description, quantity, unit_price, start_date, end_date }) => (
          { income_expense_type_id, description: description ?? null, quantity, unit_price, start_date: start_date || null, end_date: end_date || null })) ?? null,
        reason: vars.reason?.trim() || null,
      };
      const dau = payloadFingerprint(noiDung);
      return workflow.current.run(vars.voucherId, VIEC, async progress => {
        const ketQua = await goiSua(noiDung, `${progress.requestKey}:${dau}`);
        progress.completed.push({ id: vars.voucherId, label: `Đã ${VIEC}` });
        return ketQua;
      }, async () => GUI_LAI, congTy);
    },
    onSuccess: (ketQua, vars) => {
      if (options.deferFeedback) return;
      // Phiếu chưa vào sổ thì sổ quỹ không đổi: chỉ làm mới các màn đọc phiếu, không kéo lại những câu nặng.
      if (ketQua.postingId || vars.attachmentUrls?.length || vars.items || 'business_result_accounting' in (vars.patch ?? {})) lamMoi();
      else for (const queryKey of VOUCHER_QUERY_KEYS) void client.invalidateQueries({ queryKey });
      baoDaSua(ketQua);
    },
    onError: (error: unknown) => {
      if (options.deferFeedback) return;
      lamMoi();
      toast.error(isStaleVersionError(error) ? 'Phiếu vừa có người đổi. Đóng rồi mở lại để xem bản mới.' : ledgerAwareWorkflowError(error, VIEC));
    },
  });
}
