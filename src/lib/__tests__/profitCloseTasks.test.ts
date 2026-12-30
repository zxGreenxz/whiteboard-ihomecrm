import { describe, expect, it } from 'vitest';
import type { ProfitBlockingVoucher } from '@/hooks/useShareholderProfit';
import {
  closeHouseState, closeTasksOf, closeTaskStamp, openTasks, withMarks, type CloseMark, type CloseTask, type MarkedTask,
} from '@/lib/profitCloseTasks';
import { closeFeeDetails, type ProfitReviewIssue } from '@/lib/profitLockPrecheck';
import { assessFee } from '@/lib/profitFeeAssessment';
import type { FixedFeeCell, ProfitCheckFeeRate } from '@/lib/profitReportChecks';

// Số liệu giả, tròn.
const issue = (kind: ProfitReviewIssue['kind'], key: string, them: Partial<ProfitReviewIssue> = {}): ProfitReviewIssue =>
  ({ kind, buildingId: 'a', key, label: 'Nhãn', detail: 'Chi tiết', ...them });
const fee = (them: Partial<FixedFeeCell>): ProfitReviewIssue => {
  const cell = {
    buildingId: 'a', buildingName: 'Nhà A', key: 'dien', label: 'Điện', status: 'MISSING', expected: 100_000, actual: 0,
    pendingAmount: 0, gap: 100_000, ratio: 0, vouchers: [], ...them,
  } as FixedFeeCell;
  return issue('fixed', 'fixed-dien', { fee: cell, detail: `đã tính ${cell.actual}` });
};
const phieu = (n: number, amount: number) => ({ voucherId: 'v' + n, amount }) as FixedFeeCell['vouchers'][number];
const management = (amounts: number[], rate: Partial<ProfitCheckFeeRate> = {}, disabled = false, needsReview = true) => {
  const vouchers = amounts.map((amount, index) => ({
    ...phieu(index + 1, amount), needsReview, profitAmount: needsReview ? 0 : amount,
    cashState: needsReview ? 'UNPAID' as const : 'PAID' as const, pending: needsReview,
    periods: [{ start: '2026-12-01', end: '2026-12-31', amount }], duplicate: false,
  }));
  const cell: FixedFeeCell = {
    buildingId: 'a', buildingName: 'Nhà A', key: 'quan_ly', label: 'Quản lý',
    ...assessFee('quan_ly', vouchers, { buildingId: 'a', feeCategory: 'quan_ly', defaultAmount: 100_000,
      ruleVersion: 'cùng-phiên-bản', ...rate }, disabled, { closing: true, period: '2026-12-01' }),
  };
  return issue('fixed', 'fixed-quan_ly', { fee: cell, detail: closeFeeDetails(cell) });
};
const chan = (type: 'INCOME' | 'EXPENSE', id: string | null, code: string): ProfitBlockingVoucher =>
  ({ building_id: 'a', type, voucher_id: id, code }) as ProfitBlockingVoucher;
const tasks = (issues: ProfitReviewIssue[], blockers: ProfitBlockingVoucher[] = [], groupMessage = '') =>
  closeTasksOf({ period: '2026-12-01', blockers, issues, groupMessage });
const one = (...issues: ProfitReviewIssue[]) => {
  const list = tasks(issues);
  expect(list).toHaveLength(1);
  return list[0];
};
const mark = (task: CloseTask, them: Partial<CloseMark> = {}): CloseMark =>
  ({ building_id: 'a', key: task.key, stamp: task.stamp, answer: task.keep ?? null, by: 'Kế toán', at: '2026-12-30T01:00:00Z', ...them });

