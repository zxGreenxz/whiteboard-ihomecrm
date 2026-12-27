import { beforeEach, describe, expect, it, vi } from 'vitest';
const h=vi.hoisted(()=>({tables:{} as Record<string,{data:unknown;error:unknown;count?:number}>,rpcs:{} as Record<string,{data:unknown;error:unknown}>,log:[] as string[]}));
vi.mock('@tanstack/react-query',()=>({useQuery:(options:unknown)=>options}));
vi.mock('@/hooks/useSalaryExtras',()=>({EMPTY_SALARY_EXTRAS:{recurring:[],overrides:[],available:false},fetchSalaryExtras:async()=>({recurring:[],overrides:[],available:true})}));
vi.mock('@/integrations/supabase/client',()=>({supabase:{rpc:async(name:string)=>{h.log.push(name);const result=h.rpcs[name]??{data:[],error:null};await Promise.resolve();h.log.push(`${name} xong`);return result;},from:(table:string)=>{
 h.log.push(table);
 const builder:Record<string,unknown>={};const keep:((row:Record<string,unknown>)=>boolean)[]=[];
 for(const method of ['select','lte','gte','is','neq','order','range'])builder[method]=()=>builder;
 // eq/in lọc thật trên cột mà dòng giả có khai, để hỏi sai tháng hoá đơn là mất dòng.
 builder.eq=(column:string,value:unknown)=>{keep.push(row=>!(column in row)||row[column]===value);return builder;};
 builder.in=(column:string,values:unknown[])=>{keep.push(row=>!(column in row)||values.includes(row[column]));return builder;};
 builder.then=(resolve:(value:unknown)=>unknown)=>{const result=h.tables[table]??{data:[],error:null};
  h.log.push(`${table} xong`);
  return Promise.resolve(Array.isArray(result.data)?{...result,data:result.data.filter(row=>keep.every(test=>test(row)))}:result).then(resolve);};
 return builder;
}}}));
import {useManagerSalary,useStaffDisplayMonth} from '../useManagerSalary';
import type {SalManager} from '@/lib/managerSalary';
const useReadQuery=(engine:'legacy'|'v5'='legacy')=>(useManagerSalary('2026-09-01',engine) as unknown as {queryFn:()=>Promise<{managers:SalManager[]}>}).queryFn();
// E12 salary_profit_inputs_v1 — dòng trung tính của nhân viên không phải cổ đông.
const profitStaff=(over:Record<string,unknown>={})=>({staff_id:'staff',organization_id:'org',shareholder_id:null,sheet_status:'NONE',profit_draft:false,allocations:[],by_building:[],allocated_total:0,investment_month:0,investment_cap:0,marker_through:null,settled_by_marker:false,settlement:null,paid_lines:[],paid_investment:0,paid_offset:0,advance_open:0,advance_offset_month:0,suggested_advance_offset:0,remaining_offset:0,offset_conflict:false,needs_review:{count:0,suggested:0},...over});
beforeEach(()=>{h.log=[];h.tables={manager_salary_config:{data:[{staff_id:'staff',user_id:'owner',organization_id:'org',base_salary:100,default_room_rent:0}],error:null}};h.rpcs={v5_month_money_bulk:{data:{},error:null},salary_profit_inputs_v1:{data:{period_month:'2026-09-01',staff:[profitStaff()]},error:null}};});
describe('required salary read sources',()=>{
 it.each([
  [false,[],false],
  [true,[],true],
  [false,[{building_id:'b',building_label:'Tòa mẫu',amount:0,status:'LOCKED',is_stale:false}],true],
 ] as const)('cổ đông, theo mốc %s, phân bổ %j: phân biệt 0 đ đã chốt với chưa từng chốt', async(settled_by_marker,allocations,investmentLocked)=>{
  h.rpcs.salary_profit_inputs_v1.data={period_month:'2026-09-01',staff:[profitStaff({shareholder_id:'sh',settled_by_marker,allocations})]};
  expect((await useReadQuery()).managers[0].investmentLocked).toBe(investmentLocked);
 });
 it('keeps a confirmed empty configuration distinct from failure',async()=>{h.tables.manager_salary_config.data=[];await expect(useReadQuery()).resolves.toMatchObject({managers:[]});});
 it.each(['manager_salary_config','profiles','salary_monthly','income_expenses','income_expense_types'])('rejects a missing %s response instead of calculating zeros',async table=>{h.tables[table]={data:null,error:null};await expect(useReadQuery()).rejects.toThrow();});
 it.each(['shareholders','profit_monthly','profit_allocations','buildings'])('no longer reads %s directly — profit share comes from the server (E12)',async table=>{h.tables[table]={data:null,error:null};await expect(useReadQuery()).resolves.toMatchObject({managers:[{investment:0,profit:null}]});});
 it('rejects a missing or failed profit-input read instead of an investment of zero',async()=>{
  h.rpcs.salary_profit_inputs_v1={data:null,error:null};await expect(useReadQuery()).rejects.toThrow();
  const error={code:'42501',message:'SALARY_PROFIT_DENIED: x'};h.rpcs.salary_profit_inputs_v1={data:null,error};await expect(useReadQuery()).rejects.toBe(error);
  h.rpcs.salary_profit_inputs_v1={data:{period_month:'2026-09-01',staff:[]},error:null};await expect(useReadQuery()).rejects.toThrow();
 });
 it('shareholder: investment from LOCKED allocations with server labels; profit advance lowers take-home inside advance',async()=>{
  h.rpcs.salary_profit_inputs_v1={data:{period_month:'2026-09-01',staff:[profitStaff({shareholder_id:'sh',sheet_status:'DRAFT',allocations:[{building_id:'b1',building_label:'T1',amount:'300',status:'LOCKED',is_stale:false},{building_id:'b2',building_label:'T2',amount:50,status:'DRAFT',is_stale:false}],investment_month:300,investment_cap:300,advance_offset_month:120,suggested_advance_offset:120})]},error:null};
  const [m]=(await useReadQuery()).managers;
  expect(m).toMatchObject({investment:300,investmentBy:[{b:'T1',amount:300}],investmentLocked:true,advance:120,profit:{advanceOffset:120,investmentMonth:300}});
  expect(m.calc).toMatchObject({gross:400,takehome:280});
 });
 it('shareholder whose company still has unlocked buildings and no locked share: profit pending, not zero',async()=>{
  h.rpcs.salary_profit_inputs_v1={data:{period_month:'2026-09-01',staff:[profitStaff({shareholder_id:'sh',sheet_status:'DRAFT',profit_draft:true})]},error:null};
  await expect(useReadQuery()).resolves.toMatchObject({managers:[{investmentLocked:false}]});
 });
 it('does not replace a missing work ledger with no work',async()=>{h.rpcs.salary_work_ledger={data:null,error:null};await expect(useReadQuery()).rejects.toThrow();});
 it('preserves a permission-filtered v5 response with omitted staff keys',async()=>{await expect(useReadQuery('v5')).resolves.toMatchObject({managers:[{base:100}]});});
 it('does not use legacy amounts when the entire v5 response is missing',async()=>{h.rpcs.v5_month_money_bulk={data:null,error:null};await expect(useReadQuery('v5')).rejects.toThrow();});
 it('retains an error loading streaks instead of presenting zero streak',async()=>{const error={code:'42501',message:'denied'};h.tables.salary_streak_state={data:null,error};await expect(useReadQuery('v5')).rejects.toBe(error);});
 it('rejects missing streak rows',async()=>{h.tables.salary_streak_state={data:null,error:null};await expect(useReadQuery('v5')).rejects.toThrow();});
 it('does not choose a display month from missing locked salary rows',async()=>{h.rpcs.salary_staff_months={data:{},error:null};h.tables.salary_monthly={data:null,error:null};const query=useStaffDisplayMonth('staff') as unknown as {queryFn:()=>Promise<unknown>};await expect(query.queryFn()).rejects.toThrow();});
});

