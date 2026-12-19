// Chỉ xử lý ảnh JPEG do trang vệ sinh thu nhỏ, không nhận bucket, đường dẫn hoặc công ty của máy khách.
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-crew-link, x-crew-job",
  "Cache-Control": "no-store",
  "Content-Type": "application/json",
};
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const limit = 5 * 1024 * 1024;
export async function upload(request: Request, send: typeof fetch = fetch,
  env: (name: string) => string | undefined = (k) => Deno.env.get(k)) {
  const response = (status: number, path?: string) =>
    new Response(JSON.stringify(path ? { path } : {}), { status, headers: cors });
  if (request.method === "OPTIONS") return response(200);
  const link = request.headers.get("x-crew-link") ?? "";
  const job = request.headers.get("x-crew-job") ?? "";
  if (request.method !== "POST" || link.length !== 72 || !uuid.test(link.slice(0, 36)) ||
    !uuid.test(link.slice(36)) || !uuid.test(job)) return response(403);
  const size = Number(request.headers.get("Content-Length"));
  if (request.headers.get("Content-Type") !== "image/jpeg" || !request.body || size > limit) return response(400);
  const base = env("SUPABASE_URL")?.replace(/\/$/, "");
  const key = env("SUPABASE_SERVICE_ROLE_KEY");
  if (!base || !key) return response(503);
  const headers = { apikey: key, Authorization: "Bearer " + key };
  try {
    const input = request.body.getReader();
    const chunks: ArrayBuffer[] = [];
    let total = 0;
    for (;;) {
      const { value, done } = await input.read();
      if (done) break;
      total += value.length;
      if (total > limit) {
        await input.cancel();
        return response(413);
      }
      chunks.push(value.slice().buffer);
    }
    const image = new Blob(chunks, { type: "image/jpeg" });
    const signature = new Uint8Array(await image.slice(0, 3).arrayBuffer());
    const tail = new Uint8Array(await image.slice(-2).arrayBuffer());
    if (image.size < 100 || signature[0] !== 255 || signature[1] !== 216 || signature[2] !== 255 ||
      tail[0] !== 255 || tail[1] !== 217) return response(400);
    const permit = await send(base + "/rest/v1/rpc/crew_work_v1", {
      method: "POST", redirect: "error", headers: { ...headers, "Content-Type": "application/json", "Content-Profile": "public" },
      signal: AbortSignal.timeout(8000),
      body: JSON.stringify({ p_token: link, p_job: job, p_action: "photo" }),
    });
    if (!permit.ok) return response(403);
    const path = (await permit.json())?.path;
    if (typeof path !== "string" || path.length !== 77 || !uuid.test(path.slice(0, 36)) ||
      !uuid.test(path.slice(37, 73)) || path[36] !== "/" || !path.endsWith(".jpg")) return response(503);
    const result = await send(base + "/storage/v1/object/cleaning-evidence/" + path, {
      method: "POST", body: image, redirect: "error", signal: AbortSignal.timeout(18000),
      headers: { ...headers, "Content-Type": "image/jpeg", "x-upsert": "false" },
    });
    return result.ok ? response(200, path) : response(503);
  } catch {
    return response(503);
  }
}
if (import.meta.main) Deno.serve((req) => upload(req));
