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
import { salaryLockFailure, SalaryLockRejectedBeforePay, type SalaryLockBeforePayment } from '@/lib/salaryPayAndLock';
import { salaryProfitFailure } from '@/lib/salaryProfit';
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
const manLuong = (lockBeforePay?: SalaryLockBeforePayment) => renderHook(() => useSalaryPayment({
  periodMonth: PERIOD, managers: [dongLuong(STAFF, 'Nhân viên mẫu'), dongLuong(NGUOI_KHAC, 'Người thứ hai')], lockBeforePay,
})).result.current;
const noiTra = { cashbookId: 'so-a', paidOn: '2026-11-05', attachmentUrls: ['kho/anh-1.jpg'], note: '' };
const traMotNguoi = (over: Partial<SalaryPayOne> = {}) => manLuong().payOne({ ...noiTra, staffId: STAFF, staffName: 'Nhân viên mẫu', amount: 4_000_000, ...over });
const traNhieuNguoi = (over: Partial<SalaryPayMany> = {}) => manLuong().payMany({
  ...noiTra, rows: [{ staffId: STAFF, staffName: 'Nhân viên mẫu', amount: 4_000_000 }, { staffId: NGUOI_KHAC, staffName: 'Người thứ hai', amount: 3_000_000 }], ...over,
});
const lanTra = () => calls('thu_chi_tra_luong_v1').map(call => call.args.input as Row);

const amountOnLockedSalary = (takehome: number) => ({ takehome, gross: takehome, autoSum: 0, adjSum: 0, bonus: 0 });

