import type {ComponentProps} from 'react';
// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {MemoryRouter} from 'react-router-dom';
import {beforeEach,afterEach,it,expect,vi} from 'vitest';
const h=vi.hoisted(()=>({write:vi.fn(),close:vi.fn(),chi:vi.fn(),nut:{} as Record<string,unknown>,xong:null as null|(()=>void),hoi:vi.fn(),con:{} as Record<string,unknown>}));
vi.mock('@/hooks/useInvoiceRefundable',()=>({useInvoiceRefundable:(ids:readonly string[])=>{h.hoi(ids);return {isLoading:false,isError:false,error:null,fetchStatus:'idle',refetch:vi.fn(),status:'success',data:undefined,...h.con};}}));
vi.mock('@/hooks/thu-chi/useThuChiNut',()=>({useThuChiNut:()=>({data:h.nut,isError:false,isFetching:false,refetch:vi.fn()})}));
vi.mock('@/components/thu-chi/useHopPhieu',()=>({useHopPhieu:(xong:()=>void)=>{h.xong=xong;return {chi:h.chi,hop:null};}}));
vi.mock('@/hooks/useInvoicePayments',()=>({useRecordRefundRPC:()=>({mutateAsync:h.write,isPending:false})}));
import RecordRefundDialog from '../RecordRefundDialog';
import {FinancialWorkflowError} from '@/lib/financialWorkflow';
const conHoan=(refundable:number,them={})=>({data:{i1:{refundable,pending:0,refunded:0,credited:0,...them}}});
const hop=(total=300, paid=1000)=><RecordRefundDialog open onOpenChange={h.close} invoice={{id:'i1',total_amount:total,paid_amount:paid,organization_id:'org1',building:{name:'Demo'}} as unknown as ComponentProps<typeof RecordRefundDialog>['invoice']}/>;
const view=(total=300, paid=1000)=>render(hop(total,paid),{wrapper:MemoryRouter});
beforeEach(()=>{vi.clearAllMocks();h.con=conHoan(700);h.write.mockResolvedValue({id:'rv1',code:'PC-HOAN'});h.nut={rv1:{state:'CHUA_CHI',pay:{allowed:true,reason:null},undo:{allowed:false},cancel:{allowed:true},warnings:[]}};});afterEach(cleanup);
it.each(['-100','100abc','1,5'])('số tiền draft %s giữ nguyên, đỏ và focus, không gửi khoản tiền khác',async value=>{
 view();const amount=screen.getByRole('textbox',{name:'Số tiền hoàn trả *'});fireEvent.change(amount,{target:{value}});fireEvent.click(screen.getByRole('button',{name:'Lập phiếu chi'}));
 await waitFor(()=>expect(amount.getAttribute('aria-invalid')).toBe('true'));expect(amount).toHaveProperty('value',value);await waitFor(()=>expect(document.activeElement).toBe(amount));expect(h.write).not.toHaveBeenCalled();expect(h.close).not.toHaveBeenCalled();
});
it('không lập yêu cầu hoàn tiền chưa từng thu trên hóa đơn âm, cũng không hỏi máy chủ',()=>{
 h.con={};view(-700,0);
 expect(h.hoi).toHaveBeenCalledWith([]);expect(h.hoi).not.toHaveBeenCalledWith(['i1']);
 expect(screen.queryByRole('button',{name:'Lập phiếu chi'})).toBeNull();
 expect(screen.getByRole('status').textContent).toContain('Không có tiền đã thu');
 expect(h.write).not.toHaveBeenCalled();
});
it('trần là số máy chủ trả, không phải đã thu trừ tổng; bỏ hai trường không được lưu và chỉ gửi lý do ở bước lập',async()=>{
 h.con=conHoan(300,{pending:150,refunded:50,credited:200});view(300,1000);
 expect(screen.getByText('Đã lập phiếu hoàn').nextElementSibling?.textContent).toContain('200');
 expect(screen.getByText('Đã tính vào tiền thừa của khách').nextElementSibling?.textContent).toContain('200');
 expect(screen.queryByText('Ngày hoàn trả *')).toBeNull();
 expect(screen.queryByText('Sổ quỹ chi *')).toBeNull();
 const input=screen.getByRole('textbox',{name:'Số tiền hoàn trả *'});
 expect(input).toHaveProperty('value','300');
 fireEvent.change(input,{target:{value:'301'}});
 fireEvent.click(screen.getByRole('button',{name:'Lập phiếu chi'}));
 await screen.findByText(/chỉ còn hoàn được/);
 expect(h.write).not.toHaveBeenCalled();
 fireEvent.change(input,{target:{value:'300'}});
 fireEvent.change(screen.getByRole('textbox',{name:'Ghi chú'}),{target:{value:'Đối chiếu'}});
 fireEvent.click(screen.getByRole('button',{name:'Lập phiếu chi'}));
 await waitFor(()=>expect(h.write).toHaveBeenCalledWith({invoice_id:'i1',amount:300,notes:'Đối chiếu'}));
});
it('partial hoàn trả giữ ID và draft, khóa lập lại; không đóng form',async()=>{
 h.write.mockRejectedValue(new FinancialWorkflowError('Đã lập phiếu rv1; cần đối chiếu trạng thái.','partial',[{id:'rv1',label:'Phiếu rv1'}],new TypeError('Failed to fetch')));view();
 fireEvent.change(screen.getByRole('textbox',{name:'Ghi chú'}),{target:{value:'Giữ nội dung hoàn trả'}});fireEvent.click(screen.getByRole('button',{name:'Lập phiếu chi'}));
 await screen.findByRole('alert');expect(screen.getByRole('alert').textContent).toContain('rv1');expect(screen.getByRole('button',{name:'Lập phiếu chi'})).toHaveProperty('disabled',true);expect(screen.getByRole('textbox',{name:'Ghi chú'})).toHaveProperty('value','Giữ nội dung hoàn trả');expect(h.close).not.toHaveBeenCalled();
});
it('lập xong thì nói Chưa chi, mở được phiếu và bấm Chi ngay tại chỗ; chi xong mới đóng',async()=>{
 view();fireEvent.click(screen.getByRole('button',{name:'Lập phiếu chi'}));
 expect((await screen.findByRole('link',{name:'PC-HOAN'})).getAttribute('href')).toBe('/income-expense/voucher/rv1');
 expect(screen.getByText(/chưa chi/)).toBeTruthy();expect(h.close).not.toHaveBeenCalled();
 fireEvent.click(screen.getByRole('button',{name:'Chi'}));expect(h.chi).toHaveBeenCalledWith({id:'rv1',organizationId:'org1'});
 expect(screen.queryByRole('button',{name:'Huỷ'})).toBeNull();
 act(()=>h.xong?.());expect(h.close).toHaveBeenCalledWith(false);
});
it('lập xong: nút Chi và Để sau cùng một hàng, cùng cỡ, cao 44px trên điện thoại',async()=>{
 view();fireEvent.click(screen.getByRole('button',{name:'Lập phiếu chi'}));
 const chi=await screen.findByRole('button',{name:'Chi'}),deSau=screen.getByRole('button',{name:'Để sau'});
 for(const nut of [chi,deSau])expect([...nut.classList]).toEqual(expect.arrayContaining(['min-h-11','flex-1']));
 const hang=deSau.parentElement!;expect([...hang.classList]).toContain('flex-row');expect([...hang.classList]).not.toContain('flex-col-reverse');
 // Khung bọc nút Chi không tự thành một ô riêng, nếu không hai nút lệch cỡ.
 expect(chi.parentElement!.parentElement).toBe(hang);expect(chi.parentElement!.className).toBe('contents');
});
it('không giữ sổ nào: hiện lý do, vẫn đóng được để người giữ sổ chi sau',async()=>{
 h.nut={rv1:{state:'CHUA_CHI',pay:{allowed:false,reason:'Bạn chưa giữ sổ quỹ nào.'},undo:{allowed:false},cancel:{allowed:false},warnings:[]}};
 view();fireEvent.click(screen.getByRole('button',{name:'Lập phiếu chi'}));
 expect(await screen.findByText('Bạn chưa giữ sổ quỹ nào.')).toBeTruthy();
 fireEvent.click(screen.getByRole('button',{name:'Để sau'}));expect(h.close).toHaveBeenCalledWith(false);
});
it('phần vượt đã giữ làm tiền thừa: thu vượt nhưng không lập được phiếu',()=>{
 h.con=conHoan(0,{credited:700});view();
 expect(screen.getByRole('status').textContent).toContain('không còn tiền dư');
 expect(screen.queryByRole('button',{name:'Lập phiếu chi'})).toBeNull();
});
it('thu đủ, khách đã chuyển sang phòng rẻ hơn: hỏi máy chủ và lập được phiếu hoàn phần giảm',async()=>{
 h.con=conHoan(200);view(1000,1000);expect(h.hoi).toHaveBeenCalledWith(['i1']);
 fireEvent.click(screen.getByRole('button',{name:'Lập phiếu chi'}));
 await waitFor(()=>expect(h.write).toHaveBeenCalledWith(expect.objectContaining({invoice_id:'i1',amount:200})));
});
it('chưa đọc được số còn hoàn: không cho lập, tải lại được',async()=>{
 const refetch=vi.fn();h.con={status:'error',isError:true,error:new TypeError('Failed to fetch'),refetch};view();
 expect(screen.queryByRole('button',{name:'Lập phiếu chi'})).toBeNull();
 fireEvent.click(screen.getByRole('button',{name:'Tải lại'}));await waitFor(()=>expect(refetch).toHaveBeenCalled());
});
it('máy khác vừa lập phiếu hoàn: số tiền theo số mới, ghi chú đang gõ còn nguyên, câu lỗi không mất',async()=>{
 const {rerender}=view();fireEvent.change(screen.getByRole('textbox',{name:'Ghi chú'}),{target:{value:'Đang gõ'}});
 h.con=conHoan(200,{pending:500});rerender(hop());
 await waitFor(()=>expect(screen.getByRole('textbox',{name:'Số tiền hoàn trả *'})).toHaveProperty('value','200'));
 expect(screen.getByRole('textbox',{name:'Ghi chú'})).toHaveProperty('value','Đang gõ');
 h.write.mockRejectedValue(new FinancialWorkflowError('Hoá đơn này không còn tiền dư để hoàn.','failure',[]));
 fireEvent.click(screen.getByRole('button',{name:'Lập phiếu chi'}));await screen.findByRole('alert');
 h.con=conHoan(0,{pending:700});rerender(hop());
 expect(screen.getByRole('alert').textContent).toContain('không còn tiền dư');
 expect(screen.getByRole('button',{name:'Lập phiếu chi'})).toHaveProperty('disabled',true);
});
