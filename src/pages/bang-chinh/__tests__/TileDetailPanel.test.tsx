// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Notification } from '@/hooks/useNotifications';
import type { PermsLike } from '@/lib/permissionCheck';
import { TileDetailPanel, type TileDetailPanelProps } from '../TileDetailPanel';
import type { TileModel, TileRow } from '../types';

const marked = vi.hoisted(() => vi.fn());
vi.mock('@/hooks/useNotifications', () => ({ useMarkAsRead: () => ({ mutate: marked }) }));

const PERMS: PermsLike = { thu_tien: { view: true, collect: true }, invoices: { view: true } };
const ID = (index: number) => `${String(index).padStart(8, '0')}-1111-4111-8111-111111111111`;
const row = (index: number, over: Partial<TileRow> = {}): TileRow => ({
  id: `unpaid:${index}`, label: `Toà A ${100 + index}`, detail: `Khách ${index}`, amount: 1_000_000 * index, buildingId: 'b1', group: 'chua-dong',
  path: `/invoices/${ID(index)}`, ...over,
});
const model = (rows: TileRow[], over: Partial<TileModel> = {}): TileModel => ({
  kind: 'count', value: rows.length, unit: 'phòng', note: 'còn 28,4 triệu', rows, facts: [{ label: 'Đã thu đủ', value: '260' }], ...over,
});
const notice = (id: string, status: string) => ({
  id, type: 'OVERDUE_INVOICE', status, subject: 'Hoá đơn quá hạn', content: `Phòng ${id}`, created_at: '2026-12-25T02:15:00Z', metadata: {},
}) as unknown as Notification;
const calls = { onOpen: vi.fn(), onGo: vi.fn(), onSeen: vi.fn(), onClose: vi.fn() };
const show = (over: Partial<TileDetailPanelProps> = {}, shown: TileModel | null = model([row(1), row(2, { group: 'dong-thieu' })])) => render(
  <TileDetailPanel
    tileId="chua-thu" changes={[]} notices={{ list: [], unread: 0 }} perms={PERMS} today="2026-12-25" page="/thu-tien" pageTitle="Thu tiền"
    before="bo-coc" after="phieu-duyet" from={undefined} covered={false}
    reading={{ model: shown, refreshing: false, stale: false, todayPending: false, error: null, updatedAt: 1, retry: vi.fn() }} {...calls} {...over}
  />,
);
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const rowNames = () => within(screen.getByRole('list', { name: 'Phòng chưa thu tiền' })).getAllByRole('listitem').map((item) => item.querySelector('b')?.textContent);

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

it('bấm tên mở hồ sơ, bấm nút vào thẳng việc với bộ lọc của dòng', () => {
  show();
  press('Thu tiền Toà A 101');
  expect(calls.onOpen).toHaveBeenLastCalledWith({ building: 'b1' });
  press(/^Toà A 101/);
  expect(calls.onOpen).toHaveBeenLastCalledWith({ path: `/invoices/${ID(1)}` });
  press('Mở trang Thu tiền');
  expect(calls.onOpen).toHaveBeenLastCalledWith();
});

it('lọc nhanh theo nhóm có ghi số dòng', () => {
  show();
  press(/^Đóng thiếu/);
  expect(screen.getByRole('button', { name: /^Đóng thiếu/ }).textContent).toBe('Đóng thiếu1');
  expect(rowNames()).toEqual(['Toà A 102']);
});

it('danh sách dài hiện mười dòng đầu, có ô tìm', () => {
  show({}, model(Array.from({ length: 14 }, (_, index) => row(index + 1))));
  expect(rowNames()).toHaveLength(10);
  press('Tìm');
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'khach 13' } });
  expect(rowNames()).toEqual(['Toà A 113']);
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: '' } });
  press('Xem thêm 4 dòng');
  expect(rowNames()).toHaveLength(14);
});

