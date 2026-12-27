// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';
const io=vi.hoisted(()=>({from:vi.fn(),invalidate:vi.fn()}));
vi.mock('@tanstack/react-query',()=>({useMutation:(config:unknown)=>config,useQuery:(config:unknown)=>config,useQueryClient:()=>({invalidateQueries:io.invalidate})}));
vi.mock('@/integrations/supabase/client',()=>({supabase:{from:io.from}}));
vi.mock('@/contexts/OrganizationContext',()=>({useOrganization:()=>({selectedOrganizationId:'org-a'})}));
vi.mock('@/lib/authSession',()=>({getSessionUser:async()=>({id:'actor'})}));
vi.mock('sonner',()=>({toast:{error:vi.fn(),success:vi.fn(),info:vi.fn()}}));
import {useCreateRoom,useUpdateRoom,useDeleteRoom,useUpdateRoomStatus} from '../useRooms';
import {toast} from 'sonner';
type Mutation={mutationFn:(input:unknown)=>Promise<unknown>;onSuccess:(data:unknown,input:unknown)=>void;onError:(error:unknown)=>void};
const expected = { id:'r1', building_id:'b1', status:'UNAVAILABLE', updated_at:'2026-01-01T00:00:00Z' };
function writer(result:{data:unknown;error:unknown}){
 const chain={insert:vi.fn(),update:vi.fn(),eq:vi.fn(),is:vi.fn(),select:vi.fn(),single:vi.fn().mockResolvedValue(result),then:(resolve:(v:unknown)=>void)=>resolve(result)};
 for(const method of ['insert','update','eq','is','select'] as const)chain[method].mockReturnValue(chain);
 io.from.mockReturnValue(chain);return chain;
}
beforeEach(()=>{vi.clearAllMocks();localStorage.clear();localStorage.setItem('ihomecrm.selectedOrganizationId','org-a');});
// Đợt 9 (luật 5): tạo căn hộ không giữ dấu nữa. Thiếu biên nhận vẫn là chưa rõ (không báo thành công); lần sau gửi lại ĐÚNG mã
// căn hộ cũ. Trước đợt 9: «create missing receipt blocks retry after remount and keeps safe feedback».
it('create missing receipt stays unknown, keeps safe feedback and the retry after remount re-sends the same client ID',async()=>{
 const chain=writer({data:null,error:null});const input={building_id:'b1',name:'P101'};
 const mutation=useCreateRoom() as unknown as Mutation;
 const error=await mutation.mutationFn(input).catch(e=>e);
 expect(error).toMatchObject({outcome:'unknown'});mutation.onError(error);
 await expect((useCreateRoom() as unknown as Mutation).mutationFn(input)).rejects.toMatchObject({outcome:'unknown'});
 expect(chain.insert).toHaveBeenCalledTimes(2);expect(chain.insert.mock.calls[1][0].id).toBe(chain.insert.mock.calls[0][0].id);
 expect(toast.success).not.toHaveBeenCalled();expect(io.invalidate).toHaveBeenCalled();
 expect(Object.keys(localStorage).filter(key=>key.startsWith('ihome:financial-pending:'))).toEqual([]);
});
it.each([
 ['update',useUpdateRoom,{id:'r1',updates:{name:'P101'}}],
 ['status',useUpdateRoomStatus,{expected,status:'AVAILABLE'}],
 ['delete',useDeleteRoom,'r1'],
])('%s needs the exact room ID before success',async(_name,hook,input)=>{
 const chain=writer({data:{id:'another',name:'P101',status:'AVAILABLE'},error:null});
 await expect((hook() as unknown as Mutation).mutationFn(input)).rejects.toMatchObject({outcome:'unknown'});
 expect(chain.select).toHaveBeenCalled();expect(toast.success).not.toHaveBeenCalled();
});
it('delete no-row response is not success',async()=>{
 writer({data:null,error:null});await expect((useDeleteRoom() as unknown as Mutation).mutationFn('r1')).rejects.toMatchObject({outcome:'unknown'});
});
it('gắn phiên bản và phạm vi vào UPDATE, không ghi đè khi 0 hàng khớp', async () => {
 const chain=writer({data:null,error:{code:'PGRST116'}});
 await expect((useUpdateRoomStatus() as unknown as Mutation).mutationFn({expected,status:'AVAILABLE'})).rejects.toMatchObject({outcome:'failure'});
 expect(chain.eq.mock.calls).toEqual([['id','r1'],['organization_id','org-a'],['building_id','b1'],['updated_at',expected.updated_at],['status','UNAVAILABLE']]);
 expect(chain.is).toHaveBeenCalledWith('deleted_at',null);
});
it.each(['OCCUPIED','RESERVED','MAINTENANCE'])('không dùng công tắc để bỏ %s', async status=>{
 const chain=writer({data:null,error:null});
 await expect((useUpdateRoomStatus() as unknown as Mutation).mutationFn({expected:{...expected,status},status:'AVAILABLE'})).rejects.toMatchObject({outcome:'failure'});
 expect(chain.update).not.toHaveBeenCalled();
});
it('status receipt must show requested status',async()=>{
 writer({data:{id:'r1',name:'P101',status:'UNAVAILABLE'},error:null});
 await expect((useUpdateRoomStatus() as unknown as Mutation).mutationFn({expected,status:'AVAILABLE'})).rejects.toMatchObject({outcome:'unknown'});
});
it('success and failure are emitted once by the hook with context and no SQL text',async()=>{
 writer({data:{id:'r1',name:'P101'},error:null});const mutation=useCreateRoom() as unknown as Mutation;
 const result=await mutation.mutationFn({building_id:'b1',name:'P101'});mutation.onSuccess(result,{});
 expect(toast.success).toHaveBeenCalledTimes(1);expect(vi.mocked(toast.success).mock.calls[0][0]).toContain('P101');
 const error={code:'42501',message:'raw SQL internal'};writer({data:null,error});
 const deletion=useDeleteRoom() as unknown as Mutation;await expect(deletion.mutationFn('r1')).rejects.toBe(error);
 expect(toast.error).not.toHaveBeenCalled();deletion.onError(error);expect(toast.error).toHaveBeenCalledTimes(1);
 expect(JSON.stringify(vi.mocked(toast.error).mock.calls)).not.toContain('raw SQL');
});
