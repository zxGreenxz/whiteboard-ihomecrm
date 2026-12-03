import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { localCluster } from '../../infra/hermes-broker/crm-shared-read-sql-fixture.mjs';
import { extractFunctionDefinitions, splitSqlStatements } from '../network-center-function-bodies.mjs';

const previous = readFileSync('supabase/migrations/20260723110000_finance_v2_rls_canary.sql', 'utf8');
const migration = readFileSync('supabase/migrations/20261203081733_nhan_dung_nguoi_lap_phieu_thu_theo_so.sql', 'utf8');
const id = name => name == null ? null : createHash('md5').update(name).digest('hex').replace(
  /^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
const signature = 'public.list_income_expenses_v2(jsonb)';
const otherBook = {accountId: id('other-book')};
let cluster;

const vouchers = [
  { name: 'header', header: 'reader-a', posted: true },
  { name: 'ledger' },
  { name: 'both-paths', changeBook: 'change-book' },
  { name: 'cancelled', approval: 'CANCELLED' },
  { name: 'other-maker', maker: 'reader-b' },
  { name: 'expense', type: 'EXPENSE' },
  { name: 'deleted', deleted: true },
  { name: 'other-book', book: 'other-book' },
  { name: 'other-org', org: 'other-org', book: 'foreign-book' },
  { name: 'wrong-ledger-org', ledgerOrg: 'other-org' },
  { name: 'system-source', flow: 'INVOICE_COLLECTION_V5' },
  { name: 'header-precedes-ledger', header: 'reader-b' },
  { name: 'no-maker', maker: null },
  { name: 'change-only', book: 'other-book', changeBook: 'book' },
  { name: 'rounding-only', book: 'other-book', roundingBook: 'book' },
  { name: 'different-version', version: 2 },
  { name: 'different-lifecycle', lifecycle: 'OTHER' },
  { name: 'different-writer', operation: 'other.operation' },
];

async function seedVoucher(row, n) {
  const {name, org = 'org', book = 'book', changeBook, roundingBook, type = 'INCOME', header,
    maker = 'reader-a', flow = 'CANONICAL_INCOME_EXPENSE', ledgerOrg = org, approval = 'APPROVED'} = row;
  const day = '2026-10-' + String(1 + Math.floor(n / 2)).padStart(2, '0');
  await cluster.pool.query(`INSERT INTO public.income_expenses(id, organization_id, type, name, account_id,
    change_account_id, rounding_account_id, maker_user_id, approval_status, posting_status,
    voucher_date, created_at, deleted_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,
      '2026-10-01'::timestamptz + $12::int * interval '1 second', $13)`,
    [id(name), id(org), type, name, id(book), id(changeBook), id(roundingBook), id(header),
      approval, row.posted ? 'POSTED' : 'UNPOSTED', day, n, row.deleted ? day : null]);
  if (maker) await cluster.pool.query('INSERT INTO app_private.income_expense_flow_ownership VALUES ($1,$2,$3,$4,$5,$6,$7)',
    [id(name), id(ledgerOrg), flow, id(maker), row.version ?? 1,
      row.lifecycle ?? 'APPROVAL_ENGINE_V2', row.operation ?? 'income_expense.create_draft.v1']);
}

async function list(actor, filters = {}) {
  const client = await cluster.pool.connect();
  try {
    await client.query('BEGIN READ ONLY');
    await client.query('SET LOCAL ROLE authenticated');
    await client.query("SELECT set_config('request.jwt.claim.sub', $1, true)", [id(actor)]);
    return (await client.query('SELECT name, maker_user_id FROM public.list_income_expenses_v2($1::jsonb)',
      [JSON.stringify(filters)])).rows;
  } finally {
    try { await client.query('ROLLBACK'); } finally { client.release(); }
  }
}
const names = async (actor, filters) => (await list(actor, filters)).map(row => row.name);

beforeAll(async () => {
  cluster = await localCluster({diagnostic: message => console.info(message)});
  await cluster.pool.query(`
    CREATE ROLE authenticated; CREATE ROLE anon; CREATE ROLE service_role;
    CREATE SCHEMA auth; CREATE SCHEMA app_private;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
      SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    CREATE TABLE public.income_expenses(id uuid PRIMARY KEY, organization_id uuid, type text,
      name text, notes text, total_amount numeric, approval_status text, review_state text, posting_mode text,
      posting_status text, account_id uuid, change_account_id uuid, rounding_account_id uuid, voucher_date date,
      recognition_date date, system_source text, maker_user_id uuid, created_at timestamptz, deleted_at timestamptz);
    CREATE TABLE app_private.income_expense_flow_ownership(income_expense_id uuid PRIMARY KEY,
      organization_id uuid NOT NULL, flow_kind text NOT NULL, maker_user_id uuid, flow_version int,
      lifecycle_owner text, writer_operation text);
    CREATE TABLE public.organization_memberships(id uuid PRIMARY KEY, organization_id uuid, user_id uuid,
      status text, valid_from timestamptz, valid_to timestamptz);
    CREATE TABLE public.cashbook_possession_bindings(organization_id uuid, membership_id uuid,
      cashbook_id uuid, possession_kind text, valid_from timestamptz, valid_to timestamptz);
  `);
  // Install the deployed shared reader and the original public RPC before the forward migration.
  for (const name of ['app_private.finance_v2_visible_vouchers', 'public.list_income_expenses_v2']) {
    const declaration = splitSqlStatements(previous).find(statement =>
      statement.includes('FUNCTION ' + name + '(') &&
      extractFunctionDefinitions(statement).some(def => def.qualifiedName === name));
    expect(declaration).toBeDefined();
    await cluster.pool.query(declaration);
  }
  await cluster.pool.query(`REVOKE ALL ON FUNCTION ${signature} FROM PUBLIC, anon, service_role;
    GRANT EXECUTE ON FUNCTION ${signature} TO authenticated`);
  const validityChecks = ['suspended-member', 'expired-member', 'future-member', 'expired-binding', 'future-binding'];
  for (const actor of ['reader-a', 'reader-b', 'keeper', ...validityChecks]) {
    const start = '2001-01-01', end = '2002-01-01', future = '2999-01-01';
    await cluster.pool.query('INSERT INTO public.organization_memberships VALUES($1,$2,$3,$4,$5,$6)',
      [id(actor + '-member'), id('org'), id(actor), actor === 'suspended-member' ? 'SUSPENDED' : 'ACTIVE',
        actor === 'future-member' ? future : start, actor === 'expired-member' ? end : null]);
    await cluster.pool.query('INSERT INTO public.cashbook_possession_bindings VALUES($1,$2,$3,$4,$5,$6)',
      [id('org'), id(actor + '-member'), id('book'), actor === 'keeper' ? 'CUSTODIAN' : 'KNOWER',
        actor === 'future-binding' ? future : start, actor === 'expired-binding' ? end : null]);
  }
  await cluster.pool.query("INSERT INTO public.cashbook_possession_bindings VALUES($1,$2,$3,'CUSTODIAN','2001-01-01',NULL)",
    [id('org'), id('reader-a-member'), id('change-book')]);
  for (const [i, row] of vouchers.entries()) await seedVoucher(row, i);
  for (const [i, actor] of validityChecks.entries()) await seedVoucher({name: actor, maker: actor}, i);
  expect(await names('reader-a')).toEqual(['both-paths', 'header']);
  await cluster.pool.query(migration);
}, 30_000);

afterAll(async () => {
  if (cluster) {
    try { await cluster.pool.end(); } finally { cluster.cleanup(); }
  }
}, 30_000);

it('KNOWER sees only their own live income on the possessed book and sees overlap once', async () => {
  const rows = await list('reader-a');
  expect(rows.map(row => row.name)).toEqual(['cancelled', 'both-paths', 'ledger', 'header']);
  expect(rows.every(row => row.maker_user_id === id('reader-a'))).toBe(true);
  expect(await names('reader-b')).toEqual(['header-precedes-ledger', 'other-maker']);
  expect(await names('reader-a', otherBook)).toEqual([]);
});

it.each(['suspended-member', 'expired-member', 'future-member', 'expired-binding', 'future-binding'])(
  'does not admit a headerless canonical income through %s', async actor => {
    expect(await names(actor)).toEqual([]);
  });

it('CUSTODIAN retains primary, change and rounding books; ownership takes precedence only for a missing header', async () => {
  const rows = await list('keeper');
  const result = new Map(rows.map(r => [r.name, r.maker_user_id]));
  expect(rows).toHaveLength(result.size);
  expect([...result.keys()].sort()).toEqual([
    'header','ledger','both-paths','cancelled','other-maker','expense','wrong-ledger-org','system-source',
    'header-precedes-ledger','no-maker','change-only','rounding-only','different-version','different-lifecycle','different-writer',
    'suspended-member','expired-member','future-member','expired-binding','future-binding',
  ].sort());
  expect(result.get('ledger')).toBe(id('reader-a'));
  expect(result.get('header-precedes-ledger')).toBe(id('reader-b'));
  for (const key of ['wrong-ledger-org', 'system-source', 'no-maker', 'expense', 'different-version',
    'different-lifecycle', 'different-writer']) expect(result.get(key)).toBeNull();
  expect((await names('keeper', otherBook)).sort()).toEqual(['change-only', 'rounding-only'].sort());
});

it('keeps approval, type, posting, account and inclusive dates, with stable ordering and page bounds', async () => {
  expect(await names('reader-a', {approvalStatus:'CANCELLED'})).toEqual(['cancelled']);
  expect(await names('reader-a', {approvalStatus:'APPROVED', type:'INCOME', accountId:id('book')}))
    .toEqual(['both-paths', 'ledger', 'header']);
  expect(await names('keeper', {type:'EXPENSE'})).toEqual(['expense']);
  expect(await names('reader-a', {postingStatus:'POSTED'})).toEqual(['header']);
  expect(await names('reader-a', {fromDate:'2026-10-01', toDate:'2026-10-01'})).toEqual(['ledger', 'header']);
  expect(await names('reader-a', {limit:2, offset:1})).toEqual(['both-paths', 'ledger']);
  expect(await names('reader-a', {limit:0, offset:-10})).toEqual(['cancelled']);
});

it('retains the authenticated-only RPC grant and stable SECURITY DEFINER contract', async () => {
  const {rows} = await cluster.pool.query(`SELECT prosecdef, provolatile,
    has_function_privilege('anon', oid, 'EXECUTE') AS anon,
    has_function_privilege('service_role', oid, 'EXECUTE') AS service,
    has_function_privilege('authenticated', oid, 'EXECUTE') AS authenticated, proconfig
    FROM pg_proc WHERE oid=$1::regprocedure`, [signature]);
  expect(rows).toEqual([{prosecdef:true, provolatile:'s', anon:false, service:false,
    authenticated:true, proconfig:['search_path=pg_catalog, app_private, public']}]);
});
