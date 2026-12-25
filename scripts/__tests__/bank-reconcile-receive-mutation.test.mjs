import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { CTY, CTY_KHAC, SO_B } from './mot-duong-thu-chi-nen.mjs';
import { ready, receiveSetup } from './bank-reconcile-receive-fixture.mjs';
import { SQL_STABLE_FN_LOCKS } from '../lib/stable-fn-locks-sql.mjs';
import { normalize } from '../../supabase/functions/bank-reconcile-worker/normalize.ts';

let n, s, event, obs;
beforeAll(async () => {
  n = await receiveSetup();
  s = await ready(n, '6601');
  event = await s.send(122210);
  obs = (await normalize({ event: 'sms.received', sender: 'VCB', body: 'TK 0000006601 +122210 VND' })).observation;
}, 120000);
afterAll(async () => {
  await n?.dong();
}, 60000);

// Đổi một điều kiện trong hàm thật, chạy lại cùng đầu vào, phục hồi cả DDL lẫn dữ liệu.
async function mutate(fn, needle, replace, run, good, bad) {
  const c = await n.pool.connect();
  const q = async (sql, args) => (await c.query(sql, args)).rows?.[0];
  const get = async () => (await q('SELECT pg_get_functiondef($1::regproc) src', [fn])).src;
  const old = await get();
  async function probe() {
    await q('SAVEPOINT probe');
    try {
      return await run(q);
    } catch (e) {
      if (['22023', '23502'].includes(e.code)) return e.code;
      throw e;
    } finally {
      await q('ROLLBACK TO probe');
    }
  }
  try {
    await q('BEGIN');
    expect(old.split(needle)).toHaveLength(2);
    expect(await probe()).toEqual(good);
    await q(old.replace(needle, () => replace));
    expect(await probe()).toEqual(bad);
  } finally {
    await q('ROLLBACK');
    try {
      expect(await get()).toBe(old);
    } finally {
      c.release();
    }
  }
}
async function claim(q) {
  const { ticket } = await q("SELECT (public.bank_rec_wake_v1($1,$2)->>'ticket')::uuid ticket", [
    event,
    s.sourceId,
  ]);
  const { job } = await q('SELECT public.bank_rec_claim_v1($1) job', [ticket]);
  expect(job.id).toBe(event);
  return { job, ticket };
}
const route = async (q, x) => (await q('SELECT app_private.bank_rec_route_v1($1,$2) r', [event, x])).r;

it('Bỏ giới hạn công ty của nguồn làm rò đích', () =>
  mutate(
    'app_private.bank_rec_route_v1',
    'AND (s.organization_id IS NULL OR s.organization_id=z.organization_id)',
    '',
    async (q) => {
      await claim(q);
      await q('UPDATE app_private.bank_event_sources SET organization_id=$1 WHERE id=$2', [CTY_KHAC, s.sourceId]);
      return Boolean((await route(q, obs)).mappingId);
    },
    false,
    true,
  ));

it('Bỏ kiểm chiều thì bản quan sát tiền ra được cấp ánh xạ', () =>
  mutate(
    'app_private.bank_rec_route_v1',
    "AND x->>'direction'='in'",
    '',
    async (q) => {
      await claim(q);
      return Boolean((await route(q, { ...obs, direction: 'out' })).mappingId);
    },
    '22023',
    true,
  ));

it('Bỏ lọc tin thử dẫn tới xếp việc không có kênh hợp lệ', async () => {
  const test = await s.send(123409);
  await n.sql("UPDATE app_private.bank_inbound_events SET event_type='gateway.test' WHERE id=$1", [test]);
  await mutate(
    'public.bank_rec_wake_v1',
    "AND r.event_type<>'gateway.test'",
    '',
    async (q) => (await q('SELECT public.bank_rec_wake_v1($1,$2) r', [test, s.sourceId])).r.queued,
    false,
    '23502',
  );
});

it('Bỏ kiểm đuôi mơ hồ làm gắn nhầm quan sát chỉ có đuôi', () =>
  mutate(
    'app_private.bank_rec_ambiguous_v1',
    'count(DISTINCT y.account_tag)>1',
    'false',
    async (q) => {
      await q(
        `INSERT INTO app_private.bank_transaction_events(event_id,source_id,channel,bank_code,tail4,account_tag,parser_rev)
      VALUES($1,$2,'sms','Vietcombank','6601',sha256('fake'),1)`,
        [event, s.sourceId],
      );
      return Boolean((await route(q, { ...obs, accountTag: null })).mappingId);
    },
    false,
    true,
  ));

