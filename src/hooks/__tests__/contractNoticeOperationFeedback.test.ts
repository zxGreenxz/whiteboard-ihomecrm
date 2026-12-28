// @vitest-environment jsdom
import {beforeEach,expect,it,vi} from 'vitest';
const id=(n:number)=>`00000000-0000-4000-8000-${n.toString().padStart(12,'0')}`;
const h=vi.hoisted(()=>({rpc:vi.fn(),extensions:[] as {created_at:string;rent_effective_from:string;rent_effective_month:string}[],responses:[] as (()=>{data:unknown;error:unknown})[],org:'00000000-0000-4000-8000-000000000001',toast:{success:vi.fn(),error:vi.fn()},reads:[] as string[]}));
vi.mock('react',async original=>({...await original<typeof import('react')>(),useRef:(current:unknown)=>({current})}));
vi.mock('@tanstack/react-query',()=>({useMutation:(options:unknown)=>options,useQueryClient:()=>({invalidateQueries:vi.fn()})}));
vi.mock('@/contexts/OrganizationContext',()=>({useOrganization:()=>({selectedOrganizationId:h.org})}));
vi.mock('@/lib/authSession',()=>({getSessionUser:async()=>({id:'actor'})}));
vi.mock('sonner',()=>({toast:h.toast}));
vi.mock('@/integrations/supabase/client',()=>({supabase:{rpc:h.rpc,from:(table:string)=>{
  h.reads.push(table);
  const builder:Record<string,unknown>={};
  for(const method of ['select','eq','maybeSingle']) builder[method]=()=>builder;
  let extensions = [...h.extensions];
  builder.order = (key:string, options:{ascending:boolean}) => {
    if (key === 'created_at') extensions.sort((a,b) => (options.ascending ? 1 : -1) * a.created_at.localeCompare(b.created_at));
    return builder;
  };
  builder.limit = (n:number) => { extensions = extensions.slice(0,n); return builder; };
  builder.then = (resolve:(result:unknown)=>void) => {
    if (table === 'contract_extensions' && h.extensions.length) {
      return Promise.resolve(extensions.length === 1 ? {data:extensions[0],error:null} : {data:null,error:{code:'PGRST116'}}).then(resolve);
    }
    return Promise.resolve(h.responses.shift()?.()??{data:null,error:null}).then(resolve);
  };
  return builder;
}}}));
import {useRenewContract,useTransferRoom} from '../useContractOperations';
import {FinancialWorkflowError} from '@/lib/financialWorkflow';
import {financialPending} from '@/lib/financialPending';
const renew={contractId:id(2),expectedUpdatedAt:'2026-09-28T00:00:00Z',requestId:id(3),newEndDate:'2027-12-31',newRentPrice:100,newDeposit:200,noticeChoice:'KEEP' as const};
const transfer={contractId:id(2),expectedUpdatedAt:'2026-09-28T00:00:00Z',requestId:id(3),newRoomId:id(4),transferDate:'2026-10-01',newRentPrice:100,newDeposit:200,quoteKey:'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'};
const useNoticeOptions=(action:'renew'|'transfer')=>{const renewOptions=useRenewContract();const transferOptions=useTransferRoom();return (action==='renew'?renewOptions:transferOptions) as unknown as {mutationFn:(input:unknown)=>Promise<unknown>;onSuccess:(result:unknown,input:unknown)=>void;onError:(error:unknown)=>void};};
const input=(action:'renew'|'transfer')=>action==='renew'?renew:transfer;
const core=(action:'renew'|'transfer')=>({id:id(2),organization_id:id(1),contract_number:'HĐ26-009',status:'ACTIVE',end_date:'2027-12-31',rent_price:100,total_deposit:200,room_id:id(4),room:{id:id(4),name:'P203'},expected_move_out_date:action==='renew'?'2026-11-01':null});
const event=(action:'renew'|'transfer')=>({id:id(5),organization_id:id(1),contract_id:id(2),result_contract_id:id(2),request_id:h.rpc.mock.calls[0][1].p_request_id,operation:action==='renew'?'RENEW':'TRANSFER_ROOM',notice_choice:action==='renew'?'KEEP':'CANCEL',previous_notice_date:'2026-11-01',expected_updated_at:'2026-09-28T00:00:00Z'});
beforeEach(()=>{localStorage.clear();h.org=id(1);h.rpc.mockReset();h.responses=[];h.reads=[];h.extensions=[];h.toast.success.mockReset();h.toast.error.mockReset();});
it.each(['renew','transfer'] as const)('B16 %s does not succeed from a null RPC receipt',async action=>{h.rpc.mockResolvedValue({data:null,error:null});await expect(useNoticeOptions(action).mutationFn(input(action))).rejects.toBeInstanceOf(FinancialWorkflowError);});
// Đợt 6: gia hạn tách khỏi dấu chung `contract-notice-transition` (chuyển phòng vẫn ở đó tới đợt 7). Chuyển phòng kẹt vẫn chặn
// gia hạn đúng hợp đồng đó (qua `legacy`); gia hạn kẹt không còn chặn chuyển phòng (máy chủ còn so `expected_updated_at`).
it('B16 transfer retains the positive contract ID if the authoritative read fails and blocks a renewal after remount',async()=>{
 h.rpc.mockResolvedValue({data:id(2),error:null});h.responses=[()=>({data:null,error:{code:'42501',message:'denied'}})];
 await expect(useNoticeOptions('transfer').mutationFn(input('transfer'))).rejects.toMatchObject({outcome:'partial',completed:expect.arrayContaining([expect.objectContaining({id:id(2)})])});
 h.org=id(9);await expect(useNoticeOptions('renew').mutationFn(input('renew'))).rejects.toBeInstanceOf(FinancialWorkflowError);expect(h.rpc).toHaveBeenCalledTimes(1);
});
it('B16 renew retains the positive contract ID if the authoritative read fails; the next renewal reads the request event instead of writing again',async()=>{
 h.rpc.mockResolvedValue({data:id(2),error:null});h.responses=[()=>({data:null,error:{code:'42501',message:'denied'}})];
 await expect(useNoticeOptions('renew').mutationFn(input('renew'))).rejects.toMatchObject({outcome:'partial',completed:expect.arrayContaining([expect.objectContaining({id:id(2)})])});
 expect(financialPending.read({namespace:'contract-renew',userId:'actor',organizationId:'actor-scope',businessKey:id(2)})?.completedIds).toContain(id(2));
 h.responses=[()=>({data:{id:id(5)},error:null}),()=>({data:core('renew'),error:null}),()=>({data:event('renew'),error:null})];
 await expect(useNoticeOptions('renew').mutationFn(input('renew'))).resolves.toMatchObject({contractId:id(2)});
 expect(h.rpc).toHaveBeenCalledTimes(1);
 expect(financialPending.read({namespace:'contract-renew',userId:'actor',organizationId:'actor-scope',businessKey:id(2)})).toBeNull();
});
it.each(['renew','transfer'] as const)('B16 %s confirms exact core and request event, then reports the contract and actual date/room',async action=>{
 h.rpc.mockResolvedValue({data:id(2),error:null});h.responses=[()=>({data:core(action),error:null}),()=>({data:event(action),error:null})];
 const hook=useNoticeOptions(action);const result=await hook.mutationFn(input(action));expect(result).toMatchObject({contractId:id(2),contractNumber:'HĐ26-009'});hook.onSuccess(result,input(action));
 expect(h.toast.success.mock.calls[0][0]).toContain('HĐ26-009');expect(h.toast.success.mock.calls[0][0]).toContain(action==='renew'?'31/12/2027':'P203');
 expect(h.reads).toEqual(['contracts','contract_notice_transition_events']);
 expect(h.rpc.mock.calls[0][1].p_request_id).not.toBe(id(3));expect(financialPending.read({namespace:action==='renew'?'contract-renew':'contract-notice-transition',userId:'actor',organizationId:'actor-scope',businessKey:id(2)})).toBeNull();
});
it.each(['renew','transfer'] as const)('B16 %s cannot accept a current contract without the matching request event',async action=>{
 h.rpc.mockResolvedValue({data:id(2),error:null});h.responses=[()=>({data:core(action),error:null}),()=>({data:null,error:null})];await expect(useNoticeOptions(action).mutationFn(input(action))).rejects.toMatchObject({outcome:'partial'});
});
it.each(['renew','transfer'] as const)('B16 %s cannot accept a mismatched requested field',async action=>{
 h.rpc.mockResolvedValue({data:id(2),error:null});h.responses=[()=>({data:{...core(action),...(action==='renew'?{end_date:'2026-12-31'}:{room_id:id(7)})},error:null}),()=>({data:event(action),error:null})];await expect(useNoticeOptions(action).mutationFn(input(action))).rejects.toMatchObject({outcome:'partial'});
});

