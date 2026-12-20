import { chunk } from './ctx.js';
import { classifyMessage, rawSubset } from './inbound.js';
import { redactHermesLinkMessage } from './hermes-link.js';

const types = {
  1: 'webchat', 31: 'chat.voice', 32: 'chat.photo', 36: 'chat.sticker', 37: 'chat.doodle',
  38: 'chat.recommended', 44: 'chat.video.msg', 46: 'share.file', 49: 'chat.gif',
};
const valid = id => typeof id === 'string' && /^-?[1-9]\d{0,39}$/.test(id);
const clean = s => typeof s === 'string' ? s.replaceAll('\0', '').toWellFormed() : '';
function url(s) {
  try { if (typeof s === 'string' && new URL(s).protocol === 'https:') return s; } catch { /* expired attachment */ }
  return null;
}
function content(m, type) {
  const text = clean(m.content);
  if (type === 'webchat') return text;
  let value = m.meta?.attachs?.[0];
  if (!value && text.startsWith('{')) {
    try { value = JSON.parse(text); } catch { /* fallback below */ }
  }
  if (type === 'chat.sticker') return '[Nhãn dán]';
  if (!value) return text || '[Tệp đính kèm]';
  return {
    title: clean(value.title) || (!text.startsWith('{') ? text : ''),
    description: clean(value.description), href: url(value.href), thumb: url(value.thumb),
    params: clean(value.params),
  };
}

export function historyRow(account, conv, m) {
  const globalId = valid(m.globalId) ? m.globalId : null;
  const client = valid(m.clientId) ? m.clientId : null;
  if ((!globalId && !client) || !valid(m.uidFrom) || m.msgStatus === 1 || m.msgStatus === 2 || m.meta?.ttl > 0) return null;
  const isSelf = m.uidFrom === account.zalo_uid;
  const msgType = types[m.msgType] || 'webchat';
  const event = redactHermesLinkMessage({ isSelf, threadId: conv.thread_id, data: {
    uidFrom: m.uidFrom, idTo: isSelf || conv.thread_type === 'group' ? conv.thread_id : account.zalo_uid,
    ts: m.timestamp, msgId: globalId, cliMsgId: client, msgType, content: content(m, msgType),
    original: m.content, attachments: m.meta?.attachs,
  } });
  const cm = classifyMessage(event);
  return {
    organization_id: account.organization_id, account_id: account.id, user_id: account.user_id,
    conversation_id: conv.id, direction: isSelf ? 'out' : 'in', status: isSelf ? 'sent' : 'delivered',
    msg_type: cm.msg_type, body: cm.body, media_url: cm.media_url, media_label: cm.media_label, media_meta: cm.media_meta,
    zalo_msg_id: globalId, cli_msg_id: client, created_at: new Date(m.timestamp).toISOString(),
    client_dedup_key: globalId ? null : 'phone:' + m.uidFrom + ':' + client,
    zalo_raw: { ...rawSubset(event), uidFrom: m.uidFrom, source: 'phone_history' },
  };
}

async function checked(query) {
  const { data, error } = await query.abortSignal(AbortSignal.timeout(30_000));
  if (error) throw new Error(/^(22|23)/.test(error.code) ? 'row' : 'database');
  return data;
}

