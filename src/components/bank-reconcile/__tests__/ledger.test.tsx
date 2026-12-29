// @vitest-environment jsdom
import { focusManager, onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import type { IncomeExpenseWithRelations } from '@/hooks/income-expenses/types';
import { ReconcileContext } from '@/lib/bank-reconcile/context';
import { bank, BankError, readBank, type DetailLine, type Match } from '@/lib/bank-reconcile/service';
import { z } from 'zod';
import { ledger, type VoucherRow } from '@/lib/bank-reconcile/ledger';
import { messages } from '@/lib/bank-reconcile/messages';
import { useLedgerAccess, useLedgerControls, useVoucherLabels } from '@/lib/bank-reconcile/useLedger';
import { useLedgerRoute } from '@/lib/bank-reconcile/useLedgerRoute';
import { BankBadge, LedgerDetail, LedgerSetup } from '../LedgerSlot';
import Reconciliation from '../Reconciliation';
import Comparison from '../Comparison';
import { registerBills } from '@/lib/bank-reconcile/billProgress';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc } }));
vi.mock('@/components/ui/storage-image', () => ({ StorageImage: () => null }));
vi.mock('@/hooks/useAccounts', () => ({ useAccounts: () => ({ data: [{ id: 'a', name: 'Sổ mẫu', organization_id: 'o' }] }) }));
vi.mock('@/hooks/useBuildings', () => ({ useBuildings: () => ({ data: [{ id: 'b', name: 'Nhà mẫu', organization_id: 'o' }] }) }));
const scope = { org: 'o', actor: 'actor', permissions: 1, afterSave: vi.fn(), owner: false, confirm: true, aiEnabled: false, autoBill: false };
const v = { id: 'v', organization_id: 'o', type: 'INCOME', invoice_id: 'inv', account_id: 'a', building_id: 'b',
  voucher_date: '2026-12-24', total_amount: 100, approval_status: 'APPROVED', posting_status: 'POSTED' } as IncomeExpenseWithRelations;
const props = { voucher: v, attachments: [], viewImage: vi.fn(), open: vi.fn() };
const row: VoucherRow = { voucherId: 'v', code: 'PT-MAU', day: v.voucher_date, hasImage: false,
  method: 'TK', amount: '100', state: 'suggested', mapped: true, buildingId: 'b', accountId: 'a' };
const page = { rows: [row], total: 1, next: null, byState: { suggested: 1 }, coverage: { covered: true } };
const candidate = { version: 'a'.repeat(64), txId: 't', selectable: true, at: '2026-12-24T02:20:00Z', delta: '0', amount: '100' };
function detail(state: Match['state'] = 'suggested', extra: Partial<DetailLine> = {}) {
  const match: Match = { state, method: 'TK', candidates: [candidate], reasons: [], missing: [], conflicts: [],
    coverage: null, link: null };
  return { lines: [{ voucherId: 'v', canConfirm: true, canForget: false, canUnlink: false, proofIds: [], match, ...extra }] };
}
function mount(node: ReactElement, confirm = true, view = true, url = '/income-expense') {
  const client = new QueryClient();
  const value = { ...scope, rights: { bank_reconcile: { view, confirm } } };
  const tree = (child: ReactElement) => <QueryClientProvider client={client}>
    <MemoryRouter initialEntries={[url]}><ReconcileContext.Provider value={value}>{child}</ReconcileContext.Provider></MemoryRouter>
  </QueryClientProvider>;
  const app = render(tree(node));
  return (child: ReactElement) => app.rerender(tree(child));
}
function List({ id = 'v' }: { id?: string }) {
  const access = useLedgerAccess();
  const labels = useVoucherLabels(access, [{ ...v, id }]);
  return <button>{id}<BankBadge state={labels.get(id)} /></button>;
}
beforeEach(() => {
  vi.spyOn(bank, 'flags').mockResolvedValue({ enabled: true });
  vi.spyOn(ledger, 'vouchers').mockResolvedValue(page);
  vi.spyOn(bank, 'detail').mockResolvedValue(detail());
  vi.spyOn(bank, 'confirm').mockResolvedValue({ state: 'linked', linkId: 'l', rev: 1, replayed: false });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.clearAllMocks(); });