it('đọc hoa hồng hỏng thì cả bảng lương báo lỗi, không ra lương thiếu hoa hồng',async()=>{
 const error={code:'57014',message:'hết giờ'};
 h.tables.income_expense_types={data:[{id:'hh',name:'Hoa hồng',category:'Hoa hồng'}],error:null};
 h.tables.income_expense_items={data:null,error};
 await expect(useReadQuery()).rejects.toBe(error);
});
it('rejects malformed configured base salary rather than replacing it with zero',async()=>{
 h.tables.manager_salary_config.data=[{staff_id:'staff',user_id:'owner',organization_id:'org',base_salary:'bad'}];
 await expect(useReadQuery()).rejects.toThrow();
});
it('rejects malformed monthly paid value rather than presenting no prior payment',async()=>{
 h.tables.salary_monthly={data:[{staff_id:'staff',period_month:'2026-09-01',salary_adjustments:[],paid:'bad'}],error:null};
 await expect(useReadQuery()).rejects.toThrow();
});

it.each([null,undefined])('cross-review: missing invoice total %j is not zero salary rent',async total_amount=>{
 h.tables.manager_salary_config.data=[{staff_id:'staff',user_id:'owner',organization_id:'org',base_salary:100,room_id:'room'}];
 h.tables.invoices={data:[{id:'invoice',room_id:'room',total_amount,remaining_amount:50}],error:null};
 await expect(useReadQuery()).rejects.toThrow();
});
it.each([null,undefined])('cross-review: missing invoice remaining %j is not the invoice total',async remaining_amount=>{
 h.tables.manager_salary_config.data=[{staff_id:'staff',user_id:'owner',organization_id:'org',base_salary:100,room_id:'room'}];
 h.tables.invoices={data:[{id:'invoice',room_id:'room',total_amount:100,remaining_amount}],error:null};
 await expect(useReadQuery()).rejects.toThrow();
});
it.each([null,{}, {attend_amount:null,streak_amount:0,ticked_days:0,n_chuan:0}])('cross-review: a present malformed v5 staff entry %j cannot become legacy or zero salary',async entry=>{
 h.rpcs.v5_month_money_bulk={data:{staff:entry},error:null};await expect(useReadQuery('v5')).rejects.toThrow();
});
it('cross-review: explicit zero v5 amounts remain valid while omitted staff keys keep the authorized legacy fallback',async()=>{
 h.rpcs.v5_month_money_bulk={data:{staff:{attend_amount:0,streak_amount:0,ticked_days:0,n_chuan:0}},error:null};
 await expect(useReadQuery('v5')).resolves.toMatchObject({managers:[{base:0}]});
});

