// @vitest-environment jsdom
const transfers = vi.hoisted(() => ({ data: [] as unknown[] }));
vi.mock('@/hooks/useRoomTransferElectric', () => ({ useTransferCharges: () => transfers }));
vi.mock('@/hooks/contracts/useContractRenewalPrices', () => { const data: never[] = []; return { useContractRenewalPrices: () => ({ data }) }; });
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContractWithRelations } from '@/types/contract';
import type { ContractExitCase } from '@/lib/contractExitCases';
import type { ExitSettlementDraft, ExtraChargesDraft, RefundItemsDraft } from '@/lib/contractExitSettlementDrafts';

const spies = vi.hoisted(() => ({ finalize: vi.fn(), save: vi.fn(), discard: vi.fn(), refetch: vi.fn(), extraProps: [] as Record<string, unknown>[], refundProps: [] as Record<string, unknown>[] }));
const drafts = vi.hoisted(() => ({ data: null as ExitSettlementDraft | null, isPending: false, isError: false }));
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
vi.mock('@/hooks/useContractExitCases', () => ({
  useConfirmContractReturn: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useFinalizeContractExitCase: () => ({ mutateAsync: spies.finalize, isPending: false }),
  useUpdateContractExitKind: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock('@/hooks/useContractExitSettlementDrafts', () => ({
  useContractExitSettlementDraft: () => ({ data: drafts.data, isPending: drafts.isPending, isError: drafts.isError, isSuccess: !drafts.isPending && !drafts.isError,
    isFetching: false, isFetchedAfterMount: !drafts.isPending, refetch: spies.refetch }),
  useSaveContractExitSettlementDraft: () => ({ mutateAsync: spies.save, isPending: false }),
  useDiscardContractExitSettlementDraft: () => ({ mutateAsync: spies.discard, isPending: false }),
}));
vi.mock('@/hooks/useAssetHandovers', async () => (await import('./assetHandoversFixture')).assetHandoverHooks);
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ data: null }) }));
const debts = vi.hoisted(() => ({ data: [] as { id: string; amount_due: number; total_amount: number }[] }));
vi.mock('@/hooks/useContracts', () => ({ useUnpaidInvoices: () => ({ ...debts, isError: false, isPending: false }) }));
vi.mock('@/hooks/useInvoices', () => ({ useExcessAmount: () => ({ data: 0, isError: false, isPending: false }) }));
const accounts = vi.hoisted(() => ({
  data: [] as { id: string; name: string; is_virtual: boolean; stopped_at?: string }[] | undefined,
  isSuccess: false, isError: false,
}));
const receiving = vi.hoisted(() => ({ data: { personalCashBook: null as { id: string; name: string } | null } }));
vi.mock('@/hooks/useReceivingCashbooks', () => ({ useReceivingCashbooks: () => receiving }));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ selectedOrganizationId: 'org' }) }));
vi.mock('@/hooks/useAccounts', () => ({ useAccounts: () => accounts }));
const extra: ExtraChargesDraft = { fromDate: '2026-10-01', toDate: '2026-10-03', proratedAmount: 300_000, proratedTouched: true, cleaningAmount: 150_000,
  customRows: [{ name: 'Sửa khoá', amount: 80_000 }], meter: { meterId: '11111111-1111-4111-8111-000000000004', currentReading: 3950 } };
const refund: RefundItemsDraft = { fromDate: '2026-10-04', toDate: '2026-10-31', proratedAmount: 3_948_000, proratedTouched: false, customRows: [] };
vi.mock('../TerminationExtraCharges', async () => {
  const React = await import('react');
  return { TerminationExtraCharges: (props: { onValidityChange?: (valid: boolean) => void; onDraftChange?: (draft: ExtraChargesDraft) => void }) => {
    spies.extraProps.push(props as Record<string, unknown>);
    React.useEffect(() => { props.onValidityChange?.(true); }, [props.onValidityChange]);
    return <button type="button" onClick={() => props.onDraftChange?.(extra)}>gõ khoản thu thêm</button>;
  } };
});
vi.mock('../TerminationRefundItems', () => ({ TerminationRefundItems: (props: { onDraftChange?: (draft: RefundItemsDraft) => void }) => {
  spies.refundProps.push(props as Record<string, unknown>);
  return <button type="button" onClick={() => props.onDraftChange?.(refund)}>gõ khoản hoàn</button>;
} }));
import { toast } from 'sonner';
import { TerminateDialog } from '../TerminateDialog';

const contract = { id: 'a1111111-1111-4111-8111-111111111111', updated_at: '2026-09-27T03:00:00.123456+00:00', room_id: 'b1111111-1111-4111-8111-111111111111',
  status: 'TERMINATED', start_date: '2026-01-01', end_date: '2026-12-31', contract_customers: [], total_deposit: 4_000_000, deposit_paid: 4_000_000,
} as unknown as ContractWithRelations;
const caseId = 'd1111111-1111-4111-8111-111111111111';
const exitCase = { id: caseId, current_kind: 'EARLY_RETURN', initial_kind: 'EARLY_RETURN', actual_move_out_on: '2026-10-03', version: 2, state: 'PENDING',
  kind_history: [], return_note: 'Khách trả sớm.' } as unknown as ContractExitCase;
