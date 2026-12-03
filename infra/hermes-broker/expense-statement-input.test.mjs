import { strict as assert } from 'node:assert';
import test from 'node:test';
import { expenseStatementTotalsMatch, normalizeExpenseStatementInput } from './expense-statement-input.mjs';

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

test('checks each positive row, order, count and exact signed reconciliation without merging equal amounts', () => {
  assert.equal(expenseStatementTotalsMatch(ledger), true);
  for (const edit of [{ count: 3 }, { offset: 50000 }, { expense: 200000 }, { paid: 300000 }]) {
    assert.equal(expenseStatementTotalsMatch({ ...ledger, totals: { ...ledger.totals, ...edit } }), false);
  }
  for (const edit of [{ sourceRow: 6 }, { sourceRow: 3 }, { amount: 0 }, { amount: '150000' }]) {
    assert.equal(expenseStatementTotalsMatch({ ...ledger, items: [ledger.items[0], { ...ledger.items[1], ...edit }] }), false);
  }
  assert.equal(expenseStatementTotalsMatch({ items: [], totals: { count: 0, expense: 0, paid: 0, offset: 0 } }), false);
});
