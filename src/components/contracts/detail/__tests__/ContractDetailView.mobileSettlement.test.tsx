// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import ContractDetailView from '../ContractDetailView';
import type { ContractTerminationInfo } from '@/hooks/contracts/useContractDetailData';
import type { ReactNode } from 'react';

const state = vi.hoisted(() => ({
  contract: { data: { id: 'contract', room: { building_id: 'building', name: 'P01' }, contract_number: 'DEMO', status: 'TERMINATED', start_date: '2026-01-01', end_date: '2026-12-31', contract_customers: [], total_deposit: 2_000, deposit_paid: 2_000, deposit_remaining: 0 }, isLoading: false, isFetching: false, isError: false, error: null as unknown, refetch: vi.fn() },
  invoices: { data: [] as unknown[], isLoading: false, isFetching: false, isError: false },
  outstanding: { data: [] as { id: string; amount_due: number }[], isLoading: false, isFetching: false, isError: false },
  deposits: { data: [], isLoading: false, isFetching: false, isError: false },
  pending: { data: { refund: 0, forfeit: 0, refundVouchers: [] as { id: string; code: string | null }[] }, isLoading: false, isFetching: false, isError: false },
  termination: { data: null as ContractTerminationInfo | null, isLoading: false, isFetching: false, isError: false },
  history: { data: [], isLoading: false, isFetching: false, isError: false },
}));
vi.mock('@tanstack/react-query', async original => ({
  ...await original<typeof import('@tanstack/react-query')>(), useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));
vi.mock('@/hooks/useRoomTransferElectric', () => ({
  useTransferCharges: () => ({ data: !viewport.showElectric ? [] : [{
    id: 'charge', contract_id: 'contract', transfer_date: '2026-02-15', room_name: 'P02',
    previous_reading: 1263, current_reading: 1399, unit_price: 3500, amount: 476000, invoiced: false,
  }] }),
  correctTransferReading: vi.fn(),
}));
const viewport = vi.hoisted(() => ({ mobile: true, showElectric: false }));
vi.mock('@/hooks/use-mobile', () => ({ usePhoneViewport: () => viewport.mobile }));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ selectedOrganizationId: 'org-1' }) }));
vi.mock('@/hooks/useContractCommissionFollowup', () => ({
  useContractCommissionFollowups: () => ({ data: undefined, isError: true, isPending: false, refetch: vi.fn() }),
  useRecordContractCommissionEvent: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock('@/hooks/useCommissionVoucher', () => ({ useRetryCommissionVoucher: () => ({ mutateAsync: vi.fn(), isPending: false }) }));
vi.mock('@/hooks/useMyPermissions', () => ({ useMyPermissions: () => ({ data: {} }) }));
vi.mock('@/hooks/contracts/useContractExitEarlyTerms', () => ({ useContractExitEarlyTerms: () => ({ data: [], isLoading: false, isError: false, refetch: vi.fn() }) }));
vi.mock('@/hooks/useContracts', () => ({ useContract: () => state.contract, useUnpaidInvoices: () => state.outstanding }));
vi.mock('@/hooks/useInvoices', () => ({ useInvoicesLegacy: () => state.invoices }));
vi.mock('@/hooks/useBuildingServices', () => ({ useBuildingServices: () => ({ data: [], isLoading: false }) }));
vi.mock('@/hooks/contracts/useContractDetailData', () => ({
  useContractDepositVouchers: () => state.deposits, useContractPendingTermination: () => state.pending,
  useContractTerminationInfo: () => state.termination, useContractVehicles: () => ({ data: [], isError: false }),
  useContractServices: () => ({ data: [], isError: false, isLoading: false }),
  useContractHistory: () => state.history,
}));
vi.mock('../ContractMobileActions', () => ({ ContractMobileActions: () => <div data-testid="contract-actions" /> }));
vi.mock('../ContractInfoTab', () => ({ ContractInfoTab: () => null }));
vi.mock('../ContractAssetsCard', () => ({ ContractAssetsCard: ({ contract, mobile }: { contract: { id: string }; mobile?: boolean }) => <div data-testid="contract-assets">{contract.id} {mobile ? 'điện thoại' : 'máy tính'}</div> }));
vi.mock('../ContractInvoicesTab', () => ({ ContractInvoicesTab: () => null }));
vi.mock('../ContractPaymentsTab', () => ({ ContractPaymentsTab: () => null }));
vi.mock('../ContractHistoryTab', () => ({ ContractHistoryTab: () => null }));
vi.mock('../desktop/ContractDetailDesktop', () => ({ ContractDetailDesktop: ({ commissionFollowup, assetsCard }: { commissionFollowup: ReactNode; assetsCard: ReactNode }) => <main>{commissionFollowup}{assetsCard}</main> }));
vi.mock('@/components/contracts/RenewDialog', () => ({ RenewDialog: () => null }));
vi.mock('@/components/contracts/TransferRoomDialog', () => ({ TransferRoomDialog: () => null }));
vi.mock('@/components/contracts/TerminateDialog', () => ({ TerminateDialog: () => null }));
vi.mock('@/hooks/useContractExitSettlementDrafts', () => ({ useContractExitSettlementDrafts: () => ({ data: [] }) }));
vi.mock('@/hooks/useContractExitCases', () => ({ useContractExitCases: () => ({
  data: { items: [{ id: 'exit', state: 'FINALIZED', actual_move_out_on: '2026-09-28',
    initial_kind: 'EARLY_RETURN', current_kind: 'EARLY_RETURN', kind_history: [],
    return_note: 'Khách chuyển công tác.\nĐã bàn giao chìa khóa.' }] }, isLoading: false, isError: false,
}) }));
vi.mock('@/components/contracts/ContractReturnStep', () => ({ EXIT_KIND_LABELS: { EARLY_RETURN: 'Trả sớm' } }));
vi.mock('@/components/contracts/ContractMeterBoundaryPanel', () => ({ ContractMeterBoundaryPanel: () => null }));
vi.mock('@/components/contracts/RegisterMoveOutDialog', () => ({ default: () => null }));
vi.mock('@/components/contracts/ContractQRDialog', () => ({ default: () => null }));
vi.mock('@/components/contracts/ContractFormDialog', () => ({ ContractFormDialog: () => null }));
vi.mock('@/components/contracts/PrintContractDialog', () => ({ PrintContractDialog: () => null }));
vi.mock('@/components/contracts/DeleteContractDialog', () => ({ DeleteContractDialog: () => null }));

beforeEach(() => {
  viewport.mobile = true;
  viewport.showElectric = false;
  state.contract.error = null;
  state.invoices.data = [];
  state.outstanding.data = [];
  state.pending.data = { refund: 0, forfeit: 0, refundVouchers: [] };
  for (const query of Object.values(state)) { query.isLoading = false; query.isFetching = false; query.isError = false; }
  state.termination.data = { termination_type: 'MOVE_OUT', actual_move_out_date: '2026-09-28',
    total_deposit: 2_000, total_deductions: 0, outstanding_debt: 0, early_termination_fee: 0,
    refund_amount: 2_000, posted_refund: 2_000, posted_refund_count: 1, posted_refund_codes: ['REFUND'] };
});
afterEach(cleanup);
function show() {
  render(<MemoryRouter><ContractDetailView id="contract" onBack={() => {}} /></MemoryRouter>);
  return within(screen.getByRole('region', { name: 'Trạng thái sau trả phòng' }));
}
it.each([true, false])('giữ cả hai panel không trùng React key khi mobile=%s', mobile => {
  viewport.mobile = mobile;
  const originalError = console.error;
  const isDuplicateKey = (args: unknown[]) => args.some(value => typeof value === 'string' && /same key/.test(value));
  const errors = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    if (!isDuplicateKey(args)) originalError(...args);
  });
  try {
    const view = () => <MemoryRouter><ContractDetailView id="contract" onBack={() => {}} /></MemoryRouter>;
    const { rerender } = render(view());
    rerender(view());
    const commission = screen.getAllByLabelText('Tạo hoa hồng và thưởng Sale');
    const exit = screen.getAllByRole('region', { name: 'Nội dung thanh lý' });
    expect(commission).toHaveLength(1);
    expect(exit).toHaveLength(1);
    expect(exit[0].textContent).toContain('Khách chuyển công tác.\nĐã bàn giao chìa khóa.');
    if (mobile) {
      expect(commission[0].closest('.cdt-app .mbody')).not.toBeNull();
      expect(screen.getByTestId('contract-actions').nextElementSibling).toBe(commission[0]);
      expect(exit[0].closest('.cdt-app .mbody')).toBe(commission[0].closest('.cdt-app .mbody'));
    }
    expect(errors.mock.calls.filter(isDuplicateKey)).toEqual([]);
  } finally {
    errors.mockRestore();
  }
});
it.each([[true, 'điện thoại'], [false, 'máy tính']])('có thẻ tài sản bàn giao khi mobile=%s', (mobile, frame) => {
  viewport.mobile = mobile;
  render(<MemoryRouter><ContractDetailView id="contract" onBack={() => {}} /></MemoryRouter>);
  expect(screen.getByTestId('contract-assets').textContent).toBe(`contract ${frame}`);
  if (!mobile) return;
  fireEvent.click(screen.getByRole('button', { name: 'Hoá đơn' }));
  expect(screen.queryByTestId('contract-assets')).toBeNull();
});
it('đặt nội dung thanh lý bên trong vùng cuộn mobile để không bị màn fullscreen che', () => {
  show();
  const note = screen.getByRole('region', { name: 'Nội dung thanh lý' });
  expect(note.textContent).toContain('Khách chuyển công tác.\nĐã bàn giao chìa khóa.');
  expect(note.closest('.cdt-app .mbody')).not.toBeNull();
});
it('maps actual View reader data and both pending counts into the real mobile status', () => {
  state.outstanding.data = [{ id: 'invoice', amount_due: 1_000 }];
  state.invoices.data = [{ id: 'invoice', status: 'APPROVED', total_amount: 1_000, paid_amount: 0 }];
  state.termination.data!.posted_refund = 0;
  state.pending.data = { refund: 1, forfeit: 2, refundVouchers: [{ id: 'phieu-hoan', code: 'PC-DEMO' }] };
  const status = show();
  expect(status.getByText(/Nợ hoá đơn.*1\.000/)).toBeTruthy();
  expect(status.getByText(/Chưa hoàn khách.*2\.000/)).toBeTruthy();
  expect(status.getByText('Phiếu trả khách chưa chi (1)')).toBeTruthy();
  expect(status.getByRole('link', { name: 'Mở phiếu PC-DEMO' })).toBeTruthy();
  expect(status.getByText('Phiếu bỏ cọc chờ xử lý (2)')).toBeTruthy();
});
it.each(['invoices', 'outstanding', 'deposits', 'pending', 'termination'] as const)('maps %s loading before displaying completion', key => {
  state[key].isLoading = true;
  const status = show();
  expect(status.getByRole('status').textContent).toContain('Đang tải trạng thái thanh lý');
  expect(status.queryByText('Không còn khoản nào treo')).toBeNull();
});
it.each(['invoices', 'outstanding', 'deposits', 'pending', 'termination'] as const)('maps %s reader errors instead of a completed state', key => {
  state[key].isError = true;
  const status = show();
  expect(status.getByRole('alert').textContent).toContain('Không tải được');
  expect(status.queryByText('Không còn khoản nào treo')).toBeNull();
});
it.each(['invoices', 'outstanding', 'deposits', 'pending', 'termination'] as const)('waits for %s refresh even when cached totals are settled', key => {
  state[key].isFetching = true;
  const status = show();
  expect(status.getByRole('status').textContent).toContain('Đang tải trạng thái thanh lý');
  expect(status.queryByText('Không còn khoản nào treo')).toBeNull();
});
it('preserves missing termination information through View and mobile', () => {
  state.termination.data = null;
  const status = show();
  expect(status.getByText('Chưa chốt quyết toán')).toBeTruthy();
  expect(status.queryByText('Không còn khoản nào treo')).toBeNull();
});
it('keeps a loaded settlement status available when unrelated history fails', () => {
  state.history.isError = true;
  expect(show().getByText('Không còn khoản nào treo')).toBeTruthy();
});
it.each([true, false])('keeps commission read failures visible in the %s mobile detail branch', mobile => {
  viewport.mobile = mobile;
  render(<MemoryRouter><ContractDetailView id="contract" onBack={() => {}} /></MemoryRouter>);
  const panel = screen.getByLabelText('Tạo hoa hồng và thưởng Sale');
  expect(within(panel).getByRole('alert').textContent).toContain('Không tải được');
  expect(within(panel).getByRole('button', { name: 'Tạo phiếu hoa hồng' }).parentElement?.nextElementSibling).toBe(within(panel).getByRole('alert'));
  if (mobile) expect(panel.closest('.mbody')).toBeTruthy();
});

it.each([true, false])('hides cached contract data after permission is revoked on mobile=%s', async mobile => {
 viewport.mobile=mobile;state.contract.isError=true;state.contract.error={code:'42501',message:'permission denied'};
 render(<MemoryRouter><ContractDetailView id="contract" onBack={()=>{}} /></MemoryRouter>);
 expect(screen.getByText('Chưa tải được thông tin hợp đồng.')).toBeTruthy();
 expect(screen.queryByText('DEMO')).toBeNull();
 expect(screen.queryByRole('region',{name:'Nội dung thanh lý'})).toBeNull();
 fireEvent.click(screen.getByRole('button',{name:'Tải lại'}));
 await waitFor(()=>expect(state.contract.refetch).toHaveBeenCalled());
});
it('shows history read errors in its mobile tab without inventing an empty history',()=>{
 state.history.isError=true;
 show();fireEvent.click(screen.getByRole('button',{name:'Lịch sử'}));
 expect(screen.getByText('Chưa tải được lịch sử hợp đồng.')).toBeTruthy();
});

it.each([true, false])('hiện điện phòng cũ trong chi tiết, điện thoại = %s', mobile => {
  viewport.mobile = mobile;
  viewport.showElectric = true;
  render(<MemoryRouter><ContractDetailView id="contract" onBack={() => {}} /></MemoryRouter>);
  const card = screen.getByRole('region', { name: 'Điện phòng cũ' });
  expect(card.textContent).toContain('P02');
  expect(card.textContent).toContain('476.000 đ · Chờ lập hóa đơn');
});

it.each([true,false])('mở đường dẫn của hợp đồng đã huỷ, chỉ còn nút quay lại, mobile=%s', mobile=>{
  const saved = state.contract.data;
  viewport.mobile = mobile;
  const deleted_at = '2026-12-26T02:35:00Z';
  const cancelled = { ...saved, status:'ACTIVE', deleted_at,
    cancellation:{cancelled_at:deleted_at, cancelled_by:'Người huỷ mẫu'} };
  state.contract.data = cancelled;
  try {
    const onBack = vi.fn();
    render(<MemoryRouter><ContractDetailView id="contract" onBack={onBack} /></MemoryRouter>);
    expect(screen.getByText('Hợp đồng đã huỷ vì lập nhầm')).toBeTruthy();
    expect(screen.getByText('Người huỷ Người huỷ mẫu')).toBeTruthy();
    expect(screen.getByText(/09:35.*26\/12\/2026/)).toBeTruthy();
    expect(screen.getAllByRole('button')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button',{name:'Quay lại danh sách'}));
    expect(onBack).toHaveBeenCalledOnce();
  } finally { state.contract.data = saved; }
});

it.each([
  [null, 'Hợp đồng đã xoá'],
  [undefined, 'Hợp đồng đã xoá hoặc đã huỷ'],
] as const)('hợp đồng ACTIVE đã xoá, thông tin huỷ %s hiện %s', (cancellation, title) => {
  const saved = state.contract.data;
  const deleted = { ...saved, status: 'ACTIVE', deleted_at: '2026-12-26T02:35:00Z', cancellation };
  state.contract.data = deleted;
  try {
    render(<MemoryRouter><ContractDetailView id="contract" onBack={() => {}} /></MemoryRouter>);
    expect(screen.getByRole('heading', { name: title })).toBeTruthy();
    expect(screen.queryByText('Hợp đồng đã huỷ vì lập nhầm')).toBeNull();
    expect(screen.queryByText(/^Người huỷ /)).toBeNull();
    expect(screen.getAllByRole('button')).toHaveLength(1);
  } finally { state.contract.data = saved; }
});
