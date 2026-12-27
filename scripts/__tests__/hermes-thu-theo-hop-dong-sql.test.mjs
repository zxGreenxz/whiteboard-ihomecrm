// Hai tháng cùng hợp đồng. Kiểm trực tiếp ba phiên bản Bot và đường ghi V5 trên PostgreSQL tạm.
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { mauVaCua, thanHamSong } from '../lib/than-ham-song.mjs';
import { CHU, CTY, GIU_A, LAP, SO_A, TOA, homNay, id, moNen } from './mot-duong-thu-chi-nen.mjs';

vi.setConfig({ testTimeout: 30_000 });
const files = readdirSync('supabase/migrations');
const filename = name => files.find(t => t.endsWith('_' + name + '.sql'));
const read = file => readFileSync('supabase/migrations/' + file, 'utf8').replaceAll('\r', '');
const foundation = filename('contract_receipt_foundation');
const sql = read(foundation);
const patch = read(filename('hermes_thu_theo_hop_dong'));
const PHONG = id(62), PHONG_B = id(63), TIEN = 1_000_000;
let n;

beforeAll(async () => {
  n = await moNen({
    goc: ['public.cancel_income_voucher_v1','public.invoice_loss_action_v1','public.record_invoice_collection_v5', 'public.reverse_invoice_collection_v5',
      'public.can_reverse_collection_v1', 'public.change_collection_tender_method_v1',
      'public.can_cancel_income_voucher_v1', 'public.invoice_collection_plan_v1',
      'app_private.assert_previous_debt_sources_v1', 'public.contract_collection_debts_v1', 'public.get_public_latest_invoice_by_contract',
      'app_private.hermes_vnd_text_v1','app_private.hermes_vn_date_text_v1','app_private.hermes_invoice_reason_v1',
      'app_private.profit_month_locked_v1','app_private.current_uid_v1'],
    trigger: ['trg_payments_recompute_invoice','trg_settle_previous_debt'],
  });
  await n.datHam(mauVaCua(sql).map(p => thanHamSong(p.ten,{ truoc: foundation }).sql).join('\n'));
  await n.pool.query('DROP TABLE IF EXISTS app_private.receipt_parts, app_private.contract_receipts');
  await n.pool.query(`BEGIN; SET LOCAL check_function_bodies=on;\n${sql}\n;\n${patch}\n;\n${patch}\n;COMMIT;`);
  await n.batMotDuong(true);
  // Người giữ Sổ A trong mot-duong-thu-chi-nen có vai 1021 và mã thành viên 1020.
  await gieo(`
    INSERT INTO public.permission_definitions(key,resource,action,sensitivity,permission_domain,is_active,scope_kinds,required_dimensions)
      SELECT k,split_part(k,'.',1),split_part(k,'.',2),'MANAGE','TENANT',true,'{ORGANIZATION,AREA,BUILDING,CASHBOOK}','{}'
        FROM unnest(ARRAY['invoices.view','thu_tien.collect','thu_tien.view','thu_tien.undo','invoices.record_payment']) k ON CONFLICT DO NOTHING;
    INSERT INTO public.role_permissions(organization_id,role_id,permission_key,effect)
      SELECT '${CTY}','${id(1021)}',k,'ALLOW' FROM unnest(ARRAY['thu_tien.collect','thu_tien.view','invoices.record_payment']) k;
    INSERT INTO app_private.personal_cash_books(organization_id,membership_id,account_id) VALUES('${CTY}','${id(1020)}','${SO_A}');
    INSERT INTO public.income_expense_types(id,organization_id,user_id,name,type) VALUES('${id(44)}','${CTY}','${CHU}','Thu tiền hoá đơn','income'),('${id(45)}','${CTY}','${CHU}','Tiền phòng','income');
    INSERT INTO public.income_expense_types(id,organization_id,user_id,name,type,is_deposit)
      VALUES('${id(46)}','${CTY}','${CHU}','Tiền cọc','income',true),('${id(47)}','${CTY}','${CHU}','Tiền khách trả thừa','income',false);
    INSERT INTO public.rooms(id,organization_id,building_id,name,rent_price,deposit_amount) VALUES
      ('${PHONG}','${CTY}','${TOA}','Phòng thử',${TIEN},0), ('${PHONG_B}','${CTY}','${TOA}','Phòng B',${TIEN},0) ON CONFLICT DO NOTHING;
    UPDATE public.buildings SET default_account_id_tk='${SO_A}' WHERE id='${TOA}';
    INSERT INTO app_private.server_feature_flags(feature_key,domain,risk_class,mode,reason,commit_sha,migration_sha256,maintenance_window_id,approval_reference)
      SELECT k,'invoice','MONEY','ON','thử','thu',repeat('a',64),'thu','thu' FROM unnest(ARRAY['invoice.collection.v5','invoice.collection.reverse.v5']) k
      ON CONFLICT (feature_key) DO UPDATE SET mode='ON',commit_sha='thu',migration_sha256=repeat('a',64),maintenance_window_id='thu',approval_reference='thu';`);
}, 230_000);
afterAll(async () => { await n?.dong(); }, 60_000);
/** Ghi thẳng dữ liệu mẫu, bỏ qua trigger và khoá ngoại sang phần không dựng. */
async function gieo(sql, p) { const c = await n.pool.connect(); try { await c.query('SET session_replication_role=replica'); await c.query(sql, p); } finally { await c.query('SET session_replication_role=origin'); c.release(); } }
const FLAG='thu_tien.no_o_to_cu.v1';
const bat = mode => gieo(`UPDATE app_private.server_feature_flags SET mode=$2,commit_sha='thu',
  migration_sha256=repeat('a',64),maintenance_window_id='thu',approval_reference='thu' WHERE feature_key=$1`, [FLAG,mode?'ON':'OFF']);
