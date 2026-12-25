// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { emptyContractDraftPayload, type ContractDraft } from '@/lib/contractDrafts';
import type { ContractFormState } from '../contract-form/useContractFormState';
import { ContractFormDialog } from '../ContractFormDialog';

const fixtures = vi.hoisted(() => ({ rows: [], save: vi.fn(), submit: vi.fn(), contractsOnly: false, suggested: {} as object }));
vi.mock('@/hooks/contracts/useContractExitEarlyTerms', () => ({ useContractExitEarlyTerms: () => ({ data: [], isError: false, error: null, refetch: () => undefined }) }));
vi.mock('@/hooks/useContracts', () => ({ useCreateContract: () => ({ isPending: false }),
  useUpdateContract: () => ({ isPending: false }), useSyncContractCustomers: () => ({ isPending: false }),
  useSyncContractServices: () => ({ isPending: false }) }));
vi.mock('@/hooks/useBuildings', () => ({ useBuildings: () => ({ data: fixtures.rows }) }));
vi.mock('@/hooks/useRooms', () => ({ useRooms: () => ({ data: fixtures.rows }) }));
vi.mock('@/hooks/useBuildingServices', () => ({ useBuildingServices: () => ({ data: fixtures.rows }) }));
vi.mock('@/hooks/useDeposits', () => ({ useContractRoomDeposits: () => ({ data: {hold:null,vouchers:fixtures.rows} }) }));
vi.mock('@/hooks/useAccounts', () => ({ useAccounts: () => ({ data: fixtures.rows }) }));
vi.mock('@/hooks/useAssetHandovers', () => ({ useSuggestedAssetLines: () => ({ data: undefined, isError: false, refetch: vi.fn(), ...fixtures.suggested }) }));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ data: { id: 'actor' } }) }));
vi.mock('@/hooks/useMyPermissions', () => ({ useMyPermissions: () => ({ data: fixtures.contractsOnly
  ? { contracts: { view: true, edit: true } } : { __superadmin: true } }) }));
vi.mock('@/hooks/useContractRentSupport', () => ({ useContractRentSupport: () => ({ data: undefined, isError: false }) }));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ selectedOrganizationId: '11111111-1111-4111-8111-111111111111' }) }));
vi.mock('@/hooks/useDocumentTemplates', () => ({ useDocumentTemplatesByType: () => ({ data: fixtures.rows }) }));
vi.mock('@/hooks/useContractDrafts', () => ({ useSaveContractDraft: () => ({ mutateAsync: fixtures.save, isPending: false }) }));
vi.mock('../contract-form/useContractSubmit', () => ({ useContractSubmit: () => fixtures.submit }));
// Keep the real form-state and draft-editor hooks; only presentation and I/O are substituted.
vi.mock('../contract-form/GeneralSection', () => ({ GeneralSection: (state: ContractFormState) => <>
  <input aria-label="Nội dung đang soạn" {...state.form.register('notes')} />
  <output data-testid="support">{JSON.stringify(state.form.watch('rent_support') ?? null)}</output>
  <button type="button" onClick={() => state.setCommissionContractId('signed-contract')}>Mở phiếu sau ký</button>
</> }));
vi.mock('../contract-form/CustomersSection', () => ({ CustomersSection: () => null }));
vi.mock('../contract-form/ServicesSection', () => ({ ServicesSection: () => null }));
vi.mock('../contract-form/FirstInvoicePreview', () => ({ FirstInvoicePreview: () => null }));
vi.mock('../CustomerSelectionDialog', () => ({ CustomerSelectionDialog: () => null }));
vi.mock('../ServiceSelectionDialog', () => ({ ServiceSelectionDialog: () => null }));
vi.mock('../CommissionVoucherModal', () => ({ CommissionVoucherModal: ({ open, contractId }: { open: boolean; contractId: string | null }) => open ? <p>Phiếu sau ký {contractId}</p> : null }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: new Proxy({}, { get() { throw new Error('No backend calls in reopen integration'); } }) }));

const schedule = { version: 2 as const, payer: 'SALE' as const,
  start_billing_month: '2026-09', sale_party_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  collection_mode: 'UPFRONT_COMMITTED' as const, deduction_policy: 'COMMISSION_ONLY' as const,
  segments: [{ month_count: 3, monthly_amount: '300000' }, { month_count: 9, monthly_amount: '100000' }] };
