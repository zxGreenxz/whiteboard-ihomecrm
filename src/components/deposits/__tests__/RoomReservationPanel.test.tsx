// @vitest-environment jsdom
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {RoomReservationPanel} from '../RoomReservationPanel';
const m=vi.hoisted(()=>({actor:'actor',query:{isLoading:false,isError:false,data:{server_today:'2026-09-28',reservations:[] as unknown[]},refetch:vi.fn()},mutate:vi.fn(),assign:vi.fn(),perms:{__superadmin:true} as Record<string,unknown>}));
vi.mock('@/hooks/useRoomReservations',()=>({useRoomReservations:()=>m.query,useUpdateRoomReservation:()=>({mutateAsync:m.mutate,isPending:false}),useAssignRoomReservationCustomer:()=>({mutateAsync:m.assign,isPending:false})}));
vi.mock('@/components/contracts/CustomerSelectionDialog',()=>({CustomerSelectionDialog:({onSelect}:{onSelect:(c:unknown[])=>void})=><div><button onClick={()=>onSelect([{id:'cust-1',full_name:'Khách Thật',phone:'0911',id_number:null}])}>Chọn một khách</button><button onClick={()=>onSelect([])}>Chọn không ai</button></div>}));
vi.mock('@/hooks/useMyPermissions',()=>({useMyPermissions:()=>({data:m.perms})}));
vi.mock('@/hooks/useAuth',()=>({useAuth:()=>({data:{id:m.actor}})}));
vi.mock('@/hooks/useAccounts',()=>({useAccounts:()=>({data:[{id:'virtual',name:'Nội bộ',is_virtual:true},{id:'account',name:'Sổ thu'}]})}));
vi.mock('../ReservationSettlementDialog',()=>({ReservationSettlementDialog:()=>null}));
vi.mock('sonner',()=>({toast:{error:vi.fn()}}));
const row={id:'hold1',building_id:'building',room_id:'room',customer_name:'Khách A',customer_phone:'0900',room_name:'101',building_name:'A',revision:3,hold_until:'2026-09-25',overdue:true,status:'HOLD',claim_status:'LIVE',received_amount:0,receipts:[],notes:null,history:[]};
beforeEach(()=>{vi.clearAllMocks();m.actor='actor';m.perms={__superadmin:true};m.query.isError=false;m.query.data.reservations=[row];m.mutate.mockResolvedValue(row);m.assign.mockResolvedValue(row);});afterEach(cleanup);
describe('reservation queue follows live claims',()=>{
 it('keeps cancelled and forfeited vouchers distinct from receipts transferred to the signed contract',()=>{
  m.query.data.reservations=[{...row,status:'CONVERTED',claim_status:'CONSUMED',receipts:[
   {source_voucher_id:'cancelled',code:'PT-CANCELLED',released:true,received:false,amount:40000,approval_status:'CANCELLED'},
   {source_voucher_id:'settled',code:'PT-SETTLED',released:true,received:false,amount:20000,approval_status:'APPROVED'},
   {source_voucher_id:'linked',code:'PT-LINKED',released:false,received:false,amount:60000,approval_status:'APPROVED'},
  ]}];
  render(<RoomReservationPanel roomId="room"/>);
  expect(screen.getByText('PT-CANCELLED').parentElement?.textContent).toContain('Đã xử lý/hủy');
  expect(screen.getByText('PT-SETTLED').parentElement?.textContent).toContain('Đã xử lý/hủy');
  expect(screen.getByText('PT-LINKED').parentElement?.textContent).toContain('Đã chuyển hợp đồng');
 });
 it('shows overdue as still held and cancel sends exact CAS; no auto action occurs',async()=>{
  render(<RoomReservationPanel roomId="room"/>);expect(screen.getByText(/Quá hạn.*vẫn giữ chỗ/)).not.toBeNull();expect(m.mutate).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'Hủy giữ chỗ'}));await waitFor(()=>expect(m.mutate).toHaveBeenCalledOnce());expect(m.mutate.mock.calls[0][0]).toMatchObject({reservationId:'hold1',expectedRevision:3,action:'CANCEL'});expect(m.mutate.mock.calls[0][0]).not.toHaveProperty('receipt');
 });
 it('separates deadline adjustment and positive topup, keeps money source state visible',async()=>{
  render(<RoomReservationPanel roomId="room"/>);fireEvent.click(screen.getByRole('button',{name:'Điều chỉnh hạn'}));const hold=screen.getByLabelText('Giữ chỗ đến');fireEvent.change(hold,{target:{value:'02102026'}});fireEvent.blur(hold);fireEvent.click(screen.getByRole('button',{name:'Lưu hạn'}));await waitFor(()=>expect(m.mutate).toHaveBeenCalledOnce());expect(m.mutate.mock.calls[0][0]).toMatchObject({action:'UPDATE',changes:{holdUntil:'2026-10-02'}});
 });
 it('shows the original reminder even after a historical assignment',()=>{
  m.query.data.reservations=[{...row,customer_id:'customer',customer_hint:'Anh Hùng xe máy'}];
  render(<RoomReservationPanel roomId="room"/>);
  expect(screen.getByText('Anh Hùng xe máy')).toBeTruthy();
  expect(screen.queryByRole('button',{name:'Gắn khách'})).toBeNull();
 });
 it('hides Gắn khách without deposits.edit and for reservations that already have a customer',()=>{
  m.query.data.reservations=[{...row,customer_id:null,customer_hint:'Anh Hùng'}];m.perms={deposits:{view:true,edit:false}};const{unmount}=render(<RoomReservationPanel roomId="room"/>);expect(screen.queryByRole('button',{name:'Gắn khách'})).toBeNull();unmount();
  m.perms={__superadmin:true};m.query.data.reservations=[{...row,customer_id:'cust-9',customer_hint:null}];render(<RoomReservationPanel roomId="room"/>);expect(screen.queryByRole('button',{name:'Gắn khách'})).toBeNull();expect(screen.getByText(/Khách A/)).not.toBeNull();
 });
 it('read failures remain an error and do not show an empty available room',()=>{
  m.query.isError=true;render(<RoomReservationPanel roomId="room"/>);expect(screen.getByRole('alert').textContent).toContain('Không tải được');expect(screen.queryByText('Chưa có giữ chỗ')).toBeNull();expect(m.mutate).not.toHaveBeenCalled();
 });
});