it('Không tiêu vé cho phép claim lần hai', () =>
  mutate(
    'public.bank_rec_claim_v1',
    "state='running',attempts=attempts+1,ticket=NULL,ticket_until=NULL",
    "state='queued',attempts=attempts+1",
    async (q) => {
      const { ticket } = await claim(q);
      return (await q('SELECT public.bank_rec_claim_v1($1) r', [ticket])).r !== null;
    },
    false,
    true,
  ));

it('Bỏ hạn lease cho phép lấy salt sau khi quyền đã hết', () =>
  mutate(
    'public.bank_rec_prepare_v1',
    'AND e.lease_until>clock_timestamp()',
    '',
    async (q) => {
      const { job } = await claim(q);
      await q(
        "UPDATE app_private.bank_transaction_events SET lease_until=now()-interval '1 second' WHERE event_id=$1",
        [event],
      );
      return Boolean(
        (await q('SELECT public.bank_rec_prepare_v1($1,$2,$3,$4) r', [event, job.lease, job.version, obs])).r
          ?.salt,
      );
    },
    false,
    true,
  ));

it('Không gán nhóm đã chọn tạo hai ứng viên từ một khoản', () =>
  mutate(
    'app_private.bank_rec_group_v1',
    't.group_id:=chosen;',
    'NULL;',
    async (q) => {
      const { job } = await claim(q), args = [event, job.lease, job.version];
      const { r } = await q('SELECT public.bank_rec_prepare_v1($1,$2,$3,$4) r', [...args, obs]);
      const { mappingId, mapRev, settingsRev } = r;
      const done = await q('SELECT public.bank_rec_finish_v1($1,$2,$3,$4) r', [...args, {
        state: 'done',
        observation: obs,
        mappingId,
        mapRev,
        settingsRev,
      }]);
      expect(done.r.state).toBe('done');
      return (await q(
        'SELECT count(DISTINCT group_id)::int n FROM app_private.bank_transactions WHERE account_id=$1 AND organization_id=$2',
        [SO_B, CTY],
      )).n;
    },
    1,
    2,
  ));

it('Lease hết sau prepare, vé quá hạn, dữ kiện hoặc công tắc đổi không ghi được', async () => {
  const { ticket } = await n.wake(event, s.sourceId);
  await n.sql(
    "UPDATE app_private.bank_transaction_events SET ticket_until=now()-interval '1 second' WHERE event_id=$1",
    [event],
  );
  expect((await n.rpc('bank_rec_claim_v1', { ticket })).data).toBeNull();
  const [[fresh]] = await n.dispatch();
  const job = (await n.rpc('bank_rec_claim_v1', { ticket: fresh })).data;
  const args = { id: event, lease: job.lease, version: job.version };
  const { mappingId, mapRev, settingsRev } = (await n.rpc('bank_rec_prepare_v1', { ...args, x: obs })).data;
  const x = { mappingId, mapRev, settingsRev, state: 'done', observation: obs };
  const reject = async (input) => expect((await n.rpc('bank_rec_finish_v1', input)).data.accepted).toBe(false);
  await reject({ ...args, x: { ...x, observation: { ...obs, amount: '112000' } } });
  await reject({ ...args, x, lease: randomUUID() });
  await reject({ ...args, x, version: '2' });
  await n.sql(
    'UPDATE app_private.bank_settings SET enabled=false,confirm_enabled=false WHERE organization_id=$1',
    [CTY],
  );
  await reject({ ...args, x });
  await n.sql('UPDATE app_private.bank_settings SET enabled=true WHERE organization_id=$1', [CTY]);
  await n.sql(
    "UPDATE app_private.bank_transaction_events SET lease_until=now()-interval '2 minutes' WHERE event_id=$1",
    [event],
  );
  await reject({ ...args, x });
  expect((await n.lookup(event)).tx_id).toBeNull();
  expect(await n.drain()).toBe(1);
  await reject({ ...args, x });
});

it('Hàm đọc không lấy khóa, ACL tách người dùng, lịch và service_role', async () => {
  expect((await n.sql(SQL_STABLE_FN_LOCKS)).rows.filter((r) => JSON.stringify(r).includes('bank_rec_'))).toEqual(
    [],
  );
  const result = await n.sql(`SELECT proname,has_function_privilege('anon',oid,'EXECUTE') anon,
    has_function_privilege('authenticated',oid,'EXECUTE') usr,has_function_privilege('service_role',oid,'EXECUTE') svc
    FROM pg_proc WHERE proname ~ '^bank_rec_(map|sources|claim|wake|prepare|finish|dispatch|route|group|queue|beat|monitor|coverage|windows|ambiguous|enabled_source|org|channel)_v1$'`);
  expect(result.rows).toHaveLength(18);
  for (const r of result.rows) {
    expect(r).toMatchObject({
      anon: false,
      usr: /_(map|sources)_/.test(r.proname),
      svc: /_(wake|claim|prepare|finish)_/.test(r.proname),
    });
  }
});
