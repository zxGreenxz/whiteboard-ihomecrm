// Ghi sổ nhiều phiếu cùng lúc trong một công ty (20261222073146): nhiều KẾT NỐI PostgreSQL thật. PGlite chỉ có một phiên
// nên không bao giờ thấy khoá chéo.
//
// Bốn hàm được đo ở HAI trạng thái: thân production trước khi vá (dựng lại bằng cách bỏ đúng phần migration thêm vào, md5
// phải bằng production) và thân sau khi áp chính file migration. Hàm phụ có khoá hoặc quyết định khoá đều là thân thật lấy
// từ repo; bảng bị ghi lấy từ baseline. Thay bằng hàm giả: kỳ khoá sổ, chế độ kế toán, nhật ký phiếu, hoa hồng — không hàm
// nào trong số đó khoá dòng công ty hay sổ quỹ. Mọi id là GIẢ. Không dựng trigger trg_ie_check_lock_* (KEY SHARE trên sổ
// quỹ khi ghi phiếu), nên test này KHÔNG nói gì về các cặp với hàm quản lý sổ quỹ nêu ở «GIÁ PHẢI TRẢ» đầu migration.
//
// Ép thứ tự: một kết nối khác giữ đúng những dòng mà các lời gọi sẽ chờ SAU KHI đã lấy khoá công ty, đợi tới lúc mọi lời gọi
// đều đang chờ rồi mới thả. Không dựa vào may rủi thời gian.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { localCluster } from '../../infra/hermes-broker/crm-shared-read-sql-fixture.mjs';

const DIR = 'supabase/migrations';
const read = (path) => readFileSync(path, 'utf8').replaceAll('\r\n', '\n');
const md5 = (text) => createHash('md5').update(text, 'utf8').digest('hex');
const MIGRATION = read(`${DIR}/20261222073146_khoa_cong_ty_truoc_so_quy_khi_ghi_so.sql`);
const BASELINE = read('supabase/baseline/schema.sql');
const LIFECYCLE = read(`${DIR}/20260930113158_rent_support_lifecycle_reconciliation.sql`);

// ───────────────────────────── lấy định nghĩa thật từ repo ─────────────────────────────
// `name` có thể kèm tham số đầu để chọn đúng một bản khi hàm có nhiều chữ ký: 'app_private.f(p_org'.
function createOf(sql, name) {
  const [fn, firstArg = ''] = name.split('(');
  const starts = [...sql.matchAll(new RegExp(`^CREATE (?:OR REPLACE )?FUNCTION ${fn.replace('.', '\\.')}\\s*\\(\\s*${firstArg}`, 'gim'))];
  if (!starts.length) return null;
  const rest = sql.slice(starts.at(-1).index);
  const tag = /\bAS\s+(\$\w*\$)/i.exec(rest);
  const close = rest.indexOf(tag[1], tag.index + tag[0].length);
  return `${rest.slice(0, close + tag[1].length)};`;
}
const bodyOf = (create) => { const tag = /\bAS\s+(\$\w*\$)/i.exec(create); return create.slice(tag.index + tag[0].length, create.lastIndexOf(tag[1])); };
// Định nghĩa đang sống = lần CREATE cuối trong các migration SAU ngày chụp baseline, không có thì baseline.
const CAPTURED = JSON.parse(read('supabase/baseline/manifest.json')).capturedAt.replace(/\D/g, '').slice(0, 14);
const files = readdirSync(DIR).filter((f) => f.endsWith('.sql') && f.slice(0, 14) > CAPTURED).sort().reverse();
function live(names) {
  const found = new Map();
  for (const file of files) {
    if (found.size === names.length) break;
    const sql = read(`${DIR}/${file}`);
    for (const name of names) {
      if (found.has(name) || !sql.includes(name.split('(')[0])) continue;
      const create = createOf(sql, name);
      if (create) found.set(name, create);
    }
  }
  return names.map((name) => {
    const create = found.get(name) ?? createOf(BASELINE, name);
    if (!create) throw new Error(`không thấy định nghĩa ${name}`);
    return create;
  });
}
const table = (name) => {
  const start = BASELINE.indexOf(`\nCREATE TABLE ${name} (`);
  if (start < 0) throw new Error(`không thấy bảng ${name}`);
  return BASELINE.slice(start + 1, BASELINE.indexOf('\n);', start) + 3);
};
const trigger = (on) => {
  const hit = new RegExp(`^CREATE TRIGGER a00_rent_support_lifecycle [^\\n]* ON ${on.replace('.', '\\.')} [^\\n]*;`, 'm').exec(LIFECYCLE);
  if (!hit) throw new Error(`không thấy trigger trên ${on}`);
  return hit[0];
};

