// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { ZaloAccount, ZaloConversation } from '../types';
import AutomationSettingsDialog from '../automation/AutomationSettingsDialog';

const { mutate, config } = vi.hoisted(() => ({ mutate: vi.fn(), config: { recipients: ['a-1', 'b-1'], schedule: { time: '08:48' } } }));
vi.mock('@/hooks/useZaloChat', () => ({
  useZaloBroadcastBuildings: () => ({ data: [{ id: 'bld', name: 'Tòa ví dụ', code: 'ABC', address: '' }] }),
  useZaloAutomations: () => ({ data: { broadcastOn: true, autoReplyOn: false } }),
  useZaloAutomationConfigs: () => ({ data: { broadcast_vacant: { enabled: true, config } }, dataUpdatedAt: 1 }),
  useSaveAutomation: () => ({ mutate, isPending: false }),
  useZaloAutomationRuns: () => ({ data: [] }),
}));
// Nút giữ tên nick lúc mới hiện ra, để thấy sang nick khác có phải là một nút mới hay không.
vi.mock('../SyncGroupsButton', async () => {
  const { useState } = await import('react');
  return { default: function Sync({ account }: { account: ZaloAccount }) { const [name] = useState(account.name); return <button>Đồng bộ nhóm của {name}</button>; } };
});
afterEach(() => { cleanup(); mutate.mockClear(); config.recipients = ['a-1', 'b-1']; });

const accounts: ZaloAccount[] = [
  { id: 'a', name: 'Nick A', kind: 'personal', status: 'connected' },
  { id: 'b', name: 'Nick B', kind: 'personal', status: 'connected' },
];
const conversations = ['a-1', 'a-2', 'b-1'].map(id => ({
  id, name: id, threadId: 'thread-' + id, accountId: id.split('-')[0], isGroup: true, initials: 'N', tone: 'emerald', profile: {},
})) as ZaloConversation[];

const view = (over: Partial<Parameters<typeof AutomationSettingsDialog>[0]> = {}) => (
  <AutomationSettingsDialog accounts={accounts} open onOpenChange={() => {}} conversations={conversations} {...over} />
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
  expect(screen.getByLabelText<HTMLInputElement>('Nghỉ giữa hai nhóm, giây').value).toBe('240');
  press('Lưu');
  expect(mutate.mock.calls[0][0]).toMatchObject({ changes: { antiSpam: { gapBetweenRecipientsSec: 240 } }, add: [], remove: [] });
});

