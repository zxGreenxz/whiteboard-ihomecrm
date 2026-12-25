// @vitest-environment jsdom
// D2.10 — chốt / trả lương với phần lợi nhuận của sổ tổng: E13 trước MỌI nhánh chốt, E15 ngay trước
// lệnh trả lương với ĐÚNG mã yêu cầu của lệnh đó; lỗi ⇒ không chốt / không trả; nhân viên thường
// không báo giá. Trả lương đi từ màn Lương (useSalaryPayment). Số liệu là số mẫu.
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
const h = vi.hoisted(() => ({
  rpcMock: vi.fn(), calls: [] as [string, Record<string, unknown>][], responses: [] as { data: unknown; error: unknown }[],
  qc: { invalidateQueries: vi.fn() },
}));
vi.mock('react', async (original) => ({ ...await original<typeof import('react')>(), useRef: (current: unknown) => ({ current }) }));
vi.mock('@tanstack/react-query', () => ({
  useMutation: (options: { mutationFn: unknown }) => ({ ...options, mutateAsync: options.mutationFn, isPending: false }),
  useQueryClient: () => h.qc,
}));
vi.mock('@/lib/moneyBatch', () => ({ startMoneyBatch: () => ({ progress: () => undefined, end: async () => undefined }) }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), info: vi.fn(), error: vi.fn(), warning: vi.fn() } }));
vi.mock('@/lib/authSession', () => ({ getSessionUser: async () => ({ id: 'actor', email: 'demo' }) }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: {
  rpc: (name: string, args: Record<string, unknown>) => { h.calls.push([name, args]); return h.rpcMock(name, args); },
  from: () => {
    const builder: Record<string, unknown> = {};
    for (const method of ['select', 'insert', 'update', 'upsert', 'delete', 'eq', 'neq', 'in', 'is', 'not', 'order', 'limit', 'single', 'maybeSingle']) builder[method] = () => builder;
    builder.then = (resolve: (value: unknown) => unknown) => Promise.resolve(h.responses.shift() ?? { data: null, error: null }).then(resolve);
    return builder;
  },
} }));
import { useLockSalaryMonth } from '../useManagerSalary';
import { useSalaryPayment, type SalaryPayOne } from '../useSalaryPayment';
import { FinancialWorkflowError } from '@/lib/financialWorkflow';
import { financialPending } from '@/lib/financialPending';
import { salCalc, type SalManager } from '@/lib/managerSalary';
import type { SalaryProfitStaff } from '@/lib/profitLedger/salaryReaders';
import { SalaryProfitStopError, withSalaryProfit } from '@/lib/salaryProfit';

type Args = Record<string, unknown>;
const mutation = (options: unknown) => (options as { mutationFn: (input: unknown) => Promise<unknown> }).mutationFn;
const names = () => h.calls.map(([name]) => name);
const argsOf = (name: string, nth = 0) => h.calls.filter(([n]) => n === name)[nth]?.[1] as Args;
const STAFF = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const PERIOD = '2026-10-01';
const TRA = 'thu_chi_tra_luong_v1', BAO_GIA = 'salary_profit_payout_quote_v1';
const daTra = { data: { voucherId: 'voucher', postingId: 'posting', rentOffset: 0 }, error: null };
const lenhTra = (nth = 0) => argsOf(TRA, nth).input as Args;

const quoteReceipt = (args: Args, over: Args = {}) => ({
  quote_id: 'q-1', shareholder_id: 'sh-1', staff_id: args.p_staff_id, period_month: args.p_period_month, organization_id: 'org-1',
  investment_amount: args.p_investment_selected, advance_offset_amount: args.p_offset_selected, investment_month: 3_000_000,
  advance_offset_month: 1_200_000, paid_investment: 0, paid_offset: 0, settled_by_marker: false, sheet_status: 'DRAFT',
  expected_voucher_amount: args.p_expected_voucher_amount, payout_request_key: args.p_payout_idempotency_key,
  expires_at: '2026-11-05T00:30:00Z', voided_quote_ids: [], offset_conflict: false, needs_review_reason: null, ...over,
});
const freezeReceipt = (args: Args, over: Args = {}) => ({
  already_locked: false, settlement_id: 'c3', voided_settlement_id: null, shareholder_id: 'sh-1', staff_id: args.p_staff_id,
  period_month: args.p_period_month, organization_id: 'org-1', investment_month: args.p_expected_investment,
  advance_offset_month: args.p_max_offset, paid_investment: 0, paid_offset: 0, unpaid_investment: args.p_expected_investment,
  settled_by_marker: false, ...over,
});