describe('ba mức của một nhà', () => {
  it('công nợ, chỉ số và tỷ lệ cổ đông không cản chốt; các mục còn lại phải xử lý hoặc xác nhận', () => {
    const list = tasks([
      issue('share', 'share'), issue('debt', 'no-1', { amount: 200_000 }), issue('debt', 'no-2', { amount: 300_000 }), issue('meter', 'so-1'),
      issue('rent', 'p1'), issue('rent', 'p1:overlap'), issue('return', 'tra'), issue('adjustment', 'sua'), issue('difference', 'diff-income'),
      issue('commission', 'commission:MISSING:1'), issue('commission', 'commission:DUPLICATE:1'), issue('commission', 'commission:X:1'),
      issue('expense', 'recurring:x:2026-12-05'), issue('stale', 'v9', { voucherId: 'v9' }), fee({}),
    ], [chan('INCOME', 'v1', 'PT1')], 'Thiếu Nhà B');
    expect(list.map(t => t.level)).toEqual([1, 1, ...Array(11).fill(2), 3, 3, 3]);
    expect(list.filter(t => t.level === 3).map(t => t.key).sort()).toEqual(['debt', 'meter', 'share']);
    expect(list.filter(t => t.level === 1).every(t => !t.keep)).toBe(true);
    expect(list.filter(t => t.level > 1).every(t => !!t.keep)).toBe(true);
    expect(openTasks(list)).toHaveLength(13);
    expect(new Set(list.map(t => t.key)).size).toBe(list.length);
    // Máy chủ nhận khoá tới 120 ký tự và dấu nội dung dạng hex.
    expect(list.every(t => t.key.length <= 120 && /^[0-9a-f]{16}$/.test(t.stamp))).toBe(true);
    expect(list.find(t => t.key === 'debt')?.title).toMatch(/^2 hoá đơn còn nợ 500\.000/);
  });

  it('cảnh báo cùng loại gom làm một mục, giữ từng dòng để mở', () => {
    const task = one(issue('rent', 'p1', { roomName: '101', contractId: 'hd1' }), issue('rent', 'p2', { roomName: '102', contractId: 'hd2' }));
    expect(task.title).toBe('2 phòng chưa tính đủ tiền thuê');
    expect(task.rows.map(r => [r.name, r.actions.map(a => a.do)])).toEqual([['Phòng 101', ['contract']], ['Phòng 102', ['contract']]]);
  });
});

describe('phiếu phải xử lý', () => {
  it('mã phiếu chỉ hiện khi người xem mở được phiếu', () => {
    const [thu, chi] = tasks([], [chan('INCOME', 'v1', 'PT-01'), chan('EXPENSE', null, 'PC-KIN')]);
    expect(thu.title).toBe('Phiếu thu PT-01 chưa bấm Thu');
    expect(thu.actions).toEqual([{ do: 'voucher', id: 'v1', label: 'Mở phiếu thu' }]);
    expect(JSON.stringify(chi)).not.toContain('PC-KIN');
  });

  it('phiếu đã nằm ở mức phải xử lý thì không nhắc lại ở mục chờ lâu', () => {
    const list = tasks([issue('stale', 'v1', { voucherId: 'v1' }), issue('stale', 'v2', { voucherId: 'v2' })], [chan('INCOME', 'v1', 'PT-01')]);
    expect(list.map(t => [t.key, t.rows.length])).toEqual([['block:income', 0], ['stale', 1]]);
    expect(list[0].see).toContain('Chi tiết');
  });

  it('một hoá đơn có hai lý do, giữ từng dòng gốc và tính nợ một lần', () => {
    const debt = issue('debt', 'no', { invoiceId: 'hd', amount: 500_000 });
    const list = tasks([debt, { ...debt, key: 'no-2' }, issue('adjustment', 'sua', { invoiceId: 'hd' })]);
    expect(list.map(t => t.key)).toEqual(['adjustment', 'debt']);
    expect(list[1].title).toMatch(/^1 hoá đơn còn nợ 500\.000/);
    expect(list.flatMap(t => t.rows)).toHaveLength(3);
  });

  it('89 dòng của 16 nhà vẫn mở được sau khi gom', () => {
    const rows = Array.from({ length: 89 }, (_, i) => issue(i % 2 ? 'meter' : 'rent', String(i), {
      buildingId: String(i % 16), roomId: String(i),
    }));
    const all = Array.from({ length: 16 }, (_, i) => tasks(rows.filter(r => r.buildingId === String(i))));
    expect(all).toHaveLength(16);
    expect(new Set(all.flat(1).flatMap(t => t.rows.map(r => r.key))).size).toBe(89);
  });
});

