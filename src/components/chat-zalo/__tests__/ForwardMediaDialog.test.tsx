// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { PropsWithChildren, ReactElement } from 'react';
import type { ForwardMediaResult } from '@/lib/zaloForwardMedia';
import ForwardMediaDialog from '../ForwardMediaDialog';
import { describeConversation, namePlate } from '../roomTag';
import type { ZaloAccount, ZaloConversation, ZaloLabel, ZaloMessage } from '../types';
import { PlatesProvider } from '../ui/plates';

vi.mock('@/hooks/chat-zalo/useSignedMediaUrl', () => ({ useSignedMediaUrl: (url: string) => url }));
vi.mock('@/hooks/chat-zalo/useMediaThuLai', () => ({ useMediaThuLai: (url: string) => ({ src: url, loi: false, onError: vi.fn() }) }));

afterEach(cleanup);
// Vẽ mấy trăm dòng rồi bấm nhiều lần trong một ca: máy đang chạy nhiều việc thì quá 5 giây mặc định.
vi.setConfig({ testTimeout: 20_000 });
const media = (id = 'image-1'): ZaloMessage => ({ id, type: 'image', mediaUrl: `https://example.test/${id}.jpg`, label: `${id}.jpg`, text: 'Chú thích ảnh gốc', tick: 'sent' });
const conv = (id: string, accountId = 'account-a', isGroup = false) => ({
  id, accountId, isGroup, name: `Người nhận ${id}`, phone: '', sub: '', initials: 'N', tone: 'emerald', labelIds: [7], profile: { kind: 'unknown' },
}) as ZaloConversation;
const conversations = [conv('A'), conv('B', 'account-b', true)];
const labels: ZaloLabel[] = [
  { accountId: 'account-a', accountName: 'Zalo A', labelId: 7, name: 'Sale A' },
  { accountId: 'account-b', accountName: 'Zalo B', labelId: 7, name: 'Sale B' },
];
const accounts: ZaloAccount[] = [
  { id: 'account-a', name: 'Zalo A', kind: 'personal', status: 'connected' }, { id: 'account-b', name: 'Zalo B', kind: 'personal', status: 'connected' },
];
const queued = (id: string): ForwardMediaResult['recipients'][number] => ({ conversation_id: id, status: 'queued', message_ids: [`forwarded-${id}`], job_id: `job-${id}`, reused: false });
const props = { open: true, onOpenChange: vi.fn(), messages: [media()], conversations, labels, accounts, sending: false };
const plates = {
  plate: (conversation: ZaloConversation) => namePlate(conversation),
  describe: (conversation: ZaloConversation) => describeConversation(conversation, conversation.accountId === 'account-b' ? 'Zalo B' : 'Zalo A'),
};
const show = (ui: ReactElement) => render(ui, { wrapper: ({ children }: PropsWithChildren) => <PlatesProvider value={plates}>{children}</PlatesProvider> });
const row = (name: string) => screen.getByRole('checkbox', { name: new RegExp(`Người nhận ${name}\\b`) });
const choose = (name: string) => fireEvent.click(row(name));
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));

it('previews every album item, including images beyond the visible four, and filters recipients by account-scoped label', async () => {
  const send = vi.fn().mockResolvedValue({ recipients: [queued('A')] });
  const album = Array.from({ length: 5 }, (_, index) => media(`image-${index}`));
  show(<ForwardMediaDialog {...props} messages={album} onSend={send} />);
  expect(screen.getByText('5 ảnh')).toBeTruthy();
  expect(screen.getAllByRole('img').map(image => image.getAttribute('alt'))).toEqual(album.map(image => image.label));
  expect(screen.getByText('Chú thích ảnh gốc')).toBeTruthy();
  expect(screen.getByText('Qua Zalo A')).toBeTruthy();
  expect(screen.getByText('Nhóm, qua Zalo B')).toBeTruthy();
  press(/Phân loại/);
  press(/Sale A/);
  expect(screen.queryByRole('checkbox', { name: /Người nhận B/ })).toBeNull();
  press('Chọn cả 1');
  press('Gửi tới 1 nơi');
  await waitFor(() => expect(send).toHaveBeenCalledWith(['A'], expect.stringMatching(/^[0-9a-f-]{36}$/)));
  expect(await screen.findByText('Đã xếp hàng, qua Zalo A')).toBeTruthy();
  expect(screen.queryByText(/Đã gửi/)).toBeNull();
});

