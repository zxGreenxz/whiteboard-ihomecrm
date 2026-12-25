import {
  bearer,
  cors,
  Dependencies,
  failed,
  HASH,
  JsonObject,
  object,
  reply,
  RequestError,
  rpcError,
  runtimeDependencies,
  UUID,
} from '../_shared/bank-events.ts';
import { boundedJson, checkImage } from './image.ts';
import { route, runModel } from './router.ts';

type Deps = Dependencies & { fetcher?: typeof fetch; timeout?: number };
const result = (data: JsonObject) => reply(200, { ok: true, data });

export function createHandler(deps: Deps = {}) {
  const { rpc, env } = runtimeDependencies(deps);
  return async (request: Request): Promise<Response> => {
    if (request.method === 'OPTIONS') return new Response(null, { headers: cors });
    if (request.method !== 'POST') return reply(405, { error: 'method' });
    try {
      const token = bearer(request);
      if (
        !/^application\/json(?:;\s*charset=utf-8)?$/i.test(request.headers.get('content-type') ?? '') ||
        request.headers.has('content-encoding')
      ) throw new RequestError(415, 'content_type');
      const body = await boundedJson(request.body);
      if (
        !object(body) || !object(body.x) || typeof body.o !== 'string' || !UUID.test(body.o) ||
        typeof body.jobId !== 'string' || !UUID.test(body.jobId) || typeof body.version !== 'string' ||
        !HASH.test(body.version) ||
        !['rank', 'draft', 'receipt'].includes(String(body.x.kind))
      ) throw new RequestError(400, 'input');
      const { o, x, jobId: id, version } = body;
      const vision = x.kind !== 'rank';
      const keys = vision ? 'image,jobId,maskRev,o,version,x' : 'jobId,o,version,x';
      if (Object.keys(body).sort().join(',') !== keys || (vision && body.maskRev !== 'user-1')) {
        throw new RequestError(400, 'input');
      }
      const content_hash = vision ? await checkImage(body.image) : null;
      const call = async (name: string, args: JsonObject, auth?: string) => {
        const response = await rpc('bank_rec_' + name + '_v1', args, auth);
        if (response.error) throw rpcError(response.error.code);
        if (!object(response.data)) throw new RequestError(409, 'obsolete');
        return response.data;
      };
      // PostgREST xác thực JWT, vỏ INVOKER áp RLS. Actor chỉ lấy từ auth.uid() trong RPC đó.
      const verify = async () => {
        const answer = await call('ai', { o, x }, token);
        const data = answer.data;
        if (
          answer.ok !== true || !object(data) || data.jobId !== id || data.version !== version ||
          typeof data.actorId !== 'string' || !UUID.test(data.actorId)
        ) throw new RequestError(403, 'unavailable');
        return data;
      };
      const job = await verify();
      if (job.state === 'done') return result(job);
      const config = route(env);
      const actor_id = job.actorId;
      const claim = await call('draft', { preview_id: id, actor_id, content_hash, version });
      if (claim.state !== 'claimed') return result({ state: claim.state });
      if (claim.id !== id || typeof claim.lease !== 'string' || !UUID.test(claim.lease)) {
        throw new RequestError(409, 'obsolete');
      }
      const permit = { id, actor_id, version, lease: claim.lease };
      await verify();
      const prepared = await call('prepare', { ...permit, purpose: 'ai' });
      if (prepared.state === 'done') return result(await verify());
      if (prepared.state !== 'send') return result({ state: prepared.state });
      const outcome = await runModel(
        config,
        prepared,
        vision ? String(body.image) : null,
        deps.fetcher ?? fetch,
        deps.timeout,
      );
      const complete = (value: JsonObject) =>
        call('finish', { ...permit, x: { ...value, usageId: prepared.usageId } });
      try {
        await verify();
      } catch (error) {
        await complete({ state: 'obsolete' });
        throw error;
      }
      const saved = await complete(outcome);
      if (outcome.state !== 'done' || saved.accepted !== true) return result({ state: saved.state });
      // Không trả thẳng phản hồi mô hình, chỉ đọc kết quả đã duyệt dưới quyền hiện tại.
      return result(await verify());
    } catch (error) {
      return failed(error);
    }
  };
}
if (import.meta.main) Deno.serve(createHandler());
