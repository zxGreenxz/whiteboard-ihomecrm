// @vitest-environment jsdom
// Đợt 6 (plan sửa khoá vĩnh viễn sau rớt mạng): trả lương, chốt / mở khoá tháng lương, thưởng/trừ lương.
//   - Trả lương từ màn Lương đi MỘT cửa thu_chi_tra_luong_v1 (lập phiếu và chi trong một giao dịch): tra mã yêu cầu trước,
//     cùng mã cùng nội dung ⇒ trả kết quả cũ, khác nội dung ⇒ 23505. Phần riêng của hook trả lương nằm ở
//     src/hooks/thu-chi/__tests__/cuaGhi.test.ts; ở đây là đường đi trọn từ màn Lương, một người và nhiều người.
// Máy chủ giả của hai việc còn lại dựng theo thân hàm production đọc ngày 25/11/2026:
//   - lock_salary_month_v2 / unlock_salary_month_v2 khoá công ty rồi mới tra mã yêu cầu trong canonical_write_operations:
//     cùng mã cùng phần băm ⇒ trả kết quả cũ; khác phần băm ⇒ 23505.
//   - unlock chỉ mở dòng đang LOCKED.
//   - thưởng/trừ ghi thẳng bảng salary_adjustments (mã khoản nhận giá trị do trình duyệt sinh).
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeRecordServer, pendingKeys, seedLegacyPending, type FakeRecordServer } from './fakeRecordServer';

const io = vi.hoisted(() => ({ server: undefined as unknown as FakeRecordServer, user: { id: 'actor' } as { id: string } | null }));
vi.mock('react', async original => ({ ...await original<typeof import('react')>(), useRef: (current: unknown) => ({ current }) }));
vi.mock('@tanstack/react-query', () => ({
  useMutation: (options: { mutationFn: unknown }) => ({ ...options, mutateAsync: options.mutationFn, isPending: false }),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));
vi.mock('@/lib/moneyBatch', () => ({ startMoneyBatch: () => ({ progress: () => undefined, end: async () => undefined }) }));
vi.mock('@/lib/authSession', () => ({ getSessionUser: async () => io.user }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { from: (table: string) => io.server.from(table), get rpc() { return io.server.rpc; } } }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), info: vi.fn(), error: vi.fn(), warning: vi.fn() } }));
vi.mock('@/lib/rentSupportSalary', async original => ({ ...await original<typeof import('@/lib/rentSupportSalary')>(), salaryBridgeRequired: async () => false }));

import type { SalManager } from '@/lib/managerSalary';
import { useLockSalaryMonth, useSaveSalaryAdjustment, useUnlockSalaryMonth, type SaveAdjustmentInput } from '../useManagerSalary';
import { useSalaryPayment, type SalaryPayMany, type SalaryPayOne } from '../useSalaryPayment';

type Row = Record<string, unknown>;
const STAFF = '11111111-1111-4111-8111-111111111111';
const PERIOD = '2026-10-01';
const run = <T,>(options: unknown) => (options as { mutationFn: (input: T) => Promise<unknown> }).mutationFn;
const calls = (name: string) => io.server.rpcCalls.filter(call => call.name === name);
const keysOf = (name: string) => calls(name).map(call => call.args.p_idempotency_key);

/** Bảng mã yêu cầu kiểu canonical_write_operations: khoá công ty rồi tra mã (máy chủ giả chạy tuần tự là đúng nghĩa đó). */
function keyed(name: string, hashOf: (args: Row) => string, write: (args: Row) => { data: unknown; error: unknown }) {
  const claims = new Map<string, { hash: string; response: unknown }>();
  io.server.rpcHandlers[name] = args => {
    const key = String(args.p_idempotency_key);
    const claim = claims.get(key);
    if (claim) return claim.hash === hashOf(args) ? { data: claim.response, error: null } : { data: null, error: { code: '23505', message: 'idempotency_key đã dùng với nội dung khác' } };
    const result = write(args);
    if (!result.error) claims.set(key, { hash: hashOf(args), response: result.data });
    return result;
  };
  return claims;
}

