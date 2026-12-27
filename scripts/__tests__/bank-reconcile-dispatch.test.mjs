import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { buildTransaction } from '../apply-reviewed-migration.mjs';
import { ready, receiveSetup, ref, sql2 } from './bank-reconcile-receive-fixture.mjs';

const file = readdirSync('supabase/migrations').find(f => f.endsWith('_doi_soat_chuyen_khoan_tang_nhip_khao_sat.sql'));
const migration = readFileSync('supabase/migrations/' + file, 'utf8');
let n, source, event, command, db;

// Cụm PostgreSQL tạm. cron chỉ lưu câu lệnh, net.http_post chỉ ghi vào public.captured.
beforeAll(async () => {
  n = await receiveSetup();
  expect((await n.mot("SELECT to_regnamespace('cron') AS ns")).ns).toBeNull();
  await n.sql(migration);
  await n.sql(`CREATE SCHEMA cron;
    CREATE TABLE cron.job(jobname text PRIMARY KEY, schedule text, command text);
    CREATE FUNCTION cron.schedule(text,text,text) RETURNS bigint LANGUAGE sql AS $$
      INSERT INTO cron.job VALUES ($1,$2,$3) ON CONFLICT(jobname)
      DO UPDATE SET schedule=$2, command=$3 RETURNING 1::bigint
    $$;`);
  await n.sql(sql2);
  const job = () => n.mot("SELECT * FROM cron.job WHERE jobname='bank-rec-dispatch'");
  expect((await job()).schedule).toBe('*/5 * * * *');
  const routines = async () => (await n.sql(`SELECT p.oid, p.prosrc, p.proacl::text, p.proowner
    FROM pg_proc p WHERE p.proname LIKE 'bank_rec_%' ORDER BY p.oid`)).rows;
  const before = await routines();
  await n.sql(buildTransaction(migration, { rollback: true, lanChay: 2 }));
  expect((await job()).schedule).toBe('*/5 * * * *');
  await n.sql(migration);
  const saved = await job();
  await n.sql(migration);
  expect((await n.sql('SELECT * FROM cron.job')).rows).toEqual([saved]);
  expect(saved.schedule).toBe('* * * * *');
  expect(await routines()).toEqual(before);
  expect((await n.mot(`SELECT bool_or(has_function_privilege(r, 'app_private.bank_rec_dispatch_v1()', 'EXECUTE')) AS granted
    FROM unnest(ARRAY['anon','authenticated','service_role']) r`)).granted).toBe(false);
  command = saved.command;
  source = await ready(n, '2401');
  event = await source.send(158000);
}, 120000);
afterAll(async () => { await n?.dong(); }, 60000);
beforeEach(async () => {
  db = await n.pool.connect();
  await db.query('BEGIN');
});
afterEach(async () => {
  try { await db.query('ROLLBACK'); } finally { db.release(); }
});

const row = async (sql, values) => (await db.query(sql, values)).rows[0];
const enqueue = (inspect, automatic = false) => row(
  "SELECT app_private.bank_rec_queue_v1($1,'(,)'::tstzrange,$2,$3,$4) AS queued",
  [source.sourceId, randomUUID(), inspect, automatic],
);
// Chỉ cố định phút của lịch. Mốc đến hạn, vé và lease vẫn dùng đồng hồ PostgreSQL.
// Khi đo dừng sớm, 101 đánh dấu đã vào bộ điều phối, kể cả khi nó sẽ không gửi gì.
const atMinute = () => command.replace('extract(minute FROM now())', 'extract(minute FROM make_time(12,$1::int,0))');
async function tick(minute, probe = false) {
  let sql = atMinute();
  if (probe) sql = sql.replaceAll('app_private.bank_rec_dispatch_v1()', '101');
  return Object.values(await row(sql, [minute]))[0];
}

it('không đọc kho tin và danh sách nguồn khi nhàn', async () => {
  const plan = await row('EXPLAIN (ANALYZE, FORMAT JSON, TIMING OFF) ' + atMinute(), [1]);
  const visited = [];
  function inspect(node) {
    if (node['Relation Name'] && node['Actual Loops']) visited.push(node['Relation Name']);
    node.Plans?.forEach(inspect);
  }
  inspect(plan['QUERY PLAN'][0].Plan);
  expect(visited).toContain('bank_transaction_events');
  expect(visited).not.toContain('bank_inbound_events');
  expect(visited).not.toContain('bank_event_sources');
});