// ───────────────────────────── bốn hàm: thân production và thân mới ─────────────────────────────
const PRODUCTION = {
  'public.approve_and_post_income_expense_v2': '20fe3cb99668dc5f283ec4a3a5018996',
  'public.post_approved_income_expense_v2': '6e25865cd1aec905360b2ef3b67186c3',
  'app_private.commission_reason_reverse_before_v1': 'aaf92651f1666bb8fbff41766791f60a',
  'app_private.commission_reason_cancel_flex_before_v1': '7a27b74acb537bf89973bd67980ee30f',
};
const LOCK = /\n {2}-- khoa-cong-ty-truoc-so-quy-v1:[^\n]*\n(?: {2}-- [^\n]*\n)* {2}PERFORM app_private\.lock_org_for_decision_v1\(v(?:_ie)?\.organization_id\);\n/g;
const beforeFix = (create) => create.replace(LOCK, () => '')
  .replace('-- Fixed lock order: voucher, then organization, then cashbook account.', '-- Fixed lock order: voucher, then cashbook account.');
const AFTER = Object.fromEntries(Object.keys(PRODUCTION).map((name) => [name, createOf(MIGRATION, name)]));
const BEFORE = Object.fromEntries(Object.entries(AFTER).map(([name, create]) => [name, beforeFix(create)]));

// ───────────────────────────── cụm PostgreSQL tạm ─────────────────────────────
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ORG = id(1), OTHER_ORG = id(2), BUILDING = id(11), OTHER_BUILDING = id(12), KEEPER = id(21), MAKER = id(22);
const BOOK_A = id(31), BOOK_B = id(32), OTHER_BOOK = id(33);
const REAL_FUNCTIONS = ['app_private.current_uid_v1', 'app_private.lock_org_for_decision_v1', 'app_private.raise_malformed_override',
  'app_private.authorize_tenant_action_v3', 'app_private.resolve_finance_actor_v2(p_organization_id', 'app_private.finance_v2_has_covering_deny',
  'app_private.assert_cashbook_access_v2', 'app_private.finance_v2_is_cashbook_period_open', 'app_private.finance_v2_begin_canonical_op',
  'app_private.finance_v2_finish_canonical_op', 'app_private.finance_v2_log_event', 'app_private.finance_v2_post_manual_voucher',
  'app_private.assert_income_expense_flow_owner_v2', 'app_private.assert_committed_birth_boundary_v2', 'app_private.is_org_owner_v1',
  'app_private.is_commission_voucher_v1', 'app_private.begin_existing_commission_reason_v1',
  'app_private.rent_support_voucher_lifecycle_guard_v1', 'app_private.reservation_authorize_reversal_v1',
  'public.reverse_posted_income_expense_v2', 'public.cancel_income_expense_flex_v1'];
