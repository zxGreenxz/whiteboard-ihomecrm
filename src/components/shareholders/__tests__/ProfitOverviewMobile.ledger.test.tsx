// @vitest-environment jsdom
// Tổng quan của chủ trên điện thoại (D2.6): mỗi cổ đông một thẻ đọc sổ tổng E1 (chữ trạng thái, số dư,
// dòng tóm tắt), nút Chi khoá theo trạng thái sổ tổng, bấm thẻ mở sổ chi tiết từ dưới lên, % chỉ khi
// được cấp quyền xem tỷ lệ. Dữ liệu GIẢ.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  split: 'none' as 'none' | 'ok' | 'pending' | 'failed' | 'stale',
  route: 'LEGACY' as string,
  /** Vị thế (R1): 'ok' | 'pending' | lỗi đọc. */
  positions: 'ok' as 'ok' | 'pending' | { code: string; message: string },
  /** Dòng R1 thêm mà E1 không liệt kê (cổ đông đã xoá còn số theo con số riêng của R1). */
  extraPositions: [] as Record<string, unknown>[],
  perms: { shareholder_profit: { distribute: true, pay_manager: true } } as Record<string, unknown>,
  memberType: 'OWNER',
  sheet: [] as { open: boolean; compact?: boolean; shareholder: { name: string } | null }[],
  managerVariant: [] as string[],
  distProps: [] as Record<string, unknown>[],
  me: null as Record<string, unknown> | null,
  selfAdvanceProps: [] as Record<string, unknown>[],
}));
const ok = (data: unknown) => ({ data, dataUpdatedAt: 123, status: 'success', fetchStatus: 'idle', isLoading: false, isError: false, error: null, refetch: vi.fn() });

vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ selectedOrganizationId: 'org-a', organization: { id: 'org-a', memberType: m.memberType } }) }));
vi.mock('@/hooks/useMyPermissions', () => ({ useMyPermissions: () => ({ data: m.perms }) }));
vi.mock('@/hooks/useShareholders', () => ({
  useShareholders: () => ok([
    { id: 's1', name: 'An', organization_id: 'org-a' }, { id: 's2', name: 'Bình', organization_id: 'org-a' },
    { id: 'other', name: 'Cổ đông công ty khác', organization_id: 'org-b' },
  ]),
  useMyShareholder: () => ok(m.me),
}));
vi.mock('@/hooks/useBuildings', () => ({ useBuildings: () => ok([
  { id: 'b1', organization_id: 'org-a', name: 'Toà A' },
  { id: 'b2', organization_id: 'org-a', name: 'Tòa B' },
]) }));
vi.mock('@/hooks/useProfitOverviewCoverage', () => ({ useProfitOverviewCoverage: () => ({ coverage: null, today: '2026-11-15' }) }));
vi.mock('../ProfitCoverageCard', () => ({ ProfitCoverageMobile: () => null }));
vi.mock('@/hooks/useShareholderProfit', () => ({
  useProfitMonthly: () => ok(m.split === 'none' ? [{ ...closed, unallocated_profit: 3_000, shareholder_allocated_amount: 7_000 }] : snapshots),
  useProfitAllocations: () => ok([
    allocation,
    { ...allocation, id: 'other', shareholder_id: 'other', amount: 22_000 },
    { ...allocation, id: 'prev', profit_monthly_id: 'previous', period_month: `${year - 1}-09-01`, amount: 2_000 },
    { ...allocation, profit_monthly_id: 'foreign', building_id: 'b3', amount: 31_000 },
    { ...allocation, profit_monthly_id: 'obsolete', amount: 41_000 },
  ]),
  useShareholderDistributions: () => ok([{ shareholder_id: 's1', total_amount: 3_000 }]),
}));
vi.mock('@/hooks/profit-ledger/useProfitLedgerQueries', () => ({
  useShareholderProfitLedger: (org: string | null) => ok({ organization_id: org, route: m.route, as_of: '2026-11-15T00:00:00Z', shareholders: ROWS }),
  useShareholderProfitPositions: (org: string | null) => {
    if (m.positions === 'pending') return { data: undefined, status: 'pending', fetchStatus: 'fetching', isLoading: true, isError: false, error: null, refetch: vi.fn() };
    if (m.positions !== 'ok') return { data: undefined, status: 'error', fetchStatus: 'idle', isLoading: false, isError: true, error: m.positions, refetch: vi.fn() };
    return ok({ organization_id: org, route: m.route, as_of: '2026-11-18T00:00:00Z', shareholders: [...POSITIONS, ...m.extraPositions] });
  },
}));
vi.mock('../ProfitDistributeDialog', () => ({
  default: (p: { open: boolean; defaultShareholderId?: string | null }) => {
    m.distProps.push(p);
    return p.open ? <div data-testid="dist-dialog">{String(p.defaultShareholderId)}</div> : null;
  },
}));
vi.mock('../ProfitLedgerMarkerDialog', () => ({
  ProfitLedgerMarkerDialog: (p: { open: boolean; subject: { name: string; lastSettledThroughMonth?: string | null } | null }) =>
    (p.open ? <div data-testid="marker-dialog">{p.subject?.name}</div> : null),
}));
vi.mock('../ProfitSelfAdvanceDialog', () => ({
  default: (p: Record<string, unknown>) => {
    m.selfAdvanceProps.push(p);
    return p.open ? <div data-testid="self-advance-dialog">{JSON.stringify(p.me)}</div> : null;
  },
}));
vi.mock('../ShareholderLedgerSheet', () => ({
  ShareholderLedgerSheet: (p: { open: boolean; compact?: boolean; shareholder: { name: string } | null }) => {
    m.sheet.push(p);
    return p.open ? <div data-testid="ledger-sheet">{p.shareholder?.name}</div> : null;
  },
}));
vi.mock('../ManagerLedgerSection', () => ({
  ManagerLedgerSection: (p: { variant: string }) => { m.managerVariant.push(p.variant); return <div data-testid="manager-section" />; },
}));