const NGUOI_KHAC = '22222222-2222-4222-8222-222222222222';
const dongLuong = (id: string, name: string): SalManager => ({
  id, name, short: name, alias: '', role: 'Quản lý', initials: 'M', tone: 'primary', workdays: 20, base: 5_000_000, roomRent: 0, incomeGoal: 0,
  bonusAuto: [], adjustments: [], investment: 0, investmentBy: [], investmentLocked: true, commission: 0, commissionItems: [], commissionFlagged: [],
  advance: 0, advanceItems: [], roomRentItems: [], roomRentInvoice: null, paid: 0,
  stats: { jobs: 0, repairs: 0, afterHour: 0, workdays: 20, streak: 0 }, trend: [], status: 'DRAFT', salaryMonthlyId: null, ledger: [],
});
const manLuong = () => renderHook(() => useSalaryPayment({ periodMonth: PERIOD, managers: [dongLuong(STAFF, 'Nhân viên mẫu'), dongLuong(NGUOI_KHAC, 'Người thứ hai')] })).result.current;
const noiTra = { cashbookId: 'so-a', paidOn: '2026-11-05', attachmentUrls: ['kho/anh-1.jpg'], note: '' };
const traMotNguoi = (over: Partial<SalaryPayOne> = {}) => manLuong().payOne({ ...noiTra, staffId: STAFF, staffName: 'Nhân viên mẫu', amount: 4_000_000, ...over });
const traNhieuNguoi = (over: Partial<SalaryPayMany> = {}) => manLuong().payMany({
  ...noiTra, rows: [{ staffId: STAFF, staffName: 'Nhân viên mẫu', amount: 4_000_000 }, { staffId: NGUOI_KHAC, staffName: 'Người thứ hai', amount: 3_000_000 }], ...over,
});
const lanTra = () => calls('thu_chi_tra_luong_v1').map(call => call.args.input as Row);
let phieuLuong: Row[] = [];
/** Lập phiếu lương và chi trong một giao dịch: tra mã trước, mã đã xong thì trả đúng kết quả cũ. */
function moCuaTraLuong() {
  const daXong = new Map<string, { noiDung: string; traVe: unknown }>();
  io.server.rpcHandlers.thu_chi_tra_luong_v1 = args => {
    const input = args.input as Row, ma = String(input.idempotencyKey), noiDung = JSON.stringify(input), cu = daXong.get(ma);
    if (cu) return cu.noiDung === noiDung ? { data: cu.traVe, error: null } : { data: null, error: { code: '23505', message: `idempotency key ${ma} reused with a different payload for thu_chi_tra_luong_v1` } };
    phieuLuong.push(input);
    const traVe = { voucherId: `v-${phieuLuong.length}`, postingId: `p-${phieuLuong.length}`, rentOffset: 0 };
    daXong.set(ma, { noiDung, traVe });
    return { data: traVe, error: null };
  };
}

beforeEach(() => {
  localStorage.clear();
  vi.useRealTimers();
  phieuLuong = [];
  io.user = { id: 'actor' };
  io.server = fakeRecordServer();
});