const SCHEMA = `
  CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE SCHEMA auth; CREATE SCHEMA app_private;
  GRANT USAGE ON SCHEMA auth TO authenticated;
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
  CREATE TABLE public.organizations(id uuid PRIMARY KEY,status text NOT NULL,authorization_version bigint NOT NULL DEFAULT 1);
  CREATE TABLE public.organization_memberships(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),organization_id uuid,user_id uuid,status text,
    valid_from timestamptz,valid_to timestamptz);
  CREATE TABLE public.permission_definitions(key text PRIMARY KEY,permission_domain text DEFAULT 'TENANT',is_active boolean DEFAULT true,
    scope_kinds text[] DEFAULT '{ORGANIZATION,BUILDING,AREA,CASHBOOK}',required_dimensions text[] DEFAULT '{}',
    requires_cashbook_possession boolean DEFAULT false,accepted_possession_kinds text[] DEFAULT '{}');
  CREATE TABLE public.organization_roles(id uuid PRIMARY KEY,organization_id uuid,status text,name text,system_key text);
  CREATE TABLE public.role_permissions(organization_id uuid,role_id uuid,permission_key text,effect text);
  CREATE TABLE public.role_bindings(id uuid PRIMARY KEY,organization_id uuid,membership_id uuid,role_id uuid,valid_from timestamptz,valid_to timestamptz);
  CREATE TABLE public.authorization_scopes(id uuid PRIMARY KEY,organization_id uuid,scope_type text,area_id uuid,building_id uuid,cashbook_id uuid);
  CREATE TABLE public.role_binding_scopes(organization_id uuid,role_binding_id uuid,scope_id uuid);
  CREATE TABLE public.member_permission_overrides(id uuid PRIMARY KEY,organization_id uuid,membership_id uuid,permission_key text,effect text,
    scope_mode text,expires_at timestamptz,revoked_at timestamptz);
  CREATE TABLE public.member_override_scopes(organization_id uuid,override_id uuid,scope_id uuid);
  CREATE TABLE public.area_buildings(organization_id uuid,area_id uuid,building_id uuid);
  CREATE TABLE public.buildings(id uuid PRIMARY KEY,organization_id uuid);
  CREATE TABLE public.accounts(id uuid PRIMARY KEY,organization_id uuid,lock_date date,deleted_at timestamptz);
  CREATE TABLE app_private.commission_reason_contexts(context_id uuid);
  CREATE TABLE app_private.rent_support_source_aliases(organization_id uuid,source_id uuid,alias_kind text,alias_id uuid);
  CREATE TABLE app_private.rent_support_lifecycle_requests(organization_id uuid,source_id uuid);
  CREATE TABLE public.reservation_deposit_settlements(id uuid,organization_id uuid,building_id uuid);
  CREATE TABLE public.reservation_settlement_vouchers(settlement_id uuid,voucher_id uuid,kind text);
  ${['public.income_expenses', 'public.income_expense_postings', 'public.income_expense_posting_lines', 'public.income_expense_posting_evidence',
    'public.finance_evidence_objects', 'public.approval_requests', 'public.cashbook_possession_bindings', 'app_private.canonical_write_operations',
    'app_private.ie_transition_authorization', 'app_private.finance_v2_semantic_event_log', 'app_private.income_expense_flow_ownership',
    'app_private.income_expense_cancellations', 'app_private.tenant_emergency_denies'].map(table).join('\n')}
  -- Khoá chính, ràng buộc chống ghi trùng và khoá ngoại sang công ty / sổ quỹ đúng như production (khoá ngoại lấy KEY SHARE).
  ALTER TABLE public.income_expenses ADD PRIMARY KEY(id), ADD FOREIGN KEY(organization_id) REFERENCES public.organizations(id),
    ADD FOREIGN KEY(account_id) REFERENCES public.accounts(id);
  ALTER TABLE public.income_expense_postings ADD PRIMARY KEY(id), ADD FOREIGN KEY(account_id) REFERENCES public.accounts(id);
  ALTER TABLE public.income_expense_posting_lines ADD FOREIGN KEY(account_id) REFERENCES public.accounts(id);
  ALTER TABLE public.finance_evidence_objects ADD PRIMARY KEY(id);
  ALTER TABLE app_private.canonical_write_operations ADD PRIMARY KEY(organization_id,operation,subject_scope,actor_id,idempotency_key),
    ADD FOREIGN KEY(organization_id) REFERENCES public.organizations(id);
  ALTER TABLE app_private.ie_transition_authorization ADD PRIMARY KEY(income_expense_id);
  ALTER TABLE app_private.income_expense_cancellations ADD PRIMARY KEY(income_expense_id);
  CREATE UNIQUE INDEX ON public.income_expense_postings(organization_id,idempotency_key);
  CREATE UNIQUE INDEX ON public.income_expense_postings(organization_id,posting_subject_kind,posting_subject_id,posting_generation) WHERE event_kind='POSTING';
  -- Hàm giả: không hàm nào khoá dòng.
  CREATE FUNCTION public.is_super_admin() RETURNS boolean LANGUAGE sql STABLE AS 'SELECT false';
  CREATE FUNCTION public.can_view_restricted_ie() RETURNS boolean LANGUAGE sql STABLE AS 'SELECT false';
  CREATE FUNCTION public.org_today_v1(uuid) RETURNS date LANGUAGE sql STABLE AS 'SELECT current_date';
  CREATE FUNCTION app_private.ie_has_commission_item_v1(uuid) RETURNS boolean LANGUAGE sql STABLE AS 'SELECT false';
  CREATE FUNCTION app_private.ie_flex_mode_enabled_v1(uuid) RETURNS boolean LANGUAGE sql STABLE AS 'SELECT true';
  CREATE FUNCTION app_private.assert_manual_voucher_v1(uuid,text) RETURNS void LANGUAGE sql STABLE AS 'SELECT';
  CREATE FUNCTION app_private.assert_period_open_for_edit_v1(uuid,text) RETURNS void LANGUAGE sql STABLE AS 'SELECT';
  CREATE FUNCTION app_private.append_income_expense_event_v1(uuid,uuid,text,uuid,text,text,text,text) RETURNS uuid LANGUAGE sql AS 'SELECT $2';
  INSERT INTO public.organizations(id,status) VALUES('${ORG}','ACTIVE'),('${OTHER_ORG}','ACTIVE');
  INSERT INTO public.buildings VALUES('${BUILDING}','${ORG}'),('${OTHER_BUILDING}','${OTHER_ORG}');
  INSERT INTO public.accounts(id,organization_id) VALUES('${BOOK_A}','${ORG}'),('${BOOK_B}','${ORG}'),('${OTHER_BOOK}','${OTHER_ORG}');
  INSERT INTO public.permission_definitions(key) VALUES('income_expenses.approve'),('income_expenses.reverse'),('income_expenses.cancel');
  ${[[ORG, 40, [BOOK_A, BOOK_B]], [OTHER_ORG, 50, [OTHER_BOOK]]].map(([org, n, books]) => `
  INSERT INTO public.organization_memberships(id,organization_id,user_id,status) VALUES('${id(n)}','${org}','${KEEPER}','ACTIVE');
  INSERT INTO public.organization_roles VALUES('${id(n + 1)}','${org}','ACTIVE','Giữ sổ','KEEPER');
  INSERT INTO public.role_bindings VALUES('${id(n + 2)}','${org}','${id(n)}','${id(n + 1)}',NULL,NULL);
  INSERT INTO public.authorization_scopes(id,organization_id,scope_type) VALUES('${id(n + 3)}','${org}','ORGANIZATION');
  INSERT INTO public.role_binding_scopes VALUES('${org}','${id(n + 2)}','${id(n + 3)}');
  INSERT INTO public.role_permissions SELECT '${org}','${id(n + 1)}',key,'ALLOW' FROM public.permission_definitions;
  INSERT INTO public.cashbook_possession_bindings(organization_id,cashbook_id,membership_id,possession_kind,valid_from)
    VALUES ${books.map((book) => `('${org}','${book}','${id(n)}','CUSTODIAN','2020-01-01')`).join(',')};`).join('\n')}`;

