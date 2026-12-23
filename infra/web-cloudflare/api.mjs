import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { Buffer } from 'node:buffer';
import address from '../../api/customer-address-conversion.js';
import salary from '../../api/salary-v5-cron.js';
import { createHermesFrontendProxy } from '../hermes-broker/frontend-proxy.mjs';

const crmOrigin = 'https://chillhome.io.vn';
const workersOrigin = 'https://ihomecrm.tiem-charme.workers.dev';

// One pair of concurrency counters per Worker environment, with no shared request data.
const proxies = new WeakMap();
function hermes(env, family) {
  if (!proxies.has(env)) {
    proxies.set(env, Object.fromEntries(['connections', 'zalo'].map(name => [name,
      createHermesFrontendProxy({ family: name, upstreamOrigin: env.HERMES_UPSTREAM_ORIGIN,
        crmOrigin }),
    ])));
  }
  return proxies.get(env)[family];
}

class Reply extends EventEmitter {
  headers = new Headers();
  code = 200;
  setHeader(key, value) { this.headers.set(key, value); return this; }
  status(code) { this.code = code; return this; }
  writeHead(code, headers) { this.code = code; this.headers = new Headers(headers); }
  json(body) { this.setHeader('Content-Type', 'application/json'); this.end(JSON.stringify(body)); }
  send(body) { this.end(body); }
  end(body) {
    this.writableEnded = true;
    this.response = new Response(body, { status: this.code, headers: this.headers });
  }
}

async function readAddress(stream) {
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.byteLength;
    if (size > 4096) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function api(request, env, url) {
  const path = url.pathname;
  const family = /^\/api\/hermes\/(connections|zalo)\//.exec(path)?.[1];
  if (env.STAGE !== 'production' || (!family && !['/api/customer-address-conversion', '/api/salary-v5-cron'].includes(path))) {
    return Response.json({ error: 'not_found' }, { status: 404 });
  }
  const incoming = request.body ? Readable.fromWeb(request.body) : Readable.from([]);
  incoming.headers = Object.fromEntries(request.headers);
  incoming.headers.host = url.host;
  // Only an exact same-origin request on the production alias can use the
  // broker's existing CRM origin. The proxy still checks Fetch Metadata and JWT.
  if (family && url.origin === workersOrigin && incoming.headers.origin === workersOrigin) {
    incoming.headers.host = new URL(crmOrigin).host;
    incoming.headers.origin = crmOrigin;
  }
  incoming.rawHeaders = Object.entries(incoming.headers).flat();
  incoming.url = path + url.search;
  incoming.method = request.method;
  const reply = new Reply();
  const cancel = () => incoming.emit('aborted');
  request.signal.addEventListener('abort', cancel, { once: true });
  try {
    if (family) await hermes(env, family)(incoming, reply);
    else if (path === '/api/customer-address-conversion') {
      if (request.method === 'POST') incoming.body = await readAddress(incoming);
      await address(incoming, reply, env);
    } else {
      if (!['GET', 'POST'].includes(request.method)) return new Response(null, { status: 405 });
      const jobs = url.searchParams.getAll('job');
      incoming.query = { job: jobs.length === 1 ? jobs[0] : '' };
      await salary(incoming, reply, env);
    }
    return reply.response;
  } finally {
    request.signal.removeEventListener('abort', cancel);
    incoming.destroy();
  }
}