function draft(revision: number, notes: string, withSupport = false): ContractDraft {
  const empty = emptyContractDraftPayload();
  return { id: '33333333-3333-4333-8333-333333333333', organization_id: '11111111-1111-4111-8111-111111111111',
    building_id: '22222222-2222-4222-8222-222222222222', room_id: null, template_id: null, revision,
    payload: { ...empty, form: { ...empty.form, notes, rent_price: 5000000, start_date: '2026-09-01', start_billing_date: '2026-09-01', end_billing_date: '2026-09-30' },
      ...(withSupport ? { rent_support: schedule } : {}) },
    created_by: '55555555-5555-4555-8555-555555555555', created_at: '2026-09-29', updated_at: '2026-09-29', documents: [] };
}
const onOpenChange = vi.fn();
const notesInput = () => screen.getByRole('textbox', { name: 'Nội dung đang soạn' }) as HTMLInputElement;
const shownSupport = () => JSON.parse(screen.getByTestId('support').textContent ?? 'null');
afterEach(cleanup);
beforeEach(() => { fixtures.save.mockReset(); fixtures.submit.mockReset(); fixtures.contractsOnly = false; fixtures.suggested = {}; });

it('opens and closes all 12 customer benefit months without unlocking a redacted draft', async () => {
  fixtures.contractsOnly = true;
  const saved = draft(2, 'Lịch khách hưởng');
  saved.payload.form.end_date = '2027-08-31';
  saved.payload.rent_support = { version: 2, start_billing_month: schedule.start_billing_month, segments: schedule.segments };
  render(<ContractFormDialog open draft={saved} onOpenChange={onOpenChange} />);
  await waitFor(() => expect(notesInput().matches(':disabled')).toBe(true));
  const section = screen.getByRole('region', { name: 'Lịch hỗ trợ tiền thuê' });
  const header = within(section).getByRole('button', { name: /Lịch hỗ trợ tiền thuê/ });
  expect(header.matches(':disabled')).toBe(false);
  expect(fireEvent.keyDown(header, { key: 'Enter' })).toBe(true);
  fireEvent.click(header);
  expect(header.getAttribute('aria-expanded')).toBe('true');
  const rows = within(within(section).getByRole('table')).getAllByRole('row').slice(1);
  expect(rows).toHaveLength(12);
  expect(rows[0].textContent).toContain('09/2026');
  expect(rows[11].textContent).toContain('08/2027');
  expect(within(section).getByText(/Tổng hỗ trợ khách: 1.800.000/)).toBeTruthy();
  expect(within(section).getByLabelText('Tháng bắt đầu hỗ trợ').matches(':disabled')).toBe(true);
  expect(screen.getByLabelText('Tiền thuê').matches(':disabled')).toBe(true);
  expect(within(section).queryByLabelText('Người chịu hỗ trợ')).toBeNull();
  expect(within(section).queryByLabelText('Nguồn khấu trừ')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Lưu nháp' })).toBeNull();
  fireEvent.click(header);
  expect(header.getAttribute('aria-expanded')).toBe('false');
  expect(fixtures.save).not.toHaveBeenCalled();
  expect(fixtures.submit).not.toHaveBeenCalled();
});

it('reopens the same draft with the latest SALE schedule before the hydration guard locks its identity', async () => {
  const old = draft(1, 'Nháp cũ');
  const latest = draft(2, 'Nháp đã lưu hỗ trợ', true);
  const { rerender } = render(<ContractFormDialog open draft={old} onOpenChange={onOpenChange} />);
  await waitFor(() => expect(notesInput().value).toBe('Nháp cũ'));
  rerender(<ContractFormDialog open={false} draft={old} onOpenChange={onOpenChange} />);
  rerender(<ContractFormDialog open draft={latest} onOpenChange={onOpenChange} />);
  await waitFor(() => expect(notesInput().value).toBe('Nháp đã lưu hỗ trợ'));
  expect(shownSupport()).toEqual(schedule);
  expect(schedule.segments.reduce((sum, segment) => sum + segment.month_count * Number(segment.monthly_amount), 0)).toBe(1800000);
});

it('keeps dirty input during a same-id background refresh, then accepts it on the next open', async () => {
  const initial = draft(2, 'Đã lưu', true);
  const refreshed = draft(3, 'Bản máy chủ mới', true);
  const { rerender } = render(<ContractFormDialog open draft={initial} onOpenChange={onOpenChange} />);
  await waitFor(() => expect(notesInput().value).toBe('Đã lưu'));
  fireEvent.change(notesInput(), { target: { value: 'Đang sửa chưa lưu' } });
  rerender(<ContractFormDialog open draft={refreshed} onOpenChange={onOpenChange} />);
  expect(notesInput().value).toBe('Đang sửa chưa lưu');
  expect(shownSupport()).toEqual(schedule);
  rerender(<ContractFormDialog open={false} draft={initial} onOpenChange={onOpenChange} />);
  rerender(<ContractFormDialog open draft={refreshed} onOpenChange={onOpenChange} />);
  await waitFor(() => expect(notesInput().value).toBe('Bản máy chủ mới'));
});

it('hydrates a newly selected draft identity while the dialog stays open', async () => {
  const initial = draft(1, 'Nháp A');
  const next = { ...draft(2, 'Nháp B', true), id: '66666666-6666-4666-8666-666666666666' };
  const { rerender } = render(<ContractFormDialog open draft={initial} onOpenChange={onOpenChange} />);
  await waitFor(() => expect(notesInput().value).toBe('Nháp A'));
  rerender(<ContractFormDialog open draft={next} onOpenChange={onOpenChange} />);
  await waitFor(() => expect(notesInput().value).toBe('Nháp B'));
  expect(shownSupport()).toEqual(schedule);
});

it('retains the locally persisted draft and post-signing modal when the parent draft is stale or closed', async () => {
  const initial = draft(2, 'Đã lưu', true);
  const saved = draft(3, 'Vừa lưu', true);
  fixtures.save.mockResolvedValue(saved);
  const { rerender } = render(<ContractFormDialog open draft={initial} onOpenChange={onOpenChange} />);
  await waitFor(() => expect(notesInput().value).toBe('Đã lưu'));
  fireEvent.change(notesInput(), { target: { value: 'Vừa lưu' } });
  fireEvent.click(screen.getByRole('button', { name: 'Lưu nháp' }));
  await waitFor(() => expect(screen.getByText('Nháp · phiên bản 3')).toBeTruthy());
  rerender(<ContractFormDialog open draft={{ ...initial }} onOpenChange={onOpenChange} />);
  expect(notesInput().value).toBe('Vừa lưu');
  expect(shownSupport()).toEqual(schedule);
  expect(screen.getByText('Nháp · phiên bản 3')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Mở phiếu sau ký' }));
  rerender(<ContractFormDialog open={false} draft={initial} onOpenChange={onOpenChange} />);
  expect(screen.getByText('Phiếu sau ký signed-contract')).toBeTruthy();
});

const roomId = '77777777-7777-4777-8777-777777777777';
const fridge = { asset_id: null, name: 'Tủ lạnh', quantity: 1, unit: 'cái', condition: 'GOOD' as const, note: '' };

it('blocks saving a draft with an incomplete asset row, points at it, then saves the corrected list', async () => {
  const initial = { ...draft(2, 'Có tài sản'), room_id: roomId };
  initial.payload.form.room_id = roomId;
  initial.payload.assets = [fridge];
  fixtures.save.mockResolvedValue(initial);
  render(<ContractFormDialog open draft={initial} onOpenChange={onOpenChange} />);
  const name = await screen.findByLabelText('Tài sản');
  fireEvent.change(name, { target: { value: '' } });
  fireEvent.change(screen.getByLabelText('Ghi chú'), { target: { value: 'Trầy cửa' } });
  fireEvent.click(screen.getByRole('button', { name: 'Lưu nháp' }));
  await waitFor(() => expect(screen.getByText('Tài sản dòng 1: chưa có tên.')).toBeTruthy());
  await waitFor(() => expect(document.activeElement).toBe(name));
  expect(fixtures.save).not.toHaveBeenCalled();
  fireEvent.change(name, { target: { value: 'Tủ đông' } });
  fireEvent.click(screen.getByRole('button', { name: 'Lưu nháp' }));
  await waitFor(() => expect(fixtures.save).toHaveBeenCalledOnce());
  expect(fixtures.save.mock.calls[0][0].payload.assets).toEqual([{ ...fridge, name: 'Tủ đông', note: 'Trầy cửa' }]);
});

it('still saves a new draft when the room assets cannot be loaded', async () => {
  fixtures.suggested = { isError: true };
  fixtures.save.mockResolvedValue(draft(1, 'Mới'));
  const prefill = { buildingId: '22222222-2222-4222-8222-222222222222', roomId };
  render(<ContractFormDialog open prefill={prefill} onOpenChange={onOpenChange} />);
  await waitFor(() => expect(screen.getByText(/Chưa tải được tài sản của phòng/)).toBeTruthy());
  fireEvent.click(screen.getByRole('button', { name: 'Lưu nháp' }));
  await waitFor(() => expect(fixtures.save).toHaveBeenCalledOnce());
  expect(fixtures.save.mock.calls[0][0].payload).not.toHaveProperty('assets');
});

it('does not offer the asset section when editing a signed contract', async () => {
  const contract = { id: '88888888-8888-4888-8888-888888888888', room_id: roomId, room: { building_id: '22222222-2222-4222-8222-222222222222' }, contract_number: 'HD-1', notes: 'Đã ký',
    signed_date: '2026-09-01', start_date: '2026-09-01', end_date: '2027-08-31', rent_price: 100, total_deposit: 0, contract_customers: [], contract_services: [] } as never;
  render(<ContractFormDialog open contract={contract} onOpenChange={onOpenChange} />);
  await waitFor(() => expect(notesInput().value).toBe('Đã ký'));
  expect(screen.queryByText('Tài sản bàn giao')).toBeNull();
});