describe('chi cố định nói rõ sai theo chiều nào', () => {
  it('P01 bị chặn, cần sửa và chờ 41 ngày chỉ là một việc có đủ lý do', () => {
    const blocked = chan('EXPENSE', 'v1', 'P01');
    const list = tasks([management([100_000]), issue('stale', 'v1', { voucherId: 'v1', detail: 'Chờ 41 ngày' })], [blocked]);
    expect(list.map(t => t.key)).toEqual(['block:expense']);
    expect(list[0].see).toMatch(/Quản lý.*Phiếu cần sửa.*Tính lợi nhuận 0 đ.*Chờ 41 ngày/);
    expect(list[0].actions).toEqual([{ do: 'voucher', id: 'v1', label: 'Mở phiếu chi' }]);
    expect(list[0].keep).toBeUndefined();
  });

  it('chỉ gộp khi đủ mã phiếu chi cần sửa, không suy từ mã bị ẩn hay phiếu thu', () => {
    const both = [chan('EXPENSE', 'v1', 'P01'), chan('EXPENSE', 'v2', 'P02')];
    const list = tasks([management([40_000, 60_000])], both);
    expect(list.map(t => t.key)).toEqual(['block:expense']);
    expect(list[0].rows.map(r => r.detail)).toEqual([expect.stringContaining('Phiếu cần sửa'), expect.stringContaining('Phiếu cần sửa')]);
    for (const blocker of [both[0], chan('EXPENSE', null, ''), chan('INCOME', 'v2', 'PT02')]) {
      expect(tasks([management([40_000, 60_000])], [blocker]).map(t => t.key)).toContain('fixed:quan_ly');
    }
  });

  it('P01 chờ 41 ngày và mới đạt nửa gợi ý, chỉ tách khoản thiếu khi sửa xong vẫn còn thiếu', () => {
    const half = management([50_000]);
    expect(half.fee).toMatchObject({ status: 'REVIEW', reviewReason: 'SHORT', gap: 0 });
    const current = tasks([half, issue('stale', 'v1', { voucherId: 'v1', detail: 'Chờ 41 ngày' })],
      [chan('EXPENSE', 'v1', 'P01')]);
    expect(current.map(t => t.key)).toEqual(['block:expense']);
    expect(current[0].see).toMatch(/Phiếu cần sửa.*Chờ 41 ngày.*Thấp hơn gợi ý 50\.000/);
    expect(current[0]).toMatchObject({ level: 1, over: 0, under: 0 });
    expect(current[0].keep).toBeUndefined();
    const fixed = one(management([50_000], {}, false, false));
    expect(fixed).toMatchObject({ key: 'fixed:quan_ly', level: 2, over: 50_000, under: 0 });
    expect(fixed.title).toContain('Thấp hơn gợi ý');
  });

  it('hai phiếu cùng chặn chỉ nhắc số thiếu một lần, nếu còn phiếu cần rà khác thì giữ việc riêng', () => {
    const half = management([20_000, 30_000]);
    const blocked = [chan('EXPENSE', 'v1', 'P01'), chan('EXPENSE', 'v2', 'P02')];
    const list = tasks([half], blocked);
    expect(list.map(t => t.key)).toEqual(['block:expense']);
    expect(JSON.stringify(list).match(/Thấp hơn gợi ý 50\.000/g)).toHaveLength(1);
    expect(tasks([half], blocked.slice(0, 1)).map(t => t.key)).toEqual(['block:expense', 'fixed:quan_ly']);
  });

  it('cùng phiếu chặn vẫn cần rà độc lập nếu vượt, nghi trùng hoặc khoản đã tắt', () => {
    const both = [chan('EXPENSE', 'v1', 'P01'), chan('EXPENSE', 'v2', 'P02')];
    for (const [i, title] of [
      [management([150_000]), 'Vượt'], [management([100_000], { basis: 'COMMITMENT', amount: 90_000 }), 'Vượt cam kết tháng'],
      [management([60_000, 60_000]), 'Nghi trùng'], [management([100_000], {}, true), 'Khoản đã tắt'],
    ] as const) {
      const list = tasks([i], both);
      expect(list.map(t => t.key)).toEqual(['block:expense', 'fixed:quan_ly']);
      expect(list[1].title).toContain(title);
      expect(list[1].actions.some(a => a.do === 'expense')).toBe(false);
    }
  });

  it('thiếu phiếu làm lợi nhuận cao hơn thật, ghi dư làm thấp hơn', () => {
    expect(one(fee({}))).toMatchObject({ over: 100_000, under: 0, title: 'Chưa có phiếu Điện' });
    expect(one(fee({ status: 'SHORT', actual: 40_000, gap: 60_000 }))).toMatchObject({ over: 60_000, under: 0 });
    const higher = one(fee({ status: 'OVER', actual: 160_000, gap: 60_000, vouchers: [phieu(1, 160_000)] }));
    expect(higher).toMatchObject({ over: 0, under: 60_000 });
    expect(higher.title).toContain('Vượt gợi ý');
    expect(higher.title).not.toMatch(/trùng/);
  });

  it('chưa có mức, có dấu hiệu trùng theo kỳ và công tơ vẫn không ước tiền chênh', () => {
    expect(one(fee({ status: 'POSSIBLE_DUPLICATE', duplicateReason: 'SAME_METER', expected: null, gap: 0, actual: 170_000,
      vouchers: [phieu(1, 70_000), phieu(2, 70_000), phieu(3, 30_000)] }))).toMatchObject({ under: 0, keep: 'Giữ tất cả phiếu' });
  });

  it('phiếu đã lập chưa tính lợi nhuận không mời lập thêm hay suy ra đã trả', () => {
    const t = one(fee({ status: 'REVIEW', actual: 80_000, profitAmount: 0, paidAmount: null,
      vouchers: [phieu(1, 80_000)] }));
    expect(t.actions.some(a => a.do === 'expense')).toBe(false);
    expect(t.see).toContain('Tính lợi nhuận 0 đ');
    expect(t.see).toContain('Đã chi chưa xác minh');
    expect(t.rows[0].actions[0]).toMatchObject({ do: 'voucher', id: 'v1' });
  });
});

