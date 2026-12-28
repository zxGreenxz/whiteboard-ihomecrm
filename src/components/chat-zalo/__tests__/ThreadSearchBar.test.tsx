// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import ThreadSearchBar from '../ThreadSearchBar';
import type { ZaloMessage } from '../types';

afterEach(cleanup);
const messages: ZaloMessage[] = [
  { id: 'm1', text: 'Phòng 302 còn trống không em' }, { id: 'm2', text: 'Dạ còn ạ' }, { id: 'm3', text: 'Giá phòng bao nhiêu' },
  { id: 'm4', type: 'image', text: '[Hình ảnh]' }, { text: 'phòng đang gửi, chưa có mã' }, { id: 'm5', text: 'Cho em xem phòng chiều nay' },
];

it('đếm từ tin mới nhất ngược về trước, gõ không dấu cũng ra, đi vòng được', () => {
  const onFind = vi.fn(), onClose = vi.fn();
  render(<ThreadSearchBar messages={messages} onFind={onFind} onClose={onClose} />);
  const input = screen.getByLabelText('Tìm trong cuộc chat');
  fireEvent.change(input, { target: { value: 'phong' } });
  expect(screen.getByRole('status').textContent).toBe('1/3');
  expect(onFind).toHaveBeenLastCalledWith({ term: 'phong', id: 'm5' });
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(onFind).toHaveBeenLastCalledWith({ term: 'phong', id: 'm3' });
  fireEvent.click(screen.getByRole('button', { name: 'Tin cũ hơn' }));
  expect(screen.getByRole('status').textContent).toBe('3/3');
  fireEvent.click(screen.getByRole('button', { name: 'Tin cũ hơn' }));
  expect(onFind).toHaveBeenLastCalledWith({ term: 'phong', id: 'm5' });
  fireEvent.change(input, { target: { value: 'xe máy' } });
  expect(screen.getByRole('status').textContent).toBe('Không thấy');
  expect(onFind).toHaveBeenLastCalledWith({ term: 'xe máy', id: null });
  fireEvent.keyDown(input, { key: 'Escape' });
  expect(onClose).toHaveBeenCalledOnce();
});

it('khách nhắn thêm một tin trúng chữ thì chỗ đang xem không bị đổi', () => {
  const onFind = vi.fn();
  const { rerender } = render(<ThreadSearchBar messages={messages} onFind={onFind} onClose={vi.fn()} />);
  fireEvent.change(screen.getByLabelText('Tìm trong cuộc chat'), { target: { value: 'phong' } });
  rerender(<ThreadSearchBar messages={[...messages, { id: 'm6', text: 'Phòng nào cũng được' }]} onFind={onFind} onClose={vi.fn()} />);
  expect(screen.getByRole('status').textContent).toBe('2/4');
  expect(onFind).toHaveBeenLastCalledWith({ term: 'phong', id: 'm5' });
});
