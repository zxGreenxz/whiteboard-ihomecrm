import { beforeEach, expect, it, vi } from 'vitest';
import {
  allocateContractDebt, contractSnapshot, contractTender, canRoundContract, debtForInvoice,
  previousMonths, debtNotice, matchesIncoming, totalDue, type ContractDebt,
} from '../contractCollection';
import { collectionByContract, contractDuplicate, readContractDebts, findContractReceipt } from '../contractCollectionRpc';
import { buildRecordInvoiceCollectionRpcArgs, planInvoiceCollection } from '../paymentRecordRpc';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc } }));
beforeEach(() => rpc.mockReset());

const rows: ContractDebt[] = [
  { contract_id: 'c', invoice_id: 'a', billing_month: '2026-11', total_amount: 90, paid_amount: 30, outstanding: 60, deposit_remaining: 0 },
  { contract_id: 'c', invoice_id: 'b', billing_month: '2026-12', total_amount: 40, paid_amount: 0, outstanding: 40, deposit_remaining: 0 },
];

it.each([
  [0, 0, 0, 100], [25, 25, 0, 75], [60, 60, 0, 40], [80, 60, 20, 20],
  [100, 60, 40, 0], [102, 60, 40, 0], [60.01, 60, 0.01, 39.99],
])('phân bổ %s theo số dư thực từng kỳ', (value, first, second, rest) => {
  const parts = allocateContractDebt(rows, value);
  expect(parts.map(p => p.applied)).toEqual([first, second]);
  expect(parts.reduce((sum, row) => sum + row.remaining, 0)).toBeCloseTo(rest);
  expect(contractSnapshot(rows)).toEqual([['a', 90, 30, 60], ['b', 40, 0, 40]]);
});

it('lấy đúng số máy chủ cho thu trên tờ đang gánh, giữ nguyên tổng và phần đã trả', () => {
  const carried = [{ ...rows[1], total_amount: 120, paid_amount: 30, outstanding: 90 }];
  expect(debtForInvoice(carried, 'a', 'APPROVED', 60)).toBe(0);
  expect(debtForInvoice(undefined, 'a', 'APPROVED', 60)).toBe(60);
  expect(debtForInvoice([], 'a', 'PAID', -60)).toBe(-60);
  expect(debtForInvoice(carried, 'a', 'CANCELLED', 60)).toBe(0);
  expect(matchesIncoming(carried, 'a', 60, 60)).toBe(false);
  expect(matchesIncoming(carried, 'a', 60, 90)).toBe(false);
  expect(matchesIncoming(rows, 'b', 40, 40)).toBe(true);
  expect(totalDue(carried)).toBe(90);
  expect(previousMonths(carried, '2026-12')).toEqual([]);
});

it('báo có 50 không khớp hai tờ 20 và 30, mỗi báo có riêng chỉ khớp đúng tờ', () => {
  const debts = [
    { ...rows[0], total_amount: 50, outstanding: 20 },
    { ...rows[1], total_amount: 30, outstanding: 30 },
  ];
  for (const amount of [50, 20, 30]) {
    expect(matchesIncoming(debts, 'a', 20, amount)).toBe(amount === 20);
    expect(matchesIncoming(debts, 'b', 30, amount)).toBe(amount === 30);
  }
  expect(matchesIncoming(debts, 'b', 50, 50)).toBe(false);
});

it('gửi đúng phần phân bổ, tiền khách đồng ý trả thêm và không thối nhầm trên tờ đã bấm', () => {
  const params = {
    invoice_id: 'b', invoice_total_amount: 40, expected_paid_amount: 0,
    collection_date: '2026-12-22', overpay_action: 'REJECT' as const, allow_rounding: false,
    tenders: [{ payment_method: 'TK' as const, account_id: 'bank', gross_amount: 100, ...contractTender(rows, true) }],
  };
  const args = buildRecordInvoiceCollectionRpcArgs(params, 'collect-contract-123');
  expect(args.p_tenders).toMatchObject([{ contract_plan: contractSnapshot(rows), duplicate_confirmed: true }]);
  expect(planInvoiceCollection(params)).toMatchObject({ applied_amount: 100, change_amount: 0, remaining_before: 100 });
  expect(contractTender(undefined, true)).toEqual({});
  expect(contractTender(rows)).not.toHaveProperty('duplicate_confirmed');
  expect(() => contractTender([])).toThrow(/hết nợ/);
});

it('không làm tròn khi chưa tới tờ cuối hoặc còn thiếu cọc', () => {
  expect(canRoundContract(rows, 60)).toBe(false);
  expect(canRoundContract(rows, 70)).toBe(true);
  const debt = [{ ...rows[0], deposit_remaining: 11 }, rows[1]];
  expect(canRoundContract(debt, 70)).toBe(false);
  expect(debtNotice(previousMonths(debt, '2026-12'))).toContain('trong đó tiền cọc 11 đ');
});

const enabled = { data: [{ organization_id: 'o', enabled: true }], error: null };
it('chỉ bật cho đúng công ty, đúng giá trị và có RPC', async () => {
  rpc.mockResolvedValueOnce({ error: { code: 'PGRST202' } }).mockResolvedValueOnce(enabled)
    .mockResolvedValueOnce({ data: [{ organization_id: 'o', enabled: 1 }] });
  expect(await collectionByContract('o')).toBe(false);
  expect(await collectionByContract('b')).toBe(false);
  expect(await collectionByContract('o')).toBe(false);
  rpc.mockResolvedValueOnce({ error: { code: '42501' } });
  await expect(collectionByContract('o')).rejects.toMatchObject({ code: '42501' });
});

it('một lượt trả nợ cả lô, không gọi trùng và không nhận sai hợp đồng', async () => {
  rpc.mockResolvedValueOnce(enabled).mockResolvedValueOnce({ data: rows, error: null });
  expect(await readContractDebts('o', ['c', null, 'c', 'd'])).toEqual(rows);
  expect(rpc).toHaveBeenCalledTimes(2);
  expect(rpc).toHaveBeenLastCalledWith('contract_collection_debts_v1', { p_contract_ids: ['c', 'd'] });
  rpc.mockResolvedValueOnce(enabled).mockResolvedValueOnce({ data: rows, error: null });
  await expect(readContractDebts('o', ['d'])).rejects.toThrow(/vừa đổi/);
});

it('xác nhận trùng và tìm lại sau mất mạng dùng đúng tờ đã bấm', async () => {
  rpc.mockResolvedValueOnce({ data: { duplicate: true }, error: null })
    .mockResolvedValueOnce({ data: { status: 'ACTIVE' }, error: null });
  expect(await contractDuplicate('b', '2026-12-22', 100)).toMatch(/cùng ngày/);
  expect(await findContractReceipt('b', 'x')).toEqual({ status: 'ACTIVE' });
  expect(rpc).toHaveBeenLastCalledWith('contract_receipt_status_v1', { p_invoice_id: 'b', p_request_key: 'x' });
});
