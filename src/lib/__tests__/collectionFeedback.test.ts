import {describe,expect,it} from 'vitest';
import {collectionFailureMessage,collectionSuccessMessage,confirmedCollection} from '../collectionFeedback';
import {quickCollectFailureMessage} from '../quickCollectFeedback';
import {invoiceFailureMessage} from '../invoiceFeedback';
import {voucherFailureMessage} from '../voucherFeedback';
import {friendlyError,INVOICE_COMPONENT_MISMATCH_MESSAGE} from '../friendlyError';

describe('thu tiền vào kỳ đã chốt', () => {
  const error = { code: 'P0001', message: '[CASHBOOK_CLOSED] Sổ quỹ "Sổ A" đã chốt tới hết ngày 31/12/2026. Chọn ngày sau ngày chốt, hoặc nhờ chủ công ty mở khoá sổ.' };
  it.each([error, { error }, { cause: error }])('ngăn thu và hộp thu đều hướng dẫn giữ đúng ngày thanh toán %j', failure => {
    for (const message of [collectionFailureMessage(failure), quickCollectFailureMessage(failure)]) {
      expect(message).toBe('Sổ «Sổ A» đã chốt tới hết 31/12/2026 nên khoản thu chưa được ghi. Kiểm lại ngày thanh toán. Đúng là tiền ngày đó thì nhờ chủ công ty mở sổ, đừng đổi sang ngày khác.');
      expect(message).not.toMatch(/CASHBOOK_CLOSED|Chọn ngày sau|Chưa xác định/);
    }
    expect(invoiceFailureMessage(failure, 'lập hoá đơn')).toBe(error.message.slice('[CASHBOOK_CLOSED] '.length));
  });
  it('giữ nguyên câu đã bỏ mã khi định dạng máy chủ khác', () => {
    expect(collectionFailureMessage({ code: 'P0001', message: '[CASHBOOK_CLOSED] Đã chốt kỳ này.' })).toBe('Đã chốt kỳ này.');
    expect(collectionFailureMessage({ code: 'P0001', message: '[PROFIT_LOCKED] Đã chốt lợi nhuận tháng này.' })).toBe('Đã chốt lợi nhuận tháng này.');
  });
  it('vẫn đối chiếu khi mất mạng và ẩn lỗi P0001 không rõ nguồn', () => {
    expect(collectionFailureMessage(new TypeError('Failed to fetch'))).toContain('Chưa xác nhận được kết quả thu tiền');
    expect(collectionFailureMessage({ code: 'P0001', message: 'private_table' })).toContain('Chưa xác định được nguyên nhân');
  });
});

// Trigger app_private.pin_invoice_collection_manifest_v2 (migration 20261112120719) — nguyên văn máy chủ.
const mismatch={code:'55000',message:'Phân bổ kế toán chưa khớp hóa đơn; cần đối soát bằng điều chỉnh hóa đơn trước khi thu tiền',hint:'INVOICE_COMPONENT_MISMATCH',details:null};
it.each([
  ['contract_balance_changed', 'Công nợ vừa đổi, tải lại.'],
  ['contract_payment_duplicate', 'Trùng hợp đồng, ngày và số tiền. Xác minh giao dịch khác trước khi thu.'],
  ['contract_receipt_order', 'Huỷ lần thu mới hơn PT-12 trước.'],
  ['contract_receipt_method', 'Không đổi sổ riêng một phần. Kiểm tra và huỷ cả đợt nếu cần.'],
])('giữ nguyên câu có chỉ dẫn của máy chủ %s', (rule, message) => {
  const error = { code: 'PT409', hint: 'job_rule:' + rule, message };
  expect(collectionFailureMessage(error)).toBe(message);
  expect(quickCollectFailureMessage(error)).toBe(message);
  if (rule === 'contract_receipt_method' || rule === 'contract_receipt_order') {
    const action = rule === 'contract_receipt_method' ? 'đổi hình thức thu' : 'huỷ phiếu';
    expect(voucherFailureMessage(error, action)).toBe(message);
    expect(voucherFailureMessage({ code: 'PT409', message }, action)).not.toContain(message);
  }
});

