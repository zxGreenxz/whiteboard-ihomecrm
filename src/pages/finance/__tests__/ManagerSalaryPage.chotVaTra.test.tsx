// @vitest-environment jsdom
// Đi từ trang đến Supabase, gồm cả đọc lại bảng lương, chốt, mở khoá, tải chứng từ và gửi lệnh chi.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { OrganizationContext } from '@/contexts/OrganizationContext';
import { EmbeddedLayoutProvider } from '@/components/layout/embeddedLayout';
import { currentPeriodMonth, shiftPeriodMonth } from '@/lib/salaryPeriod';
import ManagerSalaryPage from '../ManagerSalaryPage';

const db = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: {
  ...db,
  auth: { getSession: async () => ({ data: { session: { user: { id: 'owner' } } }, error: null }) },
  storage: { from: () => ({
    getPublicUrl: (key: string) => ({ data: { publicUrl: 'https://test.invalid/' + key } }),
    remove: async () => ({ error: null }),
  }) },
} }));

const ids = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];
const organization = { id: 'org', name: 'Công ty mẫu', slug: null, memberType: null };
const current = currentPeriodMonth();
const previous = shiftPeriodMonth(current, -1);
const access = { organization, selectedOrganizationId: 'org', selectOrganization: vi.fn(), organizations: [organization],
  isMultiOrg: false, isLoading: false, isError: false, refetchOrganizations: async () => {}, isOrphan: false, canChonToChuc: false };
const books = [{ id: 'book', name: 'Sổ mẫu', organization_id: 'org' }];
const profit = (staff_id: string) => ({
  staff_id, organization_id: 'org', shareholder_id: null, sheet_status: 'NONE', profit_draft: false,
  allocations: [], by_building: [], allocated_total: 0, investment_month: 0, investment_cap: 0, marker_through: null,
  settled_by_marker: false, settlement: null, paid_lines: [], paid_investment: 0, paid_offset: 0, advance_open: 0,
  advance_offset_month: 0, suggested_advance_offset: 0, remaining_offset: 0, offset_conflict: false, needs_review: { count: 0, suggested: 0 },
});
const rpcCalls = (name: string) => db.rpc.mock.calls.filter(([op]) => op === name).map(([, args]) => args);
const locks = () => rpcCalls('lock_salary_month_v2').map(args => args.p_managers.map((m: { staff_id: string }) => m.staff_id));
const payments = () => rpcCalls('thu_chi_tra_luong_v1').map(args => args.input.staffId);

