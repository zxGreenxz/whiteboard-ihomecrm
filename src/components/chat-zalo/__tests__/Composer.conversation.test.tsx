// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ComponentType, ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useBackLevels } from '@/hooks/chat-zalo/backLevels';
import type { ZaloConversation, ZaloMessage } from '../types';

// Dựng thật khung chat, ô soạn, khay ảnh, bảng mẫu tin, thanh nhắc tên. Không gọi Supabase, kho ảnh hay Zalo.
const { ZaloMediaSendError } = vi.hoisted(() => ({
  ZaloMediaSendError: class extends Error { constructor(message: string, public outcomeUnknown = false) { super(message); } },
}));
vi.mock('@/hooks/chat-zalo/useZaloMedia', () => ({
  ZaloMediaSendError, MAX_ALBUM: 12, MAX_MEDIA_BYTES: 25 * 1024 * 1024, useStickerSearch: () => ({ mutate: vi.fn(), isPending: false, data: [{ id: 1, cateId: 1, type: 1, text: 'Cảm ơn' }] }),
}));
vi.mock('@/hooks/chat-zalo/useZaloCrmProfile', () => ({ useZaloCrmSummary: () => ({ data: undefined }) }));
const { list } = vi.hoisted(() => ({ list: { handlers: undefined as undefined | { onReply?: (messages: ZaloMessage[]) => void } } }));
vi.mock('../MessageList', () => ({ default: ({ handlers }: { handlers?: typeof list.handlers }) => { list.handlers = handlers; return null; } }));
vi.mock('../ThreadHeader', () => ({ default: ({ conv }: { conv: ZaloConversation }) => <div data-testid="recipient">{conv.name}</div> }));

import ChatThread, { type ChatSender } from '../ChatThread';
import { createChatDrafts } from '../chatDrafts';

const conversation = (id: string, more: Partial<ZaloConversation> = {}) =>
  ({ id, name: `Khách ${id}`, accountId: 'nick-1', messages: [], profile: { kind: 'unknown' }, ...more }) as unknown as ZaloConversation;
const loaded = { data: [], status: 'success', fetchStatus: 'idle', isLoading: false, isError: false, error: null, refetch: vi.fn() } as const;
const templates = [
  { id: 't1', title: 'Nhắc tiền phòng', body: 'Em chào anh chị, tháng này đã có hoá đơn.', color: '#1f7a52' },
  { id: 't2', title: 'Báo cúp nước', body: 'Ngày mai toà nhà cúp nước.', color: '#2f5f86' },
];

/** Khung chat đổi được cuộc chat như ở trang thật: cùng chỗ trong cây giao diện, cùng kho bản nháp. */
function open(sender: Partial<ChatSender> | null, first = conversation('A'), more: Partial<Parameters<typeof ChatThread>[0]> = {}, wrapper?: ComponentType<{ children: ReactNode }>) {
  const drafts = createChatDrafts();
  const actor = sender && ({ text: vi.fn(async () => undefined), files: vi.fn(async () => undefined), voice: vi.fn(async () => undefined), sticker: vi.fn(), typing: vi.fn(), ...sender });
  const thread = (conv: ZaloConversation) => (
    <ChatThread
      conv={conv} messagesQuery={loaded} unreadAtOpen={0} drafts={drafts} templates={templates} sender={actor ?? undefined} actions={{}} covered={false}
      onBack={vi.fn()} onProfile={vi.fn()} searching={false} onSearching={vi.fn()} {...more}
    />
  );
  const ui = render(thread(first), { wrapper });
  return { ...ui, drafts, go: (conv: ZaloConversation) => ui.rerender(thread(conv)) };
}
const input = () => screen.getByLabelText<HTMLTextAreaElement>('Nội dung tin nhắn');
const type = (value: string) => fireEvent.change(input(), { target: { value } });
const enter = () => fireEvent.keyDown(input(), { key: 'Enter' });
const photo = (name: string) => new File(['x'], name, { type: 'image/png' });
const choose = (container: HTMLElement, ...files: File[]) => fireEvent.change(container.querySelector('input[type=file][multiple]')!, { target: { files } });
const chooseFile = (container: HTMLElement, file: File) => fireEvent.change(container.querySelector('input[type=file]:not([accept])')!, { target: { files: [file] } });
const tool = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const dismiss = () => fireEvent.click(tool('Đã xem, bỏ bản nháp'));
/** Bấm «Trả lời» ở một tin trong dòng tin. */
const answer = (id = 'm9', text = 'Vòi nước bị rò em ơi') => act(() => list.handlers?.onReply?.([{ id, dir: 'in', text }]));
const answering = () => screen.queryByText('Trả lời Khách A');
/** Lượt gửi còn treo, bài kiểm tự cho từng lượt xong hoặc hỏng. */
function held() {
  const turns: { done: () => void; fail: (error: unknown) => void }[] = [];
  const send = vi.fn(() => new Promise<void>((done, fail) => { turns.push({ done, fail }); }));
  return { send, done: (turn = 0) => act(async () => turns[turn]!.done()), fail: (error: unknown, turn = 0) => act(async () => turns[turn]!.fail(error)) };
}
const offline = () => new TypeError('Failed to fetch');
const refused = { code: '42501', message: 'x' };
/** Ghi âm bằng micro giả rồi dừng, tới lúc nút gửi hiện ra. */
async function record() {
  vi.stubGlobal('MediaRecorder', class extends EventTarget {
    static isTypeSupported = () => true;
    state = 'recording'; mimeType = 'audio/mp4';
    start() { /* micro giả, không cần ghi gì */ }
    stop() { this.state = 'inactive'; this.dispatchEvent(new Event('stop')); }
  });
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [] }) } });
  fireEvent.click(tool('Ghi âm'));
  await waitFor(() => expect(tool('Dừng').disabled).toBe(false));
  fireEvent.click(tool('Dừng'));
}

