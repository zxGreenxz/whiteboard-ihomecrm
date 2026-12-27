import { randomUUID, createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { sql2 } from './bank-reconcile-receive-fixture.mjs';
import { expect, it } from 'vitest';
import { CHU, CTY, GIU_A, SO_B, TOA, homNay, id } from './mot-duong-thu-chi-nen.mjs';
import { dates, page, rpc, setup, sharedBuilding } from './bank-reconcile-fixture.mjs';

it('14. EXPLAIN 90 ngày, tổng giữ nguyên trên mọi trang, ngày ghi sổ khác ngày thu', async () => {
  const n = await setup(['public.bank_event_ingest_v1', 'public.bank_event_admin_v1','public.finalize_ai_usage','app_private.can_read_storage_object_v1']), client = await n.pool.connect();
  try {
    await n.sql(sql2);
    const sql3=readFileSync('supabase/migrations/20261226132502_doi_soat_chuyen_khoan_ai.sql','utf8');
    await n.sql(sql3.replace('  IF revision IS NULL OR', "  PERFORM set_config('fixture.org_locked',clock_timestamp()::text,true); IF revision IS NULL OR"));
    const invoice = await n.hoaDon(100090);
    const books = [n.book], buildings = [TOA, sharedBuilding];
    for (let k = 1; k < 13; k++) {
      const book = id(700+k);
      await n.sql(`INSERT INTO public.accounts(id,organization_id,user_id,code,name)
        VALUES($1,$2,$3,$4,$4)`, [book, CTY, CHU, 'BK'+k]);
      books.push(await n.receive(book));
    }
    // Cùng ba điện thoại, 13 đuôi riêng. Không dùng stub coverage của SQL 1.
    for (let k = 0; k < books.length; k++) {
      const book = books[k], source = books[k%3].source;
      await n.sql("UPDATE app_private.bank_receivers SET tail4=$1 WHERE id=$2", [String(8000+k), book.receiver]);
      await n.sql("UPDATE app_private.bank_source_mappings SET source_id=$1,single_account=false WHERE id=$2",
        [source, book.mapping]);
      if (k>=3) await n.sql("DELETE FROM app_private.bank_event_sources WHERE id=$1", [book.source]);
      book.source = source;
    }
    await n.sql(`UPDATE app_private.bank_event_sources SET device_id=gen_random_uuid(),last_seen_at=now(),
      heartbeat=jsonb_build_object('receivedAt',now(),'smsPermission',true,'smsEnabled',true);
      UPDATE app_private.bank_source_mappings m SET checked_at=now(),seen_at=now(),monitored_device=s.device_id
      FROM app_private.bank_event_sources s WHERE s.id=m.source_id;`);
    for (let k = 2; k < 19; k++) {
      const b = id(800+k);
      await n.sql(`INSERT INTO public.buildings(id,organization_id,user_id,name,province,district,ward,default_account_id_tk)
        VALUES($1,$2,$3,$4,'-','-','-',$5)`, [b, CTY, CHU, 'Tòa '+k, books[k%13].account]);
      buildings.push(b);
    }
    const scopes = buildings.map((b,k) => {
      const a = k===1 ? 0 : k%13;
      const { account, receiver, source, mapping } = books[a];
      return `(${k},'${b}'::uuid,'${account}'::uuid,'${receiver}'::uuid,'${source}'::uuid,'${mapping}'::uuid)`;
    });
    // Dữ liệu đo là phiếu tay trên cụm tạm, không giả lập tender V5. Dò theo ngày thu,
    // nhưng ngày hiển thị là posted_on (phiếu cuối cố ý đưa sang ngày kế tiếp).
    await client.query(`BEGIN;
      SET LOCAL timezone='UTC';
      CREATE TEMP TABLE sample ON COMMIT DROP AS
        SELECT s.*,k,gen_random_uuid() AS v,gen_random_uuid() AS p,gen_random_uuid() AS t,gen_random_uuid() AS e,
          100000+k AS money,date '${homNay()}'-CASE WHEN k<=19 OR k BETWEEN 301 AND 317 THEN 89 ELSE k%90 END AS d FROM generate_series(1,1400) k
        JOIN (VALUES ${scopes.join(',')}) s(idx,b,a,receiver,source,mapping)
          ON s.idx=CASE WHEN k<=300 OR k>1300 THEN k%2 ELSE 2+k%17 END;
      SET LOCAL session_replication_role=replica;
      INSERT INTO public.income_expenses(id,user_id,organization_id,type,name,building_id,voucher_date,total_amount,
        account_id,approval_status,posting_status,active_posting_id_v2)
        SELECT v,'${CHU}','${CTY}','INCOME','Mẫu '||k,b,d,money,a,'APPROVED','POSTED',p FROM sample WHERE k<=1300;
      INSERT INTO public.income_expense_postings(id,organization_id,voucher_id,posting_subject_id,direction,account_id,gross_amount,
        voucher_amount_snapshot,amount_basis,net_cash_effect,posted_on,posted_by_membership_id,posted_by_user_id,approval_version,
        event_kind,idempotency_key,source_kind,posting_generation)
        SELECT p,'${CTY}',v,v,'INCOME',a,money,money,'VOUCHER_TOTAL',money,d+CASE WHEN k=1300 THEN 1 ELSE 0 END,
          '${id(1000)}','${CHU}',1,'POSTING',k::text,'VOUCHER',1 FROM sample WHERE k<=1300;
      SET LOCAL session_replication_role=origin;
      INSERT INTO app_private.bank_inbound_events(id,source_id,external_id,device_id,event_type,occurred_at,payload_hash,ciphertext,nonce,key_id)
        SELECT e,source,repeat(md5(e::text),2),(SELECT device_id FROM app_private.bank_event_sources WHERE id=source),'sms.received',d,repeat('0',64),repeat('x',24),'fake','fake'
          FROM sample WHERE k<=650 OR k>1300;
      INSERT INTO app_private.bank_transactions(id,organization_id,receiver_id,account_id,amount,occurred_at,received_at,
        effective_at,effective_day,time_basis,precision_code,payer_name)
        SELECT t,'${CTY}',receiver,a,money,d,d,d,d,'occurred','minute',CASE WHEN k>1300 THEN 'NGUOI MAU' END FROM sample WHERE k<=650 OR k>1300;
      INSERT INTO app_private.bank_transaction_events(event_id,source_id,channel,sender_rule,direction,amount,effective_day,mapping_id,map_rev,tx_id,parser_rev,state,effective_at,tail4,bank_code)
        SELECT e,source,'sms','demo','in',money,d,mapping,1,t,1,'done',d,(SELECT tail4 FROM app_private.bank_receivers WHERE id=receiver),'DEMO' FROM sample WHERE k<=650 OR k>1300;
      -- Thêm 600 tin ngoài 750 báo có. 360 tin ngoài ngân hàng, 240 từ đuôi chưa gắn.
      WITH raw AS (
        INSERT INTO app_private.bank_inbound_events(id,source_id,external_id,device_id,event_type,occurred_at,payload_hash,ciphertext,nonce,key_id)
        SELECT e,source,repeat(md5(e::text),2),(SELECT device_id FROM app_private.bank_event_sources WHERE id=source),
          'sms.received',d,repeat('0',64),repeat('x',24),'fake','fake' FROM sample WHERE k BETWEEN 651 AND 1250
        RETURNING id
      )
      INSERT INTO app_private.bank_transaction_events(event_id,source_id,channel,parser_rev,state,reason,sender_rule,bank_code,tail4,direction,amount,effective_day,effective_at)
        SELECT e,source,'sms',1,CASE WHEN k%5<3 THEN 'ignored' ELSE 'unmapped' END,
          CASE WHEN k%5<3 THEN 'sender' ELSE 'no_mapping' END,CASE WHEN k%5>=3 THEN 'demo' END,
          CASE WHEN k%5>=3 THEN 'DEMO' END,CASE WHEN k%5>=3 THEN '9999' END,CASE WHEN k%5>=3 THEN 'in' END,
          CASE WHEN k%5>=3 THEN money END,d,d FROM sample JOIN raw ON raw.id=sample.e;
      INSERT INTO app_private.bank_links(organization_id,tx_id,group_id,voucher_id,account_id,snapshot,confirmed_by,request_id,input_hash)
        SELECT '${CTY}',t.id,t.gid,r.id,r.book,jsonb_build_object('tx',t.snapshot,'voucher',r.snapshot),'${CHU}',gen_random_uuid(),sha256('test')
        FROM sample s JOIN app_private.bank_rec_receipts_v1('${CTY}',NULL,'-infinity','infinity') r ON r.id=s.v
          JOIN app_private.bank_rec_tx_v1('${CTY}',NULL) t ON t.id=s.t WHERE s.k BETWEEN 101 AND 300;
      COMMIT;
      ANALYZE app_private.bank_links;
      ANALYZE public.income_expenses; ANALYZE public.income_expense_postings;
      ANALYZE app_private.bank_inbound_events; ANALYZE app_private.bank_source_mappings;
      ANALYZE app_private.bank_receivers; ANALYZE app_private.bank_event_sources;
      ANALYZE app_private.bank_transactions; ANALYZE app_private.bank_transaction_events;`);
    const { rows: first } = await client.query(`SELECT id FROM public.income_expenses ORDER BY total_amount LIMIT 25`);
    const { rows: [rollup] } = await client.query(`SELECT count(DISTINCT account_id)::int books,
      count(DISTINCT building_id)::int buildings,count(*)::int vouchers FROM public.income_expenses`);
    expect(rollup).toEqual({ books: 13, buildings: 19, vouchers: 1300 });
    expect((await client.query(`SELECT (SELECT count(*) FROM app_private.bank_transactions)::int tx,
      (SELECT count(*) FROM app_private.bank_links)::int links`)).rows).toEqual([{ tx: 750, links: 200 }]);
    expect(await n.mot(`SELECT count(DISTINCT source_id)::int sources,count(*)::int events,
      count(*) FILTER(WHERE reason='sender')::int junk FROM app_private.bank_transaction_events`))
      .toEqual({ sources: 3, events: 1350, junk: 360 });
    expect((await n.mot('SELECT app_private.bank_rec_coverage_v1($1,$2,$3,$4) r',
      [CTY, SO_B, dates.from, dates.to])).r.covered).toBe(true);
    for (const [label, [query, params]] of [
      ['preview', rpc('preview', n.preview(invoice, 100090))],
      ['detail', rpc('detail', { voucherId: first[0].id })],
      ['25 IDs', rpc('vouchers', { voucherIds: first.map(v => v.id) })],
      ['90 days', rpc('vouchers', dates)],
      ['incoming', rpc('incoming', page)],
      ['100 no_voucher', rpc('incoming', { ...page, state: 'no_voucher' })],
    ]) {
      await client.query('BEGIN');
      await client.query("SELECT set_config('request.jwt.claims',$1,true)", [JSON.stringify({ sub: CHU, role: 'authenticated' })]);
      await client.query('SET LOCAL ROLE authenticated');
      const start=await counters(client);
      const { rows } = await client.query('EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) '+query, params);
      await profile(client,label,rows,start);
      await client.query('ROLLBACK');
    }
    const ids = new Set();
    const durations = [];
    let cursor = null, pages = 0;
    do {
      const start = performance.now();
      const r = await n.call('vouchers', dates, null, CHU, CTY, cursor);
      durations.push(Math.round(performance.now()-start));
      // 7 phiếu ngày đầu hỏi cả ngày -90, nằm trước tin đầu tiên của sổ.
      expect(r).toMatchObject({ total: 1300, amountTotal: String(1300*100000+1300*1301/2),
        byState: { suggested: 450, linked: 200, not_seen: 643, unavailable: 7 } });
      r.rows.forEach(v => ids.add(v.voucherId));
      cursor = r.next;
      if (++pages === 1) expect((await n.bam(CHU, rpc('vouchers', { ...dates, days: 3 }, null, CTY, cursor))).ma).toBe('22023');
    } while (cursor && pages < 14);
    console.log('vouchers, ms/trang tính cả truyền kết quả', durations.join(', '));
    expect([pages, ids.size, cursor]).toEqual([13, 1300, null]);
    const filtered = await n.call('vouchers', { ...dates, state: 'suggested' });
    expect(filtered.total).toBe(450);
    const last = await n.call('vouchers', { ...dates, amount: 101300 });
    expect(last.rows[0].day).toBe(homNay(1-1300%90));
    const incoming = await n.call('incoming', page);
    expect(incoming).toMatchObject({ byState: { no_voucher: 100, linked: 200 } });
    expect((await n.call('incoming', { ...page, state: 'no_voucher' })).rows).toHaveLength(100);
    expect(incoming.rows).toHaveLength(100);
    const next = await n.call('incoming', page, null, CHU, CTY, incoming.next);
    expect(new Set([...incoming.rows, ...next.rows].map(t => t.groupId)).size).toBe(200);
    // P6. Dùng đúng hóa đơn, phiếu đã thu và ảnh bổ sung trong tập dữ liệu giả 90 ngày.
    const voucherId = await n.voucher(771177);
    await n.tx(771177,{tail4:'8000'}); await n.tx(771177,{tail4:'8000'});
    const project = readFileSync('supabase/config.toml','utf8').match(/project_id = "([^"]+)"/)[1];
    const object = CHU+'/'+randomUUID()+'.jpg';
    await n.sql("INSERT INTO storage.objects(bucket_id,name,owner,metadata) VALUES('income-expense-attachments',$1,$2,$3)",
      [object,CHU,{size:1000,mimetype:'image/jpeg'}]);
    const url='https://'+project+'.supabase.co/storage/v1/object/public/income-expense-attachments/'+object;
    const proofId=createHash('sha256').update(url).digest('hex');
    const result=await n.bam(CHU, ['SELECT public.append_income_expense_supplement_v1($1,NULL,$2,$3) r',
      [voucherId,JSON.stringify([url]),randomUUID()]]);
    expect(result.ma,result.loi).toBeUndefined();
    const rev=(await n.call('settings',null)).rev;
    await n.call('settings',{rev,aiEnabled:true},randomUUID());
    await n.sql('INSERT INTO public.super_admins(user_id) VALUES($1)',[GIU_A]);
    const ai = (kind, target, extra = {}) => ['SELECT public.bank_rec_ai_v1($1,$2) r',[CTY,{kind,target,...extra}]];
    for (const [name, [query,params], actor = CHU] of [
      ['settings',rpc('settings',null)],
      ['sources',['SELECT public.bank_rec_sources_v1($1,NULL,100)',[{...dates,catalogOrgId:CTY}]],GIU_A],
      ['read',ai('read',{voucherId})],
      ['rank',ai('rank',{voucherId})],
      ['draft',ai('draft',n.preview(invoice,100090),{requestId:randomUUID()})],
      ['receipt',ai('receipt',{voucherId},{proofId,requestId:randomUUID()})],
    ]) {
      for (let trial=0;trial<3;trial++) {
        await client.query('BEGIN');
        await client.query("SELECT set_config('request.jwt.claims',$1,true)", [JSON.stringify({sub:actor, role:'authenticated'})]);
        await client.query('SET LOCAL ROLE authenticated');
        const start=await counters(client);
        const {rows}=await client.query('EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) '+query,params);
        await profile(client,name,rows,start);
        await client.query('ROLLBACK');
      }
    }
  } finally {
    await client.query('ROLLBACK');
    client.release();
    await n.dong();
  }
}, 240_000);

async function counters(client) {
  return (await client.query('SELECT sum(seq_tup_read) seq,sum(idx_tup_fetch) idx FROM pg_stat_xact_user_tables')).rows[0];
}

async function profile(client,name,rows,start) {
  const plan=rows[0]['QUERY PLAN'][0];
  expect(plan.Plan['Actual Rows']).toBe(1);
  const metrics=await client.query(`SELECT round(extract(epoch FROM (clock_timestamp()-nullif(current_setting('fixture.org_locked',true),'')::timestamptz))*1000,2) held,
    sum(seq_tup_read) seq,sum(idx_tup_fetch) idx FROM pg_stat_xact_user_tables`);
  console.log('MEASURE',name,plan['Execution Time'],plan.Plan['Shared Hit Blocks'],plan.Plan['Shared Read Blocks'],plan.Plan['Temp Written Blocks'],metrics.rows[0].held,metrics.rows[0].seq-start.seq,metrics.rows[0].idx-start.idx);
}
