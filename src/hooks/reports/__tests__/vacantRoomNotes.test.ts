import { beforeEach, describe, expect, it, vi } from 'vitest';

// Giả lập profit_report_rooms_v1: máy chủ lọc hoá đơn đúng kỳ, chưa huỷ và chỉ trả thanh lý của HĐ không còn chạy; web dựng ghi chú.
// Phép lọc của chính hàm SQL do profitReportReadsMigration.test.ts chạy trên PostgreSQL. Số liệu giả, không phải dữ liệu thật.
const mocks = vi.hoisted(() => ({
  tables: {} as Record<string, Record<string, unknown>[]>, error: null as unknown, broken: '',
  calls: [] as { name: string; args: Record<string, unknown> }[],
}));

vi.mock('@tanstack/react-query', () => ({ useQuery: (options: unknown) => options }));
vi.mock('@/lib/authSession', () => ({ getSessionUser: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: {
  rpc: async (name: string, args: Record<string, unknown>) => {
    mocks.calls.push({ name, args });
    if (mocks.error) return { data: null, error: mocks.error };
    const { rooms, contracts, invoices, contract_terminations, contract_transfers } = mocks.tables;
    const month = String(args.p_month_end).slice(0, 7);
    const data: Record<string, unknown> = { rooms, contracts,
      invoices: invoices.filter((i) => i.billing_month === month && i.status !== 'CANCELLED'),
      terminations: contract_terminations.filter((t) => contracts.find((c) => c.id === t.contract_id)?.status !== 'ACTIVE'),
      transfers: contract_transfers };
    if (mocks.broken) delete data[mocks.broken];
    return { data, error: null };
  },
} }));

// useQuery bị mock thành hàm trả options ⇒ gọi như một hàm dựng truy vấn, ngoài React.
import { useVacantRoomNotes as vacantRoomNotesQuery } from '../realEstateReports';
import type { VacantRoomNote } from '../types';
import { summarizeRoomNotes } from '@/lib/profitReportChecks';

const MONTH_END = '2026-10-31';
/** Mã ngắn trong ca kiểm ⇒ uuid cố định. */
const u = (ma: string) => `00000000-0000-4000-8000-${[...ma].map((c) => c.charCodeAt(0).toString(16)).join('').padStart(12, '0')}`;
const room = (id: string) => ({ id: u(id), name: id.toUpperCase(), status: 'AVAILABLE', building_id: u('b1'), building_name: 'Toà Một' });
const contract = (id: string, room_id: string, status: string, start: string, end: string | null, actual: string | null = null) => ({
  id: u(id), room_id: u(room_id), status, start_date: start, start_billing_date: null, end_date: end, actual_end_date: actual, contract_number: `HD-${id}`,
});
const invoice = (id: string, contract_id: string, total: number, paid: number, extra: Record<string, unknown> = {}) => ({
  id: u(id), contract_id: u(contract_id), status: paid >= total ? 'PAID' : 'APPROVED', kind: 'MONTHLY', billing_month: '2026-10',
  total_amount: total, paid_amount: paid, remaining_amount: total - paid, is_overdue: false, ...extra,
});