const saved = (payload: ExitSettlementDraft['payload'], version = 3): ExitSettlementDraft =>
  ({ caseId, version, updatedAt: '2026-10-30T03:45:00Z', updatedByName: 'Người A', payload });
const lastExtra = () => spies.extraProps[spies.extraProps.length - 1];
const lastRefund = () => spies.refundProps[spies.refundProps.length - 1];
beforeEach(() => {
  debts.data = [];
  accounts.isError = false;
  receiving.data.personalCashBook = null;
  transfers.data = [];
  vi.clearAllMocks(); spies.extraProps.length = 0; spies.refundProps.length = 0; drafts.data = null; drafts.isPending = false; drafts.isError = false; accounts.data = []; accounts.isSuccess = false;
  spies.save.mockImplementation(async (input: { payload: unknown }) => saved(input.payload as ExitSettlementDraft['payload']));
});
afterEach(cleanup);

describe('sổ nhận tiền khách trả thêm', () => {
  beforeEach(() => { vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} }); });
  afterEach(() => { vi.unstubAllGlobals(); });
  const tm = { id: '31111111-1111-4111-8111-111111111111', name: 'Két riêng người thu', is_virtual: false };
  const khac = { id: '41111111-1111-4111-8111-111111111111', name: 'Két khác', is_virtual: false };
  const dialog = () => <TerminateDialog open onOpenChange={vi.fn()} contract={contract} exitCase={exitCase} resumeDraft />;
  const tiep = () => screen.getByRole('button', { name: /Lập hoá đơn & thanh lý/i });
  const mo = (chon = '', mode: 'PAID' | 'DEBT' = 'PAID') => {
    debts.data = [{ id: 'mau', total_amount: 4_520_000, amount_due: 4_520_000 }];
    accounts.isSuccess = !accounts.isError;
    drafts.data = saved({ schema: 1, kind: 'EARLY_RETURN', changeReason: '', extra: null, refund: null,
      moveOut: { depositRefund: 4_000_000, excessRent: 0, notes: '', shortfallMode: mode, receiptAccountId: chon } });
    spies.finalize.mockResolvedValue({ state: 'FINALIZED' });
    return render(dialog());
  };
  it.each([['riêng', '', tm], ['đã chọn', khac.id, khac]] as const)('hiện và gửi đúng sổ %s', async (_, chon, so) => {
    accounts.data = [khac, tm];
    receiving.data.personalCashBook = tm;
    mo(chon);
    expect((await screen.findByRole('combobox', { name: 'Sổ nhận tiền' })).textContent).toContain(so.name);
    fireEvent.click(tiep());
    expect((await screen.findByRole('alertdialog')).textContent).toContain(so.name);
    fireEvent.click(screen.getByRole('button', { name: 'Xác nhận thanh lý' }));
    await waitFor(() => expect(spies.finalize).toHaveBeenCalledOnce());
    expect(spies.finalize.mock.calls[0][0].settlement).toMatchObject({ shortfallMode: 'PAID', receiptAccountId: so.id });
  });
  it('không tự đoán sổ theo tên và không dùng sổ đã ngưng, vẫn cho ghi nợ', async () => {
    accounts.data = [{ ...khac, name: 'Toà nhà Thu' }, { ...tm, stopped_at: '2026-10-01' }];
    receiving.data.personalCashBook = tm;
    mo();
    expect(await screen.findByText('Chọn sổ nhận tiền trước khi thanh lý.')).toBeTruthy();
    expect(tiep()).toHaveProperty('disabled', true);
    fireEvent.click(screen.getByRole('radio', { name: /Ghi nợ/ }));
    fireEvent.click(tiep());
    fireEvent.click(await screen.findByRole('button', { name: 'Xác nhận thanh lý' }));
    await waitFor(() => expect(spies.finalize).toHaveBeenCalledOnce());
    expect(spies.finalize.mock.calls[0][0].settlement).toMatchObject({ shortfallMode: 'DEBT', receiptAccountId: null });
  });
  it.each([
    ['không có sổ', false, 'Chưa có sổ nhận tiền nào để chọn. Chọn «Ghi nợ», hoặc nhờ chủ công ty cài sổ nhận tiền.'],
    ['lỗi tải sổ lần đầu', true, 'Chưa tải được danh sách sổ. Đóng hộp này rồi mở lại, hoặc chọn «Ghi nợ».'],
  ] as const)('%s thì chỉ cách xử lý và vẫn cho ghi nợ', async (_, isError, message) => {
    accounts.data = isError ? undefined : [];
    accounts.isError = isError;
    mo();
    expect(await screen.findByText(message)).toBeTruthy();
    expect(tiep()).toHaveProperty('disabled', true);
    fireEvent.click(screen.getByRole('radio', { name: /^Ghi nợ/ }));
    expect(screen.queryByText(message)).toBeNull();
    expect(tiep()).toHaveProperty('disabled', false);
    expect(spies.finalize).not.toHaveBeenCalled();
  });
  it('lỗi tải lại vẫn cho thanh lý vào đúng sổ còn trong danh sách', async () => {
    accounts.data = [tm, khac];
    receiving.data.personalCashBook = tm;
    const view = mo(khac.id);
    expect((await screen.findByRole('combobox', { name: 'Sổ nhận tiền' })).textContent).toContain(khac.name);
    accounts.isSuccess = false;
    accounts.isError = true;
    view.rerender(dialog());
    expect(screen.queryByText(/Chưa tải được danh sách sổ/)).toBeNull();
    expect(tiep()).toHaveProperty('disabled', false);
    fireEvent.click(tiep());
    expect((await screen.findByRole('alertdialog')).textContent).toContain(khac.name);
    fireEvent.click(screen.getByRole('button', { name: 'Xác nhận thanh lý' }));
    await waitFor(() => expect(spies.finalize).toHaveBeenCalledOnce());
    expect(spies.finalize.mock.calls[0][0].settlement).toMatchObject({ shortfallMode: 'PAID', receiptAccountId: khac.id });
  });
  it('sổ mặc định đổi lúc đang xác nhận thì không ghi tiền vào sổ khác', async () => {
    accounts.data = [tm, khac];
    receiving.data.personalCashBook = tm;
    const view = mo();
    await screen.findByRole('combobox', { name: 'Sổ nhận tiền' });
    fireEvent.click(tiep());
    await screen.findByRole('alertdialog');
    receiving.data.personalCashBook = khac;
    view.rerender(dialog());
    expect(await screen.findByText('Sổ đã đổi. Quay lại chọn lại sổ.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Xác nhận thanh lý' })).toHaveProperty('disabled', true);
    expect(spies.finalize).not.toHaveBeenCalled();
  });
});


