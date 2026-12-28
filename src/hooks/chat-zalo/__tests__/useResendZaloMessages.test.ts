import { beforeEach, expect, it, vi } from 'vitest';
import type { ZaloMessage } from '@/components/chat-zalo/types';
import type { ResendInput, ResendResult } from '../useResendZaloMessages';

interface Row { id: string; status: string; hidden_at: string | null; client_dedup_key: string | null }
const mock = vi.hoisted(() => ({
  rpc: vi.fn(), forward: vi.fn(), success: vi.fn(), error: vi.fn(), jobs: [] as unknown[], quoted: null as unknown,
  /** Bảng tin trong CRM, và những tin mà lệnh ẩn sẽ hỏng. */
  rows: [] as Row[], stuck: new Set<string>(),
}));
vi.mock('sonner', () => ({ toast: { success: mock.success, error: mock.error } }));
vi.mock('@tanstack/react-query', () => ({ useMutation: (options: unknown) => options, useQueryClient: () => ({ invalidateQueries: vi.fn() }) }));
vi.mock('@/hooks/useZaloChat', () => ({ QK: { messages: (id: string) => ['zalo-messages', id], conversations: ['zalo-conversations'] } }));
vi.mock('../useForwardZaloMedia', () => ({ useForwardZaloMedia: () => ({ mutateAsync: mock.forward }) }));
vi.mock('@/integrations/supabase/client', () => {
  const query = (table: string) => {
    let rows: unknown[] = table === 'zalo_send_queue' ? mock.jobs : mock.rows;
    const chain: Record<string, unknown> = {};
    for (const step of ['select', 'not', 'gte', 'lte', 'order', 'limit']) chain[step] = () => chain;
    const where = (step: string, fits: (value: unknown, wanted: never) => boolean) => {
      chain[step] = (column: string, wanted: never) => {
        rows = rows.filter(row => !(column in (row as object)) || fits((row as Record<string, unknown>)[column], wanted));
        return chain;
      };
    };
    where('eq', (value, wanted) => value === wanted);
    where('is', (value, wanted) => value === wanted);
    where('in', (value, wanted: unknown[]) => wanted.includes(value));
    where('like', (value, wanted: string) => typeof value === 'string' && value.includes(wanted.replace(/%/g, '')));
    chain.maybeSingle = () => Promise.resolve({ data: mock.quoted, error: null });
    chain.then = (done: (result: unknown) => void) => done({ data: rows, error: null });
    return chain;
  };
  return { supabase: { rpc: mock.rpc, from: query } };
});
import { useResendZaloMessages } from '../useResendZaloMessages';

// `useMutation` giả trả lại đúng phần khai báo, nên gọi thẳng được việc gửi lại mà không cần dựng màn.
const declared = (hook: typeof useResendZaloMessages) => hook() as unknown as { mutationFn: (v: ResendInput) => Promise<ResendResult>; onSuccess: (result: ResendResult) => void };
const run = (input: Omit<ResendInput, 'conversationId'>) => declared(useResendZaloMessages).mutationFn({ conversationId: 'c1', ...input });
const sent = (name: string) => mock.rpc.mock.calls.filter(call => call[0] === name).map(call => call[1]);
const hidden = () => sent('zalo_delete_message_for_me').map(args => args.p_message_id);
const failed = (id: string, over: Partial<ZaloMessage> = {}): ZaloMessage => ({ id, dir: 'out', tick: 'failed', createdAt: '2026-12-28T10:00:00Z', ...over });
const row = (id: string, over: Partial<Row> = {}): Row => ({ id, status: 'failed', hidden_at: null, client_dedup_key: null, ...over });
beforeEach(() => {
  vi.clearAllMocks();
  mock.jobs = []; mock.quoted = null; mock.rows = [row('m1')]; mock.stuck.clear();
  // Máy chủ giả: gửi thì ghi tin mới mang mã của lượt gửi, ẩn thì đánh dấu tin cũ.
  mock.rpc.mockImplementation(async (name: string, args: { p_cli_msg_id: string; p_message_id: string }) => {
    if (name !== 'zalo_delete_message_for_me') mock.rows.push(row(`moi-${mock.rows.length}`, { status: 'pending', client_dedup_key: args.p_cli_msg_id }));
    else if (mock.stuck.has(args.p_message_id)) return { data: null, error: new Error('mất mạng') };
    else mock.rows = mock.rows.map(one => one.id === args.p_message_id ? { ...one, hidden_at: 'vừa xong' } : one);
    return { data: {}, error: null };
  });
  mock.forward.mockImplementation(async ({ requestId }: { requestId: string }) => {
    mock.rows.push(row(`moi-${mock.rows.length}`, { status: 'pending', client_dedup_key: `forward:toi:${requestId}` }));
    return { recipients: [{ conversation_id: 'c1', status: 'queued' }] };
  });
});