let cluster, watch, seq = 1000;
const withClient = async (work) => { const client = await cluster.pool.connect(); try { return await work(client); } finally { client.release(); } };
const install = async (bodies) => {
  for (const create of Object.values(bodies)) await cluster.pool.query(create);
  await cluster.pool.query(`REVOKE ALL ON FUNCTION public.approve_and_post_income_expense_v2(jsonb),public.post_approved_income_expense_v2(jsonb) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION public.approve_and_post_income_expense_v2(jsonb),public.post_approved_income_expense_v2(jsonb) TO authenticated,service_role`);
};

/** Phiếu chi lập tay đã qua ranh giới «lập xong» + một ảnh chứng từ FINALIZED. */
async function voucher({ org = ORG, building = BUILDING, approved = false } = {}) {
  const n = seq++, [ie, op, evidence] = [id(n * 10), id(n * 10 + 1), id(n * 10 + 2)], hash = md5(ie);
  await cluster.pool.query(`INSERT INTO public.income_expenses(id,organization_id,user_id,type,name,building_id,voucher_date,total_amount,approval_status,
      review_state,posting_mode,posting_status,birth_operation_id,birth_txid,source_payload_hash)
    VALUES($1,$2,$3,'EXPENSE','phiếu thử',$4,'2026-12-01',1000,$5,$6,'CASHBOOK','UNPOSTED',$7,'3'::xid8,$8)`,
  [ie, org, MAKER, building, approved ? 'APPROVED' : 'UNAPPROVED', approved ? 'RESOLVED' : 'PENDING', op, hash]);
  await cluster.pool.query(`INSERT INTO app_private.canonical_write_operations(organization_id,operation,subject_scope,actor_id,idempotency_key,payload_hash,
      subject_id,response_payload,completed_at) VALUES($1,'income_expense.create.v2',$2::uuid::text,$3,$4,$5,$2::uuid,'{}',now())`, [org, ie, MAKER, `create-${n}`, hash]);
  await cluster.pool.query(`INSERT INTO public.finance_evidence_objects(id,organization_id,bucket_id,object_name,provenance_kind,state)
    VALUES($1,$2,'fixture',$3,'UPLOAD','FINALIZED')`, [evidence, org, `${n}.jpg`]);
  return { ie, evidence, key: `key-${n}` };
}
const postInput = (v, book, key = v.key) => [JSON.stringify({ subjectId: v.ie, cashbookId: book, postedOn: '2026-12-02', idempotencyKey: key,
  expectedApprovalVersion: 1, expectedPostingVersion: 1, evidenceIds: [v.evidence] })];
