import {useRef} from 'react';
import {persistentFinancialWorkflow} from '@/lib/persistentFinancialWorkflow';
import {useOrganization} from '@/contexts/OrganizationContext';
import {FinancialAlreadyRecordedError,FinancialWorkflowError,workflowErrorMessage} from '@/lib/financialWorkflow';
// =============================================
// useDeletePayment: hoàn tác một THANH TOÁN KIỂU CŨ (trước 28/07/2026, không có lần thu).
//
// Lần thu kiểu mới không đi qua đây: huỷ nó là huỷ phiếu thu, bằng hộp Huỷ chung của trang Thu chi
// (components/thu-chi: useHopPhieu). Thanh toán cũ giữ cửa riêng vì cửa này dọn luôn cặp phiếu tách cọc
// đi kèm, việc mà huỷ lẻ một phiếu không làm.
//
// "Hoàn tác" không bao giờ là xoá, và lý do phải do NGƯỜI BẤM gõ (ít nhất 8 ký tự).
// =============================================

import { invoiceFailureMessage } from '@/lib/invoiceFeedback';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import { lamMoiThuChi } from '@/hooks/thu-chi/lamMoi';
import { undoLegacyInvoicePayment } from '@/lib/paymentRecordRpc';
import { periodBlockCodeFromError, periodBlockMessage } from '@/lib/cashbookClosing';
import { REVISION_REASON_MAX, REVISION_REASON_MIN } from '@/lib/incomeExpenseRevision';

interface DeletePaymentInput {
  payment_id: string;
  /** Lý do hoàn tác người dùng gõ — bắt buộc, 8..1000 ký tự. */
  reason: string;
}

/** Câu báo khi lý do hoàn tác chưa đủ dài (chặn trước khi gọi máy chủ). */
export const UNDO_REASON_REQUIRED_TEXT = `Phải ghi lý do hoàn tác (ít nhất ${REVISION_REASON_MIN} ký tự).`;

const THANG_DA_CHOT = 'Tháng của khoản thu này đã chốt lợi nhuận — mọi phiếu của tháng bị khoá; nhờ chủ công ty mở khoá tháng.';

/**
 * Câu hiện cho một lỗi hoàn tác. Tháng đã chốt lợi nhuận: hàm hoàn tác trên máy
 * chủ còn trả câu cũ "liên hệ quản trị lập phiếu chi đối ứng" — trái với luật khoá
 * tháng tuyệt đối (chủ công ty mở khoá tháng) — nên thay bằng câu mới, trừ khi
 * máy chủ đã nói câu mới (kèm tháng + toà).
 */
export function undoErrorText(message: string | null | undefined): string {
  const msg = message ?? '';
  if (periodBlockCodeFromError(msg) === 'PROFIT_LOCKED') {
    const raw = msg.replace(/^\[[A-Z_]+\]\s*/, '').trim();
    return /mở\s+kh(?:oá|óa)\s+tháng/i.test(raw) ? raw : THANG_DA_CHOT;
  }
  if (msg === 'Chỉ người đã thu khoản này mới hoàn tác được.' || msg === UNDO_REASON_REQUIRED_TEXT) return msg;
  return periodBlockMessage(msg) ?? invoiceFailureMessage({message:msg},'hoàn tác khoản thu');
}

/**
 * Biên nhận của `undo_invoice_payment_compat_v1` cho thanh toán kiểu cũ (đọc thân hàm production 24/11/2026):
 *  - nhánh thường gọi `reverse_invoice_payment_v3` rồi trả `{payment_id, mode:'REVERSED', result}`; `result` là biên
 *    nhận của writer cũ (`original_payment_id`, `reversal_voucher_id`) hoặc của collection (`status:'REVERSED'`);
 *  - nhánh dọn thu tách cọc trả `{payment_id, mode:'DELETED'}`.
 * Trước đợt 2 chỉ nhận `DELETED` nên mọi lần hoàn tác nhánh thường thành công đều bị báo lỗi và để lại dấu.
 */
function isLegacyUndoReceipt(receipt:Record<string,unknown>|null,paymentId:string):boolean{
  if(receipt?.payment_id!==paymentId)return false;
  if(receipt.mode==='DELETED')return true;
  if(receipt.mode!=='REVERSED')return false;
  const nested=receipt.result&&typeof receipt.result==='object'?receipt.result as Record<string,unknown>:null;
  return !!nested&&((nested.original_payment_id===paymentId&&typeof nested.reversal_voucher_id==='string'&&!!nested.reversal_voucher_id)||nested.status==='REVERSED');
}
const errorCode=(error:unknown)=>error&&typeof error==='object'?String((error as {code?:unknown}).code??''):'';
const stillUnknown=(cause:unknown)=>new FinancialWorkflowError('Máy chủ báo yêu cầu hoàn tác này đã được dùng nhưng chưa xác nhận được trạng thái khoản thu. Tải lại hoá đơn để đối chiếu trước khi thực hiện tiếp.','unknown',[],cause);