it('chỉ tải được phần đầu danh sách thì nói rõ còn bao nhiêu, không ghi số ở nút lọc', () => {
  show({}, model([row(1), row(2, { group: 'dong-thieu' })], { value: 300, rowsTotal: 300 }));
  expect(screen.getByText('Còn 298 dòng nữa, mở trang Thu tiền để xem hết.')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Đóng thiếu' })).toBeTruthy();
});

it('mở ngăn chưa đánh dấu tin nào; bấm Đã xem mới đánh dấu đúng các tin chưa đọc', () => {
  show({ notices: { list: [notice('n1', 'PENDING'), notice('n2', 'PENDING'), notice('n3', 'READ')], unread: 2 } });
  expect(screen.getByText('và 1 tin nữa')).toBeTruthy();
  expect([marked.mock.calls.length, calls.onSeen.mock.calls.length]).toEqual([0, 0]);
  press('Đã xem');
  expect(marked).toHaveBeenCalledWith(['n1', 'n2']);
  expect(calls.onSeen).toHaveBeenCalledTimes(1);
  expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Phòng chưa thu tiền' }));
});

it('sang ô trước, ô sau bằng nút; tiêu điểm ở lại nút vừa bấm', () => {
  show({ from: 'sau' });
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Ô sau: Phiếu chưa chi' }));
  press('Ô trước: Phòng bỏ cọc');
  expect(calls.onGo).toHaveBeenCalledWith('bo-coc', 'truoc');
});

it('Esc đóng ngăn, trừ khi khung nổi đang che', () => {
  const view = show({ covered: true });
  fireEvent.keyDown(document.body, { key: 'Escape' });
  expect(calls.onClose).not.toHaveBeenCalled();
  view.unmount();
  show();
  fireEvent.keyDown(document.body, { key: 'Escape' });
  expect(calls.onClose).toHaveBeenCalledTimes(1);
});

it('chọn một loại phí thì danh sách chỉ còn loại đó', () => {
  const fee = (category: string, over: Partial<TileRow> = {}): TileRow => ({ id: `fee:b1:${category}`, label: `Toà A, ${category}`, buildingId: 'b1', ...over });
  show({ tileId: 'chi-phi' }, model([fee('rac', { amount: 100 }), fee('dien')], {
    kind: 'money', meters: [{ id: 'rac', label: 'Rác', done: 2, total: 3, due: 100 }, { id: 'dien', label: 'Điện', done: 2, total: 3, due: 0 }, { id: 'nuoc', label: 'Nước', done: 3, total: 3, due: 0 }],
  }));
  const names = () => within(screen.getByRole('list', { name: 'Chi phí chưa trả' })).getAllByRole('listitem').map((item) => item.querySelector('b')?.textContent);
  const electric = screen.getByRole('button', { name: /^Điện/ });
  fireEvent.click(electric);
  expect(names()).toEqual(['Toà A, dien']);
  fireEvent.click(electric);
  expect(names()).toHaveLength(2);
  expect(screen.getByRole('button', { name: /^Nước/ })).toHaveProperty('disabled', true);
});

it('ô không có chuyện riêng cho hôm nay thì nói câu của ô; số liệu chia theo người giữ sổ', () => {
  show({ tileId: 'tien-quy' }, model([row(1)], {
    kind: 'money', value: 9, idle: 'Chỉ cộng các sổ bạn được xem số dư', groupsKind: 'money', groupsBy: 'Người giữ sổ',
    groups: [{ id: 'a', label: 'LAN', value: 12 }, { id: 'b', label: 'MINH', value: -3 }],
  }));
  expect(screen.getByText('Chỉ cộng các sổ bạn được xem số dư')).toBeTruthy();
  press('Số liệu');
  expect(within(screen.getByRole('region', { name: 'Theo người giữ sổ' })).getByText('MINH')).toBeTruthy();
});

it('không có dòng nào thì nói thẳng; đang tải và lỗi vẫn mở được trang', () => {
  const view = show({}, model([]));
  expect(screen.getByText('Không còn phòng nào thiếu tiền')).toBeTruthy();
  view.unmount();
  const retry = vi.fn();
  show({ reading: { model: null, refreshing: false, stale: false, todayPending: false, error: 'Chưa đọc được hoá đơn', updatedAt: 0, retry } }, null);
  expect(screen.getByRole('alert').textContent).toContain('Chưa đọc được hoá đơn');
  press('Tải lại');
  expect(retry).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('button', { name: 'Mở trang Thu tiền' })).toBeTruthy();
});
