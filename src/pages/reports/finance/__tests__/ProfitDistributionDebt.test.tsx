// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import ProfitDistributionReport from '../ProfitDistributionReport';

const data = vi.hoisted(() => {
  const rooms = ['201', '202'];
  const rows = rooms.map(room => ({
    roomId: room, roomName: room, buildingId: 'b', buildingName: 'Mẫu', itemId: 'item' + room, invoiceId: 'invoice' + room,
    voucherId: 'pt' + room, voucherName: 'Thu tiền hoá đơn', typeName: 'Tiền phòng', income: 320000, debtInvoiceMonth: 11,
  }));
  const parts = new Map(rows.map(r => [r.itemId, {
    rent: 300000, electric: 15000, water: 5000, service: 0, other: 0, discount: 0, debt: 0, rounding: 0,
    invoice_amount: r.income, partial: false,
  }]));
  const notes = new Map([
    ['201', { roomId: '201', roomName: '201', buildingId: 'b', buildingName: 'Mẫu', kind: 'active', invoiceState: 'none' }],
    ['202', { roomId: '202', roomName: '202', buildingName: 'Mẫu', kind: 'vacant', reason: 'Hết hạn HĐ', vacantSince: '2025-01-01' }],
  ]);
  const pending = new Map<string, { roomId: string; month: string; kind: string }>();
  return { phone: false, lastDay: false, cash: false, currentInvoice: false,
    summary: vi.fn(() => null), parts, notes, rows, pending, empty: [],
    buildings: [{ id: 'b', organization_id: 'o', name: 'Mẫu' }] };
});
vi.mock('@/hooks/use-mobile', () => ({ usePhoneViewport: () => data.phone }));
vi.mock('@/hooks/usePersistedState', () => ({
  usePersistedState: (key: string, fallback: unknown) =>
    [key.endsWith(':ym') ? { m: 1, y: 2025 } : key.endsWith(':month') ? '01-2025'
      : key.endsWith(':accrualMode') && data.cash ? false : fallback, vi.fn()],
}));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ selectedOrganizationId: 'o' }) }));
vi.mock('@/hooks/useBuildings', () => ({ useBuildings: () => ({ isSuccess: true, data: data.buildings }) }));
vi.mock('@/hooks/useAccrualReport', () => ({ useAccrualMonthReport: () => ({
  data: { rows: data.lastDay ? data.rows.slice(1) : data.pending.size || data.currentInvoice
    ? data.rows.map(r => ({ ...r, debtInvoiceMonth: undefined })) : data.rows,
    totalIncome: 640000, totalExpense: 0 },
}) }));
vi.mock('@/hooks/useProfitPostLock', () => ({
  useProfitPostLockReport: ({ accrual }: { accrual: unknown }) => ({ accrual, entries: [], warnings: [], count: 0 }),
}));
vi.mock('@/hooks/useReports', () => ({ useVacantRoomNotes: () => ({ data: data.lastDay ? new Map([['201', {
  kind: 'active', roomId: '201', roomName: '201', invoiceState: 'unpaid', invoiceIds: ['invoice201'],
  invoiceRemaining: 320000, invoiceOverdue: true,
}]]) : data.pending.size ? new Map([['ended:old', {
  kind: 'ended_unsettled', roomId: '201', roomName: '201', contractId: 'old', endedOn: '2025-01-08', missingTermination: true,
}]]) : data.notes }) }));
vi.mock('@/hooks/useInvoiceAmountParts', () => ({ useInvoiceAmountParts: () => ({ data: data.parts }) }));
vi.mock('@/hooks/useProfitReportInvoices', () => ({ useProfitReportInvoices: () => ({ data: { monthly: new Map([
  ['invoice201', { contractId: 'old', month: data.cash && !data.currentInvoice ? '2024-12' : '2025-01' }],
  ['invoice202', { contractId: 'other', month: '2025-01' }],
]) } }) }));
vi.mock('@/hooks/useProfitPendingReturns', () => ({ useProfitPendingReturns: () => ({ data: data.pending }) }));
vi.mock('@/hooks/useInvoices', () => ({ useInvoice: () => ({}) }));
vi.mock('@/hooks/useFeeConfigMatrix', () => ({ useFeeConfigMatrix: () => ({}) }));
vi.mock('@/hooks/useProfitReminderSettings', () => ({
  useProfitReminderSettings: () => ({ data: [] }),
}));
vi.mock('@/hooks/useProfitReviewRates', () => ({
  useProfitReviewRates: (_period: string, _enabled: boolean, base: unknown) => ({ data: base, refetch: vi.fn() }),
}));
vi.mock('@/hooks/useProfitIncomeReview', () => ({ useProfitIncomeReview: () => ({ errors: [], issues: [],
  roomSources: data.cash ? {
    rooms: [{ id: '201', building_id: 'b', name: '201', contracts: [] }], notes: data.notes, debtComplete: true,
    invoices: data.currentInvoice ? [{ id: 'invoice201', room_id: '201', building_id: 'b', billing_month: '2025-01', status: 'PAID' }] : [],
  } : undefined,
}) }));
vi.mock('@/hooks/useProfitCashReport', () => ({ useProfitCashReport: () => ({
  data: { data: [{ id: 'pt201', type: 'INCOME', name: 'Thu tháng 1', invoice_id: 'invoice201', room_id: '201',
    room_name: '201', building_id: 'b', building_name: 'Mẫu', voucher_date: '2025-01-10', total_amount: 320000, items: [] }] },
  stats: { totalIncome: 320000, totalExpense: 0 },
}) }));
vi.mock('@/hooks/useMyPermissions', () => ({ useMyPermissions: () => ({ data: {
  reports_finance: { profit_distribution: true }, shareholder_profit: { view_building_totals: true },
} }) }));
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({ invalidateQueries: vi.fn() }) }));
vi.mock('@/components/shareholders/ProfitLockTab', () => ({ default: () => null }));
vi.mock('@/hooks/useFinancialAnalysis', () => ({ useFaMonthlyPnl: () => ({ data: data.empty }) }));
vi.mock('@/hooks/useLandlordSettlement', () => ({ useLandlordIhomeProfit: () => ({ data: data.empty }) }));
vi.mock('@/hooks/useUiPreferences', () => ({
  useUiPrefBool: (_: string, def: boolean) => def, useSetUiPreference: () => ({}),
}));
vi.mock('@/hooks/useIncomeExpenseTypes', () => ({
  useHiddenInReportTypes: () => ({ data: data.empty }), useIncomeExpenseTypes: () => ({ data: data.empty }),
}));
vi.mock('@/hooks/useIhomeProfitLine', () => ({
  useIhomeProfitLine: () => ({ kind: 'none' }), ihomeLineTitle: () => '', pendingBuildingIdsOf: () => [],
}));
vi.mock('@/pages/reports/finance/ProfitHubShell', () => ({ ProfitHubSlot: ({ children }: { children: ReactNode }) => children }));
vi.mock('@/components/shareholders/profitCharts', () => ({ toMillions: (n: number) => n / 1000000 }));
vi.mock('@/components/shareholders/profitMobileShared', () => ({
  MobileHeader: () => null, fmtShort: (n: number) => n.toLocaleString('vi-VN'),
}));
vi.mock('@/components/buildings/BuildingFilterSelect', () => ({ BuildingFilterSelect: () => null }));
vi.mock('@/components/invoices/PaymentsSummaryDialog', () => ({ default: () => null }));
vi.mock('@/components/invoices/InvoiceDetailModal', () => ({ default: () => null }));
vi.mock('@/components/income-expenses/IncomeExpenseForm', () => ({ default: () => null }));
vi.mock('@/components/reports/MissingExpenseSettingsDialog', () => ({ default: () => null }));
vi.mock('@/components/reports/ProfitVerificationBar', () => ({ default: () => null }));
vi.mock('@/components/reports/ProfitReportChecks', () => ({ default: data.summary }));
vi.mock('@/components/reports/ProfitCommissionChecks', () => ({ default: () => null }));
vi.mock('@/components/reports/ProfitPostLockNotice', () => ({ default: () => null }));
vi.mock('@/components/reports/ProfitAlertsMobile', () => ({ default: data.summary }));
vi.mock('@/components/reports/ProfitRowFilters', () => ({ ProfitFilterBar: () => null, ProfitRowSearchInput: () => null }));

