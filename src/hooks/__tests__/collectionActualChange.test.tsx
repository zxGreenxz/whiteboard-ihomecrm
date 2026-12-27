// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { RecordPaymentRPCData } from '../useInvoicePayments';
import type { BulkPaymentParams, BulkPaymentResult } from '../useBulkRecordPayment';

const mock = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn(), invalidateQueries: vi.fn(), depositDue: 0,recovery:null as unknown,invoicePaid:0 }));
vi.mock('@tanstack/react-query', () => ({ useMutation: (options: unknown) => options,
  useQueryClient: () => ({ invalidateQueries: mock.invalidateQueries }) }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: mock.rpc, from: mock.from } }));
vi.mock('@/lib/authSession', () => ({ getSessionUser: async () => ({ id: 'actor' }) }));
vi.mock('@/lib/contractCollectionRpc', () => ({ findContractReceipt: async () => null }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
import { useRecordPaymentRPC } from '../useInvoicePayments';
import { useBulkRecordPayment } from '../useBulkRecordPayment';

beforeEach(() => {
  vi.clearAllMocks();localStorage.clear();
  mock.depositDue = 0;mock.recovery=null;mock.invoicePaid=0;
  mock.rpc.mockResolvedValue({ data: { collection_id:'collection-1', invoice_id:'invoice', applied_amount:4800000, tenders:[], invoice:{id:'invoice',remaining_amount:5000} }, error: null });
  mock.from.mockImplementation((table: string) => {
    const query = { select: () => query, eq: () => query,maybeSingle:async()=>({data:mock.recovery,error:null}),
      single: async () => ({ data: { id: 'invoice', organization_id:'org1', total_amount: 4_805_000, paid_amount: mock.invoicePaid, contract_id: 'contract', invoice_items: mock.depositDue ? [{ accounting_class: 'DEPOSIT', amount: mock.depositDue }] : [] }, error: null }),
      in: async () => ({ data: [{ id: 'cash', is_virtual: false }, { id: 'change', is_virtual: true }, { id: 'rounding', is_virtual: true }], error: null }) };
    return query;
  });
});
afterEach(cleanup);

it('bị từ chối do máy khác thu phải tải lại nợ của hợp đồng', () => {
  const { result } = renderHook(() => useRecordPaymentRPC());
  const mutation = result.current as unknown as { onError: (error: Error) => void };
  mutation.onError(Object.assign(new Error('Công nợ vừa đổi, tải lại.'), { code: 'PT409', hint: 'job_rule:contract_balance_changed' }));
  expect(mock.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['contract-collection-debts'] });
});

it('thu lẻ và thu theo lô đều đọc lại điện phòng cũ trước khi bỏ cọc', () => {
  const single = renderHook(() => useRecordPaymentRPC()).result.current as unknown as { onSuccess: (result: unknown) => void };
  single.onSuccess({ collection_id: 'c1', invoice_id: 'invoice', invoice: { remaining_amount: 0 }, applied_amount: 10, tenders: [] });
  expect(mock.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['room-transfer-electric'] });
  mock.invalidateQueries.mockClear();
  const bulk = renderHook(() => useBulkRecordPayment()).result.current as unknown as { onSettled: () => void };
  bulk.onSettled();
  expect(mock.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['room-transfer-electric'] });
});

it('single invoice hook preserves actual change in the V5 JSON', async () => {
  const { result } = renderHook(() => useRecordPaymentRPC());
  const mutation = result.current as unknown as { mutationFn: (input: RecordPaymentRPCData) => Promise<unknown> };
  await mutation.mutationFn({ invoice_id: 'invoice', collection_date: '2026-09-08', expected_paid_amount: 0,
    invoice_total_amount: 4_805_000, actual_change_amount: 200_000, overpay_action: 'REFUND', allow_rounding: true,
    tenders: [{ payment_method: 'TM', gross_amount: 5_000_000, account_id: 'cash', change_account_id: 'change', rounding_account_id: 'rounding' }] });
  expect(mock.rpc.mock.lastCall?.[1].p_tenders).toMatchObject([{ gross_amount: 5_000_000, requested_change_amount: 200_000 }]);
});

