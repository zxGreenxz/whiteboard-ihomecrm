// @vitest-environment jsdom
// Đợt 4: tạo khách không còn khoá chung. Mỗi lần tạo mang mã khách do trình duyệt sinh; gửi lại dùng đúng mã đó nên
// máy chủ (khoá chính) không cho ra khách thứ hai. Một lần kẹt chỉ liên quan đúng khách đó.
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeRecordServer, pendingKeys, seedLegacyPending, type FakeRecordServer } from './fakeRecordServer';

const io = vi.hoisted(() => ({ server: undefined as unknown as FakeRecordServer }));
vi.mock('@tanstack/react-query', () => ({ useMutation: (config: unknown) => config, useQuery: (config: unknown) => config, useQueryClient: () => ({ invalidateQueries: vi.fn(), setQueryData: vi.fn() }) }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { from: (table: string) => io.server.from(table) } }));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ selectedOrganizationId: 'org-a' }) }));
vi.mock('@/lib/authSession', () => ({ getSessionUser: async () => ({ id: 'actor' }) }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));

import { recordWriteBlocked, recordWriteMessage } from '@/lib/recordWriteOutcome';
import { useCreateCustomer } from '../useCustomers';

// Bộ nhớ «lần tạo chưa rõ kết quả» sống theo tab; mỗi test bắt đầu sạch. Nạp động để tệp test chạy được cả trên
// mã trước đợt 4 (chưa có module này) khi kiểm test đỏ trước khi sửa.
const memoryModule = '@/lib/clientRecordCreate';
async function forgetMemory() {
  const memory = await import(/* @vite-ignore */ memoryModule).catch(() => null) as { forgetUnconfirmedCreates?: () => void } | null;
  memory?.forgetUnconfirmedCreates?.();
}

type CreateFn = (input: Record<string, unknown>) => Promise<{ customer: { id: string; full_name?: string }; vehicleError?: unknown; replayed?: boolean }>;
const create = (): CreateFn => {
  const { result } = renderHook(() => useCreateCustomer());
  return (result.current as unknown as { mutationFn: CreateFn }).mutationFn;
};
const an = { full_name: 'Khách An', phone: '0900000001' };
const binh = { full_name: 'Khách Bình', phone: '0900000002' };
const customerInserts = () => io.server.inserts.filter(item => item.table === 'customers').map(item => item.payload as Record<string, unknown>);

beforeEach(async () => {
  io.server = fakeRecordServer();
  localStorage.clear();
  localStorage.setItem('ihomecrm.selectedOrganizationId', 'org-a');
  await forgetMemory();
});

describe('tạo khách: lệnh không tới máy chủ', () => {
  it('lần đầu báo chưa xác nhận; bấm lại gửi ĐÚNG mã cũ và chỉ ra một khách, không để dấu nào', async () => {
    const mutate = create();
    io.server.failNext('customers', 'insert', 'drop-before');
    io.server.failNext('customers', 'read', 'drop-before');
    await expect(mutate(an)).rejects.toMatchObject({ outcome: 'unknown' });
    expect(pendingKeys()).toEqual([]);
    const result = await mutate(an);
    expect(result.customer.full_name).toBe('Khách An');
    const [first, second] = customerInserts();
    expect(typeof first.id).toBe('string');
    expect(second.id).toBe(first.id);
    expect(io.server.rows.customers).toHaveLength(1);
    expect(pendingKeys()).toEqual([]);
  });

  // 28/12/2026 (thử trên Chrome): câu báo dặn bấm lưu lại mà form khoá luôn nút Lưu. Người dùng phải tải lại trang, và tải
  // lại là quên mã đã gửi nên lần nhập sau có thể tạo khách thứ hai.
  it('kết quả chưa rõ không khoá form: gửi lại là an toàn nên nút Lưu phải còn bấm được', async () => {
    io.server.failNext('customers', 'insert', 'drop-after');
    io.server.failNext('customers', 'read', 'drop-before');
    const error = await create()(an).catch((reason: unknown) => reason);
    expect(error).toMatchObject({ outcome: 'unknown', completed: [{ id: customerInserts()[0].id }] });
    expect(recordWriteBlocked(error)).toBe(false);
    expect(recordWriteMessage(error, 'lưu khách hàng')).toMatch(/Chưa xác nhận được kết quả tạo khách hàng\. Bấm lại/);
  });

  it('đóng rồi mở lại hộp (hook mới) vẫn gửi lại cùng mã cho cùng khách', async () => {
    io.server.failNext('customers', 'insert', 'drop-before');
    io.server.failNext('customers', 'read', 'drop-before');
    await expect(create()(an)).rejects.toMatchObject({ outcome: 'unknown' });
    await create()(an);
    const [first, second] = customerInserts();
    expect(second.id).toBe(first.id);
    expect(io.server.rows.customers).toHaveLength(1);
  });
});