it('chủ công ty nhìn thấy giờ đọc từ ảnh khi chưa ghép, không biến thành giờ xác nhận', async () => {
  vi.mocked(bank.flags).mockResolvedValue({ enabled: true, confirmEnabled: true, canManage: true, autoBill: true, aiEnabled: true });
  const wake = vi.fn();
  const runner = registerBills(scope, wake);
  try {
    mount(<Comparison {...props} attachments={['test.png']} />);
    await waitFor(() => expect(wake).toHaveBeenCalledWith(['v']));
    act(() => runner.emit('v', 'unclear', { day: '2025-03-18', time: '15:08:29' }));
    expect(screen.getByText(/Giờ đọc từ ảnh/).textContent).toContain('15:08:29 ngày 18/03/2025');
    expect(screen.queryByText('Tự ghép theo giờ trên bill')).toBeNull();
    expect(bank.confirm).not.toHaveBeenCalled();
  } finally { runner.stop(); }
});

it.each([false, true])('thiếu V hoặc tắt thì không đọc danh sách và chi tiết (%s)', async view => {
  vi.mocked(bank.flags).mockResolvedValue({ enabled: false });
  mount(<><List /><Comparison {...props} /></>, true, view);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  expect(bank.flags).toHaveBeenCalledTimes(view ? 1 : 0);
  expect(ledger.vouchers).not.toHaveBeenCalled();
  expect(bank.detail).not.toHaveBeenCalled();
});
function LedgerPage() {
  const { access, ownerScope } = useLedgerControls();
  useVoucherLabels(access, [v]);
  return <>
    <LedgerSetup owner={ownerScope} enabled={!!access} />
    {access && <div role="tab">Đối soát</div>}
  </>;
}

it('chủ có thể bật lại từ Thu chi, khi tắt không đọc phiếu và chỉ đọc cờ một lần', async () => {
  const off = { canManage: true, enabled: false, aiEnabled: false, confirmEnabled: false, rev: 1 };
  vi.mocked(bank.flags).mockResolvedValue(off);
  vi.spyOn(bank, 'settings').mockResolvedValueOnce(off).mockResolvedValue({ ...off, enabled: true, rev: 2 });
  mount(<LedgerPage />);
  const setup = await screen.findByRole('button', { name: 'Cài đặt đối soát' });
  expect(bank.flags).toHaveBeenCalledOnce();
  expect(screen.queryByRole('tab')).toBeNull();
  expect(bank.settings).not.toHaveBeenCalled();
  expect(ledger.vouchers).not.toHaveBeenCalled();
  fireEvent.click(setup);
  const toggle = await screen.findByRole('switch', { name: 'Dò tiền vào' });
  expect(ledger.vouchers).not.toHaveBeenCalled();
  fireEvent.click(toggle);
  await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'));
  expect(bank.settings).toHaveBeenLastCalledWith(scope.org, expect.any(String), { rev: 1, enabled: true });
  expect(screen.getByRole('switch', { name: 'Cho xác nhận ghép' }).hasAttribute('disabled')).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Đóng' }));
  await screen.findByRole('tab', { name: 'Đối soát' });
  expect(screen.queryByText('Cài đặt đối soát')).toBeNull();
});

it.each([false, true])('không mở cài đặt nếu chưa được máy chủ xác nhận quyền chủ (quyền xem %s)', async view => {
  vi.mocked(bank.flags).mockResolvedValue({ enabled: false, canManage: !view });
  vi.spyOn(bank, 'settings');
  mount(<LedgerPage />, true, view);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  expect(bank.flags).toHaveBeenCalledTimes(view ? 1 : 0);
  expect(screen.queryByRole('button', { name: 'Cài đặt đối soát' })).toBeNull();
  expect(bank.settings).not.toHaveBeenCalled();
  expect(ledger.vouchers).not.toHaveBeenCalled();
});