describe('lần xác nhận chỉ còn đúng khi số liệu chưa đổi', () => {
  const apply = (task: CloseTask, marks: CloseMark[]) => withMarks('a', [task], marks)[0];

  it('hai vai nhìn khác cảnh báo nghi trùng do quyền xem cam kết vẫn dùng cùng dấu xác nhận', () => {
    const owner = management([60_000, 60_000], { basis: 'COMMITMENT', amount: 90_000, defaultAmount: null });
    const viewer = management([60_000, 60_000], { basis: 'UNVERIFIED', canReadLimits: false, defaultAmount: null });
    expect(owner.fee).toMatchObject({ status: 'OVER', duplicateReason: 'SAME_PERIOD_AMOUNT' });
    expect(viewer.fee?.duplicateReason).toBeUndefined();
    const saved = one(owner);
    expect(apply(one(viewer), [mark(saved)]).mark?.stamp).toBe(saved.stamp);
    viewer.fee!.vouchers[0].periods[0].end = '2026-12-30';
    expect(apply(one(viewer), [mark(saved)]).outdated).toBeTruthy();
  });

  it('đổi nội dung thì phải xem lại, đổi thứ tự hay sang ngày khác thì không', () => {
    const truoc = one(issue('rent', 'p1', { detail: 'Thiếu 3 ngày' }), issue('rent', 'p2'));
    expect(apply(truoc, [mark(truoc)]).mark?.by).toBe('Kế toán');
    const daoThuTu = one(issue('rent', 'p2'), issue('rent', 'p1', { detail: 'Thiếu 3 ngày' }));
    expect(apply(daoThuTu, [mark(truoc)]).mark).toBeTruthy();
    for (const sau of [one(issue('rent', 'p1', { detail: 'Thiếu 9 ngày' }), issue('rent', 'p2')), one(issue('rent', 'p1', { detail: 'Thiếu 3 ngày' }))]) {
      const task = apply(sau, [mark(truoc)]);
      expect(task.mark).toBeUndefined();
      expect(task.outdated?.stamp).toBe(truoc.stamp);
      expect(openTasks([task])).toHaveLength(1);
    }
    // Số ngày chờ tự tăng mỗi ngày, không phải số liệu đổi.
    expect(one(issue('stale', 'v1', { detail: '31 ngày' })).stamp).toBe(one(issue('stale', 'v1', { detail: '32 ngày' })).stamp);
  });

  it('số liệu không nằm trong phần chữ vẫn làm hết hiệu lực', () => {
    const truoc = one(issue('adjustment', 'hd', { basis: '1:5000000' }));
    expect(apply(one(issue('adjustment', 'hd', { basis: '2:3000000' })), [mark(truoc)]).outdated).toBeTruthy();
  });

  it('thêm phiếu cùng tổng vẫn là nội dung khác', () => {
    const hai = one(fee({ status: 'POSSIBLE_DUPLICATE', duplicateReason: 'SAME_METER', actual: 2, vouchers: [phieu(1, 1), phieu(2, 1)] }));
    const khac = one(fee({ status: 'POSSIBLE_DUPLICATE', duplicateReason: 'SAME_METER', actual: 2, vouchers: [phieu(1, 1), phieu(3, 1)] }));
    expect(khac.stamp).not.toBe(hai.stamp);
    expect(closeTaskStamp(['a'])).not.toBe(closeTaskStamp(['b']));
  });

  it('đổi quy tắc, chứng từ, phần phân bổ hoặc nhóm phải chốt cùng thì xác nhận hết hiệu lực', () => {
    const before = fee({ ruleVersion: 'v1', vouchers: [phieu(1, 20), phieu(2, 30)], actual: 50, status: 'SHORT' });
    const saved = one(before);
    const next = (data: Partial<FixedFeeCell>) => one({ ...before, fee: { ...before.fee!, ...data } });
    for (const t of [next({ ruleVersion: 'v2' }), next({ vouchers: [phieu(1, 25), phieu(2, 25)] }),
      next({ vouchers: [{ ...phieu(1, 20), voucherCode: 'new' }, phieu(2, 30)] }),
      closeTasksOf({ period: '2026-12-01', blockers: [], salaryScope: ['a', 'b'], issues: [before] })[0]]) {
      expect(apply(t, [mark(saved)])).toHaveProperty('outdated');
    }
    expect(next({ vouchers: [phieu(2, 30), phieu(1, 20)] }).stamp).toBe(saved.stamp);
    expect(next({ paidAmount: 20, vouchers: [{ ...phieu(1, 20), cashState: 'PAID',
      pending: false, evidenceVersion: 'posted' }, phieu(2, 30)] }).stamp).toBe(saved.stamp);
    expect(one({ ...before, detail: 'Đã chi 20 đ', fee: { ...before.fee!, basis: 'UNVERIFIED',
      expected: null, incomplete: true } }).stamp).toBe(saved.stamp);
  });

  it('không dùng xác nhận của nhà khác, và mục phải xử lý không bỏ qua được bằng xác nhận', () => {
    const rent = one(issue('rent', 'p1'));
    expect(apply(rent, [mark(rent, { building_id: 'b' })]).mark).toBeUndefined();
    const [block] = tasks([], [chan('INCOME', 'v1', 'PT-01')]);
    expect(openTasks([apply(block, [mark(block)])])).toHaveLength(1);
  });
});

describe('trạng thái của nhà', () => {
  const rent = one(issue('rent', 'p1'));
  const kept: MarkedTask = { ...rent, mark: mark(rent) };
  const block = tasks([], [chan('INCOME', 'v1', 'PT-01')])[0];
  const state = (them: Partial<Parameters<typeof closeHouseState>[0]>) =>
    closeHouseState({ locked: false, checking: false, tasks: [], mates: [], incomplete: false, ...them });

  it('xếp theo thứ nặng nhất, không báo chốt được khi còn điều chưa rõ', () => {
    expect(state({ locked: true, tasks: [block] })).toBe('dong');
    expect(state({ checking: true, tasks: [block] })).toBe('chan');
    expect(state({ checking: true })).toBe('kiem');
    expect(state({ tasks: [rent] })).toBe('xem');
    expect(state({ tasks: [kept], mates: [[rent]] })).toBe('cho');
    expect(state({ tasks: [kept], incomplete: true })).toBe('thieu');
    expect(state({ tasks: [kept, one(issue('meter', 'so-1'))] })).toBe('xong');
  });
});