describe('trả lương từ màn Lương (thu_chi_tra_luong_v1, cách B)', () => {
  beforeEach(moCuaTraLuong);

  it('một lần bấm là một lệnh, mang đủ sổ, ngày, ảnh; màn Lương không ghi thẳng bảng nào', async () => {
    await expect(traMotNguoi()).resolves.toMatchObject({ voucherId: 'v-1', postingId: 'p-1' });
    expect(io.server.rpcCalls.map(call => call.name)).toEqual(['thu_chi_tra_luong_v1']);
    expect(lanTra()[0]).toMatchObject({ staffId: STAFF, periodMonth: PERIOD, takeHome: 4_000_000, expectedPaid: 0, cashbookId: 'so-a', paidOn: '2026-11-05', attachmentUrls: ['kho/anh-1.jpg'], note: null });
    expect(io.server.inserts).toEqual([]);
    expect(pendingKeys()).toEqual([]);
  });

  it.each(['drop-before', 'drop-after'] as const)('rớt mạng %s: bấm lại gửi đúng mã cũ, một phiếu lương, dấu được gỡ', async kieu => {
    io.server.failNext('thu_chi_tra_luong_v1', 'rpc', kieu);
    await expect(traMotNguoi()).rejects.toMatchObject({ outcome: 'unknown' });
    await expect(traMotNguoi()).resolves.toMatchObject({ voucherId: 'v-1' });
    expect(lanTra()).toHaveLength(2);
    expect(new Set(lanTra().map(input => input.idempotencyKey)).size).toBe(1);
    expect(phieuLuong).toHaveLength(1);
    expect(pendingKeys()).toEqual([]);
  });

  it('dấu của bản web trước còn treo cho đúng người và kỳ: chưa đoán được đã trả chưa ⇒ không gửi, giữ dấu', async () => {
    seedLegacyPending({ namespace: 'salary-payout', userId: 'actor', organizationId: 'actor-scope', businessKey: `${STAFF}-${PERIOD}` }, new Date(Date.now() - 10 * 60_000));
    await expect(traMotNguoi()).rejects.toMatchObject({ message: expect.stringContaining('đối chiếu') });
    expect(lanTra()).toEqual([]);
    expect(pendingKeys()).toHaveLength(1);
  });

  it.each([['số tiền', { amount: 3_000_000 }], ['sổ quỹ', { cashbookId: 'so-b' }], ['ngày chi', { paidOn: '2026-11-06' }]])('lần trước chưa rõ mà đổi %s: chặn kèm cách gỡ, không gửi; chọn lại như cũ thì nhận đúng phiếu cũ', async (_ten, doi) => {
    io.server.failNext('thu_chi_tra_luong_v1', 'rpc', 'drop-after');
    await expect(traMotNguoi()).rejects.toBeTruthy();
    await expect(traMotNguoi(doi)).rejects.toMatchObject({ message: expect.stringContaining('Chọn lại đúng như lần trước') });
    expect(lanTra()).toHaveLength(1);
    expect(pendingKeys()).toHaveLength(1);
    await expect(traMotNguoi()).resolves.toMatchObject({ voucherId: 'v-1' });
    expect(phieuLuong).toHaveLength(1);
  });

  it('bấm lại với ảnh vừa tải lại mà lần trước đã trả: báo đã trả, không trả lần hai', async () => {
    io.server.failNext('thu_chi_tra_luong_v1', 'rpc', 'drop-after');
    await expect(traMotNguoi()).rejects.toBeTruthy();
    await expect(traMotNguoi({ attachmentUrls: ['kho/anh-2.jpg'] })).rejects.toMatchObject({ outcome: 'failure', alreadyRecorded: true, message: expect.stringContaining('đã được trả ở lần bấm trước') });
    expect(phieuLuong).toHaveLength(1);
    expect(pendingKeys()).toEqual([]);
  });

  it('trả nhiều người: mỗi người một lệnh, mã yêu cầu riêng, chung sổ, ngày và ảnh', async () => {
    await expect(traNhieuNguoi()).resolves.toBeUndefined();
    expect(lanTra().map(input => [input.staffId, input.takeHome])).toEqual([[STAFF, 4_000_000], [NGUOI_KHAC, 3_000_000]]);
    expect(new Set(lanTra().map(input => input.idempotencyKey)).size).toBe(2);
    expect(lanTra().every(input => input.cashbookId === 'so-a' && input.paidOn === '2026-11-05')).toBe(true);
    expect(pendingKeys()).toEqual([]);
  });

  it('trả nhiều người, người đầu rớt mạng: vẫn trả người sau, nói rõ ai chưa xong; trả lại riêng người đó thì đúng mã cũ', async () => {
    io.server.failNext('thu_chi_tra_luong_v1', 'rpc', 'drop-after');
    await expect(traNhieuNguoi()).rejects.toMatchObject({ outcome: 'partial', message: expect.stringMatching(/1\/2 người.*Nhân viên mẫu/), completed: [expect.objectContaining({ id: 'v-2' })] });
    expect(pendingKeys()).toHaveLength(1);
    await expect(traMotNguoi()).resolves.toMatchObject({ voucherId: 'v-1' });
    expect(lanTra()[2].idempotencyKey).toBe(lanTra()[0].idempotencyKey);
    expect(phieuLuong).toHaveLength(2);
    expect(pendingKeys()).toEqual([]);
  });

  it('người nhận không còn trên bảng lương: không gửi (thiếu tiền phòng và phần lợi nhuận của người đó)', async () => {
    await expect(traMotNguoi({ staffId: '33333333-3333-4333-8333-333333333333' })).rejects.toMatchObject({ outcome: 'failure', message: expect.stringContaining('Tải lại bảng lương') });
    expect(lanTra()).toEqual([]);
    expect(pendingKeys()).toEqual([]);
  });

  it('hết phiên: không ghi dấu, không gửi', async () => {
    io.user = null;
    await expect(traMotNguoi()).rejects.toMatchObject({ code: 'PGRST301' });
    expect(lanTra()).toEqual([]);
    expect(pendingKeys()).toEqual([]);
  });

  it('dấu lưu trên máy không chứa tên nhân viên', async () => {
    io.server.failNext('thu_chi_tra_luong_v1', 'rpc', 'drop-before');
    await expect(traMotNguoi()).rejects.toBeTruthy();
    expect(localStorage.getItem(pendingKeys()[0]!) ?? '').not.toContain('Nhân viên mẫu');
  });
});