describe('Trả và chốt theo người', () => {
  const payment = { ...noiTra, staffId: STAFF, staffName: 'Nhân viên mẫu', amount: 4_000_000 };

  it('chốt đúng người rồi lấy dòng LOCKED và số đã trả mới trước khi chi', async () => {
    moCuaTraLuong();
    const original = dongLuong(STAFF, 'Nhân viên mẫu');
    const locked = { ...original, status: 'LOCKED' as const, paid: 100_000, calc: amountOnLockedSalary(5_000_000) };
    const readStaff = vi.fn().mockResolvedValueOnce(original).mockResolvedValueOnce(locked).mockResolvedValueOnce(locked);
    const lockStaff = vi.fn(async () => { expect(lanTra()).toHaveLength(0); });
    const salary = manLuong({ readStaff, lockStaff });

    await salary.payOne(payment);
    expect(lockStaff).toHaveBeenCalledWith(original);
    expect(readStaff.mock.calls).toEqual([[STAFF], [STAFF]]);
    expect(lanTra()[0]).toMatchObject({ staffId: STAFF, expectedPaid: 100_000, takeHome: 4_000_000 });

    await salary.payOne({ ...payment, amount: 100_000 });
    expect(lockStaff).toHaveBeenCalledTimes(1);
  });

  it('vượt số vừa chốt thì dừng trước khi tạo phiếu', async () => {
    moCuaTraLuong();
    const original = dongLuong(STAFF, 'Nhân viên mẫu');
    const lockStaff = vi.fn();
    const readStaff = vi.fn().mockResolvedValueOnce(original)
      .mockResolvedValueOnce({ ...original, status: 'LOCKED', calc: amountOnLockedSalary(3_950_000) });
    await expect(manLuong({ readStaff, lockStaff }).payOne(payment)).rejects.toThrow(/3.950.000/);
    expect(lockStaff).toHaveBeenCalledTimes(1);
    expect(lanTra()).toHaveLength(0);
  });

  it('lượt chốt bị từ chối không chi trừ khi người dùng chọn trả chưa chốt', async () => {
    moCuaTraLuong();
    const lockStaff = vi.fn().mockRejectedValue({ code: '55000', message: 'Phải CHỐT LỢI NHUẬN tháng 10/2026 trước khi chốt lương (phần đầu tư trong lương lấy từ đó)' });
    const salary = manLuong({ readStaff: async () => dongLuong(STAFF, 'Nhân viên mẫu'), lockStaff });
    await expect(salary.payOne(payment)).rejects.toBeInstanceOf(SalaryLockRejectedBeforePay);
    expect(lanTra()).toHaveLength(0);
    await salary.payOne({ ...payment, withoutLock: true });
    expect(lockStaff).toHaveBeenCalledTimes(1);
    expect(lanTra()).toHaveLength(1);
  });

  it.each([
    ['55000', 'Hoa hồng của PC-MAU vừa đổi cách trả, bảng lương đang mở là bản cũ. Tải lại bảng lương rồi chốt lại.'],
    ['55000', 'Phiếu hoa hồng PC-MAU đã tính vào lương kỳ 09/2026 của người khác — không tính lần nữa'],
    ['55000', 'Các phiếu hoa hồng sau CHƯA CHỌN SỔ QUỸ — bổ sung rồi mới chốt được: PC-MAU'],
    ['22023', 'Phiếu hoa hồng PC-MAU đã huỷ / xoá — không tính vào lương'],
  ])('giữ nguyên câu của lệnh chốt và mã phiếu %s %s', (code, message) => {
    expect(new SalaryLockRejectedBeforePay({ code, message }).message).toBe(message);
  });

  it.each([
    ['22023', 'Phiếu hoa hồng', 'không thuộc công ty của quản lý'],
    ['22023', 'Phiếu hoa hồng', 'đã huỷ / xoá — không tính vào lương'],
    ['22023', 'Phiếu', 'không có hạng mục hoa hồng trong kỳ 10/2026 — không tính vào lương kỳ này'],
    ['22023', 'Phiếu hoa hồng', 'đã gán cho quản lý khác — không tính vào lương người này'],
    ['55000', 'Phiếu hoa hồng', 'đã tính vào lương kỳ 09/2026 của người khác — không tính lần nữa'],
  ])('chốt kỳ và trả kèm chốt dùng số phiếu khi máy chủ trả mã nội bộ %s %s %s', async (code, prefix, reason) => {
    const voucherId = '33333333-3333-4333-8333-333333333333';
    const error = { code, message: `${prefix} ${voucherId} ${reason}` };
    const other = dongLuong(NGUOI_KHAC, 'Người thứ hai');
    const current = dongLuong(STAFF, 'Nhân viên mẫu');
    current.commissionItems = [{ voucherId, code: 'PC-MAU', amount: 100000, label: 'Mẫu', approved: true }];
    const expected = `Phiếu hoa hồng PC-MAU ${reason}`;
    expect(salaryLockFailure(error, [other, current])).toMatchObject({ message: expected });
    expect(salaryLockFailure(error, [other])).toMatchObject({ message: `Một phiếu hoa hồng ${reason}` });
    const salary = manLuong({ readStaff: async () => current, lockStaff: vi.fn().mockRejectedValue(error) });
    await expect(salary.payOne(payment)).rejects.toThrow(expected);
    expect(lanTra()).toHaveLength(0);
  });

  it('chốt kỳ giữ nguyên lỗi chưa rõ kết quả', () => {
    const error = { code: '57014', message: 'canceling statement due to statement timeout' };
    expect(salaryLockFailure(error, [])).toBe(error);
  });

  it.each(['SALARY_SOURCE_MISSING', 'SALARY_SOURCE_CHANGED', 'SALARY_SOURCE_LOCKED', 'SALARY_PERIOD_LOCKED',
    'SALARY_TOTAL_CHANGED', 'SALARY_SNAPSHOT_MISSING'])('giải thích cách xử lý %s', message => {
    expect(new SalaryLockRejectedBeforePay({ code: 'PT409', message }).message).toMatch(/Tải lại bảng lương|Đối chiếu kỳ đã chốt/);
  });

  it.each(['một người', 'hàng loạt'])('chưa từng chốt lợi nhuận thì không đóng băng, chốt hay chi khi trả %s', async kind => {
    const lockStaff = vi.fn();
    const readStaff = async (id: string) => ({ ...dongLuong(id, id), investmentLocked: false,
      profit: { settledByMarker: false } as NonNullable<SalManager['profit']> });
    const salary = manLuong({ readStaff, lockStaff });
    const result = kind === 'một người' ? salary.payOne(payment)
      : salary.payMany({ ...noiTra, rows: [payment, { ...payment, staffId: NGUOI_KHAC, staffName: 'Người thứ hai' }] });
    await expect(result).rejects.toThrow(/Chưa chốt lợi nhuận tháng 10\/2026 nên lương chưa có phần lợi nhuận/);
    if (kind === 'một người') await expect(result).rejects.toBeInstanceOf(SalaryLockRejectedBeforePay);
    expect(lockStaff).not.toHaveBeenCalled();
    expect(lanTra()).toHaveLength(0);
  });

  it.each(['đọc', 'đóng băng'])('mất mạng khi %s thì không cho bỏ qua chốt', async stage => {
    const error = new TypeError('Failed to fetch');
    const lockStaff = vi.fn().mockRejectedValue(salaryProfitFailure(error, 'salary_freeze', 'Mẫu'));
    const readStaff = async () => {
      if (stage === 'đọc') throw error;
      return dongLuong(STAFF, 'Mẫu');
    };
    const result = manLuong({ readStaff, lockStaff }).payOne(payment);
    await expect(result).rejects.not.toBeInstanceOf(SalaryLockRejectedBeforePay);
    await expect(result).rejects.toMatchObject({ outcome: 'failure', message: expect.stringContaining(
      stage === 'đọc' ? 'Chưa tải được bảng lương mới. Chưa chốt và chưa chi. Bấm lại.' : 'Thử lại') });
    expect(lanTra()).toHaveLength(0);
  });

  it('trả hàng loạt chốt riêng từng người và báo phần còn vướng', async () => {
    moCuaTraLuong();
    const locked = new Set<string>();
    const readStaff = async (staffId: string): Promise<SalManager> => {
      const shown = dongLuong(staffId, staffId === STAFF ? 'Nhân viên mẫu' : 'Người thứ hai');
      return locked.has(staffId) ? { ...shown, status: 'LOCKED', calc: amountOnLockedSalary(5_000_000) } : shown;
    };
    const lockStaff = vi.fn(async (m: SalManager) => {
      if (m.id === NGUOI_KHAC) throw { code: '55000', message: 'Hoa hồng chưa chi từ sổ quỹ và chưa chuyển sang trả qua lương: PC-MAU. Chọn cách trả cho từng phiếu rồi chốt lương.' };
      locked.add(m.id);
    });
    await expect(manLuong({ readStaff, lockStaff }).payMany({
      ...noiTra, rows: [payment, { staffId: NGUOI_KHAC, staffName: 'Người thứ hai', amount: 3_000_000 }],
    })).rejects.toMatchObject({ outcome: 'partial', message: expect.stringContaining('Người thứ hai') });
    expect(lockStaff.mock.calls.map(([m]) => m.id)).toEqual([STAFF, NGUOI_KHAC]);
    expect(lanTra().map(row => row.staffId)).toEqual([STAFF]);
  });
});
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
  it('dấu chốt chưa rõ của một người giữ đúng mã khi thử lại và không dùng cho người khác', async () => {
    const writes = installLock();
    const first = { ...lockArgs, managers: [dongLuong(STAFF, 'Nhân viên mẫu')], individual: true };
    const second = { ...lockArgs, managers: [dongLuong(NGUOI_KHAC, 'Người thứ hai')], individual: true };
    io.server.failNext('lock_salary_month_v2', 'rpc', 'drop-after');
    await expect(run(useLockSalaryMonth())(first)).rejects.toMatchObject({ outcome: 'unknown' });
    await expect(run(useLockSalaryMonth())(second)).resolves.toEqual({ count: 0 });
    await expect(run(useLockSalaryMonth())(first)).resolves.toEqual({ count: 0 });
    const keys = keysOf('lock_salary_month_v2');
    expect(keys[0]).toBe(keys[2]);
    expect(keys[0]).not.toBe(keys[1]);
    expect(writes()).toBe(2);
  });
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
  it('mở khoá riêng giữ nguyên tiền đã trả và kỳ của người khác', async () => {
    installUnlock();
    io.server.rows.salary_monthly[0].paid = 2_000_000;
    io.server.rows.salary_monthly.push({ id: 'sm2', staff_id: NGUOI_KHAC, period_month: PERIOD, status: 'LOCKED', paid: 1_000_000 });
    await expect(run(useUnlockSalaryMonth())({ ...unlockArgs, individual: true })).resolves.toEqual({ count: 1 });
    expect(calls('unlock_salary_month_v2')[0].args.p_staff_ids).toEqual([STAFF]);
    expect(io.server.rows.salary_monthly).toMatchObject([
      { staff_id: STAFF, status: 'DRAFT', paid: 2_000_000 },
      { staff_id: NGUOI_KHAC, status: 'LOCKED', paid: 1_000_000 },
    ]);
  });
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
