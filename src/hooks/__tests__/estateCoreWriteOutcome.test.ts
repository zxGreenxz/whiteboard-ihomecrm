// @vitest-environment jsdom
import {beforeEach,expect,it,vi} from 'vitest';
const io=vi.hoisted(()=>({from:vi.fn(),invalidate:vi.fn(),rpc:vi.fn()}));
vi.mock('@tanstack/react-query',()=>({useMutation:(config:unknown)=>config,useQuery:(config:unknown)=>config,useQueryClient:()=>({invalidateQueries:io.invalidate})}));
vi.mock('@/integrations/supabase/client',()=>({supabase:{from:io.from,rpc:io.rpc}}));
vi.mock('@/contexts/OrganizationContext',()=>({useOrganization:()=>({selectedOrganizationId:'org-a'})}));
vi.mock('@/lib/authSession',()=>({getSessionUser:async()=>({id:'actor'})}));
vi.mock('sonner',()=>({toast:{error:vi.fn(),success:vi.fn(),info:vi.fn()}}));
import {useCreateCustomer,useUpdateCustomer,useDeleteCustomer} from '../useCustomers';
import {useCreateBuilding,useUpdateBuilding,useUpdateBuildingStatus} from '../useBuildings';
type Mutation={mutationFn:(input:unknown)=>Promise<unknown>};
function chain(result:{data:unknown;error:unknown}){
 const writer={insert:vi.fn(),update:vi.fn(),eq:vi.fn(),is:vi.fn(),in:vi.fn(),select:vi.fn(),single:vi.fn().mockResolvedValue(result),then:(resolve:(v:unknown)=>void)=>resolve(result)};
 for(const method of ['insert','update','eq','is','in','select'] as const)writer[method].mockReturnValue(writer);return writer;
}
beforeEach(()=>{vi.clearAllMocks();io.from.mockReset();localStorage.clear();localStorage.setItem('ihomecrm.selectedOrganizationId','org-a');});
it('new customer without a contract is a walk-in, not an asserted current renter',async()=>{
 const core=chain({data:{id:'c1',full_name:'An',status_v2:'WALK_IN'},error:null});io.from.mockReturnValue(core);
 await (useCreateCustomer() as unknown as Mutation).mutationFn({full_name:'An',phone:'0900000000'});
 expect(core.insert).toHaveBeenCalledWith(expect.objectContaining({status_v2:'WALK_IN',organization_id:'org-a'}));
 expect(io.from).toHaveBeenCalledTimes(1);
});
// Đợt 9 (luật 5): tạo tòa không còn giữ dấu chặn lần sau. Thiếu biên nhận vẫn là chưa rõ (hàng rào giữ nguyên); lần sau gửi lại
// ĐÚNG mã tòa cũ (khoá chính chặn tòa thứ hai). Trước đợt 9: «building create needs an ID and blocks uncertain repeat across remount».
// Đợt 1b (06/12/2026): tạo tòa bắt buộc «Khu vực (quận cũ)» ở lớp ghi ⇒ đầu vào thử phải có `district`.
it.each([['building',useCreateBuilding,{name:'Tòa A',district:'Quận Gò Vấp'}]])('%s create needs an ID and repeats the uncertain create with the same client ID across remount',async(_label,hook,input)=>{
 const writer=chain({data:null,error:null});io.from.mockReturnValue(writer);
 await expect((hook() as unknown as Mutation).mutationFn(input)).rejects.toMatchObject({outcome:'unknown'});
 await expect((hook() as unknown as Mutation).mutationFn(input)).rejects.toMatchObject({outcome:'unknown'});
 expect(writer.insert).toHaveBeenCalledTimes(2);
 expect(writer.insert.mock.calls[1][0].id).toBe(writer.insert.mock.calls[0][0].id);
 expect(Object.keys(localStorage).filter(key=>key.startsWith('ihome:financial-pending:'))).toEqual([]);
});
// Đợt 1b: tạo nhanh / thiết lập ban đầu từng ghi `district` rỗng (toà rơi khỏi bộ lọc link phòng trống). Lớp ghi từ chối rõ
// trước khi chạm database; sửa một phần không gửi `district` thì không bị chặn.
it('building create/update refuses an empty Khu vực before any database call',async()=>{
 const {BuildingDistrictMissingError}=await import('@/lib/buildingDistrict');
 const create=useCreateBuilding() as unknown as Mutation;
 for(const district of [undefined,'','   '])
  await expect(create.mutationFn({name:'Tòa A',district})).rejects.toBeInstanceOf(BuildingDistrictMissingError);
 await expect((useUpdateBuilding() as unknown as Mutation).mutationFn({id:'b1',updates:{name:'Tòa A',district:' '}})).rejects.toBeInstanceOf(BuildingDistrictMissingError);
 expect(io.from).not.toHaveBeenCalled();
 const writer=chain({data:{id:'b1'},error:null});io.from.mockReturnValue(writer);
 await (useUpdateBuilding() as unknown as Mutation).mutationFn({id:'b1',updates:{public_contact_name:'An'}});
 expect(writer.update).toHaveBeenCalledWith({public_contact_name:'An'});
});
// Đợt 4: tạo khách không còn khoá chung. Thiếu biên nhận vẫn là chưa rõ; lần sau gửi lại ĐÚNG mã khách cũ (khoá chính
// chặn khách thứ hai) thay vì bị chặn mãi.
it('customer create needs an ID and repeats the uncertain create with the same client ID across remount',async()=>{
 const writer=chain({data:null,error:null});io.from.mockReturnValue(writer);
 const input={full_name:'An',phone:'0900000000'};
 await expect((useCreateCustomer() as unknown as Mutation).mutationFn(input)).rejects.toMatchObject({outcome:'unknown'});
 await expect((useCreateCustomer() as unknown as Mutation).mutationFn(input)).rejects.toMatchObject({outcome:'unknown'});
 expect(writer.insert).toHaveBeenCalledTimes(2);
 expect(writer.insert.mock.calls[1][0].id).toBe(writer.insert.mock.calls[0][0].id);
});
it.each([['customer',useUpdateCustomer,{id:'c1',data:{full_name:'An'}}],['building',useUpdateBuilding,{id:'b1',updates:{name:'Tòa A'}}],['building status',useUpdateBuildingStatus,{id:'b1',status:'ACTIVE'}]])('%s update needs exact target ID',async(_label,hook,input)=>{
 io.from.mockReturnValue(chain({data:{id:'other',status:'ACTIVE'},error:null}));
 await expect((hook() as unknown as Mutation).mutationFn(input)).rejects.toMatchObject({outcome:'unknown'});
});
// Đợt 4 (plan: «Bước lưu xe hỏng: khách đã tạo, báo chưa lưu được xe, không giữ dấu»): kết quả vẫn mang mã khách đã
// tạo, nhưng không còn dấu chặn lần tạo khách sau.
it('customer vehicle partial preserves core receipt without keeping a pending marker',async()=>{
 const core=chain({data:{id:'c1',full_name:'An'},error:null});const vehicles=chain({data:null,error:{code:'42501',message:'raw SQL'}});
 io.from.mockImplementation(table=>table==='customers'?core:vehicles);
 const input={full_name:'An',phone:'0900000000',vehicles:[{vehicle_type:'MOTORBIKE',license_plate:'59A1'}]};
 const result=await (useCreateCustomer() as unknown as Mutation).mutationFn(input);
 expect(result).toMatchObject({customer:{id:'c1'},vehicleError:{outcome:'partial',completed:[{id:'c1'}]}});
 expect(Object.keys(localStorage).filter(key=>key.startsWith('ihome:financial-pending:'))).toEqual([]);
 await (useCreateCustomer() as unknown as Mutation).mutationFn({full_name:'Bình',phone:'0900000009'});expect(core.insert).toHaveBeenCalledTimes(2);
});
it('customer vehicle read null never removes old rows',async()=>{
 const core=chain({data:{id:'c1',full_name:'An'},error:null});const vehicles=chain({data:null,error:null});io.from.mockImplementation(table=>table==='customers'?core:vehicles);
 const result=await (useUpdateCustomer() as unknown as Mutation).mutationFn({id:'c1',data:{full_name:'An',vehicles:[]}});
 expect(result).toMatchObject({customer:{id:'c1'},vehicleError:{outcome:'partial'}});expect(vehicles.update).not.toHaveBeenCalled();
});
// Đợt 8 (luật 5): sửa khách không giữ dấu nữa; bước đã xong (gỡ xe cũ) vẫn nằm trong kết quả «xe chưa xong» để báo mã.
it('customer main removal remains completed when adding vehicles fails, without a pending marker',async()=>{
 const core=chain({data:{id:'c1',full_name:'An'},error:null});
 const vehicles=chain({data:[{id:'old'}],error:null});vehicles.insert.mockReturnValue({select:vi.fn().mockResolvedValue({data:null,error:{code:'42501',message:'raw SQL'}})});
 io.from.mockImplementation(table=>table==='customers'?core:vehicles);
 const result=await (useUpdateCustomer() as unknown as Mutation).mutationFn({id:'c1',data:{full_name:'An',vehicles:[{vehicle_type:'MOTORBIKE',license_plate:'59A1'}]}}) as {vehicleError:{completed:{id:string}[]}};
 expect(result).toMatchObject({customer:{id:'c1'},vehicleError:{outcome:'partial'}});expect(vehicles.update).toHaveBeenCalledOnce();expect(vehicles.update.mock.invocationCallOrder[0]).toBeLessThan(vehicles.insert.mock.invocationCallOrder[0]);
 expect(result.vehicleError.completed.map(step=>step.id)).toEqual(expect.arrayContaining(['c1','old']));
 expect(Object.keys(localStorage).filter(key=>key.startsWith('ihome:financial-pending:'))).toEqual([]);
});