describe('tạo khách: lệnh tới nhưng mất phản hồi', () => {
  it('đọc lại đúng mã ngay trong lượt đó: khách đã có thì báo đã tạo, không gửi lần hai', async () => {
    io.server.failNext('customers', 'insert', 'drop-after');
    const result = await create()(an);
    expect(result.customer.full_name).toBe('Khách An');
    expect(customerInserts()).toHaveLength(1);
    expect(io.server.rows.customers).toHaveLength(1);
  });

  it('đọc lại cũng hỏng: bấm lại gặp trùng mã, đọc đúng mã rồi trả khách lần trước, vẫn một khách', async () => {
    const mutate = create();
    io.server.failNext('customers', 'insert', 'drop-after');
    io.server.failNext('customers', 'read', 'drop-before');
    await expect(mutate(an)).rejects.toMatchObject({ outcome: 'unknown' });
    const result = await mutate(an);
    expect(result.customer.id).toBe(customerInserts()[0].id);
    expect(result.replayed).toBe(true);
    expect(io.server.rows.customers).toHaveLength(1);
  });

  it('sửa thông tin giữa hai lần: không tạo khách thứ hai, báo khách lần trước kèm mã', async () => {
    const mutate = create();
    io.server.failNext('customers', 'insert', 'drop-after');
    io.server.failNext('customers', 'read', 'drop-before');
    await expect(mutate(an)).rejects.toMatchObject({ outcome: 'unknown' });
    const firstId = String(customerInserts()[0].id);
    await expect(mutate({ ...an, full_name: 'Khách An Nguyễn' })).rejects.toMatchObject({ outcome: 'failure', message: expect.stringContaining(firstId) });
    expect(io.server.rows.customers).toHaveLength(1);
    // Đã báo xong: lần bấm sau là lượt mới của người dùng.
    await mutate({ ...an, full_name: 'Khách An Nguyễn' });
    expect(io.server.rows.customers).toHaveLength(2);
  });
});

