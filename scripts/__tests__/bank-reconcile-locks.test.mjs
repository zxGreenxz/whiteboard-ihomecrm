import { randomUUID } from 'node:crypto';
import { request, rpc } from './bank-reconcile-fixture.mjs';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { CHU, CTY, SO_B, TOA, homNay } from './mot-duong-thu-chi-nen.mjs';
import { bind, ready, receiveSetup } from './bank-reconcile-receive-fixture.mjs';

let n;
beforeAll(async () => { n = await receiveSetup(); }, 180000);
afterAll(async () => { await n?.dong(); }, 60000);

async function waitingFor(pid) {
  for (let i = 0; i < 100; i++) {
    const row = await n.mot('SELECT EXISTS(SELECT FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))) AS blocked', [pid]);
    if (row.blocked) return;
    await delay(15);
  }
  throw new Error('Chưa thấy kết nối chờ khóa');
}

it.each(['finish', 'map'])('%s đợi công ty 3 giây vẫn nhận tin cùng nguồn ngay và xử lý một lần', async op => {
  const source = op === 'finish' ? await ready(n, '7831') : await n.source();
  const { sourceId } = source;
  let start;
  if (op === 'finish') {
    const { ticket } = await n.wake(await source.send(55112), sourceId);
    start = () => n.run([ticket]);
  } else {
    await source.send('TK 0000007832 +55113 VND.');
    await n.inspect(sourceId);
    const [row] = (await n.sources({ sourceId })).rows;
    start = () => n.map(bind(row));
  }
  const c = await n.pool.connect();
  let event, elapsed, pending;
  try {
    await c.query('BEGIN');
    await c.query('SELECT app_private.lock_org_for_decision_v1($1)', [CTY]);
    pending = start();
    await waitingFor(c.processID);
    const release = c.query('SELECT pg_sleep(3)').then(() => c.query('COMMIT'));
    const t = performance.now();
    event = await (op === 'finish' ? source.send(55114) : source.send('TK 0000007832 +55115 VND.'));
    elapsed = performance.now() - t;
    await release;
  } finally {
    await c.query('ROLLBACK');
    c.release();
    await pending;
  }
  await n.drain();
  const row = await n.lookup(event);
  expect(row).toMatchObject({ state: 'done', attempts: 1 });
  expect(await n.drain()).toBe(0);
  expect((await n.lookup(event)).tx_id).toBe(row.tx_id);
  console.info(op, 'ingest ms', elapsed);
  // Công ty bị giữ 3 giây. Xong trước mốc này nghĩa là nhận tin không hề chờ khóa công ty.
  expect(elapsed).toBeLessThan(2000);
}, 30000);