const approveAndPost = (v, book, key) => ['SELECT public.approve_and_post_income_expense_v2($1::jsonb) r', postInput(v, book, key)];
const postApproved = (v, book) => ['SELECT public.post_approved_income_expense_v2($1::jsonb) r', postInput(v, book)];
const reverse = (v, book) => ["SELECT public.reverse_posted_income_expense_v2($1,$2,'2026-12-03','chi nhầm sổ quỹ',$3) r", [v.ie, book, `rev-${v.key}`]];
const cancel = (v) => ["SELECT public.cancel_income_expense_flex_v1($1,'lập trùng phiếu',NULL,NULL) r", [v.ie]];

/** Một lời gọi RPC như PostgREST: một giao dịch, vai authenticated, claim của người giữ sổ. */
async function rpc(client, [sql, params]) {
  await client.query('BEGIN');
  try {
    await client.query("SELECT set_config('request.jwt.claim.sub',$1,true)", [KEEPER]);
    await client.query('SET LOCAL ROLE authenticated');
    const { rows } = await client.query(sql, params);
    await client.query('COMMIT');
    return { ok: rows[0].r };
  } catch (error) { await client.query('ROLLBACK'); return { code: error.code, message: error.message }; }
}
const call = (request) => withClient((client) => rpc(client, request));
/** Gửi `request` rồi đợi tới lúc lời gọi thật sự chờ khoá; xong sớm hơn thì ca đó không đo được gì ⇒ báo luôn kết quả. */
async function startAndWait(client, request) {
  const { rows: [{ pid }] } = await client.query('SELECT pg_backend_pid() pid');
  let early;
  const result = rpc(client, request).then((r) => (early = r));
  for (let i = 0; i < 400 && !early; i++) {
    const { rows } = await watch.query('SELECT wait_event_type w FROM pg_stat_activity WHERE pid=$1', [pid]);
    if (rows[0]?.w === 'Lock') return { result };
    await delay(10);
  }
  throw new Error(`lời gọi không chờ khoá: ${JSON.stringify(early)}`);
}
/** Giữ `held`, cho từng lời gọi chạy tới lúc phải chờ, rồi thả cùng lúc. Trả kết quả theo thứ tự gọi. */
async function together(held, requests) {
  const holder = await cluster.pool.connect(), clients = [], pending = [];
  try {
    await holder.query('BEGIN');
    await holder.query(...held);
    for (const request of requests) {
      const client = await cluster.pool.connect(); clients.push(client);
      pending.push((await startAndWait(client, request)).result);
    }
  } finally {
    await holder.query('ROLLBACK');
    await Promise.all(pending);
    for (const client of [holder, ...clients]) client.release();
  }
  return Promise.all(pending);
}
const books = (...ids) => ['SELECT 1 FROM public.accounts WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE', [ids]];
const postingsOf = (...vs) => ['SELECT 1 FROM public.income_expense_postings WHERE voucher_id=ANY($1::uuid[]) ORDER BY id FOR UPDATE', [vs.map((v) => v.ie)]];
const ledger = async (v) => (await cluster.pool.query(`SELECT ie.approval_status||'/'||ie.posting_status status,
    (SELECT count(*)::int FROM public.income_expense_postings p WHERE p.voucher_id=ie.id AND p.event_kind='POSTING') posted,
    (SELECT count(*)::int FROM public.income_expense_postings p WHERE p.voucher_id=ie.id AND p.event_kind='REVERSAL') reversed,
    (SELECT COALESCE(sum(l.signed_amount),0)::int FROM public.income_expense_posting_lines l JOIN public.income_expense_postings p ON p.id=l.posting_id
      WHERE p.voucher_id=ie.id) net FROM public.income_expenses ie WHERE ie.id=$1`, [v.ie])).rows[0];
