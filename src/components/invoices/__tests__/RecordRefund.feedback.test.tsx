import type {ComponentProps} from 'react';
// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {MemoryRouter} from 'react-router-dom';
import {beforeEach,afterEach,it,expect,vi} from 'vitest';
const h=vi.hoisted(()=>({write:vi.fn(),close:vi.fn(),chi:vi.fn(),nut:{} as Record<string,unknown>,xong:null as null|(()=>void)}));
vi.mock('@/hooks/thu-chi/useThuChiNut',()=>({useThuChiNut:()=>({data:h.nut,isError:false,isFetching:false,refetch:vi.fn()})}));
vi.mock('@/components/thu-chi/useHopPhieu',()=>({useHopPhieu:(xong:()=>void)=>{h.xong=xong;return {chi:h.chi,hop:null};}}));
vi.mock('@/hooks/useInvoicePayments',()=>({useRecordRefundRPC:()=>({mutateAsync:h.write,isPending:false})}));
import RecordRefundDialog from '../RecordRefundDialog';
import {FinancialWorkflowError} from '@/lib/financialWorkflow';
const view=(total=300, paid=1000)=>render(<RecordRefundDialog open onOpenChange={h.close} invoice={{id:'i1',total_amount:total,paid_amount:paid,organization_id:'org1',building:{name:'Demo'}} as unknown as ComponentProps<typeof RecordRefundDialog>['invoice']}/>,{wrapper:MemoryRouter});
beforeEach(()=>{vi.clearAllMocks();h.write.mockResolvedValue({id:'rv1',code:'PC-HOAN'});h.nut={rv1:{state:'CHUA_CHI',pay:{allowed:true,reason:null},undo:{allowed:false},cancel:{allowed:true},warnings:[]}};});afterEach(cleanup);
it.each(['-100','100abc','1,5'])('số tiền draft %s giữ nguyên, đỏ và focus, không gửi khoản tiền khác',async value=>{
 view();const amount=screen.getByRole('textbox',{name:'Số tiền hoàn trả *'});fireEvent.change(amount,{target:{value}});fireEvent.click(screen.getByRole('button',{name:'Lập phiếu chi'}));
 await waitFor(()=>expect(amount.getAttribute('aria-invalid')).toBe('true'));expect(amount).toHaveProperty('value',value);await waitFor(()=>expect(document.activeElement).toBe(amount));expect(h.write).not.toHaveBeenCalled();expect(h.close).not.toHaveBeenCalled();
});
it('không lập yêu cầu hoàn tiền chưa từng thu trên hóa đơn âm',()=>{
 view(-700,0);
 expect(screen.queryByRole('button',{name:'Lập phiếu chi'})).toBeNull();
 expect(screen.getByRole('status').textContent).toContain('Không có tiền đã thu');
 expect(h.write).not.toHaveBeenCalled();
});
it('giữ trần đã thu, bỏ hai trường không được lưu và chỉ gửi lý do ở bước lập',async()=>{
 view(-700,300);
 expect(screen.queryByText('Ngày hoàn trả *')).toBeNull();
 expect(screen.queryByText('Sổ quỹ chi *')).toBeNull();
 const input=screen.getByRole('textbox',{name:'Số tiền hoàn trả *'});
 fireEvent.change(input,{target:{value:'301'}});
 fireEvent.click(screen.getByRole('button',{name:'Lập phiếu chi'}));
 await screen.findByText(/vượt mức đã thu/);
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
it('không giữ sổ nào: hiện lý do, vẫn đóng được để người giữ sổ chi sau',async()=>{
 h.nut={rv1:{state:'CHUA_CHI',pay:{allowed:false,reason:'Bạn chưa giữ sổ quỹ nào.'},undo:{allowed:false},cancel:{allowed:false},warnings:[]}};
 view();fireEvent.click(screen.getByRole('button',{name:'Lập phiếu chi'}));
 expect(await screen.findByText('Bạn chưa giữ sổ quỹ nào.')).toBeTruthy();
 fireEvent.click(screen.getByRole('button',{name:'Để sau'}));expect(h.close).toHaveBeenCalledWith(false);
});
