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