// 28/12/2026: nút Lưu không còn khoá khi chưa rõ kết quả, nên người dùng có thể sửa địa chỉ, ngày sinh… rồi bấm lại.
describe('tạo khách: sửa ô khác tên và SĐT giữa hai lần bấm', () => {
  const cu = { ...an, permanent_address: 'Số 1 đường Mẫu' };
  const moi = { ...an, permanent_address: 'Số 2 đường Mẫu' };

  it('lần trước đã ghi: báo khách đã tạo với thông tin lúc đó, không báo đã lưu khi địa chỉ mới chưa được ghi', async () => {
    const mutate = create();
    io.server.failNext('customers', 'insert', 'drop-after');
    io.server.failNext('customers', 'read', 'drop-before');
    await expect(mutate(cu)).rejects.toMatchObject({ outcome: 'unknown' });
    await expect(mutate(moi)).rejects.toMatchObject({ outcome: 'failure', message: expect.stringMatching(/với thông tin lúc đó.*Mở bản ghi đó để kiểm tra và sửa/) });
    expect(io.server.rows.customers).toHaveLength(1);
    expect(io.server.rows.customers[0]).toMatchObject({ permanent_address: 'Số 1 đường Mẫu' });
  });

  it('lần 1 đã ghi, lần 2 (đã sửa) mất trên đường: lần 3 vẫn báo thông tin cũ, không coi là đã lưu', async () => {
    const mutate = create();
    io.server.failNext('customers', 'insert', 'drop-after');
    io.server.failNext('customers', 'read', 'drop-before');
    await expect(mutate(cu)).rejects.toMatchObject({ outcome: 'unknown' });
    io.server.failNext('customers', 'insert', 'drop-before');
    io.server.failNext('customers', 'read', 'drop-before');
    await expect(mutate(moi)).rejects.toMatchObject({ outcome: 'unknown' });
    await expect(mutate(moi)).rejects.toMatchObject({ outcome: 'failure', message: expect.stringContaining('với thông tin lúc đó') });
    expect(io.server.rows.customers).toHaveLength(1);
  });

  it('lần 1 mất trên đường, lần 2 (đã sửa) đã ghi: lần 3 nhận đúng khách đó, không báo nhầm là thông tin cũ', async () => {
    const mutate = create();
    io.server.failNext('customers', 'insert', 'drop-before');
    io.server.failNext('customers', 'read', 'drop-before');
    await expect(mutate(cu)).rejects.toMatchObject({ outcome: 'unknown' });
    io.server.failNext('customers', 'insert', 'drop-after');
    io.server.failNext('customers', 'read', 'drop-before');
    await expect(mutate(moi)).rejects.toMatchObject({ outcome: 'unknown' });
    await expect(mutate(moi)).resolves.toMatchObject({ replayed: true, customer: { permanent_address: 'Số 2 đường Mẫu' } });
    expect(io.server.rows.customers).toHaveLength(1);
  });

  it('chỉ thêm xe giữa hai lần: khách đã có thì lưu xe cho đúng khách đó', async () => {
    const mutate = create();
    io.server.failNext('customers', 'insert', 'drop-after');
    io.server.failNext('customers', 'read', 'drop-before');
    await expect(mutate(cu)).rejects.toMatchObject({ outcome: 'unknown' });
    const result = await mutate({ ...cu, vehicles: [{ vehicle_type: 'MOTORBIKE', vehicle_name: 'Wave', license_plate: '59A1' }] });
    expect(io.server.rows.customers).toHaveLength(1);
    expect(io.server.rows.vehicles).toMatchObject([{ customer_id: result.customer.id }]);
  });
});

