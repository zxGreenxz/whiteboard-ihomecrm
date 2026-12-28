// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import type { InvoiceWithRelations } from '@/types/invoice';
import { InvoiceDetailCard } from './InvoiceDetailCard';

afterEach(cleanup);
it.each([
  { previous_debt: 350000, discount_amount: 120000 },
  { previous_debt: 0, discount_amount: 120000 },
  { previous_debt: 0, discount_amount: 0 },
])('chi tiết thu tiền cộng nợ $previous_debt và trừ giảm $discount_amount', ({ previous_debt, discount_amount }) => {
  const total = 1000000 + previous_debt - discount_amount;
  const invoice = { total_amount: total, paid_amount: 0, remaining_amount: total, previous_debt, discount_amount } as InvoiceWithRelations;
  render(<InvoiceDetailCard invoice={invoice} items={[{ id: 'line', description: 'Tiền phòng', amount: 1000000 }]} />);
  const row = (label: string) => screen.queryByText(label)?.parentElement?.textContent;
  expect(row('Nợ cũ kỳ trước')).toBe(previous_debt ? 'Nợ cũ kỳ trước350.000đ' : undefined);
  expect(row('Giảm trừ')).toBe(discount_amount ? 'Giảm trừ-120.000đ' : undefined);
  expect(row('Tổng cộng')).toBe('Tổng cộng' + total.toLocaleString('vi-VN') + 'đ');
});