const PAID = { status: 'APPROVED/POSTED', posted: 1, reversed: 0, net: -1000 };
const paid = async (book, options) => { const v = await voucher(options); expect(await call(approveAndPost(v, book))).toMatchObject({ ok: {} }); return v; };

// Năm tình huống: [tên, chuẩn bị ⇒ { vs, held, requests, untouched, done }].
const SCENARIOS = [
  ['duyệt + chi ba phiếu cùng sổ (Chi nhanh gửi 3 phiếu cùng lúc)', async () => {
    const vs = [await voucher(), await voucher(), await voucher()];
    return { vs, held: books(BOOK_A), requests: vs.map((v) => approveAndPost(v, BOOK_A)), untouched: { status: 'UNAPPROVED/UNPOSTED', posted: 0, reversed: 0, net: 0 }, done: PAID };
  }],
  ['duyệt + chi hai phiếu khác sổ', async () => {
    const vs = [await voucher(), await voucher()];
    return { vs, held: books(BOOK_A, BOOK_B), requests: [approveAndPost(vs[0], BOOK_A), approveAndPost(vs[1], BOOK_B)],
      untouched: { status: 'UNAPPROVED/UNPOSTED', posted: 0, reversed: 0, net: 0 }, done: PAID };
  }],
  ['chi phiếu đã duyệt chạy cùng duyệt + chi, cùng sổ', async () => {
    const vs = [await voucher({ approved: true }), await voucher()];
    return { vs, held: books(BOOK_A), requests: [postApproved(vs[0], BOOK_A), approveAndPost(vs[1], BOOK_A)],
      untouched: { posted: 0, reversed: 0, net: 0 }, done: PAID };
  }],
  ['đảo hai phiếu cùng sổ', async () => {
    const vs = [await paid(BOOK_A), await paid(BOOK_A)];
    return { vs, held: books(BOOK_A), requests: vs.map((v) => reverse(v, BOOK_A)), untouched: PAID,
      done: { status: 'APPROVED/REVERSED', posted: 1, reversed: 1, net: 0 } };
  }],
  ['huỷ hai phiếu đã chi (người huỷ không phải người lập, không phải chủ)', async () => {
    const vs = [await paid(BOOK_A), await paid(BOOK_B)];
    return { vs, held: postingsOf(...vs), requests: vs.map(cancel), untouched: PAID,
      done: { status: 'CANCELLED/REVERSED', posted: 1, reversed: 1, net: 0 } };
  }],
];

