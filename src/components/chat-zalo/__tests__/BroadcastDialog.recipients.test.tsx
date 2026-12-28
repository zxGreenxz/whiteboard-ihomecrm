// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import BroadcastDialog from '../BroadcastDialog';
import SendResult from '../SendResult';
import type { ZaloAccount, ZaloConversation } from '../types';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
// Vẽ mấy trăm dòng rồi bấm nhiều lần trong một ca: máy đang chạy nhiều việc thì quá 5 giây mặc định.
vi.setConfig({ testTimeout: 20_000 });

const conv = (id: string, name: string, more: Partial<ZaloConversation> = {}) => ({
  id, accountId: 'account-a', name, sub: '', phone: '', initials: 'N', tone: 'emerald', profile: { kind: 'unknown' }, ...more,
} as ZaloConversation);
const nick = (id: string, name: string, status: ZaloAccount['status'] = 'connected'): ZaloAccount => ({ id, name, kind: 'personal', status });
const propsFor = (count: number, accountId = 'account-a') => ({
  open: true,
  onOpenChange: vi.fn(),
  onSend: vi.fn().mockResolvedValue(count),
  labels: [],
  accounts: [nick(accountId, 'Tài khoản mẫu')],
  conversations: Array.from({ length: count }, (_, n) => conv(String(n + 1), 'Nhóm ' + (n + 1), { accountId })),
});
const click = (text: string | RegExp, selector?: string) => fireEvent.click(screen.getByText(text, selector ? { selector } : undefined));
// Danh sách tới 400 dòng nên tìm theo chữ, tìm theo vai trò mất vài giây mỗi lần.
const sendButton = (count: number) => screen.getByText(`Gửi tới ${count} nơi`, { selector: 'button' });
const confirm = () => click(/^Tôi đã xem lại/);
const body = () => document.querySelector('textarea')!;
const write = (value = 'Nội dung mẫu') => fireEvent.change(body(), { target: { value } });
const usePhone = () => vi.stubGlobal('matchMedia', (query: string) => ({
  matches: query.includes('767'), media: query, addEventListener: vi.fn(), removeEventListener: vi.fn(),
}));

it.each([399, 400, 401, 405])('chọn đúng hàng đang hiện khi có %i kết quả', async count => {
  const props = propsFor(count);
  const length = Math.min(400, count);
  props.onSend.mockResolvedValue(length);
  render(<BroadcastDialog {...props} />);
  expect(screen.getAllByText(/^Nhóm \d+$/)).toHaveLength(length);
  click(count > 400 ? `Chọn ${length} đang hiện` : `Chọn cả ${length}`);
  write();
  expect(props.onSend).not.toHaveBeenCalled();
  expect(sendButton(length)).toHaveProperty('disabled', true);
  confirm();
  fireEvent.click(sendButton(length));
  expect(props.onSend).toHaveBeenCalledWith(props.conversations.slice(0, length).map(c => c.id), 'Nội dung mẫu');
  await waitFor(() => expect(props.onOpenChange).toHaveBeenCalledWith(false));
});

it('chọn toàn bộ, đổi lọc, xem trang sau và bỏ từng người trước khi gửi', async () => {
  const props = propsFor(405);
  props.onSend.mockResolvedValue(403);
  render(<BroadcastDialog {...props} />);
  click('Chọn cả 405');
  write();
  // Dò ô theo chữ gợi ý: dò theo nhãn phải xét từng dòng trong mấy trăm dòng, chậm hơn nhiều lần.
  fireEvent.change(screen.getByPlaceholderText('Tên, số phòng, toà'), { target: { value: 'Nhóm 403' } });
  expect(screen.getByText('404 nơi đã chọn ngoài danh sách này')).toBeTruthy();
  confirm();
  click(/^Đã chọn/);
  click('Trang sau');
  click('Nhóm 402');
  const search = screen.getByPlaceholderText('Tìm trong nơi đã chọn');
  fireEvent.change(search, { target: { value: 'Nhóm 399' } });
  expect(sendButton(404)).toHaveProperty('disabled', true);
  expect(screen.queryByText(/^Tôi đã xem lại/)).toBeNull();
  click('Nhóm 399');
  click('Xoá chữ tìm để xem lại đủ 403 nơi');
  expect(sendButton(403)).toHaveProperty('disabled', true);
  confirm();
  fireEvent.click(sendButton(403));
  expect(props.onSend).toHaveBeenCalledWith(props.conversations.map(c => c.id).filter(id => !['399', '402'].includes(id)), 'Nội dung mẫu');
  await waitFor(() => expect(props.onOpenChange).toHaveBeenCalledWith(false));
});