function profitStaff(over: Partial<SalaryProfitStaff> = {}): SalaryProfitStaff {
  return {
    staff_id: STAFF, organization_id: 'org-1', shareholder_id: 'sh-1', sheet_status: 'DRAFT', profit_draft: false,
    allocations: [{ building_id: 'b1', building_label: 'T1', amount: 3_000_000, status: 'LOCKED', is_stale: false }],
    by_building: [], allocated_total: 3_000_000, investment_month: 3_000_000, investment_cap: 3_000_000,
    marker_through: null, settled_by_marker: false, settlement: null, paid_lines: [], paid_investment: 0, paid_offset: 0,
    advance_open: 5_000_000, advance_offset_month: 1_200_000, suggested_advance_offset: 1_200_000, remaining_offset: 1_200_000,
    offset_conflict: false, needs_review: { count: 0, suggested: 0 }, ...over,
  };
}
function manager(over: Partial<SalManager> = {}, profit: SalaryProfitStaff | null = profitStaff()): SalManager {
  const base: SalManager = {
    id: STAFF, name: 'Nhân viên A', short: 'A', alias: '', role: 'Quản lý', initials: 'A', tone: 'primary', workdays: 20,
    base: 5_000_000, roomRent: 1_000_000, incomeGoal: 0, bonusAuto: [], adjustments: [],
    investment: 3_000_000, investmentBy: [{ b: 'T1', amount: 3_000_000 }], investmentLocked: true,
    commission: 0, commissionItems: [], commissionFlagged: [],
    advance: 500_000, advanceItems: [{ date: '05/10', label: 'Ứng lương', amount: 500_000 }], roomRentItems: [], roomRentInvoice: null,
    paid: 0, stats: { jobs: 0, repairs: 0, afterHour: 0, workdays: 20, streak: 0 }, trend: [], status: 'DRAFT',
    salaryMonthlyId: null, ledger: [], ...over,
  };
  const m = withSalaryProfit(base, profit);
  m.calc = salCalc(m);
  return m;
}
/** Màn Lương với đúng những dòng lương đang hiện. */
const manLuong = (...managers: SalManager[]) => renderHook(() => useSalaryPayment({ periodMonth: PERIOD, managers })).result.current;
const noiTra = { cashbookId: 'account', paidOn: '2026-11-05', attachmentUrls: ['kho/anh.jpg'], note: '' };
const tra = (m: SalManager, over: Partial<SalaryPayOne> = {}) => manLuong(m).payOne({ ...noiTra, staffId: m.id, staffName: m.name, amount: 4_000_000, ...over });
const payoutScope = { namespace: 'thu-chi-tra-luong', userId: 'actor', organizationId: 'actor-scope', businessKey: `${STAFF}-${PERIOD}` };

beforeEach(() => { localStorage.clear(); h.rpcMock.mockReset(); h.calls = []; h.responses = []; h.qc.invalidateQueries.mockReset(); });

