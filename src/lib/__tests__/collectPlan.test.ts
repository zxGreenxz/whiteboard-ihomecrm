import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import * as collectPlanModule from '../collectPlan';
import { planCollect, planConflictsWithRemaining, type CollectPlanLine } from '../collectPlan';

describe('Hỏi lại khi dư từ một triệu', () => {
  it.each([
    [4_173_000_000, '4,173 tỷ'],
    [3_500_000_000, '3,5 tỷ'],
    [4_173_500_000, '4,1735 tỷ'],
    [2_000_000_000, '2 tỷ'],
    [1_000_000_001, '1,000000001 tỷ'],
    [999_999_000, '999.999.000 đ'],
  ] as const)('đọc đúng %i đồng', (money, label) => {
    expect(collectPlanModule.customerTenderLabel(money)).toBe(label);
  });
  it.each([4_000_000, 4_200_000, 4_999_000, 2_000_000])('không hỏi khi đưa %i', total => {
    expect(collectPlanModule.largeOverpayQuestion(total, 4_000_000, false)).toBeNull();
  });
  it('tính ngưỡng theo phần dư, không làm tròn số khách đưa', () => {
    expect(collectPlanModule.largeOverpayQuestion(5_000_000, 4_000_000, false)).toContain('dư 1.000.000 đ');
    expect(collectPlanModule.largeOverpayQuestion(5_000_001, 4_000_000, false)).toContain('Khách đưa 5.000.001 đ?');
    expect(collectPlanModule.largeOverpayQuestion(2_000_000_000, 4_173_000, false))
      .toBe('Khách đưa 2 tỷ? Còn phải thu 4.173.000 đ, dư 1.995.827.000 đ.');
    expect(collectPlanModule.largeOverpayQuestion(40_000_000, 4_000_000, true)).toContain('giữ lại 36.000.000 đ');
  });
});

/**
 * Viết `r.ok === false` chứ KHÔNG phải `!r.ok`, và đó không phải chuyện văn phong.
 *
 * Repo đang để `strict: false` ⇒ `strictNullChecks: false`. Ở chế độ đó tsc
 * KHÔNG thu hẹp union phân biệt theo truthiness của discriminant boolean, nên
 * `if (!r.ok) … r.error` báo "Property 'error' does not exist" — dù `CollectPlanResult`
 * là union đúng chuẩn `{ok:true;plan} | {ok:false;error}`. So sánh tường minh
 * thì thu hẹp chạy bình thường. Hai cách tương đương tuyệt đối vì `ok` là `boolean`.
 *
 * Bốn lỗi này từng bị xếp nhầm là "không sửa được trước khi bật cờ" và nằm trong
 * `ts-baseline.json`. Đừng "dọn" ngược về `!r.ok` — nó sẽ quay lại baseline.
 */
const ok = (r: ReturnType<typeof planCollect>) => {
  if (r.ok === false) throw new Error('expected ok, got error: ' + r.error);
  return r.plan;
};

describe('deriveOverpayPolicy', () => {
  it('phân biệt hoàn tùy chọn và credit bắt buộc theo TM của lần thu hiện tại', () => {
    const derive = (collectPlanModule as any).deriveOverpayPolicy;
    expect(derive).toBeTypeOf('function');

    expect(derive({ total: 5_000_000, amountTm: 5_000_000, remaining: 4_000_000, hasContract: true }))
      .toMatchObject({ overpay: 1_000_000, canRefund: true, mustKeepAsCredit: false, canKeepAsCredit: true });
    expect(derive({ total: 5_000_000, amountTm: 0, remaining: 4_000_000, hasContract: true }))
      .toMatchObject({ overpay: 1_000_000, canRefund: false, mustKeepAsCredit: true, canKeepAsCredit: true });
    expect(derive({ total: 5_000_000, amountTm: 500_000, remaining: 4_000_000, hasContract: false }))
      .toMatchObject({ overpay: 1_000_000, canRefund: false, mustKeepAsCredit: true, canKeepAsCredit: false });
  });
});

