// @vitest-environment jsdom
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {QuickDepositModal} from '../QuickDepositModal';
import type {Room} from '../sampleData';
const m=vi.hoisted(()=>({user:'user1',books:[] as unknown[],create:vi.fn(),legacy:vi.fn(),rpc:vi.fn(),error:vi.fn(),options:vi.fn()}));
vi.mock('@/hooks/useDepositIncomeHold',()=>({useDepositIncomeHold:()=>({data:null,isError:false,isLoading:false,status:'success',refetch:vi.fn()})}));
vi.mock('@/hooks/useRoomReservations',()=>({useCreateRoomReservation:(options:unknown)=>{m.options(options);return{mutateAsync:m.create,isPending:false};}}));
vi.mock('@/hooks/useAccounts',()=>({useAccounts:()=>({data:m.books})}));
vi.mock('@/hooks/useAuth',()=>({useAuth:()=>({data:{id:m.user}})}));
vi.mock('@/hooks/useIncomeExpenses',()=>({useCreateIncomeExpense:()=>({mutateAsync:m.legacy})}));
vi.mock('@/integrations/supabase/client',()=>({supabase:{rpc:m.rpc}}));
vi.mock('../useTracking',()=>({useTrack:()=>({track:vi.fn(),trackError:vi.fn()})}));
vi.mock('sonner',()=>({toast:{error:m.error}}));
vi.mock('@tanstack/react-query',()=>({useQueryClient:()=>({invalidateQueries:vi.fn()})}));
const room={id:'room1',buildingId:'building1',buildingName:'Tòa A',no:101,code:'101',price:5,status:'free'} as Room;
const submit=()=>fireEvent.click(screen.getByRole('button',{name:'Lưu cọc & giữ phòng'}));
afterEach(cleanup);beforeEach(()=>{vi.clearAllMocks();m.user='user1';m.books=[{id:'account1',user_id:'user1',name:'Sổ thu',is_default:true}];m.create.mockResolvedValue({status:'HOLD',receipts:[]});});
describe('nhận cọc: luôn có tiền, tên khách gợi nhớ',()=>{
 it('a typed reminder name is sent as customerHint with a positive receipt and no customer id',async()=>{
  const done=vi.fn();render(<QuickDepositModal room={room} onClose={vi.fn()} onDone={done}/>);
  expect(screen.queryByText(/Giữ chỗ 0 đồng/)).toBeNull();
  fireEvent.change(screen.getByLabelText('Người gửi'),{target:{value:'  anh Tuấn xem 18h '}});
  fireEvent.change(screen.getByLabelText('Số tiền cọc'),{target:{value:'500000'}});
  await waitFor(()=>expect((screen.getByLabelText('Sổ quỹ nhận cọc') as HTMLSelectElement).value).toBe('account1'));
  submit();await waitFor(()=>expect(m.create).toHaveBeenCalledOnce());
  const input=m.create.mock.calls[0][0];
  expect(input).toMatchObject({roomId:'room1',customerHint:'anh Tuấn xem 18h',receipt:{amount:500000,accountId:'account1'}});
  expect(input).not.toHaveProperty('customerId');
  expect(done.mock.calls[0][0]).toMatch(/anh Tuấn xem 18h/);expect(m.legacy).not.toHaveBeenCalled();expect(m.rpc).not.toHaveBeenCalled();
 });
 it('retry preserves the hint and intent key',async()=>{
  m.create.mockRejectedValue({message:'Timeout'});render(<QuickDepositModal room={room} onClose={vi.fn()} onDone={vi.fn()}/>);
  fireEvent.change(screen.getByLabelText('Người gửi'),{target:{value:'Chị Lan'}});
  expect(screen.queryByRole('button',{name:'Chọn khách trong danh bạ'})).toBeNull();
  fireEvent.change(screen.getByLabelText('Số tiền cọc'),{target:{value:'100000'}});fireEvent.change(screen.getByLabelText('Sổ quỹ nhận cọc'),{target:{value:'account1'}});
  submit();await waitFor(()=>expect(m.create).toHaveBeenCalledOnce());
  submit();await waitFor(()=>expect(m.create).toHaveBeenCalledTimes(2));
  expect(m.create.mock.calls[0][0]).toMatchObject({customerHint:'Chị Lan',receipt:{amount:100000,accountId:'account1'}});expect(m.create.mock.calls[0][0]).not.toHaveProperty('customerId');
  expect(m.create.mock.calls[0][0].idempotencyKey).toBe(m.create.mock.calls[1][0].idempotencyKey);
 });
 it('tells staff that saving a deposit on a locked room releases the lock',()=>{
  render(<QuickDepositModal room={{...room,status:'locked',saleLock:{id:'l1',hours:24,note:null,lockedAt:'2026-10-10T00:00:00Z',expiresAt:new Date(Date.now()+5*3600_000).toISOString(),lockedByName:'Sale A',lockedByMe:false}}} onClose={vi.fn()} onDone={vi.fn()}/>);
  expect(screen.getByText(/lock tạm bởi Sale A \(còn 5 giờ\)\. Lưu phiếu cọc sẽ gỡ lock/)).toBeTruthy();
 });
});