// 28/12/2026, Codex soát: nhận ra «cùng khách» bằng tên, SĐT hoặc số giấy tờ. Sửa cả tên lẫn SĐT rồi bấm lại là trượt hết, ra
// khách thứ hai. Form nay gửi kèm một dấu riêng cho mỗi lần nhập.
describe('tạo khách: sửa cả tên lẫn SĐT giữa hai lần bấm trên cùng một form', () => {
  const firstPress = async (mutate: CreateFn, failure: 'drop-before' | 'drop-after') => {
    io.server.failNext('customers', 'insert', failure);
    io.server.failNext('customers', 'read', 'drop-before');
    await expect(mutate({ ...an, entryKey: 'form-1' })).rejects.toMatchObject({ outcome: 'unknown' });
    return String(customerInserts()[0].id);
  };

  it('lần trước đã ghi: báo khách đã tạo kèm mã, không tạo khách thứ hai', async () => {
    const mutate = create();
    const firstId = await firstPress(mutate, 'drop-after');
    await expect(mutate({ ...binh, entryKey: 'form-1' })).rejects.toMatchObject({ outcome: 'failure', message: expect.stringContaining(firstId) });
    expect(io.server.rows.customers).toHaveLength(1);
  });

  it('lần trước chưa tới máy chủ: lưu đúng nội dung vừa sửa, vẫn một khách', async () => {
    const mutate = create();
    const firstId = await firstPress(mutate, 'drop-before');
    await expect(mutate({ ...binh, entryKey: 'form-1' })).resolves.toMatchObject({ customer: { id: firstId, full_name: 'Khách Bình' } });
    expect(io.server.rows.customers).toHaveLength(1);
  });

  // Codex soát lượt 2: chưa biết lần nào đã tới máy chủ, nên mã phải còn nhận ra A sau khi form đã sửa thành B.
  it('A đã ghi mà mất phản hồi, sửa thành B lại mất mạng, mở form khác nhập lại A: vẫn một khách', async () => {
    const mutate = create();
    const firstId = await firstPress(mutate, 'drop-after');
    io.server.failNext('customers', 'insert', 'drop-before');
    io.server.failNext('customers', 'read', 'drop-before');
    await expect(mutate({ ...binh, entryKey: 'form-1' })).rejects.toMatchObject({ outcome: 'unknown' });
    await expect(mutate({ ...an, entryKey: 'form-2' })).resolves.toMatchObject({ replayed: true, customer: { id: firstId, full_name: 'Khách An' } });
    expect(customerInserts().map(row => row.id)).toEqual([firstId, firstId, firstId]);
    expect(io.server.rows.customers).toHaveLength(1);
  });

  it('mở form lần khác để nhập người khác: là khách mới, không dính lần chưa rõ kết quả', async () => {
    const mutate = create();
    await firstPress(mutate, 'drop-after');
    await mutate({ ...binh, entryKey: 'form-2' });
    expect(io.server.rows.customers?.map(row => row.full_name)).toEqual(['Khách An', 'Khách Bình']);
  });

  it('dấu của form chỉ ở trong máy, không ghi vào hồ sơ khách', async () => {
    await create()({ ...an, entryKey: 'form-1' });
    expect(customerInserts()[0]).not.toHaveProperty('entryKey');
  });
});

// Cũng do Codex nêu: đổi loại khách hay thêm ảnh giấy tờ rồi bấm lại, trước đây xe được gắn vào hồ sơ CŨ và app báo đã lưu.
describe('tạo khách: đổi loại khách hoặc thêm ảnh giữa hai lần bấm, có kèm xe', () => {
  const first = { ...an, customer_type: 'INDIVIDUAL', id_images: null };
  it.each([
    ['đổi từ cá nhân sang tổ chức', { customer_type: 'ORGANIZATION' }],
    ['thêm ảnh giấy tờ', { id_images: { front: 'https://anh.test/truoc.webp' } }],
  ])('%s: báo khách đã tạo với thông tin lúc đó, không gắn xe vào hồ sơ cũ', async (_name, change) => {
    const mutate = create();
    io.server.failNext('customers', 'insert', 'drop-after');
    io.server.failNext('customers', 'read', 'drop-before');
    await expect(mutate(first)).rejects.toMatchObject({ outcome: 'unknown' });
    const again = { ...first, ...change, vehicles: [{ vehicle_type: 'MOTORBIKE', vehicle_name: 'Wave', license_plate: '59A1' }] };
    await expect(mutate(again)).rejects.toMatchObject({ outcome: 'failure', message: expect.stringContaining('với thông tin lúc đó') });
    expect(io.server.rows.customers).toHaveLength(1);
    expect(io.server.rows.vehicles ?? []).toEqual([]);
  });
});

