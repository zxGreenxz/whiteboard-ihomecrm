// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ZaloTemplateFull } from '@/hooks/chat-zalo/useZaloTemplatesAdmin';

type Reply = { onSuccess?: () => void; onError?: (error: unknown) => void };
const m = vi.hoisted(() => ({
  query: { data: undefined as unknown, isError: false, error: null as unknown, refetch: vi.fn() },
  save: { mutate: vi.fn(), isPending: false },
  remove: { mutate: vi.fn(), isPending: false },
}));
vi.mock('@/hooks/chat-zalo/useZaloTemplatesAdmin', () => ({
  useZaloTemplatesAdmin: () => m.query, useSaveTemplate: () => m.save, useDeleteTemplate: () => m.remove,
}));
import TemplateManagerDialog from '../TemplateManagerDialog';

const template = (id: string, title: string, more: Partial<ZaloTemplateFull> = {}): ZaloTemplateFull => ({
  id, title, body: `Nội dung ${title}`, category: null, color: '#1f7a52', sortOrder: 0, isActive: true, ...more,
});
const two = [template('t1', 'Nhắc đóng cửa', { sortOrder: 3, category: 'nội quy' }), template('t2', 'Chào khách', { sortOrder: 4, isActive: false, color: '#0f9960' })];

beforeEach(() => {
  vi.clearAllMocks();
  m.query = { data: two, isError: false, error: null, refetch: vi.fn() };
  m.save.isPending = false;
  m.remove.isPending = false;
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const field = (name: string) => screen.getByRole('textbox', { name }) as HTMLInputElement;
const type = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });
const lastReply = (mutate: typeof m.save.mutate) => mutate.mock.calls.at(-1)?.[1] as Reply;

it('sửa mẫu gửi lại đúng thứ tự và phân loại cũ, lưu xong thì đóng phần sửa', () => {
  render(<TemplateManagerDialog open onOpenChange={vi.fn()} />);
  expect(screen.getByText('Chọn một mẫu bên trái để sửa, hoặc thêm mẫu mới.')).toBeTruthy();
  press(/Nhắc đóng cửa/);
  type('Tên mẫu', '  Nhắc khoá cổng  ');
  type('Nội dung', 'Nhớ khoá cổng nhé.');
  press('Lưu mẫu tin');
  expect(m.save.mutate).toHaveBeenCalledExactlyOnceWith({
    id: 't1', title: 'Nhắc khoá cổng', body: 'Nhớ khoá cổng nhé.', color: '#1f7a52', isActive: true, sortOrder: 3, category: 'nội quy',
  }, expect.anything());
  act(() => lastReply(m.save.mutate).onSuccess?.());
  expect(screen.queryByRole('textbox')).toBeNull();
});

it('thêm mẫu mới xếp xuống cuối, thiếu tên hoặc nội dung thì chưa lưu được', () => {
  render(<TemplateManagerDialog open onOpenChange={vi.fn()} />);
  press('Thêm mẫu tin');
  const save = () => screen.getByRole('button', { name: 'Lưu mẫu tin' });
  expect(save()).toHaveProperty('disabled', true);
  type('Tên mẫu', 'Hẹn xem phòng');
  type('Nội dung', '   ');
  expect(save()).toHaveProperty('disabled', true);
  type('Nội dung', 'Mình hẹn 6 giờ chiều nha.');
  fireEvent.click(screen.getByRole('radio', { name: 'Tím' }));
  fireEvent.click(screen.getByRole('switch', { name: /Đang dùng/ }));
  expect(screen.queryByRole('button', { name: 'Xoá mẫu' })).toBeNull();
  fireEvent.click(save());
  expect(m.save.mutate).toHaveBeenCalledExactlyOnceWith({
    id: undefined, title: 'Hẹn xem phòng', body: 'Mình hẹn 6 giờ chiều nha.', color: '#7a4a86', isActive: false, sortOrder: 2, category: undefined,
  }, expect.anything());
});

