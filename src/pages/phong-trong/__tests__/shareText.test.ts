// Tin «Chia sẻ» gửi khách và cột TÌNH TRẠNG của ảnh / bảng «Danh sách phòng trống» ra NGOÀI công ty: phòng giữ bằng cọc
// chỉ ghi nhãn công khai «Đang giữ chỗ», không tên người cọc, không mã phiếu (review PR #502 mục 2, 26/11/2026). Đi đúng
// đường thật: payload của reader trong app (includeInternal, có khối deposit_hold đủ chi tiết) → mapPayloadToBuildings →
// buildShareText / statusLines.
import { describe, expect, it, vi } from 'vitest';
import { mapPayloadToBuildings, parseRoomSalePayload, type RpcPayload } from '../supabaseData';
import { buildShareText, promoNotice } from '../shareText';
import { fmtPrice, priceTr } from '../sampleData';
import { autoStatusLines, statusLines } from '../roomListTable';

vi.mock('@/integrations/supabase/client', () => ({ supabase: { storage: { from: () => ({ getPublicUrl: (path: string) => ({ data: { publicUrl: path } }) }) } } }));

const SECRETS = ['Chị Lan', 'PT2611443', 'PT2611450', 'PT2605004', 'Đã cọc', '44444444-4444-4444-8444-444444444444'];
const dot = { source: 'hold', hold_id: '44444444-4444-4444-8444-444444444444', voucher_id: '33333333-3333-4333-8333-333333333333',
  code: 'PT2611443', codes: ['PT2611443', 'PT2611450'], voucher_date: '2026-11-22', payer_name: 'Chị Lan', held_days: 3,
  voucher_count: 2, room_occupied: false, detail: true };
const treo = { ...dot, source: 'voucher', hold_id: null, code: 'PT2605004', codes: ['PT2605004'], voucher_date: '2026-05-27',
  held_days: 182, voucher_count: 1, room_occupied: true };
const base = { building_id: 'b', code: null, area: 20, rent_price: 4_000_000, max_occupants: 2, amenities: ['máy lạnh'], images: [],
  description: null, avail_date: null, sale_today: '2026-11-25', expected_ready_on: null };
const payload: RpcPayload = {
  buildings: [{ id: 'b', name: 'Toà A', code: 'A', district: null, ward: null, address: '102/30 Lê Văn Thọ, Hồ Chí Minh', total_floors: 3 }],
  rooms: [
    { ...base, id: 'dot', floor: 1, name: 'G03', status_public: 'rented', sale_state: 'RENTED', has_deposit_hold: true, deposit_hold: dot },
    { ...base, id: 'treo', floor: 2, name: '104', status_public: 'rented', sale_state: 'RENTED', has_deposit_hold: false, deposit_hold: treo },
    { ...base, id: 'trong', floor: 3, name: '301', status_public: 'free', sale_state: 'READY' },
  ],
};
const rooms = mapPayloadToBuildings(parseRoomSalePayload(payload), { includeInternal: true })[0].rooms;
const roomOf = (id: string) => rooms.find(r => r.id === id)!;

describe('tin «Chia sẻ» gửi khách', () => {
  it('phòng đang giữ bằng cọc (đợt giữ chỗ): «Tình trạng: Đang giữ chỗ», không tên người cọc / mã phiếu', () => {
    const room = roomOf('dot');
    expect(room.depositHold?.payerName).toBe('Chị Lan'); // khối nội bộ vẫn có — chỉ không được ra ngoài
    const text = buildShareText(room);
    expect(text).toContain('• Tình trạng: Đang giữ chỗ');
    for (const secret of SECRETS) expect(text, secret).not.toContain(secret);
  });

  it('phiếu cọc treo ở phòng còn khách ở: tình trạng theo phòng, không lộ gì của phiếu', () => {
    const text = buildShareText(roomOf('treo'));
    expect(text).toContain('• Tình trạng: Đã thuê / giữ chỗ');
    for (const secret of SECRETS) expect(text, secret).not.toContain(secret);
  });

  it('phòng trống: nội dung tin như trước (giá, nội thất, địa chỉ rút gọn)', () => {
    expect(buildShareText(roomOf('trong'))).toBe([
      '🏠 Toà A — Phòng 301', '• Giá: 4 triệu/tháng', '• Tình trạng: Trống sẵn', '• Nội thất: máy lạnh', '• Địa chỉ: 102 Lê Văn Thọ',
    ].join('\n'));
  });
});

