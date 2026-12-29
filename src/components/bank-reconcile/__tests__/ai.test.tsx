// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ai, type AIResult as Result, canRank } from '@/lib/bank-reconcile/ai';
import { bank, type Match, type Preview } from '@/lib/bank-reconcile/service';
import { cleanJpeg, prepareBillImage } from '@/lib/bank-reconcile/crop';
import { ReconcileContext } from '@/lib/bank-reconcile/context';
import AIResult from '../AIResult';
import { TransferStatus } from '../TransferStatus';
import { CompanySwitches } from '../CompanySwitches';

vi.mock('@/integrations/supabase/client', () => ({ supabase: {} }));
const { parseRef, sign } = vi.hoisted(() => ({ parseRef: vi.fn(), sign: vi.fn() }));
vi.mock('@/lib/storage', () => ({ parseStorageRef: parseRef, createSignedUrlFromStored: sign }));
const scope = { org: 'o', actor: 'a', permissions: 1, afterSave: vi.fn() };
const target: Preview = {
  invoiceId: 'i',
  lineKey: '1',
  amount: '12345',
  day: '2026-12-25',
  method: 'TK',
  accountId: 'b',
  expectedPaid: '0',
};
const candidate = { basis: 'bank' as const, txId: 't', amount: '12345', version: 'a'.repeat(64), at: '2026-12-25T02:32:00Z' };
const match: Match = {
  state: 'suggested',
  coverage: null,
  reasons: [],
  missing: [],
  conflicts: [],
  link: null,
  candidates: [candidate],
};
const props = { scope, target, match, day: target.day, amount: target.amount, image: 'blob:one' };
const raw = '\xff\xd8\xff\xe2\0\x05ICC\xff\xda\0\x03x\xff\xd9';
const jpeg = (value: string) => 'data:image/jpeg;base64,' + btoa(value);
const cleaned = jpeg(raw.replace('\xff\xe2\0\x05ICC', ''));
const fillRect = vi.fn(), drawImage = vi.fn(), decode = vi.fn();
let dimensions: { width: number; height: number };
beforeEach(() => {
  parseRef.mockReset();
  sign.mockReset();
  decode.mockReset().mockResolvedValue(undefined);
  dimensions = { width: 3000, height: 1700 };
  vi.stubGlobal('Image', class {
    constructor() {
      const img = document.createElement('img');
      Object.defineProperties(img, {
        naturalWidth: { value: dimensions.width }, naturalHeight: { value: dimensions.height }, decode: { value: decode },
      });
      return img;
    }
  });
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue({ ok: true, blob: async () => new Blob(['image'], { type: 'image/jpeg' }) }),
  );
  vi.stubGlobal(
    'URL',
    Object.assign(class extends URL {}, { createObjectURL: () => 'blob:local', revokeObjectURL: vi.fn() }),
  );
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    { drawImage, fillRect } as unknown as CanvasRenderingContext2D,
  );
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(jpeg(raw));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
const action = 'Gửi cả ảnh bill cho AI';
const button = () => screen.getByRole('button', { name: action });

