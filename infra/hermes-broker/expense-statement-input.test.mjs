import { strict as assert } from 'node:assert';
import test from 'node:test';
import { STATEMENT_TOTALS_DETAIL, expenseStatementTotalsMatch, expenseStatementTotalsProblem, isDienLanhText, normalizeExpenseStatementInput, quickText }
  from './expense-statement-input.mjs';

const row = (sourceRow, buildingName, content, amount = 150000) => ({ sourceRow, buildingName, content, amount });
const ledger = {
  items: [row(6, '103-102lvt', 'Vệ sinh 2 máy giặt'), row(17, '405pvb', 'bảo trì máy lạnh')],
  totals: { count: 2, expense: 300000, offset: -50000, paid: 250000 },
};

test('iHome default follows the authorized org convention, with no room inferred from a building-only code', () => {
  const first = normalizeExpenseStatementInput(ledger, { categoryDefault: 'Điện lạnh' });
  assert.deepEqual(first.items.map(({ buildingName, roomName, category }) => [buildingName, roomName, category]),
    [['102LVT', '103', 'Điện lạnh'], ['405PVB', undefined, 'Điện lạnh']]);
  assert.equal(ledger.items[0].buildingName, '103-102lvt');
  assert.deepEqual(normalizeExpenseStatementInput(first, { categoryDefault: 'Điện lạnh' }), first);
  assert.equal(normalizeExpenseStatementInput(ledger).items[0].category, undefined);
});

test('honors explicit category, maps the service alias, and does not categorize purchases as repairs', () => {
  const items = [
    { ...row(1, '23ABC', 'sua may lanh'), category: 'điện máy' },
    { ...row(2, '23ABC', 'Vệ sinh máy giặt'), category: 'Vệ sinh máy giặt' },
    row(3, '23ABC', 'mua máy lạnh và bảo trì'),
    { ...row(4, '103-102LVT', 'Sửa máy lạnh'), roomName: '309' },
  ];
  const actual = normalizeExpenseStatementInput({ items }, { categoryDefault: 'Điện lạnh' }).items;
  assert.deepEqual(actual.map(x => x.category), ['Điện lạnh', 'Vệ sinh máy giặt', undefined, 'Điện lạnh']);
  assert.equal(actual[3].buildingName, '103-102LVT');
  assert.equal(actual[3].roomName, '309');
});

// Owner rule of 04/12/2026: any expense about an air conditioner, washing machine or refrigerator is Điện lạnh, including
// installation, gas refill and spare parts; buying, selling or liquidating the appliance itself is not.
const DIEN_LANH_SERVICE = ['vệ sinh 2 máy giặt', 'vệ sinh máy giặt', 'vệ sinh 3 máy giặt', 'vệ sinh máy lạnh', 'tháo - lắp máy lạnh',
  'tháo - lắp máy lạnh - bảo hành - sạc gas', 'làm lại block - thay nhớt - sạc gas - tháo lắp dời tủ', 'sửa board máy lạnh',
  'xử lý máy lạnh kêu cót két mỡ bò', 'sửa tủ lạnh', 'vệ sinh tủ lạnh', 'thay ron tủ lạnh', 'thay tụ máy giặt', 'sạc gas', 'mua ron tủ lạnh',
  've sinh may lanh', 'sua tu lanh', 'thay tu may giat', 'bơm gas máy lạnh', 'vệ sinh điều hòa', 'tủ đông bị hỏng',
  // Parts named in a purchase, the appliance's water pipes, appliance typed bare inside an accented sentence, accented "ga".
  'mua tụ máy giặt', 'mua gas máy lạnh', 'mua board máy lạnh', 'sửa đường nước máy giặt', 'máy lạnh chảy nước', 'vệ sinh may lanh',
  'vs may lanh phòng 301', 'vệ sinh may giat P.301', 'sạc ga', 'nạp ga', 'sac ga', 've sinh may lanh ban cong',
  // The part is the direct object of "mua" and precedes the appliance; "bán tự động" is a washer type, not a sale.
  'mua 2 cái tụ máy lạnh', 'mua vật tư sửa máy lạnh', 'mua ống đồng lắp máy lạnh', 'vệ sinh máy giặt bán tự động', 've sinh may giat ban tu dong',
  'mua ron tủ lạnh, phòng 301', 'mua ống đồng 5 mét lắp máy lạnh', 'mua tụ cho 2 máy lạnh', 'mua ron, tụ máy giặt', 'mua ống đồng, dây điện lắp máy lạnh',
  'mua tụ máy lạnh - phòng 301', 'mua tụ máy lạnh 103-102lvt'];
