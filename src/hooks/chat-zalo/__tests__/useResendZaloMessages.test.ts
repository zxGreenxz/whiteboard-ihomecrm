import { beforeEach, expect, it, vi } from 'vitest';
import type { ZaloMessage } from '@/components/chat-zalo/types';
import type { ResendInput, ResendResult } from '../useResendZaloMessages';

const mock = vi.hoisted(() => ({ rpc: vi.fn(), forward: vi.fn(), jobs: [] as unknown[], quoted: null as unknown }));
vi.mock('@tanstack/react-query', () => ({ useMutation: (options: unknown) => options, useQueryClient: () => ({ invalidateQueries: vi.fn() }) }));
vi.mock('@/hooks/useZaloChat', () => ({ QK: { messages: (id: string) => ['zalo-messages', id], conversations: ['zalo-conversations'] } }));
vi.mock('../useForwardZaloMedia', () => ({ useForwardZaloMedia: () => ({ mutateAsync: mock.forward }) }));
vi.mock('@/integrations/supabase/client', () => {
  const query = (table: string) => {
    const chain: Record<string, unknown> = {};
    for (const step of ['select', 'eq', 'not', 'gte', 'lte', 'order']) chain[step] = () => chain;
    chain.limit = () => table === 'zalo_send_queue' ? Promise.resolve({ data: mock.jobs, error: null }) : chain;
    chain.maybeSingle = () => Promise.resolve({ data: mock.quoted, error: null });
    return chain;
  };
  return { supabase: { rpc: mock.rpc, from: query } };
});
import { useResendZaloMessages } from '../useResendZaloMessages';

// `useMutation` giả trả lại đúng phần khai báo, nên gọi thẳng được việc gửi lại mà không cần dựng màn.
const declared = (hook: typeof useResendZaloMessages) => hook() as unknown as { mutationFn: (v: ResendInput) => Promise<ResendResult> };
const run = (input: Omit<ResendInput, 'conversationId'>) => declared(useResendZaloMessages).mutationFn({ conversationId: 'c1', ...input });
const sent = (name: string) => mock.rpc.mock.calls.filter(call => call[0] === name).map(call => call[1]);
const failed = (id: string, over: Partial<ZaloMessage> = {}): ZaloMessage => ({ id, dir: 'out', tick: 'failed', createdAt: '2026-12-28T10:00:00Z', ...over });
beforeEach(() => { vi.clearAllMocks(); mock.jobs = []; mock.quoted = null; mock.rpc.mockResolvedValue({ data: {}, error: null }); });

it('gửi lại chữ kèm người được nhắc và đúng tin đang trả lời, rồi ẩn tin lỗi', async () => {
  const mentions = [{ uid: '12', pos: 0, len: 4 }], reply = { name: 'Chị Hoa', text: 'Phòng còn không em' };
  mock.jobs = [{ message_id: 'm1', payload: { type: 'text', body: '@Hoa dạ còn chị', reply_to: reply, mentions, target_msg_id: '777' }, result: null, last_error: 'ACCOUNT_DISCONNECTED' }];
  mock.quoted = { id: 'goc' };
  await expect(run({ messages: [failed('m1')] })).resolves.toBe('sent');
  expect(sent('zalo_send_message')).toEqual([{
    p_conversation_id: 'c1', p_type: 'text', p_body: '@Hoa dạ còn chị', p_cli_msg_id: 'resend:m1',
    p_reply_to: reply, p_mentions: mentions, p_reply_to_message_id: 'goc',
  }]);
  expect(sent('zalo_delete_message_for_me')).toEqual([{ p_message_id: 'm1' }]);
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

it('chùm ảnh chỉ gửi lại ảnh chưa tới, chú thích đã đi cùng ảnh đầu thì không gửi lần nữa', async () => {
  mock.jobs = [{ message_id: 'a', payload: { type: 'image', body: 'Phòng 302', message_ids: ['a', 'b', 'c'], attachments: [{ url: '1' }, { url: '2' }, { url: '3' }] }, result: null, last_error: 'x' }];
  await run({ messages: [failed('a', { tick: 'sent' }), failed('b'), failed('c')] });
  expect(sent('zalo_send_media')).toEqual([expect.objectContaining({ p_kind: 'image', p_media: [{ url: '2' }, { url: '3' }], p_caption: undefined, p_cli_msg_id: 'resend:b' })]);
  expect(sent('zalo_delete_message_for_me')).toEqual([{ p_message_id: 'b' }, { p_message_id: 'c' }]);
});

it('ảnh chuyển tiếp thì chuyển tiếp lại từ tin gốc và ẩn luôn dòng chú thích cũ', async () => {
  mock.forward.mockResolvedValue({ recipients: [{ conversation_id: 'c1', status: 'queued' }] });
  mock.jobs = [{ message_id: 'a', payload: { kind: 'forward_media', source_message_ids: ['g1', 'g2'], message_ids: ['a', 'b', 'chu'], caption: 'Phòng 302', caption_message_id: 'chu' }, result: null, last_error: 'x' }];
  await run({ messages: [failed('a'), failed('b')] });
  expect(mock.forward).toHaveBeenCalledWith({ sourceMessageIds: ['g1', 'g2'], conversationIds: ['c1'], requestId: 'a' });
  expect(sent('zalo_delete_message_for_me').map(args => args.p_message_id)).toEqual(['a', 'b', 'chu']);
});

it('không còn việc gửi cũ, hoặc tin do Tự động hoá gửi, thì nói rõ và không gửi gì', async () => {
  await expect(run({ messages: [failed('m1')] })).rejects.toThrow('Tin này không gửi lại được nữa');
  mock.jobs = [{ message_id: 'm1', payload: { type: 'text', body: 'Phòng trống hôm nay', tu_dong: true }, result: null, last_error: 'x' }];
  await expect(run({ messages: [failed('m1')] })).rejects.toThrow('Tự động hoá');
  expect(mock.rpc).not.toHaveBeenCalled();
});

it('máy chủ từ chối thì giữ nguyên tin lỗi để bấm lại', async () => {
  mock.jobs = [{ message_id: 'm1', payload: { type: 'text', body: 'Dạ' }, result: null, last_error: 'x' }];
  mock.rpc.mockResolvedValue({ data: null, error: { code: '42501', message: 'Bạn không có quyền' } });
  await expect(run({ messages: [failed('m1')] })).rejects.toMatchObject({ code: '42501' });
  expect(sent('zalo_delete_message_for_me')).toEqual([]);
});