// Chủ chốt 06/12/2026: thưởng sale chỉ sale thấy. Ô «Khuyến mãi» (sale_note) trên production đang gõ kiểu
// «Flash Sale Giảm còn 3TR8 cho HĐ Tới 31/8 + Thưởng Sale 500K».
describe('tin «Chia sẻ» không mang phần của sale', () => {
  const roomWith = (extra: Partial<RpcPayload['rooms'][number]>) => mapPayloadToBuildings(parseRoomSalePayload({
    buildings: payload.buildings,
    rooms: [{ ...base, id: 'p', floor: 1, name: '305', status_public: 'free', sale_state: 'READY', ...extra }],
  }), { includeInternal: true })[0].rooms[0];

  const LEFT_OUT = 'Tin gửi khách đã bỏ thưởng sale, ưu đãi còn thiếu bạn tự ghi thêm';

  it('ô Khuyến mãi gõ chung giá ưu đãi với thưởng sale: chỉ gửi giá ưu đãi, không bảo ghi thêm', () => {
    const room = roomWith({ sale_note: 'Flash Sale Giảm còn 3TR8 cho HĐ Tới 31/8 + Thưởng Sale 500K' });
    const text = buildShareText(room);
    expect(text).toContain('• Khuyến mãi: Hợp đồng tới 31/8 còn 3,8 triệu/tháng');
    expect(text).not.toMatch(/thưởng|500k/i);
    expect(promoNotice(room)).toBe('Tin gửi khách đã bỏ thưởng sale');
  });

  it('giá ưu đãi hai số lẻ giữ nguyên, không làm tròn', () => {
    expect(buildShareText(roomWith({ sale_note: 'Giảm còn 3tr65 cho HĐ tới 31/8 + Thưởng Sale 500K' })))
      .toContain('• Khuyến mãi: Hợp đồng tới 31/8 còn 3,65 triệu/tháng');
  });

  it('có thưởng sale mà không đọc chắc được giá ưu đãi: bỏ cả dòng Khuyến mãi, nhắc ghi thêm', () => {
    const room = roomWith({ sale_note: 'Ký 1 năm giảm 200k suốt HĐ, Thưởng Sale 1 triệu' });
    const text = buildShareText(room);
    expect(text).not.toContain('Khuyến mãi');
    expect(text).not.toMatch(/thưởng|1 triệu/i);
    expect(promoNotice(room)).toBe(LEFT_OUT);
  });

  it('giá ưu đãi vào tin nhưng ưu đãi khác gõ cạnh thưởng thì rơi: nhắc ghi thêm', () => {
    const room = roomWith({ sale_note: 'Giảm còn 3tr8 cho HĐ tới 31/8, tặng 1 tháng phí dịch vụ + Thưởng Sale 500K' });
    const text = buildShareText(room);
    expect(text).toContain('• Khuyến mãi: Hợp đồng tới 31/8 còn 3,8 triệu/tháng\n');
    expect(text).not.toMatch(/thưởng|500k|tặng/i);
    expect(promoNotice(room)).toBe(LEFT_OUT);
  });

  it('ưu đãi gõ liền một câu với thưởng: cả câu không vào tin, nhắc ghi thêm', () => {
    const room = roomWith({ sale_note: 'Giảm 200k suốt HĐ thưởng sale 500k' });
    const text = buildShareText(room);
    expect(text).not.toContain('Khuyến mãi');
    expect(text).not.toMatch(/thưởng|500k/i);
    expect(promoNotice(room)).toBe(LEFT_OUT);
  });

  it('giá ưu đãi bị xếp vào phần của sale (chữ «sale» lệch mẫu): không vào tin, nhắc ghi thêm', () => {
    for (const note of ['Sale 3tr5 cho HĐ tới 31/8', 'Giá sale 3tr2 cho HĐ tới 30/6', 'Sale còn 3tr5 tháng đầu']) {
      const room = roomWith({ sale_note: note });
      expect(buildShareText(room), note).not.toContain('Khuyến mãi');
      expect(promoNotice(room), note).toBe(LEFT_OUT);
    }
  });

  it('ô chỉ có phần của sale: không bảo ghi thêm', () => {
    for (const note of ['Thưởng Sale 500K', 'Hỗ trợ xăng 100k', 'Hỗ trợ tiền xăng 100k', 'Hỗ trợ sale 200k', 'Hoa hồng 40%']) {
      const room = roomWith({ sale_note: note });
      expect(buildShareText(room), note).not.toContain('Khuyến mãi');
      expect(promoNotice(room), note).toBe('Tin gửi khách đã bỏ thưởng sale');
    }
  });

  it('chữ «sale» trong câu giá ưu đãi đọc được (giá đăng 4 triệu), ô không có thưởng: giữ nguyên chữ đã gõ', () => {
    const note = 'Giá sale còn 3tr2 cho HĐ tới 30/6, tặng 1 tháng phí dịch vụ';
    const room = roomWith({ sale_note: note });
    expect(buildShareText(room)).toContain(`• Khuyến mãi: ${note}`);
    expect(promoNotice(room)).toBe('');
  });

  it('ô Khuyến mãi không nhắc gì tới sale: giữ nguyên chữ đã gõ', () => {
    const room = roomWith({ sale_note: 'Ký 1 năm giảm 200k suốt HĐ' });
    expect(buildShareText(room)).toContain('• Khuyến mãi: Ký 1 năm giảm 200k suốt HĐ');
    expect(promoNotice(room)).toBe('');
  });

  it('ô chỉ có khoảng trắng: không in dòng Khuyến mãi', () => {
    const room = roomWith({ sale_note: '  \n ' });
    expect(buildShareText(room)).not.toContain('Khuyến mãi');
    expect(promoNotice(room)).toBe('');
  });
});

