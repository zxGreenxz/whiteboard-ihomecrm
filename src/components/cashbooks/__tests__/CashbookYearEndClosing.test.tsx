// @vitest-environment jsdom
// Bảng chốt sổ cuối năm: chạy cả hook thật, chỉ giả lời gọi máy chủ và ngày hôm nay. Mọi tên và số là GIẢ.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import CashbookYearEndClosing from '../CashbookYearEndClosing';

const m = vi.hoisted(() => ({ rpc: vi.fn(), today: '2026-12-31', rows: [] as Record<string, unknown>[], toastError: vi.fn(), toastSuccess: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: m.rpc } }));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ selectedOrganizationId: 'org-1' }) }));
vi.mock('@/lib/vnDate', async (load) => ({ ...(await load<object>()), vnTodayISO: () => m.today }));
vi.mock('sonner', () => ({ toast: { error: m.toastError, success: m.toastSuccess } }));
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });

const so = (id: string, p: object) => ({
  cashbook_id: id, cashbook_name: `Sổ ${id}`, bank_name: null, holder_name: 'Người Giữ', state: 'OPEN', system_balance: 1_000_000,
  counted_balance: null, closed_through: null, request_id: null, closure_id: null, stale: false, can_enter: true, can_close: true, ...p,
});
const guiDi = () => m.rpc.mock.calls.filter(([ten]) => ten === 'cashbook_closing_submit_v1').map(([, args]) => args);
const mo = async () => {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><CashbookYearEndClosing /></QueryClientProvider>);
  fireEvent.click(screen.getByRole('button', { name: 'Chốt sổ cuối năm' }));
  return screen.findByRole('table');
};
const nhap = (id: string, value: string) => fireEvent.change(screen.getByLabelText(`Số thật của sổ Sổ ${id}`), { target: { value } });
const dong = (id: string) => within(screen.getByTestId(`closing-row-${id}`));
const chot = (n: number) => fireEvent.click(screen.getByRole('button', { name: `Chốt tất cả (${n} sổ)` }));
const dongY = (n: number) => fireEvent.click(screen.getByRole('button', { name: `Đồng ý, chốt ${n} sổ` }));
const guiTen = () => ({ data: { pending: [
  { cashbook_id: 'b', closed_through: '2025-12-31', proposed_by_name: 'Người gửi năm trước' },
  { cashbook_id: 'b', closed_through: '2026-12-31', proposed_by_name: 'Người gửi năm nay' },
], closures: [] }, error: null });

beforeEach(() => {
  vi.clearAllMocks();
  m.today = '2026-12-31';
  m.rpc.mockImplementation(async (ten: string, args: Record<string, unknown>) => {
    if (ten === 'cashbook_closing_sheet_v1') return { data: m.rows, error: null };
    if (ten === 'list_cashbook_closings_v1') return guiTen();
    return { data: { cashbook_id: args.p_cashbook, status: 'CONFIRMED', lap: false }, error: null };
  });
});
afterEach(cleanup);