beforeEach(() => {
  let number = 0;
  URL.createObjectURL = vi.fn(() => `blob:anh-${++number}`);
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('gửi chữ', () => {
  it('chữ rời ô soạn ngay, bấm Enter hai lần chỉ gửi một tin', async () => {
    const text = vi.fn(async () => undefined);
    open({ text });
    type('  Dạ em nhận được rồi ạ  ');
    enter(); enter();
    expect(input().value).toBe('');
    expect(text).toHaveBeenCalledTimes(1);
    expect(text).toHaveBeenCalledWith(expect.objectContaining({ id: 'A' }), { body: 'Dạ em nhận được rồi ạ', mentions: [], reply: null });
  });

  it('đang ghép chữ bằng bộ gõ, hoặc giữ Shift, thì Enter không gửi', () => {
    const text = vi.fn(async () => undefined);
    open({ text });
    type('Dạ');
    fireEvent.keyDown(input(), { key: 'Enter', isComposing: true });
    fireEvent.keyDown(input(), { key: 'Enter', shiftKey: true });
    expect(text).not.toHaveBeenCalled();
  });

  it('điện thoại: Enter là xuống dòng, bấm nút mới gửi', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    const text = vi.fn(async () => undefined);
    open({ text });
    type('Dạ');
    enter();
    expect(text).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Gửi' }));
    expect(text).toHaveBeenCalledTimes(1);
  });

  it('máy chủ từ chối thì trả chữ lại, đứng trước phần gõ thêm, và gửi lại được', async () => {
    const text = vi.fn().mockRejectedValueOnce({ code: 'P0001', message: 'Nick này đã ngắt' }).mockResolvedValue(undefined);
    open({ text });
    type('Tin thứ nhất');
    enter();
    type('gõ thêm');
    await screen.findByRole('alert');
    expect(input().value).toBe('Tin thứ nhất\ngõ thêm');
    enter();
    expect(text).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ body: 'Tin thứ nhất\ngõ thêm' }));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('mất mạng giữa chừng thì khoá ô soạn, bỏ bản nháp chỉ bỏ đúng tin chưa rõ', async () => {
    const text = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    open({ text });
    type('Tin chưa rõ');
    enter();
    type('phần gõ sau');
    expect((await screen.findByRole('alert')).textContent).toContain('Chưa rõ tin này đã gửi chưa');
    expect(input().value).toBe('Tin chưa rõ');
    expect(input().readOnly).toBe(true);
    enter();
    expect(text).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Đã xem, bỏ bản nháp' }));
    expect(input().value).toBe('phần gõ sau');
    expect(input().readOnly).toBe(false);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('lượt gửi hỏng muộn trả chữ về đúng cuộc chat của nó', async () => {
    let fail!: (error: unknown) => void;
    const text = vi.fn(() => new Promise((_, reject) => { fail = reject; }));
    const { go } = open({ text });
    type('Tin cho A');
    enter();
    go(conversation('B'));
    type('Tin cho B');
    await act(async () => { fail({ code: '42501', message: 'x' }); });
    expect(input().value).toBe('Tin cho B');
    expect(screen.queryByRole('alert')).toBeNull();
    go(conversation('A'));
    expect(input().value).toBe('Tin cho A');
    expect(screen.getByRole('alert')).toBeTruthy();
  });
});

describe('mẫu tin và nhắc tên', () => {
  it('gõ «/» không dấu để lọc mẫu, mũi tên và Enter để chèn, chưa gửi đi', () => {
    const text = vi.fn(async () => undefined);
    open({ text });
    type('/');
    expect(screen.getAllByRole('button', { name: /tiền phòng|cúp nước/ })).toHaveLength(2);
    fireEvent.keyDown(input(), { key: 'ArrowDown' });
    enter();
    expect(input().value).toBe(templates[1]!.body);
    type('/tien phong');
    expect(screen.queryByText('Báo cúp nước')).toBeNull();
    enter();
    expect(input().value).toBe(templates[0]!.body);
    expect(text).not.toHaveBeenCalled();
  });

  it('không mẫu nào khớp thì Enter gửi đúng chữ đã gõ', () => {
    const text = vi.fn(async () => undefined);
    open({ text });
    type('/xyz');
    expect(screen.getByText('Không có mẫu nào khớp.')).toBeTruthy();
    enter();
    expect(text).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ body: '/xyz' }));
  });

  it('nhắc tên trong nhóm: hai người trùng tên thì nhắc đúng người đã chọn', () => {
    const text = vi.fn(async () => undefined);
    const members = { 7: { name: 'Anh Nam' }, 8: { name: 'Anh Nam' }, 9: { name: 'Chị Hoa' } };
    open({ text }, conversation('N', { isGroup: true }), { members });
    type('Nhờ @na');
    const same = screen.getAllByRole('button', { name: 'Anh Nam' });
    expect(same).toHaveLength(2);
    expect(screen.queryByRole('button', { name: 'Chị Hoa' })).toBeNull();
    fireEvent.click(same[1]!);
    expect(input().value).toBe('Nhờ @Anh Nam ');
    enter();
    expect(text).toHaveBeenCalledWith(expect.anything(), { body: 'Nhờ @Anh Nam', mentions: [{ uid: '8', pos: 4, len: 8 }], reply: null });
    // Tin sau gõ tay cùng tên đó thì không dính vào người đã chọn ở tin trước.
    type('@Anh Nam ơi');
    enter();
    expect(text).toHaveBeenLastCalledWith(expect.anything(), { body: '@Anh Nam ơi', mentions: [], reply: null });
  });

  it('nhắc hai người trùng tên trong một tin: máy chủ từ chối rồi gửi lại vẫn đúng từng người', async () => {
    const text = vi.fn().mockRejectedValueOnce(refused).mockResolvedValue(undefined);
    open({ text }, conversation('N', { isGroup: true }), { members: { 7: { name: 'Nam' }, 8: { name: 'Nam' } } });
    type('@na');
    fireEvent.click(screen.getAllByRole('button', { name: 'Nam' })[0]!);
    type(`${input().value}và @na`);
    fireEvent.click(screen.getAllByRole('button', { name: 'Nam' })[1]!);
    const mentions = [{ uid: '7', pos: 0, len: 4 }, { uid: '8', pos: 8, len: 4 }];
    enter();
    expect(text).toHaveBeenLastCalledWith(expect.anything(), { body: '@Nam và @Nam', mentions, reply: null });
    await screen.findByRole('alert');
    enter();
    expect(text).toHaveBeenCalledTimes(2);
    expect(text).toHaveBeenLastCalledWith(expect.anything(), { body: '@Nam và @Nam', mentions, reply: null });
  });

  it('kèm ảnh mà có nhắc tên thì ảnh đi trước không chú thích, chữ đi sau và vẫn báo tới người được nhắc', async () => {
    const order: string[] = [];
    const files = vi.fn(async () => { order.push('ảnh'); });
    const text = vi.fn(async () => { order.push('chữ'); });
    const { container } = open({ files, text }, conversation('N', { isGroup: true }), { members: { 9: { name: 'Chị Hoa' } } });
    choose(container, photo('a.png'));
    type('@Chị Hoa xem giúp em');
    enter();
    await waitFor(() => expect(order).toEqual(['ảnh', 'chữ']));
    expect(files).toHaveBeenCalledWith(expect.anything(), 'image', [expect.any(File)], '');
    expect(text).toHaveBeenCalledWith(expect.anything(), { body: '@Chị Hoa xem giúp em', mentions: [{ uid: '9', pos: 0, len: 8 }], reply: null });
    expect(input().value).toBe('');
  });

  it('chữ có nhắc tên còn ở lại sau khi ảnh đi trước chưa rõ kết quả thì vẫn nhắc đúng người đã chọn', async () => {
    const files = vi.fn().mockRejectedValue(new ZaloMediaSendError('x', true)), text = vi.fn(async () => undefined);
    const { container } = open({ files, text }, conversation('N', { isGroup: true }), { members: { 7: { name: 'Nam' }, 8: { name: 'Nam' } } });
    choose(container, photo('a.png'));
    type('@na');
    fireEvent.click(screen.getAllByRole('button', { name: 'Nam' })[1]!);
    enter();
    await waitFor(() => dismiss());
    enter();
    expect(text).toHaveBeenCalledExactlyOnceWith(expect.anything(), { body: '@Nam', mentions: [{ uid: '8', pos: 0, len: 4 }], reply: null });
  });

  it('mới gõ mỗi dấu @ mà bấm Enter thì không vô tình nhắc cả nhóm', () => {
    const text = vi.fn(async () => undefined);
    open({ text }, conversation('N', { isGroup: true }), { members: { 9: { name: 'Chị Hoa' } } });
    type('gửi về @');
    expect(screen.getByRole('button', { name: 'Tất cả' })).toBeTruthy();
    enter();
    expect(text).toHaveBeenCalledWith(expect.anything(), { body: 'gửi về @', mentions: [], reply: null });
  });
});

