import {afterAll, beforeAll, describe, expect, it, vi} from 'vitest';
import {createHash} from 'node:crypto';
import {readFileSync, readdirSync} from 'node:fs';
import {localCluster} from '../../infra/hermes-broker/crm-shared-read-sql-fixture.mjs';
import {buildTransaction} from '../apply-reviewed-migration.mjs';
import {buildCandidateSchemaQuery, withoutLeadingGuard} from '../lib/ci-live-browser-schema.mjs';

const files = readdirSync('supabase/migrations');
const paths = ['05','08','09','10','11','16','17','21','26','27','28'].map(id =>
  'supabase/migrations/' + files.find(name => name.startsWith('202612270600'+id+'_')));
const first = paths[0], last = paths.at(-1), pair = [first, last];
const read = path => readFileSync(path, 'utf8');
const replace = (path, text) => name => name.replaceAll('\\','/') === path ? text : read(name);
const diff = list => list.map(name => 'A\t'+name).join('\n');
const message = 'Thiếu hàm mở nợ nguồn hoặc thân hàm đã đổi';
const failure = (code = '55000', text = message) => ({
  status: 3, stdout: '', stderr: 'psql:<stdin>:24: ERROR:  '+code+': '+text+'\n'+
    'CONTEXT:  PL/pgSQL function inline_code_block line 7 at RAISE\nLOCATION:  exec_stmt_raise, pl_exec.c:3911\n',
});
const build = (list, options = {}) =>
  buildCandidateSchemaQuery(diff(list), {test:'fixture', run:() => failure(), ...options});
const transaction = text => buildTransaction(text, {rollback:true});
const guard = read(first).match(/DO \$truoc\$[\s\S]*?END \$truoc\$;/)[0];

it('probes the whole pinned file separately and retains the body, final check and ten successors in order', async () => {
  const run = vi.fn(() => failure());
  const sql = await build(paths, {run});
  expect(run).toHaveBeenCalledTimes(1);
  const [target, probe, options] = run.mock.calls[0];
  expect(target).toBe('fixture');
  expect(options.dungKhiLoi).toBe(false);
  expect(probe.slice(0,probe.indexOf('BEGIN;'))).toContain('\\set VERBOSITY verbose');
  expect(probe.slice(0,probe.indexOf('BEGIN;'))).toContain('\\set ON_ERROR_STOP on');
  expect(probe.slice(probe.indexOf('BEGIN;')).trim()).toBe(transaction(read(first)));
  expect(sql.startsWith('BEGIN;') && sql.endsWith('ROLLBACK;')).toBe(true);
  expect(sql).not.toContain('$truoc$');
  expect(withoutLeadingGuard(read(first))).toBe(read(first).replace(guard,''));
  const body = read(first).split(guard)[1].trim();
  expect(body).toContain('END $sau$;');
  let cursor = sql.indexOf('CREATE TEMP TABLE browser_schema_before');
  expect(cursor).toBeGreaterThan(0);
  for (const fragment of [body, ...paths.slice(1).map(f => transaction(read(f)).slice(6,-9).trim())]) {
    const at = sql.indexOf(fragment);
    expect(at).toBeGreaterThan(cursor);
    expect(sql.lastIndexOf(fragment)).toBe(at);
    cursor = at + fragment.length;
  }
  expect(sql.indexOf('DO $ci_schema$')).toBeGreaterThan(cursor);
});

it.each(pair)('rejects changed bytes of %s', async path => {
  await expect(build(pair, {read:replace(path, read(path)+'\n-- altered\n')})).rejects.toThrow();
});
it.each(pair)('checks the applied receipt for %s', async path => {
  const receipt = path.replace('supabase/migrations/', 'docs/generated/schema-change-evidence/').replace(/\.sql$/,'.json');
  const body = {...JSON.parse(read(receipt)), sha256:'0'.repeat(64)};
  await expect(build(pair, {read:replace(receipt, JSON.stringify(body))})).rejects.toThrow();
});
it('requires one ordered candidate pair and its policy entry', async () => {
  const run = vi.fn();
  for (const list of [[first],[last,first],[first,first,last]]) await expect(build(list,{run})).rejects.toThrow();
  const readPolicy = replace('supabase/migration-policy.json', '{"idempotencyExceptions":[]}');
  await expect(build(pair, {run, read:readPolicy})).rejects.toThrow();
  expect(run).not.toHaveBeenCalled();
});
it.each([
  ['success', {status:0, stdout:'', stderr:''}],
  ['client error', {...failure(), status:2}],
  ['SQLSTATE', failure('55001')],
  ['message', failure('55000', message+'!')],
  ['DETAIL', failure('55000', message+'\nDETAIL:  khác')],
])('rejects an unpinned probe outcome (%s)', async (_, result) => {
  await expect(build(pair, {run:() => result})).rejects.toThrow();
});
it.each([
  ['absent', read(first).replace(guard,'')],
  ['twice', guard+'\n'+read(first)],
  ['not first', 'SELECT 1;\n'+read(first)],
])('rejects a leading guard that is %s independently of the byte check', (_, sql) => {
  expect(() => withoutLeadingGuard(sql)).toThrow();
});