describe('trả lương — báo giá phần lợi nhuận (E15) ngay trước lệnh trả', () => {
  const traLoi = (baoGia: (args: Args) => { data: unknown; error: unknown }) => h.rpcMock.mockImplementation(async (name: string, args: Args) => {
    if (name === BAO_GIA) return baoGia(args);
    if (name === TRA) return daTra;
    throw new Error('unexpected ' + name);
  });

  it('cổ đông: E15 NGAY TRƯỚC lệnh trả, cùng mã yêu cầu, số luỹ kế của dòng lương và tổng phiếu gồm tiền phòng kẹp theo nợ còn', async () => {
    traLoi(args => ({ data: quoteReceipt(args), error: null }));
    const m = manager({ roomRentInvoice: { invoiceId: 'inv', roomId: null, buildingId: null, contractId: null, amount: 1_000_000, remaining: 600_000 } });
    await expect(tra(m)).resolves.toMatchObject({ voucherId: 'voucher' });
    expect(names()).toEqual([BAO_GIA, TRA]);
    const quote = argsOf(BAO_GIA);
    expect(quote.p_payout_idempotency_key).toBe(lenhTra().idempotencyKey);
    expect(quote.p_idempotency_key).not.toBe(lenhTra().idempotencyKey);
    expect(quote).toMatchObject({ p_staff_id: STAFF, p_period_month: PERIOD, p_investment_selected: 3_000_000, p_offset_selected: 1_200_000, p_expected_voucher_amount: 4_600_000 });
    expect(lenhTra()).toMatchObject({ takeHome: 4_000_000, rentInvoiceId: 'inv', rentAmount: 1_000_000 });
  });

  it('chọn trả bớt phần đầu tư ở màn Lương: báo giá đúng phần đã chọn, phần trừ tạm ứng không vượt phần đầu tư còn chọn', async () => {
    traLoi(args => ({ data: quoteReceipt(args), error: null }));
    await expect(tra(manager(), { choice: { investmentSelected: 800_000 } })).resolves.toMatchObject({ voucherId: 'voucher' });
    expect(argsOf(BAO_GIA)).toMatchObject({ p_investment_selected: 800_000, p_offset_selected: 800_000 });
  });

  it('E15 từ chối (số vừa đổi) ⇒ KHÔNG trả, báo tải lại; lần sau dùng mã yêu cầu MỚI và mã báo giá mới', async () => {
    let quotes = 0;
    traLoi(args => {
      quotes += 1;
      return quotes === 1 ? { data: null, error: { code: 'PT409', message: 'SALARY_PROFIT_QUOTE_CHANGED: changed', details: null } } : { data: quoteReceipt(args), error: null };
    });
    const error = await tra(manager()).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(SalaryProfitStopError);
    expect(error).toMatchObject({ outcome: 'failure', reload: true, completed: [] });
    expect((error as Error).message).toMatch(/vừa đổi/);
    expect(names()).toEqual([BAO_GIA]);
    expect(financialPending.read(payoutScope)).toBeNull();
    // Bảng lương tải lại ngay, không để người dùng bấm trả tiếp trên số cũ.
    expect(h.qc.invalidateQueries).toHaveBeenCalled();

    await expect(tra(manager())).resolves.toMatchObject({ voucherId: 'voucher' });
    const first = argsOf(BAO_GIA, 0), second = argsOf(BAO_GIA, 1);
    expect(second.p_payout_idempotency_key).not.toBe(first.p_payout_idempotency_key);
    expect(second.p_idempotency_key).not.toBe(first.p_idempotency_key);
    expect(lenhTra().idempotencyKey).toBe(second.p_payout_idempotency_key);
  });

  it.each(['OFFSET_CONFLICT', 'MIXED_SIGN_SELECTION'])('E15 báo trước "%s" ⇒ dừng, không trả', async (reason) => {
    traLoi(args => ({ data: quoteReceipt(args, { needs_review_reason: reason }), error: null }));
    await expect(tra(manager())).rejects.toBeInstanceOf(SalaryProfitStopError);
    expect(names()).toEqual([BAO_GIA]);
  });

  it('báo giá gắn mã khác mã yêu cầu trả lương ⇒ không trả', async () => {
    traLoi(args => ({ data: quoteReceipt(args, { payout_request_key: 'khoa-khac-hoan-toan' }), error: null }));
    await expect(tra(manager())).rejects.toBeInstanceOf(FinancialWorkflowError);
    expect(names()).toEqual([BAO_GIA]);
  });

  it('máy chủ không nhận lệnh trả: báo lỗi, không có đường ghi nào khác đi sau báo giá', async () => {
    h.rpcMock.mockImplementation(async (name: string, args: Args) => name === BAO_GIA
      ? { data: quoteReceipt(args), error: null } : { data: null, error: { code: '55000', message: 'Bạn không giữ sổ quỹ này nên không chi được.' } });
    await expect(tra(manager())).rejects.toMatchObject({ outcome: 'failure', message: 'Bạn không giữ sổ quỹ này nên không chi được.' });
    expect(names()).toEqual([BAO_GIA, TRA]);
  });

  it('hồi quy — nhân viên thường: không báo giá, chỉ một lệnh trả', async () => {
    traLoi(() => { throw new Error('không được báo giá'); });
    await expect(tra(manager({ id: OTHER, name: 'Nhân viên B', investment: 0, investmentBy: [] }, null))).resolves.toMatchObject({ voucherId: 'voucher' });
    expect(names()).toEqual([TRA]);
  });

  it('trả nhiều người: cổ đông có báo giá riêng, nhân viên thường không; người bị phần lợi nhuận chặn chỉ mình người đó chưa trả', async () => {
    traLoi(args => ({ data: quoteReceipt(args), error: null }));
    const employee = manager({ id: OTHER, name: 'Nhân viên B', investment: 0, investmentBy: [] }, null);
    const rowOf = (m: SalManager) => ({ staffId: m.id, staffName: m.name, amount: 4_000_000 });
    await expect(manLuong(manager(), employee).payMany({ ...noiTra, rows: [rowOf(manager()), rowOf(employee)] })).resolves.toBeUndefined();
    expect(names()).toEqual([BAO_GIA, TRA, TRA]);
    h.calls = [];
    const blocked = manager({ status: 'LOCKED' }, profitStaff({ sheet_status: 'LOCKED', offset_conflict: true }));
    await expect(manLuong(blocked, employee).payMany({ ...noiTra, rows: [rowOf(blocked), rowOf(employee)] })).rejects.toMatchObject({ outcome: 'partial', message: expect.stringMatching(/1\/2 người.*Nhân viên A.*Mở chốt lương/) });
    expect(names()).toEqual([TRA]);
    expect(lenhTra().staffId).toBe(OTHER);
  });
});

