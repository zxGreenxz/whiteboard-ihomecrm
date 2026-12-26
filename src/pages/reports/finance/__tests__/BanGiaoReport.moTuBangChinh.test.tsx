// @vitest-environment jsdom
// Bảng chính mở trang Đối soát từ một sổ: hộp Chốt số bật sẵn đúng sổ đó, một lần, trên số dư vừa tải.
import type { ReactNode } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import BanGiaoReport from '../BanGiaoReport';

const h = vi.hoisted(() => ({ balance: 1000, fetching: false, perms: undefined as object | undefined, scroll: vi.fn() }));
const ok = (data: unknown) => ({ data, isLoading: false, isFetching: false, isError: false, status: 'success', fetchStatus: 'idle', error: null, refetch: vi.fn() });
vi.mock('@/integrations/supabase/client', () => ({ supabase: {} }));
vi.mock('@/hooks/useSettlementReport', () => ({
  useSettlementReport: () => ({
    ...ok({ sessions: [], accounts: [{ account_id: 's1', name: 'Sổ An', current_balance: 5 }, { account_id: 's2', name: 'Sổ Bình', current_balance: h.balance }]
      .map((row) => ({ period_collected: 0, period_spent: 0, period_handed_over: 0, ...row })) }),
    isFetching: h.fetching,
  }),
}));
vi.mock('@/hooks/useReconciliations', () => ({ useProposeReconciliation: () => ({ mutateAsync: vi.fn(), isPending: false }) }));
vi.mock('@/hooks/useStaffUsers', () => ({ useStaffUsers: () => ok([]) }));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ok({ id: 'u1' }) }));
vi.mock('@/hooks/useMyPermissions', () => ({ useMyPermissions: () => ({ data: h.perms }) }));
vi.mock('@/components/reports/DateRangePicker', () => ({ DateRangePicker: () => null }));
vi.mock('@/components/layout/MainLayout', () => ({ default: ({ children }: { children: ReactNode }) => children }));

const page = () => <MemoryRouter><BanGiaoReport /></MemoryRouter>;
const title = () => screen.queryByRole('dialog')?.textContent ?? null;

beforeEach(() => {
  Object.assign(h, { balance: 1000, fetching: false, perms: { __superadmin: true } });
  h.scroll.mockClear();
  HTMLElement.prototype.scrollIntoView = h.scroll;
  sessionStorage.setItem('flt:rpt-ban-giao:account', '"s2"');
});
afterEach(() => { cleanup(); sessionStorage.clear(); });

it('đang tải lại thì chờ: số đếm điền theo số dư mới, không báo lệch', () => {
  h.fetching = true;
  const { rerender } = render(page());
  expect(title()).toBeNull();
  Object.assign(h, { fetching: false, balance: 7000 });
  rerender(page());
  expect(title()).toContain('Sổ Bình');
  expect((screen.getByLabelText('Số đếm/đối chiếu thực tế') as HTMLInputElement).value).toBe('7000');
  expect(title()).toContain('khớp');
});

it('đang chờ mà người dùng tự mở hộp của sổ khác thì tải xong không đổi sang sổ này', () => {
  h.fetching = true;
  const { rerender } = render(page());
  fireEvent.click(screen.getAllByRole('button', { name: 'Chốt số' })[0]!);
  h.fetching = false;
  rerender(page());
  expect(title()).toContain('Sổ An');
});

it('đóng rồi thì tải lại, hoặc rời trang rồi quay lại, không bật nữa và không cuộn lại', () => {
  const first = render(page());
  fireEvent.click(screen.getByRole('button', { name: 'Đóng' }));
  expect(title()).toBeNull();
  h.fetching = true; first.rerender(page());
  h.fetching = false; first.rerender(page());
  expect([title(), h.scroll.mock.calls.length]).toEqual([null, 1]);
  first.unmount();
  render(page());
  expect([title(), h.scroll.mock.calls.length]).toEqual([null, 1]);
});

it('không có quyền chốt số thì chỉ kéo tới đúng dòng', () => {
  h.perms = {};
  render(page());
  expect([title(), h.scroll.mock.calls.length]).toEqual([null, 1]);
  expect((h.scroll.mock.instances[0] as unknown as HTMLElement).textContent).toContain('Sổ Bình');
});