// Giá báo khách phải đúng tới số lẻ như trang link (`priceText`); «Chính sách sale» của phòng khách pass là phần của sale
// (chủ chốt 06/12/2026: thưởng sale chỉ sale thấy; trang link xếp vào «Khách đang ở chia», tin chép không có).
describe('tin «Chia sẻ»: giá đăng và phòng khách pass', () => {
  const one = (extra: Partial<RpcPayload['rooms'][number]>) => mapPayloadToBuildings(parseRoomSalePayload({
    buildings: payload.buildings,
    rooms: [{ ...base, id: 'x', floor: 1, name: '102', status_public: 'free', sale_state: 'READY', ...extra }],
  }), { includeInternal: true })[0].rooms[0];

  it('giá in đủ số lẻ: 3,75 triệu không thành «3,8», 3,65 không thành «3,6»', () => {
    expect([4, 4.2, 3.65, 3.75, 3.725].map(fmtPrice)).toEqual(['4', '4,2', '3,65', '3,75', '3,725']);
    expect([4, 4.2, 3.75, 3.95, 4.99, 12.5].map(priceTr)).toEqual(['4tr', '4tr2', '3tr75', '3tr95', '4tr99', '12tr5']);
    expect(buildShareText(one({ rent_price: 3_750_000 }))).toContain('• Giá: 3,75 triệu/tháng');
  });

  it('phòng chưa có giá: tin không in «Giá: 0 triệu/tháng», như trang link', () => {
    expect(buildShareText(one({ rent_price: null }))).not.toContain('Giá');
  });

  it('phòng khách pass: «Chính sách sale» không vào tin, dữ liệu phòng vẫn giữ cho màn của sale', () => {
    const room = one({ status_public: 'pass', sale_state: 'PASS', pass_price: 3_650_000, pass_contact_manager: true,
      pass_sale_policy: 'Khách tặng sale 500K', pass_avail_date: '2027-01-01' });
    expect(room.passSalePolicy).toBe('Khách tặng sale 500K');
    const text = buildShareText(room);
    expect(text).toContain('• Giá: 3,65 triệu/tháng');
    expect(text).toContain('• Tình trạng: Khách pass phòng — Liên hệ quản lý');
    expect(text).toContain('• Dự kiến trống từ:');
    expect(text).not.toMatch(/chính sách|tặng sale|500k/i);
  });

  it('phòng khách pass có «Chính sách sale»: nhắc người gửi; ô có ưu đãi của khách thì nhắc tự ghi thêm', () => {
    const pass = (policy: string | null) => one({ status_public: 'pass', sale_state: 'PASS', pass_sale_policy: policy });
    expect(promoNotice(pass('Thưởng sale 500k'))).toBe('Tin gửi khách đã bỏ thưởng sale');
    expect(promoNotice(pass('Giảm khách 500k tháng đầu hoặc thưởng sale 500k')))
      .toBe('Tin gửi khách đã bỏ thưởng sale, ưu đãi còn thiếu bạn tự ghi thêm');
    expect(buildShareText(pass('Giảm khách 500k tháng đầu hoặc thưởng sale 500k'))).not.toMatch(/giảm khách|500k/i);
    // Gõ kiểu dấu tách (NFD, ví dụ Unikey «Unicode tổ hợp») vẫn nhận ra ưu đãi của khách.
    expect(promoNotice(pass('Giảm khách 500k tháng đầu'.normalize('NFD'))))
      .toBe('Tin gửi khách đã bỏ thưởng sale, ưu đãi còn thiếu bạn tự ghi thêm');
    expect(promoNotice(pass(null))).toBe('');
    // Phòng không phải pass thì ô này không tính (RPC chỉ trả cho phòng pass, đây là chặn thêm).
    expect(promoNotice(one({ pass_sale_policy: 'Thưởng sale 500k' }))).toBe('');
  });
});

describe('cột TÌNH TRẠNG của ảnh / bảng «Danh sách phòng trống»', () => {
  it('phòng đang giữ bằng cọc in «ĐANG GIỮ CHỖ», không tên người cọc / mã phiếu', () => {
    expect(autoStatusLines(roomOf('dot'))).toEqual(['ĐANG GIỮ CHỖ']);
    const printed = JSON.stringify([...statusLines(roomOf('dot')), ...statusLines(roomOf('treo'))]).toLocaleLowerCase('vi-VN');
    for (const secret of SECRETS) expect(printed, secret).not.toContain(secret.toLocaleLowerCase('vi-VN'));
  });
});