describe('tháng của hoá đơn phòng trừ vào lương',()=>{
 // Kỳ đang tính là 2026-09: "tháng kế" = 2026-10, "cùng tháng" = 2026-09.
 const invoices=[
  {id:'inv-10',room_id:'room',room:{name:'101'},billing_month:'2026-10',total_amount:3_000,remaining_amount:3_000},
  {id:'inv-09',room_id:'room',room:{name:'101'},billing_month:'2026-09',total_amount:2_000,remaining_amount:0},
 ];
 const config=(over:Record<string,unknown>={})=>({staff_id:'staff',user_id:'owner',organization_id:'org',base_salary:10_000,default_room_rent:999,room_id:'room',...over});
 const useOnly=()=>useReadQuery().then(result=>result.managers[0]);
 beforeEach(()=>{h.tables.invoices={data:invoices,error:null};});
 it.each([[undefined,'inv-10',3_000,'2026-10','T10'],[1,'inv-10',3_000,'2026-10','T10'],[0,'inv-09',2_000,'2026-09','T9']])('rent_month_offset=%j trừ đúng hoá đơn %s',async(offset,invoiceId,amount,month,label)=>{
  h.tables.manager_salary_config.data=[config({rent_month_offset:offset})];
  const m=await useOnly();
  expect(m).toMatchObject({roomRent:amount,rentMonth:month,roomRentInvoice:{invoiceId,amount},roomRentItems:[{label:`HĐ phòng 101 · ${label}`,amount}]});
  expect(m.calc?.takehome).toBe(10_000-amount);
 });
 it('hai quản lý chọn khác nhau: mỗi người lấy hoá đơn của mình',async()=>{
  h.tables.manager_salary_config.data=[config({rent_month_offset:1}),config({staff_id:'staff2',rent_month_offset:0})];
  h.rpcs.salary_profit_inputs_v1={data:{period_month:'2026-09-01',staff:[profitStaff(),profitStaff({staff_id:'staff2'})]},error:null};
  expect((await useReadQuery()).managers.map(m=>[m.id,m.roomRentInvoice?.invoiceId])).toEqual([['staff','inv-10'],['staff2','inv-09']]);
 });
 it('tháng được chọn chưa có hoá đơn thì trừ số cố định, không lấy hoá đơn tháng kia',async()=>{
  h.tables.manager_salary_config.data=[config({rent_month_offset:0})];h.tables.invoices.data=[invoices[0]];
  await expect(useOnly()).resolves.toMatchObject({roomRent:999,rentMonth:'2026-09',roomRentInvoice:null});
 });
 it.each([[1,'inv-10'],[null,'inv-10'],[0,'inv-09']])('kỳ đã chốt cấn theo cách trừ lúc chốt (%j), không theo cấu hình mới',async(frozen,invoiceId)=>{
  h.tables.manager_salary_config.data=[config({rent_month_offset:frozen===0?1:0})];
  h.tables.salary_monthly={data:[{id:'sm',staff_id:'staff',period_month:'2026-09-01',salary_adjustments:[],status:'LOCKED',room_rent:4_321,rent_month_offset:frozen}],error:null};
  await expect(useOnly()).resolves.toMatchObject({status:'LOCKED',roomRent:4_321,roomRentInvoice:{invoiceId}});
 });
 it.each([[1,'inv-10'],[null,'inv-10'],[0,'inv-09']])('kỳ đã trả nhưng chưa chốt cũng giữ cách trừ lúc trả (%j)',async(frozen,invoiceId)=>{
  h.tables.manager_salary_config.data=[config({rent_month_offset:frozen===0?1:0})];
  h.tables.salary_monthly={data:[{id:'sm',staff_id:'staff',period_month:'2026-09-01',salary_adjustments:[],status:'DRAFT',paid:50,rent_month_offset:frozen}],error:null};
  await expect(useOnly()).resolves.toMatchObject({status:'DRAFT',roomRentInvoice:{invoiceId}});
 });
 it('kỳ nháp chưa trả theo cấu hình hiện hành, kể cả khi còn dấu của phiếu chi đã huỷ',async()=>{
  h.tables.manager_salary_config.data=[config({rent_month_offset:0})];
  h.tables.salary_monthly={data:[{id:'sm',staff_id:'staff',period_month:'2026-09-01',salary_adjustments:[],status:'DRAFT',paid:0,rent_month_offset:1}],error:null};
  await expect(useOnly()).resolves.toMatchObject({roomRentInvoice:{invoiceId:'inv-09'}});
 });
 it('giá trị lạ thì dừng, không đoán tháng để trừ tiền',async()=>{
  h.tables.manager_salary_config.data=[config({rent_month_offset:2})];await expect(useReadQuery()).rejects.toThrow('tháng trừ tiền phòng');
 });
});

