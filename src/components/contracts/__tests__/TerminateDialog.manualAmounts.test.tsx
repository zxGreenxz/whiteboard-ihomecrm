// @vitest-environment jsdom
// Lỗi dựng lại trên TEST 23/11/2026: ở bước quyết toán, số gõ tay ở "Tiền phòng ngày không ở" bị thay bằng số tự tính khi
// con trỏ rời ô ngày, nên hộp xác nhận và phiếu chi dùng số tự tính. Test này chạy hai mục tiền THẬT bên trong hộp Thanh lý
// và dựng tham số RPC bằng đúng hàm của luồng thật, để số gõ tay phải đi nguyên vẹn tới hộp xác nhận và payload.
vi.mock('@/hooks/useRoomTransferElectric', () => { const data: never[] = []; return { useTransferCharges: () => ({data}) }; });
vi.mock('@/hooks/contracts/useContractRenewalPrices', () => ({ useContractRenewalPrices: () => ({ data: spies.history }) }));
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContractWithRelations } from '@/types/contract';
import { buildFinalizeContractExitCaseArgs, type ContractExitCase, type FinalizeContractExitCaseInput } from '@/lib/contractExitCases';

const spies = vi.hoisted(() => ({ finalize: vi.fn(), confirm: vi.fn(), resolve: vi.fn(), rates: vi.fn(), retry: vi.fn(), history: [] as unknown[] }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
// Hồ sơ trả phòng trước hạn trong các bài này: chủ nhà hỗ trợ (không giữ phòng, không phí môi giới).
vi.mock('@/hooks/contracts/useContractExitEarlyTerms', async () => {
  const { exitTermsRow } = await import('./exitEarlyTermsFixture');
  const row = exitTermsRow({ early_reason: 'LANDLORD_AGREEMENT', sale_name: null, broker_fee: 0, hold_until: null, pending_link: false, hold_open: false });
  return {
    useContractExitEarlyTerms: () => ({ data: [row], isPending: false, isError: false, refetch: vi.fn() }),
    useSetContractExitEarlyTerms: () => ({ mutateAsync: vi.fn(), isPending: false }),
    useUpdateContractExitBrokerFee: () => ({ mutateAsync: vi.fn(), isPending: false }),
    useCreateContractExitCommission: () => ({ mutateAsync: vi.fn(), isPending: false }),
  };
});
vi.mock('@/hooks/useContractExitSettlementDrafts', () => ({
  useContractExitSettlementDraft: () => ({ data: null, isPending: false, isError: false, isSuccess: true, isFetching: false, isFetchedAfterMount: true, refetch: vi.fn() }),
  useSaveContractExitSettlementDraft: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useDiscardContractExitSettlementDraft: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock('@/hooks/useContractExitCases', () => ({
  useConfirmContractReturn: () => ({ mutateAsync: spies.confirm, isPending: false }),
  useFinalizeContractExitCase: () => ({ mutateAsync: spies.finalize, isPending: false }),
  useUpdateContractExitKind: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock('@/hooks/useAssetHandovers', async () => (await import('./assetHandoversFixture')).assetHandoverHooks);
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ data: null }) }));
vi.mock('@/hooks/useContracts', () => ({ useUnpaidInvoices: () => ({ data: [], isError: false, isPending: false }) }));
vi.mock('@/hooks/useInvoices', () => ({ useExcessAmount: () => ({ data: 0, isError: false, isPending: false }) }));
vi.mock('@/hooks/useAccounts', () => ({ useAccounts: () => ({ data: [], isSuccess: true }) }));
vi.mock('@/hooks/useReceivingCashbooks', () => ({ useReceivingCashbooks: () => ({ data: { personalCashBook: null } }) }));
vi.mock('@/hooks/useBuildingServices', () => ({ useBuildingServices: spies.rates }));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ selectedOrganizationId: 'e1111111-1111-4111-8111-111111111111' }) }));
vi.mock('@/lib/meter-capture/service', () => ({ resolveMeterBilling: spies.resolve, readLatestApprovedReading: vi.fn(), readActiveElectricMeter: vi.fn() }));
vi.mock('@/components/meter-readings/MeterEvidenceThumb', () => ({ MeterEvidenceThumb: () => null }));
import { TerminateDialog } from '../TerminateDialog';

