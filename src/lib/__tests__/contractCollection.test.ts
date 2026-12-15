import { expect, it } from 'vitest';
import { allocateContractDebt, contractSnapshot, hasTransferredDebt } from '../contractCollection';
import { recordInvoiceCollectionV5 } from '../paymentRecordRpc';
import { collectionFailureMessage } from '../collectionFeedback';

const rows = [
  { id: 'a', billing_month: '2026-11', invoice_number: '11', total_amount: 90, paid_amount: 30 },
  { id: 'b', billing_month: '2026-12', invoice_number: '12', total_amount: 40, paid_amount: 0 },
];

it.each([
  [0, 0, 0, 100], [25, 25, 0, 75], [60, 60, 0, 40], [80, 60, 20, 20],
  [100, 60, 40, 0], [102, 60, 40, 0], [60.01, 60, 0.01, 39.99],
])('phân bổ %s theo số dư thực từng kỳ', (value, first, second, rest) => {
  const parts = allocateContractDebt(rows, value);
  expect(parts.map(p => p.applied)).toEqual([first, second]);
  expect(parts.reduce((sum, row) => sum + row.remaining, 0)).toBeCloseTo(rest);
  expect(contractSnapshot(rows)).toEqual([['a', 90, 30], ['b', 40, 0]]);
});

it('giữ nguyên nguồn chuyển nợ kể cả khi đã giảm tay hết', () => {
  expect(hasTransferredDebt({previous_debt: 0, previous_debt_sources: [{ amount: 60 }]})).toBe(true);
  expect(hasTransferredDebt({previous_debt: 0, previous_debt_sources: []})).toBe(false);
});

it('không báo thành công hoặc gọi lại khi chỉ lưu hồ sơ', async () => {
  let calls = 0;
  const result = await recordInvoiceCollectionV5(async () => {
    calls++;
    return { data: { pending_review_id: 'id' }, error: null };
  }, {
    invoice_id: '11111111-1111-4111-8111-111111111111', collection_date: '2026-12-01',
    expected_paid_amount: 0, overpay_action: 'REJECT', allow_rounding: false,
    tenders: [{payment_method: 'TT', gross_amount: 10000, account_id: '22222222-2222-4222-8222-222222222222'}],
  }, 'pending-test-001').catch(collectionFailureMessage);
  expect(calls).toBe(1);
  expect(result).toContain('Chưa trừ nợ');
});