it.each([
  [{code:'42501', message:'Phòng mới thuộc toà khác — chuyển phòng chỉ trong cùng một toà. Muốn đổi toà thì thanh lý hợp đồng rồi tạo hợp đồng mới.'}, /thanh lý/i],
  [{code:'42501', message:'Không có quyền thao tác hợp đồng tại tòa nhà này'}, /không đủ quyền/i],
  [{code:'P0001', message:'Phòng mới đã có hợp đồng đang hiệu lực'}, /chọn phòng khác/i],
  [{code:'55000', message:'Phòng mới không còn trống'}, /chọn phòng khác/i],
  [{code:'55000', message:'Hóa đơn có làm tròn hoặc cấn trừ credit đang hiệu lực; đảo giao dịch trong Lịch sử thanh toán trước khi điều chỉnh'}, /Lịch sử thanh toán hoàn tác lần thu đó, chuyển phòng, rồi thu lại/],
  [{code:'55000', message:'Nợ đã chuyển sang hóa đơn sau; cần tất toán hoặc xử lý hóa đơn sau trước khi điều chỉnh'}, /Huỷ hoá đơn tháng sau, chuyển phòng, rồi lập lại/],
  [{code:'PT409', message:'Hợp đồng đã thay đổi; vui lòng tải lại trước khi tiếp tục'}, /hợp đồng đã thay đổi/i],
  [{code:'22023', message:'Ngày chuyển phải sau lần chuyển phòng gần nhất'}, /sau lần chuyển gần nhất/i],
] as const)('chuyển phòng phản hồi đúng nguyên nhân máy chủ trả về (%#)', async (error, expected) => {
  h.rpc.mockResolvedValue({data:null,error});
  const hook = useNoticeOptions('transfer');
  await expect(hook.mutationFn(transfer)).rejects.toEqual(error);
  hook.onError(error);
  expect(h.toast.error.mock.calls.flat().join(' ')).toMatch(expected);
  expect(h.toast.success).not.toHaveBeenCalled();
});

