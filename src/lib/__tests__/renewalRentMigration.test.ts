import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { buildRenewNoticeArgs } from '@/lib/contract-lifecycle/noticeTransitions';

const migration = readFileSync('supabase/migrations/20261226132616_gia_moi_tu_ky_gia_han.sql', 'utf8');
function params(name: string) {
  const signature = migration.split('CREATE OR REPLACE FUNCTION public.' + name + '(')[1].split(')')[0];
  return signature.split(',').map(s => s.trim().split(' ')[0]).sort();
}
const id = '00000000-0000-4000-8000-000000000001';
const form = {
  contractId:id, requestId:id, expectedUpdatedAt:'2027-02-05T02:00:00Z', newEndDate:'2028-02-28',
  noticeChoice:'KEEP' as const, newRentPrice:4700000, rentEffectiveFrom:'2027-03-01', rentEffectiveMonth:'2027-03',
};

it('đối chiếu chữ ký thật với tên từng tham số web gửi tới cả hai RPC', () => {
  expect(Object.keys(buildRenewNoticeArgs(form, id)).sort()).toEqual(params('renew_contract_with_notice_v2'));
  const hook = readFileSync('src/hooks/invoices/useContractInvoiceRents.ts', 'utf8');
  const payload = hook.match(/\.rpc\(\s*['"]contract_rents_for_month_v1['"]\s*,\s*\{([^}]*)\}/)?.[1] ?? '';
  expect(payload.match(/p_\w+(?=:)/g)?.sort()).toEqual(params('contract_rents_for_month_v1'));
});
it('ngày và tháng luôn đi đôi, tháng sai dạng không tới máy chủ', () => {
  for (const patch of [{rentEffectiveFrom:undefined}, {rentEffectiveMonth:undefined}, {rentEffectiveMonth:'2027-13'}, {rentEffectiveFrom:'2027-02-29'}])
    expect(() => buildRenewNoticeArgs({...form,...patch},id)).toThrow();
});
