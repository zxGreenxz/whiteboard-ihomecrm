// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ZaloConversation, ZaloLabel } from '../types';

const m = vi.hoisted(() => ({ crm: {} as Record<string, unknown>, perms: {} as Record<string, unknown>, copy: vi.fn(), retry: vi.fn() }));
vi.mock('@/hooks/chat-zalo/useZaloCrmProfile', () => ({ useZaloCrmSummary: (conv: ZaloConversation) => (conv.customerId ? m.crm : { data: undefined, isError: false }) }));
vi.mock('@/hooks/useMyPermissions', () => ({ useMyPermissions: () => ({ data: m.perms }) }));
vi.mock('@/lib/clipboardFeedback', () => ({ copyTextWithFeedback: m.copy }));
import InfoPanel from '../InfoPanel';

const conv = {
  id: 'c1', accountId: 'nick-a', name: 'Đông - 103 - 32PVC', peerName: 'Đông Mẫu', initials: 'ĐM', tone: 'emerald', phone: '0900 000 000',
  labelIds: [7], profile: { kind: 'unknown', tags: [{ l: 'VIP' }], desc: 'Hay nhắn buổi tối' }, workBuilding: '32PVC', messages: [],
  pinned: true, muted: false, isGroup: false, isSalePartner: false,
} as unknown as ZaloConversation;
const rented = {
  data: {
    customer: { id: 'k1', full_name: 'Nguyễn Văn Đông', phone: '0911 111 111', status: 'RENTING', customer_type: 'INDIVIDUAL' },
    contract: { id: 'hd-1', contract_number: 'HD-MAU-1', status: 'ACTIVE', start_date: '2000-01-01', end_date: '2100-01-01', rent_price: 1000 },
    room: { id: 'p1', name: '103', floor: 1, building_name: '32PVC' },
  },
  isError: false, error: null, refetch: m.retry,
};
const labels: ZaloLabel[] = [
  { accountId: 'nick-a', accountName: 'Nick A', labelId: 7, name: 'Khách 32PVC', color: '#111' },
  { accountId: 'nick-b', accountName: 'Nick B', labelId: 7, name: 'Nhãn nick khác', color: '#222' },
];
const calls = { onTab: vi.fn(), onBack: vi.fn(), onSearch: vi.fn(), onHistory: vi.fn(), onTogglePin: vi.fn(), onToggleMute: vi.fn(), onLinkCrm: vi.fn(), onSendVacantRooms: vi.fn() };
const show = (props: Partial<Parameters<typeof InfoPanel>[0]> = {}) => render(
  <MemoryRouter><InfoPanel conv={conv} accountName="Nick A" labels={labels} tab="info" automation={<p>Việc tự động</p>} {...calls} {...props} /></MemoryRouter>,
);
const onPhone = () => vi.stubGlobal('matchMedia', (query: string) => ({
  matches: query.includes('767'), media: query, addEventListener: vi.fn(), removeEventListener: vi.fn(),
}));

beforeEach(() => { vi.clearAllMocks(); m.crm = { data: undefined, isError: false }; m.perms = { contracts: { view: true } }; });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('điện thoại: màn hồ sơ có nút về cuộc chat, không lẫn mục tự động hoá', () => {
  onPhone();
  show();
  expect(screen.getByRole('region', { name: 'Hồ sơ' })).toBeTruthy();
  expect(screen.queryByRole('tab')).toBeNull();
  expect(screen.queryByText('Việc tự động')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Về cuộc chat' }));
  expect(calls.onBack).toHaveBeenCalled();
});

it('máy tính: hai mục; chưa mở cuộc chat nào thì chỉ còn tự động hoá', () => {
  const ui = show();
  expect(screen.getByRole('tab', { name: 'Hồ sơ khách' }).getAttribute('aria-selected')).toBe('true');
  expect(screen.queryByText('Việc tự động')).toBeNull();
  fireEvent.click(screen.getByRole('tab', { name: 'Tự động hoá' }));
  expect(calls.onTab).toHaveBeenCalledWith('auto');
  ui.unmount();
  show({ conv: undefined });
  expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['Tự động hoá']);
  expect(screen.getByText('Việc tự động')).toBeTruthy();
});

it('tên tách khỏi phòng, đủ tên Zalo, toà theo nhãn, thẻ, mô tả và phân loại của đúng nick', () => {
  show();
  expect(screen.getByRole('heading', { name: 'Đông' })).toBeTruthy();
  expect(screen.getByText('103 - 32PVC')).toBeTruthy();
  for (const text of ['Đông Mẫu', '32PVC', 'VIP', 'Hay nhắn buổi tối', 'Nick A', 'Khách 32PVC']) expect(screen.getByText(text)).toBeTruthy();
  expect(screen.queryByText(/Nhãn nick khác/)).toBeNull();
});

