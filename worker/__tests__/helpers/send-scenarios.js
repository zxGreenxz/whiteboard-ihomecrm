// Các tình huống gửi tin dùng chung của send-path-*.test.js: dữ liệu gốc, từng loại tin, từng thay đổi giữa chừng.
// processJob thật, luật thật và thân hàm SQL thật (send-world.js); chỉ Zalo, đồng hồ và kho ảnh là giả.
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, vi } from 'vitest';
import { openSendWorld } from './send-world.js';

const ctx = vi.hoisted(() => ({ sb: null, sessions: new Map(), instance: null }));
vi.mock('zca-js', () => ({ ThreadType: { User: 0, Group: 1 } }));
vi.mock('../../lib/ctx.js', () => ({
  get sb() { return ctx.sb; }, sessions: ctx.sessions, log: () => {}, orgOf: () => null, sleep: async () => {},
  SUPABASE_URL: 'https://db.example.test',
}));
vi.mock('../../lib/lease.js', () => ({ get INSTANCE_ID() { return ctx.instance; } }));
vi.mock('../../lib/inbound.js', () => ({ syncDirectory: vi.fn(), upsertMessagesForThread: vi.fn(), emojiToZca: value => value }));

export const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
export const [ORG, ORG2, OWNER, STAFF] = [1, 2, 3, 4].map(id);
export const [ACC, ACC2, FOREIGN_ACC] = [11, 12, 13].map(id);
export const [GROUP, CUSTOMER, ALIAS, FOREIGN_CONV] = [31, 32, 33, 34].map(id);
export const [BUILDING, ROOM, LOCKED, SHOT, BATCH] = [41, 51, 52, 61, 71].map(id);
const NOW = Date.parse('2026-12-15T03:00:00.000Z'); // 10:00 giờ Việt Nam
const SINCE = 1765767600000;
export const RUN = 'scheduled:2026-12-15';
const at = seconds => new Date(NOW + seconds * 1000).toISOString();

const PAGE = { pages: 1, contact: { phone: '0900000000' }, buildings: [{ id: BUILDING, name: 'Tòa Sen', address: '1 Đường A' }],
  rooms: [{ id: ROOM, building_id: BUILDING, name: '101', rent_price: 3000000, status_public: 'free', amenities: [], images: [] }] };
const CONFIG = { recipients: [GROUP], groupBuildings: {},
  antiSpam: { allowedHours: { from: '08:00', to: '20:00' }, gapBetweenRoomMsgsSec: 20, dailyCap: 120 } };

let guard, notice, processJob, recover;
let serial = 100;
/** PGlite, supabase-js và Zalo giả của send-world.js. */
export let world;
export let counted = 0;
export const { sessions } = ctx;

/** Một worker mới: mã instance mới, lease đã đổi chủ, đăng nhập lại Zalo. Worker cũ dừng ở bước nó đã chết. */
export async function startWorker() {
  ctx.instance = randomUUID();
  await world.sql('UPDATE zalo_worker_lease SET instance_id = $1', [ctx.instance]);
  ctx.sessions.clear();
  ctx.sessions.set(ACC, { api: world.api });
}

async function seed() {
  await world.reset();
  serial = 100;
  await world.db.exec(`
    INSERT INTO zalo_accounts VALUES('${ACC}','${ORG}','${OWNER}','connected'),('${ACC2}','${ORG}','${OWNER}','connected'),('${FOREIGN_ACC}','${ORG2}','${OWNER}','connected');
    INSERT INTO zalo_conversations VALUES('${GROUP}','${ORG}','${ACC}','g-1','group',true),('${CUSTOMER}','${ORG}','${ACC}','u-1','user',false),
      ('${ALIAS}','${ORG}','${ACC2}','g-1','group',true),('${FOREIGN_CONV}','${ORG2}','${FOREIGN_ACC}','g-2','group',true);
    INSERT INTO buildings(id,organization_id,name) VALUES('${BUILDING}','${ORG}','Tòa Sen');
    INSERT INTO rooms(id,organization_id,building_id,code) VALUES('${ROOM}','${ORG}','${BUILDING}','101'),('${LOCKED}','${ORG}','${BUILDING}','102');
    INSERT INTO zalo_automation_oneshots VALUES('${SHOT}','${ORG}','running',ARRAY['${GROUP}']::uuid[],'full');
    INSERT INTO zalo_automation_runs(organization_id,kind,mode,detail,created_at) VALUES('${ORG}','broadcast_vacant','full','{"gio_hen":"08:30"}','${at(-5400)}');
  `);
  await world.sql(`INSERT INTO zalo_automations(organization_id,kind,enabled,config,stats,updated_at) VALUES
    ($1,'broadcast_vacant',true,$2,$3,$4),($1,'auto_reply',true,'{}','{}',$4)`,
  [ORG, CONFIG, { roomLockWatch: [{ id: LOCKED, since: SINCE }] }, at(-7200)]);
  await world.sql('INSERT INTO app_private.test_sale_page VALUES($1,$2)', [ORG, PAGE]);
}