let next=0;
async function cap({ cu=1973000, moi=3967000, coc=0, phong=PHONG }={}) {
  const n = ++next;
  const [ct,a,b] = [6000+n,7000+n,8000+n].map(id);
  await gieo("INSERT INTO public.contracts(id,organization_id,user_id,room_id,public_code,signed_date,start_date,end_date,rent_price) VALUES($1,$2,$3,$4,$5,$6,$6,$7,$8)",
    [ct, CTY, LAP, phong, 'thu'+n, homNay(-70), homNay(300), TIEN]);
  for (const [hd,thang,tong,c] of [[a,'2026-11',cu,coc],[b,'2026-12',moi,0]]) {
    await gieo(`INSERT INTO public.invoices(id,organization_id,user_id,contract_id,building_id,room_id,billing_month,issue_date,due_date,invoice_number,status,subtotal,total_amount,paid_amount,kind)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$8,$9,'APPROVED',$10,$10,0,'MONTHLY')`, [hd,CTY,LAP,ct,TOA,phong,thang,homNay(-3),'HD-'+n+'-'+thang,tong]);
    await gieo("INSERT INTO public.invoice_items(invoice_id,organization_id,type,description,unit_price,quantity,coefficient,amount,sort_order,accounting_class) VALUES($1,$2,'RENT','tiền phòng thử',$3,1,1,$3,1,'REVENUE')", [hd, CTY, tong-c]);
    if (c) await gieo("INSERT INTO public.invoice_items(invoice_id,organization_id,type,description,unit_price,quantity,coefficient,amount,sort_order,accounting_class) VALUES($1,$2,'OTHER','Tiền cọc',$3,1,1,$3,2,'DEPOSIT')", [hd, CTY, c]);
  }
  return {ct,a,b};
}

