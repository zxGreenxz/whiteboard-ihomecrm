import { describe, expect, it } from 'vitest';
import {
  amenitiesText, areaName, byDateThenPrice, customerText, dealText, featureText, houseRules, monthlyCosts, noteText, offerLeftOut, passContact,
  placeText, placeWithArea, plainWords, PRICE_RANGES, priceText, saleGroup, salePay, statusText,
} from '../roomWords';
import { makeBuilding, makeRoom, TERMS } from './data';

describe('chữ trên thẻ phòng', () => {
  it('giá giữ đủ số lẻ, viết dấu phẩy', () => {
    expect([3.25, 4, 3.855].map(priceText)).toEqual(['3,25', '4', '3,855']);
  });

  it('khu vực bỏ chữ «Quận» trước tên, giữ khi chỉ có số', () => {
    expect(['Quận Gò Vấp', 'Q. Gò Vấp', 'quận 12', 'Q. 12', 'TP. Thủ Đức', 'Bình Thạnh'].map(areaName))
      .toEqual(['Gò Vấp', 'Gò Vấp', 'quận 12', 'Q. 12', 'Thủ Đức', 'Bình Thạnh']);
  });

  it('địa chỉ bỏ «Khu phố», viết gọn phường', () => {
    expect(placeText('12/3 Đường Mẫu, Khu phố 5, Phường Mẫu')).toBe('12/3 Đường Mẫu, P. Mẫu');
  });

  it('địa chỉ kèm quận, đã gõ sẵn quận thì không lặp', () => {
    expect(placeWithArea('12/3 Đường Mẫu, Phường Mẫu', 'Quận Gò Vấp')).toBe('12/3 Đường Mẫu, P. Mẫu, Gò Vấp');
    expect(placeWithArea('12/3 Đường Mẫu, Gò Vấp', 'Quận Gò Vấp')).toBe('12/3 Đường Mẫu, Gò Vấp');
    expect(placeWithArea('12/3 Đường Mẫu, Q. Gò Vấp', 'Quận Gò Vấp')).toBe('12/3 Đường Mẫu, Q. Gò Vấp');
    expect(placeWithArea('12/3 Đường Mẫu, Q12', 'Quận 12')).toBe('12/3 Đường Mẫu, Q12');
    expect(placeWithArea('12/3 Đường Mẫu, Phường Mẫu', '')).toBe('12/3 Đường Mẫu, P. Mẫu');
  });

  it('chữ IN HOA hạ xuống, chữ viết tắt quen thì giữ', () => {
    expect(plainWords('MÁY LẠNH, TV, NLMT')).toBe('máy lạnh, TV, năng lượng mặt trời');
  });

  it('dòng mô tả: tầng, thang máy, diện tích, loại phòng không lặp diện tích', () => {
    const building = makeBuilding({ imageTerms: TERMS });
    expect(featureText(makeRoom({ floor: 4, type: 'Ban công (25m2)', area: 25 }), building)).toBe('Tầng 4 có thang máy, 25 m², ban công');
    expect(featureText(makeRoom({ floor: 1, type: '', area: 0 }), building)).toBe('Tầng 1');
    expect(featureText(makeRoom({ type: 'Phòng 20-25m2, gác 1,6m' }), building)).toBe('Tầng 1, 20 m², gác 1,6m');
    expect(featureText(makeRoom({ floor: 3 }), makeBuilding({ imageTerms: { ...TERMS, elevator: false } }))).toBe('Tầng 3, 20 m², cửa sổ');
  });

  it('đồ trong phòng gộp chỗ trùng', () => {
    expect(amenitiesText({ amenities: ['Máy lạnh, Giường', 'GIƯỜNG. Nệm'] })).toBe('máy lạnh, giường, nệm');
    expect(amenitiesText({ amenities: ['Nệm 1,6m, Tủ lạnh'] })).toBe('nệm 1,6m, tủ lạnh');
  });

  it('mô tả riêng chỉ hiện khi nói thêm được điều mới', () => {
    expect(noteText(makeRoom({ description: 'Tầng 5 — Cuối nhà, yên tĩnh' }))).toBe('Cuối nhà, yên tĩnh');
    expect(noteText(makeRoom({ description: 'Có cửa sổ' }))).toBe('');
  });

  it('phòng chưa khai giá không lọt vào «Dưới 4 triệu»', () => {
    const under4 = PRICE_RANGES.find(({ id }) => id === 'lt4')!;
    expect([0, 3.9, 4].map(under4.test)).toEqual([false, true, false]);
  });
});