it('cuộc chat không còn nhắn được chặn gửi, đổi nick bỏ toàn bộ lựa chọn cũ', () => {
  const props = propsFor(6);
  const ui = render(<BroadcastDialog {...props} />);
  click('Chọn cả 6');
  write();
  confirm();
  expect(sendButton(6)).toHaveProperty('disabled', false);
  ui.rerender(<BroadcastDialog {...props} conversations={props.conversations.slice(0, 1)} />);
  expect(sendButton(6)).toHaveProperty('disabled', true);
  expect(screen.getByRole('alert').textContent).toContain('5 nơi đã chọn không còn nhắn được nữa: Nhóm 2, Nhóm 3, Nhóm 4 và 2 nơi khác.');
  click('Bỏ 5 nơi này');
  expect(sendButton(1)).toHaveProperty('disabled', true);
  confirm();
  expect(sendButton(1)).toHaveProperty('disabled', false);
  ui.rerender(<BroadcastDialog {...propsFor(2, 'account-b')} />);
  expect(screen.getByText('Chưa chọn ai')).toBeTruthy();
  expect(props.onSend).not.toHaveBeenCalled();
});

it('kết nối lại cùng mã với Zalo khác phải chọn lại người nhận', () => {
  const props = propsFor(2);
  const first = { ...props.accounts[0], zaloUid: 'user-1' } as ZaloAccount;
  const ui = render(<BroadcastDialog {...props} accounts={[first]} />);
  click('Chọn cả 2');
  write();
  confirm();
  ui.rerender(<BroadcastDialog {...props} accounts={[{ ...first, name: 'Đổi tên hiển thị' }]} />);
  expect(sendButton(2)).toHaveProperty('disabled', false);
  ui.rerender(<BroadcastDialog {...props} accounts={[{ ...first, zaloUid: 'user-2' }]} />);
  expect(screen.getByText('Chưa chọn ai')).toBeTruthy();
  expect(props.onSend).not.toHaveBeenCalled();
});

it.each(['thiếu', 'mất'])('phản hồi %s khóa đợt, không được tự gửi lại', async scenario => {
  const props = propsFor(2);
  if (scenario === 'thiếu') props.onSend.mockResolvedValue(1);
  else props.onSend.mockRejectedValue(new Error('Mất phản hồi'));
  const ui = render(<BroadcastDialog {...props} />);
  click('Chọn cả 2');
  write();
  confirm();
  fireEvent.click(sendButton(2));
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toContain(scenario === 'thiếu' ? 'Mới xếp được 1 trong 2 nơi' : 'Chưa rõ tin đã đi hay chưa');
  expect(alert.textContent).toContain('Đừng gửi lại cả danh sách');
  expect(alert.textContent).not.toContain('Mất phản hồi');
  ui.rerender(<BroadcastDialog {...props} accounts={props.accounts.map(a => ({ ...a, zaloUid: 'user-2' }))} />);
  expect(screen.getAllByText('Chưa rõ, qua Tài khoản mẫu')).toHaveLength(2);
  expect(screen.queryByText('Soạn lại từ đầu')).toBeNull();

  // Đóng bằng dấu X thì mở lại vẫn thấy kết quả, không soạn chồng đợt mới.
  fireEvent.click(screen.getByRole('button', { name: 'Đóng' }));
  expect(props.onOpenChange).toHaveBeenCalledExactlyOnceWith(false);
  ui.rerender(<BroadcastDialog {...props} open={false} />);
  expect(screen.queryByRole('dialog')).toBeNull();
  ui.rerender(<BroadcastDialog {...props} />);
  expect(screen.getAllByText('Chưa rõ, qua Tài khoản mẫu')).toHaveLength(2);
  expect(screen.queryByText(/^Gửi tới/)).toBeNull();

  // Nói là đã xem hết mới soạn được đợt mới, và từ trang trắng: không còn sẵn người nhận hay nội dung của đợt cũ.
  click('Tôi đã xem hết, đóng lại');
  expect(props.onOpenChange).toHaveBeenCalledTimes(2);
  ui.rerender(<BroadcastDialog {...props} open={false} />);
  ui.rerender(<BroadcastDialog {...props} />);
  expect(screen.getByText('Chưa chọn ai')).toBeTruthy();
  expect(body().value).toBe('');
  expect(props.onSend).toHaveBeenCalledTimes(1);
});