it('bật lại mẫu đang tắt, màu cũ nằm ngoài bảng màu vẫn giữ', () => {
  render(<TemplateManagerDialog open onOpenChange={vi.fn()} />);
  expect(within(screen.getByRole('button', { name: /Chào khách/ })).getByText('Đang tắt')).toBeTruthy();
  press(/Chào khách/);
  expect(screen.getByRole('radio', { checked: true }).getAttribute('aria-label')).toBe('Màu đang dùng');
  const active = screen.getByRole('switch', { name: /Đang dùng/ });
  expect(active.getAttribute('aria-checked')).toBe('false');
  fireEvent.click(active);
  press('Lưu mẫu tin');
  expect(m.save.mutate.mock.calls[0]?.[0]).toMatchObject({ id: 't2', color: '#0f9960', isActive: true, sortOrder: 4 });
});

it('lưu lỗi thì giữ nguyên chữ và nói lý do ngay trên form', () => {
  render(<TemplateManagerDialog open onOpenChange={vi.fn()} />);
  press(/Nhắc đóng cửa/);
  type('Nội dung', 'Câu vừa sửa');
  press('Lưu mẫu tin');
  act(() => lastReply(m.save.mutate).onError?.({ code: '42501', message: 'private sql' }));
  expect(screen.getByRole('alert').textContent).toContain('Không đủ quyền');
  expect(screen.getByRole('alert').textContent).not.toContain('private sql');
  expect(field('Nội dung').value).toBe('Câu vừa sửa');
});

it('đang lưu thì khoá mọi nút sửa; đóng hộp lúc này không làm mất bài', () => {
  const close = vi.fn();
  const view = render(<TemplateManagerDialog open onOpenChange={close} />);
  press(/Nhắc đóng cửa/);
  type('Nội dung', 'Câu đang lưu');
  press('Lưu mẫu tin');
  m.save.isPending = true;
  view.rerender(<TemplateManagerDialog open onOpenChange={close} />);
  expect(screen.getByRole('button', { name: 'Đang lưu' })).toHaveProperty('disabled', true);
  expect(screen.getByRole('button', { name: 'Thêm mẫu tin' })).toHaveProperty('disabled', true);
  expect(screen.getByRole('button', { name: 'Xoá mẫu' })).toHaveProperty('disabled', true);
  expect(field('Nội dung').readOnly).toBe(true);
  press('Đóng');
  expect(close).toHaveBeenCalledExactlyOnceWith(false);
  expect(screen.queryByText('Chưa lưu thay đổi')).toBeNull();
  view.rerender(<TemplateManagerDialog open={false} onOpenChange={close} />);
  m.save.isPending = false;
  act(() => lastReply(m.save.mutate).onError?.(new Error('mất mạng')));
  view.rerender(<TemplateManagerDialog open onOpenChange={close} />);
  expect(field('Nội dung').value).toBe('Câu đang lưu');
  expect(screen.getByRole('alert').textContent).toContain('Chưa lưu được mẫu tin');
});

it('rời khi đang sửa dở thì hỏi lại: để vậy thì còn chữ, bỏ thay đổi thì đi tiếp', async () => {
  const close = vi.fn();
  render(<TemplateManagerDialog open onOpenChange={close} />);
  press(/Nhắc đóng cửa/);
  press(/Chào khách/); // chưa sửa gì thì đổi mẫu ngay, không hỏi
  expect(field('Tên mẫu').value).toBe('Chào khách');
  type('Tên mẫu', 'Chào khách mới');

  press(/Nhắc đóng cửa/);
  press('Thôi, để vậy');
  await waitFor(() => expect(screen.queryByText('Chưa lưu thay đổi')).toBeNull());
  expect(field('Tên mẫu').value).toBe('Chào khách mới');
  press(/Nhắc đóng cửa/);
  press('Bỏ thay đổi');
  await waitFor(() => expect(field('Tên mẫu').value).toBe('Nhắc đóng cửa'));

  type('Tên mẫu', 'Nhắc gì đó');
  press('Đóng');
  expect(close).not.toHaveBeenCalled();
  press('Bỏ thay đổi');
  expect(close).toHaveBeenCalledExactlyOnceWith(false);
  expect(m.save.mutate).not.toHaveBeenCalled();
});

