// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import AccountSwitcher from '../AccountSwitcher';
import type { AccountStatus } from '../types';

vi.mock('@/components/ui/popover', () => ({
  Popover: ({ children }: {children: React.ReactNode}) => children,
  PopoverTrigger: ({ children }: {children: React.ReactNode}) => children,
  PopoverContent: ({ children }: {children: React.ReactNode}) => children,
}));
afterEach(cleanup);
const show = (onDisconnect?: (id: string) => Promise<boolean>, showAssignment = false) => {
  const states: AccountStatus[] = ['connected','waiting_scan','error','disconnected'];
  const accounts = states.map((status,i) => ({id:'nick-00000'+i,name:'Tên trùng',status,kind:'personal' as const}));
  render(<MemoryRouter><AccountSwitcher {...{accounts,onDisconnect,showAssignment}} selectedIds={[]} onOnly={vi.fn()}
    onToggle={vi.fn()} onAll={vi.fn()} onConnectNew={vi.fn()} onReconnect={vi.fn()} /></MemoryRouter>);
};
it('gỡ đúng nick trùng tên, giữ xác nhận riêng khi nick chờ QR hoặc lỗi', async () => {
  const remove=vi.fn().mockResolvedValue(true);
  show(remove,true);
  expect(screen.getByRole('link').getAttribute('href')).toBe('/my-day/ai?tab=settings');
  expect(screen.getAllByText('Gỡ')).toHaveLength(3);
  fireEvent.click(screen.getByLabelText('Gỡ Tên trùng 000001'));
  fireEvent.click(screen.getByText('Huỷ'));
  expect(remove).not.toHaveBeenCalled();
  fireEvent.click(screen.getByLabelText('Gỡ Tên trùng 000002'));
  fireEvent.click(screen.getByText('Gỡ kết nối'));
  expect(await screen.findByText(/Đã gỡ kết nối/)).toBeTruthy();
  expect(remove.mock.calls).toEqual([['nick-000002']]);
});
it('không có quyền và không có phân công thì chỉ lọc, vẫn xem lịch sử nick ngắt', () => {
  show();
  expect(screen.queryByRole('link')).toBeNull();
  expect(screen.queryByText('Gỡ')).toBeNull();
  expect(screen.queryByText('Chưa kết nối')).toBeNull();
  fireEvent.click(screen.getByText(/Xem nick đã ngắt/));
  expect(screen.getByText('Chưa kết nối')).toBeTruthy();
});
it('không báo đã gỡ khi chưa đọc lại được trạng thái', async () => {
  show(vi.fn().mockResolvedValue(false));
  fireEvent.click(screen.getByLabelText('Gỡ Tên trùng 000000'));
  fireEvent.click(screen.getByText('Gỡ kết nối'));
  expect(await screen.findByText(/Chưa xác nhận/)).toBeTruthy();
  expect(screen.queryByText(/Đã gỡ/)).toBeNull();
});