it('chỉ cho soạn đợt mới nếu máy chủ xác nhận 0 cuộc chat đã xếp hàng', async () => {
  const props = propsFor(2);
  props.onSend.mockResolvedValue(0);
  render(<BroadcastDialog {...props} />);
  click('Chọn cả 2');
  write();
  confirm();
  fireEvent.click(sendButton(2));
  expect((await screen.findByRole('alert')).textContent).toContain('Chưa nơi nào được xếp hàng gửi');
  expect(screen.getAllByText('Chưa gửi, qua Tài khoản mẫu')).toHaveLength(2);
  expect(screen.queryByText('Tôi đã xem hết, đóng lại')).toBeNull();
  click('Soạn lại từ đầu');
  expect(screen.getByText('Chưa chọn ai')).toBeTruthy();
  expect(body().value).toBe('');
  expect(props.onSend).toHaveBeenCalledTimes(1);
});

it('mở lại khi đợt trước đang chạy thì chưa cho soạn và gửi đợt mới', () => {
  const props = propsFor(2);
  const ui = render(<BroadcastDialog {...props} sending />);
  expect(screen.getByRole('status').textContent).toContain('Đang xếp hàng đợt gửi trước');
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(screen.queryByRole('button', { name: /Chọn cả|Gửi tới/ })).toBeNull();
  ui.rerender(<BroadcastDialog {...props} sending={false} />);
  expect(screen.getByText('Chưa chọn ai')).toBeTruthy();
  expect(props.onSend).not.toHaveBeenCalled();
});

it('đang xếp hàng thì che hẳn phần soạn, đóng rồi mở lại vẫn không gửi chồng, xong thì hộp trắng lại', async () => {
  const props = propsFor(2);
  let finish!: (queued: number) => void;
  props.onSend.mockImplementation(() => new Promise<number>(resolve => { finish = resolve; }));
  const ui = render(<BroadcastDialog {...props} />);
  const covered = () => {
    expect(screen.getByRole('status').textContent).toContain('Đang xếp hàng gửi tới 2 nơi.');
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByText(/^Gửi tới/)).toBeNull();
  };
  click('Chọn cả 2');
  write();
  confirm();
  const button = sendButton(2);
  fireEvent.click(button);
  fireEvent.click(button);
  covered();

  ui.rerender(<BroadcastDialog {...props} open={false} />);
  ui.rerender(<BroadcastDialog {...props} />);
  covered();
  await act(async () => finish(2));
  expect(props.onOpenChange).toHaveBeenCalledWith(false);
  expect(screen.getByText('Chưa chọn ai')).toBeTruthy();
  expect(props.onSend).toHaveBeenCalledTimes(1);
});

it('gửi xong mà hộp vẫn mở thì trắng lại, không để sẵn nút gửi lần nữa', async () => {
  const props = propsFor(2);
  render(<BroadcastDialog {...props} />);
  click('Chọn cả 2');
  write();
  confirm();
  fireEvent.click(sendButton(2));
  await waitFor(() => expect(screen.getByText('Chưa chọn ai')).toBeTruthy());
  expect(sendButton(0)).toHaveProperty('disabled', true);
  expect(props.onSend).toHaveBeenCalledTimes(1);
});

