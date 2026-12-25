import { beforeEach, describe, expect, it, vi } from 'vitest';

const io = vi.hoisted(() => ({ goi: [] as unknown[], tra: { data: null as unknown, error: null as unknown } }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc(ten: string, args: unknown) { io.goi.push([ten, args]); return Promise.resolve(io.tra); } } }));

import { cauThuVuot, coTheConHoan, daThuVuot, docConHoanDuoc, thuVuotConViec } from '../invoiceRefundable';

const tien = (n: number) => `${n}đ`;
const phan = (o: Partial<Record<'refundable' | 'pending' | 'refunded' | 'credited', number>>) => ({ refundable: 0, pending: 0, refunded: 0, credited: 0, ...o });
beforeEach(() => { io.goi = []; io.tra = { data: [], error: null }; });

describe('hoá đơn thu vượt', () => {
  it.each([
    ['thu quá tổng', 1200, 1000, true], ['thu đủ', 1000, 1000, false], ['thu thiếu', 900, 1000, false],
    ['tổng âm, chưa thu đồng nào', 0, -500, false], ['tổng âm, đã thu', 300, -500, true], ['chưa có số', null, null, false],
  ])('%s', (_, paid_amount, total_amount, mong) => { expect(daThuVuot({ paid_amount, total_amount })).toBe(mong); });

  it.each([
    ['thu quá tổng', 1200, 1000, true], ['thu đủ', 1_000_000, 1_000_000, true], ['thu đủ, tổng lẻ dưới 1.000 đ', 4_580_000, 4_580_323, true],
    ['còn nợ', 900_000, 1_000_000, false], ['tổng âm, chưa thu đồng nào', 0, -500, false], ['chưa thu, tổng 0', 0, 0, false],
  ])('cần hỏi máy chủ: %s', (_, paid_amount, total_amount, mong) => { expect(coTheConHoan({ paid_amount, total_amount })).toBe(mong); });

  it('thu đủ mà còn khoản hoàn (chuyển sang phòng rẻ hơn): không nói là thu vượt', () => {
    expect(cauThuVuot(0, phan({ refundable: 200 }), tien)).toBe('Cần hoàn trả khách 200đ');
  });

  it.each([
    ['còn dư', phan({ refundable: 200, pending: 100 }), 'Thu vượt, cần hoàn trả khách 200đ', true],
    ['phiếu hoàn chưa chi', phan({ pending: 300 }), 'Đã lập phiếu hoàn 300đ, chưa chi', true],
    ['đã hoàn', phan({ refunded: 300 }), 'Đã hoàn khách 300đ', false],
    ['đã thành tiền thừa', phan({ credited: 300 }), 'Phần thu vượt đã tính vào tiền thừa của khách', false],
    ['chưa đọc được', undefined, 'Đã thu vượt 300đ', true],
  ])('câu trạng thái: %s', (_, p, cau, conViec) => { expect(cauThuVuot(300, p, tien)).toBe(cau); expect(thuVuotConViec(p)).toBe(conViec); });
});

describe('docConHoanDuoc', () => {
  it('gửi đúng tham số, ghép theo hoá đơn; hoá đơn không có quyền thì vắng mặt', async () => {
    io.tra = { data: [{ invoice_id: 'a', refundable: '500000', pending: 0, refunded: '0', credited: 0 }], error: null };
    expect(await docConHoanDuoc(['a', 'b'])).toEqual({ a: phan({ refundable: 500000 }) });
    expect(io.goi).toEqual([['invoice_refundable_v1', { p_invoice_ids: ['a', 'b'] }]]);
  });
  it('máy chủ từ chối hoặc trả hình dạng lạ thì ném lỗi, không thành 0', async () => {
    io.tra = { data: null, error: { code: '42501', message: 'x' } };
    await expect(docConHoanDuoc(['a'])).rejects.toMatchObject({ code: '42501' });
    for (const data of [null, [{ invoice_id: 'a', refundable: null, pending: 0, refunded: 0, credited: 0 }]]) {
      io.tra = { data, error: null };
      await expect(docConHoanDuoc(['a'])).rejects.toThrow(TypeError);
    }
  });
});
