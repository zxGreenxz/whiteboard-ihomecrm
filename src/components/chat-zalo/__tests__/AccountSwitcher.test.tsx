// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import AccountSwitcher from '../AccountSwitcher';
import type { AccountStatus, ZaloAccount } from '../types';

vi.mock('../SyncGroupsButton', () => ({ default: ({ account }: { account: ZaloAccount }) => <button type="button">Đồng bộ {account.id}</button> }));
afterEach(cleanup);
const calls = { onClose: vi.fn(), onToggle: vi.fn(), onOnly: vi.fn(), onAll: vi.fn(), onConnectNew: vi.fn(), onReconnect: vi.fn() };
beforeEach(() => { vi.clearAllMocks(); });
const states: AccountStatus[] = ['connected', 'waiting_scan', 'error', 'disconnected'];
const four: ZaloAccount[] = states.map((status, i) => ({ id: 'nick-00000' + i, name: 'Tên trùng', status, kind: 'personal' }));
const show = (props: Partial<Parameters<typeof AccountSwitcher>[0]> = {}) => render(
  <MemoryRouter><AccountSwitcher open accounts={four} selectedIds={[]} {...calls} {...props} /></MemoryRouter>,
);
const openNick = (code: string) => fireEvent.click(screen.getByRole('button', { name: 'Việc với nick Tên trùng ' + code }));
const backToList = () => fireEvent.click(screen.getByRole('button', { name: 'Về danh sách nick' }));

it('gỡ đúng nick trùng tên, giữ xác nhận riêng khi nick chờ QR hoặc lỗi', async () => {
  const remove = vi.fn().mockResolvedValue(true);
  show({ onDisconnect: remove, showAssignment: true });
  for (const code of ['000000', '000001', '000002']) {
    openNick(code);
    expect(screen.getByRole('link', { name: 'Giao cho quản lý' }).getAttribute('href')).toBe('/my-day/ai?tab=settings');
    expect(screen.getByRole('button', { name: 'Gỡ nick này' })).toBeTruthy();
    backToList();
  }
  openNick('000001');
  fireEvent.click(screen.getByRole('button', { name: 'Gỡ nick này' }));
  fireEvent.click(screen.getByRole('button', { name: 'Thôi, để vậy' }));
  expect(remove).not.toHaveBeenCalled();
  backToList();
  openNick('000002');
  fireEvent.click(screen.getByRole('button', { name: 'Gỡ nick này' }));
  expect(screen.getByText('Gỡ nick Tên trùng 000002?')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Gỡ nick' }));
  expect(await screen.findByText(/Đã gỡ nick Tên trùng 000002/)).toBeTruthy();
  expect(remove.mock.calls).toEqual([['nick-000002']]);
});

it('không có quyền và không có phân công thì chỉ lọc, vẫn xem lịch sử nick ngắt', () => {
  show();
  openNick('000000');
  expect(screen.queryByRole('link')).toBeNull();
  expect(screen.queryByText('Gỡ nick này')).toBeNull();
  expect(screen.queryByText(/^Đồng bộ/)).toBeNull();
  backToList();
  expect(screen.getAllByRole('checkbox')).toHaveLength(3);
  expect(screen.queryByText('Đã ngắt')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '1 nick đã ngắt' }));
  expect(screen.getByText('Đã ngắt')).toBeTruthy();
  fireEvent.click(screen.getByRole('checkbox', { name: /Đã ngắt/ }));
  expect(calls.onToggle).toHaveBeenCalledWith('nick-000003');
});

it('không báo đã gỡ khi chưa đọc lại được trạng thái', async () => {
  show({ onDisconnect: vi.fn().mockResolvedValue(false) });
  openNick('000000');
  fireEvent.click(screen.getByRole('button', { name: 'Gỡ nick này' }));
  fireEvent.click(screen.getByRole('button', { name: 'Gỡ nick' }));
  expect(await screen.findByText(/Chưa xác nhận/)).toBeTruthy();
  expect(screen.queryByText(/Đã gỡ/)).toBeNull();
});

