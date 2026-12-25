// @vitest-environment jsdom
import {beforeEach,expect,it,vi} from 'vitest';
const h=vi.hoisted(()=>({rpc:vi.fn(),responses:[] as {data:unknown;error:unknown}[],writes:[] as string[]}));
vi.mock('react',async original=>({...await original<typeof import('react')>(),useRef:(current:unknown)=>({current})}));
vi.mock('@tanstack/react-query',()=>({useMutation:(options:unknown)=>options,useQueryClient:()=>({invalidateQueries:vi.fn()})}));
vi.mock('@/lib/authSession',()=>({getSessionUser:async()=>({id:'actor',email:'demo'})}));
vi.mock('@/integrations/supabase/client',()=>({supabase:{rpc:h.rpc,from:(table:string)=>{
 const builder:Record<string,unknown>={};
 for(const method of ['select','insert','update','upsert','delete','eq','neq','in','is','not','order','limit','single','maybeSingle'])builder[method]=()=>{if(['insert','update','upsert','delete'].includes(method))h.writes.push(table+':'+method);return builder;};
 builder.then=(resolve:(result:unknown)=>void)=>Promise.resolve(h.responses.shift()??{data:null,error:null}).then(resolve);return builder;
}}}));
import {useSetPersonalCashBook} from '../useReceivingCashbooks';
import {useThuChiTraLuong} from '../thu-chi/useThuChiTraLuong';
import {FinancialWorkflowError,RepeatableWriteUnknownError} from '@/lib/financialWorkflow';
import {financialPending} from '@/lib/financialPending';
const mutation=(options:unknown)=>(options as {mutationFn:(input:unknown)=>Promise<unknown>}).mutationFn;
const traLuong={staffId:'staff',staffName:'An',periodMonth:'2026-09-01',takeHome:100,cashbookId:'account',paidOn:'2026-09-30',evidenceIds:['anh']};
beforeEach(()=>{localStorage.clear();h.rpc.mockReset();h.responses=[];h.writes=[];});
// Đợt 8 (luật 5): đặt sổ tiền mặt riêng là đặt giá trị dưới khoá công ty (set_personal_cash_book_v1), chạy lại cho cùng
// kết quả: biên nhận hỏng dạng vẫn KHÔNG phải thành công (chưa rõ), nhưng không còn giữ dấu chặn lần lưu sau.
it.each([{}, {id:undefined}, {id:null}, false, 0, ''])('cross-review: a malformed personal book %j is not proof that the book was removed',async personalCashBook=>{
 h.rpc.mockResolvedValue({data:{membershipId:'member',personalCashBook},error:null});
 await expect(mutation(useSetPersonalCashBook())({membershipId:'member',accountId:null})).rejects.toBeInstanceOf(RepeatableWriteUnknownError);
 expect(financialPending.read({namespace:'receiving-personal',userId:'actor',organizationId:'actor-scope',businessKey:'member'})).toBeNull();
});
// Trả lương: tiền phòng trừ vào lương, phiếu và số đã trả đều do máy chủ ghi trong một giao dịch. Web gửi nguyên tiền phòng
// của dòng lương, không tự bỏ phần đó khi không đọc được nợ còn.
it.each([null,undefined])('cross-review: unreadable remaining amount %j cannot silently remove the rent offset',async rentRemaining=>{
 h.rpc.mockResolvedValue({data:{voucherId:'voucher',postingId:'p',rentOffset:50},error:null});
 await expect(mutation(useThuChiTraLuong())({...traLuong,rentInvoiceId:'invoice',rentAmount:50,rentRemaining})).resolves.toMatchObject({voucherId:'voucher',rentOffset:50});
 expect(h.rpc.mock.calls).toEqual([['thu_chi_tra_luong_v1',{input:expect.objectContaining({takeHome:100,rentInvoiceId:'invoice',rentAmount:50})}]]);expect(h.writes).toEqual([]);
});

it.each([{}, {voucherId:null}, {voucherId:42}, [], 'voucher'])('cross-review: malformed salary receipt %j is unknown, and the next click replays the same request',async data=>{
 h.rpc.mockResolvedValueOnce({data,error:null}).mockResolvedValueOnce({data:{voucherId:'voucher',postingId:'p',rentOffset:0},error:null});
 await expect(mutation(useThuChiTraLuong())(traLuong)).rejects.toMatchObject({outcome:'unknown'});
 await expect(mutation(useThuChiTraLuong())(traLuong)).resolves.toMatchObject({voucherId:'voucher'});
 const keys=h.rpc.mock.calls.map(([,args])=>(args as {input:{idempotencyKey:string}}).input.idempotencyKey);
 expect(keys).toHaveLength(2);expect(new Set(keys).size).toBe(1);expect(h.writes).toEqual([]);
});
it('cross-review: a real null personal-book receipt confirms removal',async()=>{
 h.rpc.mockResolvedValue({data:{membershipId:'member',personalCashBook:null},error:null});
 await expect(mutation(useSetPersonalCashBook())({membershipId:'member',accountId:null})).resolves.toMatchObject({personalCashBook:null});
 expect(financialPending.read({namespace:'receiving-personal',userId:'actor',organizationId:'actor-scope',businessKey:'member'})).toBeNull();
});
it('cross-review: P0001 with an unconfirmed transport response is still an unknown result, not a confirmed rejection',async()=>{
 h.rpc.mockResolvedValue({data:null,error:{code:'P0001',status:503,message:'upstream unavailable'}});
 await expect(mutation(useSetPersonalCashBook())({membershipId:'member',accountId:'a'})).rejects.toBeInstanceOf(RepeatableWriteUnknownError);
 await expect(mutation(useSetPersonalCashBook())({membershipId:'member',accountId:'b'})).rejects.toBeInstanceOf(RepeatableWriteUnknownError);expect(h.rpc).toHaveBeenCalledTimes(2);
 expect(financialPending.read({namespace:'receiving-personal',userId:'actor',organizationId:'actor-scope',businessKey:'member'})).toBeNull();
});
it('cross-review: a confirmed P0001 rejection with zero successful writes permits correction',async()=>{
 const error={code:'P0001',message:'known invalid book'};h.rpc.mockResolvedValueOnce({data:null,error}).mockResolvedValueOnce({data:{membershipId:'member',personalCashBook:{id:'b',name:'Sổ B'}},error:null});
 await expect(mutation(useSetPersonalCashBook())({membershipId:'member',accountId:'a'})).rejects.toBe(error);
 await expect(mutation(useSetPersonalCashBook())({membershipId:'member',accountId:'b'})).resolves.toMatchObject({personalCashBook:{id:'b'}});expect(h.rpc).toHaveBeenCalledTimes(2);
});
