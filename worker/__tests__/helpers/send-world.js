// Database thật thu nhỏ cho đường gửi tin Zalo: PGlite chạy đúng thân hàm SQL đang sống trong
// supabase/migrations, đứng sau supabase-js thật qua một `fetch` dịch URL PostgREST sang SQL.
// Nhờ vậy test đếm được đúng số lệnh HTTP, cắt được mạng và giết được worker ở từng lệnh.
import { PGlite } from '@electric-sql/pglite';
import { createClient } from '@supabase/supabase-js';
import { readdirSync, readFileSync } from 'node:fs';

const migrationsDir = new URL('../../../supabase/migrations/', import.meta.url);
const LIVE_FUNCTIONS = [
  'app_private.zalo_config_int_v1', 'app_private.zalo_in_allowed_hours_v1', 'app_private.zalo_dang_dung_khan_cap_v1',
  'app_private.zalo_oneshot_job_bi_dung_v1', 'app_private.zalo_batch_lease', 'app_private.zalo_batch_key',
  'public.zalo_worker_attachment_allowed_v1', 'public.zalo_worker_claim_job_v1', 'public.zalo_worker_begin_provider_v1',
  'public.zalo_worker_finalize_send_v1', 'public.zalo_worker_recover_jobs_v1', 'public.zalo_worker_stop_sale_batch_v1',
];
/** Có trong bản đọc gộp; vắng khi chạy cùng bộ test này trên mã cũ để đối chiếu. */
const FACTS_MIGRATION = readdirSync(migrationsDir).find(file => file.endsWith('_zalo_doc_gop_truoc_khi_gui.sql'));

// Thân SỐNG = lần CREATE cuối theo thứ tự thời gian.
function liveDefinitions(names) {
  const found = new Map();
  for (const file of readdirSync(migrationsDir).filter(name => name.endsWith('.sql')).sort()) {
    const sql = readFileSync(new URL(file, migrationsDir), 'utf8').replaceAll('\r\n', '\n');
    if (!sql.includes('zalo')) continue;
    for (const name of names) {
      const start = sql.lastIndexOf(`CREATE OR REPLACE FUNCTION ${name}(`);
      if (start < 0) continue;
      const tag = /\bAS\s+(\$[A-Za-z_]*\$)/.exec(sql.slice(start));
      const close = sql.indexOf(tag[1], start + tag.index + tag[0].length);
      found.set(name, sql.slice(start, sql.indexOf(';', close) + 1));
    }
  }
  for (const name of names) if (!found.has(name)) throw new Error(`Không tìm thấy hàm ${name}`);
  return names.map(name => found.get(name)).join('\n');
}