const base = { is_active: true, is_deleted: false, has_login: true, marker: null, salary_investment: 0, salary_advance_offset: 0, needs_review_count: 0 };
const ROWS = [
  { ...base, shareholder_id: 's1', name: 'An', allocated: 1_000_000, payouts_approved: 300_000, payouts_pending: 100_000, salary_investment: 150_000, salary_advance_offset: 50_000, balance: 500_000, status: 'OWED', open_advance: 0 },
  { ...base, shareholder_id: 's2', name: 'Bình', allocated: 100_000, payouts_approved: 300_000, payouts_pending: 0, balance: -200_000, status: 'ADVANCE', open_advance: 200_000, needs_review_count: 1 },
];

// Vị thế (R1): lợi nhuận chưa chi − tạm ứng đang có − tạm ứng chưa chi = số dư ròng.
const position = (over: Record<string, unknown>) => ({
  is_active: true, is_deleted: false, has_login: true, has_advance_right: false, settlement_cash_pending: 0,
  settled: { recognized: 0, offset: 0, cash: 0 }, last_settled_through_month: null, marker_month: null,
  needs_review: { count: 0, suggested: 0 },
  components: { allocated: 0, payouts_pending: 0, payouts_approved: 0, salary_investment: 0, salary_advance_offset: 0, unpaid_profit_raw: 0, advance_outstanding_raw: 0, advance_overoffset: 0 },
  ...over,
});
const POSITIONS = [
  position({ shareholder_id: 's1', name: 'An', unpaid_profit: 900_000, advance_outstanding: 300_000, advance_pending: 100_000, settlement_cash_pending: 250_000, balance: 500_000 }),
  position({ shareholder_id: 's2', name: 'Bình', unpaid_profit: -200_000, advance_outstanding: 0, advance_pending: 0, balance: -200_000 }),
];

import ProfitOverviewMobile from '../ProfitOverviewMobile';