it('tìm được nơi nhận khi dán số điện thoại có +84', () => {
  show(<ForwardMediaDialog {...props} conversations={[conv('A'), { ...conv('C'), phone: '0900000201' }]} onSend={vi.fn()} />);
  fireEvent.change(screen.getByPlaceholderText('Tên, số phòng, toà'), { target: { value: '+84 900 000 201' } });
  expect(screen.queryByRole('checkbox', { name: /Người nhận A/ })).toBeNull();
  expect(row('C')).toBeTruthy();
});

it('previews distinct album captions in source order and shows repeated captions only once', () => {
  const captions = ['  Góc cửa sổ  ', '[Hình ảnh]', 'Hướng ban công', 'Góc cửa sổ'];
  const messages = captions.map((text, index) => ({ ...media(`caption-${index}`), text }));
  show(<ForwardMediaDialog {...props} messages={messages} onSend={vi.fn()} />);
  const preview = screen.getByRole('region', { name: 'Nội dung sẽ gửi' });
  expect(within(preview).getByText('Góc cửa sổ\nHướng ban công', { normalizer: text => text }).textContent).toBe('Góc cửa sổ\nHướng ban công');
  expect(within(preview).queryByText('[Hình ảnh]')).toBeNull();
});

it.each([
  { name: 'tin của người khác', messages: [{ ...media(), dir: 'in' as const }], text: undefined, expected: 'Tin của chị Hoa' },
  { name: 'tin của mình', messages: [{ ...media(), dir: 'out' as const }], text: undefined, expected: 'Tin của bạn' },
  { name: 'tin chữ', messages: [], text: 'Chào cả nhà', expected: 'Tin trong cuộc chat với chị Hoa' },
])('nói rõ đang gửi tin của ai: $name', ({ messages, text, expected }) => {
  show(<ForwardMediaDialog {...props} messages={messages} text={text} from="Chị Hoa" onSend={vi.fn()} onSendText={vi.fn()} />);
  expect(within(screen.getByRole('region', { name: 'Nội dung sẽ gửi' })).getByText(expected)).toBeTruthy();
});

it('shows queued and rejected recipients separately and requires a new explicit selection for another request', async () => {
  const send = vi.fn().mockResolvedValue({ recipients: [queued('A'), { conversation_id: 'B', status: 'rejected', error: 'Tài khoản đã ngắt kết nối.' }] });
  show(<ForwardMediaDialog {...props} onSend={send} />);
  choose('A'); choose('B');
  press('Gửi tới 2 nơi');
  expect(await screen.findByText('Chưa gửi được qua Zalo B: Tài khoản đã ngắt kết nối.')).toBeTruthy();
  expect(screen.getByText('Đã xếp hàng, qua Zalo A')).toBeTruthy();
  expect(screen.getByRole('status').textContent).toContain('Xếp được 1 trong 2 nơi');
  expect(screen.getByRole('status').textContent).toContain('chưa chắc đã tới Zalo');
  const firstRequestId = send.mock.calls[0]![1];
  press('Gửi cho nơi khác');
  expect((screen.getByRole('button', { name: 'Chọn nơi nhận' }) as HTMLButtonElement).disabled).toBe(true);
  expect(row('A').getAttribute('aria-checked')).toBe('false');
  choose('B');
  send.mockResolvedValueOnce({ recipients: [queued('B')] });
  press('Gửi tới 1 nơi');
  await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
  expect(send.mock.calls[1]![0]).toEqual(['B']);
  expect(send.mock.calls[1]![1]).not.toBe(firstRequestId);
});