const ORG = 'e1111111-1111-4111-8111-111111111111';
const contract = { id: 'a1111111-1111-4111-8111-111111111111', updated_at: '2026-09-27T03:00:00.123456+00:00', room_id: 'b1111111-1111-4111-8111-111111111111',
  status: 'TERMINATED', start_date: '2026-01-01', end_date: '2026-12-31', rent_price: 3_100_000, contract_services: [], contract_customers: [],
  total_deposit: 4_000_000, deposit_paid: 4_000_000, room: { building_id: 'f1111111-1111-4111-8111-111111111111' },
} as unknown as ContractWithRelations;
const exitCase = (kind: 'EARLY_RETURN' | 'FORFEIT') => ({ id: 'd1111111-1111-4111-8111-111111111111', current_kind: kind, initial_kind: kind,
  actual_move_out_on: '2026-10-03', version: 2, state: 'PENDING', kind_history: [], return_note: 'Khách trả sớm.' }) as unknown as ContractExitCase;

/** Ô tiền nằm cùng hàng với nhãn của nó. */
const amountOf = (label: string) => within(screen.getByText(label).parentElement as HTMLElement).getByRole('textbox') as HTMLInputElement;
/** Hai ô ngày nằm cùng hàng với chữ dẫn ("Không ở từ" / "Ở từ"). */
const datesOf = (lead: string) => within(screen.getByText(lead).parentElement as HTMLElement).getAllByPlaceholderText('dd/mm/yyyy') as HTMLInputElement[];
const passThrough = (inputs: HTMLInputElement[]) => { for (const input of inputs) { fireEvent.focus(input); fireEvent.blur(input); } };
const rowAmount = (scope: HTMLElement, label: string) => within(scope).getByText(label).parentElement?.querySelector('b')?.textContent;
const settlementOf = (input: FinalizeContractExitCaseInput) =>
  buildFinalizeContractExitCaseArgs(input, ORG).p_settlement as { refund_items?: { kind: string; amount: number }[]; extra_charges: { kind: string; amount: number }[] };
const openSettlement = async (kind: 'EARLY_RETURN' | 'FORFEIT') => {
  render(<TerminateDialog open onOpenChange={vi.fn()} contract={contract} exitCase={exitCase(kind)} />);
  fireEvent.click(screen.getByRole('button', { name: 'Tiếp tục quyết toán' }));
  await waitFor(() => expect(screen.getByRole('button', { name: /Lập hoá đơn & thanh lý/i }).hasAttribute('disabled')).toBe(false));
};

beforeEach(() => { spies.history = []; vi.clearAllMocks(); spies.rates.mockReturnValue({ data: [] }); spies.resolve.mockResolvedValue([]); spies.finalize.mockResolvedValue({ state: 'FINALIZED' }); });
afterEach(cleanup);

it.each(['EARLY_RETURN', 'FORFEIT'] as const)('%s ngày 20/02 trước khi giá mới có hiệu lực 01/03, chia tiền theo giá cũ', async kind => {
  spies.history = [{
    id: 'renewal', status: 'COMPLETED', created_at: '2027-02-05T12:00:00Z', old_end_date: '2027-02-28',
    old_rent_price: 4_500_000, rent_effective_from: '2027-03-01', rent_effective_month: '2027-03',
  }];
  // Chỉ đăng ký điện để số chia theo ngày không gồm tiền nước hoặc phí dịch vụ.
  const renewed = { ...contract, end_date: '2028-02-28', rent_price: 4_700_000, contract_services: [{
    id: 'cs', contract_id: contract.id, service_id: 'electric', unit_price: 3500, initial_reading: 0,
    created_at: '2027-02-05T12:00:00Z', updated_at: '2027-02-05T12:00:00Z',
  }] };
  render(<TerminateDialog open onOpenChange={vi.fn()} contract={renewed}
    exitCase={{ ...exitCase(kind), actual_move_out_on: '2027-02-20' }} />);
  fireEvent.click(screen.getByRole('button', { name: 'Tiếp tục quyết toán' }));
  await waitFor(() => expect(datesOf('Ở từ')[1].value).toBe('20/02/2027'));
  fireEvent.change(datesOf('Ở từ')[0], { target: { value: '01/02/2027' } });
  passThrough(datesOf('Ở từ'));
  await waitFor(() => expect(amountOf('Tiền phòng + Nước + PDV').value).toBe('3.000.000'));
  if (kind === 'EARLY_RETURN') {
    expect(datesOf('Không ở từ').map(input => input.value)).toEqual(['21/02/2027', '28/02/2027']);
    expect(amountOf('Tiền phòng ngày không ở').value).toBe('1.200.000');
  }
});