const SCHEMA = `
  CREATE SCHEMA app_private; CREATE SCHEMA storage;
  CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
  CREATE TABLE zalo_accounts(id uuid PRIMARY KEY, organization_id uuid NOT NULL, user_id uuid, status text NOT NULL);
  CREATE TABLE zalo_conversations(id uuid PRIMARY KEY, organization_id uuid NOT NULL, account_id uuid, thread_id text,
    thread_type text NOT NULL, is_sale_partner boolean NOT NULL DEFAULT false, UNIQUE(account_id, thread_id));
  CREATE TABLE zalo_messages(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, organization_id uuid NOT NULL, account_id uuid,
    conversation_id uuid NOT NULL, direction text NOT NULL, status text NOT NULL, msg_type text NOT NULL DEFAULT 'text', body text,
    zalo_msg_id text, cli_msg_id text, client_dedup_key text, sent_by uuid, sent_at timestamptz, hidden_at timestamptz,
    media_url text, media_meta jsonb, media_label text, media_tone text, reply_to jsonb, reactions jsonb NOT NULL DEFAULT '{}',
    reaction_emoji text, zalo_raw jsonb, UNIQUE(account_id, zalo_msg_id));
  CREATE TABLE zalo_send_queue(id uuid PRIMARY KEY, user_id uuid, organization_id uuid NOT NULL, account_id uuid, conversation_id uuid,
    message_id uuid, channel text NOT NULL DEFAULT 'personal', payload jsonb NOT NULL DEFAULT '{}',
    status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','processing','sent','failed')), attempts int NOT NULL DEFAULT 0,
    last_error text, result jsonb, created_at timestamptz NOT NULL DEFAULT now(), not_before timestamptz, processed_at timestamptz,
    processing_started_at timestamptz, provider_started_at timestamptz, processing_instance_id uuid, hermes_group_dispatch_id uuid);
  CREATE TABLE zalo_automations(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL, kind text NOT NULL,
    enabled boolean NOT NULL, config jsonb NOT NULL DEFAULT '{}', stats jsonb NOT NULL DEFAULT '{}', updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE(organization_id, kind));
  CREATE TABLE zalo_automation_runs(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL, account_id uuid,
    conversation_id uuid, kind text NOT NULL, mode text NOT NULL, reason text, detail jsonb NOT NULL DEFAULT '{}',
    created_at timestamptz NOT NULL DEFAULT now());
  CREATE TABLE zalo_automation_oneshots(id uuid PRIMARY KEY, organization_id uuid NOT NULL, status text NOT NULL, recipients uuid[] NOT NULL, mode text);
  CREATE TABLE zalo_worker_lease(id text PRIMARY KEY, instance_id uuid, heartbeat_at timestamptz);
  CREATE TABLE buildings(id uuid PRIMARY KEY, organization_id uuid NOT NULL, name text, is_virtual boolean NOT NULL DEFAULT false, deleted_at timestamptz, images jsonb);
  CREATE TABLE rooms(id uuid PRIMARY KEY, organization_id uuid NOT NULL, building_id uuid NOT NULL, code text, name text, deleted_at timestamptz, images jsonb);
  CREATE TABLE storage.objects(bucket_id text, name text);
  CREATE TABLE app_private.hermes_group_jobs(job_id uuid PRIMARY KEY);
  CREATE TABLE app_private.zalo_sale_batches(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL, run_key text NOT NULL,
    mode text NOT NULL, recipients uuid[] NOT NULL, event_rooms uuid[], oneshot_id uuid, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    phase text NOT NULL DEFAULT 'active', UNIQUE(organization_id, run_key));
  CREATE TABLE app_private.test_sale_page(organization_id uuid PRIMARY KEY, value jsonb);
  CREATE FUNCTION public.zalo_phong_trong_cho_worker_v1(p_organization_id uuid) RETURNS jsonb LANGUAGE plpgsql STABLE AS $$
    DECLARE v jsonb := (SELECT value FROM app_private.test_sale_page WHERE organization_id = $1);
    BEGIN
      IF v ? 'hong' THEN RAISE EXCEPTION 'Chưa đọc được trang Sale' USING ERRCODE = '55000'; END IF;
      RETURN v;
    END $$;
`;
const TABLES = ['zalo_accounts', 'zalo_conversations', 'zalo_messages', 'zalo_send_queue', 'zalo_automations', 'zalo_automation_runs',
  'zalo_automation_oneshots', 'zalo_worker_lease', 'buildings', 'rooms', 'storage.objects', 'app_private.hermes_group_jobs',
  'app_private.zalo_sale_batches', 'app_private.test_sale_page'];
const FOREIGN_KEYS = { rooms: { buildings: 'building_id' }, zalo_send_queue: { zalo_conversations: 'conversation_id' } };

const lit = value => `'${String(value).replaceAll("'", "''")}'`;
const OPERATORS = { eq: '=', neq: '<>', lt: '<', lte: '<=', gt: '>', gte: '>=', like: 'LIKE' };

