// @vitest-environment jsdom
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen} from '@testing-library/react';
import {MemoryRouter} from 'react-router-dom';
const q=(data:unknown)=>({data,status:'success',fetchStatus:'idle',isLoading:false,isError:false,error:null,refetch:vi.fn()});
const h=vi.hoisted(()=>({update:vi.fn(), saveLogo:vi.fn()}));
vi.mock('@/lib/companyLogo',()=>({saveCompanyLogo:h.saveLogo}));
vi.mock('../VoucherWarningSettingsCard',()=>({VoucherWarningSettingsCard:()=>null}));
vi.mock('@/hooks/useIsAdmin',()=>({useIsSuperAdmin:()=>({data:false,isSuccess:true})}));
vi.mock('@/components/layout/MainLayout',()=>({default:({children}:{children:React.ReactNode})=><>{children}</>}));
vi.mock('@/hooks/useSettings',()=>({
 useGeneralSettings:()=>q({contract_show_expiring_status:true}),
 useUpdateGeneralSetting:()=>({mutate:h.update,isPending:false}),
 useCompanyInfo:()=>q({company_name:'A'}),
 useUpdateCompanyInfo:()=>({mutateAsync:vi.fn(),isPending:false}),
 useAcceptanceGeofenceSetting:()=>q({enabled:true,radius_m:70}),
 useUpdateAcceptanceGeofenceSetting:()=>({mutate:vi.fn(),isPending:false}),
}));
vi.mock('@/hooks/useAccountingStandard',()=>({useAccountingStandard:()=>q(null),useSetAccountingStandard:()=>({mutate:vi.fn(),isPending:false})}));
vi.mock('@/hooks/useIeAutoApproveThreshold',()=>({useIeAutoApproveThreshold:()=>q(null),useSetIeAutoApproveThreshold:()=>({mutate:vi.fn(),isPending:false})}));
vi.mock('@/hooks/useAuth',()=>({useAuth:()=>({data:{id:'actor'}})}));
vi.mock('@/integrations/supabase/client',()=>({supabase:{}}));
vi.mock('sonner',()=>({toast:{success:vi.fn(),error:vi.fn()}}));
import GeneralSettingsPage from '../GeneralSettingsPage';
beforeEach(()=>vi.clearAllMocks());afterEach(cleanup);
const renderTab=(tab:string)=>render(<MemoryRouter initialEntries={[`/settings/general?tab=${tab}`]}><GeneralSettingsPage/></MemoryRouter>);

it('logo tải chưa lưu không thay ảnh hiện tại, có thể chọn lại chính tệp vừa thử', async () => {
  h.saveLogo.mockResolvedValueOnce({ status: 'uploaded', url: 'blob:pending' })
    .mockResolvedValueOnce({ status: 'saved', url: 'blob:confirmed' });
  renderTab('basic');
  const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  const file = new File(['logo'], 'logo.png', { type: 'image/png' });
  const choose = () => {
    Object.defineProperty(input, 'value', { configurable: true, writable: true, value: 'logo.png' });
    fireEvent.change(input, { target: { files: [file] } });
    expect(input.value).toBe('');
  };
  choose();
  expect(screen.getByText('Đang tải logo…')).toBeTruthy();
  expect(await screen.findByText(/chưa xác nhận được đã lưu/)).toBeTruthy();
  expect(screen.queryByAltText('Logo')).toBeNull();
  choose();
  expect((await screen.findByAltText('Logo')).getAttribute('src')).toBe('blob:confirmed');
  expect(h.saveLogo).toHaveBeenCalledTimes(2);
});

it('tab Thông báo không còn công tắc giả, chỉ dẫn sang trang Cài đặt thông báo',()=>{
 renderTab('notification');
 expect(screen.queryByText('Nhắc ngày lập hóa đơn')).toBeNull();
 expect(screen.queryByText('Nhắc hạn thanh toán')).toBeNull();
 expect(screen.getByRole('link',{name:/Mở Cài đặt thông báo/}).getAttribute('href')).toBe('/account/notifications');
 expect(screen.queryAllByRole('switch')).toHaveLength(0);
});
it('tab Hợp đồng không còn công tắc "Nhận thông báo quá hạn HĐ"',()=>{
 renderTab('contract');
 expect(screen.getByText('Hiển thị trạng thái sắp hết hạn')).toBeTruthy();
 expect(screen.queryByText('Nhận thông báo quá hạn HĐ')).toBeNull();
});