it('lỗi nhãn vẫn đọc được phiếu', async () => {
  vi.mocked(ledger.vouchers).mockRejectedValue(new Error());
  mount(<List />);
  await waitFor(() => expect(ledger.vouchers).toHaveBeenCalledOnce());
  expect(screen.getByRole('button').textContent).toBe('v');
});
it('đổi trang hủy nhãn cũ và bỏ phản hồi đến trễ', async () => {
  let finish!: (p: typeof page) => void;
  vi.mocked(ledger.vouchers).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce({ ...page, rows: [{ ...row, voucherId: 'w', state: 'linked' }] });
  const change = mount(<List />);
  await waitFor(() => expect(ledger.vouchers).toHaveBeenCalledOnce());
  const signal = vi.mocked(ledger.vouchers).mock.calls[0][3];
  change(<List id="w" />);
  expect(signal.aborted, 'old labels').toBe(true);
  await screen.findByText('Đã ghép');
  await act(async () => finish(page));
  expect(screen.queryByText('Gợi ý khớp')).toBeNull();
  expect(screen.getByRole('button').textContent).toBe('wĐã ghép');
});
it.each([{ method: 'TM' }, { mapped: false }])('không gắn nhãn tiền mặt và sổ chưa gắn', async override => {
  vi.mocked(ledger.vouchers).mockResolvedValue({ ...page, rows: [{ ...row, ...override }] });
  mount(<List />);
  await waitFor(() => expect(ledger.vouchers).toHaveBeenCalledOnce());
  expect(screen.queryByText('Gợi ý khớp')).toBeNull();
});
it('thiếu G không có nút ghép kể cả khi RPC trả canConfirm', async () => {
  mount(<Comparison {...props} />, false);
  await screen.findByText('Gợi ý khớp');
  expect(screen.queryByText('Ghép với khoản này'), 'missing G').toBeNull();
});
it('tắt xác nhận ẩn nút ghép', async () => {
  vi.mocked(bank.detail).mockResolvedValue(detail('suggested', { canConfirm: false }));
  mount(<Comparison {...props} />);
  await screen.findByText('Gợi ý khớp');
  expect(screen.queryByText('Ghép với khoản này')).toBeNull();
});
it('PT409 đọc lại, không tự gửi lần hai', async () => {
  vi.mocked(bank.confirm).mockRejectedValue(new BankError('PT409'));
  vi.mocked(bank.detail).mockResolvedValueOnce(detail()).mockRejectedValue(new BankError('42501'));
  mount(<Comparison {...props} />);
  fireEvent.click(await screen.findByText('Ghép với khoản này'));
  fireEvent.click(screen.getByText('Xác nhận'));
  await screen.findByText(messages.PT409);
  await screen.findByText(/Phiếu không còn hiệu lực/);
  expect(bank.detail).toHaveBeenCalledTimes(2);
  expect(bank.confirm).toHaveBeenCalledOnce();
});
it('bấm đôi, mất mạng, thử lại giữ nguyên q, lý do và phiên bản cửa sổ đã xem', async () => {
  vi.mocked(bank.detail).mockResolvedValue(detail('review'));
  vi.mocked(bank.confirm).mockRejectedValueOnce(new TypeError());
  mount(<Comparison {...props} />);
  fireEvent.change(await screen.findByLabelText('Khoảng ngày'), { target: { value: '3' } });
  fireEvent.change(await screen.findByLabelText('Lệch tối đa'), { target: { value: '5000' } });
  fireEvent.click(await screen.findByText('Ghép với khoản này'));
  const submit = screen.getByText('Xác nhận') as HTMLButtonElement;
  expect(submit.disabled).toBe(true);
  fireEvent.change(screen.getByLabelText('Lý do'), { target: { value: 'receipt_checked' } });
  act(() => { submit.click(); submit.click(); });
  expect(bank.confirm).toHaveBeenCalledOnce();
  fireEvent.click(await screen.findByText('Thử lại'));
  await waitFor(() => expect(bank.confirm).toHaveBeenCalledTimes(2));
  const [a, b] = vi.mocked(bank.confirm).mock.calls;
  expect(a[2]).toEqual({ days: 3, delta: 5000, reason: 'receipt_checked', version: candidate.version, voucherId: 'v', txId: 't' });
  expect(a).toEqual(b);
});
it('phiếu hủy khi đang mở đóng hộp ghép', async () => {
  const change = mount(<LedgerDetail {...props} />);
  fireEvent.click(await screen.findByText('Ghép với khoản này'));
  change(<LedgerDetail {...props} voucher={{ ...v, approval_status: 'CANCELLED' }} />);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(bank.confirm).not.toHaveBeenCalled();
});
function RouteProbe() {
  const { section, setSection } = useLedgerRoute();
  const { search, hash } = useLocation();
  return <>
    <span data-testid="url">{search}{hash}</span>
    <button onClick={() => setSection(section ? null : 'phieu-thu')}>{section ? 'Phiếu lẻ' : 'Đối soát'}</button>
  </>;
}