const other = 'supabase/migrations/20261227060008_unpinned.sql';
it('preserves every byte for ordinary migrations, including a file-owned transaction', async () => {
  const next = other.replace('0008','0009'), run = vi.fn();
  const fixtures = new Map([[other,'SELECT 1;\n'], [next,'BEGIN;\nSELECT 2;\nCOMMIT;\n']]);
  const sql = await build([other,next], {run, read:name => fixtures.get(name.replaceAll('\\','/')) ?? read(name)});
  expect(run).not.toHaveBeenCalled();
  // Query captured before the fix at 250fa567a with these two exact inputs.
  expect(createHash('sha256').update(sql).digest('hex')).toBe('5a9a92fc1fbd8adb8d61ac3410f36fed597441eb1bdf76228f6bca38b4517b8c');
});

describe('on an isolated local PostgreSQL cluster at 060028', () => {
  let cluster, client;
  beforeAll(async () => {
    cluster = await localCluster({diagnostic:() => {}}, {initdbArgs:['--no-sync','--set=fsync=off']});
    client = await cluster.pool.connect();
    const foundation = read('supabase/migrations/20261226140605_contract_receipt_foundation.sql');
    const reopen = foundation.match(/CREATE OR REPLACE FUNCTION app_private\.reopen_invoice_sources_v1\(\)[\s\S]*?CREATE OR REPLACE TRIGGER reopen_invoice_sources[^;]+;/)[0];
    await client.query([
      'CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE ROLE supabase_admin;',
      'CREATE SCHEMA storage; CREATE TABLE storage.buckets(id text, public boolean, file_size_limit bigint, allowed_mime_types text[]);',
      "CREATE SCHEMA app_private; CREATE TYPE public.invoice_status AS ENUM ('DRAFT','PAID','CANCELLED');",
      'CREATE TABLE public.invoices(status public.invoice_status, deleted_at timestamptz);',
      reopen, 'REVOKE ALL ON FUNCTION app_private.reopen_invoice_sources_v1() FROM PUBLIC;',
      read(first), read(last),
    ].join('\n'));
  }, 60_000);
  afterAll(async () => {
    client?.release();
    if (cluster) try { await cluster.pool.end(); } finally { cluster.cleanup(); }
  }, 30_000);

  it('sees the original 55000, then replays both function versions with a matching catalog', async () => {
    const run = async (_, sql) => {
      try {
        await client.query(sql.slice(sql.indexOf('BEGIN;')));
        return {status:0, stderr:''};
      } catch (error) {
        expect(error).toMatchObject({code:'55000', message});
        await client.query('ROLLBACK');
        return failure(error.code, error.message);
      }
    };
    const sql = await build(pair, {run});
    const results = await client.query(sql);
    expect(results.at(-1).command).toBe('ROLLBACK');
  });
  it('propagates even the same error from an unpinned migration', async () => {
    const sql = await build([first, other, last], {read:replace(other, "DO $$ BEGIN RAISE EXCEPTION '"+message+"' USING ERRCODE='55000'; END $$;")});
    try { await expect(client.query(sql)).rejects.toMatchObject({code:'55000', message}); }
    finally { await client.query('ROLLBACK'); }
  });
  it.each([
    'DROP TRIGGER a03_invoice_restore_debt_guard ON public.invoices',
    'ALTER TABLE public.invoices DISABLE TRIGGER invoice_cancel_carried_debt_guard',
    'GRANT EXECUTE ON FUNCTION app_private.guard_invoice_restore_debt_v1() TO authenticated',
  ])('fails the final fingerprint after %s', async mutation => {
    const sql = await build(pair);
    await client.query('BEGIN');
    try {
      await client.query(mutation);
      await expect(client.query(sql)).rejects.toThrow(/TEST schema differs from the candidate migrations/);
    } finally { await client.query('ROLLBACK'); }
  });
});