it('marks each required field inline and focuses the first invalid field before writing', async()=>{
 render(<QuickDepositModal room={room} onClose={vi.fn()} onDone={vi.fn()}/>);
 submit();
 const customer=screen.getByLabelText('Người gửi');
 expect(customer.getAttribute('aria-invalid')).toBe('true');expect(document.activeElement).toBe(customer);
 fireEvent.change(customer,{target:{value:'Chị Lan'}});submit();
 const amount=screen.getByLabelText('Số tiền cọc');expect(amount.getAttribute('aria-invalid')).toBe('true');expect(document.activeElement).toBe(amount);
 fireEvent.change(amount,{target:{value:'100000'}});
 const account=screen.getByLabelText('Sổ quỹ nhận cọc');fireEvent.change(account,{target:{value:''}});
 submit();expect(account.getAttribute('aria-invalid')).toBe('true');expect(document.activeElement).toBe(account);
 expect(m.create).not.toHaveBeenCalled();
});
it.each(['-100000','12abc','1,5'])('retains invalid money %s and never rewrites it into another amount',async raw=>{
 render(<QuickDepositModal room={room} onClose={vi.fn()} onDone={vi.fn()}/>);
 fireEvent.change(screen.getByLabelText('Người gửi'),{target:{value:'Chị Lan'}});
 const amount=screen.getByLabelText('Số tiền cọc');fireEvent.change(amount,{target:{value:raw}});
 submit();
 expect((amount as HTMLInputElement).value).toBe(raw);expect(amount.getAttribute('aria-invalid')).toBe('true');expect(document.activeElement).toBe(amount);expect(m.create).not.toHaveBeenCalled();
});
it('lets the modal own one safe inline failure and retains the entered deposit',async()=>{
 m.create.mockRejectedValue({code:'42501',message:'permission denied for relation secret_table'});
 const close=vi.fn();render(<QuickDepositModal room={room} onClose={close} onDone={vi.fn()}/>);
 fireEvent.change(screen.getByLabelText('Người gửi'),{target:{value:'Chị Lan'}});
 fireEvent.change(screen.getByLabelText('Số tiền cọc'),{target:{value:'100000'}});
 await waitFor(()=>expect((screen.getByLabelText('Sổ quỹ nhận cọc') as HTMLSelectElement).value).toBe('account1'));
 submit();
 await waitFor(()=>expect(screen.getByRole('alert').textContent).toMatch(/không có quyền/i));
 expect(m.options).toHaveBeenCalledWith({silent:true});expect(m.error).not.toHaveBeenCalled();expect(close).not.toHaveBeenCalled();
 expect((screen.getByLabelText('Số tiền cọc') as HTMLInputElement).value).toBe('100.000');expect(screen.getByRole('alert').textContent).not.toContain('secret_table');
});

it('a withdrawn inventory permission blocks the open deposit form while preserving the entered customer and money',async()=>{
 const done=vi.fn(),close=vi.fn();
 const view=render(<QuickDepositModal room={room} onClose={close} onDone={done}/>);
 fireEvent.change(screen.getByLabelText('Người gửi'),{target:{value:'Chị Lan'}});
 fireEvent.change(screen.getByLabelText('Số tiền cọc'),{target:{value:'500000'}});
 view.rerender(<QuickDepositModal room={room} onClose={close} onDone={done} blockedReason="Phạm vi phòng đã thay đổi; tải lại để kiểm tra."/>);
 expect(screen.getByRole('button',{name:'Lưu cọc & giữ phòng'})).toHaveProperty('disabled',true);
 submit();expect(m.create).not.toHaveBeenCalled();expect(done).not.toHaveBeenCalled();
 expect(screen.getByLabelText('Người gửi')).toHaveProperty('value','Chị Lan');
 expect(screen.getByLabelText('Số tiền cọc')).toHaveProperty('value','500.000');
 expect(screen.getByRole('alert').textContent).toContain('Phạm vi phòng');
});