const lockArgs = { ownerId: 'owner', periodMonth: PERIOD, managers: [] };
function installLock() {
  let writes = 0;
  keyed('lock_salary_month_v2', args => JSON.stringify([args.p_period_month, args.p_managers]), args => {
    writes += 1;
    return { data: { state: 'LOCKED', period_month: args.p_period_month, locked_count: 0 }, error: null };
  });
  return () => writes;
}

describe('chốt tháng lương (lock_salary_month_v2, cách B)', () => {
  it('lệnh không tới máy chủ: gửi lại ngay đúng mã cũ', async () => {
    const writes = installLock();
    io.server.failNext('lock_salary_month_v2', 'rpc', 'drop-before');
    await expect(run(useLockSalaryMonth())(lockArgs)).rejects.toBeTruthy();
    await expect(run(useLockSalaryMonth())(lockArgs)).resolves.toEqual({ count: 0 });
    expect(new Set(keysOf('lock_salary_month_v2')).size).toBe(1);
    expect(writes()).toBe(1);
    expect(pendingKeys()).toEqual([]);
  });

  it('tới nhưng mất phản hồi: gửi lại cùng mã nhận kết quả cũ, chỉ một lần chốt', async () => {
    const writes = installLock();
    io.server.failNext('lock_salary_month_v2', 'rpc', 'drop-after');
    await expect(run(useLockSalaryMonth())(lockArgs)).rejects.toBeTruthy();
    await expect(run(useLockSalaryMonth())(lockArgs)).resolves.toEqual({ count: 0 });
    expect(keysOf('lock_salary_month_v2')).toHaveLength(2);
    expect(new Set(keysOf('lock_salary_month_v2')).size).toBe(1);
    expect(writes()).toBe(1);
  });

  it('dấu cũ gieo sẵn: gửi lại đúng mã của dấu', async () => {
    installLock();
    seedLegacyPending({ namespace: 'salary-lock', userId: 'actor', organizationId: 'actor-scope', businessKey: `lock-owner-${PERIOD}` }, new Date(Date.now() - 10 * 60_000));
    await expect(run(useLockSalaryMonth())(lockArgs)).resolves.toEqual({ count: 0 });
    expect(keysOf('lock_salary_month_v2')).toEqual(['legacy-attempt']);
    expect(pendingKeys()).toEqual([]);
  });

  it('gửi lại mà máy chủ báo trùng mã (lần trước đã chốt với số liệu khác): báo đã chốt ở lần trước, gỡ dấu', async () => {
    installLock();
    io.server.failNext('lock_salary_month_v2', 'rpc', 'drop-after');
    await expect(run(useLockSalaryMonth())(lockArgs)).rejects.toBeTruthy();
    const changed = { ...lockArgs, managers: [] as never[] };
    io.server.rpcHandlers.lock_salary_month_v2 = () => ({ data: null, error: { code: '23505', message: 'idempotency_key đã dùng với nội dung khác' } });
    await expect(run(useLockSalaryMonth())(changed)).rejects.toMatchObject({ alreadyRecorded: true, message: expect.stringContaining('đã được chốt ở lần gửi trước') });
    expect(pendingKeys()).toEqual([]);
  });
});