/** Xếp một tin vào hàng đợi, kèm các dòng tin nhắn chờ biên nhận. */
export async function enqueue(payload, { conv = GROUP, account = ACC, org = ORG, images = 0, age = 60, due = null, row = {}, message = true } = {}) {
  const jobId = id(serial++);
  const messages = message ? Array.from({ length: Math.max(1, images) }, () => id(serial++)) : [];
  if (images) {
    const files = messages.map((_, i) => `${account}/${jobId}-${i}.jpg`);
    for (const file of files) await world.sql(`INSERT INTO storage.objects VALUES('zalo-media',$1)`, [file]);
    payload = { type: 'image', attachments: files.map(path => ({ bucket: 'zalo-media', path, mime: 'image/jpeg' })), message_ids: messages, ...payload };
  }
  for (const message_id of messages) {
    await world.sql(`INSERT INTO zalo_messages(id,organization_id,account_id,conversation_id,direction,status) VALUES($1,$2,$3,$4,'out','pending')`,
      [message_id, org, account, conv]);
  }
  const values = { id: jobId, user_id: OWNER, organization_id: org, account_id: account, conversation_id: conv, message_id: messages[0] ?? null,
    payload, created_at: at(-age), not_before: due, ...row };
  const names = Object.keys(values);
  await world.sql(`INSERT INTO zalo_send_queue(${names.join(',')}) VALUES(${names.map((_, i) => `$${i + 1}`).join(',')})`, Object.values(values));
  return jobId;
}
export const part = (name, payload = {}, options) => enqueue({ tu_dong: true, sale_batch_id: BATCH, sale_content_guard: guard, body: `nội dung ${name}`,
  automation_request_key: `${RUN}:${GROUP}:${name}`, ...payload }, options);
export const sentPart = (name, row = {}) => part(name, {}, { age: 120, row: { status: 'sent', provider_started_at: at(-90), processed_at: at(-85), ...row } });

const incoming = () => world.sql(`INSERT INTO zalo_messages(id,organization_id,account_id,conversation_id,direction,status,zalo_msg_id)
  VALUES($1,$2,$3,$4,'in','seen','m-1')`, [id(90), ORG, ACC, CUSTOMER]);

