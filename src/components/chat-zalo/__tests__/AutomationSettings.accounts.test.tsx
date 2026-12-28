// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { ZaloAccount, ZaloConversation } from '../types';
import AutomationSettingsDialog from '../automation/AutomationSettingsDialog';

const { mutate } = vi.hoisted(() => ({ mutate: vi.fn() }));
vi.mock('@/hooks/useZaloChat', () => ({
  useZaloBroadcastBuildings: () => ({ data: [{ id: 'bld', name: 'Tòa ví dụ', code: 'ABC', address: '' }] }),
  useZaloAutomations: () => ({ data: { broadcastOn: true, autoReplyOn: false } }),
  useZaloAutomationConfigs: () => ({ data: { broadcast_vacant: { enabled: true, config: {
    recipients: ['a-1', 'b-1'], schedule: { time: '08:48' },
  } } }, dataUpdatedAt: 1 }),
  useSaveAutomation: () => ({ mutate, isPending: false }),
  useZaloAutomationRuns: () => ({ data: [] }),
}));
vi.mock('../SyncGroupsButton', () => ({ default: () => <button>Đồng bộ nhóm</button> }));
afterEach(() => { cleanup(); mutate.mockClear(); });

const accounts: ZaloAccount[] = [
  { id: 'a', name: 'Nick A', kind: 'personal', status: 'connected' },
  { id: 'b', name: 'Nick B', kind: 'personal', status: 'connected' },
];
const conversations = ['a-1', 'a-2', 'b-1'].map(id => ({
  id, name: id, threadId: 'thread-' + id, accountId: id.split('-')[0], isGroup: true, initials: 'N', tone: 'emerald', profile: {},
})) as ZaloConversation[];

const view = (account = accounts[0]) => (
  <AutomationSettingsDialog key={account.id} account={account} open onOpenChange={() => {}} conversations={conversations} />
);
const press = (name: string | RegExp, role = 'button') => fireEvent.click(screen.getByRole(role, { name }));
// Vẽ cả hộp rồi bấm nhiều lần trong một ca: máy đang chạy nhiều việc thì quá 5 giây mặc định.
vi.setConfig({ testTimeout: 20_000 });

// Bản vẽ mới chia sáu mục: khoảng nghỉ giữa hai nhóm nằm ở «Giữ an toàn», không còn đứng ngay trên danh sách người nhận.
it('chỉnh khoảng cách giữa các nhóm', () => {
  render(view());
  press(/^Giữ an toàn/);
  press('Thêm Nghỉ giữa hai nhóm');
  press('Thêm Nghỉ giữa hai nhóm');
  expect(screen.getByText('240 giây')).toBeTruthy();
  press('Lưu');
  expect(mutate.mock.calls[0][0]).toMatchObject({ changes: { antiSpam: { gapBetweenRecipientsSec: 240 } }, add: [], remove: [] });
});

it('adds and removes daily slots without changing the selected groups or pacing', () => {
  render(view());
  const add = (value: string) => {
    if (!screen.queryByLabelText('Giờ mới')) press('Thêm giờ');
    fireEvent.change(screen.getByLabelText('Giờ mới'), { target: { value } });
    press('Thêm');
  };
  add('12:30');
  add('17:00');
  add('12:30');
  expect(screen.getByRole('alert').textContent).toContain('đã có');
  press('Bỏ giờ 08:48');
  press('Lưu');
  const payload = mutate.mock.calls[0][0];
  expect(Object.keys(payload.changes)).toEqual(['schedule']);
  expect(payload).toMatchObject({ add: [], remove: [], expected: { schedule: { time: '08:48' } },
    changes: { schedule: { time: '12:30', extraTimes: ['17:00'] } } });
});

it('shows this account’s groups and contributes only its changed recipient IDs to the company schedule', () => {
  const { rerender } = render(view());
  expect(screen.getByRole('button', { name: /^Lịch gửi\s*08:48$/ })).toBeTruthy();
  press(/^Người nhận/);
  expect(screen.getByText('Người nhận · Nick A')).toBeTruthy();
  expect(screen.queryByText('b-1')).toBeNull();
  expect(screen.getByText('Đã chọn 1')).toBeTruthy();
  press(/a-2/, 'checkbox');
  press('Lưu');
  expect(mutate.mock.calls[0][0]).toEqual({ kind: 'broadcast_vacant', accountId: 'a',
    add: ['a-2'], remove: [], changes: {}, expected: {} });
  rerender(view(accounts[1]));
  press(/^Người nhận/);
  expect(screen.getByText('Người nhận · Nick B')).toBeTruthy();
  expect(screen.queryByText('a-1')).toBeNull();
  press('Bỏ hết');
  press('Lưu');
  expect(mutate.mock.calls[1][0]).toEqual({ kind: 'broadcast_vacant', accountId: 'b',
    add: [], remove: ['b-1'], changes: {}, expected: {} });
});

it('lưu tòa đã chọn cùng người nhận bằng một lần lưu', () => {
  render(view());
  press(/^Người nhận/);
  press(/a-2/, 'checkbox');
  fireEvent.change(screen.getByLabelText('Phạm vi phòng của a-2'), { target: { value: 'bld' } });
  press('Lưu');
  expect(mutate.mock.calls[0][0]).toMatchObject({ add: ['a-2'],
    changes: { groupBuildings: { 'thread-a-2': 'bld' } }, expected: { groupBuildings: { 'thread-a-2': null } } });
});