const DIEN_LANH_OTHER = ['mua máy lạnh', 'mua tủ lạnh', 'mua 2 máy giặt', 'mua tủ lạnh mới', 'thanh lý máy lạnh cũ', 'bán máy giặt',
  'mua máy lạnh và bảo trì', 'mua máy điều hoà', 'bình gas', 'bếp gas', 'đổi gas', 'Nước Máy Giặt (tự động lập)', 'tiền điện máy lạnh phòng 301',
  'tủ quần áo', 'vệ sinh toà nhà', 'cua tu dong', 'nắp ga bị vỡ',
  // Any purchase without a named part (remote / battery / controller are not parts), appliance bills, kitchen gas, "nap ga" typed bare.
  'mua hai máy lạnh', 'mua quạt và máy lạnh', 'mua cho phòng 301 một máy lạnh', 'mua remote máy lạnh', 'Mua pin remote máy lạnh',
  'mua điều khiển máy lạnh', 'ban may giat cu', 'phí nước máy giặt', 'đóng nước máy giặt', 'Điện Máy Lạnh (tự động lập)', 'điện máy lạnh tháng 11',
  'nạp gas bình gas bếp', 'nạp gas bếp', 'nap ga', 'cửa tự động',
  // Buying the appliance together with parts, selling a part, gas for a vehicle / lighter / canister.
  'mua máy lạnh + ống đồng', 'mua máy lạnh, nạp gas', 'mua máy giặt và ga giường', 'mua may giat, tu dien', 'bán ron tủ lạnh',
  'bơm ga xe máy', 'nạp ga bật lửa', 'nạp ga bình',
  // The appliance right after a connector or a separator (counts may stand between): the appliance is a second thing bought.
  'mua ống đồng và máy lạnh', 'mua vật tư và 2 máy lạnh', 'mua vật tư, máy lạnh mới phòng 305', 'mua ống đồng + máy lạnh',
  'mua vật tư kèm theo máy lạnh', 'mua vat tu va bon may lanh', 'mua ống đồng - máy lạnh mới'];

test('one appliance definition covers service, parts and gas, and excludes buying the appliance and its utility bill', () => {
  const items = [...DIEN_LANH_SERVICE, ...DIEN_LANH_OTHER].map((content, i) => row(i + 1, '23ABC', content));
  const actual = normalizeExpenseStatementInput({ items }, { categoryDefault: 'Điện lạnh' }).items.map(x => x.category);
  assert.deepEqual(actual, [...DIEN_LANH_SERVICE.map(() => 'Điện lạnh'), ...DIEN_LANH_OTHER.map(() => undefined)]);
  assert.deepEqual(DIEN_LANH_SERVICE.filter(text => !isDienLanhText(text)), []);
  assert.deepEqual(DIEN_LANH_OTHER.filter(text => isDienLanhText(text)), []);
  // The generic label "điện máy" follows the same definition; a specific label always wins.
  const labelled = normalizeExpenseStatementInput({ items: [{ ...row(1, '23ABC', 'thay ron tủ lạnh'), category: 'Điện Máy' },
    { ...row(2, '23ABC', 'mua 2 máy giặt'), category: 'điện máy' }, { ...row(3, '23ABC', 'sạc gas'), category: 'Sửa chữa' }] },
  { categoryDefault: 'Điện lạnh' }).items.map(x => x.category);
  assert.deepEqual(labelled, ['Điện lạnh', 'điện máy', 'Sửa chữa']);
  // Same normalization as public.ie_quick_text_v1.
  assert.equal(quickText('Đóng TIỀN Điện, T10!'), ' đóng tiền điện t10 ');
  assert.equal(quickText('Đóng TIỀN Điện, T10!', true), ' dong tien dien t10 ');
  assert.equal(quickText('  950/65\tNguyễn--Kiệm  '), ' 950/65 nguyễn kiệm ');
});

// Đợt 3a (09/12/2026): khớp = số ĐỌC trên ảnh bằng đúng tổng các dòng (điều kiện tự ghi số 2 của SQL 20261209083407). Bảng có khoản bù trừ
// mà không gửi dòng thu hồi nào ⇒ tổng thu hồi theo các dòng là 0 ⇒ CHƯA khớp (bản xem trước), không còn "khoản thu hồi lập trên web" ngầm.
test('checks each positive row, order, count and exact signed reconciliation without merging equal amounts', () => {
  const plain = { ...ledger, totals: { count: 2, expense: 300000, offset: 0, paid: 300000 } };
  assert.equal(expenseStatementTotalsMatch(plain), true);
  assert.equal(expenseStatementTotalsMatch(ledger), false, 'offset −50.000 mà không có dòng thu hồi');
  assert.equal(expenseStatementTotalsProblem(ledger), null, 'không phải lỗi cấu trúc: đi tiếp xuống SQL, ra bản xem trước');
  for (const edit of [{ count: 3 }, { offset: 50000 }, { expense: 200000 }, { paid: 300001 }, { expense: null }, { paid: null }, { offset: null }]) {
    assert.equal(expenseStatementTotalsMatch({ ...plain, totals: { ...plain.totals, ...edit } }), false, JSON.stringify(edit));
  }
  assert.equal(expenseStatementTotalsProblem({ ...plain, totals: { ...plain.totals, offset: 50000 } }), STATEMENT_TOTALS_DETAIL, 'offset dương là lỗi cấu trúc');
  for (const edit of [{ sourceRow: 6 }, { sourceRow: 3 }, { amount: 0 }, { amount: '150000' }]) {
    assert.equal(expenseStatementTotalsMatch({ ...plain, items: [plain.items[0], { ...plain.items[1], ...edit }] }), false);
  }
  assert.equal(expenseStatementTotalsMatch({ items: [], totals: { count: 0, expense: 0, paid: 0, offset: 0 } }), false);
});

