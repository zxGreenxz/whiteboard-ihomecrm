import {FinancialWorkflowError} from '../financialWorkflowError';
import { incomeExpenseFormSchema } from '../incomeExpenseValidation';
import { describe, expect, it } from 'vitest';
import { approvalDecisionFeedback, createdVoucherFeedback, voucherFailureMessage } from '../voucherFeedback';

describe('Phản hồi dựa kết quả phiếu', () => {
  it('phiếu chi chưa vào sổ: nói chưa chi và thiếu gì, không nói đã chi hay chờ duyệt', () => {
    const phieu = { id: 'v1', type: 'EXPENSE', code: 'PC01', approval_status: 'UNAPPROVED', posting_status: 'UNPOSTED', account_id: null };
    expect(createdVoucherFeedback(phieu, { accountId: 'a1', soAnh: 0, ngay: '2026-12-01' })).toEqual({ kind: 'warning', message: 'Đã lưu phiếu PC01, chưa chi: thiếu ảnh chứng từ.' });
    // Hàm lập phiếu trả thiếu trạng thái vào sổ: không kết luận, nhắc tải lại.
    expect(createdVoucherFeedback({ ...phieu, posting_status: undefined })).toEqual({ kind: 'warning', message: 'Đã lưu phiếu PC01. Tải lại danh sách để xem phiếu đã chi chưa.' });
  });
  it('phiếu chi đã vào sổ: câu chính kèm luôn cảnh báo, cho nơi chỉ hiện được một dòng', () => {
    const phieu = { id: 'v1', type: 'EXPENSE', code: 'PC01', approval_status: 'APPROVED', posting_status: 'POSTED', total_amount: 100_000, account_id: 'a1', account_name: 'Quỹ A', warnings: [{ code: 'VUOT_MUC', text: 'Vượt mức của tháng.', at: null }] };
    expect(createdVoucherFeedback(phieu)).toEqual({ kind: 'warning', message: 'Đã chi 100.000 đ từ sổ Quỹ A (phiếu PC01). Cảnh báo: Vượt mức của tháng.' });
  });
  it('phiếu thu chờ thu không khẳng định đã thu; không biết loại phiếu thì nói chung', () => {
    expect(createdVoucherFeedback({ id: 'v1', type: 'INCOME', approval_status: 'UNAPPROVED', code: 'PT01' }).message).toBe('Đã tạo phiếu PT01. Phiếu đang Chờ thu, tiền chưa vào sổ quỹ.');
    expect(createdVoucherFeedback({ id: 'v1', approval_status: 'APPROVED', posting_status: 'UNPOSTED' }).message).toBe('Đã tạo phiếu. Phiếu chưa ghi nhận thu/chi vào sổ quỹ.');
  });
  it('chỉ kết luận ghi sổ khi máy chủ trả POSTED', () => {
    expect(createdVoucherFeedback({ id: 'v1', posting_status: 'POSTED' }).message).toBe('Đã tạo phiếu và ghi nhận thu/chi vào sổ quỹ.');
    expect(createdVoucherFeedback(null).kind).toBe('warning');
  });
  it('duyệt một bước vẫn chờ không báo duyệt hoàn tất', () => {
    expect(approvalDecisionFeedback({ state: 'PENDING_APPROVAL' }, 'APPROVE').message).toBe('Đã ghi nhận bước duyệt của bạn. Yêu cầu vẫn đang chờ các bước duyệt còn lại.');
    expect(approvalDecisionFeedback({ state: 'POSTED' }, 'APPROVE').message).toBe('Đã duyệt yêu cầu và ghi nhận thu/chi vào sổ quỹ.');
    expect(approvalDecisionFeedback({ state: 'REJECTED' }, 'REJECT').message).toBe('Đã từ chối yêu cầu.');
    expect(approvalDecisionFeedback({}, 'APPROVE').kind).toBe('warning');
  });
  it('timeout không khuyên thực hiện giao dịch thêm lần nữa; lỗi tiếng Việt cụ thể còn nguyên', () => {
    expect(voucherFailureMessage(new TypeError('Failed to fetch'), 'tạo phiếu')).toBe('Chưa xác nhận được kết quả tạo phiếu. Hãy tải lại danh sách và kiểm tra trạng thái phiếu trước khi thực hiện tiếp.');
    expect(voucherFailureMessage({code:'42501',message:'Không có quyền sử dụng sổ quỹ này'}, 'tạo phiếu')).toContain('Không có quyền sử dụng sổ quỹ này');
    expect(voucherFailureMessage({code:'55000',message:'canonical income expense is frozen'}, 'huỷ phiếu')).not.toMatch(/canonical|frozen/);
  });
});


