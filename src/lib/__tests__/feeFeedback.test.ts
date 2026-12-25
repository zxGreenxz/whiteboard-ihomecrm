import {describe,expect,it} from 'vitest';
import {cauDongPhi,feeFailureMessage,parseGeneratedFeeReceipt} from '../feeFeedback';
describe('fee receipts',()=>{
 it.each([null,{}, {period:'2026-09',created:2,posted:2,totalAmount:300,voucherIds:['one']}])('rejects incomplete receipts rather than claiming zero or complete success',data=>expect(()=>parseGeneratedFeeReceipt(data)).toThrow(TypeError));
 it('preserves an actual no-op and each completed voucher ID',()=>{
  expect(parseGeneratedFeeReceipt({period:'2026-09',created:0,posted:0,totalAmount:0,voucherIds:[]})).toMatchObject({created:0});
  expect(parseGeneratedFeeReceipt({period:'2026-09',created:2,posted:1,totalAmount:300,voucherIds:['one','two']})).toMatchObject({created:2,posted:1,voucherIds:['one','two']});
 });
 it('keeps a verified book reason and never asks to repeat an unknown write',()=>{
  expect(feeFailureMessage({code:'42501',message:'Sổ quỹ không hợp lệ hoặc bạn không có quyền ghi chi vào sổ này'},'tạo phiếu')).toBe('Chọn sổ quỹ bạn có quyền ghi chi.');
  expect(feeFailureMessage(new TypeError('Failed to fetch'),'tạo phiếu')).toContain('kiểm tra trạng thái');
 });
});
describe('câu báo sau khi đóng phí, điện nước',()=>{
 it('phí theo kỳ hiện nguyên câu của máy chủ',()=>{
  expect(cauDongPhi({posting_status:'UNPOSTED',status_note:'Đã lưu phiếu, chưa chi. Chọn sổ, thêm ảnh rồi bấm Chi.'},'Internet · A · 100đ')).toEqual({kind:'info',message:'Đã lưu phiếu, chưa chi. Chọn sổ, thêm ảnh rồi bấm Chi.',description:'Internet · A · 100đ.'});
  expect(cauDongPhi({posting_status:'POSTED',status_note:'Đã chi và vào sổ quỹ.'},'Internet · A · 100đ')).toMatchObject({kind:'success',message:'Đã chi và vào sổ quỹ.'});
 });
 it('điện nước xét theo mã bút toán: null là chưa chi',()=>{
  expect(cauDongPhi({posting_status:'UNPOSTED',posting_id:null},'Tiền điện')).toMatchObject({kind:'info',message:expect.stringContaining('chưa chi')});
  expect(cauDongPhi({posting_status:'POSTED',posting_id:'p1'},'Tiền điện')).toMatchObject({kind:'success',message:'Đã chi và vào sổ quỹ.'});
  // Máy chủ bản trước không trả mã bút toán.
  expect(cauDongPhi({posting_status:'POSTED'},'Tiền điện').kind).toBe('success');
 });
 it('đã chi kèm cảnh báo thì vẫn nói đã chi, cảnh báo nằm ở dòng dưới',()=>{
  expect(cauDongPhi({posting_status:'POSTED',posting_id:'p1',warnings:[{text:'Vượt mức 5.000.000đ'}]},'Tiền điện · A')).toEqual({kind:'warning',message:'Đã chi và vào sổ quỹ.',description:'Tiền điện · A. Vượt mức 5.000.000đ.'});
 });
});
