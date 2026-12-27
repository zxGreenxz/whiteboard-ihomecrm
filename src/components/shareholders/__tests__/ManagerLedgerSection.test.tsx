// @vitest-environment jsdom
// Khối "Lương điều hành" theo sổ (E10) — D2.5/D2.6: người đã nghỉ còn số vẫn hiện nhưng không nút Chi,
// sổ phiếu mang nút Chi, Hoàn tác, Huỷ của trang Thu chi (kể cả phiếu lập trước sổ tổng),
// đóng băng ⇒ khoá chi, không được xem ⇒ ẩn khối. Dữ liệu GIẢ.
import { cleanup, fireEvent, render as rtlRender, screen, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  route: 'LEGACY' as string,
  error: null as unknown,
  managers: [] as unknown[],
  payDialog: [] as { open: boolean; defaultManagerId?: string | null }[],
  nut: {} as Record<string, unknown>, hoi: [] as string[][], chi: vi.fn(), hoanTac: vi.fn(), huy: vi.fn(),
}));
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });

const manager = (patch: Record<string, unknown>) => ({
  manager_id: 'm1', name: 'Quản lý 1', is_active: true, is_deleted: false, has_login: true, marker: null,
  allocated: 1_500, payouts_approved: 300, payouts_pending: 200, balance: 1_000, status: 'OWED', ...patch,
});
const PAYOUTS = [
  { id: 'v-new', code: 'PC0002', voucher_date: '2026-11-03', total_amount: 300, approval_status: 'APPROVED', posting_status: 'POSTED', system_source: 'profit.manager_salary', account_id: 'a1', account_name: 'Quỹ', created_at: '2026-11-03T00:00:00Z', is_ledger_voucher: true },
  { id: 'v-old', code: 'PC0001', voucher_date: '2026-10-03', total_amount: 200, approval_status: 'APPROVED', posting_status: 'POSTED', system_source: 'salary.manager', account_id: 'a1', account_name: 'Quỹ', created_at: '2026-10-03T00:00:00Z', is_ledger_voucher: false },
];

vi.mock('@/hooks/profit-ledger/useProfitLedgerQueries', () => ({
  useProfitManagerLedger: (org: string | null) => (m.error
    ? { data: undefined, isError: true, error: m.error, isLoading: false, refetch: vi.fn() }
    : { data: org ? { organization_id: org, route: m.route, as_of: '2026-11-15T00:00:00Z', managers: m.managers } : undefined, isError: false, error: null, isLoading: false, refetch: vi.fn() }),
  useManagerLedgerPayouts: (org: string | null, id: string | null) => ({ data: org && id ? PAYOUTS : undefined, isError: false, error: null, refetch: vi.fn() }),
}));
vi.mock('../ManagerSalaryPayoutDialog', () => ({
  default: (p: { open: boolean; defaultManagerId?: string | null }) => {
    m.payDialog.push(p);
    return p.open ? <div data-testid="pay-dialog">{p.defaultManagerId ?? 'none'}</div> : null;
  },
}));
vi.mock('@/hooks/thu-chi/useThuChiNut', () => ({
  useThuChiNut: (ids: readonly string[]) => { m.hoi.push([...ids]); return { data: m.nut, isError: false, isFetching: false, refetch: vi.fn() }; },
}));
vi.mock('@/components/thu-chi/useHopPhieu', () => ({ useHopPhieu: () => ({ chi: m.chi, hoanTac: m.hoanTac, huy: m.huy, hop: null }) }));
vi.mock('../ProfitLedgerMarkerDialog', () => ({
  ProfitLedgerMarkerDialog: (p: { open: boolean; subjectKind: string; subject: { name: string } | null }) =>
    p.open ? <div data-testid="marker-dialog">{`${p.subjectKind}:${p.subject?.name}`}</div> : null,
}));

import { ManagerLedgerSection } from '../ManagerLedgerSection';

