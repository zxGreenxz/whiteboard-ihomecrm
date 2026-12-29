import { describe,it,expect } from 'vitest';
import { validateProfitPerson, validateSalaryRules, validateShareRows, profitActionErrorMessage, readProfitActionResult } from '../profitFeedback';
describe('phản hồi lợi nhuận',()=>{
 it('không bỏ qua quy tắc hoặc tỷ lệ nhập dở',()=>{
  expect(validateProfitPerson('', '')).toHaveProperty('authUserId');
  expect(validateSalaryRules([{building_ids:[],form:'FIXED',amount:1,percent:0}])).toHaveProperty('rules.0.building_ids');
  expect(validateShareRows([{building_id:'',percent:10},{building_id:'b',percent:101}])).toEqual({'rows.0.building_id':expect.any(String),'rows.1.percent':expect.any(String)});
 });
 it('chỉ ánh xạ business đã xác minh, không lộ lỗi kỹ thuật',()=>{
  expect(profitActionErrorMessage({message:'PROFIT_SOURCE_CONFLICT current snapshots do not match expected hash'},'chốt lợi nhuận')).toContain('thay đổi');
  expect(profitActionErrorMessage({message:'relation private_table does not exist'},'chốt lợi nhuận')).not.toContain('private_table');
 });
 it('không hiện mã phiếu từ trigger, kể cả khi phiếu chi đang cần rà',()=>{
  for (const cau of [
   'Còn 2 phiếu chờ duyệt trong tháng 11/2026 của toà A: PC1, PC2 — duyệt hoặc huỷ trước khi chốt.',
   'Còn 1 phiếu chờ duyệt trong tháng 12/2026 của toà A: PC3 (phiếu chi đang cần rà) — duyệt hoặc huỷ trước khi chốt.',
  ]) {
   const message = profitActionErrorMessage({code:'55000',message:cau},'chốt lợi nhuận');
   expect(message).toContain('Còn phiếu chờ duyệt');
   expect(message).not.toMatch(/PC\d|toà A/);
  }
 });
 it('giữ nguyên hướng dẫn chuyển sang Quyết toán vận hành khi máy chủ chặn mở hoặc đặt lại',()=>{
  const message='Nhà vận hành hộ trong kỳ chỉ xử lý tại Quyết toán vận hành.';
  for(const action of ['mở khóa lợi nhuận','đặt lại lợi nhuận']) {
   expect(profitActionErrorMessage({code:'55000',message}, action)).toBe(message);
  }
 });
 it('kết quả rỗng hoặc sai số lượng không thành công',()=>{
  expect(()=>readProfitActionResult(null,2)).toThrow();
  expect(()=>readProfitActionResult({affected_buildings:0,run_id:'r'},2)).toThrow();
  expect(readProfitActionResult({affected_buildings:2,run_id:'r',idempotent_replay:false},2)).toMatchObject({affected_buildings:2});
 });
});
