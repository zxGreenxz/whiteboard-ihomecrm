// Cổng vệ sinh chỉ nhận ảnh đã thu nhỏ. Bản ghi âm tùy chọn luôn đi cùng ảnh.
// Máy chủ cấp tên ngẫu nhiên theo phòng và đội. Không nhận đường dẫn từ trình duyệt.
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-crew-link, x-crew-job",
  "Cache-Control": "no-store",
  "Content-Type": "application/json",
};
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const limit = 5 * 1024 * 1024;
const audioLimit = 2 * 1024 * 1024;

async function validAudio(file: Blob) {
  if (file.size < 100 || file.size > audioLimit) return false;
  const head = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  switch (file.type) {
    case "audio/webm":
      return head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3;
    case "audio/ogg":
      return String.fromCharCode(...head.slice(0, 4)) === "OggS";
    case "audio/mp4":
      return String.fromCharCode(...head.slice(4, 8)) === "ftyp";
    default:
      return false;
  }
}

export async function upload(
  request: Request,
  send: typeof fetch = fetch,
  env: (name: string) => string | undefined = (k) => Deno.env.get(k),
) {
  const response = (status: number, path?: string) =>
    new Response(JSON.stringify(path ? { path } : {}), { status, headers: cors });
  if (request.method === "OPTIONS") return response(200);
  const link = request.headers.get("x-crew-link") ?? "";
  const job = request.headers.get("x-crew-job") ?? "";
  if (
    request.method !== "POST" || link.length !== 72 || !uuid.test(link.slice(0, 36)) ||
    !uuid.test(link.slice(36)) || !uuid.test(job)
  ) return response(403);
  const type = request.headers.get("Content-Type") ?? "";
  const pair = type.startsWith("multipart/form-data;");
  if (!request.body || (!pair && type !== "image/jpeg")) return response(400);
  const max = pair ? limit + audioLimit + 4096 : limit;
  if (Number(request.headers.get("Content-Length")) > max) return response(413);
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
      if (total > max) {
        await input.cancel();
        return response(413);
      }
      chunks.push(value.slice().buffer);
    }
    let image = new Blob(chunks, { type: "image/jpeg" });
    let voice: Blob | null = null;
    if (pair) {
      const form = await new Response(image, { headers: { "Content-Type": type } }).formData().catch(() => null);
      const photo = form?.get("photo"), sound = form?.get("voice");
      if (
        !form || Array.from(form.keys()).length !== 2 || !(photo instanceof Blob) ||
        photo.type !== "image/jpeg" ||
        !(sound instanceof Blob) || !(await validAudio(sound))
      ) return response(400);
      image = photo;
      voice = sound;
    }
    if (image.size > limit) return response(413);
    const signature = new Uint8Array(await image.slice(0, 3).arrayBuffer());
    const tail = new Uint8Array(await image.slice(-2).arrayBuffer());
    if (
      image.size < 100 || signature[0] !== 255 || signature[1] !== 216 || signature[2] !== 255 ||
      tail[0] !== 255 || tail[1] !== 217
    ) return response(400);
    const permit = await send(base + "/rest/v1/rpc/crew_work_v1", {
      method: "POST",
      redirect: "error",
      headers: { ...headers, "Content-Type": "application/json", "Content-Profile": "public" },
      signal: AbortSignal.timeout(8000),
      body: JSON.stringify({ p_token: link, p_job: job, p_action: "photo" }),
    });
    if (!permit.ok) return response(403);
    const path = (await permit.json())?.path;
    if (
      typeof path !== "string" || path.length !== 77 || !uuid.test(path.slice(0, 36)) ||
      !uuid.test(path.slice(37, 73)) || path[36] !== "/" || !path.endsWith(".jpg")
    ) return response(503);
    const store = (suffix: string, file: Blob) =>
      send(base + "/storage/v1/object/cleaning-evidence/" + path + suffix, {
        method: "POST",
        body: file,
        redirect: "error",
        signal: AbortSignal.timeout(18000),
        headers: { ...headers, "Content-Type": file.type, "x-upsert": "false" },
      });
    if (!(await store("", image)).ok) return response(503);
    if (voice && !(await store(".voice", voice)).ok) return response(503);
    return response(200, path);
  } catch {
    return response(503);
  }
}
if (import.meta.main) Deno.serve((req) => upload(req));
