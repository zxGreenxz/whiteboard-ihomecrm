// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import ShareholderForecast from '../ShareholderForecast';

vi.mock('@/contexts/OrganizationContext', () => ({
  useOrganization: () => ({ selectedOrganizationId: 'org' }),
}));
vi.mock('@/hooks/useShareholderForecast', () => ({
  useShareholderForecast: () => {
    const base = { locked: false, total_rooms: 1, occupied_rooms: 1, revenue: 20e6, expense: 8e6,
      profit: 12e6, booked_income: 20e6, booked_cost: 8e6, unknown_fees: [], rent_needs_review: false };
    return { isError: false, data: { own: true, name: 'Cổ đông', shareholder_id: 'sh', choices: [],
      as_of: '2025-11-01T00:00:00Z', houses: [
        { ...base, id: 'a', name: 'Tòa A', share: 5e6, pool: 0, contributes_to_pool: false },
        { ...base, id: 'b', name: 'Tòa B', share: 0, pool: 3e6, contributes_to_pool: true },
        { ...base, id: 'c', name: 'Tòa C', share: 0, pool: 0, contributes_to_pool: true },
      ] } };
  },
}));
afterEach(() => { cleanup(); sessionStorage.clear(); });

it('hiện bốn số theo tòa, đánh dấu cả kỳ góp bằng 0 và tách hai phần ở thẻ tổng', () => {
  render(<ShareholderForecast />);
  function row(name: string) { return within(screen.getByText(name).closest('summary')!); }
  const fund = row('Tòa B');
  expect(fund.getByText('Được chia').parentElement?.textContent).toBe('Được chia3');
  expect(fund.getByText('Doanh thu')).toBeTruthy();
  expect(fund.getByText('Chi phí')).toBeTruthy();
  expect(fund.getByText('Lợi nhuận')).toBeTruthy();
  expect(fund.queryByText('Góp quỹ')).toBeNull();
  expect(fund.getByRole('img', { name: 'Tòa góp quỹ' })).toBeTruthy();
  expect(row('Tòa C').getByRole('img', { name: 'Tòa góp quỹ' })).toBeTruthy();
  expect(row('Tòa A').queryByRole('img')).toBeNull();
  expect(screen.getByText('Phần tôi được chia').parentElement?.querySelector('p')?.textContent).toContain('5 triệu');
  expect(screen.getByText('Phần góp quỹ').parentElement?.querySelector('p')?.textContent).toContain('3 triệu');
});

it('giữ tháng báo cáo khi rời tab rồi quay lại', () => {
  const view = render(<ShareholderForecast />);
  fireEvent.change(screen.getByLabelText('Tháng báo cáo'), { target: { value: '2025-11' } });
  view.unmount();
  render(<ShareholderForecast />);
  expect((screen.getByLabelText('Tháng báo cáo') as HTMLInputElement).value).toBe('2025-11');
});
