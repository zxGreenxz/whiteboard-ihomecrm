import { vi } from 'vitest';
import type { AssetHandoverRecord, AssetLine } from '@/lib/assetHandover';

/** Dữ liệu tài sản cho bản giả `useAssetHandovers`; mặc định chưa có biên bản, kho phòng trống. */
export const handoverState = {
  records: [] as AssetHandoverRecord[],
  stock: {} as Record<string, { lines: AssetLine[]; notes: string[] }>,
  failed: false,
  record: vi.fn(),
  refetch: vi.fn(),
};
const NO_STOCK = { lines: [], notes: [] };
const query = <T>(data: T, enabled = true) => ({
  data: enabled && !handoverState.failed ? data : undefined, isError: handoverState.failed, isPending: false, refetch: handoverState.refetch,
});
export const assetHandoverHooks = {
  useContractAssetHandovers: (_id: string, enabled?: boolean) => query(handoverState.records, enabled),
  useSuggestedAssetLines: (roomId: string | null, enabled?: boolean) => query(handoverState.stock[roomId ?? ''] ?? NO_STOCK, enabled !== false && !!roomId),
  useRecordAssetHandover: () => ({ mutateAsync: handoverState.record, isPending: false }),
  useVoidAssetHandover: () => ({ mutateAsync: vi.fn(), isPending: false }),
};

export function resetHandoverState() {
  Object.assign(handoverState, { records: [], stock: {}, failed: false });
  handoverState.record.mockReset().mockResolvedValue({});
  handoverState.refetch.mockReset();
}

export const assetLine = (name: string, overrides: Partial<AssetLine> = {}): AssetLine =>
  ({ asset_id: null, name, quantity: 1, unit: 'cái', condition: 'GOOD', note: '', ...overrides }) as AssetLine;

export const handoverRecord = (overrides: Partial<AssetHandoverRecord>): AssetHandoverRecord => ({
  id: 'bien-ban', contract_id: 'contract', room_id: 'room', type: 'CHECK_IN', handover_date: '2026-01-01', created_at: '2026-01-01T03:00:00Z',
  room_name: '101', building_name: 'Toà A', customer_name: 'Khách A', actor_name: 'Quản lý', notes: '', lines: [], photos: [], voided_at: null, void_reason: null, exit_case_id: null,
  ...overrides,
}) as AssetHandoverRecord;