const unlockArgs = { periodMonth: PERIOD, staffIds: [STAFF] };
function installUnlock() {
  io.server.rows.salary_monthly = [{ id: 'sm1', staff_id: STAFF, period_month: PERIOD, status: 'LOCKED' }];
  let writes = 0;
  keyed('unlock_salary_month_v2', args => JSON.stringify([args.p_period_month, args.p_staff_ids]), args => {
    writes += 1;
    const rows = io.server.rows.salary_monthly.filter(row => row.status === 'LOCKED' && (args.p_staff_ids as string[]).includes(String(row.staff_id)));
    rows.forEach(row => { row.status = 'DRAFT'; });
    return { data: { state: 'DRAFT', period_month: args.p_period_month, unlocked_count: rows.length }, error: null };
  });
  return () => writes;
}

describe('mở khoá tháng lương (cách C: đọc trạng thái tháng)', () => {
  it('lệnh không tới máy chủ: tháng còn khoá ⇒ gửi lại ngay đúng mã cũ', async () => {
    const writes = installUnlock();
    io.server.failNext('unlock_salary_month_v2', 'rpc', 'drop-before');
    await expect(run(useUnlockSalaryMonth())(unlockArgs)).rejects.toBeTruthy();
    await expect(run(useUnlockSalaryMonth())(unlockArgs)).resolves.toEqual({ count: 1 });
    expect(new Set(keysOf('unlock_salary_month_v2')).size).toBe(1);
    expect(writes()).toBe(1);
    expect(pendingKeys()).toEqual([]);
  });

  it('tới nhưng mất phản hồi: đọc thấy tháng đã mở ⇒ báo đã mở, không gửi lần hai', async () => {
    const writes = installUnlock();
    io.server.failNext('unlock_salary_month_v2', 'rpc', 'drop-after');
    await expect(run(useUnlockSalaryMonth())(unlockArgs)).rejects.toBeTruthy();
    await expect(run(useUnlockSalaryMonth())(unlockArgs)).resolves.toMatchObject({ count: 0, alreadyUnlocked: true });
    expect(calls('unlock_salary_month_v2')).toHaveLength(1);
    expect(writes()).toBe(1);
    expect(pendingKeys()).toEqual([]);
  });

  it('dấu cũ gieo sẵn mà tháng còn khoá: gửi lại đúng mã của dấu', async () => {
    installUnlock();
    seedLegacyPending({ namespace: 'salary-unlock', userId: 'actor', organizationId: 'actor-scope', businessKey: `unlock-${PERIOD}` }, new Date(Date.now() - 10 * 60_000));
    await expect(run(useUnlockSalaryMonth())(unlockArgs)).resolves.toEqual({ count: 1 });
    expect(keysOf('unlock_salary_month_v2')).toEqual(['legacy-attempt']);
  });

  it('đọc trạng thái hỏng: giữ dấu, không gửi', async () => {
    installUnlock();
    io.server.failNext('unlock_salary_month_v2', 'rpc', 'drop-before');
    await expect(run(useUnlockSalaryMonth())(unlockArgs)).rejects.toBeTruthy();
    io.server.failNext('salary_monthly', 'read', 'drop-before');
    await expect(run(useUnlockSalaryMonth())(unlockArgs)).rejects.toMatchObject({ message: expect.stringContaining('đối chiếu') });
    expect(calls('unlock_salary_month_v2')).toHaveLength(1);
    expect(pendingKeys()).toHaveLength(1);
  });
});

