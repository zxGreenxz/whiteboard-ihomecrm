// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { BOARD_PRESETS, changeTile, defaultLayout, eachFace, moveTile, readBoard, sameBoard, showTile, writeBoard } from '../boardPreferences';
import { filtersFor, isBoardPath, openablePath, primeFilters, safeAppPath } from '../framePlan';
import { canSeeTile, SIZE_SPAN, TILE_CATALOG } from '../tileCatalog';
import { BOARD_FACES, TILE_IDS, type BoardScope, type TileId } from '../types';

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

it('ô tìm và toà mà một dòng đặt sẵn không còn sót khi mở lại cả trang', () => {
  const scope: BoardScope = { organizationId: 'o', month: '2026-12', buildings: [], selectedIds: [], scopeIds: ['b1'], today: '2026-12-23' };
  const kept = (tileId: 'phieu-duyet' | 'phong-trong' | 'chi-phi', key: string) => {
    sessionStorage.setItem(key, '"cũ"');
    primeFilters(filtersFor(tileId, scope, null));
    return sessionStorage.getItem(key);
  };
  expect([
    kept('phieu-duyet', 'flt:income-expense:search'), kept('phieu-duyet', 'flt:income-expense-mb:search'),
    kept('phong-trong', 'flt:sale-phong:search'), kept('chi-phi', 'flt:thu-tien:fee-bld'),
  ]).toEqual([null, null, null, null]);
});

it('ô phiếu chưa chi mở đúng phiếu chưa chi của toà đang xem, không dính bộ lọc dở dang của trang Thu chi', () => {
  const scope: BoardScope = { organizationId: 'o', month: '2026-12', buildings: [], selectedIds: ['b1'], scopeIds: ['b1'], today: '2026-12-23' };
  for (const page of ['flt:income-expense', 'flt:income-expense-mb']) {
    const old = JSON.stringify({ building_ids: ['b9'], start_date: '2026-01-01' });
    sessionStorage.setItem(`${page}:filters`, old);
    sessionStorage.setItem(`${page}:viewMode`, '"batch"');
    const restore = primeFilters(filtersFor('phieu-duyet', scope, null));
    expect(JSON.parse(sessionStorage.getItem(`${page}:filters`) ?? '{}')).toMatchObject({ approval_status: 'CHUA_CHI', building_ids: ['b1'], start_date: null });
    expect(sessionStorage.getItem(`${page}:viewMode`)).toBeNull();
    restore();
    expect([sessionStorage.getItem(`${page}:filters`), sessionStorage.getItem(`${page}:viewMode`)]).toEqual([old, '"batch"']);
  }
});

it('ô nợ cũ mở trang Thu tiền ở tháng cũ gần nhất còn nợ; ô lương mở kỳ lương liền trước', () => {
  const scope: BoardScope = { organizationId: 'o', month: '2026-12', buildings: [], selectedIds: [], scopeIds: ['b1'], today: '2026-12-23' };
  const point = (month: string, value: number) => ({ month, label: month, value });
  const debt = (trend: ReturnType<typeof point>[]) => filtersFor('no-cu', scope, { trend } as never)['flt:thu-tien:month'];
  expect(debt([point('cu', 5), point('2026-10', 3), point('2026-11', 0)])).toBe('2026-10');
  expect(debt([point('cu', 5), point('2026-11', 0)])).toBe('2026-11');
  expect(filtersFor('luong', { ...scope, month: '2026-01' }, null)['flt:salary-manager:period']).toBe('2025-12-01');
});

it('ô lợi nhuận mở báo cáo đúng tháng và toà đang xem, ở cả bản máy tính lẫn điện thoại', () => {
  const scope: BoardScope = { organizationId: 'o', month: '2026-03', buildings: [], selectedIds: ['b1'], scopeIds: ['b1'], today: '2026-12-23' };
  const filters = filtersFor('loi-nhuan', scope, null);
  expect(filters).toMatchObject({
    'flt:rpt-profit-dist:month': '03-2026', 'flt:rpt-profit-dist:buildingIds': ['b1'],
    'flt:rpt-profit-dist-mb:ym': { m: 3, y: 2026 }, 'flt:rpt-profit-dist-mb:buildingIds': ['b1'],
  });
  expect(Object.keys(filters)).toContain('flt:rpt-profit-dist:roomId');
});