const params: BulkPaymentParams = { payment_date: '2026-09-08', items: [{ invoice_id: 'invoice',
  amount_tm: 5_000_000, amount_tk: 0, amount_tt: 0, change_amount: 200_000,
  account_id: 'cash', change_account_id: 'change', rounding_amount: 5_000, rounding_account_id: 'rounding' }] };

it('thu nhiều hoá đơn chỉ báo sổ đã chốt cho dòng lỗi, mở sổ xong thu lại đúng dòng và ngày cũ', async () => {
  const { result } = renderHook(() => useBulkRecordPayment());
  const mutation = result.current as unknown as { mutationFn: (input: BulkPaymentParams) => Promise<BulkPaymentResult> };
  const items = ['a', 'b', 'c'].map(invoice_id => ({ ...params.items[0], invoice_id }));
  const attempts: string[] = [];
  mock.rpc.mockImplementation(async (_, args) => {
    attempts.push(args.p_invoice_id);
    if (attempts.length === 2) return { data: null, error: {
      code: 'P0001', message: '[CASHBOOK_CLOSED] Sổ quỹ "Sổ A" đã chốt tới hết ngày 31/12/2026. Chọn ngày sau ngày chốt.',
    } };
    return { data: { collection_id: 'ok-' + args.p_invoice_id, invoice_id: args.p_invoice_id, tenders: [] }, error: null };
  });
  const payment_date = '2026-12-31';
  const first = await mutation.mutationFn({ payment_date, items });
  expect(first.ok).toEqual(['a', 'c']);
  expect(first.failures).toMatchObject([{ invoice_id: 'b', outcomeUnknown: false, message: expect.stringMatching(/Sổ A.*31\/12\/2026.*nhờ chủ công ty mở sổ/) }]);
  expect(localStorage.length).toBe(0);
  expect(await mutation.mutationFn({ payment_date, items: [items[1]] })).toMatchObject({ ok: ['b'], failures: [] });
  expect(attempts).toEqual(['a', 'b', 'c', 'b']);
  expect(mock.rpc.mock.lastCall?.[1].p_collection_date).toBe(payment_date);
});

// Đợt 2 (24/11/2026): trước đây lookup chưa thấy thì khoá mãi; nay gửi lại ĐÚNG khoá cũ (máy chủ chống trùng theo khoá).
it('Thu tiền / bulk giữ dấu qua remount sau timeout; lookup chưa thấy thì gửi lại đúng khoá cũ, không khoá mới',async()=>{
 const first=renderHook(()=>useBulkRecordPayment());
 const fn=first.result.current as unknown as {mutationFn:(input:BulkPaymentParams)=>Promise<BulkPaymentResult>};
 mock.rpc.mockResolvedValueOnce({data:null,error:{message:'Network timeout'}});
 expect((await fn.mutationFn(params)).failures).toHaveLength(1);
 const originalKey=mock.rpc.mock.calls[0][1].p_idempotency_key;
 expect(JSON.stringify(localStorage)).toContain(originalKey);
 first.unmount();
 const second=renderHook(()=>useBulkRecordPayment());
 const result=await(second.result.current as unknown as {mutationFn:(input:BulkPaymentParams)=>Promise<BulkPaymentResult>}).mutationFn(params);
 expect(result).toMatchObject({ok:['invoice'],failures:[]});
 expect(mock.rpc).toHaveBeenCalledTimes(2);
 expect(mock.rpc.mock.calls[1][1].p_idempotency_key).toBe(originalKey);
 expect(JSON.stringify(localStorage)).not.toContain(originalKey);
});

it('bulk cannot silently retain money by lowering change', async () => {
  const { result } = renderHook(() => useBulkRecordPayment());
  const mutation = result.current as unknown as { mutationFn: (input: BulkPaymentParams) => Promise<BulkPaymentResult> };
  const response = await mutation.mutationFn({ ...params, items: [{ ...params.items[0], change_amount: 190_000 }] });
  expect(response.failures).toHaveLength(1);
  expect(mock.rpc).not.toHaveBeenCalled();
});

