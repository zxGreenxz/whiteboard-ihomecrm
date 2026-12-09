import test from 'node:test';
import assert from 'node:assert/strict';
import { STATEMENT_PLAN_MAX, STATEMENT_PLAN_TTL_MS, createStatementPlans, statementOrderOnly } from './expense-statement-plans.mjs';

// Đợt 1 xác nhận bằng mã (09/12/2026): bản giữ kế hoạch bảng kê đã xem trước, theo (kết nối, orderId). Vòng đời qua broker thật:
// expense-actions.test.mjs "Đợt 1 (i)".
const id = n => `${n.repeat(8)}-${n.repeat(4)}-4${n.repeat(3)}-8${n.repeat(3)}-${n.repeat(12)}`;
const START = Date.parse('2026-12-09T03:00:00.000Z');
const plan = (orderId, content = 'Vệ sinh máy lạnh') => ({ orderId, items: [{ sourceRow: 1, content, buildingName: 'Toà Thử', amount: 160000 }],
  photos: [], totals: { count: 1, expense: 160000, offset: 0, paid: 160000 } });
const store = extra => { const clock = { now: START }; return { clock, plans: createStatementPlans({ clock: () => clock.now, ...extra }) }; };

test('hạn 24 giờ (= hạn lệnh phía SQL), trần 128 bản; tham số sai ⇒ lỗi người gọi', () => {
  assert.equal(STATEMENT_PLAN_TTL_MS, 24 * 60 * 60_000);
  assert.equal(STATEMENT_PLAN_MAX, 128);
  for (const bad of [{}, { clock: () => START, ttlMs: STATEMENT_PLAN_TTL_MS + 1 }, { clock: () => START, max: 0 }, { clock: () => START, max: 129 }])
    assert.throws(() => createStatementPlans(bad), /invalid_statement_plans/);
  const { plans } = store();
  for (const [connection, orderId, params] of [['', id('7'), plan(id('7'))], [id('a'), 'x', plan('x')], [id('a'), id('7'), plan(id('8'))], [id('a'), id('7'), null]])
    assert.throws(() => plans.keep(connection, orderId, params), /invalid_statement_plan/);
});

test('giữ / lấy theo đúng (kết nối, orderId); bản sao, không giữ tham chiếu người gọi; giữ lại thì thay; bỏ sau khi ghi', () => {
  const { plans } = store();
  const mine = plan(id('7'));
  plans.keep(id('a'), id('7'), mine);
  mine.items[0].content = 'đổi sau khi giữ';
  assert.deepEqual(plans.get(id('a'), id('7')), plan(id('7')), 'đổi đối tượng của người gọi không đổi bản giữ');
  const got = plans.get(id('a'), id('7'));
  got.items[0].content = 'đổi bản lấy ra';
  assert.deepEqual(plans.get(id('a'), id('7')), plan(id('7')), 'đổi bản lấy ra không đổi bản giữ');
  assert.equal(plans.get(id('9'), id('7')), null, 'kết nối khác');
  assert.equal(plans.get(id('a'), id('8')), null, 'orderId khác');
  assert.equal(plans.get(id('a'), 'không-phải-uuid'), null);
  plans.keep(id('a'), id('7'), plan(id('7'), 'bản xem trước mới'));
  assert.equal(plans.get(id('a'), id('7')).items[0].content, 'bản xem trước mới');
  assert.equal(plans.size, 1);
  plans.drop(id('a'), id('7'));
  assert.equal(plans.get(id('a'), id('7')), null);
});

test('quá 24 giờ ⇒ không còn; đầy ⇒ bỏ bản giữ cũ nhất', () => {
  const { plans, clock } = store();
  plans.keep(id('a'), id('7'), plan(id('7')));
  clock.now += STATEMENT_PLAN_TTL_MS - 1;
  assert.notEqual(plans.get(id('a'), id('7')), null, 'còn tới đúng trước 24 giờ');
  clock.now += 1;
  assert.equal(plans.get(id('a'), id('7')), null, 'đúng 24 giờ ⇒ hết');
  const small = store({ max: 2 }).plans;
  for (const digit of ['1', '2', '3']) small.keep(id('a'), id(digit), plan(id(digit)));
  assert.deepEqual(['1', '2', '3'].map(digit => small.get(id('a'), id(digit)) !== null), [false, true, true]);
});

test('lượt chỉ {orderId}: đúng một khoá chuỗi orderId; có thêm khoá / không phải object ⇒ không phải lượt chỉ orderId', () => {
  assert.equal(statementOrderOnly({ orderId: id('7') }), true);
  assert.equal(statementOrderOnly(Object.assign(Object.create(null), { orderId: id('7') })), true);
  for (const value of [undefined, null, [], 'x', {}, { orderId: 7 }, { orderId: id('7'), items: [] }, { orderId: id('7'), [Symbol('x')]: 1 }, plan(id('7'))])
    assert.equal(statementOrderOnly(value), false, String(value && Object.keys(value)));
});