it('mở thẳng tiền vào, không dò phiếu trước khi chọn sổ và không ghi dữ liệu giao dịch lên URL', async () => {
  const hint = { buildingId: 'b', contractId: 'c', canOpen: true, count: 0, customerName: null, reason: 'crm:due_only' };
  const incoming = vi.spyOn(ledger, 'incoming').mockResolvedValue({ ...page, rows: [{
    txId: 'tin-mau', amount: '100', at: candidate.at, payerName: 'Người chuyển mẫu',
    match: detail('no_voucher').lines[0].match,
    roomHints: ['501', '502'].map(id => ({ ...hint, invoiceId: id, roomId: id, roomName: id })),
  }] });
  mount(<><RouteProbe /><Reconciliation access={scope} open={props.open} /></>, true, true,
    '/income-expense?doi-soat=tien-vao');
  expect(screen.getByRole('button', { name: 'Tiền vào chưa có phiếu', pressed: true })).toBeTruthy();
  expect(screen.getByText(/đừng thu lại/)).toBeTruthy();
  expect(ledger.vouchers).not.toHaveBeenCalled();
  expect(incoming).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('Sổ nhận'), { target: { value: 'a' } });
  fireEvent.click(screen.getByText('Áp dụng'));
  await screen.findByText(/Có nhiều gợi ý cho cùng một khoản tiền/);
  expect(screen.getAllByText(messages['crm:due_only'])).toHaveLength(2);
  expect(screen.getByTestId('url').textContent).toBe('?doi-soat=tien-vao');
  expect(ledger.vouchers).not.toHaveBeenCalled();
  expect(bank.confirm).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Phiếu thu chuyển khoản' }));
  await screen.findByText(/PT-MAU/);
  expect(screen.getByTestId('url').textContent).toBe('?doi-soat=phieu-thu');
  expect(vi.mocked(ledger.vouchers).mock.calls[0][1]).toMatchObject({ accountId: 'a' });
});

it('mở phiếu thu, đổi nhánh rồi rời đối soát, chỉ thay tham số doi-soat', async () => {
  const filters = '?approval_status=UNAPPROVED&layer=PENDING';
  mount(<><RouteProbe /><Reconciliation access={scope} open={props.open} /></>, true, true,
    '/income-expense' + filters + '&doi-soat=phieu-thu#phieu');
  await screen.findByText(/PT-MAU/);
  expect(screen.getByRole('button', { name: 'Phiếu thu chuyển khoản', pressed: true })).toBeTruthy();
  fireEvent.click(screen.getByText('Tiền vào chưa có phiếu'));
  expect(screen.getByTestId('url').textContent).toBe(filters + '&doi-soat=tien-vao#phieu');
  fireEvent.click(screen.getByText('Phiếu lẻ'));
  expect(screen.getByTestId('url').textContent).toBe(filters + '#phieu');
});

it('không nhận tên nhánh lạ, mở tab mặc định vào phiếu thu', () => {
  mount(<RouteProbe />, true, true, '/income-expense?doi-soat=khac');
  fireEvent.click(screen.getByText('Đối soát'));
  expect(screen.getByTestId('url').textContent).toBe('?doi-soat=phieu-thu');
});

it.each(['bộ lọc', 'người', 'quyền', 'công ty'])('giữ dòng khi tải nền nhưng không giữ khi đổi %s', async change => {
  vi.mocked(ledger.vouchers).mockResolvedValueOnce(page).mockImplementation(() => new Promise(() => {}));
  const replace = mount(<Reconciliation access={scope} open={props.open} />);
  await screen.findByText(/PT-MAU/);
  fireEvent.click(screen.getByText('Tải lại'));
  await waitFor(() => expect(ledger.vouchers).toHaveBeenCalledTimes(2));
  expect(screen.getByText(/PT-MAU/)).toBeTruthy();
  if (change === 'bộ lọc') {
    fireEvent.change(screen.getByLabelText('Sổ nhận'), { target: { value: 'a' } });
    fireEvent.click(screen.getByText('Áp dụng'));
  } else {
    const access = { ...scope, ...(change === 'người' ? { actor: 'other' } :
      change === 'quyền' ? { permissions: 2 } : { org: 'second' }) };
    replace(<Reconciliation access={access} open={props.open} />);
  }
  expect(screen.queryByText(/PT-MAU/)).toBeNull();
  expect(screen.getByText(/Đang đọc đối soát/)).toBeTruthy();
});

