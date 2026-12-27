import { existsSync } from 'node:fs';
import path from 'node:path';
import { log, sb, sessions, SESSION_DIR, sleep } from './ctx.js';
import { isLeaseActive } from './lease.js';
import { getNativeBridge } from './hermes-native-bridge.js';
import { loadSession, saveSession } from './session-store.js';
import { commitBatch, failed, finish, matchesJob, nextBatch, plan, summary } from './phone-history.js';
import { openPhone } from './phone-source.js';
import { savePage } from './phone-inbox.js';

const running = new Set();
const waitUntil = new Map();
const stopStates = new Set(['done', 'partial', 'paused']);
const key = id => id + '.history';
const safeReasons = new Set(['phone_partial', 'phone_type', 'phone_partition', 'phone_range', 'phone_saturated',
  'row', 'database', 'privacy', 'inactive', 'checkpoint']);

// No client-controlled meta fields are interpreted as work requests.
async function publish(account, stats) {
  const scoped = q => q.eq('organization_id', account.organization_id).eq('id', account.id)
    .eq('zalo_uid', account.zalo_uid).eq('status', 'connected');
  const { data } = await scoped(sb.from('zalo_accounts').select('meta,updated_at')).single().abortSignal(AbortSignal.timeout(8000));
  if (!data || !isLeaseActive()) return false;
  const meta = { ...data.meta, history: { ...stats, at: Date.now() } };
  const result = await scoped(sb.from('zalo_accounts').update({ meta })).eq('updated_at', data.updated_at)
    .select('id').abortSignal(AbortSignal.timeout(8000));
  return !!result.data?.length;
}

async function importHistory(account, session, guard) {
  const id = account.id;
  const job = loadSession(key(id));
  if (!matchesJob(job, account)) return;
  if (stopStates.has(job.state)) {
    if (!job.published && await publish(account, summary(job))) saveSession(key(id), { ...job, published: true });
    return;
  }
  if (job.next > Date.now()) {
    waitUntil.set(id, job.next);
    return;
  }
  const privateThread = thread => !!getNativeBridge()?.isPrivateThread(id, thread);
  let device = null, published = 0, updates = Promise.resolve();
  const checkpoint = (force = false) => {
    if (!saveSession(key(id), job)) throw new Error('checkpoint');
    if (force || Date.now() - published > 20_000) {
      published = Date.now();
      const stats = summary(job);
      updates = updates.then(() => publish(account, stats)).catch(() => false);
    }
  };
  const status = value => {
    device = value;
    if (value === 3 || value === 4 || value >= 6) log('phone-history device', value);
    if (value === 3 || value === 4 || (value === 5 && job.state === 'confirm')) {
      job.state = value === 3 ? 'confirm' : 'running';
      // Keep listener callbacks free of disk I/O.
      const snapshot = summary(job);
      updates = updates.then(() => publish(account, snapshot)).catch(() => false);
    }
  };
  const verifyPrivacy = async () => {
    const decision = await session.hermesIngress?.privacy();
    if (decision?.status === 'private') throw new Error('privacy');
    if (decision?.status !== 'shared') throw new Error('inactive');
  };
  try {
    guard();
    await verifyPrivacy();
    job.state = 'running';
    delete job.reason;
    delete job.next;
    checkpoint(true);
    const phone = await openPhone(session.api, status, guard);
    if (!job.pending) {
      const threads = await phone.list(job.from);
      if (!threads.length) throw new Error('phone_empty');
      plan(job, threads, privateThread);
      checkpoint(true);
    }
    while (job.pending.length) {
      guard();
      const batch = nextBatch(job);
      if (batch.some(t => !t.group && privateThread(t.id))) throw new Error('privacy');
      device = null;
      const messages = await phone.messages(batch);
      if (batch.some(t => !t.group)) await verifyPrivacy();
      guard();
      await commitBatch(job, batch, messages, parts => savePage({ db: sb, account, api: session.api, guard, privateThread }, parts));
      checkpoint();
      await sleep(250);
    }
    finish(job);
  } catch (error) {
    const reason = safeReasons.has(error?.message) ? error.message : 'transfer';
    failed(job, reason, device === 3 && sessions.get(id) !== session ? null : device);
    if (reason === 'privacy') job.state = 'paused';
    log('phone-history', job.state, reason, 'device', device, 'pages', job.pages);
  }
  checkpoint(true);
  if (await updates && stopStates.has(job.state)) saveSession(key(id), { ...job, published: true });
}

// Called from the ordinary account poll. Never await a phone response in
// the send queue. A session change makes even an in-flight page ineligible.
export function pollHistory(account, stopping) {
  const id = account.id;
  if (account.status !== 'connected' || running.has(id) || waitUntil.get(id) > Date.now()) return;
  const current = sessions.get(id);
  if (!current || !account.zalo_uid || String(current.ownId) !== account.zalo_uid) return;
  waitUntil.set(id, Date.now() + 5000);
  if (!existsSync(path.join(SESSION_DIR, key(id) + '.json'))) return;
  const guard = () => {
    if (stopping() || !isLeaseActive() || sessions.get(id) !== current) throw new Error('inactive');
  };
  running.add(id);
  void importHistory(account, current, guard).catch(() => log('phone-history checkpoint unavailable'))
    .finally(() => running.delete(id));
}