beforeAll(async () => {
  // Cụm dùng một lần nên không chờ ghi đĩa: initdb trên Windows nhanh gấp đôi, khoá dòng không đổi.
  cluster = await localCluster({ diagnostic: (message) => console.info(message) }, { initdbArgs: ['--no-sync', '--set=fsync=off'] });
  await cluster.pool.query("ALTER SYSTEM SET deadlock_timeout='100ms'");
  await cluster.pool.query('SELECT pg_reload_conf()');
  await cluster.pool.query(SCHEMA);
  await withClient(async (client) => {
    await client.query('SET check_function_bodies=off');
    for (const create of live(REAL_FUNCTIONS)) await client.query(create);
    await client.query('RESET check_function_bodies');
  });
  for (const on of ['public.income_expenses', 'public.income_expense_postings']) await cluster.pool.query(trigger(on));
  await cluster.pool.query(`GRANT EXECUTE ON FUNCTION public.reverse_posted_income_expense_v2(uuid,uuid,date,text,text),
    public.cancel_income_expense_flex_v1(uuid,text,bigint,bigint) TO authenticated`);
  watch = await cluster.pool.connect();
}, 60_000);

afterAll(async () => {
  watch?.release();
  if (cluster) { try { await cluster.pool.end(); } finally { cluster.cleanup(); } }
}, 30_000);

it('bỏ phần thêm vào thì thân bốn hàm đúng bằng production (md5), mỗi hàm chỉ thêm một câu khoá', () => {
  for (const [name, production] of Object.entries(PRODUCTION)) {
    expect(AFTER[name].match(LOCK), name).toHaveLength(1);
    expect(md5(bodyOf(BEFORE[name])), name).toBe(production);
    expect(BEFORE[name], name).not.toContain('lock_org_for_decision_v1');
  }
});

describe('thân đang chạy trước khi vá', () => {
  beforeAll(() => install(BEFORE), 30_000);
  it.each(SCENARIOS)('%s ⇒ 40P01, giao dịch lỗi được lùi trọn', async (_name, prepare) => {
    const { vs, held, requests, untouched, done } = await prepare();
    const results = await together(held, requests);
    expect(results.filter((r) => r.code === '40P01').length).toBeGreaterThan(0);
    expect(results.filter((r) => r.code && r.code !== '40P01')).toEqual([]);
    for (const [i, v] of vs.entries()) expect(await ledger(v)).toMatchObject(results[i].ok ? done : untouched);
  }, 30_000);
});

