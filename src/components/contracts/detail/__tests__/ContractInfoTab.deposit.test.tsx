// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ContractWithRelations } from '@/types/contract';
import type { RegionQuery } from '@/components/errors/QueryRegion';
import { ContractInfoTab } from '../ContractInfoTab';

afterEach(cleanup);
const ok: RegionQuery = { data: [], isLoading: false, isError: false, status: 'success', fetchStatus: 'idle', error: null, refetch: () => {} };
const contract = { id: 'contract', status: 'TERMINATED', total_deposit: 1_000_000, deposit_remaining: 1_000_000, deposit_paid: 0,
  start_date: '2026-01-01', end_date: '2026-12-19' } as ContractWithRelations;
const refunded = [{ id: 'v', code: 'PC', approval_status: 'APPROVED', posting_status: 'POSTED', total_amount: 1_000_000, deposit_amount: -1_000_000,
  voucher_date: '2026-12-19', system_source: 'termination.refund' }];
function show(deposits: RegionQuery, status = contract.status) {
  return <MemoryRouter><ContractInfoTab contract={{ ...contract, status }} services={[]} customers={[]} depositVouchers={deposits.data ? refunded : []}
    queryStates={{ deposits, invoices: ok, pending: ok, history: ok, services: ok }} onOpenCustomer={() => {}} /></MemoryRouter>;
}

it.each(['pending', 'error'] as const)('chỉ hiện số còn lại sau thanh lý khi đã đọc phiếu (%s)', status => {
  const failed = status === 'error';
  const deposits: RegionQuery = { data: undefined, status, fetchStatus: failed ? 'idle' : 'fetching', isLoading: !failed,
    isError: failed, error: failed ? new Error('Lỗi đọc phiếu') : null, refetch: () => {} };
  const view = render(show(deposits));
  const total = () => view.container.querySelector('.cd-money-row.total b')?.textContent;
  expect(total()).toBeUndefined();
  view.rerender(show({ ...ok, data: refunded }));
  expect(screen.getByRole('link', { name: 'PC' }).getAttribute('href')).toBe('/income-expense/voucher/v');
  expect(screen.getByText('Hoàn cọc · Đã chi')).toBeTruthy();
  expect(total()).toBe('0 ₫');
  view.rerender(show(deposits, 'ACTIVE'));
  expect(total()).toBe('1.000.000 ₫');
});