/** Câu trả lời của máy chủ cho một phiếu (thu_chi_thao_tac_v1). */
const nut = (voucherId: string, state: string, bam: Partial<Record<'pay' | 'undo' | 'cancel', boolean>>, reason: string | null = null) => ({
  voucherId, state, pay: { allowed: !!bam.pay, reason, lockedCashbookId: 'a1', hasImage: false },
  undo: { allowed: !!bam.undo, reason: null }, cancel: { allowed: !!bam.cancel, reason: null, mode: 'LOI_NHUAN', effects: [] }, warnings: [],
});
const render = (ui: ReactElement) => rtlRender(ui, { wrapper: MemoryRouter });
const rowOf = (id: string) => screen.getByTestId(`manager-row-${id}`);

beforeEach(() => {
  m.route = 'LEGACY';
  m.error = null;
  m.managers = [manager({}), manager({ manager_id: 'm-gone', name: 'Người cũ', is_deleted: true, balance: 400, payouts_pending: 0 })];
  m.payDialog = []; m.hoi = [];
  m.nut = { 'v-new': nut('v-new', 'DA_CHI', { undo: true, cancel: true }), 'v-old': nut('v-old', 'DA_CHI', { cancel: true }) };
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('Lương điều hành theo sổ (máy tính)', () => {
  it('người đã nghỉ còn số: hiện, mờ, không nút Chi; người còn: Chi mở hộp đúng người', () => {
    render(<ManagerLedgerSection organizationId="org-a" canPayManager variant="desktop" />);
    expect(within(rowOf('m-gone')).getByText('đã nghỉ')).toBeTruthy();
    expect(within(rowOf('m-gone')).queryByRole('button', { name: 'Chi' })).toBeNull();
    expect(screen.getByText(/Quản lý đã xoá — app không chi được phần này/)).toBeTruthy();
    expect(within(rowOf('m1')).getByText(/1\.000/)).toBeTruthy();
    fireEvent.click(within(rowOf('m1')).getByRole('button', { name: 'Chi' }));
    expect(screen.getByTestId('pay-dialog').textContent).toBe('m1');
  });

  it('sổ phiếu: Hoàn tác, Huỷ mở đúng hộp chung cho cả phiếu cũ, mã phiếu mở thẳng trang Thu chi', () => {
    render(<ManagerLedgerSection organizationId="org-a" canPayManager variant="desktop" />);
    fireEvent.click(within(rowOf('m1')).getByRole('button', { name: 'Sổ phiếu' }));
    expect(m.hoi.at(-1)).toEqual(['v-new', 'v-old']);
    const cu = within(screen.getByTestId('manager-payout-v-old'));
    expect(cu.queryByText(/đường cũ/)).toBeNull();
    fireEvent.click(cu.getByRole('button', { name: 'Huỷ' }));
    expect(m.huy).toHaveBeenCalledWith({ id: 'v-old', organizationId: 'org-a' });
    const moi = within(screen.getByTestId('manager-payout-v-new'));
    fireEvent.click(moi.getByRole('button', { name: 'Hoàn tác' }));
    expect(m.hoanTac).toHaveBeenCalledWith({ id: 'v-new', organizationId: 'org-a' });
    expect(moi.getByRole('link', { name: 'PC0002' }).getAttribute('href')).toBe('/income-expense/voucher/v-new');
  });

  it('không có quyền chi lương quản lý ⇒ không nút Chi / Mốc; nút trên phiếu theo máy chủ', () => {
    m.nut = {};
    render(<ManagerLedgerSection organizationId="org-a" canPayManager={false} variant="desktop" />);
    expect(within(rowOf('m1')).queryByRole('button', { name: 'Chi' })).toBeNull();
    expect(within(rowOf('m1')).queryByRole('button', { name: 'Mốc' })).toBeNull();
    fireEvent.click(within(rowOf('m1')).getByRole('button', { name: 'Sổ phiếu' }));
    expect(within(screen.getByTestId('manager-payout-v-new')).queryByRole('button', { name: 'Huỷ' })).toBeNull();
  });

  it.each([
    ['LEGACY', false, true],
    ['SHADOW', false, false],
    ['FROZEN', true, true],
  ] as const)('route %s: Chi khoá = %s, Mốc khoá = %s', (route, payLocked, markerLocked) => {
    m.route = route;
    render(<ManagerLedgerSection organizationId="org-a" canPayManager variant="desktop" />);
    expect((within(rowOf('m1')).getByRole('button', { name: 'Chi' }) as HTMLButtonElement).disabled).toBe(payLocked);
    const marker = within(rowOf('m1')).getByRole('button', { name: 'Mốc' }) as HTMLButtonElement;
    expect(marker.disabled).toBe(markerLocked);
    if (!markerLocked) {
      fireEvent.click(marker);
      expect(screen.getByTestId('marker-dialog').textContent).toBe('MANAGER:Quản lý 1');
    }
  });

  it('hết số còn lại: sổ tổng chạy ⇒ Chi khoá; còn xem thử (LEGACY) ⇒ vẫn chi được (hộp chỉ cảnh báo)', () => {
    m.managers = [manager({ balance: 0, status: 'SETTLED' })];
    m.route = 'SHADOW';
    const view = render(<ManagerLedgerSection organizationId="org-a" canPayManager variant="desktop" />);
    expect((within(rowOf('m1')).getByRole('button', { name: 'Chi' }) as HTMLButtonElement).disabled).toBe(true);
    m.route = 'LEGACY';
    view.rerender(<ManagerLedgerSection organizationId="org-a" canPayManager variant="desktop" />);
    expect((within(rowOf('m1')).getByRole('button', { name: 'Chi' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('nhãn "xem thử" chỉ khi sổ tổng còn xem thử (máy tính + điện thoại)', () => {
    const view = render(<ManagerLedgerSection organizationId="org-a" canPayManager variant="desktop" />);
    expect(within(screen.getByTestId('manager-ledger-section')).getByText('xem thử')).toBeTruthy();
    view.rerender(<ManagerLedgerSection organizationId="org-a" canPayManager variant="mobile" />);
    expect(within(screen.getByTestId('manager-ledger-section')).getByText('xem thử')).toBeTruthy();
    m.route = 'CANONICAL';
    view.rerender(<ManagerLedgerSection organizationId="org-a" canPayManager variant="desktop" />);
    expect(within(screen.getByTestId('manager-ledger-section')).queryByText('xem thử')).toBeNull();
  });

  it('không được xem sổ lương điều hành / chưa có người nhận ⇒ ẩn khối', () => {
    m.error = { code: '42501', message: 'PROFIT_LEDGER_FORBIDDEN: bạn không có quyền xem sổ lương điều hành của công ty này' };
    const view = render(<ManagerLedgerSection organizationId="org-a" canPayManager variant="desktop" />);
    expect(screen.queryByTestId('manager-ledger-section')).toBeNull();
    m.error = null;
    m.managers = [];
    view.rerender(<ManagerLedgerSection organizationId="org-a" canPayManager variant="desktop" />);
    expect(screen.queryByTestId('manager-ledger-section')).toBeNull();
  });

  it('lỗi đọc khác ⇒ báo tại chỗ có nút tải lại', () => {
    m.error = { code: 'XX000', message: 'lệch' };
    render(<ManagerLedgerSection organizationId="org-a" canPayManager variant="desktop" />);
    expect(within(screen.getByTestId('manager-ledger-section')).getByRole('button', { name: /Tải lại/ })).toBeTruthy();
  });
});

describe('Lương điều hành theo sổ (điện thoại)', () => {
  it('thẻ có số còn lại + Chi; không có nút Mốc; bấm thẻ mở sổ phiếu', () => {
    render(<ManagerLedgerSection organizationId="org-a" canPayManager variant="mobile" />);
    expect(within(rowOf('m1')).getByRole('button', { name: 'Chi' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Mốc' })).toBeNull();
    expect(within(rowOf('m-gone')).queryByRole('button', { name: 'Chi' })).toBeNull();
    fireEvent.click(within(rowOf('m1')).getByText('Quản lý 1'));
    expect(screen.getByTestId('manager-payouts')).toBeTruthy();
  });
});
