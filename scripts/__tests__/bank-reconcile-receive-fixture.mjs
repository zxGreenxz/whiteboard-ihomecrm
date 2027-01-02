// PostgreSQL dùng một lần. Chỉ giữ POST của pg_net trong bảng cục bộ.
import { randomBytes, randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { expect } from 'vitest';
import { createHandler as ingest } from '../../supabase/functions/bank-event-ingest/index.ts';
import { createHandler as worker } from '../../supabase/functions/bank-reconcile-worker/index.ts';
import { sha256 } from '../../supabase/functions/_shared/bank-events.ts';
import { buildTransaction } from '../apply-reviewed-migration.mjs';
import { CHU, CTY, GIU_A, SO_B } from './mot-duong-thu-chi-nen.mjs';
import { dates, setup } from './bank-reconcile-fixture.mjs';

const migrations = readdirSync('supabase/migrations');
export const sql2 = ['nhan_tin', 'ghep_tay_nguon'].map(name => readFileSync(
  'supabase/migrations/' + migrations.find(f => f.endsWith('_doi_soat_chuyen_khoan_' + name + '.sql')),
  'utf8',
)).join('\n');
export const admin = GIU_A;
export const ref = 'abcdefghijklmnopqrst';
export const workerRequest = (tickets) =>
  new Request('https://worker.test', {
    method: 'POST',
    body: JSON.stringify({ tickets }),
    headers: { 'content-type': 'application/json' },
  });
export const bind = (r, extra = {}) => ({
  action: 'bind',
  sourceId: r.sourceId,
  observationId: r.observationId,
  orgId: CTY,
  accountId: SO_B,
  from: dates.from,
  rev: 0,
  reason: 'verified',
  channel: r.channel,
  senderRule: r.senderRule,
  singleAccount: false,
  ...extra,
});
export async function receiveSetup(extraRoots = []) {
  const n = await setup(['public.bank_event_ingest_v1', 'public.bank_event_admin_v1', ...extraRoots]);
  try {
    const { sql, mot } = n;
    await sql(sql2);
    await sql(buildTransaction(sql2, { rollback: true, lanChay: 2 }));
    await sql('INSERT INTO public.super_admins(user_id) VALUES($1)', [admin]);
    await sql('DELETE FROM app_private.bank_source_mappings; DELETE FROM app_private.bank_receivers;');
    await sql(`CREATE SCHEMA IF NOT EXISTS net;
      CREATE SCHEMA test_env;
      CREATE TABLE test_env.danh_dau(ref text);
      INSERT INTO test_env.danh_dau VALUES('abcdefghijklmnopqrst');
      CREATE TABLE public.captured(url text,body jsonb);
      CREATE OR REPLACE FUNCTION net.http_post(url text,headers jsonb,body jsonb,timeout_milliseconds int) RETURNS bigint
      LANGUAGE plpgsql AS $$ BEGIN INSERT INTO public.captured VALUES($1,$3);RETURN 1;END $$;`);
    // Gọi hàm thật với vai và tên tham số như PostgREST.
    async function rpc(name, args, connection) {
      if (!/^bank_(event_ingest|rec_(claim|wake|prepare|finish))_v1$/.test(name)) throw new Error('RPC');
      const c = connection ?? await n.pool.connect();
      try {
        if (!connection) await c.query('BEGIN');
        await c.query('SET LOCAL ROLE service_role');
        const params = Object.keys(args).map((k, i) => '"' + k + '"=>$' + (i + 1));
        const data =
          (await c.query('SELECT public.' + name + '(' + params.join(',') + ') AS r', Object.values(args))).rows[0]
            .r;
        if (!connection) await c.query('COMMIT');
        return { data, error: null };
      } catch (err) {
        if (!connection) await c.query('ROLLBACK');
        throw err;
      } finally {
        if (!connection) c.release();
      }
    }
    const env = (k) => ({ BANK_EVENT_KEY_ID: 'v1', BANK_EVENT_ENCRYPTION_KEYS: keys })[k];
    const keys = JSON.stringify({ v1: randomBytes(32).toString('base64') });
    const errors = [], concurrency = { current: 0, peak: 0 };
    const deps = {
      env,
      rpc: async (...args) => {
        concurrency.current++;
        concurrency.peak = Math.max(concurrency.peak, concurrency.current);
        try {
          return await rpc(...args);
        } catch (e) {
          errors.push(e);
          throw e;
        } finally {
          concurrency.current--;
        }
      },
    };
    const run = async (tickets) => {
      const response = await worker(deps)(workerRequest(tickets));
      if (errors.length) throw errors.shift();
      expect(response.status).toBe(200);
      return (await response.json()).count;
    };
    async function source(kind = 'android', org = null) {
      const sourceId = randomUUID(), deviceId = randomUUID(), token = randomBytes(32).toString('hex');
      await sql(
        `INSERT INTO app_private.bank_event_sources(id,name,organization_id,created_by,kind)
        VALUES($1,'Nguồn giả',$2,$3,$4)`,
        [sourceId, org, CHU, kind],
      );
      await sql(
        "INSERT INTO app_private.bank_event_credentials(source_id,digest,fingerprint) VALUES($1,$2,'fake')",
        [sourceId, await sha256(token)],
      );
      async function send(body, channel = 'sms', at = new Date().toISOString(), sender = 'VCB') {
        const event = channel === 'app'
          ? { event: 'notification.received', packageName: 'com.vcb.demo', appName: 'Demo', title: '' }
          : channel === 'email'
          ? { event: 'email.received', from: 'demo@vcb.com.vn', subject: '' }
          : { event: channel === 'test' ? 'gateway.test' : 'sms.received', sender, subscriptionId: null };
        const payload = {
          schemaVersion: 1,
          deviceId,
          body,
          id: await sha256(randomUUID()),
          receivedAt: at,
          ...event,
        };
        const req = new Request('https://ingest.test', {
          method: 'POST',
          headers: {
            authorization: 'Bearer ' + token,
            'content-type': 'application/json',
            'x-idempotency-key': payload.id,
          },
          body: JSON.stringify(payload),
        });
        const response = await ingest(deps)(req);
        if (errors.length) throw errors.shift();
        expect(response.status).toBe(201);
        return (await response.json()).data.eventId;
      }
      return { sourceId, deviceId, send };
    }
    async function dispatch(project = ref) {
      const c = await n.pool.connect();
      try {
        await c.query('BEGIN');
        const { rows: [{ total }] } = await c.query('SELECT app_private.bank_rec_dispatch_v1() total');
        const { rows } = await c.query('DELETE FROM public.captured RETURNING *');
        await c.query('COMMIT');
        for (const row of rows) {
          expect(row.url).toBe('https://' + project + '.supabase.co/functions/v1/bank-reconcile-worker');
        }
        expect(rows.flatMap((x) => x.body.tickets)).toHaveLength(total);
        return rows.map((x) => x.body.tickets);
      } catch (e) {
        await c.query('ROLLBACK');
        throw e;
      } finally {
        c.release();
      }
    }
    const drain = async () => {
      let count = 0;
      for (const tickets of await dispatch()) count += await run(tickets);
      return count;
    };
    async function call(cmd) {
      const res = await n.bam(admin, cmd);
      expect(res.ma, res.loi).toBeUndefined();
      return res.ok.data;
    }
    const map = (x, q = randomUUID()) => call(['SELECT public.bank_rec_map_v1($1,$2) r', [q, x]]);
    const sources = (f = {}, c = null, size = 100) =>
      call(['SELECT public.bank_rec_sources_v1($1,$2,$3) r', [{ ...dates, catalogOrgId: CTY, ...f }, c, size]]);
    const inspect = async (sourceId) => {
      const batch = await map({ action: 'inspect', sourceId, ...dates });
      await drain();
      return batch;
    };
    const wake = async (event_id, source_id) => (await rpc('bank_rec_wake_v1', { event_id, source_id })).data;
    const lookup = (event) =>
      mot(
        'SELECT e.*,t.group_id,t.dup_state,t.account_id,t.rev FROM app_private.bank_transaction_events e LEFT JOIN app_private.bank_transactions t ON t.id=e.tx_id WHERE event_id=$1',
        [event],
      );
    return { ...n, rpc, env, concurrency, run, source, dispatch, drain, map, sources, inspect, wake, lookup };
  } catch (err) {
    await n.dong();
    throw err;
  }
}

// Gắn sổ từ quan sát do chính worker tạo ra.
export async function ready(n, tail = '2201', at = new Date().toISOString(), channel = 'sms') {
  const s = await n.source(channel === 'email' ? 'gmail' : 'android');
  const send = (amount, extra = '', when = at) =>
    s.send('TK 000000' + tail + ' +' + amount + ' VND. ' + extra, channel, when);
  const e = await send(122210);
  await n.sql(
    `UPDATE app_private.bank_event_sources SET heartbeat=$2::jsonb||jsonb_build_object('receivedAt',now())
    WHERE id=$1`,
    [s.sourceId, channel === 'email' ? { channel: 'gmail' } : { smsPermission: true, smsEnabled: true }],
  );
  await n.inspect(s.sourceId);
  const row = (await n.sources({ sourceId: s.sourceId })).rows[0];
  const mapping = await n.map(bind(row));
  await n.drain();
  return { ...s, send, row, mapping, e };
}
