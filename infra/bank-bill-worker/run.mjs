import { fork } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import { writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const maxImage = 12 * 1024 * 1024;
const identifier = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const failure = () => new Error('unavailable');

async function bounded(response, limit) {
  const stream = response.body?.getReader();
  if (!stream) throw failure();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await stream.read();
      if (done) break;
      if ((size += value.byteLength) > limit) {
        await stream.cancel();
        throw failure();
      }
      chunks.push(value);
    }
    if (!size) throw failure();
    return Buffer.concat(chunks, size);
  } finally { stream.releaseLock(); }
}

// Only the dedicated Edge route. No user session and no file URLs from a job.
export function transport(project, key, send = fetch) {
  if (!/^[a-z0-9]{20}$/.test(project ?? '') || !/^[a-f0-9]{64}$/.test(key ?? '')) throw failure();
  const url = 'https://' + project + '.supabase.co/functions/v1/bank-reconcile-worker/bill';
  return async x => {
    const response = await send(url, {
      method: 'POST', headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
      body: JSON.stringify(x), redirect: 'error', signal: AbortSignal.timeout(x.op === 'image' ? 38000 : 23000),
    });
    if (response.status !== 200) { await response.body?.cancel(); throw failure(); }
    const type = response.headers.get('content-type')?.split(';')[0];
    if (x.op === 'image' && /^image\/(jpeg|webp|png)$/.test(type)) return bounded(response, maxImage);
    if (type !== 'application/json') { await response.body?.cancel(); throw failure(); }
    return JSON.parse((await bounded(response, 2048)).toString('utf8'));
  };
}

// Keep native parsers in a short-lived child. No credentials are passed in its
// environment. A stuck codec cannot block the next job or exhaust a long-lived heap.
export function isolate(bytes, expected) {
  return new Promise((resolve, reject) => {
    const child = fork(new URL('./scan-child.mjs', import.meta.url), [], {
      serialization: 'advanced', stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      execArgv: ['--max-old-space-size=256'], windowsHide: true,
      env: { NODE_ENV: 'production', UV_THREADPOOL_SIZE: '2', ...(
        process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH } : {}) },
    });
    let result;
    const timer = setTimeout(() => child.kill('SIGKILL'), 100_000);
    child.once('message', value => { result = value; });
    child.once('error', () => { clearTimeout(timer); reject(failure()); });
    child.once('exit', code => {
      clearTimeout(timer);
      if (code === 0 && result !== undefined) resolve(result);
      else reject(failure());
    });
    child.send({ bytes, expected }, error => { if (error) child.kill('SIGKILL'); });
  });
}

export async function processOne(call, scan = isolate, stopping = () => false) {
  const job = await call({ op: 'claim' });
  if (['busy', 'idle', 'off'].includes(job.state)) return { state: job.state };
  const { lease, count, amount, day } = job;
  if (job.state !== 'reading' || !identifier.test(lease) || !Number.isInteger(count) || count < 1 || count > 5 ||
      !/^[1-9]\d{0,17}$/.test(amount) || !/^\d{4}-\d\d-\d\d$/.test(day)) throw failure();
  try {
    const bills = [];
    for (let pos = 0; pos < count; pos++) {
      if (stopping()) throw failure();
      const bytes = await call({ op: 'image', lease, n: String(pos) });
      if (!Buffer.isBuffer(bytes)) {
        if (['stale','off'].includes(bytes.state)) return { state: bytes.state };
        throw failure();
      }
      const read = await scan(bytes, { amount, day });
      if (stopping()) throw failure();
      if (!read || bills.some(v => v.photo === read.photo || v.at.slice(0,16) === read.at.slice(0,16))) {
        const result = await call({ op: 'review', lease });
        if (!['review','off','stale'].includes(result.state)) throw failure();
        return { state: result.state, count };
      }
      bills.push(read);
    }
    const result = await call({ op: 'finish', lease, bills });
    if (!['linked','review','off','stale','retry'].includes(result.state)) throw failure();
    return { state: result.state, count };
  } catch {
    // If the commit succeeded but the reply was lost, this lease has already
    // been invalidated. We never resubmit the evidence or guess the outcome.
    await call({ op: 'retry', lease }).catch(() => {});
    throw failure();
  }
}

async function main() {
  const call = transport(process.env.BILL_PROJECT, process.env.BILL_TOKEN);
  delete process.env.BILL_TOKEN;
  const controller = new AbortController();
  const stop = () => controller.abort();
  for (const name of ['SIGTERM', 'SIGINT']) process.once(name, stop);
  let previous;
  while (!controller.signal.aborted) {
    let delay = 60_000;
    try {
      const { state, count } = await processOne(call, isolate, () => controller.signal.aborted);
      if (state !== previous || count) console.log(state, count ?? 0);
      previous = state;
      await writeFile('/tmp/bill-alive', String(Date.now()), { mode: 0o600 });
      if (count && state !== 'off') delay = 4000;
    } catch {
      if (!controller.signal.aborted) console.error('temporarily unavailable');
      previous = undefined;
    }
    await wait(delay, undefined, { signal: controller.signal }).catch(() => {});
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => { console.error('worker unavailable'); process.exitCode = 1; });
}
