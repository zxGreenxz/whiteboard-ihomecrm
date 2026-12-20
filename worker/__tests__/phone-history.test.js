import { expect, it, vi } from 'vitest';
import { HISTORY_START, commitBatch, failed, finish, matchesJob, newHistory, nextBatch, plan, summary } from '../lib/phone-history.js';
import { historyRow, savePage } from '../lib/phone-inbox.js';
import { groupHistory } from '../lib/group-history.js';

vi.mock('zca-js', () => ({ ThreadType: { User: 0, Group: 1 } }));
vi.mock('../lib/ctx.js', () => ({
  sessions: new Map(), log: vi.fn(), sb: null,
  chunk: (rows, n) => Array.from({ length: Math.ceil(rows.length / n) }, (_, i) => rows.slice(i * n, i * n + n)),
}));
vi.mock('../lib/auto-reply.js', () => ({ xuLyTinDen: vi.fn() }));

const account = { id: 'account', organization_id: 'org', user_id: 'owner', zalo_uid: '123' };
const conv = { id: 'thread', thread_id: '567', thread_type: 'user', last_message_at: '2026-01-01' };
const msg = { globalId: '12345', clientId: '785', timestamp: HISTORY_START, uidFrom: '567', content: 'fixture', msgType: 1 };
const thread = { id: '567', partition: 'oneone/a', group: false, last: HISTORY_START + 50 };
const empty = { messages: 0, inserted: 0, skipped: 0 };
const jobWithThread = () => {
  const job = newHistory(account);
  plan(job, [thread], () => false);
  return job;
};

it('pins the account, owner, company and device, and does not publish private data', () => {
  const job = newHistory(account);
  expect(new Date(job.from).toISOString()).toBe('2020-12-31T17:00:00.000Z');
  expect(matchesJob(job, account)).toBe(true);
  for (const k of Object.keys(account)) expect(matchesJob(job, { ...account, [k]: 'other' })).toBe(false);
  plan(job, [thread, { ...thread, id: null }, { ...thread, id: '987', group: true }], id => id === thread.id);
  expect(job.pending).toHaveLength(1);
  expect(summary(job)).toMatchObject({ total: 3, excluded: 1, unresolved: 1, groups: 1 });
  expect(JSON.stringify(summary(job))).not.toContain('oneone');
  expect(JSON.stringify(summary(job))).not.toContain('owner');
});

it('splits saturated pages, including multiple records at the same millisecond, without gaps', async () => {
  const job = jobWithThread();
  const messages = [0, 0, 1, 7, 13, 29, 30, 49, 50].map((n, i) => ({ ...msg, globalId: String(i + 1), timestamp: HISTORY_START + n }));
  job.pending[0].limit = 4;
  const saved = [];
  while (job.pending.length && job.pages < 200) {
    const batch = nextBatch(job);
    const t = batch[0];
    const slice = messages.filter(m => m.timestamp >= t.from - 1 && m.timestamp <= t.to).slice(0, t.limit);
    await commitBatch(job, batch, new Map([[thread.partition, slice]]), async rows => {
      for (const part of rows) saved.push(...part.rows);
      return empty;
    });
  }
  expect(job.done).toBe(1);
  expect(saved.map(m => m.globalId).sort()).toEqual(messages.map(m => m.globalId));
});

it('does not checkpoint a failed page or a provider response outside the requested window', async () => {
  const job = jobWithThread();
  const before = structuredClone(job);
  const fail = async () => { throw new Error('disk'); };
  await expect(commitBatch(job, nextBatch(job), new Map([[thread.partition, [msg]]]), fail)).rejects.toThrow('disk');
  await expect(commitBatch(job, nextBatch(job), new Map([[thread.partition, [{ ...msg, timestamp: thread.last + 1 }]]]), fail)).rejects.toThrow('phone_range');
  expect(job).toEqual(before);
  failed(job, 'transfer', 4, 100);
  expect(job.state).toBe('retry');
  expect(job.next).toBeGreaterThan(100);
  failed(job, 'transfer', 6);
  expect(job.state).toBe('paused');
});