const adjustment = (over: Partial<SaveAdjustmentInput> = {}): SaveAdjustmentInput => ({
  ownerId: 'owner', staffId: STAFF, periodMonth: PERIOD, kind: 'BONUS', label: 'Thưởng mẫu', amount: 500_000, note: null, ...over,
});
const adjustmentScope = (id = 'new') => ({ namespace: 'salary-adjustment', userId: 'actor', organizationId: 'actor-scope', businessKey: `owner-${STAFF}-${PERIOD}-${id}` });
function installAdjustments() {
  io.server.rows.salary_monthly = [{ id: 'sm1', staff_id: STAFF, period_month: PERIOD, status: 'DRAFT' }];
  io.server.rows.manager_salary_config = [{ staff_id: STAFF, organization_id: 'org-1', is_active: true, created_at: '2026-01-01' }];
  io.server.rows.salary_adjustments = [];
}
const adjustments = () => io.server.rows.salary_adjustments;

describe('thưởng/trừ lương (sửa: A; thêm: D theo mã khoản do trình duyệt sinh)', () => {
  it('thêm, lệnh không tới máy chủ: gửi lại ngay đúng mã khoản cũ, một khoản', async () => {
    installAdjustments();
    io.server.failNext('salary_adjustments', 'insert', 'drop-before');
    await expect(run<SaveAdjustmentInput>(useSaveSalaryAdjustment())(adjustment())).rejects.toBeTruthy();
    await expect(run<SaveAdjustmentInput>(useSaveSalaryAdjustment())(adjustment())).resolves.toMatchObject({ id: expect.any(String) });
    expect(adjustments()).toHaveLength(1);
    const ids = io.server.inserts.filter(item => item.table === 'salary_adjustments').map(item => (item.payload as Row).id);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(1);
    expect(pendingKeys()).toEqual([]);
  });

  it('thêm, tới nhưng mất phản hồi: tra đúng khoản theo mã, không thêm lần hai', async () => {
    installAdjustments();
    io.server.failNext('salary_adjustments', 'insert', 'drop-after');
    await expect(run<SaveAdjustmentInput>(useSaveSalaryAdjustment())(adjustment())).rejects.toBeTruthy();
    await expect(run<SaveAdjustmentInput>(useSaveSalaryAdjustment())(adjustment())).resolves.toMatchObject({ id: adjustments()[0]!.id });
    expect(adjustments()).toHaveLength(1);
    expect(io.server.inserts.filter(item => item.table === 'salary_adjustments')).toHaveLength(1);
    expect(pendingKeys()).toEqual([]);
  });

  it('thêm, mất phản hồi rồi bấm lại với nội dung khác: báo đã lưu ở lần trước kèm mã, không thêm', async () => {
    installAdjustments();
    io.server.failNext('salary_adjustments', 'insert', 'drop-after');
    await expect(run<SaveAdjustmentInput>(useSaveSalaryAdjustment())(adjustment())).rejects.toBeTruthy();
    await expect(run<SaveAdjustmentInput>(useSaveSalaryAdjustment())(adjustment({ amount: 700_000 }))).rejects.toMatchObject({ alreadyRecorded: true, recordIds: [adjustments()[0]!.id] });
    expect(adjustments()).toHaveLength(1);
    expect(pendingKeys()).toEqual([]);
  });

  it('dấu cũ gieo sẵn có khoản thêm tay sau giờ kẹt: báo «có thể đã lưu» kèm mã, không thêm', async () => {
    installAdjustments();
    const stuck = new Date(Date.now() - 10 * 60_000);
    adjustments().push({ id: 'adj-old', salary_monthly_id: 'sm1', source: 'MANUAL', label: 'Thưởng mẫu', created_at: new Date(stuck.getTime() + 1000).toISOString() });
    seedLegacyPending(adjustmentScope(), stuck);
    await expect(run<SaveAdjustmentInput>(useSaveSalaryAdjustment())(adjustment())).rejects.toMatchObject({ alreadyRecorded: true, recordIds: ['adj-old'] });
    expect(io.server.inserts.filter(item => item.table === 'salary_adjustments')).toHaveLength(0);
    expect(pendingKeys()).toEqual([]);
  });

  it('dấu cũ gieo sẵn (quá 2 phút) không thấy khoản nào: thêm đúng một khoản', async () => {
    installAdjustments();
    seedLegacyPending(adjustmentScope(), new Date(Date.now() - 10 * 60_000));
    await expect(run<SaveAdjustmentInput>(useSaveSalaryAdjustment())(adjustment())).resolves.toMatchObject({ id: expect.any(String) });
    expect(adjustments()).toHaveLength(1);
  });

  it('dấu cũ gieo sẵn dưới 2 phút không thấy khoản nào: chờ, chưa thêm (lệnh cũ có thể còn chạy)', async () => {
    installAdjustments();
    seedLegacyPending(adjustmentScope(), new Date(Date.now() - 30_000));
    await expect(run<SaveAdjustmentInput>(useSaveSalaryAdjustment())(adjustment())).rejects.toMatchObject({ message: expect.stringContaining('đối chiếu') });
    expect(io.server.inserts.filter(item => item.table === 'salary_adjustments')).toHaveLength(0);
    expect(pendingKeys()).toHaveLength(1);
  });

  it('sửa, mất phản hồi rồi bấm lại với giá trị khác trong 2 phút: chờ (lệnh cũ tới muộn có thể ghi đè), không gửi', async () => {
    installAdjustments();
    adjustments().push({ id: 'adj-1', salary_monthly_id: 'sm1', kind: 'BONUS', label: 'Cũ', amount: 100, note: null, source: 'MANUAL' });
    io.server.failNext('salary_adjustments', 'update', 'drop-before');
    await expect(run<SaveAdjustmentInput>(useSaveSalaryAdjustment())(adjustment({ id: 'adj-1' }))).rejects.toBeTruthy();
    await expect(run<SaveAdjustmentInput>(useSaveSalaryAdjustment())(adjustment({ id: 'adj-1', amount: 900_000 }))).rejects.toMatchObject({ message: expect.stringContaining('đối chiếu') });
    expect(adjustments()[0]).toMatchObject({ label: 'Cũ', amount: 100 });
    expect(pendingKeys()).toHaveLength(1);
  });

  it('sửa, tới nhưng mất phản hồi: chạy lại ngay, cùng giá trị', async () => {
    installAdjustments();
    adjustments().push({ id: 'adj-1', salary_monthly_id: 'sm1', kind: 'BONUS', label: 'Cũ', amount: 100, note: null, source: 'MANUAL' });
    io.server.failNext('salary_adjustments', 'update', 'drop-after');
    await expect(run<SaveAdjustmentInput>(useSaveSalaryAdjustment())(adjustment({ id: 'adj-1' }))).rejects.toBeTruthy();
    await expect(run<SaveAdjustmentInput>(useSaveSalaryAdjustment())(adjustment({ id: 'adj-1' }))).resolves.toMatchObject({ id: 'adj-1' });
    expect(adjustments()[0]).toMatchObject({ label: 'Thưởng mẫu', amount: 500_000 });
    expect(pendingKeys()).toEqual([]);
  });

  it('sửa, dấu cũ gieo sẵn (không mang dấu vân tay nội dung, quá 2 phút): chạy lại', async () => {
    installAdjustments();
    adjustments().push({ id: 'adj-1', salary_monthly_id: 'sm1', kind: 'BONUS', label: 'Cũ', amount: 100, note: null, source: 'MANUAL' });
    seedLegacyPending(adjustmentScope('adj-1'), new Date(Date.now() - 10 * 60_000));
    await expect(run<SaveAdjustmentInput>(useSaveSalaryAdjustment())(adjustment({ id: 'adj-1' }))).resolves.toMatchObject({ id: 'adj-1' });
    expect(pendingKeys()).toEqual([]);
  });

  it('sửa khớp 0 dòng (đã xoá hoặc không có quyền): từ chối rõ, không giữ dấu', async () => {
    installAdjustments();
    await expect(run<SaveAdjustmentInput>(useSaveSalaryAdjustment())(adjustment({ id: 'missing' }))).rejects.toMatchObject({ outcome: 'failure' });
    expect(pendingKeys()).toEqual([]);
  });

  it('hết phiên: không ghi dấu', async () => {
    installAdjustments();
    io.user = null;
    await expect(run<SaveAdjustmentInput>(useSaveSalaryAdjustment())(adjustment())).rejects.toMatchObject({ code: 'PGRST301' });
    expect(pendingKeys()).toEqual([]);
    expect(io.server.inserts).toEqual([]);
  });
});