describe('sau khi áp migration', () => {
  beforeAll(async () => { await install(BEFORE); await cluster.pool.query(MIGRATION); await cluster.pool.query(MIGRATION); }, 30_000);

  it.each(SCENARIOS)('%s ⇒ mọi lời gọi thành công, mỗi phiếu ghi sổ đúng một lần', async (_name, prepare) => {
    const { vs, held, requests, done } = await prepare();
    const results = await together(held, requests);
    expect(results.filter((r) => r.code)).toEqual([]);
    for (const v of vs) expect(await ledger(v)).toEqual(done);
  }, 30_000);

  it('bấm chi hai lần cùng một phiếu: cùng khoá chống lặp ⇒ cùng bút toán; khác khoá ⇒ lượt sau bị từ chối', async () => {
    const same = await voucher();
    const [a, b] = await together(books(BOOK_A), [approveAndPost(same, BOOK_A), approveAndPost(same, BOOK_A)]);
    expect(b.ok).toEqual(a.ok);
    const twice = await voucher();
    const [first, second] = await together(books(BOOK_A), [approveAndPost(twice, BOOK_A), approveAndPost(twice, BOOK_A, 'key-khac-0001')]);
    expect(first).toHaveProperty('ok');
    expect(second.code).toBe('55000');
    for (const v of [same, twice]) expect(await ledger(v)).toEqual(PAID);
  }, 30_000);

  it('công ty khác không phải chờ', async () => {
    const mine = await voucher(), theirs = await voucher({ org: OTHER_ORG, building: OTHER_BUILDING });
    const holder = await cluster.pool.connect(), client = await cluster.pool.connect();
    try {
      await holder.query('BEGIN'); await holder.query(...books(BOOK_A));
      const waiting = await startAndWait(client, approveAndPost(mine, BOOK_A)); // giữ khoá công ty của mình, chờ sổ quỹ
      expect(await call(approveAndPost(theirs, OTHER_BOOK))).toHaveProperty('ok');
      await holder.query('ROLLBACK');
      expect(await waiting.result).toHaveProperty('ok');
    } finally { await holder.query('ROLLBACK'); holder.release(); client.release(); }
  }, 30_000);

  it('40 lượt duyệt + chi, chi, đảo, huỷ trộn lẫn trên hai sổ, 4 kết nối cùng lúc: không lỗi, sổ khớp từng phiếu', async () => {
    const jobs = [];
    for (let i = 0; i < 40; i++) {
      const book = i % 3 ? BOOK_A : BOOK_B, kind = i % 4;
      if (kind === 0) { const v = await voucher(); jobs.push({ v, request: approveAndPost(v, book), done: PAID }); }
      if (kind === 1) { const v = await voucher({ approved: true }); jobs.push({ v, request: postApproved(v, book), done: PAID }); }
      if (kind === 2) { const v = await paid(book); jobs.push({ v, request: reverse(v, book), done: { status: 'APPROVED/REVERSED', posted: 1, reversed: 1, net: 0 } }); }
      if (kind === 3) { const v = await paid(book); jobs.push({ v, request: cancel(v), done: { status: 'CANCELLED/REVERSED', posted: 1, reversed: 1, net: 0 } }); }
    }
    const queue = [...jobs], errors = [];
    await Promise.all(Array.from({ length: 4 }, async () => {
      for (let job = queue.shift(); job; job = queue.shift()) { const result = await call(job.request); if (result.code) errors.push(result); }
    }));
    expect(errors).toEqual([]);
    for (const job of jobs) expect(await ledger(job.v)).toEqual(job.done);
  }, 60_000);

  it('quyền thực thi giữ như production và migration từ chối đè lên thân lạ', async () => {
    const { rows } = await cluster.pool.query(`SELECT p.proname,p.prosecdef,has_function_privilege('anon',p.oid,'EXECUTE') anon,
        has_function_privilege('authenticated',p.oid,'EXECUTE') authenticated,has_function_privilege('service_role',p.oid,'EXECUTE') service
      FROM pg_proc p WHERE p.proname=ANY($1) ORDER BY 1`, [Object.keys(PRODUCTION).map((name) => name.split('.')[1])]);
    expect(rows).toEqual(['approve_and_post_income_expense_v2', 'commission_reason_cancel_flex_before_v1', 'commission_reason_reverse_before_v1',
      'post_approved_income_expense_v2'].map((proname) => ({ proname, prosecdef: true, anon: false, authenticated: !proname.startsWith('commission'),
      service: !proname.startsWith('commission') })));
    const name = 'public.post_approved_income_expense_v2';
    await withClient(async (client) => {
      await client.query('BEGIN');
      try {
        await client.query(AFTER[name].replace('BEGIN\n', 'BEGIN\n  -- bản vá của PR khác\n'));
        await expect(client.query(MIGRATION.replace(/^BEGIN;$/m, '').replace(/^COMMIT;$/m, ''))).rejects.toMatchObject({ code: '55000' });
      } finally { await client.query('ROLLBACK'); }
    });
  }, 30_000);
});