it('báo cần đối chiếu khi đã có mã hợp đồng nhưng chưa đọc được biên nhận', async () => {
  const hook = useNoticeOptions('transfer');
  h.rpc.mockResolvedValue({data:id(2),error:null});
  h.responses = [() => ({data:null,error:{code:'42501',message:'denied'}})];
  const error = await hook.mutationFn(transfer).catch(cause => cause);
  expect(error).toMatchObject({outcome:'partial'});
  hook.onError(error);
  expect(h.toast.error).toHaveBeenCalledWith(expect.stringMatching(/đối chiếu/i));
  expect(h.toast.error.mock.calls[0][0]).not.toMatch(/^Chưa chuyển phòng/);
});

// Đợt 7: không còn nút «Kiểm tra kết quả» riêng; lần bấm Chuyển phòng kế tiếp tự đọc sự kiện theo mã của dấu.
it('chỉ đọc lại biên nhận sau lỗi xác nhận và giữ request id, không gửi writer lần hai', async () => {
  const hook = useNoticeOptions('transfer');
  h.rpc.mockResolvedValue({data:id(2),error:null});
  h.responses = [() => ({data:null,error:{code:'42501',message:'denied'}})];
  await expect(hook.mutationFn(transfer)).rejects.toMatchObject({outcome:'partial'});
  h.responses = [() => ({data:{id:id(5),operation:'TRANSFER_ROOM',result_contract_id:id(2)},error:null}),() => ({data:core('transfer'),error:null}),() => ({data:event('transfer'),error:null})];
  await expect(hook.mutationFn(transfer)).resolves.toMatchObject({contractId:id(2)});
  expect(h.rpc).toHaveBeenCalledTimes(1);
  expect(h.rpc.mock.calls[0][0]).toBe('transfer_room_with_notice_v2');
  expect(h.rpc.mock.calls[0][1]).toMatchObject({p_new_deposit:200,p_quote_key:'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'});
  expect(financialPending.read({namespace:'contract-notice-transition',userId:'actor',organizationId:'actor-scope',businessKey:id(2)})).toBeNull();
});

