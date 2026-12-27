import { check, details, field, forSale, labels, maxBytes, objectId, pack, RequestError, unpack, uuid, validate } from "./deposit.ts";

const bucket = "sale-deposit-inbox-v1";
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
};

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: cors });
async function bounded(request: Request, limit: number) {
  check(request.body, 400);
  check(Number(request.headers.get("content-length")) <= limit, 413);
  const reader = request.body.getReader();
  const chunks: ArrayBuffer[] = [];
  let total = 0;
  while (true) {
    const {done, value} = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      throw new RequestError(413);
    }
    chunks.push(value.slice().buffer);
  }
  return new Response(new Blob(chunks), {headers: {"Content-Type": request.headers.get("content-type") || ""}});
}

export async function handle(
  request: Request,
  send: typeof fetch = fetch,
  env: (key: string) => string | undefined = key => Deno.env.get(key),
) {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (request.method !== "POST") return json({}, 405);
  try {
    const base = env("SUPABASE_URL")?.replace(/\/$/, "");
    const key = env("SUPABASE_SERVICE_ROLE_KEY");
    const secret = env("SALE_DEPOSIT_AES_V1");
    check(base && key && secret, 503);
    const service = { apikey: key, Authorization: "Bearer " + key };
    const api = (path: string, options: RequestInit) => send(base + path, {
      ...options, redirect: "error", signal: AbortSignal.timeout(30000),
    });
    const rpc = async (fn: string, body: object, auth = service.Authorization) => {
      const response = await api("/rest/v1/rpc/" + fn, {
        method: "POST", body: JSON.stringify(body),
        headers: {apikey: key, Authorization: auth, "Content-Profile": "public", "Content-Type": "application/json"},
      });
      check(response.ok, [401,403].includes(response.status) ? 403 : 502);
      return response.json();
    };
    const list = async (orgId: string, offset: number, limit: number, search = "") => {
      const response = await api("/storage/v1/object/list/" + bucket, {
        method: "POST", headers: {...service, "Content-Type": "application/json"},
        body: JSON.stringify({prefix: orgId + "/", offset, limit, search, sortBy: { column: "created_at", order: "desc" }}),
      });
      check(response.ok, 502);
      const rows: {name: string; created_at: string}[] = await response.json();
      check(Array.isArray(rows), 502);
      return rows;
    };
    const load = async (path: string) => {
      const res = await api("/storage/v1/object/authenticated/" + bucket + "/" + path, {headers: service});
      check(res.ok, res.status === 404 ? 404 : 502);
      return unpack(await res.arrayBuffer(), path, secret);
    };

    const type = request.headers.get("content-type") || "";
    const multipart = type.startsWith("multipart/form-data;");
    check(multipart || type.startsWith("application/json"));
    const body = await bounded(request, multipart ? maxBytes + 65536 : 4096);
    const form = multipart ? await body.formData() : null;
    const input = form ? {action: form.get("action"), token: field(form, "token", 200)} : await body.json();
    check(input && typeof input === "object");

    if (!form && (input.action === "list" || input.action === "read")) {
      const authorization = request.headers.get("authorization");
      check(authorization && /^Bearer [^\s]+$/i.test(authorization), 401);
      const orgId = input.orgId;
      check(typeof orgId === "string" && uuid.test(orgId));
      // Cả danh sách và từng lần mở đều kiểm lại quyền chủ công ty trên JWT của người đọc.
      const access = await rpc("list_building_duties_v1", {p_org: orgId}, authorization);
      check(access?.organization_id === orgId && access.can_edit === true, 403);
      if (input.action === "list") {
        check(Number.isSafeInteger(input.offset) && input.offset >= 0);
        const rows = await list(orgId, input.offset, 21);
        return json({more: rows.length > 20, nextOffset: input.offset + 20, items: rows.slice(0, 20).flatMap(row => {
          try { return [{id: row.name, createdAt: row.created_at, ...labels(row.name)}]; }
          catch { return []; }
        })});
      }
      check(typeof input.id === "string" && input.id.length <= 760);
      try { labels(input.id); } catch { throw new RequestError(400); }
      return new Response(details(await load(orgId + "/" + input.id)), {headers: cors});
    }

    check(form ? input.action === "submit" : input.action === "rooms");
    const token = input.token;
    check(typeof token === "string" && /^[a-zA-Z0-9_-]{1,200}$/.test(token), 403);
    const payload = form ? await validate(form) : null;
    const offerings = forSale(await rpc("get_public_available_rooms", { p_token: token }));
    if (!form || !payload) return json(offerings.map(({name, code, tiers, rooms}) => ({name, code, tiers, rooms})));

    const roomId = field(form, "roomId");
    const requestId = field(form, "requestId");
    check(uuid.test(roomId) && uuid.test(requestId));
    // Không nhận công ty, tên tòa hoặc nhãn phòng do trình duyệt khai báo.
    const links = await api("/rest/v1/public_room_share_tokens?select=organization_id&revoked=eq.false&token=eq." +
      encodeURIComponent(token), {headers: {...service, "Accept-Profile": "public"}});
    check(links.ok, 502);
    const data = await links.json();
    check(data.length === 1 && uuid.test(data[0]?.organization_id), 403);
    const org: string = data[0].organization_id;
    const received = () => json({received: true, requestId});
    const retry = async (name: string) => {
      labels(name);
      const prior = await load(org + "/" + name);
      const incoming = new Uint8Array(await payload.arrayBuffer());
      check(prior.byteLength === incoming.byteLength &&
        new Uint8Array(prior).every((value, i) => value === incoming[i]), 409);
      return received();
    };
    // Tên phòng có thể đã đổi hoặc phòng vừa ngừng sale khi mạng ngắt sau khi lưu.
    const prefix = roomId + "." + requestId + ".";
    const recent = await list(org, 0, 8, roomId);
    const previous = recent.find(row => row.name.startsWith(prefix)) ??
      (recent.length >= 8 ? (await list(org, 0, 1, prefix)).find(row => row.name.startsWith(prefix)) : null);
    if (previous) return await retry(previous.name);
    const building = offerings.find(b => b.rooms.some(r => r.id === roomId));
    const room = building?.rooms.find(r => r.id === roomId);
    check(building && room, 409);
    // Giảm gửi lặp theo phòng. Chặn trùng cùng mã bằng x-upsert=false khi lưu.
    check(recent.filter(row => Date.parse(row.created_at) >= Date.now() - 3600000).length < 8, 429);
    const match = await api("/rest/v1/rooms?select=id&id=eq." + roomId + "&building_id=eq." +
      building.id + "&organization_id=eq." + org + "&deleted_at=is.null",
      {headers: {...service, "Accept-Profile": "public"}});
    check(match.ok, 502);
    check((await match.json())?.[0]?.id === roomId, 409);
    const id = objectId(roomId, requestId, building.name, room.code);
    const path = org + "/" + id;
    const saved = await api("/storage/v1/object/" + bucket + "/" + path, {
      method: "POST", headers: {...service, "Content-Type": "application/octet-stream", "x-upsert": "false"},
      body: await pack(payload, path, secret),
    });
    if (!saved.ok) {
      const error = await saved.json().catch(() => ({}));
      if (saved.status === 409 || error?.error === "Duplicate" || error?.code === "Duplicate") return await retry(id);
      throw new RequestError(502);
    }
    return received();
  } catch (error) {
    // Không phản chiếu lỗi từ Storage, JSON, tên tệp hay dữ liệu riêng của khách.
    return json({}, error instanceof RequestError ? error.status : error instanceof SyntaxError ? 400 : 503);
  }
}

if (import.meta.main) Deno.serve((request: Request) => handle(request));
