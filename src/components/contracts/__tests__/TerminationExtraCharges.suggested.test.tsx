// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ContractWithRelations } from '@/types/contract';
import type { ExtraChargeItem } from '@/lib/contractValidation';
import type { ExtraChargesDraft } from '@/lib/contractExitSettlementDrafts';

vi.mock('@/lib/meter-capture/service', () => ({ resolveMeterBilling: vi.fn().mockResolvedValue([]), readLatestApprovedReading: vi.fn().mockResolvedValue(null), readActiveElectricMeter: vi.fn().mockResolvedValue(null) }));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ selectedOrganizationId: 'org-a' }) }));
vi.mock('@/components/meter-readings/MeterEvidenceThumb', () => ({ MeterEvidenceThumb: () => null }));
vi.mock('@/hooks/useBuildingServices', () => ({ useBuildingServices: () => ({ data: [] }) }));
import { TerminationExtraCharges } from '../TerminationExtraCharges';

const contract = { id: 'c', room_id: 'r', rent_price: 3_000_000, contract_services: [], contract_customers: [], room: { building_id: 'b' } } as unknown as ContractWithRelations;
const fridge = { name: 'Đền hư: Tủ lạnh (1 cái)', amount: 0 }, chairs = { name: 'Đền mất: Ghế (2 cái)', amount: 0 };
const hint = 'Chưa nhập số tiền thì không tính.';
let items: ExtraChargeItem[] = [];
let draft: ExtraChargesDraft | null = null;
const valid = vi.fn();
type Props = Partial<Parameters<typeof TerminationExtraCharges>[0]>;
const onChange = (value: ExtraChargeItem[]) => { items = value; };
const onDraftChange = (value: ExtraChargesDraft) => { draft = value; };
const view = (props: Props = {}) => <TerminationExtraCharges contract={contract} chargeDate="2026-10-08" onChange={onChange} onValidityChange={valid} onDraftChange={onDraftChange} {...props} />;
const custom = () => items.filter(item => item.kind === 'CUSTOM');
/** Ô tiền nằm cùng hàng với ô tên. */
const amountBeside = (name: string) => screen.getByDisplayValue(name).parentElement!.querySelectorAll('input')[1];
beforeEach(() => { items = []; draft = null; valid.mockClear(); });
afterEach(cleanup);

it('món hư, mất thành dòng 0 đồng có nhắc; không gửi đi cho tới khi nhập tiền', async () => {
  render(view({ suggestedRows: [fridge, chairs] }));
  await waitFor(() => expect(valid).toHaveBeenLastCalledWith(true));
  expect(screen.getAllByText(hint)).toHaveLength(2);
  expect(custom()).toEqual([]);
  fireEvent.change(amountBeside(fridge.name), { target: { value: '300000' } });
  await waitFor(() => expect(custom()).toEqual([expect.objectContaining({ description: fridge.name, amount: 300_000 })]));
  expect(screen.getAllByText(hint)).toHaveLength(1);
});

it('không có món hư, mất thì khoản gửi đi và nháp y như trước', async () => {
  render(view());
  await waitFor(() => expect(valid).toHaveBeenLastCalledWith(true));
  const before = { items, draft };
  cleanup(); items = []; draft = null;
  render(view({ suggestedRows: [] }));
  await waitFor(() => expect(draft).not.toBeNull());
  expect({ items, draft }).toEqual(before);
  expect(screen.queryByText(hint)).toBeNull();
  expect(screen.queryByRole('button', { name: /theo biên bản trả phòng/ })).toBeNull();
});

it('mở nháp: không chèn trùng món đã có, món thiếu chỉ thêm khi bấm nút, xoá rồi không tự quay lại', () => {
  const saved = { fromDate: '', toDate: '', proratedAmount: 0, proratedTouched: true, cleaningAmount: 0, customRows: [{ name: fridge.name, amount: 500_000 }], meter: null } as ExtraChargesDraft;
  const shown = render(view({ suggestedRows: [fridge, chairs], initialDraft: saved }));
  expect(screen.getAllByDisplayValue(fridge.name)).toHaveLength(1);
  expect(screen.queryByDisplayValue(chairs.name)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Thêm 1 món hư, mất theo biên bản trả phòng' }));
  expect(screen.getByDisplayValue(chairs.name)).toBeTruthy();
  fireEvent.click(screen.getByDisplayValue(chairs.name).parentElement!.querySelector('button:last-of-type')!);
  shown.rerender(view({ suggestedRows: [{ ...fridge }, { ...chairs }], initialDraft: saved }));
  expect(screen.queryByDisplayValue(chairs.name)).toBeNull();
  expect(screen.queryByRole('button', { name: /theo biên bản trả phòng/ })).toBeNull();
});

it('biên bản tải về sau khi đã mở bước quyết toán thì hiện nút thêm, không đẩy dòng vào giữa lúc đang nhập', () => {
  const shown = render(view());
  shown.rerender(view({ suggestedRows: [fridge] }));
  expect(screen.queryByDisplayValue(fridge.name)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Thêm 1 món hư, mất theo biên bản trả phòng' }));
  expect(screen.getByDisplayValue(fridge.name)).toBeTruthy();
});

it('không vượt số dòng mà nháp quyết toán lưu được', async () => {
  const many = Array.from({ length: 40 }, (_, n) => ({ name: `Đền mất: Món ${n} (1 cái)`, amount: 0 }));
  render(view({ suggestedRows: many }));
  await waitFor(() => expect(draft?.customRows).toHaveLength(25));
  expect(screen.queryByRole('button', { name: /theo biên bản trả phòng/ })).toBeNull();
});

it('điện phòng cũ được tính đúng một lần theo mã khi có nháp và cập nhật lại theo chỉ số đã sửa',async()=>{
  const saved = { fromDate: '', toDate: '', proratedAmount: 0, proratedTouched: true, cleaningAmount: 0, customRows: [{ name: fridge.name, amount: 500_000 }], meter: null } as ExtraChargesDraft;
  const id='00000000-0000-4000-8000-000000000041';
  const old={name:'Điện phòng cũ 10',amount:476000,room_transfer_electric_charge_id:id};
  const shown=render(view({suggestedRows:[old,old],initialDraft:saved}));
  await waitFor(()=>expect(items.filter(x=>x.room_transfer_electric_charge_id===id)).toEqual([{kind:'CUSTOM',amount:476000,description:old.name,room_transfer_electric_charge_id:id}]));
  expect(screen.getAllByText(old.name)).toHaveLength(1);
  expect(draft?.customRows).toEqual(saved.customRows);
  shown.rerender(view({suggestedRows:[{...old,amount:441000}],initialDraft:saved}));
  await waitFor(()=>expect(items.find(x=>x.room_transfer_electric_charge_id===id)?.amount).toBe(441000));
});