it('bảng sổ theo hình thức là nguồn duy nhất: thiếu sổ TK thì lỗi, không rơi về account_id', async () => {
  const { result } = renderHook(() => useBulkRecordPayment());
  const mutation = result.current as unknown as { mutationFn: (input: BulkPaymentParams) => Promise<BulkPaymentResult> };
  const response = await mutation.mutationFn({ payment_date: '2026-09-08', items: [{ invoice_id: 'invoice',
    amount_tm: 0, amount_tk: 1_000_000, amount_tt: 0, change_amount: 0,
    account_id: 'cash', accounts: { TM: 'cash' }, change_account_id: null }] });
  expect(response.failures).toEqual([expect.objectContaining({ message: 'Chọn sổ nhận tiền cho hình thức Chuyển khoản.' })]);
  expect(mock.rpc).not.toHaveBeenCalled();
});

it('mỗi hình thức vào đúng sổ của nó', async () => {
  mock.from.mockImplementation(() => {
    const query = { select: () => query, eq: () => query,maybeSingle:async()=>({data:mock.recovery,error:null}),
      single: async () => ({ data: { id: 'invoice', organization_id:'org1', total_amount: 4_805_000, paid_amount: mock.invoicePaid, contract_id: 'contract', invoice_items: [] }, error: null }),
      in: async () => ({ data: [{ id: 'cash', is_virtual: false }, { id: 'bank', is_virtual: false }], error: null }) };
    return query;
  });
  const { result } = renderHook(() => useBulkRecordPayment());
  const mutation = result.current as unknown as { mutationFn: (input: BulkPaymentParams) => Promise<BulkPaymentResult> };
  const response = await mutation.mutationFn({ payment_date: '2026-09-08', items: [{ invoice_id: 'invoice',
    amount_tm: 805_000, amount_tk: 4_000_000, amount_tt: 0, change_amount: 0,
    account_id: 'cash', accounts: { TM: 'cash', TK: 'bank' }, change_account_id: null }] });
  expect(response.ok).toEqual(['invoice']);
  expect(mock.rpc.mock.lastCall?.[1].p_tenders).toMatchObject([
    { payment_method: 'TM', account_id: 'cash' },
    { payment_method: 'TK', account_id: 'bank' },
  ]);
});

it('fresh deposit data keeps the shortage as debt while still recording actual money', async () => {
  mock.depositDue = 1_000_000;
  const { result } = renderHook(() => useBulkRecordPayment());
  const mutation = result.current as unknown as { mutationFn: (input: BulkPaymentParams) => Promise<BulkPaymentResult> };
  expect((await mutation.mutationFn(params)).ok).toEqual(['invoice']);
  expect(mock.rpc.mock.lastCall?.[1]).toMatchObject({ p_allow_rounding: false,
    p_tenders: [{ requested_change_amount: 200_000, rounding_account_id: null }] });
});

it('đối chiếu receipt trước khi tính nợ mới đã về zero sau timeout',async()=>{const first=renderHook(()=>useBulkRecordPayment());mock.rpc.mockResolvedValueOnce({data:null,error:{message:'Network timeout'}});await(first.result.current as unknown as {mutationFn:(p:BulkPaymentParams)=>Promise<BulkPaymentResult>}).mutationFn(params);const key=mock.rpc.mock.calls[0][1].p_idempotency_key;first.unmount();mock.invoicePaid=4805000;mock.recovery={id:'collection1',invoice_id:'invoice',organization_id:'org1',actor_id:'actor',idempotency_key:key,status:'ACTIVE',applied_amount:4805000};const second=renderHook(()=>useBulkRecordPayment());const result=await(second.result.current as unknown as {mutationFn:(p:BulkPaymentParams)=>Promise<BulkPaymentResult>}).mutationFn(params);expect(result.ok).toEqual(['invoice']);expect(mock.rpc).toHaveBeenCalledTimes(1);expect(localStorage.length).toBe(0);});
