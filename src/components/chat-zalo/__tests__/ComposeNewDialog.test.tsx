// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ZaloActionUnknownError } from '@/lib/zaloActionFeedback';
import ComposeNewDialog from '../ComposeNewDialog';
import type { ZaloAccount, ZaloConversation } from '../types';

const nick = (id: string, status: ZaloAccount['status'] = 'connected'): ZaloAccount => ({ id, name: `Nick ${id}`, kind: 'personal', status });
const chat = { id: 'c1', accountId: 'b', name: 'Đông - 103 - 32PVC', workBuilding: '32PVC', phone: '0900000000', initials: 'Đ', tone: 'emerald', isGroup: false, profile: { kind: 'unknown' } } as unknown as ZaloConversation;
const calls = { onOpenChange: vi.fn(), onStart: vi.fn(), onOpenExisting: vi.fn(), onReadPending: vi.fn() };
const view = (props: Partial<Parameters<typeof ComposeNewDialog>[0]> = {}) =>
  <ComposeNewDialog open accounts={[nick('a'), nick('b'), nick('rot', 'error')]} conversations={[chat]} finding={false} {...calls} {...props} />;
const input = () => screen.getByLabelText('Số điện thoại') as HTMLInputElement;
const type = (value: string) => fireEvent.change(input(), { target: { value } });

beforeEach(() => { vi.clearAllMocks(); });
afterEach(cleanup);

it('mở ra trỏ sẵn vào ô số; gõ số thì tự tách nhóm, tìm bằng nick đang chọn', () => {
  render(view());
  expect(document.activeElement).toBe(input());
  type('0900000000');
  expect(input().value).toBe('0900 000 000');
  expect(screen.getAllByRole('radio').map(radio => radio.textContent)).toEqual(['Nick a', 'Nick b']);
  fireEvent.click(screen.getByRole('button', { name: 'Tìm trên Zalo' }));
  expect(calls.onStart).toHaveBeenCalledWith('a', '0900000000');
  expect(calls.onOpenExisting).not.toHaveBeenCalled();
});

it('nick đang chọn đã có cuộc chat với số này thì mở luôn, không tìm lại trên Zalo', () => {
  render(view());
  type('0900 000 000');
  expect(screen.queryByText('Đã có cuộc chat với số này')).toBeNull();
  fireEvent.click(screen.getByRole('radio', { name: 'Nick b' }));
  expect(screen.getByText('103 - 32PVC')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: /Đã có cuộc chat với số này/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Mở cuộc chat' }));
  fireEvent.keyDown(input(), { key: 'Enter' });
  expect(calls.onOpenExisting.mock.calls).toEqual([['c1'], ['c1'], ['c1']]);
  expect(calls.onStart).not.toHaveBeenCalled();
});

it('gõ dở chưa báo sai; sai đầu số, dư số hoặc bấm tìm khi chưa đủ thì báo', () => {
  render(view());
  for (const partial of ['0', '0900 0', '+84 90', '84900']) { type(partial); expect(screen.queryByRole('alert')).toBeNull(); }
  for (const wrong of ['9', '0900 000 0001', '09a', '0911 111 111 / 0900 000 000']) { type(wrong); expect(screen.getByRole('alert').textContent).toBe('Số cần đủ 10 số và bắt đầu bằng 0.'); }
  type('0900');
  expect(screen.queryByRole('alert')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Tìm trên Zalo' }));
  expect(screen.getByRole('alert')).toBeTruthy();
  expect(calls.onStart).not.toHaveBeenCalled();
});

it('chưa rõ kết quả thì chỉ cho đọc lại, không tìm lần nữa; cuộc chat có sẵn vẫn mở được', () => {
  render(view({ error: new ZaloActionUnknownError('tìm trên Zalo', { label: 'Mã việc', id: 'j1', jobId: 'j1' }) }));
  type('0911 111 111');
  const search = screen.getByRole('button', { name: 'Tìm trên Zalo' });
  expect(search.hasAttribute('disabled')).toBe(true);
  fireEvent.keyDown(input(), { key: 'Enter' });
  expect(calls.onStart).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Đọc lại kết quả' }));
  expect(calls.onReadPending).toHaveBeenCalled();
  type('0900 000 000');
  fireEvent.click(screen.getByRole('radio', { name: 'Nick b' }));
  fireEvent.click(screen.getByRole('button', { name: 'Mở cuộc chat' }));
  expect(calls.onOpenExisting).toHaveBeenCalledWith('c1');
});

it('đang tìm thì khoá nút; lỗi rõ ràng thì tìm lại được', () => {
  const ui = render(view());
  type('0911 111 111');
  ui.rerender(view({ finding: true }));
  expect(screen.getByRole('button', { name: 'Đang tìm trên Zalo' }).hasAttribute('disabled')).toBe(true);
  ui.rerender(view({ error: new Error('private sql') }));
  expect(screen.getByRole('alert').textContent).not.toContain('private sql');
  expect(screen.queryByText('Đọc lại kết quả')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Tìm trên Zalo' }));
  expect(calls.onStart).toHaveBeenCalledWith('a', '0911111111');
});

it('mở lại là ô trống, nhưng lần trước còn lỗi thì giữ số để đối chiếu', () => {
  const ui = render(view());
  type('0911 111 111');
  ui.rerender(view({ open: false }));
  ui.rerender(view());
  expect(input().value).toBe('');
  type('0911 111 111');
  const error = new Error('mất mạng');
  ui.rerender(view({ open: false, error }));
  ui.rerender(view({ error }));
  expect(input().value).toBe('0911 111 111');
});

it('chưa có nick nào nối thì nói rõ, không có ô gõ số', () => {
  render(view({ accounts: [nick('rot', 'error')] }));
  expect(screen.getByText(/Chưa có nick Zalo nào đang nối/)).toBeTruthy();
  expect(screen.queryByRole('textbox')).toBeNull();
});

it('mở từ một danh thiếp thì điền sẵn số của người đó, dạng 84 cũng đưa về đầu 0', () => {
  const ui = render(view({ open: false }));
  ui.rerender(view({ initialPhone: '84911111111' }));
  expect(input().value).toBe('0911 111 111');
  fireEvent.click(screen.getByRole('button', { name: 'Tìm trên Zalo' }));
  expect(calls.onStart).toHaveBeenCalledWith('a', '0911111111');
});