it('gõ thẳng con số: giữ nguyên chữ đang gõ, gõ xong mới kẹp vào khoảng cho phép, để trống thì về số cũ', () => {
  render(view());
  press(/^Giữ an toàn/);
  const box = screen.getByLabelText<HTMLInputElement>('Nghỉ giữa hai nhóm, giây');
  const type = (value: string) => { act(() => box.focus()); fireEvent.change(box, { target: { value } }); };
  type('');
  expect(box.value).toBe('');
  act(() => box.blur());
  expect(box.value).toBe('180');
  expect(screen.queryByRole('button', { name: 'Lưu' })).toBeNull();

  type('5000');
  expect(box.value).toBe('5000');
  act(() => box.blur());
  expect(box.value).toBe('3600');
  type('hai phút');
  fireEvent.keyDown(box, { key: 'Enter' });
  expect(box.value).toBe('3600');
  type('47');
  // Vừa gõ xong bấm luôn nút bên cạnh: số lẻ đi tới mốc chẵn kế tiếp.
  press('Thêm Nghỉ giữa hai nhóm');
  expect(box.value).toBe('60');
  type('200');
  press('Lưu');
  expect(mutate.mock.calls[0][0]).toMatchObject({ changes: { antiSpam: { gapBetweenRecipientsSec: 200 } } });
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
  render(view());
  expect(screen.getByRole('button', { name: /^Lịch gửi\s*08:48$/ })).toBeTruthy();
  press(/^Người nhận/);
  expect(screen.getByText('Người nhận · Nick A')).toBeTruthy();
  expect(screen.queryByText('b-1')).toBeNull();
  expect(screen.getByText('Đã chọn 1')).toBeTruthy();
  press(/a-2/, 'checkbox');
  press('Lưu');
  expect(mutate.mock.calls[0][0]).toEqual({ kind: 'broadcast_vacant', accountId: 'a',
    add: ['a-2'], remove: [], changes: {}, expected: {} });
  expect(screen.getByText('Người nhận · Nick A')).toBeTruthy();
  const [, options] = mutate.mock.calls[0];
  act(() => options.onSuccess({ enabled: true, config: { recipients: ['a-1', 'b-1', 'a-2'], schedule: { time: '08:48' } } }));
  press(/^Nick B/, 'radio');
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

it('mở vào là nick đang có nhiều nơi nhận nhất, dù đang xem cuộc chat của nick khác, và không nhảy nick khi danh sách đổi', () => {
  const more = [...conversations, { ...conversations[2]!, id: 'b-2', name: 'b-2', threadId: 'thread-b-2' }];
  config.recipients = ['a-1', 'b-1', 'b-2'];
  const { rerender } = render(view({ section: 'recipients', preferredId: 'a', conversations: more }));
  expect(screen.getByText('Người nhận · Nick B')).toBeTruthy();
  expect(screen.getAllByRole('radio').map(chip => chip.textContent)).toEqual(['Nick A1', 'Nick B2']);
  press('Bỏ hết');
  rerender(view({ section: 'recipients', preferredId: 'a', conversations: [...more].reverse() }));
  expect(screen.getByText('Người nhận · Nick B')).toBeTruthy();
});

it('đang chọn dở nơi nhận thì hỏi lại trước khi sang nick khác: máy chủ chỉ nhận nơi thuộc nick đang lưu', () => {
  render(view({ section: 'recipients' }));
  press(/a-2/, 'checkbox');
  press(/^Nick B/, 'radio');
  press('Thôi, để vậy');
  expect(screen.getByText('Đã chọn 2')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Đồng bộ nhóm của Nick A' })).toBeTruthy();
  press(/^Nick B/, 'radio');
  press('Bỏ thay đổi');
  expect(screen.getByText('Người nhận · Nick B')).toBeTruthy();
  // Lượt đồng bộ đang chạy của Nick A không được hiện thành của Nick B.
  expect(screen.getByRole('button', { name: 'Đồng bộ nhóm của Nick B' })).toBeTruthy();
  press(/^Nick A/, 'radio');
  expect(screen.getByText('Đã chọn 1')).toBeTruthy();
});

it('một nhóm có ở hai nick: nick này đang gửi thì nick kia không chọn thêm được, lưu xong mới đổi nick', () => {
  const shared = ['a', 'b'].map(accountId => ({ ...conversations[0]!, id: `${accountId}-chung`, name: 'Nhóm chung', threadId: 'thread-chung', accountId }));
  config.recipients = ['a-1', 'a-chung'];
  render(view({ section: 'recipients', conversations: [...conversations, ...shared] }));
  expect(screen.getByRole('checkbox', { name: /Nhóm chung/ }).textContent).not.toContain('Đã chọn qua');
  press(/^Nick B/, 'radio');
  const row = () => screen.getByRole('checkbox', { name: /Nhóm chung/ });
  expect(row()).toHaveProperty('disabled', true);
  expect(row().textContent).toContain('Đã chọn qua nick Nick A');
  press('Chọn hết');
  expect(screen.getByText('Đã chọn 1')).toBeTruthy();
  press('Bỏ thay đổi');

  press(/^Nick A/, 'radio');
  press(/Nhóm chung/, 'checkbox');
  press('Lưu');
  config.recipients = ['a-1'];
  act(() => mutate.mock.calls[0][1].onSuccess({ enabled: true, config: { ...config } }));
  press(/^Nick B/, 'radio');
  expect(row()).toHaveProperty('disabled', false);
  fireEvent.click(row());
  press('Lưu');
  expect(mutate.mock.calls[1][0]).toMatchObject({ accountId: 'b', add: ['b-chung'], remove: [] });
});

it('chưa nick nào có nơi nhận thì mở nick đang xem; nick mất kết nối chỉ hiện khi còn giữ nơi nhận', () => {
  const lost: ZaloAccount = { id: 'c', name: 'Nick C', kind: 'personal', status: 'disconnected' };
  config.recipients = [];
  const { unmount } = render(view({ section: 'recipients', preferredId: 'b', accounts: [...accounts, lost] }));
  expect(screen.getByText('Người nhận · Nick B')).toBeTruthy();
  expect(screen.queryByRole('radio', { name: /Nick C/ })).toBeNull();
  unmount();
  config.recipients = ['c-1'];
  const kept = { ...conversations[0]!, id: 'c-1', name: 'c-1', threadId: 'thread-c-1', accountId: 'c' };
  render(view({ section: 'recipients', preferredId: 'b', accounts: [...accounts, lost], conversations: [...conversations, kept] }));
  expect(screen.getByText('Người nhận · Nick C')).toBeTruthy();
  expect(screen.getAllByRole('radio')).toHaveLength(3);
});
