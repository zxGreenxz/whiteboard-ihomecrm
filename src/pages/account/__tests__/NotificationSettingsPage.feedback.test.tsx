// @vitest-environment jsdom
import {cleanup,fireEvent,render,screen} from '@testing-library/react';
import {MemoryRouter,Route,Routes,useLocation} from 'react-router-dom';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
const m=vi.hoisted(()=>({perms:{} as Record<string,unknown>,phone:false,org:{} as Record<string,unknown>,cards:[] as string[]}));
const {stub}=vi.hoisted(()=>({stub:(name:string)=>({default:(props:Record<string,unknown>)=>{m.cards.push(`${name}:${JSON.stringify(props)}`);return <section aria-label={name}/>;}})}));
vi.mock('@/hooks/use-mobile',()=>({usePhoneViewport:()=>m.phone}));
vi.mock('@/components/layout/MainLayout',()=>({default:({children,title}:{children:React.ReactNode;title?:string})=><main><h1>{title}</h1>{children}</main>}));
vi.mock('@/hooks/useMyPermissions',()=>({useMyPermissions:()=>({data:m.perms})}));
vi.mock('@/contexts/OrganizationContext',()=>({useOrganization:()=>m.org}));
vi.mock('@/components/notifications/NotificationMembers',()=>stub('Cài đặt thành viên'));
vi.mock('@/components/notifications/PushNotificationSettings',()=>stub('Thiết bị này'));
vi.mock('@/components/notifications/PushDevicesCard',()=>stub('Thiết bị đã đăng ký'));
vi.mock('@/components/notifications/NotificationPreferencesCard',()=>stub('Loại thông báo'));
vi.mock('@/components/notifications/NotificationQuietHoursCard',()=>stub('Giờ yên của tôi'));
vi.mock('@/components/notifications/NotificationOrgConfigCard',()=>stub('Cấu hình công ty'));
vi.mock('@/components/notifications/NotificationDeliveryHealthCard',()=>stub('Sức khoẻ giao thông báo'));
import NotificationSettingsPage from '../NotificationSettingsPage';
beforeEach(()=>{m.cards=[];m.phone=false;m.perms={};m.org={selectedOrganizationId:'org-a',organization:{id:'org-a',name:'Công ty A'},isLoading:false,isError:false,isMultiOrg:false,refetchOrganizations:vi.fn()};});
afterEach(cleanup);
const tab=(name:string)=>fireEvent.mouseDown(screen.getByRole('tab',{name}),{button:0});
vi.mock('@/components/notifications/PushSetupNotice',()=>({PushSetupNotice:({openDevice}:{openDevice:()=>void})=><button onClick={openDevice}>Bật thông báo đẩy</button>}));
it('mở mục thiết bị qua liên kết chia sẻ và nút ngay trong trang',()=>{
 render(<MemoryRouter initialEntries={['/account/notifications?tab=device']}><NotificationSettingsPage/></MemoryRouter>);
 expect(screen.getByRole('region',{name:'Thiết bị này'})).toBeTruthy();
 tab('Của tôi');
 fireEvent.click(screen.getByRole('button',{name:'Bật thông báo đẩy'}));
 expect(screen.getByRole('tab',{name:'Thiết bị'}).getAttribute('aria-selected')).toBe('true');
});
const renderPage=()=>render(<MemoryRouter><NotificationSettingsPage/></MemoryRouter>);

it('mọi thành viên thấy mục thiết bị, loại thông báo, giờ yên và nhắc cục bộ; không có settings.view thì không thấy mục công ty',()=>{
 renderPage();
 for(const name of ['Loại thông báo','Giờ yên của tôi']) expect(screen.getByRole('region',{name})).toBeTruthy();
 expect(screen.queryByRole('tab',{name:'Thành viên'})).toBeNull();
 expect(screen.queryByRole('tab',{name:'Công ty'})).toBeNull();
 tab('Thiết bị');
 for(const name of ['Thiết bị này','Thiết bị đã đăng ký']) expect(screen.getByRole('region',{name})).toBeTruthy();
 expect(screen.queryByRole('region',{name:'Cấu hình công ty'})).toBeNull();
 expect(screen.queryByRole('region',{name:'Sức khoẻ giao thông báo'})).toBeNull();
 expect(screen.getByText(/nhắc cục bộ trên thiết bị này/)).toBeTruthy();
 expect(screen.getByRole('link',{name:/Mở cài đặt nhắc hẹn/}).getAttribute('href')).toBe('/viec-cua-toi?mo=nhac-hen');
 expect(m.cards).toContain('Loại thông báo:{"organizationId":"org-a"}');
});
it('có settings.view thì thấy cấu hình công ty theo công ty đang chọn; sửa cần settings.edit',()=>{
 m.perms={settings:{view:true}};renderPage();
 tab('Thành viên');
 expect(m.cards).toContain('Cài đặt thành viên:{"organizationId":"org-a","canEdit":false}');
 tab('Công ty');
 expect(screen.getByRole('region',{name:'Cấu hình công ty'})).toBeTruthy();
 expect(screen.getByRole('region',{name:'Sức khoẻ giao thông báo'})).toBeTruthy();
 expect(m.cards).toContain('Cấu hình công ty:{"organizationId":"org-a","organizationName":"Công ty A","canEdit":false}');
});
it('điện thoại dùng vỏ app toàn màn hình, nội dung giữ nguyên',()=>{
 m.phone=true;const {container}=renderPage();
 expect(container.querySelector('.cm-app')).toBeTruthy();
 expect(screen.getByRole('heading',{name:'Cài đặt thông báo'})).toBeTruthy();
 tab('Thiết bị');expect(screen.getByRole('region',{name:'Thiết bị này'})).toBeTruthy();
});
describe('nút quay lại trên điện thoại (SETTINGS-6)',()=>{
 function ViTri(){const l=useLocation();return <output data-testid="loc">{l.pathname}</output>;}
 const dungMobile=()=>render(<MemoryRouter initialEntries={['/notifications','/account/notifications']} initialIndex={1}>
  <Routes><Route path="/account/notifications" element={<NotificationSettingsPage/>}/><Route path="*" element={<ViTri/>}/></Routes></MemoryRouter>);
 afterEach(()=>window.history.replaceState(null,''));
 it('có lịch sử trong app (history.state.idx > 0) ⇒ quay lại trang trước (vd /notifications)',()=>{
  m.phone=true;window.history.replaceState({idx:1},'');dungMobile();
  fireEvent.click(screen.getByRole('button',{name:'Quay lại'}));
  expect(screen.getByTestId('loc').textContent).toBe('/notifications');
 });
 it('mở thẳng (không có lịch sử trong app) ⇒ về /account/profile',()=>{
  m.phone=true;window.history.replaceState(null,'');dungMobile();
  fireEvent.click(screen.getByRole('button',{name:'Quay lại'}));
  expect(screen.getByTestId('loc').textContent).toBe('/account/profile');
 });
});
it('chưa tải được danh sách công ty thì báo lỗi, không dựng sở thích cho công ty rỗng',()=>{
 m.org={...m.org,selectedOrganizationId:null,organization:null,isError:true};renderPage();
 expect(screen.getByRole('alert').textContent).toContain('Chưa tải được danh sách công ty');
 expect(screen.queryByRole('region',{name:'Loại thông báo'})).toBeNull();
});