describe('hoa hồng đọc cùng lúc với cấu hình',()=>{
 const V1='11111111-1111-4111-8111-111111111111',V2='22222222-2222-4222-8222-222222222222';
 const item=(id:string,voucher:string,amount:unknown,over:Record<string,unknown>={})=>({id,amount,start_date:'2026-09-03',income_expense_type_id:'type',income_expenses:{id:voucher,code:`PC-${id}`,name:'Hoa hồng môi giới',payer_name:'Người nhận',approval_status:'UNAPPROVED',approval_version:1,posting_status:null,posting_mode:null,type:'EXPENSE',deleted_at:null,...over}});
 const meta=(voucher_id:string,over:Record<string,unknown>={})=>({voucher_id,organization_id:'org',manager_id:'staff',manager_name:'Quản lý',kind:null,deferred_payroll:true,included_period:null,included_manager_id:null,...over});
 const useOnly=()=>useReadQuery().then(result=>result.managers[0]);
 beforeEach(()=>{
  h.tables.income_expense_types={data:[{id:'type',name:'Hoa hồng môi giới',category:null}],error:null};
  h.tables.income_expense_items={data:[item('a',V1,'150'),item('b',V1,50),item('c',V2,70)],error:null,count:3};
  h.rpcs.salary_commission_meta_v1={data:[meta(V1),meta(V2)],error:null};
 });
 it('cộng đủ hoa hồng của hai phiếu và giữ nguyên thực nhận',async()=>{
  const m=await useOnly();
  expect(m).toMatchObject({commission:270});
  expect(m.commissionItems.map(row=>row.amount)).toEqual([200,70]);
  expect(m.calc).toMatchObject({gross:370,takehome:370});
 });
 it('không chờ cấu hình mới hỏi loại phiếu; hỗ trợ tiền phòng và liên kết ô QL hỏi cùng lúc',async()=>{
  await useOnly();
  const at=(name:string)=>h.log.indexOf(name);
  expect(at('income_expense_types')).toBeLessThan(at('manager_salary_config xong'));
  expect(at('salary_commission_meta_v1')).toBeGreaterThan(-1);
  expect(at('salary_commission_meta_v1')).toBeLessThan(at('read_rent_support_salary_parts_v1 xong'));
  expect(at('read_rent_support_salary_parts_v1')).toBeLessThan(at('salary_commission_meta_v1 xong'));
 });
 it.each(['read_rent_support_salary_parts_v1','salary_commission_meta_v1'])('%s lỗi thì cả bảng lương báo lỗi, không coi là hoa hồng 0',async name=>{
  h.rpcs[name]={data:null,error:{code:'57014',message:'timeout'}};await expect(useReadQuery()).rejects.toBeTruthy();
 });
 it.each([null,'bad'])('số tiền phiếu hoa hồng %j không hợp lệ thì không đoán',async amount=>{
  h.tables.income_expense_items={data:[item('a',V1,amount)],error:null,count:1};
  // null giữ mặc định 0 sẵn có của ô không bắt buộc; chuỗi hỏng phải ném.
  if(amount===null)await expect(useOnly()).resolves.toMatchObject({commission:0});else await expect(useReadQuery()).rejects.toThrow();
 });
 it('cấu hình lỗi trong khi hoa hồng cũng lỗi: báo lỗi cấu hình, không để lỗi hoa hồng rơi ra ngoài',async()=>{
  const error={code:'42501',message:'denied'};h.tables.manager_salary_config={data:null,error};h.tables.income_expense_types={data:null,error:{code:'x',message:'y'}};
  await expect(useReadQuery()).rejects.toBe(error);
  await new Promise(resolve=>setTimeout(resolve,0));
 });
});
