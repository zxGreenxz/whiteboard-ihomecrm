// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AssetHandoverRecord } from '@/lib/assetHandover';
import type { ContractWithRelations } from '@/types/contract';
import { ContractAssetsCard } from '../ContractAssetsCard';
import type { ContractHistoryItem } from '../types';

const h = vi.hoisted(() => ({ query: {} as Record<string, unknown>, refetch: vi.fn(), dialog: vi.fn() }));
vi.mock('@/hooks/useAssetHandovers', () => ({
  useContractAssetHandovers: () => h.query,
  useVoidAssetHandover: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock('@/components/assets/handover/RecordAssetHandoverDialog', () => ({
  RecordAssetHandoverDialog: ({ onOpenChange, ...props }: { onOpenChange: (open: boolean) => void } & Record<string, unknown>) => {
    h.dialog(props);
    return <button onClick={() => onOpenChange(false)}>Đóng hộp</button>;
  },
}));
vi.mock('@/components/ui/attachment-lightbox', () => ({ AttachmentLightbox: () => null }));
vi.mock('@/lib/vnDate', async original => ({ ...await original<typeof import('@/lib/vnDate')>(), vnTodayISO: () => '2026-12-25' }));

const contract = (over: Partial<ContractWithRelations> = {}) => ({
  id: 'hd', room_id: 'p1', status: 'ACTIVE', start_date: '2026-12-01', end_date: '2027-12-01', actual_end_date: null,
  room: { id: 'p1', name: '101', building_id: 'toa-a', building: { id: 'toa-a', name: 'Toà A' } },
  contract_customers: [{ is_representative: false, customer: { full_name: 'Người ở cùng' } }, { is_representative: true, customer: { full_name: 'Khách Giả' } }],
  ...over,
}) as unknown as ContractWithRelations;

let seq = 0;
const record = (type: AssetHandoverRecord['type'], over: Partial<AssetHandoverRecord> = {}): AssetHandoverRecord => {
  seq += 1;
  return {
    id: `bb${seq}`, contract_id: 'hd', room_id: 'p1', type, handover_date: '2026-12-01', created_at: `2026-12-01T0${seq % 10}:00:00Z`,
    room_name: '101', building_name: 'Toà A', customer_name: 'Khách Giả', actor_name: 'Nhân viên Giả', notes: null,
    lines: [{ asset_id: null, name: 'Máy lạnh', quantity: 1, unit: 'cái', condition: 'GOOD', note: '' }], photos: [], voided_at: null, void_reason: null, exit_case_id: null, ...over,
  };
};
const loaded = (data: AssetHandoverRecord[]) => { h.query = { data, status: 'success', fetchStatus: 'idle', isLoading: false, isError: false, error: null, refetch: h.refetch }; };
const only = (action: string, buildingId = 'toa-a') => ({ contracts: { [action]: { org_wide: false, building_ids: [buildingId] } } });
const show = (value = contract(), perms: Parameters<typeof ContractAssetsCard>[0]['perms'] = only('handover'), history: ContractHistoryItem[] = []) =>
  render(<ContractAssetsCard contract={value} perms={perms} history={history} mobile />);
/** Khách rời phòng 099 (p0) sang phòng hiện tại. */
const moved = (transfer_date: string, over: Partial<ContractHistoryItem> = {}, details: Record<string, unknown> = {}): ContractHistoryItem => ({
  id: 'cp', type: 'transfer', status: 'COMPLETED', created_at: `${transfer_date}T02:00:00Z`,
  details: { old_room_id: 'p0', new_room_id: 'p1', old_room_name: '099', transfer_date, ...details }, ...over,
});
const press = (name: string) => { fireEvent.click(screen.getByRole('button', { name })); return h.dialog.mock.lastCall![0]; };
const ACTIONS = /Khai tài sản|nhận phòng|biên bản nhận|biên bản trả/;

beforeEach(() => { seq = 0; vi.clearAllMocks(); loaded([]); });
afterEach(cleanup);

it('hợp đồng đang ở mà chưa có danh sách: khai như biên bản nhận phòng, đóng hộp thì về thẻ', () => {
  show();
  expect(screen.getByText('Chưa có danh sách tài sản cho phòng này.')).toBeTruthy();
  expect(press('Khai tài sản')).toEqual({ open: true, contractId: 'hd', roomId: 'p1', type: 'CHECK_IN', defaultDate: undefined, subtitle: 'Phòng 101, Khách Giả' });
  fireEvent.click(screen.getByRole('button', { name: 'Đóng hộp' }));
  expect(screen.queryByRole('button', { name: 'Đóng hộp' })).toBeNull();
});

it('hợp đồng chưa tới ngày bắt đầu: khai danh sách theo hợp đồng, mang ngày bắt đầu', () => {
  show(contract({ start_date: '2027-01-05' }));
  expect(press('Khai tài sản')).toMatchObject({ type: 'AGREED', defaultDate: '2027-01-05' });
});

it.each([['2026-12-25', true], ['2026-12-26', false]])('có danh sách theo hợp đồng, ngày bắt đầu %s: nút xác nhận nhận phòng = %s', (start_date, offered) => {
  loaded([record('AGREED')]);
  show(contract({ start_date }));
  if (offered) expect(press('Xác nhận nhận phòng')).toMatchObject({ type: 'CHECK_IN' });
  else expect(press('Khai lại tài sản')).toMatchObject({ type: 'AGREED', defaultDate: start_date });
});

it('đã nhận phòng: hiện danh sách đang dùng mở sẵn, các biên bản cũ ở dưới, chỉ còn nút lập lại', () => {
  loaded([record('CHECK_IN', { handover_date: '2026-12-02' }), record('AGREED')]);
  const { container } = show();
  const items = [...container.querySelectorAll<HTMLElement>('[data-handover]')];
  expect(items.map(item => item.dataset.handover)).toEqual(['CHECK_IN', 'AGREED']);
  expect(items.map(item => item.querySelector('details')!.open)).toEqual([true, false]);
  expect(items[0].textContent).toContain('Người lập: Nhân viên Giả');
  expect(screen.getByRole('heading', { name: 'Biên bản khác' })).toBeTruthy();
  expect(screen.getAllByRole('button', { name: ACTIONS })).toHaveLength(1);
  expect(press('Lập lại biên bản nhận')).toMatchObject({ type: 'CHECK_IN' });
});

it('biên bản đã huỷ không được coi là danh sách đang dùng', () => {
  loaded([record('CHECK_IN', { voided_at: '2026-12-03T00:00:00Z', void_reason: 'Nhầm phòng' })]);
  show();
  expect(screen.getByText('Chưa có danh sách tài sản cho phòng này.')).toBeTruthy();
  expect(screen.getByText('Đã huỷ')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Khai tài sản' })).toBeTruthy();
});

it.each([['TERMINATED', '2026-12-20', '2026-12-20'], ['EXPIRED', null, undefined], ['TRANSFERRED', '2026-12-30', undefined], ['TERMINATED', null, undefined]] as const)(
  'hợp đồng %s, ngày trả %s, chưa có biên bản trả: lập biên bản trả phòng', (status, actual_end_date, defaultDate) => {
    loaded([record('CHECK_IN')]);
    show(contract({ status, actual_end_date }));
    expect(press('Lập biên bản trả phòng')).toMatchObject({ type: 'CHECK_OUT', defaultDate });
  });

it('đã có biên bản trả phòng: hết việc phải lập, biên bản trả đứng trên cùng', () => {
  loaded([record('CHECK_IN', { handover_date: '2026-12-22' }), record('CHECK_OUT', { handover_date: '2026-12-20' })]);
  const { container } = show(contract({ status: 'TERMINATED' }));
  expect(container.querySelector<HTMLElement>('[data-handover]')!.dataset.handover).toBe('CHECK_OUT');
  expect(screen.queryByRole('button', { name: ACTIONS })).toBeNull();
});

it('hợp đồng đã chuyển phòng: danh sách phòng cũ không tính cho phòng mới, và biên bản ghi rõ phòng', () => {
  loaded([record('CHECK_IN', { room_id: 'p0', room_name: '099' })]);
  show();
  expect(screen.getByText('Chưa có danh sách tài sản cho phòng này.')).toBeTruthy();
  expect(screen.getByText(/099, Toà A/)).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Khai tài sản' })).toBeTruthy();
  expect(press('Lập biên bản trả phòng 099')).toMatchObject({ type: 'CHECK_OUT', roomId: 'p0', subtitle: 'Phòng 099, Khách Giả' });
});

it('phòng cũ đã có biên bản trả thì không mời lập nữa; khách quay lại đúng phòng đó thì khai lại từ đầu', () => {
  const old = [record('CHECK_IN', { room_id: 'p0', room_name: '099' }), record('CHECK_OUT', { room_id: 'p0', room_name: '099', handover_date: '2026-12-10' })];
  loaded(old);
  show();
  expect(screen.queryByRole('button', { name: /trả phòng 099/ })).toBeNull();
  cleanup();
  show(contract({ room_id: 'p0' }));
  expect(screen.getByText('Chưa có danh sách tài sản cho phòng này.')).toBeTruthy();
  expect(press('Khai tài sản')).toMatchObject({ type: 'CHECK_IN', roomId: 'p0' });
});

it('hợp đồng ký trước khi có biên bản mà vừa chuyển phòng: vẫn lập bù được biên bản trả phòng cũ, mang ngày chuyển', () => {
  show(contract(), only('handover'), [moved('2026-12-24')]);
  expect(press('Lập biên bản trả phòng 099')).toMatchObject({ type: 'CHECK_OUT', roomId: 'p0', defaultDate: '2026-12-24', subtitle: 'Phòng 099, Khách Giả' });
});

it.each([
  ['đã có biên bản trả lập sau lần chuyển', [moved('2026-12-20')], { created_at: '2026-12-20T03:00:00Z' }, false],
  ['biên bản trả đó đã huỷ', [moved('2026-12-20')], { created_at: '2026-12-20T03:00:00Z', voided_at: '2026-12-21T00:00:00Z' }, true],
  ['biên bản trả là của lần rời trước đó', [moved('2026-12-20')], { created_at: '2026-12-05T03:00:00Z' }, true],
  ['chuyển đã hơn 30 ngày', [moved('2026-11-24')], null, false],
  ['lần chuyển chưa hoàn tất', [moved('2026-12-20', { status: 'CANCELLED' })], null, false],
  ['sang nhượng, không đổi phòng', [moved('2026-12-20', {}, { new_room_id: 'p0' })], null, false],
  ['đã quay lại đúng phòng đó', [moved('2026-12-20', {}, { old_room_id: 'p1', new_room_id: 'p0' })], null, false],
] as const)('lập bù biên bản trả phòng cũ khi %s: có nút = %s', (_name, history, out, offered) => {
  loaded(out ? [record('CHECK_OUT', { room_id: 'p0', room_name: '099', handover_date: '2026-12-20', ...out })] : []);
  show(contract(), only('handover'), [...history]);
  expect(!!screen.queryByRole('button', { name: /^Lập biên bản trả phòng/ })).toBe(offered);
});

it('khách rời phòng rồi quay lại, sau đó thanh lý: biên bản trả của lần trước không thay cho lần này', () => {
  loaded([record('CHECK_IN'), record('CHECK_OUT', { handover_date: '2026-12-10' }), record('CHECK_IN', { handover_date: '2026-12-15' })]);
  const { container } = show(contract({ status: 'TERMINATED', actual_end_date: '2026-12-24' }));
  expect(container.querySelector<HTMLElement>('[data-handover]')!.dataset.handover).toBe('CHECK_IN');
  expect(press('Lập biên bản trả phòng')).toMatchObject({ type: 'CHECK_OUT', defaultDate: '2026-12-24' });
});

it('khách quay lại phòng cũ mà lần quay lại không lưu được biên bản nhận: thanh lý xong vẫn có nút lập bù', () => {
  const back = moved('2026-12-15', {}, { old_room_id: 'p0', new_room_id: 'p1' });
  const firstOut = record('CHECK_OUT', { handover_date: '2026-12-10', created_at: '2026-12-10T03:00:00Z' });
  const ended = contract({ status: 'TERMINATED', actual_end_date: '2026-12-24' });
  loaded([record('CHECK_IN'), firstOut]);
  show(ended, only('handover'), [back]);
  expect(screen.getByText('Chưa có danh sách tài sản cho phòng này.')).toBeTruthy();
  expect(press('Lập biên bản trả phòng')).toMatchObject({ type: 'CHECK_OUT', roomId: 'p1' });
  cleanup();
  loaded([record('CHECK_IN'), firstOut, record('CHECK_OUT', { handover_date: '2026-12-24', created_at: '2026-12-24T03:00:00Z' })]);
  show(ended, only('handover'), [back]);
  expect(screen.queryByRole('button', { name: 'Lập biên bản trả phòng' })).toBeNull();
});

it('bản nháp không có nút lập biên bản', () => {
  show(contract({ status: 'DRAFT' }));
  expect(screen.queryByRole('button', { name: ACTIONS })).toBeNull();
});

it.each([
  ['handover', 'toa-a', true, true], ['create', 'toa-a', true, false], ['terminate', 'toa-a', false, false], ['view', 'toa-a', false, false], ['handover', 'toa-khac', false, false],
])('quyền %s ở %s: lập biên bản nhận = %s, huỷ = %s', (action, building, canRecord, canVoid) => {
  loaded([record('CHECK_IN')]);
  show(contract(), only(action, building));
  expect(!!screen.queryByRole('button', { name: 'Lập lại biên bản nhận' })).toBe(canRecord);
  expect(!!screen.queryByRole('button', { name: 'Huỷ biên bản' })).toBe(canVoid);
});

it.each([['terminate', true], ['create', false]])('quyền %s lập biên bản trả phòng = %s', (action, allowed) => {
  show(contract({ status: 'TERMINATED' }), only(action));
  expect(!!screen.queryByRole('button', { name: 'Lập biên bản trả phòng' })).toBe(allowed);
});

it('chưa đọc được thì báo lỗi kèm Tải lại, không mời khai lại danh sách', async () => {
  h.query = { data: undefined, status: 'error', fetchStatus: 'idle', isLoading: false, isError: true, error: new Error('mất mạng'), refetch: h.refetch };
  show();
  expect(screen.getByRole('alert').textContent).toContain('Chưa tải được tài sản bàn giao của hợp đồng.');
  expect(screen.queryByRole('button', { name: ACTIONS })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Tải lại' }));
  await waitFor(() => expect(h.refetch).toHaveBeenCalled());
});

it('khung máy tính cũng có đủ danh sách và nút', () => {
  render(<ContractAssetsCard contract={contract()} perms={only('handover')} history={[]} />);
  expect(screen.getByText('Tài sản bàn giao')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Khai tài sản' })).toBeTruthy();
});