it('gửi lại chữ kèm người được nhắc và đúng tin đang trả lời, rồi ẩn tin lỗi', async () => {
  const mentions = [{ uid: '12', pos: 0, len: 4 }], reply = { name: 'Chị Hoa', text: 'Phòng còn không em' };
  mock.jobs = [{ message_id: 'm1', payload: { type: 'text', body: '@Hoa dạ còn chị', reply_to: reply, mentions, target_msg_id: '777' }, result: null, last_error: 'ACCOUNT_DISCONNECTED' }];
  mock.quoted = { id: 'goc' };
  await expect(run({ messages: [failed('m1')] })).resolves.toBe('sent');
  expect(sent('zalo_send_message')).toEqual([{
    p_conversation_id: 'c1', p_type: 'text', p_body: '@Hoa dạ còn chị', p_cli_msg_id: 'resend:m1',
    p_reply_to: reply, p_mentions: mentions, p_reply_to_message_id: 'goc',
  }]);
  expect(hidden()).toEqual(['m1']);
});

it.each([
  { result: { outcome: 'unknown' }, last_error: null }, { result: null, last_error: 'UNKNOWN_EFFECT: cần đối soát' },
])('lần trước chưa rõ đã tới khách hay chưa thì hỏi lại trước, chưa gửi gì: %j', async outcome => {
  mock.jobs = [{ message_id: 'm1', payload: { type: 'text', body: 'Dạ còn chị' }, ...outcome }];
  await expect(run({ messages: [failed('m1')] })).resolves.toBe('unsure');
  expect(mock.rpc).not.toHaveBeenCalled();
  await expect(run({ messages: [failed('m1')], sure: true })).resolves.toBe('sent');
  expect(sent('zalo_send_message')).toHaveLength(1);
});

const album = { message_id: 'a', payload: { type: 'image', body: 'Phòng 302', message_ids: ['a', 'b', 'c'], attachments: [{ url: '1' }, { url: '2' }, { url: '3' }] }, result: null, last_error: 'x' };
const forwarded = { message_id: 'a', payload: { kind: 'forward_media', source_message_ids: ['g1', 'g2'], message_ids: ['a', 'b', 'chu'], caption: 'Phòng 302', caption_message_id: 'chu' }, result: null, last_error: 'x' };

it('chùm ảnh chỉ gửi lại ảnh chưa tới, chú thích đã đi cùng ảnh đầu thì không gửi lần nữa', async () => {
  mock.jobs = [album]; mock.rows = [row('a', { status: 'sent' }), row('b'), row('c')];
  await run({ messages: [failed('a', { tick: 'sent' }), failed('b'), failed('c')] });
  expect(sent('zalo_send_media')).toEqual([expect.objectContaining({ p_kind: 'image', p_media: [{ url: '2' }, { url: '3' }], p_caption: undefined, p_cli_msg_id: 'resend:a' })]);
  expect(hidden()).toEqual(['b', 'c']);
});

it('ảnh chuyển tiếp thì chuyển tiếp lại từ tin gốc và ẩn luôn dòng chú thích cũ', async () => {
  mock.jobs = [forwarded]; mock.rows = [row('a'), row('b'), row('chu')];
  await run({ messages: [failed('a'), failed('b')] });
  expect(mock.forward).toHaveBeenCalledWith({ sourceMessageIds: ['g1', 'g2'], conversationIds: ['c1'], requestId: 'a' });
  expect(hidden()).toEqual(['a', 'b', 'chu']);
});