it.each([false, true])('đọc bù khi đang xem, dừng khi ẩn hoặc mất quyền (chủ %s)', async owner => {
  vi.useFakeTimers();
  const move = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  try {
    focusManager.setFocused(true);
    mount(<Reconciliation access={{ ...scope, owner }} open={props.open} />);
    await move(28_000);
    expect(ledger.vouchers).toHaveBeenCalledOnce();
    focusManager.setFocused(false);
    await move(35_000);
    expect(ledger.vouchers).toHaveBeenCalledOnce();
    focusManager.setFocused(true);
    vi.mocked(ledger.vouchers).mockRejectedValueOnce(new BankError('42501'));
    await move(31_000);
    expect(ledger.vouchers).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(/PT-MAU/)).toBeNull();
    await move(60_000);
    expect(ledger.vouchers).toHaveBeenCalledTimes(2);
    expect(bank.confirm).not.toHaveBeenCalled();
  } finally {
    cleanup();
    focusManager.setFocused(undefined);
    vi.useRealTimers();
  }
});

it.each([401, 403])('mã HTTP %i không kèm mã SQL vẫn phải ẩn dữ liệu', async status => {
  rpc.mockReturnValueOnce({ abortSignal: async () => ({ data: null, error: {}, status }) });
  await expect(readBank('incoming', {}, z.unknown())).rejects.toMatchObject({ code: '42501' });
});

it.each(['network', 'timeout'])('đọc nền gặp %s giữ đúng dòng, chặn thao tác và tự phục hồi sau 30 giây', async code => {
  vi.useFakeTimers();
  const move = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  try {
    vi.mocked(ledger.vouchers).mockResolvedValueOnce(page).mockRejectedValueOnce(new BankError(code))
      .mockResolvedValueOnce({ ...page, rows: [{ ...row, code: 'PT-MOI' }] });
    mount(<Reconciliation access={scope} open={props.open} />);
    await move(31_000);
    expect(ledger.vouchers).toHaveBeenCalledTimes(2);
    expect(screen.getByText(/Đang hiển thị dữ liệu cũ/)).toBeTruthy();
    expect(screen.getByText(/PT-MAU/).closest('button')?.matches(':disabled')).toBe(true);
    await move(27_000);
    expect(ledger.vouchers).toHaveBeenCalledTimes(2);
    await move(4_000);
    expect(ledger.vouchers).toHaveBeenCalledTimes(3);
    expect(screen.getByText(/PT-MOI/)).toBeTruthy();
    expect(screen.queryByText(/PT-MAU|Đang hiển thị dữ liệu cũ/)).toBeNull();
    expect(bank.confirm).not.toHaveBeenCalled();
  } finally {
    cleanup();
    vi.useRealTimers();
  }
});

it.each(['tab', 'mạng'])('tải tay đã thành công, %s gián đoạn không để nhịp cũ khóa trang', async kind => {
  vi.useFakeTimers();
  const move = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const available = (value: boolean) => act(() => {
    if (kind === 'tab') focusManager.setFocused(value);
    else onlineManager.setOnline(value);
  });
  try {
    vi.mocked(ledger.vouchers).mockResolvedValueOnce(page).mockRejectedValueOnce(new BankError('network'))
      .mockResolvedValue({ ...page, rows: [{ ...row, code: 'PT-MOI' }] });
    mount(<Reconciliation access={scope} open={props.open} />);
    await move(31_000);
    expect(screen.getByText(/Đang hiển thị dữ liệu cũ/)).toBeTruthy();
    await move(3_000);
    fireEvent.click(screen.getByText('Tải lại'));
    await move(200);
    expect(screen.getByText(/PT-MOI/)).toBeTruthy();
    available(false);
    await move(27_000);
    available(true);
    await move(200);
    expect(screen.getByText('Tải lại').matches(':disabled')).toBe(false);
    expect(screen.getByText(/PT-MOI/).closest('button')?.matches(':disabled')).toBe(false);
    expect(ledger.vouchers).toHaveBeenCalledTimes(3);
    await move(5_000);
    expect(ledger.vouchers).toHaveBeenCalledTimes(4);
  } finally {
    cleanup();
    focusManager.setFocused(undefined);
    onlineManager.setOnline(true);
    vi.useRealTimers();
  }
});

