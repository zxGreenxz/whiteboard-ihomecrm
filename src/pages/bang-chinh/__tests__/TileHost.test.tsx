// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useVoucherFilters } from '@/hooks/income-expenses/useVoucherFilters';
import type { FramePlan } from '../framePlan';
import { TileHost, type TileHostProps } from '../TileHost';

// Trang Thu chi thật tự dọn bộ lọc lúc rời đi khi được mở bằng tham số trạng thái; ở đây chỉ cần đúng phần đó của trang.
// Hàm đổi trang phải giữ nguyên qua các lượt vẽ như ở trang thật, nếu không hiệu ứng của hook chạy mãi.
const setPage = () => {};
const VoucherPage = () => {
  const [filters] = useVoucherFilters('flt:income-expense:filters', setPage);
  return <p>{`đang lọc ${filters.approval_status} ${filters.building_ids?.join()}`}</p>;
};
vi.mock('../FloatingFrame', () => ({
  FloatingFrame: ({ plan }: { plan: FramePlan }) => <MemoryRouter initialEntries={[plan.path]}><VoucherPage /></MemoryRouter>,
}));
vi.mock('../BoardTile', () => ({ BoardTile: () => null }));
vi.mock('../tileReadings', () => ({
  TILE_READINGS: { 'phieu-duyet': () => ({ model: null, refreshing: false, stale: false, todayPending: false, error: null, updatedAt: 1, retry: () => {} }) },
}));

const MINE = JSON.stringify({ building_ids: ['b9'], start_date: '2026-01-01', approval_status: 'DA_CHI', layer: 'CASH' });
const props = (path: string): TileHostProps => ({
  tile: { id: 'phieu-duyet', form: 'con-so', size: 'nho', hidden: false },
  scope: { organizationId: 'o', month: '2026-12', buildings: [], selectedIds: ['b1'], scopeIds: ['b1'], today: '2026-12-25' },
  perms: { income_expenses: { view: true } },
  board: { changesOf: () => [], report: () => {}, markSeen: () => {} },
  notices: { list: [], unread: 0 }, covered: true, framed: true, plan: { tileId: 'phieu-duyet', path, title: 'Phiếu thu chi' }, request: undefined, slot: null,
  root: { current: null }, onOpen: () => {}, onDetail: () => {}, onCloseDetail: () => {}, onCloseFrame: () => {},
});

beforeEach(() => sessionStorage.setItem('flt:income-expense:filters', MINE));
afterEach(() => { cleanup(); sessionStorage.clear(); });

it.each([
  ['từ ô', '/income-expense'],
  ['từ thông báo', '/income-expense?approval_status=UNAPPROVED&layer=PENDING'],
])('mở %s thì trang chỉ hiện phiếu chưa chi; đóng khung thì bộ lọc người dùng để ở trang Thu chi còn nguyên', (_from, path) => {
  const view = render(<TileHost {...props(path)} />);
  expect(screen.getByText('đang lọc CHUA_CHI b1')).toBeTruthy();
  view.rerender(<TileHost {...props(path)} plan={null} />);
  expect(sessionStorage.getItem('flt:income-expense:filters')).toBe(MINE);
});

it('rời trang khi khung còn mở rồi bấm lùi về: khung vẫn lọc đúng, đóng khung thì bộ lọc cũ trở lại', () => {
  const view = render(<TileHost {...props('/income-expense')} />);
  const opened = sessionStorage.getItem('flt:income-expense:filters');
  window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
  expect(sessionStorage.getItem('flt:income-expense:filters')).toBe(MINE);
  window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
  expect(sessionStorage.getItem('flt:income-expense:filters')).toBe(opened);
  view.rerender(<TileHost {...props('/income-expense')} plan={null} />);
  expect(sessionStorage.getItem('flt:income-expense:filters')).toBe(MINE);
});