describe('C05 số lần lặp hữu hạn', () => {
  const valid={type:'EXPENSE',name:'Phiếu',building_id:'b1',account_id:'a1',voucher_date:'2026-09-30',repeat_cycle:'MONTH',repeat_infinity:false,items:[{income_expense_type_id:'t1',quantity:1,unit_price:1,start_date:'2026-09-01',end_date:'2026-09-30'}]};
  it.each([0,-1,1.5,241,Number.NaN])('chặn %s bằng thông báo tiếng Việt đúng ô', repeat_count => {
    const result=incomeExpenseFormSchema.safeParse({...valid,repeat_count});
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues).toEqual(expect.arrayContaining([expect.objectContaining({path:['repeat_count'],message:expect.stringContaining('số nguyên từ 1 đến 240')})]));
  });
  it.each([1,240])('giữ nguyên biên hợp lệ %s',repeat_count=>expect(incomeExpenseFormSchema.safeParse({...valid,repeat_count}).success).toBe(true));
});

it('hạng mục CHI hệ thống bị chặn lập tay: báo rõ phải lập từ luồng nghiệp vụ',()=>{
 const message=voucherFailureMessage({code:'42501',message:'Hạng mục này chỉ được tạo từ luồng nghiệp vụ (hợp đồng, phiếu cọc, thanh lý), không lập tay ở Thu chi',hint:'ie_system_only_manual_blocked'},'tạo phiếu');
 expect(message).toBe('Không lập tay được hạng mục này. Hoa hồng, thưởng sale và các khoản cọc/thanh lý chỉ tạo từ hợp đồng, phiếu cọc hoặc thanh lý.');
 expect(voucherFailureMessage({code:'42501',message:'Không có quyền sử dụng sổ quỹ này'},'tạo phiếu')).toContain('Không có quyền sử dụng sổ quỹ này');
});

it('câu 25: nút Duyệt bị máy chủ chặn vì người lập tự duyệt phiếu chi vượt ngưỡng ⇒ báo đúng lý do',()=>{
 const message=voucherFailureMessage({code:'42501',message:'Phiếu chi từ ngưỡng tự duyệt trở lên cần người có quyền duyệt thu chi duyệt — người lập phiếu không tự duyệt được.',hint:'ie_self_approve_over_threshold'},'duyệt phiếu');
 expect(message).toBe('Cần người khác duyệt. Phiếu chi từ ngưỡng tự duyệt trở lên phải do người có quyền duyệt thu chi duyệt. Bạn là người lập phiếu nên không tự duyệt được — hãy nhờ người có quyền duyệt.');
 expect(message).not.toContain('Không đủ quyền');
});

it.each(['partial','unknown'] as const)('keeps completed voucher IDs in %s feedback after losing the original cause',outcome=>{
 const error=new FinancialWorkflowError('Đã tạo phiếu, cần đối chiếu bước còn thiếu.',outcome,[{id:'voucher-1',label:'Đã tạo phiếu'}]);
 expect(voucherFailureMessage(error,'lập phiếu')).toContain('voucher-1');
 expect(voucherFailureMessage(error,'lập phiếu')).toContain('bước còn thiếu');
});