describe('nhãn tình trạng và thứ tự', () => {
  const soon = (availableOn: string | null, kind: 'notice' | 'preparing' | 'confirm_notice' = 'notice') =>
    makeRoom({ status: kind === 'preparing' ? 'free' : 'soon', saleFact: { kind, label: '', availableOn } as never });

  it('phòng còn đang dọn không ghi «Trống sẵn»', () => {
    expect(saleGroup(makeRoom())).toBe('ready');
    expect(saleGroup(soon(null, 'preparing'))).toBe('soon');
    expect(statusText(soon(null, 'preparing'))).toBe('Đang chuẩn bị');
    expect(statusText(soon('2030-06-05', 'preparing'))).toBe('Đang chuẩn bị, dự kiến 05/06');
  });

  it('sắp trống ghi ngày; chưa chắc ngày thì bảo hỏi lại', () => {
    expect(statusText(soon('2030-06-05'))).toBe('Trống từ 05/06');
    expect(statusText(soon('2030-06-05', 'confirm_notice'))).toBe('Cần hỏi lại ngày trống');
    expect(statusText(makeRoom({ status: 'pass', passAvailDate: '10/06' }))).toBe('Khách pass từ 10/06');
  });

  it('ngày gần đứng trước, chưa rõ ngày đứng cuối, cùng ngày thì giá thấp trước', () => {
    const rooms = [soon(null), soon('2030-07-01'), { ...soon('2030-06-05'), price: 5 }, soon('2030-06-05')];
    expect([...rooms].sort(byDateThenPrice).map((room) => [room.saleFact?.availableOn, room.price]))
      .toEqual([['2030-06-05', 3.25], ['2030-06-05', 5], ['2030-07-01', 3.25], [null, 3.25]]);
  });
});

describe('phần của sale', () => {
  const note = 'Giảm còn 3Tr cho HĐ tới 30/6 + Thưởng Sale 200K';

  it('gộp hoa hồng và thưởng vào một dòng, bảng ghi từng mức', () => {
    const pay = salePay(makeRoom({ saleNote: note }), makeBuilding({ imageTerms: TERMS }));
    expect(pay.line).toBe('Hoa hồng 30–40%, thưởng 200K');
    expect(pay.rows).toEqual([
      { name: 'Hợp đồng 3 đến 5 tháng', value: '30%' }, { name: 'Hợp đồng 6 đến 12 tháng', value: '40%' }, { name: 'Thưởng thêm', value: '200.000đ' },
    ]);
  });

  it('phòng khách nhờ sang lại theo mức khách khai, không theo bảng của toà', () => {
    const pay = salePay(makeRoom({ status: 'pass', passSalePolicy: 'Chia 20%' }), makeBuilding({ imageTerms: TERMS }));
    expect(pay).toEqual({ line: 'Chia 20%', rows: [{ name: 'Khách đang ở chia', value: 'Chia 20%' }] });
  });

  it('dòng xanh chỉ có ưu đãi của khách', () => {
    expect(dealText(makeRoom({ saleNote: note }))).toBe('Còn 3 triệu cho hợp đồng tới 30/6');
  });
});

describe('phòng khách pass', () => {
  const pass = { status: 'pass', passContactName: 'Khách Mẫu', passContactPhone: '0900 000 002' } as const;
  it('gọi khách, trừ khi khách nhờ quản lý đứng ra', () => {
    expect(passContact(makeRoom(pass), makeBuilding())).toMatchObject({ byTenant: true, phone: '0900 000 002' });
    expect(passContact(makeRoom({ ...pass, passContactManager: true }), makeBuilding())).toMatchObject({ byTenant: false, phone: '0900000001' });
    expect(passContact(makeRoom(), makeBuilding())).toBeNull();
  });
});

describe('chi phí và quy định', () => {
  it('toà có đủ giá riêng thì bỏ dòng giá điện nước chung', () => {
    const salePolicy = 'Điện 4k/kwh, nước 100k/người\nFREE XE, KHÔNG NUÔI CHÓ';
    const priced = makeBuilding({ elecRate: 3900, imageTerms: TERMS, salePolicy });
    expect(monthlyCosts(priced)).toEqual([
      { name: 'Điện', price: '3.900đ', unit: 'mỗi kWh' }, { name: 'Nước', price: '90.000đ', unit: 'mỗi người' }, { name: 'Dịch vụ', price: '110.000đ', unit: 'mỗi phòng' },
    ]);
    expect(houseRules(priced)).toEqual(['Miễn phí xe, không nuôi chó']);
    expect(houseRules(makeBuilding({ salePolicy }))).toHaveLength(2);
  });

  it('chỉ bỏ giá điện, nước, dịch vụ; các khoản thu khác và quy định đi cùng dòng giữ nguyên', () => {
    const rules = (salePolicy: string) => houseRules(makeBuilding({ elecRate: 3900, imageTerms: TERMS, salePolicy }));
    expect(rules([
      'Điện: 4.100đ/số với nhà thang máy. ',
      '12/3 Đường Mẫu, 45 Đường Thử, 67LD điện 4200/kw',
      '      4000k/kw với nhà thang bộ.',
      'Nước: 95k/người, Phí dịch vụ: 120k/phòng, Xe thứ 2: 50k/tháng',
      'Thú cưng phụ thu 60k/tháng, thêm người phụ thu 70k/người',
      ' Xe Free , Wifi Free, Có máy giặt chung',
      'Tối đa 3 người, 2 xe, KHÔNG NHẬN XE ĐIỆN',
    ].join('\n'))).toEqual([
      'Xe thứ 2: 50k/tháng',
      'Thú cưng phụ thu 60k/tháng, thêm người phụ thu 70k/người',
      'Xe miễn phí, wifi miễn phí, có máy giặt chung',
      'Tối đa 3 người, 2 xe, không nhận xe điện',
    ]);
    expect(rules('Nước 95k/người, wifi miễn phí\nXe điện 80k/tháng\nĐiện 4k/số. Cọc 1,5 tháng')).toEqual(['Wifi miễn phí', 'Xe điện 80k/tháng', 'Cọc 1,5 tháng']);
    expect(rules('Điện 4200 đồng/kwh\nNước 95k/người, 24/24 Giờ giấc tự do, nhà có camera\nMáy nước nóng 50k/tháng\nNhà thang bộ, điện 4k/số'))
      .toEqual(['24/24 Giờ giấc tự do, nhà có camera', 'Máy nước nóng 50k/tháng']);
    expect(rules('2 Xe free, điện 4k/số\nSạc xe điện 4k/số\n12 Đường Mẫu, 45/3 TTT, 45 Đường Thử điện 4k/số')).toEqual(['2 Xe miễn phí', 'Sạc xe điện 4k/số']);
  });
});

