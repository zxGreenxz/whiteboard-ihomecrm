// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { ContractAllocation } from '../ContractAllocation';
import { DepositNotices, DebtNotice } from '../DebtNotice';

afterEach(cleanup);

const rows = [
  { contract_id: 'c', invoice_id: '1', billing_month: '2026-11', total_amount: 300000, paid_amount: 100000, outstanding: 200000, deposit_remaining: 120000 },
  { contract_id: 'c', invoice_id: '2', billing_month: '2026-12', total_amount: 500000, paid_amount: 0, outstanding: 500000, deposit_remaining: 0 },
];

it('trừ hết tháng trước rồi mới tới tháng sau, đổi tiền thì đổi ngay bảng chia', () => {
  const panel = render(<ContractAllocation rows={rows} amount={290000} />);
  expect(screen.getByText('11/2026').parentElement?.textContent).toContain('200.000 đ0 đ');
  expect(screen.getByText('12/2026').parentElement?.textContent).toContain('90.000 đ410.000 đ');
  panel.rerender(<ContractAllocation rows={rows} amount={100000} />);
  expect(screen.getByText('11/2026').parentElement?.textContent).toContain('100.000 đ100.000 đ');
  expect(screen.getByText('12/2026').parentElement?.textContent).toContain('0 đ500.000 đ');
});

it('chỉ nhắc cọc khi tắt, bật thì ghi đủ nợ và cọc chưa thu trong số đó', () => {
  const panel = render(<DepositNotices rows={rows.slice(0,1)} />);
  expect(screen.getByText(/gửi khách cả hoá đơn tháng đó/).textContent).toContain('120.000 đ tiền cọc');
  panel.rerender(<DebtNotice rows={rows.slice(0,1)} current={500000} />);
  expect(screen.getByText(/Còn nợ các tháng trước/).textContent).toContain('trong đó tiền cọc 120.000 đ');
  expect(screen.getByText((_, el) => el?.tagName === 'P' && el.textContent === 'Tổng cần trả 700.000 đ')).toBeTruthy();
});
