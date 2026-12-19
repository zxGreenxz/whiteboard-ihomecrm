import { describe, it, expect } from 'vitest';
import fc from 'fast-check';

import {
  HOME_SEARCH_INVOICE_ROOM_CAP,
  buildRoomSearchIndex,
  compactSearchText,
  customerSearchText,
  matchRooms,
  matchesCustomerNameEnd,
  planInvoiceSearch,
  shouldSearchCustomers,
  type SearchableRoom,
} from '../homeSearch';

const room = (id: string, name: string, building: string, buildingCode: string | null = null): SearchableRoom => ({
  id,
  name,
  building: { name: building, code: buildingCode },
});

// Hình dạng tên lấy theo dữ liệu thật (đo 05/12): phần lớn 3 chữ số, có «A-01», «LONDON 3»,
// «P101», «MB»; toà nhận diện bằng `name`, `code` là bí danh ngắn hoặc nhiều bí danh cách dấu phẩy.
const ROOMS: SearchableRoom[] = [
  room('tl-101', '101', '44TL', '44'),
  room('tl-102', '102', '44TL', '44'),
  room('pvc-101', '101', '111PVC', '111'),
  room('pvc-201', '201', '111PVC', '111'),
  room('pvb-a01', 'A-01', '403PVB'),
  room('nvk-london3', 'LONDON 3', '481NVK', '481'),
  room('nvk-berlin', 'BERLIN', '481NVK', '481'),
  room('ttt-p101', 'P101', '45TTT', '45'),
  room('kho-mb', 'MB', 'Kho Văn Phòng', 'Chung, VP'),
];
const INDEX = buildRoomSearchIndex(ROOMS);

const ids = (query: string, limit = 50) => matchRooms(INDEX, query, limit).matches.map((m) => m.room.id);

describe('compactSearchText', () => {
  it('bỏ dấu, hạ chữ thường, bỏ ký tự ngăn', () => {
    expect(compactSearchText('A-01')).toBe('a01');
    expect(compactSearchText('LONDON 3')).toBe('london3');
    expect(compactSearchText('Kho Văn Phòng')).toBe('khovanphong');
    expect(compactSearchText(null)).toBe('');
  });
});

describe('matchRooms — theo tên phòng', () => {
  it('đúng tên đứng trước, «chứa» đứng sau; đếm đủ tổng', () => {
    const result = matchRooms(INDEX, '101', 50);
    expect(result.matches.map((m) => [m.room.id, m.tier])).toEqual([
      ['tl-101', 0],
      ['pvc-101', 0],
      ['ttt-p101', 2],
    ]);
    expect(result.total).toBe(3);
    // Hoá đơn chỉ tìm theo nhóm khớp chặt nhất: phòng tên đúng «101», không kèm «P101».
    expect(result.bestTierRoomIds).toEqual(['tl-101', 'pvc-101']);
  });

  it('gõ dở tên phòng thì khớp theo đầu tên', () => {
    expect(matchRooms(INDEX, '10', 50).matches.map((m) => [m.room.id, m.tier])).toEqual([
      ['tl-101', 1],
      ['tl-102', 1],
      ['pvc-101', 1],
      ['ttt-p101', 2],
    ]);
    expect(ids('london')).toEqual(['nvk-london3']);
  });

  it('tên phòng có gạch hoặc khoảng trắng: gõ liền, gõ rời, gõ đúng đều ra', () => {
    for (const query of ['a-01', 'A01', 'a 01', 'a01']) expect(ids(query)).toEqual(['pvb-a01']);
    for (const query of ['london 3', 'LONDON3', 'london-3']) expect(ids(query)).toEqual(['nvk-london3']);
  });

  it('từ toàn chữ không khớp ở giữa tên phòng («lin» không ra «BERLIN»)', () => {
    expect(ids('lin')).toEqual([]);
    expect(ids('ber')).toEqual(['nvk-berlin']);
  });

  it('giới hạn số dòng trả về nhưng vẫn báo đủ tổng', () => {
    const result = matchRooms(INDEX, '10', 2);
    expect(result.matches).toHaveLength(2);
    expect(result.total).toBe(4);
    expect(result.bestTierRoomIds).toEqual(['tl-101', 'tl-102', 'pvc-101']);
  });

  it('chuỗi rỗng hoặc toàn ký tự ngăn thì không khớp gì', () => {
    for (const query of ['', '   ', '-', ' . , ']) {
      expect(matchRooms(INDEX, query)).toEqual({ matches: [], total: 0, bestTierRoomIds: [] });
    }
  });

  it('phòng không có tên không bao giờ lọt vào kết quả', () => {
    const index = buildRoomSearchIndex([room('x', '', '44TL', '44'), room('y', '   ', '44TL', '44')]);
    expect(matchRooms(index, '44TL').total).toBe(0);
  });
});