describe('hộp Thanh lý: số gõ tay đi nguyên vẹn tới hộp xác nhận và payload', () => {
  it('rời phòng: gõ số hoàn và số thu, đi qua các ô ngày, hộp xác nhận và refund_items / extra_charges mang đúng số gõ', async () => {
    await openSettlement('EARLY_RETURN');
    await waitFor(() => expect(datesOf('Không ở từ').map(input => input.value)).toEqual(['04/10/2026', '31/10/2026']));
    expect(amountOf('Tiền phòng ngày không ở').value).not.toBe('500.000');

    fireEvent.change(amountOf('Tiền phòng ngày không ở'), { target: { value: '500000' } });
    passThrough(datesOf('Không ở từ'));
    fireEvent.change(datesOf('Ở từ')[0], { target: { value: '01/10/2026' } });
    fireEvent.change(amountOf('Tiền phòng + Nước + PDV'), { target: { value: '350000' } });
    passThrough(datesOf('Ở từ'));
    passThrough(datesOf('Không ở từ'));
    expect(amountOf('Tiền phòng ngày không ở').value).toBe('500.000');
    expect(amountOf('Tiền phòng + Nước + PDV').value).toBe('350.000');

    fireEvent.click(screen.getByRole('button', { name: /Lập hoá đơn & thanh lý/i }));
    const confirm = await screen.findByRole('alertdialog');
    expect(rowAmount(confirm, 'Hoàn lại khách')).toBe('500.000 đ');
    // Thu thêm = 350.000 gõ tay + 200.000 vệ sinh mặc định.
    expect(rowAmount(confirm, 'Thu thêm')).toBe('550.000 đ');

    fireEvent.click(within(confirm).getByRole('button', { name: 'Xác nhận thanh lý' }));
    await waitFor(() => expect(spies.finalize).toHaveBeenCalledOnce());
    const settlement = settlementOf(spies.finalize.mock.calls[0][0]);
    expect(settlement.refund_items).toEqual([expect.objectContaining({ kind: 'PRORATED_REFUND', amount: 500_000 })]);
    expect(settlement.extra_charges).toEqual([
      expect.objectContaining({ kind: 'PRORATED', amount: 350_000 }), expect.objectContaining({ kind: 'CLEANING', amount: 200_000 })]);
  });

  it('rời phòng: gõ 0 (không hoàn tiền ngày không ở) rồi đi qua ô ngày thì không có khoản hoàn nào được gửi', async () => {
    await openSettlement('EARLY_RETURN');
    await waitFor(() => expect(datesOf('Không ở từ').map(input => input.value)).toEqual(['04/10/2026', '31/10/2026']));
    fireEvent.change(amountOf('Tiền phòng ngày không ở'), { target: { value: '0' } });
    passThrough(datesOf('Không ở từ'));

    fireEvent.click(screen.getByRole('button', { name: /Lập hoá đơn & thanh lý/i }));
    const confirm = await screen.findByRole('alertdialog');
    expect(within(confirm).queryByText('Hoàn lại khách')).toBeNull();
    fireEvent.click(within(confirm).getByRole('button', { name: 'Xác nhận thanh lý' }));
    await waitFor(() => expect(spies.finalize).toHaveBeenCalledOnce());
    expect(settlementOf(spies.finalize.mock.calls[0][0]).refund_items).toEqual([]);
  });

  it('bỏ cọc: số thu gõ tay còn nguyên sau khi đi qua ô ngày, tới hộp xác nhận và extra_charges', async () => {
    await openSettlement('FORFEIT');
    fireEvent.change(datesOf('Ở từ')[0], { target: { value: '01/10/2026' } });
    fireEvent.change(amountOf('Tiền phòng + Nước + PDV'), { target: { value: '350000' } });
    passThrough(datesOf('Ở từ'));

    fireEvent.click(screen.getByRole('button', { name: /Lập hoá đơn & thanh lý/i }));
    const confirm = await screen.findByRole('alertdialog');
    expect(rowAmount(confirm, 'Thu thêm (hoá đơn công nợ riêng)')).toBe('550.000 đ');
    fireEvent.click(within(confirm).getByRole('button', { name: 'Xác nhận thanh lý' }));
    await waitFor(() => expect(spies.finalize).toHaveBeenCalledOnce());
    const settlement = settlementOf(spies.finalize.mock.calls[0][0]);
    expect(settlement.refund_items).toBeUndefined();
    expect(settlement.extra_charges).toEqual([
      expect.objectContaining({ kind: 'PRORATED', amount: 350_000 }), expect.objectContaining({ kind: 'CLEANING', amount: 200_000 })]);
  });
});