const cardOf = (id: string) => screen.getByTestId(`ledger-card-${id}`);
const chiOf = (id: string) => within(cardOf(id)).queryByRole('button', { name: 'Chi' }) as HTMLButtonElement | null;
const renderMobile = () => render(<ProfitOverviewMobile year={2026} onYearChange={vi.fn()} />);

const year = 2026;
const closed = { id: 'current', revision_number: 1, organization_id: 'org-a', building_id: 'b1', period_month: `${year}-09-01`,
  adjusted_profit: 10_000, management_salary: 0, unallocated_profit: 10_000,
  unallocated_disposition: 'RETAINED_EARNINGS', status: 'LOCKED' };
const allocation = { id: 'a1', shareholder_id: 's1', profit_monthly_id: closed.id, building_id: 'b1', period_month: closed.period_month, amount: 7_000, percent: 50 };
const snapshots = [
  closed,
  { ...closed, id: 'loss', building_id: 'b2', unallocated_profit: -2_000, adjusted_profit: -2_000 },
  { ...closed, id: 'previous', period_month: `${year - 1}-09-01`, unallocated_profit: 1_000, adjusted_profit: 6_000 },
  { ...closed, id: 'foreign', organization_id: 'org-b', building_id: 'b3' },
];

vi.mock('@/integrations/supabase/client', () => ({ supabase: {} }));
vi.mock('@tanstack/react-query', async importOriginal => ({
  ...await importOriginal<typeof import('@tanstack/react-query')>(),
  useQuery: () => ({
    isError: m.split === 'failed' || m.split === 'stale',
    data: m.split === 'failed' || m.split === 'pending' ? undefined : {
      settlements: m.split === 'none' ? [] : [{ building_id: 'b1', period_month: closed.period_month, status: 'CLOSED' }],
      buildings: [
        { id: 'b1', profit_monthly: [
          { id: 'current', revision_number: 1, profit_allocations: [{ id: 'a1' }, { id: 'other' }] },
          { id: 'previous', revision_number: 1, profit_allocations: [{ id: 'prev' }] },
        ] },
        { id: 'b2', profit_monthly: [{ id: 'loss', revision_number: 1, profit_allocations: [] }] },
      ],
    },
  }),
}));

const fundKpi = () => screen.getByText('Quỹ lợi nhuận (luỹ kế)').parentElement!;
const profitKpi = () => screen.getByText('Tổng LN đã chốt (luỹ kế)').parentElement!;

it('loại tòa vận hành khỏi hai KPI, chi tiết chỉ theo kỳ lọc và độc lập với cổ đông', () => {
  m.split = 'ok';
  m.perms = { shareholder_profit: { view: true, view_building_totals: true, manage_shareholders: true } };
  renderMobile();
  expect(profitKpi().textContent).toContain('4k');
  expect(screen.getByTestId('kpi-allocated').textContent).toContain('2k');
  expect(screen.getByTestId('kpi-remaining').textContent).toContain('-1k');
  expect(screen.getByText(/Chưa có phần chia cho cổ đông trong/)).toBeTruthy();
  expect(screen.queryByText('Cổ đông công ty khác')).toBeNull();
  expect(fundKpi().textContent).toContain('-1k');
  const toggle = screen.getByRole('button', { name: /Quỹ lợi nhuận/ });
  expect(toggle.textContent).toContain('-2.000');
  fireEvent.click(toggle);
  expect(screen.getByText('Tòa B')).toBeTruthy();
  const months = within(screen.getByRole('button', { name: 'Cả năm' }).parentElement!);
  fireEvent.click(months.getByRole('button', { name: 'T8' }));
  expect(screen.getByText('Không có phần lợi nhuận giữ lại trong T8/2026.')).toBeTruthy();
  fireEvent.click(months.getByRole('button', { name: 'T9' }));
  const holders = within(screen.getByRole('button', { name: 'Tất cả cổ đông' }).parentElement!);
  fireEvent.click(holders.getByRole('button', { name: 'An' }));
  expect(toggle.textContent).toContain('-2.000');
  expect(fundKpi().textContent).toContain('-1k');
  expect(screen.queryByRole('button', { name: 'Quỹ chung' })).toBeNull();
});

