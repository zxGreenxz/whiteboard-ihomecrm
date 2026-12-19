// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import RoomSaleAlbums from '../RoomSaleAlbums';
import { checkAlbums, type SaleAlbum } from '@/lib/roomSaleAlbums';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc } }));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ selectedOrganizationId: 'org' }) }));
vi.mock('../SaleImageManager', () => ({
  default: ({ allowRoomVideo, onChange, onUploadingChange }: {
    allowRoomVideo: boolean; onChange: (items: string[]) => void; onUploadingChange: (value: boolean) => void;
  }) => <button type="button" onClick={() => {
    onUploadingChange(true);
    setTimeout(() => { onChange(allowRoomVideo ? ['new.jpg','walk.MP4'] : ['new.jpg']); onUploadingChange(false); },50);
  }}>Tải thêm</button>,
}));
const room = '00000000-0000-4000-8000-000000000011';
const old = { name: 'Ban đầu', images: ['old.jpg'] };
const fresh = { name: 'Decor', images: ['new.jpg','walk.MP4'] };
const snapshot = (albums: SaleAlbum[]) => ({ data: { room_id: room, revision: 'a'.repeat(32), albums }, error: null });
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const click = (name: string | RegExp) => fireEvent.click(button(name));
function open() {
  render(<QueryClientProvider client={new QueryClient()}>
    <RoomSaleAlbums options={[{ value:room, label:'Phòng mẫu' }]} />
  </QueryClientProvider>);
  click('Bộ ảnh đăng phòng trống');
  return screen.findByLabelText('Tên bộ ảnh');
}
beforeEach(() => { rpc.mockReset(); });
afterEach(cleanup);

it('adds a video and photos, saves a new default and keeps the existing album on reopen', async () => {
  rpc.mockResolvedValueOnce(snapshot([old])).mockResolvedValue(snapshot([fresh,old]));
  await open();
  click('Thêm bộ ảnh');
  fireEvent.change(screen.getByLabelText('Tên bộ ảnh'), { target: { value: fresh.name } });
  click('Tải thêm');
  expect(button('Lưu bộ ảnh').hasAttribute('disabled')).toBe(true);
  await screen.findByText('1 ảnh · 1 video');
  click('Đặt làm mặc định');
  click('Lưu bộ ảnh');
  await waitFor(() => expect(rpc).toHaveBeenCalledWith('save_room_sale_albums_v1', {
    p_room_id: room, p_organization_id:'org', p_expected_revision:'a'.repeat(32), p_albums: [fresh,old],
  }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  click('Bộ ảnh đăng phòng trống');
  await screen.findByDisplayValue('Decor');
  click(/Ban đầu/);
  expect(button('Đặt làm mặc định')).toBeTruthy();
});

it('keeps the draft on a concurrent edit and prevents a blind second save', async () => {
  rpc.mockResolvedValueOnce(snapshot([old,fresh])).mockResolvedValueOnce({ error: { code: 'PT409' } });
  const input = await open();
  fireEvent.change(input, { target:{ value:'Bộ mới' } });
  click('Lưu bộ ảnh');
  await screen.findByText('Đọc lại, bỏ nháp');
  expect(screen.getByDisplayValue('Bộ mới')).toBeTruthy();
  expect(button('Lưu bộ ảnh').hasAttribute('disabled')).toBe(true);
});

it('keeps a large legacy album but checks names and new Zalo defaults', () => {
  const large = { ...old, images: Array(13).fill('image.jpg') };
  expect(checkAlbums([large,fresh],[large])).toBe('');
  expect(checkAlbums([fresh,large],[large])).toBe('');
  expect(checkAlbums([large,fresh],[fresh,large])).toContain('12');
  expect(checkAlbums([{...fresh, images:['tour.mp4']}],[old])).toContain('ít nhất một ảnh');
  expect(checkAlbums([fresh,{ ...old,name:' decor ' }],[old])).toContain('đã được sử dụng');
});
