import {it,expect,vi} from 'vitest';
import {NotSentError} from '../beforeWrite';
import {holidayDeleteErrorMessage,salaryJobFeedback,salarySettingsErrorMessage,readSalaryWriteReceipt,loadHolidayPreset} from '../salarySettingsFeedback';
it('tác vụ bỏ qua hoặc lỗi một phần không báo đã chạy tất cả',()=>{
 expect(salaryJobFeedback({ok:true,ran:[{job:'tier',skipped:true}]}).kind).toBe('info');
 expect(salaryJobFeedback({ok:true,ran:[{job:'digest',pushes:3,sent:1},{job:'push_drain',ok:false,error:'private'}]}).kind).toBe('warning');
 expect(salaryJobFeedback({ok:true,ran:[{job:'digest',pushes:3,sent:1}]}).message).not.toContain('đã nhận');
 expect(()=>salaryJobFeedback({ok:true})).toThrow();
});
it.each([
 ['55P03','canceling statement due to lock timeout'],
 ['57014','canceling statement due to statement timeout'],
 ['40P01','deadlock detected'],
])('xóa ngày lễ lúc máy chủ bận (%s): nói rõ chưa xóa và cách làm tiếp, không hướng sang sổ quỹ',(code,message)=>{
 expect(holidayDeleteErrorMessage({code,message,details:null,hint:null}))
  .toBe('Chưa xóa ngày lễ. Máy chủ đang bận. Ngày lễ vẫn còn trong lịch, đợi vài giây rồi xóa lại.');
});
it('xóa ngày lễ mất mạng hoặc thiếu quyền: báo đúng tình trạng, không nhắc sổ quỹ',()=>{
 const lost=holidayDeleteErrorMessage(new TypeError('Failed to fetch'));
 expect(lost).toContain('Chưa xác nhận được kết quả xóa ngày lễ');expect(lost).not.toMatch(/sổ quỹ|giao dịch|vẫn còn trong lịch/);
 expect(holidayDeleteErrorMessage({code:'42501',message:'permission denied'})).toContain('Bạn không có quyền xóa ngày lễ');
});
it('mất mạng trước khi chạy tác vụ: chỉ dặn bấm lại, không kèm lời dặn kiểm tra nhật ký',()=>{
 const error=new NotSentError('chạy tác vụ',new TypeError('Load failed'));
 expect(salarySettingsErrorMessage(error,'chạy tác vụ. Kiểm tra nhật ký trước khi thực hiện tiếp')).toBe(error.message);
});
it('khoản lương cần biên nhận thật',()=>{
 expect(()=>readSalaryWriteReceipt(null,'item_id')).toThrow();
 expect(readSalaryWriteReceipt({item_id:'i1',lap_lai:true},'item_id')).toEqual({id:'i1',replayed:true});
});
it('lễ nạp một phần giữ các ngày đã lưu và báo đúng số, không tự gửi lại',async()=>{
 const add=vi.fn().mockResolvedValueOnce({id:'h1'}).mockRejectedValueOnce(new TypeError('Failed to fetch'));
 const result=await loadHolidayPreset([{d:'2026-01-01',n:'A'},{d:'2026-02-01',n:'B'}],[],add);
 expect(result.completed.map(x=>x.date)).toEqual(['2026-01-01']);expect(result.failed).toHaveLength(1);expect(result.unknown).toBe(true);expect(add).toHaveBeenCalledTimes(2);
});

it('tác vụ thiếu số xác nhận không thành success và số 0 là không có thay đổi',()=>{expect(()=>salaryJobFeedback({ok:true,ran:[{job:'tier',result:{}}]})).toThrow();expect(salaryJobFeedback({ok:true,ran:[{job:'tier',result:{expired_sessions:0}}]}).kind).toBe('info');expect(()=>salaryJobFeedback({ok:true,ran:[{job:'push_drain',batches:-1,settled:-1,outcomes:{}}]})).toThrow();expect(salaryJobFeedback({ok:true,ran:[{job:'push_drain',batches:2,settled:1,outcomes:{SENT:2}}]}).kind).toBe('warning');});

it('drain: NO_DEVICE và DEFERRED không phải lỗi lượt chạy, lỗi khác vẫn cảnh báo',()=>{
 const ok=salaryJobFeedback({ok:true,ran:[{job:'push_drain',batches:2,settled:2,outcomes:{NO_DEVICE:1,DEFERRED:1}}]});
 expect(ok.kind).not.toBe('warning');
 expect(salaryJobFeedback({ok:true,ran:[{job:'push_drain',batches:2,settled:2,outcomes:{NO_DEVICE:1,PROVIDER_ERROR:1}}]}).kind).toBe('warning');
});
