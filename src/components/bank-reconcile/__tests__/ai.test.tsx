// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ai, type AIResult as Result, canRank } from '@/lib/bank-reconcile/ai';
import { bank, type Match, type Preview } from '@/lib/bank-reconcile/service';
import { cleanJpeg, moveBox } from '@/lib/bank-reconcile/crop';
import { ReconcileContext } from '@/lib/bank-reconcile/context';
import AIResult from '../AIResult';
import BillCrop from '../BillCrop';
import { TransferStatus } from '../TransferStatus';
import { CompanySwitches } from '../CompanySwitches';

vi.mock('@/integrations/supabase/client', () => ({ supabase: {} }));
vi.mock('@/lib/storage', () => ({ parseStorageRef: () => null }));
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
const masked = jpeg(raw.replace('\xff\xe2\0\x05ICC', ''));
const fillRect = vi.fn();
beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue({ ok: true, blob: async () => new Blob(['image'], { type: 'image/jpeg' }) }),
  );
  vi.stubGlobal(
    'URL',
    Object.assign(class extends URL {}, { createObjectURL: () => 'blob:local', revokeObjectURL: vi.fn() }),
  );
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    { drawImage: vi.fn(), fillRect } as unknown as CanvasRenderingContext2D,
  );
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(jpeg(raw));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
async function preview() {
  const img = await screen.findByAltText('Ảnh gốc trên máy');
  Object.defineProperties(img, { naturalWidth: { value: 3000 }, naturalHeight: { value: 1700 } });
  fireEvent.load(img);
  fireEvent.click(screen.getByText('+ Thêm ô che'));
  const box = screen.getAllByRole('button', { name: 'Ô che 1' })[0];
  fireEvent.keyDown(box, { key: 'ArrowRight', shiftKey: true });
  expect(box.style.width).toBe('61%');
  fireEvent.click(screen.getByText('Xem trước bản gửi'));
  expect(screen.getByAltText('Bản đã cắt và che sẽ gửi').getAttribute('src')).toBe(masked);
  const send = screen.getByText('Gửi cho AI đọc') as HTMLButtonElement;
  expect(send.disabled).toBe(true);
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(send);
}
it('cắt, che, bỏ metadata, cần duyệt trước khi gửi đúng bản xem trước', async () => {
  const send = vi.fn();
  render(<BillCrop source='blob:one' stored={false} send={send} close={vi.fn()} />);
  await preview();
  expect(fillRect).toHaveBeenCalledTimes(2);
  expect(fillRect.mock.calls[0][2]).toBe(1600);
  expect(send).toHaveBeenCalledExactlyOnceWith(masked);
  expect(cleanJpeg(jpeg(raw))).toBe(masked);
  expect(moveBox({ x: 0, y: 0, w: 60, h: 60 }, 127, -5, false)).toEqual({ x: 40, y: 0, w: 60, h: 60 });
});
it('không gửi ảnh gốc, đổi ảnh bỏ phản hồi cũ kể cả khi máy chủ không hủy', async () => {
  let done!: (result: Result) => void;
  const send = vi.spyOn(ai, 'send').mockImplementation(() =>
    new Promise((resolve) => {
      done = resolve;
    })
  );
  const app = render(<AIResult {...props} />);
  expect(send).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Cắt và che ảnh bill'));
  await preview();
  expect(send).toHaveBeenCalledOnce();
  expect(send.mock.calls[0][4]).toBe(masked);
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
  fireEvent.click(await screen.findByText('Cắt và che ảnh bill'));
  await preview();
  expect(await screen.findByText(/AI đang tạm nghỉ/)).toBeTruthy();
  expect(screen.getByText(/Đã thấy tiền vào/)).toBeTruthy();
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
  ['2026-12-25T02:33:01Z', 'bank', 1, 'Trùng giờ và số tiền với báo có lúc 09:33'],
  ['2026-12-25T02:37:58Z', 'bank', 1, 'Trùng giờ'],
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
  else expect(document.body.textContent).not.toMatch(/Trùng giờ|khác giờ/);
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