it('không báo thành công nếu giá trị cọc thực đọc của hợp đồng chưa khớp', async () => {
  const hook = useNoticeOptions('transfer');
  h.rpc.mockResolvedValue({data:id(2),error:null});
  h.responses = [() => ({data:{ ...core('transfer'), total_deposit: 0 },error:null}),() => ({data:event('transfer'),error:null})];
  await expect(hook.mutationFn(transfer)).rejects.toMatchObject({outcome:'partial'});
});

it('v2 chưa có thì báo rõ, giữ cùng khoá khi thử lại và không gọi v1', async () => {
  const changed = {...renew, rentEffectiveFrom:'2027-03-06',rentEffectiveMonth:'2027-03'};
  h.rpc.mockResolvedValueOnce({data:null,error:{code:'PGRST202'}}).mockResolvedValueOnce({data:id(2),error:null});
  const hook=useNoticeOptions('renew');
  await expect(hook.mutationFn(changed)).rejects.toThrow('Máy chủ chưa cập nhật phần ngày áp giá mới. Chưa gia hạn, thử lại sau.');
  h.responses=[()=>({data:core('renew'),error:null}),()=>({data:event('renew'),error:null}),()=>({data:{rent_effective_from:'2027-03-06',rent_effective_month:'2027-03'},error:null})];
  await expect(hook.mutationFn(changed)).resolves.toMatchObject({contractId:id(2)});
  expect(h.rpc.mock.calls.map(([name])=>name)).toEqual(['renew_contract_with_notice_v2','renew_contract_with_notice_v2']);
  expect(h.rpc.mock.calls[0][1]).toMatchObject({p_rent_effective_from:'2027-03-06',p_rent_effective_month:'2027-03',p_request_id:changed.requestId});
  expect(h.rpc.mock.calls[1][1]).toEqual(h.rpc.mock.calls[0][1]);
});
it('hai lần gia hạn trùng ngày kết thúc thì xác minh đúng dòng mới nhất', async () => {
  h.rpc.mockResolvedValue({data:id(2),error:null});
  h.responses=[()=>({data:core('renew'),error:null}),()=>({data:event('renew'),error:null})];
  h.extensions=[
    {created_at:'2027-02-01T10:00:00Z',rent_effective_from:'2027-04-01',rent_effective_month:'2027-04'},
    {created_at:'2027-02-02T10:00:00Z',rent_effective_from:'2027-03-06',rent_effective_month:'2027-03'},
  ];
  await expect(useNoticeOptions('renew').mutationFn({...renew,rentEffectiveFrom:'2027-03-06',rentEffectiveMonth:'2027-03'})).resolves.toMatchObject({contractId:id(2)});
});

it('ngày áp giá trên biên nhận khác ngày gửi thì chưa xác nhận thành công', async () => {
  h.rpc.mockResolvedValue({data:id(2),error:null});
  h.responses=[()=>({data:core('renew'),error:null}),()=>({data:event('renew'),error:null}),()=>({data:{rent_effective_from:'2027-03-01',rent_effective_month:'2027-03'},error:null})];
  await expect(useNoticeOptions('renew').mutationFn({...renew,rentEffectiveFrom:'2027-03-06',rentEffectiveMonth:'2027-03'})).rejects.toMatchObject({outcome:'partial'});
});