async function phien(version, test, enabled = true) {
  await bat(enabled);
  const fixture = await cap();
  const cli = await n.pool.connect();
  const one = async (sql, params) => (await cli.query(sql,params)).rows[0];
  try {
    await cli.query('BEGIN');
    await cli.query("SELECT set_config('request.jwt.claims',$1,true)", [JSON.stringify({sub:GIU_A,role:'authenticated'})]);
    // Giả lập riêng phiên kết nối và biên nhận bot trong giao dịch thử.
    await cli.query(`
      CREATE TABLE IF NOT EXISTS app_private.hermes_action_receipts(organization_id uuid, user_id uuid, request_id uuid);
      CREATE OR REPLACE FUNCTION app_private.hermes_action_guard_v1(p_binding jsonb,p_action text) RETURNS jsonb
        LANGUAGE sql AS $$ SELECT jsonb_build_object('organizationId','${CTY}','buildingIds',jsonb_build_array('${TOA}')) $$;
      CREATE OR REPLACE FUNCTION app_private.hermes_action_receipt_begin_v1(p_binding jsonb,p_action text,p_request_id uuid,p_input jsonb)
        RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"state":"new"}'::jsonb $$;
      CREATE OR REPLACE FUNCTION app_private.hermes_action_receipt_finish_v1(p_binding jsonb,p_action text,p_request_id uuid,p_outcome jsonb,
        p_sqlstate text DEFAULT NULL,p_message text DEFAULT NULL) RETURNS jsonb LANGUAGE sql AS $$ SELECT $4 $$;
    `);
    let nextRequest = 0;
    const ask = async (items, preview, single = false) => {
      const picked = {buildingId:TOA,buildingName:'Nhà A',method:'TK',accountId:SO_A,
        items:items.map(([invoiceId,,roomId=PHONG]) => ({invoiceId,roomId,roomName:roomId===PHONG?'Phòng thử':'Phòng B'}))};
      const params = single ? {method:'TK',amount:items[0][1]} :
        {method:'TK',items:items.map(([,amount],i) => ({roomName:picked.items[i].roomName,amount}))};
      if (!preview) nextRequest++;
      const {r} = await one(`SELECT app_private.hermes_invoice_action_step_v${version}
        ('{}','invoice.collect',$1,$2,$3,$4,$5,$6) r`,[preview?'apply':'preview',id(9300+nextRequest),
        params,preview?.resolved??null,preview?.basis??null,{status:'resolved',resolved:picked}]);
      return r;
    };
    const state = () => one(`SELECT
      (SELECT paid_amount::int FROM public.invoices WHERE id=$1) cu,
      (SELECT paid_amount::int FROM public.invoices WHERE id=$2) moi,
      (SELECT count(*)::int FROM app_private.contract_receipts WHERE contract_id=$3) nhom,
      (SELECT count(*)::int FROM app_private.receipt_parts x JOIN app_private.contract_receipts r
         ON r.id=x.receipt_id WHERE r.contract_id=$3) so_to`,[fixture.a,fixture.b,fixture.ct]);
    const soDu = async () => Number((await one('SELECT coalesce(sum(signed_amount),0) t FROM public.income_expense_posting_lines WHERE account_id=$1',[SO_A])).t);
    await test({...fixture, ask, one, state, soDu});
  } finally { await cli.query('ROLLBACK'); cli.release(); }
}

it.each([1,2,3])('v%i đủ T11 của hai hợp đồng chỉ thu hai tờ T11, cả khi tắt và bật', async version => {
  for (const enabled of [false,true]) {
    const khac = await cap({cu:900000,moi:800000,phong:PHONG_B});
    await phien(version, async ({a,ask,state,one,soDu}) => {
      const truoc = await soDu();
      const items = [[a],[khac.a,undefined,PHONG_B]];
      const preview = await ask(items);
      expect(preview.preview.items.map(i=>i.amount)).toEqual(['1973000','900000']);
      expect(await ask(items,preview)).toMatchObject({kind:'applied',result:{applied:'2873000'}});
      expect(await soDu()-truoc).toBe(2873000);
      expect(await state()).toMatchObject({cu:1973000,moi:0});
      expect(await one('SELECT (SELECT paid_amount::int FROM public.invoices WHERE id=$1) cu, (SELECT paid_amount::int FROM public.invoices WHERE id=$2) moi',
        [khac.a,khac.b])).toEqual({cu:900000,moi:0});
    },enabled);
  }
});