it.each(['pending', 'failed', 'stale'] as const)('chưa rõ tòa vận hành (%s) thì ẩn số, giữ nguyên sổ chi và tạm ứng', state => {
  m.split = state;
  m.route = 'CANONICAL';
  m.perms = { shareholder_profit: { view: true, view_building_totals: true, distribute: true } };
  renderMobile();
  for (const kpi of [profitKpi(), fundKpi()]) {
    expect(kpi.textContent).toMatch(/—.*xác định.*vận hành/);
    expect(kpi.textContent).not.toMatch(/\d/);
    expect(kpi.title).toBe('');
  }
  expect(screen.queryByRole('button', { name: /Quỹ lợi nhuận/ })).toBeNull();
  expect(screen.getByTestId('kpi-paid').textContent).toContain('600k');
  expect(screen.getByTestId('kpi-advance').textContent).toContain('300k');
});

it('thiếu quyền xem số tòa thì không lộ tiền qua KPI, chú thích hay chi tiết', () => {
  m.split = 'ok';
  m.perms = { shareholder_profit: { view: true, distribute: true } };
  renderMobile();
  expect(fundKpi().textContent).toMatch(/—.*quyền/);
  expect(screen.getByTestId('kpi-allocated').textContent).toMatch(/—.*quyền/);
  expect(screen.getByTestId('kpi-remaining').textContent).toMatch(/—.*quyền/);
  expect(screen.queryByText(/LN được chia theo tháng/)).toBeNull();
  expect(profitKpi().textContent).toMatch(/—.*quyền/);
  expect(profitKpi().title).toBe('');
  expect(screen.queryByRole('button', { name: /Quỹ lợi nhuận/ })).toBeNull();
});