// Đợt 4 (05/12/2026): dòng thu hồi (incomes) chỉ tách mã phòng / toà, KHÔNG bao giờ nhận hạng mục dịch vụ mặc định (hạng mục THU do CRM
// chọn hoặc hỏi), kể cả nội dung nói về dịch vụ máy lạnh; tổng incomes = −offset.
test('Đợt 4: dòng thu hồi tách mã phòng / toà, không nhận hạng mục mặc định, tổng = −offset', () => {
  const incomes = [row(20, '103-102lvt', 'thu lại tiền vệ sinh máy lạnh', 30000), row(21, '405pvb', 'thợ mua lại tủ lạnh cũ', 20000)];
  assert.ok(isDienLanhText(incomes[0].content), 'nội dung này là dịch vụ Điện lạnh nếu là dòng chi');
  const out = normalizeExpenseStatementInput({ ...ledger, incomes }, { categoryDefault: 'Điện lạnh' });
  assert.deepEqual(out.incomes.map(({ buildingName, roomName, category }) => [buildingName, roomName, category]),
    [['102LVT', '103', undefined], ['405PVB', undefined, undefined]]);
  assert.deepEqual(out.items.map(x => x.category), ['Điện lạnh', 'Điện lạnh']);
  assert.equal(expenseStatementTotalsMatch(out), true);
  assert.equal(expenseStatementTotalsMatch({ ...out, incomes: [incomes[0]] }), false);
  assert.equal(expenseStatementTotalsMatch({ ...out, incomes: [] }), false);
});

// Review #588 Nit 2 (ca R5): thu hồi lớn hơn chi (thực trả âm, số khớp nhau) — bot giữ từ chối (mặc định của điều phối, chờ chủ chốt) nhưng nói
// ĐÚNG lý do: tổng thu hồi lớn hơn tổng chi, bot chỉ lập bảng có thực trả ≥ 0, lập trên web — không bảo đối chiếu lại số thứ tự dòng.
test('Nit 2: thu hồi lớn hơn chi ⇒ từ chối với đúng lý do; thu hồi bằng chi (thực trả 0) vẫn nhận; số lệch không đổi lý do', () => {
  const items = [row(1, 'Toà Thử', 'Vệ sinh máy lạnh', 30000)];
  const over = { items, incomes: [row(2, 'Toà Thử', 'thợ mua lại máy lạnh cũ', 30001)], totals: { count: 1, expense: 30000, offset: -30001, paid: -1 } };
  const detail = expenseStatementTotalsProblem(over);
  assert.equal(detail, 'Tổng thu hồi của bảng (30.001 đ) lớn hơn tổng chi (30.000 đ) nên thực trả âm; bot chỉ lập bảng kê có thực trả từ 0 đ trở lên. '
    + 'Bảng này lập trên web, không sửa số hay bỏ dòng cho khớp. Chưa lập phiếu nào.');
  assert.notEqual(detail, STATEMENT_TOTALS_DETAIL); assert.ok(!/số thứ tự dòng/.test(detail));
  // Không có dòng thu hồi (khoản thu hồi lập trên web) mà offset vượt chi ⇒ cùng lý do.
  assert.match(expenseStatementTotalsProblem({ items, totals: { count: 1, expense: 30000, offset: -40000, paid: -10000 } }), /^Tổng thu hồi của bảng \(40\.000 đ\) lớn hơn tổng chi/);
  assert.equal(expenseStatementTotalsProblem({ ...over, incomes: [row(2, 'Toà Thử', 'thợ mua lại', 30000)], totals: { count: 1, expense: 30000, offset: -30000, paid: 0 } }), null);
  // Đợt 3a: số đọc lệch không còn là lỗi trước SQL ⇒ thực trả âm (theo dòng hoặc theo ảnh) luôn ra đúng câu thực trả âm.
  assert.match(expenseStatementTotalsProblem({ ...over, totals: { ...over.totals, paid: -2 } }), /^Tổng thu hồi của bảng \(30\.001 đ\) lớn hơn tổng chi/);
  assert.match(expenseStatementTotalsProblem({ ...over, totals: { ...over.totals, paid: null } }), /^Tổng thu hồi của bảng \(30\.001 đ\) lớn hơn tổng chi/);
});
