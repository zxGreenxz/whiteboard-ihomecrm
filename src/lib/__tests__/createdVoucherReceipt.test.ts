import {beforeEach,expect,it,vi} from 'vitest';
const h=vi.hoisted(()=>({from:vi.fn(),rpc:vi.fn(),read:vi.fn(),many:vi.fn()}));
vi.mock('@/integrations/supabase/client',()=>({supabase:{from:h.from,rpc:h.rpc}}));
import {readCreatedVoucherReceipt,readCreatedVoucherReceipts} from '../createdVoucherReceipt';
import {createdVoucherFeedback} from '../voucherFeedback';
const daChi={id:'v1',code:'PC01',type:'EXPENSE',approval_status:'APPROVED',posting_status:'POSTED',total_amount:1_250_000,account_id:'a1',account:{name:'Quỹ A',is_virtual:false},attachments:['https://anh.test/1.jpg']};
const nut=(voucherId:string,warnings:unknown[]=[])=>({voucherId,state:'DA_CHI',pay:{allowed:false},undo:{allowed:true},cancel:{allowed:true},warnings});
beforeEach(()=>{
 vi.clearAllMocks();vi.spyOn(console,'error').mockImplementation(()=>{});
 const b={select:()=>b,eq:()=>b,maybeSingle:h.read,in:(_cot:string,ids:string[])=>h.many(ids)};
 h.from.mockReturnValue(b);h.rpc.mockResolvedValue({data:[nut('v1')],error:null});
});
it('E16 phiếu phí còn Chưa chi không báo đã chi dù RPC tên pay, và không hỏi cảnh báo',async()=>{
 h.read.mockResolvedValue({data:{code:'PC01',type:'EXPENSE',approval_status:'UNAPPROVED',posting_status:'UNPOSTED',account_id:null,attachments:[]},error:null});
 const r=await readCreatedVoucherReceipt({voucher_id:'v1'});
 expect(createdVoucherFeedback(r)).toEqual({kind:'success',message:'Đã lưu phiếu PC01, chưa chi: thiếu ảnh chứng từ.'});
 expect(h.rpc).not.toHaveBeenCalled();
});
it('E16 trạng thái POSTED mới nói đã chi, kèm tên sổ và cảnh báo vượt mức của lần chi',async()=>{
 h.read.mockResolvedValue({data:daChi,error:null});h.rpc.mockResolvedValue({data:[nut('v1',[{code:'VUOT_MUC',text:'Khoản chi từ mức 500.000đ trở lên.'}])],error:null});
 expect(createdVoucherFeedback(await readCreatedVoucherReceipt({voucher_id:'v1',code:'PC01'}))).toEqual({kind:'warning',message:'Đã chi 1.250.000 đ từ sổ Quỹ A (phiếu PC01). Cảnh báo: Khoản chi từ mức 500.000đ trở lên.'});
 expect(h.rpc).toHaveBeenCalledExactlyOnceWith('thu_chi_thao_tac_v1',{p_ids:['v1']});
});
it('hỏi cảnh báo hỏng: tiền đã vào sổ nên vẫn báo đã chi',async()=>{
 h.read.mockResolvedValue({data:daChi,error:null});h.rpc.mockResolvedValue({data:null,error:{code:'PGRST202',message:'no function'}});
 expect(createdVoucherFeedback(await readCreatedVoucherReceipt({voucher_id:'v1'}))).toEqual({kind:'success',message:'Đã chi 1.250.000 đ từ sổ Quỹ A (phiếu PC01).'});
});
it('phiếu thu giữ câu cũ, không hỏi cảnh báo',async()=>{
 h.read.mockResolvedValue({data:{code:'PT01',type:'INCOME',approval_status:'APPROVED',posting_status:'POSTED'},error:null});
 expect(createdVoucherFeedback(await readCreatedVoucherReceipt({voucher_id:'v1'})).message).toBe('Đã tạo phiếu PT01 và ghi nhận thu/chi vào sổ quỹ.');
 expect(h.rpc).not.toHaveBeenCalled();
});
it('đọc lại lỗi vẫn giữ receipt ID và cảnh báo kiểm tra, không biến thành tạo lỗi hoặc đã chi',async()=>{
 h.read.mockRejectedValue(new TypeError('Failed to fetch'));
 const r=await readCreatedVoucherReceipt({voucher_id:'v1',code:'PC01'});
 expect(r.id).toBe('v1');expect(createdVoucherFeedback(r).kind).toBe('warning');
});
it('không có receipt ID: kết quả chưa xác nhận',async()=>{
 await expect(readCreatedVoucherReceipt(null)).rejects.toBeInstanceOf(TypeError);
 expect(h.from).not.toHaveBeenCalled();
});
it('nhiều phiếu một lượt: đọc theo từng khối 100 mã, chỉ hỏi cảnh báo của phiếu đã vào sổ',async()=>{
 const ids=Array.from({length:120},(_,i)=>`v${i}`);
 h.many.mockImplementation(async(khoi:string[])=>({data:khoi.map(id=>id==='v119'?{...daChi,id}:{id,code:id,type:'EXPENSE',approval_status:'UNAPPROVED',posting_status:'UNPOSTED'}),error:null}));
 h.rpc.mockResolvedValue({data:[nut('v119',[{code:'VUOT_MUC',text:'Vượt mức.'}])],error:null});
 const r=await readCreatedVoucherReceipts(ids);
 expect(h.many.mock.calls.map(([khoi])=>khoi.length)).toEqual([100,20]);
 expect(r).toHaveLength(120);expect(r[119]).toMatchObject({id:'v119',posting_status:'POSTED',account_name:'Quỹ A',attachment_count:1,warnings:[{code:'VUOT_MUC'}]});
 expect(h.rpc).toHaveBeenCalledExactlyOnceWith('thu_chi_thao_tac_v1',{p_ids:['v119']});
});
it('nhiều phiếu mà đọc hỏng: trả rỗng để nơi gọi nhắc tải lại, không ném lỗi sau khi đã lưu',async()=>{
 h.many.mockResolvedValue({data:null,error:{code:'42501',message:'denied'}});
 await expect(readCreatedVoucherReceipts(['v1'])).resolves.toEqual([]);
});