export const KINDS = {
  'tin người gõ': () => enqueue({ body: 'Chào anh', thread_id: 'u-1' }, { conv: CUSTOMER }),
  'ảnh người gõ': () => enqueue({ body: '' }, { conv: CUSTOMER, images: 2 }),
  'tin chữ của phòng': () => part(`room:${ROOM}`),
  'album của phòng': async () => { await sentPart(`room:${ROOM}`); return part(`room:${ROOM}:album`, { body: '' }, { images: 3 }); },
  'vạch ngăn': async () => { await sentPart(`room:${ROOM}`); await sentPart(`room:${ROOM}:album`); return part(`room:${ROOM}:divider`); },
  'album có video': async () => {
    await sentPart(`room:${ROOM}`);
    const jobId = await part(`room:${ROOM}:album`, { body: '' }, { images: 3 });
    await world.sql(`UPDATE zalo_send_queue SET payload = jsonb_set(payload, '{attachments,0,mime}', '"video/mp4"') WHERE id = $1`, [jobId]);
    return jobId;
  },
  'link cuối đợt': async () => { await sentPart(`room:${ROOM}`); await sentPart('table_image'); return part('link', { body: 'Danh sách phòng\n@all' }); },
  'liên hệ cuối đợt': async () => { await sentPart(`room:${ROOM}`); return part('contact', { body: 'Liên hệ\n@all' }); },
  'gửi một lần': () => enqueue({ tu_dong: true, oneshot_id: SHOT, sale_content_guard: guard, body: 'phòng 101',
    automation_request_key: `oneshot:${SHOT}:${GROUP}:room:${ROOM}` }),
  'báo Lock': () => enqueue({ tu_dong: true, body: notice.body, sale_content_guard: notice.contentGuard,
    automation_request_key: `room-lock:${LOCKED}:${SINCE}:${GROUP}` }),
  'tự trả lời': () => enqueue({ tu_dong: true, auto_reply: true, body: 'Dạ còn phòng' }),
  'chuyển tiếp hai ảnh': async () => {
    const sources = [91, 92].map(id);
    for (const [i, source] of sources.entries()) {
      const path = `${ACC}/nguon-${i}.jpg`;
      await world.sql(`INSERT INTO storage.objects VALUES('zalo-media',$1)`, [path]);
      await world.sql(`INSERT INTO zalo_messages(id,organization_id,account_id,conversation_id,direction,status,msg_type,media_url,media_meta,zalo_msg_id)
        VALUES($1,$2,$3,$4,'in','seen','image',$5,$6,'m-1' || $7)`, [source, ORG, ACC, GROUP, `https://p.zdn.vn/${i}.jpg`, { path }, i || '']);
    }
    const targets = [id(serial++), id(serial++)];
    for (const target of targets) {
      await world.sql(`INSERT INTO zalo_messages(id,organization_id,account_id,conversation_id,direction,status) VALUES($1,$2,$3,$4,'out','pending')`, [target, ORG, ACC, CUSTOMER]);
    }
    return enqueue({ kind: 'forward_media', source_message_ids: sources, message_ids: targets, thread_id: 'u-1' },
      { conv: CUSTOMER, message: false, row: { message_id: targets[0] } });
  },
  'thu hồi': async () => {
    await world.sql(`INSERT INTO zalo_messages(id,organization_id,account_id,conversation_id,direction,status,zalo_msg_id,sent_by)
      VALUES($1,$2,$3,$4,'out','sent','m-1',$5)`, [id(90), ORG, ACC, CUSTOMER, OWNER]);
    return enqueue({ action: 'recall', target_msg_id: 'm-1', thread_id: 'u-1' }, { conv: CUSTOMER, message: false });
  },
  'thả cảm xúc': async () => {
    await incoming();
    return enqueue({ action: 'react', emoji: 'like', target_msg_id: 'm-1' }, { conv: CUSTOMER, message: false });
  },
  'gõ không kèm hội thoại': async () => {
    await incoming();
    return enqueue({ action: 'react', emoji: 'like', thread_id: 'u-1', target_msg_id: 'm-1' }, { conv: null, message: false });
  },
};

