import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { CHU, CTY } from './mot-duong-thu-chi-nen.mjs';
import { ready, receiveSetup } from './bank-reconcile-receive-fixture.mjs';

const migration = readFileSync('supabase/migrations/20261227153010_tin_hieu_tuc_thi_ihome.sql', 'utf8');
const notice = migration.match(/-- BEGIN bank_incoming_notice[\s\S]*?-- END bank_incoming_notice/)?.[0];
let n;
beforeAll(async () => {
  expect(notice).toBeTruthy();
  n = await receiveSetup(['public.finalize_ai_usage', 'app_private.can_read_storage_object_v1',
    'app_private.notification_members_v1', 'app_private.notifications_guard_v1', 'public.notifications_inbox_v1']);
  await n.sql(readFileSync('supabase/migrations/20261226132502_doi_soat_chuyen_khoan_ai.sql', 'utf8'));
  // Giả lập lựa chọn của từng người. Hàm lưu cài đặt có kiểm thử riêng.
  await n.sql(`CREATE TABLE app_private.mock_mute (org uuid, actor uuid, kind text);
    CREATE FUNCTION app_private.rt_bell_enabled_v1(o uuid,u uuid,k text)
    RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT k='bank' AND NOT EXISTS (SELECT FROM app_private.mock_mute WHERE org=o AND actor=u AND kind=k)
    $$`);
  await n.sql(notice);
  await n.sql(notice);
}, 180000);
afterAll(async () => { await n?.dong(); }, 60000);

const bells = async () => (await n.sql(`SELECT id,user_id,organization_id,subject,content,metadata,push_state,created_at
    FROM public.notifications WHERE metadata->>'event'='BANK_INCOMING' AND status='PENDING'`)).rows;

it('Tiền vào mới báo riêng chủ, gộp nhịp dồn, bỏ lịch sử và tin trùng, không thay đổi AI hay tiền', async () => {
  const src = await ready(n, '2231');
  expect(await bells()).toEqual([]); // khảo sát, gắn sổ và chạy bù
  const live = async (amount, at) => {
    const id = await src.send(amount, '', at);
    await n.drain();
    const event = await n.lookup(id);
    expect(event.state).toBe('done');
    return event;
  };
  const one = await live(201013);
  const [bell] = await bells();
  expect(await bells()).toEqual([{
    id: expect.any(String), user_id: CHU, organization_id: CTY, subject: 'Có tiền vào chưa liên kết',
    content: expect.stringContaining('Phiếu thu'), push_state: null, created_at: expect.any(Date),
    metadata: { event: 'BANK_INCOMING', url: '/income-expense?doi-soat=phieu-thu' },
  }]);
  expect((await live(201013)).group_id).toBe(one.group_id);
  expect(await bells()).toEqual([bell]);
  await live(201014);
  expect(await bells()).toEqual([bell]); // khoản khác trong 15 giây không tạo thêm UPDATE
  await n.sql("UPDATE public.notifications SET created_at=now()-interval '2 days' WHERE id=$1", [bell.id]);
  await live(201017);
  const [updated] = await bells();
  expect(updated.id).toBe(bell.id);
  expect(updated.created_at.getTime()).toBeGreaterThan(bell.created_at.getTime());
  expect(await bells()).toHaveLength(1);
  await n.sql("UPDATE public.notifications SET status='READ' WHERE id=$1", [updated.id]);
  await live(201015, new Date(Date.now() - 3 * 86400000).toISOString());
  expect(await bells()).toEqual([]);
  await n.sql("INSERT INTO app_private.mock_mute VALUES ($1,$2,'bank')", [CTY, CHU]);
  await live(201018);
  expect(await bells()).toEqual([]);
  await n.sql('DELETE FROM app_private.mock_mute');
  await live(201016);
  expect(await bells()).toHaveLength(1);
  expect((await bells())[0].id).not.toBe(bell.id);
  expect((await n.sql('SELECT FROM app_private.bank_ai_jobs UNION ALL SELECT FROM app_private.bank_links')).rows).toEqual([]);
  expect(await n.call('settings', null)).toMatchObject({ aiEnabled: false });
}, 45000);

it('Bỏ qua chủ mất quyền xem đối soát và không cho client gọi hàm phát chuông', async () => {
  await n.sql("UPDATE public.notifications SET status='READ' WHERE metadata->>'event'='BANK_INCOMING'");
  const src = await ready(n, '2232');
  await n.grant(CHU, 'bank_reconcile.view', 'DENY');
  try {
    const event = await src.send(305610);
    await n.drain();
    const tx = await n.lookup(event);
    expect(tx.state).toBe('done');
    expect(await bells()).toEqual([]);
    expect((await n.sql(`SELECT who FROM unnest(ARRAY['anon','authenticated','service_role']) who
      WHERE has_function_privilege(who,'app_private.bank_rec_incoming_notice_v1()','EXECUTE')`)).rows).toEqual([]);
    // Cùng tin, cùng chủ đang bị DENY. Bỏ đúng điều kiện quyền phải làm lộ chuông.
    const c = await n.pool.connect();
    const get = async () => (await c.query(
      "SELECT pg_get_functiondef('app_private.bank_rec_incoming_notice_v1'::regproc) src",
    )).rows[0].src;
    const probe = async () => {
      await c.query('SAVEPOINT probe');
      await c.query("UPDATE app_private.bank_transaction_events SET state='running',tx_id=NULL WHERE event_id=$1", [event]);
      await c.query("UPDATE app_private.bank_transaction_events SET state='done',tx_id=$2 WHERE event_id=$1", [event, tx.tx_id]);
      const result = await c.query(`SELECT user_id FROM public.notifications
        WHERE metadata->>'event'='BANK_INCOMING' AND status='PENDING'`);
      await c.query('ROLLBACK TO probe');
      return result.rows;
    };
    try {
      const before = await get();
      const guard = 'IF app_private.bank_rec_ai_access_v1(scope) IS NOT TRUE THEN CONTINUE; END IF;';
      expect(before.split(guard)).toHaveLength(2);
      await c.query('BEGIN');
      try {
        expect(await probe()).toEqual([]);
        await c.query(before.replace(guard, ''));
        expect(await probe()).toEqual([{ user_id: CHU }]);
      } finally {
        await c.query('ROLLBACK');
        expect(await get()).toBe(before);
      }
    } finally {
      c.release();
    }
  } finally {
    await n.grant(CHU, 'bank_reconcile.view');
  }
}, 45000);