it('bấm ở dòng chú thích thì cả chùm ảnh còn lỗi cùng đi lại một lượt, chú thích không bị gửi hai lần', async () => {
  mock.jobs = [forwarded]; mock.rows = [row('a'), row('b'), row('chu')];
  await run({ messages: [failed('chu')] });
  expect(mock.forward).toHaveBeenCalledWith({ sourceMessageIds: ['g1', 'g2'], conversationIds: ['c1'], requestId: 'a' });
  expect(sent('zalo_send_message')).toEqual([]);
  expect(hidden()).toEqual(['a', 'b', 'chu']);
});

it.each([
  ['chú thích đã xoá', row('a'), row('b'), row('chu', { hidden_at: 'hôm qua' })], ['chú thích đã tới nơi', row('a'), row('b'), row('chu', { status: 'sent' })],
  ['một ảnh đã xoá', row('a', { hidden_at: 'hôm qua' }), row('b'), row('chu')],
])('ảnh chuyển tiếp có chú thích mà %s: nói rõ, không gửi gì, không ẩn gì', async (_name, ...rows) => {
  mock.jobs = [forwarded]; mock.rows = rows;
  await expect(run({ messages: [failed('b')] })).rejects.toThrow('không gửi lại riêng phần còn lại được');
  expect(mock.forward).not.toHaveBeenCalled();
  expect(mock.rpc).not.toHaveBeenCalled();
});

it('ảnh chuyển tiếp không có chú thích mà một ảnh đã xoá thì chỉ chuyển tiếp lại ảnh còn lại', async () => {
  const { caption: _caption, caption_message_id: _id, ...payload } = forwarded.payload;
  mock.jobs = [{ ...forwarded, payload: { ...payload, message_ids: ['a', 'b'] } }]; mock.rows = [row('a', { hidden_at: 'hôm qua' }), row('b')];
  await run({ messages: [failed('b')] });
  expect(mock.forward).toHaveBeenCalledWith({ sourceMessageIds: ['g2'], conversationIds: ['c1'], requestId: 'a' });
  expect(hidden()).toEqual(['b']);
});

it('ảnh chuyển tiếp đã tới, chỉ chú thích lỗi, thì gửi lại mỗi chú thích', async () => {
  mock.jobs = [forwarded]; mock.rows = [row('a', { status: 'sent' }), row('b', { status: 'sent' }), row('chu')];
  await run({ messages: [failed('chu')] });
  expect(mock.forward).not.toHaveBeenCalled();
  expect(sent('zalo_send_message')).toEqual([expect.objectContaining({ p_body: 'Phòng 302', p_cli_msg_id: 'resend:a' })]);
  expect(hidden()).toEqual(['chu']);
});

it('ảnh lỗi đã bị xoá khỏi cuộc chat thì không đi theo khi gửi lại chú thích', async () => {
  mock.jobs = [forwarded]; mock.rows = [row('a', { hidden_at: 'hôm qua' }), row('b', { hidden_at: 'hôm qua' }), row('chu')];
  await run({ messages: [failed('chu')] });
  expect(mock.forward).not.toHaveBeenCalled();
  expect(sent('zalo_send_message')).toHaveLength(1);
});

it.each([
  ['ảnh', album, ['a', 'b', 'c'], 'b'], ['ảnh chuyển tiếp', forwarded, ['a', 'b'], 'b'], ['chú thích của ảnh chuyển tiếp', forwarded, ['a', 'b'], 'chu'],
])('%s cũ còn sót trên màn mà bấm Gửi lại nữa thì chỉ ẩn nó đi, không gửi thêm', async (_name, job, pressed, left) => {
  mock.jobs = [job]; mock.rows = job.payload.message_ids.map(id => row(id)); mock.stuck.add(left);
  vi.spyOn(console, 'error').mockImplementationOnce(() => undefined);
  await expect(run({ messages: pressed.map(id => failed(id)) })).resolves.toBe('sent');
  mock.stuck.clear();
  const before = mock.rows.length;
  await expect(run({ messages: [failed(left)] })).resolves.toBe('sent');
  expect(mock.rows).toHaveLength(before);
  expect(mock.rows.find(one => one.id === left)?.hidden_at).toBeTruthy();
});

