// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import MessageList from '../MessageList';
import type { MessageHandlers } from '../messageJobs';
import type { ZaloConversation, ZaloMessage } from '../types';

const saveMessages = vi.hoisted(() => vi.fn());
vi.mock('../saveMedia', () => ({ saveMessages }));
vi.mock('@/hooks/chat-zalo/useSignedMediaUrl', () => ({ useSignedMediaUrl: (url: string) => url }));
vi.mock('@/hooks/chat-zalo/useMediaThuLai', () => ({ useMediaThuLai: (url: string) => ({ src: url, loi: false, onError: vi.fn() }) }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

const message = (values: Partial<ZaloMessage>): ZaloMessage => ({ id: 'm1', dir: 'in', text: 'Chào em', createdAt: '2026-12-26T07:08:00Z', time: '14:08', ...values });
const conversation = (messages: ZaloMessage[], values: Partial<ZaloConversation> = {}) =>
  ({ id: 'c1', name: 'Chị Hoa', isGroup: false, profile: { kind: 'unknown' }, messages, ...values }) as ZaloConversation;
const onPhone = () => vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
const rowWith = (text: string) => screen.getByText(text).closest<HTMLElement>('.tin')!;
const jobs = () => within(screen.getByRole('dialog')).getAllByRole('button').map(button => button.textContent);

describe('việc với một tin', () => {
  it('chuột phải mở menu đủ việc của tin mình gửi, bấm Thu hồi thì menu đóng rồi mới làm', () => {
    const handlers = { onReact: vi.fn(), onReply: vi.fn(), onShare: vi.fn(), onRecall: vi.fn(), onDelete: vi.fn() } satisfies MessageHandlers;
    const mine = message({ dir: 'out', tick: 'seen', react: '👍' });
    render(<MessageList conv={conversation([mine])} handlers={handlers} />);
    expect(screen.getByText('14:08 · Đã xem')).toBeTruthy();
    fireEvent.contextMenu(rowWith('Chào em'), { clientX: 10, clientY: 10 });
    expect(jobs()).toEqual(['❤️', '👍', '😆', '😮', '😢', '😠', 'Trả lời', 'Chép chữ', 'Gửi cho người khác', 'Thu hồi ở cả hai phía', 'Xoá ở phía bạn']);
    fireEvent.click(screen.getByRole('button', { name: 'Thu hồi ở cả hai phía' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(handlers.onRecall).toHaveBeenCalledWith([mine]);

    fireEvent.contextMenu(rowWith('Chào em'), { clientX: 10, clientY: 10 });
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Thích', pressed: true }));
    expect(handlers.onReact).toHaveBeenLastCalledWith(mine, '');
    fireEvent.mouseEnter(rowWith('Chào em'));
    fireEvent.click(screen.getByRole('button', { name: 'Thương' }));
    expect(handlers.onReact).toHaveBeenLastCalledWith(mine, '❤️');
  });

  it('bàn phím mở được menu bằng nút ẩn trong tin', () => {
    render(<MessageList conv={conversation([message({})])} handlers={{ onReply: vi.fn() }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Việc với tin này' }));
    expect(jobs()).toEqual(['Trả lời', 'Chép chữ']);
  });

  it('điện thoại giữ ngón tay mới mở menu, đầu menu nhắc lại tin và không có thanh rê chuột', () => {
    onPhone();
    vi.useFakeTimers();
    try {
      render(<MessageList conv={conversation([message({})])} handlers={{ onReply: vi.fn() }} />);
      const row = rowWith('Chào em');
      fireEvent.mouseEnter(row);
      expect(screen.queryByRole('group', { name: 'Việc với tin này' })).toBeNull();
      const press = new MouseEvent('pointerdown', { bubbles: true });
      for (const [key, value] of Object.entries({ pointerType: 'touch', isPrimary: true })) Object.defineProperty(press, key, { value });
      fireEvent(screen.getByText('Chào em'), press);
      act(() => { vi.advanceTimersByTime(400); });
      expect(within(screen.getByRole('dialog')).getByText('Chị Hoa, 14:08')).toBeTruthy();
      expect(within(screen.getByRole('dialog')).getByText('Chào em')).toBeTruthy();
    } finally {
      cleanup();
      vi.runAllTimers();
      vi.useRealTimers();
    }
  });

  it('chỉ xem: tin chữ còn chép được, ảnh còn lưu được, tin thoại thì không có menu', () => {
    const photo = message({ id: 'p', type: 'image', text: '[Hình ảnh]', mediaUrl: 'https://example.test/1.jpg' });
    render(<MessageList conv={conversation([message({}), photo, message({ id: 'v', type: 'voice', text: '[Tin nhắn thoại]', mediaUrl: 'https://example.test/v.m4a' })])} />);
    expect(screen.getAllByRole('button', { name: 'Việc với tin này' })).toHaveLength(2);
    fireEvent.contextMenu(screen.getByRole('button', { name: 'Xem ảnh' }), { clientX: 1, clientY: 1 });
    expect(jobs()).toEqual(['Lưu về máy']);
    fireEvent.click(screen.getByRole('button', { name: 'Lưu về máy' }));
    expect(saveMessages).toHaveBeenCalledWith([photo]);
  });

  it('sticker còn chờ gửi chưa có việc nào để làm thì không có nút, không mở menu trống', () => {
    const { container } = render(<MessageList
      conv={conversation([message({ type: 'sticker', text: '[Sticker]', dir: 'out', tick: 'pending' })])}
      handlers={{ onReact: vi.fn(), onReply: vi.fn(), onShare: vi.fn(), onRecall: vi.fn(), onDelete: vi.fn(), onResend: vi.fn() }}
    />);
    const row = container.querySelector('.tin')!;
    fireEvent.mouseEnter(row);
    fireEvent.contextMenu(row, { clientX: 10, clientY: 10 });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('group', { name: 'Việc với tin này' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Việc với tin này' })).toBeNull();
  });

  it('tin chưa gửi được có nút gửi lại ngay dưới tin', () => {
    const onResend = vi.fn();
    const failed = message({ dir: 'out', tick: 'failed' });
    const { rerender } = render(<MessageList conv={conversation([failed])} handlers={{ onResend }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Chưa gửi được. Gửi lại' }));
    expect(onResend).toHaveBeenCalledWith([failed]);
    rerender(<MessageList conv={conversation([failed])} />);
    expect(screen.queryByRole('button', { name: /Gửi lại/ })).toBeNull();
    expect(screen.getByText('Chưa gửi được')).toBeTruthy();
  });

  it('tin đã thu hồi giữ chỗ, không lộ lại nội dung', () => {
    render(<MessageList conv={conversation([message({ type: 'sys', recalled: true, text: 'Tin nhắn đã được thu hồi' })])} handlers={{ onReply: vi.fn() }} />);
    expect(screen.getByText('Tin đã được thu hồi')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Việc với tin này' })).toBeNull();
  });
});

describe('dòng tin', () => {
  const many = Array.from({ length: 300 }, (_, index) => message({ id: `m${index}`, text: `Tin số ${index}`, dir: index % 2 ? 'out' : 'in' }));

  it('chỉ vẽ phần cuối, tìm tới tin cũ thì vẽ thêm và tô đúng chỗ', () => {
    const top = { label: 'Xem lịch sử đã lưu', onClick: vi.fn() };
    const { rerender, container } = render(<MessageList conv={conversation(many)} top={top} />);
    expect(screen.queryByText('Tin số 100')).toBeNull();
    expect(screen.getByText('Tin số 299')).toBeTruthy();
    expect(screen.queryByText(top.label)).toBeNull();
    rerender(<MessageList conv={conversation(many)} top={top} term="tin so 5" currentId="m5" />);
    expect(container.querySelector('[data-tin="m5"] mark')?.textContent).toBe('Tin số 5');
    fireEvent.click(screen.getByText(top.label));
    expect(top.onClick).toHaveBeenCalledTimes(1);
  });

  it('vạch chưa đọc, link và lời nhắc tên', () => {
    const { container } = render(<MessageList
      unreadAtOpen={1} names={['Lan Anh']}
      conv={conversation([message({}), message({ id: 'm2', text: '@Lan Anh xem https://ihome.vn/p nhé' })], { isGroup: true })}
    />);
    expect(screen.getByText('1 tin chưa đọc')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'https://ihome.vn/p' }).getAttribute('rel')).toContain('noopener');
    expect(container.querySelector('.nhac')?.textContent).toBe('@Lan Anh');
  });

  it('xem ảnh trọn màn, lướt qua mọi ảnh trong cuộc chat', () => {
    const photo = (id: string) => message({ id, type: 'image', text: '[Hình ảnh]', mediaUrl: `https://example.test/${id}.jpg` });
    render(<MessageList conv={conversation([photo('a'), message({}), photo('b')])} handlers={{ onReply: vi.fn() }} />);
    fireEvent.click(screen.getAllByRole('button', { name: 'Xem ảnh' })[1]!);
    const box = screen.getByRole('dialog', { name: 'Chị Hoa' });
    expect(within(box).getByText('2/2')).toBeTruthy();
    fireEvent.keyDown(box, { key: 'ArrowRight' });
    expect(within(box).getByText('1/2')).toBeTruthy();
    expect(within(box).getByRole('img').getAttribute('src')).toBe('https://example.test/a.jpg');
    fireEvent.click(within(box).getByRole('button', { name: 'Đóng ảnh' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