describe('matchRooms — kèm toà', () => {
  it('toà + phòng theo thứ tự bất kỳ, cách bằng khoảng trắng hoặc gạch', () => {
    for (const query of ['44TL 101', '101 44TL', '101-44TL', '44tl-101', '44 101', '44TL/101']) {
      expect(ids(query), query).toEqual(['tl-101']);
    }
    expect(ids('111pvc 201')).toEqual(['pvc-201']);
  });

  it('toà đúng mà phòng không có trong toà đó thì không ra phòng của toà khác', () => {
    expect(ids('44TL 201')).toEqual([]);
  });

  it('chỉ gõ tên hoặc bí danh toà ⇒ mọi phòng của toà, ở mức «chỉ khớp toà»', () => {
    expect(matchRooms(INDEX, '44TL', 50).matches.map((m) => [m.room.id, m.tier])).toEqual([
      ['tl-101', 3],
      ['tl-102', 3],
    ]);
    expect(ids('481')).toEqual(['nvk-london3', 'nvk-berlin']);
    // «Chung, VP» là hai bí danh của một toà.
    expect(ids('vp')).toEqual(['kho-mb']);
    expect(ids('chung')).toEqual(['kho-mb']);
  });

  it('một ký tự không đủ để khớp theo đầu tên toà', () => {
    // «4» là đầu của «44TL», «403PVB», «481NVK», «45TTT» — không lôi cả bốn toà ra.
    expect(ids('4')).toEqual([]);
  });

  it('tên toà nhiều từ: khớp khi gõ từ đầu tên, không khớp theo từ ở giữa', () => {
    for (const query of ['kho', 'kho van', 'Kho Văn Phòng', 'khovanphong']) {
      expect(ids(query), query).toEqual(['kho-mb']);
    }
    // «văn», «phong» là tên người phổ biến: không được lôi toà «Kho Văn Phòng» ra.
    expect(ids('van')).toEqual([]);
    expect(ids('van phong')).toEqual([]);
  });

  it('toà đặt tên nhiều từ («DEMO Toà B»): gõ kèm số phòng thì lọc được, gõ cả tên thì ra cả toà', () => {
    const index = buildRoomSearchIndex([
      room('a01', 'A-01', 'DEMO Toà A'),
      room('a02', 'A-02', 'DEMO Toà A'),
      room('b01', 'B-01', 'DEMO Toà B'),
      room('b02', 'B-02', 'DEMO Toà B'),
    ]);
    const hit = (query: string) => matchRooms(index, query, 50).matches.map((m) => m.room.id);
    for (const query of ['demo toa b b-01', 'toà b b01', 'demo b-01', 'B-01 demo', 'b-01']) {
      expect(hit(query), query).toEqual(['b01']);
    }
    expect(hit('demo toa b')).toEqual(['b01', 'b02']);
    expect(hit('demo')).toEqual(['a01', 'a02', 'b01', 'b02']);
    // Một từ lẻ ở giữa tên toà không đủ để lôi cả toà ra.
    expect(hit('toa')).toEqual([]);
  });

  it('gõ đúng trọn tên một toà: chỉ ra phòng của toà đó, phòng toà khác trùng chữ đầu không chen vào', () => {
    const index = buildRoomSearchIndex([
      room('a-b03', 'B-03', 'DEMO Toà A'),
      room('a-101', '101', 'DEMO Toà A'),
      room('b-201', '201', 'DEMO Toà B'),
      room('b-202', '202', 'DEMO Toà B'),
    ]);
    const result = matchRooms(index, 'DEMO Toà B', 50);
    expect(result.matches.map((m) => m.room.id)).toEqual(['b-201', 'b-202']);
    expect(result.bestTierRoomIds).toEqual(['b-201', 'b-202']);
    // Chưa gõ trọn tên thì «b» vẫn được đọc là đầu tên phòng.
    expect(matchRooms(index, 'demo b', 50).matches.map((m) => m.room.id)).toEqual(['a-b03']);
  });

  it('toà tên ngắn hoặc toàn số không kích hoạt chốt «đúng trọn tên toà»: phòng toà khác vẫn hiện', () => {
    const index = buildRoomSearchIndex([
      room('so-201', '201', '102'),
      room('tl-102a', '102A', '44TL'),
      room('chu-301', '301', 'B'),
      room('tl-b01', 'B-01', '44TL'),
    ]);
    const hit = (query: string) => matchRooms(index, query, 50).matches.map((m) => [m.room.id, m.tier]);
    // «102» trước hết là đầu tên phòng «102A»; toà tên «102» vẫn ra, xếp sau.
    expect(hit('102')).toEqual([['tl-102a', 1], ['so-201', 3]]);
    expect(hit('b')).toEqual([['tl-b01', 1], ['chu-301', 3]]);
  });

  it('mã toà kiểu «P3» không bị đọc thành số phòng «3»', () => {
    // «P3» là BÍ DANH (code) của toà, không phải tên: chốt «đúng trọn tên toà» không tham gia, nên
    // phòng «103» chỉ vắng mặt khi chữ «p» thật sự không bị bóc khỏi «p3».
    const index = buildRoomSearchIndex([room('x', '103', '44TL', '44'), room('y', '101', 'Toà Ba', 'P3')]);
    expect(matchRooms(index, 'p3', 50).matches.map((m) => m.room.id)).toEqual(['y']);
  });

  it('từ đệm quen miệng không làm hỏng kết quả: «phòng 101», «p 101», «P101», «P.101»', () => {
    for (const query of ['phòng 101', 'Phong 101', 'p 101', 'phòng 101 toà 44TL']) {
      expect(ids(query).slice(0, query.includes('44TL') ? 1 : 2), query).toEqual(
        query.includes('44TL') ? ['tl-101'] : ['tl-101', 'pvc-101'],
      );
    }
    // «P101»: phòng tên đúng «P101» và phòng «101» đều là ứng viên.
    for (const query of ['P101', 'p.101']) {
      expect(matchRooms(INDEX, query, 50).bestTierRoomIds.sort(), query).toEqual(['pvc-101', 'tl-101', 'ttt-p101']);
    }
    // Chỉ gõ từ đệm thì vẫn tìm theo chính từ đó (phòng tên bắt đầu bằng P).
    expect(ids('p')).toEqual(['ttt-p101']);
  });

  it('một phòng vừa khớp tên vừa khớp toà: xếp theo mức của tên phòng', () => {
    const index = buildRoomSearchIndex([room('a', '44', '44TL', '44'), room('b', '101', '44TL', '44')]);
    expect(matchRooms(index, '44', 50).matches.map((m) => [m.room.id, m.tier])).toEqual([
      ['a', 0],
      ['b', 3],
    ]);
  });
});