beforeEach(() => {
  m.split = 'none';
  m.memberType = 'OWNER';
  m.route = 'LEGACY';
  m.positions = 'ok';
  m.extraPositions = [];
  m.perms = { shareholder_profit: { view: true, view_building_totals: true, distribute: true, pay_manager: true } };
  m.sheet = [];
  m.managerVariant = [];
  m.distProps = [];
  m.me = null;
  m.selfAdvanceProps = [];
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('Tổng quan chủ — điện thoại', () => {
  it('thẻ cổ đông: HAI số (lợi nhuận chưa chi, tạm ứng đang có), dòng tóm tắt; cần xem lại có chip', () => {
    m.route = 'CANONICAL';
    renderMobile();
    const an = cardOf('s1');
    expect(within(an).queryByText('Còn phải trả')).toBeNull();
    expect(screen.getByTestId('ledger-position-s1').textContent).toBe('900kchưa chi300ktạm ứng');
    expect(within(an).getByText('tạm ứng chưa chi 100k')).toBeTruthy();
    expect(within(an).getByText('phiếu chưa chi 250k')).toBeTruthy();
    expect(an.textContent).toMatch(/Chia sau mốc 1tr · Đã chi 300k · Chưa chi 100k · Qua lương 100k/);
    const binh = cardOf('s2');
    expect(within(binh).queryByText('Đang tạm ứng')).toBeNull();
    expect(within(binh).getByText('cần xem lại (1)')).toBeTruthy();
    // Lợi nhuận chưa chi ÂM vẫn hiện đúng dấu, kèm một dòng giải thích dưới danh sách.
    expect(screen.getByTestId('ledger-position-s2').textContent).toBe('-200kchưa chi0đtạm ứng');
    expect(screen.getByTestId('ledger-position-note').textContent).toMatch(/Lợi nhuận chưa chi âm/);
    expect(m.managerVariant).toContain('mobile');
  });

  it('số đầu trang: lợi nhuận chưa chi và tạm ứng đang có đọc vị thế; chưa đọc được thì không hiện 0', () => {
    m.route = 'CANONICAL';
    const view = renderMobile();
    expect(screen.getByTestId('kpi-remaining').textContent).toMatch(/Lợi nhuận chưa chi700kphiếu chưa chi 250k/);
    expect(screen.getByTestId('kpi-advance').textContent).toMatch(/Tạm ứng đang có300kchưa chi 100k/);
    view.unmount();
    m.positions = 'pending';
    const pending = renderMobile();
    expect(screen.getByTestId('ledger-position-s1').textContent).toBe('…chưa chi…tạm ứng');
    expect(screen.getByTestId('kpi-advance').textContent).not.toMatch(/\d/);
    pending.unmount();
    m.positions = { code: 'XX000', message: 'PROFIT_LEDGER_POSITION_DRIFT: lệch' };
    renderMobile();
    expect(screen.getByTestId('ledger-position-s1').textContent).toBe('—chưa chi—tạm ứng');
    expect(screen.getByTestId('kpi-remaining').textContent).toMatch(/—Chưa tải được/);
    expect(within(screen.getByTestId('shareholder-ledger-card')).getByRole('alert').textContent).toMatch(/không cộng ra đúng số dư sổ tổng/);
    expect(chiOf('s1')!.disabled).toBe(false);
  });

  it('LEGACY: banner thay dòng cũ, thẻ ghi "xem thử", mọi nút Chi khoá; KPI giữ cách cũ', () => {
    renderMobile();
    expect(screen.getByTestId('profit-ledger-route-banner').textContent).toMatch(/Sổ tổng đang xem thử/);
    expect(within(screen.getByTestId('shareholder-ledger-card')).getByText('xem thử')).toBeTruthy();
    expect(chiOf('s1')!.disabled).toBe(true);
    expect(screen.getByTestId('kpi-paid').textContent).toMatch(/Đã ứng \/ đã chia/);
    // Ô "được chia" cùng cách tính cũ (phân bổ cộng dồn 7.000), không lẫn số sổ tổng.
    expect(screen.getByTestId('kpi-allocated').textContent).toMatch(/Tổng được chia cổ đông/);
    expect(screen.getByTestId('kpi-allocated').textContent).toMatch(/7k/);
    expect(document.body.textContent).not.toMatch(/qua app đang tắt/);
  });

  it('CANONICAL: Chi mở được cho cổ đông không vướng; còn phiếu lương cần xem lại thì khoá', () => {
    m.route = 'CANONICAL';
    renderMobile();
    expect(chiOf('s1')!.disabled).toBe(false);
    expect(chiOf('s2')!.disabled).toBe(true);
    fireEvent.click(chiOf('s1')!);
    expect(screen.getByTestId('dist-dialog').textContent).toBe('s1');
    expect(screen.getByTestId('kpi-paid').textContent).toMatch(/^Đã chi/);
    // Sổ tổng chạy: ô "được chia" đọc Σ allocated của E1 (1.000.000 + 100.000), cùng gốc hai ô kia.
    expect(screen.getByTestId('kpi-allocated').textContent).toMatch(/Được chia \(sau mốc\)/);
    expect(screen.getByTestId('kpi-allocated').textContent).toMatch(/1,1tr/);
  });

  it('bấm thẻ mở sổ chi tiết từ dưới lên (chế độ điện thoại)', () => {
    renderMobile();
    fireEvent.click(within(cardOf('s2')).getByText('Bình'));
    expect(screen.getByTestId('ledger-sheet').textContent).toBe('Bình');
    expect(m.sheet.at(-1)?.compact).toBe(true);
  });

  it('không có quyền xem tỷ lệ ⇒ không hiện "%" trên thẻ; có quyền ⇒ hiện', () => {
    renderMobile();
    expect(cardOf('s1').textContent).not.toMatch(/%/);
    cleanup();
    m.perms = { shareholder_profit: { view: true, view_building_totals: true, distribute: true, view_percent: true } };
    renderMobile();
    expect(cardOf('s1').textContent).toMatch(/50%/);
  });

  // R4: số đầu trang cộng đúng các thẻ đang hiện (dòng E1), như dòng Tổng của bảng máy tính.
  it('số đầu trang không cộng dòng chỉ có ở R1 (cổ đông đã xoá còn số mà sổ tổng không liệt kê)', () => {
    m.route = 'CANONICAL';
    m.extraPositions = [position({
      shareholder_id: 'r1-only', name: 'Chỉ có ở R1', is_deleted: true, unpaid_profit: 1_000_000, advance_outstanding: 70_000,
      advance_pending: 0, balance: 930_000,
    })];
    renderMobile();
    expect(screen.queryByTestId('ledger-card-r1-only')).toBeNull();
    expect(screen.getByTestId('kpi-remaining').textContent).toMatch(/Lợi nhuận chưa chi700k/);
    expect(screen.getByTestId('kpi-advance').textContent).toMatch(/Tạm ứng đang có300k/);
  });

  // U4: hộp đặt mốc dùng được ở điện thoại ⇒ lối mở từ thẻ cổ đông và từ lời nhắc trong hộp chốt.
  it('đặt mốc trên điện thoại: nút Mốc ở thẻ cổ đông, và lời nhắc của hộp chốt mở đúng hộp mốc', () => {
    m.route = 'SHADOW';
    renderMobile();
    const marker = within(cardOf('s2')).getByRole('button', { name: 'Mốc' }) as HTMLButtonElement;
    expect(marker.disabled).toBe(false);
    fireEvent.click(marker);
    expect(screen.getByTestId('marker-dialog').textContent).toBe('Bình');
    cleanup();
    m.route = 'CANONICAL';
    m.distProps = [];
    renderMobile();
    fireEvent.click(chiOf('s1')!);
    const last = m.distProps.at(-1)!;
    expect(typeof last.onSetMarker).toBe('function');
    act(() => { (last.onSetMarker as (id: string) => void)('s1'); });
    expect(screen.getByTestId('marker-dialog').textContent).toBe('An');
    expect(screen.queryByTestId('dist-dialog')).toBeNull();
  });

  it('sổ tổng chưa mở phần đặt mốc ⇒ nút Mốc khoá, hộp chốt không có lối đặt mốc; không có quyền chi ⇒ không nút Mốc', () => {
    m.route = 'FROZEN';
    renderMobile();
    expect((within(cardOf('s1')).getByRole('button', { name: 'Mốc' }) as HTMLButtonElement).disabled).toBe(true);
    expect(m.distProps.at(-1)?.onSetMarker).toBeUndefined();
    cleanup();
    m.perms = { shareholder_profit: { lock: true } };
    renderMobile();
    expect(within(cardOf('s1')).queryByRole('button', { name: 'Mốc' })).toBeNull();
  });

  // R3: chủ đồng thời là cổ đông có quyền tạm ứng.
  it('chủ là cổ đông của công ty + có quyền tạm ứng ⇒ nút "Chi tạm ứng cho tôi" mở hộp tự tạm ứng; không thì không có nút', () => {
    m.route = 'CANONICAL';
    m.me = { id: 's1', name: 'An', organization_id: 'org-a' };
    m.perms = { shareholder_profit: { distribute: true, advance_own_cashbook: true } };
    renderMobile();
    fireEvent.click(screen.getByRole('button', { name: /Chi tạm ứng cho tôi/ }));
    expect(screen.getByTestId('self-advance-dialog').textContent).toBe(JSON.stringify({ shareholderId: 's1', name: 'An' }));
    expect(m.selfAdvanceProps.at(-1)).toMatchObject({ open: true, organizationId: 'org-a' });
    cleanup();
    m.selfAdvanceProps = [];
    m.me = { id: 's9', name: 'Khác', organization_id: 'org-b' };
    renderMobile();
    expect(screen.queryByRole('button', { name: /Chi tạm ứng cho tôi/ })).toBeNull();
    expect(m.selfAdvanceProps).toEqual([]);
  });
});
it('chỉ chủ công ty có quyền chi thấy lối vào quỹ chung', () => {
  renderMobile();
  expect(screen.getByRole('button', { name: 'Quỹ chung' })).toBeTruthy();
  cleanup();
  m.memberType = 'STAFF';
  renderMobile();
  expect(screen.queryByRole('button', { name: 'Quỹ chung' })).toBeNull();
});