export async function savePage({ db, account: a, api, guard, privateThread }, parts) {
  const stats = { inserted: 0, messages: 0, skipped: 0, oldest: null };
  if (!parts.length) return stats;
  const scope = q => q.eq('organization_id', a.organization_id).eq('account_id', a.id);
  const check = () => {
    guard();
    if (parts.some(p => !p.thread.group && privateThread(p.thread.id))) throw new Error('privacy');
  };
  check();
  const ids = parts.map(p => p.thread.id);
  const find = async () => new Map((await checked(scope(db.from('zalo_conversations')
    .select('id,thread_id,thread_type,last_message_at')).in('thread_id', ids))).map(c => [c.thread_id, c]));
  let byId = await find();
  const missing = parts.map(p => p.thread).filter(t => !byId.has(t.id));
  if (missing.length) {
    const people = missing.filter(t => !t.group).map(t => t.id);
    const profiles = new Map();
    if (people.length) {
      try {
        const result = await api.getUserInfo(people);
        for (const p of Object.values(result?.changed_profiles || {})) {
          if (people.includes(p?.userId) && p.isActive !== 0) profiles.set(p.userId, p);
        }
      } catch { /* a missing public profile must not discard message history */ }
    }
    check();
    const rows = missing.map(t => ({
      user_id: a.user_id, organization_id: a.organization_id, account_id: a.id,
      thread_id: t.id, thread_type: t.group ? 'group' : 'user', peer_zalo_uid: t.group ? null : t.id,
      peer_name: clean(profiles.get(t.id)?.displayName || profiles.get(t.id)?.zaloName) || (t.group ? 'Nhóm Zalo' : 'Khách Zalo'),
      peer_avatar_url: url(profiles.get(t.id)?.avatar),
    }));
    await checked(db.from('zalo_conversations').upsert(rows, { onConflict: 'account_id,thread_id', ignoreDuplicates: true }));
    byId = await find();
  }

  const rows = new Map(), previews = [];
  for (const { thread, rows: messages } of parts) {
    const conv = byId.get(thread.id);
    if (!conv || conv.thread_type !== (thread.group ? 'group' : 'user')) throw new Error('row');
    let last = Date.parse(conv.last_message_at) || 0;
    for (const m of messages) {
      const row = historyRow(a, conv, m);
      if (!row) { stats.skipped++; continue; }
      const key = row.zalo_msg_id || conv.id + ':' + row.client_dedup_key;
      rows.set(key, row);
      stats.oldest = Math.min(stats.oldest ?? Infinity, m.timestamp);
      last = Math.max(last, m.timestamp);
    }
    if (last > (Date.parse(conv.last_message_at) || 0)) previews.push(conv);
  }
  const values = [...rows.values()];
  stats.messages = values.length;
  // A later scan can supply a global ID for a previously client-only
  // message. Include hidden rows in this lookup and leave them untouched.
  const globalRows = values.filter(r => r.zalo_msg_id);
  const candidates = new Set(globalRows.filter(r => r.cli_msg_id).map(r =>
    'phone:' + r.zalo_raw.uidFrom + ':' + r.cli_msg_id));
  const fallback = new Set();
  if (candidates.size) {
    const conversations = [...new Set(globalRows.map(r => r.conversation_id))];
    let cursor = null;
    for (;;) {
      check();
      let query = scope(db.from('zalo_messages').select('id,conversation_id,client_dedup_key'))
        .in('conversation_id', conversations).is('zalo_msg_id', null)
        .like('client_dedup_key', 'phone:%').order('id').limit(1000);
      if (cursor) query = query.gt('id', cursor);
      const existing = await checked(query);
      for (const r of existing) {
        if (candidates.has(r.client_dedup_key)) fallback.add(r.conversation_id + '/' + r.client_dedup_key);
      }
      if (existing.length < 1000) break;
      cursor = existing.at(-1).id;
    }
  }
  const unmatched = globalRows.filter(r =>
    !fallback.has(r.conversation_id + '/phone:' + r.zalo_raw.uidFrom + ':' + r.cli_msg_id));
  for (const page of chunk(unmatched, 150)) {
    check();
    const added = await checked(db.from('zalo_messages').upsert(page, {
      onConflict: 'account_id,zalo_msg_id', ignoreDuplicates: true,
    }).select('id'));
    stats.inserted += added.length;
  }
  // No provider ID: never invent an address usable for a recall or reply.
  // Check live rows first and let the conversation's client_dedup_key
  // unique index arbitrate a replay after an interrupted write.
  for (const row of values.filter(r => !r.zalo_msg_id)) {
    check();
    const existing = await checked(scope(db.from('zalo_messages').select('id'))
      .eq('conversation_id', row.conversation_id).eq('cli_msg_id', row.cli_msg_id)
      .eq('zalo_raw->>uidFrom', row.zalo_raw.uidFrom).limit(1));
    if (existing.length) continue;
    check();
    const { error } = await db.from('zalo_messages').insert(row).abortSignal(AbortSignal.timeout(30_000));
    if (!error) stats.inserted++;
    else if (error.code !== '23505') throw new Error('database');
  }
  // Use the current visible DB row, never the phone copy of hidden/recalled
  // content. Compare-and-set avoids regressing a concurrent live preview.
  for (const list of chunk(previews, 4)) {
    await Promise.all(list.map(async conv => {
      const [latest] = await checked(scope(db.from('zalo_messages').select('body,direction,created_at'))
        .eq('conversation_id', conv.id).is('hidden_at', null).order('created_at', { ascending: false }).limit(1));
      if (!latest || Date.parse(latest.created_at) <= Date.parse(conv.last_message_at)) return;
      check();
      const patch = scope(db.from('zalo_conversations').update({
        last_message_at: latest.created_at, last_message_text: (latest.body || '[Tin nhắn]').slice(0, 240).toWellFormed(),
        last_message_dir: latest.direction,
      })).eq('id', conv.id);
      await checked(conv.last_message_at ? patch.lt('last_message_at', latest.created_at) : patch.is('last_message_at', null));
    }));
  }
  return stats;
}