it.each(['42501', 'invalid'])('sau lỗi %s, mất kết nối khi bấm thử lại không hiện dữ liệu đã ẩn', async code => {
  vi.mocked(ledger.vouchers).mockResolvedValueOnce(page).mockRejectedValueOnce(new BankError(code))
    .mockRejectedValueOnce(new BankError('network'));
  mount(<Reconciliation access={scope} open={props.open} />);
  await screen.findByText(/PT-MAU/);
  fireEvent.click(screen.getByText('Tải lại'));
  await waitFor(() => expect(screen.queryByText(/PT-MAU/)).toBeNull());
  fireEvent.click(screen.getByText('Tải lại'));
  await waitFor(() => expect(ledger.vouchers).toHaveBeenCalledTimes(3));
  await screen.findByText(/Đang chờ kết nối mạng/);
  expect(screen.queryByText(/PT-MAU|Đang hiển thị dữ liệu cũ/)).toBeNull();
});

it.each(['quyền', 'tài khoản', 'tab'])('khi chờ mạng, đổi %s phải ngừng đọc và bỏ dòng cũ', async change => {
  vi.useFakeTimers();
  const move = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  try {
    vi.mocked(ledger.vouchers).mockResolvedValueOnce(page).mockRejectedValueOnce(new BankError('network'))
      .mockRejectedValue(new BankError('42501'));
    const replace = mount(<Reconciliation access={scope} open={props.open} />);
    await move(31_000);
    expect(screen.getByText(/PT-MAU/)).toBeTruthy();
    if (change === 'tài khoản') replace(<Reconciliation access={{ ...scope, actor: 'other' }} open={props.open} />);
    if (change === 'tab') fireEvent.click(screen.getByText('Tiền vào chưa có phiếu'));
    await move(31_000);
    expect(screen.queryByText(/PT-MAU|Đang hiển thị dữ liệu cũ/)).toBeNull();
    await move(61_000);
    expect(ledger.vouchers).toHaveBeenCalledTimes(change === 'tab' ? 2 : 3);
  } finally {
    cleanup();
    vi.useRealTimers();
  }
});

it('phân trang đúng con trỏ, giữ bộ lọc, thiếu quyền cả sổ không hiện các khoản vào', async () => {
  const cursor = { id: 'row', token: 'page', at: '2026-12-24T00:00:00Z' };
  vi.mocked(ledger.vouchers).mockResolvedValueOnce({ ...page, next: cursor });
  const incoming = vi.spyOn(ledger, 'incoming').mockRejectedValue(new BankError('42501'));
  mount(<Reconciliation access={scope} open={props.open} />);
  fireEvent.click(await screen.findByText('Sau'));
  await waitFor(() => expect(ledger.vouchers).toHaveBeenCalledTimes(2));
  expect(vi.mocked(ledger.vouchers).mock.calls[1][2]).toEqual(cursor);
  expect(screen.queryByText('Cài đặt')).toBeNull();
  fireEvent.click(screen.getByText('Tiền vào chưa có phiếu'));
  expect(incoming).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('Sổ nhận'), { target: { value: 'a' } });
  fireEvent.click(screen.getByText('Áp dụng'));
  await screen.findByText('Chỉ xem được theo từng phiếu');
  expect(incoming).toHaveBeenCalledOnce();
});

