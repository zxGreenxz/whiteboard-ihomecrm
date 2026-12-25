import {FinancialWorkflowError,workflowFeedbackDescription} from './financialWorkflowError';
import { VOUCHER_ERROR_RULES } from "./voucherErrorRules";
import { friendlyError } from './friendlyError';
import { periodBlockMessage } from './cashbookClosing';
import { hasUnconfirmedResponse } from './operationOutcome';
import {FinancialPendingError,FinancialPendingStorageError} from './financialPending';
import {cauKemCanhBao,cauLapPhieuChi,type DaChonKhiLap,type PhieuVuaLap} from './thuChi/lapPhieu';

export interface VoucherFeedback { kind: 'success' | 'info' | 'warning'; message: string }
const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' ? value as Record<string, unknown> : {};

/** Failed transport is not proof that a financial command was rolled back. */
export function voucherOutcomeUnknown(error: unknown): boolean {
  return hasUnconfirmedResponse(error);
}

const depositMessages=new Set([
  'Tin pass, hợp đồng hoặc lượt giữ chỗ đã thay đổi. Tải lại phòng để xác nhận.',
  'Bạn không có quyền xác nhận chuyển đi tại tòa này.',
  'Kiểm tra xác nhận chuyển đi và ngày vào của khách mới.',
  'Chưa xác nhận được đích của phiếu thu cọc',
  'Lịch hoặc mức cọc đã thay đổi. Tải lại trước khi sửa.',
  'Phòng còn lượt giữ chỗ cũ đang hiệu lực. Kiểm tra lượt giữ chỗ của phòng.',
  'Phòng đang được nhân viên khác khóa tạm. Kiểm tra khóa phòng trước khi tiếp tục.',
  'Lượt giữ chỗ không thuộc phòng được chọn.',
  'Lượt giữ chỗ đã đóng. Tải lại trước khi đối chiếu.',
  'Phiếu hoặc lượt giữ chỗ đã đổi. Tải lại trước khi đối chiếu.',
  'Hợp đồng của lượt đã đóng. Kiểm tra hồ sơ quyết toán.',
  'Mở lượt giữ chỗ rồi đối chiếu phiếu đã thu.',
  'Hợp đồng đang có hồ sơ quyết toán. Kiểm tra hồ sơ trước khi nối phiếu.',
  'Số tiền phiếu vượt phần cọc còn thiếu chưa lên hóa đơn của hợp đồng.',
  'Không có quyền đối chiếu cọc tại tòa này.',
  'Phòng có lượt giữ chỗ đang mở. Ký từ form Hợp đồng để nhận đúng nguồn cọc.',
  'Đợt giữ chỗ của phòng đã đổi. Tải lại và chọn đúng lượt thu.',
  'Hồ sơ giữ chỗ đã thay đổi. Tải lại trước khi bổ sung.',
  'Phòng chưa sẵn sàng để giữ chỗ',
  'Đã có phiếu cho khách hẹn này. Mở lại để đối chiếu.',
  'Đã ghi giữ chỗ bằng mã yêu cầu này. Mở lại phiếu đã lưu để đối chiếu.',
  'Mã yêu cầu đã dùng cho nội dung khác',
  'Hợp đồng không khớp với phòng',
  'Sổ quỹ không thuộc tổ chức',
  'Phòng không thuộc tòa hoặc tổ chức đã chọn',
  'Chọn hạng mục và nhập tiền cọc dương',
  'Kiểm tra hạng mục, số lượng và đơn giá của từng dòng phiếu.',
]);
export function depositBusinessMessage(error:unknown):string|null {
  const message=record(error).message;
  if(typeof message!=='string')return null;
  if (message === 'Phòng đang thuê. Chọn hợp đồng hiện tại hoặc ngày vào của lượt thuê kế tiếp sau ngày báo trả.')
    return 'Phòng đang thuê. Để giữ chỗ cho khách mới, cần báo ngày chuyển đi của khách cũ và chọn ngày vào từ ngày đó trở đi.';
  if (message === 'Invalid notice date or reason') return 'Kiểm tra ngày chuyển đi. Ngày này không được trước ngày bắt đầu hợp đồng.';
  if (message === 'Notice snapshot changed; reload' || message === 'Contract is no longer current') return 'Hợp đồng đã thay đổi. Tải lại phòng để xác nhận ngày chuyển đi.';
  if (message === 'cashbook possession is not permitted') return 'Chọn sổ quỹ bạn được giao để lập phiếu này.';
  if(depositMessages.has(message)||/^Phiếu [A-Za-z0-9_-]{1,48} đã nối vào đợt giữ chỗ\. Hủy phiếu ghi sai rồi lập phiếu thay thế cho đúng đợt\.$/.test(message))return message;
  return null;
}

