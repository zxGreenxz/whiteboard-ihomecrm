// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

vi.mock('@/lib/storage', () => ({ getPublicUrl: (b: string, p: string) => `${b}/${p}` }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: {} }));
vi.mock('@/lib/authSession', () => ({ getSessionUser: vi.fn() }));

import LeaseTermBadge from '../LeaseTermBadge';
import { DossierBusyError } from '@/lib/residenceDossierFiles';

afterEach(cleanup);
it('giữ ngày và ô sửa khi lưu thời hạn hợp đồng thất bại', async () => {
  const save = vi.fn().mockRejectedValueOnce(new Error('offline'));
  render(<LeaseTermBadge trangThai="xong" han={{ from: '01/09/2026', to: '01/09/2027', nguon: 'cap-ngay' }} coAnh canEdit onDocLai={vi.fn()} onSua={save} />);
  fireEvent.click(screen.getByRole('button', { name: 'Sửa ngày' }));
  fireEvent.change(screen.getByLabelText('Hợp đồng đến ngày'), { target: { value: '2028-09-01' } });
  fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  expect(screen.getByLabelText('Hợp đồng đến ngày')).toHaveProperty('value', '2028-09-01');
  expect((await screen.findByRole('alert')).textContent).toContain('Chưa lưu được thời hạn hợp đồng');
});

it('ngày kết thúc trước ngày bắt đầu hiện lỗi và focus đúng ô, không ghi',()=>{
  const save=vi.fn();render(<LeaseTermBadge trangThai="xong" han={{from:'01/09/2026',to:'01/09/2027',nguon:'cap-ngay'}} coAnh canEdit onDocLai={vi.fn()} onSua={save}/>);
  fireEvent.click(screen.getByRole('button',{name:'Sửa ngày'}));fireEvent.change(screen.getByLabelText('Hợp đồng đến ngày'),{target:{value:'2025-09-01'}});fireEvent.click(screen.getByRole('button',{name:'Lưu'}));
  expect(screen.getByRole('alert').textContent).toContain('Ngày kết thúc');expect(document.activeElement).toBe(screen.getByLabelText('Hợp đồng đến ngày'));expect(save).not.toHaveBeenCalled();
});

// Máy vừa đọc xong ảnh hợp đồng và đang tự lưu hạn (cùng khoá = id ảnh) thì người dùng bấm Lưu.
it('lượt lưu hạn trước còn chạy: hiện đúng câu của lỗi (không bảo «liên hệ quản trị viên»), không khoá nút, bấm lại là lưu', async () => {
  const cau = 'Lượt lưu hạn hợp đồng trước của mục này vẫn đang chạy. Chờ xong, xem lại kết quả rồi hãy làm tiếp.';
  const save = vi.fn().mockRejectedValueOnce(new DossierBusyError(cau)).mockResolvedValue(undefined);
  render(<LeaseTermBadge trangThai="xong" han={{ from: '01/09/2026', to: '01/09/2027', nguon: 'cap-ngay' }} coAnh canEdit onDocLai={vi.fn()} onSua={save} />);
  fireEvent.click(screen.getByRole('button', { name: 'Sửa ngày' }));
  fireEvent.change(screen.getByLabelText('Hợp đồng đến ngày'), { target: { value: '2028-09-01' } });
  fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));

  const cauBao = (await screen.findByRole('alert')).textContent ?? '';
  expect(cauBao).toBe(`Chưa lưu được thời hạn hợp đồng. ${cau}`);
  expect(cauBao).not.toMatch(/quản trị viên/);
  const luu = screen.getByRole('button', { name: 'Lưu' }) as HTMLButtonElement;
  expect(luu.disabled).toBe(false);

  fireEvent.click(luu);
  await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
  // Lưu được thì ô sửa đóng lại.
  await waitFor(() => expect(screen.queryByLabelText('Hợp đồng đến ngày')).toBeNull());
});
