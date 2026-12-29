// 28/12/2026: supabase-js không ném lỗi mạng mà trả một đối tượng thường, câu bên trong là của trình duyệt. iPhone nói
// «Load failed», app không nhận ra, coi như máy chủ từ chối rồi QUÊN mã đã gửi: bấm lưu lại sinh mã mới và tạo bản ghi
// thứ hai. Máy chủ giả dưới đây đã ghi xong rồi mới mất phản hồi, đúng tình huống đo được trên WebKit.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const server = vi.hoisted(() => ({
  rows: [] as Record<string, unknown>[],
  sentIds: [] as string[],
  /** Câu trình duyệt báo khi mất phản hồi; null = mạng bình thường. */
  lostReply: null as string | null,
  /** Mất mạng luôn cả lúc đọc lại. */
  offline: false,
}));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    from: () => {
      const lost = () => ({ data: null, error: { message: `TypeError: ${server.lostReply}`, details: '', hint: '', code: '' } });
      let payload: Record<string, unknown> = {};
      let wantedId: unknown;
      const query = {
        insert: (value: Record<string, unknown>) => { payload = value; return query; },
        select: () => query,
        eq: (_column: string, value: unknown) => { wantedId = value; return query; },
        single: async () => {
          server.sentIds.push(String(payload.id));
          if (server.rows.some(row => row.id === payload.id)) {
            return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "customers_pkey"' } };
          }
          server.rows.push(payload);
          return server.lostReply ? lost() : { data: payload, error: null };
        },
        maybeSingle: async () => server.offline ? lost() : { data: server.rows.find(row => row.id === wantedId) ?? null, error: null },
      };
      return query;
    },
  },
}));

import { createRecordOnce, createWithClientMemory, forgetUnconfirmedCreates } from '../clientRecordCreate';

const createCustomer = () => createWithClientMemory({
  table: 'customers', userId: 'u1', organizationId: 'o1', payload: { full_name: 'Khách An', phone: '0900000001' },
  person: { name: 'Khách An', phone: '0900000001' }, personOf: row => ({ name: row.full_name, phone: row.phone }),
  operation: 'tạo khách hàng', describe: () => 'Khách',
});
const createRoom = () => createRecordOnce({
  table: 'rooms', userId: 'u1', organizationId: 'o1', matchKeys: ['toa-1|p101'], payload: { name: 'P101' },
  operation: 'tạo phòng', sameAs: row => row.name === 'P101', describe: () => 'Phòng P101',
});

beforeEach(() => { server.rows = []; server.sentIds = []; server.lostReply = null; server.offline = false; forgetUnconfirmedCreates(); });

describe.each([
  ['Chrome', 'Failed to fetch'],
  ['iPhone', 'Load failed'],
])('%s mất phản hồi sau khi máy chủ đã ghi', (_browser, text) => {
  it.each([['khách', createCustomer], ['phòng', createRoom]] as const)('tạo %s: còn mất mạng thì báo chưa rõ, bấm lại không tạo bản thứ hai', async (_what, create) => {
    server.lostReply = text;
    server.offline = true;
    await expect(create()).rejects.toMatchObject({ outcome: 'unknown', message: expect.stringMatching(/Chưa xác nhận được kết quả/) });
    server.lostReply = null;
    server.offline = false;
    await expect(create()).resolves.toMatchObject({ replayed: true });
    expect(server.sentIds[1]).toBe(server.sentIds[0]);
    expect(server.rows).toHaveLength(1);
  });

  it.each([['khách', createCustomer], ['phòng', createRoom]] as const)('tạo %s: mạng có lại ngay thì đọc lại thấy bản đã ghi, coi như xong', async (_what, create) => {
    server.lostReply = text;
    await expect(create()).resolves.toMatchObject({ replayed: true });
    expect(server.rows).toHaveLength(1);
  });
});
