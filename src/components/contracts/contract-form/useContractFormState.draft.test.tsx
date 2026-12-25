import type {ContractWithRelations} from '@/types/contract';
import {runContractEdit} from '@/lib/contractEditWorkflow';
// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { contractDraftPayloadSchema, emptyContractDraftPayload, emptyDraftOwner, type ContractDraft } from '@/lib/contractDrafts';
import { buildContractDraftPayload } from '@/lib/contractDraftEditor';
import { useContractFormState } from './useContractFormState';

const defaults = vi.hoisted(() => ({ rows: [] as unknown[], exitRows: [] as unknown[], buildingError: false, roomError: false, serviceError: false, accountError: false, orphanError: false, canSign: true, queriedDepositRooms: [] as (string | undefined)[], suggested: {} as Record<string, unknown> }));
vi.mock('@/hooks/contracts/useContractExitEarlyTerms', () => ({ useContractExitEarlyTerms: () => ({ data: defaults.exitRows, isError: false, error: null, refetch: () => undefined }) }));
vi.mock('@/hooks/useMyPermissions', () => ({ useMyPermissions: () => ({ data: defaults.canSign ? { __superadmin: true } : { contracts: { view: true, edit: true } } }) }));
vi.mock('@/hooks/useContracts', () => ({ useCreateContract: () => ({ isPending: false }),
  useUpdateContract: () => ({ isPending: false }), useSyncContractCustomers: () => ({ isPending: false }),
  useSyncContractServices: () => ({ isPending: false }) }));
vi.mock('@/hooks/useBuildings', () => ({ useBuildings: () => ({ data: defaults.buildingError ? undefined : [], isError: defaults.buildingError, refetch: vi.fn() }) }));
vi.mock('@/hooks/useRooms', () => ({ useRooms: () => ({ data: defaults.roomError ? undefined : [{ id: '11111111-1111-4111-8111-111111111111', rent_price: 9000000 }], isError: defaults.roomError, refetch: vi.fn() }) }));
vi.mock('@/hooks/useBuildingServices', () => ({ useBuildingServices: () => ({ data: defaults.serviceError ? undefined : defaults.rows, isError: defaults.serviceError, refetch: vi.fn() }) }));
vi.mock('@/hooks/useDeposits', () => ({ useContractRoomDeposits: (roomId?: string) => {
  defaults.queriedDepositRooms.push(roomId);
  return { data: defaults.orphanError ? undefined : {hold:null,vouchers:[]}, isError: defaults.orphanError, refetch: vi.fn() };
} }));
vi.mock('@/hooks/useAccounts', () => ({ useAccounts: () => ({ data: defaults.accountError ? undefined : [], isError: defaults.accountError, refetch: vi.fn() }) }));
vi.mock('@/hooks/useAssetHandovers', () => ({ useSuggestedAssetLines: (roomId: string, enabled: boolean) => ({ isError: false, refetch: vi.fn(), ...(enabled ? defaults.suggested[roomId] as object : {}) }) }));
vi.mock('@/lib/authSession',()=>({getSessionUser:async()=>({id:'u1'})}));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ data: { id: '99999999-9999-4999-8999-999999999999' } }) }));

const room = '11111111-1111-4111-8111-111111111111';
const building = '22222222-2222-4222-8222-222222222222';
const payload = buildContractDraftPayload({ form: { ...emptyContractDraftPayload().form,
  room_id: room, rent_price: 3200000, total_deposit: 3700000, notes: 'Lưu từ nháp',
  start_date: '2026-09-29', start_billing_date: '2026-09-29', end_billing_date: '2026-10-05',
  deposit_debt_mode: 'DEBT', deposit_debt_reason: 'Hẹn trả', deposit_topup_due_date: '2026-10-05' },
  selectedCustomers: [], selectedServices: [], buildingServices: [], useCustomServices: false,
  depositRows: [{ uid: 'dep-1', amount: 500000, account_id: '', received_date: '2026-09-29', images: [] }],
  invoiceItems: [{ id: 'manual-1', type: 'OTHER', accounting_class: 'REVENUE', description: 'Phí sửa', unit_price: 12000, quantity: 1 }],
  rentUnlocked: false, depositUnlocked: false }, emptyDraftOwner());