describe('planCollect — multi-line', () => {
  it('1 dòng TM đúng số → không thối, không tròn', () => {
    const p = ok(planCollect({ lines: [{ method: 'TM', amount: 4_000_000 }], remaining: 4_000_000 }));
    expect(p).toMatchObject({ amountTm: 4_000_000, amountTk: 0, amountTt: 0, change: 0, keepAsCredit: false, rounding: 0 });
  });

  it('tách TM + TK đúng tổng', () => {
    const p = ok(planCollect({ lines: [{ method: 'TM', amount: 2_000_000 }, { method: 'TK', amount: 2_000_000 }], remaining: 4_000_000 }));
    expect(p).toMatchObject({ amountTm: 2_000_000, amountTk: 2_000_000, change: 0, rounding: 0 });
  });

  it('gộp nhiều dòng cùng phương thức', () => {
    const p = ok(planCollect({ lines: [{ method: 'TM', amount: 1_000_000 }, { method: 'TM', amount: 3_000_000 }], remaining: 4_000_000 }));
    expect(p.amountTm).toBe(4_000_000);
  });

  it('thu dư bằng TM → tiền thối = phần dư', () => {
    const p = ok(planCollect({ lines: [{ method: 'TM', amount: 5_000_000 }], remaining: 4_000_000 }));
    expect(p).toMatchObject({ amountTm: 5_000_000, change: 1_000_000, keepAsCredit: false, rounding: 0 });
  });

  it('thu dư + nợ khách (có hợp đồng) → giữ change, keepAsCredit=true', () => {
    const p = ok(planCollect({ lines: [{ method: 'TM', amount: 5_000_000 }], remaining: 4_000_000, keepAsCredit: true, hasContract: true }));
    expect(p).toMatchObject({ change: 1_000_000, keepAsCredit: true });
  });

  it('nợ khách nhưng KHÔNG có hợp đồng → lỗi', () => {
    const r = planCollect({ lines: [{ method: 'TM', amount: 5_000_000 }], remaining: 4_000_000, keepAsCredit: true, hasContract: false });
    expect(r.ok).toBe(false);
    if (r.ok === false) expect(r.error).toMatch(/hợp đồng/);
  });

  it('TK vượt remaining → bắt buộc giữ credit trừ kỳ sau', () => {
    const p = ok(planCollect({
      lines: [{ method: 'TK', amount: 5_000_000 }],
      remaining: 4_000_000,
      hasContract: true,
    }));
    expect(p).toMatchObject({
      amountTk: 5_000_000,
      change: 1_000_000,
      keepAsCredit: true,
    });
  });

  it('TK thu dư nhưng không có hợp đồng → chặn', () => {
    const r = planCollect({
      lines: [{ method: 'TK', amount: 5_000_000 }],
      remaining: 4_000_000,
      hasContract: false,
    });
    expect(r.ok).toBe(false);
    if (r.ok === false) expect(r.error).toMatch(/hợp đồng/);
  });

  it('TK đúng remaining + TM dư → thối phần TM dư', () => {
    // TK 4tr (=remaining), TM 1tr dư → tổng 5tr, overpay 1tr (qua TM)
    const p = ok(planCollect({ lines: [{ method: 'TK', amount: 4_000_000 }, { method: 'TM', amount: 1_000_000 }], remaining: 4_000_000 }));
    expect(p).toMatchObject({ amountTk: 4_000_000, amountTm: 1_000_000, change: 1_000_000 });
  });

  it('phiếu kết hợp có TM nhưng TM không đủ phần dư → bắt buộc credit', () => {
    const p = ok(planCollect({
      lines: [
        { method: 'TM', amount: 500_000 },
        { method: 'TT', amount: 4_500_000 },
      ],
      remaining: 4_000_000,
      hasContract: true,
    }));
    expect(p).toMatchObject({ change: 1_000_000, keepAsCredit: true });
  });

  it('thu thiếu < 10K → làm tròn', () => {
    const p = ok(planCollect({ lines: [{ method: 'TM', amount: 3_995_000 }], remaining: 4_000_000 }));
    expect(p).toMatchObject({ change: 0, rounding: 5_000 });
  });

  it('thu thiếu ≥ 10K → không làm tròn (thu một phần)', () => {
    const p = ok(planCollect({ lines: [{ method: 'TM', amount: 3_000_000 }], remaining: 4_000_000 }));
    expect(p.rounding).toBe(0);
    expect(p.change).toBe(0);
  });

  it('tổng = 0 → lỗi', () => {
    const r = planCollect({ lines: [{ method: 'TM', amount: 0 }], remaining: 4_000_000 });
    expect(r.ok).toBe(false);
  });
});

