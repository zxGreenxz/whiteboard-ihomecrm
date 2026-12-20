// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { PropsWithChildren } from 'react';
import { fakeRecordServer, type FakeRecordServer } from './fakeRecordServer';
import { historicalSupplierLabel, supplierUnavailable, useSuppliersList } from '../useSuppliersList';
import SuppliersPage from '@/pages/settings/categories/SuppliersPage';

const io = vi.hoisted(() => ({ server: undefined as unknown as FakeRecordServer, org: 'org-a' as string | null }));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ selectedOrganizationId: io.org }) }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { from: (table: string) => io.server.from(table) } }));
vi.mock('@/components/layout/MainLayout', () => ({ default: ({ children }: PropsWithChildren) => <>{children}</> }));

let client: QueryClient;
const wrapper = ({ children }: PropsWithChildren) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  io.server = fakeRecordServer();
  io.org = 'org-a';
  io.server.rows.suppliers = [
    { id: 's1', name: 'Đông Á', organization_id: 'org-a', deleted_at: null },
    { id: 's2', name: 'Ngừng hoạt động', organization_id: 'org-a', deleted_at: '2026-12-18' },
    { id: 's3', name: 'NCC khác', organization_id: 'org-b', deleted_at: null },
    { id: 's4', name: 'Thiếu công ty', organization_id: null, deleted_at: null },
  ];
});
afterEach(() => { cleanup(); client.clear(); });

it('chỉ hiện nhà cung cấp còn hoạt động, không dùng lại danh sách khi đổi công ty', async () => {
  const { result, rerender } = renderHook(() => useSuppliersList(), { wrapper });
  await waitFor(() => expect(result.current.data?.map(s => s.id)).toEqual(['s1']));
  io.org = 'org-b';
  rerender();
  expect(result.current.data).toBeUndefined();
  await waitFor(() => expect(result.current.data?.map(s => s.id)).toEqual(['s3']));
  io.org = null;
  rerender();
  expect(result.current.data).toBeUndefined();
  expect(result.current.fetchStatus).toBe('idle');
});

it('nạp đủ trang sau khi có trên 1.000 lựa chọn', async () => {
  io.server.rows.suppliers!.push(...Array.from({ length: 1001 }, (_, i) => ({
    id: 's-' + i, name: 'Tên ' + i, organization_id: 'org-a', deleted_at: null,
  })));
  const { result } = renderHook(() => useSuppliersList(), { wrapper });
  await waitFor(() => expect(result.current.data).toHaveLength(1002));
});

it('giữ tên cũ nhưng không cho gắn lại lựa chọn ngoài danh sách vào chứng từ khác', () => {
  const active = [{ id: 's1', name: 'Đông Á' }];
  const old = { id: 's2', name: 'Ngừng hoạt động' };
  expect(historicalSupplierLabel(active, 's2', 's2', old)).toContain(old.name);
  expect(historicalSupplierLabel(active, 's1', 's2', old)).toBeUndefined();
  expect(supplierUnavailable(active, 's2', 's2')).toBe(false);
  expect(supplierUnavailable(active, 's2')).toBe(true);
  expect(supplierUnavailable(active, 's2', 's1')).toBe(true);
  expect(supplierUnavailable(active, 's1', 's2')).toBe(false);
});

it('danh mục chỉ đọc, tra cứu không dấu và không hiện đối tác đã ngừng', async () => {
  render(<MemoryRouter><SuppliersPage /></MemoryRouter>, { wrapper });
  await screen.findByText('Đông Á');
  expect(screen.queryByText('Ngừng hoạt động')).toBeNull();
  expect(screen.queryByText('NCC khác')).toBeNull();
  expect(screen.queryByRole('button', { name: /Thêm|Tạo|Sửa|Xóa/ })).toBeNull();
  const input = screen.getByLabelText('Tìm nhà cung cấp');
  fireEvent.change(input, { target: { value: 'khác' } });
  expect(screen.queryByText('Đông Á')).toBeNull();
  fireEvent.change(input, { target: { value: 'dong a' } });
  expect(screen.getByText('Đông Á')).toBeTruthy();
  expect(io.server.inserts).toHaveLength(0);
});
