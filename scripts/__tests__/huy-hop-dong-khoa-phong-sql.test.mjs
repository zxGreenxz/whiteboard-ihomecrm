import { readFileSync } from 'node:fs';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { mauVaCua, thanHamSong } from '../lib/than-ham-song.mjs';
import { base, call, openMistake, other, paid, room, roomLockFile } from './mistaken-contract-fixture.mjs';

const patch = readFileSync('supabase/migrations/' + roomLockFile, 'utf8').replaceAll('\r', '');
const [step] = mauVaCua(patch);
const before = thanHamSong('public.cancel_mistaken_contract_v1', { truoc: roomLockFile });
const busy = { code: '55000', message: 'Phòng đang có người thao tác. Đợi vài giây rồi thử lại.' };
let db, pool, row, close;

beforeAll(async () => {
  ({ db, pool, row, close } = await openMistake());
  // Phiên giữ phòng phải thấy dữ liệu đã COMMIT. Mỗi ca sau đó chỉ thay đổi trong giao dịch tự lùi.
  await db.query(base + paid);
}, 90000);
beforeEach(async () => { await db.query("BEGIN; SET LOCAL statement_timeout='3s'"); });
afterEach(async () => { await db.query('ROLLBACK'); });
afterAll(async () => { await close?.(); });

async function holdingRoom(mode, check) {
  const peer = await pool.connect();
  try {
    await peer.query('BEGIN');
    await peer.query(`SELECT id FROM public.rooms WHERE id=$1 FOR ${mode}`, [room]);
    await check();
  } finally {
    await peer.query('ROLLBACK');
    peer.release();
  }
}
const state = () => row(`SELECT
  (SELECT status FROM rooms) AS room, (SELECT deleted_at IS NOT NULL FROM contracts) AS gone,
  (SELECT deposit_paid::int FROM contracts) AS deposit, (SELECT balance::int FROM accounts) AS balance,
  (SELECT status FROM invoices) AS bill, (SELECT paid_amount::int FROM invoices) AS paid,
  (SELECT approval_status FROM income_expenses) AS voucher, (SELECT status FROM invoice_payment_collections) AS receipt,
  (SELECT count(*)::int FROM app_private.mistaken_contract_cancellations) AS logs,
  (SELECT count(*)::int FROM app_private.mistaken_contract_gate) AS gates`);
const finish = async () => (await row(call())).result;

it('Phòng đang khoá không chờ, không đảo cọc, nhả khoá huỷ lại cùng mã chỉ một lần', async () => {
  const initial = await state();
  expect(initial).toMatchObject({ balance: 2800000, deposit: 2800000, bill: 'PAID', logs: 0 });
  await holdingRoom('NO KEY UPDATE', async () => {
    for (const preview of [true, false]) {
      await db.query('SAVEPOINT api; SET LOCAL ROLE authenticated');
      await expect(row(call(preview))).rejects.toMatchObject(busy);
      await db.query('ROLLBACK TO api; RELEASE api');
      expect(await state()).toEqual(initial);
    }
  });
  await db.query('SET LOCAL ROLE authenticated');
  const result = await finish();
  expect(result.cancelled).toBe(true);
  expect(await finish()).toEqual(result);
  await db.query('RESET ROLE');
  expect(await state()).toEqual({ room: 'AVAILABLE', gone: true, deposit: 0, balance: 0, bill: 'CANCELLED',
    paid: 0, voucher: 'CANCELLED', receipt: 'REVERSED', logs: 1, gates: 0 });
});

it('Khoá đọc của khoá ngoại vẫn cho huỷ', async () => {
  await holdingRoom('KEY SHARE', async () => {
    expect((await finish()).cancelled).toBe(true);
  });
});

it('Phòng không còn sử dụng khác với phòng đang có người thao tác', async () => {
  await db.query('UPDATE rooms SET deleted_at=now()');
  await expect(finish()).rejects.toMatchObject({ code: '55000', message: 'Phòng không còn sử dụng' });
});

it('Nhân viên khác không thể huỷ dù dùng cùng mã của người lập', async () => {
  expect((await finish()).cancelled).toBe(true);
  await db.query(`SET LOCAL request.jwt.claim.sub='${other}'; SET LOCAL ROLE authenticated`);
  await expect(finish()).rejects.toMatchObject({ code: '42501' });
});

const fingerprint = () => row(`SELECT md5(replace(prosrc,chr(13),'')) AS h, proacl::text AS acl,
  has_function_privilege('authenticated',oid,'EXECUTE') AS staff, has_function_privilege('anon',oid,'EXECUTE') AS anon,
  has_function_privilege('service_role',oid,'EXECUTE') AS service
  FROM pg_proc WHERE oid='public.cancel_mistaken_contract_v1(uuid,timestamptz,text,text,boolean)'::regprocedure`);

it('Vá đúng hai đầu, giữ quyền và áp lại không đổi', async () => {
  await db.query(before.sql);
  const old = await fingerprint();
  expect(old).toMatchObject({ h: 'ff8e50e299cc4b18b5a69ef39eaddbeb', staff: true, anon: false, service: false });
  expect(step.md5Cu).toBe(old.h);
  for (let i = 0; i < 2; i++) {
    await db.query(patch);
    expect(await fingerprint()).toEqual({ ...old, h: step.md5Moi });
  }
});

it('Không đè lên thân huỷ đã khác', async () => {
  await db.query(before.sql.replace(before.than, () => before.than + '\n'));
  await expect(db.query(patch)).rejects.toMatchObject({ code: '55000' });
});
