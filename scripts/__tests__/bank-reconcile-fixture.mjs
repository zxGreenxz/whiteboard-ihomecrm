// Cụm PostgreSQL dùng một lần, claim cục bộ. RLS phiếu và hàm tiền lấy từ repo.
// SQL 2 phụ trách phân loại tin, gộp tự động, độ phủ, N/K và AI. Chỉ gieo kết quả chuẩn hóa ở đây.
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { expect } from 'vitest';
import { buildTransaction } from '../apply-reviewed-migration.mjs';
import { moHoSo } from './mot-duong-thu-chi-ho-so.mjs';
import { CHU, CTY, CTY_KHAC, GIU_AB, SO_A, SO_B, SO_KHAC, TOA, homNay, id, maBam } from './mot-duong-thu-chi-nen.mjs';

const roots = ['public.attach_payment_receipt_v1', 'app_private.receiving_cashbook_allowed_v1', 'public.ngay_tien', 'public.nrm_vn', 'public.can_access_building',
  'public.reverse_invoice_collection_v5', 'public.get_income_expense_layer_stats', 'public.phieu_chuyen_so_v1', 'public.change_collection_tender_method_v1',
  'app_private.bank_event_metadata_v1', 'app_private.autofill_org_strict', 'public.sandbox_org_ids',
  'public.append_income_expense_supplement_v1', 'app_private.ie_actor_is_company_owner_v1'];

export const migration = readFileSync('supabase/migrations/' + readdirSync('supabase/migrations')
  .find(f => f.endsWith('_doi_soat_chuyen_khoan_bo_do.sql')), 'utf8');
export const sharedBuilding = id(606);
export const dates = { from: homNay(-89), to: homNay() };
export const page = { ...dates, accountId: SO_B };
export const request = (voucherId, candidate, extra = {}) => ({
  voucherId, txId: candidate.txId, version: candidate.version, days: 1, delta: 0, ...extra,
});
export function rpc(name, input, q = null, org = CTY, cursor = null, size = 100) {
  const params = ['vouchers', 'incoming'].includes(name) ? [org, input, cursor, size]
    : ['preview', 'detail'].includes(name) ? [org, input] : [org, q, input];
  return [`SELECT public.bank_rec_${name}_v1(${params.map((_,i) => '$'+(i+1)).join(',')}) AS r`, params];
}

