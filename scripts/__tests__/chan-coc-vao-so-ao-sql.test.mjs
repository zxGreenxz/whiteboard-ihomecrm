import { readFileSync, readdirSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { thanHamSong } from '../lib/than-ham-song.mjs';
import { moHoSo } from './mot-duong-thu-chi-ho-so.mjs';
import { CHU, CTY, GIU_AB, SO_A, homNay, id } from './mot-duong-thu-chi-nen.mjs';

const file = readdirSync('supabase/migrations').find(f => f.endsWith('_chan_coc_vao_so_ao.sql'));
const sql = readFileSync('supabase/migrations/' + file, 'utf8').replaceAll('\r', '');
const fn = 'app_private.write_deposit_income_v1';
let db;
beforeAll(async () => {
  db = await moHoSo({ goc: ['public.create_deposit_income_v1'] });
  await db.pool.query(thanHamSong(fn, { truoc: file }).sql);
  await db.pool.query(sql);
  await db.pool.query(sql);
}, 90_000);
afterAll(async () => { await db?.dong(); }, 30_000);

it('chặn sổ ảo trước khi tạo phiếu, không giữ khoá và vẫn đọc lại được phiếu đã ghi', async () => {
  const { hd, phong } = await db.hopDong();
  const save = (actor, book) => db.bam(actor, [
    "SELECT public.create_deposit_income_v1($1,$2,$3::jsonb,'[]','{}') r",
    [CTY, 'deposit-retry', JSON.stringify({ type: 'INCOME', name: 'Cọc thử', contract_id: hd,
      room_id: phong, account_id: book, payer_name: 'Khách thử', amount: 230000, voucher_date: homNay() })],
  ]);
  expect(await save(CHU, id(133))).toMatchObject({ ma: '22023', loi: 'Sổ này là sổ nội bộ, không nhận tiền cọc. Chọn sổ có tiền thật.' });
  expect(await db.chay("SELECT count(*)::int n FROM app_private.deposit_income_requests WHERE request_key='deposit-retry'")).toEqual({ n: 0 });
  const saved = await save(GIU_AB, SO_A);
  expect(saved.ma, saved.loi).toBeFalsy();
  expect(saved.ok.id).toBeTruthy();
  await db.pool.query('UPDATE public.accounts SET is_virtual=true WHERE id=$1', [SO_A]);
  expect(await save(GIU_AB, SO_A)).toEqual(saved);
  expect(await db.chay('SELECT count(*)::int n FROM public.income_expenses WHERE room_id=$1', [phong])).toEqual({ n: 1 });
}, 30_000);
