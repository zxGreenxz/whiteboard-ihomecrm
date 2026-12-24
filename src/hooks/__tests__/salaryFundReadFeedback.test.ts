import { beforeEach, describe, expect, it, vi } from 'vitest';
const h=vi.hoisted(()=>({responses:[] as unknown[],tables:[] as string[]}));
vi.mock('@tanstack/react-query',()=>({useQuery:(options:unknown)=>options}));
vi.mock('@/hooks/useSpecialFeePrices',()=>({useSpecialFeePrices:vi.fn()}));
vi.mock('@/integrations/supabase/client',()=>({supabase:{from:(table:string)=>{
 h.tables.push(table);
 const builder:Record<string,unknown>={}; for(const method of ['select','eq','in','not']) builder[method]=()=>builder;
 builder.then=(resolve:(value:unknown)=>void)=>Promise.resolve(h.responses.shift()).then(resolve); return builder;
}}}));
import {pendingPayoutsOf,useSalaryPendingPayouts} from '../useSalaryFund';
beforeEach(()=>{h.responses=[];h.tables=[];});

type Row=Parameters<typeof pendingPayoutsOf>[0][number];
const voucher=(over:Partial<NonNullable<Row['voucher']>>={}):Row['voucher']=>({id:'voucher',organization_id:'org',type:'EXPENSE',total_amount:900,approval_status:'UNAPPROVED',posting_status:'UNPOSTED',posting_mode:'CASHBOOK',voucher_date:'2026-09-05',deleted_at:null,items:[{description:'Lương Tháng 9/2026',quantity:1,unit_price:900}],...over});
const row=(over:Partial<Row>={}):Row=>({staff_id:'staff',payout_voucher_id:'voucher',voucher:voucher(),...over});
const useRead=()=>{
 const query=useSalaryPendingPayouts('2026-09-01',['staff']) as unknown as {queryFn:()=>Promise<Row[]>;select:(rows:Row[])=>unknown};
 return query.queryFn().then(rows=>query.select(rows));
};

describe('pending salary payouts require complete data',()=>{
 it('đọc phiếu và dòng cấn trừ trong MỘT lệnh, trừ tiền phòng khỏi số chưa chi',async()=>{
  h.responses=[{data:[row({voucher:voucher({total_amount:'1200',items:[{description:'Lương Tháng 9/2026',quantity:1,unit_price:'1200'},{description:'Tiền phòng (khấu trừ) T10',quantity:'1',unit_price:'300'}]})})],error:null}];
  await expect(useRead()).resolves.toEqual([{staffId:'staff',voucherId:'voucher',organizationId:'org',amount:900,voucherDate:'2026-09-05',inPaid:false}]);
  expect(h.tables).toEqual(['salary_monthly']);
 });
 it('does not turn null source into no pending salary',async()=>{
  h.responses=[{data:null,error:null}];
  await expect(useRead()).rejects.toThrow();
 });
 it('keeps the server error instead of showing no pending voucher',async()=>{
  const error={code:'42501',message:'denied'};h.responses=[{data:null,error}];
  await expect(useRead()).rejects.toBe(error);
 });
 it('does not replace malformed voucher money with zero',async()=>{
  h.responses=[{data:[row({voucher:voucher({total_amount:null})})],error:null}];
  await expect(useRead()).rejects.toThrow();
 });
 it.each([['phiếu không đọc được',null],['phiếu thiếu trạng thái',voucher({approval_status:null})],['thiếu danh sách hạng mục',voucher({items:null})]])('%s thì báo lỗi, không coi là không có phiếu chờ',(_name,hidden)=>{
  expect(()=>pendingPayoutsOf([row({voucher:hidden})],['staff'])).toThrow();
 });
 // Đã chi hay chưa đọc từ việc vào sổ quỹ, không đọc từ approval_status: phiếu cũ «đã duyệt» mà chưa vào sổ, và phiếu vừa
 // được hoàn tác, đều là chưa chi. Loại phiếu đó đã nằm trong cột «đã trả» của bảng lương nên không trừ thêm lần nữa.
 it.each(['UNPOSTED','REVERSED'])('phiếu cũ đã duyệt, %s: vẫn là chưa chi, đánh dấu đã nằm trong số đã trả',posting_status=>{
  expect(pendingPayoutsOf([row({voucher:voucher({approval_status:'APPROVED',posting_status})})],['staff'])).toEqual([expect.objectContaining({voucherId:'voucher',amount:900,inPaid:true})]);
 });
 it('bỏ phiếu đã chi, đã huỷ, đã xoá và phiếu của người không hiện trên bảng',()=>{
  expect(pendingPayoutsOf([
   row({voucher:voucher({approval_status:'APPROVED',posting_status:'POSTED'})}),row({voucher:voucher({approval_status:'CANCELLED'})}),
   row({voucher:voucher({deleted_at:'2026-09-06T00:00:00Z'})}),row({staff_id:'nghi-viec',voucher:null}),
  ],['staff'])).toEqual([]);
 });
});