/**
 * Máy chủ báo 23505 cho lần hoàn tác: mã đã dùng với lý do khác, hoặc khoản thu đã được hoàn tác ở lần khác. Đọc trạng
 * thái thật: đã hoàn tác thì báo đã ghi, không thì chưa kết luận (giữ dấu).
 */
async function confirmAlreadyReversed(paymentId:string,cause:unknown):Promise<never>{
  let payment:{reversed_at?:unknown}|null;
  try{
    const {data,error}=await supabase.from('payments').select('id, reversed_at').eq('id',paymentId).maybeSingle();
    if(error)throw error;
    payment=data as {reversed_at?:unknown}|null;
  }catch(readError){throw stillUnknown(readError);}
  // Nhánh dọn thu tách cọc xoá hẳn thanh toán; nhánh thường đặt `reversed_at`.
  if(!payment||payment.reversed_at)throw new FinancialAlreadyRecordedError('Thanh toán cũ này đã được hoàn tác ở lần gửi trước. Không hoàn tác thêm; tải lại hoá đơn để xem trạng thái mới.',[paymentId]);
  throw stillUnknown(cause);
}

export const useDeletePayment = () => {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const {selectedOrganizationId}=useOrganization();
  // Một guard cho cả vòng đời hook: khoá "đang xử lý" trong bộ nhớ phải sống qua các lần render.
  const workflow=useRef(persistentFinancialWorkflow('collection-reversal'));

  return useMutation({
    mutationFn: async ({ payment_id, reason: rawReason }: DeletePaymentInput): Promise<{ payment_id: string }> => {
      // Chặn TRƯỚC mọi lời gọi mạng: không có lý do thật thì không hoàn tác.
      const reason = (rawReason ?? '').trim();
      if (reason.length < REVISION_REASON_MIN || reason.length > REVISION_REASON_MAX) {
        throw new Error(UNDO_REASON_REQUIRED_TEXT);
      }
      const paymentId = payment_id?.trim();
      if (!paymentId) throw new Error('Không tìm thấy nguồn giao dịch cần hoàn tác');

      return workflow.current.run(paymentId,'hoàn tác khoản thu',async progress=>{
        let receipt:Record<string,unknown>|null;
        try {
          receipt = await undoLegacyInvoicePayment(
            (fn, args) => supabase.rpc(fn, args as never),
            { payment_id: paymentId, reason, idempotency_key: progress.requestKey },
          ) as Record<string,unknown>|null;
        } catch (error) {
          if (errorCode(error) === '23505') await confirmAlreadyReversed(paymentId,error);
          throw error;
        }
        if(!isLegacyUndoReceipt(receipt,paymentId))throw new TypeError('Chưa xác nhận được nguồn và kết quả hoàn tác khoản thu.');
        progress.completed.push({id:paymentId,label:`Đã hoàn tác thanh toán cũ ${paymentId}`});
        return { payment_id: paymentId };
      },
      // Cách B: `undo_invoice_payment_compat_v1` (đọc thân hàm production 24/11/2026) giữ một dòng chống trùng theo (tổ
      // chức, việc, nguồn, người làm, khoá), khoá dòng nguồn trước khi so. Gửi lại cùng mã: đã ghi thì trả kết quả cũ hoặc
      // 23505 (nội dung khác ⇒ xác nhận ở `confirmAlreadyReversed`); chưa ghi thì hoàn tác lần này. Không thể hoàn tác hai lần.
      async()=>({outcome:'not-written',serverDedupesRequestKey:true}),
      selectedOrganizationId??undefined);
    },
    onSuccess: () => {
      lamMoiThuChi(queryClient);
      toast({
        title: 'Đã hoàn tác phiếu thanh toán cũ',
        description: 'Khoản thanh toán cũ đã được xử lý hoàn tác. Kiểm tra lịch sử hoá đơn và chứng từ liên quan.',
      });
    },
    onError: (error: Error) => {
      // Lần trước đã hoàn tác xong: danh sách khoản thu và nút hoàn tác trên màn đang cũ.
      if (error instanceof FinancialAlreadyRecordedError) lamMoiThuChi(queryClient);
      // Kỳ đã đóng đến từ TRIGGER/vị ngữ dùng chung với tiền tố [CASHBOOK_CLOSED]
      // / [HANDOVER_LOCKED] / [PROFIT_LOCKED]; in thẳng SQLERRM ra toast là ném
      // cả dấu ngoặc vuông vào mặt người dùng.
      toast({
        variant: 'destructive',
        title: 'Không thể hoàn tác khoản thu',
        description: error instanceof FinancialWorkflowError ? workflowErrorMessage(error,'hoàn tác khoản thu') : periodBlockMessage(error?.message) ? undoErrorText(error?.message) : invoiceFailureMessage(error,'hoàn tác khoản thu'),
      });
    },
  });
};