it.each(['EARLY_RETURN', 'FORFEIT'] as const)('%s khoá cả lần gửi form khi chưa tải được giá, mở sau khi thử lại', async kind => {
  const data = [{ is_active: true, service_id: 'pdv', service: { fee_type: 'TIEN_PHI_DICH_VU', unit_price: 150_000 } }];
  spies.rates.mockReturnValue({ data: [], error: new Error('offline'), refetch: spies.retry });
  spies.retry.mockImplementation(() => spies.rates.mockReturnValue({ data }));
  const view = () => <TerminateDialog open onOpenChange={vi.fn()} contract={{ ...contract, rent_price: 3_000_000 }} exitCase={{ ...exitCase(kind), actual_move_out_on: '2026-10-10' }} />;
  const root = render(view());
  fireEvent.click(screen.getByRole('button', { name: 'Tiếp tục quyết toán' }));
  const sections = kind === 'FORFEIT' ? 1 : 2;
  expect(await screen.findAllByText('Chưa tải được giá dịch vụ của toà')).toHaveLength(sections);
  expect(screen.queryByText('Toà chưa khai phí dịch vụ.')).toBeNull();
  fireEvent.change(datesOf('Ở từ')[0], { target: { value: '01/10/2026' } });
  passThrough(datesOf('Ở từ'));
  const submit = () => screen.getByRole('button', { name: /Lập hoá đơn & thanh lý/i }) as HTMLButtonElement;
  expect(submit().disabled).toBe(true);
  fireEvent.submit(submit().form!);
  const retry = screen.getAllByRole('button', { name: 'Tải lại' });
  expect(retry).toHaveLength(sections);
  fireEvent.click(retry[sections - 1]);
  expect(spies.retry).toHaveBeenCalledOnce();
  expect(spies.finalize).not.toHaveBeenCalled();
  expect(screen.queryByRole('alertdialog')).toBeNull();
  root.rerender(view());
  await waitFor(() => expect(submit().disabled).toBe(false));
  expect(amountOf('Tiền phòng + Nước + PDV').value).toBe('1.083.333');
  if (kind === 'EARLY_RETURN') expect(amountOf('Tiền phòng ngày không ở').value).toBe('2.275.000');
  fireEvent.click(submit());
  expect(await screen.findByRole('alertdialog')).toBeTruthy();
});

it('không có phí được khai sau khi đã tải thành công, cả hai khung đều nhắc', async () => {
  await openSettlement('EARLY_RETURN');
  expect(screen.getAllByText('Toà chưa khai phí dịch vụ.')).toHaveLength(2);
});