const set = (table, patch, where) => world.sql(`UPDATE ${table} SET ${patch} WHERE ${where}`);
const config = patch => world.sql(`UPDATE zalo_automations SET config = config || $1 WHERE kind = 'broadcast_vacant'`, [patch]);
const page = value => world.sql('UPDATE app_private.test_sale_page SET value = $1', [value]);
const replaceSession = () => { ctx.sessions.set(ACC, { api: world.api }); };
export const CHANGES = {
  'không đổi gì': () => {},
  'tắt tự động hoá': () => set('zalo_automations', 'enabled = false', 'true'),
  'xoá cấu hình': () => world.sql('DELETE FROM zalo_automations'),
  'bỏ khỏi người nhận': () => config({ recipients: [] }),
  'ngoài khung giờ': () => config({ antiSpam: { ...CONFIG.antiSpam, allowedHours: { from: '08:00', to: '09:00' } } }),
  'hết hạn mức ngày': async () => { await sentPart('table_image'); await config({ antiSpam: { ...CONFIG.antiSpam, dailyCap: 1 } }); },
  'sang ngày khác': () => { vi.setSystemTime(NOW + 86_400_000); },
  'khách vừa giữ phòng': () => page({ ...PAGE, rooms: [] }),
  'đổi giá phòng': () => page({ ...PAGE, rooms: [{ ...PAGE.rooms[0], rent_price: 3500000 }] }),
  'đóng trang sale': () => page({ ...PAGE, pages: 0 }),
  'trang sale không trả dữ liệu': () => world.sql('DELETE FROM app_private.test_sale_page'),
  'hàm danh sách phòng báo lỗi': () => page({ hong: true }),
  'phòng Lock mở lại': () => page({ ...PAGE, rooms: [...PAGE.rooms, { id: LOCKED, building_id: BUILDING, name: '102' }] }),
  'đợt Lock mới': () => world.sql(`UPDATE zalo_automations SET stats = $1 WHERE kind = 'broadcast_vacant'`, [{ roomLockWatch: [{ id: LOCKED, since: SINCE + 1 }] }]),
  'nhóm đã nhận Lock qua nick khác': () => enqueue({ tu_dong: true, automation_request_key: `room-lock:${LOCKED}:${SINCE}:${ALIAS}` },
    { conv: ALIAS, account: ACC2, row: { status: 'failed', provider_started_at: at(-30), processed_at: at(-20) } }),
  'nick khác mới xếp Lock, chưa gửi': () => enqueue({ tu_dong: true, automation_request_key: `room-lock:${LOCKED}:${SINCE}:${ALIAS}` }, { conv: ALIAS, account: ACC2 }),
  'đổi tên phòng Lock': () => set('rooms', `code = '103'`, `id = '${LOCKED}'`),
  'xoá phòng Lock': () => set('rooms', 'deleted_at = now()', `id = '${LOCKED}'`),
  'nhóm chỉ nhận tòa khác': () => config({ groupBuildings: { 'g-1': id(42) } }),
  'huỷ lượt gửi một lần': () => set('zalo_automation_oneshots', `status = 'cancelled'`, 'true'),
  'xoá lượt gửi một lần': () => world.sql('DELETE FROM zalo_automation_oneshots'),
  'lượt gửi một lần của công ty khác': () => set('zalo_automation_oneshots', `organization_id = '${ORG2}'`, 'true'),
  'bỏ nhóm khỏi lượt gửi một lần': () => set('zalo_automation_oneshots', `recipients = '{}'`, 'true'),
  'dừng khẩn cấp': () => world.sql(`INSERT INTO zalo_automation_runs(organization_id,kind,mode,created_at) VALUES($1,'broadcast_vacant','stopped',$2)`, [ORG, at(-1)]),
  'dừng khẩn cấp rồi bật lại': async () => { await CHANGES['dừng khẩn cấp'](); await set('zalo_automations', `updated_at = '${at(-0.5)}'`, 'true'); },
  'nhóm thôi là đối tác': () => set('zalo_conversations', 'is_sale_partner = false', `id = '${GROUP}'`),
  'hội thoại sang nick khác': () => set('zalo_conversations', `account_id = '${ACC2}', thread_id = id::text`, 'true'),
  'hội thoại sang công ty khác': () => set('zalo_conversations', `organization_id = '${ORG2}'`, 'true'),
  'xoá hội thoại': () => world.sql('DELETE FROM zalo_conversations'),
  'nick sang công ty khác': () => set('zalo_accounts', `organization_id = '${ORG2}'`, `id = '${ACC}'`),
  'xoá nick': () => world.sql('DELETE FROM zalo_accounts'),
  'ngắt nick': () => set('zalo_accounts', `status = 'disconnected'`, `id = '${ACC}'`),
  'nick cần đăng nhập lại': () => set('zalo_accounts', `status = 'error'`, `id = '${ACC}'`),
  'mất phiên': () => { ctx.sessions.clear(); },
  'thay phiên': replaceSession,
  'mất lease': () => set('zalo_worker_lease', `instance_id = '${id(99)}'`, 'true'),
  'ảnh không còn trong kho': () => world.sql(`DELETE FROM storage.objects WHERE name LIKE '%-1.jpg'`),
  'tin ghi biên nhận thuộc hội thoại khác': () => set('zalo_messages', `conversation_id = '${FOREIGN_CONV}'`, `status = 'pending'`),
  'tin đích thuộc hội thoại khác': () => set('zalo_messages', `conversation_id = '${GROUP}'`, `zalo_msg_id = 'm-1'`),
  'tin đích do người khác gửi': () => set('zalo_messages', `sent_by = '${STAFF}'`, `zalo_msg_id = 'm-1'`),
  'tin đích là tin đến': () => set('zalo_messages', `direction = 'in'`, `zalo_msg_id = 'm-1'`),
  'tin nguồn đã ẩn': () => set('zalo_messages', 'hidden_at = now()', `id = '${id(92)}'`),
  'tin nguồn thuộc công ty khác': () => set('zalo_messages', `organization_id = '${ORG2}'`, `id = '${id(92)}'`),
  'tin nguồn thuộc hội thoại khác': () => set('zalo_messages', `conversation_id = '${CUSTOMER}'`, `id = '${id(92)}'`),
  'ảnh nguồn không còn trong kho': () => world.sql(`DELETE FROM storage.objects WHERE name LIKE '%/nguon-1.jpg'`),
  'phần trước còn chờ': () => set('zalo_send_queue', `status = 'queued', provider_started_at = NULL, processed_at = NULL`, `status = 'sent'`),
  'phần trước hỏng': () => set('zalo_send_queue', `status = 'failed'`, `status = 'sent'`),
  'phần trước không có': () => world.sql(`DELETE FROM zalo_send_queue WHERE status = 'sent'`),
  'phòng trước của đợt còn chờ': () => part(`room:${id(53)}`, {}, { age: 300 }),
  'phòng trước của đợt hẹn giờ sau': () => part(`room:${id(53)}`, {}, { age: 300, due: at(40) }),
  'phòng trước kẹt giữa chừng, chưa gọi Zalo': () => part(`room:${id(53)}`, {}, { age: 300,
    row: { status: 'processing', processing_instance_id: ctx.instance, processing_started_at: at(-200) } }),
  'phòng trước kẹt giữa chừng, đã gọi Zalo': () => part(`room:${id(53)}`, {}, { age: 300,
    row: { status: 'processing', processing_instance_id: ctx.instance, processing_started_at: at(-200), provider_started_at: at(-199) } }),
  'vừa bị hoãn, tin trước mới gửi 5 giây': () => sentPart(`room:${id(53)}`, { provider_started_at: at(-5) }),
  'năm tin hỏng vì mạng': async () => { for (let i = 0; i < 5; i++) await part(`room:${id(54 + i)}`, {}, { age: 300 - i,
    row: { status: 'failed', last_error: 'UNKNOWN_EFFECT: fetch failed', provider_started_at: at(-200), processed_at: at(-190 + i) } }); },
  'bốn tin hỏng vì mạng': async () => { for (let i = 0; i < 4; i++) await part(`room:${id(54 + i)}`, {}, { age: 300 - i,
    row: { status: 'failed', last_error: 'UNKNOWN_EFFECT: fetch failed', provider_started_at: at(-200), processed_at: at(-190 + i) } }); },
  'bốn tin hỏng vì mạng, tin thứ năm kẹt sau khi gọi Zalo': async () => {
    await CHANGES['bốn tin hỏng vì mạng'](); await CHANGES['phòng trước kẹt giữa chừng, đã gọi Zalo']();
  },
  'đợt đã tự dừng': () => world.sql(`INSERT INTO zalo_automation_runs(organization_id,kind,mode,detail,created_at)
    VALUES($1,'broadcast_vacant','failed',$2,$3)`, [ORG, { sale_batch: BATCH, auto_halt: true }, at(-10)]),
  'Zalo từ chối': () => { world.provider = () => 'Chỉ trưởng nhóm được gửi tin'; },
};
/** Sửa payload hoặc cột của chính tin: chỉ có nghĩa trước khi xử lý. */
export const FORGED = {
  'mượn nick công ty khác': { account_id: FOREIGN_ACC },
  'mượn hội thoại công ty khác': { conversation_id: FOREIGN_CONV },
  'trỏ sang nhóm khác': { payload: { thread_id: 'g-1' } },
  'message_ids không phải mảng': { payload: { message_ids: 'x' } },
  'message_ids hỏng': { payload: { message_ids: ['khong-phai-ma'] } },
  'ảnh ở kho riêng tư': { payload: { type: 'image', attachments: [{ bucket: 'customer-id-cards', path: 'a.jpg' }] } },
  'ảnh đi ngược thư mục': { payload: { type: 'image', attachments: [{ path: `${ACC}/../a.jpg` }] } },
  'loại tin là mảng [sticker], kèm ảnh giấy tờ': { payload: { type: ['sticker'], attachments: [{ bucket: 'customer-id-cards', path: 'a.jpg' }] } },
  'loại tin là mảng [image], kèm ảnh giấy tờ': { payload: { type: ['image'], attachments: [{ bucket: 'customer-id-cards', path: 'a.jpg' }] } },
  'nhãn dán': { payload: { type: 'sticker', sticker: { id: 1, cateId: 1, type: 1 } } },
  'mười ba ảnh': { payload: { type: 'image', attachments: Array(13).fill({ path: `${ACC}/a.jpg` }) } },
  'không có ảnh': { payload: { type: 'image', attachments: [] } },
  'thiếu phiên bản nội dung': { payload: { sale_content_guard: null } },
  'mã lượt gửi một lần hỏng': { payload: { oneshot_id: 'khong-phai-ma' } },
  'chưa tới giờ hẹn': { not_before: at(60) },
  'thiếu mã tin đích': { payload: { target_msg_id: null } },
  'mã tin đích lạ': { payload: { target_msg_id: 'm-khac' } },
};

