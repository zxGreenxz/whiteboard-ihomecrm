// @vitest-environment jsdom
vi.mock('@/hooks/useRoomTransferElectric', () => { const data: never[] = []; return { useTransferCharges: () => ({data}) }; });
vi.mock('@/hooks/contracts/useContractRenewalPrices', () => { const data: never[] = []; return { useContractRenewalPrices: () => ({ data }) }; });
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ContractWithRelations } from '@/types/contract';
import type { ContractExitCase } from '@/lib/contractExitCases';

const spies = vi.hoisted(() => ({ finalize: vi.fn(), confirm: vi.fn(), close: vi.fn(), order: [] as string[] }));
const upload = vi.hoisted(() => ({ props: null as null | { onChange: (urls: string[]) => void; onPendingChange?: (pending: boolean) => void } }));
vi.mock('@/hooks/useAssetHandovers', async () => (await import('./assetHandoversFixture')).assetHandoverHooks);
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ data: { id: 'nguoi-dung' } }) }));
vi.mock('@/components/income-expenses/AttachmentUpload', () => ({ default: (props: NonNullable<typeof upload.props>) => { upload.props = props; return <div data-testid="anh" />; } }));
vi.mock('@/components/assets/handover/RecordAssetHandoverDialog', () => ({ RecordAssetHandoverDialog: () => null }));
vi.mock('@/components/ui/attachment-lightbox', () => ({ AttachmentLightbox: () => null }));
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
vi.mock('@/hooks/useContracts', () => ({ useUnpaidInvoices: () => ({ data: [], isError: false, isPending: false }) }));
vi.mock('@/hooks/useInvoices', () => ({ useExcessAmount: () => ({ data: 0, isError: false, isPending: false }) }));
vi.mock('@/hooks/useAccounts', () => ({ useAccounts: () => ({ data: [], isSuccess: true }) }));
vi.mock('@/hooks/useReceivingCashbooks', () => ({ useReceivingCashbooks: () => ({ data: { personalCashBook: null } }) }));
vi.mock('@/hooks/useBuildingServices', () => ({ useBuildingServices: () => ({ data: [] }) }));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ selectedOrganizationId: 'e1111111-1111-4111-8111-111111111111' }) }));
vi.mock('@/lib/meter-capture/service', () => ({ resolveMeterBilling: vi.fn().mockResolvedValue([]), readLatestApprovedReading: vi.fn(), readActiveElectricMeter: vi.fn() }));
vi.mock('@/components/meter-readings/MeterEvidenceThumb', () => ({ MeterEvidenceThumb: () => null }));
import { TerminateDialog } from '../TerminateDialog';
import { assetLine, handoverRecord, handoverState, resetHandoverState } from './assetHandoversFixture';

const roomId = 'b1111111-1111-4111-8111-111111111111';
const contract = { id: 'a1111111-1111-4111-8111-111111111111', updated_at: '2026-09-27T03:00:00.123456+00:00', room_id: roomId,
  status: 'ACTIVE', start_date: '2026-01-01', end_date: '2026-12-31', rent_price: 3_100_000, contract_services: [], contract_customers: [],
  total_deposit: 4_000_000, deposit_paid: 4_000_000, room: { building_id: 'f1111111-1111-4111-8111-111111111111' },
} as unknown as ContractWithRelations;
const show = (exitCase?: ContractExitCase) => render(<TerminateDialog open onOpenChange={spies.close} contract={contract} exitCase={exitCase} />);
const choose = (kind: string) => { fireEvent.click(screen.getByLabelText(kind)); fireEvent.click(screen.getByRole('button', { name: 'Dùng nội dung mẫu' })); };
const mark = (item: string, result: string) => fireEvent.click(within(screen.getByRole('radiogroup', { name: `Kết quả kiểm ${item}` })).getByRole('radio', { name: result }));
const settleNow = async () => {
  await waitFor(() => expect(screen.getByRole('button', { name: /Lập hoá đơn & thanh lý/i }).hasAttribute('disabled')).toBe(false));
  fireEvent.click(screen.getByRole('button', { name: /Lập hoá đơn & thanh lý/i }));
  fireEvent.click(await screen.findByRole('button', { name: 'Xác nhận thanh lý' }));
};
const recorded = () => handoverState.record.mock.calls.map(([input]) => input);
const failure = 'Đã trả phòng. Chưa lưu được biên bản tài sản';