const makeDraft = (notes: string): ContractDraft => ({ id: '33333333-3333-4333-8333-333333333333',
  organization_id: '44444444-4444-4444-8444-444444444444', building_id: building, room_id: room,
  template_id: null, revision: 1, payload: { ...payload, form: { ...payload.form, notes } },
  created_by: '55555555-5555-4555-8555-555555555555', created_at: '2026-09-29', updated_at: '2026-09-29', documents: [] });
afterEach(() => { cleanup(); defaults.canSign = true; defaults.orphanError = false; defaults.queriedDepositRooms.length = 0; defaults.suggested = {}; });
it.each(['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', null])('hydrates private v2 funding (%s) and retains it on draft save', async saleParty => {
  const draft = makeDraft('Hỗ trợ'); draft.payload.form = { ...draft.payload.form, start_billing_date: '2026-09-20', end_billing_date: '2026-10-05' };
  draft.payload.rent_support = { version: 2, start_billing_month: '2026-09', payer: 'SALE', sale_party_id: saleParty, deduction_policy: 'BONUS_THEN_COMMISSION', collection_mode: 'UPFRONT_COMMITTED', segments: [{ month_count: 1, monthly_amount: '300000' }, { month_count: 1, monthly_amount: '100000' }] };
  const { result } = renderHook(() => useContractFormState({ open: true, draft }));
  expect(result.current.form.getValues('rent_support')).toEqual(draft.payload.rent_support);
  act(() => result.current.form.setValue('rent_price', 4000000, { shouldDirty: true }));
  await waitFor(() => expect(result.current.firstInvoiceDiscount.amount).toBe(300000));
  act(() => result.current.form.setValue('end_billing_date', '2026-10-31', { shouldDirty: true }));
  await waitFor(() => expect(result.current.firstInvoiceDiscount.amount).toBe(100000));
  expect(result.current.getDraftPayload().rent_support).toEqual(draft.payload.rent_support);
});
it('keeps redacted customer schedule readonly without inventing funding identity', () => {
  const draft = makeDraft('Chỉ xem'); const schedule = { version: 2 as const, start_billing_month: '2026-09', segments: [{ month_count: 3, monthly_amount: '300000' }] };
  draft.payload.rent_support = schedule;
  const { result } = renderHook(() => useContractFormState({ open: true, draft }));
  expect(result.current.readonlySupportSchedule).toEqual(schedule);
  expect(result.current.form.getValues('rent_support')).toBeUndefined();
  expect(result.current.getDraftPayload().rent_support).toEqual(schedule);
});

it.each([false, true])('only reads protected room deposits for a signer opening a redacted support schedule (can sign: %s)', async canSign => {
  defaults.canSign = canSign;
  defaults.orphanError = true;
  const draft = makeDraft('Lịch khách hưởng');
  draft.payload.rent_support = { version: 2, start_billing_month: '2026-09', segments: [{ month_count: 3, monthly_amount: '300000' }] };
  const { result } = renderHook(() => useContractFormState({ open: true, draft }));
  await waitFor(() => expect(result.current.selectedRoomId).toBe(room));
  expect(defaults.queriedDepositRooms.includes(room)).toBe(canSign);
  expect(result.current.sourceIssues.some(issue => issue.key === 'orphanDeposits')).toBe(canSign);
  expect(result.current.readonlySupportSchedule).toEqual(draft.payload.rent_support);
});

it('giữ nháp và chặn lưu khi nguồn phòng, dịch vụ tòa hoặc sổ quỹ lỗi', async () => {
  defaults.rows = []; defaults.roomError = true; defaults.serviceError = true; defaults.accountError = true;
  const { result } = renderHook(() => useContractFormState({ open: true, draft: makeDraft('Nháp cần giữ') }));
  await waitFor(() => expect(result.current.selectedBuildingId).toBe(building));
  expect(result.current.sourceIssues.map(issue => issue.key)).toEqual(['rooms', 'buildingServices', 'accounts']);
  expect(result.current.form.getValues('notes')).toBe('Nháp cần giữ');
  defaults.roomError = false; defaults.serviceError = false; defaults.accountError = false;
});

