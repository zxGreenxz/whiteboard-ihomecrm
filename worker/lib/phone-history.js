// Durable state contains only the scoped work list and aggregate counters.
// Each interval is inclusive. A checkpoint represents a fully acknowledged
// write. After a crash the same page can safely hit the unique index again.
export const HISTORY_START = Date.parse('2021-01-01T00:00:00+07:00');
const DAY = 86_400_000;
const LIMIT = 1000;
const scope = a => [a.organization_id, a.id, a.zalo_uid, a.user_id];
export function matchesJob(job, account) {
  return job?.version === 1 && scope(account).every((id, i) => !!id && id === job.scope[i]);
}

export function newHistory(account, to = Date.now()) {
  return {
    version: 1, scope: scope(account), from: HISTORY_START, to, state: 'queued',
    total: 0, done: 0, groups: 0, doneGroups: 0, messages: 0, inserted: 0,
    empty: 0, excluded: 0, skipped: 0, unresolved: 0, failures: 0, retries: 0,
    pages: 0, oldest: null, pending: null, blocked: [],
  };
}

export function summary(job) {
  const { state, from, to, total, done, groups, doneGroups, messages, inserted, empty,
    excluded, skipped, unresolved, retries, pages, oldest, next, reason } = job;
  return { state, from, to, total, done, groups, doneGroups, messages, inserted, empty,
    excluded, skipped, unresolved, retries, pages, oldest, next, reason, blocked: job.blocked.length };
}

export function plan(job, threads, isPrivate) {
  job.pending = [];
  job.total = threads.length;
  // Recent and older contacts are interleaved with groups. Rotate dense
  // threads to the back so a single group cannot starve the rest of the list.
  const groups = [], people = [];
  for (const t of threads) {
    if (t.group) job.groups++;
    if (!t.id) { job.unresolved++; continue; }
    if (!t.group && isPrivate(t.id)) { job.excluded++; continue; }
    const to = Math.min(job.to, t.last || job.to);
    if (to < job.from) { job.skipped++; continue; }
    const from = t.group ? Math.max(job.from, to - 90 * DAY + 1) : job.from;
    (t.group ? groups : people).push({ ...t, from, to, limit: LIMIT, count: 0, stack: [] });
  }
  while (people.length || groups.length) job.pending.push(...groups.splice(0, 1), ...people.splice(0, 12));
}

export function nextBatch(job) {
  const batch = [];
  let groups = 0;
  for (const t of job.pending) {
    if (batch.length >= (job.failures ? 1 : 13) || (t.group && ++groups > 2)) break;
    batch.push(t);
  }
  return batch;
}

// Never infer the direction of provider truncation. Bisect full ranges
// and re-read both halves, including all ties at millisecond boundaries.
export async function commitBatch(job, batch, results, persist) {
  const ready = [];
  const work = batch.map(t => ({ ...t, stack: [...t.stack] }));
  const remaining = [], complete = [];
  for (const t of work) {
    const messages = results.get(t.partition);
    if (!messages || messages.some(m => !Number.isSafeInteger(m.timestamp) || m.timestamp < t.from - 1 || m.timestamp > t.to)) {
      throw new Error('phone_range');
    }
    if (messages.length >= t.limit) {
      if (t.from === t.to) throw new Error('phone_saturated');
      const mid = t.from + Math.floor((t.to - t.from) / 2);
      t.stack.push([t.from, mid]);
      t.from = mid + 1;
      remaining.push(t);
      continue;
    }
    const rows = messages.filter(m => m.timestamp >= t.from);
    t.count += rows.length;
    if (rows.length) ready.push({ thread: { ...t }, rows });
    if (t.stack.length) {
      [t.from, t.to] = t.stack.pop();
    } else if (t.from > job.from) {
      const span = (t.to - t.from + 1) * (rows.length < 100 ? 6 : 1);
      t.to = t.from - 1;
      t.from = Math.max(job.from, t.to - span + 1);
    } else {
      complete.push(t);
      continue;
    }
    remaining.push(t);
  }
  const receipt = await persist(ready);
  job.inserted += receipt.inserted;
  job.messages += receipt.messages;
  job.skipped += receipt.skipped;
  if (receipt.oldest) job.oldest = Math.min(job.oldest ?? Infinity, receipt.oldest);
  job.done += complete.length;
  job.doneGroups += complete.filter(t => t.group).length;
  job.empty += complete.filter(t => !t.count).length;
  job.pending.splice(0, batch.length);
  job.pending.push(...remaining);
  job.pages++;
  job.failures = 0;
}

export function failed(job, reason, device, now = Date.now()) {
  job.reason = reason;
  if ([3, 6, 7, 9, 10].includes(device)) {
    job.state = 'paused';
    return;
  }
  job.retries++;
  job.failures++;
  // A damaged partition must not prevent independent conversations
  // from being imported. Retain it for an explicit retry at the end.
  if (job.failures >= 4 && job.pending?.length && ['phone_range', 'phone_partial', 'phone_saturated', 'row'].includes(reason)) {
    job.blocked.push(job.pending.shift());
    job.failures = 0;
  }
  job.state = 'retry';
  job.next = now + Math.min(900_000, 5000 * 2 ** Math.min(job.failures, 8));
}

export function finish(job) {
  job.state = job.unresolved || job.skipped || job.blocked.length ? 'partial' : 'done';
  if (!job.blocked.length) delete job.reason;
  delete job.next;
}
