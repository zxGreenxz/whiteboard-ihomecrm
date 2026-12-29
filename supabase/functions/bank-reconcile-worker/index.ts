import {
  decryptPayload,
  Dependencies,
  JsonObject,
  object,
  readJson,
  reply,
  runtimeDependencies,
  sha256,
  UUID,
  validateEvent,
  validTimestamp,
} from '../_shared/bank-events.ts';
import { normalize } from './normalize.ts';
import { billRequest } from './bill.ts';

export function createHandler(deps: Dependencies = {}) {
  const { env, rpc } = runtimeDependencies(deps);
  async function call(name: string, args: JsonObject) {
    const result = await rpc('bank_rec_' + name + '_v1', args);
    if (result.error) throw new Error('rpc');
    return result.data;
  }
  async function process(ticket: string) {
    const job = await call('claim', { ticket });
    if (!object(job) || job.kind !== 'normalize' || !object(job.input)) return false;
    const { id, lease, version, input } = job;
    const finish = async (x: JsonObject) => {
      const result = await call('finish', { id, lease, version, x });
      return object(result) && result.accepted === true;
    };
    let raw;
    try {
      raw = await decryptPayload(env, input);
    } catch {
      return finish({ state: 'failed', reason: 'decrypt' });
    }
    let event;
    try {
      const meta = input.event;
      if (!object(meta) || typeof meta.externalId !== 'string' || !validTimestamp(meta.occurredAt)) {
        throw new Error();
      }
      event = validateEvent(raw, meta.externalId);
      if (
        event.event !== meta.type || event.deviceId !== meta.deviceId ||
        Math.abs(Date.parse(String(event.receivedAt)) - Date.parse(meta.occurredAt)) > 1 ||
        await sha256(JSON.stringify(event)) !== input.payloadHash
      ) throw new Error();
    } catch {
      return finish({ state: 'unknown', reason: 'metadata' });
    }
    const result = await normalize(event);
    if ('reason' in result) {
      const ignored = ['excluded', 'test', 'out', 'sender', 'no_amount'].includes(result.reason);
      return finish({ state: ignored ? 'ignored' : 'unknown', ...result });
    }
    const { observation, balance } = result;
    const prepared = await call('prepare', { id, lease, version, x: observation });
    if (!object(prepared)) return false;
    if (!prepared.mappingId) return finish({ state: 'unmapped', observation });
    const { mappingId, mapRev, settingsRev, salt } = prepared;
    if (typeof salt !== 'string' || !UUID.test(salt)) return false;
    const balanceTag = balance === null ? null : await sha256(salt + ':' + balance);
    return finish({ state: 'done', observation, mappingId, mapRev, settingsRev, balanceTag });
  }
  return async (request: Request): Promise<Response> => {
    if (request.method !== 'POST') return reply(405, { error: 'method_not_allowed' });
    if (new URL(request.url).pathname.endsWith('/bill')) return billRequest(request, env, rpc);
    try {
      const body = await readJson(request);
      if (
        !object(body) || Object.keys(body).length !== 1 || !Array.isArray(body.tickets) ||
        body.tickets.length < 1 || body.tickets.length > 100 ||
        !body.tickets.every((t) => typeof t === 'string' && UUID.test(t))
      ) return reply(400, { error: 'invalid_request' });
      // Vé độc lập. Không giữ khóa SQL giữa hai lần gọi, không xuất lỗi hoặc nội dung tin.
      let count = 0;
      const tickets = body.tickets;
      // Vé lịch tồn tại 6 phút. Ngừng nhận trước hạn, phần chưa claim do lịch lấy lại.
      const stop = performance.now() + 240_000;
      for (let i = 0; i < tickets.length && performance.now() < stop; i += 2) {
        const results = await Promise.all(tickets.slice(i, i + 2).map((t) => process(t).catch(() => false)));
        count += results.filter(Boolean).length;
      }
      return count ? reply(200, { ok: true, count }) : reply(403, { error: 'unavailable' });
    } catch {
      return reply(400, { error: 'invalid_request' });
    }
  };
}
if (import.meta.main) Deno.serve(createHandler());