afterEach(() => {
  cleanup(); data.pending.clear(); data.lastDay = false; data.summary.mockClear();
  data.cash = false; data.currentInvoice = false;
});

it.each([true, false])('kỳ phân bổ đã có khoản thu hoá đơn, thiếu danh sách vẫn không báo trống hoặc thiếu hoá đơn (điện thoại %s)', phone => {
  data.phone = phone;
  data.currentInvoice = true;
  render(<MemoryRouter><ProfitDistributionReport /></MemoryRouter>);
  const rows = screen.getAllByTestId(phone ? 'profit-mobile-row-income' : 'profit-income-row');
  expect(rows).toHaveLength(2);
  expect(screen.queryByText(/Chưa có hoá đơn tháng này|Trống 30 ngày/)).toBeNull();
});

it.each([true, false])('ngày phiếu tháng 1, thu nợ tháng 12 không thay hoá đơn tháng 1 ở bảng và cảnh báo (điện thoại %s)', phone => {
  data.phone = phone;
  data.cash = true;
  const { rerender } = render(<MemoryRouter><ProfitDistributionReport /></MemoryRouter>);
  const missingGroup = expect.objectContaining({ key: 'room-missing' });
  const panel = (groups: unknown) => expect.objectContaining({ roomReview: expect.objectContaining({ groups }) });
  expect(screen.getByText(/Chưa có hoá đơn tháng này/)).toBeTruthy();
  if (phone) expect(data.summary).toHaveBeenLastCalledWith(panel(expect.arrayContaining([missingGroup])), expect.anything());
  else expect(screen.getByText('Thiếu hoá đơn · 1 phòng')).toBeTruthy();

  data.currentInvoice = true;
  rerender(<MemoryRouter><ProfitDistributionReport /></MemoryRouter>);
  expect(screen.queryByText(/Chưa có hoá đơn tháng này/)).toBeNull();
  if (phone) expect(data.summary).toHaveBeenLastCalledWith(panel(expect.not.arrayContaining([missingGroup])), expect.anything());
  else expect(screen.queryByText('Thiếu hoá đơn · 1 phòng')).toBeNull();
});

