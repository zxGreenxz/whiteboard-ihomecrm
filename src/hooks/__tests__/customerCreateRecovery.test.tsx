// @vitest-environment jsdom
// Đợt 4: tạo khách không còn khoá chung. Mỗi lần tạo mang mã khách do trình duyệt sinh; gửi lại dùng đúng mã đó nên
// máy chủ (khoá chính) không cho ra khách thứ hai. Một lần kẹt chỉ liên quan đúng khách đó.
import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
/** Quá 2 phút kể từ lần mất mạng: lệnh cũ không còn đường tới máy chủ. */
const waitItOut = () => { vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 3 * 60_000 }); };
afterEach(() => { vi.useRealTimers(); });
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
// Codex soát lượt 3 (29/12/2026): mã nào cũng giữ khoá của mọi lần sửa, nên hai mã chưa rõ có thể cùng khớp một khách. Bản trước lấy mã
// mới nhất, tức mã chưa tới máy chủ, và tạo khách An thứ hai.
describe('tạo khách: hai lần gửi còn chưa rõ có thông tin trùng nhau', () => {
  /** Mất mạng ở lệnh chèn kế tiếp và ở lần đọc lại ngay sau đó; các lần đọc TRƯỚC lệnh chèn vẫn tốt. */
  const dropAtInsert = (failure: 'drop-before' | 'drop-after') => {
    const from = io.server.from;
    io.server.from = table => {
      const query = from(table) as Record<string, unknown> & { insert: (value: unknown) => unknown };
      if (table !== 'customers') return query;
      return { ...query, insert: (value: unknown) => {
        io.server.from = from;
        io.server.failNext('customers', 'insert', failure);
        io.server.failNext('customers', 'read', 'drop-before');
        return query.insert(value);
      } };
    };
  };
  const lose = async (mutate: CreateFn, input: Record<string, unknown>, failure: 'drop-before' | 'drop-after') => {
    dropAtInsert(failure);
    await expect(mutate(input)).rejects.toMatchObject({ outcome: 'unknown' });
  };
  const form1 = { ...an, entryKey: 'form-1' };
  const form2 = (full_name: string) => ({ full_name, phone: '0900000002', entryKey: 'form-2' });
  const names = () => io.server.rows.customers.map(row => row.full_name);

  it('An đã ghi mà mất phản hồi; form khác thử Bình, An, Bình lúc mất hẳn mạng; nhập lại An: vẫn một khách An', async () => {
    const mutate = create();
    await lose(mutate, form1, 'drop-after');
    const [first] = customerInserts();
    await lose(mutate, form2('Khách Bình'), 'drop-before');
    // Mất hẳn mạng: mọi lần đọc và ghi đều hỏng, ở bản nào cũng vậy.
    for (const name of ['Khách An', 'Khách Bình']) {
      for (let index = 0; index < 3; index += 1) io.server.failNext('customers', 'read', 'drop-before');
      io.server.failNext('customers', 'insert', 'drop-before');
      await expect(mutate(form2(name))).rejects.toMatchObject({ outcome: 'unknown' });
    }
    io.server = Object.assign(fakeRecordServer(), { rows: io.server.rows, inserts: io.server.inserts });
    await expect(mutate({ ...an, entryKey: 'form-3' })).resolves.toMatchObject({ replayed: true, customer: { id: first.id } });
    expect(names()).toEqual(['Khách An']);
  });

  it('khách không có SĐT: lần trước đã ghi thì nhận lại đúng khách đó dù có mã chờ khác mới hơn', async () => {
    const mutate = create();
    await lose(mutate, { full_name: 'Khách Bình', entryKey: 'form-2' }, 'drop-before');
    await lose(mutate, { full_name: 'Khách An', entryKey: 'form-1' }, 'drop-before');
    // Form 1 sửa thành Bình: mã của form 1 được ghi, mất phản hồi. Từ đây hai mã cùng mang tên Bình.
    waitItOut();
    await lose(mutate, { full_name: 'Khách Bình', entryKey: 'form-1' }, 'drop-after');
    await expect(mutate({ full_name: 'Khách Bình', entryKey: 'form-3' })).resolves.toMatchObject({ replayed: true });
    expect(names()).toEqual(['Khách Bình']);
  });

  // Codex soát lượt 4 (29/12/2026): form 1 sửa An thành Bình trong khi lệnh tạo Bình của form 2 còn trên đường. Bản trước đọc thấy
  // chưa có Bình rồi gửi bằng mã của form 1; lệnh của form 2 tới sau ra Bình thứ hai.
  it('hai lệnh vừa đứt đều có thể tới trễ: dặn đợi, chưa gửi gì, không khoá form; lệnh cũ tới rồi bấm lại vẫn một khách', async () => {
    const mutate = create();
    await lose(mutate, { full_name: 'Khách Bình', entryKey: 'form-2' }, 'drop-before');
    const [late] = customerInserts();
    await lose(mutate, { full_name: 'Khách An', entryKey: 'form-1' }, 'drop-before');
    const sent = customerInserts().length;
    const error = await mutate({ full_name: 'Khách Bình', entryKey: 'form-1' }).catch((reason: unknown) => reason);
    expect(error).toMatchObject({ outcome: 'failure', message: expect.stringMatching(/Chưa gửi thêm gì.*Đợi khoảng 2 phút/) });
    expect(recordWriteBlocked(error)).toBe(false);
    expect(customerInserts()).toHaveLength(sent);
    io.server.rows.customers = [{ ...late }];
    waitItOut();
    await expect(mutate({ full_name: 'Khách Bình', entryKey: 'form-1' })).resolves.toMatchObject({ replayed: true, customer: { id: late.id } });
    expect(names()).toEqual(['Khách Bình']);
  });

  it('form này đã tạo An, form khác đã tạo Bình, cả hai mất phản hồi; sửa An thành Bình kèm xe: báo An trước, chưa gắn xe vào Bình', async () => {
    const mutate = create();
    await lose(mutate, form1, 'drop-after');
    await lose(mutate, form2('Khách Bình'), 'drop-after');
    const [first, second] = customerInserts().map(row => String(row.id));
    const edited = { ...form2('Khách Bình'), entryKey: 'form-1', vehicles: [{ vehicle_type: 'MOTORBIKE', vehicle_name: 'Vision', license_plate: '59A1-00001' }] };
    await expect(mutate(edited)).rejects.toMatchObject({ outcome: 'failure', recordIds: [first] });
    expect(io.server.rows.vehicles ?? []).toEqual([]);
    await expect(mutate(edited)).resolves.toMatchObject({ replayed: true, customer: { id: second } });
    expect(io.server.rows.vehicles).toMatchObject([{ customer_id: second }]);
    expect(names()).toEqual(['Khách An', 'Khách Bình']);
  });

  // Codex soát lượt 13 (29/12/2026): máy đọc thấy An rồi còn đợi trả lời về mã kia, trong lúc đó người dùng mở danh sách khách đổi đúng An.
  describe('An đã ghi mà mất phản hồi; form 2 nhập lại An kèm xe, đang hỏi máy chủ thì An bị đổi trong danh sách khách', () => {
    const withVehicle = { ...an, entryKey: 'form-2', vehicles: [{ vehicle_type: 'MOTORBIKE', vehicle_name: 'Vision', license_plate: '59A1-00001' }] };
    const change = async (fields: Record<string, unknown>) => {
      const mutate = create();
      await lose(mutate, form1, 'drop-after');
      await lose(mutate, form2('Khách Bình'), 'drop-before');
      waitItOut();
      const [saved, other] = customerInserts().map(row => row.id);
      let answer = () => {};
      const held = new Promise<void>(resolve => { answer = resolve; });
      const from = io.server.from;
      io.server.from = table => {
        const query = from(table) as { eq: (column: string, value: unknown) => unknown; maybeSingle: () => Promise<unknown> };
        const { eq, maybeSingle } = query;
        let wanted: unknown;
        query.eq = (column, value) => { wanted = value; return eq(column, value); };
        query.maybeSingle = async () => { if (wanted === other) await held; return maybeSingle(); };
        return query;
      };
      const saving = mutate(withVehicle);
      saving.catch(() => {});
      await new Promise(resolve => { setTimeout(resolve); });
      Object.assign(io.server.rows.customers[0], fields);
      answer();
      return { saved, saving, again: () => mutate(withVehicle) };
    };

    it('sửa thành khách khác: xe của An không gắn vào khách đó; bấm lại mới tạo An kèm xe', async () => {
      const { saved, saving, again } = await change({ full_name: 'Khách Chi', phone: '0900000003' });
      await expect(saving).rejects.toMatchObject({ outcome: 'failure', recordIds: [saved] });
      expect(io.server.rows.vehicles ?? []).toEqual([]);
      const { customer } = await again();
      expect(names()).toEqual(['Khách Chi', 'Khách An']);
      expect(customer.id).not.toBe(saved);
      expect(io.server.rows.vehicles).toMatchObject([{ customer_id: customer.id }]);
    });

    it('xoá: tạo An mới kèm xe, không báo khách đã xoá là đã có', async () => {
      const { saved, saving } = await change({ deleted_at: '2026-12-29T07:00:00Z' });
      const { customer, replayed } = await saving;
      expect(replayed).toBe(false);
      expect(customer.id).not.toBe(saved);
      expect(io.server.rows.vehicles).toMatchObject([{ customer_id: customer.id }]);
    });
  });

  // Codex soát lượt 14 (29/12/2026): tab mở suốt một ngày. Đồng hồ qua mốc 24 giờ giữa lúc đang hỏi thì máy quên khách vừa đọc thấy, tạo An thứ hai.
  it('An đã ghi mà mất phản hồi; form 2 nhập lại An kèm xe ngay trước mốc 24 giờ, câu trả lời về sau mốc: một khách An, xe gắn vào đúng đó', async () => {
    const mutate = create();
    await lose(mutate, form1, 'drop-after');
    await lose(mutate, form2('Khách Bình'), 'drop-before');
    const [saved] = customerInserts().map(row => row.id);
    const mark = Date.now() + 24 * 60 * 60_000;
    vi.useFakeTimers({ toFake: ['Date'], now: mark - 60_000 });
    const from = io.server.from;
    let reads = 0;
    io.server.from = table => {
      const query = from(table) as { maybeSingle: () => Promise<unknown> };
      const { maybeSingle } = query;
      // Lượt đầu hỏi cả hai mã, lượt sau đọc lại đúng khách An.
      query.maybeSingle = () => { if ((reads += 1) === 3) vi.setSystemTime(mark + 60_000); return maybeSingle(); };
      return query;
    };
    const vehicles = [{ vehicle_type: 'MOTORBIKE', vehicle_name: 'Vision', license_plate: '59A1-00001' }];
    await expect(mutate({ ...an, entryKey: 'form-2', vehicles })).resolves.toMatchObject({ replayed: true, customer: { id: saved } });
    expect(names()).toEqual(['Khách An']);
    expect(io.server.rows.vehicles).toMatchObject([{ customer_id: saved }]);
  });

  it('chưa hỏi được máy chủ mã nào đã ghi: không gửi lệnh tạo, không khoá form; có mạng bấm lại là nhận đúng khách', async () => {
    const mutate = create();
    await lose(mutate, { full_name: 'Khách Bình', entryKey: 'form-2' }, 'drop-before');
    await lose(mutate, { full_name: 'Khách An', entryKey: 'form-1' }, 'drop-before');
    waitItOut();
    await lose(mutate, { full_name: 'Khách Bình', entryKey: 'form-1' }, 'drop-after');
    const sent = customerInserts().length;
    io.server.failNext('customers', 'read', 'drop-before');
    io.server.failNext('customers', 'read', 'drop-before');
    const error = await mutate({ full_name: 'Khách Bình', entryKey: 'form-3' }).catch((reason: unknown) => reason);
    expect(error).toMatchObject({ outcome: 'unknown' });
    expect(recordWriteBlocked(error)).toBe(false);
    expect(customerInserts()).toHaveLength(sent);
    await expect(mutate({ full_name: 'Khách Bình', entryKey: 'form-3' })).resolves.toMatchObject({ replayed: true });
    expect(names()).toEqual(['Khách Bình']);
  });

  it('khách mới trùng tên một lần gửi, trùng SĐT một lần gửi khác, cả hai đã ghi: mỗi lần báo một khách đã có rồi tạo được', async () => {
    const mutate = create();
    await lose(mutate, form1, 'drop-after');
    await lose(mutate, form2('Khách Bình'), 'drop-after');
    const ids = customerInserts().map(row => String(row.id));
    const other = { full_name: 'Khách An', phone: '0900000002', entryKey: 'form-3' };
    const told: string[] = [];
    for (let index = 0; index < 2; index += 1) {
      const error = await mutate(other).catch((reason: unknown) => reason) as { outcome: string; recordIds: string[] };
      expect(error.outcome).toBe('failure');
      told.push(...error.recordIds);
    }
    expect([...told].sort()).toEqual([...ids].sort());
    await mutate(other);
    expect(names()).toEqual(['Khách An', 'Khách Bình', 'Khách An']);
  });
});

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

