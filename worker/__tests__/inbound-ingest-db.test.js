// Lưu tin đến bằng một lệnh (20261222154928): handleInbound THẬT gọi hàm SQL THẬT trên PostgreSQL tạm, nhiều kết nối.
// PGlite chỉ có một phiên nên không thấy hai tin tới cùng lúc. Bảng, khoá duy nhất lấy từ baseline; hàm trigger lấy bản sống trong repo.
// Ca «cùng lúc» không dựa vào may rủi: một kết nối khác giữ dòng cần chờ, đợi cả hai lời gọi cùng chờ khoá rồi mới thả.
import { readFileSync, readdirSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { localCluster } from '../../infra/hermes-broker/crm-shared-read-sql-fixture.mjs';

vi.mock('zca-js', () => ({ ThreadType: { User: 0, Group: 1 } }));
const state = vi.hoisted(() => ({ org: null, calls: [], tables: [], logs: [], run: null, apart: false }));
vi.mock('../lib/ctx.js', () => ({
  log: (...args) => state.logs.push(args.join(' ')), orgOf: () => state.org, sessions: new Map(), chunk: rows => [rows],
  sb: {
    rpc: (name, args) => ({ abortSignal: () => { state.calls.push(name); return state.run(name, args); } }),
    // Chỉ điền tên và hồ sơ thành viên nhóm đi đường này, sau khi tin đã lưu.
    from: table => {
      state.tables.push(table);
      const q = { select: () => q, eq: () => q, is: () => q, order: () => q, limit: () => q, update: () => q,
        maybeSingle: async () => ({ data: { profile: {} }, error: null }), then: resolve => Promise.resolve({ data: [{ id: 'c' }], error: null }).then(resolve) };
      return q;
    },
  },
}));
vi.mock('../lib/auto-reply.js', () => ({ xuLyTinDen: vi.fn(async () => {}) }));
// Một worker cho tin cùng hội thoại xếp hàng (inbound-hold.js). Hàm SQL vẫn phải đúng khi hai lời gọi cùng tới,
// nên ca «cùng lúc» cho mỗi tin một hàng riêng.
vi.mock('../lib/inbound-hold.js', async importOriginal => {
  const real = await importOriginal();
  return { ...real, inboundHold: { save: (line, ...rest) => real.inboundHold.save(state.apart ? Symbol(line) : line, ...rest) } };
});
import { handleInbound } from '../lib/inbound.js';
import { xuLyTinDen } from '../lib/auto-reply.js';

const DIR = 'supabase/migrations';
const read = path => readFileSync(path, 'utf8').replaceAll('\r\n', '\n');
const BASELINE = read('supabase/baseline/schema.sql');
const MIGRATION = read(`${DIR}/20261222154928_zalo_luu_tin_den_mot_lenh.sql`);
const files = readdirSync(DIR).filter(f => f.endsWith('.sql')).sort().reverse();
/** Định nghĩa đang sống của một hàm: lần CREATE cuối trong migrations, không có thì baseline. */
function live(name) {
  for (const sql of [...files.map(f => () => read(`${DIR}/${f}`)), () => BASELINE].map(get => get())) {
    const at = [...sql.matchAll(new RegExp(`^CREATE (?:OR REPLACE )?FUNCTION ${name.replace('.', '\\.')}\\s*\\(`, 'gim'))].at(-1)?.index;
    if (at === undefined) continue;
    const rest = sql.slice(at), tag = /\bAS\s+(\$\w*\$)/i.exec(rest);
    return `${rest.slice(0, rest.indexOf(tag[1], tag.index + tag[0].length) + tag[1].length)};`;
  }
  throw new Error(`không thấy định nghĩa ${name}`);
}
const table = name => { const at = BASELINE.indexOf(`\nCREATE TABLE ${name} (`); return BASELINE.slice(at + 1, BASELINE.indexOf('\n);', at) + 3); };
const fromBaseline = pattern => [...BASELINE.matchAll(pattern)].map(m => m[0]).join('\n');

const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ORG = id(1), OTHER_ORG = id(2), OWNER = id(3), NICK = id(4), BOT = id(5);
const SCHEMA = `
  CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS; CREATE ROLE hermes_store_executor;
  CREATE SCHEMA auth; CREATE SCHEMA app_private;
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS 'SELECT NULL::uuid';
  CREATE TABLE auth.users(id uuid PRIMARY KEY);
  CREATE TABLE public.organizations(id uuid PRIMARY KEY);
  CREATE TABLE public.organization_memberships(organization_id uuid,user_id uuid,status text);
  ${['customers', 'leads', 'contracts', 'rooms', 'buildings'].map(t => `CREATE TABLE public.${t}(id uuid PRIMARY KEY,organization_id uuid,building_id uuid);`).join('\n')}
  CREATE TABLE app_private.hermes_zalo_bots(account_id uuid PRIMARY KEY);
  ${['public.zalo_accounts', 'public.zalo_conversations', 'public.zalo_messages'].map(table).join('\n')}
  ${fromBaseline(/^ALTER TABLE ONLY public\.zalo_(?:accounts|conversations|messages)\s*\n\s+ADD CONSTRAINT \S+ (?:PRIMARY|UNIQUE)[^;]+;/gm)}
  ${fromBaseline(/^ALTER TABLE ONLY public\.zalo_(?:accounts|conversations|messages)\s*\n\s+ADD CONSTRAINT \S+ FOREIGN[^;]+;/gm)}
  ${fromBaseline(/^CREATE (?:UNIQUE )?INDEX zalo_(?:messages|conversations)[^;]+;/gm)}
  ALTER TABLE public.zalo_messages ADD client_dedup_key text, ADD zalo_raw jsonb, ADD hidden_at timestamptz, DROP CONSTRAINT zalo_messages_msg_type_check;
  ALTER TABLE public.zalo_conversations ADD is_sale_partner boolean NOT NULL DEFAULT false, ADD marked_unread boolean NOT NULL DEFAULT false;
  ${['public.set_user_id_from_auth', 'public.update_updated_at_column', 'app_private.autofill_org_zalo', 'app_private.hermes_zalo_shared_inbox_guard_v1',
    'app_private.zalo_guard_relations_v1'].map(live).join('\n')}
  ${['zalo_conversations', 'zalo_messages'].map(t => `
  CREATE TRIGGER hermes_zalo_private_guard BEFORE INSERT OR UPDATE ON public.${t} FOR EACH ROW EXECUTE FUNCTION app_private.hermes_zalo_shared_inbox_guard_v1();
  CREATE TRIGGER trg_autofill_org_zalo BEFORE INSERT ON public.${t} FOR EACH ROW EXECUTE FUNCTION app_private.autofill_org_zalo();
  CREATE TRIGGER zz_audit BEFORE INSERT ON public.${t} FOR EACH ROW EXECUTE FUNCTION public.set_user_id_from_auth();
  CREATE TRIGGER zz_zalo_guard_relations BEFORE INSERT OR UPDATE ON public.${t} FOR EACH ROW EXECUTE FUNCTION app_private.zalo_guard_relations_v1();`).join('\n')}
  CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.zalo_conversations FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
  GRANT USAGE ON SCHEMA public TO anon,authenticated,service_role;
  GRANT SELECT,INSERT,UPDATE,DELETE ON public.zalo_accounts,public.zalo_conversations,public.zalo_messages TO service_role;
  INSERT INTO auth.users VALUES('${OWNER}');
  INSERT INTO public.organizations VALUES('${ORG}'),('${OTHER_ORG}');
  INSERT INTO public.zalo_accounts(id,user_id,name,organization_id) VALUES('${NICK}','${OWNER}','nick thử','${ORG}'),('${BOT}','${OWNER}','bot thử','${ORG}');
  INSERT INTO app_private.hermes_zalo_bots VALUES('${BOT}');`;

let cluster;
const query = async (sql, params) => (await cluster.pool.query(sql, params)).rows;
/** Một lời gọi như PostgREST: một giao dịch, vai service_role, tham số theo tên. */
async function rpc(name, args, role = 'service_role') {
  const client = await cluster.pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SET LOCAL ROLE ${role}`);
    const keys = Object.keys(args);
    const { rows } = await client.query(`SELECT public.${name}(${keys.map((k, i) => `${k} => $${i + 1}`).join(',')}) r`,
      keys.map(k => (args[k] && typeof args[k] === 'object' ? JSON.stringify(args[k]) : args[k])));
    await client.query('COMMIT');
    return { data: rows[0].r, error: null };
  } catch (error) { await client.query('ROLLBACK'); return { data: null, error: { code: error.code, message: error.message } }; }
  finally { client.release(); }
}
/** Giữ một dòng, chạy các việc tới lúc tất cả cùng chờ khoá, rồi thả. */
async function sameTime(hold, jobs) {
  const holder = await cluster.pool.connect();
  const running = [];
  try {
    await holder.query('BEGIN');
    await holder.query(...hold);
    state.apart = true;
    running.push(...jobs.map(job => job()));
    let waiting = 0;
    for (let i = 0; i < 400 && waiting < jobs.length; i++, await delay(10)) {
      // Hỏi bằng kết nối khác: trong một giao dịch, pg_stat_activity giữ nguyên bản chụp của lần đọc đầu.
      waiting = (await query("SELECT count(*)::int n FROM pg_stat_activity WHERE wait_event_type='Lock'"))[0].n;
    }
    expect(waiting).toBe(jobs.length);
  } finally { state.apart = false; await holder.query('ROLLBACK'); await Promise.all(running); holder.release(); }
}
const shared = { ingress: { privacy: async () => ({ status: 'shared' }) } };
const receive = (m, { nick = NICK, api = null } = {}) => handleInbound(nick, OWNER, m, api, shared);
const dm = (msgId, content = 'chào', extra = {}) => ({ type: 0, isSelf: false, threadId: '700', data: { uidFrom: '700', idTo: '100', dName: 'Người nhắn', msgId, msgType: 'webchat', content }, ...extra });
const group = (msgId, content = 'chào nhóm') => ({ type: 1, isSelf: false, threadId: '900', data: { uidFrom: '701', idTo: '900', dName: 'Thành viên', msgId, msgType: 'webchat', content } });
const conversations = () => query('SELECT * FROM public.zalo_conversations ORDER BY thread_id');
const messages = () => query('SELECT * FROM public.zalo_messages ORDER BY created_at,zalo_msg_id');
const holdConversation = thread => ['SELECT 1 FROM public.zalo_conversations WHERE thread_id=$1 FOR NO KEY UPDATE', [thread]];

beforeAll(async () => {
  cluster = await localCluster({ diagnostic: () => {} });
  await cluster.pool.query(SCHEMA);
  await cluster.pool.query(MIGRATION);
  await cluster.pool.query(MIGRATION); // chạy lại vô hại
}, 180_000);
afterAll(async () => { await cluster?.pool.end(); cluster?.cleanup(); }, 60_000);
beforeEach(async () => {
  await cluster.pool.query('TRUNCATE public.zalo_conversations CASCADE');
  Object.assign(state, { org: ORG, calls: [], tables: [], logs: [], run: rpc });
  vi.mocked(xuLyTinDen).mockClear();
});

it('một tin riêng tốn đúng một lệnh và tạo hội thoại đủ thông tin', async () => {
  await receive(dm('m1'));
  expect(state.calls).toEqual(['zalo_worker_ingest_message_v1']);
  expect(state.tables).toEqual([]);
  const [conv] = await conversations();
  expect(conv).toMatchObject({ user_id: OWNER, organization_id: ORG, account_id: NICK, thread_id: '700', thread_type: 'user', kind: 'unknown',
    peer_name: 'Người nhắn', peer_zalo_uid: '700', last_message_text: 'chào', last_message_dir: 'in', unread_count: 1 });
  const [row] = await messages();
  expect(row).toMatchObject({ user_id: OWNER, organization_id: ORG, account_id: NICK, conversation_id: conv.id, direction: 'in', msg_type: 'text',
    body: 'chào', status: 'delivered', zalo_msg_id: 'm1', media_meta: null, zalo_raw: { uidFrom: '700', senderName: 'Người nhắn' } });
  expect(row.created_at).toEqual(conv.last_message_at);
  expect(xuLyTinDen).toHaveBeenCalledExactlyOnceWith({ accountId: NICK, body: 'chào', zaloMsgId: 'm1',
    conv: { id: conv.id, unread_count: 1, user_id: OWNER, organization_id: ORG, is_sale_partner: false } });
});

it('hai tin tới cùng lúc trong một hội thoại cộng đúng 2', async () => {
  await receive(dm('m0'));
  await query('UPDATE public.zalo_conversations SET unread_count=5');
  await sameTime(holdConversation('700'), [() => receive(dm('m1')), () => receive(dm('m2'))]);
  expect((await conversations())[0].unread_count).toBe(7);
  expect((await messages()).map(m => m.zalo_msg_id).sort()).toEqual(['m0', 'm1', 'm2']);
});

it('cùng một tin tới hai lần, nối tiếp hay cùng lúc, chỉ lưu và cộng 1', async () => {
  await receive(dm('m1')); await receive(dm('m1'));
  expect(await conversations()).toMatchObject([{ unread_count: 1 }]);
  await sameTime(holdConversation('700'), [() => receive(dm('m2')), () => receive(dm('m2'))]);
  expect((await conversations())[0].unread_count).toBe(2);
  expect(await messages()).toHaveLength(2);
  expect(xuLyTinDen).toHaveBeenCalledTimes(2);
});

it('tin thiếu mã Zalo vẫn lưu nhưng không cộng chưa đọc', async () => {
  await receive(dm('m1')); await receive(dm(undefined, 'không mã')); await receive(dm(undefined, 'không mã'));
  expect(await messages()).toHaveLength(3);
  expect((await messages()).filter(m => m.body === 'không mã')).toMatchObject([{ zalo_msg_id: null, zalo_raw: null }, { zalo_msg_id: null, zalo_raw: null }]);
  // JS không phân biệt được NULL của SQL với chữ null của JSON, nên hỏi thẳng database.
  expect(await query("SELECT 1 FROM public.zalo_messages WHERE media_meta='null' OR zalo_raw='null'")).toEqual([]);
  expect(await conversations()).toMatchObject([{ unread_count: 1, last_message_text: 'không mã' }]);
});

it('tin do chính nick gửi đặt chưa đọc về 0, kể cả tin đã có sẵn, và không kích trả lời tự động', async () => {
  await receive(dm('m1')); await receive(dm('m2'));
  vi.mocked(xuLyTinDen).mockClear();
  const own = dm('out1', 'đã trả lời', { isSelf: true }); own.data.uidFrom = '100';
  await receive(own);
  expect(await conversations()).toMatchObject([{ unread_count: 0, last_message_text: 'đã trả lời', last_message_dir: 'out' }]);
  expect((await messages()).find(m => m.zalo_msg_id === 'out1')).toMatchObject({ direction: 'out', status: 'sent' });
  await receive(dm('m3')); await receive(own);
  expect(await conversations()).toMatchObject([{ unread_count: 0 }]);
  expect(xuLyTinDen).toHaveBeenCalledTimes(1); // chỉ m3
});

it('tin chính nick gửi mở hội thoại mới: uid là của khách, tên hỏi Zalo sau', async () => {
  const api = { getUserInfo: vi.fn(async () => ({ changed_profiles: { 700: { displayName: 'Tên thật' } } })) };
  const own = dm('out1', 'chào anh', { isSelf: true }); own.data.uidFrom = '100'; own.data.dName = 'Tên nick';
  await receive(own, { api });
  expect(await conversations()).toMatchObject([{ peer_name: 'Khách Zalo', peer_zalo_uid: '700', unread_count: 0 }]);
  await receive(own, { api });
  expect(api.getUserInfo).toHaveBeenCalledExactlyOnceWith('700');
});

it('hai tin cùng lúc tạo một hội thoại nhóm: đủ cả hai tin, chỉ hỏi tên nhóm một lần', async () => {
  const api = { getGroupInfo: vi.fn(async () => ({ gridInfoMap: {} })), getGroupMembersInfo: vi.fn(async () => ({ profiles: {} })) };
  // Giữ dòng nick: trigger khi tạo hội thoại phải chờ, nên cả hai lời gọi đều đã đọc và không thấy hội thoại.
  await sameTime(['SELECT 1 FROM public.zalo_accounts WHERE id=$1 FOR UPDATE', [NICK]], [() => receive(group('g1'), { api }), () => receive(group('g2'), { api })]);
  expect(await conversations()).toMatchObject([{ thread_type: 'group', peer_name: 'Nhóm Zalo', peer_zalo_uid: '701', unread_count: 2 }]);
  expect((await messages()).map(m => m.zalo_msg_id).sort()).toEqual(['g1', 'g2']);
  expect(api.getGroupInfo).toHaveBeenCalledExactlyOnceWith(['900']);
  expect(state.calls).toHaveLength(2);
});

it('tin liên kết Hermes chỉ lưu bản đã che; lỗi không in nội dung ra log', async () => {
  const secret = 'hz_' + 'a'.repeat(64), link = dm('l1', `/hermes-link ${secret}`);
  await receive(link, { nick: BOT });
  expect(await messages()).toMatchObject([{ body: '[Hermes link - hidden]', zalo_raw: { uidFrom: '700', idTo: '100' } }]);
  expect(await conversations()).toMatchObject([{ last_message_text: '[Hermes private - hidden]', unread_count: 0, peer_name: 'Khách Zalo' }]);
  state.run = async () => ({ data: null, error: { message: `lỗi kèm ${secret}` } });
  await receive(link, { nick: BOT });
  expect(state.logs.at(-1)).toBe('handleInbound error hermes_link_failed');
  expect(JSON.stringify([state.logs, await messages(), await conversations()])).not.toContain('hz_');
  expect(xuLyTinDen).not.toHaveBeenCalled();
});

it('tin riêng gửi tới bot Hermes bị database chặn thì không để lại hội thoại rỗng', async () => {
  await receive(dm('p1', 'nội dung riêng'), { nick: BOT });
  expect(await conversations()).toEqual([]);
  expect(state.logs).toEqual(['handleInbound error hermes_private_channel']);
  await receive(group('g1'), { nick: BOT });
  expect(await conversations()).toMatchObject([{ thread_type: 'group', unread_count: 1 }]);
});

it.each([['công ty khác', OTHER_ORG], ['không rõ công ty', null]])('từ chối nick khi lời gọi khai %s', async (_, org) => {
  state.org = org;
  await receive(dm('m1'));
  expect(await conversations()).toEqual([]);
  expect(state.logs).toEqual(['handleInbound error Nick Zalo không thuộc công ty này']);
  expect(xuLyTinDen).not.toHaveBeenCalled();
});

it('database lỗi hoặc không xác nhận thì không báo đã lưu và không kích việc sau', async () => {
  const api = { getGroupInfo: vi.fn(), getGroupMembersInfo: vi.fn() };
  await query("CREATE FUNCTION public.hong() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'ổ đĩa hỏng'; END $$");
  await query('CREATE TRIGGER zzz_hong BEFORE INSERT ON public.zalo_messages FOR EACH ROW EXECUTE FUNCTION public.hong()');
  try { await receive(group('g1'), { api }); } finally { await query('DROP FUNCTION public.hong() CASCADE'); }
  expect(await conversations()).toEqual([]); // lùi trọn, không có hội thoại rỗng
  state.run = async () => ({ data: null, error: null });
  await receive(group('g2'), { api });
  expect(state.logs).toEqual(['handleInbound error ổ đĩa hỏng', 'handleInbound error database không xác nhận đã lưu tin']);
  expect(api.getGroupInfo).not.toHaveBeenCalled(); expect(api.getGroupMembersInfo).not.toHaveBeenCalled(); expect(xuLyTinDen).not.toHaveBeenCalled();
});

it('mất câu trả lời sau khi database đã ghi: thử lại không thêm dòng, không cộng chưa đọc, không bỏ bước nào', async () => {
  const api = { getGroupInfo: vi.fn(async () => ({ gridInfoMap: {} })), getGroupMembersInfo: vi.fn(async () => ({ profiles: {} })) };
  const lost = { data: null, error: { message: 'TypeError: fetch failed', code: '' }, status: 0 };
  let left = 2; // lần đầu chưa tới database, lần hai ghi xong mới đứt
  state.run = async (...call) => { if (left === 0) return rpc(...call); if (--left === 0) await rpc(...call); return lost; };
  await handleInbound(NICK, OWNER, group('g1'), api, { ...shared, canSave: () => true });
  expect(state.calls).toHaveLength(3);
  expect((await messages()).map(m => m.zalo_msg_id)).toEqual(['g1']);
  expect(await conversations()).toMatchObject([{ unread_count: 1, last_message_text: 'chào nhóm' }]);
  expect(api.getGroupInfo).toHaveBeenCalledExactlyOnceWith(['900']);
  expect(xuLyTinDen).toHaveBeenCalledTimes(1);
}, 15_000);

it('chỉ service_role gọi được hàm', async () => {
  const args = { p_account_id: NICK, p_organization_id: ORG, p_conversation: { thread_id: '1', thread_type: 'user', peer_name: 'x', peer_zalo_uid: '1' }, p_message: { direction: 'in', msg_type: 'text', body: 'x' } };
  for (const role of ['anon', 'authenticated']) expect((await rpc('zalo_worker_ingest_message_v1', args, role)).error.code).toBe('42501');
  // Hai vai đó cũng không ghi được bảng, nên lỗi ở trên chưa chứng minh quyền gọi hàm.
  expect(await query(`SELECT r FROM unnest(ARRAY['public','anon','authenticated','service_role']) r
    WHERE has_function_privilege(r,'public.zalo_worker_ingest_message_v1(uuid,uuid,jsonb,jsonb)','EXECUTE')`)).toEqual([{ r: 'service_role' }]);
  expect((await rpc('zalo_worker_ingest_message_v1', { ...args, p_conversation: {} })).error.code).toBe('22023');
  expect(await conversations()).toEqual([]);
});

it('tin dài có biểu tượng cảm xúc nằm ngay chỗ cắt 2000 ký tự vẫn được lưu', async () => {
  const text = 'a'.repeat(1999) + '😀 hết';
  await receive({ ...group('m1', text), data: { ...group('m1', text).data, dName: 'b'.repeat(159) + '😀' } });
  const [row] = await messages();
  expect(row).toMatchObject({ zalo_msg_id: 'm1', body: text });
  expect(row.zalo_raw.content).toHaveLength(2000);
  expect((await conversations())[0]).toMatchObject({ unread_count: 1, last_message_text: text });
});