describe('planCollect — cap (1-chạm)', () => {
  it('cap kéo tổng về remaining khi gõ dư', () => {
    const p = ok(planCollect({ lines: [{ method: 'TM', amount: 9_999_000 }], remaining: 4_000_000, cap: true }));
    expect(p).toMatchObject({ amountTm: 4_000_000, change: 0, rounding: 0 });
  });

  it('cap: thu một phần < 10K vẫn làm tròn', () => {
    const p = ok(planCollect({ lines: [{ method: 'TM', amount: 3_996_000 }], remaining: 4_000_000, cap: true }));
    expect(p.rounding).toBe(4_000);
  });
});

describe('planConflictsWithRemaining — chống race thu song song', () => {
  it('thối: số ròng = remaining mới → OK', () => {
    // total 5tr, thối 1tr → ròng 4tr; remaining mới vẫn 4tr
    expect(planConflictsWithRemaining(5_000_000, 1_000_000, false, 4_000_000)).toBe(false);
  });
  it('thối: người khác vừa thu (remaining tụt) → ròng vượt → CONFLICT', () => {
    // ròng 4tr nhưng remaining mới chỉ còn 3tr
    expect(planConflictsWithRemaining(5_000_000, 1_000_000, false, 3_000_000)).toBe(true);
  });
  it('thu thường thiếu một phần (ròng < remaining) → OK', () => {
    expect(planConflictsWithRemaining(3_000_000, 0, false, 4_000_000)).toBe(false);
  });
  it('1-chạm Thu đủ nhưng remaining đã tụt → CONFLICT', () => {
    expect(planConflictsWithRemaining(4_000_000, 0, false, 3_000_000)).toBe(true);
  });
  it('nợ khách: phần giữ = phần vượt remaining mới → OK', () => {
    // total 5tr, remaining 4tr → vượt 1tr = change
    expect(planConflictsWithRemaining(5_000_000, 1_000_000, true, 4_000_000)).toBe(false);
  });
  it('nợ khách: remaining tụt → vượt thực ≠ change → CONFLICT', () => {
    // remaining mới 3tr → vượt 2tr nhưng change chỉ 1tr → lệch credit
    expect(planConflictsWithRemaining(5_000_000, 1_000_000, true, 3_000_000)).toBe(true);
  });
});

describe('planCollect — invariants (property-based)', () => {
  const lineArb = fc.record({
    method: fc.constantFrom<'TM' | 'TK' | 'TT'>('TM', 'TK', 'TT'),
    amount: fc.integer({ min: 0, max: 20_000_000 }),
  });

  it('ok ⇒ chỉ hoàn tiền mới yêu cầu change ≤ amountTm và tiền không âm', () => {
    fc.assert(
      fc.property(
        fc.array(lineArb, { minLength: 1, maxLength: 6 }),
        fc.integer({ min: 1, max: 20_000_000 }),
        fc.boolean(),
        (lines: CollectPlanLine[], remaining, keep) => {
          const r = planCollect({ lines, remaining, keepAsCredit: keep, hasContract: true });
          if (r.ok === false) return;
          const p = r.plan;
          if (!p.keepAsCredit) expect(p.change).toBeLessThanOrEqual(p.amountTm);
          expect(Math.min(p.amountTm, p.amountTk, p.amountTt, p.change, p.rounding)).toBeGreaterThanOrEqual(0);
          // thu dư và thu thiếu loại trừ nhau
          if (p.change > 0) expect(p.rounding).toBe(0);
        },
      ),
    );
  });
});