it('lọc theo toà, khách trọ, nhóm sale rồi chọn cả phần đang lọc', async () => {
  const props = {
    ...propsFor(0),
    onSend: vi.fn().mockResolvedValue(3),
    conversations: [
      conv('1', 'Đông - 103 - 32PVC', { workBuilding: '32PVC' }),
      conv('2', 'Hà', { phone: '0900000201', contractId: 'hd-2', stay: { contractId: 'hd-2', roomId: 'p-201', room: '201', building: '32PVC' } }),
      conv('3', 'Lan - 5 - 405PVB', { workBuilding: '405PVB' }), conv('4', 'Khách tới sau', { workBuilding: 'Toà Mẫu' }),
      conv('5', 'Nhóm chia phòng', { isGroup: true, isSalePartner: true }), conv('6', 'Môi giới lẻ', { isSalePartner: true }),
      // Tên tự đặt trên Zalo, chưa gắn hồ sơ và không có nhãn toà: không tính là người của toà nào.
      conv('7', 'Tú - 9 - 32PVC'),
      // Đã dời sang 32PVC mà nhãn Zalo còn ghi toà cũ: theo thẻ, tức là theo hợp đồng, chứ không theo nhãn.
      conv('8', 'Vy', { workBuilding: '405PVB', contractId: 'hd-8', stay: { contractId: 'hd-8', roomId: 'p-8', room: '8', building: '32PVC' } }),
    ],
  };
  render(<BroadcastDialog {...props} />);
  const names = () => within(screen.getByRole('group', { name: 'Nơi nhận' })).queryAllByRole('checkbox').map(row => row.textContent);
  click('Khách trọ', 'span.vien');
  expect(names()).toEqual(['Đông', 'Hà', 'Lan', 'Khách tới sau', 'Vy'].map(name => expect.stringContaining(name)));
  click('Nhóm sale', 'span.vien');
  expect(names()).toEqual([expect.stringContaining('Nhóm chia phòng')]);

  click('Theo toà');
  const menu = screen.getByRole('dialog', { name: 'Chọn toà' });
  expect(within(menu).getByText('Chỉ tính những người có thẻ ghi số phòng hoặc tên toà.')).toBeTruthy();
  expect(within(menu).getAllByRole('button').map(row => row.textContent)).toEqual(['Toà 32PVC3 nơi', 'Toà 405PVB1 nơi', 'Toà Mẫu1 nơi']);
  fireEvent.click(within(menu).getByText('Toà 32PVC'));
  expect(names()).toEqual(['Đông103 - 32PVC', 'Hà201 - 32PVC', 'Vy8 - 32PVC'].map(name => expect.stringContaining(name)));
  click('Chọn cả 3');
  expect(screen.getByText('Bỏ chọn cả 3')).toBeTruthy();
  click('Tất cả');
  expect(names()).toHaveLength(8);
  write();
  confirm();
  fireEvent.click(sendButton(3));
  await waitFor(() => expect(props.onSend).toHaveBeenCalledWith(['1', '2', '8'], 'Nội dung mẫu'));
});

it.each(['+84 900 000 201', '84900000201', '0900 000 201'])('tìm được nơi nhận khi gõ số «%s»', typed => {
  render(<BroadcastDialog {...propsFor(0)} conversations={[conv('1', 'Đông', { phone: '0900000103' }), conv('2', 'Hà', { phone: '0900000201' })]} />);
  fireEvent.change(screen.getByPlaceholderText('Tên, số phòng, toà'), { target: { value: typed } });
  expect(screen.queryByText('Đông')).toBeNull();
  expect(screen.getByText('Hà')).toBeTruthy();
});

it('tìm theo số phòng thì không lẫn người mà mã cuộc chat tình cờ có số đó', () => {
  render(<BroadcastDialog {...propsFor(0)} conversations={[conv('ma-302', 'Đông'), conv('ma-1', 'Hà - 302 - 32PVC', { workBuilding: '32PVC' })]} />);
  fireEvent.change(screen.getByPlaceholderText('Tên, số phòng, toà'), { target: { value: '302' } });
  expect(screen.queryByText('Đông')).toBeNull();
  expect(screen.getByText('Hà')).toBeTruthy();
});

it('số cạnh từng nhãn chỉ đếm cuộc chat đang chọn được; danh sách tải chưa đủ thì chưa ghi số', () => {
  const props = {
    ...propsFor(0), accounts: [nick('account-a', 'Nick A'), nick('account-b', 'Nick B', 'disconnected')],
    conversations: [conv('1', 'Đông', { labelIds: [1] }), conv('2', 'Hà', { labelIds: [1] }), conv('3', 'Lan', { accountId: 'account-b', labelIds: [4] })],
  };
  const label = (accountId: string, labelId: number, name: string, conversationCount?: number) => ({ accountId, labelId, name, conversationCount });
  const { unmount } = render(<BroadcastDialog {...props} labels={[label('account-a', 1, 'Khách quen', 2), label('account-b', 4, 'Khách cũ', 1)]} />);
  const rows = () => within(screen.getByRole('dialog', { name: 'Phân loại' })).getAllByRole('button').map(row => row.textContent);
  click('Phân loại');
  expect(rows()).toEqual(['Khách quen2', 'Khách cũ0']);
  unmount();
  render(<BroadcastDialog {...props} labels={[label('account-a', 1, 'Khách quen')]} />);
  click('Phân loại');
  expect(rows()).toEqual(['Khách quen']);
});

