import {beforeEach,describe,expect,it,vi} from 'vitest';
const h=vi.hoisted(()=>({rpc:vi.fn(),freeVouchers:()=>{const q={select:()=>q,in:(_c:string,ids:string[])=>Promise.resolve({data:ids.map(id=>({id,handover_id:null})),error:null}),eq:(_c:string,id:string)=>({maybeSingle:async()=>({data:{id,code:'BG1',status:'PENDING',cancel_requested_by:null,cancel_requested_at:null},error:null})})};return q;}}));
vi.mock('react',async original=>({...await original<typeof import('react')>(),useRef:(value:unknown)=>({current:value})}));
vi.mock('@tanstack/react-query',()=>({useQuery:(options:unknown)=>options,useMutation:(options:unknown)=>options,useQueryClient:()=>({invalidateQueries:vi.fn()})}));
// Lập phiên đọc phiên của các phiếu trước khi gửi (đợt 4): phiếu giả đều còn trống. Bốn thao tác trên phiên đọc trạng
// thái phiên trước khi ghi dấu (đợt 5): phiên giả đang chờ nhận.
vi.mock('@/integrations/supabase/client',()=>({supabase:{rpc:h.rpc,from:()=>h.freeVouchers()}}));
vi.mock('@/hooks/useAuth',()=>({useAuth:()=>({data:{id:'u'}})}));
vi.mock('@/hooks/useReceivingCashbooks',()=>({useReceivingCashbooks:()=>({data:{}})}));
vi.mock('@/contexts/OrganizationContext',()=>({useOrganization:()=>({selectedOrganizationId:'o'})}));
// Danh sách phiếu chưa bàn giao đọc theo trang: chạy đúng câu lọc của hook trên vài phiếu giả.
const phieu=vi.hoisted(()=>[
  {id:'da-thu',type:'INCOME',approval_status:'APPROVED',posting_status:'POSTED'},
  {id:'da-chi',type:'EXPENSE',approval_status:'APPROVED',posting_status:'POSTED'},
  {id:'chua-chi',type:'EXPENSE',approval_status:'UNAPPROVED',posting_status:'UNPOSTED'},
  {id:'da-duyet-kieu-cu',type:'EXPENSE',approval_status:'APPROVED',posting_status:'UNPOSTED'},
  {id:'da-hoan-tac',type:'INCOME',approval_status:'APPROVED',posting_status:'REVERSED'},
  {id:'da-huy',type:'INCOME',approval_status:'CANCELLED',posting_status:'REVERSED'},
].map(row=>({account_id:'so-1',deleted_at:null,handover_id:null,handover_transfer_id:null,...row}) as Record<string,unknown>));
vi.mock('@/lib/supabaseFetchAll',()=>({fetchAllRows:async(page:(from:number,to:number)=>Promise<{data:unknown[]}>)=>{
  let rows=phieu;
  const q:Record<string,unknown>={select:()=>q,or:()=>q,order:()=>q,
    eq:(cot:string,x:unknown)=>{rows=rows.filter(row=>row[cot]===x);return q;},
    is:(cot:string,x:unknown)=>{rows=rows.filter(row=>row[cot]===x);return q;},
    in:(cot:string,xs:unknown[])=>{rows=rows.filter(row=>xs.includes(row[cot]));return q;},
    range:async()=>({data:rows,error:null})};
  h.freeVouchers=()=>q as unknown as ReturnType<typeof h.freeVouchers>;
  return (await page(0,999)).data;
}}));
import {useCreateHandover,useConfirmHandover,useUnhandedVouchers} from '../useCashHandovers';
beforeEach(()=>{h.rpc.mockReset();});
describe('handover result validation',()=>{
  it('does not accept null or create again after an unconfirmed response',async()=>{
    h.rpc.mockResolvedValue({data:null,error:null});
    const mutation=useCreateHandover() as unknown as {mutationFn:(args:unknown)=>Promise<unknown>};
    const args={receiverId:'u2',voucherIds:['v']};
    await expect(mutation.mutationFn(args)).rejects.toMatchObject({outcome:'unknown'});
    await expect(mutation.mutationFn(args)).rejects.toMatchObject({outcome:'unknown'});
    expect(h.rpc).toHaveBeenCalledTimes(1);
  });
  it('chỉ phiếu đã vào sổ mới nằm trong danh sách bàn giao: Chưa chi, đã Hoàn tác, đã huỷ không có tiền trong sổ',async()=>{
    const query=useUnhandedVouchers('so-1') as unknown as {queryFn:()=>Promise<{id:string}[]>};
    const cu=h.freeVouchers;
    try{expect((await query.queryFn()).map(row=>row.id)).toEqual(['da-thu','da-chi']);}finally{h.freeVouchers=cu;}
  });
  it('rejects a confirmation belonging to another handover',async()=>{
    h.rpc.mockResolvedValue({data:{id:'other',code:'BG2'},error:null});
    const mutation=useConfirmHandover() as unknown as {mutationFn:(args:unknown)=>Promise<unknown>};
    await expect(mutation.mutationFn({handoverId:'one',toAccountId:'b'})).rejects.toMatchObject({outcome:'unknown'});
  });
});

vi.mock('@/lib/persistentFinancialWorkflow',async()=>{const {FinancialWorkflowGuard}=await import('@/lib/financialWorkflow');return {persistentFinancialWorkflow:()=>new FinancialWorkflowGuard()};});
