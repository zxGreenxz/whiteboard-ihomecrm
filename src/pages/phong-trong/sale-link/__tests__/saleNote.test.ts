import { describe, expect, it } from 'vitest';
import { bonusAmount, mentionsSalePay, readSaleNote } from '../saleNote';

const LISTED = 3.75;
const NOTHING = { deal: null, promo: '' };

describe('tách ô «Khuyến mãi» thành ưu đãi của khách và phần của sale', () => {
  it.each([
    ['Flash Sale Giảm còn 3Tr2 cho HĐ Tới 30/6 + Thưởng Sale 200K', 3.2, '30/6', 'Thưởng Sale 200K'],
    ['Thưởng Sale 200K\nFLASH SALE GIẢM CÒN 3TR2 CHO HĐ TỚI 30/6', 3.2, '30/6', 'Thưởng Sale 200K'],
    ['Giảm còn 3Tr2 cho HĐ tới 30/6 + 200K thưởng sale', 3.2, '30/6', '200K thưởng sale'],
    ['giảm còn 3,2 triệu cho hợp đồng đến 30/06/2027; thưởng sale 200k', 3.2, '30/06/2027', 'thưởng sale 200k'],
    ['Còn 3.200.000đ cho HĐ 30/6', 3.2, '30/6', ''],
    ['Ưu đãi: còn 3200k khi ký hợp đồng tới 30/6', 3.2, '30/6', ''],
  ])('%s', (note, price, until, bonus) => {
    const deal = { price, until };
    expect(readSaleNote(note, LISTED)).toEqual({ deal, promo: '', bonus, toCustomer: { deal, promo: '' } });
  });

  it('chữ gõ tổ hợp dấu rời (bàn phím iPhone cũ) vẫn nhận ra phần của sale', () => {
    expect(readSaleNote('Thưởng Sale 200K'.normalize('NFD'), LISTED)).toEqual({ ...NOTHING, bonus: 'Thưởng Sale 200K', toCustomer: NOTHING });
  });

  it('giá đọc ra không thấp hơn giá đăng, hoặc thấp vô lý, thì để nguyên chữ', () => {
    for (const note of ['Giảm còn 4Tr5 cho HĐ tới 30/6', 'Giảm còn 1Tr2 cho HĐ tới 30/6']) expect(readSaleNote(note, LISTED)).toMatchObject({ deal: null, promo: note });
  });

  it.each(['Giảm 500k tháng đầu, tặng 1 tháng giữ xe', 'Sale sốc: giảm 500k tháng đầu', 'Giảm 1,5 triệu tháng đầu', 'Giảm 500k khi chốt trong tháng 12'])('ưu đãi viết kiểu khác gửi khách đúng nguyên chữ: %s', (note) => {
    expect(readSaleNote(note, LISTED)).toEqual({ deal: null, promo: note, bonus: '', toCustomer: { deal: null, promo: note } });
  });

  // Thiếu điều kiện thì khách tưởng được ưu đãi vô điều kiện.
  it.each([
    ['Giảm 500k tháng đầu, áp dụng HĐ 12 tháng', 'Giảm 500k tháng đầu, áp dụng HĐ 12 tháng', ''],
    ['Tặng 1 tháng tiền phòng. Ký từ 12 tháng', 'Tặng 1 tháng tiền phòng, Ký từ 12 tháng', ''],
    ['Flash Sale Giảm còn 3Tr2 cho HĐ Tới 30/6, cọc 2 tháng + Thưởng Sale 200K', 'cọc 2 tháng', 'Thưởng Sale 200K'],
    ['Giảm còn 3Tr2 cho HĐ tới 30/6 + Thưởng Sale 200K, áp dụng tới 31/12', 'áp dụng tới 31/12', 'Thưởng Sale 200K'],
    ['Giảm còn 3Tr2 cho HĐ tới 30/6 + Thưởng Sale 200K, cọc 1 triệu', 'cọc 1 triệu', 'Thưởng Sale 200K'],
    ['Giảm còn 3Tr2 cho HĐ tới 30/6, chốt trước 31/12 + Thưởng Sale 200K', 'chốt trước 31/12', 'Thưởng Sale 200K'],
    ['Mua 1+1 kỳ, cọc 1,5 tháng', 'Mua 1+1 kỳ, cọc 1,5 tháng', ''],
  ])('có điều kiện đi kèm thì để sale tự nhắn: %s', (note, promo, bonus) => {
    expect(readSaleNote(note, LISTED)).toMatchObject({ promo, bonus, toCustomer: NOTHING });
  });

  // Mỗi câu dưới đây từng làm phần của sale lọt vào tin gửi khách.
  it.each([
    ['Thưởng sale 200K HĐ 6 tháng, 500K HĐ 12 tháng', '', 'Thưởng sale 200K HĐ 6 tháng, 500K HĐ 12 tháng'],
    ['Thưởng Sale 200K. Ký 12 tháng thêm 300K', '', 'Thưởng Sale 200K, Ký 12 tháng thêm 300K'],
    ['Thưởng sale:\n- HĐ 6 tháng 200K\n- HĐ 12 tháng 500K', '', 'Thưởng sale: HĐ 6 tháng 200K, HĐ 12 tháng 500K'],
    ['500K HĐ 12 tháng, 200K HĐ 6 tháng thưởng sale', '', '500K HĐ 12 tháng, 200K HĐ 6 tháng thưởng sale'],
    ['Thưởng sale 200K, tặng thêm 300K HĐ 12 tháng', '', 'Thưởng sale 200K, tặng thêm 300K HĐ 12 tháng'],
    ['Thưởng Sale 200K + Giảm khách 500k tháng đầu', 'Giảm khách 500k tháng đầu', 'Thưởng Sale 200K'],
    ['Giảm khách 500k tháng đầu + 200K cho sale', 'Giảm khách 500k tháng đầu', '200K cho sale'],
    ['Giảm khách 500k + 5% cho người dẫn', '', 'Giảm khách 500k + 5% cho người dẫn'],
    ['Tặng 200K cho người dẫn khách', '', 'Tặng 200K cho người dẫn khách'],
    ['Hỗ trợ xăng xe 100K mỗi lượt', '', 'Hỗ trợ xăng xe 100K mỗi lượt'],
    ['Tặng anh em 200K mỗi phòng', '', 'Tặng anh em 200K mỗi phòng'],
    ['Tặng 200K khi giới thiệu thành công', '', 'Tặng 200K khi giới thiệu thành công'],
    ['Thưởng Sale 200K, tặng 1 tháng giữ xe', 'tặng 1 tháng giữ xe', 'Thưởng Sale 200K'],
    ['Hoa hồng 50%, HĐ 12 tháng 60%', '', 'Hoa hồng 50%, HĐ 12 tháng 60%'],
    ['Hoa hồng 50%, HĐ 6 tháng giảm còn 40%', '', 'Hoa hồng 50%, HĐ 6 tháng giảm còn 40%'],
    ['Sale giảm còn 300K từ 1/1', '', 'Sale giảm còn 300K từ 1/1'],
    ['Tặng ACE 200K', '', 'Tặng ACE 200K'],
    ['Hỗ trợ tiền xăng 100K', '', 'Hỗ trợ tiền xăng 100K'],
    ['Tặng 200K khi chốt khách', '', 'Tặng 200K khi chốt khách'],
    ['Bonus sale 200K', '', 'Bonus sale 200K'],
    ['Com 50%', '', 'Com 50%'],
    ['Môi giới 50%', '', 'Môi giới 50%'],
  ])('không gửi khách chữ nào của «%s»', (note, promo, bonus) => {
    expect(readSaleNote(note, LISTED)).toEqual({ deal: null, promo, bonus, toCustomer: NOTHING });
  });

  it('trống thì không có gì', () => {
    for (const note of [null, '  ']) expect(readSaleNote(note, LISTED)).toEqual({ ...NOTHING, bonus: '', toCustomer: NOTHING });
  });
});

it('nhận ra câu có nhắc thưởng, hoa hồng dù gõ thiếu dấu', () => {
  for (const text of ['Thưởng sale 200K', 'thuong them', 'Hoa hồng 40%', 'hoa hong cao', 'HH 40%', 'HHMG 50%', 'bonus 200k', 'Chia 50-50', 'CTV 30%']) expect(mentionsSalePay(text), text).toBe(true);
  for (const text of ['Ban công thoáng', 'Phòng ở tầng thượng', 'Flash Sale tháng 6', 'Phòng chia 2 gian, combo giường nệm', 'Gần chợ, cây xăng', '']) expect(mentionsSalePay(text), text).toBe(false);
});

it('đọc số tiền thưởng, viết kiểu khác thì để nguyên chữ', () => {
  expect(bonusAmount('Thưởng Sale 200K')).toBe(200_000);
  expect(bonusAmount('thưởng thêm 1,5 triệu')).toBe(1_500_000);
  expect(bonusAmount('Thưởng 200K mỗi phòng')).toBeNull();
  expect(bonusAmount('')).toBeNull();
});