beforeEach(() => {
  vi.clearAllMocks(); resetHandoverState(); spies.order.length = 0; upload.props = null;
  spies.confirm.mockImplementation(async () => { spies.order.push('trả phòng'); return { state: 'PENDING' }; });
  handoverState.record.mockImplementation(async () => { spies.order.push('biên bản'); return {}; });
  handoverState.records = [handoverRecord({ contract_id: contract.id, room_id: roomId, lines: [assetLine('Tủ lạnh'), assetLine('Ghế', { quantity: 4 })] })];
});
afterEach(cleanup);

it('quyết toán để sau: trả phòng xong ghi ngay biên bản đúng phòng, ngày, kết quả kiểm và ảnh', async () => {
  show();
  choose('Hết hạn hợp đồng');
  mark('Tủ lạnh', 'Hư');
  act(() => upload.props!.onChange(['https://anh/1.jpg']));
  fireEvent.click(screen.getByRole('button', { name: 'Trả phòng, quyết toán sau' }));
  await waitFor(() => expect(spies.close).toHaveBeenCalledWith(false));
  expect(spies.order).toEqual(['trả phòng', 'biên bản']);
  const sent = spies.confirm.mock.calls[0][0];
  expect(sent.settlementMode).toBe('DEFERRED');
  expect(Object.keys(sent).filter(key => /asset|photo|handover/i.test(key))).toEqual([]);
  expect(recorded()).toEqual([expect.objectContaining({ contractId: contract.id, roomId, type: 'CHECK_OUT', date: sent.actualMoveOutOn, photos: ['https://anh/1.jpg'],
    lines: [expect.objectContaining({ name: 'Tủ lạnh', result: 'DAMAGED', affected_quantity: 1 }), expect.objectContaining({ name: 'Ghế', result: 'OK' })] })]);
});

it('ghi biên bản hỏng: hộp ở lại, nói đã trả phòng, bấm lại chỉ gửi biên bản với đúng mã cũ', async () => {
  handoverState.record.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  show();
  choose('Hết hạn hợp đồng');
  fireEvent.click(screen.getByRole('button', { name: 'Trả phòng, quyết toán sau' }));
  expect((await screen.findByRole('alert')).textContent).toContain(failure);
  expect(spies.close).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: 'Trả phòng, quyết toán sau' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Lưu lại biên bản' }));
  await waitFor(() => expect(spies.close).toHaveBeenCalledWith(false));
  expect(spies.confirm).toHaveBeenCalledOnce();
  expect(recorded()).toHaveLength(2);
  expect(recorded()[1]).toEqual(recorded()[0]);
});

it('trả phòng hỏng thì không ghi biên bản nào và giữ phần đang kiểm', async () => {
  spies.confirm.mockRejectedValue(new Error('mất mạng'));
  show();
  choose('Hết hạn hợp đồng');
  mark('Tủ lạnh', 'Mất');
  fireEvent.click(screen.getByRole('button', { name: 'Trả phòng, quyết toán sau' }));
  await waitFor(() => expect(spies.confirm).toHaveBeenCalledOnce());
  expect(handoverState.record).not.toHaveBeenCalled();
  expect(within(screen.getByRole('radiogroup', { name: 'Kết quả kiểm Tủ lạnh' })).getByRole('radio', { name: 'Mất' }).getAttribute('aria-checked')).toBe('true');
});

