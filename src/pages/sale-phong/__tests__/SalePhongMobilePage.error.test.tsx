// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import SalePhongMobilePage from '../SalePhongMobilePage';

const passQuery=vi.hoisted(()=>({data:[] as unknown[]|undefined,status:'success',fetchStatus:'idle',isLoading:false,isError:false,error:null as unknown,refetch:vi.fn(),dataUpdatedAt:Date.now()}));
const tokenQuery=vi.hoisted(()=>({data:[] as unknown[]|undefined,status:'success',fetchStatus:'idle',isLoading:false,isError:false,error:null as unknown,refetch:vi.fn(),dataUpdatedAt:Date.now()}));
vi.mock('@/lib/permissionPages',()=>({canUse:()=>true}));
const query = vi.hoisted(() => ({ data: [{}], isLoading: false, isError: false, refetch: vi.fn() }));
vi.mock('@/hooks/useMyAvailableRooms', () => ({ useMyAvailableRooms: () => query }));
vi.mock('@/hooks/useMyPermissions', () => ({ useMyPermissions: () => ({ data: null }) }));
const owner = vi.hoisted(() => ({ data: false, isError: false, refetch: vi.fn() }));
vi.mock('@/hooks/useIsCompanyOwner', () => ({ useIsCompanyOwner: () => owner }));
vi.mock('@/components/sale-phong/SaleDepositInbox', () => ({ default: () => <p>Hộp thư giấy cọc</p> }));
vi.mock('@/hooks/usePublicRoomTokens', () => ({ usePublicRoomTokens: () => tokenQuery }));
vi.mock('@/hooks/usePassListings', () => ({ usePassListings: () => passQuery }));
vi.mock('@/pages/phong-trong/PhongTrongPage', () => ({ default: () => <div>Danh sách đã cache</div> }));
vi.mock('@/components/sale-phong/QuickRoomBoard', () => ({ default: () => <div>Bảng cập nhật phòng</div> }));
vi.mock('@/components/sale-phong/mobile/MobileSaleInfo', () => ({
  default: ({ onDirtyChange }: { onDirtyChange: (dirty: boolean) => void }) =>
    <button onClick={() => onDirtyChange(true)}>Thêm ảnh phòng</button>,
}));
afterEach(() => { cleanup();Object.assign(query, { data: [{}], isLoading: false, isError: false });query.refetch.mockClear();Object.assign(tokenQuery,{data:[],status:'success',isError:false,error:null});tokenQuery.refetch.mockClear();Object.assign(passQuery,{data:[],status:'success',isError:false,error:null});passQuery.refetch.mockClear(); });
const open = () => render(<MemoryRouter><SalePhongMobilePage /></MemoryRouter>);

it('link chuông chỉ mở giấy cọc trên điện thoại sau khi xác nhận chủ, quay lại vẫn ở Quản lý', async () => {
  const page = () => <MemoryRouter initialEntries={['/sale-phong?tab=deposits']}><SalePhongMobilePage /></MemoryRouter>;
  const mounted = render(page());
  expect(screen.queryByText('Hộp thư giấy cọc')).toBeNull();
  try {
    owner.data = true;
    mounted.rerender(page());
    await screen.findByText('Hộp thư giấy cọc');
    fireEvent.click(screen.getByRole('button', { name: 'Quay lại' }));
    expect(screen.queryByText('Hộp thư giấy cọc')).toBeNull();
    expect(screen.getByText('Kiểm tra hồ sơ sale gửi')).toBeTruthy();
  } finally {
    owner.data = false;
  }
});

it('chỉ hiện Giấy cọc cho chủ trong Quản lý, gỡ nội dung cũ ngay khi đọc quyền lỗi', async () => {
  const mounted = open();
  const refresh = () => mounted.rerender(<MemoryRouter><SalePhongMobilePage /></MemoryRouter>);
  fireEvent.click(screen.getByRole('button', { name: 'Quản lý' }));
  expect(screen.queryByText('Giấy cọc')).toBeNull();
  try {
    owner.data = true;
    refresh();
    fireEvent.click(screen.getByText('Giấy cọc'));
    await screen.findByText('Hộp thư giấy cọc');
    owner.isError = true;
    refresh();
    expect(screen.queryByText('Giấy cọc')).toBeNull();
    expect(screen.queryByText('Hộp thư giấy cọc')).toBeNull();
    fireEvent.click(screen.getByText('Thử lại'));
    expect(owner.refetch).toHaveBeenCalledTimes(1);
  } finally {
    owner.data = false;
    owner.isError = false;
  }
});

it('Quay lại chỉ bỏ ảnh chưa lưu sau khi người dùng đồng ý', async () => {
  const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
  try {
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Quản lý' }));
    fireEvent.click(screen.getByRole('button', { name: /Thông tin sale/ }));
    fireEvent.click(await screen.findByText('Thêm ảnh phòng'));
    fireEvent.click(screen.getByRole('button', { name: 'Quay lại' }));
    expect(screen.getByText('Thêm ảnh phòng')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Quay lại' }));
    expect(screen.queryByText('Thêm ảnh phòng')).toBeNull();
    expect(confirm).toHaveBeenCalledTimes(2);
  } finally {
    confirm.mockRestore();
  }
});

describe('authenticated sale error state', () => {
  it('does not advertise cached rooms after a refresh failure and provides retry', () => {
    query.isError = true;open();fireEvent.click(screen.getByRole('button', { name: 'Phòng trống' }));
    expect(screen.queryByText('Danh sách đã cache')).toBeNull();
    expect(screen.getByText('Chưa tải được danh sách phòng. Thử lại để xem tình trạng hiện tại.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
    expect(query.refetch).toHaveBeenCalledTimes(1);
  });
  it('retains successful embedded lists including an empty result', () => {
    query.data = [];open();fireEvent.click(screen.getByRole('button', { name: 'Phòng trống' }));
    expect(screen.getByText('Danh sách đã cache')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Thử lại' })).toBeNull();
  });
});

it('admin token stat reports source failure and never says 0 links',async()=>{Object.assign(tokenQuery,{data:undefined,status:'error',isError:true,error:{code:'42501',message:'SQL_PRIVATE'}});open();fireEvent.click(screen.getByRole('button',{name:'Quản lý'}));expect(screen.getByText('Chưa tải được số link chia sẻ.')).toBeTruthy();expect(screen.queryByText('0 link')).toBeNull();fireEvent.click(screen.getByRole('button',{name:'Tải lại'}));await vi.waitFor(()=>expect(tokenQuery.refetch).toHaveBeenCalled());});

it.each<[unknown[] | undefined]>([[undefined], [[]]])('admin pass stat reports failure without falsely showing zero rooms: %j', async data => {
  Object.assign(passQuery,{data,status:'error',isError:true,error:{code:'42501',message:'PRIVATE_PASS_SQL'}});
  open();fireEvent.click(screen.getByRole('button',{name:'Quản lý'}));
  expect(screen.getByText('Chưa tải được số phòng khách nhờ sale.')).toBeTruthy();
  expect(screen.queryByText('0 phòng')).toBeNull();
  expect(document.body.textContent).not.toContain('PRIVATE_PASS_SQL');
  fireEvent.click(screen.getByRole('button',{name:'Tải lại'}));
  await vi.waitFor(()=>expect(passQuery.refetch).toHaveBeenCalled());
});
it('admin pass stat can show a genuinely successful empty result',()=>{
 open();fireEvent.click(screen.getByRole('button',{name:'Quản lý'}));
 expect(screen.getByText('0 phòng')).toBeTruthy();
});
