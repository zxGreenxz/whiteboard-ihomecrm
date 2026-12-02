import outboundPresence from './outbound-presence.json' with { type: 'json' };

const presenceTtl = { typing: 10_000, seen: 300_000 };

export function presenceDeadline(job) {
  const action = job.payload?.action;
  if (job.message_id || (action !== 'seen' && action !== 'typing')) return null;
  const created = Date.parse(job.created_at);
  return Number.isFinite(created) ? created + presenceTtl[action] : null;
}

export function nextSessionWait(job, now = Date.now()) {
  const previous = /^WAITING_SESSION: (\d+)s\b/.exec(job.last_error ?? '');
  const seconds = previous ? Math.min(300, Math.max(15, Number(previous[1]) * 2)) : 15;
  const deadline = presenceDeadline(job);
  return {
    last_error: `WAITING_SESSION: ${seconds}s — đang chờ tài khoản kết nối`,
    not_before: new Date(Math.min(now + seconds * 1000, deadline ?? Infinity)).toISOString(),
  };
}

// A scheduled job can enter WAITING_SESSION only after its original due time.
// Claimed jobs and uncertain provider outcomes must never be woken here.
export function wakeSessionJobs(db, accountId, orgId) {
  return db.from('zalo_send_queue').update({ not_before: null, last_error: null })
    .eq('channel', 'personal').eq('account_id', accountId).eq('organization_id', orgId)
    .eq('status', 'queued').is('provider_started_at', null).like('last_error', 'WAITING\\_SESSION:%');
}

export async function finishObsoletePresence(db, job, now = Date.now()) {
  const action = job.payload?.action;
  if (action !== 'typing' && action !== 'seen') return false;
  const deadline = presenceDeadline(job);
  let reason;
  if (outboundPresence.enabled !== true) {
    reason = 'PRESENCE_DISABLED';
  } else if (deadline === null) {
    return false;
  } else if (deadline <= now) {
    reason = 'PRESENCE_EXPIRED';
  } else if (job.payload.action === 'seen' && job.conversation_id) {
    // Include already processed signals: an older deferred one can become due later.
    const { data, error } = await db.from('zalo_send_queue').select('id')
      .eq('channel', 'personal').eq('organization_id', job.organization_id).eq('account_id', job.account_id)
      .eq('conversation_id', job.conversation_id).eq('payload->>action', 'seen').is('message_id', null)
      .in('status', ['queued', 'processing', 'sent']).gte('created_at', job.created_at)
      .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(1).maybeSingle();
    if (error) throw error;
    if (data && data.id !== job.id) reason = 'PRESENCE_SUPERSEDED';
  }
  if (!reason) return false;
  const { error } = await db.from('zalo_send_queue').update({
    status: 'failed', last_error: reason, processed_at: new Date(now).toISOString(),
    result: { outcome: 'skipped', reason },
  }).eq('id', job.id).eq('organization_id', job.organization_id).eq('account_id', job.account_id)
    .eq('status', 'queued').eq('payload->>action', action).is('provider_started_at', null);
  if (error) throw error;
  return true;
}