it.each([['danh sách trống', false], ['chưa tải được danh sách', true]])('%s vẫn trả phòng được và không gọi ghi biên bản', async (_, failed) => {
  handoverState.records = [];
  handoverState.failed = failed;
  show();
  choose('Hết hạn hợp đồng');
  fireEvent.click(screen.getByRole('button', { name: 'Trả phòng, quyết toán sau' }));
  await waitFor(() => expect(spies.close).toHaveBeenCalledWith(false));
  expect(spies.confirm).toHaveBeenCalledOnce();
  expect(handoverState.record).not.toHaveBeenCalled();
});

it('danh sách tải xong sau khi đã rời bước kiểm đồ: không ghi «Đủ» cho món chưa ai thấy', async () => {
  handoverState.failed = true;
  const view = show();
  choose('Hết hạn hợp đồng');
  fireEvent.click(screen.getByRole('button', { name: 'Tiếp tục quyết toán ngay' }));
  await screen.findByRole('button', { name: /Lập hoá đơn & thanh lý/i });
  handoverState.failed = false;
  view.rerender(<TerminateDialog open onOpenChange={spies.close} contract={contract} />);
  await settleNow();
  await waitFor(() => expect(spies.close).toHaveBeenCalledWith(false));
  expect(spies.confirm).toHaveBeenCalledOnce();
  expect(handoverState.record).not.toHaveBeenCalled();
});

it('chưa có biên bản nhận thì lấy đồ trong kho của phòng', () => {
  handoverState.records = [];
  handoverState.stock = { [roomId]: { lines: [assetLine('Máy lạnh')], notes: [] } };
  show();
  expect(screen.getByRole('radiogroup', { name: 'Kết quả kiểm Máy lạnh' })).toBeTruthy();
});

it('dòng sai thì mở khối báo lỗi tại chỗ, chưa trả phòng; sửa xong trả được', async () => {
  handoverState.records = [handoverRecord({ contract_id: contract.id, room_id: roomId, lines: [assetLine('Tủ lạnh', { asset_id: 'mon-1' })] })];
  show();
  choose('Hết hạn hợp đồng');
  fireEvent.change(screen.getByDisplayValue('Tủ lạnh'), { target: { value: '' } });
  fireEvent.click(screen.getByRole('button', { name: /^Kiểm đồ khách trả/ }));
  for (const button of ['Trả phòng, quyết toán sau', 'Tiếp tục quyết toán ngay']) fireEvent.click(screen.getByRole('button', { name: button }));
  expect(within(screen.getByRole('region', { name: 'Kiểm đồ khách trả' })).getByRole('alert').textContent).toBe('Tài sản dòng 1: chưa có tên.');
  expect(spies.confirm).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('Tài sản'), { target: { value: 'Tủ mát' } });
  fireEvent.click(screen.getByRole('button', { name: 'Trả phòng, quyết toán sau' }));
  await waitFor(() => expect(spies.confirm).toHaveBeenCalledOnce());
});