describe('tạo khách: mã đã có trên máy chủ (review lượt 1)', () => {
  it('khách của lần gửi chưa rõ đã bị xoá: lần bấm sau tạo lại bằng mã MỚI, không báo «đã tạo»', async () => {
    const mutate = create();
    io.server.failNext('customers', 'insert', 'drop-after');
    io.server.failNext('customers', 'read', 'drop-before');
    await expect(mutate(an)).rejects.toMatchObject({ outcome: 'unknown' });
    io.server.rows.customers[0].deleted_at = '2026-11-25T01:00:00Z';
    const result = await mutate(an);
    expect(result.replayed).toBe(false);
    expect(result.customer.id).not.toBe(customerInserts()[0].id);
    expect(io.server.rows.customers.filter(row => !row.deleted_at)).toHaveLength(1);
  });

  it('trùng mã mà đọc lại không thấy (RLS ẩn): báo đã có kèm mã, không coi là máy chủ từ chối; lần sau là lượt mới', async () => {
    const mutate = create();
    io.server.failNext('customers', 'insert', 'drop-after');
    io.server.failNext('customers', 'read', 'drop-before');
    await expect(mutate(an)).rejects.toMatchObject({ outcome: 'unknown' });
    const firstId = String(customerInserts()[0].id);
    io.server.visible.customers = () => false;
    await expect(mutate(an)).rejects.toMatchObject({ outcome: 'failure', message: expect.stringContaining(firstId) });
    io.server.visible.customers = () => true;
    await mutate(an);
    expect(customerInserts()[2].id).not.toBe(firstId);
  });

  it('trùng mã mà đọc lại hỏng: vẫn là chưa rõ (giữ mã), không phải lỗi bị từ chối', async () => {
    const mutate = create();
    io.server.failNext('customers', 'insert', 'drop-after');
    io.server.failNext('customers', 'read', 'drop-before');
    await expect(mutate(an)).rejects.toMatchObject({ outcome: 'unknown' });
    io.server.failNext('customers', 'read', 'drop-before');
    await expect(mutate(an)).rejects.toMatchObject({ outcome: 'unknown' });
    const result = await mutate(an);
    expect(result.customer.id).toBe(customerInserts()[0].id);
    expect(io.server.rows.customers).toHaveLength(1);
  });

  // Review lượt 2 (N1): sửa SĐT giữa hai lần vẫn phải nhận ra cùng người theo tên; người khác trùng tên thì chỉ nhận
  // một lần báo «đã có», bấm lại là tạo.
  it('sửa SĐT giữa hai lần (lần trước đã ghi): không tạo khách thứ hai, báo mã; người khác trùng tên bấm lại thì tạo', async () => {
    const mutate = create();
    io.server.failNext('customers', 'insert', 'drop-after');
    io.server.failNext('customers', 'read', 'drop-before');
    await expect(mutate(an)).rejects.toMatchObject({ outcome: 'unknown' });
    const firstId = String(customerInserts()[0].id);
    await expect(mutate({ ...an, phone: '0911111111' })).rejects.toMatchObject({ outcome: 'failure', message: expect.stringContaining(firstId) });
    expect(io.server.rows.customers).toHaveLength(1);
    await mutate({ ...an, phone: '0911111111' });
    expect(io.server.rows.customers).toHaveLength(2);
  });
});