it('invalid vehicle type is rejected before saving any customer core',async()=>{
 const core=chain({data:{id:'c1',full_name:'An'},error:null});io.from.mockReturnValue(core);
 await expect((useCreateCustomer() as unknown as Mutation).mutationFn({full_name:'An',phone:'0900000000',vehicles:[{vehicle_type:'UNKNOWN',license_plate:'59A1'}]})).rejects.toThrow('Loại phương tiện');
 expect(io.from).not.toHaveBeenCalled();
});
it('customer delete null links stop before RPC',async()=>{const read=chain({data:null,error:null});Object.assign(read,{maybeSingle:vi.fn().mockResolvedValue({data:{id:'c1',deleted_at:null},error:null})});io.from.mockReturnValue(read);await expect((useDeleteCustomer() as unknown as Mutation).mutationFn('c1')).rejects.toThrow('Chưa tải đủ liên kết hợp đồng');expect(io.rpc).not.toHaveBeenCalled();});
it('customer delete needs a positively deleted row after the void RPC',async()=>{io.rpc.mockResolvedValue({data:null,error:null});const state=chain({data:null,error:null});Object.assign(state,{maybeSingle:vi.fn().mockResolvedValue({data:{id:'c1',deleted_at:null},error:null})});const read=chain({data:[],error:null});const confirmation=chain({data:null,error:null});Object.assign(confirmation,{maybeSingle:vi.fn().mockResolvedValue({data:null,error:null})});io.from.mockReturnValueOnce(state).mockReturnValueOnce(read).mockReturnValue(confirmation);await expect((useDeleteCustomer() as unknown as Mutation).mutationFn('c1')).rejects.toMatchObject({outcome:'unknown'});});