describe('bảng chọn trên điện thoại', () => {
  const Host = ({ children }: { children: ReactNode }) => { useBackLevels(true); return <>{children}<button type="button">Ngoài</button></>; };
  const openPhone = (sender: Partial<ChatSender> = {}) => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    open(sender, undefined, {}, Host);
    fireEvent.click(screen.getByRole('button', { name: 'Mẫu tin' }));
    expect(screen.getByText('Nhắc tiền phòng')).toBeTruthy();
  };

  it('vuốt dòng tin thì bảng còn, chạm hẳn ra ngoài mới đóng', () => {
    openPhone();
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Ngoài' }));
    expect(screen.getByText('Nhắc tiền phòng')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Ngoài' }));
    expect(screen.queryByText('Nhắc tiền phòng')).toBeNull();
  });

  it('nút quay lại của điện thoại đóng bảng, chữ đang soạn còn nguyên', async () => {
    openPhone();
    fireEvent.click(screen.getByText('Nhắc tiền phòng'));
    const emoji = tool('Emoji');
    fireEvent.click(emoji);
    await waitFor(() => expect(window.history.state).toMatchObject({ czLevels: 1 }));
    act(() => { window.history.back(); });
    await waitFor(() => expect(emoji.getAttribute('aria-pressed')).toBe('false'));
    expect(input().value).toBe(templates[0]!.body);
  });

  it('ô soạn khoá lại thì bảng cũng cất đi, không nuốt mất một lần bấm quay lại', async () => {
    const text = held();
    openPhone({ text: text.send });
    type('Dạ');
    fireEvent.click(tool('Gửi'));
    fireEvent.click(tool('Emoji'));
    await waitFor(() => expect(window.history.state).toMatchObject({ czLevels: 1 }));
    await text.fail(offline());
    expect(tool('Emoji').getAttribute('aria-pressed')).toBe('false');
    await waitFor(() => expect(window.history.state?.czLevels ?? 0).toBe(0));
  });
});

