// Guard phạm vi job Zalo (PZALO-C01 ×4, re-anchor 02/09/2026): forge job phải bị
// từ chối TRƯỚC khi chạm provider. Giả lập DB bằng bảng nhỏ, không gọi Supabase.
import { describe, it, expect, vi } from 'vitest';

vi.mock('../lib/ctx.js', () => ({ sb: null, log: () => {}, sessions: new Map(), orgOf: () => 'org-A' }));

import { validateZaloCommandScope as validate, scopeNeeds, clampHistoryCount, formatScopeRejection } from '../lib/scope-guard.js';

const ACC_A = 'acc-A', ACC_B = 'acc-B';
const [M_OUT, M_IN, M_OTHER] = [1, 2, 3].map(n => `00000000-0000-4000-8000-00000000000${n}`);
const bang = {
  zalo_accounts: [
    { id: ACC_A, organization_id: 'org-A' },
    { id: ACC_B, organization_id: 'org-B' },
  ],
  zalo_conversations: [
    { id: 'conv-1', account_id: ACC_A, organization_id: 'org-A', thread_id: 'th-1', thread_type: 'user' },
    { id: 'conv-g', account_id: ACC_A, organization_id: 'org-A', thread_id: 'th-g', thread_type: 'group' },
    { id: 'conv-B', account_id: ACC_B, organization_id: 'org-B', thread_id: 'th-B', thread_type: 'user' },
  ],
  zalo_messages: [
    { id: M_OUT, account_id: ACC_A, organization_id: 'org-A', conversation_id: 'conv-1', zalo_msg_id: '111', direction: 'out', sent_by: 'user-1' },
    { id: M_IN, account_id: ACC_A, conversation_id: 'conv-1', zalo_msg_id: '222', direction: 'in', sent_by: null },
    { id: M_OTHER, account_id: ACC_A, conversation_id: 'conv-g', zalo_msg_id: '333', direction: 'out', sent_by: 'user-2' },
  ],
};

/** Trả đúng các dòng scopeNeeds hỏi, như zalo_worker_send_facts_v1 (hàm thật chạy ở send-path-rules.test.js). */
function db(attachmentAllowed = true) {
  const one = (table, test) => (bang[table] ?? []).find(test) ?? null;
  return job => {
    const need = scopeNeeds(job);
    const facts = {};
    if (need.account) facts.account = one('zalo_accounts', row => row.id === need.account);
    if (need.conversation) facts.conversation = one('zalo_conversations', row => row.id === need.conversation);
    if (need.thread) facts.thread = one('zalo_conversations', row => row.account_id === need.thread.account && row.thread_id === need.thread.thread_id);
    if (need.target) facts.target = one('zalo_messages', row => row.account_id === need.target.account && row.zalo_msg_id === need.target.zalo_msg_id);
    if (need.messages) facts.messages = bang.zalo_messages.filter(row => need.messages.includes(row.id));
    if (need.attachments) facts.attachments = need.attachments.items.map(() => attachmentAllowed);
    return facts;
  };
}
const validateZaloCommandScope = async (job, read) => validate(job, read(job));

const jobA = (extra = {}) => ({ id: 'j1', account_id: ACC_A, organization_id: 'org-A', user_id: 'user-1', ...extra });

