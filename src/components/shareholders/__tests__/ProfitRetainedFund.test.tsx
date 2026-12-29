// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { formatCurrency } from '@/lib/utils';
import { ProfitRetainedFund } from '../ProfitRetainedFund';

afterEach(cleanup);

const buildings = [
  { id: 'a', organization_id: 'org-a', name: 'Tòa A' },
  { id: 'b', organization_id: 'org-a', name: 'Tòa B' },
  { id: 'a', organization_id: 'org-b', name: 'Tòa công ty khác' },
];
const entry = { building_id: 'a', organization_id: 'org-a', period_month: '2026-03-01',
  unallocated_profit: -5_123, unallocated_disposition: 'RETAINED_EARNINGS' } as const;
const rows = [
  { ...entry, period_month: '2025-03-01', unallocated_profit: 35_000 },
  entry,
  { ...entry, building_id: 'b', unallocated_profit: 2_000, unallocated_disposition: 'LEGACY_RETAINED_UNALLOCATED' as const },
  { ...entry, period_month: '2026-04-01', unallocated_profit: 1_000 },
];
const toggle = () => screen.getByRole('button', { name: /Quỹ lợi nhuận/ });

it('mở gọn theo năm, tách từng tháng và từng tòa, giữ nguyên dấu và số tiền', () => {
  render(<ProfitRetainedFund rows={rows} buildings={buildings} year={2026} monthFilter={null} />);
  expect(toggle().getAttribute('aria-expanded')).toBe('false');
  expect(toggle().textContent).toContain('năm 2026');
  expect(toggle().textContent).toContain(formatCurrency(-2_123));
  expect(screen.queryByText('Tòa A')).toBeNull();
  fireEvent.click(toggle());
  expect(toggle().getAttribute('aria-expanded')).toBe('true');
  expect(screen.getByText(/tách biệt với sổ góp và số dư tiền thực tế/)).toBeTruthy();
  expect(screen.getByText('Tháng 03/2026').parentElement?.textContent).toContain(formatCurrency(-3_123));
  expect(screen.getByText('Tháng 04/2026').parentElement?.textContent).toContain(formatCurrency(1_000));
  expect(screen.getByText('Tòa B').parentElement?.textContent).toContain(formatCurrency(2_000));
  expect(screen.getByText(/chốt cũ/)).toBeTruthy();
  expect(screen.getAllByText('Tòa A')).toHaveLength(2);
  expect(document.body.textContent).toContain(formatCurrency(-5_123));
  expect(document.body.textContent).not.toMatch(/Tòa công ty khác|35\.000|2025/);
  fireEvent.click(toggle());
  expect(toggle().getAttribute('aria-expanded')).toBe('false');
});

it('đổi tháng và năm đang xem cập nhật cả tổng lẫn chi tiết, phân biệt kỳ trống và kỳ bù trừ về 0', () => {
  const detail = (year: number, month: number) =>
    <ProfitRetainedFund rows={[...rows, { ...entry, building_id: 'gone', period_month: '2026-04-01', unallocated_profit: -1_000 }]}
      buildings={buildings} year={year} monthFilter={month} />;
  const { rerender } = render(detail(2026, 4));
  fireEvent.click(toggle());
  expect(toggle().textContent).toContain('T4/2026');
  expect(toggle().textContent).toContain(formatCurrency(0));
  expect(screen.getByText('Toà đã xoá').parentElement?.textContent).toContain(formatCurrency(-1_000));
  expect(screen.queryByText('Tòa B')).toBeNull();
  rerender(detail(2025, 3));
  expect(toggle().textContent).toContain(formatCurrency(35_000));
  expect(screen.getByText('Tòa A').parentElement?.textContent).toContain(formatCurrency(35_000));
  expect(screen.queryByText('Toà đã xoá')).toBeNull();
  rerender(detail(2025, 5));
  expect(screen.getByText('Không có phần lợi nhuận giữ lại trong T5/2025.')).toBeTruthy();
  expect(screen.queryByText('Tòa A')).toBeNull();
});