describe('matchRooms — tính chất', () => {
  const nameArb = fc.stringMatching(/^[A-Z0-9]{1,6}$/);
  const roomsArb = fc.uniqueArray(
    fc.record({ name: nameArb, building: nameArb }),
    { minLength: 1, maxLength: 30, selector: (r) => `${r.building}|${r.name}` },
  );

  it('gõ đúng tên phòng thì phòng đó luôn nằm trong nhóm khớp chặt nhất', () => {
    fc.assert(
      fc.property(roomsArb, fc.nat(), (raw, pick) => {
        const rooms = raw.map((r, i) => room(String(i), r.name, r.building));
        const target = rooms[pick % rooms.length];
        const result = matchRooms(buildRoomSearchIndex(rooms), target.name ?? '', rooms.length);
        expect(result.bestTierRoomIds).toContain(target.id);
        expect(result.matches[0]?.tier).toBe(0);
      }),
    );
  });

  it('thêm tên toà chỉ thu hẹp, không bao giờ nới rộng; phòng đích vẫn còn', () => {
    fc.assert(
      fc.property(roomsArb, fc.nat(), (raw, pick) => {
        const rooms = raw.map((r, i) => room(String(i), r.name, r.building));
        const target = rooms[pick % rooms.length];
        const index = buildRoomSearchIndex(rooms);
        const narrowed = matchRooms(index, `${target.building?.name} ${target.name}`, rooms.length);
        expect(narrowed.matches.map((m) => m.room.id)).toContain(target.id);
        expect(narrowed.total).toBeLessThanOrEqual(rooms.length);
        // Mọi phòng còn lại phải khớp ít nhất một trong hai từ theo tên phòng hoặc tên toà.
        expect(narrowed.matches.length).toBe(narrowed.total);
      }),
    );
  });

  it('kết quả xếp tăng dần theo mức khớp, tổng không nhỏ hơn số dòng trả về', () => {
    fc.assert(
      fc.property(roomsArb, fc.string({ maxLength: 12 }), fc.integer({ min: 0, max: 10 }), (raw, query, limit) => {
        const rooms = raw.map((r, i) => room(String(i), r.name, r.building));
        const result = matchRooms(buildRoomSearchIndex(rooms), query, limit);
        const tiers = result.matches.map((m) => m.tier);
        expect([...tiers].sort((a, b) => a - b)).toEqual(tiers);
        expect(result.matches.length).toBeLessThanOrEqual(limit);
        expect(result.total).toBeGreaterThanOrEqual(result.matches.length);
        expect(result.bestTierRoomIds.length).toBeLessThanOrEqual(result.total);
        expect(result.total === 0).toBe(result.bestTierRoomIds.length === 0);
      }),
    );
  });
});

