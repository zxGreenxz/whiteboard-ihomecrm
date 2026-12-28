// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { PropsWithChildren } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { conversationHasLabel, countZaloLabels, filterConversations, hasCrmLink, isTenantConversation, selectedZaloAccounts, zaloLabelKey } from '../conversationState';
import type { ZaloConversation, ZaloLabel } from '../types';
import ThreadSearchBar from '../ThreadSearchBar';
import BroadcastDialog from '../BroadcastDialog';
import ConversationList from '../ConversationList';

it('không giữ tài khoản ngoài danh sách được phép, không tự chọn nick khác', () => {
  const accounts = [{ id: 'b' }, { id: 'c' }];
  expect(selectedZaloAccounts(accounts, ['a', 'c'])).toEqual([{ id: 'c' }]);
  expect(selectedZaloAccounts(accounts, ['a'])).toEqual([]);
  expect(selectedZaloAccounts(accounts, null)).toEqual(accounts);
});
// Keep the real LabelFilter and its account-aware choices. Portal/focus behavior
// of a nested Dialog + Popover belongs to the browser test, not this data-flow case.
// `modal` được ghi lại: trong Dialog, Popover không modal bị khoá cuộn của Dialog
// nuốt thao tác cuộn danh sách nhãn.
const popover = vi.hoisted(() => ({ modal: [] as unknown[] }));
vi.mock('@/components/ui/popover', () => ({
  Popover: ({ children, modal }: PropsWithChildren<{ modal?: boolean }>) => { popover.modal.push(modal); return <>{children}</>; },
  PopoverTrigger: ({ children }: PropsWithChildren) => <>{children}</>,
  PopoverContent: ({ children }: PropsWithChildren) => <div>{children}</div>,
}));
const crm = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock('@/hooks/chat-zalo/useZaloCrmProfile', () => ({ useZaloCrmSummary: (id: string, linked: boolean) => {
  crm.read(id, linked);
  return { data: { contract: { id: 'contract-1', contract_number: 'HD-123' } }, status: 'success', fetchStatus: 'idle', isLoading: false, isError: false, error: null, refetch: vi.fn() };
} }));
import CrmInfoCard from '../CrmInfoCard';

afterEach(cleanup);
const conv = (id: string, accountId: string) => ({ id, accountId, name: `Khách ${id}`, phone: '', sub: '', initials: id, tone: 'emerald', labelIds: [7], profile: { kind: 'unknown' }, messages: [] }) as ZaloConversation;
const labels: ZaloLabel[] = [
  { accountId: 'account-a', accountName: 'Zalo A', labelId: 7, name: 'Sale A', color: '#ff0000' },
  { accountId: 'account-b', accountName: 'Zalo B', labelId: 7, name: 'Sale B', color: '#0000ff' },
];

it('the same numeric label on two accounts does not match the other account', () => {
  expect(conversationHasLabel(conv('A', 'account-a'), zaloLabelKey(labels[0]!))).toBe(true);
  expect(conversationHasLabel(conv('B', 'account-b'), zaloLabelKey(labels[0]!))).toBe(false);
});

it('danh bạ có cả người đã nhắn và chưa nhắn, thẻ thêm cả nhóm cùng nick, tòa không tự cấp quyền CRM', () => {
  const tenant = { ...conv('A', 'account-a'), name: 'Đông - 103 - Tòa Mẫu', workBuilding: 'Tòa Mẫu', peerName: 'Tên gốc' };
  const rows = [
    tenant,
    { ...conv('B', 'account-a'), hasMessages: true, labelIds: [7, 7] },
    { ...conv('C', 'account-a'), isGroup: true },
    conv('D', 'account-b'),
  ];
  const ids = (...params: Parameters<typeof filterConversations>) => filterConversations(...params).map(c => c.id);
  const key = zaloLabelKey(labels[0]!);
  expect(ids(rows, 'all', '', null)).toEqual(['B', 'C']);
  expect(ids(rows, 'contacts', '', null)).toEqual(['A', 'B', 'D']);
  expect(ids(rows, 'all', '', key)).toEqual(['A', 'B', 'C']);
  expect(ids(rows, 'tenant', '', null)).toEqual(['A']);
  expect(hasCrmLink(tenant)).toBe(false);
  expect(ids(rows, 'all', 'toa mau 103 dong', key)).toEqual(['A']);
  expect(ids(rows, 'all', 'ten goc', null)).toEqual(['A']);
  expect(countZaloLabels([...labels, { ...labels[0]!, labelId: 9 }], rows).map(x => x.conversationCount)).toEqual([3, 1, 0]);
});

