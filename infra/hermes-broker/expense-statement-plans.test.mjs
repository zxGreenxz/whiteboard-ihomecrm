import test from 'node:test';
import assert from 'node:assert/strict';
import * as plans from './expense-statement-plans.mjs';
import { STATEMENT_PLAN_MISSING, statementOrderOnly } from './expense-statement-plans.mjs';

// Đợt 3a (09/12/2026): connector không còn giữ kế hoạch bảng kê (bản giữ chuyển xuống hàm gắn SQL, 20261209083407). Module chỉ còn nhận diện
// lượt chỉ {orderId} và câu khi lệnh chưa có kế hoạch nào được gắn. Vòng đời qua broker thật: expense-actions.test.mjs "Đợt 3a bảng kê";
// qua SQL thật: expense-statement-auto-sql.test.mjs.
const id = n => `${n.repeat(8)}-${n.repeat(4)}-4${n.repeat(3)}-8${n.repeat(3)}-${n.repeat(12)}`;
const plan = orderId => ({ orderId, items: [{ sourceRow: 1, content: 'Vệ sinh máy lạnh', buildingName: 'Toà Thử', amount: 160000 }],
  photos: [], totals: { count: 1, expense: 160000, offset: 0, paid: 160000 } });

test('không còn bản giữ trong bộ nhớ connector', () => {
  assert.deepEqual(Object.keys(plans).sort(), ['STATEMENT_PLAN_MISSING', 'statementOrderOnly']);
  assert.match(STATEMENT_PLAN_MISSING, /^CRM chưa giữ kế hoạch nào của lệnh này/);
  assert.match(STATEMENT_PLAN_MISSING, /Chưa ghi phiếu nào\./);
});

test('lượt chỉ {orderId}: đúng một khoá chuỗi orderId; có thêm khoá / không phải object ⇒ không phải lượt chỉ orderId', () => {
  assert.equal(statementOrderOnly({ orderId: id('7') }), true);
  assert.equal(statementOrderOnly(Object.assign(Object.create(null), { orderId: id('7') })), true);
  for (const value of [undefined, null, [], 'x', {}, { orderId: 7 }, { orderId: id('7'), items: [] }, { orderId: id('7'), [Symbol('x')]: 1 }, plan(id('7'))])
    assert.equal(statementOrderOnly(value), false, String(value && Object.keys(value)));
});