describe('matchesCustomerNameEnd', () => {
  it('tên gọi khớp ở cuối theo cả từ hoặc cụm từ, có dấu và không dấu', () => {
    for (const query of ['hùng', 'HUNG', 'Minh  Hung', ' NGUYỄN MINH HÙNG ']) {
      expect(matchesCustomerNameEnd('Nguyễn Minh Hùng'.normalize('NFD'), query)).toBe(true);
    }
    expect(matchesCustomerNameEnd('Lê Minh-Đức', 'duc')).toBe(true);
    expect(matchesCustomerNameEnd('Lê Như Ý', 'y')).toBe(true);
  });

  it('họ, tên đệm, khớp một phần và số phòng không phải tên gọi khớp trọn', () => {
    for (const name of ['An Minh', 'Trần An Kỳ', 'Lê Anh', 'Nguyễn Lan', 'Phan']) {
      expect(matchesCustomerNameEnd(name, 'An')).toBe(false);
    }
    expect(matchesCustomerNameEnd('Căn 101', '101')).toBe(false);
    expect(matchesCustomerNameEnd('Lê An', ' ')).toBe(false);
  });
});

describe('shouldSearchCustomers / customerSearchText', () => {
  it('1–3 chữ số là số phòng, chưa hỏi danh sách khách', () => {
    for (const query of ['', ' ', '-', '.', '1', '10', '101']) expect(shouldSearchCustomers(query), query).toBe(false);
    for (const query of ['a', 'Ý', 'Y', 'an', 'lan', '0903', 'a1', '1012']) expect(shouldSearchCustomers(query), query).toBe(true);
  });

  it('số điện thoại gõ có dấu ngăn được gom thành liền số', () => {
    expect(customerSearchText('0901 234 567')).toBe('0901234567');
    expect(customerSearchText('0901.234.567')).toBe('0901234567');
    expect(customerSearchText('+84 901 234 567')).toBe('84901234567');
  });

  it('chuẩn hoá Unicode và khoảng trắng nhưng giữ dấu để xếp theo đúng tên', () => {
    expect(customerSearchText('  Minh    Hùng '.normalize('NFD'))).toBe('Minh Hùng');
    expect(customerSearchText('  Nguyễn Văn A ')).toBe('Nguyễn Văn A');
    expect(customerSearchText('lan 0903')).toBe('lan 0903');
    expect(customerSearchText('1 2')).toBe('1 2');
  });
});