describe('tin chép gửi khách', () => {
  const messageOf = (patch: Parameters<typeof makeRoom>[0]) => customerText(makeRoom(patch), makeBuilding());

  const room = makeRoom({ saleNote: 'Giảm còn 3Tr cho HĐ tới 30/6 + Thưởng Sale 200K', description: 'Yên tĩnh. Hoa hồng 40%' });
  const building = makeBuilding({ elecRate: 3900, imageTerms: TERMS, district: 'Quận Gò Vấp' });

  it('đủ giá, ưu đãi, đồ, chi phí; địa chỉ chỉ tới đầu hẻm', () => {
    expect(customerText(room, building).split('\n')).toEqual([
      'Phòng 101 · Toà A, Gò Vấp',
      'Giá 3,25 triệu/tháng',
      'Hợp đồng tới 30/6 còn 3 triệu/tháng',
      'Trống sẵn, vào ở ngay',
      'Tầng 1, 20 m², cửa sổ',
      'Có: máy lạnh, giường',
      'Điện 3.900đ/kWh, nước 90.000đ/người, dịch vụ 110.000đ/phòng',
      'Địa chỉ: 12 Đường Mẫu, P. Mẫu',
    ]);
  });

  it('có ưu đãi chắc chắn của khách và mô tả riêng của phòng', () => {
    const text = messageOf({ saleNote: 'Giảm 500k tháng đầu', description: 'Cuối nhà, yên tĩnh' });
    expect(text).toContain('Ưu đãi: Giảm 500k tháng đầu');
    expect(text).toContain('Cuối nhà, yên tĩnh');
  });

  it('ưu đãi có điều kiện: tin không hứa thiếu, và báo để sale tự ghi thêm', () => {
    const room = makeRoom({ saleNote: 'Giảm còn 3Tr cho HĐ tới 30/6, cọc 2 tháng + Thưởng Sale 200K' });
    expect(dealText(room)).toBe('Còn 3 triệu cho hợp đồng tới 30/6, cọc 2 tháng');
    expect(messageOf(room)).not.toMatch(/30\/6|cọc/);
    expect(offerLeftOut(room)).toBe(true);
    for (const saleNote of ['Giảm còn 3Tr cho HĐ tới 30/6 + Thưởng Sale 200K', 'Giảm 500k tháng đầu', 'Thưởng Sale 200K', '']) {
      expect(offerLeftOut(makeRoom({ saleNote })), saleNote).toBe(false);
    }
  });

  it('thưởng của sale gõ kiểu nào, ở ô nào cũng không vào tin; sale vẫn đọc được trên trang', () => {
    const room = makeRoom({ saleNote: 'Thưởng sale 200K HĐ 6 tháng, 500K HĐ 12 tháng', description: 'Yên tĩnh, bonus sale 200k' });
    expect(messageOf(room)).not.toMatch(/\d+k|ưu đãi|yên tĩnh/i);
    expect(noteText(room)).toBe('Yên tĩnh, bonus sale 200k');
    expect(salePay(room, makeBuilding()).rows).toEqual([{ name: 'Thưởng thêm', value: 'Thưởng sale 200K HĐ 6 tháng, 500K HĐ 12 tháng' }]);
  });

  it('không bao giờ có hoa hồng, thưởng, số của khách đang ở hay mức khách chia', () => {
    const pass = { ...room, status: 'pass', passContactName: 'Khách Mẫu', passContactPhone: '0900000002', passSalePolicy: 'Chia 20%', passAvailDate: '10/06' } as const;
    for (const text of [customerText(room, building), customerText(pass, building)]) {
      expect(text).not.toMatch(/hoa hồng|thưởng|%|0900000002|Khách Mẫu|Chia/i);
    }
    expect(customerText(pass, building)).toContain('Trống từ 10/06');
  });
});