it('đã chọn nhóm thì chỉ cách nhắc cả nhóm, tin có sẵn @all thì nói trước là cả nhóm đều được nhắc', () => {
  const templates = [{ id: 't1', title: 'Cúp nước', body: 'Mai cúp nước nha @all' }];
  render(<BroadcastDialog {...propsFor(0)} templates={templates} conversations={[conv('1', 'Đông'), conv('2', 'Hội sale', { isGroup: true })]} />);
  const told = () => screen.queryAllByText(/@all/, { selector: 'p' }).map(line => line.textContent);
  click('Đông');
  click('Cúp nước');
  expect(told()).toEqual([]);
  click('Hội sale');
  expect(told()).toEqual(['Tin có @all nên mọi người trong nhóm bạn chọn đều được nhắc.']);
  write('Mai cúp nước nha');
  expect(told()).toEqual(['Gõ @all để nhắc cả nhóm.']);
});

it('xem lại nơi đã chọn, bỏ bớt một nơi hoặc đổi chữ thì phải xác nhận lại', () => {
  const props = { ...propsFor(3), templates: [{ id: 't1', title: 'Nhắc đóng cửa', body: 'Nhớ đóng cửa sau 22 giờ nhé.' }] };
  render(<BroadcastDialog {...props} />);
  click('Chọn cả 3');
  expect(screen.getByText('Tài khoản mẫu').parentElement?.textContent).toBe('Gửi bằng nick Tài khoản mẫu, 3 nơi');
  write();
  confirm();
  click('Xem');
  fireEvent.click(screen.getByLabelText('Bỏ Nhóm 2'));
  expect(sendButton(2)).toHaveProperty('disabled', true);
  confirm();
  expect(sendButton(2)).toHaveProperty('disabled', false);
  click('Nhắc đóng cửa');
  expect(body().value).toBe('Nội dung mẫu\nNhớ đóng cửa sau 22 giờ nhé.');
  expect(sendButton(2)).toHaveProperty('disabled', true);
  confirm();
  write('Câu khác');
  expect(sendButton(2)).toHaveProperty('disabled', true);
});

it('chưa chọn ai hoặc chưa viết gì thì ô xác nhận nói rõ còn thiếu gì', () => {
  const props = propsFor(1);
  render(<BroadcastDialog {...props} />);
  confirm();
  expect(screen.getAllByRole('alert').map(alert => alert.textContent)).toEqual(['Chọn ít nhất một nơi nhận.', 'Viết nội dung tin trước đã.']);
  expect(screen.getByRole('checkbox', { name: /Tôi đã xem lại/ }).getAttribute('aria-checked')).toBe('false');
  click('Chọn cả 1');
  expect(screen.queryByRole('alert')).toBeNull();
  confirm();
  expect(screen.getByRole('alert').textContent).toBe('Viết nội dung tin trước đã.');
  expect(body().getAttribute('aria-invalid')).toBe('true');
  expect(props.onSend).not.toHaveBeenCalled();
});

it('màn kết quả chỉ khoá trên máy tính: lớp nổi đang khoá thì nút quay lại của điện thoại không đóng được', () => {
  const close = vi.fn();
  const result = (
    <SendResult open batch={{ code: 'mã', body: 'Nội dung mẫu', recipients: [], queued: 1 }} onClose={close} onDone={vi.fn()} onRestart={vi.fn()} restart="Soạn lại từ đầu" />
  );
  const desktop = render(result);
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(close).not.toHaveBeenCalled();
  desktop.unmount();
  usePhone();
  render(result);
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(close).toHaveBeenCalledOnce();
});

it('mở thẳng cuộc chat từ màn kết quả', async () => {
  const props = { ...propsFor(2), onOpenChat: vi.fn() };
  props.onSend.mockResolvedValue(1);
  render(<BroadcastDialog {...props} />);
  click('Chọn cả 2');
  write();
  confirm();
  fireEvent.click(sendButton(2));
  fireEvent.click(await screen.findByRole('button', { name: 'Mở chat với Nhóm 2' }));
  expect(props.onOpenChat).toHaveBeenCalledExactlyOnceWith('2');
  expect(props.onOpenChange).toHaveBeenCalledWith(false);
});