describe('bố cục hai mặt', () => {
  const shown = (tiles: { hidden: boolean }[]) => tiles.filter((tile) => !tile.hidden).length;
  it('mặc định: mặt phòng chín ô ba cột, mặt quỹ mười ô bốn cột; dữ liệu hỏng thì về mặc định', () => {
    const base = eachFace(defaultLayout);
    expect(BOARD_FACES.map((face) => [base[face].columns, shown(base[face].tiles), base[face].tiles.length])).toEqual([[3, 9, 11], [4, 10, 12]]);
    expect(sameBoard(readBoard('hỏng'), base)).toBe(true);
    expect(sameBoard(readBoard(undefined), base)).toBe(true);
  });
  it('bản lưu từ hồi bảng một mặt giữ nguyên cách xếp cũ, mặt quỹ hiện theo mặc định', () => {
    const old = readBoard({ columns: 4, tiles: [{ id: 'chu-nha' }, { id: 'phong-trong', hidden: true }] });
    expect(old.phong.columns).toBe(4);
    expect(old.phong.tiles.slice(0, 2).map((tile) => [tile.id, tile.hidden])).toEqual([['chu-nha', false], ['phong-trong', true]]);
    expect(sameBoard(old, { ...old, quy: defaultLayout('quy') })).toBe(true);
  });
  it('lưu rồi đọc lại đúng như đã xếp ở cả hai mặt, giữ ô mà bản này chưa biết', () => {
    const arranged = {
      phong: moveTile(changeTile(defaultLayout('phong'), 'het-han', { hidden: false }), 0, 3),
      quy: { ...showTile(changeTile(defaultLayout('quy'), 'luong', { hidden: true }), 'vat-tu'), columns: 3 as const },
    };
    const saved = writeBoard(arranged, { columns: 3, tiles: [{ id: 'o-tuong-lai', form: 'x' }] });
    expect(saved.tiles.some((tile) => tile.id === 'o-tuong-lai')).toBe(true);
    expect(sameBoard(readBoard(JSON.parse(JSON.stringify(saved))), arranged)).toBe(true);
  });
  it('ô trùng chỉ lấy một, ô thiếu được nối vào, mỗi ô nằm đúng một mặt', () => {
    const board = readBoard({ columns: 9, fundColumns: 9, tiles: [{ id: 'chu-nha' }, { id: 'chu-nha' }] });
    expect([board.phong.columns, board.quy.columns]).toEqual([3, 4]);
    const ids = BOARD_FACES.flatMap((face) => board[face].tiles.map((tile) => tile.id));
    expect([...ids].sort()).toEqual([...TILE_IDS].sort());
  });
  it('bấm Thêm thì ô ra cuối mặt và hiện lên', () => {
    expect(showTile(defaultLayout('quy'), 'diem-danh').tiles.at(-1)).toMatchObject({ id: 'diem-danh', hidden: false });
  });
  it('mỗi bộ khung sẵn xếp kín hàng cuối và không thiếu ô nào của mặt đó', () => {
    for (const { face, id, layout } of BOARD_PRESETS) {
      const cells = layout.tiles.filter((tile) => !tile.hidden).reduce((all, tile) => all + SIZE_SPAN[tile.size].cols * SIZE_SPAN[tile.size].rows, 0);
      expect([id, cells % layout.columns]).toEqual([id, 0]);
      expect(layout.tiles).toHaveLength(TILE_IDS.filter((tile) => TILE_CATALOG[tile].face === face).length);
    }
  });
});

describe('ai thấy ô nào', () => {
  const off = { team: false, everyBook: false, network: false };
  const sees = (id: TileId, perms: Record<string, Record<string, boolean>>, gates = off) => canSeeTile(perms, id, gates);
  it('ô lợi nhuận cần đủ hai quyền', () => {
    expect(sees('loi-nhuan', { reports_finance: { profit_distribution: true } })).toBe(false);
    expect(sees('loi-nhuan', { reports_finance: { profit_distribution: true }, shareholder_profit: { view_building_totals: true } })).toBe(true);
  });
  it('ô tiền quản lý đang cầm chỉ cho người thấy sổ của cả công ty, kẻo tính cả tiền của chủ', () => {
    const perms = { reports_finance: { handover_report: true } };
    expect([sees('dang-cam', perms), sees('dang-cam', perms, { ...off, everyBook: true }), sees('dang-cam', {}, { ...off, everyBook: true })]).toEqual([false, true, false]);
  });
  it('ô mạng cần cả quyền lẫn Trung tâm mạng đang bật; ô điểm danh chỉ cho người xem được cả đội', () => {
    const perms = { network_center: { view: true } };
    expect([sees('mat-mang', perms), sees('mat-mang', perms, { ...off, network: true }), sees('mat-mang', {}, { ...off, network: true })]).toEqual([false, true, false]);
    expect([sees('diem-danh', {}), sees('diem-danh', {}, { ...off, team: true })]).toEqual([false, true]);
  });
  it('không có quyền nào thì không thấy ô nào', () => {
    expect(TILE_IDS.filter((id) => sees(id, {}))).toEqual([]);
  });
});
