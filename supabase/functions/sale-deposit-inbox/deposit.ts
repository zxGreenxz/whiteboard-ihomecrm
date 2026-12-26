// Hợp đồng riêng cho link sale. Không chuyển tiếp các dòng phòng hay chính sách nội bộ.
export const MB = 1024 * 1024;
export const maxBytes = 20 * MB;
export const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
export class RequestError extends Error {
  constructor(public status: number) { super("Invalid request"); }
}
export function check(value: unknown, status = 400): asserts value {
  if (!value) throw new RequestError(status);
}

interface SaleData {
  buildings: { id: string; name: string; code?: string; image_terms?: {
    tiers?: { min_months: number; max_months: number; rate_percent: number }[];
  } }[];
  rooms: { id: string; code?: string; name: string; building_id: string; status_public: string }[];
}

export function forSale(data: SaleData | null) {
  check(data, 403);
  check(Array.isArray(data.buildings) && Array.isArray(data.rooms), 502);
  return data.buildings.flatMap(b => {
    const rooms = data.rooms.filter(r => r.building_id === b.id &&
      ["free", "soon", "pass"].includes(r.status_public) && uuid.test(r.id))
      .map(r => ({ id: r.id, code: r.code || r.name, status: r.status_public }));
    if (!rooms.length || !uuid.test(b.id)) return [];
    const tiers = (b.image_terms?.tiers ?? []).map(t => ({
      min_months: t.min_months, max_months: t.max_months, rate_percent: t.rate_percent,
    }));
    return [{ id: b.id, name: b.name, code: b.code || "", tiers, rooms }];
  });
}

const text = new TextEncoder();
const decoder = new TextDecoder();
function date(value: string) {
  const d = new Date(value + "T00:00:00Z");
  return /^\d{4}-\d\d-\d\d$/.test(value) && Number.isFinite(+d) && d.toISOString().slice(0, 10) === value;
}

export function field(form: FormData, name: string, limit = 100, optional = false) {
  const raw = form.get(name) ?? "";
  check(typeof raw === "string" && raw.length <= limit && !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(raw));
  check(optional || raw.trim());
  return raw.trim();
}

type Part = { kind: "proofs" | "transfers" | "qr"; type: string; size: number };
export async function validate(form: FormData) {
  const fields = {
    amount: field(form, "amount", 15),
    customer: field(form, "customer"), customerPhone: field(form, "customerPhone", 30),
    identity: field(form, "identity", 12), topup: field(form, "topup", 10, true),
    moveIn: field(form, "moveIn", 10), bank: field(form, "bank"), account: field(form, "account", 30),
    holder: field(form, "holder"), note: field(form, "note", 500, true),
  };
  check(/^\+?\d{8,15}$/.test(fields.customerPhone.replace(/[ ().-]/g, "")) &&
    /^\d{12}$/.test(fields.identity) && /^\d{4,30}$/.test(fields.account));
  check(/^[1-9]\d{0,14}$/.test(fields.amount));
  check(date(fields.moveIn) && (!fields.topup || date(fields.topup)));
  const parts: Part[] = [];
  const files: Blob[] = [];
  let size = 0;
  for (const kind of ["proofs", "transfers", "qr"] as const) {
    const values = form.getAll(kind);
    check(values.length <= (kind === "qr" ? 1 : 4) && (kind !== "proofs" || values.length > 0));
    for (const file of values) {
      check(file instanceof Blob && file.size > 0);
      size += file.size;
      check(size <= maxBytes && file.size <= 10 * MB, 413);
      if (kind !== "qr" && file.type === "application/pdf") {
        check(await file.slice(0, 5).text() === "%PDF-");
      } else {
        check(file.type === "image/jpeg");
        const head = new Uint8Array(await file.slice(0, 3).arrayBuffer());
        const tail = new Uint8Array(await file.slice(-2).arrayBuffer());
        check(head[0] === 255 && head[1] === 216 && head[2] === 255 && tail[0] === 255 && tail[1] === 217);
      }
      files.push(file);
      parts.push({ kind, type: file.type, size: file.size });
    }
  }
  // Ghi nguyên bộ trong một đối tượng. Không có thời điểm chỉ lưu được một phần chứng từ.
  return new Blob([JSON.stringify({ fields, parts }), "\n", ...files]);
}

export function details(data: ArrayBuffer) {
  const split = new Uint8Array(data).indexOf(10);
  check(split > 0 && split <= 16384, 500);
  const { fields, parts }: {fields: Record<string, string>; parts: Part[]} =
    JSON.parse(decoder.decode(data.slice(0, split)));
  const out = new FormData();
  for (const [key, value] of Object.entries(fields)) out.set(key, value);
  let offset = split + 1;
  for (const p of parts) {
    out.append(p.kind, new Blob([data.slice(offset, offset + p.size)], {type: p.type}),
      p.kind + (p.type === "image/jpeg" ? ".jpg" : ".pdf"));
    offset += p.size;
  }
  check(offset === data.byteLength, 500);
  return out;
}

// Nhãn của phòng đã được công khai. Không đặt tên người, tài khoản, mã link hoặc tên file vào đường dẫn.
export function objectId(roomId: string, requestId: string, building: string, room: string) {
  const label = text.encode(JSON.stringify([building, room]));
  check(label.length <= 512, 502);
  const encoded = btoa(String.fromCharCode(...label)).replaceAll("+","-").replaceAll("/","_").replace(/=+$/, "");
  return roomId + "." + requestId + "." + encoded;
}
export function labels(id: string) {
  const [roomId, requestId, label, extra] = id.split(".");
  check(!extra && uuid.test(roomId) && uuid.test(requestId) && /^[\w-]{1,685}$/.test(label));
  const [building, room] = JSON.parse(decoder.decode(Uint8Array.from(
    atob(label.replaceAll("-", "+").replaceAll("_", "/")), c => c.charCodeAt(0))));
  check(typeof building === "string" && typeof room === "string" &&
    objectId(roomId, requestId, building, room) === id);
  return { building, room };
}

async function key(secret: string) {
  const bytes = Uint8Array.from(atob(secret), c => c.charCodeAt(0));
  check(bytes.length === 32, 503);
  return crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
}
export async function pack(data: Blob, path: string, secret: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt({name: "AES-GCM", iv, additionalData: text.encode(path)},
    await key(secret), await data.arrayBuffer());
  return new Blob([iv, cipher], {type: "application/octet-stream"});
}
export async function unpack(data: ArrayBuffer, path: string, secret: string) {
  return crypto.subtle.decrypt({name: "AES-GCM", iv: data.slice(0, 12), additionalData: text.encode(path)},
    await key(secret), data.slice(12));
}
