import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { processOne, transport } from './run.mjs';

const job = { state: 'reading', count: 2, lease: randomUUID(), amount: '990000', day: '2026-12-15' };
const mock = (state='linked') => {
  const actions = [];
  const call = async x => {
    actions.push(x);
    if (x.op === 'claim') return job;
    if (x.op === 'image') return Buffer.from(x.n);
    return { state: x.op === 'finish' ? state : x.op };
  };
  return { call, actions };
};
const scan = async (bytes, args) => {
  assert.deepEqual(args, { amount: job.amount, day: job.day });
  const photo = bytes.toString();
  return { photo, at: args.day + (photo === '0' ? 'T14:37' : 'T15:03:45') };
};

test('closed CRM, two same-amount credits, one ordered submission', async () => {
  for (const state of ['linked','stale','review']) {
    const { call, actions } = mock(state);
    assert.deepEqual(await processOne(call,scan), { state, count: 2 });
    assert.deepEqual(actions.map(x=>x.op), ['claim','image','image','finish']);
    assert.deepEqual(actions[3].bills.map(x => x.photo), ['0','1']);
    assert.ok(actions.slice(1).every(x => x.lease === job.lease));
  }
});

test('disabled, ambiguous proof, duplicate minute, duplicate image, unusable image, stopped job', async () => {
  for (const state of ['off','idle','busy']) {
    assert.deepEqual(await processOne(async () => ({ state }), assert.fail), { state });
  }
  for (const invalid of [null, { at: job.day + 'T14:37:25', photo: '1' }, { at: job.day + 'T15:03', photo: '0' }]) {
    const { call, actions } = mock();
    await processOne(call, (bytes,args) => bytes.toString() === '0' ? scan(bytes,args) : invalid);
    assert.deepEqual(actions.map(x=>x.op), ['claim','image','image','review']);
  }
  const { call, actions } = mock();
  await assert.rejects(processOne(call,scan,() => true));
  assert.deepEqual(actions.map(x=>x.op), ['claim','retry']);
});

test('losing a reply after finish does not submit twice, revocation stops reading', async () => {
  const { call, actions } = mock();
  await assert.rejects(processOne(async x => {
    const result = await call(x);
    if (x.op === 'finish') throw Error('lost reply');
    return result;
  }, scan));
  assert.deepEqual(actions.map(x=>x.op), ['claim','image','image','finish','retry']);
  const changed = mock();
  assert.deepEqual(await processOne(x => x.n === '1' ? { state:'off' } : changed.call(x),scan), { state:'off' });
  assert.deepEqual(changed.actions.map(x=>x.op), ['claim','image']);
});

test('fixed HTTPS destination, no redirect or credentials in payload, no unbounded response', async () => {
  const key = '9'.repeat(64);
  assert.throws(() => transport('https://invalid/',key));
  assert.throws(() => transport('a'.repeat(20),''));
  const call = transport('a'.repeat(20),key,async (url,options) => {
    assert.equal(url,'https://aaaaaaaaaaaaaaaaaaaa.supabase.co/functions/v1/bank-reconcile-worker/bill');
    assert.equal(options.redirect,'error');
    assert.ok(!options.body.includes(key));
    return new Response('z'.repeat(2049), { headers: { 'content-type':'application/json' } });
  });
  await assert.rejects(call({ op:'claim' }));
});