export async function setup(extraRoots = []) {
  const n = await moHoSo({
    goc: [...roots, ...extraRoots],
    rls: ['public.invoices', 'public.accounts', 'public.contracts', 'public.rooms', 'public.buildings', 'public.payments'],
  });
  const sql = (s, p) => n.pool.query(s, p);
  async function call(name, input, q = null, who = CHU, org = CTY, cursor = null, size = 100) {
    const r = await n.bam(who, rpc(name, input, q, org, cursor, size));
    expect(r.ma, name + ': ' + r.loi).toBeUndefined();
    expect(r.ok.ok).toBe(true);
    return r.ok.data;
  }
  const detail = async (voucherId, extra = {}, who = CHU) =>
    (await call('detail', { voucherId, ...extra }, null, who)).lines[0].match;
  const incoming = async (txId, extra = {}, who = CHU) =>
    (await call('incoming', { ...page, txId, ...extra }, null, who)).rows[0];
  async function pair(v, t, state, options = {}) {
    const m = await detail(v, options), back = (await incoming(t, options)).match;
    expect([m.state, back.state], JSON.stringify({ m, back })).toEqual([state, state]);
    if (state === 'suggested') {
      expect(m.candidates[0].txId).toBe(t);
      expect(back.candidates[0]).toMatchObject({ voucherId: v, version: m.candidates[0].version });
    }
    if (state === 'linked') expect(m.link).toEqual(back.link);
    return m;
  }
  async function confirm(v, extra = {}, q = randomUUID()) {
    const m = await detail(v);
    return call('confirm', request(v, m.candidates[0], extra), q);
  }
  async function receive(account = SO_B, org = CTY) {
    const [source, receiver, mapping] = Array.from({ length: 3 }, () => randomUUID());
    await sql(`INSERT INTO app_private.bank_event_sources(id,name,organization_id,created_by) VALUES($1,'Nguồn giả',$2,$3)`, [source, org, CHU]);
    await sql(`INSERT INTO app_private.bank_receivers(id,organization_id,bank_code,account_id,valid,verified_by)
      VALUES($1,$2,'DEMO',$3,'[2020-01-01,)', $4)`, [receiver, org, account, CHU]);
    await sql(`INSERT INTO app_private.bank_source_mappings(id,organization_id,source_id,receiver_id,channel,sender_rule,single_account,valid,verified_by)
      VALUES($1,$2,$3,$4,'sms','demo',true,'[2020-01-01,)',$5)`, [mapping, org, source, receiver, CHU]);
    return { source, receiver, mapping, account, org };
  }
  let book, other;
  async function tx(amount, { target = book, tail4 = null, at = homNay()+'T09:32:00+07:00', payer = null, group = randomUUID(),
    dup = 'single', ref = null, balance = null, roomCode = null, eventType = 'sms.received' } = {}) {
    const t = randomUUID(), e = randomUUID();
    const c = await n.pool.connect();
    try {
      await c.query('BEGIN');
      await c.query(`INSERT INTO app_private.bank_inbound_events(id,source_id,external_id,device_id,event_type,occurred_at,payload_hash,ciphertext,nonce,key_id)
        VALUES($1,$2,repeat(md5($1::uuid::text),2),gen_random_uuid(),$3,$4,repeat('0',64),repeat('x',24),'fake','fake')`,
      [e, target.source, eventType, at]);
      await c.query(`INSERT INTO app_private.bank_transactions(id,organization_id,receiver_id,account_id,group_id,amount,
          bank_at,occurred_at,received_at,effective_at,effective_day,time_basis,precision_code,payer_name,dup_state,ref_type,ref_code,balance_tag,balance_label,balance_scope,room_code)
        VALUES($1,$2,$3,$4,$5,$6,$7,$7,$7,$7,($7::timestamptz AT TIME ZONE 'Asia/Ho_Chi_Minh')::date,'bank','minute',$8,$9,
          CASE WHEN $10::text IS NOT NULL THEN 'demo' END,$10,$11,CASE WHEN $11::bytea IS NOT NULL THEN 'after' END,CASE WHEN $11::bytea IS NOT NULL THEN sha256('after') END,$12)`, [t, target.org, target.receiver, target.account, group, amount, at, payer, dup, ref, balance, roomCode]);
      await c.query(`INSERT INTO app_private.bank_transaction_events(event_id,source_id,channel,sender_rule,direction,amount,effective_day,mapping_id,map_rev,tx_id,parser_rev,state,tail4)
        SELECT $1,$2,'sms','demo','in',amount,effective_day,$3,1,id,1,'done',$5 FROM app_private.bank_transactions WHERE id=$4`,
      [e, target.source, target.mapping, t, tail4]);
      await c.query('COMMIT');
    } catch (err) { await c.query('ROLLBACK'); throw err; } finally { c.release(); }
    return t;
  }
  // Không gọi hopDong mặc định của moHoSo vì nó gieo tenants.
  let seq = 0;
  async function hopDong({ representative = true, name = 'Khách Mẫu', roommate = 'Bạn Mẫu' } = {}) {
    const [phong, hd, customer, second] = Array.from({ length: 4 }, () => randomUUID());
    const k = ++seq;
    await sql(`INSERT INTO public.rooms(id,organization_id,building_id,name,rent_price,deposit_amount)
      VALUES($1,$2,$3,$4,1500000,2000000)`, [phong, CTY, TOA, 'P'+k]);
    await sql(`INSERT INTO public.contracts(id,organization_id,user_id,room_id,contract_number,status,signed_date,start_date,end_date,rent_price,total_deposit)
      VALUES($1,$2,$3,$4,$5,'ACTIVE',$6,$6,$7,1500000,2000000)`, [hd, CTY, CHU, phong, 'HD-MAU-'+k, homNay(-200), homNay(165)]);
    for (const [cid, fullName, rep] of [[customer, name, representative], [second, roommate, false]]) {
      await sql('INSERT INTO public.customers(id,organization_id,user_id,full_name,phone) VALUES($1,$2,$3,$4,$5)',
        [cid, CTY, CHU, fullName, '000'+String(2*k+Number(cid===second)).padStart(7, '0')]);
      await sql('INSERT INTO public.contract_customers(organization_id,contract_id,customer_id,is_representative) VALUES($1,$2,$3,$4)',
        [CTY, hd, cid, rep]);
    }
    return { phong, hd, customer, second };
  }
  async function hoaDon(money, h) {
    return n.hoaDon(money, h ?? await hopDong());
  }
  async function voucher(money, h) {
    const invoice = await hoaDon(money, h);
    return n.thuHoaDon(invoice, money, SO_B);
  }
  async function v5(invoice, lines, { action = 'REJECT', at = homNay(), image = null } = {}) {
    return n.goiHoSo(GIU_AB, 'SELECT public.record_invoice_collection_v5($1,$2,$3::jsonb,$4,false,NULL,$5,0,$6) r',
      [invoice, at, JSON.stringify(lines.map(([payment_method, gross_amount, account_id = SO_B]) =>
        ({ payment_method, gross_amount, account_id }))), action, image, maBam()]);
  }
  async function grant(actor, key, effect = 'ALLOW') {
    return sql(`INSERT INTO public.role_permissions(organization_id,role_id,permission_key,effect)
      SELECT m.organization_id,b.role_id,$2,$3 FROM public.organization_memberships m
      JOIN public.role_bindings b ON b.membership_id=m.id WHERE m.user_id=$1
      ON CONFLICT(organization_id,role_id,permission_key) DO UPDATE SET effect=excluded.effect`, [actor, key, effect]);
  }
  const preview = (invoiceId, amount, x = {}) => ({ invoiceId, amount: String(amount), day: homNay(),
    accountId: SO_B, expectedPaid: '0', method: 'TK', lineKey: 'line-1', ...x });
  try {
    await sql('SET check_function_bodies=on; REVOKE USAGE ON SCHEMA app_private FROM authenticated');
    await sql(migration);
    await sql(buildTransaction(migration, { rollback: true, lanChay: 2 }));
    expect(await call('settings', null)).toMatchObject({ enabled: false, confirmEnabled: false, aiEnabled: false, rev: 0 });
    await call('settings', { rev: 0, enabled: true, confirmEnabled: true }, randomUUID());
    await sql(migration);
    await sql('UPDATE public.buildings SET default_account_id_tt=$1 WHERE id=$2', [SO_A, TOA]);
    await sql(`INSERT INTO public.buildings(id,organization_id,user_id,name,province,district,ward,default_account_id_tk)
      VALUES($1,$2,$3,'Tòa nhận chung','-','-','-',$4)`, [sharedBuilding, CTY, CHU, SO_B]);
    book = await receive();
    other = await receive(SO_KHAC, CTY_KHAC);
    return { ...n, hopDong, hoaDon, sql, call, detail, incoming, pair, confirm, receive, tx, voucher, v5, grant, book, other, preview };
  } catch (err) { await n.dong(); throw err; }
}
