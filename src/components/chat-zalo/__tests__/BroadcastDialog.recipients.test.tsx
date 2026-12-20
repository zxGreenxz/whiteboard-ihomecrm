// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import BroadcastDialog from '../BroadcastDialog';
import type { ZaloAccount, ZaloConversation } from '../types';

afterEach(cleanup);

const propsFor = (count: number, accountId = 'account-a') => ({
  open: true,
  onOpenChange: vi.fn(),
  onSend: vi.fn().mockResolvedValue(count),
  labels: [],
  accounts: [{ id: accountId, name: 'Tài khoản mẫu' } as ZaloAccount],
  conversations: Array.from({ length: count }, (_, n) => ({
    id: String(n + 1), accountId, name: 'Nhóm ' + (n + 1), sub: '', phone: '', initials: 'N', tone: 'emerald',
  } as ZaloConversation)),
  initialMessage: 'Nội dung mẫu',
});
const click = (text: string) => fireEvent.click(screen.getByText(text));

it.each([399, 400, 401, 405])('chọn đúng hàng đang hiện khi có %i kết quả', async count => {
  const props = propsFor(count);
  const length = Math.min(400, count);
  props.onSend.mockResolvedValue(length);
  render(<BroadcastDialog {...props} />);
  expect(screen.getAllByText(/^Nhóm \d+$/)).toHaveLength(length);
  click(`Chọn ${length} đang hiện`);
  click(`Xem lại ${length} hội thoại`);
  expect(props.onSend).not.toHaveBeenCalled();
  expect(screen.getByText(`Gửi tới ${length}`)).toHaveProperty('disabled', true);
  fireEvent.click(screen.getByRole('checkbox'));
  click(`Gửi tới ${length}`);
  expect(props.onSend).toHaveBeenCalledWith(props.conversations.slice(0, length).map(c => c.id), props.initialMessage);
  await waitFor(() => expect(props.onOpenChange).toHaveBeenCalledWith(false));
});

it('chọn toàn bộ, đổi lọc, xem trang sau và bỏ từng người trước khi gửi', async () => {
  const props = propsFor(405);
  props.onSend.mockResolvedValue(403);
  render(<BroadcastDialog {...props} />);
  click('Chọn toàn bộ 405 kết quả');
  fireEvent.change(screen.getByPlaceholderText('Tìm hội thoại…'), { target: { value: 'Nhóm 403' } });
  expect(screen.getByText(/404 ngoài danh sách đang hiện/)).toBeTruthy();
  click('Xem lại 405 hội thoại');
  click('Trang sau');
  click('Nhóm 402');
  const search = screen.getByPlaceholderText('Tìm trong danh sách đã chọn…');
  fireEvent.change(search, { target: { value: 'Nhóm 399' } });
  expect(screen.getByText('Gửi tới 404')).toHaveProperty('disabled', true);
  click('Nhóm 399');
  fireEvent.change(search, { target: { value: '' } });
  fireEvent.click(screen.getByRole('checkbox'));
  click('Gửi tới 403');
  expect(props.onSend).toHaveBeenCalledWith(props.conversations.map(c => c.id).filter(id => !['399', '402'].includes(id)), props.initialMessage);
  await waitFor(() => expect(props.onOpenChange).toHaveBeenCalledWith(false));
});

it('hội thoại không còn khả dụng chặn gửi, đổi tài khoản bỏ toàn bộ lựa chọn cũ', () => {
  const props = propsFor(2);
  const ui = render(<BroadcastDialog {...props} />);
  click('Chọn 2 đang hiện');
  click('Xem lại 2 hội thoại');
  ui.rerender(<BroadcastDialog {...props} conversations={props.conversations.slice(0, 1)} />);
  expect(screen.getByText('Gửi tới 2')).toHaveProperty('disabled', true);
  click('Bỏ 1 hội thoại không còn khả dụng');
  fireEvent.click(screen.getByRole('checkbox'));
  expect(screen.getByText('Gửi tới 1')).toHaveProperty('disabled', false);
  ui.rerender(<BroadcastDialog {...propsFor(2, 'account-b')} />);
  expect(screen.getByText('Xem lại 0 hội thoại')).toBeTruthy();
  expect(props.onSend).not.toHaveBeenCalled();
});

it('kết nối lại cùng mã với Zalo khác phải chọn lại người nhận', () => {
  const props = propsFor(2);
  const first = { ...props.accounts[0], zaloUid: 'user-1' };
  const ui = render(<BroadcastDialog {...props} accounts={[first]} />);
  click('Chọn 2 đang hiện');
  click('Xem lại 2 hội thoại');
  fireEvent.click(screen.getByRole('checkbox'));
  ui.rerender(<BroadcastDialog {...props} accounts={[{ ...first, name: 'Đổi tên hiển thị' }]} />);
  expect(screen.getByText('Gửi tới 2')).toHaveProperty('disabled', false);
  ui.rerender(<BroadcastDialog {...props} accounts={[{ ...first, zaloUid: 'user-2' }]} />);
  expect(screen.getByText('Xem lại 0 hội thoại')).toBeTruthy();
  expect(props.onSend).not.toHaveBeenCalled();
});

it.each(['thiếu', 'mất'])('phản hồi %s khóa đợt, không được tự gửi lại', async scenario => {
  const props = propsFor(2);
  if (scenario === 'thiếu') props.onSend.mockResolvedValue(1);
  else props.onSend.mockRejectedValue(new Error('Mất phản hồi'));
  const ui = render(<BroadcastDialog {...props} />);
  click('Chọn 2 đang hiện');
  click('Xem lại 2 hội thoại');
  fireEvent.click(screen.getByRole('checkbox'));
  click('Gửi tới 2');
  await screen.findByRole('alert');
  ui.rerender(<BroadcastDialog {...props} accounts={props.accounts.map(a => ({ ...a, zaloUid: 'user-2' }))} />);
  expect(screen.getAllByText(/Cần đối chiếu/)).toHaveLength(2);
  expect(screen.queryByText('Kết thúc đợt và soạn tin mới')).toBeNull();
  expect(props.onSend).toHaveBeenCalledTimes(1);
});

it('chỉ cho soạn đợt mới nếu máy chủ xác nhận 0 hội thoại đã xếp hàng', async () => {
  const props = propsFor(2);
  props.onSend.mockResolvedValue(0);
  render(<BroadcastDialog {...props} />);
  click('Chọn 2 đang hiện');
  click('Xem lại 2 hội thoại');
  fireEvent.click(screen.getByRole('checkbox'));
  click('Gửi tới 2');
  await screen.findByRole('alert');
  click('Kết thúc đợt và soạn tin mới');
  expect(screen.getByText('Xem lại 0 hội thoại')).toBeTruthy();
  expect(screen.getByRole('textbox', { name: 'Nội dung' })).toHaveProperty('value', '');
  expect(props.onSend).toHaveBeenCalledTimes(1);
});

it('mở lại khi đợt trước đang chạy thì chưa cho soạn và gửi đợt mới', () => {
  const props = propsFor(2);
  const ui = render(<BroadcastDialog {...props} sending />);
  expect(screen.getByRole('status').textContent).toContain('Đang xếp hàng đợt gửi trước');
  expect(screen.queryByRole('textbox', { name: 'Nội dung' })).toBeNull();
  expect(screen.queryByRole('button', { name: /Xem lại|Gửi tới/ })).toBeNull();
  ui.rerender(<BroadcastDialog {...props} sending={false} />);
  expect(screen.getByText('Xem lại 0 hội thoại')).toBeTruthy();
  expect(props.onSend).not.toHaveBeenCalled();
});