it.each([true, false])('bên hoá đơn đã tách cột chỉ có một nhãn chờ đúng hợp đồng, không còn cảnh báo chưa thanh lý (điện thoại %s)', phone => {
  data.phone = phone;
  data.pending.set('old', { roomId: '201', month: '2025-01', kind: 'EARLY_RETURN' });
  data.pending.set('other', { roomId: '202', month: '2025-02', kind: 'FORFEIT' });
  render(<MemoryRouter><ProfitDistributionReport /></MemoryRouter>);
  const label = screen.getByText('Trả Phòng - Trả phòng trước hạn - Chờ Quyết Toán');
  const rows = screen.getAllByTestId(phone ? 'profit-mobile-row-income' : 'profit-income-row');
  expect(rows).toHaveLength(2);
  const invoice = rows.find(row => row.contains(label))!;
  expect(within(invoice).getByText('201')).toBeTruthy();
  expect(within(invoice).getAllByTestId('income-part-cell')).toHaveLength(4);
  expect(screen.queryByText(/chưa thanh lý|Bỏ cọc|Còn hợp đồng/)).toBeNull();
  expect(data.summary).toHaveBeenCalledWith(expect.objectContaining({
    roomReview: phone ? { loading: false, groups: [] } : true,
    roomSummary: expect.objectContaining({ endedUnsettled: 0 }),
  }), expect.anything());
});

it.each([true, false])('trả ngày cuối tháng, chưa thu đồng nào vẫn giữ nợ và hiện lý do chờ (điện thoại %s)', phone => {
  data.phone = phone;
  data.lastDay = true;
  data.pending.set('old', { roomId: '201', month: '2025-01', kind: 'NATURAL_EXPIRY' });
  render(<MemoryRouter><ProfitDistributionReport /></MemoryRouter>);
  const label = screen.getByText('Trả Phòng - Hết hạn hợp đồng - Chờ Quyết Toán');
  const row = screen.getAllByTestId(phone ? 'profit-mobile-row-income' : 'profit-income-row').find(r => r.contains(label))!;
  expect(row.textContent).toContain('Có hoá đơn, chưa thu 320.000 đ — quá hạn');
  expect(row.textContent).not.toMatch(/còn hợp đồng|còn HĐ/i);
  expect(data.summary).toHaveBeenCalledWith(expect.objectContaining({
    roomSummary: expect.objectContaining({ unpaidInvoiceRooms: 1, unpaidInvoiceAmount: 320000, endedUnsettled: 0 }),
  }), expect.anything());
});

it.each([true, false])('đã tách cột vẫn hiện tháng nợ, phòng chưa có hoá đơn và ngày trống (điện thoại %s)', phone => {
  data.phone = phone;
  render(<MemoryRouter><ProfitDistributionReport /></MemoryRouter>);
  const rows = screen.getAllByTestId(phone ? 'profit-mobile-row-income' : 'profit-income-row');
  const receipts = rows.filter(row => within(row).queryAllByTestId('income-part-cell').length === 4);
  expect(receipts).toHaveLength(2);
  for (const row of receipts) expect(within(row).getByText('Thu nợ tháng 11')).toBeTruthy();
  expect(screen.getByText(/Chưa có hoá đơn tháng này/)).toBeTruthy();
  expect(screen.getByText('Trống 30 ngày từ 01/01 — Hết hạn HĐ')).toBeTruthy();
});