function splitTop(text) {
  const parts = [];
  let depth = 0, quoted = false, current = '';
  for (const ch of text) {
    if (ch === '"') quoted = !quoted;
    if (!quoted && ch === '(') depth++;
    if (!quoted && ch === ')') depth--;
    if (ch === ',' && !depth && !quoted) { parts.push(current); current = ''; } else current += ch;
  }
  if (current) parts.push(current);
  return parts;
}
const jsonPath = path => { const [column, ...keys] = path.split(/->>?/); return [column, keys, path.includes('->>')]; };
function columnSql(alias, path) {
  const [column, keys, text] = jsonPath(path);
  return keys.length ? `${alias}.${column}${text ? '->>' : '->'}${lit(keys[0])}` : `${alias}.${column}`;
}
function condition(alias, column, expression) {
  const negated = expression.startsWith('not.');
  const [, op, value] = /^([a-z]+)\.([\s\S]*)$/.exec(negated ? expression.slice(4) : expression);
  const left = columnSql(alias, column);
  let sql;
  if (op === 'is') sql = `${left} IS ${/^(null|true|false)$/.exec(value)[0]}`;
  else if (op === 'in') sql = `${left} IN (${splitTop(value.slice(1, -1)).map(item => lit(item.replace(/^"|"$/g, ''))).join(',')})`;
  else if (OPERATORS[op]) sql = `${left} ${OPERATORS[op]} ${lit(value)}`;
  else throw new Error(`Bộ dịch chưa hỗ trợ ${op}`);
  return negated ? `NOT (${sql})` : sql;
}

/** Một lệnh PostgREST ⇒ một câu SQL. */
function restToSql(method, table, params, body) {
  const embeds = new Map();
  const columns = splitTop(params.get('select') || '*').map(item => {
    const embed = /^(\w+):(\w+)(?:!\w+)*\((.+)\)$/.exec(item);
    if (embed) {
      embeds.set(embed[1], embed[2]);
      return `jsonb_build_object(${embed[3].split(',').map(name => `${lit(name)}, ${embed[1]}.${name}`).join(', ')}) AS ${embed[1]}`;
    }
    const [, alias, path] = /^(?:(\w+):)?(.+)$/.exec(item.trim());
    return path === '*' ? 't.*' : `${columnSql('t', path)} AS ${alias || jsonPath(path)[1].at(-1) || path}`;
  }).join(', ');
  const where = [];
  for (const [key, value] of params) {
    if (['select', 'order', 'limit', 'columns'].includes(key)) continue;
    if (key === 'or') {
      where.push(`(${splitTop(value.slice(1, -1)).map(term => { const dot = term.indexOf('.'); return condition('t', term.slice(0, dot), term.slice(dot + 1)); }).join(' OR ')})`);
      continue;
    }
    const nested = /^(\w+)\.(.+)$/.exec(key);
    where.push(nested && embeds.has(nested[1]) ? condition(nested[1], nested[2], value) : condition('t', key, value));
  }
  const filter = where.length ? ` WHERE ${where.join(' AND ')}` : '';
  if (method === 'GET') {
    const joins = [...embeds].map(([alias, target]) => ` JOIN public.${target} ${alias} ON ${alias}.id = t.${FOREIGN_KEYS[table][target]}`).join('');
    const order = params.get('order');
    const [column, direction] = order ? order.split('.') : [];
    return `SELECT COALESCE(jsonb_agg(to_jsonb(r)), '[]') AS out FROM (SELECT ${columns} FROM public.${table} t${joins}${filter}`
      + `${order ? ` ORDER BY t.${column} ${direction}` : ''}${params.get('limit') ? ` LIMIT ${Number(params.get('limit'))}` : ''}) r`;
  }
  const rows = [].concat(body);
  const names = Object.keys(rows[0]);
  const source = `jsonb_populate_recordset(NULL::public.${table}, ${lit(JSON.stringify(rows))}::jsonb)`;
  const write = method === 'PATCH'
    ? `UPDATE public.${table} t SET ${names.map(name => `${name} = s.${name}`).join(', ')} FROM ${source} s${filter} RETURNING t.*`
    : `INSERT INTO public.${table}(${names.join(', ')}) SELECT ${names.join(', ')} FROM ${source} RETURNING *`;
  return `WITH t AS (${write}) SELECT COALESCE(jsonb_agg(to_jsonb(r)), '[]') AS out FROM (SELECT ${columns} FROM t) r`;
}

const never = () => new Promise(() => {});
const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
const PNG = Buffer.alloc(32);
Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(PNG); PNG.writeUInt32BE(640, 16); PNG.writeUInt32BE(480, 20);

