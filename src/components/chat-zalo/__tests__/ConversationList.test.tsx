// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import ConversationList from '../ConversationList';
import type { ConversationActions } from '../ConversationMenu';
import { countZaloLabels, zaloLabelKey } from '../conversationState';
import type { ZaloConversation, ZaloLabel } from '../types';

const conv = (id: string, values: Partial<ZaloConversation> = {}) => ({
  id, accountId: 'account-a', name: `Khách ${id}`, phone: '', initials: id, tone: 'emerald', labelIds: [7], messages: [],
  profile: { kind: 'unknown' }, preview: '', time: '', unread: 0, markedUnread: false, pinned: false, muted: false, hasMessages: true, ...values,
}) as unknown as ZaloConversation;
const labels: ZaloLabel[] = [
  { accountId: 'account-a', accountName: 'Zalo A', labelId: 7, name: 'Sale A', color: '#ff0000' },
  { accountId: 'account-b', accountName: 'Zalo B', labelId: 7, name: 'Sale B', color: '#0000ff' },
];
const allActions = (): Required<ConversationActions> => ({
  onTogglePin: vi.fn(), onToggleMute: vi.fn(), onToggleUnread: vi.fn(), onLinkCrm: vi.fn(), saleAction: { pending: false, toggle: vi.fn() },
});
type Props = React.ComponentProps<typeof ConversationList>;
function show(values: Partial<Props> = {}) {
  const props: Props = {
    conversations: [], totalCount: 0, activeId: '', filter: 'all', search: '', automationActive: 0, actions: {},
    onFilter: vi.fn(), onSearch: vi.fn(), onSelect: vi.fn(), onOpenNicks: vi.fn(), ...values,
  };
  return { props, ...render(<ConversationList {...props} />) };
}
const onPhone = () => vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('mở thêm liên hệ cuối danh bạ và hiển thị số đếm theo thẻ', () => {
  const rows = Array.from({ length: 101 }, (_, i) => conv(String(i), { hasMessages: false }));
  const { props } = show({ conversations: rows, totalCount: 105, filter: 'contacts', labels: countZaloLabels(labels, rows), onSelectLabel: vi.fn() });
  expect(screen.getByText('101 trong 105 cuộc chat')).toBeTruthy();
  expect(screen.queryByText('Khách 100')).toBeNull();
  fireEvent.click(screen.getByText(/Xem thêm/));
  fireEvent.click(screen.getByText('Khách 100'));
  expect(props.onSelect).toHaveBeenCalledWith('100');
  // Đang có hơn trăm dòng: tìm theo chữ, đừng theo vai trò, kẻo máy chậm phải tính tên của từng nút trong mọi dòng.
  fireEvent.click(screen.getByText('Phân loại'));
  const row = screen.getByText('Sale A').closest('button')!;
  expect(within(row).getByText('101')).toBeTruthy();
  expect(within(row).getByText('Zalo A')).toBeTruthy();
  fireEvent.click(row);
  expect(props.onSelectLabel).toHaveBeenCalledWith(zaloLabelKey(labels[0]!));
});

it('mở được danh bạ khi nick có toàn liên hệ chưa nhắn', () => {
  const { props } = show({ totalCount: 5 });
  fireEvent.click(screen.getByRole('button', { name: 'Xem danh bạ' }));
  expect(props.onFilter).toHaveBeenCalledWith('contacts');
});

describe('không nói sai khi chưa đọc được dữ liệu', () => {
  it('đang tải lần đầu thì không nói «chưa có trò chuyện» và không hiện số 0', () => {
    const { container } = show({ loading: true, filter: 'unread' });
    expect(screen.getByRole('status', { name: 'Đang tải trò chuyện' })).toBeTruthy();
    expect(container.textContent).not.toMatch(/Chưa có|Không thấy|0 trong/);
  });

  it('tải lỗi mà chưa có dòng nào thì chỉ còn băng báo lỗi', () => {
    const { container } = show({ failed: true, notices: <p>Chưa tải được trò chuyện</p> });
    expect(screen.getByText('Chưa tải được trò chuyện')).toBeTruthy();
    expect(container.textContent).not.toContain('Chưa có trò chuyện nào');
  });

  it('lọc không ra ai thì có lối bỏ lọc', () => {
    const { props } = show({ totalCount: 8, search: '999' });
    fireEvent.click(screen.getByRole('button', { name: 'Bỏ lọc' }));
    expect(props.onFilter).toHaveBeenCalledWith('all');
  });
});