describe('ảnh và tệp', () => {
  it('không thay ảnh đã chọn khi chọn thêm tệp hoặc thả một lô lẫn ảnh và PDF', async () => {
    const files = vi.fn(async () => undefined);
    const { container } = open({ files });
    const first = photo('anh.png');
    choose(container, first);
    type('Ảnh phòng');
    const pdf = new File(['PDF'], 'hoso.pdf', { type: 'application/pdf' });
    chooseFile(container, pdf);
    expect(screen.getByRole('alert').textContent).toContain('Chưa thêm tệp mới');
    fireEvent.drop(container.querySelector('section')!, { dataTransfer: { files: [first, pdf] } });
    expect(screen.getByRole('alert').textContent).toContain('một nhóm ảnh');
    expect(screen.getByAltText(first.name)).toBeTruthy();
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
    enter();
    await waitFor(() => expect(files).toHaveBeenCalledWith(expect.objectContaining({ id: 'A' }), 'image', [first], 'Ảnh phòng'));
    await waitFor(() => expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:anh-1'));
    expect(input().value).toBe('');
  });

  it('không cắt ngầm lô ảnh vượt giới hạn, nhận đủ 12 ảnh khi chọn lại', () => {
    const files = vi.fn(async () => undefined);
    const { container } = open({ files });
    const many = Array.from({ length: 13 }, (_, index) => new File(['a'], `${index}.jpg`, { type: 'image/jpeg' }));
    choose(container, ...many);
    expect(screen.getByRole('alert').textContent).toContain('Tối đa 12 ảnh');
    expect(screen.queryByAltText('0.jpg')).toBeNull();
    choose(container, ...many.slice(0, 12));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getAllByAltText(/\.jpg$/)).toHaveLength(12);
    choose(container, ...many.slice(12));
    expect(screen.getByRole('alert').textContent).toContain('Chưa thêm 1 ảnh');
    expect(files).not.toHaveBeenCalled();
  });

  it('đang trả lời mà kèm ảnh thì ảnh đi trước không chú thích, chữ đi sau là câu trả lời', async () => {
    const order: string[] = [];
    const files = vi.fn(async () => { order.push('ảnh'); });
    const text = vi.fn(async () => { order.push('chữ'); });
    const { container } = open({ files, text });
    act(() => list.handlers?.onReply?.([{ id: 'm9', dir: 'in', text: 'Vòi nước bị rò em ơi' }]));
    expect(screen.getByText('Trả lời Khách A')).toBeTruthy();
    choose(container, photo('a.png'));
    type('Em sửa xong rồi ạ');
    enter();
    await waitFor(() => expect(order).toEqual(['ảnh', 'chữ']));
    expect(files).toHaveBeenCalledWith(expect.anything(), 'image', [expect.any(File)], '');
    expect(text).toHaveBeenCalledWith(expect.anything(), {
      body: 'Em sửa xong rồi ạ', mentions: [], reply: { messageId: 'm9', quote: { name: 'Khách A', text: 'Vòi nước bị rò em ơi' } },
    });
    expect(screen.queryByText('Trả lời Khách A')).toBeNull();
  });

  it('ảnh không rõ đã gửi chưa: khoá lại, bỏ bản nháp thì bỏ cả ảnh lẫn chú thích', async () => {
    const files = vi.fn().mockRejectedValue(new ZaloMediaSendError('x', true));
    const { container } = open({ files });
    choose(container, photo('a.png'));
    type('Chú thích');
    enter();
    expect((await screen.findByRole('alert')).textContent).toContain('Chưa rõ tin này đã gửi chưa');
    expect(screen.queryByRole('button', { name: 'Bỏ ảnh này' })).toBeNull();
    enter();
    expect(files).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Đã xem, bỏ bản nháp' }));
    expect(screen.queryByAltText('a.png')).toBeNull();
    expect(input().value).toBe('');
  });

  it('ảnh tải lên hỏng thì giữ nguyên ảnh và chú thích để gửi lại', async () => {
    const files = vi.fn().mockRejectedValue(new ZaloMediaSendError('Mới tải được 0 trong 1 tệp'));
    const { container } = open({ files });
    choose(container, photo('a.png'));
    type('Chú thích');
    enter();
    expect((await screen.findByRole('alert')).textContent).toContain('Mới tải được 0');
    expect(screen.getByAltText('a.png')).toBeTruthy();
    expect(input().value).toBe('Chú thích');
    enter();
    await waitFor(() => expect(files).toHaveBeenCalledTimes(2));
  });

  it('ảnh và chữ đang soạn ở lại đúng cuộc chat của nó', async () => {
    const files = vi.fn(async () => undefined);
    const { container, go } = open({ files });
    const file = photo('chi-cua-a.png');
    choose(container, file);
    type('Nháp riêng cho A');
    go(conversation('B'));
    expect(screen.getByTestId('recipient').textContent).toBe('Khách B');
    expect(screen.queryByAltText(file.name)).toBeNull();
    expect(input().value).toBe('');
    expect(files).not.toHaveBeenCalled();
    go(conversation('A'));
    expect(screen.getByAltText(file.name)).toBeTruthy();
    enter();
    await waitFor(() => expect(files).toHaveBeenCalledWith(expect.objectContaining({ id: 'A' }), 'image', [file], 'Nháp riêng cho A'));
  });

  it('gửi xong ở A không xoá ảnh và chữ đang soạn ở B', async () => {
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    const files = vi.fn((conv: ZaloConversation) => conv.id === 'A' ? pending : Promise.resolve());
    const { container, go } = open({ files });
    choose(container, photo('a.png'));
    enter();
    go(conversation('B'));
    choose(container, photo('b.png'));
    type('Chỉ cho B');
    await act(async () => { finish(); await pending; });
    expect(screen.getByAltText('b.png')).toBeTruthy();
    expect(input().value).toBe('Chỉ cho B');
    go(conversation('A'));
    expect(screen.queryByAltText('a.png')).toBeNull();
  });
});

