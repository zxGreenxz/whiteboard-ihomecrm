import { describe, expect, it } from 'vitest';
import { parsePublicInvoice, publicInvoiceOverdue, publicInvoiceTicket } from '../publicInvoicePayload';
describe('public invoice response', () => {
  it('accepts unavailable links and a verified no-invoice result', () => {
    expect(parsePublicInvoice(null)).toBeNull();
    expect(parsePublicInvoice({invoice: null, room: null, building: null})).toEqual({invoice: null, room: null, building: null});
  });
  it.each([{}, {invoice: {}}, {invoice: {id: 'i', items: null}, room: null, building: null}])('rejects malformed data instead of displaying no invoice or zero money', input => {
    expect(() => parsePublicInvoice(input)).toThrow();
  });
});

describe('vé tra hoá đơn', () => {
  const ticket = `iv_${'A'.repeat(43)}`;
  it('nhận đúng hình vé; hoá đơn trả thẳng, null và vé hỏng không phải là vé', () => {
    expect(publicInvoiceTicket({ status: 'TICKET', ticket })).toBe(ticket);
    for (const khac of [null, { invoice: null, room: null, building: null }, { status: 'TICKET' }, { status: 'TICKET', ticket: 'iv_ngan' }]) {
      expect(publicInvoiceTicket(khac)).toBeNull();
    }
  });
});

describe('ngày nghiệp vụ của hóa đơn công khai', () => {
  const invoice = {
    id: 'mau', status: 'APPROVED', due_date: '2026-12-19', total_amount: 20, paid_amount: 0,
    remaining_amount: 20, invoice_number: null, billing_month: null, issue_date: null, subtotal: 20,
    discount_amount: 0, previous_debt: 0, items: [],
  };
  it.each([
    ['2026-12-18', 'APPROVED', 0, false],
    ['2026-12-19', 'APPROVED', 0, false],
    ['2026-12-19', 'OVERDUE', 0, false],
    ['2026-12-20', 'APPROVED', 0, true],
    ['2026-12-20', 'PARTIAL_PAID', 10, true],
    ['2026-12-20', 'PARTIAL_PAID', 20, false],
    ['2026-12-20', 'PAID', 20, false],
    ['2026-12-20', 'CANCELLED', 0, false],
    [undefined, 'APPROVED', 0, false],
    [undefined, 'OVERDUE', 0, true],
  ] as const)('ngày công ty %s, %s, đã trả %s', (business_date, status, paid_amount, overdue) => {
    const payload = parsePublicInvoice({ invoice: { ...invoice, business_date, status, paid_amount }, room: null, building: null });
    expect(publicInvoiceOverdue(payload!.invoice!)).toBe(overdue);
  });
  it('từ chối ngày máy chủ không hợp lệ', () => {
    expect(() => parsePublicInvoice({ invoice: { ...invoice, business_date: '2026-02-31' }, room: null, building: null })).toThrow();
  });
});