it('dòng xem trước ghi «Bạn:» khi tin cuối do mình gửi, bỏ ngoặc vuông của ảnh và tệp', () => {
  show({ conversations: [
    conv('A', { preview: 'Dạ còn phòng ạ', lastFromMe: true }), conv('B', { preview: '[Hình ảnh]', unread: 3 }), conv('C', { preview: '[Q7] còn phòng', markedUnread: true }),
  ], totalCount: 3 });
  expect(screen.getByText('Bạn: Dạ còn phòng ạ')).toBeTruthy();
  expect(screen.getByText('Hình ảnh')).toBeTruthy();
  expect(screen.getByText('[Q7] còn phòng')).toBeTruthy();
  expect(screen.getByText('tin chưa đọc', { exact: false })).toBeTruthy();
  expect(screen.getAllByText('Chưa đọc')).toHaveLength(2); // nút lọc và chấm của dòng C
});

describe('menu của một dòng', () => {
  it('chuột phải mở menu, chạm thường vẫn là mở cuộc chat', () => {
    const actions = allActions();
    const { props } = show({ conversations: [conv('A')], totalCount: 1, actions });
    const row = screen.getByText('Khách A').closest('button')!;
    fireEvent.contextMenu(row, { clientX: 40, clientY: 60 });
    fireEvent.click(screen.getByRole('button', { name: 'Ghim lên đầu' }));
    expect(actions.onTogglePin).toHaveBeenCalledWith(props.conversations[0]);
    expect(props.onSelect).not.toHaveBeenCalled();
    fireEvent.click(row);
    expect(props.onSelect).toHaveBeenCalledWith('A');
  });

  it('nhóm có dòng nhóm sale và không gắn hồ sơ; người thì ngược lại', () => {
    show({ conversations: [conv('A'), conv('G', { isGroup: true, name: 'Nhóm sale Q7' })], totalCount: 2, actions: allActions() });
    fireEvent.click(screen.getByRole('button', { name: 'Việc với cuộc chat Khách A' }));
    expect(screen.getByRole('button', { name: 'Gắn hồ sơ khách' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Đánh dấu nhóm sale' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Tắt thông báo' }));
    fireEvent.click(screen.getByRole('button', { name: 'Việc với cuộc chat Nhóm sale Q7' }));
    expect(screen.getByRole('button', { name: 'Đánh dấu nhóm sale' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Gắn hồ sơ khách' })).toBeNull();
  });

  it('không có quyền nào thì không có nút ba chấm', () => {
    show({ conversations: [conv('A')], totalCount: 1 });
    expect(screen.queryByRole('button', { name: /^Việc với cuộc chat/ })).toBeNull();
  });
});

describe('điện thoại', () => {
  it('có lối về trang chủ; menu «Thêm» chỉ có việc được giao quyền', () => {
    onPhone();
    const onLeave = vi.fn(), onBroadcast = vi.fn();
    show({ conversations: [conv('A')], totalCount: 1, onLeave, onBroadcast, automationActive: 2, nicks: { text: '2 nick đang nối', color: 'green' } });
    fireEvent.click(screen.getByRole('button', { name: 'Về trang chủ' }));
    expect(onLeave).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Thêm' }));
    expect(screen.queryByRole('button', { name: /Tự động hoá/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Quản lý mẫu tin/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Gửi hàng loạt' }));
    expect(onBroadcast).toHaveBeenCalled();
  });
});