it('chi tiết tách giờ trên ảnh và giờ ngân hàng khỏi thời điểm tự ghép, vẫn có thể gỡ', async () => {
  const data = detail('linked', { canUnlink: true });
  data.lines[0].match.link = { id: 'l', rev: 8, txId: 't', voucherId: 'v', confirmedBy: 'actor',
    confirmedAt: candidate.at, forgotten: false };
  data.lines[0].match.byBillTime = { day: '2025-03-18', slip: '15:08:29', bank: '15:08' };
  vi.mocked(bank.detail).mockResolvedValue(data);
  mount(<Comparison {...props} />);
  await screen.findByText('Tự ghép theo giờ trên bill');
  expect(screen.getByText('Giờ trên bill').nextElementSibling?.textContent).toBe('15:08:29');
  expect(screen.getByText('MB báo có').nextElementSibling?.textContent).toBe('15:08');
  expect(screen.getByText('Gỡ ghép')).toBeTruthy();
  expect(bank.confirm).not.toHaveBeenCalled();
});

it.each([['Gỡ ghép', 'unlink', 'wrong_pair'], ['Quên người chuyển này', 'forget', 'privacy']])(
  '%s bắt chọn lý do và dùng đúng phiên bản liên kết', async (button, action, reason) => {
    const data = detail('linked', { canUnlink: true, canForget: true });
    data.lines[0].match.link = { id: 'l', rev: 7, txId: 't', voucherId: 'v', confirmedBy: 'actor',
      confirmedAt: candidate.at, forgotten: false };
    vi.mocked(bank.detail).mockResolvedValue(data);
    const link = vi.spyOn(ledger, 'link').mockResolvedValue({ linkId: 'l', rev: 8, state: action, replayed: false });
    mount(<Comparison {...props} />);
    fireEvent.click(await screen.findByText(button));
    const submit = screen.getByText('Xác nhận') as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Lý do'), { target: { value: reason } });
    fireEvent.click(submit);
    await waitFor(() => expect(link).toHaveBeenCalledWith('o', expect.any(String), { action, linkId: 'l', rev: 7, reason }));
    expect(bank.confirm).not.toHaveBeenCalled();
  });

it('tách tin dùng đủ mã và phiên bản của nhóm, không xác nhận ghép', async () => {
  const data = detail('review');
  data.lines[0].match.candidates = [{ ...candidate, groupId: 'g', reports: 2,
    members: ['t', 't2'].map((txId, i) => ({ txId, rev: 3 + i, dupState: 'merged', at: candidate.at })) }];
  vi.mocked(bank.detail).mockResolvedValue(data);
  const duplicates = vi.spyOn(ledger, 'duplicates').mockResolvedValue({ groups: [], replayed: false });
  mount(<Comparison {...props} />);
  fireEvent.click(await screen.findByText('Xử lý tin trùng'));
  fireEvent.click(screen.getByText('Tách tin'));
  fireEvent.click(screen.getByText('Xác nhận'));
  await waitFor(() => expect(duplicates).toHaveBeenCalledWith('o', expect.any(String), {
    groupIds: ['g'], txRevs: { t: 3, t2: 4 }, partitions: [['t'], ['t2']], reason: 'different_transactions',
  }));
  expect(bank.confirm).not.toHaveBeenCalled();
});

it.each([true, false])('chỉ mở phiếu đã ghép khi máy chủ trả quyền xem (%s)', async visible => {
  const data = detail('used');
  data.lines[0].match.candidates = [{ ...candidate, used: true, usedVoucherId: visible ? 'other' : undefined }];
  vi.mocked(bank.detail).mockResolvedValue(data);
  mount(<Comparison {...props} />);
  await screen.findByText('Đã ghép với phiếu khác.');
  if (visible) {
    fireEvent.click(screen.getByText('Mở phiếu đã ghép'));
    expect(props.open).toHaveBeenCalledWith('other');
  } else expect(screen.queryByText('Mở phiếu đã ghép')).toBeNull();
  expect(screen.queryByText('Ghép với khoản này')).toBeNull();
});

it('ngưỡng mặc định do công ty đặt, không ghi đè bằng 0 khi đọc và gửi đúng ngưỡng lúc ghép', async () => {
  const defaults = { days: 3, delta: 1000 } as const;
  vi.mocked(bank.detail).mockResolvedValue(detail('suggested', { defaults }));
  mount(<Comparison {...props} />);
  fireEvent.click(await screen.findByText('Ghép với khoản này'));
  expect(vi.mocked(bank.detail).mock.calls[0][1]).toEqual({ voucherId: 'v' });
  fireEvent.click(screen.getByText('Xác nhận'));
  await waitFor(() => expect(bank.confirm).toHaveBeenCalledWith('o', expect.any(String), expect.objectContaining(defaults)));
});

