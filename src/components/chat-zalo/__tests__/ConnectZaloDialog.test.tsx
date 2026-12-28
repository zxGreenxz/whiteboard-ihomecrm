// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import ConnectZaloDialog from '../ConnectZaloDialog';
import type { ZaloAccount } from '../types';

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('sonner', () => ({ toast }));
const QR = 'data:image/png;base64,' + btoa('ma-qr');
const waiting: ZaloAccount = { id: 'nick-a', name: 'Nick A', kind: 'personal', status: 'waiting_scan', qrData: QR };
const calls = { onOpenChange: vi.fn(), onRetry: vi.fn(), onRefresh: vi.fn() };
const show = (account: ZaloAccount | null, props: Partial<Parameters<typeof ConnectZaloDialog>[0]> = {}) =>
  render(<ConnectZaloDialog open account={account} {...calls} {...props} />);
const onPhone = () => vi.stubGlobal('matchMedia', (query: string) => ({
  matches: query.includes('767'), media: query, addEventListener: vi.fn(), removeEventListener: vi.fn(),
}));

beforeEach(() => { vi.clearAllMocks(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); Reflect.deleteProperty(navigator, 'canShare'); Reflect.deleteProperty(navigator, 'share'); });

it('đang chờ quét: có mã, hai bước, đổi mã mới; nick đã từng nối thì ghi nối lại', () => {
  const ui = show(waiting);
  expect(screen.getByRole('heading', { name: 'Thêm nick Zalo' })).toBeTruthy();
  expect(screen.getByRole('img', { name: 'Mã QR để đăng nhập Zalo' }).getAttribute('src')).toBe(QR);
  expect(screen.getAllByRole('listitem')).toHaveLength(2);
  fireEvent.click(screen.getByRole('button', { name: 'Đổi mã mới' }));
  expect(calls.onRetry).toHaveBeenCalledTimes(1);
  ui.unmount();
  show({ ...waiting, zaloUid: '1' });
  expect(screen.getByRole('heading', { name: 'Nối lại Nick A' })).toBeTruthy();
});

it('đang xin mã mới thì cất mã cũ đi, không để quét nhầm mã đã hỏng', () => {
  show(waiting, { pending: true });
  expect(screen.queryByRole('img', { name: /Mã QR/ })).toBeNull();
  expect(screen.getByRole('status').textContent).toContain('Đang tạo mã QR');
});

it('điện thoại: nhắc gửi mã sang máy khác và mở bảng chia sẻ với đúng ảnh mã', async () => {
  onPhone();
  const share = vi.fn().mockResolvedValue(undefined);
  Object.assign(navigator, { canShare: () => true, share });
  show(waiting);
  expect(screen.getByText('Zalo nằm ngay trên máy này?')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Mã hết hạn, đổi mã mới' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Gửi mã sang máy khác' }));
  await waitFor(() => expect(share).toHaveBeenCalledTimes(1));
  const [file] = share.mock.calls[0]![0].files as File[];
  expect(file).toMatchObject({ name: 'ma-qr-zalo.png', type: 'image/png', size: 5 });
  expect(toast.success).not.toHaveBeenCalled();
});

it('đóng bảng chia sẻ mà không gửi thì im lặng, hỏng thật thì mới báo', async () => {
  const share = vi.fn().mockRejectedValueOnce(new DOMException('thôi', 'AbortError')).mockRejectedValueOnce(new Error('hỏng'));
  Object.assign(navigator, { canShare: () => true, share });
  show(waiting);
  fireEvent.click(screen.getByRole('button', { name: 'Gửi mã sang máy khác' }));
  await waitFor(() => expect(share).toHaveBeenCalledTimes(1));
  expect(toast.error).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Gửi mã sang máy khác' }));
  await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
});

it('máy không chia sẻ được ảnh thì tải ảnh mã về', async () => {
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:ma'), revokeObjectURL: vi.fn() }));
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
  show(waiting);
  fireEvent.click(screen.getByRole('button', { name: 'Gửi mã sang máy khác' }));
  await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
  expect(click).toHaveBeenCalledTimes(1);
  expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:ma');
});

it('chưa nối được thì cho thử lại; đang thử thì không bấm chồng được', () => {
  const ui = show({ ...waiting, status: 'error', qrData: null });
  expect(screen.getByRole('alert').textContent).toContain('Chưa nối được nick');
  fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
  expect(calls.onRetry).toHaveBeenCalledTimes(1);
  ui.unmount();
  show(null, { requestError: new Error('private sql'), pending: true });
  expect(screen.getByRole('alert').textContent).not.toContain('private sql');
  expect(screen.getByRole('button', { name: 'Thử lại' }).hasAttribute('disabled')).toBe(true);
});

it('nối xong thì báo rồi tự đóng sau 1,4 giây', () => {
  vi.useFakeTimers();
  show({ ...waiting, status: 'connected', qrData: null, zaloUid: '1' });
  expect(screen.getByRole('status').textContent).toContain('Đã nối Nick A');
  vi.advanceTimersByTime(1300);
  expect(calls.onOpenChange).not.toHaveBeenCalled();
  vi.advanceTimersByTime(200);
  expect(calls.onOpenChange).toHaveBeenCalledWith(false);
});
