import { expect, it, vi } from 'vitest';
import { computePreviousDebt } from '../invoiceHelpers';

const { select, rpc } = vi.hoisted(() => ({ select: vi.fn(), rpc: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc, from: () => ({ select }) } }));
vi.mock('../invoiceUtils', () => ({ getInvoiceTitle: () => 'Hoá đơn' }));

it('lập một tờ bỏ qua cả nguồn còn thiếu cọc, giữ nợ của tờ tiền phòng', async () => {
  const data = [
    { id: 'a', billing_month: '2026-11', total_amount: 4284000, paid_amount: 2000000,
      invoice_items: [{ accounting_class: 'DEPOSIT', type: 'OTHER', description: 'Tiền cọc', amount: 2800000 }] },
    { id: 'b', total_amount: 3967000, paid_amount: 2500000 },
  ];
  const query = { eq: vi.fn().mockReturnThis(), is: vi.fn().mockReturnThis(), in: () => ({ data }) };
  select.mockReturnValue(query);
  rpc.mockResolvedValue({data: [], error: null});
  const result = await computePreviousDebt('hop-dong-thu', {organizationId:'o', billingMonth:'2026-12'});
  expect(result.depositNotices).toEqual([{ billing_month:'2026-11', outstanding:2284000, deposit_remaining:2284000 }]);
  expect(select).toHaveBeenCalledWith(expect.stringContaining('amount, accounting_class'));
  expect(result.total).toBe(1467000);
  expect(result.sources.map(s => s.id)).toEqual(['b']);
});

it('khi bật, nhắc nợ cũ để xem và không chép tiền hay nguồn sang tờ mới', async () => {
  const old = { contract_id: 'c', invoice_id: 'a', billing_month: '2026-11', total_amount: 2650000,
    paid_amount: 1500000, outstanding: 1150000, deposit_remaining: 0 };
  select.mockClear();
  rpc.mockResolvedValueOnce({ data: [{ organization_id:'o', enabled:true }], error: null })
    .mockResolvedValueOnce({ data: [old, { ...old, invoice_id:'b', billing_month:'2027-01' }], error: null });
  expect(await computePreviousDebt('c', {organizationId:'o', billingMonth:'2026-12'}))
    .toEqual({ total: 0, sources: [], priorRows: [old] });
  expect(select).not.toHaveBeenCalled();
});