it('không xem lỗi đọc cọc cũ là phòng chưa có cọc', async () => {
  defaults.orphanError = true;
  const { result } = renderHook(() => useContractFormState({ open: true, draft: makeDraft('Giữ dữ liệu cọc') }));
  await waitFor(() => expect(result.current.selectedRoomId).toBe(room));
  expect(result.current.sourceIssues.map(issue => issue.key)).toContain('orphanDeposits');
  expect(result.current.form.getValues('notes')).toBe('Giữ dữ liệu cọc');
  defaults.orphanError = false;
});

it('hydrates one saved draft per open/id and preserves edits against query refresh and default effects', async () => {
  defaults.rows = [];
  const initial = makeDraft('Lưu từ nháp');
  const { result, rerender } = renderHook(({ open, draft }) => useContractFormState({ open, draft }),
    { initialProps: { open: true, draft: initial } });
  await waitFor(() => expect(result.current.form.getValues('notes')).toBe('Lưu từ nháp'));
  expect(result.current.selectedBuildingId).toBe(building);
  expect(result.current.form.getValues('rent_price')).toBe(3200000);
  expect(result.current.form.getValues('total_deposit')).toBe(3700000);
  expect(result.current.invoiceItems[0]?.description).toBe('Phí sửa');
  expect(result.current.depositRows[0]?.amount).toBe(500000);
  expect([result.current.rentUnlocked, result.current.depositUnlocked]).toEqual([false, false]);
  act(() => result.current.form.setValue('notes', 'Đang gõ dở'));
  rerender({ open: true, draft: makeDraft('Bản query vừa refresh') });
  expect(result.current.form.getValues('notes')).toBe('Đang gõ dở');
  expect(result.current.invoiceItems[0]?.description).toBe('Phí sửa');
  rerender({ open: false, draft: makeDraft('Bản mới lúc mở lại') });
  rerender({ open: true, draft: makeDraft('Bản mới lúc mở lại') });
  await waitFor(() => expect(result.current.form.getValues('notes')).toBe('Bản mới lúc mở lại'));
});

it('keeps an older draft’s saved building-service snapshot while live defaults load and change', () => {
  defaults.rows = [];
  const service = { id: '66666666-6666-4666-8666-666666666666', name: 'Internet', unit_price: 100000,
    unit: 'tháng', type: 'FIXED', pricing_type: 'FIXED', initial_reading: 0, quantity: 1 };
  const old = makeDraft('Nháp cũ');
  old.payload = { ...emptyContractDraftPayload(), services: [service] };
  const { result, rerender } = renderHook(() => useContractFormState({ open: true, draft: old }));
  expect(result.current.getDraftPayload().services).toEqual([service]);
  act(() => result.current.handleToggleCustomServices(true));
  act(() => result.current.handleToggleCustomServices(false));
  expect(result.current.getDraftPayload().services).toEqual([service]);
  act(() => {
    defaults.rows = [{ service_id: service.id, is_active: true, unit_price_override: 250000,
      service: { ...service, unit_price: 250000 } }];
    rerender();
  });
  expect(result.current.getDraftPayload().services).toEqual([service]);
});

it('preserves saved manual invoice on hydration, then rebuilds it after an actual rent edit', async () => {
  defaults.rows = [];
  const { result } = renderHook(() => useContractFormState({ open: true, draft: makeDraft('Nháp') }));
  await waitFor(() => expect(result.current.invoiceItems[0]?.id).toBe('manual-1'));
  act(() => result.current.form.setValue('rent_price', 3500000, { shouldDirty: true }));
  await waitFor(() => expect(result.current.invoiceItems.some((item) => item.id === 'manual-1')).toBe(false));
  expect(result.current.invoiceItems.some((item) => item.type === 'RENT')).toBe(true);
  const rentBeforeDateEdit = result.current.invoiceItems.find((item) => item.type === 'RENT')?.unit_price;
  act(() => result.current.form.setValue('end_billing_date', '2026-10-06', { shouldDirty: true }));
  await waitFor(() => expect(result.current.invoiceItems.find((item) => item.type === 'RENT')?.unit_price).not.toBe(rentBeforeDateEdit));
});