it.each([1,2,3])('v%i đủ T11 không thu luôn T12 khi bỏ trống số tiền', version =>
  phien(version, async ({a,ask,state,soDu}) => {
    const truoc = await soDu();
    const items = [[a]];
    const preview = await ask(items,undefined,true);
    expect(preview.preview.items[0]).toMatchObject({amount:'1973000',remainingAfter:'3967000'});
    expect(await ask(items,preview,true)).toMatchObject({kind:'applied',result:{applied:'1973000'}});
    expect(await soDu()-truoc).toBe(1973000);
    expect(await state()).toEqual({cu:1973000,moi:0,nhom:1,so_to:1});
  }));

it.each([1,2,3])('v%i đủ T12 chỉ thu số nợ T12 nhưng trừ T11 trước', version =>
  phien(version, async ({b,ask,state,soDu}) => {
    const truoc = await soDu();
    const items = [[b]];
    const preview = await ask(items,undefined,true);
    expect(preview.preview.items[0]).toMatchObject({amount:'3967000',remainingAfter:'1973000'});
    expect(await ask(items,preview,true)).toMatchObject({kind:'applied',result:{applied:'3967000'}});
    expect(await soDu()-truoc).toBe(3967000);
    expect(await state()).toEqual({cu:1973000,moi:1994000,nhom:1,so_to:2});
  }));

it.each([1,2,3])('v%i nợ T11 đã chuyển hết sang T12 thì từ chối tờ lẻ và loại đúng dòng trong lô', async version => {
  for (const enabled of [false,true]) {
    const khac = await cap({cu:900000,moi:800000,phong:PHONG_B});
    await phien(version, async ({a,b,ask,state,one,soDu}) => {
      const truoc = await soDu();
      await gieo('UPDATE public.invoices SET previous_debt=1973000,previous_debt_sources=$2::jsonb,total_amount=5940000 WHERE id=$1',
        [b,JSON.stringify([{type:'invoice',id:a,amount:1973000}])]);
      expect(await ask([[a]],undefined,true)).toMatchObject({kind:'rejected',reason:'debt_carried'});
      const chung = await ask([[a],[b]]);
      expect(chung.preview.excluded).toHaveLength(1);
      expect(chung.preview.items.map(i=>i.amount)).toEqual(['5940000']);
      const items = [[a,null],[khac.a,undefined,PHONG_B]];
      const preview = await ask(items);
      expect(preview.preview.excluded).toHaveLength(1);
      expect(preview.preview.excluded[0]).toContain('nợ kỳ này đã cộng vào hoá đơn kỳ sau');
      expect(preview.preview.items.map(i=>i.amount)).toEqual(['900000']);
      expect(await ask(items,preview)).toMatchObject({kind:'applied',result:{applied:'900000'}});
      expect(await soDu()-truoc).toBe(900000);
      expect(await state()).toEqual({cu:0,moi:0,nhom:0,so_to:0});
      expect(await one('SELECT paid_amount::int paid FROM public.invoices WHERE id=$1',[khac.a])).toEqual({paid:900000});
    },enabled);
  }
});

it.each([1,2,3])('v%i gộp hai dòng cùng hợp đồng thành một lần thu, chia đúng hai tháng', version =>
  phien(version, async ({a,b,ask,state}) => {
    const items = [[a,1973000],[b,3967000]];
    const preview = await ask(items);
    expect(preview).toMatchObject({kind:'preview'});
    expect(preview.resolved.items).toHaveLength(2);
    expect(preview.preview.items).toHaveLength(1);
    expect(preview.preview.items[0]).toMatchObject({amount:'5940000',remainingAfter:'0'});
    expect(preview.preview.items[0].text).toMatch(/2026-11.*2026-12/);
    expect(await state()).toEqual({cu:0,moi:0,nhom:0,so_to:0});
    const done = await ask(items,preview);
    expect(done).toMatchObject({kind:'applied',result:{applied:'5940000'}});
    expect(done.result.invoices).toHaveLength(1);
    expect(done.result.invoices[0].remainingAfter).toBe('0');
    expect(await state()).toEqual({cu:1973000,moi:3967000,nhom:1,so_to:2});
  }));