describe('thu tiền bị chặn vì cơ cấu hoá đơn không khớp (55000 INVOICE_COMPONENT_MISMATCH)',()=>{
 it.each([
  ['lỗi máy chủ đầy đủ',mismatch],
  ['chỉ có HINT',{code:'55000',message:'khác',hint:'INVOICE_COMPONENT_MISMATCH'}],
  ['chỉ có câu máy chủ',{code:'55000',message:mismatch.message}],
  ['bọc trong error',{error:mismatch}],
 ])('mọi cửa thu nói lý do thật và cách gỡ làm được: %s',(_name,error)=>{
  for(const shown of [collectionFailureMessage(error),quickCollectFailureMessage(error),invoiceFailureMessage(error,'ghi nhận thu tiền')]){
   expect(shown).toBe(INVOICE_COMPONENT_MISMATCH_MESSAGE);
  }
  // Cửa phiếu (đổi hình thức thu) giữ khuôn «tiêu đề. mô tả» của nó.
  expect(voucherFailureMessage(error,'đổi hình thức thu')).toBe(`Không thể đổi hình thức thu. ${INVOICE_COMPONENT_MISMATCH_MESSAGE}`);
 });
 it('lời báo không phải câu chung, không khuyên điều chỉnh hoá đơn, chỉ đúng chỗ nhập khoản thu thêm',()=>{
  expect(INVOICE_COMPONENT_MISMATCH_MESSAGE).not.toMatch(/Chưa xác định được nguyên nhân/);
  expect(INVOICE_COMPONENT_MISMATCH_MESSAGE).not.toMatch(/điều chỉnh/i);
  expect(INVOICE_COMPONENT_MISMATCH_MESSAGE).toMatch(/huỷ hoá đơn/);
  expect(INVOICE_COMPONENT_MISMATCH_MESSAGE).toMatch(/Thu thêm/);
  expect(INVOICE_COMPONENT_MISMATCH_MESSAGE).toMatch(/Khoản thu thêm/);
  expect(friendlyError(mismatch,'Không thể ghi nhận thu tiền',{operation:'ghi nhận thu tiền',financial:true})).toMatchObject({title:'Không thể ghi nhận thu tiền',code:'55000',outcome:'failure'});
 });
 it.each([
  ['55000 khác không kèm HINT',{code:'55000',message:'Hóa đơn chưa sẵn sàng'}],
  ['HINT khác',{code:'55000',message:'Hóa đơn chưa sẵn sàng',hint:'OTHER_REASON'}],
  ['câu tương tự nhưng mã khác',{code:'P0001',message:mismatch.message}],
 ])('không nuốt lỗi khác: %s',(_name,error)=>{
  expect(collectionFailureMessage(error)).not.toBe(INVOICE_COMPONENT_MISMATCH_MESSAGE);
 });
 it.each([
  [{code:'55000',message:'RENT_SUPPORT_WRITERS_DISABLED'},'chưa được bật'],
  [{code:'55000',message:'Phòng đang có hợp đồng hiệu lực'},'Phòng đang có hợp đồng hiệu lực'],
  [{code:'55000',message:'canonical income expense 401f14e3 is frozen (update rejected)'},'Một phiếu liên quan đang bị khóa'],
 ])('các luật 55000 cũ giữ nguyên: %j',(error,expected)=>{
  expect(friendlyError(error).description).toContain(expected);
  expect(collectionFailureMessage(error)).toContain(expected);
 });
});
it('D05 chỉ dùng số tiền và dư máy chủ xác nhận',()=>{
 expect(collectionSuccessMessage({collection_id:'c1',invoice_id:'i1',applied_amount:'500000',invoice:{invoice_number:'HD01',remaining_amount:'100000'}})).toBe('Đã ghi nhận 500.000 đ vào hoá đơn HD01. Còn phải thu 100.000 đ.');
});
it('không suy dư bằng0 khi không có readback',()=>{
 expect(collectionSuccessMessage({collection_id:'c1',invoice_id:'i1',applied_amount:500000})).toContain('Tải lại hoá đơn');
 expect(()=>confirmedCollection(null)).toThrow(TypeError);
});
it('D07 nói tiền dư thay credit, unknown không hướng dẫn gửi lại',()=>{
 expect(collectionFailureMessage(new Error('Không thể giữ credit cho hóa đơn không có hợp đồng'))).toContain('chưa thể giữ tiền dư');
 expect(collectionFailureMessage(new TypeError('Failed to fetch'))).toContain('đối chiếu các khoản thu');
 expect(collectionFailureMessage({code:'XX000',message:'relation private missing'})).not.toContain('relation');
});