describe('nhiều lượt gửi chồng nhau', () => {
  it('chữ mất mạng lúc ảnh đang tải: ảnh tới nơi rồi thì bỏ bản nháp không hiện lại ảnh và chú thích', async () => {
    const text = held(), files = held();
    const { container } = open({ text: text.send, files: files.send });
    type('Tin thứ nhất'); enter();
    choose(container, photo('a.png'));
    type('Chú thích'); enter();
    await text.fail(offline());
    expect(input().value).toBe('Tin thứ nhất');
    await files.done();
    dismiss();
    expect(input().value).toBe('');
    expect(screen.queryByAltText('a.png')).toBeNull();
    expect(tool('Gửi').disabled).toBe(true);
  });

  it('đang trả lời kèm ảnh mà tin trước mất mạng: chữ đi sau ảnh là chữ mới, không gửi lại tin trước', async () => {
    const text = held(), files = held();
    const { container } = open({ text: text.send, files: files.send });
    type('Tin thứ nhất'); enter();
    answer();
    choose(container, photo('a.png'));
    type('Em sửa xong rồi ạ'); enter();
    await text.fail(offline());
    await files.done();
    expect(text.send).toHaveBeenCalledTimes(2);
    expect(text.send).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ body: 'Em sửa xong rồi ạ', reply: expect.objectContaining({ messageId: 'm9' }) }));
    dismiss();
    expect(input().value).toBe('');
  });

  it('chữ bị từ chối lúc ảnh đang tải: chữ ở lại, chỉ chú thích đã gửi rời đi', async () => {
    const text = held(), files = held();
    const { container } = open({ text: text.send, files: files.send });
    type('Tin thứ nhất'); enter();
    choose(container, photo('a.png'));
    type('Chú thích'); enter();
    await text.fail(refused);
    expect(input().value).toBe('Tin thứ nhất\nChú thích');
    await files.done();
    expect(input().value).toBe('Tin thứ nhất');
    expect(screen.queryByAltText('a.png')).toBeNull();
    expect(screen.getByRole('alert').textContent).toContain('Chưa gửi được «Tin thứ nhất»');
  });

  it('tin bị từ chối có một dòng giống hệt chú thích thì vẫn về đủ, không mất dòng đó', async () => {
    const text = held(), files = held();
    const { container } = open({ text: text.send, files: files.send });
    type('Phòng 302\ncòn trống ạ'); enter();
    choose(container, photo('a.png'));
    type('Phòng 302'); enter();
    await text.fail(refused);
    await files.done();
    expect(input().value).toBe('Phòng 302\ncòn trống ạ');
  });

  it.each([['chú thích của ảnh', false], ['câu trả lời đi sau ảnh', true]])('chữ trả về được viết thêm rồi gửi làm %s, lúc đó tin sau cũng bị từ chối: chỉ tin sau nằm lại, phần đã tới khách thì không', async (_name, replying) => {
    const text = held(), files = held();
    const { container } = open({ text: text.send, files: files.send });
    type('Tin thứ nhất'); enter();
    type('Tin thứ hai'); enter();
    await text.fail(refused, 0);
    if (replying) answer();
    choose(container, photo('a.png'));
    type('Tin thứ nhất\nviết thêm'); enter();
    await text.fail(refused, 1);
    expect(input().value).toBe('Tin thứ hai\nTin thứ nhất\nviết thêm');
    await files.done();
    expect([files.send.mock.lastCall, text.send.mock.lastCall].flat()).toContainEqual(replying ? expect.objectContaining({ body: 'Tin thứ nhất\nviết thêm' }) : 'Tin thứ nhất\nviết thêm');
    expect([input().value, answering()]).toEqual(['Tin thứ hai', null]);
  });

  it('gửi lại đúng chữ vừa trả về, rồi gửi ảnh có chú thích mở đầu giống hệt: tin bị từ chối muộn đứng trên, không chen vào giữa chú thích', async () => {
    const text = held(), files = held();
    const { container } = open({ text: text.send, files: files.send });
    type('Dạ'); enter();
    type('Tin thứ hai'); enter();
    await text.fail(refused, 0);
    enter();
    choose(container, photo('a.png'));
    type('Dạ\nảnh phòng đây ạ'); enter();
    await text.fail(refused, 1);
    await files.done();
    expect(input().value).toBe('Tin thứ hai');
  });

  it('đang khoá mà tin sau bị từ chối: nói rõ tin nào chưa đi, bỏ bản nháp thì tin đó về trước phần gõ thêm, còn nhớ người được nhắc', async () => {
    const text = held();
    open({ text: text.send }, conversation('N', { isGroup: true }), { members: { 7: { name: 'Nam' }, 8: { name: 'Nam' } } });
    type('Tin thứ nhất'); enter();
    type('Nhờ @na');
    fireEvent.click(screen.getAllByRole('button', { name: 'Nam' })[1]!);
    enter();
    type('phần gõ sau');
    await text.fail(offline(), 0);
    await text.fail(refused, 1);
    expect(input().value).toBe('Tin thứ nhất');
    expect(screen.getAllByRole('alert').map(alert => alert.textContent)).toEqual([expect.stringContaining('Chưa rõ tin này đã gửi chưa'), expect.stringContaining('Chưa gửi được «Nhờ @Nam»')]);
    dismiss();
    expect(input().value).toBe('Nhờ @Nam\nphần gõ sau');
    expect(screen.getByRole('alert').textContent).toContain('Chưa gửi được «Nhờ @Nam»');
    enter();
    expect(text.send).toHaveBeenLastCalledWith(expect.anything(), { body: 'Nhờ @Nam\nphần gõ sau', mentions: [{ uid: '8', pos: 4, len: 4 }], reply: null });
  });

  it.each([[0, 1, 2], [2, 1, 0], [1, 2, 0]])('ba tin cùng bị từ chối, báo về theo thứ tự %i, %i, %i: chữ vẫn đứng đúng thứ tự đã gửi, trên phần gõ thêm', async (...turns) => {
    const text = held();
    open({ text: text.send });
    for (const body of ['Tin thứ nhất', 'Tin thứ hai\ncó hai dòng', 'Tin thứ ba']) { type(body); enter(); }
    type('phần gõ sau');
    for (const turn of turns) await text.fail(refused, turn);
    expect(input().value).toBe('Tin thứ nhất\nTin thứ hai\ncó hai dòng\nTin thứ ba\nphần gõ sau');
  });

  it('hai tin nhắc hai người trùng tên cùng bị từ chối: gửi lại vẫn đúng từng người', async () => {
    const text = held();
    open({ text: text.send }, conversation('N', { isGroup: true }), { members: { 7: { name: 'Nam' }, 8: { name: 'Nam' } } });
    for (const which of [0, 1]) {
      type('@na');
      fireEvent.click(screen.getAllByRole('button', { name: 'Nam' })[which]!);
      enter();
    }
    await text.fail(refused, 0);
    await text.fail(refused, 1);
    expect(input().value).toBe('@Nam\n@Nam');
    enter();
    expect(text.send).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ mentions: [{ uid: '7', pos: 0, len: 4 }, { uid: '8', pos: 5, len: 4 }] }));
  });

  it('chữ trả về mà đã sửa thì coi là chữ mới: tin bị từ chối sau đó đứng trên nó', async () => {
    const text = held();
    open({ text: text.send });
    type('Tin thứ nhất'); enter();
    type('Tin thứ hai'); enter();
    await text.fail(refused, 0);
    type('Tin thứ nhất đã sửa');
    await text.fail(refused, 1);
    expect(input().value).toBe('Tin thứ hai\nTin thứ nhất đã sửa');
  });

  it('hai tin cùng chưa rõ thì hiện chung và cùng bỏ, phần gõ thêm còn nguyên', async () => {
    const text = held();
    open({ text: text.send });
    type('Tin thứ nhất'); enter();
    type('Tin thứ hai'); enter();
    type('phần gõ sau');
    await text.fail(offline(), 0);
    await text.fail(offline(), 1);
    expect(input().value).toBe('Tin thứ nhất\nTin thứ hai');
    dismiss();
    expect(input().value).toBe('phần gõ sau');
  });

  it('dòng chèn thêm lúc ảnh đang tải thì ở lại; ô soạn đang chỉ đọc nên khoá cả Mẫu tin và Emoji', async () => {
    const files = held();
    const { container, drafts } = open({ files: files.send });
    choose(container, photo('a.png'));
    type('/chú thích'); enter();
    expect([tool('Mẫu tin').disabled, tool('Emoji').disabled, tool('Sticker').disabled]).toEqual([true, true, false]);
    expect(screen.queryByText('Không có mẫu nào khớp.')).toBeNull();
    act(() => drafts.update('A', ({ text }) => ({ text: `${text}\nLink phòng trống` })));
    expect(input().value).toBe('/chú thích\nLink phòng trống');
    await files.done();
    expect(input().value).toBe('Link phòng trống');
    expect(tool('Mẫu tin').disabled).toBe(false);
  });

  it('ảnh chưa rõ đã gửi chưa: bỏ bản nháp chỉ bỏ ảnh và chú thích, giữ dòng chèn thêm và tin vừa chọn để trả lời', async () => {
    const files = held();
    const { container, drafts } = open({ files: files.send });
    choose(container, photo('a.png'));
    type('Chú thích'); enter();
    act(() => drafts.update('A', ({ text }) => ({ text: `${text}\nLink phòng trống` })));
    answer();
    await files.fail(new ZaloMediaSendError('x', true));
    expect(input().value).toBe('Chú thích');
    expect(screen.getByAltText('a.png')).toBeTruthy();
    expect(answering()).toBeNull();
    dismiss();
    expect(input().value).toBe('Link phòng trống');
    expect(screen.queryByAltText('a.png')).toBeNull();
    expect(answering()).toBeTruthy();
  });

  it('chữ chưa rõ rồi tới ảnh cũng chưa rõ: màn khoá hiện đủ cả hai để xem lại', async () => {
    const text = held(), files = held();
    const { container } = open({ text: text.send, files: files.send });
    type('Tin thứ nhất'); enter();
    choose(container, photo('a.png'));
    type('Chú thích'); enter();
    await text.fail(offline());
    await files.fail(new ZaloMediaSendError('x', true));
    expect(input().value).toBe('Tin thứ nhất\nChú thích');
    expect(screen.getByAltText('a.png')).toBeTruthy();
    dismiss();
    expect(input().value).toBe('');
    expect(screen.queryByAltText('a.png')).toBeNull();
  });

  it('đang khoá vì tin chữ thì bỏ bản nháp không làm mất đoạn ghi âm chưa gửi được', async () => {
    const text = held(), voice = held();
    open({ text: text.send, voice: voice.send });
    type('Tin thứ nhất'); enter();
    await record();
    fireEvent.click(tool('Gửi tin thoại'));
    await text.fail(offline());
    await voice.fail(new ZaloMediaSendError('Chưa tải được đoạn ghi âm'));
    dismiss();
    expect(tool('Gửi tin thoại').disabled).toBe(false);
    fireEvent.click(tool('Gửi tin thoại'));
    await voice.fail(new ZaloMediaSendError('x', true), 1);
    dismiss();
    expect(screen.queryByRole('button', { name: 'Gửi tin thoại' })).toBeNull();
    expect(input().value).toBe('');
  });
});