it('recomputes the rent period after edited dates return to saved defaults and RHF clears dirty flags', async () => {
  defaults.rows = [];
  const draft = makeDraft('Kỳ đã lưu');
  draft.payload.form = { ...draft.payload.form, rent_price: 3100000, start_date: '2026-09-20',
    start_billing_date: '2026-09-20', end_billing_date: '2026-10-05' };
  draft.payload.rent_support = { version: 2, start_billing_month: '2026-09', payer: 'SALE',
    sale_party_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', deduction_policy: 'COMMISSION_ONLY',
    collection_mode: 'UPFRONT_COMMITTED', segments: [{ month_count: 3, monthly_amount: '300000' }, { month_count: 9, monthly_amount: '100000' }] };
  const { result } = renderHook(() => useContractFormState({ open: true, draft }));
  // Merely opening a draft must retain its saved/custom rows.
  expect(result.current.invoiceItems).toEqual(draft.payload.editor_state?.invoice_items);
  act(() => {
    result.current.form.setValue('start_billing_date', '2026-09-28', { shouldDirty: true });
    result.current.form.setValue('end_billing_date', '2026-10-31', { shouldDirty: true });
  });
  await waitFor(() => expect(result.current.invoiceItems.find(item => item.type === 'RENT')).toMatchObject({
    from_date: '2026-09-28', to_date: '2026-10-31', unit_price: 3410000,
  }));
  act(() => {
    result.current.form.setValue('start_billing_date', '2026-09-20', { shouldDirty: true });
    result.current.form.setValue('end_billing_date', '2026-10-05', { shouldDirty: true });
  });
  expect(result.current.form.getFieldState('start_billing_date').isDirty).toBe(false);
  expect(result.current.form.getFieldState('end_billing_date').isDirty).toBe(false);
  // 11 September days / 30 + 5 October days / 31, rounded once, at 3.1m/month.
  await waitFor(() => expect(result.current.invoiceItems.find(item => item.type === 'RENT')).toMatchObject({
    from_date: '2026-09-20', to_date: '2026-10-05', description: 'Tiền thuê tháng đầu (16 ngày)', unit_price: 1636667,
  }));
  const saved = result.current.getDraftPayload();
  expect(saved.rent_support).toEqual(draft.payload.rent_support);
  expect(saved.form).toMatchObject({ start_billing_date: '2026-09-20', end_billing_date: '2026-10-05' });
  expect(saved.editor_state?.invoice_items.find(item => item.type === 'RENT')).toMatchObject({
    from_date: saved.form.start_billing_date, to_date: saved.form.end_billing_date, unit_price: 1636667,
  });
});

it('keeps manual invoice row edits after generation when only notes or the same-id draft refresh changes', async () => {
  defaults.rows = [];
  const draft = makeDraft('Ghi chú đã lưu');
  const { result, rerender } = renderHook(({ value }) => useContractFormState({ open: true, draft: value }),
    { initialProps: { value: draft } });
  act(() => result.current.form.setValue('end_billing_date', '2026-10-06', { shouldDirty: true }));
  await waitFor(() => expect(result.current.invoiceItems.some(item => item.type === 'RENT')).toBe(true));
  const rent = result.current.invoiceItems.find(item => item.type === 'RENT')!;
  act(() => result.current.updateInvoiceItem(rent.id, 'unit_price', 123456));
  act(() => result.current.form.setValue('notes', 'Chỉ sửa ghi chú', { shouldDirty: true }));
  rerender({ value: { ...draft, revision: 2 } });
  expect(result.current.invoiceItems.find(item => item.id === rent.id)?.unit_price).toBe(123456);
  expect(result.current.getDraftPayload().editor_state?.invoice_items.find(item => item.id === rent.id)?.unit_price).toBe(123456);
});

