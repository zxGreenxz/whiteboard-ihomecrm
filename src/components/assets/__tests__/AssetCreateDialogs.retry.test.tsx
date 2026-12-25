// @vitest-environment jsdom
// Đợt 9 (luật 5): ba hộp TẠO tài sản / di chuyển / bảo trì không còn tự khoá sau một kết quả chưa rõ.
// Hook thật + máy chủ giả: lần gửi đầu tới máy chủ nhưng mất phản hồi ⇒ hộp báo rõ, nút vẫn bấm được; bấm lại gửi ĐÚNG mã
// cũ nên máy chủ chỉ có một bản ghi, hộp đóng như lưu thành công.
import * as ReactQuery from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeRecordServer, type FakeRecordServer } from '@/hooks/__tests__/fakeRecordServer';

const io = vi.hoisted(() => ({ server: undefined as unknown as FakeRecordServer }));
const list = (data: unknown[]) => ({ data, isLoading: false, isError: false, isPending: false, refetch: vi.fn() });
vi.mock('@/integrations/supabase/client', () => ({ supabase: { from: (table: string) => io.server.from(table) } }));
vi.mock('@/hooks/useMyPermissions', () => ({ useMyPermissions: () => ({ data: { __superadmin: true } }) }));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ selectedOrganizationId: 'org-a' }) }));
vi.mock('@/lib/authSession', () => ({ getSessionUser: async () => ({ id: 'actor' }) }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));
vi.mock('@/hooks/useBuildings', () => ({ useBuildings: () => list([]) }));
vi.mock('@/hooks/useRooms', () => ({ useRooms: () => list(['1', '2', '3'].map(n => ({ id: 'phong-' + n, organization_id: 'org-a', name: 'P' + n, building: { name: 'Toà A' } }))) }));
vi.mock('@/hooks/useAssets', async original => ({
  ...await original<typeof import('@/hooks/useAssets')>(),
  useAssets: () => list([{ id: 'ts-1', organization_id: 'org-a', name: 'Ghế', code: null, room: { name: 'P1' }, room_id: 'phong-1', quantity: 1 }]),
}));
vi.mock('@/components/ui/select', () => ({
  Select: (p: { children: ReactNode; value: string; onValueChange: (value: string) => void }) => <select value={p.value ?? ''} onChange={e => p.onValueChange(e.target.value)}><option value="" />{p.children}</select>,
  SelectTrigger: () => null, SelectValue: () => null,
  SelectContent: (p: { children: ReactNode }) => <>{p.children}</>,
  SelectItem: (p: { value: string; children: ReactNode }) => <option value={p.value}>{p.children}</option>,
}));
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });

import { forgetUnconfirmedCreates } from '@/lib/clientRecordCreate';
import { CreateAssetDialog } from '../CreateAssetDialog';
import { AssetMovementDialog } from '../AssetMovementDialog';
import { AssetMaintenanceDialog } from '../AssetMaintenanceDialog';