describe('tin đang trả lời', () => {
  const sends: [string, (container: HTMLElement) => Promise<void>][] = [
    ['ảnh', async container => { choose(container, photo('a.png')); fireEvent.click(tool('Gửi')); await act(async () => undefined); }],
    ['tin thoại', async () => { await record(); fireEvent.click(tool('Gửi tin thoại')); await act(async () => undefined); }],
    ['sticker', async () => { fireEvent.click(tool('Sticker')); fireEvent.click(tool('Cảm ơn')); }],
  ];
  it.each(sends)('gửi %s mà không viết chữ nào thì thôi trả lời, tin sau không dính vào tin cũ', async (_name, go) => {
    const text = vi.fn(async () => undefined);
    const { container } = open({ text });
    answer();
    expect(answering()).toBeTruthy();
    await go(container);
    expect(answering()).toBeNull();
    type('Chuyện khác ạ'); enter();
    expect(text).toHaveBeenCalledWith(expect.anything(), { body: 'Chuyện khác ạ', mentions: [], reply: null });
  });

  it.each(sends.slice(1))('gửi %s trong lúc đang viết dở câu trả lời thì vẫn giữ tin đang trả lời', async (_name, go) => {
    const { container } = open({});
    answer();
    type('Dạ em đang');
    await go(container);
    expect(answering()).toBeTruthy();
    expect(input().value).toBe('Dạ em đang');
  });

  it.each([['chưa gửi được', false], ['chưa rõ đã gửi chưa', true]])('đang viết dở mà gửi tin thoại, lúc tải lên chọn trả lời tin khác: tin thoại %s vẫn giữ tin vừa chọn', async (_name, unsure) => {
    const media = held();
    const { drafts } = open({ voice: media.send });
    answer('m9', 'Vòi nước bị rò em ơi');
    type('Dạ em đang');
    await record(); fireEvent.click(tool('Gửi tin thoại')); await act(async () => undefined);
    answer('m10', 'Còn phòng trống không em');
    await media.fail(new ZaloMediaSendError('x', unsure));
    expect([drafts.get('A').text, drafts.get('A').reply?.messageId]).toEqual(['Dạ em đang', 'm10']);
  });

  it('chọn trả lời tin khác lúc ảnh đang tải thì ảnh xong vẫn giữ tin vừa chọn', async () => {
    const files = held();
    const { container } = open({ files: files.send });
    choose(container, photo('a.png')); enter();
    answer();
    await files.done();
    expect(answering()).toBeTruthy();
  });

  const quoting = (messageId: string) => expect.objectContaining({ reply: expect.objectContaining({ messageId }) });

  it('chữ đi sau ảnh trả lời đúng tin đã chọn lúc bấm Gửi, dù đang tải thì chọn tin khác; tin chọn sau để dành cho câu sau', async () => {
    const files = held(), text = vi.fn(async () => undefined);
    const { container } = open({ files: files.send, text });
    answer('m9', 'Vòi nước bị rò em ơi');
    choose(container, photo('a.png'));
    type('Em sửa xong rồi ạ'); enter();
    answer('m10', 'Còn phòng trống không em');
    await files.done();
    expect(text).toHaveBeenLastCalledWith(expect.anything(), quoting('m9'));
    expect(input().value).toBe('');
    expect(screen.getByText('Còn phòng trống không em')).toBeTruthy();
    type('Dạ còn ạ'); enter();
    expect(text).toHaveBeenLastCalledWith(expect.anything(), quoting('m10'));
    expect(answering()).toBeNull();
  });

  it('lúc bấm Gửi chưa trả lời ai thì chữ đi sau ảnh cũng không trả lời ai, dù đang tải mới chọn', async () => {
    const files = held(), text = vi.fn(async () => undefined);
    const { container } = open({ files: files.send, text }, conversation('A', { isGroup: true }), { members: { 9: { name: 'Chị Hoa' } } });
    choose(container, photo('a.png'));
    type('@Chị Hoa xem giúp em'); enter();
    answer();
    await files.done();
    expect(text).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ body: '@Chị Hoa xem giúp em', reply: null }));
    expect(screen.getByText('Vòi nước bị rò em ơi')).toBeTruthy();
  });

  it('đang gửi thì chưa bỏ được tin đang trả lời, cả bằng nút lẫn phím Esc', async () => {
    const files = held(), text = vi.fn(async () => undefined);
    const { container } = open({ files: files.send, text });
    answer();
    choose(container, photo('a.png'));
    type('Em sửa xong rồi ạ');
    expect(tool('Bỏ trả lời')).toBeTruthy();
    enter();
    expect(screen.queryByRole('button', { name: 'Bỏ trả lời' })).toBeNull();
    fireEvent.keyDown(input(), { key: 'Escape' });
    expect(answering()).toBeTruthy();
    await files.done();
    expect(text).toHaveBeenLastCalledWith(expect.anything(), quoting('m9'));
  });

  it.each(sends.slice(0, 2).flatMap(([name, go]) => [{ name, go, unsure: false, end: 'gửi xong' }, { name, go, unsure: true, end: 'chưa rõ đã gửi chưa' }]))(
    'gửi mỗi $name để trả lời, đang gửi thì chèn thêm chữ: $end là thôi trả lời, chữ chèn thêm không dính vào tin cũ', async ({ go, unsure }) => {
      const media = held();
      const { container, drafts } = open({ files: media.send, voice: media.send });
      answer();
      await go(container);
      act(() => drafts.update('A', { text: 'Link phòng trống' }));
      if (unsure) { await media.fail(new ZaloMediaSendError('x', true)); dismiss(); } else await media.done();
      expect([input().value, answering()]).toEqual(['Link phòng trống', null]);
    });

  it('ảnh kèm câu trả lời mà ảnh chưa rõ đã gửi chưa: bỏ bản nháp chỉ bỏ ảnh, câu trả lời chưa đi thì còn nguyên và vẫn đúng tin đó', async () => {
    const files = held(), text = vi.fn(async () => undefined);
    const { container } = open({ files: files.send, text });
    answer();
    choose(container, photo('a.png'));
    type('Em sửa xong rồi ạ'); enter();
    answer('m10', 'Còn phòng trống không em');
    await files.fail(new ZaloMediaSendError('x', true));
    expect(text).not.toHaveBeenCalled();
    dismiss();
    expect([input().value, !!screen.queryByAltText('a.png')]).toEqual(['Em sửa xong rồi ạ', false]);
    enter();
    expect(text).toHaveBeenLastCalledWith(expect.anything(), quoting('m9'));
  });

  it('ảnh kèm câu trả lời chưa gửi được thì vẫn trả lời tin đã chọn lúc bấm Gửi, không nhảy sang tin chọn thêm lúc đang tải', async () => {
    const files = held(), text = vi.fn(async () => undefined);
    const { container } = open({ files: files.send, text });
    answer('m9', 'Vòi nước bị rò em ơi');
    choose(container, photo('a.png'));
    type('Em sửa xong rồi ạ'); enter();
    answer('m10', 'Còn phòng trống không em');
    await files.fail(new ZaloMediaSendError('Mới tải được 0 trong 1 tệp'));
    expect(screen.getByText('Vòi nước bị rò em ơi')).toBeTruthy();
    enter();
    await files.done(1);
    expect(text).toHaveBeenLastCalledWith(expect.anything(), quoting('m9'));
  });

  it.each(sends.slice(0, 2).flatMap(([name, go]) => [{ name, go, first: 'trả lời một tin' }, { name, go, first: 'chưa trả lời ai' }]))(
    'gửi mỗi $name khi $first mà hỏng: tin chọn thêm lúc đang tải vẫn là tin sẽ trả lời', async ({ go, first }) => {
      const media = held(), text = vi.fn(async () => undefined);
      const { container, drafts } = open({ files: media.send, voice: media.send, text });
      if (first === 'trả lời một tin') answer('m9', 'Vòi nước bị rò em ơi');
      await go(container);
      answer('m10', 'Còn phòng trống không em');
      await media.fail(new ZaloMediaSendError('Mới tải được 0 trong 1 tệp'));
      expect(drafts.get('A').reply?.messageId).toBe('m10');
    });

  it('ảnh có chú thích chưa gửi được thì vẫn là chú thích, không thành câu trả lời cho tin chọn thêm lúc đang tải', async () => {
    const files = held();
    const { container } = open({ files: files.send });
    choose(container, photo('a.png'));
    type('Phòng 302 ạ'); enter();
    answer();
    await files.fail(new ZaloMediaSendError('Mới tải được 0 trong 1 tệp'));
    expect(answering()).toBeNull();
    enter();
    expect(files.send).toHaveBeenLastCalledWith(expect.anything(), 'image', [expect.any(File)], 'Phòng 302 ạ');
  });

  it('câu trả lời bị từ chối thì về ô soạn kèm tin đang trả lời, gửi lại vẫn đúng tin đó', async () => {
    const text = vi.fn().mockRejectedValueOnce(refused).mockResolvedValue(undefined);
    open({ text });
    answer();
    type('Em sửa xong rồi ạ'); enter();
    expect(answering()).toBeNull();
    await screen.findByRole('alert');
    expect(answering()).toBeTruthy();
    enter();
    expect(text).toHaveBeenCalledTimes(2);
    expect(text).toHaveBeenLastCalledWith(expect.anything(), quoting('m9'));
  });

  it.each([['đang trả lời một tin', true], ['không trả lời ai', false]])('câu %s bị từ chối thì về ô soạn trống vẫn như lúc bấm Gửi, không dính vào tin chọn thêm trong lúc chờ', async (_name, replying) => {
    const text = held();
    open({ text: text.send });
    if (replying) answer('m9', 'Vòi nước bị rò em ơi');
    type('Em sửa xong rồi ạ'); enter();
    answer('m10', 'Còn phòng trống không em');
    await text.fail(refused);
    enter();
    expect(text.send).toHaveBeenCalledTimes(2);
    expect(text.send).toHaveBeenLastCalledWith(expect.anything(), replying ? quoting('m9') : expect.objectContaining({ reply: null }));
  });

  it('đang viết dở câu trả lời tin khác thì câu bị từ chối về đứng trên, vẫn giữ tin của câu đang viết', async () => {
    const text = held();
    open({ text: text.send });
    answer('m9', 'Vòi nước bị rò em ơi');
    type('Em sửa xong rồi ạ'); enter();
    answer('m10', 'Còn phòng trống không em');
    type('Dạ còn ạ');
    await text.fail(refused);
    expect(input().value).toBe('Em sửa xong rồi ạ\nDạ còn ạ');
    expect(screen.getByText('Còn phòng trống không em')).toBeTruthy();
  });

  it('hai câu cùng bị từ chối, chỉ câu sau trả lời một tin: về ô soạn vẫn còn tin đó', async () => {
    const text = held();
    open({ text: text.send });
    type('Em chào chị'); enter();
    answer();
    type('Em sửa xong rồi ạ'); enter();
    await text.fail(refused, 0);
    await text.fail(refused, 1);
    expect([input().value, !!answering()]).toEqual(['Em chào chị\nEm sửa xong rồi ạ', true]);
  });

  it('ảnh chưa gửi được thì câu trả lời đi kèm cũng ở lại, bấm Enter hai lần không gửi ảnh hai lượt', async () => {
    const files = held(), text = vi.fn(async () => undefined);
    const { container } = open({ files: files.send, text });
    answer();
    choose(container, photo('a.png'));
    type('Em sửa xong rồi ạ'); enter(); enter();
    expect(files.send).toHaveBeenCalledTimes(1);
    await files.fail(new ZaloMediaSendError('Mới tải được 0 trong 1 tệp'));
    expect(text).not.toHaveBeenCalled();
    expect([input().value, !!answering(), !!screen.queryByAltText('a.png')]).toEqual(['Em sửa xong rồi ạ', true, true]);
  });

  it('chữ đi sau ảnh chỉ lấy đúng câu đã gửi, dòng chèn thêm lúc ảnh đang tải còn nguyên', async () => {
    const files = held(), text = vi.fn(async () => undefined);
    const { container, drafts } = open({ files: files.send, text });
    answer();
    choose(container, photo('a.png'));
    type('Em sửa xong rồi ạ'); enter();
    act(() => drafts.update('A', now => ({ text: `${now.text}\nLink phòng trống` })));
    await files.done();
    expect(text).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ body: 'Em sửa xong rồi ạ' }));
    expect(input().value).toBe('Link phòng trống');
    expect(answering()).toBeNull();
  });
});