export function voucherFailureMessage(error: unknown, action: string): string {
  const deposit=depositBusinessMessage(error);
  if(deposit)return deposit;
  if(error instanceof FinancialWorkflowError)return workflowFeedbackDescription(error);
  if(error instanceof FinancialPendingError||error instanceof FinancialPendingStorageError)return error.message+(error instanceof FinancialPendingError&&error.pending?.completedIds.length?` Mã đã nhận: ${error.pending.completedIds.join(', ')}.`:'');
  if (error instanceof VoucherPartialError) return error.message;
  if (voucherOutcomeUnknown(error)) return `Chưa xác nhận được kết quả ${action}. Hãy tải lại danh sách và kiểm tra trạng thái phiếu trước khi thực hiện tiếp.`;
  const raw = String(record(error).message ?? '');
  if (record(error).code === 'PT409' && (action === 'tạo phiếu' || action === 'lập phiếu')) return 'Dữ liệu đã thay đổi. Kiểm tra lại thông tin trước khi tạo phiếu.';
  if (record(error).code === 'PT409' || /approval_version mismatch/i.test(raw)) return action === 'duyệt phiếu' ? 'Phiếu vừa được sửa — tải lại để xem thay đổi trước khi duyệt.' : 'Phiếu vừa được người khác thay đổi — hãy tải lại phiếu để kiểm tra.';
  if (/frozen/i.test(raw) && action === 'bỏ duyệt phiếu') return 'Phiếu này không hỗ trợ bỏ duyệt. Hãy kiểm tra phiếu trước khi chọn Huỷ phiếu hoặc Tạo bản sao.';
  if (/frozen/i.test(raw) && action === 'khôi phục phiếu') return 'Phiếu đã huỷ không hỗ trợ khôi phục. Có thể dùng Tạo bản sao để lập phiếu mới sau khi kiểm tra.';
  const blocked = periodBlockMessage(raw);
  if (blocked) return blocked;
  const feedback = friendlyError(error, `Không thể ${action}`, { operation: action, financial: true, rules: VOUCHER_ERROR_RULES });
  const known = VOUCHER_ERROR_RULES.some(rule => (!rule.code || rule.code === record(error).code) && (typeof rule.message === 'string' ? rule.message === raw : rule.message.test(raw)));
  return known ? feedback.description : `${feedback.title}. ${feedback.description}`;
}

/** Carries the receipts of completed steps to the form; never retry the whole batch. */
export class VoucherPartialError extends Error {
  override readonly name = 'VoucherPartialError';
  constructor(message: string, readonly completedIds: readonly string[], readonly batchId?: string, readonly cause?: unknown) { super(message); }
}

/**
 * Câu báo sau khi lập phiếu, theo trạng thái máy chủ trả về. Phiếu chi nói Đã chi / Chưa chi kèm lý do và luôn mang theo
 * cảnh báo (vượt mức…). `chon`: sổ, ảnh, ngày người lập đã chọn, để nói đúng vì sao phiếu chưa chi.
 */
export function createdVoucherFeedback(value: unknown, chon?: DaChonKhiLap): VoucherFeedback {
  const row = record(value);
  if (row.type === 'EXPENSE' && row.id) {
    const cau = cauLapPhieuChi(row as PhieuVuaLap, chon);
    return {kind:cau.kind,message:cauKemCanhBao(cau)};
  }
  const name = typeof row.code === 'string' && row.code ? `phiếu ${row.code}` : 'phiếu';
  if (row.posting_status === 'POSTED' || row.postingStatus === 'POSTED') return {kind:'success',message:`Đã tạo ${name} và ghi nhận thu/chi vào sổ quỹ.`};
  if (row.approval_status === 'UNAPPROVED' || (row.approval_status === 'APPROVED' && (row.posting_status === 'UNPOSTED' || row.postingStatus === 'UNPOSTED')))
    return {kind:'success',message:`Đã tạo ${name}. ${row.type === 'INCOME' ? 'Phiếu đang Chờ thu, tiền chưa vào sổ quỹ.' : 'Phiếu chưa ghi nhận thu/chi vào sổ quỹ.'}`};
  return {kind:'warning',message:row.id ? `Đã tạo ${name}. Hãy tải lại danh sách để kiểm tra trạng thái phiếu.` : 'Chưa xác nhận được kết quả tạo phiếu. Hãy tải lại danh sách và kiểm tra trước khi tạo thêm.'};
}

export function approvalDecisionFeedback(value: unknown, decision: 'APPROVE' | 'REJECT' | 'WITHDRAW'): VoucherFeedback {
  const state = record(value).state;
  if (decision === 'APPROVE') {
    if (state === 'PENDING_APPROVAL') return {kind:'info',message:'Đã ghi nhận bước duyệt của bạn. Yêu cầu vẫn đang chờ các bước duyệt còn lại.'};
    if (state === 'POSTED') return {kind:'success',message:'Đã duyệt yêu cầu và ghi nhận thu/chi vào sổ quỹ.'};
    if (state === 'APPROVED') return {kind:'success',message:'Đã duyệt yêu cầu. Chưa xác nhận thu/chi vào sổ quỹ.'};
  }
  if (decision === 'REJECT' && state === 'REJECTED') return {kind:'success',message:'Đã từ chối yêu cầu.'};
  if (decision === 'WITHDRAW' && ['CANCELLED','WITHDRAWN'].includes(String(state))) return {kind:'success',message:'Đã thu hồi yêu cầu duyệt. Hãy xem trạng thái hiện tại của phiếu trong danh sách thu chi.'};
  return {kind:'warning',message:'Chưa xác nhận được trạng thái cuối của yêu cầu. Hãy tải lại danh sách trước khi thao tác tiếp.'};
}

/** Câu báo sau khi duyệt một phiếu. Chi, hoàn tác và huỷ báo ở hook của từng cửa (src/hooks/thu-chi). */
export function voucherLifecycleFeedback(value: unknown): VoucherFeedback {
  const data = record(value);
  if ((data.approvalStatus ?? data.approval_status) === 'APPROVED' || data.approved === true) return data.already === true
    ? {kind:'info',message:'Phiếu đã được duyệt trước đó. Không tạo thêm lần duyệt.'}
    : {kind:'success',message:'Đã duyệt phiếu. Chưa ghi nhận thu/chi vào sổ quỹ.'};
  return {kind:'warning',message:'Chưa xác nhận được trạng thái cuối của phiếu. Hãy tải lại danh sách trước khi thao tác tiếp.'};
}