it('không gợi ý sổ ảo, sổ người khác hoặc sổ không mặc định',()=>{
 const virtual={id:'virtual',user_id:'user1',name:'Nội bộ',is_default:true,is_virtual:true};
 m.books=[virtual,{id:'manual',name:'Sổ chọn tay',user_id:'user1'},{id:'other',name:'Sổ khác',user_id:'user2',is_default:true}];
 const modal=()=> <QuickDepositModal room={room} onClose={vi.fn()} onDone={vi.fn()}/>;
 const view=render(modal());
 const book=screen.getByLabelText('Sổ quỹ nhận cọc');
 expect(book).toHaveProperty('value','');
 expect(screen.queryByText('Nội bộ')).toBeNull();
 expect(screen.getByText('Chọn sổ nhận cọc')).toBeTruthy();
 fireEvent.change(book,{target:{value:'manual'}});
 m.books=[virtual];view.rerender(modal());
 expect(book).toHaveProperty('value','');
 expect(screen.getByText('Bạn chưa có sổ nhận tiền. Nhờ chủ gắn sổ.')).toBeTruthy();
 fireEvent.change(screen.getByLabelText('Người gửi'),{target:{value:'Khách thử'}});
 fireEvent.change(screen.getByLabelText('Số tiền cọc'),{target:{value:'300000'}});
 submit();expect(m.create).not.toHaveBeenCalled();
});
it('đổi người đăng nhập thì bỏ sổ của người trước dù vẫn thấy trong danh sách',()=>{
 const modal=()=> <QuickDepositModal room={room} onClose={vi.fn()} onDone={vi.fn()}/>;
 const view=render(modal());
 expect(screen.getByLabelText('Sổ quỹ nhận cọc')).toHaveProperty('value','account1');
 m.user='user2';view.rerender(modal());
 expect(screen.getByLabelText('Sổ quỹ nhận cọc')).toHaveProperty('value','');
});

it('mở lại khi có sẵn danh sách sổ, sổ cũ ngưng thì để trống dù có mặc định mới', () => {
  const modal = (open: boolean) => <QuickDepositModal room={open ? room : null} onClose={vi.fn()} onDone={vi.fn()} />;
  const view = render(modal(true));
  view.rerender(modal(false));
  view.rerender(modal(true));
  const book = screen.getByLabelText('Sổ quỹ nhận cọc');
  expect(book).toHaveProperty('value', 'account1');
  fireEvent.change(screen.getByLabelText('Người gửi'), { target: { value: 'Khách thử' } });
  m.books = [
    { id: 'account1', user_id: 'user1', name: 'Sổ thu', stopped_at: '2026-11-01' },
    { id: 'account2', user_id: 'user1', name: 'Sổ mới', is_default: true },
  ];
  view.rerender(modal(true));
  expect(screen.getByText('Sổ mới')).toBeTruthy();
  expect(book).toHaveProperty('value', '');
});

it('đổi người đăng nhập bỏ lựa chọn tay khi sổ không mặc định vẫn có trong danh sách', () => {
  m.books = [{ id: 'manual', user_id: 'user1', name: 'Sổ tay' }];
  const modal = () => <QuickDepositModal room={room} onClose={vi.fn()} onDone={vi.fn()} />;
  const view = render(modal());
  const book = screen.getByLabelText('Sổ quỹ nhận cọc');
  fireEvent.change(book, { target: { value: 'manual' } });
  expect(book).toHaveProperty('value', 'manual');
  m.user = 'user2';
  view.rerender(modal());
  expect(screen.getByText('Sổ tay')).toBeTruthy();
  expect(screen.getByLabelText('Sổ quỹ nhận cọc')).toHaveProperty('value', '');
});
