import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('zca-js', () => ({ ThreadType: { User: 0, Group: 1 } }));
const state = vi.hoisted(() => ({ rows: new Map(), preview: vi.fn() }));
vi.mock('../lib/ctx.js', () => ({
  log: () => {}, orgOf: () => 'org', notifyPush: vi.fn(), sessions: new Map(),
  chunk: (rows) => [rows],
  sb: { from: (table) => {
    if (table === 'zalo_messages') return { select: () => {
      const q = { eq: () => q, in: () => q, is: () => q, like: () => q, order: () => q, limit: () => q,
        abortSignal: async () => ({ data: [...state.rows.values()].filter(row => row.client_dedup_key) }) };
      return q;
    }, upsert: (rows, options) => {
      const added = [];
      for (const row of rows) {
        if (!state.rows.has(row.zalo_msg_id)) added.push(row);
        if (!state.rows.has(row.zalo_msg_id) || !options.ignoreDuplicates) state.rows.set(row.zalo_msg_id, row);
      }
      return { select: async () => ({ data: added, error: null }) };
    } };
    const query = { select: () => query, eq: () => query, lt: () => query,
      update: patch => { state.preview(patch); return query; }, then: resolve => Promise.resolve({ error: null }).then(resolve),
      maybeSingle: async () => ({ data: { id: 'conv' }, error: null }) };
    return query;
  } },
}));
vi.mock('../lib/auto-reply.js', () => ({ xuLyTinDen: vi.fn() }));
import { upsertMessagesForThread } from '../lib/inbound.js';
import { sessions } from '../lib/ctx.js';

beforeEach(() => {
  state.rows.clear();
  state.preview.mockClear();
  sessions.set('account', { hermesIngress: { privacy: async () => ({ status: 'shared' }) } });
});
describe('history sync', () => {
  it('keeps the hidden phone copy hidden on group cloud and old message replays', async () => {
    state.rows.set('client', { conversation_id: 'conv', hidden_at: 'yesterday', client_dedup_key: 'phone:567:785' });
    const event = { data: { uidFrom: '567', cliMsgId: '785', msgId: '123', ts: 1000, msgType: 'webchat', content: 'hidden' } };
    await upsertMessagesForThread('account', 'owner', 'thread', 'group', [event]);
    expect(state.rows.size).toBe(1);
    expect(state.preview).not.toHaveBeenCalled();
  });
  it.each([
    ['chat.delete', 'Thông báo xóa tin nhắn'],
    ['chat.undo', 'Thông báo thu hồi tin nhắn'],
  ])('stores the %s history event as a system notice', async (msgType, body) => {
    await upsertMessagesForThread('account', 'owner', 'thread', 'user', [{
      isSelf: true, data: { msgId: 'notice', ts: 1000, msgType, content: {} },
    }]);
    expect(state.rows.get('notice')).toMatchObject({ msg_type: 'sys', body, media_url: null });
  });
  it('keeps a photo and its caption when Zalo supplies the image URL', async () => {
    await upsertMessagesForThread('account', 'owner', 'thread', 'user', [{
      isSelf: true, data: { msgId: 'photo', ts: 1000, msgType: 'chat.photo', content: { href: 'https://cdn.test/photo', title: 'Phòng khách' } },
    }]);
    expect(state.rows.get('photo')).toMatchObject({ msg_type: 'image', body: 'Phòng khách', media_url: 'https://cdn.test/photo' });
  });
  it('retains hosted media and seen status when the same Zalo id is replayed', async () => {
    const existing = { zalo_msg_id: 'z1', status: 'seen', media_url: 'https://storage.test/owned', media_meta: { bucket: 'zalo-media', path: 'account/owned' } };
    state.rows.set('z1', existing);
    await upsertMessagesForThread('account', 'owner', 'thread', 'user', [{
      isSelf: true, data: { msgId: 'z1', ts: 1000, msgType: 'chat.photo', content: { href: 'https://cdn.test/expiring' } },
    }]);
    expect(state.rows.get('z1')).toEqual(existing);
  });
  it('still inserts a previously unseen historical message', async () => {
    await upsertMessagesForThread('account', 'owner', 'thread', 'user', [{
      isSelf: false, data: { msgId: 'new', ts: 1000, msgType: 'webchat', content: 'hello' },
    }]);
    expect(state.rows.get('new')).toMatchObject({ body: 'hello', direction: 'in', status: 'delivered' });
  });
});