it('B15 tải lại form khôi phục issue/contract ID từ storage, đổi selector không mất pending',async()=>{
 localStorage.clear();const saved={contract:{id:'edit-c1',updated_at:'2026-12-02T00:00:00Z',organization_id:'actual-a',rent_price:100},customers:[],services:[]};
 await expect(runContractEdit({contractId:'edit-c1',expectedUpdatedAt:'2026-12-02T00:00:00Z',expectedCustomers:[],updates:{rent_price:200},fieldsFingerprint:'intent',customers:[{customer_id:'customer1',is_representative:true}],services:[]},{read:async()=>saved,update:async()=>null,customers:vi.fn(),services:vi.fn()})).rejects.toThrow();
 localStorage.setItem('ihomecrm.selectedOrganizationId','selected-b');
 const contract={id:'edit-c1',room_id:room,room:{building_id:building},signed_date:'2026-09-01',start_date:'2026-09-01',end_date:'2027-09-01',rent_price:100,total_deposit:0,contract_customers:[],contract_services:[]} as never;
 const first=renderHook(()=>useContractFormState({open:true,contract}));await waitFor(()=>expect(first.result.current.partialSyncIssue).toContain('edit-c1'));expect(first.result.current.partialSyncRef.current).toMatchObject({corePhase:'sending',organizationId:'actual-a'});first.unmount();
 const reopened=renderHook(()=>useContractFormState({open:true,contract}));await waitFor(()=>expect(reopened.result.current.partialSyncIssue).toContain('edit-c1'));expect(reopened.result.current.partialSyncRef.current).toMatchObject({contractId:'edit-c1',updates:{rent_price:200}});expect(reopened.result.current.isPending).toBe(false);localStorage.clear();
});
it('keeps the opening membership baseline through background refresh and refreshes it only after reopening',async()=>{
 localStorage.clear();
 const original={id:'baseline-contract',updated_at:'2026-12-02T00:00:00Z',room_id:room,room:{building_id:building},signed_date:'2026-09-01',start_date:'2026-09-01',end_date:'2027-09-01',rent_price:100,total_deposit:0,contract_customers:[{customer_id:'member-a',is_representative:true,notes:null}],contract_services:[]} as unknown as ContractWithRelations;
 const refreshed={...original,updated_at:'2026-12-02T01:00:00Z',contract_customers:[{customer_id:'member-a',is_representative:true,notes:null},{customer_id:'member-b',is_representative:false,notes:null}]} as never;
 const {result,rerender}=renderHook(({open,contract})=>useContractFormState({open,contract}),{initialProps:{open:true,contract:original}});
 await waitFor(()=>expect(result.current.editCustomerBaselineRef.current).toEqual([{customer_id:'member-a',is_representative:true,notes:null}]));
 rerender({open:true,contract:refreshed});
 expect(result.current.editUpdatedAtRef.current).toBe(original.updated_at);
 expect(result.current.selectedCustomers.map(c=>c.id)).toEqual(['member-a']);
 expect(result.current.editCustomerBaselineRef.current).toHaveLength(1);
 rerender({open:false,contract:refreshed});rerender({open:true,contract:refreshed});
 expect(result.current.editUpdatedAtRef.current).toBe('2026-12-02T01:00:00Z');
 await waitFor(()=>expect(result.current.editCustomerBaselineRef.current).toHaveLength(2));
});

it('waits for full edit detail before freezing notes, services and membership', async () => {
  const reduced = { id: 'detail-contract', room_id: room, room: { building_id: building }, contract_customers: [{ customer_id: 'member-a', is_representative: true }] } as unknown as ContractWithRelations;
  const full = { ...reduced, notes: 'Contract note', contract_customers: [{ customer_id: 'member-a', is_representative: true, notes: 'Member note' }], contract_services: [{ service_id: 'water', unit_price: 42, initial_reading: 7, service: { name: 'Water' } }] } as unknown as ContractWithRelations;
  const { result, rerender } = renderHook(({ contract }) => useContractFormState({ open: true, contract }), { initialProps: { contract: reduced } });
  expect(result.current.editCustomerBaselineRef.current).toBeNull();
  expect(result.current.isPending).toBe(true);
  rerender({ contract: full });
  await waitFor(() => expect(result.current.selectedServices).toMatchObject([{ id: 'water', unit_price: 42 }]));
  expect(result.current.form.getValues('notes')).toBe('Contract note');
  expect(result.current.editCustomerBaselineRef.current).toMatchObject([{ notes: 'Member note' }]);
  act(() => result.current.form.setValue('notes', 'My edit'));
  rerender({ contract: { ...full, notes: 'Background note', contract_services: [] } });
  expect(result.current.form.getValues('notes')).toBe('My edit');
  expect(result.current.selectedServices).toHaveLength(1);
});