it('lượt gửi lại trước cũng lỗi thì ẩn tin cũ và nói rõ, không báo là đang gửi', async () => {
  mock.jobs = [{ message_id: 'm1', payload: { type: 'text', body: 'Dạ' }, result: null, last_error: 'x' }];
  mock.rows = [row('m1'), row('moi', { client_dedup_key: 'resend:m1' })];
  await expect(run({ messages: [failed('m1')] })).resolves.toBe('failed');
  expect(sent('zalo_send_message')).toEqual([]);
  expect(hidden()).toEqual(['m1']);
  declared(useResendZaloMessages).onSuccess('failed');
  expect(mock.success).not.toHaveBeenCalled();
  expect(mock.error).toHaveBeenCalledWith(expect.stringContaining('cũng bị lỗi'));
});

it('màn hình chưa kịp đổi mà tin đã tới nơi thì không gửi lại', async () => {
  mock.jobs = [{ message_id: 'm1', payload: { type: 'text', body: 'Dạ' }, result: null, last_error: 'x' }];
  mock.rows = [row('m1', { status: 'sent' })];
  await expect(run({ messages: [failed('m1')] })).rejects.toThrow('không còn lỗi');
  expect(mock.rpc).not.toHaveBeenCalled();
});

it('không còn việc gửi cũ, hoặc tin do Tự động hoá gửi, thì nói rõ và không gửi gì', async () => {
  await expect(run({ messages: [failed('m1')] })).rejects.toThrow('Tin này không gửi lại được nữa');
  mock.jobs = [{ message_id: 'm1', payload: { type: 'text', body: 'Phòng trống hôm nay', tu_dong: true }, result: null, last_error: 'x' }];
  await expect(run({ messages: [failed('m1')] })).rejects.toThrow('Tự động hoá');
  expect(mock.rpc).not.toHaveBeenCalled();
});

it('Zalo chưa nhận chuyển tiếp lại thì nói lý do, ảnh lỗi còn nguyên để bấm lại', async () => {
  mock.jobs = [forwarded]; mock.rows = [row('a'), row('b'), row('chu')];
  mock.forward.mockResolvedValue({ recipients: [{ conversation_id: 'c1', status: 'rejected', error: 'Tài khoản Zalo chưa kết nối' }] });
  await expect(run({ messages: [failed('a')] })).rejects.toThrow('Tài khoản Zalo chưa kết nối');
  expect(hidden()).toEqual([]);
});

it('người khác vừa gửi lại đúng chùm ảnh này: máy chủ báo trùng mã thì chỉ ẩn ảnh cũ, không báo lỗi', async () => {
  mock.jobs = [album]; mock.rows = [row('a'), row('b'), row('c')];
  mock.rpc.mockImplementationOnce(async () => ({ data: null, error: { code: '23505', message: 'duplicate key value' } }));
  await expect(run({ messages: [failed('a'), failed('b'), failed('c')] })).resolves.toBe('sent');
  expect(hidden()).toEqual(['a', 'b', 'c']);
});

it.each([
  ['chữ', { message_id: 'a', payload: { type: 'text', body: 'Dạ' }, result: null, last_error: 'x' }, ['a']], ['chùm ảnh', album, ['a', 'b', 'c']],
])('máy chủ từ chối gửi lại %s thì giữ nguyên tin lỗi để bấm lại', async (_name, job, ids) => {
  mock.jobs = [job]; mock.rows = ids.map(id => row(id));
  mock.rpc.mockResolvedValue({ data: null, error: { code: '42501', message: 'Bạn không có quyền' } });
  await expect(run({ messages: ids.map(id => failed(id)) })).rejects.toMatchObject({ code: '42501' });
  expect(hidden()).toEqual([]);
});
