// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { changeTile, defaultLayout, moveTile, readLayout, sameLayout, writeLayout } from '../boardPreferences';
import { filtersFor, isBoardPath, openablePath, primeFilters, safeAppPath } from '../framePlan';
import type { BoardScope } from '../types';

beforeEach(() => sessionStorage.clear());

it('chỉ nhận đường dẫn trong app', () => {
  expect(safeAppPath('/contracts/1')).toBe('/contracts/1');
  for (const bad of ['//la.com', 'https://la.com', '/\\la.com', '', null]) expect(safeAppPath(bad)).toBeNull();
  expect(isBoardPath('/bang-chinh')).toBe(true);
  expect(isBoardPath('/contracts')).toBe(false);
});

it('hồ sơ của một dòng chỉ mở khi người xem vào được trang đó', () => {
  const path = '/contracts/11111111-1111-4111-8111-111111111111';
  expect(openablePath(path, { contracts: { view: true } })).toBe(path);
  expect(openablePath(path, { contracts: { view: false } })).toBeNull();
  expect(openablePath(undefined, { contracts: { view: true } })).toBeNull();
});

describe('bộ lọc của trang mở trong khung', () => {
  const scope: BoardScope = { organizationId: 'o', month: '2026-11', buildings: [], selectedIds: ['b1'], scopeIds: ['b1'], today: '2026-12-23' };
  it('đặt đúng tháng rồi trả lại nguyên bộ lọc cũ', () => {
    sessionStorage.setItem('flt:thu-tien:status', '"paid"');
    const restore = primeFilters(filtersFor('chua-thu', scope, null));
    expect(sessionStorage.getItem('flt:thu-tien:month')).toBe('"2026-11"');
    expect(sessionStorage.getItem('flt:thu-tien:status')).toBe('"unpaid"');
    restore();
    expect(sessionStorage.getItem('flt:thu-tien:status')).toBe('"paid"');
    expect(sessionStorage.getItem('flt:thu-tien:month')).toBeNull();
  });
  it('F5 giữa chừng: lần đặt sau vẫn nhớ bộ lọc gốc, không nhớ bộ lọc của khung', () => {
    sessionStorage.setItem('flt:thu-tien:status', '"paid"');
    primeFilters(filtersFor('chua-thu', scope, null));
    primeFilters(filtersFor('chua-thu', scope, null))();
    expect(sessionStorage.getItem('flt:thu-tien:status')).toBe('"paid"');
  });
});

it('gỡ mọi bộ lọc còn sót của trang hợp đồng, cả bản điện thoại', () => {
  const scope: BoardScope = { organizationId: 'o', month: '2026-12', buildings: [], selectedIds: [], scopeIds: ['b1'], today: '2026-12-23' };
  sessionStorage.setItem('flt:contracts:search', '"cũ"');
  sessionStorage.setItem('flt:contracts-mb:search', '"cũ"');
  sessionStorage.setItem('flt:contracts-mb:buildingId', '"b9"');
  primeFilters(filtersFor('het-han', scope, null));
  expect(['flt:contracts:search', 'flt:contracts-mb:search', 'flt:contracts-mb:buildingId'].map((key) => sessionStorage.getItem(key))).toEqual([null, null, null]);
  expect(sessionStorage.getItem('flt:contracts-mb:stat')).toBe('"EXPIRING"');
});

describe('bố cục', () => {
  it('mặc định chín ô, ba cột; dữ liệu hỏng thì về mặc định', () => {
    const base = defaultLayout();
    expect([base.columns, base.tiles.filter((tile) => !tile.hidden).length, base.tiles.length]).toEqual([3, 9, 11]);
    expect(sameLayout(readLayout('hỏng'), base)).toBe(true);
  });
  it('lưu rồi đọc lại đúng như đã xếp, giữ ô mà bản này chưa biết', () => {
    const arranged = moveTile(changeTile(defaultLayout(), 'het-han', { hidden: false }), 0, 3);
    const saved = writeLayout(arranged, { columns: 3, tiles: [{ id: 'o-tuong-lai', form: 'x' }] });
    expect(saved.tiles.some((tile) => tile.id === 'o-tuong-lai')).toBe(true);
    expect(sameLayout(readLayout(JSON.parse(JSON.stringify(saved))), arranged)).toBe(true);
  });
  it('ô trùng chỉ lấy một, ô thiếu được nối vào', () => {
    const layout = readLayout({ columns: 9, tiles: [{ id: 'chu-nha' }, { id: 'chu-nha' }] });
    expect(layout.columns).toBe(3);
    expect(new Set(layout.tiles.map((tile) => tile.id)).size).toBe(11);
    expect(layout.tiles).toHaveLength(11);
  });
});