let client: QueryClient;
beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(['my-permissions', 'org'], { __superadmin: true });
  client.setQueryData(['v5-config-salary-engine'], {});
  client.setQueryData(['accounts'], books);
  client.setQueryData(['cashbooks-for-expense-v2'], books);
  client.setQueryData(['auth', 'user'], { id: 'owner' });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL() { return 'blob:anh-mau'; }
    static revokeObjectURL() {}
  });
  // Chứng từ được gửi qua XHR thẳng đến Supabase Storage.
  vi.stubGlobal('XMLHttpRequest', class extends XMLHttpRequest {
    private key = '';
    override open(_method: string, url: string | URL) {
      this.key = decodeURIComponent(String(url).split('/storage/v1/object/')[1]);
    }
    override setRequestHeader() {}
    override send() {
      Object.defineProperties(this, { status: { value: 200 }, responseText: { value: JSON.stringify({ Key: this.key }) } });
      this.dispatchEvent(new ProgressEvent('load'));
    }
  });
});
afterEach(() => {
  cleanup();
  client.clear();
  sessionStorage.clear();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

function openPage({ month = previous, locked = [] as string[], stale = false, rejected = false,
  shareholder = '', lockError = null as { code: string; message: string } | null } = {}) {
  const frozen = new Set(locked);
  sessionStorage.setItem('flt:salary-manager:period', JSON.stringify(month));
  sessionStorage.setItem('flt:salary-manager:tab', JSON.stringify('people'));
  db.from.mockImplementation((name: string) => {
    const rows = name === 'manager_salary_config'
      ? ids.map((staff_id, i) => ({ staff_id, alias: i ? 'Quản lý B' : 'Quản lý A', organization_id: 'org', user_id: 'owner', base_salary: 5_000_000, default_room_rent: 0 }))
      : name === 'salary_monthly' ? [...frozen].map(staff_id => ({
        staff_id, id: 'sheet-' + staff_id, status: 'LOCKED', period_month: month, paid: 0, salary_adjustments: [],
        base_salary: 5_000_000, gross_total: 5_000_000, take_home: 5_000_000,
      })) : name === 'accounts' ? books : [];
    const chain: Record<string, unknown> = {};
    for (const key of ['select', 'eq', 'in', 'order', 'is', 'neq', 'lte', 'gte', 'limit', 'range', 'maybeSingle', 'not']) chain[key] = () => chain;
    chain.then = (resolve: (value: unknown) => unknown) => Promise.resolve({ data: rows, error: null }).then(resolve);
    return chain;
  });
  db.rpc.mockImplementation(async (name: string, args: { p_period_month: string, p_managers: { staff_id: string }[], p_staff_ids: string[] }) => {
    const period_month = args?.p_period_month;
    if (name === 'salary_can_edit_amounts_v1') return { data: false, error: null };
    if (name === 'salary_profit_inputs_v1') return { data: { period_month,
      staff: ids.map(id => id === shareholder ? { ...profit(id), shareholder_id: 'share-B' } : profit(id)),
    }, error: null };
    if (name === 'lock_salary_month_v2') {
      if (lockError) return { data: null, error: lockError };
      if (rejected) return { data: null, error: { code: '55000', message: 'Các phiếu hoa hồng sau CHƯA CHỌN SỔ QUỸ — bổ sung rồi mới chốt được: PC-MAU' } };
      if (!stale) args.p_managers.forEach(m => frozen.add(m.staff_id));
      return { data: { period_month, state: 'LOCKED', locked_count: args.p_managers.length }, error: null };
    }
    if (name === 'unlock_salary_month_v2') {
      args.p_staff_ids.forEach(id => frozen.delete(id));
      return { data: { period_month, state: 'DRAFT', unlocked_count: args.p_staff_ids.length }, error: null };
    }
    if (name === 'thu_chi_tra_luong_v1') return { data: { voucherId: 'v', postingId: 'p', rentOffset: 0 }, error: null };
    return { data: name === 'list_cashbooks_for_expense_v2' ? books : [], error: null };
  });
  render(<MemoryRouter><QueryClientProvider client={client}>
    <OrganizationContext.Provider value={access}><EmbeddedLayoutProvider value>
      <ManagerSalaryPage />
    </EmbeddedLayoutProvider></OrganizationContext.Provider>
  </QueryClientProvider></MemoryRouter>);
}

async function pay() {
  await screen.findByRole('button', { name: 'Trả và chốt' });
  const file = new File(['%PDF-1.4'], 'mau.pdf', { type: 'application/pdf' });
  fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: [file] } });
  fireEvent.click(screen.getByRole('button', { name: 'Trả và chốt' }));
}
it('kỳ đang chạy chỉ Chi', async () => {
  openPage({ month: current });
  await screen.findByRole('button', { name: 'Chi' });
  expect(screen.queryByRole('button', { name: 'Trả và chốt' })).toBeNull();
});
async function lockPeriod() {
  fireEvent.click(await screen.findByRole('button', { name: /^Chốt kỳ/ }));
  fireEvent.click(await screen.findByRole('button', { name: 'Chốt tháng' }));
}
it('Chốt kỳ bỏ qua người đã chốt', async () => {
  openPage({ locked: [ids[1]] });
  await lockPeriod();
  await waitFor(() => expect(locks()).toEqual([[ids[0]]]));
});
it.each([
  ['55000', 'Phải CHỐT LỢI NHUẬN tháng 10/2026 trước khi chốt lương (phần đầu tư trong lương lấy từ đó)', 'Chưa chốt lợi nhuận tháng 10/2026'],
  ['PT409', 'SALARY_SOURCE_CHANGED', 'Hoa hồng hỗ trợ tiền phòng vừa thay đổi'],
])('Chốt kỳ báo đúng lý do khi máy chủ từ chối %s', async (code, message, reason) => {
  openPage({ lockError: { code, message } });
  await lockPeriod();
  await screen.findByText(new RegExp(reason));
  expect(locks()).toHaveLength(1);
  expect(payments()).toEqual([]);
});
it('Chốt kỳ chặn trước khi đóng băng và chỉ rõ cổ đông chưa có phân bổ', async () => {
  openPage({ shareholder: ids[1] });
  await lockPeriod();
  await screen.findByText(/Chưa thể chốt lương cho Quản lý B\. Chưa chốt lợi nhuận tháng/);
  expect(rpcCalls('salary_profit_settlement_freeze_v1')).toEqual([]);
  expect(locks()).toEqual([]);
  expect(payments()).toEqual([]);
});
it('Mở khoá người này chỉ gửi đúng mã người được chọn', async () => {
  openPage({ locked: ids });
  fireEvent.click(await screen.findByRole('button', { name: 'Mở khoá người này' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Mở khoá' }));
  await waitFor(() => expect(rpcCalls('unlock_salary_month_v2').map(args => args.p_staff_ids)).toEqual([[ids[0]]]));
});
it('Trả và chốt chỉ chốt và chi cho người được chọn', async () => {
  openPage();
  await pay();
  await waitFor(() => expect(payments()).toEqual([ids[0]]), { timeout: 5000 });
  expect(locks()).toEqual([[ids[0]]]);
});
it('lệnh chốt thành công nhưng đọc lại vẫn nháp thì không chi', async () => {
  openPage({ stale: true });
  await pay();
  await screen.findByText(/Chưa đối chiếu được số lương sau khi chốt/, {}, { timeout: 5000 });
  expect(locks()).toEqual([[ids[0]]]);
  expect(payments()).toEqual([]);
});
it('quay lại kỳ đã tải xoá lối trả chưa chốt và đặt lại ghi chú', async () => {
  const earlier = shiftPeriodMonth(previous, -1);
  const noteFor = (month: string) => `Lương Tháng ${Number(month.slice(5, 7))}/${month.slice(0, 4)}`;
  openPage({ month: earlier, rejected: true });
  await screen.findByDisplayValue(noteFor(earlier));
  fireEvent.click(screen.getByRole('button', { name: 'Tháng sau' }));
  await screen.findByDisplayValue(noteFor(previous));
  await pay();
  await waitFor(() => expect(locks()).toEqual([[ids[0]]]), { timeout: 10000 });
  await screen.findByText('Trả, chưa chốt', { selector: 'button' }, { timeout: 5000 });
  const note = screen.getByDisplayValue(/^Lương /) as HTMLInputElement;
  fireEvent.change(note, { target: { value: 'Ghi chú cũ' } });
  fireEvent.click(screen.getByRole('button', { name: 'Tháng trước' }));
  await screen.findByDisplayValue(noteFor(earlier));
  expect(screen.queryByDisplayValue('Ghi chú cũ')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Trả, chưa chốt' })).toBeNull();
});