export const load = async jobId => {
  const { data } = await world.sb.from('zalo_send_queue').select('*').eq('id', jobId).maybeSingle();
  world.steps.length = 0;
  return data;
};
export const deliveries = () => world.calls.filter(call => call.method !== 'uploadAttachment');

/** Một dòng đọc được: đã gọi Zalo gì, tin kết thúc thế nào, các dòng tin nhắn ra sao. */
export async function outcome(jobId) {
  const [job] = await world.sql('SELECT * FROM zalo_send_queue WHERE id = $1', [jobId]);
  const messages = await world.sql(`SELECT DISTINCT status FROM zalo_messages WHERE id = ANY($1::uuid[]) ORDER BY 1`,
    [[job.message_id, ...(Array.isArray(job.payload.message_ids) ? job.payload.message_ids : [])].filter(value => /^0/.test(value ?? ''))]);
  const zalo = world.calls.map(call => call.method + (call.args[0]?.mentions ? '@all' : '')
    + (call.args[0]?.attachments ? `×${call.args[0].attachments.length}` : '')).join('+') || 'không gọi Zalo';
  const wait = job.status === 'queued' && job.not_before ? ` sau ${Math.round((job.not_before.getTime() - Date.now()) / 1000)}s` : '';
  const [{ n: others }] = await world.sql(`SELECT count(*)::int n FROM zalo_send_queue WHERE id <> $1 AND last_error LIKE ANY(ARRAY['SALE_BATCH%','%worker chưa ghi%','%lần trước%'])`, [jobId]);
  const [{ n: runs }] = await world.sql(`SELECT count(*)::int n FROM zalo_automation_runs WHERE reason IS NOT NULL`);
  return [zalo, `${job.status}${wait}`, job.last_error?.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, '<mã>').slice(0, 110), messages.map(row => row.status).join(','),
    others ? `tin khác bị đổi: ${others}` : null, runs ? `nhật ký: ${runs}` : null].filter(Boolean).join(' | ');
}

