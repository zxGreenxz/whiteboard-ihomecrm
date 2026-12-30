import type {ReactNode} from 'react';
// @vitest-environment jsdom
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,beforeEach,it,expect,vi} from 'vitest';
const h=vi.hoisted(()=>({save:vi.fn(),publish:vi.fn()}));
const alerts=vi.hoisted(()=>({settings:vi.fn(), update:vi.fn()}));
vi.mock('@/hooks/useProfitReminderSettings',()=>({useProfitReminderSettings:alerts.settings}));
vi.mock('@/hooks/useBuildings',()=>({useUpdateBuilding:()=>({mutate:alerts.update,isPending:false})}));
vi.mock('@/lib/vnDate',()=>({vnTodayISO:()=> '2027-01-01'}));
vi.mock('@/components/layout/MainLayout',()=>({default:({children}:{children:ReactNode})=><>{children}</>}));
vi.mock('@/components/errors/QueryRegion',()=>({QueryRegion:({children}:{children:ReactNode})=><>{children}</>}));
vi.mock('@/hooks/useFeeConfigMatrix',()=>({FEE_KINDS:[{key:'dien',label:'Tiền điện'}],useSaveFeeConfig:()=>({mutateAsync:h.save,isPending:false})}));
vi.mock('@/hooks/useSpecialFeePrices',()=>({useSetSpecialFeePrice:()=>({mutateAsync:h.publish,isPending:false}),useSpecialFeePrices:()=>({data:[],byCell:new Map([['b1:dien',{amount:null,canEdit:true}]]),publishedCount:0,canEditAny:true,isLoading:false})}));
vi.mock('sonner',()=>({toast:{success:vi.fn(),error:vi.fn()}}));
import FeeDetails from '../FeeDetails';
import MissingExpenseSettingsDialog from '@/components/reports/MissingExpenseSettingsDialog';
const cell = { buildingId:'b1', buildingName:'Tòa Demo', feeCategory:'dien' as const, defaultAmount:100000,
  providerCode:'', accountHolder:'', defaultAccountId:null, defaultAccountName:null, notApplicable:false,
  isDeclared:true, lastVoucherDate:null, voucherCount:0 };
const price = { ...cell, amount:null, canEdit:true, effectiveFrom:null, source:null };
beforeEach(()=>{alerts.settings.mockReturnValue({data:[]});});
it('giá chung có hiệu lực với cảnh báo từ tháng hiện tại, quy tắc riêng không điền thay giá đóng phí', () => {
  alerts.settings.mockReturnValue({data:[{buildingId:'b1',feeCategory:'dien',applicable:false,suggestedAmount:230000}]});
  render(<FeeDetails orgId="org" cell={cell} price={price} month="2026-12"/>);
  expect(alerts.settings).toHaveBeenCalledWith('2026-12',true,'org','b1');
  expect(screen.getByText(/Giá mỗi kỳ là số gợi ý khi đóng phí/).textContent).toContain('tháng hiện tại (2027-01)');
  expect(screen.getByText(/Quy tắc riêng 2026-12/).textContent).toContain('Nhắc thiếu phiếu tắt · Gợi ý cho báo cáo 230.000đ');
  fireEvent.click(screen.getByRole('button',{name:'Sửa gợi ý Tiền điện của Tòa Demo'}));
  expect(screen.getByPlaceholderText('Giá mỗi kỳ')).toHaveProperty('value','100000');
});
it('bánh răng nêu rõ kỳ áp dụng, chỉ đánh dấu Bật/Tắt riêng của đúng tòa, vẫn lưu cờ chung', () => {
  alerts.settings.mockReturnValue({data:[
    {buildingId:'b1',feeCategory:'rac',applicable:true},
    {buildingId:'b1',feeCategory:'internet',applicable:false},
    {buildingId:'b1',feeCategory:'dien',applicable:null,suggestedAmount:230000},
    {buildingId:'b2',feeCategory:'nuoc',applicable:true},
  ]});
  render(<MissingExpenseSettingsDialog open onOpenChange={vi.fn()} orgId="org" period="2026-12-01"
    building={{id:'b1',name:'Tòa Demo',hidden_fixed_expenses:['rac']}}/>);
  expect(alerts.settings).toHaveBeenCalledWith('2026-12-01',true,'org','b1');
  expect(screen.getByText(/từ tháng hiện tại/).textContent).toContain('Chi phí theo tòa → Cảnh báo lợi nhuận');
  expect(screen.getByText(/không áp dụng cho tháng 2026-12/)).toBeTruthy();
  expect(screen.getAllByText(/Quy tắc riêng 2026-12/)).toHaveLength(2);
  expect(screen.getByRole('checkbox',{name:/Rác.*Quy tắc riêng.*Bật/}).getAttribute('aria-checked')).toBe('false');
  fireEvent.click(screen.getByRole('checkbox',{name:/Internet.*Quy tắc riêng.*Tắt/}));
  fireEvent.click(screen.getByRole('button',{name:'Lưu'}));
  expect(alerts.update).toHaveBeenCalledWith({id:'b1',updates:{hidden_fixed_expenses:['rac','internet']}},expect.anything());
});
afterEach(cleanup);beforeEach(()=>{vi.clearAllMocks();h.save.mockResolvedValue('config1');h.publish.mockResolvedValue({effectiveFrom:'2026-09'});});
it.each(['-10','abc2','1.5'])('công bố giá %s không được đổi thành số tiền khác',async raw=>{
 render(<FeeDetails orgId="org" cell={cell} price={price} month="2026-11"/>);fireEvent.click(screen.getByRole('button',{name:'Công bố giá'}));const input=screen.getByRole('textbox',{name:'Mức phí mỗi tháng'});fireEvent.change(input,{target:{value:raw}});fireEvent.click(screen.getByRole('button',{name:/^Công bố$/}));await screen.findByRole('alert');expect(input).toHaveProperty('value',raw);expect(input.getAttribute('aria-invalid')).toBe('true');await waitFor(()=>expect(document.activeElement).toBe(input));expect(h.publish).not.toHaveBeenCalled();
});
it('gợi ý giá invalid giữ bản nháp và focus, không gọi lưu cấu hình',async()=>{
 render(<FeeDetails orgId="org" cell={cell} price={price} month="2026-11"/>);fireEvent.click(screen.getByRole('button',{name:'Sửa gợi ý Tiền điện của Tòa Demo'}));const input=screen.getByPlaceholderText('Giá mỗi kỳ');fireEvent.change(input,{target:{value:'-10'}});fireEvent.keyDown(input,{key:'Enter'});await screen.findByRole('alert');expect(input).toHaveProperty('value','-10');expect(input.getAttribute('aria-invalid')).toBe('true');await waitFor(()=>expect(document.activeElement).toBe(input));expect(h.save).not.toHaveBeenCalled();
});
it('giá nguyên có dấu ngăn nghìn hợp lệ giữ đúng giá trị',async()=>{
 render(<FeeDetails orgId="org" cell={cell} price={price} month="2026-11"/>);fireEvent.click(screen.getByRole('button',{name:'Công bố giá'}));fireEvent.change(screen.getByRole('textbox',{name:'Mức phí mỗi tháng'}),{target:{value:'1.500.000'}});fireEvent.click(screen.getByRole('button',{name:/^Công bố$/}));await waitFor(()=>expect(h.publish).toHaveBeenCalledWith(expect.objectContaining({amount:1500000})));
});
