import assert from 'node:assert/strict';
import { createHandler } from './index.ts';
import { billRequest } from './bill.ts';
import { type JsonObject, sha256 } from '../_shared/bank-events.ts';

const org = crypto.randomUUID(), book = crypto.randomUUID(), lease = crypto.randomUUID();
const token = 'c'.repeat(64);
const config: Record<string, string> = {
  BANK_BILL_RUNNER_SCOPE: org + '/' + book, BANK_BILL_RUNNER_SHA256: await sha256(token),
  SUPABASE_URL: 'https://aaaaaaaaaaaaaaaaaaaa.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'internal-only',
};
const env = (n: string) => config[n];
const request = (body: JsonObject, auth = token) => new Request('https://example.invalid/bank-reconcile-worker/bill', {
  method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', authorization: 'Bearer ' + auth },
});
const image = { op: 'image', lease, n: '0' };
const item = { state: 'image', bucket: 'payment-receipts', path: 'sample/a b.jpeg', etag: '"tag"' };
const ok = (data: JsonObject) => ({ data, error: null });
const receive = async (res: Response) => {
  assert.equal(res.headers.get('cache-control')?.includes('no-store'), true);
  assert.equal(res.status, 200);
  return res.json();
};

Deno.test('bill requests are separate from normalization tickets, scope is server-only and response is minimal', async () => {
  let calls = 0;
  const rpc = async (name: string, args: JsonObject) => {
    calls++;
    assert.equal(name, 'bank_rec_bill_job_v1');
    assert.deepEqual(args, { o: org, a: book, x: { op: 'claim' } });
    return ok({ state: 'reading', lease, count: 1, amount: '900000', day: '2026-02-10', items: [item] });
  };
  const handler = createHandler({ env, rpc });
  const claim = { op: 'claim' };
  const closed = createHandler({ env: () => undefined, rpc });
  assert.equal((await closed(request(claim))).status, 403);
  for (const key of ['a'.repeat(64), '', 'internal-only', config.BANK_BILL_RUNNER_SHA256]) {
    assert.equal((await handler(request(claim,key))).status, 403);
  }
  for (const x of [{...claim,o:org}, {...claim,a:book}, {tickets:[lease]}, {...image,op:'seen'},
    {...image,n:'5'}, {...image,path:item.path}, {...image,lease:'none'}, {op:'finish',lease,bills:[{txId:org}]}]) {
    assert.equal((await handler(request(x))).status, 400);
  }
  assert.equal(calls, 0);
  assert.deepEqual(await receive(await handler(request(claim))), {
    state: 'reading', lease, count: 1, amount: '900000', day: '2026-02-10',
  });
  assert.equal(calls, 1);
});

Deno.test('only the approved image bytes are returned and recorded before delivery', async () => {
  const steps: unknown[] = [];
  const rpc = async (_: string, args: JsonObject) => {
    steps.push(args.x);
    return ok(steps.length === 1 ? item : { state: 'seen' });
  };
  const res = await billRequest(request(image), env, rpc, async (url, init) => {
    assert.equal(String(url), config.SUPABASE_URL + '/storage/v1/object/authenticated/payment-receipts/sample/a%20b.jpeg');
    assert.equal(init?.redirect, 'error');
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer internal-only');
    return new Response('fixture',{headers:{'content-type':'image/jpeg',etag:'tag'}});
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'private, no-store');
  assert.equal(await res.text(), 'fixture');
  assert.deepEqual(steps,[image,{ ...image,op:'seen',photo:await sha256('fixture') }]);
});

Deno.test('no arbitrary URL, changed image, oversized response, expired lease or raw error disclosure', async () => {
  let fetched = 0;
  const download = async () => { fetched++; return new Response('private'); };
  for (const input of [{...item,bucket:'another'}, {...item,path:'../a.png'}, {...item,path:'a/%2F.png'},
    {...item,path:'a.png?key=x'}, {...item,path:'a.jpg#f'}, {...item,path:'//evil/a.jpg'}]) {
    const res = await billRequest(request(image),env,async () => ok(input),download);
    assert.equal(res.status, 503);
    assert.ok(!(await res.text()).includes('private'));
  }
  assert.equal(fetched,0);
  for (const extra of [{etag:'new'}, {'content-length':'13000000'}, {'content-type':'text/html'}]) {
    const headers = new Headers({'content-type':'image/jpeg',etag:'tag'});
    for (const [k,v] of Object.entries(extra)) headers.set(k,v);
    const res = await billRequest(request(image),env,async () => ok(item), async () => new Response('private',{headers}));
    assert.equal(res.status,503);
  }
  const late = await billRequest(request(image),env,async (_n,b) =>
    ok((b.x as JsonObject).op === 'image' ? item : {state:'stale'}),
    async () => new Response('private',{headers:{'content-type':'image/jpeg',etag:'tag'}}));
  assert.equal(late.status,409);
  assert.ok(!(await late.text()).includes('private'));
  const failed = await billRequest(request(image),env,async () => { throw Error('hidden'); });
  assert.equal(failed.status,503);
  assert.ok(!(await failed.text()).includes('hidden'));
});