it('mở thêm liên hệ cuối danh bạ và hiển thị số đếm theo thẻ', () => {
  const rows = Array.from({ length: 101 }, (_, i) => conv(String(i), 'account-a'));
  const onSelect = vi.fn();
  render(<ConversationList conversations={rows} totalCount={105} activeId="" filter="contacts" search=""
    labels={countZaloLabels(labels, rows)} onSelectLabel={vi.fn()} automationActive={0} onFilter={vi.fn()} onSearch={vi.fn()} onSelect={onSelect} />);
  expect(screen.getByText('101/105')).toBeTruthy();
  expect(screen.getByText('101')).toBeTruthy();
  expect(screen.queryByText('Khách 100')).toBeNull();
  fireEvent.click(screen.getByText(/Xem thêm/));
  fireEvent.click(screen.getByText('Khách 100'));
  expect(onSelect).toHaveBeenCalledWith('100');
});

it('mở được danh bạ khi nick có toàn liên hệ chưa nhắn', () => {
  const onFilter = vi.fn();
  render(<ConversationList conversations={[]} totalCount={5} activeId="" filter="all" search=""
    automationActive={0} onFilter={onFilter} onSearch={vi.fn()} onSelect={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: 'Xem danh bạ' }));
  expect(onFilter).toHaveBeenCalledWith('contacts');
});

it('broadcast filters and select-all retain only the account owning the selected label', async () => {
  const send = vi.fn().mockResolvedValue(1);
  popover.modal.length = 0;
  render(<BroadcastDialog open onOpenChange={vi.fn()} conversations={[conv('A', 'account-a'), conv('B', 'account-b')]} labels={labels} onSend={send} />);
  expect(popover.modal.length).toBeGreaterThan(0);
  expect(popover.modal.every((m) => m === true)).toBe(true);
  expect(screen.getByTitle('Sale A')).toBeTruthy();
  expect(screen.getByTitle('Sale B')).toBeTruthy();
  fireEvent.change(screen.getByPlaceholderText('Tìm hội thoại…'), { target: { value: 'Không trùng' } });
  fireEvent.click(screen.getByRole('button', { name: 'Phân loại' }));
  fireEvent.click(screen.getByRole('button', { name: /Sale A/ }));
  expect(screen.queryByRole('button', { name: /Khách B/ })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Chọn 1 đang hiện' }));
  fireEvent.change(screen.getByPlaceholderText('Nhập nội dung gửi tới các hội thoại đã chọn…'), { target: { value: 'Test selected label' } });
  fireEvent.click(screen.getByText('Xem lại 1 hội thoại'));
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(screen.getByRole('button', { name: 'Gửi tới 1' }));
  await waitFor(() => expect(send).toHaveBeenCalledWith(['A'], 'Test selected label'));
});

it('customer alone is not a tenant; a contract or room makes CRM available even without customer/lead', () => {
  const customer = { ...conv('A', 'account-a'), customerId: 'customer-1' };
  expect(isTenantConversation(customer)).toBe(false);
  for (const linked of [{ contractId: 'contract-1' }, { roomId: 'room-1' }]) {
    const c = { ...conv('A', 'account-a'), ...linked };
    expect(isTenantConversation(c)).toBe(true);
    expect(hasCrmLink(c)).toBe(true);
  }
});

it('changing a search to a different single result navigates to that result', async () => {
  const navigate = vi.fn();
  render(<ThreadSearchBar messages={[{ id: 'a', text: 'phòng một' }, { id: 'b', text: 'phòng hai' }]} onNavigate={navigate} onTerm={vi.fn()} onClose={vi.fn()} />);
  const input = screen.getByRole('textbox');
  fireEvent.change(input, { target: { value: 'mot' } });
  await waitFor(() => expect(navigate).toHaveBeenLastCalledWith('a'));
  fireEvent.change(input, { target: { value: 'hai' } });
  await waitFor(() => expect(navigate).toHaveBeenLastCalledWith('b'));
});

it('loads the CRM card for a conversation linked only to a contract', () => {
  render(<MemoryRouter><CrmInfoCard conv={{ ...conv('A', 'account-a'), contractId: 'contract-1' }} /></MemoryRouter>);
  expect(crm.read).toHaveBeenCalledWith('A', true);
  expect(screen.getByText('HD-123')).toBeTruthy();
});

it('does not invent zero automation runs when no daily count is available', () => {
  render(<ConversationList conversations={[]} totalCount={0} activeId="" filter="all" search="" automationActive={1} onFilter={vi.fn()} onSearch={vi.fn()} onSelect={vi.fn()} />);
  expect(screen.queryByText(/Đã chạy 0 lượt/)).toBeNull();
  expect(screen.getByText('Xem nhật ký trong mục Tự động hoá')).toBeTruthy();
});