beforeEach(() => {
  mocks.calls = [];
  mocks.error = null;
  mocks.broken = '';
  mocks.tables = {
    rooms: ['r1', 'r2', 'r3', 'r4', 'r5'].map(room),
    contracts: [
      contract('c1', 'r1', 'ACTIVE', '2026-01-01', '2026-12-31'),
      contract('c2', 'r2', 'ACTIVE', '2026-01-01', '2026-12-31'),
      // HĐ đã đổi phòng tại chỗ: hoá đơn còn ghi phòng cũ — vẫn khớp theo contract_id.
      contract('c3', 'r3', 'ACTIVE', '2026-01-01', '2026-12-31'),
      // r4: thanh lý giữa tháng có bản ghi thanh lý ⇒ phòng trống, không phải F46.
      contract('c4', 'r4', 'TERMINATED', '2026-01-01', '2026-12-31', '2026-10-10'),
      // r5: HĐ cũ kết thúc 03/10 KHÔNG thanh lý, không hoá đơn; HĐ mới từ 14/10 đã thu đủ.
      contract('c5', 'r5', 'TERMINATED', '2026-01-01', '2026-09-30', '2026-10-03'),
      contract('c6', 'r5', 'ACTIVE', '2026-10-14', '2027-10-13'),
      // Hết hạn 15/10, thanh lý đã duyệt, không hoá đơn ⇒ đã quyết toán, không cờ.
      contract('c7', 'r4', 'EXPIRED', '2026-01-01', '2026-10-15'),
      // Thanh lý NHÁP và chưa có hoá đơn kỳ ⇒ cờ.
      contract('c8', 'r4', 'TERMINATED', '2026-01-01', '2026-12-31', '2026-10-20'),
      // Kết thúc tháng trước ⇒ không thuộc F46 tháng này.
      contract('c9', 'r4', 'TERMINATED', '2026-01-01', '2026-12-31', '2026-09-20'),
    ],
    invoices: [
      invoice('i1', 'c1', 5_000_000, 0, { status: 'OVERDUE', is_overdue: true }),
      invoice('i3', 'c3', 4_000_000, 1_000_000),
      invoice('i6', 'c6', 3_000_000, 3_000_000),
      invoice('i5-old', 'c5', 1_000_000, 0, { billing_month: '2026-09' }),
      invoice('ix', 'c2', 9_000_000, 0, { status: 'CANCELLED' }),
      invoice('iset', 'c2', 500_000, 0, { kind: 'SETTLEMENT' }),
    ],
    contract_terminations: [
      { contract_id: u('c4'), termination_type: 'NORMAL', termination_date: '2026-10-10', actual_move_out_date: '2026-10-10', status: 'COMPLETED' },
      { contract_id: u('c7'), termination_type: 'NORMAL', termination_date: '2026-10-15', actual_move_out_date: null, status: 'APPROVED' },
      { contract_id: u('c8'), termination_type: 'NORMAL', termination_date: '2026-10-20', actual_move_out_date: null, status: 'DRAFT' },
      { contract_id: u('c5'), termination_type: 'NORMAL', termination_date: '2026-10-03', actual_move_out_date: null, status: 'CANCELLED' },
    ],
    contract_transfers: [],
  };
});

const run = (opts?: { includeEndedContracts?: boolean }, buildingIds: string[] = []) =>
  (vacantRoomNotesQuery(buildingIds, MONTH_END, true, opts) as unknown as { queryFn: () => Promise<Map<string, VacantRoomNote>> }).queryFn();

describe('useVacantRoomNotes — hoá đơn kỳ (F14)', () => {
  it('tách "chưa có hoá đơn" với "có hoá đơn chưa thu", khớp theo contract_id', async () => {
    const notes = await run();
    expect(notes.get(u('r1'))).toMatchObject({
      kind: 'active', invoiceState: 'unpaid', invoiceIds: [u('i1')], invoiceTotal: 5_000_000, invoicePaid: 0,
      invoiceRemaining: 5_000_000, invoiceOverdue: true,
    });
    // Hoá đơn huỷ và hoá đơn thanh lý không phải hoá đơn tiền phòng tháng.
    expect(notes.get(u('r2'))).toMatchObject({ kind: 'active', invoiceState: 'none', invoiceIds: [], invoiceRemaining: 0 });
    expect(notes.get(u('r3'))).toMatchObject({ kind: 'active', invoiceState: 'partial', invoiceRemaining: 3_000_000, invoiceOverdue: false });
    expect(notes.get(u('r5'))).toMatchObject({ kind: 'active', invoiceState: 'paid' });
    expect(notes.get(u('r4'))).toMatchObject({ kind: 'vacant', reason: expect.any(String) });
  });

  it('mặc định KHÔNG trả ghi chú HĐ kết thúc (nơi gọi cũ không vỡ)', async () => {
    const notes = await run();
    expect([...notes.keys()].filter((k) => k.startsWith('ended:'))).toEqual([]);
    expect([...notes.values()].every((n) => n.kind === 'active' || n.kind === 'vacant')).toBe(true);
  });

  it('đếm phòng trống theo ghi chú vacant (F45) qua summarizeRoomNotes', async () => {
    expect(summarizeRoomNotes(await run())).toMatchObject({
      vacantRooms: 1, missingInvoiceRooms: 1, unpaidInvoiceRooms: 1, unpaidInvoiceAmount: 5_000_000, overdueInvoiceRooms: 1,
    });
  });
});