it('ảnh đang tải lên thì đợi, tải xong trả phòng được', async () => {
  show();
  choose('Hết hạn hợp đồng');
  act(() => upload.props!.onPendingChange!(true));
  fireEvent.click(screen.getByRole('button', { name: 'Trả phòng, quyết toán sau' }));
  const block = within(screen.getByRole('region', { name: 'Kiểm đồ khách trả' }));
  expect(block.getByRole('alert').textContent).toContain('Đợi ảnh tải xong');
  expect(spies.confirm).not.toHaveBeenCalled();
  act(() => upload.props!.onPendingChange!(false));
  expect(block.queryByRole('alert')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Trả phòng, quyết toán sau' }));
  await waitFor(() => expect(spies.confirm).toHaveBeenCalledOnce());
});

it('bỏ cọc quyết toán ngay: món mất thành dòng 0 đồng không gửi đi, ghi biên bản sau khi trả phòng', async () => {
  show();
  choose('Bỏ cọc');
  mark('Tủ lạnh', 'Mất');
  fireEvent.click(screen.getByRole('button', { name: 'Tiếp tục quyết toán ngay' }));
  expect(await screen.findByDisplayValue('Đền mất: Tủ lạnh (1 cái)')).toBeTruthy();
  expect(screen.getByText('Chưa nhập số tiền thì không tính.')).toBeTruthy();
  await settleNow();
  await waitFor(() => expect(spies.close).toHaveBeenCalledWith(false));
  const sent = spies.confirm.mock.calls[0][0];
  expect(sent).toMatchObject({ settlementMode: 'IMMEDIATE', initialKind: 'FORFEIT' });
  expect(sent.settlement.extraCharges.filter((item: { kind: string }) => item.kind === 'CUSTOM')).toEqual([]);
  expect(spies.order).toEqual(['trả phòng', 'biên bản']);
});

it('trả phòng quyết toán ngay: nhập tiền thì gửi đúng số đã nhập; biên bản hỏng thì không báo trả phòng hỏng', async () => {
  handoverState.record.mockRejectedValue(new TypeError('Failed to fetch'));
  show();
  choose('Hết hạn hợp đồng');
  mark('Tủ lạnh', 'Hư');
  fireEvent.click(screen.getByRole('button', { name: 'Tiếp tục quyết toán ngay' }));
  const name = await screen.findByDisplayValue('Đền hư: Tủ lạnh (1 cái)');
  fireEvent.change(name.parentElement!.querySelectorAll('input')[1], { target: { value: '300000' } });
  await settleNow();
  expect((await screen.findByRole('alert')).textContent).toContain(failure);
  expect(spies.close).not.toHaveBeenCalled();
  expect(spies.confirm.mock.calls[0][0].settlement.extraCharges).toContainEqual(expect.objectContaining({ kind: 'CUSTOM', description: 'Đền hư: Tủ lạnh (1 cái)', amount: 300_000 }));
  fireEvent.click(screen.getByRole('button', { name: 'Đóng' }));
  expect(spies.close).toHaveBeenCalledWith(false);
});

it('quyết toán lúc sau: đề xuất theo biên bản trả phòng của hồ sơ, không ghi thêm biên bản', async () => {
  const exitCase = { id: 'd1111111-1111-4111-8111-111111111111', current_kind: 'NATURAL_EXPIRY', initial_kind: 'NATURAL_EXPIRY', actual_move_out_on: '2026-10-03', version: 2, state: 'PENDING',
    kind_history: [], return_note: 'Hết hạn', room_at_handover_id: roomId, created_at: '2026-10-03T03:00:00Z' } as unknown as ContractExitCase;
  handoverState.records = [
    handoverRecord({ id: 'cu', type: 'CHECK_OUT', room_id: roomId, handover_date: '2026-05-01', created_at: '2026-05-01T03:00:00Z', lines: [assetLine('Quạt', { result: 'MISSING', affected_quantity: 1 })] }),
    handoverRecord({ id: 'moi', type: 'CHECK_OUT', room_id: roomId, handover_date: '2026-10-03', created_at: '2026-10-03T03:00:09Z', lines: [assetLine('Ghế', { quantity: 4, result: 'MISSING', affected_quantity: 2 })] }),
  ];
  spies.finalize.mockResolvedValue({ state: 'FINALIZED' });
  show(exitCase);
  expect(screen.queryByRole('region', { name: 'Kiểm đồ khách trả' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Tiếp tục quyết toán' }));
  expect(await screen.findByDisplayValue('Đền mất: Ghế (2 cái)')).toBeTruthy();
  expect(screen.queryByDisplayValue(/Quạt/)).toBeNull();
  await settleNow();
  await waitFor(() => expect(spies.close).toHaveBeenCalledWith(false));
  expect(spies.finalize.mock.calls[0][0].settlement.extraCharges.filter((item: { kind: string }) => item.kind === 'CUSTOM')).toEqual([]);
  expect(handoverState.record).not.toHaveBeenCalled();
});