it('giữ các mốc 5 phút, bỏ qua phút xen khi nhàn hoặc chỉ có tin tự động', async () => {
  for (let minute = 0; minute < 60; minute++) {
    expect(await tick(minute, true), 'minute-' + minute).toBe(minute % 5 ? 0 : 101);
  }
  await db.query(`INSERT INTO app_private.bank_transaction_events(event_id,source_id,channel,parser_rev)
    VALUES ($1,$2,'sms',1)`, [event, source.sourceId]);
  expect(await tick(4, true), 'batch-only').toBe(0);
  expect(await tick(4)).toBe(0);
  expect(await tick(5)).toBe(1);
});

it('khảo sát trước khi bật dò, tạm dừng, chờ thử lại và thiết bị thay đổi', async () => {
  await db.query('UPDATE app_private.bank_settings SET enabled=false, confirm_enabled=false');
  expect(await enqueue(true)).toEqual({ queued: 1 });
  for (const [change, reason] of [
    ['paused=true', 'paused'],
    ["next_at=now()+interval '1 minute'", 'backoff'],
    ['attempts=3', 'attempt-limit'],
  ]) {
    await db.query('SAVEPOINT check_row');
    await db.query('UPDATE app_private.bank_transaction_events SET ' + change + ' WHERE event_id=$1', [event]);
    expect(await tick(1, true), reason).toBe(0);
    await db.query('ROLLBACK TO check_row');
  }
  await db.query('SAVEPOINT device');
  await db.query('UPDATE app_private.bank_event_sources SET device_id=gen_random_uuid() WHERE id=$1', [source.sourceId]);
  expect(await tick(1, true), 'device').toBe(0);
  await db.query('ROLLBACK TO device');
  expect(await tick(1)).toBe(1);
  expect((await row('SELECT url FROM public.captured')).url).toBe('https://' + ref + '.supabase.co/functions/v1/bank-reconcile-worker');
});

it.each([true, false])('lô sau khi gắn hoặc đọc lại phải có nguồn đang bật (automatic=%s)', async automatic => {
  await enqueue(false, automatic);
  await db.query('SAVEPOINT disabled');
  await db.query('UPDATE app_private.bank_settings SET enabled=false, confirm_enabled=false');
  expect(await tick(3, true), 'source-disabled').toBe(0);
  await db.query('ROLLBACK TO disabled');
  expect(await tick(3)).toBeGreaterThan(0);
});

it('không cấp chồng vé hay lease, không gọi đích khi dấu TEST trống', async () => {
  await enqueue(true);
  await db.query(`UPDATE app_private.bank_transaction_events SET
    ticket=gen_random_uuid(), ticket_until=now()+interval '90 seconds' WHERE event_id=$1`, [event]);
  expect(await tick(2, true), 'active-ticket').toBe(0);
  expect(await tick(5, true)).toBe(101);
  const { job } = await row(`SELECT public.bank_rec_claim_v1(ticket) AS job
    FROM app_private.bank_transaction_events WHERE event_id=$1`, [event]);
  expect(job.id).toBe(event);
  await db.query(`UPDATE app_private.bank_transaction_events SET state='queued',next_at=now() WHERE event_id=$1`, [source.e]);
  expect(await tick(2, true), 'active-lease').toBe(0);
  await db.query("UPDATE app_private.bank_transaction_events SET lease_until=now()-interval '2 minutes' WHERE event_id=$1", [event]);
  await db.query('SAVEPOINT marker');
  await db.query('DELETE FROM test_env.danh_dau');
  expect(await tick(3)).toBe(0);
  expect(await row('SELECT * FROM public.captured')).toBeUndefined();
  await db.query('ROLLBACK TO marker');
  expect(await tick(3)).toBe(2);
});

it('mỗi lần chỉ gửi một lô 100 vé, không lấy tiếp khi lô trước còn vé', async () => {
  await db.query(`INSERT INTO app_private.bank_inbound_events
      (id,source_id,external_id,device_id,event_type,occurred_at,payload_hash,ciphertext,nonce,key_id)
    SELECT gen_random_uuid(),source_id,repeat(md5(i::text),2),device_id,event_type,occurred_at,payload_hash,ciphertext,nonce,key_id
    FROM app_private.bank_inbound_events CROSS JOIN generate_series(1,100) i WHERE id=$1`, [event]);
  expect(await enqueue(true)).toEqual({ queued: 101 });
  expect(await tick(1)).toBe(100);
  expect(await tick(2)).toBe(0);
  expect(await tick(5)).toBe(0);
  const { rows } = await db.query('SELECT body FROM public.captured');
  expect(rows).toHaveLength(1);
  expect(new Set(rows[0].body.tickets).size).toBe(100);
  await db.query("UPDATE app_private.bank_transaction_events SET ticket_until=now()-interval '1 second' WHERE ticket IS NOT NULL");
  expect(await tick(6)).toBe(100);
});
