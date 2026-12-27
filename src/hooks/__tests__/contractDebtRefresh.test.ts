import { QueryClient } from '@tanstack/react-query';
import { expect, it, vi } from 'vitest';
import { FINANCE_SYNC_ENTRIES } from '../realtime/finance';
import { lamMoiThuChi } from '../thu-chi/lamMoi';

const prefix = ['contract-collection-debts'];
it('huỷ phiếu tại Thu chi đánh dấu cũ danh sách nợ theo hợp đồng', () => {
  const client = new QueryClient();
  const key = [...prefix, 'cty', ['hd']];
  client.setQueryData(key, []);
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  lamMoiThuChi(client);
  expect(invalidate).toHaveBeenCalledWith({ queryKey: prefix });
  expect(client.getQueryState(key)?.isInvalidated).toBe(true);
  client.clear();
});

it.each(['invoices', 'payments'])('máy khác thay đổi %s làm mới công nợ', table => {
  expect(FINANCE_SYNC_ENTRIES.find(entry => entry.table === table)?.keys).toContainEqual(prefix);
});