it('đổi cuộc chat khi chưa kịp cho phép micro thì không ghi âm', async () => {
  let grant!: (stream: MediaStream) => void;
  const permission = new Promise<MediaStream>(resolve => { grant = resolve; });
  const stop = vi.fn();
  const recorder = vi.fn();
  vi.stubGlobal('MediaRecorder', recorder);
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn(() => permission) } });
  const voice = vi.fn(async () => undefined);
  const { go } = open({ voice });
  fireEvent.click(screen.getByRole('button', { name: 'Ghi âm' }));
  go(conversation('B'));
  await act(async () => { grant({ getTracks: () => [{ stop }] } as unknown as MediaStream); await permission; });
  expect(stop).toHaveBeenCalledOnce();
  expect(recorder).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: 'Gửi tin thoại' })).toBeNull();
  expect(voice).not.toHaveBeenCalled();
});

it('tin nhắn tải hỏng thì cho thử lại ngay trong khung, chữ đang soạn còn nguyên', () => {
  const refetch = vi.fn();
  const { drafts } = open({}, conversation('A'), {
    messagesQuery: { data: undefined, status: 'error', fetchStatus: 'idle', isLoading: false, isError: true, error: new Error('Offline'), refetch },
  });
  act(() => drafts.update('A', { text: 'Giữ bản này' }));
  expect(screen.getByRole('alert').textContent).toContain('Chưa tải được tin nhắn');
  expect(input().value).toBe('Giữ bản này');
  fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
  expect(refetch).toHaveBeenCalledOnce();
});

it('chỉ được xem thì không có ô soạn, không việc nào với tin, thả tệp vào cũng không nhận', () => {
  const { container } = open(null);
  expect(screen.queryByLabelText('Nội dung tin nhắn')).toBeNull();
  expect(screen.getByText(/chỉ được xem/)).toBeTruthy();
  expect(list.handlers).toBeUndefined();
  fireEvent.drop(container.querySelector('section')!, { dataTransfer: { files: [photo('a.png')] } });
  expect(screen.queryByAltText('a.png')).toBeNull();
});