it('nút nhanh: gọi, chép số, tìm tin, lịch sử; không có số và không có quyền xem lịch sử thì ẩn', () => {
  const ui = show();
  expect(screen.getByRole('link', { name: 'Gọi' }).getAttribute('href')).toBe('tel:0900000000');
  fireEvent.click(screen.getByRole('button', { name: 'Chép số' }));
  expect(m.copy).toHaveBeenCalledWith('0900000000', 'số điện thoại');
  fireEvent.click(screen.getByRole('button', { name: 'Tìm tin' }));
  fireEvent.click(screen.getByRole('button', { name: 'Lịch sử' }));
  expect(calls.onSearch).toHaveBeenCalled();
  expect(calls.onHistory).toHaveBeenCalled();
  ui.unmount();
  show({ conv: { ...conv, phone: '' }, onHistory: undefined });
  expect(screen.queryByText('Gọi')).toBeNull();
  expect(screen.queryByText('Chép số')).toBeNull();
  expect(screen.queryByText('Lịch sử')).toBeNull();
});

it('công tắc ghim, tắt thông báo và sale; không có quyền thì công tắc sale chỉ để xem', () => {
  const toggle = vi.fn();
  const ui = show({ saleAction: { toggle, pending: false } });
  const pin = screen.getByRole('switch', { name: 'Ghim lên đầu' });
  expect(pin.getAttribute('aria-checked')).toBe('true');
  fireEvent.click(pin);
  fireEvent.click(screen.getByRole('switch', { name: 'Tắt thông báo' }));
  fireEvent.click(screen.getByRole('switch', { name: /Sale, môi giới/ }));
  expect(calls.onTogglePin).toHaveBeenCalled();
  expect(calls.onToggleMute).toHaveBeenCalled();
  expect(toggle).toHaveBeenCalledWith(conv);
  ui.unmount();
  show({ saleAction: undefined, onTogglePin: undefined, onToggleMute: undefined });
  expect(screen.getAllByRole('switch')).toHaveLength(1);
  expect(screen.getByRole('switch').hasAttribute('disabled')).toBe(true);
});

it('chưa gắn hồ sơ thì mời gắn; nick không được gắn thì chỉ báo là chưa có', () => {
  const ui = show();
  fireEvent.click(screen.getByRole('button', { name: 'Gắn hồ sơ' }));
  expect(calls.onLinkCrm).toHaveBeenCalledWith(conv);
  ui.unmount();
  show({ onLinkCrm: undefined });
  expect(screen.getByText('Chưa có hồ sơ khách')).toBeTruthy();
  expect(screen.queryByText('Gắn hồ sơ')).toBeNull();
});

it('đã gắn: thẻ hợp đồng đọc từ CRM, không nói tới công nợ, mở đúng hợp đồng, đổi hoặc tháo được', () => {
  m.crm = rented;
  const linked = { ...conv, customerId: 'k1' };
  const ui = show({ conv: linked });
  for (const text of ['Đang ở', 'Nguyễn Văn Đông', '0911 111 111', '103, tầng 1, toà 32PVC', '1.000 đ/tháng', 'HD-MAU-1', '01/01/2000']) expect(screen.getByText(text)).toBeTruthy();
  expect(screen.queryByText(/nợ/i)).toBeNull();
  expect(screen.queryByText('INDIVIDUAL')).toBeNull();
  expect(screen.getByRole('link', { name: 'Mở hợp đồng' }).getAttribute('href')).toBe('/contracts/hd-1');
  fireEvent.click(screen.getByRole('button', { name: 'Đổi hoặc tháo hồ sơ' }));
  expect(calls.onLinkCrm).toHaveBeenCalledWith(linked);
  ui.unmount();
  m.perms = { contracts: { view: false } };
  show({ conv: linked });
  expect(screen.queryByText('Mở hợp đồng')).toBeNull();
});

it('chưa tải được hồ sơ thì báo lỗi kèm thử lại, không ghi nhầm là chưa có hồ sơ', () => {
  m.crm = { data: undefined, isError: true, error: new Error('private sql'), refetch: m.retry };
  show({ conv: { ...conv, customerId: 'k1' } });
  const alert = screen.getByRole('alert');
  expect(alert.textContent).toContain('Chưa tải được hồ sơ khách');
  expect(alert.textContent).not.toContain('private sql');
  expect(screen.queryByText('Chưa có hồ sơ khách')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
  expect(m.retry).toHaveBeenCalled();
});

it('môi giới và nhóm sale gửi được phòng trống; thiếu quyền gửi thì không có nút', () => {
  const broker = { ...conv, isSalePartner: true, profile: { kind: 'broker', company: 'Nhà Mẫu', rooms: '2 khách', stats: [{ label: 'Khách đã dẫn', value: '5' }] } } as ZaloConversation;
  const ui = show({ conv: broker });
  expect(screen.getByRole('tab', { name: 'Hồ sơ môi giới' })).toBeTruthy();
  for (const text of ['Nhà Mẫu', '2 khách', 'Khách đã dẫn', '5']) expect(screen.getByText(text)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Gửi phòng trống' }));
  expect(calls.onSendVacantRooms).toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Gắn hồ sơ khách' }));
  expect(calls.onLinkCrm).toHaveBeenCalledWith(broker);
  ui.unmount();
  show({ conv: { ...broker, isGroup: true, profile: { kind: 'unknown', members: 38 } }, onSendVacantRooms: undefined });
  expect(screen.getByText('Nhóm sale, 38 người')).toBeTruthy();
  expect(screen.queryByText('Gửi phòng trống')).toBeNull();
});
