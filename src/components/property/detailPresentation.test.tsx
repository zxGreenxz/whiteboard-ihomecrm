// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { formatCurrency, getContractStatusBadge, getInvoiceStatusBadge, tabCount } from './detailPresentation';

describe('Nội dung chi tiết tòa và phòng', () => {
  it('giữ định dạng tiền của hai bảng', () => {
    const reference = new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' });
    for (const amount of [0, -1250.5, 2012345, 1234.56, NaN, Infinity]) {
      expect(formatCurrency(amount)).toBe(reference.format(amount));
    }
  });

  it('phân biệt chưa tải, lỗi và số 0 thực', () => {
    expect(renderToStaticMarkup(tabCount({ data: undefined, isError: false }, 0, 'số phòng'))).toContain('số phòng');
    expect(tabCount({ data: [], isError: true }, 0, 'số phòng')).toBe('…');
    expect(tabCount({ data: [], isError: false }, 0, 'số phòng')).toBe(0);
  });

  it.each([
    ['PENDING_APPROVAL', 'Chờ duyệt'],
    ['APPROVED', 'Đã duyệt'],
    ['PARTIAL_PAID', 'Đã thu một phần'],
    ['PAID', 'Đã thanh toán'],
    ['PARTIAL', 'Thanh toán một phần'],
    ['SENT', 'Đã gửi'],
    ['OTHER', 'OTHER'],
  ])('hiện nhãn hóa đơn %s', (key, label) => {
    expect(renderToStaticMarkup(getInvoiceStatusBadge(key))).toContain(label);
  });

  it('phân biệt gia hạn và còn hiệu lực', () => {
    expect(renderToStaticMarkup(getContractStatusBadge('EXTENDED'))).toContain('Đã gia hạn');
    expect(renderToStaticMarkup(getContractStatusBadge('ACTIVE'))).toContain('Đang hoạt động');
  });
});
