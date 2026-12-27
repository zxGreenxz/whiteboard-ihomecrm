// @vitest-environment jsdom
import type { ComponentProps } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import InvoiceListTable from '../InvoiceListTable';

type Props = ComponentProps<typeof InvoiceListTable>;
const hoaDon = (id: string, total_amount: number, paid_amount: number, status = 'PAID') =>
  ({ id, invoice_number: id, total_amount, paid_amount, status, invoice_items: [], payments: [] }) as unknown as Props['invoices'][number];
const thu = vi.fn();
const ve = (props: Partial<Props>) => render(<InvoiceListTable invoices={[hoaDon('DU', 700, 1000), hoaDon('TIEN-THUA', 700, 1000), hoaDon('VUA', 700, 700), hoaDon('NO', 700, 0, 'APPROVED')]}
  selectedIds={[]} onToggleSelect={vi.fn()} onToggleSelectAll={vi.fn()} onEdit={vi.fn()} onCancel={vi.fn()} onRecordPayment={thu} onViewDetail={vi.fn()} onViewHistory={vi.fn()}
  columnVisibility={{} as Props['columnVisibility']} {...props} />);
const nutHoan = () => screen.queryAllByRole('button', { name: /Hoàn trả khách/ }).map((nut) => nut.getAttribute('aria-label'));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

it('cộng đến hết tháng của hợp đồng đang xem, kể cả tờ không có trong trang hiện tại', () => {
  const invoice = { ...hoaDon('THANG-12', 3_967_000, 0, 'APPROVED'), contract_id: 'c', billing_month: '2026-12' };
  const debt = (id: string, month: string, amount: number, contract = 'c') => ({
    invoice_id: id, contract_id: contract, billing_month: month, outstanding: amount,
    total_amount: amount, paid_amount: 0, deposit_remaining: 0,
  });
  const show = (contractDebts: Props['contractDebts']) => {
    const view = ve({ invoices: [invoice], contractDebts,
      columnVisibility: { con_no: true, no_cong_don: true } as Props['columnVisibility'] });
    const values = [...view.container.querySelectorAll('tbody td')].slice(-2).map(td => td.textContent?.replace(/[^\d—]/g, ''));
    view.unmount();
    return values;
  };
  expect(show(undefined)).toEqual(['3967000', '3967000']);
  expect(show(null)).toEqual(['3967000', '—']);
  expect(show([
    debt('THANG-11', '2026-11', 1_973_000), debt(invoice.id, '2026-12', 3_967_000),
    debt('CHUA-DEN-KY', '2027-01', 300_000), debt('KHAC', '2026-11', 500_000, 'd'),
  ])).toEqual(['3967000', '5940000']);
});

it.each([['DRAFT', '5940000'], ['CANCELLED', '0']])('nợ cộng dồn của hoá đơn %s', (status, expected) => {
  const invoice = { ...hoaDon('i', 3_967_000, 0, status), contract_id: 'c', billing_month: '2026-12' };
  const contractDebts = [{ invoice_id: 'old', contract_id: 'c', billing_month: '2026-11',
    outstanding: 1_973_000, total_amount: 1_973_000, paid_amount: 0, deposit_remaining: 0 }];
  const view = ve({ invoices: [invoice], contractDebts,
    columnVisibility: { no_cong_don: true } as Props['columnVisibility'] });
  expect(view.container.querySelector('tbody td:last-child')?.textContent?.replace(/[^\d—]/g, '')).toBe(expected);
});

it.each([[0, 0, false], [1_000, 1_000, false], [1_000, 0, true]] as const)('cảnh báo hạn trong danh sách khi tổng %s và đã thu %s', (tong, daThu, quaHan) => {
  ve({
    invoices: [{ ...hoaDon('HD', tong, daThu, 'OVERDUE'), due_date: '2020-01-01' }],
    columnVisibility: { han_tt: true } as Props['columnVisibility'],
  });
  expect(screen.getByText('Hạn TT')).toBeTruthy();
  expect(Boolean(screen.queryByText(/Quá hạn/))).toBe(quaHan);
});

it('nút Hoàn trả khách chỉ ở hoá đơn máy chủ nói còn dư, dù trạng thái đã là Đã thanh toán', () => {
  ve({ refundableIds: new Set(['DU']) });
  expect(nutHoan()).toEqual(['Hoàn trả khách, hoá đơn DU']);
  fireEvent.click(screen.getByRole('button', { name: /Hoàn trả khách/ }));
  expect(thu).toHaveBeenCalledWith(expect.objectContaining({ id: 'DU' }));
});
it('chưa biết còn dư hay không, hoặc không có quyền ghi nhận thanh toán: không có nút', () => {
  ve({}); expect(nutHoan()).toEqual([]); cleanup();
  ve({ refundableIds: new Set(['DU']), canRecordPayment: false }); expect(nutHoan()).toEqual([]);
});
it('hoá đơn làm tròn thiếu dưới 1.000 đ mà còn dư để hoàn: chỉ có nút Hoàn trả khách, không có nút Thu tiền', () => {
  ve({ invoices: [hoaDon('LE', 4_000_000, 3_999_500, 'PARTIAL_PAID')], refundableIds: new Set(['LE']) });
  expect(nutHoan()).toEqual(['Hoàn trả khách, hoá đơn LE']);
  expect(document.querySelectorAll('button.text-green-600')).toHaveLength(0);
});