describe('CashbookYearEndClosing', () => {
  it('ngoài dịp cuối năm thì không có nút', () => {
    m.today = '2026-11-30';
    const { container } = render(<QueryClientProvider client={new QueryClient()}><CashbookYearEndClosing /></QueryClientProvider>);
    expect(container.textContent).toBe('');
  });

  it('trước 31/12 xem được số trên máy nhưng chưa nhập, chưa chốt được', async () => {
    m.today = '2026-12-27';
    m.rows = [so('a', {})];
    await mo();
    expect(screen.queryByLabelText('Số thật của sổ Sổ a')).toBeNull();
    expect((screen.getByRole('button', { name: 'Chốt tất cả' }) as HTMLButtonElement).disabled).toBe(true);
    expect(m.rpc).toHaveBeenCalledWith('cashbook_closing_sheet_v1', { p_organization_id: 'org-1', p_closed_through: '2026-12-31' });
  });

  it('chủ chốt cả dòng mình nhập lẫn dòng người giữ đã gửi; dòng hỏng báo đúng dòng, dòng khác vẫn xong', async () => {
    m.today = '2027-01-03';
    m.rows = [
      so('a', {}), so('b', { system_balance: 500 }), so('c', { can_enter: false, state: 'PENDING', counted_balance: 900_000 }),
      so('d', {}), so('e', { state: 'CLOSED', counted_balance: 1_000_000, can_enter: false }),
      so('f', { can_enter: false, state: 'PENDING', counted_balance: 7, stale: true }),
    ];
    m.rpc.mockImplementation(async (ten: string, args: Record<string, unknown>) => {
      if (ten === 'cashbook_closing_sheet_v1') return { data: m.rows, error: null };
      if (args.p_cashbook === 'b') return { data: null, error: { code: '55000', message: 'Chưa chốt được: 1 phiên bàn giao tiền mặt đang chờ.' } };
      return { data: { cashbook_id: args.p_cashbook, status: 'CONFIRMED', lap: false }, error: null };
    });
    await mo();
    nhap('a', '1.200.000'); nhap('b', '0');
    expect(dong('a').getByText('+200.000đ')).toBeTruthy();
    expect(dong('c').getByText('-100.000đ')).toBeTruthy();
    expect(screen.getByText(/Đã chốt 1\/6 sổ\. 3 sổ lệch/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Chốt tất cả (3 sổ)' }));
    expect(guiDi()).toHaveLength(0);
    dongY(3);
    await waitFor(() => expect(m.toastError).toHaveBeenCalledWith('1 sổ chưa chốt được, xem lý do ở từng dòng.'));
    expect(m.toastSuccess).toHaveBeenCalledWith('Đã chốt 2 sổ tới hết 31/12/2026.');
    expect(guiDi()).toEqual([
      { p_cashbook: 'a', p_closed_through: '2026-12-31', p_counted_balance: 1_200_000, p_system_balance: 1_000_000 },
      { p_cashbook: 'b', p_closed_through: '2026-12-31', p_counted_balance: 0, p_system_balance: 500 },
      { p_cashbook: 'c', p_closed_through: '2026-12-31', p_counted_balance: 900_000, p_system_balance: 1_000_000 },
    ]);
    expect(dong('b').getByRole('alert').textContent).toBe('Chưa chốt được: 1 phiên bàn giao tiền mặt đang chờ.');
    expect((screen.getByLabelText('Số thật của sổ Sổ b') as HTMLInputElement).value).toBe('0');
    expect(dong('a').queryByRole('alert')).toBeNull();
    expect(dong('e').getByRole('button', { name: 'Mở khoá' })).toBeTruthy();
    expect(dong('f').getByText('Số trên máy đã đổi, chờ người giữ nhập lại')).toBeTruthy();
  });

  it('có thu chi mới sau khi gõ số thì không gửi, xem lại rồi bấm lại theo số mới', async () => {
    m.rows = [so('a', {})];
    m.rpc.mockImplementation(async (ten: string, args: Record<string, unknown>) => {
      if (ten === 'cashbook_closing_sheet_v1') return { data: m.rows, error: null };
      return args.p_system_balance === m.rows[0]!.system_balance
        ? { data: { cashbook_id: 'a', status: 'CONFIRMED' }, error: null }
        : { data: null, error: { code: 'PT409', message: 'Số trên máy vừa đổi vì có thu chi mới. Xem lại số thật rồi bấm lại.' } };
    });
    await mo();
    nhap('a', '1000000');
    m.rows = [so('a', { system_balance: 1_300_000 })];
    fireEvent.click(screen.getByRole('button', { name: 'Chốt tất cả (1 sổ)' }));
    dongY(1);
    await waitFor(() => expect(dong('a').getByRole('alert').textContent).toMatch(/vừa đổi, xem lại/));
    expect(guiDi()).toHaveLength(0);
    expect(await dong('a').findByText('1.300.000đ')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Chốt tất cả (1 sổ)' }));
    dongY(1);
    await waitFor(() => expect(m.toastSuccess).toHaveBeenCalled());
    expect(guiDi().map((x) => x.p_system_balance)).toEqual([1_300_000]);
  });

  it('nêu người gửi và phiếu bù, xem lại không mất số, bỏ tích hết thì khoá và chỉ gửi dòng đã chọn', async () => {
    m.rows = [
      so('c', { system_balance: -50_000_000 }), so('a', { system_balance: 1_800_000_000 }),
      so('b', { can_enter: false, state: 'PENDING', counted_balance: 0, system_balance: -50_000_000 }),
      so('d', { state: 'CLOSED', counted_balance: 1 }), so('e', {}),
    ];
    await mo();
    nhap('a', '100000000'); nhap('c', '-50000000');
    chot(3);
    expect(await screen.findByText('Người gửi năm nay')).toBeTruthy();
    expect(screen.queryByText('Người gửi năm trước')).toBeNull();
    expect(screen.getAllByText('Bạn vừa nhập')).toHaveLength(2);
    expect(screen.getByText('Ký 3 sổ, lập 2 phiếu bù')).toBeTruthy();
    expect(screen.getByText('Phiếu chi thiếu quỹ 1.700.000.000 đ, ngày 31/12/2026')).toBeTruthy();
    expect(screen.getByText('Phiếu thu thừa quỹ 50.000.000 đ, ngày 31/12/2026')).toBeTruthy();
    expect(screen.getByText('Không lập phiếu')).toBeTruthy();
    expect(screen.getAllByRole('checkbox')).toHaveLength(3);
    expect(screen.getAllByRole('checkbox')[0]).toBe(screen.getByLabelText('Sổ b'));
    fireEvent.click(screen.getByText('Xem lại'));
    expect(guiDi()).toHaveLength(0);
    expect((screen.getByLabelText('Số thật của sổ Sổ a') as HTMLInputElement).value).toBe('100.000.000');
    chot(3);
    for (const box of screen.getAllByRole('checkbox')) fireEvent.click(box);
    expect((screen.getByText('Đồng ý, chốt 0 sổ') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByLabelText('Sổ a'));
    fireEvent.click(screen.getByLabelText('Sổ c'));
    expect(screen.getByText('Ký 2 sổ, lập 1 phiếu bù')).toBeTruthy();
    dongY(2);
    await waitFor(() => expect(m.toastSuccess).toHaveBeenCalled());
    expect(guiDi().map(x => x.p_cashbook)).toEqual(['c', 'a']);
    expect(dong('b').getByText('Đã nhập, chờ chốt')).toBeTruthy();
  });

  it('tải lại không thêm sổ mới, bỏ sổ đổi đề nghị và đổi số máy, vẫn chốt sổ không đổi', async () => {
    m.rows = [so('a', {}), so('b', { state: 'PENDING', counted_balance: 0 }), so('c', {})];
    await mo();
    nhap('a', '10000'); nhap('c', '20000');
    chot(3);
    m.rows = [so('a', { system_balance: 123 }), so('b', { state: 'PENDING', counted_balance: 10 }),
      so('c', {}), so('d', { state: 'PENDING', counted_balance: 300 })];
    dongY(3);
    await waitFor(() => expect(m.toastSuccess).toHaveBeenCalled());
    expect(guiDi().map(x => x.p_cashbook)).toEqual(['c']);
    expect(dong('a').getByRole('alert').textContent).toContain('vừa đổi, xem lại');
    expect(dong('b').getByRole('alert').textContent).toContain('vừa đổi, xem lại');
  });

  it('lỗi đọc tên vẫn có nhãn, lỗi đọc lại số thì chưa ký bất kỳ sổ nào', async () => {
    m.rows = [so('b', { state: 'PENDING', counted_balance: 0 })];
    m.rpc.mockResolvedValueOnce({ data: m.rows, error: null }).mockResolvedValue({ data: null, error: { code: '503' } });
    await mo();
    chot(1);
    expect(await screen.findByText('Người giữ sổ gửi, chưa tải được tên')).toBeTruthy();
    dongY(1);
    await waitFor(() => expect(m.toastError).toHaveBeenCalledWith(expect.stringContaining('Chưa chốt sổ nào')));
    expect(guiDi()).toHaveLength(0);
  });

  it('người giữ sổ chỉ gửi số; số đã gửi rồi thì không gửi lại, mất mạng thì báo bấm lại', async () => {
    m.rows = [so('a', { can_close: false }), so('b', { can_close: false, state: 'PENDING', counted_balance: 5 }), so('c', { can_close: false, can_enter: false })];
    m.rpc.mockImplementation(async (ten: string) => (ten === 'cashbook_closing_sheet_v1'
      ? { data: m.rows, error: null } : { data: null, error: { code: '', message: 'TypeError: Failed to fetch' } }));
    await mo();
    expect((screen.getByRole('button', { name: 'Gửi số' }) as HTMLButtonElement).disabled).toBe(true);
    expect(dong('b').getByText('Đã gửi, chờ chủ chốt')).toBeTruthy();
    expect(screen.queryByLabelText('Số thật của sổ Sổ c')).toBeNull();
    nhap('a', '1000000'); nhap('b', '5');
    fireEvent.click(screen.getByRole('button', { name: 'Gửi số (1 sổ)' }));
    expect(screen.queryByText('Xác nhận chốt sổ cuối năm')).toBeNull();
    await waitFor(() => expect(dong('a').getByRole('alert').textContent).toMatch(/^Chưa rõ kết quả\. Bấm lại lần nữa/));
    expect(guiDi()).toHaveLength(1);
  });
});