it.each([1,2,3])('v%i thu vào tờ cũ khi bấm tờ mới rồi nhắc trùng theo đúng tổng nhóm', version =>
  phien(version, async ({b,ask,state}) => {
    const items = [[b,500000]];
    const preview = await ask(items,undefined,true);
    expect(preview).toMatchObject({kind:'preview'});
    expect(preview.warnings.join(' ')).not.toContain('THU TRÙNG');
    expect(await ask(items,preview,true)).toMatchObject({kind:'applied'});
    expect(await state()).toEqual({cu:500000,moi:0,nhom:1,so_to:1});
    const again = await ask(items,undefined,true);
    expect(again.warnings.join(' ')).toMatch(/hợp đồng này.*THU TRÙNG/);
    expect(await state()).toEqual({cu:500000,moi:0,nhom:1,so_to:1});
  }));

it.each([1,2,3])('v%i nhắc trùng từng dòng khi tổng nhóm mới khác lần thu cũ', version =>
  phien(version, async ({a,b,ask,state}) => {
    const first = [[a,420000]];
    expect(await ask(first,await ask(first,undefined,true),true)).toMatchObject({kind:'applied'});
    for (const rows of [[[a,420000],[b,230000]], [[a,230000],[b,420000]]]) {
      const next = await ask(rows);
      expect(next).toMatchObject({kind:'preview'});
      expect(next.warnings.join(' ')).toMatch(/hợp đồng này.*THU TRÙNG/);
    }
    const other = await ask([[a,210000],[b,230000]]);
    expect(other.warnings.join(' ')).not.toContain('THU TRÙNG');
    expect(await state()).toEqual({cu:420000,moi:0,nhom:1,so_to:1});
  }));

it('lần thu lẻ khi tắt chỉ nhắc cùng hợp đồng khi bật, hết nhắc sau khi lùi', async () => {
  const other = await cap();
  await phien(3, async ({a,b,ask,state,one}) => {
    const items = [[a,360000]];
    expect(await ask(items,await ask(items,undefined,true),true)).toMatchObject({kind:'applied'});
    expect(await state()).toEqual({cu:360000,moi:0,nhom:0,so_to:0});
    await bat(true);
    const warning = async invoice => {
      const next = await ask([[invoice,360000]],undefined,true);
      expect(next).toMatchObject({kind:'preview'});
      return next.warnings.join(' ');
    };
    expect(await warning(b)).toMatch(/hợp đồng này.*THU TRÙNG/);
    expect(await warning(other.b)).not.toContain('THU TRÙNG');
    await one("SELECT public.reverse_invoice_collection_v5(id,$2,'Thu nhầm','reverse-bot-legacy') FROM public.invoice_payment_collections WHERE invoice_id=$1 AND status='ACTIVE'",[a,homNay()]);
    expect(await state()).toEqual({cu:0,moi:0,nhom:0,so_to:0});
    expect(await warning(b)).not.toContain('THU TRÙNG');
  },false);
});