it('mất phản hồi lúc gỡ cũng là chưa rõ kết quả; nick đã ngắt thì không còn việc gỡ', async () => {
  show({ onDisconnect: vi.fn().mockRejectedValue(new Error('private sql')) });
  openNick('000000');
  fireEvent.click(screen.getByRole('button', { name: 'Gỡ nick này' }));
  fireEvent.click(screen.getByRole('button', { name: 'Gỡ nick' }));
  expect((await screen.findByRole('status')).textContent).toMatch(/Chưa xác nhận/);
  fireEvent.click(screen.getByRole('button', { name: '1 nick đã ngắt' }));
  openNick('000003');
  expect(screen.queryByText('Gỡ nick này')).toBeNull();
  expect(screen.getByRole('button', { name: 'Quét QR để nối lại' })).toBeTruthy();
});

it('«Xem cả 3 nick» chỉ hiện khi còn nick chưa chọn, không tính nick đã ngắt', () => {
  show({ selectedIds: ['nick-000000'] });
  fireEvent.click(screen.getByRole('button', { name: 'Xem cả 3 nick' }));
  expect(calls.onAll).toHaveBeenCalled();
  cleanup();
  show({ selectedIds: ['nick-000000', 'nick-000001', 'nick-000002'] });
  expect(screen.queryByText(/Xem cả/)).toBeNull();
  expect(screen.getAllByRole('checkbox').map(box => box.getAttribute('aria-checked'))).toEqual(['true', 'true', 'true']);
});

it('quét QR và thêm nick thì đóng bảng trước, để hộp mã không nằm dưới bảng', () => {
  show();
  fireEvent.click(screen.getByRole('button', { name: 'Quét QR để nối lại Tên trùng 000002' }));
  expect(calls.onReconnect).toHaveBeenCalledWith('nick-000002');
  fireEvent.click(screen.getByRole('button', { name: 'Thêm nick Zalo' }));
  expect(calls.onConnectNew).toHaveBeenCalled();
  expect(calls.onClose).toHaveBeenCalledTimes(2);
  expect(calls.onClose.mock.invocationCallOrder[0]!).toBeLessThan(calls.onReconnect.mock.invocationCallOrder[0]!);
  expect(calls.onClose.mock.invocationCallOrder[1]!).toBeLessThan(calls.onConnectNew.mock.invocationCallOrder[0]!);
});

it('chỉ xem một nick và đồng bộ nằm trong bảng của đúng nick đó', () => {
  show({ canSync: true });
  openNick('000001');
  expect(screen.getByText('Đồng bộ nick-000001')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Chỉ xem nick này' }));
  expect(calls.onOnly).toHaveBeenCalledWith('nick-000001');
  expect(calls.onClose).toHaveBeenCalled();
});

it('chương trình giữ phiên dừng thì nick cá nhân ghi mất kết nối, tài khoản OA thì không', () => {
  show({ workerOffline: true, accounts: [{ ...four[0]!, name: 'Nick A' }, { ...four[0]!, id: 'oa', name: 'Nick OA', kind: 'oa' }] });
  expect(screen.getByRole('checkbox', { name: /Nick A/ }).textContent).toContain('Mất kết nối');
  expect(screen.getByRole('checkbox', { name: /Nick OA/ }).textContent).toContain('Đang kết nối');
});

it('tiến độ kéo tin cũ lấy từ số cuộc chat đã quét, kèm đủ chi tiết', () => {
  const history = { state: 'running' as const, done: 16, total: 25, messages: 1200, blocked: 1, unresolved: 2, excluded: 3, skipped: 4, at: Date.UTC(2026, 11, 28) };
  show({ accounts: [{ ...four[0]!, name: 'Nick A', history }] });
  fireEvent.click(screen.getByRole('button', { name: 'Việc với nick Nick A' }));
  expect(screen.getByText('Đang kéo tin cũ về')).toBeTruthy();
  expect(screen.getByText('64%')).toBeTruthy();
  expect(screen.getByText(/16\/25 cuộc chat.*1\.200 tin/)).toBeTruthy();
  expect(screen.getByText(/3 cuộc chat gặp lỗi, 3 riêng tư, 4 tin bỏ qua/)).toBeTruthy();
});

it('chưa tải được danh sách nick thì báo lỗi, không ghi nhầm là chưa nối nick nào', () => {
  const onRetry = vi.fn();
  show({ accounts: [], error: new Error('private sql'), onRetry });
  expect(screen.getByRole('alert').textContent).toMatch(/Chưa tải được danh sách nick/);
  expect(screen.queryByText(/Chưa nối nick nào/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
  expect(onRetry).toHaveBeenCalled();
});