/** Dữ liệu gốc, worker đang giữ lease, nick đang có phiên, 10:00 sáng. */
export async function reset() {
  vi.setSystemTime(NOW);
  await seed();
  await world.sql(`INSERT INTO zalo_worker_lease VALUES('singleton', $1, 'infinity')`, [ctx.instance]);
  ctx.sessions.clear();
  ctx.sessions.set(ACC, { api: world.api });
}

export async function run(kind, changeName, when) {
  await reset();
  const jobId = await KINDS[kind]();
  if (changeName.startsWith('vừa bị hoãn')) await set('zalo_send_queue', `last_error = 'WAITING_SESSION: chờ phiên'`, `id = '${jobId}'`);
  const forged = FORGED[changeName];
  if (forged) {
    const { payload, ...columns } = forged;
    for (const [name, value] of Object.entries(columns)) await world.sql(`UPDATE zalo_send_queue SET ${name} = $1 WHERE id = $2`, [value, jobId]);
    if (payload) await world.sql('UPDATE zalo_send_queue SET payload = payload || $1 WHERE id = $2', [payload, jobId]);
  } else if (when === 'trước') await CHANGES[changeName]();
  const job = await load(jobId);
  if (when === 'sau khi nhận') world.after['rpc:zalo_worker_claim_job_v1'] = CHANGES[changeName];
  if (when === 'sau khi được phép') world.after['rpc:zalo_worker_begin_provider_v1'] = CHANGES[changeName];
  await processJob(job);
  counted = world.requests.length;
  return outcome(jobId);
}

