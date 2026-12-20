import { describe,it,expect,vi,beforeEach } from 'vitest';
const { rpc, readBonus, push, popup }=vi.hoisted(()=>({rpc:vi.fn(),readBonus:vi.fn(),push:vi.fn(),popup:vi.fn()}));
vi.mock('@/integrations/supabase/client',()=>({supabase:{rpc,functions:{invoke:push},from:()=>({select:()=>({eq:()=>({in:readBonus})})})}}));
vi.mock('sonner',()=>({toast:{custom:popup}}));
vi.mock('@/components/tasks/BonusToast',()=>({default:()=>null,formatBonusK:()=>''}));
import { v5TickFromJob } from '../useV5TickFromJob';
import { awardAndNotifyJobBonus } from '@/lib/salaryBonusNotify';
describe('công việc đã xong nhưng bước thưởng/ngày công chưa xác nhận',()=>{
 beforeEach(()=>{vi.clearAllMocks();rpc.mockReset();push.mockResolvedValue({});});
 it.each([
   ['CANCELLED','SKIPPED',0,0],
   ['PENDING','SKIPPED',1,0],
   ['PENDING','QUEUED',1,0],
   ['PENDING',null,1,0],
 ] as const)('thưởng %s, push %s chỉ hiện popup khi được bật, không đẩy lặp từ web',async(status,state,show,send)=>{
   const rows=[{notif_id:'id',amount:1,content:'test'}];
   rpc.mockResolvedValue({data:rows});
   readBonus.mockResolvedValue({data:[{id:'id',status,push_state:state}]});
   expect(await awardAndNotifyJobBonus('job-1')).toEqual(rows);
   expect(popup).toHaveBeenCalledTimes(show);
   expect(push).toHaveBeenCalledTimes(send);
 });
 it('lỗi RPC fulfilled của chấm công không trở thành false khi caller cần tổng kết',async()=>{
 const error={message:'unknown rpc error'};rpc.mockResolvedValue({data:null,error});
 await expect(v5TickFromJob('job-1',{throwOnError:true})).rejects.toBe(error);
 });
 it('lỗi thưởng không trở thành danh sách rỗng',async()=>{
 const error={message:'permission denied'};rpc.mockResolvedValue({data:null,error});
 await expect(awardAndNotifyJobBonus('job-1',{throwOnError:true})).rejects.toBe(error);
 });
});