it('reconciles an unknown result with exactly the same request and frozen recipients across close/reopen', async () => {
  const send = vi.fn().mockRejectedValueOnce(new Error('private transport detail')).mockResolvedValueOnce({ recipients: [queued('A')] });
  const view = show(<ForwardMediaDialog {...props} onSend={send} />);
  choose('A');
  press('Gửi tới 1 nơi');
  const check = await screen.findByRole('button', { name: 'Kiểm tra lại' });
  expect(screen.getByRole('alert').textContent).toContain('Chưa rõ đã gửi được chưa');
  expect(screen.queryByText(/private transport detail/)).toBeNull();
  expect(screen.queryByRole('checkbox')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Gửi cho nơi khác' })).toBeNull();
  const firstArgs = send.mock.calls[0];
  view.rerender(<ForwardMediaDialog {...props} open={false} onSend={send} />);
  view.rerender(<ForwardMediaDialog {...props} conversations={[conv('B', 'account-b', true)]} onSend={send} />);
  expect(screen.getByText('Người nhận A')).toBeTruthy();
  expect(screen.queryByText('Người nhận B')).toBeNull();
  expect(check.isConnected).toBe(false);
  press('Kiểm tra lại');
  await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
  expect(send.mock.calls[1]).toEqual(firstArgs);
  expect(await screen.findByText('Đã xếp hàng, qua Zalo A')).toBeTruthy();
});

it('keeps the current source selection intact when a different source request finishes late', async () => {
  let resolveFirst!: (value: ForwardMediaResult) => void;
  const send = vi.fn().mockImplementationOnce(() => new Promise<ForwardMediaResult>(resolve => { resolveFirst = resolve; })).mockResolvedValueOnce({ recipients: [queued('B')] });
  const view = show(<ForwardMediaDialog {...props} onSend={send} />);
  choose('A');
  press('Gửi tới 1 nơi');
  view.rerender(<ForwardMediaDialog {...props} messages={[media('another-source')]} onSend={send} />);
  choose('B');
  await act(async () => { resolveFirst({ recipients: [queued('A')] }); });
  expect(screen.getByAltText('another-source.jpg')).toBeTruthy();
  expect(row('B').getAttribute('aria-checked')).toBe('true');
  expect(screen.queryByText(/Đã xếp hàng/)).toBeNull();
  press('Gửi tới 1 nơi');
  await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
  expect(send.mock.calls[1]![0]).toEqual(['B']);
  expect(send.mock.calls[1]![1]).not.toBe(send.mock.calls[0]![1]);
});

it.each([
  { name: 'pending source', messages: [{ ...media(), tick: 'pending' as const }] },
  { name: 'failed source', messages: [{ ...media(), tick: 'failed' as const }] },
  { name: 'unsaved source', messages: [{ ...media(), id: undefined }] },
  { name: 'missing media', messages: [{ ...media(), mediaUrl: null }] },
  { name: 'mixed album', messages: [media(), { ...media('voice'), type: 'voice' as const }] },
  { name: 'too many images', messages: Array.from({ length: 13 }, (_, index) => media(String(index))) },
])('explains and blocks $name', ({ messages }) => {
  const send = vi.fn();
  show(<ForwardMediaDialog {...props} messages={messages} onSend={send} />);
  choose('A');
  const button = screen.getByRole('button', { name: 'Gửi tới 1 nơi' }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  expect(screen.getByRole('alert').textContent?.length).toBeGreaterThan(0);
  expect(button.getAttribute('aria-describedby')).toBe(screen.getByRole('alert').id);
  fireEvent.click(button);
  expect(send).not.toHaveBeenCalled();
});

it('limits a bulk selection to 100 explicit recipients', async () => {
  const send = vi.fn().mockResolvedValue({ recipients: Array.from({ length: 100 }, (_, index) => queued(String(index))) });
  show(<ForwardMediaDialog {...props} conversations={Array.from({ length: 101 }, (_, index) => conv(String(index)))} onSend={send} />);
  press('Chọn 100 nơi đầu');
  expect(row('100')).toHaveProperty('disabled', true);
  expect(row('99')).toHaveProperty('disabled', false);
  expect(screen.getByRole('status').textContent).toContain('Đã đủ 100 nơi');
  press('Gửi tới 100 nơi');
  await waitFor(() => expect(send).toHaveBeenCalledOnce());
  expect(send.mock.calls[0]![0]).toHaveLength(100);
  expect(send.mock.calls[0]![0]).not.toContain('100');
});

it('đã đủ 100 nơi vẫn đổi được nick của một nơi đang chọn', () => {
  const group = { threadId: 'group-1' };
  const rows = [...Array.from({ length: 101 }, (_, index) => conv(String(index))), { ...conv('200', 'account-b', true), ...group }];
  rows[0] = { ...conv('0', 'account-a', true), ...group };
  show(<ForwardMediaDialog {...props} conversations={rows} onSend={vi.fn()} />);
  press('Chọn 100 nơi đầu');
  expect(row('100')).toHaveProperty('disabled', true);
  choose('200');
  expect(row('200').getAttribute('aria-checked')).toBe('true');
  expect(row('0').getAttribute('aria-checked')).toBe('false');
  expect(screen.getByRole('button', { name: 'Gửi tới 100 nơi' })).toBeTruthy();
});

it('danh bạ dài lật được sang trang sau, và mở được cuộc chat từ màn kết quả', async () => {
  const send = vi.fn().mockResolvedValue({ recipients: [queued('400')] });
  const openChat = vi.fn(), openChange = vi.fn();
  show(
    <ForwardMediaDialog
      {...props} onOpenChange={openChange} onOpenChat={openChat} onSend={send}
      conversations={Array.from({ length: 401 }, (_, index) => conv(String(index)))}
    />,
  );
  // 400 dòng: tìm theo chữ, tìm theo vai trò mất vài giây mỗi lần.
  expect(screen.queryByText('Người nhận 400')).toBeNull();
  fireEvent.click(screen.getByText('Trang sau'));
  fireEvent.click(screen.getByText('Người nhận 400'));
  press('Gửi tới 1 nơi');
  fireEvent.click(await screen.findByRole('button', { name: 'Mở chat với Người nhận 400' }));
  expect(send.mock.calls[0]![0]).toEqual(['400']);
  expect(openChat).toHaveBeenCalledExactlyOnceWith('400');
  expect(openChange).toHaveBeenCalledExactlyOnceWith(false);
});

const textProps = { ...props, messages: [], text: '  Phòng còn trống nha chị  ', from: 'Chị Hoa', onSend: vi.fn() };

it('chữ: gửi đúng một lần, đang gửi thì khoá nút, xong thì đóng hộp và bỏ lựa chọn', async () => {
  let finish!: (count: number) => void;
  const sendText = vi.fn(() => new Promise<number>(resolve => { finish = resolve; }));
  const openChange = vi.fn();
  const view = show(<ForwardMediaDialog {...textProps} onOpenChange={openChange} onSendText={sendText} />);
  expect(within(screen.getByRole('region', { name: 'Nội dung sẽ gửi' })).getByText('Phòng còn trống nha chị')).toBeTruthy();
  choose('A'); choose('B');
  const button = screen.getByRole('button', { name: 'Gửi tới 2 nơi' }) as HTMLButtonElement;
  fireEvent.click(button);
  fireEvent.click(button);
  expect(button.textContent).toBe('Đang xếp hàng');
  expect(button.disabled).toBe(true);
  expect(screen.queryByRole('checkbox')).toBeNull();

  // Đóng rồi mở lại giữa chừng vẫn thấy lượt đang gửi, không chọn và gửi chồng được.
  view.rerender(<ForwardMediaDialog {...textProps} onOpenChange={openChange} onSendText={sendText} open={false} />);
  view.rerender(<ForwardMediaDialog {...textProps} onOpenChange={openChange} onSendText={sendText} />);
  expect(screen.getByRole('button', { name: 'Đang xếp hàng' })).toHaveProperty('disabled', true);
  await act(async () => finish(2));
  expect(sendText).toHaveBeenCalledExactlyOnceWith(['A', 'B'], 'Phòng còn trống nha chị');
  expect(textProps.onSend).not.toHaveBeenCalled();
  expect(openChange).toHaveBeenCalledExactlyOnceWith(false);
  expect(row('A').getAttribute('aria-checked')).toBe('false');
});

it.each([['thiếu', 1], ['mất', null]] as const)('chữ: phản hồi %s thì nói rõ và không cho bấm gửi lại', async (scenario, count) => {
  const sendText = count === null ? vi.fn().mockRejectedValue(new Error('private transport detail')) : vi.fn().mockResolvedValue(count);
  const openChange = vi.fn();
  const view = show(<ForwardMediaDialog {...textProps} onOpenChange={openChange} onSendText={sendText} />);
  choose('A'); choose('B');
  press('Gửi tới 2 nơi');
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toContain(scenario === 'thiếu' ? 'Mới xếp được 1 trong 2 nơi' : 'Chưa rõ tin đã đi hay chưa');
  expect(alert.textContent).not.toContain('private transport detail');
  expect(screen.getByText('Chưa rõ, qua Zalo B')).toBeTruthy();
  expect(screen.queryByRole('button', { name: /Gửi tới|Kiểm tra lại|Chọn lại/ })).toBeNull();
  press('Đóng');
  view.rerender(<ForwardMediaDialog {...textProps} onOpenChange={openChange} onSendText={sendText} open={false} />);
  view.rerender(<ForwardMediaDialog {...textProps} onOpenChange={openChange} onSendText={sendText} />);
  expect(screen.getByText('Chưa rõ, qua Zalo B')).toBeTruthy();

  // Xem hết rồi mới chọn lại được, và phải chọn từ đầu.
  press('Tôi đã xem hết, đóng lại');
  expect(openChange).toHaveBeenCalledTimes(2);
  expect(row('A').getAttribute('aria-checked')).toBe('false');
  expect(screen.getByRole('button', { name: 'Chọn nơi nhận' })).toHaveProperty('disabled', true);
  expect(sendText).toHaveBeenCalledTimes(1);
});

it('chữ: máy chủ báo chưa nơi nào được xếp hàng thì chọn lại nơi nhận được ngay', async () => {
  const sendText = vi.fn().mockResolvedValue(0);
  show(<ForwardMediaDialog {...textProps} onSendText={sendText} />);
  choose('A');
  press('Gửi tới 1 nơi');
  expect((await screen.findByRole('alert')).textContent).toContain('Chưa nơi nào được xếp hàng gửi');
  press('Chọn lại nơi nhận');
  expect(row('A').getAttribute('aria-checked')).toBe('false');
  expect(sendText).toHaveBeenCalledTimes(1);
});

it('chữ: lượt trước xong muộn không đóng hộp đang mở cho tin khác', async () => {
  let finish!: (count: number) => void;
  const sendText = vi.fn(() => new Promise<number>(resolve => { finish = resolve; }));
  const openChange = vi.fn();
  const view = show(<ForwardMediaDialog {...textProps} onOpenChange={openChange} onSendText={sendText} />);
  choose('A');
  press('Gửi tới 1 nơi');
  view.rerender(<ForwardMediaDialog {...textProps} text="Tin khác" onOpenChange={openChange} onSendText={sendText} />);
  choose('B');
  await act(async () => finish(1));
  expect(openChange).not.toHaveBeenCalled();
  expect(row('B').getAttribute('aria-checked')).toBe('true');
  expect(sendText).toHaveBeenCalledTimes(1);
});

it('đóng rồi mở lại là chọn từ đầu: người chọn dở ở lần trước không đi kèm', async () => {
  const sendText = vi.fn().mockResolvedValue(1);
  const view = show(<ForwardMediaDialog {...textProps} onSendText={sendText} />);
  choose('A');
  view.rerender(<ForwardMediaDialog {...textProps} onSendText={sendText} open={false} />);
  view.rerender(<ForwardMediaDialog {...textProps} onSendText={sendText} />);
  expect(row('A').getAttribute('aria-checked')).toBe('false');
  choose('B');
  await act(async () => press('Gửi tới 1 nơi'));
  expect(sendText).toHaveBeenCalledExactlyOnceWith(['B'], 'Phòng còn trống nha chị');
});

it.each(['ảnh', 'chữ'])('%s: đang chọn mà nick mất kết nối thì nói ra và chặn gửi, chỉ bớt người khi người dùng tự bỏ', async kind => {
  const send = vi.fn().mockResolvedValue(kind === 'chữ' ? 1 : { recipients: [queued('A')] });
  const base = kind === 'chữ' ? { ...textProps, onSendText: send } : { ...props, onSend: send };
  const lostB = accounts.map(account => (account.id === 'account-b' ? { ...account, status: 'disconnected' as const } : account));
  const view = show(<ForwardMediaDialog {...base} />);
  choose('A'); choose('B');
  view.rerender(<ForwardMediaDialog {...base} accounts={lostB} />);
  expect(screen.getByText('Nick Zalo B đang mất kết nối nên 1 nơi của nick này chưa gửi được.')).toBeTruthy();
  expect(screen.queryByRole('checkbox', { name: /Người nhận B/ })).toBeNull();
  expect(screen.getByRole('alert').textContent).toContain('1 nơi đã chọn không còn nhắn được nữa: Người nhận B.');
  const both = () => screen.getByRole('button', { name: 'Gửi tới 2 nơi' });
  expect(both()).toHaveProperty('disabled', true);
  fireEvent.click(both());

  // Nick nối lại kịp thì gửi được như cũ.
  view.rerender(<ForwardMediaDialog {...base} />);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(both()).toHaveProperty('disabled', false);

  view.rerender(<ForwardMediaDialog {...base} accounts={lostB} conversations={[]} />);
  expect(screen.getByRole('alert').textContent).toContain('2 nơi đã chọn không còn nhắn được nữa: Người nhận A, Người nhận B.');
  view.rerender(<ForwardMediaDialog {...base} accounts={lostB} />);
  press('Bỏ 1 nơi này');
  expect(send).not.toHaveBeenCalled();
  await act(async () => press('Gửi tới 1 nơi'));
  expect(send).toHaveBeenCalledExactlyOnceWith(['A'], expect.any(String));
});

it.each([
  ['một nhóm', true, { threadId: 'group-1' }, { threadId: 'group-1' }],
  ['một người', false, { threadId: 'ma-1', phone: '0900000201' }, { threadId: 'ma-2', phone: '0900000201' }],
])('%s mà hai nick cùng nhắn thì chỉ nhận một lần, bấm dòng kia là đổi nick', async (_, isGroup, viaA, viaB) => {
  const send = vi.fn().mockResolvedValue({ recipients: [queued('B')] });
  const same = [{ ...conv('A', 'account-a', isGroup), ...viaA }, { ...conv('B', 'account-b', isGroup), ...viaB }];
  show(<ForwardMediaDialog {...props} conversations={same} onSend={send} />);
  const ticked = () => ['A', 'B'].map(name => row(name).getAttribute('aria-checked'));
  press('Chọn cả 1');
  expect(ticked()).toEqual(['true', 'false']);
  expect(screen.getByText('Đã chọn qua nick khác')).toBeTruthy();
  choose('B');
  expect(ticked()).toEqual(['false', 'true']);
  await act(async () => press('Gửi tới 1 nơi'));
  expect(send).toHaveBeenCalledExactlyOnceWith(['B'], expect.any(String));
});

it('chữ có @all đứng riêng: chọn nhóm rồi thì nói trước là cả nhóm đều được nhắc', () => {
  const view = show(<ForwardMediaDialog {...textProps} text="Mai cúp nước nha @all" onSendText={vi.fn()} />);
  const told = () => screen.queryByText(/^Tin có @all/) !== null;
  choose('A');
  expect(told()).toBe(false);
  choose('B');
  expect(told()).toBe(true);
  view.rerender(<ForwardMediaDialog {...textProps} text="Gửi về tam@all.vn nha" onSendText={vi.fn()} />);
  choose('B');
  expect(told()).toBe(false);
});
