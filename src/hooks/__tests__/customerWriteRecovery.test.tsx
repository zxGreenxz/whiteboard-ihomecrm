// @vitest-environment jsdom
// Đợt 8 (luật 5), nhóm khách: sửa / xoá khách ghi lặp lại được nên không giữ dấu «chờ đối chiếu» nào. Mỗi thao tác chịu
// ba kiểu sự cố: lệnh không tới máy chủ, tới mà mất phản hồi, và dấu bản trước còn nằm trong trình duyệt.
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeRecordServer, seedLegacyPending, pendingKeys, type FakeRecordServer } from './fakeRecordServer';
import { RepeatableWriteUnknownError } from '@/lib/financialWorkflowError';

const io = vi.hoisted(() => ({ server: undefined as unknown as FakeRecordServer }));
vi.mock('@tanstack/react-query', () => ({ useMutation: (config: unknown) => config, useQuery: (config: unknown) => config, useQueryClient: () => ({ invalidateQueries: vi.fn() }) }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { from: (table: string) => io.server.from(table), get rpc() { return io.server.rpc; } } }));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ selectedOrganizationId: 'org-a' }) }));
vi.mock('@/lib/authSession', () => ({ getSessionUser: async () => ({ id: 'actor' }) }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));

import { useDeleteCustomer, useUpdateCustomer } from '../useCustomers';

type Row = Record<string, unknown>;
type MutationFn<I, O = Row> = (input: I) => Promise<O>;
const mutationOf = <I, O = Row>(hook: { current: unknown }) => (hook.current as { mutationFn: MutationFn<I, O> }).mutationFn;

const TEN_MINUTES_AGO = () => new Date(Date.now() - 10 * 60_000);
const marker = (namespace: string, organizationId: string, id: string) => seedLegacyPending({ namespace, userId: 'actor', organizationId, businessKey: id }, TEN_MINUTES_AGO());
const rowOf = (table: string, id: string) => (io.server.rows[table] ?? []).find(row => row.id === id);

beforeEach(() => {
  io.server = fakeRecordServer();
  localStorage.clear();
  localStorage.setItem('ihomecrm.selectedOrganizationId', 'org-a');
  io.server.rows.customers = [{ id: 'c1', organization_id: 'org-a', user_id: 'actor', full_name: 'An', phone: '0900000001', deleted_at: null }];
  io.server.rows.vehicles = [{ id: 'v-old', organization_id: 'org-a', customer_id: 'c1', vehicle_type: 'MOTORBIKE', vehicle_name: 'Wave', color: null, license_plate: '59A1-111.11', deleted_at: null }];
  io.server.rows.contract_customers = [];
  io.server.rows.contracts = [];
  // Thân hàm production (md5 6ace1f95…): chỉ xoá khách còn sống (khoá dòng `deleted_at IS NULL`); khách đã xoá hoặc không
  // có quyền đều trả 42501 «Customer not found or not authorized».
  io.server.rpcHandlers.soft_delete_customer = args => {
    const row = io.server.rows.customers.find(item => item.id === args.p_customer_id && !item.deleted_at);
    if (!row || row.locked) return { data: null, error: { code: '42501', message: 'Customer not found or not authorized' } };
    row.deleted_at = new Date().toISOString();
    return { data: null, error: null };
  };
});

describe('sửa khách (customer-update)', () => {
  const save = () => mutationOf<{ id: string; data: Row }, { customer: Row; vehicleError?: { outcome: string } }>(renderHook(() => useUpdateCustomer()).result);

  it('lệnh không tới máy chủ: báo rõ, không dấu, bấm lại ghi được', async () => {
    const mutate = save();
    io.server.failNext('customers', 'update', 'drop-before');
    await expect(mutate({ id: 'c1', data: { full_name: 'An Mới' } })).rejects.toBeInstanceOf(RepeatableWriteUnknownError);
    expect(pendingKeys()).toEqual([]);
    expect(rowOf('customers', 'c1')?.full_name).toBe('An');
    const result = await mutate({ id: 'c1', data: { full_name: 'An Mới' } });
    expect(result.customer.full_name).toBe('An Mới');
    expect(rowOf('customers', 'c1')?.full_name).toBe('An Mới');
  });

  it('tới nhưng mất phản hồi: bấm lại ghi lại đúng nội dung đó, một khách', async () => {
    const mutate = save();
    io.server.failNext('customers', 'update', 'drop-after');
    await expect(mutate({ id: 'c1', data: { full_name: 'An Mới' } })).rejects.toMatchObject({ outcome: 'unknown', message: expect.stringContaining('Bấm lại') });
    expect(pendingKeys()).toEqual([]);
    await expect(mutate({ id: 'c1', data: { full_name: 'An Mới' } })).resolves.toMatchObject({ customer: { id: 'c1', full_name: 'An Mới' } });
    expect(io.server.rows.customers).toHaveLength(1);
  });

  it('xe vừa thêm mà mất phản hồi: lưu lại cùng form nhận xe đó theo biển số, không tạo trùng, không xoá rồi tạo lại', async () => {
    const mutate = save();
    const kept = { id: 'v-old', vehicle_type: 'MOTORBIKE', vehicle_name: 'Wave', color: '', license_plate: '59A1-111.11' };
    const added = { vehicle_type: 'CAR', vehicle_name: 'Vios', color: 'Trắng', license_plate: '51F-222.22' };
    io.server.failNext('vehicles', 'insert', 'drop-after');
    const first = await mutate({ id: 'c1', data: { full_name: 'An', vehicles: [kept, added] } });
    // Khách đã cập nhật; xe chưa xác nhận xong: báo, cho lưu lại, không dấu.
    expect(first).toMatchObject({ customer: { id: 'c1' }, vehicleError: { outcome: 'partial' } });
    expect(pendingKeys()).toEqual([]);
    // Người dùng gõ lại biển số khác cách viết (hoa thường, dấu cách) rồi lưu lại.
    const second = await mutate({ id: 'c1', data: { full_name: 'An', vehicles: [kept, { ...added, license_plate: '51f 22222' }] } });
    expect(second).not.toHaveProperty('vehicleError');
    expect(io.server.inserts.filter(item => item.table === 'vehicles')).toHaveLength(1);
    expect(io.server.rows.vehicles).toHaveLength(2);
    expect(io.server.rows.vehicles.every(row => !row.deleted_at)).toBe(true);
    const car = io.server.rows.vehicles.find(row => row.id !== 'v-old');
    expect(car).toMatchObject({ customer_id: 'c1', vehicle_type: 'CAR', organization_id: 'org-a', license_plate: '51f 22222' });
  });

  it('gỡ xe cũ: xe khác biển số vẫn bị gỡ như trước; xe mới chưa có thì thêm', async () => {
    const mutate = save();
    await mutate({ id: 'c1', data: { full_name: 'An', vehicles: [{ vehicle_type: 'CAR', vehicle_name: 'Vios', color: '', license_plate: '51F-333.33' }] } });
    expect(rowOf('vehicles', 'v-old')?.deleted_at).toEqual(expect.any(String));
    expect(io.server.rows.vehicles.filter(row => !row.deleted_at)).toHaveLength(1);
  });

  it('dấu bản trước của đúng khách (≥ 10 phút) không chặn; lưu xong dấu được gỡ', async () => {
    marker('customer-update', 'org-a', 'c1');
    await expect(save()({ id: 'c1', data: { full_name: 'An Mới' } })).resolves.toMatchObject({ customer: { full_name: 'An Mới' } });
    expect(pendingKeys()).toEqual([]);
  });

  it('khớp 0 dòng (RLS không cho sửa): từ chối rõ, không phải «chưa rõ»', async () => {
    io.server.writable.customers = () => false;
    const error = await save()({ id: 'c1', data: { full_name: 'An Mới' } }).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: 'PGRST116' });
    expect(error).not.toBeInstanceOf(RepeatableWriteUnknownError);
    expect(pendingKeys()).toEqual([]);
  });
});

