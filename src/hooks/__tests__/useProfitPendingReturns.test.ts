import { beforeEach, expect, it, vi } from 'vitest';
import { useProfitPendingReturns as pendingQueryOptions } from '../useProfitPendingReturns';
import { profitRowInvoiceIds, withPendingReturns, type PendingReturn, type ReturnRow } from '@/lib/profitPendingReturns';
import { NO_BUILDING_ID } from '@/lib/profitReportScope';

const read = vi.hoisted(() => vi.fn());
vi.mock('@/hooks/useContractExitCases', () => ({ readContractExitCases: read }));
vi.mock('@tanstack/react-query', () => ({ useQuery: (options: unknown) => options }));
type Options = { enabled: boolean; queryKey: unknown[]; queryFn: () => Promise<Map<string, PendingReturn>> };
const options = (org: string | null, buildings: string[]) => pendingQueryOptions(org, buildings) as unknown as Options;
const item = {
  id: 'case-1', version: 3,
  organization_id: 'org', building_id: 'b', contract_id: 'c', room_at_handover_id: 'r',
  state: 'PENDING', actual_move_out_on: '2026-12-31', current_kind: 'FORFEIT', initial_kind: 'EARLY_RETURN',
};
beforeEach(() => { read.mockReset(); });

it('đọc đủ trang trong phạm vi toà, dùng loại đã đổi và ngày trả thực tế, làm mới theo hồ sơ', async () => {
  expect(options(null, ['b']).enabled).toBe(false);
  expect(options('org', []).enabled).toBe(false);
  expect(options('org', [NO_BUILDING_ID]).enabled).toBe(false);
  const q = options('org', ['b', 'a', 'b']);
  expect(q.queryKey).toEqual(['contract-exit-cases', 'org', 'profit-pending', ['a', 'b']]);
  read.mockResolvedValueOnce({ items: [{ ...item, contract_id: 'done', state: 'FINALIZED' },
    { ...item, contract_id: 'other-org', organization_id: 'x' }, { ...item, contract_id: 'other-building', building_id: 'x' }],
    total: 4 }).mockResolvedValueOnce({ items: [item], total: 4 });
  const result = await q.queryFn();
  expect(read).toHaveBeenLastCalledWith({ state: 'PENDING', buildingIds: ['a', 'b'], limit: 100, offset: 3 }, 'org');
  expect([...result]).toEqual([['c', {
    roomId: 'r', month: '2026-12', kind: 'FORFEIT', caseId: 'case-1', version: 3, moveOutOn: '2026-12-31',
  }]]);
});

it('không biến lỗi quyền hoặc thiếu trang thành danh sách rỗng', async () => {
  const q = options('org', ['b']);
  read.mockRejectedValueOnce(new Error('permission')).mockResolvedValueOnce({ items: [], total: 1 });
  await expect(q.queryFn()).rejects.toThrow('permission');
  await expect(q.queryFn()).rejects.toThrow('Chưa tải đủ');
});

it('không gắn nhầm khách mới, phòng cũ, tháng khác hoặc dòng thanh lý, giữ ghi chú khi chưa thu', () => {
  const pending = new Map<string, PendingReturn>([['c', { roomId: 'r', month: '2026-12', kind: 'FORFEIT' }]]);
  const invoices = new Map([['old', { contractId: 'c', month: '2026-11' }],
    ['now', { contractId: 'c', month: '2026-12' }], ['new', { contractId: 'new', month: '2026-12' }]]);
  const rows: ReturnRow[] = [
    { invoiceId: 'old', roomId: 'r' }, { invoiceId: 'new', roomId: 'r' },
    { invoiceId: 'now', roomId: 'other' }, { invoiceId: 'now', roomId: 'r' },
    { roomId: 'r', isMissingInvoice: true, returnNote: { roomId: 'r', roomName: 'R', buildingId: 'b', buildingName: 'B',
      contractId: 'c', kind: 'ended_unsettled', finalInvoiceRemaining: 12000 } },
  ];
  const out = withPendingReturns(rows, '2026-12', invoices, pending, row => row === rows[3]);
  expect(out.filter(r => r.pendingReturn)).toEqual([{ ...rows[4], isMissingInvoice: false,
    pendingReturn: 'Trả Phòng - Bỏ cọc - Chờ Quyết Toán' }]);
  expect(withPendingReturns(rows, '2027-12', invoices, pending, () => false)).toEqual(rows);
});

it('đọc cả hoá đơn chưa thu và không gắn một lý do cho ghi chú gộp sai kỳ hay khác khách', () => {
  const pending = new Map<string, PendingReturn>([['c', { roomId: 'r', month: '2026-12', kind: 'FORFEIT' }]]);
  const invoices = new Map([['i', { contractId: 'c', month: '2026-12' }], ['other', { contractId: 'new', month: '2026-12' }],
    ['prev', { contractId: 'c', month: '2026-11' }]]);
  const unpaid = (invoiceIds: string[]): ReturnRow => ({ roomId: 'r', isMissingInvoice: true, returnNote: {
    roomId: 'r', roomName: 'R', buildingId: 'b', buildingName: 'B', kind: 'active', invoiceState: 'unpaid', invoiceIds,
  } });
  const mixed = [unpaid(['i', 'other']), unpaid(['i', 'prev']), unpaid(['i', 'missing'])];
  expect(profitRowInvoiceIds([{ invoiceId: 'normal' }, ...mixed])).toEqual(['normal', 'i', 'other', 'prev', 'missing']);
  expect(withPendingReturns(mixed, '2026-12', invoices, pending, () => false)).toEqual(mixed);
});