describe('lưu nháp ở bước quyết toán', () => {
  it.each([
    ['1,5tr', 2_500_000], ['4tr', 2_500_000], ['abc', 2_500_000], ['1500000', 1_500_000],
  ] as const)('gõ từng phím %s rồi mở nháp và chốt theo số hợp lệ', async (input, expected) => {
    const view = render(<TerminateDialog open onOpenChange={vi.fn()} contract={contract} exitCase={exitCase} />);
    fireEvent.click(screen.getByRole('button', { name: 'Tiếp tục quyết toán' }));
    const amount = screen.getByLabelText('Tiền cọc hoàn trả');
    fireEvent.focus(amount);
    fireEvent.change(amount, { target: { value: '2500000' } });
    fireEvent.blur(amount);
    fireEvent.focus(amount);
    for (let n = 1; n <= input.length; n++) fireEvent.change(amount, { target: { value: input.slice(0, n) } });
    if (input !== '1500000') expect(amount.getAttribute('aria-invalid')).toBe('true');
    fireEvent.blur(amount);
    fireEvent.change(screen.getByPlaceholderText('Ghi chú thanh lý...'), { target: { value: 'Kiểm tra lại tiền hoàn' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu nháp' }));
    await waitFor(() => expect(spies.save).toHaveBeenCalledOnce());
    expect(spies.save.mock.calls[0][0].payload.moveOut).toMatchObject({
      depositRefund: expected, depositRefundTouched: true, notes: 'Kiểm tra lại tiền hoàn',
    });
    expect(spies.finalize).not.toHaveBeenCalled();
    view.unmount();
    drafts.data = saved(spies.save.mock.calls[0][0].payload);
    spies.finalize.mockResolvedValue({ state: 'FINALIZED' });
    render(<TerminateDialog open onOpenChange={vi.fn()} contract={contract} exitCase={exitCase} resumeDraft />);
    expect(await screen.findByLabelText('Tiền cọc hoàn trả')).toHaveProperty('value', expected.toLocaleString('vi-VN'));
    expect(screen.getByTestId('deposit-retained-line').textContent).toContain((4_000_000 - expected).toLocaleString('vi-VN') + 'đ');
    fireEvent.click(screen.getByRole('button', { name: /Lập hoá đơn & thanh lý/i }));
    fireEvent.click(await screen.findByRole('button', { name: 'Xác nhận thanh lý' }));
    await waitFor(() => expect(spies.finalize).toHaveBeenCalledOnce());
    expect(spies.finalize.mock.calls[0][0].settlement).toMatchObject({
      depositRefund: 4_000_000,
      extraCharges: [expect.objectContaining({ kind: 'DEPOSIT_RETAINED', amount: 4_000_000 - expected })],
    });
  });

  it.each(['EARLY_RETURN', 'FORFEIT'] as const)('chỉ đưa điện của hoá đơn sẽ huỷ vào thu thêm khi bỏ cọc (%s)', async kind => {
    const charge = { contract_id: contract.id, room_name: 'P1', previous_reading: 1263, current_reading: 1399,
      amount: 476000, invoiced: true, cancelled_on_forfeit: true };
    transfers.data = [
      { ...charge, id: 'chua-thu' },
      { ...charge, id: 'da-thu-mot-phan', cancelled_on_forfeit: false },
      { ...charge, id: 'dang-cho', invoiced: false, cancelled_on_forfeit: false },
    ];
    drafts.data = saved({ schema: 1, kind, changeReason: 'Khách báo trả phòng', extra: null, refund: null, moveOut: null });
    render(<TerminateDialog open onOpenChange={vi.fn()} contract={contract} exitCase={exitCase} resumeDraft />);
    await screen.findByRole('button', { name: 'gõ khoản thu thêm' });
    const waiting = { amount: 476000, room_transfer_electric_charge_id: 'dang-cho' };
    expect(lastExtra().suggestedRows).toMatchObject(kind === 'FORFEIT'
      ? [{ amount: 476000, room_transfer_electric_charge_id: 'chua-thu' }, waiting] : [waiting]);
  });

  it('lưu đủ loại, cọc hoàn, khoản thu/hoàn và ghi chú; không quyết toán; hồ sơ vẫn chờ', async () => {
    const close = vi.fn();
    render(<TerminateDialog open onOpenChange={close} contract={contract} exitCase={exitCase} />);
    fireEvent.click(screen.getByRole('button', { name: 'Tiếp tục quyết toán' }));
    fireEvent.click(screen.getByRole('button', { name: 'gõ khoản thu thêm' }));
    fireEvent.click(screen.getByRole('button', { name: 'gõ khoản hoàn' }));
    fireEvent.change(screen.getByPlaceholderText('Ghi chú thanh lý...'), { target: { value: 'Khách hẹn chuyển khoản tối nay' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu nháp' }));
    await waitFor(() => expect(close).toHaveBeenCalledWith(false));
    expect(spies.save).toHaveBeenCalledWith({ caseId, expectedVersion: null, payload: { schema: 1, kind: 'EARLY_RETURN', changeReason: '', extra, refund,
      moveOut: { depositRefund: 4_000_000, depositRefundTouched: false, excessRent: 0, notes: 'Khách hẹn chuyển khoản tối nay', shortfallMode: 'PAID', receiptAccountId: '' } } });
    expect(spies.finalize).not.toHaveBeenCalled();
  });

  it('mở bản nháp bỏ cọc: vào thẳng bước quyết toán, điền lại khoản thu thêm, điện không bắt buộc; lưu tiếp ghi đè đúng version', async () => {
    drafts.data = saved({ schema: 1, kind: 'FORFEIT', changeReason: 'Khách báo bỏ cọc', extra, refund: null, moveOut: null });
    render(<TerminateDialog open onOpenChange={vi.fn()} contract={contract} exitCase={exitCase} resumeDraft />);
    await waitFor(() => expect(screen.getByText('Quyết toán — Khách bỏ cọc')).toBeTruthy());
    expect(screen.getByTestId('exit-draft-banner').textContent).toContain('Đang mở bản nháp lưu lúc');
    expect(screen.getByTestId('exit-draft-banner').textContent).toContain('bởi Người A');
    expect(lastExtra()).toMatchObject({ initialDraft: extra, meterOptional: true });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu nháp' }));
    await waitFor(() => expect(spies.save).toHaveBeenCalledOnce());
    expect(spies.save.mock.calls[0][0]).toMatchObject({ expectedVersion: 3, payload: { kind: 'FORFEIT', changeReason: 'Khách báo bỏ cọc', extra } });
  });

  it('mở bản nháp rời phòng: cọc hoàn, ghi chú và khoản hoàn hiện đúng số đã lưu', async () => {
    drafts.data = saved({ schema: 1, kind: 'EARLY_RETURN', changeReason: '', extra, refund,
      moveOut: { depositRefund: 3_000_000, excessRent: 0, notes: 'Đã trừ tiền vệ sinh', shortfallMode: 'DEBT', receiptAccountId: '' } });
    render(<TerminateDialog open onOpenChange={vi.fn()} contract={contract} exitCase={exitCase} resumeDraft />);
    await waitFor(() => expect(screen.getByText('Quyết toán — Khách rời phòng')).toBeTruthy());
    expect((screen.getByPlaceholderText('Ghi chú thanh lý...') as HTMLTextAreaElement).value).toBe('Đã trừ tiền vệ sinh');
    expect((screen.getByLabelText('Tiền cọc hoàn trả') as HTMLInputElement).value).toBe('3.000.000');
    expect(screen.getByText(/Nháp cũ ghi hoàn/)).toBeTruthy();
    expect(screen.queryByTestId('deposit-retained-line')).toBeNull();
    const submit = screen.getByRole('button', { name: /Lập hoá đơn & thanh lý/i });
    expect(submit).toHaveProperty('disabled', true);
    fireEvent.submit(submit.closest('form')!);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Giữ số của nháp' }));
    expect(submit).toHaveProperty('disabled', false);
    expect(screen.getByTestId('deposit-retained-line').textContent).toContain('Cọc giữ lại theo thoả thuận: 1.000.000đ');
    expect(lastExtra()).toMatchObject({ initialDraft: extra });
    expect(lastExtra().meterOptional).toBeFalsy();
    expect(lastRefund()).toMatchObject({ initialDraft: refund });
  });

  it('bỏ sổ trong nháp khi người mở không thấy, giữ sổ họ còn được chọn', async () => {
    const book = 'a2222222-2222-4222-8222-222222222222';
    const moveOut = { depositRefund: 0, excessRent: 0, notes: '', shortfallMode: 'PAID' as const, receiptAccountId: book };
    drafts.data = saved({ schema: 1, kind: 'EARLY_RETURN', changeReason: '', extra: null, refund: null, moveOut });
    accounts.isSuccess = true;
    const view = render(<TerminateDialog open onOpenChange={vi.fn()} contract={contract} exitCase={exitCase} resumeDraft />);
    await waitFor(() => expect(screen.getByText('Quyết toán — Khách rời phòng')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Lưu nháp' }));
    await waitFor(() => expect(spies.save).toHaveBeenCalledOnce());
    expect(spies.save.mock.calls[0][0].payload.moveOut.receiptAccountId).toBe('');
    view.unmount(); spies.save.mockClear();
    accounts.data = [{ id: book, name: 'Sổ thu toà', is_virtual: false }];
    render(<TerminateDialog open onOpenChange={vi.fn()} contract={contract} exitCase={exitCase} resumeDraft />);
    await waitFor(() => expect(screen.getByText('Quyết toán — Khách rời phòng')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Lưu nháp' }));
    await waitFor(() => expect(spies.save).toHaveBeenCalledOnce());
    expect(spies.save.mock.calls[0][0].payload.moveOut.receiptAccountId).toBe(book);
  });

  it('nháp đổi loại mà thiếu lý do thì dừng ở bước 1 để nhập lý do', async () => {
    drafts.data = saved({ schema: 1, kind: 'FORFEIT', changeReason: '', extra: null, refund: null, moveOut: null });
    render(<TerminateDialog open onOpenChange={vi.fn()} contract={contract} exitCase={exitCase} resumeDraft />);
    await waitFor(() => expect(screen.getByLabelText(/Lý do đổi loại thanh lý/)).toBeTruthy());
    expect((screen.getByLabelText('Bỏ cọc') as HTMLInputElement).checked).toBe(true);
  });

  it('chờ đọc nháp xong mới hiện form, không cho điền vào form trống rồi bị ghi đè', () => {
    drafts.isPending = true;
    render(<TerminateDialog open onOpenChange={vi.fn()} contract={contract} exitCase={exitCase} resumeDraft />);
    expect(screen.queryByRole('button', { name: 'Tiếp tục quyết toán' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Lưu nháp' })).toBeNull();
  });

  it('quay lại bước 1 rồi tiếp tục vẫn giữ số đang điền', async () => {
    render(<TerminateDialog open onOpenChange={vi.fn()} contract={contract} exitCase={exitCase} />);
    fireEvent.click(screen.getByRole('button', { name: 'Tiếp tục quyết toán' }));
    fireEvent.click(screen.getByRole('button', { name: 'gõ khoản thu thêm' }));
    fireEvent.change(screen.getByPlaceholderText('Ghi chú thanh lý...'), { target: { value: 'Giữ lại' } });
    fireEvent.click(screen.getByRole('button', { name: 'Quay lại' }));
    fireEvent.click(screen.getByRole('button', { name: 'Tiếp tục quyết toán' }));
    expect((screen.getByPlaceholderText('Ghi chú thanh lý...') as HTMLTextAreaElement).value).toBe('Giữ lại');
    expect(lastExtra()).toMatchObject({ initialDraft: extra });
  });

  it('người khác vừa lưu (PT409): hỏi ghi đè, ghi đè dùng version mới nhất', async () => {
    spies.save.mockRejectedValueOnce({ code: 'PT409', message: 'Settlement draft changed; reload' });
    spies.refetch.mockImplementation(async () => { drafts.data = { ...saved(null, 5), updatedByName: 'Người B' }; });
    const close = vi.fn();
    render(<TerminateDialog open onOpenChange={close} contract={contract} exitCase={exitCase} />);
    fireEvent.click(screen.getByRole('button', { name: 'Tiếp tục quyết toán' }));
    fireEvent.click(screen.getByRole('button', { name: 'Lưu nháp' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain('bởi Người B');
    expect(close).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Ghi đè nháp' }));
    await waitFor(() => expect(spies.save).toHaveBeenCalledTimes(2));
    expect(spies.save.mock.calls[1][0]).toMatchObject({ expectedVersion: 5 });
    await waitFor(() => expect(close).toHaveBeenCalledWith(false));
  });

  it('bấm Quyết toán (mở mới) khi đã có nháp: báo sẽ thay bản đó, form trống, lưu dùng version nháp đang có', async () => {
    drafts.data = saved({ schema: 1, kind: 'FORFEIT', changeReason: 'x', extra, refund: null, moveOut: null }, 2);
    render(<TerminateDialog open onOpenChange={vi.fn()} contract={contract} exitCase={exitCase} />);
    expect(screen.getByTestId('exit-draft-banner').textContent).toContain('Bấm Lưu nháp sẽ thay bản đó');
    fireEvent.click(screen.getByRole('button', { name: 'Tiếp tục quyết toán' }));
    expect(screen.getByText('Quyết toán — Khách rời phòng')).toBeTruthy();
    expect(lastExtra().initialDraft).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Lưu nháp' }));
    await waitFor(() => expect(spies.save).toHaveBeenCalledOnce());
    expect(spies.save.mock.calls[0][0]).toMatchObject({ expectedVersion: 2, payload: { kind: 'EARLY_RETURN', extra: null } });
  });

  it('bỏ nháp phải xác nhận rồi bỏ đúng bản đang hiện; hộp thoại vẫn mở, số đang điền còn, lưu lại là tạo nháp mới', async () => {
    drafts.data = saved({ schema: 1, kind: 'EARLY_RETURN', changeReason: '', extra: null, refund: null, moveOut: null }, 4);
    spies.discard.mockImplementation(async () => { drafts.data = null; });
    const close = vi.fn();
    render(<TerminateDialog open onOpenChange={close} contract={contract} exitCase={exitCase} resumeDraft />);
    await waitFor(() => expect(screen.getByText('Quyết toán — Khách rời phòng')).toBeTruthy());
    fireEvent.change(screen.getByPlaceholderText('Ghi chú thanh lý...'), { target: { value: 'Còn giữ sau khi bỏ nháp' } });
    fireEvent.click(within(screen.getByTestId('exit-draft-banner')).getByRole('button', { name: 'Bỏ nháp' }));
    expect(spies.discard).not.toHaveBeenCalled();
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Bỏ nháp' }));
    await waitFor(() => expect(spies.discard).toHaveBeenCalledWith({ caseId, expectedVersion: 4 }));
    await waitFor(() => expect(screen.queryByTestId('exit-draft-banner')).toBeNull());
    expect(close).not.toHaveBeenCalled();
    expect(screen.queryByText(/Bản nháp không còn/)).toBeNull();
    expect((screen.getByPlaceholderText('Ghi chú thanh lý...') as HTMLTextAreaElement).value).toBe('Còn giữ sau khi bỏ nháp');
    fireEvent.click(screen.getByRole('button', { name: 'Lưu nháp' }));
    await waitFor(() => expect(spies.save).toHaveBeenCalledOnce());
    expect(spies.save.mock.calls[0][0]).toMatchObject({ expectedVersion: null, payload: { moveOut: { notes: 'Còn giữ sau khi bỏ nháp' } } });
  });

  it('mất phản hồi lúc bỏ nháp: dặn xem khung bản nháp còn không, không nói như lúc lưu nháp', async () => {
    drafts.data = saved({ schema: 1, kind: 'EARLY_RETURN', changeReason: '', extra: null, refund: null, moveOut: null }, 4);
    spies.discard.mockRejectedValueOnce({ message: 'TypeError: Load failed', details: '', hint: '', code: '' });
    render(<TerminateDialog open onOpenChange={vi.fn()} contract={contract} exitCase={exitCase} resumeDraft />);
    await waitFor(() => expect(screen.getByText('Quyết toán — Khách rời phòng')).toBeTruthy());
    fireEvent.click(within(screen.getByTestId('exit-draft-banner')).getByRole('button', { name: 'Bỏ nháp' }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Bỏ nháp' }));
    await waitFor(() => expect(vi.mocked(toast.error)).toHaveBeenCalledWith(expect.stringMatching(/^Chưa rõ đã bỏ bản nháp hay chưa/)));
    spies.save.mockRejectedValueOnce({ message: 'TypeError: Load failed', details: '', hint: '', code: '' });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu nháp' }));
    await waitFor(() => expect(vi.mocked(toast.error)).toHaveBeenLastCalledWith(expect.stringMatching(/^Chưa rõ đã lưu nháp hay chưa/)));
  });

  it('người khác lưu sau khi mình mở (dữ liệu sống đổi): vẫn lưu theo version form đang dựa vào để máy chủ báo xung đột', async () => {
    drafts.data = saved({ schema: 1, kind: 'EARLY_RETURN', changeReason: '', extra: null, refund: null, moveOut: null }, 2);
    const view = render(<TerminateDialog open onOpenChange={vi.fn()} contract={contract} exitCase={exitCase} />);
    fireEvent.click(screen.getByRole('button', { name: 'Tiếp tục quyết toán' }));
    drafts.data = { ...saved(null, 9), updatedByName: 'Người B' };
    view.rerender(<TerminateDialog open onOpenChange={vi.fn()} contract={contract} exitCase={exitCase} />);
    fireEvent.click(screen.getByRole('button', { name: 'Lưu nháp' }));
    await waitFor(() => expect(spies.save).toHaveBeenCalledOnce());
    expect(spies.save.mock.calls[0][0]).toMatchObject({ expectedVersion: 2 });
  });

  it('đổi từ rời phòng sang bỏ cọc: mở form bỏ cọc mới, nháp bỏ cọc không mang cọc hoàn / hoàn lại khách', async () => {
    drafts.data = saved({ schema: 1, kind: 'EARLY_RETURN', changeReason: '', extra, refund,
      moveOut: { depositRefund: 3_000_000, excessRent: 0, notes: 'x', shortfallMode: 'PAID', receiptAccountId: '' } });
    render(<TerminateDialog open onOpenChange={vi.fn()} contract={contract} exitCase={exitCase} resumeDraft />);
    await waitFor(() => expect(screen.getByText('Quyết toán — Khách rời phòng')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Quay lại' }));
    fireEvent.click(screen.getByLabelText('Bỏ cọc'));
    fireEvent.change(screen.getByLabelText(/Lý do đổi loại thanh lý/), { target: { value: 'Khách không nhận lại cọc' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tiếp tục quyết toán' }));
    expect(screen.getByText('Quyết toán — Khách bỏ cọc')).toBeTruthy();
    expect(lastExtra().initialDraft).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Lưu nháp' }));
    await waitFor(() => expect(spies.save).toHaveBeenCalledOnce());
    expect(spies.save.mock.calls[0][0].payload).toEqual({ schema: 1, kind: 'FORFEIT', changeReason: 'Khách không nhận lại cọc', extra: null, refund: null, moveOut: null });
  });

  it('nháp bỏ cọc mà payload còn mục rời phòng (bản cũ): lưu lại chỉ giữ khoản thu thêm', async () => {
    drafts.data = saved({ schema: 1, kind: 'FORFEIT', changeReason: 'Khách bỏ cọc', extra, refund,
      moveOut: { depositRefund: 3_000_000, excessRent: 0, notes: 'x', shortfallMode: 'PAID', receiptAccountId: '' } });
    render(<TerminateDialog open onOpenChange={vi.fn()} contract={contract} exitCase={exitCase} resumeDraft />);
    await waitFor(() => expect(screen.getByText('Quyết toán — Khách bỏ cọc')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Lưu nháp' }));
    await waitFor(() => expect(spies.save).toHaveBeenCalledOnce());
    expect(spies.save.mock.calls[0][0].payload).toEqual({ schema: 1, kind: 'FORFEIT', changeReason: 'Khách bỏ cọc', extra, refund: null, moveOut: null });
  });

  it('đọc nháp lỗi: không điền từ bản cũ trong cache, báo lỗi và khoá Lưu nháp', async () => {
    drafts.isError = true;
    drafts.data = saved({ schema: 1, kind: 'FORFEIT', changeReason: 'cũ', extra, refund: null, moveOut: null });
    render(<TerminateDialog open onOpenChange={vi.fn()} contract={contract} exitCase={exitCase} resumeDraft />);
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Không tải được bản nháp'));
    fireEvent.click(screen.getByRole('button', { name: 'Tiếp tục quyết toán' }));
    expect(screen.getByText('Quyết toán — Khách rời phòng')).toBeTruthy();
    expect(lastExtra().initialDraft).toBeNull();
    expect(screen.getByRole('button', { name: 'Lưu nháp' }).hasAttribute('disabled')).toBe(true);
  });

  it('mở nháp mà lần đọc đầu lỗi, đọc lại sau mới được: form vẫn trống nên lưu là tạo mới (máy chủ sẽ hỏi trước khi thay nháp của người khác)', async () => {
    drafts.isError = true;
    const view = render(<TerminateDialog open onOpenChange={vi.fn()} contract={contract} exitCase={exitCase} resumeDraft />);
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Không tải được bản nháp'));
    drafts.isError = false;
    drafts.data = { ...saved({ schema: 1, kind: 'FORFEIT', changeReason: 'của B', extra, refund: null, moveOut: null }, 7), updatedByName: 'Người B' };
    view.rerender(<TerminateDialog open onOpenChange={vi.fn()} contract={contract} exitCase={exitCase} resumeDraft />);
    expect(screen.getByTestId('exit-draft-banner').textContent).toContain('chưa có trong form này');
    fireEvent.click(screen.getByRole('button', { name: 'Tiếp tục quyết toán' }));
    expect(lastExtra().initialDraft).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Lưu nháp' }));
    await waitFor(() => expect(spies.save).toHaveBeenCalledOnce());
    expect(spies.save.mock.calls[0][0]).toMatchObject({ expectedVersion: null, payload: { kind: 'EARLY_RETURN' } });
  });

  // 28/12/2026: mất phản hồi lúc lưu nháp rồi đọc lại cũng hỏng thì khung nháp biến mất. «Đóng và mở lại» là mất số đang gõ.
  it('đang quyết toán mà đọc lại nháp hỏng: tải lại được tại chỗ, không phải đóng hộp', async () => {
    drafts.data = saved({ schema: 1, kind: 'EARLY_RETURN', changeReason: '', extra, refund, moveOut: null });
    const dialog = () => <TerminateDialog open onOpenChange={vi.fn()} contract={contract} exitCase={exitCase} resumeDraft />;
    const view = render(dialog());
    await waitFor(() => expect(screen.getByText('Quyết toán — Khách rời phòng')).toBeTruthy());
    const saveDraft = () => screen.getByRole('button', { name: 'Lưu nháp' }).hasAttribute('disabled');
    expect(saveDraft()).toBe(false);
    drafts.isError = true;
    view.rerender(dialog());
    expect(screen.getByRole('alert').textContent).toContain('Số đang điền vẫn giữ trên màn hình');
    expect(saveDraft()).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Tải lại' }));
    expect(spies.refetch).toHaveBeenCalledOnce();
    drafts.isError = false;
    view.rerender(dialog());
    expect(screen.getByText('Quyết toán — Khách rời phòng')).toBeTruthy();
    expect(saveDraft()).toBe(false);
  });

  it('thanh lý mới (chưa có hồ sơ): quay lại bước 1 thì bước quyết toán dựng lại theo ngày mới, không giữ số theo ngày cũ', () => {
    render(<TerminateDialog open onOpenChange={vi.fn()} contract={{ ...contract, status: 'ACTIVE' } as ContractWithRelations} />);
    fireEvent.click(screen.getByLabelText('Hết hạn hợp đồng'));
    fireEvent.click(screen.getByRole('button', { name: 'Dùng nội dung mẫu' }));
    fireEvent.click(screen.getByRole('button', { name: 'Tiếp tục quyết toán ngay' }));
    fireEvent.click(screen.getByRole('button', { name: 'gõ khoản thu thêm' }));
    fireEvent.click(screen.getByRole('button', { name: 'Quay lại' }));
    fireEvent.change(screen.getByLabelText(/Ngày khách thực tế trả phòng/), { target: { value: '2026-10-15' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tiếp tục quyết toán ngay' }));
    expect(lastExtra().initialDraft).toBeNull();
    expect(lastRefund().initialDraft).toBeNull();
  });

  it('nháp không đọc được thì mở form mới và nói rõ', () => {
    drafts.data = saved(null, 7);
    render(<TerminateDialog open onOpenChange={vi.fn()} contract={contract} exitCase={exitCase} resumeDraft />);
    expect(screen.getByTestId('exit-draft-banner').textContent).toContain('không đọc được');
    expect(screen.getByRole('button', { name: 'Tiếp tục quyết toán' })).toBeTruthy();
  });

  it('quyết toán ngay từ hợp đồng chưa có hồ sơ: không có nút Lưu nháp', () => {
    render(<TerminateDialog open onOpenChange={vi.fn()} contract={{ ...contract, status: 'ACTIVE' } as ContractWithRelations} />);
    fireEvent.click(screen.getByLabelText('Hết hạn hợp đồng'));
    fireEvent.click(screen.getByRole('button', { name: 'Dùng nội dung mẫu' }));
    fireEvent.click(screen.getByRole('button', { name: 'Tiếp tục quyết toán ngay' }));
    expect(screen.getByText('Quyết toán — Khách rời phòng')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Lưu nháp' })).toBeNull();
  });
});

it('nháp cũ hoàn 0 cần xác nhận lại, chọn gợi ý không sinh giữ lại', async () => {
  drafts.data = saved({ schema: 1, kind: 'EARLY_RETURN', changeReason: '', extra: null, refund: null,
    moveOut: { depositRefund: 0, excessRent: 0, notes: '', shortfallMode: 'PAID', receiptAccountId: '' } });
  render(<TerminateDialog open onOpenChange={vi.fn()} contract={contract} exitCase={exitCase} resumeDraft />);
  fireEvent.click(await screen.findByRole('button', { name: 'Dùng mức gợi ý' }));
  expect(screen.getByLabelText('Tiền cọc hoàn trả')).toHaveProperty('value', '4.000.000');
  expect(screen.queryByTestId('deposit-retained-line')).toBeNull();
  expect(screen.queryByText(/Nháp cũ ghi hoàn/)).toBeNull();
});