it('điện thoại: hai màn nối nhau, lùi về bước 1 vẫn giữ người đã chọn và chữ đã viết', async () => {
  usePhone();
  const props = propsFor(3);
  props.onSend.mockResolvedValue(2);
  render(<BroadcastDialog {...props} />);
  expect(screen.getByText('Bước 1: chọn người nhận')).toBeTruthy();
  expect(screen.queryByLabelText('Nội dung tin')).toBeNull();
  const next = () => screen.getByText('Soạn tin', { selector: 'button' });
  expect(next()).toHaveProperty('disabled', true);
  click('Nhóm 1');
  click('Nhóm 3');

  // Thanh dưới cùng bấm được để xem lại những nơi đã chọn, bấm lần nữa thì về danh sách đủ.
  click('Đã chọn 2 nơi');
  expect(screen.queryByText('Nhóm 2')).toBeNull();
  click('Đã chọn 2 nơi');
  expect(screen.getByText('Nhóm 2')).toBeTruthy();

  fireEvent.click(next());
  expect(screen.getByText('Bước 2: soạn tin')).toBeTruthy();
  write('Chào cả nhà');
  confirm();
  expect(sendButton(2)).toHaveProperty('disabled', false);
  fireEvent.click(screen.getByLabelText('Về chọn người nhận'));
  await waitFor(() => expect(screen.queryByLabelText('Nội dung tin')).toBeNull());
  expect(screen.getByText('Đã chọn 2 nơi')).toBeTruthy();
  expect(props.onOpenChange).not.toHaveBeenCalled();
  fireEvent.click(next());
  expect(body().value).toBe('Chào cả nhà');
  expect(sendButton(2)).toHaveProperty('disabled', true);
  confirm();
  fireEvent.click(sendButton(2));
  await waitFor(() => expect(props.onSend).toHaveBeenCalledExactlyOnceWith(['1', '3'], 'Chào cả nhà'));
});

it('đang chọn dở mà vừa biết số, hai dòng hoá ra cùng một người thì chỉ còn một tin', async () => {
  const props = {
    ...propsFor(0), onSend: vi.fn().mockResolvedValue(2), accounts: [nick('account-a', 'Nick A'), nick('account-b', 'Nick B')],
    conversations: [conv('Hoa qua A', 'Hoa', { threadId: 'p1' }), conv('Hoa qua B', 'Hoa', { threadId: 'p2', accountId: 'account-b' }), conv('Tú qua A', 'Tú', { threadId: 'p3' })],
  };
  const ui = render(<BroadcastDialog {...props} />);
  click('Chọn cả 3');
  ui.rerender(<BroadcastDialog {...props} conversations={props.conversations.map(c => (c.name === 'Hoa' ? { ...c, phone: '0900000105' } : c))} />);
  expect(screen.getByText('Đã chọn qua nick khác')).toBeTruthy();
  write();
  confirm();
  fireEvent.click(sendButton(2));
  await waitFor(() => expect(props.onSend).toHaveBeenCalledWith(['Hoa qua A', 'Tú qua A'], 'Nội dung mẫu'));
});

it('một nhóm hay một người mà hai nick cùng thấy thì chỉ nhận một tin, bấm dòng kia là đổi nick', async () => {
  const props = {
    ...propsFor(0),
    onSend: vi.fn().mockResolvedValue(2),
    accounts: [nick('account-a', 'Nick A'), nick('account-b', 'Nick B')],
    conversations: [
      conv('nhóm qua A', 'Hội sale', { isGroup: true, threadId: 'g1' }), conv('nhóm qua B', 'Hội sale', { isGroup: true, threadId: 'g1', accountId: 'account-b' }),
      // Mỗi nick thấy Lan dưới một mã Zalo khác nhau, nhận ra nhờ số điện thoại.
      ...[['Lan qua A', 'account-a', 'p1'], ['Lan qua B', 'account-b', 'p2']].map(([id = '', accountId, threadId]) =>
        conv(id, 'Lan - 5 - 405PVB', { accountId, threadId, phone: '0900000105', workBuilding: '405PVB' })),
    ],
  };
  render(<BroadcastDialog {...props} />);
  const rows = () => within(screen.getByRole('group', { name: 'Nơi nhận' })).getAllByRole('checkbox');
  const ticked = () => rows().map(row => row.getAttribute('aria-checked') === 'true');
  click('Theo toà');
  expect(within(screen.getByRole('dialog', { name: 'Chọn toà' })).getByRole('button', { name: /405PVB/ }).textContent).toBe('Toà 405PVB1 nơi');
  fireEvent.keyDown(document, { key: 'Escape' });

  click('Chọn cả 2');
  expect(ticked()).toEqual([true, false, true, false]);
  expect(screen.getAllByText('Đã chọn qua nick khác')).toHaveLength(2);
  expect(screen.getByText('Bỏ chọn cả 2')).toBeTruthy();
  fireEvent.click(rows()[1] as HTMLElement);
  expect(ticked()).toEqual([false, true, true, false]);
  write();
  confirm();
  fireEvent.click(sendButton(2));
  await waitFor(() => expect(props.onSend).toHaveBeenCalledWith(['nhóm qua B', 'Lan qua A'], 'Nội dung mẫu'));
});