// Codex soát lượt 7 và 8 (29/12/2026): tổ chức và cá nhân trùng tên, trùng SĐT là hai khách khác nhau.
describe('tạo khách: cá nhân và tổ chức trùng thông tin', () => {
  const lose = async (mutate: CreateFn, input: Record<string, unknown>) => {
    io.server.failNext('customers', 'insert', 'drop-before');
    io.server.failNext('customers', 'read', 'drop-before');
    await expect(mutate(input)).rejects.toMatchObject({ outcome: 'unknown' });
  };
  /** Lệnh chèn khách kế tiếp: máy chủ ghi xong mà câu trả lời còn treo, tới khi gọi hàm trả về. */
  const holdNextReply = () => {
    let release = () => {};
    const arrived = new Promise<void>(resolve => { release = resolve; });
    const from = io.server.from;
    io.server.from = table => {
      const query = from(table) as Record<string, unknown> & { insert: (value: unknown) => { select: () => { single: () => Promise<unknown> } } };
      if (table !== 'customers') return query;
      return { ...query, insert: (value: unknown) => {
        io.server.from = from;
        const reply = query.insert(value).select().single();
        return { select: () => ({ single: async () => { await arrived; return reply; } }) };
      } };
    };
    return () => release();
  };
  const types = () => io.server.rows.customers.map(row => row.customer_type);

  it('cá nhân trùng SĐT vừa lưu xong, rồi sửa tên tổ chức thành đúng tên người đó: tạo luôn tổ chức, không nhận nhầm người đó', async () => {
    const mutate = create();
    await lose(mutate, { ...an, customer_type: 'INDIVIDUAL', entryKey: 'form-1' });
    const answer = holdNextReply();
    const person = mutate({ ...binh, customer_type: 'INDIVIDUAL', entryKey: 'form-2' });
    await vi.waitFor(() => expect(io.server.rows.customers).toHaveLength(1));
    const company = { ...binh, customer_type: 'ORGANIZATION', entryKey: 'form-3' };
    io.server.failNext('customers', 'read', 'drop-before');
    io.server.failNext('customers', 'read', 'drop-before');
    await expect(mutate({ ...company, full_name: an.full_name })).rejects.toMatchObject({ outcome: 'unknown' });
    answer();
    await person;
    await expect(mutate(company)).resolves.toMatchObject({ replayed: false });
    expect(types()).toEqual(['INDIVIDUAL', 'ORGANIZATION']);
  });

  it('đang tạo tổ chức thì form khác vừa tạo xong cá nhân trùng tên, trùng SĐT: tạo luôn tổ chức, không báo nhầm khách đó là của lần trước', async () => {
    const mutate = create();
    const person = { full_name: 'Khách An', phone: '0900000002', customer_type: 'INDIVIDUAL' };
    await lose(mutate, { ...person, phone: '0900000001', entryKey: 'form-1' });
    await lose(mutate, { ...person, full_name: 'Khách Bình', entryKey: 'form-2' });
    const company = { ...person, customer_type: 'ORGANIZATION', entryKey: 'form-3' };
    io.server.failNext('customers', 'read', 'drop-before');
    io.server.failNext('customers', 'read', 'drop-before');
    await expect(mutate(company)).rejects.toMatchObject({ outcome: 'unknown' });
    waitItOut();
    await mutate({ ...person, entryKey: 'form-4' });
    await expect(mutate(company)).resolves.toMatchObject({ replayed: false });
    expect(types()).toEqual(['INDIVIDUAL', 'ORGANIZATION']);
  });

  it('hai form lưu cùng một cá nhân, một lần xong, một lần mất mạng: form tổ chức tạo được ngay, form cá nhân lưu lại vẫn ra đúng người đó', async () => {
    const mutate = create();
    const person = { ...binh, customer_type: 'INDIVIDUAL' };
    const firstReply = holdNextReply();
    const first = mutate({ ...person, entryKey: 'form-1' });
    await vi.waitFor(() => expect(io.server.rows.customers).toHaveLength(1));
    const secondReply = holdNextReply();
    io.server.failNext('customers', 'insert', 'drop-before');
    const second = mutate({ ...person, entryKey: 'form-2' });
    await vi.waitFor(() => expect(customerInserts()).toHaveLength(2));
    expect(customerInserts()[1].id).toBe(customerInserts()[0].id);
    firstReply();
    const { customer } = await first;
    io.server.failNext('customers', 'read', 'drop-before');
    secondReply();
    await expect(second).rejects.toMatchObject({ outcome: 'unknown' });
    await expect(mutate({ ...binh, customer_type: 'ORGANIZATION', entryKey: 'form-3' })).resolves.toMatchObject({ replayed: false });
    await expect(mutate({ ...person, entryKey: 'form-2' })).resolves.toMatchObject({ replayed: true, customer: { id: customer.id } });
    expect(types()).toEqual(['INDIVIDUAL', 'ORGANIZATION']);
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

  // Codex soát lượt 3: bỏ qua dấu cũ khi không nạp được phần đối chiếu là tạo trùng đúng khách của lần kẹt.
  it('còn dấu cũ mà không nạp được phần đối chiếu: nói rõ, chưa gửi gì, dấu để nguyên', async () => {
    const key = seedLegacyPending(legacyScope, new Date(Date.now() - 10 * 60_000));
    vi.doMock('@/lib/legacyPendingExit', () => { throw new TypeError('Importing a module script failed.'); });
    try { await expect(create()(binh)).rejects.toMatchObject({ outcome: 'failure', message: expect.stringMatching(/Chưa gửi gì\. .*tải lại trang/) }); }
    finally { vi.doUnmock('@/lib/legacyPendingExit'); }
    expect(customerInserts()).toEqual([]);
    expect(localStorage.getItem(key)).not.toBeNull();
  });

  // Codex soát lượt 4: nạp được phần đối chiếu nhưng mất mạng lúc tra khách quanh giờ kẹt thì cũng chưa biết gì về lần kẹt.
  it('còn dấu cũ mà mất mạng lúc đối chiếu: nói rõ, chưa gửi gì, dấu để nguyên; có mạng bấm lại thì đối chiếu xong mới tạo', async () => {
    const key = seedLegacyPending(legacyScope, new Date(Date.now() - 10 * 60_000));
    io.server.failNext('customers', 'read', 'drop-before');
    await expect(create()(binh)).rejects.toMatchObject({ outcome: 'failure', message: expect.stringMatching(/Chưa gửi gì\. Kiểm tra mạng/) });
    expect(customerInserts()).toEqual([]);
    expect(localStorage.getItem(key)).not.toBeNull();
    await expect(create()(binh)).resolves.toMatchObject({ customer: { full_name: 'Khách Bình' } });
    expect(localStorage.getItem(key)).toBeNull();
  });

  it('máy chủ từ chối rõ câu đối chiếu: vẫn tạo được, vì lần nào tra cũng sẽ như vậy', async () => {
    seedLegacyPending(legacyScope, new Date(Date.now() - 10 * 60_000));
    const from = io.server.from;
    const refused: Record<string, unknown> = {};
    for (const step of ['select', 'eq', 'is', 'gte', 'lte', 'order']) refused[step] = () => refused;
    refused.limit = async () => { io.server.from = from; return { data: null, error: { code: '42501', message: 'permission denied' } }; };
    io.server.from = table => (table === 'customers' ? refused : from(table));
    await expect(create()(binh)).resolves.toMatchObject({ customer: { full_name: 'Khách Bình' } });
  });

  it.each([['không có dấu', false], ['dấu chưa đủ 2 phút', true]])('%s: không nạp phần đối chiếu, nên rớt mạng lúc bấm Lưu không dính tới nó', async (_name, young) => {
    if (young) seedLegacyPending(legacyScope, new Date(Date.now() - 30_000));
    const load = vi.fn(() => { throw new TypeError('Importing a module script failed.'); });
    vi.doMock('@/lib/legacyPendingExit', load);
    try { await expect(create()(binh)).resolves.toMatchObject({ customer: { full_name: 'Khách Bình' } }); }
    finally { vi.doUnmock('@/lib/legacyPendingExit'); }
    expect(load).not.toHaveBeenCalled();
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
