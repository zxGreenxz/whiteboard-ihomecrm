import {beforeEach,it,expect,vi} from 'vitest';
const h=vi.hoisted(()=>({responses:[] as Array<{data:unknown;error:unknown}>}));
vi.mock('@tanstack/react-query',()=>({useQuery:(options:unknown)=>options}));
vi.mock('@/integrations/supabase/client',()=>({supabase:{from:()=>{const builder:Record<string,unknown>={};for(const method of ['range','select','eq','in','is','not','order','limit','maybeSingle'])builder[method]=()=>builder;builder.then=(resolve:(result:unknown)=>void)=>Promise.resolve(h.responses.shift()??{data:null,error:null}).then(resolve);return builder;}}}));
vi.mock('@/hooks/useDepositDashboard',()=>({TERMINATION_REFUND_SOURCE:'termination.refund'}));
import {useContractDepositVouchers,useContractPendingTermination,useContractTerminationInfo,useContractVehicles,useContractServices,useContractHistory} from '../useContractDetailData';
const read=(hook:unknown)=>(hook as {queryFn:()=>Promise<unknown>}).queryFn();
beforeEach(()=>{h.responses=[];});
it.each([useContractDepositVouchers,useContractPendingTermination,useContractServices])('rejects a null list rather than reporting no contract data',async hook=>{h.responses=[{data:null,error:null}];await expect(read(hook('contract'))).rejects.toThrow();});
it('rejects a null vehicle list',async()=>{await expect(read(useContractVehicles('contract',['customer']))).rejects.toThrow();});
it('rejects a missing history source rather than silently omitting events',async()=>{h.responses=[{data:[],error:null},{data:null,error:null},{data:[],error:null}];await expect(read(useContractHistory('contract'))).rejects.toThrow();});
it('rejects a null refund list even when the termination record is absent',async()=>{h.responses=[{data:null,error:null},{data:null,error:null}];await expect(read(useContractTerminationInfo('contract','TERMINATED'))).rejects.toThrow();});
it('rejects an invalid posted refund amount rather than reporting 0 paid back',async()=>{h.responses=[{data:{},error:null},{data:[{id:'refund',code:'PC1',total_amount:'bad'}],error:null}];await expect(read(useContractTerminationInfo('contract','TERMINATED'))).rejects.toThrow();});
it('retains real empty lists and an absent termination record',async()=>{
 for(const hook of [useContractDepositVouchers,useContractServices,useContractPendingTermination]){h.responses=[{data:[],error:null},{data:[],error:null}];expect(await read(hook('contract'))).toEqual(hook===useContractPendingTermination?{forfeit:0,refund:0,refundVouchers:[]}:[]);}
 h.responses=[{data:null,error:null},{data:[],error:null}];expect(await read(useContractTerminationInfo('contract','TERMINATED'))).toBeNull();
});

it('tách phần cọc ở phiếu hoàn gộp theo hạng mục', async () => {
  h.responses = [{ data: { refund_amount: 1000 }, error: null }, { data: [{ id:'pc', code:'PC1', total_amount:1200,
    income_expense_items: [{ amount:1000, accounting_class:'DEPOSIT' }, { amount:200, accounting_class:'PNL' }] }], error:null }];
  await expect(read(useContractTerminationInfo('contract','TERMINATED'))).resolves.toMatchObject({ posted_refund:1000, posted_other_refund:200 });
});
it('lọc hạng mục cọc, giữ chiều chuyển đi và không tính trùng liên kết', async () => {
  const voucher = { id:'a', type:'INCOME', total_amount:1500,
    income_expense_items: [{ amount:1000, accounting_class:'DEPOSIT' }, { amount:500, accounting_class:'PNL' }], voucher_date:'2026-12-19' };
  h.responses = [{ data:[voucher], error:null }, { data:[{ income_expense_id:'a' }, { income_expense_id:'b' }], error:null },
    { data:[], error:null }, { data:[], error:null }, { data:[{ ...voucher, id:'b', type:'EXPENSE' }], error:null }];
  await expect(read(useContractDepositVouchers('contract'))).resolves.toMatchObject([{ deposit_amount:1000 }, { deposit_amount:-1000 }]);
});
it('nêu đúng phiếu trả khách chưa chi để mở, bỏ phiếu đã chi và phiếu khác', async () => {
  const row = (id: string, over = {}) => ({ id, code: `PC-${id}`, system_source: 'termination.refund', notes: null,
    approval_status: 'UNAPPROVED', posting_status: 'NOT_APPLICABLE', active_posting_id_v2: null, ...over });
  h.responses = [{ data: [row('chua'), row('cu', { system_source: null, notes: '[HOÀN KHÁCH THANH LÝ] phiếu cũ' }),
    row('da-chi', { approval_status: 'APPROVED', posting_status: 'POSTED', active_posting_id_v2: 'so' }),
    row('can-coc', { system_source: 'termination.offset' })], error: null }];
  await expect(read(useContractPendingTermination('contract'))).resolves.toEqual({ forfeit: 1, refund: 2,
    refundVouchers: [{ id: 'chua', code: 'PC-chua' }, { id: 'cu', code: 'PC-cu' }] });
});