it('điện thoại nối thêm 50 phiếu chỉ đọc lô mới, không gọi theo dòng', async () => {
  function Mobile({ count }: { count: number }) {
    const access = useLedgerAccess();
    useVoucherLabels(access, Array.from({ length: count }, (_, i) => ({ ...v, id: String(i) })), true);
    return null;
  }
  const change = mount(<Mobile count={15} />);
  await waitFor(() => expect(ledger.vouchers).toHaveBeenCalledOnce());
  change(<Mobile count={65} />);
  await waitFor(() => expect(ledger.vouchers).toHaveBeenCalledTimes(2));
  change(<Mobile count={115} />);
  await waitFor(() => expect(ledger.vouchers).toHaveBeenCalledTimes(3));
  expect(vi.mocked(ledger.vouchers).mock.calls.map(([, filter]) =>
    'voucherIds' in filter ? filter.voucherIds.length : 0)).toEqual([15, 50, 50]);
  expect(bank.flags).toHaveBeenCalledOnce();
});

it.each(['not_seen','suggested'] as const)('dò rộng nằm sau tiền vào và mở khi chưa thấy %s',async state=>{
  vi.mocked(bank.detail).mockResolvedValue(detail(state));
  mount(<Comparison {...props}/>);
  const more = await screen.findByText('Dò rộng hơn');
  expect(more.closest('details')?.open).toBe(state==='not_seen');
  expect(screen.getByText('Tiền vào ngân hàng').compareDocumentPosition(more) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.getByText(/· Chuyển khoản/)).toBeTruthy();
});

it('42501 sau khi tải lại bỏ cả ngày phủ cũ và đọc lại cờ đang cache', async () => {
  vi.mocked(ledger.vouchers).mockResolvedValueOnce({ ...page, coverage: { covered: true, firstDay: '2026-11-03' } })
    .mockRejectedValueOnce(new BankError('42501'));
  vi.mocked(bank.flags).mockResolvedValueOnce({ enabled: true }).mockResolvedValue({ enabled: false });
  mount(<><Comparison {...props} /><Reconciliation access={scope} open={props.open} /></>);
  await screen.findByText(/03.11.2026/);
  await screen.findByText('Ghép với khoản này');
  fireEvent.click(screen.getByText('Tải lại'));
  await waitFor(() => expect(bank.flags).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(screen.queryByText('Ghép với khoản này')).toBeNull());
  expect(screen.queryByText(/03.11.2026/)).toBeNull();
  expect(screen.queryByText(/PT-MAU/)).toBeNull();
});

it.each([1, 3])('tin yếu bắc cầu, %i nhóm conflict, giữ riêng nhóm còn lại và phiên bản của cả ba', async (count) => {
  const data = detail('review_held');
  data.lines[0].match.link = { id: 'l', rev: 7, txId: 't1', voucherId: 'v', confirmedBy: 'actor',
    confirmedAt: candidate.at, forgotten: false };
  data.lines[0].match.candidates = [1, 2, 3].map(i => ({ ...candidate, txId: 't' + i, groupId: 'g' + i,
    members: [{ txId: 't' + i, rev: i, dupState: i <= count ? 'conflict' : 'single', at: candidate.at }] }));
  vi.mocked(bank.detail).mockResolvedValue(data);
  const duplicates = vi.spyOn(ledger, 'duplicates').mockResolvedValue({ groups: [], replayed: false });
  mount(<Comparison {...props} />);
  fireEvent.click((await screen.findAllByText(/Gộp với/))[0]);
  expect(screen.queryByText('Đã ghép')).toBeNull();
  expect(screen.getByText(/Giữ riêng khoản/)).toBeTruthy();
  fireEvent.click(screen.getByText('Xác nhận'));
  await waitFor(() => expect(duplicates).toHaveBeenCalledWith('o', expect.any(String), {
    groupIds: ['g1', 'g2', 'g3'], txRevs: { t1: 1, t2: 2, t3: 3 },
    partitions: [['t1', 't2'], ['t3']], reason: 'correction',
  }));
  expect(bank.confirm).not.toHaveBeenCalled();
});