const rows = (table: string) => io.server.rows[table] ?? [];
const sentIds = (table: string) => io.server.inserts.filter(item => item.table === table).map(item => (item.payload as Record<string, unknown>).id);
const withClient = (ui: ReactNode) => <ReactQuery.QueryClientProvider client={new ReactQuery.QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</ReactQuery.QueryClientProvider>;
const combo = (index: number) => screen.getAllByRole('combobox')[index] as HTMLSelectElement;

beforeEach(() => {
  io.server = fakeRecordServer();
  io.server.rows.asset_categories = [{ id: 'cat-1', name: 'Bàn ghế', organization_id: 'org-a' }];
  io.server.rows.profiles = [{ id: 'actor', full_name: 'Người tạo' }];
  forgetUnconfirmedCreates();
  localStorage.clear();
  localStorage.setItem('ihomecrm.selectedOrganizationId', 'org-a');
});
afterEach(cleanup);

interface Case { table: string; button: string; mount: (close: () => void) => ReactNode; fill: () => Promise<void> }
const CASES: Array<[string, Case]> = [
  ['tạo tài sản', {
    table: 'assets', button: 'Tạo tài sản',
    mount: close => <CreateAssetDialog open onOpenChange={close} />,
    fill: async () => {
      await screen.findByRole('option', { name: 'Bàn ghế' });
      fireEvent.change(screen.getByLabelText('Tên tài sản *'), { target: { value: 'Ghế xoay' } });
      fireEvent.change(combo(0), { target: { value: 'cat-1' } });
    },
  }],
  ['ghi di chuyển tài sản', {
    table: 'asset_movements', button: 'Ghi nhận di chuyển',
    mount: close => <AssetMovementDialog open onOpenChange={close} />,
    fill: async () => {
      fireEvent.change(combo(0), { target: { value: 'ts-1' } });
      fireEvent.change(combo(2), { target: { value: 'phong-2' } });
    },
  }],
  ['tạo phiếu bảo trì', {
    table: 'asset_maintenance', button: 'Tạo phiếu bảo trì',
    mount: close => <AssetMaintenanceDialog open onOpenChange={close} />,
    fill: async () => {
      await screen.findByRole('option', { name: 'Người tạo' });
      fireEvent.change(combo(0), { target: { value: 'ts-1' } });
      fireEvent.change(screen.getByLabelText('Mô tả công việc *'), { target: { value: 'Hỏng chân ghế' } });
    },
  }],
];

describe.each(CASES)('%s', (_label, item) => {
  it('mất phản hồi: hộp báo rõ, KHÔNG khoá nút; bấm lại gửi đúng mã cũ, một bản ghi, hộp đóng', async () => {
    const close = vi.fn();
    render(withClient(item.mount(close)));
    await item.fill();
    const submit = () => screen.getByRole('button', { name: item.button }) as HTMLButtonElement;
    await waitFor(() => expect(submit().disabled).toBe(false));
    // Lệnh tới máy chủ và đã ghi, phản hồi mất, đọc lại ngay cũng hỏng: kết quả chưa rõ.
    io.server.failNext(item.table, 'insert', 'drop-after');
    io.server.failNext(item.table, 'read', 'drop-before');
    fireEvent.click(submit());
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Bấm lại'));
    expect(close).not.toHaveBeenCalled();
    expect(rows(item.table)).toHaveLength(1);
    await waitFor(() => expect(submit().disabled).toBe(false));
    fireEvent.click(submit());
    await waitFor(() => expect(close).toHaveBeenCalledWith(false));
    expect(rows(item.table)).toHaveLength(1);
    expect(sentIds(item.table)).toHaveLength(2);
    expect(new Set(sentIds(item.table)).size).toBe(1);
  });
});

it('công ty chưa có loại tài sản nào vẫn tạo được món mới', async () => {
  io.server.rows.asset_categories = [];
  const close = vi.fn();
  render(withClient(<CreateAssetDialog open onOpenChange={close} />));
  const submit = () => screen.getByRole('button', { name: 'Tạo tài sản' }) as HTMLButtonElement;
  await waitFor(() => expect(submit().disabled).toBe(false));
  fireEvent.change(screen.getByLabelText('Tên tài sản *'), { target: { value: 'Ghế xoay' } });
  fireEvent.click(submit());
  await waitFor(() => expect(close).toHaveBeenCalledWith(false));
  expect(rows('assets')).toEqual([expect.objectContaining({ name: 'Ghế xoay', category_id: null })]);
});

it("giữ đúng mã và tên phòng đã chọn, chặn vượt lượng và trùng phòng", async () => {
  const close = vi.fn();
  render(withClient(<AssetMovementDialog open onOpenChange={close} />));
  const submit = () => fireEvent.click(screen.getByRole("button", { name: "Ghi nhận di chuyển" }));
  fireEvent.change(combo(0), { target: { value: "ts-1" } });
  expect(combo(1).value).toBe("phong-1");
  fireEvent.change(combo(2), { target: { value: "phong-1" } });
  submit();
  await screen.findByText(/Phòng đích phải khác/);
  fireEvent.change(combo(1), { target: { value: "phong-3" } });
  const quantity = screen.getByLabelText(/Số lượng/);
  fireEvent.change(quantity, { target: { value: "2" } });
  submit();
  await screen.findByText(/Tài sản này có tổng cộng/);
  expect(sentIds("asset_movements")).toHaveLength(0);
  fireEvent.change(quantity, { target: { value: "1" } });
  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
  try {
    submit();
    await waitFor(() => expect(confirm).toHaveBeenCalledWith(expect.stringContaining("P3")));
    expect(sentIds("asset_movements")).toHaveLength(0);
    submit();
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(2));
  } finally {
    confirm.mockRestore();
  }
  await waitFor(() => expect(close).toHaveBeenCalledWith(false));
  expect(rows("asset_movements")[0]).toMatchObject({
    from_room_id: "phong-3", from_location: "P3", to_room_id: "phong-1", to_location: "P1", quantity: 1,
  });
});