it('keeps the confirmed donor identity when a refresh changes the case or revision', async () => {
  const donor = { exit_case_id: room, version: 1, pending_link: true, early_reason: 'SELF_FOUND',
    building_id: building, actual_move_out_on: '2026-09-01', created_at: '2026-09-01', old_contract_deposit_paid: 2_000_000 };
  defaults.exitRows = [donor];
  try {
    const { result, rerender } = renderHook(() => useContractFormState({ open: true, draft: makeDraft('Hỗ trợ') }));
    await waitFor(() => expect(result.current.selectedRoomId).toBe(room));
    act(() => result.current.exitSupport.setAmount(100_000));
    const expected = { exit_case_id: room, version: 1 };
    expect(result.current.exitSupport.source).toEqual(expected);
    for (const change of [[{ ...donor, version: 2 }], [{ ...donor, exit_case_id: building }], []]) {
      defaults.exitRows = change;
      rerender();
      expect(result.current.exitSupport.source).toEqual(expected);
      expect(result.current.exitSupport.sourceChanged).toBe(true);
      expect(result.current.exitSupport.issue).toContain('nhập lại');
    }
    act(() => result.current.exitSupport.setAmount(0));
    expect(result.current.exitSupport.issue).toBeNull();
  } finally { defaults.exitRows = []; }
});

const fridge = { asset_id: 'aaaaaaaa-0000-4000-8000-000000000001', name: 'Tủ lạnh', quantity: 1, unit: 'cái', condition: 'GOOD' as const, note: '' };
const chair = { ...fridge, asset_id: null, name: 'Ghế', quantity: 2, note: 'Trầy chân' };

it('tạo mới: nội dung nháp có tài sản khi đã biết danh sách của phòng, chưa biết thì bỏ hẳn khoá này', async () => {
  const props = { open: true, prefill: { buildingId: building, roomId: room } };
  const { result, rerender } = renderHook(() => useContractFormState(props));
  await waitFor(() => expect(result.current.selectedRoomId).toBe(room));
  expect(result.current.getDraftPayload()).not.toHaveProperty('assets');
  defaults.suggested = { [room]: { data: { lines: [fridge], notes: [] } } };
  rerender();
  expect(result.current.getDraftPayload().assets).toEqual([fridge]);
  act(() => result.current.assets.setLines([]));
  expect(result.current.getDraftPayload().assets).toEqual([]);
});

it('lỗi tải tài sản không nằm trong các nguồn chặn lưu', async () => {
  defaults.suggested = { [room]: { isError: true } };
  const props = { open: true, prefill: { buildingId: building, roomId: room } };
  const { result } = renderHook(() => useContractFormState(props));
  await waitFor(() => expect(result.current.assets.loadError).toBe(true));
  expect(result.current.sourceIssues).toEqual([]);
  expect(result.current.getDraftPayload()).not.toHaveProperty('assets');
});

it('mở nháp có tài sản: dùng đúng danh sách đã lưu và nội dung không lệch nháp', async () => {
  defaults.suggested = { [room]: { data: { lines: [fridge], notes: [] } } };
  const draft = makeDraft('Nháp có tài sản');
  draft.payload.assets = [chair];
  const { result } = renderHook(() => useContractFormState({ open: true, draft }));
  await waitFor(() => expect(result.current.assets.lines).toEqual([chair]));
  expect(result.current.assets.missingInDraft).toBe(false);
  expect(JSON.stringify(result.current.getDraftPayload())).toBe(JSON.stringify(contractDraftPayloadSchema.parse(draft.payload)));
});

it('mở nháp cũ: không tự điền tài sản, chỉ lấy đồ của phòng khi bấm', async () => {
  defaults.suggested = { [room]: { data: { lines: [fridge], notes: [] } } };
  const draft = makeDraft('Nháp cũ');
  const { result } = renderHook(() => useContractFormState({ open: true, draft }));
  await waitFor(() => expect(result.current.assets.missingInDraft).toBe(true));
  expect(result.current.assets.lines).toBeNull();
  expect(JSON.stringify(result.current.getDraftPayload())).toBe(JSON.stringify(contractDraftPayloadSchema.parse(draft.payload)));
  act(() => result.current.assets.takeFromRoom());
  expect(result.current.assets.missingInDraft).toBe(false);
  expect(result.current.getDraftPayload().assets).toEqual([fridge]);
});