/** Như vòng tick của worker/index.js, cho tới khi hàng đợi yên hoặc hết `rounds` lượt. */
export async function drain(rounds = 12) {
  for (let i = 0; i < rounds; i++) {
    vi.setSystemTime(Date.now() + 16_000);
    const due = await world.sql(`SELECT to_jsonb(q) AS job FROM zalo_send_queue q WHERE status = 'queued'
      AND (not_before IS NULL OR not_before <= clock_timestamp()) ORDER BY created_at LIMIT 10`);
    for (const { job } of due) await processJob(job);
    const [{ n }] = await world.sql(`SELECT count(*)::int n FROM zalo_send_queue WHERE status = 'queued'`);
    if (!n) return;
  }
}
/** Hỏng ở bước `at`, rồi vận hành tiếp: worker chết thì bản mới lên và đối soát; mạng rớt thì chính nó chạy tiếp. */
export async function survive(work, fault) {
  world.steps.length = 0;
  let died;
  const death = new Promise(resolve => { died = resolve; });
  world.fault = { ...fault, onDeath: died };
  await Promise.race([work().catch(() => {}), death]);
  world.fault = null;
  if (fault.mode !== 'die') await drain();
  await startWorker(); // lần triển khai hoặc khởi động kế tiếp
  await recover();
  await drain();
}

export const processOne = job => processJob(job);

/** Gọi ở đầu mỗi tệp test. */
export function useSendWorld() {
  beforeAll(async () => {
    world = await openSendWorld();
    ctx.sb = world.sb;
    ctx.instance = randomUUID();
    ({ processJob, recoverInterruptedJobs: recover } = await import('../../lib/queue.js'));
    const { saleContentGuard } = await import('../../lib/automation-content-guard.js');
    const { mapPayloadSangToa } = await import('../../lib/vacant-rooms.js');
    const { chuanHoaBroadcast } = await import('../../lib/automation-config.js');
    const { readLockNotice } = await import('../../lib/room-lock-notice.js');
    guard = saleContentGuard({ buildings: mapPayloadSangToa(PAGE), hotline: PAGE.contact.phone, trangSale: 1 }, chuanHoaBroadcast(CONFIG).template);
    await seed();
    notice = await readLockNotice(world.sb, ORG, LOCKED);
  }, 120_000); // PGlite khởi động lâu khi máy bận
  afterAll(() => world?.db.close());
  // Hạn chờ Zalo (60 giây) của một worker đã «chết» không được nổ ở tình huống sau; quãng chờ thử lại đi ngay.
  const realTimeout = setTimeout;
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    vi.stubGlobal('fetch', world.fetch); // tải ảnh nguồn qua đường dẫn đã ký
    vi.stubGlobal('setTimeout', (run, ms = 0, ...args) => (ms >= 60_000 ? 0 : realTimeout(run, ms >= 1_000 ? 0 : ms, ...args)));
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
}