it('nick mất kết nối: không liệt kê nơi của nick đó và nói còn thiếu mấy nơi; đang chọn mà mất thì chặn gửi', () => {
  const props = { ...propsFor(1), accounts: [nick('account-a', 'Nick A'), nick('account-b', 'Joey', 'disconnected')] };
  props.conversations.push(conv('2', 'Lan - 5 - 405PVB', { workBuilding: '405PVB' }), conv('3', 'Nhóm 3', { accountId: 'account-b' }));
  const ui = render(<BroadcastDialog {...props} />);
  expect(screen.getByText('Nick Joey đang mất kết nối nên 1 nơi của nick này chưa gửi được.')).toBeTruthy();
  expect(screen.queryByText('Nhóm 3')).toBeNull();
  click('Chọn cả 2');
  write();
  confirm();
  expect(sendButton(2)).toHaveProperty('disabled', false);
  ui.rerender(<BroadcastDialog {...props} accounts={[nick('account-a', 'Nick A', 'error'), nick('account-b', 'Joey', 'disconnected')]} />);
  expect(screen.getByRole('alert').textContent).toContain('2 nơi đã chọn không còn nhắn được nữa: Nhóm 1, Lan (5 - 405PVB).');
  expect(sendButton(2)).toHaveProperty('disabled', true);

  // Chưa có danh sách nick thì chưa biết nick nào mất, cứ hiện đủ.
  ui.rerender(<BroadcastDialog {...props} accounts={[]} />);
  expect(screen.getByText('Nhóm 3')).toBeTruthy();
  expect(screen.queryByText(/đang mất kết nối/)).toBeNull();
});

it('mẫu tin: ô trống hoặc đang là đúng một mẫu thì thay, đã viết khác thì nối xuống dưới; quá năm mẫu thì bấm xem thêm', () => {
  const templates = Array.from({ length: 7 }, (_, n) => ({ id: `t${n + 1}`, title: `Mẫu ${n + 1}`, body: `Nội dung ${n + 1}` }));
  render(<BroadcastDialog {...propsFor(1)} templates={templates} />);
  expect(screen.queryByText('Mẫu 6')).toBeNull();
  click('Xem thêm 2 mẫu');
  expect(screen.queryByText('Xem thêm 2 mẫu')).toBeNull();
  click('Mẫu 7');
  expect(body().value).toBe('Nội dung 7');
  click('Mẫu 1');
  expect(body().value).toBe('Nội dung 1');
  write('Chào cả nhà\n');
  click('Mẫu 2');
  expect(body().value).toBe('Chào cả nhà\nNội dung 2');
});

it('kết quả của đợt gửi rất nhiều nơi thì lật trang, không vẽ hết một lượt', () => {
  const recipients = Array.from({ length: 405 }, (_, n) => ({ id: String(n + 1), name: `Nhóm ${n + 1}`, tag: null, initials: 'N', tone: 'emerald' as const }));
  render(<SendResult open batch={{ code: 'mã', body: 'Nội dung mẫu', recipients, queued: null }} onClose={vi.fn()} onDone={vi.fn()} onRestart={vi.fn()} restart="Soạn lại từ đầu" />);
  const names = () => screen.getAllByText(/^Nhóm \d+$/).map(name => name.textContent);
  expect(names()).toHaveLength(400);
  click('Trang sau');
  expect(names()).toEqual(['Nhóm 401', 'Nhóm 402', 'Nhóm 403', 'Nhóm 404', 'Nhóm 405']);
});