it('replays an interrupted commit against the account unique key without resetting hidden or seen rows', async () => {
  const job = jobWithThread();
  const saved = new Map([['333', { hidden_at: 'yesterday', status: 'seen' }]]);
  const db = { from: table => {
    let rows = [];
    const q = {
      eq: () => q, in: () => q, select: () => q,
      is: () => q, like: () => q, order: () => q, limit: () => q,
      upsert: (values, options) => {
        expect(options).toEqual({ onConflict: 'account_id,zalo_msg_id', ignoreDuplicates: true });
        rows = values;
        return q;
      },
      abortSignal: async () => {
        if (table === 'zalo_conversations') return { data: [conv] };
        const added = rows.filter(row => !saved.has(row.zalo_msg_id));
        for (const row of added) saved.set(row.zalo_msg_id, row);
        return { data: added };
      },
    };
    return q;
  } };
  const ctx = { db, account, guard: () => {}, privateThread: () => false };
  const results = new Map([[thread.partition, [msg, msg, { ...msg, globalId: '333' }]]]);
  await expect(commitBatch(job, nextBatch(job), results, async parts => {
    await savePage(ctx, parts);
    throw new Error('interrupted');
  })).rejects.toThrow('interrupted');
  const resumed = JSON.parse(JSON.stringify(job));
  await commitBatch(resumed, nextBatch(resumed), results, parts => savePage(ctx, parts));
  finish(resumed);
  expect(resumed).toMatchObject({ done: 1, messages: 2, inserted: 0, state: 'done' });
  expect(saved.size).toBe(2);
  expect(saved.get('333')).toEqual({ hidden_at: 'yesterday', status: 'seen' });
  expect(saved.get('12345')).toMatchObject({ body: 'fixture', direction: 'in', organization_id: 'org', account_id: 'account' });
  await expect(savePage({ ...ctx, privateThread: () => true }, [{ thread, rows: [msg] }])).rejects.toThrow('privacy');
});

it('does not reinsert a hidden client-only message after a global ID appears', async () => {
  const old = historyRow(account, conv, { ...msg, globalId: '0' });
  const db = { from: table => {
    const q = {
      eq: () => q, in: () => q, select: () => q,
      is: (key, value) => { expect([key, value]).toEqual(['zalo_msg_id', null]); return q; },
      like: () => q, order: () => q, limit: () => q,
      abortSignal: async () => ({ data: table === 'zalo_conversations' ? [conv] : [{ ...old, hidden_at: 'yesterday' }] }),
    };
    return q;
  } };
  const result = await savePage({ db, account, guard: () => {}, privateThread: () => false }, [{ thread, rows: [msg] }]);
  expect(result).toMatchObject({ messages: 1, inserted: 0 });
});

it('paginates 50 + 10 group messages and stops when the same cloud cursor repeats', async () => {
  const getCloudMessage = vi.fn(async (_id, cursor) => ({
    hasMore: 1, isOld: 1, lastMsgId: '50',
    groupMsgs: Array.from({ length: cursor ? 11 : 50 }, (_, i) => {
      const ts = (cursor ? 51 : 100) - i;
      return { data: { ts, msgId: String(ts) } };
    }),
  }));
  const rows = await groupHistory({ getCloudMessage }, 'group', 60);
  expect(rows).toHaveLength(60);
  expect(rows[0].data.ts).toBe(41);
  expect(getCloudMessage).toHaveBeenLastCalledWith('group', '50', { isOld: true });
  getCloudMessage.mockClear();
  expect(await groupHistory({ getCloudMessage }, 'group', 200)).toHaveLength(60);
  expect(getCloudMessage).toHaveBeenCalledTimes(2);
});

it('redacts link commands, avoids fabricating provider IDs and skips ambiguous, temporary or unsent messages', () => {
  expect(historyRow(account, conv, { ...msg, content: '/hermes-link abc' }).body).toContain('hidden');
  expect(historyRow(account, conv, { ...msg, uidFrom: '123', globalId: '0' })).toMatchObject({
    direction: 'out', client_dedup_key: 'phone:123:785', zalo_msg_id: null,
  });
  for (const overrides of [{ uidFrom: null }, { globalId: '0', clientId: '0' }, { msgStatus: 1 }, { meta: { ttl: 1 } }]) {
    expect(historyRow(account, conv, { ...msg, ...overrides })).toBeNull();
  }
});

it('scans the entire list with bounded requests and no duplicate partition per batch', async () => {
  const job = newHistory(account);
  plan(job, Array.from({ length: 2602 }, (_, i) => ({
    ...thread, id: String(i + 1), partition: 'p' + i, group: i < 98, last: job.to,
  })), () => false);
  while (job.pending.length && job.pages < 1000) {
    const batch = nextBatch(job);
    expect(batch.length).toBeLessThanOrEqual(13);
    await commitBatch(job, batch, new Map(batch.map(t => [t.partition, []])), async () => empty);
  }
  expect(job).toMatchObject({ done: 2602, doneGroups: 98, empty: 2602 });
});