export async function openSendWorld() {
  const db = new PGlite();
  await db.exec(SCHEMA);
  await db.exec(`SET check_function_bodies = off;\n${liveDefinitions(LIVE_FUNCTIONS)}`);
  if (FACTS_MIGRATION) await db.exec(readFileSync(new URL(FACTS_MIGRATION, migrationsDir), 'utf8'));

  const world = {
    db,
    /** Nhật ký theo thứ tự: 'rpc:<hàm>', 'GET <bảng>', 'PATCH <bảng>', 'storage', 'zalo:<hàm>'. */
    steps: [],
    /** { at, phase: 'before'|'after', mode: 'lose'|'outage'|'die' } — hỏng ở bước thứ `at` (đếm từ 0). */
    fault: null,
    /** Chạy một lần ngay sau bước có tên này: đổi dữ liệu giữa lúc worker đang xử lý. */
    after: {},
    /** Zalo giả: ném lỗi khi trả về chuỗi. */
    provider: null,
    calls: [],
    get requests() { return this.steps.filter(step => !step.startsWith('zalo:') && step !== 'storage'); },
  };

  async function step(name, run) {
    const index = world.steps.push(name) - 1;
    const { fault } = world;
    if (fault?.dead) return never();
    const hit = fault && (index === fault.at || (fault.mode === 'outage' && index > fault.at && !name.startsWith('zalo:')));
    const lose = async () => {
      if (fault.mode !== 'die') throw new TypeError('fetch failed');
      fault.dead = true;
      fault.onDeath();
      return never();
    };
    if (hit && (fault.phase === 'before' || index > fault.at)) return lose();
    const result = await run();
    if (hit) return lose();
    const change = world.after[name];
    if (change) { delete world.after[name]; await change(); }
    return result;
  }

  async function fetchRest(url, init) {
    const { pathname, searchParams } = new URL(url);
    const method = init?.method ?? 'GET';
    if (pathname.startsWith('/storage/')) {
      const file = pathname.replace('/object/sign/', '/object/');
      return step('storage', async () => (method === 'POST' ? json({ signedURL: `${file.replace('/storage/v1', '')}?token=t` })
        : new Response(PNG, { status: 200, headers: { 'content-type': 'image/png' } })));
    }
    const target = pathname.replace('/rest/v1/', '');
    const body = init?.body ? JSON.parse(init.body) : undefined;
    return step(target.startsWith('rpc/') ? `rpc:${target.slice(4)}` : `${method} ${target}`, async () => {
      try {
        if (target.startsWith('rpc/')) {
          const args = Object.entries(body ?? {});
          const { rows } = await db.query(`SELECT to_jsonb(public.${target.slice(4)}(${args.map(([name], i) => `${name} => $${i + 1}`).join(', ')})) AS out`,
            args.map(([, value]) => value));
          return json(rows[0].out);
        }
        const { rows } = await db.query(restToSql(method, target, searchParams, body));
        return json(rows[0].out);
      } catch (error) {
        // PostgREST tự trả lời khi không có hàm, không chuyển mã 42883 của database.
        return error.code === '42883' ? json({ message: error.message, code: 'PGRST202' }, 404) : json({ message: error.message, code: error.code }, 400);
      }
    });
  }

  world.fetch = fetchRest;
  world.sb = createClient('https://db.example.test', 'test-key', {
    auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: fetchRest },
    realtime: { transport: class {} },
  });
  world.api = new Proxy({}, {
    get: (_, method) => (method === 'then' ? undefined : (...args) => step(`zalo:${method}`, async () => {
      const refusal = world.provider?.(method, args);
      world.calls.push({ method, args });
      if (refusal) throw new Error(refusal);
      const id = `z${world.calls.length}`;
      if (method === 'uploadAttachment') return [{ fileUrl: `https://f.zdn.vn/${id}`, normalUrl: `https://p.zdn.vn/${id}` }];
      const attachments = args[0]?.attachments;
      return attachments ? { attachment: attachments.map((_file, i) => ({ msgId: `${id}-${i}` })) } : { msgId: id };
    })),
  });
  world.sql = (text, params) => db.query(text, params).then(result => result.rows);
  world.reset = async () => {
    await db.exec(TABLES.map(table => `DELETE FROM ${table};`).join(''));
    Object.assign(world, { steps: [], fault: null, after: {}, provider: null, calls: [] });
  };
  return world;
}
