// @vitest-environment jsdom
// Trang tra hoá đơn bằng mã: gửi mã lấy vé, gửi vé lấy hoá đơn; vẫn đọc được máy chủ bản cũ trả thẳng hoá đơn. Mã giả.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import PublicContractInvoicePage from '../PublicContractInvoicePage';

const VE = `iv_${'A'.repeat(43)}`;
const hoaDon = {
  invoice: {
    id: 'i1', invoice_number: 'HD-MAU', billing_month: '2026-12', issue_date: null, due_date: null, status: 'APPROVED', subtotal: 20,
    discount_amount: 0, total_amount: 20, paid_amount: 0, remaining_amount: 20, previous_debt: 0, items: [],
  },
  room: { id: 'r1', name: 'Phòng mẫu 101', code: null }, building: { id: 'b1', name: 'Toà mẫu' }, customer: { full_name: 'Khách mẫu' },
};
const goi = vi.fn();
const tra = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }));
const daGui = () => goi.mock.calls.map(([, init]) => JSON.parse((init as RequestInit).body as string).p_code);
const mo = () => render(
  <QueryClientProvider client={new QueryClient()}>
    <MemoryRouter initialEntries={['/c/abc234']}>
      <Routes><Route path="/c/:code" element={<PublicContractInvoicePage />} /></Routes>
    </MemoryRouter>
  </QueryClientProvider>,
);
beforeEach(() => { goi.mockReset(); vi.stubGlobal('fetch', goi); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('gửi mã lấy vé rồi gửi vé lấy hoá đơn', async () => {
  goi.mockReturnValueOnce(tra({ status: 'TICKET', ticket: VE })).mockReturnValueOnce(tra(hoaDon));
  mo();
  await vi.waitFor(() => expect(document.body.textContent).toContain('Phòng mẫu 101'));
  expect(daGui()).toEqual(['abc234', VE]);
});

it('vé đổi ra null ⇒ màn không có hoá đơn, không phải lỗi mạng', async () => {
  goi.mockReturnValueOnce(tra({ status: 'TICKET', ticket: VE })).mockReturnValueOnce(tra(null));
  mo();
  await vi.waitFor(() => expect(daGui()).toEqual(['abc234', VE]));
  await vi.waitFor(() => expect(document.body.textContent).toMatch(/thanh lý|không tồn tại|không tìm thấy/i));
});

it('máy chủ bản cũ trả thẳng hoá đơn ⇒ chỉ một lượt gọi', async () => {
  goi.mockReturnValueOnce(tra(hoaDon));
  mo();
  await vi.waitFor(() => expect(document.body.textContent).toContain('Phòng mẫu 101'));
  expect(daGui()).toEqual(['abc234']);
});

it('quá nhiều mã sai (429) ⇒ màn tạm khoá, không thử lại', async () => {
  goi.mockReturnValue(tra({ code: 'PT429', message: 'rate_limited' }, 429));
  mo();
  expect(await screen.findByText('Tạm thời chưa xem được')).toBeTruthy();
  expect(goi).toHaveBeenCalledTimes(1);
});

it('tờ đang xem đã trả đủ nhưng khách còn thiếu cọc tháng trước', async () => {
  goi.mockReturnValueOnce(tra({ status: 'TICKET', ticket: VE })).mockReturnValueOnce(tra({
    ...hoaDon, invoice: { ...hoaDon.invoice, status: 'PAID', paid_amount: 20, remaining_amount: 0 },
    prior_debts: [{ billing_month: '2026-11', outstanding: 112000, deposit_remaining: 76000 }],
    prior_outstanding: 112000, prior_deposit_remaining: 76000,
  }));
  mo();
  await vi.waitFor(() => expect(document.body.textContent).toContain('Tổng cần trả 112.000 đ'));
  expect(document.body.textContent).toContain('trong đó tiền cọc 76.000 đ');
  expect(screen.queryByText('Hoá đơn đã thanh toán đầy đủ')).toBeNull();
  expect(screen.getByText('Đã trả tháng này')).toBeTruthy();
  expect(daGui()).toEqual(['abc234', VE]);
});