it('xoá mẫu phải hỏi lại, lỗi hiện ngay trong hộp hỏi, xoá xong thì hết phần sửa', async () => {
  render(<TemplateManagerDialog open onOpenChange={vi.fn()} />);
  press(/Nhắc đóng cửa/);
  fireEvent.click(screen.getByRole('button', { name: 'Xoá mẫu' }));
  const ask = await screen.findByRole('dialog', { name: 'Xoá mẫu tin này?' });
  expect(ask.textContent).toContain('«Nhắc đóng cửa»');
  expect(m.remove.mutate).not.toHaveBeenCalled();
  fireEvent.click(within(ask).getByRole('button', { name: 'Xoá mẫu' }));
  expect(m.remove.mutate).toHaveBeenCalledExactlyOnceWith('t1', expect.anything());
  act(() => lastReply(m.remove.mutate).onError?.({ code: '42501', message: 'private sql' }));
  expect(within(ask).getByRole('alert').textContent).toContain('Không đủ quyền');
  expect(within(ask).getByRole('alert').textContent).not.toContain('private sql');
  fireEvent.click(within(ask).getByRole('button', { name: 'Xoá mẫu' }));
  act(() => lastReply(m.remove.mutate).onSuccess?.());
  await waitFor(() => expect(screen.queryByText('Xoá mẫu tin này?')).toBeNull());
  expect(screen.queryByRole('textbox')).toBeNull();
});

it('lỗi tải không trông như chưa có mẫu, có nút thử lại và chưa cho thêm mẫu', () => {
  m.query = { data: undefined, isError: true, error: new Error('Failed to fetch'), refetch: vi.fn() };
  const view = render(<TemplateManagerDialog open onOpenChange={vi.fn()} />);
  expect(screen.getByRole('alert').textContent).toContain('Chưa tải được mẫu tin');
  expect(screen.queryByText('Chưa có mẫu tin nào')).toBeNull();
  expect(screen.getByRole('button', { name: 'Thêm mẫu tin' })).toHaveProperty('disabled', true);
  press('Thử lại');
  expect(m.query.refetch).toHaveBeenCalledOnce();

  m.query = { data: two, isError: true, error: new Error('Failed to fetch'), refetch: vi.fn() };
  view.rerender(<TemplateManagerDialog open onOpenChange={vi.fn()} />);
  expect(screen.getByRole('alert').textContent).toContain('đang hiện các mẫu tải lần trước');
  expect(screen.getByRole('button', { name: /Nhắc đóng cửa/ })).toBeTruthy();

  m.query = { data: [], isError: false, error: null, refetch: vi.fn() };
  view.rerender(<TemplateManagerDialog open onOpenChange={vi.fn()} />);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByText('Chưa có mẫu tin nào')).toBeTruthy();
});

it('đang tải hiện khối xám, quá lâu thì báo mạng chậm và cho thử lại', () => {
  vi.useFakeTimers();
  m.query = { data: undefined, isError: false, error: null, refetch: vi.fn() };
  render(<TemplateManagerDialog open onOpenChange={vi.fn()} />);
  expect(screen.getByRole('status', { name: 'Đang tải mẫu tin' }).querySelectorAll('.xam').length).toBeGreaterThan(0);
  expect(screen.queryByText('Chưa có mẫu tin nào')).toBeNull();
  act(() => { vi.advanceTimersByTime(10_000); });
  expect(screen.getByText('Mạng đang chậm, vẫn đang tải.')).toBeTruthy();
  press('Thử lại');
  expect(m.query.refetch).toHaveBeenCalledOnce();
});

it('điện thoại: sửa là màn chồng lên danh sách, lùi về khi sửa dở thì hỏi', async () => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('767'), media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  const close = vi.fn();
  render(<TemplateManagerDialog open onOpenChange={close} />);
  expect(screen.getByText('Cả công ty dùng chung các mẫu này.')).toBeTruthy();
  expect(screen.queryByText('Chọn một mẫu bên trái để sửa, hoặc thêm mẫu mới.')).toBeNull();
  press(/Nhắc đóng cửa/);
  expect(await screen.findByRole('dialog', { name: 'Sửa mẫu tin' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Xoá' })).toBeTruthy();
  press('Về các mẫu tin');
  await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull());
  press('Thêm mẫu tin');
  expect(await screen.findByRole('dialog', { name: 'Thêm mẫu tin' })).toBeTruthy();
  type('Tên mẫu', 'Đang gõ');
  press('Về các mẫu tin');
  expect(await screen.findByText('Bạn vừa viết mẫu mới mà chưa lưu.')).toBeTruthy();
  press('Bỏ thay đổi');
  await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull());
  expect(close).not.toHaveBeenCalled();
  press('Về danh sách');
  expect(close).toHaveBeenCalledExactlyOnceWith(false);
});
