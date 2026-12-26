// @vitest-environment jsdom
import {cleanup,fireEvent,render,screen} from '@testing-library/react';
import {MemoryRouter,Route,Routes,useSearchParams} from 'react-router-dom';
import {afterEach,expect,it,vi} from 'vitest';
import type {ReactNode} from 'react';
const h=vi.hoisted(()=>({primaryError:null as unknown,relatedError:{code:'500',message:'raw SQL table'} as unknown,contracts:undefined as unknown,invoices:undefined as unknown,assets:undefined as unknown}));
const query=(data:unknown,error:unknown)=>({data,error,isError:!!error,isLoading:false,status:error?'error':'success',fetchStatus:'idle',refetch:vi.fn()});
vi.mock('@/components/layout/MainLayout',()=>({default:({title,subtitle,children}:{title:string;subtitle?:string;children:ReactNode})=><main><h1>{title}</h1><p>{subtitle}</p>{children}</main>}));
vi.mock('@/hooks/useRooms',()=>({useRoom:()=>query({id:'r',name:'Private room',code:'Private code',status:'AVAILABLE',rent_price:3000000,deposit_amount:3000000},h.primaryError),useRooms:()=>query(h.relatedError?undefined:[],h.relatedError)}));
vi.mock('@/hooks/useBuildings',()=>({useBuilding:()=>query({id:'b',name:'Private building',code:'Private code',status:'ACTIVE',type:'APARTMENT'},h.primaryError)}));
vi.mock('@/hooks/useCustomers',()=>({useCustomer:()=>query({id:'c',full_name:'Private customer'},h.primaryError)}));
vi.mock('@/hooks/useVehicles',()=>({useVehicles:()=>query(undefined,h.relatedError)}));
vi.mock('@/hooks/usePropertyDetailQueries',()=>({useRoomDetailContracts:()=>query(undefined,h.relatedError),useRoomDetailTenants:()=>query(undefined,h.relatedError),useRoomDetailInvoices:()=>query(undefined,h.relatedError),useRoomDetailAssets:()=>query(h.assets,h.relatedError),BUILDING_PAGE_SIZE:50,useBuildingDetailContracts:()=>query(h.contracts,h.relatedError),useBuildingDetailInvoices:()=>query(h.invoices,h.relatedError)}));
vi.mock('@/hooks/useAssetHandovers',()=>({HANDOVER_HISTORY_LIMIT:100,useRoomAssetHandovers:()=>query(undefined,h.relatedError),useVoidAssetHandover:()=>({mutate:vi.fn(),isPending:false})}));
vi.mock('@/hooks/useCustomerDetailContracts',()=>({useCustomerDetailContracts:()=>query(undefined,h.relatedError)}));
vi.mock('@/hooks/useMyPermissions',()=>({useMyPermissions:()=>({data:{rooms:{edit:false}}})}));
vi.mock('@/hooks/use-mobile',()=>({usePhoneViewport:()=>false}));
vi.mock('@/components/rooms/EditRoomDialog',()=>({EditRoomDialog:()=>null}));
vi.mock('@/components/buildings/EditBuildingDialog',()=>({EditBuildingDialog:()=>null}));
vi.mock('@/components/customers/DeleteCustomerDialog',()=>({default:()=>null}));
vi.mock('@/components/rooms/RoomTurnoverPanel',()=>({RoomTurnoverPanel:()=>null}));
vi.mock('@/components/deposits/RoomReservationPanel',()=>({RoomReservationPanel:()=>null}));
import Room from '../rooms/RoomDetailPage';
import Building from '../buildings/BuildingDetailPage';
import Customer from '../customers/CustomerDetailPage';
afterEach(()=>{cleanup();h.primaryError=null;h.relatedError={code:'500',message:'raw SQL table'};h.assets=undefined;h.invoices=undefined;h.contracts=undefined;});
it('mở hợp đồng đang hiệu lực trước, hiện tổng và về trang đầu khi đổi bộ lọc',()=>{
 h.relatedError=null;
 h.contracts={total:120,active:68,rows:[]};
 open(<Building/>);
 fireEvent.mouseDown(screen.getByRole('tab',{name:/Hợp đồng.*68.*120/}),{button:0,ctrlKey:false});
 const active=screen.getByRole('button',{name:'Đang hiệu lực'});
 expect(active.getAttribute('aria-pressed')).toBe('true');
 fireEvent.click(screen.getByRole('button',{name:'Trang sau'}));
 expect(screen.getByText('Trang 2 / 2')).toBeTruthy();
 fireEvent.click(screen.getByRole('button',{name:'Tất cả hợp đồng'}));
 expect(active.getAttribute('aria-pressed')).toBe('false');
 expect(screen.getByText('Trang 1 / 3')).toBeTruthy();
});
it('hiện đúng tổng hóa đơn, không gán khách từ hợp đồng khác phòng và phân trang',()=>{
 h.relatedError=null;
 h.invoices={total:55,rows:[{id:'i',invoice_number:'TEST-I',room_id:'r',room:{name:'P101',building_id:'id'},contract:{room_id:'r2',tenant:{full_name:'Sai phòng'}},due_date:'2026-12-20',total_amount:100,status:'APPROVED'}]};
 open(<Building/>);
 fireEvent.mouseDown(screen.getByRole('tab',{name:/Hóa đơn \(55\)/}),{button:0,ctrlKey:false});
 expect(screen.getByText('Cần đối chiếu hợp đồng')).toBeTruthy();
 expect(screen.queryByText('Sai phòng')).toBeNull();
 fireEvent.click(screen.getByRole('button',{name:'Trang sau'}));
 expect(screen.getByText('Trang 2 / 2')).toBeTruthy();
});
function open(element:ReactNode){render(<MemoryRouter initialEntries={['/detail/id']}><Routes><Route path="/detail/:id" element={element}/></Routes></MemoryRouter>);}
it.each([['room',<Room/>],['building',<Building/>],['customer',<Customer/>]])('hides cached %s identity after permission is revoked',(_name,element)=>{
 h.primaryError={code:'42501',message:'denied'};open(element);
 expect(screen.getAllByRole('alert').length).toBeGreaterThan(0);
 expect(document.body.textContent).not.toContain('Private');expect(document.body.textContent).not.toContain('raw SQL');
});
it.each([['Khách hàng','khách hàng đang thuê phòng'],['Hợp đồng','hợp đồng của phòng'],['Tài sản','tài sản của phòng'],['Hóa đơn','hóa đơn của phòng']])('shows room %s load failure inside the tab instead of an empty list', (tab,label)=>{
 open(<Room/>);const trigger=screen.getByRole('tab',{name:new RegExp(tab)});expect(trigger.textContent).toContain('…');
 fireEvent.mouseDown(trigger,{button:0,ctrlKey:false});
 expect(screen.getByText(`Chưa tải được ${label}.`)).toBeTruthy();expect(document.body.textContent).not.toContain('raw SQL');
 expect(document.body.textContent).not.toMatch(/Chưa có (hợp đồng|tài sản|hóa đơn)/);
});
it('hiện đúng chữ tình trạng của đồ trong phòng',()=>{
 h.relatedError=null;h.assets=['NEW','GOOD','FAIR','POOR','BROKEN'].map(condition=>({id:condition,name:'Món '+condition,quantity:1,condition,value:0}));open(<Room/>);
 fireEvent.mouseDown(screen.getByRole('tab',{name:/Tài sản/}),{button:0,ctrlKey:false});
 for(const [condition,label] of [['NEW','Mới'],['GOOD','Tốt'],['FAIR','Khá'],['POOR','Kém'],['BROKEN','Hỏng']])expect(screen.getByRole('row',{name:new RegExp('Món '+condition)}).textContent).toContain(label);
});
it('blocks building statistics when the rooms source fails',()=>{
 open(<Building/>);expect(screen.getByText('Chưa tải được thống kê phòng của tòa nhà.')).toBeTruthy();
 expect(screen.getByRole('tab',{name:/Căn hộ/}).textContent).toContain('…');
});
it.each([['Hợp đồng','hợp đồng của tòa nhà'],['Hóa đơn','hóa đơn của tòa nhà']])('shows building %s failure rather than zero/empty', (tab,label)=>{
 open(<Building/>);fireEvent.mouseDown(screen.getByRole('tab',{name:new RegExp(tab)}),{button:0,ctrlKey:false});
 expect(screen.getByText(`Chưa tải được ${label}.`)).toBeTruthy();expect(document.body.textContent).not.toMatch(/Chưa có (hợp đồng|hóa đơn)/);
});

it('từ chi tiết tòa mở danh sách căn hộ đúng tòa', () => {
  h.relatedError = null;
  function Rooms() {
    const [params] = useSearchParams();
    return <output>{params.get('building_id')}</output>;
  }
  render(
    <MemoryRouter initialEntries={['/buildings/b']}>
      <Routes>
        <Route path="/buildings/:id" element={<Building />} />
        <Route path="/apartments" element={<Rooms />} />
      </Routes>
    </MemoryRouter>,
  );
  fireEvent.mouseDown(screen.getByRole('tab', { name: /Căn hộ/ }), { button: 0, ctrlKey: false });
  fireEvent.click(screen.getByRole('button', { name: 'Quản lý căn hộ' }));
  expect(screen.getByText('b', { selector: 'output' }).textContent).toBe('b');
});