it('thông báo 9router trước một lần bấm, gửi trọn ảnh thu nhỏ đã bỏ metadata và không gửi lặp', async () => {
  const send = vi.spyOn(ai, 'send').mockResolvedValue({ state: 'done', facts: { status: 'success', payer: 'MẪU' } });
  render(<AIResult {...props} />);
  const submit = button();
  expect(document.getElementById(submit.getAttribute('aria-describedby')!)?.textContent)
    .toContain('9router sẽ nhận toàn bộ ảnh bill');
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
  fireEvent.click(submit);
  expect(submit.hasAttribute('disabled')).toBe(true);
  fireEvent.click(submit);
  await screen.findByText(/MẪU/);
  expect(fetch).toHaveBeenCalledExactlyOnceWith('blob:one', {
    signal: expect.any(AbortSignal), credentials: 'omit', redirect: 'error',
  });
  expect(fillRect).toHaveBeenCalledExactlyOnceWith(0, 0, 1600, 907);
  expect(drawImage).toHaveBeenCalledExactlyOnceWith(expect.any(HTMLImageElement), 0, 0, 1600, 907);
  expect(send).toHaveBeenCalledExactlyOnceWith(scope, target, match, expect.any(AbortSignal), cleaned, undefined);
  expect(cleanJpeg(jpeg(raw))).toBe(cleaned);
  expect(URL.revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:local');
});

it.each([[888, 3200, 444, 1600], [360, 700, 360, 700]])(
  'giữ đủ khung ảnh %i × %i, không phóng ảnh nhỏ', async (width, height, w, h) => {
    dimensions = { width, height };
    await expect(prepareBillImage('blob:one', false, new AbortController().signal)).resolves.toBe(cleaned);
    expect(drawImage).toHaveBeenCalledExactlyOnceWith(expect.any(HTMLImageElement), 0, 0, w, h);
  },
);

it('ảnh đã lưu chỉ ký sau khi bấm, dùng đúng số ảnh và mã chứng từ đã được cấp', async () => {
  const proofId = 'a'.repeat(64);
  const saved = { voucherId: 'v' };
  vi.spyOn(ai, 'proofs').mockResolvedValue([{ url: 'stored', number: 2, proofId, reused: false }]);
  const send = vi.spyOn(ai, 'send').mockResolvedValue({ state: 'quota' });
  parseRef.mockReturnValue({ bucket: 'payment-receipts', path: 'bill.jpg' });
  sign.mockResolvedValue('https://storage.invalid/image');
  render(<AIResult {...props} image={null} target={saved} attachments={['unavailable', 'stored']} />);
  const sendSecond = await screen.findByRole('button', { name: 'Gửi cả ảnh bill 2 cho AI' });
  expect(sign).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
  fireEvent.click(sendSecond);
  await screen.findByText(/Đã hết lượt AI/);
  expect(sign).toHaveBeenCalledExactlyOnceWith('stored');
  expect(send).toHaveBeenCalledExactlyOnceWith(scope, saved, match, expect.any(AbortSignal), cleaned, proofId);
});

it('không tải ảnh khi đổi quyền trong lúc chờ ký', async () => {
  let finish!: (url: string) => void;
  vi.spyOn(ai, 'proofs').mockResolvedValue([{ url: 'stored', number: 1, proofId: 'a'.repeat(64), reused: false }]);
  const send = vi.spyOn(ai, 'send');
  parseRef.mockReturnValue({ bucket: 'income-expense-attachments', path: 'receipt.webp' });
  sign.mockReturnValue(new Promise<string>(resolve => { finish = resolve; }));
  const data = { ...props, image: null, target: { voucherId: 'v' }, attachments: ['stored'] };
  const page = render(<AIResult {...data} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Gửi cả ảnh bill 1 cho AI' }));
  await waitFor(() => expect(sign).toHaveBeenCalledOnce());
  page.rerender(<AIResult {...data} scope={{ ...scope, permissions: 2 }} />);
  await act(async () => { finish('https://storage.invalid/image'); });
  expect(fetch).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

it.each([
  ['https://outside.invalid/bill.jpg', false, 'payment-receipts'],
  ['bill.pdf', true, 'payment-receipts'],
  ['folder/xac-nhan-noi-bo-a.jpg', true, 'income-expense-attachments'],
  ['bill.jpg', true, 'unknown'],
] as const)('từ chối nguồn không hợp lệ %s', async (url, stored, bucket) => {
  parseRef.mockReturnValue({ bucket, path: url });
  await expect(prepareBillImage(url, stored, new AbortController().signal)).rejects.toThrow();
  expect(sign).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

it('đổi ảnh trong khi giải mã thu hồi URL ngay và không gửi ảnh cũ khi giải mã xong', async () => {
  let finish!: () => void;
  decode.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
  const send = vi.spyOn(ai, 'send');
  const page = render(<AIResult {...props} />);
  fireEvent.click(button());
  await waitFor(() => expect(decode).toHaveBeenCalledOnce());
  page.rerender(<AIResult {...props} image='blob:two' />);
  expect(URL.revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:local');
  await act(async () => { finish(); });
  expect(URL.revokeObjectURL).toHaveBeenCalledOnce();
  expect(send).not.toHaveBeenCalled();
  expect(button().hasAttribute('disabled')).toBe(false);
});

it('ảnh lỗi chỉ thử lại sau khi bấm, lần sau thành công và không rò URL', async () => {
  const send = vi.spyOn(ai, 'send').mockResolvedValue({ state: 'unknown' });
  decode.mockRejectedValueOnce(new Error('decode failed'));
  render(<AIResult {...props} />);
  fireEvent.click(button());
  await screen.findByText(/Chưa gửi ảnh/);
  expect(send).not.toHaveBeenCalled();
  expect(URL.revokeObjectURL).toHaveBeenCalledOnce();
  fireEvent.click(button());
  await screen.findByText(/không tự gửi lại/);
  expect(send).toHaveBeenCalledOnce();
  expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2);
});

it('không gửi khi JPEG vẫn quá 2 MiB sau các mức nén', async () => {
  const send = vi.spyOn(ai, 'send');
  const oversize = raw.slice(0, -2) + 'x'.repeat(2 * 1024 * 1024) + raw.slice(-2);
  vi.stubGlobal('atob', () => oversize);
  render(<AIResult {...props} />);
  fireEvent.click(button());
  await screen.findByText(/2 MiB/);
  expect(HTMLCanvasElement.prototype.toDataURL).toHaveBeenCalledTimes(4);
  expect(URL.revokeObjectURL).toHaveBeenCalledOnce();
  expect(send).not.toHaveBeenCalled();
});

it('đổi ảnh hủy lần gửi và bỏ phản hồi cũ kể cả khi máy chủ không hủy', async () => {
  let done!: (result: Result) => void;
  const send = vi.spyOn(ai, 'send').mockImplementation(() =>
    new Promise((resolve) => {
      done = resolve;
    })
  );
  const app = render(<AIResult {...props} />);
  fireEvent.click(button());
  await waitFor(() => expect(send).toHaveBeenCalledOnce());
  expect(send.mock.calls[0][4]).toBe(cleaned);
  app.rerender(<AIResult {...props} image='blob:two' />);
  expect(send.mock.calls[0][3].aborted).toBe(true);
  await act(async () => done({ state: 'done', facts: { status: 'failed', payer: 'TÊN CŨ' } }));
  expect(document.body.textContent).not.toContain('TÊN CŨ');
});
it('chỉ hiển thị từ ảnh đúng quyền, báo lệch giờ, lệch tiền, thất bại và ảnh dùng lại', async () => {
  vi.spyOn(ai, 'proofs').mockResolvedValue([{
    url: 'stored',
    number: 2,
    proofId: 'a'.repeat(64),
    reused: true,
    facts: { status: 'failed', amount: '98765', at: '2026-12-25T03:30:00Z', payer: 'NGUYEN VAN A' },
  }]);
  render(<AIResult {...props} image={null} target={{ voucherId: 'v' }} attachments={['stored']} />);
  await screen.findByText('Theo ảnh bill:');
  for (
    const text of [
      '98.765 đ',
      '10:30',
      'NGUYEN VAN A',
      'khác giờ',
      'khác số tiền',
      'thất bại',
      'đã dùng ở phiếu khác',
    ]
  ) {
    expect(document.body.textContent).toContain(text);
  }
});
it.each([1, 2, 5, 6])('rank có đúng %i ứng viên, không đổi trạng thái SQL', async (n) => {
  const candidates = Array.from(
    { length: n },
    (_, i) => ({ ...candidate, version: String(i).repeat(64), txId: String(i) }),
  );
  const m: Match = { ...match, state: 'review', candidates };
  const send = vi.spyOn(ai, 'send').mockResolvedValue({
    state: 'done',
    versions: candidates.map((c) => c.version),
    rank: { reason: 'POSSIBLE_NAME_MATCH', candidate: 'c1' },
  });
  render(<AIResult {...props} match={m} />);
  if (n === 2 || n === 5) await screen.findByText(/AI thấy tên/);
  expect(send).toHaveBeenCalledTimes(n === 2 || n === 5 ? 1 : 0);
  expect(m.state).toBe('review');
  expect(canRank({ ...m, state: 'linked' })).toBe(false);
});
it('hai ứng viên khác phiên bản, không gắn nhầm lý do cho dòng mới', async () => {
  const m: Match = { ...match, state: 'review', candidates: [candidate, { ...candidate, txId: 't2' }] };
  vi.spyOn(ai, 'send').mockResolvedValue({
    state: 'done',
    versions: ['a', 'b'],
    rank: { candidate: 'c2', reason: 'POSSIBLE_NAME_MATCH' },
  });
  await act(async () => {
    render(<AIResult {...props} match={m} />);
  });
  expect(screen.queryByText(/AI thấy tên/)).toBeNull();
});
it('khi AI tạm nghỉ thì vẫn có thể nhập và thấy kết quả SQL', async () => {
  const client = new QueryClient();
  vi.spyOn(bank, 'flags').mockResolvedValue({ enabled: true, aiEnabled: true });
  vi.spyOn(bank, 'preview').mockResolvedValue({ version: 'v', match });
  vi.spyOn(ai, 'send').mockResolvedValue({ state: 'paused' });
  render(
    <QueryClientProvider client={client}>
      <ReconcileContext.Provider value={scope}>
        <TransferStatus {...target} org='o' paid={0} amount={12345} image='blob:one' />
      </ReconcileContext.Provider>
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole('button', { name: action }));
  expect(await screen.findByText(/AI đang tạm nghỉ/)).toBeTruthy();
  expect(screen.getByText(/Đã thấy tiền vào/)).toBeTruthy();
});
it.each([[true, true, true], [true, false, true], [true, true, false], [false, true, true]])(
  'tự ghép cần quyền chủ %s và hai cờ xác nhận %s, AI %s', async (canManage, confirmEnabled, aiEnabled) => {
    const client = new QueryClient();
    const settings = vi.spyOn(bank, 'settings').mockResolvedValue({
      enabled: true, canManage, confirmEnabled, aiEnabled, autoBill: false, rev: 2,
    });
    render(<QueryClientProvider client={client}><CompanySwitches scope={scope} /></QueryClientProvider>);
    const option = await screen.findByRole('switch', { name: 'Tự ghép theo giờ bill MB' }) as HTMLButtonElement;
    const enabled = canManage && confirmEnabled && aiEnabled;
    expect(option.disabled).toBe(!enabled);
    fireEvent.click(option);
    await waitFor(() => expect(settings).toHaveBeenCalledTimes(enabled ? 2 : 1));
    if (enabled) expect(settings).toHaveBeenLastCalledWith('o', expect.any(String), { rev: 2, autoBill: true });
  });

it.each([true, false])('chỉ chủ bật AI, canManage=%s', async (canManage) => {
  const client = new QueryClient();
  const settings = vi.spyOn(bank, 'settings').mockResolvedValue({
    enabled: true,
    confirmEnabled: true,
    aiEnabled: false,
    rev: 1,
    canManage,
  });
  render(
    <QueryClientProvider client={client}>
      <CompanySwitches scope={scope} />
    </QueryClientProvider>,
  );
  const button = await screen.findByRole('switch', { name: 'AI đối soát' }) as HTMLButtonElement;
  expect(button.disabled).toBe(!canManage);
  expect(screen.getByText(/9router/)).toBeTruthy();
  fireEvent.click(button);
  await waitFor(() => expect(settings).toHaveBeenCalledTimes(canManage ? 2 : 1));
});

it.each([
  ['2026-12-25T02:32:00Z', 'bank', 1, 'Trùng giờ và số tiền với báo có lúc 09:32'],
  ['2026-12-25T02:33:01Z', 'bank', 1, 'Gần giờ báo có lúc 09:33 nhưng lệch phút'],
  ['2026-12-25T02:37:58Z', 'bank', 1, 'Gần giờ báo có lúc 09:37 nhưng lệch phút'],
  ['2026-12-25T02:37:59Z', 'bank', 1, 'khác giờ'],
  ['2026-12-25T02:33:01Z', 'bank', 2, ''],
  ['2026-12-25T13:32:58Z', 'occurred', 1, ''],
] as const)('04. bill 09:32:58 và %s, nguồn %s, %i ứng viên', async (at, basis, count, text) => {
  vi.spyOn(ai, 'proofs').mockResolvedValue([{
    url: 'stored', proofId: 'a'.repeat(64), number: 1, reused: false,
    facts: { status: 'success', amount: target.amount, at: '2026-12-25T02:32:58Z' },
  }]);
  const candidates = Array.from({ length: count }, (_, i) => ({ ...candidate, txId: String(i), at, basis }));
  render(<AIResult {...props} image={null} match={{ ...match, candidates }} attachments={['stored']} />);
  await screen.findByText('Theo ảnh bill:');
  if (text) expect(document.body.textContent).toContain(text);
  else expect(document.body.textContent).not.toMatch(/Trùng giờ|Gần giờ|khác giờ/);
  if (text.startsWith('Gần giờ')) expect(document.body.textContent).not.toContain('Trùng giờ');
  expect(screen.queryByRole('button', { name: /Ghép/ })).toBeNull();
});
it.each([true, false])('04. hai khoản cùng tiền 09:12 và 09:32, có mã %s, gỡ ảnh mất căn cứ, không chọn thay', async (hasRef) => {
  const second = { ...candidate, at: '2026-12-25T02:12:00Z', txId: 'second' };
  vi.spyOn(ai, 'proofs').mockResolvedValue([{
    url: 'stored', proofId: 'a'.repeat(64), number: 1, reused: false, refMatch: hasRef ? candidate.txId : null,
    facts: { status: 'success', amount: target.amount, at: '2026-12-25T02:32:00Z' },
  }]);
  const data = { ...props, match: { ...match, candidates: [second, candidate] }, image: null };
  const app = render(<AIResult {...data} attachments={['stored']} />);
  await screen.findByText((hasRef ? 'Trùng mã giao dịch' : 'Trùng giờ và số tiền') + ' với báo có lúc 09:32. Hãy kiểm tra trước khi ghép.');
  expect(screen.queryByRole('button', { name: /Ghép/ })).toBeNull();
  app.rerender(<AIResult {...data} attachments={[]} />);
  expect(screen.queryByText(/Trùng mã|Trùng giờ/)).toBeNull();
});

it('30 dòng mơ hồ chỉ xếp hạng hai dòng đồng thời và hủy hàng đợi khi đóng', async () => {
  const m: Match = { ...match, state: 'review', candidates: [candidate, { ...candidate, txId: 't2' }] };
  const release: Array<() => void> = [];
  const send = vi.spyOn(ai, 'send').mockImplementation(() => new Promise(resolve => {
    release.push(() => resolve({ state: 'done' }));
  }));
  const view = render(<>{Array.from({ length: 30 }, (_, i) => <AIResult key={i} {...props} match={m} />)}</>);
  expect(send).toHaveBeenCalledTimes(2);
  await act(async () => { release.shift()!(); });
  expect(send).toHaveBeenCalledTimes(3);
  view.unmount();
  await act(async () => { release.forEach(done => done()); });
  expect(send).toHaveBeenCalledTimes(3);
});