describe('chốt lương — đóng băng phần lợi nhuận (E13) trước khi chốt', () => {
  const shareholder = manager();
  const employee = manager({ id: OTHER, name: 'Nhân viên B', investment: 0, investmentBy: [] }, null);
  const lockedShareholder = manager({ id: '33333333-3333-4333-8333-333333333333', status: 'LOCKED' });
  const lockArgs = { ownerId: 'owner', periodMonth: PERIOD, managers: [shareholder, employee, lockedShareholder] };

  it('cổ đông bảng nháp: E13 TRƯỚC lock_salary_month_v2; thực nhận / đầu tư / ứng gửi chốt khớp đúng số đóng băng', async () => {
    h.rpcMock.mockImplementation(async (name: string, args: Args) => {
      if (name === 'salary_profit_settlement_freeze_v1') return { data: freezeReceipt(args), error: null };
      if (name === 'lock_salary_month_v2') return { data: { state: 'LOCKED', period_month: PERIOD, locked_count: 2 }, error: null };
      throw new Error('unexpected ' + name);
    });
    await expect(mutation(useLockSalaryMonth())(lockArgs)).resolves.toEqual({ count: 2 });
    expect(names()).toEqual(['salary_profit_settlement_freeze_v1', 'lock_salary_month_v2']);
    const freeze = argsOf('salary_profit_settlement_freeze_v1');
    const lock = argsOf('lock_salary_month_v2');
    const row = (lock.p_managers as Args[]).find((r) => r.staff_id === STAFF)!;
    expect(freeze).toMatchObject({ p_staff_id: STAFF, p_period_month: PERIOD, p_max_offset: 1_200_000 });
    expect(freeze.p_expected_take_home).toBe(row.take_home);
    expect(freeze.p_expected_investment).toBe(row.investment_profit);
    expect(row.advances_total).toBe(500_000 + 1_200_000);
    expect(row.take_home).toBe(5_000_000 + 3_000_000 - 1_700_000 - 1_000_000);
    expect(String(freeze.p_idempotency_key)).toContain(String(lock.p_idempotency_key));
    const plain = (lock.p_managers as Args[]).find((r) => r.staff_id === OTHER)!;
    expect(plain.advances_total).toBe(500_000);
  });

  it('E13 từ chối ⇒ KHÔNG chốt, từ chối chắc chắn, tải lại bảng lương', async () => {
    h.rpcMock.mockImplementation(async (name: string) => {
      if (name === 'salary_profit_settlement_freeze_v1') return { data: null, error: { code: 'PT409', message: 'SALARY_PROFIT_QUOTE_CHANGED: changed', details: null } };
      throw new Error('unexpected ' + name);
    });
    const hook = useLockSalaryMonth();
    const error = await mutation(hook)(lockArgs).catch((cause: unknown) => cause);
    expect(error).toMatchObject({ outcome: 'failure', reload: true });
    expect(names()).toEqual(['salary_profit_settlement_freeze_v1']);
    (hook as unknown as { onError: (e: unknown) => void }).onError(error);
    expect(h.qc.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['manager-salary'] });
  });

  it.each([
    ['trừ tạm ứng khác', { advance_offset_month: 900_000 }],
    ['vừa vào mốc đã trả đủ', { settled_by_marker: true }],
    ['đã chốt ở nơi khác', { already_locked: true, offset_conflict: false }],
  ])('đóng băng lệch số đang chốt (%s) ⇒ KHÔNG chốt', async (_label, over) => {
    h.rpcMock.mockImplementation(async (name: string, args: Args) => {
      if (name === 'salary_profit_settlement_freeze_v1') return { data: freezeReceipt(args, over), error: null };
      throw new Error('unexpected ' + name);
    });
    await expect(mutation(useLockSalaryMonth())(lockArgs)).rejects.toBeInstanceOf(SalaryProfitStopError);
    expect(names()).toEqual(['salary_profit_settlement_freeze_v1']);
  });

  it('còn hoa hồng ở sổ quỹ chưa chi ⇒ dừng TRƯỚC khi đóng băng hay gửi chốt, nêu mã phiếu (22/12/2026)', async () => {
    const unpaid = manager({ id: OTHER, name: 'Nhân viên B', commission: 900_000,
      commissionItems: [{ label: 'Hoa hồng', code: 'PC-9', amount: 900_000, approved: true, voucherId: 'v9', paidElsewhere: 0, unpaidFromBook: 900_000, paidFrom: 'Sổ A' }] }, null);
    const error = await mutation(useLockSalaryMonth())({ ownerId: 'owner', periodMonth: PERIOD, managers: [shareholder, unpaid] }).catch((cause: unknown) => cause);
    expect(error).toMatchObject({ outcome: 'failure' });
    expect(String((error as Error).message)).toContain('Nhân viên B: PC-9');
    expect(names()).toEqual([]);
  });

  it('nhánh lùi legacy cũng đi SAU đóng băng', async () => {
    h.rpcMock.mockImplementation(async (name: string, args: Args) => {
      if (name === 'salary_profit_settlement_freeze_v1') return { data: freezeReceipt(args), error: null };
      if (name === 'lock_salary_month_v2') return { data: null, error: { code: '55000', message: 'Writer chưa bật' } };
      if (name === 'rent_support_salary_bridge_required_v1') return { data: true, error: null };
      throw new Error('unexpected ' + name);
    });
    await expect(mutation(useLockSalaryMonth())(lockArgs)).rejects.toBeTruthy();
    expect(names()).toEqual(['salary_profit_settlement_freeze_v1', 'lock_salary_month_v2', 'rent_support_salary_bridge_required_v1']);
  });

  it('hồi quy — chỉ nhân viên thường: không đóng băng, chốt như cũ', async () => {
    h.rpcMock.mockImplementation(async (name: string) => {
      if (name === 'lock_salary_month_v2') return { data: { state: 'LOCKED', period_month: PERIOD, locked_count: 1 }, error: null };
      throw new Error('unexpected ' + name);
    });
    await expect(mutation(useLockSalaryMonth())({ ownerId: 'owner', periodMonth: PERIOD, managers: [employee] })).resolves.toEqual({ count: 1 });
    expect(names()).toEqual(['lock_salary_month_v2']);
  });
});