// Đợt 8 (luật 5, cách C): xoá mềm theo mã lặp lại được (hàm xoá chỉ xoá khách còn sống). Kết quả chưa rõ không giữ dấu;
// bấm lại đọc trạng thái trước, chưa xoá thì gửi lại.
it('uncertain customer delete is repeatable after hook remount: no marker, the soft delete is sent again',async()=>{
 const read=chain({data:[],error:null});Object.assign(read,{maybeSingle:vi.fn().mockResolvedValue({data:null,error:null})});io.from.mockReturnValue(read);io.rpc.mockResolvedValue({data:null,error:null});
 await expect((useDeleteCustomer() as unknown as Mutation).mutationFn('c1')).rejects.toMatchObject({outcome:'unknown'});
 expect(Object.keys(localStorage).filter(key=>key.startsWith('ihome:financial-pending:'))).toEqual([]);
 await expect((useDeleteCustomer() as unknown as Mutation).mutationFn('c1')).rejects.toMatchObject({outcome:'unknown'});expect(io.rpc).toHaveBeenCalledTimes(2);
});

it('customer delete retry reads the deleted state first and does not call the RPC again',async()=>{
 const read=chain({data:[],error:null});const receipt=vi.fn().mockResolvedValueOnce({data:{id:'c1',deleted_at:null},error:null}).mockResolvedValueOnce({data:null,error:null}).mockResolvedValue({data:{id:'c1',deleted_at:'2026-09-30T04:00:00Z'},error:null});Object.assign(read,{maybeSingle:receipt});io.from.mockReturnValue(read);io.rpc.mockResolvedValue({data:null,error:null});
 await expect((useDeleteCustomer() as unknown as Mutation).mutationFn('c1')).rejects.toMatchObject({outcome:'unknown'});
 await expect((useDeleteCustomer() as unknown as Mutation).mutationFn('c1')).resolves.toMatchObject({id:'c1',alreadyDeleted:true});expect(io.rpc).toHaveBeenCalledTimes(1);
});

it('customer vehicle writer follows main remove-update-insert and original filters',async()=>{
 const core=chain({data:{id:'c1',full_name:'An'},error:null}),read=chain({data:[{id:'old'},{id:'kept'}],error:null}),removed=chain({data:[{id:'old'}],error:null}),updated=chain({data:{id:'kept'},error:null}),added=chain({data:[{id:'new'}],error:null});io.from.mockReturnValueOnce(core).mockReturnValueOnce(read).mockReturnValueOnce(removed).mockReturnValueOnce(updated).mockReturnValue(added);
 const result=await (useUpdateCustomer() as unknown as Mutation).mutationFn({id:'c1',data:{full_name:'An',vehicles:[{id:'kept',vehicle_type:'MOTORBIKE',license_plate:'59-kept'},{vehicle_type:'CAR',license_plate:'59-new'}]}});
 expect(result).toMatchObject({customer:{id:'c1'}});expect(result).not.toHaveProperty('vehicleError');
 expect(removed.in).toHaveBeenCalledWith('id',['old']);expect(removed.eq).not.toHaveBeenCalled();expect(updated.eq.mock.calls).toEqual([['id','kept']]);
 expect(removed.update.mock.invocationCallOrder[0]).toBeLessThan(updated.update.mock.invocationCallOrder[0]);expect(updated.update.mock.invocationCallOrder[0]).toBeLessThan(added.insert.mock.invocationCallOrder[0]);
});
