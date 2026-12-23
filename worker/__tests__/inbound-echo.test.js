import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('zca-js', () => ({ ThreadType: { User: 0, Group: 1 } }));

const state = vi.hoisted(() => ({ messages: [] }));
vi.mock('../lib/ctx.js', () => ({
  log: () => {}, orgOf: () => 'org', sessions: new Map(), chunk: rows => [rows],
  // Bản giả của zalo_worker_ingest_message_v1; hàm SQL thật được kiểm ở inbound-ingest-db.test.js.
  sb: { rpc: (name, { p_message: row }) => ({ abortSignal: async () => {
    if (name !== 'zalo_worker_ingest_message_v1') throw new Error(name);
    const fresh = !state.messages.some(message => message.zalo_msg_id === row.zalo_msg_id);
    if (fresh) state.messages.push({ id: `echo-${row.zalo_msg_id}`, ...row, status: row.direction === 'out' ? 'sent' : 'delivered' });
    return { data: { conversation: { id: 'conv', unread_count: 0 }, conversation_created: false, message_new: fresh }, error: null };
  } }), from: table => { throw new Error(`handleInbound không được gọi thẳng bảng ${table}`); } },
}));
vi.mock('../lib/auto-reply.js', () => ({ xuLyTinDen: vi.fn() }));
import { handleInbound, rawSubset } from '../lib/inbound.js';
import { sessions } from '../lib/ctx.js';

const pending = (id, extra = {}) => ({
  id, account_id: 'account', organization_id: 'org', conversation_id: 'conv',
  direction: 'out', status: 'pending', msg_type: 'image', zalo_msg_id: null,
  created_at: new Date().toISOString(), media_url: `https://storage.test/${id}`, ...extra,
});
beforeEach(() => {
  state.messages.length = 0;
  sessions.set('account', { hermesIngress: { privacy: async () => ({ status: 'shared' }) } });
});

describe('self-listen echoes use exact provider identity', () => {
  it('preserves the provider display name for group senders outside the friends list', () => {
    expect(rawSubset({ data: { msgId: 'm', uidFrom: '42', dName: ' An ' } })).toMatchObject({ uidFrom: '42', senderName: 'An' });
  });
  it('does not attach the second album echo to the oldest pending image', async () => {
    state.messages.push(pending('first'), pending('second'));
    await handleInbound('account', 'owner', { isSelf: true, threadId: 'thread', data: {
      msgId: 'provider-second', msgType: 'chat.photo', content: { href: 'https://cdn.test/second' },
    } });
    expect(state.messages.find(row => row.id === 'first')).toMatchObject({ status: 'pending', zalo_msg_id: null, media_url: 'https://storage.test/first' });
    expect(state.messages.find(row => row.id === 'second')).toMatchObject({ status: 'pending', zalo_msg_id: null });
    expect(state.messages.find(row => row.zalo_msg_id === 'provider-second')).toMatchObject({ id: 'echo-provider-second', status: 'sent' });
  });
  it('does not claim a phone message with the same text as a pending web send', async () => {
    state.messages.push(pending('web', { msg_type: 'text', body: 'Cùng nội dung' }));
    const echo = { isSelf: true, threadId: 'thread', data: { msgId: 'phone-id', msgType: 'webchat', content: 'Cùng nội dung' } };
    await handleInbound('account', 'owner', echo);
    await handleInbound('account', 'owner', echo);
    expect(state.messages.find(row => row.id === 'web')).toMatchObject({ status: 'pending', zalo_msg_id: null });
    expect(state.messages.filter(row => row.zalo_msg_id === 'phone-id')).toHaveLength(1);
    expect(state.messages.find(row => row.zalo_msg_id === 'phone-id').id).toBe('echo-phone-id');
  });
});
