import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useConfirmContractReturn,useContractExitCase,useContractExitCases,useFinalizeContractExitCase,useUpdateContractExitKind } from '../useContractExitCases';
import type { ConfirmContractReturnInput, FinalizeContractExitCaseInput, UpdateContractExitKindInput } from '@/lib/contractExitCases';

const mocks=vi.hoisted(()=>({
  org:'00000000-0000-4000-8000-000000000001' as string|null,
  rpc:vi.fn(),invalidate:vi.fn(),error:vi.fn(),success:vi.fn(),meter:vi.fn(),
}));
vi.mock('@/lib/meter-capture/service',()=>({exitWithMeterSources:mocks.meter}));
vi.mock('@/contexts/OrganizationContext',()=>({useOrganization:()=>({selectedOrganizationId:mocks.org})}));
vi.mock('@/integrations/supabase/client',()=>({supabase:{rpc:mocks.rpc}}));
vi.mock('sonner',()=>({toast:{error:mocks.error,success:mocks.success}}));
vi.mock('@tanstack/react-query',()=>({useQuery:(options:unknown)=>options,useMutation:(options:unknown)=>options,useQueryClient:()=>({invalidateQueries:mocks.invalidate})}));
const id='00000000-0000-4000-8000-000000000002';
const row={id,organization_id:'00000000-0000-4000-8000-000000000001',building_id:id,contract_id:id,room_at_handover_id:id,actual_move_out_on:'2026-09-28',initial_kind:'EARLY_RETURN',current_kind:'EARLY_RETURN',settlement_mode:'DEFERRED',state:'PENDING',version:1,created_at:'2026-09-28T00:00:00Z',updated_at:'2026-09-28T00:00:00Z',settlement_result:null,kind_history:[]};
interface QueryOptions {enabled:boolean;retry:boolean;queryFn:()=>Promise<unknown>}
interface MutationOptions<T> {retry:boolean;mutationFn:(input:T)=>Promise<unknown>;onError:(error:unknown)=>unknown;onSuccess:(result:unknown)=>Promise<void>}
beforeEach(()=>{vi.clearAllMocks();mocks.org=row.organization_id;mocks.rpc.mockResolvedValue({data:row,error:null});});
describe('selected organization at the exit-case hook boundary',()=>{
  it('injects selected org into reads and disables absent case/organization without retries',async()=>{
    mocks.rpc.mockResolvedValueOnce({data:{items:[row],total:1,limit:1,offset:0},error:null});
    const list=useContractExitCases({contractId:id,limit:1}) as unknown as QueryOptions;
    await list.queryFn();expect(mocks.rpc).toHaveBeenLastCalledWith('list_contract_exit_cases_v1',expect.objectContaining({p_organization_id:row.organization_id,p_contract_id:id,p_limit:1}));
    const detail=useContractExitCase(id) as unknown as QueryOptions;
    await detail.queryFn();expect(mocks.rpc).toHaveBeenLastCalledWith('get_contract_exit_case_v1',{p_organization_id:row.organization_id,p_case_id:id});
    expect(detail.retry).toBe(false);expect((useContractExitCase(null) as unknown as QueryOptions).enabled).toBe(false);
    mocks.org=null;expect((useContractExitCases() as unknown as QueryOptions).enabled).toBe(false);
  });
  it('injects the selected org into all mutation DTOs and distinguishes pending/finalized success',async()=>{
    const confirm=useConfirmContractReturn() as unknown as MutationOptions<ConfirmContractReturnInput>;
    await confirm.mutationFn({contractId:id,expectedContractUpdatedAt:'2026-09-27T00:00:00Z',idempotencyKey:'return-key-0001',actualMoveOutOn:'2026-09-28',initialKind:'EARLY_RETURN',settlementMode:'DEFERRED',returnNote:'Khách chuyển nhà.',earlyTerms:{earlyReason:'LANDLORD_AGREEMENT'}});
    expect(mocks.rpc).toHaveBeenLastCalledWith('confirm_contract_return_v2',expect.objectContaining({p_organization_id:row.organization_id,p_settlement:null,p_return_note:'Khách chuyển nhà.',p_early_terms:{early_reason:'LANDLORD_AGREEMENT'}}));
    await confirm.onSuccess(row);expect(mocks.success).toHaveBeenLastCalledWith('Đã trả phòng • Chờ quyết toán');
    const finalize=useFinalizeContractExitCase() as unknown as MutationOptions<FinalizeContractExitCaseInput>;
    await finalize.mutationFn({caseId:id,expectedVersion:1,idempotencyKey:'settle-key-0001',currentKind:'FORFEIT',settlement:{}});
    expect(mocks.rpc).toHaveBeenLastCalledWith('finalize_contract_exit_case_v1',expect.objectContaining({p_organization_id:row.organization_id,p_settlement:{extra_charges:[]}}));
    await finalize.onSuccess({...row,state:'FINALIZED'});expect(mocks.success).toHaveBeenLastCalledWith('Đã quyết toán');
    expect(mocks.invalidate).toHaveBeenCalledWith({queryKey:['room-transfer-electric']});
    expect(mocks.invalidate).toHaveBeenCalledWith({queryKey:['room-transfer-meters']});
    const kind=useUpdateContractExitKind() as unknown as MutationOptions<UpdateContractExitKindInput>;
    await kind.mutationFn({caseId:id,expectedVersion:1,idempotencyKey:'kind-key-0001',kind:'FORFEIT',reason:'Facts'});
    expect(mocks.rpc).toHaveBeenLastCalledWith('update_contract_exit_case_kind_v1',expect.objectContaining({p_organization_id:row.organization_id,p_reason:'Facts'}));
    expect(finalize.retry).toBe(false);
  });
  it.each([
    {immediate:true,credit:{applied_amount:130000,remaining_amount:0},expected:'Tiền khách trả dư đã xử lý 130.000 đ, còn lại 0 đ.'},
    {immediate:false,credit:{applied_amount:0,remaining_amount:130000,deferred:true},expected:'Tiền khách trả dư đã xử lý 0 đ, còn lại 130.000 đ. Khoản còn lại chờ xử lý trên sổ công nợ.'},
  ])('bỏ cọc đọc tiền trả dư từ phản hồi quyết toán, chốt ngay = $immediate',async ({immediate,credit,expected})=>{
    const result={...row,state:'FINALIZED',current_kind:'FORFEIT',initial_kind:'FORFEIT',
      settlement_result:{credit:{contract_id:id,application_kind:'FORFEIT',...credit}}};
    mocks.rpc.mockResolvedValueOnce({data:result,error:null});
    const confirm=useConfirmContractReturn() as unknown as MutationOptions<ConfirmContractReturnInput>;
    const finalize=useFinalizeContractExitCase() as unknown as MutationOptions<FinalizeContractExitCaseInput>;
    const response=immediate ? await confirm.mutationFn({contractId:id,expectedContractUpdatedAt:row.updated_at,
      actualMoveOutOn:row.actual_move_out_on,idempotencyKey:'credit-forfeit-immediate',initialKind:'FORFEIT',
      returnNote:'Khách đã trả phòng.',settlementMode:'IMMEDIATE',settlement:{}}) :
      await finalize.mutationFn({caseId:id,expectedVersion:1,idempotencyKey:'credit-forfeit-finalize',currentKind:'FORFEIT',settlement:{}});
    expect(mocks.rpc).toHaveBeenCalledWith(immediate?'confirm_contract_return_v2':'finalize_contract_exit_case_v1',
      expect.objectContaining({p_settlement:{extra_charges:[]}}));
    await (immediate?confirm:finalize).onSuccess(response);
    expect(mocks.success).toHaveBeenCalledWith('Đã quyết toán',{description:expected});
  });
  it('trả phòng trước hạn + quyết toán ngay kèm ảnh đồng hồ đi qua writer v2 (giữ trường hợp), không còn bị chặn ở trình duyệt',async()=>{
    mocks.meter.mockResolvedValue({...row,state:'FINALIZED'});
    const source={meterId:id,contractId:id,month:'2026-09',readingDate:'2026-09-28',purpose:'MOVE_OUT',startReadingId:null,startVersion:'1',
      endReadingId:id,endVersion:'1',previousReading:'10',currentReading:'20',sortOrder:0};
    const confirm=useConfirmContractReturn() as unknown as MutationOptions<ConfirmContractReturnInput>;
    await confirm.mutationFn({contractId:id,expectedContractUpdatedAt:'2026-09-27T00:00:00Z',idempotencyKey:'return-key-0002',actualMoveOutOn:'2026-09-28',
      initialKind:'EARLY_RETURN',settlementMode:'IMMEDIATE',returnNote:'Khách chuyển nhà.',earlyTerms:{earlyReason:'LANDLORD_AGREEMENT'},
      settlement:{depositRefund:0,extraCharges:[{kind:'ELECTRIC',description:'Điện',amount:35000,previous_reading:10,current_reading:20,unit_price:3500,meter_source:source}]}} as ConfirmContractReturnInput);
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.meter).toHaveBeenCalledWith(row.organization_id,'confirm_contract_return_v2',
      expect.objectContaining({p_initial_kind:'EARLY_RETURN',p_settlement_mode:'IMMEDIATE',p_early_terms:{early_reason:'LANDLORD_AGREEMENT'}}),[source]);
    // Hết hạn hợp đồng kèm ảnh đồng hồ: vẫn writer v1, không gửi p_early_terms (jsonb null sẽ làm v2 từ chối).
    await confirm.mutationFn({contractId:id,expectedContractUpdatedAt:'2026-09-27T00:00:00Z',idempotencyKey:'return-key-0003',actualMoveOutOn:'2026-09-28',
      initialKind:'NATURAL_EXPIRY',settlementMode:'IMMEDIATE',returnNote:'Hết hạn.',
      settlement:{depositRefund:0,extraCharges:[{kind:'ELECTRIC',description:'Điện',amount:35000,previous_reading:10,current_reading:20,unit_price:3500,meter_source:source}]}} as ConfirmContractReturnInput);
    const [, writer, v1Args] = mocks.meter.mock.calls.at(-1)!;
    expect(writer).toBe('confirm_contract_return_v1');
    expect(v1Args).not.toHaveProperty('p_early_terms');
    expect(v1Args).toMatchObject({p_initial_kind:'NATURAL_EXPIRY'});
  });
  it('denies mutation with no selected organization and maps CAS failure to an actionable toast',async()=>{
    mocks.org=null;
    const mutation=useConfirmContractReturn() as unknown as MutationOptions<ConfirmContractReturnInput>;
    expect(()=>mutation.mutationFn({} as ConfirmContractReturnInput)).toThrow();expect(mocks.rpc).not.toHaveBeenCalled();
    mutation.onError({code:'PT409'});expect(mocks.error).toHaveBeenCalledWith(expect.stringContaining('tải lại'));
  });
});