describe('validateZaloCommandScope', () => {
  it.each([
    ['tin không tồn tại', null],
    ['tin của nick khác', { account_id: ACC_B }],
    ['tin của công ty khác', { organization_id: 'org-B' }],
    ['tin của hội thoại khác', { conversation_id: 'conv-g' }],
    ['tin khách gửi tới', { direction: 'in' }],
  ])('không ghi biên nhận vào %s', (_name, change) => {
    const job = jobA({ conversation_id: 'conv-1', message_id: M_OUT, payload: { body: 'x' } });
    const facts = db()(job);
    expect(validate(job, facts).ok).toBe(true);
    const messages = change ? facts.messages.map(row => ({ ...row, ...change })) : [];
    expect(validate(job, { ...facts, messages })).toMatchObject({ ok: false, reason: 'message_ids ngoài phạm vi' });
  });

  it('cho qua job hợp lệ: conversation của account, thread_id khớp', async () => {
    const r = await validateZaloCommandScope(jobA({ conversation_id: 'conv-1', payload: { body: 'hi', thread_id: 'th-1' } }), db());
    expect(r.ok).toBe(true);
    expect(r.conv.id).toBe('conv-1');
  });

  it('từ chối payload.thread_id lệch conversation (forge gửi sang thread khác)', async () => {
    const r = await validateZaloCommandScope(jobA({ conversation_id: 'conv-1', payload: { body: 'x', thread_id: 'th-B' } }), db());
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/thread_id lệch/);
    expect(formatScopeRejection(r)).toMatch(/^REJECTED_SCOPE:/);
  });

  it('từ chối job mượn account của org khác', async () => {
    const r = await validateZaloCommandScope({ id: 'j2', account_id: ACC_B, organization_id: 'org-A', payload: { body: 'x' } }, db());
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/khác org/);
  });

  it('từ chối conversation thuộc account khác dù cùng job.account_id', async () => {
    const r = await validateZaloCommandScope(jobA({ conversation_id: 'conv-B', payload: {} }), db());
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/account khác/);
  });

  it('không có conversation_id: thread_id phải thuộc một hội thoại của chính account', async () => {
    const ok = await validateZaloCommandScope(jobA({ payload: { action: 'typing', thread_id: 'th-1' } }), db());
    expect(ok.ok).toBe(true);
    const forge = await validateZaloCommandScope(jobA({ payload: { action: 'typing', thread_id: 'th-B' } }), db());
    expect(forge.ok).toBe(false);
  });

  it('load_history chỉ cho nhóm đã biết; count kẹp 1..200', async () => {
    const user = await validateZaloCommandScope(jobA({ conversation_id: 'conv-1', payload: { action: 'load_history', thread_id: 'th-1' } }), db());
    expect(user.ok).toBe(false);
    const group = await validateZaloCommandScope(jobA({ conversation_id: 'conv-g', payload: { action: 'load_history', thread_id: 'th-g', count: 99999 } }), db());
    expect(group.ok).toBe(true);
    expect(clampHistoryCount(99999)).toBe(200);
    expect(clampHistoryCount(0)).toBe(50);
    expect(clampHistoryCount('abc')).toBe(50);
  });

  it('react/recall: target_msg_id phải thuộc hội thoại; recall chỉ tin OUT của chính mình', async () => {
    const reactOk = await validateZaloCommandScope(jobA({ conversation_id: 'conv-1', payload: { action: 'react', thread_id: 'th-1', target_msg_id: '222', emoji: '👍' } }), db());
    expect(reactOk.ok).toBe(true);
    const reactForeign = await validateZaloCommandScope(jobA({ conversation_id: 'conv-1', payload: { action: 'react', thread_id: 'th-1', target_msg_id: '333' } }), db());
    expect(reactForeign.ok).toBe(false);
    const recallOwn = await validateZaloCommandScope(jobA({ conversation_id: 'conv-1', payload: { action: 'recall', thread_id: 'th-1', target_msg_id: '111' } }), db());
    expect(recallOwn.ok).toBe(true);
    const recallInbound = await validateZaloCommandScope(jobA({ conversation_id: 'conv-1', payload: { action: 'recall', thread_id: 'th-1', target_msg_id: '222' } }), db());
    expect(recallInbound.ok).toBe(false);
    const recallOthers = await validateZaloCommandScope(jobA({ conversation_id: 'conv-g', payload: { action: 'recall', thread_id: 'th-g', target_msg_id: '333' } }), db());
    expect(recallOthers.ok).toBe(false);
    expect(recallOthers.reason).toMatch(/chính mình/);
  });

  it('only admits a directory sync for the selected account without a thread or message', async () => {
    const sync = { action: 'sync_groups' };
    expect((await validateZaloCommandScope(jobA({ payload: sync }), db())).ok).toBe(true);
    for (const extra of [{ conversation_id: 'conv-g' }, { message_id: M_OUT }, { payload: { ...sync, kind: 'forward_media' } }]) {
      expect((await validateZaloCommandScope(jobA({ payload: sync, ...extra }), db())).ok).toBe(false);
    }
  });

  it('job không đụng thread (find_user, sticker_list) chỉ cần account hợp lệ', async () => {
    const r = await validateZaloCommandScope(jobA({ payload: { action: 'find_user', phone: '0900' } }), db());
    expect(r.ok).toBe(true);
    expect(r.conv).toBeNull();
  });

  it('rejects media message IDs from another conversation before storage access', async () => {
    const result = await validateZaloCommandScope(jobA({ conversation_id: 'conv-1', message_id: M_OUT,
      payload: { type: 'image', message_ids: [M_OTHER], attachments: [{ bucket: 'zalo-media', path: 'acc-A/image.png' }] },
    }), db());
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/message_ids ngoài phạm vi/);
  });

  it.each(['customer-id-cards', 'document-templates'])('rejects private bucket %s', async bucket => {
    const result = await validateZaloCommandScope(jobA({ conversation_id: 'conv-1', message_id: M_OUT,
      payload: { type: 'image', attachments: [{ bucket, path: 'acc-A/x.png' }] },
    }), db());
    expect(result.ok).toBe(false);
  });

  it('requires DB ownership for sale images and shared-org table images', async () => {
    const media = jobA({ conversation_id: 'conv-1', message_id: M_OUT,
      payload: { type: 'image', attachments: [{ bucket: 'room-sale-images', path: 'actor/photo.png' }] },
    });
    expect((await validateZaloCommandScope(media, db(false))).ok).toBe(false);
    expect((await validateZaloCommandScope(media, db(true))).ok).toBe(true);
    media.payload.attachments = [{ bucket: 'zalo-media', path: 'other-account/automation/table.png' }];
    expect((await validateZaloCommandScope(media, db(true))).ok).toBe(true);
  });
  it('distinguishes unavailable storage ownership evidence from a scope violation', async () => {
    const result = await validateZaloCommandScope(jobA({ conversation_id: 'conv-1', message_id: M_OUT,
      payload: { type: 'image', attachments: [{ bucket: 'zalo-media', path: 'acc-A/image.png' }] },
    }), () => ({ error: 'database offline' }));
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/^không đọc được/);
  });
});