it('bổ sung cọc chỉ liệt kê sổ thật, phiếu gửi đúng sổ đã chọn',async()=>{
 render(<RoomReservationPanel roomId="room"/>);
 fireEvent.click(screen.getByRole('button',{name:'Bổ sung cọc'}));
 expect(screen.queryByText('Nội bộ')).toBeNull();
 fireEvent.change(screen.getByLabelText('Sổ quỹ bổ sung cọc'),{target:{value:'account'}});
 fireEvent.change(screen.getByLabelText('Số tiền bổ sung'),{target:{value:'250000'}});
 fireEvent.click(screen.getByRole('button',{name:'Tạo phiếu bổ sung cọc'}));
 await waitFor(()=>expect(m.mutate).toHaveBeenCalledOnce());
 expect(m.mutate.mock.calls[0][0]).toMatchObject({action:'TOPUP',receipt:{accountId:'account',amount:250000}});
});

it('đổi người đăng nhập thì bổ sung cọc phải chọn lại sổ dù vẫn thấy sổ vừa chọn', () => {
  const { rerender } = render(<RoomReservationPanel roomId="room" />);
  const open = () => fireEvent.click(screen.getByRole('button', { name: 'Bổ sung cọc' }));
  const book = () => screen.getByLabelText('Sổ quỹ bổ sung cọc');
  open();
  fireEvent.change(book(), { target: { value: 'account' } });
  expect(book()).toHaveProperty('value', 'account');
  m.actor = 'other';
  rerender(<RoomReservationPanel roomId="room" />);
  if (!screen.queryByLabelText('Sổ quỹ bổ sung cọc')) open();
  expect(screen.getByText('Sổ thu')).toBeTruthy();
  expect(book()).toHaveProperty('value', '');
});