// Đếm trang dữ liệu phải đọc thay vì đồng hồ: máy bận hay CI chậm không làm đổi số này.
// Đo 26/12/2026: khoảng 2.370 trang mỗi lần (cả phần chuẩn bị trước khóa); bản quét cả bảng phiếu là khoảng 23.960 trang.
it('10.000 phiếu, xác nhận không quét rộng bảng phiếu trong lúc giữ khóa công ty', async () => {
  const s = await ready(n, '7833');
  const ids = [];
  for (let i = 0; i < 15; i++) {
    ids.push(await n.voucher(710001 + i));
    await s.send(710001 + i);
  }
  await n.drain();
  const c = await n.pool.connect();
  try {
    await c.query(`BEGIN;
      SET LOCAL session_replication_role=replica;
      INSERT INTO public.accounts(organization_id,user_id,code,name)
        SELECT '${CTY}','${CHU}','S'||k,'Sổ '||k FROM generate_series(1,10) k;
      WITH books AS (SELECT array_agg(id ORDER BY id) a FROM public.accounts WHERE organization_id='${CTY}')
      INSERT INTO public.income_expenses(id,user_id,organization_id,type,name,building_id,voucher_date,total_amount,
        account_id,approval_status,posting_status)
      SELECT gen_random_uuid(),'${CHU}','${CTY}',CASE WHEN k%4=0 THEN 'INCOME' ELSE 'EXPENSE' END,
        'Mẫu '||k,'${TOA}',date '${homNay()}'-k%200,100000+7*k,
        CASE WHEN k%11=0 THEN '${SO_B}'::uuid ELSE a[1+k%cardinality(a)] END,'APPROVED','POSTED'
      FROM generate_series(1,10000) k CROSS JOIN books;
      COMMIT;
      ANALYZE public.income_expenses`);
    const { def } = await n.mot("SELECT pg_get_functiondef('app_private.bank_rec_decide_v1(uuid,uuid,jsonb,text)'::regprocedure) def");
    const lock = 'PERFORM app_private.lock_org_for_decision_v1(o);';
    expect(def).toContain(lock);
    await c.query(def.replace(lock, lock + " PERFORM set_config('fixture.locked',clock_timestamp()::text,true);"));
    const samples = [], pages = [];
    for (const id of ids.slice(0, 12)) {
      const match = await n.detail(id);
      expect(match.state).toBe('suggested');
      const [query, params] = rpc('confirm', request(id, match.candidates[0]), randomUUID());
      await c.query('BEGIN');
      if (samples.length === 8 && process.env.BANK_EXPLAIN) {
        c.on('notice', msg => console.info(msg.message));
        await c.query(`LOAD 'auto_explain'; SET LOCAL auto_explain.log_level=notice;
          SET LOCAL auto_explain.log_min_duration=1; SET LOCAL auto_explain.log_nested_statements=on;
          SET LOCAL auto_explain.log_buffers=on; SET LOCAL auto_explain.log_analyze=on`);
      }
      await c.query("SELECT set_config('request.jwt.claims',$1,true)", [JSON.stringify({ sub: CHU, role: 'authenticated' })]);
      await c.query('SET LOCAL ROLE authenticated');
      const plan = (await c.query('EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ' + query, params)).rows[0]['QUERY PLAN'][0].Plan;
      pages.push(plan['Shared Hit Blocks'] + plan['Shared Read Blocks']);
      const { rows } = await c.query("SELECT extract(epoch FROM clock_timestamp()-current_setting('fixture.locked')::timestamptz)*1000 ms");
      await c.query('COMMIT');
      samples.push(Number(rows[0].ms));
      expect((await n.detail(id)).state).toBe('linked');
    }
    const warm = samples.slice(3).sort((a,b) => a-b);
    console.info('confirm ms', samples.join(', '), 'median', warm[4], 'pages', pages.join(', '));
    expect(Math.max(...pages.slice(3))).toBeLessThan(4000);
    // Kết nối vừa mở phải lập kế hoạch cho hàng chục câu lệnh. Phần đó phải xong trước khi giữ khóa,
    // nên so tỉ lệ với cả lệnh, không so giờ tuyệt đối.
    const share = [];
    for (const id of ids.slice(12)) {
      const match = await n.detail(id);
      const fresh = new pg.Client(n.pool.options);
      await fresh.connect();
      try {
        await fresh.query('BEGIN');
        await fresh.query("SELECT set_config('request.jwt.claims',$1,true)", [JSON.stringify({ sub: CHU, role: 'authenticated' })]);
        await fresh.query('SET LOCAL ROLE authenticated');
        const start = performance.now();
        const { rows } = await fresh.query(...rpc('confirm', request(id, match.candidates[0]), randomUUID()));
        const total = performance.now() - start;
        expect(rows[0].r.data.state).toBe('linked');
        const held = await fresh.query("SELECT extract(epoch FROM clock_timestamp()-current_setting('fixture.locked')::timestamptz)*1000 ms");
        await fresh.query('COMMIT');
        share.push(Number(held.rows[0].ms) / total);
        console.info('fresh ms', total, 'held', held.rows[0].ms);
      } finally {
        await fresh.end();
      }
    }
    expect(Math.min(...share)).toBeLessThan(0.5);
  } finally {
    await c.query('ROLLBACK');
    c.release();
  }
}, 90000);

it('sổ bận khi finish trả lại đúng việc, không tăng số lần lỗi', async () => {
  const s = await ready(n, '7834');
  const event = await s.send(85421);
  const { ticket } = await n.wake(event, s.sourceId);
  const holder = await n.pool.connect();
  try {
    await holder.query('BEGIN');
    await holder.query('SELECT id FROM public.accounts WHERE id=$1 FOR UPDATE', [SO_B]);
    await n.run([ticket]);
    expect(await n.lookup(event)).toMatchObject({ state: 'queued', attempts: 0, lease: null, tx_id: null });
  } finally {
    await holder.query('ROLLBACK');
    holder.release();
  }
  expect(await n.drain()).toBe(1);
  expect(await n.lookup(event)).toMatchObject({ state: 'done', attempts: 1 });
  expect(await n.drain()).toBe(0);
}, 20000);
