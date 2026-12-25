import { expect, it } from 'vitest';
import { CHU, CTY, SO_B, TOA, homNay, id } from './mot-duong-thu-chi-nen.mjs';
import { page, rpc, setup } from './bank-reconcile-fixture.mjs';

it('14. EXPLAIN 90 ngày, tổng giữ nguyên trên mọi trang, ngày ghi sổ khác ngày thu', async () => {
  const n = await setup(), client = await n.pool.connect();
  try {
    // Dữ liệu đo là phiếu tay trên cụm tạm, không giả lập tender V5. Dò theo ngày thu,
    // nhưng ngày hiển thị là posted_on (phiếu cuối cố ý đưa sang ngày kế tiếp).
    await client.query(`BEGIN;
      SET LOCAL timezone='UTC';
      CREATE TEMP TABLE sample ON COMMIT DROP AS
        SELECT k,gen_random_uuid() AS v,gen_random_uuid() AS p,gen_random_uuid() AS t,gen_random_uuid() AS e,
          100000+k AS money,date '${homNay()}'-(k%90) AS d FROM generate_series(1,1300) k;
      SET LOCAL session_replication_role=replica;
      INSERT INTO public.income_expenses(id,user_id,organization_id,type,name,building_id,voucher_date,total_amount,
        account_id,approval_status,posting_status,active_posting_id_v2)
        SELECT v,'${CHU}','${CTY}','INCOME','Mẫu '||k,'${TOA}',d,money,'${SO_B}','APPROVED','POSTED',p FROM sample;
      INSERT INTO public.income_expense_postings(id,organization_id,voucher_id,posting_subject_id,direction,account_id,gross_amount,
        voucher_amount_snapshot,amount_basis,net_cash_effect,posted_on,posted_by_membership_id,posted_by_user_id,approval_version,
        event_kind,idempotency_key,source_kind,posting_generation)
        SELECT p,'${CTY}',v,v,'INCOME','${SO_B}',money,money,'VOUCHER_TOTAL',money,d+CASE WHEN k=1300 THEN 1 ELSE 0 END,
          '${id(1000)}','${CHU}',1,'POSTING',k::text,'VOUCHER',1 FROM sample;
      SET LOCAL session_replication_role=origin;
      INSERT INTO app_private.bank_inbound_events(id,source_id,external_id,device_id,event_type,occurred_at,payload_hash,ciphertext,nonce,key_id)
        SELECT e,'${n.book.source}',repeat(md5(e::text),2),gen_random_uuid(),'sms.received',d,repeat('0',64),repeat('x',24),'fake','fake'
          FROM sample WHERE k<=750;
      INSERT INTO app_private.bank_transactions(id,organization_id,receiver_id,account_id,amount,occurred_at,received_at,
        effective_at,effective_day,time_basis,precision_code)
        SELECT t,'${CTY}','${n.book.receiver}','${SO_B}',money,d,d,d,d,'occurred','minute' FROM sample WHERE k<=750;
      INSERT INTO app_private.bank_transaction_events(event_id,source_id,channel,sender_rule,direction,amount,effective_day,mapping_id,map_rev,tx_id,parser_rev,state)
        SELECT e,'${n.book.source}','sms','demo','in',money,d,'${n.book.mapping}',1,t,1,'done' FROM sample WHERE k<=750;
      COMMIT;
      ANALYZE public.income_expenses; ANALYZE public.income_expense_postings;
      ANALYZE app_private.bank_transactions; ANALYZE app_private.bank_transaction_events;`);
    const [query, params] = rpc('vouchers', page);
    await client.query('BEGIN');
    await client.query("SELECT set_config('request.jwt.claims',$1,true)", [JSON.stringify({ sub: CHU, role: 'authenticated' })]);
    await client.query('SET LOCAL ROLE authenticated');
    const { rows } = await client.query('EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) '+query, params);
    const plan = rows[0]['QUERY PLAN'][0];
    expect(plan.Plan['Actual Rows']).toBe(1);
    console.log('bank_rec_vouchers_v1 1300/750', plan['Execution Time'], 'ms, shared hit/read, temp written',
      plan.Plan['Shared Hit Blocks'], plan.Plan['Shared Read Blocks'], plan.Plan['Temp Written Blocks']);
    await client.query('COMMIT');
    const ids = new Set();
    let cursor = null, pages = 0;
    do {
      const r = await n.call('vouchers', page, null, CHU, CTY, cursor);
      expect(r).toMatchObject({ total: 1300, amountTotal: String(1300*100000+1300*1301/2),
        byState: { suggested: 750, unavailable: 550 } });
      r.rows.forEach(v => ids.add(v.voucherId));
      cursor = r.next;
      if (++pages === 1) expect((await n.bam(CHU, rpc('vouchers', { ...page, days: 3 }, null, CTY, cursor))).ma).toBe('22023');
    } while (cursor && pages < 14);
    expect([pages, ids.size, cursor]).toEqual([13, 1300, null]);
    const filtered = await n.call('vouchers', { ...page, state: 'suggested' });
    expect(filtered.total).toBe(750);
    const last = await n.call('vouchers', { ...page, amount: 101300 });
    expect(last.rows[0].day).toBe(homNay(1-1300%90));
    const incoming = await n.call('incoming', page);
    expect(incoming).toMatchObject({ total: 750, byState: { suggested: 750 } });
    expect(incoming.rows).toHaveLength(100);
    const next = await n.call('incoming', page, null, CHU, CTY, incoming.next);
    expect(new Set([...incoming.rows, ...next.rows].map(t => t.groupId)).size).toBe(200);
  } finally {
    await client.query('ROLLBACK');
    client.release();
    await n.dong();
  }
}, 150_000);