describe('useVacantRoomNotes — HĐ kết thúc giữa tháng chưa thanh lý (F46)', () => {
  it('gắn cờ HĐ không có thanh lý, và thanh lý nháp chưa có hoá đơn kỳ', async () => {
    const notes = await run({ includeEndedContracts: true });
    const ended = [...notes.entries()].filter(([k]) => k.startsWith('ended:'));
    expect(ended.map(([k]) => k).sort()).toEqual([`ended:${u('c5')}`, `ended:${u('c8')}`]);
    expect(notes.get(`ended:${u('c5')}`)).toMatchObject({
      kind: 'ended_unsettled', roomId: u('r5'), contractId: u('c5'), contractNumber: 'HD-c5', endedOn: '2026-10-03',
      missingTermination: true, hasFinalInvoice: false, finalInvoiceRemaining: 0,
    });
    expect(notes.get(`ended:${u('c8')}`)).toMatchObject({ missingTermination: false, hasFinalInvoice: false });
    // Phòng r5 vẫn giữ ghi chú phòng của HĐ mới.
    expect(notes.get(u('r5'))).toMatchObject({ kind: 'active', invoiceState: 'paid' });
    expect(summarizeRoomNotes(notes).endedUnsettled).toBe(2);
  });

  it('không cờ khi đã có thanh lý và có hoá đơn cuối', async () => {
    mocks.tables.contract_terminations.push({
      contract_id: u('c5'), termination_type: 'NORMAL', termination_date: '2026-10-03', actual_move_out_date: null, status: 'DRAFT',
    });
    mocks.tables.invoices.push(invoice('i5', 'c5', 600_000, 0));
    const notes = await run({ includeEndedContracts: true });
    expect(notes.has(`ended:${u('c5')}`)).toBe(false);
  });

  it('có hoá đơn cuối nhưng chưa thanh lý vẫn cờ, kèm số còn nợ', async () => {
    mocks.tables.invoices.push(invoice('i5', 'c5', 600_000, 100_000, { kind: 'SETTLEMENT' }));
    const notes = await run({ includeEndedContracts: true });
    expect(notes.get(`ended:${u('c5')}`)).toMatchObject({ missingTermination: true, hasFinalInvoice: true, finalInvoiceRemaining: 500_000 });
  });
});

describe('useVacantRoomNotes — đọc đủ dòng (F57)', () => {
  it('một lệnh cho cả năm nhóm dữ liệu, gửi đúng kỳ và danh sách toà', async () => {
    await run(undefined, [u('b2'), u('b1')]);
    expect(mocks.calls).toEqual([{ name: 'profit_report_rooms_v1', args: { p_month_end: MONTH_END, p_building_ids: [u('b1'), u('b2')] } }]);
    await run();
    expect(mocks.calls[1].args.p_building_ids).toBeUndefined();
  });

  it('quá 1.000 phòng vẫn đủ, không cắt ở trần một trang của PostgREST', async () => {
    mocks.tables.rooms = Array.from({ length: 1201 }, (_, i) => room(`x${String(i).padStart(4, '0')}`));
    expect(summarizeRoomNotes(await run()).vacantRooms).toBe(1201);
  });

  it('lỗi đọc thì báo lỗi, không coi là "chưa có hoá đơn"', async () => {
    mocks.error = { code: '42501', message: 'denied' };
    await expect(run()).rejects.toBe(mocks.error);
  });

  it.each(['rooms', 'contracts', 'invoices', 'terminations', 'transfers'])('gói thiếu nhóm %s thì báo lỗi', async (nhom) => {
    mocks.broken = nhom;
    await expect(run()).rejects.toThrow('Không tải đủ dữ liệu phòng');
  });
});