it('tổng nhóm khác số lẻ của tờ, quá 30 phút hoặc đã hoàn tác thì không nhắc trùng', () =>
  phien(3, async ({a,b,ct,ask,one}) => {
    const items = [[b,1000000],[a,1500000]];
    const preview = await ask(items);
    expect(await ask(items,preview)).toMatchObject({kind:'applied',result:{applied:'2500000'}});
    const warning = async amount => {
      const next = await ask([[b,amount]],undefined,true);
      expect(next).toMatchObject({kind:'preview'});
      return next.warnings.join(' ');
    };
    expect(await warning(527000)).not.toContain('THU TRÙNG');
    expect(await warning(2500000)).toContain('THU TRÙNG');
    await one("UPDATE app_private.contract_receipts SET created_at=now()-interval '30 minutes 1 second' WHERE contract_id=$1",[ct]);
    expect(await warning(2500000)).not.toContain('THU TRÙNG');
    await one("UPDATE app_private.contract_receipts SET created_at=now() WHERE contract_id=$1",[ct]);
    await one(`SELECT public.reverse_invoice_collection_v5(x.collection_id,$2,'Khách chuyển nhầm','reverse-bot-01')
      FROM app_private.receipt_parts x JOIN app_private.contract_receipts r ON r.id=x.receipt_id
      WHERE r.contract_id=$1 AND x.seq=1`,[ct,homNay()]);
    expect(await warning(2500000)).not.toContain('THU TRÙNG');
  }));

it('không nhập số thì mỗi tháng chỉ tính một lần, đổi một dòng sau xem trước phải dừng', () =>
  phien(3, async ({a,b,ask,state}) => {
    const defaults = await ask([[a],[b]]);
    expect(defaults.preview.items[0].amount).toBe('5940000');
    const preview = await ask([[a,500000],[b,1500000]]);
    expect(await ask([[a,600000],[b,1400000]],preview)).toMatchObject({kind:'rejected',reason:'state_changed'});
    expect(await state()).toEqual({cu:0,moi:0,nhom:0,so_to:0});
  }));

it('tắt công tắc thì vẫn thu riêng từng tờ như cũ', () =>
  phien(3, async ({a,b,ask,state}) => {
    const items = [[a,1973000],[b,3967000]];
    const preview = await ask(items);
    expect(preview.preview.items).toHaveLength(2);
    expect(await ask(items,preview)).toMatchObject({kind:'applied',result:{applied:'5940000'}});
    expect(await state()).toEqual({cu:1973000,moi:3967000,nhom:0,so_to:0});
  },false));

it('hai hợp đồng cùng phòng xen kẽ nhau chỉ gộp các dòng thuộc cùng hợp đồng', async () => {
  const khac = await cap();
  await phien(3, async ({a,b,ask,state,one}) => {
    const items = [[b,350000],[khac.b,200000],[a,150000]];
    const preview = await ask(items);
    expect(preview).toMatchObject({kind:'preview'});
    expect(preview.preview.items.map(i=>i.amount)).toEqual(['500000','200000']);
    expect(await ask(items,preview)).toMatchObject({kind:'applied',result:{applied:'700000'}});
    expect(await state()).toEqual({cu:500000,moi:0,nhom:1,so_to:1});
    expect(await one('SELECT paid_amount::int paid FROM public.invoices WHERE id=$1',[khac.a])).toEqual({paid:200000});
    const again = await ask([[khac.b,500000]],undefined,true);
    expect(again.warnings.join(' ')).not.toContain('THU TRÙNG');
  });
});

it('không được lấy dòng dương bù dòng âm hoặc bằng không', () =>
  phien(3, async ({a,b,ask,state}) => {
    for (const invalid of [-1000,0]) {
      expect(await ask([[a,500000],[b,invalid]])).toMatchObject({kind:'rejected',reason:'amount_out_of_range'});
    }
    expect(await state()).toEqual({cu:0,moi:0,nhom:0,so_to:0});
  }));

it('chỉ đường gọi nội bộ của Bot được dùng hai hàm trợ giúp', async () => {
  const {rows}=await n.pool.query(`SELECT rol,fn FROM unnest(ARRAY['anon','authenticated','service_role']) rol
    CROSS JOIN unnest(ARRAY['app_private.bot_contract_groups_v1(uuid,jsonb,jsonb)',
      'app_private.bot_contract_warnings_v1(jsonb)']) fn
    WHERE has_function_privilege(rol, fn, 'EXECUTE')`);
  expect(rows).toEqual([]);
});