describe('xoá khách (customer-delete)', () => {
  const remove = () => mutationOf<string, Row>(renderHook(() => useDeleteCustomer()).result);
  const deleteCalls = () => io.server.rpcCalls.filter(call => call.name === 'soft_delete_customer').length;

  it('lệnh không tới máy chủ: báo rõ, không dấu, bấm lại xoá được', async () => {
    const mutate = remove();
    io.server.failNext('soft_delete_customer', 'rpc', 'drop-before');
    await expect(mutate('c1')).rejects.toBeInstanceOf(RepeatableWriteUnknownError);
    expect(pendingKeys()).toEqual([]);
    expect(rowOf('customers', 'c1')?.deleted_at).toBeNull();
    await expect(mutate('c1')).resolves.toMatchObject({ id: 'c1' });
    expect(rowOf('customers', 'c1')?.deleted_at).toEqual(expect.any(String));
  });

  it('tới nhưng mất phản hồi: bấm lại đọc thấy đã xoá, báo thành công, không gọi xoá lần hai', async () => {
    const mutate = remove();
    io.server.failNext('soft_delete_customer', 'rpc', 'drop-after');
    await expect(mutate('c1')).rejects.toBeInstanceOf(RepeatableWriteUnknownError);
    const deletedAt = rowOf('customers', 'c1')?.deleted_at;
    expect(deletedAt).toEqual(expect.any(String));
    await expect(mutate('c1')).resolves.toMatchObject({ id: 'c1', alreadyDeleted: true });
    expect(deleteCalls()).toBe(1);
    expect(rowOf('customers', 'c1')?.deleted_at).toBe(deletedAt);
  });

  it('hàm báo 42501 vì khách vừa bị xoá (tab khác, lần gửi trước): đọc lại thấy đã xoá ⇒ thành công', async () => {
    io.server.rpcHandlers.soft_delete_customer = () => {
      io.server.rows.customers[0].deleted_at = '2026-11-26T01:00:00.000Z';
      return { data: null, error: { code: '42501', message: 'Customer not found or not authorized' } };
    };
    await expect(remove()('c1')).resolves.toMatchObject({ id: 'c1', alreadyDeleted: true });
  });

  it('không có quyền (khách còn nguyên): từ chối rõ, không phải «chưa rõ»', async () => {
    io.server.rows.customers[0].locked = true;
    const error = await remove()('c1').catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: '42501' });
    expect(error).not.toBeInstanceOf(RepeatableWriteUnknownError);
    expect(rowOf('customers', 'c1')?.deleted_at).toBeNull();
    expect(pendingKeys()).toEqual([]);
  });

  it('khách còn hợp đồng hiệu lực: dừng trước lệnh xoá', async () => {
    io.server.rows.contract_customers = [{ id: 'cc1', contract_id: 'k1', customer_id: 'c1' }];
    io.server.rows.contracts = [{ id: 'k1', status: 'ACTIVE', deleted_at: null }];
    await expect(remove()('c1')).rejects.toThrow('Không thể xoá khách hàng');
    expect(deleteCalls()).toBe(0);
  });

  it('dấu bản trước của đúng khách (≥ 10 phút) không chặn; xoá xong dấu được gỡ', async () => {
    marker('customer-delete', 'org-a', 'c1');
    await expect(remove()('c1')).resolves.toMatchObject({ id: 'c1' });
    expect(rowOf('customers', 'c1')?.deleted_at).toEqual(expect.any(String));
    expect(pendingKeys()).toEqual([]);
  });
});