describe('tạo khách: dấu khoá chung của bản trước còn trong trình duyệt', () => {
  const legacyScope = { namespace: 'customer-create', userId: 'actor', organizationId: 'org-a', businessKey: 'create' };

  it('dấu cũ không có tên thao tác không chặn tạo khách khác; dấu được gỡ', async () => {
    const key = seedLegacyPending(legacyScope, new Date(Date.now() - 10 * 60_000));
    const result = await create()(binh);
    expect(result.customer.full_name).toBe('Khách Bình');
    expect(io.server.rows.customers).toHaveLength(1);
    expect(localStorage.getItem(key)).toBeNull();
  });

  it('khách giống khách đã tạo quanh giờ kẹt: báo có thể đã tạo kèm mã, không tạo; bấm lại thì tạo', async () => {
    const stuckAt = new Date(Date.now() - 10 * 60_000);
    io.server.rows.customers = [{ id: 'c-old', user_id: 'actor', organization_id: 'org-a', full_name: 'Khách An', phone: '0900000001', created_at: new Date(stuckAt.getTime() + 2_000).toISOString() }];
    const key = seedLegacyPending(legacyScope, stuckAt);
    await expect(create()(an)).rejects.toMatchObject({ outcome: 'failure', message: expect.stringContaining('c-old') });
    expect(customerInserts()).toHaveLength(0);
    expect(localStorage.getItem(key)).toBeNull();
    await create()(an);
    expect(io.server.rows.customers).toHaveLength(2);
  });

  it('dấu cũ chưa đủ 2 phút (lượt cũ có thể còn chạy ở tab mở bản trước): không chặn, không gỡ, không tra', async () => {
    const key = seedLegacyPending(legacyScope, new Date(Date.now() - 30_000));
    await create()(binh);
    expect(io.server.rows.customers).toHaveLength(1);
    expect(localStorage.getItem(key)).not.toBeNull();
  });

  it('mất mạng lúc nạp phần đối chiếu dấu cũ: vẫn tạo được khách, dấu để nguyên cho lần sau', async () => {
    const key = seedLegacyPending(legacyScope, new Date(Date.now() - 10 * 60_000));
    vi.doMock('@/lib/legacyPendingExit', () => { throw new TypeError('Importing a module script failed.'); });
    try { await expect(create()(binh)).resolves.toMatchObject({ customer: { full_name: 'Khách Bình' } }); }
    finally { vi.doUnmock('@/lib/legacyPendingExit'); }
    expect(localStorage.getItem(key)).not.toBeNull();
  });

  it('dấu cũ mang sẵn mã khách (lưu xe hỏng ở bản trước) cũng chỉ báo khi đúng khách đó', async () => {
    const stuckAt = new Date(Date.now() - 3 * 24 * 60 * 60_000);
    io.server.rows.customers = [{ id: 'c-partial', user_id: 'actor', organization_id: 'org-a', full_name: 'Khách An', phone: '0900000001', created_at: stuckAt.toISOString() }];
    seedLegacyPending(legacyScope, stuckAt, ['c-partial']);
    await expect(create()(an)).rejects.toMatchObject({ message: expect.stringContaining('c-partial') });
  });
});

describe('tạo khách: một khách kẹt không chặn khách khác', () => {
  it('An chưa rõ kết quả; Bình vẫn tạo được ngay với mã riêng; An gửi lại đúng mã cũ', async () => {
    const mutate = create();
    io.server.failNext('customers', 'insert', 'drop-before');
    io.server.failNext('customers', 'read', 'drop-before');
    await expect(mutate(an)).rejects.toMatchObject({ outcome: 'unknown' });
    await mutate(binh);
    await mutate(an);
    const [anFirst, binhInsert, anRetry] = customerInserts();
    expect(binhInsert.id).not.toBe(anFirst.id);
    expect(anRetry.id).toBe(anFirst.id);
    expect(io.server.rows.customers?.map(row => row.full_name).sort()).toEqual(['Khách An', 'Khách Bình']);
  });
});

describe('tạo khách: bước lưu xe', () => {
  it('xe hỏng: khách đã tạo, báo chưa lưu được xe, không giữ dấu; lần tạo khách sau không bị chặn', async () => {
    io.server.failNext('vehicles', 'insert', 'drop-before');
    const result = await create()({ ...an, vehicles: [{ vehicle_type: 'MOTORBIKE', vehicle_name: 'Wave', license_plate: '59A1' }] });
    expect(result.customer.full_name).toBe('Khách An');
    expect(result.vehicleError).toBeTruthy();
    expect(pendingKeys()).toEqual([]);
    await create()(binh);
    expect(io.server.rows.customers).toHaveLength(2);
  });

  it('khách tạo ở lần trước (mất phản hồi) thì lần gửi lại lưu xe cho đúng khách đó', async () => {
    const mutate = create();
    const input = { ...an, vehicles: [{ vehicle_type: 'MOTORBIKE', vehicle_name: 'Wave', license_plate: '59A1' }] };
    io.server.failNext('customers', 'insert', 'drop-after');
    io.server.failNext('customers', 'read', 'drop-before');
    await expect(mutate(input)).rejects.toMatchObject({ outcome: 'unknown' });
    expect(io.server.rows.vehicles ?? []).toHaveLength(0);
    const result = await mutate(input);
    expect(io.server.rows.vehicles).toHaveLength(1);
    expect(io.server.rows.vehicles?.[0].customer_id).toBe(result.customer.id);
  });
});
