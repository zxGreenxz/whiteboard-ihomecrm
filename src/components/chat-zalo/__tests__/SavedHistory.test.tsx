// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ZaloConversation, ZaloMessage } from '../types';

const m = vi.hoisted(() => ({ read: vi.fn(), retry: vi.fn() }));
vi.mock('@/hooks/useZaloChat', () => ({ useSavedHistory: m.read }));
vi.mock('../MessageList', () => ({ default: ({ conv }: { conv: ZaloConversation }) => <ul>{conv.messages.map(message => <li key={message.id}>{message.text}</li>)}</ul> }));
import { SavedHistory } from '../SavedHistory';

const conv = { id: 'c1', accountId: 'nick-a', name: 'Đông - 103 - 32PVC', workBuilding: '32PVC', initials: 'Đ', tone: 'emerald', isGroup: false, profile: { kind: 'unknown' }, messages: [] } as unknown as ZaloConversation;
const rows: ZaloMessage[] = [{ id: 'm1', dir: 'in', text: 'Tin cũ một' }, { id: 'm2', dir: 'out', text: 'Tin cũ hai' }];
const next = { at: '2026-11-01T00:00:00Z', id: 'm1' };
const page = (more = {}) => ({ data: undefined, isError: false, error: null, refetch: m.retry, ...more });
const show = (close = vi.fn()) => { render(<SavedHistory conv={conv} contacts={[]} close={close} />); return close; };

beforeEach(() => { vi.clearAllMocks(); vi.useFakeTimers({ now: new Date('2026-12-28T05:00:00Z'), toFake: ['Date'] }); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

it('mở ra là hôm nay, đi lùi rồi quay lại từng trang, đổi ngày thì xem lại từ trang đầu', () => {
  m.read.mockReturnValue(page({ data: { rows, next } }));
  show();
  expect(screen.getByText('103 - 32PVC')).toBeTruthy();
  expect(screen.getByText('28/12/2026')).toBeTruthy();
  expect(screen.getByText('Tin cũ một')).toBeTruthy();
  expect(screen.getByRole('status').textContent).toBe('2 tin trong trang này. Bản lưu trong CRM, chỉ để xem.');
  expect(m.read).toHaveBeenLastCalledWith(conv, '', undefined);
  const newer = screen.getByRole('button', { name: 'Mới hơn' });
  expect(newer.hasAttribute('disabled')).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Cũ hơn' }));
  expect(m.read).toHaveBeenLastCalledWith(conv, '', next);
  fireEvent.click(newer);
  expect(m.read).toHaveBeenLastCalledWith(conv, '', undefined);
  fireEvent.click(screen.getByRole('button', { name: 'Cũ hơn' }));
  fireEvent.change(screen.getByLabelText('Xem tới ngày'), { target: { value: '2026-11-30' } });
  expect(m.read).toHaveBeenLastCalledWith(conv, '2026-11-30', undefined);
  expect(screen.getByText('30/11/2026')).toBeTruthy();
});

it('hết tin cũ thì khoá «Cũ hơn»; chưa có tin thì nói rõ', () => {
  m.read.mockReturnValue(page({ data: { rows: [], next: undefined } }));
  const close = show();
  expect(screen.getByRole('button', { name: 'Cũ hơn' }).hasAttribute('disabled')).toBe(true);
  expect(screen.getByText('Chưa có tin nào')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Đóng' }));
  expect(close).toHaveBeenCalled();
});

it('đang chờ và bị lỗi đều không trông như chưa có tin', () => {
  m.read.mockReturnValue(page());
  show();
  expect(screen.getByRole('status', { name: 'Đang tải lịch sử' })).toBeTruthy();
  expect(screen.queryByText('Chưa có tin nào')).toBeNull();
  cleanup();
  m.read.mockReturnValue(page({ isError: true, error: new Error('private sql') }));
  show();
  expect(screen.getByRole('alert').textContent).toMatch(/^Chưa tải được lịch sử/);
  expect(screen.queryByText('Chưa có tin nào')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
  expect(m.retry).toHaveBeenCalled();
});

it('làm mới bị lỗi thì vẫn giữ trang đang xem', () => {
  m.read.mockReturnValue(page({ data: { rows, next }, isError: true, error: new Error('mất mạng') }));
  show();
  expect(screen.getByRole('alert').textContent).toContain('đang hiện bản cũ');
  expect(screen.getByText('Tin cũ hai')).toBeTruthy();
});
