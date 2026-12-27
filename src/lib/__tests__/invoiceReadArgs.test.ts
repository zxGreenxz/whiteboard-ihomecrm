import { describe, expect, it } from 'vitest';
import { invoiceListRpcArgs, invoiceStatisticsRpcArgs, invoiceStatisticsScope } from '../invoiceReadArgs';
import { resolveSearch } from '../roomCodeSearch';
import type { InvoiceFilters } from '@/types/invoice';

describe('Phạm vi thống kê và danh sách hoá đơn', () => {
  const ids = Array.from({ length: 14 }, (_, i) => `room-${i}`);

  it.each<[InvoiceFilters, string[] | undefined]>([
    [{}, undefined],
    [{ room_id: 'old', room_ids: [] }, ['old']],
    [{ room_id: 'old', room_ids: ids }, ids],
    [{ building_id: 'b', room_ids: ['one'] }, ['one']],
    [{ room_ids: [] }, undefined],
  ])('ưu tiên phòng của bảng, không phụ thuộc trang (%j)', (filters, expected) => {
    const list = invoiceListRpcArgs(filters, { page: 3, pageSize: 5 });
    expect(list.p_room_ids).toEqual(expected);
    expect(invoiceStatisticsRpcArgs(filters).p_room_ids).toEqual(expected);
    expect(invoiceStatisticsRpcArgs(invoiceStatisticsScope(filters).statsFilters).p_room_ids).toEqual(expected);
  });

  it('tìm mã phòng ở nhiều toà vẫn giữ tháng và trạng thái đã huỷ', () => {
    const lookup = resolveSearch('101', ids);
    const scope = invoiceStatisticsScope({
      room_ids: lookup.roomIds ?? ['old'], billing_month: '2026-12', view_status: 'cancelled',
    });
    expect(scope.searchExcluded).toBe(false);
    expect(invoiceStatisticsRpcArgs(scope.statsFilters)).toMatchObject({
      p_room_ids: ids, p_billing_month: '2026-12', p_status: 'CANCELLED',
    });
  });

  it.each(['999', '200000', 'Khách thử', 'HD-0001'])('báo ô tổng chưa tính theo tìm kiếm %s', raw => {
    const lookup = resolveSearch(raw, []);
    const filters = {
      room_ids: lookup.roomIds ?? ids, amount_target: lookup.amountTarget ?? undefined, search: lookup.text,
    };
    const scope = invoiceStatisticsScope(filters);
    expect(scope.searchExcluded).toBe(true);
    expect(invoiceStatisticsRpcArgs(scope.statsFilters).p_room_ids).toEqual(invoiceListRpcArgs(filters).p_room_ids);
  });

  it('báo bộ lọc kiểm điều chỉnh riêng, bỏ lọc thì không còn cảnh báo', () => {
    expect(invoiceStatisticsScope({ adjustment_review_status: 'checked' })).toMatchObject({
      reviewExcluded: true, searchExcluded: false,
    });
    expect(invoiceStatisticsScope({})).toMatchObject({ reviewExcluded: false, searchExcluded: false });
  });
});