describe('planInvoiceSearch', () => {
  it('có phòng khớp ⇒ tìm theo đúng các phòng đó, không tìm theo chữ', () => {
    expect(planInvoiceSearch('44TL 101', ['tl-101'])).toEqual({ room_ids: ['tl-101'] });
  });

  it('quá nhiều phòng cùng khớp ⇒ chưa tìm (không cắt bớt danh sách phòng)', () => {
    const many = Array.from({ length: HOME_SEARCH_INVOICE_ROOM_CAP + 1 }, (_, i) => `r${i}`);
    expect(planInvoiceSearch('1', many)).toBeNull();
    expect(planInvoiceSearch('1', many.slice(0, HOME_SEARCH_INVOICE_ROOM_CAP))?.room_ids).toHaveLength(
      HOME_SEARCH_INVOICE_ROOM_CAP,
    );
  });

  it('không có phòng khớp và chuỗi là số tiền ⇒ tìm theo số tiền', () => {
    expect(planInvoiceSearch('3500000', [])).toEqual({ amount_target: 3_500_000 });
    expect(planInvoiceSearch('3.500.000', [])).toEqual({ amount_target: 3_500_000 });
    expect(planInvoiceSearch('3,500,000 đ', [])).toEqual({ amount_target: 3_500_000 });
    expect(planInvoiceSearch('3500000vnd', [])).toEqual({ amount_target: 3_500_000 });
  });

  it('số tiền gõ trần phải từ 5 chữ số; có ghi đơn vị thì 4 chữ số cũng là tiền', () => {
    expect(planInvoiceSearch('50000', [])).toEqual({ amount_target: 50_000 });
    expect(planInvoiceSearch('5000đ', [])).toEqual({ amount_target: 5_000 });
    expect(planInvoiceSearch('5000 VND', [])).toEqual({ amount_target: 5_000 });
  });

  it('đoạn số của số hoá đơn («2611», «00042») ⇒ tìm theo chữ, không theo số tiền', () => {
    expect(planInvoiceSearch('2611', [])).toEqual({ search: '2611' });
    expect(planInvoiceSearch('00042', [])).toEqual({ search: '00042' });
    expect(planInvoiceSearch('00012345', [])).toEqual({ search: '00012345' });
  });

  it('số điện thoại ⇒ không tìm hoá đơn (máy chủ chỉ so số hoá đơn và tên khách)', () => {
    for (const query of ['0903123456', '0903 123 456', '0903.123.456', '+84 903 123 456', '012345678']) {
      expect(planInvoiceSearch(query, []), query).toBeNull();
    }
    // Có phòng khớp thì vẫn theo phòng — chuỗi số dài có thể là tên phòng.
    expect(planInvoiceSearch('0903123456', ['r1'])).toEqual({ room_ids: ['r1'] });
  });

  it('1–3 chữ số là số phòng gõ dở: không có phòng khớp thì cũng không đem tìm hoá đơn', () => {
    for (const query of ['9', '99', '999', '99đ']) expect(planInvoiceSearch(query, []), query).toBeNull();
  });

  it('còn lại ⇒ tìm theo chữ (số hoá đơn hoặc tên khách), từ 2 ký tự', () => {
    expect(planInvoiceSearch(' INV-2611-00042 ', [])).toEqual({ search: 'INV-2611-00042' });
    expect(planInvoiceSearch('Nguyễn Văn A', [])).toEqual({ search: 'Nguyễn Văn A' });
    expect(planInvoiceSearch('a', [])).toBeNull();
    expect(planInvoiceSearch('   ', ['tl-101'])).toBeNull();
  });
});
