// Exercise the packaged bundle using workerd and synthetic server bindings only.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { Miniflare, Response as MockResponse } from 'miniflare';
import { getWorkerDir } from '@cloudflare/build-output-utils';
import { encoder, encoderInfo } from './ocr.mjs';

const directory = getWorkerDir(process.cwd());
const config = JSON.parse(await readFile(join(directory, 'worker.config.json'), 'utf8'));
const stage = config.env.STAGE.value;
assert.equal(config.workersDev, stage === 'production');
assert.equal(config.previewUrls, false);
const origin = 'https://' + config.domains[0];
const env = Object.fromEntries(Object.entries(config.env).map(([key, binding]) => [
  key, binding.type === 'secret' ? { type: 'text', value: key === 'HERMES_UPSTREAM_ORIGIN' ?
    'https://example.invalid' : 'fixture-only' } : binding,
]));
let forwarded = 0;
async function synthetic(req) {
  if (req.url !== 'https://example.invalid/api/hermes/connections/list' || req.method !== 'POST' ||
    req.headers.get('origin') !== origin || await req.text() !== '{}') throw new Error('Unexpected outbound request');
  forwarded++;
  return new MockResponse('{"synthetic":true}', { headers: { 'content-type': 'application/json' } });
}
const runtime = new Miniflare({ host: '127.0.0.1', cf: false, workers: [{
  config: { name: config.name, env, compatibilityDate: config.compatibilityDate,
    compatibilityFlags: config.compatibilityFlags, assets: { ...config.assets, hasUserWorker: true, directory: join(directory, 'assets') },
    manifest: { mainModule: 'index.mjs', modules: {
      'index.mjs': { type: 'esm', contents: await readFile(join(directory, 'bundle/index.mjs'), 'utf8') },
    } },
  },
  dev: { outboundService: { type: 'fetcher', handler: synthetic } },
}] });
try {
  const req = (path, init) => runtime.dispatchFetch(origin + path, init);
  if (stage !== 'production') {
    for (const path of ['/', '/assets/x.js', '/api/demo-reset']) assert.equal((await req(path)).status, 401);
    const user = stage === 'docs' ? 'docs' : 'preview';
    const headers = { authorization: 'Basic ' + Buffer.from(user + ':fixture-only').toString('base64') };
    const html = await req('/', { headers });
    assert.equal(html.status, 200);
    assert.match(await html.text(), /<html/);
    assert.match(html.headers.get('cache-control'), /no-store/);
    assert.equal((await req('/api/demo-reset', { method: 'POST', headers })).status, stage === 'docs' ? 403 : 404);
    assert.equal(config.triggers.length, 0);
    if (stage !== 'docs') {
      const unlocked = await req('/', { headers: { 'x-preview-key': 'fixture-only' } });
      const cookie = unlocked.headers.get('set-cookie')?.split(';')[0];
      assert.ok(cookie?.startsWith('__Host-ihome-preview='));
      assert.equal((await req('/login', { headers: { cookie } })).status, 200);
      assert.equal((await req('/', { headers: { cookie: cookie + 'broken' } })).status, 401);
    }
  } else {
    for (const path of ['/', '/login', '/r/invalid-test', '/qt/invalid-test']) {
      const res = await req(path);
      if (res.status !== 200) console.error((await res.text()).slice(0, 500));
      assert.equal(res.status, 200, path);
      assert.ok((await res.text()).includes('name="build-sha" content="' + config.env.RELEASE_SHA.value + '"'));
      assert.ok(res.headers.get('content-security-policy').includes("script-src 'self'"));
      assert.equal(res.headers.get('cache-control'), 'no-cache');
    }
    for (const path of ['/api/no-such-op', '/assets/absent.js', '/ocr-assets/absent.onnx', '/qr-assets/absent.wasm']) {
      const res = await req(path);
      assert.equal(res.status, 404, path);
      assert.match(res.headers.get('cache-control'), /no-store/);
    }
    assert.equal((await req('/api/salary-v5-cron?job=digest')).status, 401);
    assert.equal((await req('/api/customer-address-conversion', { method: 'POST', body: '{}' })).status, 401);
    for (const family of ['connections', 'zalo']) {
      const res = await req('/api/hermes/' + family + '/list', { method: 'POST',
        headers: { origin, 'content-type': 'application/json' }, body: '{}' });
      assert.equal(res.status, 401, await res.text());
    }
    const proxy = await req('/api/hermes/connections/list', { method: 'POST',
      headers: { origin, 'content-type': 'application/json', authorization: 'Bearer fixture.payload.test' }, body: '{}' });
    assert.equal(proxy.status, 200, await proxy.clone().text());
    assert.deepEqual(await proxy.json(), { synthetic: true });
    assert.equal(forwarded, 1);
    const alias = 'https://ihomecrm.tiem-charme.workers.dev';
    const post = (host, from, extra = {}, family = 'connections') =>
      runtime.dispatchFetch(host + '/api/hermes/' + family + '/list', { method: 'POST',
        headers: { origin: from, 'content-type': 'application/json', ...extra }, body: '{}' });
    const bearer = { authorization: 'Bearer fixture.payload.test' };
    for (const family of ['connections', 'zalo']) {
      assert.equal((await post(alias, alias, {}, family)).status, 401);
      assert.equal((await post(alias, origin, bearer, family)).status, 403);
      assert.equal((await post(origin, alias, bearer, family)).status, 403);
      assert.equal((await post(alias, alias, { ...bearer, 'sec-fetch-site': 'cross-site' }, family)).status, 403);
      for (const host of [...config.domains.slice(1), 'other.tiem-charme.workers.dev']) {
        assert.equal((await post('https://' + host, 'https://' + host, bearer, family)).status, 403);
      }
    }
    assert.equal(forwarded, 1);
    assert.equal((await post(alias, alias, { ...bearer, 'sec-fetch-site': 'same-origin' })).status, 200);
    assert.equal(forwarded, 2);
    const model = await req(encoder);
    assert.equal(model.status, 200);
    assert.match(model.headers.get('cache-control'), /immutable/);
    const bytes = Buffer.from(await model.arrayBuffer());
    assert.equal(bytes.length, encoderInfo.bytes);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), encoderInfo.sha256);
    console.log('Verified OCR model ' + bytes.length + ' bytes, SHA-256 OK');
  }
  console.log('Worker smoke OK: ' + stage);
} finally {
  await runtime.dispose();
}
