import {beforeEach,expect,it,vi} from 'vitest';
const h=vi.hoisted(()=>({owed:[] as unknown[],data:[] as unknown,count:0 as unknown,error:null as unknown,receipt:null as unknown,dependency:[] as unknown}));
vi.mock('@tanstack/react-query',()=>({useQuery:(o:unknown)=>o,useMutation:(o:unknown)=>o,useQueryClient:()=>({invalidateQueries:vi.fn()})}));
vi.mock('@/lib/authSession',()=>({getSessionUser:async()=>({id:'actor'})}));
vi.mock('@/integrations/supabase/client',()=>({supabase:{
  rpc:(name:string)=>name==='invoice_effective_outstanding_v1'
    ? {order:()=>({range:(from:number,to:number)=>Promise.resolve({data:h.owed.slice(from,to+1),error:h.error})})}
    : Promise.resolve({data:h.data,error:h.error}),
  from:(table:string)=>{
    let writer=false;
    let from=0,to=999;
    const b:Record<string,unknown>={};
    for(const name of ['select','is','eq','in','order','gte','lte','limit','maybeSingle']) b[name]=()=>b;
    b.range=(first:number,last:number)=>{from=first;to=Math.min(last,first+999);return b;};
    b.update=()=>{writer=true;return b;};
    b.then=(resolve:(response:{data:unknown;count:unknown;error:unknown})=>unknown)=>{
      const data=writer?h.receipt:table==='contract_terminations'?h.dependency:h.data;
      const page=table==='invoices'&&Array.isArray(data)?data.slice(from,to+1):data;
      return Promise.resolve({data:page,count:h.count,error:h.error}).then(resolve);
    };
    return b;
  },
}}));
import {contractsPagedQuery,useUnpaidInvoices,contractStatsQuery,useContractDashboardCounts,useDeleteContract} from '../useContracts';
beforeEach(()=>{h.data=[];h.count=0;h.error=null;});
it.each([null,undefined,{},[]])('does not call missing paged contracts an empty list %j',async data=>{h.data=data;await expect(contractsPagedQuery().queryFn()).rejects.toThrow();});
it.each([null,undefined,-1,1.5])('does not call an unconfirmed total a count %s',async total=>{h.data={total,rows:[]};await expect(contractsPagedQuery().queryFn()).rejects.toThrow();});
it('keeps a confirmed zero and empty contracts as valid',async()=>{h.data={total:0,today:'2026-10-17',rows:[]};await expect(contractsPagedQuery().queryFn()).resolves.toEqual({data:[],count:0,today:'2026-10-17'});});
const useUnpaidRead=()=>(useUnpaidInvoices('contract') as unknown as {queryFn:()=>Promise<unknown>}).queryFn();
it.each([null,[{id:'invoice',total_amount:'bad',paid_amount:0,remaining_amount:1}]])('does not authorize settlement from an incomplete unpaid source %j',async data=>{h.data=data;await expect(useUnpaidRead()).rejects.toThrow();});
it('keeps confirmed unpaid amounts numeric without assuming a missing amount is zero',async()=>{h.data=[{id:'invoice',total_amount:'100',paid_amount:'0',remaining_amount:'100'}];await expect(useUnpaidRead()).resolves.toMatchObject([{total_amount:100,paid_amount:0,remaining_amount:100}]);});
it('includes debt on invoice 1001 when the API caps each response at 1000 rows',async()=>{
  h.data=Array.from({length:1001},(_,i)=>({id:String(i),total_amount:i===1000?'300000':'1',paid_amount:'0',remaining_amount:i===1000?'300000':'1'}));
  const rows=await useUnpaidRead() as {total_amount:number;paid_amount:number}[];
  expect(rows).toHaveLength(1001);
  expect(rows.reduce((amount,row)=>amount+row.total_amount-row.paid_amount,0)).toBe(301000);
});

const queryRead=(hook:unknown)=>(hook as {queryFn:()=>Promise<unknown>}).queryFn();
it.each([null,{}, {total:0,expiring:null,expired:0,terminated:0}])('missing contract stats never become zero %j',async data=>{h.data=data;await expect(contractStatsQuery().queryFn()).rejects.toThrow();});
it.each([null,undefined,-1,1.5])('dashboard incomplete count never becomes zero %j',async count=>{h.count=count;await expect(queryRead(useContractDashboardCounts())).rejects.toThrow();});
it('confirmed contract zero stats and dashboard zero remain accepted',async()=>{h.data={total:0,expiring:0,expired:0,terminated:0,today:'2026-10-17'};await expect(contractStatsQuery().queryFn()).resolves.toMatchObject({total:0});h.count=0;await expect(queryRead(useContractDashboardCounts())).resolves.toMatchObject({active:0});});
it.each([null,{id:'other',deleted_at:'2026-09-30'},{id:'c1',deleted_at:null}])('delete missing or wrong receipt cannot report success %j',async receipt=>{h.receipt=receipt;await expect((useDeleteContract() as unknown as {mutationFn:(id:string)=>Promise<unknown>}).mutationFn('c1')).rejects.toThrow();});
it('delete confirms exact ID and deleted timestamp',async()=>{h.receipt={id:'c1',contract_number:'HD01',deleted_at:'2026-09-30T00:00:00Z'};await expect((useDeleteContract() as unknown as {mutationFn:(id:string)=>Promise<unknown>}).mutationFn('c1')).resolves.toMatchObject({id:'c1'});});

const linkedInvoices = [
  { id:'a',total_amount:500000,paid_amount:0,remaining_amount:500000 },
  { id:'b',total_amount:1500000,paid_amount:0,remaining_amount:1500000,previous_debt:500000,previous_debt_sources:[{type:'invoice',id:'a',amount:500000}] },
];
it('chỉ tính một lần nợ đã chuyển khi xem trước quyết toán', async()=>{
  h.data=linkedInvoices;
  h.owed=[{invoice_id:'b',remaining_amount:1500000,effective_outstanding:1000000},{invoice_id:'a',remaining_amount:500000,effective_outstanding:500000}];
  await expect(useUnpaidRead()).resolves.toMatchObject([{id:'a',amount_due:500000},{id:'b',amount_due:1000000}]);
});
it.each(['missing','duplicate','stale'])('không cho dùng tổng nợ thiếu, trùng hay lệch (%s)',async kind=>{
  h.data=linkedInvoices;
  const a={invoice_id:'a',remaining_amount:500000,effective_outstanding:500000};
  h.owed=kind==='missing'?[a]:[a,kind==='duplicate'?a:{...a,invoice_id:'b'}];
  await expect(useUnpaidRead()).rejects.toThrow(/Công nợ/);
});

it('dừng khi có nợ cũ không có nguồn, chấp nhận nguồn cọc đã đối chiếu',async()=>{
  const row = {...linkedInvoices[1],previous_debt_sources:[]};
  h.data=[row];
  await expect(useUnpaidRead()).rejects.toThrow(/lệch nguồn/);
  h.data=[{...row,previous_debt_sources:[{type:'deposit',amount:500000}]}];
  await expect(useUnpaidRead()).resolves.toMatchObject([{amount_due:1500000}]);
});
