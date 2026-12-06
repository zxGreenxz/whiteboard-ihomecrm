import test from 'node:test';
import assert from 'node:assert/strict';
import { expenseSetup, file, binding, ORG, USER, CATEGORY, BUILDING, uid } from './expense-write-fixture.mjs';
import { SCOPE, RESTRICTED_CATEGORY } from './finance-fixture.mjs';
import { ACCOUNT, INSTANCE, GENERATION } from '../hermes-zalo-router/private-command-fixture.mjs';
import { isDienLanhText } from './expense-statement-input.mjs';
import { actionFacts, rejectedDetail } from './broker.mjs';

const action = 'expense.statement_create';
const grants = ['income_expenses.add_photo', 'income_expenses.statement_create'];
const media = ['a', 'b'].map((c, i) => ({ sha256: c.repeat(64), mime: i ? 'image/png' : 'image/jpeg', bytes: 1500 + i }));
const photos = media.map((p, i) => ({ ...p, photoRef: 'zimg_' + ['c', 'd'][i].repeat(32) }));
const stage = uid(590);
const sourceText = 'Tạo tất cả phiếu chi theo bảng kê, gắn cả hai ảnh';
const sourceRpc = 'SELECT public.hermes_zalo_expense_statement_order_v1($1,$2,$3,$4,$5,$6,$7,$8::jsonb) result';
const storeRpc = 'SELECT app_private.hermes_store_bind_expense_statement_v1($1) result';
const writeRpc = 'SELECT public.hermes_expense_statement_v1($1,$2,$3,$4,$5,$6,$7,$8,$9) result';
const setter = 'SELECT public.hermes_set_statement_service_category_v1($1,$2,$3) result';
const path = (orderId, f) => USER + '/hermes-' + orderId + '-' + stage + '-' + f.sha256 + (f.mime === 'image/png' ? '.png' : '.jpg');
const evidence = o => media.map(f => 'https://example.supabase.co/storage/v1/object/public/income-expense-attachments/' + path(o, f));
const build = (orderId, count = 22, override = {}) => {
  const items = Array.from({length: count}, (_, i) => ({ sourceRow: i + 1, buildingName: 'toa a', roomName: 'P101',
    amount: 30000 + i, content: 'dịch vụ kiểm thử ' + i, category: 'Sửa chữa', ...override }));
  const expense = items.reduce((s, i) => s + i.amount, 0);
  return { orderId, items, photos, totals: { count, expense, offset: -1000, paid: expense - 1000 } };
};

test('authorized Zalo batch, CRM records and attachment evidence share one transaction', { timeout: 180000 }, async t => {
  const { db, call, run, rollbackCase } = await expenseSetup(t);
  // Use the actual policy, binding, expense resolver and receipt SQL. Storage/auth/CRM are disposable ports.
  await db.exec(file('hermes_expense_create_30_v1'));
  await db.exec("CREATE SCHEMA storage; CREATE TABLE storage.objects(bucket_id text,name text,owner_id text,owner uuid,metadata jsonb,user_metadata jsonb,archived_at timestamptz,is_delete_marker boolean);");
  await db.exec("CREATE TABLE app_private.storage_object_links(bucket_id text,object_name text,organization_id uuid,owner_user_id uuid,derivation text);");
  await db.exec("CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT jsonb_build_object('session_id',current_setting('request.jwt.claim.session',true),'iss','https://example.supabase.co/auth/v1') $$;");
  await db.exec(file('hermes_expense_photo_write_v1')); await db.exec(file('hermes_voucher_photo_batch_v1'));
  // v9 picker and role catalog are external ports here. v10 computes the real three-way scope intersection.
  await db.exec(`CREATE FUNCTION app_private.authorize_tenant_action_v3(u uuid,o uuid,k text,b uuid,c uuid) RETURNS TABLE(allowed boolean)
      LANGUAGE sql AS $$ SELECT EXISTS(SELECT 1 FROM public.fixture_acl a WHERE a.permission=k AND a.allowed AND u=auth.uid() AND o='${ORG}'::uuid) $$;
    CREATE FUNCTION public.hermes_org_policy_options_v9(o uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT jsonb_build_object(
      'organizationId',o,'userId',auth.uid(),'choices',jsonb_build_object('action','[]'::jsonb)) $$;
    CREATE FUNCTION public.hermes_connection_options_v9(o uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT jsonb_build_object(
      'organizationId',o,'userId',auth.uid(),'authorizationVersion',1,'policyVersion',1,'enabled',true,'action','[]'::jsonb,'scopes','[]'::jsonb) $$;
    CREATE FUNCTION public.hermes_connection_context_v9(cid uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT jsonb_build_object(
      'organizationId',c.organization_id,'userId',auth.uid(),'authorizationVersion',1,'policyVersion',p.version,'scopeIds',c.scope_ids,
      'restrictions',jsonb_build_object('action',c.action_capabilities),'companyCeilings',jsonb_build_object('action',p.action_capabilities),
      'effective',jsonb_build_object('action','[]'::jsonb)) FROM app_private.hermes_connections c JOIN app_private.hermes_org_policies p ON p.organization_id=c.organization_id WHERE c.id=cid $$;`);
  const perm = file('authz_admin_write_rpcs').match(/create or replace function app_private\.require_perm_v1\([\s\S]*?\$fn\$;/i);
  assert.ok(perm); await db.exec(perm[0]);
  const sql = file('hermes_zalo_expense_statement_v1');
  await db.exec(sql); await db.exec(sql);
  // 04/12/2026: dòng bảng kê nhận hạng mục dịch vụ theo cùng định nghĩa "thiết bị điện lạnh" với gợi ý hạng mục (public.ie_dien_lanh_text_v1).
  const dienLanh = file('hermes_statement_dien_lanh_v1');
  await db.exec(dienLanh); await db.exec(dienLanh);
  // 04/12/2026: ngày lập mặc định hôm nay (ngày / kỳ chung chỉ khi tin lệnh nói rõ), khoá kỳ nêu theo dòng, chính sách hiệu lực, Điện lạnh mặc định.
  const today = file('hermes_statement_today_policy_v1');
  await db.exec(today); await db.exec(today);
  for (const table of ['hermes_connections', 'hermes_org_policies']) {
    await db.query('UPDATE app_private.' + table + ' SET action_capabilities=action_capabilities||$1::text[]', [grants]);
  }
  const nowMs = async () => Number((await db.query('SELECT floor(extract(epoch FROM clock_timestamp())*1000)::bigint AS ms')).rows[0].ms);
  const order = async (message = 'event1', custom = {}) => {
    await db.exec("UPDATE public.zalo_worker_lease SET heartbeat_at=clock_timestamp()");
    const args = { account: ACCOUNT, instance: INSTANCE, generation: GENERATION, sender: '456', message,
      sent: await nowMs(), command: sourceText, images: media, ...custom };
    return call(sourceRpc, [args.account,args.instance,args.generation,args.sender,args.message,args.sent,args.command,JSON.stringify(args.images)], { role: 'service_role' });
  };
  const bind = (p, b = binding) => call(storeRpc, [JSON.stringify({binding:b, requestId:p.orderId,params:p})], {role:'hermes_store_executor'});
  const apply = (p, grant, upload = stage) => call(writeRpc, [binding,action,'auto',p.orderId,p,null,null,upload,grant]);
  const install = async (orderId, fs = media) => {
    for (const f of fs) {
      const name = path(orderId, f);
      await db.query("INSERT INTO storage.objects(bucket_id,name,owner_id,metadata,user_metadata) VALUES('income-expense-attachments',$1,$2,$3,$4)", [name,USER,{size:f.bytes,mimetype:f.mime},{sha256:f.sha256}]);
      await db.query("INSERT INTO app_private.storage_object_links(bucket_id,object_name,owner_user_id,derivation) VALUES('income-expense-attachments',$1,$2,'QUARANTINE')", [name,USER]);
    }
  };
  const examine = () => db.query("SELECT id,attachments FROM public.income_expenses WHERE code LIKE 'PC2610%' ORDER BY code");
  const task = (title, fn) => t.test(title, () => rollbackCase(fn));

  await task('worker proof requires the bound peer, live generation, distinct images and company opt-in', async () => {
    for (const change of [{ sender:'123' },{ sender:'999' },{ generation:uid(511) },{ sent:1 },{ images:[media[0]] },{ images:[media[0],media[0]] }]) {
      assert.equal(await order('bad', change), null);
    }
    assert.equal((await db.query("SELECT has_function_privilege('authenticated','public.hermes_zalo_expense_statement_order_v1(uuid,uuid,uuid,text,text,bigint,text,jsonb)','EXECUTE') allowed")).rows[0].allowed, false);
    assert.equal((await db.query("SELECT has_schema_privilege('authenticated','app_private','USAGE') allowed")).rows[0].allowed, false);
    const {orderId} = await order();
    assert.equal((await order('resend')).orderId, orderId);
    await db.query("UPDATE app_private.hermes_org_policies SET action_capabilities=array_remove(action_capabilities,'income_expenses.statement_create')");
    assert.equal(await order('no-policy'), null);
  });
  await task('incorrect source row, totals, photo pair, connection and direct calls cannot create vouchers', async () => {
    const {orderId} = await order(); const p = build(orderId);
    assert.equal((await bind({...p, totals:{...p.totals,expense:p.totals.expense+1}})).reason, 'invalid_params');
    assert.equal((await bind({...p, items:p.items.toReversed()})).reason, 'invalid_params');
    assert.equal((await bind({...p, photos:[photos[0], {...photos[1], bytes:photos[1].bytes+1}]})).reason, 'evidence_required');
    assert.equal((await bind(p,{ ...binding,expectedEpoch:99 })).reason,'not_allowed');
    const {grant} = await bind(p);
    assert.equal((await bind({...p,items:p.items.map(i=>({...i,content:'changed'}))})).reason,'request_conflict');
    assert.equal((await apply(p,'0'.repeat(64))).reason,'not_allowed');
    assert.equal((await apply(build(orderId,31),grant)).reason,'invalid_params');
    assert.equal((await examine()).rows.length,0);
  });
  await task('a fresh album with reversed originals recovers the same receipt; the original provider event stays immutable', async () => {
    const sent = await nowMs();
    const {orderId} = await order('first-order',{sent,images:media.toReversed()});
    const p = build(orderId, 3); const {grant} = await bind({...p,photos:photos.toReversed()});
    await install(orderId);
    const first = await apply(p, grant);
    assert.equal(first.kind, 'applied');
    assert.equal(await order('first-order',{sent,images:media}), null);
    assert.deepEqual(await order('reordered-album',{images:media}),{orderId});
    assert.deepEqual(await bind(p),{grant,replay:true});
    assert.deepEqual(await apply({...p,photos:photos.toReversed()},grant),first);
    assert.deepEqual((await examine()).rows.map(r=>r.attachments),Array.from({length:3},()=>evidence(orderId)));
  });
  for (const count of [1,5,22,23,30]) {
    await task(count+' source rows have two unique originals each and grant replay returns the original IDs', async () => {
      const {orderId} = await order(); const p = build(orderId,count); const {grant} = await bind(p);
      await install(orderId);
      const out = await apply(p,grant);
      assert.equal(out.kind,'applied', JSON.stringify(out));
      assert.equal(out.result.voucherCount,count); assert.equal(out.result.photoCount,2); assert.deepEqual(out.result.totals,p.totals);
      const rows = (await examine()).rows;
      assert.equal(new Set(rows.map(x=>x.id)).size,count);
      assert.deepEqual(rows.map(x=>x.attachments),Array.from({length:count},()=>evidence(orderId)));
      assert.deepEqual(rows.map(x=>x.id),out.result.vouchers.map(x=>x.voucherId));
      await db.exec("DELETE FROM storage.objects; UPDATE app_private.hermes_expense_statement_orders SET expires_at=now()-interval '1 day'");
      const renewed = {...p, photos:photos.map((f,i)=>({...f,photoRef:'zimg_'+['e','f'][i].repeat(32)}))};
      assert.deepEqual(await bind(renewed),{grant,replay:true});
      assert.deepEqual(await apply(renewed,grant,uid(595)),out);
    });
  }
  await task('missing or cross-org second object never links the first; recovery stages the correct bytes once', async () => {
    const {orderId} = await order(); const p = build(orderId); const {grant} = await bind(p);
    await install(orderId,[media[0]]); assert.equal((await apply(p,grant)).reason,'evidence_required');
    assert.equal((await db.query('SELECT organization_id FROM app_private.storage_object_links')).rows[0].organization_id,null);
    await install(orderId,[media[1]]);
    const n = path(orderId,media[1]);
    await db.query('UPDATE app_private.storage_object_links SET organization_id=$1 WHERE object_name=$2',[uid(512),n]);
    assert.equal((await apply(p,grant)).reason,'evidence_required'); assert.equal((await examine()).rows.length,0);
    await db.query('UPDATE app_private.storage_object_links SET organization_id=NULL WHERE object_name=$1',[n]);
    assert.equal((await apply(p,grant)).kind,'applied');
  });
  await task('row 6 web failure rolls back earlier rows, receipt and media adoption', async () => {
    const {orderId} = await order(); const p = build(orderId); const {grant} = await bind(p); await install(orderId);
    await db.exec("CREATE FUNCTION public.fixture_abort_six() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.name='dịch vụ kiểm thử 5' THEN RAISE EXCEPTION 'web writer rejected row'; END IF; RETURN NEW; END $$; CREATE TRIGGER fixture_abort BEFORE INSERT ON public.income_expenses FOR EACH ROW EXECUTE FUNCTION public.fixture_abort_six()");
    const result=await apply(p,grant); assert.equal(result.kind,'rejected'); assert.equal(result.item,6);
    assert.equal((await examine()).rows.length,0);
    assert.equal((await db.query('SELECT count(*)::int n FROM app_private.hermes_action_receipts WHERE request_id=$1',[orderId])).rows[0].n,0);
    assert.equal((await db.query('SELECT count(*)::int n FROM app_private.storage_object_links WHERE organization_id IS NOT NULL')).rows[0].n,0);
    await db.exec('DROP TRIGGER fixture_abort ON public.income_expenses'); assert.equal((await apply(p,grant)).kind,'applied');
  });
  await task('a matching prior legacy voucher blocks the entire batch; a cancelled voucher can be re-entered', async () => {
    const {orderId}=await order(); const batch=build(orderId,5); const {grant}=await bind(batch); await install(orderId);
    const legacy={items:[{...batch.items[3]}]}; delete legacy.items[0].sourceRow;
    const preview=await run('expense.create','preview',uid(519),legacy);
    const written=await run('expense.create','apply',uid(519),legacy,{resolved:preview.resolved,basis:preview.basis});
    assert.equal(written.kind,'applied'); const first=(await examine()).rows[0];
    const found=await apply(batch,grant); assert.equal(found.kind,'needs_input'); assert.equal(found.field,'voucher');
    assert.ok(found.candidates[0].name.startsWith('PC')); assert.equal((await examine()).rows.length,1);
    await db.query("UPDATE public.income_expenses SET approval_status='CANCELLED' WHERE id=$1",[first.id]);
    assert.equal((await apply(batch,grant)).result.voucherCount,5);
  });
  // 05/12/2026 (review PR #583, chặn C1): ngày lập nay là hôm nay nên ngày phiếu / kỳ của phiếu cũ khác lần ghi lại; cửa chặn trùng xét phiếu
  // đang hiệu lực LẬP trong 60 ngày qua (created_at) cùng toà, phòng, sổ, số tiền, nội dung, hạng mục — không so ngày phiếu / kỳ.
  await task('a prior voucher created within 60 days blocks the batch whatever its voucher date; older or cancelled ones do not', async () => {
    const {orderId}=await order(); const batch=build(orderId,5); const {grant}=await bind(batch); await install(orderId);
    const legacy={items:[{...batch.items[3]}]}; delete legacy.items[0].sourceRow;
    const preview=await run('expense.create','preview',uid(520),legacy);
    assert.equal((await run('expense.create','apply',uid(520),legacy,{resolved:preview.resolved,basis:preview.basis})).kind,'applied');
    const prior=(await examine()).rows[0].id;
    const age=(days,status='UNAPPROVED')=>db.query(`UPDATE public.income_expenses SET created_at=now()-make_interval(days=>$2::int),
      voucher_date=((now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date-$2::int),approval_status=$3 WHERE id=$1`,[prior,days,status]);
    const outcome=async label=>{ await db.exec('SAVEPOINT c1'); const out=await apply(batch,grant);
      const count=(await examine()).rows.length; await db.exec('ROLLBACK TO SAVEPOINT c1'); t.diagnostic(`C1 ${label}: ${out.kind} ${out.field??''} vouchers=${count}`);
      return [out.kind,out.field,count]; };
    const blocked=['needs_input','voucher',1], written=['applied',undefined,6];
    await age(0); assert.deepEqual(await outcome('phiếu cũ hôm nay (đối chứng)'),blocked);
    await age(1); assert.deepEqual(await outcome('phiếu cũ hôm qua'),blocked);
    await age(35); assert.deepEqual(await outcome('phiếu cũ tháng trước (35 ngày)'),blocked);
    await age(61); assert.deepEqual(await outcome('phiếu cũ quá 60 ngày (61 ngày)'),written);
    await age(1,'CANCELLED'); assert.deepEqual(await outcome('phiếu cũ hôm qua đã huỷ'),written);
  });
  // 05/12/2026 (review PR #583, N1): mọi nhánh từ chối / hỏi lại TRƯỚC khi ghi đặt needs_resolution ⇒ lệnh mới kèm cùng hai ảnh làm mới được
  // lệnh. Bất biến: lô đã có biên nhận không bao giờ được gắn kế hoạch mới, kể cả khi cờ bị bật lại.
  await task('every refusal before writing lets a fresh command renew the batch; a written batch never takes another plan', async () => {
    const flag=async id=>(await db.query('SELECT needs_resolution n FROM app_private.hermes_expense_statement_orders WHERE order_id=$1',[id])).rows[0].n;
    const clear=id=>db.query('UPDATE app_private.hermes_expense_statement_orders SET needs_resolution=false WHERE order_id=$1',[id]);
    const {orderId}=await order('n1-0'); const p=build(orderId,3); const {grant}=await bind(p);
    const changed={...p,items:p.items.map(row=>({...row,content:row.content+' (sửa)'}))};
    // request_conflict của lô chưa ghi.
    assert.equal((await bind(changed)).reason,'request_conflict'); assert.equal(await flag(orderId),true);
    // Ảnh thiếu ở bước ghi (HP001 ⇒ evidence_required).
    await clear(orderId); assert.equal((await apply(p,grant)).reason,'evidence_required'); assert.equal(await flag(orderId),true);
    // Lõi giải từ chối (hạng mục luồng hệ thống ⇒ web_only), ở một lệnh khác với cặp ảnh khác.
    const otherMedia=media.map(f=>({...f,sha256:f.sha256.replace(/^./,'e')}));
    const {orderId:other}=await order('n1-1',{images:otherMedia});
    const flow=build(other,1,{content:'chi hoa hồng sale',category:'hoa hồng'}); flow.photos=photos.map((f,i)=>({...f,sha256:otherMedia[i].sha256}));
    const flowGrant=(await bind(flow)).grant; await install(other,otherMedia);
    assert.deepEqual(await apply(flow,flowGrant),{kind:'rejected',reason:'web_only'}); assert.equal(await flag(other),true);
    // Gửi lại lệnh kèm cùng hai ảnh ⇒ làm mới; kế hoạch mới bind được và ghi một lần.
    await install(orderId);
    assert.equal((await order('n1-2')).orderId,orderId);
    const fresh=await bind(changed); assert.notEqual(fresh.grant,grant);
    const written=await apply(changed,fresh.grant); assert.equal(written.kind,'applied',JSON.stringify(written));
    // Bất biến sau khi ghi: request_conflict không bật cờ; cờ bị bật tay cũng không làm mới lệnh có biên nhận.
    await clear(orderId);
    assert.equal((await bind(p)).reason,'request_conflict'); assert.equal(await flag(orderId),false);
    await db.query('UPDATE app_private.hermes_expense_statement_orders SET needs_resolution=true,expires_at=now()-interval \'1 day\' WHERE order_id=$1',[orderId]);
    const state=()=>db.query('SELECT bound_params b,grant_key g,needs_resolution n FROM app_private.hermes_expense_statement_orders WHERE order_id=$1',[orderId]).then(r=>r.rows[0]);
    const kept=await state();
    assert.equal((await order('n1-3',{command:'Lập lại, ngày lập hôm nay'})).orderId,orderId);
    assert.deepEqual(await state(),kept,'lệnh đã có biên nhận không được làm mới');
    assert.equal((await bind(p)).reason,'request_conflict');
    assert.deepEqual(await bind(changed),{grant:fresh.grant,replay:true});
    assert.deepEqual(await apply(changed,fresh.grant),written);
    assert.equal((await examine()).rows.length,3);
  });
  // 05/12/2026 (review PR #583, Nit 2 và 3): sổ chốt tới HÔM NAY ⇒ dữ kiện today='locked' và câu của broker không đưa lối ra "lập lại với ngày
  // hôm nay"; tên toà / sổ dài toàn emoji vẫn hợp khuôn broker (cắt theo ký tự ≤ 100 đơn vị UTF-16), không bao giờ thành backend_unavailable.
  await task('a cashbook closed through today offers no today exit; long emoji names are cut by character within the broker shape', async () => {
    await db.query("INSERT INTO app_private.cashbook_closures(cashbook_id,closed_through) SELECT id,(now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date FROM public.accounts WHERE organization_id=$1",[ORG]);
    const {orderId}=await order(); const p=build(orderId,3); const {grant}=await bind(p); await install(orderId);
    const out=await apply(p,grant);
    assert.equal(out.reason,'period_locked',JSON.stringify(out)); assert.equal(out.facts.lock,'cashbook'); assert.equal(out.facts.today,'locked');
    const detail=rejectedDetail('period_locked',undefined,actionFacts('period_locked',out.facts));
    assert.ok(detail.endsWith('Cách xử lý: nhờ người giữ sổ mở lại sổ quỹ.'),detail); assert.ok(!detail.includes('lập lại với ngày hôm nay'),detail);
    assert.equal((await examine()).rows.length,0); assert.equal(await (async()=>(await db.query('SELECT needs_resolution n FROM app_private.hermes_expense_statement_orders WHERE order_id=$1',[orderId])).rows[0].n)(),true);
    const day=(await db.query(`SELECT to_char(m2,'YYYY-MM') m2,to_char(m2+14,'YYYY-MM-DD') m2d,d::text today
      FROM (SELECT d,(date_trunc('month',d)-interval '2 month')::date m2 FROM (SELECT (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date d) x) y`)).rows[0];
    await db.query('INSERT INTO public.profit_monthly VALUES($1,$2::date,now())',[BUILDING,day.m2+'-01']);
    const facts=async (building,cashbook,date)=>(await db.query("SELECT app_private.hermes_expense_lock_facts_v1($1::jsonb,NULL,'row',false) f",[JSON.stringify([{
      buildingId:BUILDING,buildingName:building,voucherDate:date,cashbookId:(await db.query('SELECT id FROM public.accounts WHERE organization_id=$1 ORDER BY id LIMIT 1',[ORG])).rows[0].id,
      cashbookName:cashbook,periodStart:date,periodEnd:date}])])).rows[0].f;
    const emoji='🏢'.repeat(150), edge='A'.repeat(99)+'🏢tail';
    const profit=await facts(emoji,emoji,day.m2d);
    assert.equal(profit.building,'🏢'.repeat(50)); assert.ok(actionFacts('period_locked',profit),JSON.stringify(profit));
    assert.equal((await facts(edge,edge,day.m2d)).building,'A'.repeat(99));
    const book=await facts(emoji,edge,day.today);
    assert.deepEqual([book.lock,book.building,book.cashbook,book.today],['cashbook','🏢'.repeat(50),'A'.repeat(99),'locked']);
    assert.ok(actionFacts('period_locked',book),JSON.stringify(book));
    assert.equal((await facts('   ','\u0007',day.today)).building,'(chưa đặt tên)');
  });
  await task('an expired uncommitted grant and revoked opt-in deny all rows', async () => {
    const {orderId} = await order(); const p = build(orderId); const {grant}=await bind(p); await install(orderId);
    await db.exec("UPDATE app_private.hermes_expense_statement_orders SET expires_at=now()-interval '1 hour'");
    assert.equal((await apply(p,grant)).reason,'evidence_required');
    await db.exec("UPDATE app_private.hermes_org_policies SET action_capabilities=array_remove(action_capabilities,'income_expenses.add_photo')");
    assert.equal((await bind(p)).reason,'not_allowed');
    assert.equal((await examine()).rows.length,0);
  });
  await task('admin v10 exposes active expense choices, enforces CAS and requires users.edit', async () => {
    const read='SELECT public.hermes_org_policy_options_v10($1) result';
    await assert.rejects(call(read,[ORG]),e=>e.code==='42501');
    await assert.rejects(call(setter,[ORG,CATEGORY,null]),e=>e.code==='42501');
    await db.query("INSERT INTO public.fixture_acl(permission,building_ids) VALUES('users.edit',$1)",[[BUILDING]]);
    const data=await call(read,[ORG]);
    assert.deepEqual(data.choices.action,['income_expenses.create',...grants]);
    assert.equal(data.statementServiceCategory.categoryId,null);
    assert.ok(data.statementServiceCategory.choices.some(x=>x.id===CATEGORY));
    assert.ok(!data.statementServiceCategory.choices.some(x=>x.id===RESTRICTED_CATEGORY));
    await assert.rejects(call(setter,[ORG,RESTRICTED_CATEGORY,null]),e=>e.code==='22023');
    assert.deepEqual(await call(setter,[ORG,CATEGORY,null]),{categoryId:CATEGORY});
    await assert.rejects(call(setter,[ORG,null,null]),e=>e.code==='PT409');
    assert.equal((await call(read,[ORG])).statementServiceCategory.categoryId,CATEGORY);
    assert.deepEqual(await call(setter,[ORG,null,CATEGORY]),{categoryId:null});
    const options='SELECT public.hermes_connection_options_v10($1) result', context='SELECT public.hermes_connection_context_v10($1) result';
    assert.deepEqual((await call(options,[ORG])).action,['income_expenses.create',...grants]);
    assert.deepEqual((await call(options,[ORG])).scopes.map(x=>x.scopeId),[SCOPE]);
    assert.deepEqual((await call(context,[binding.connectionId])).effective.action,['income_expenses.create',...grants]);
    await db.exec("UPDATE public.fixture_acl SET allowed=false WHERE permission='income_expenses.view'");
    assert.deepEqual((await call(options,[ORG])).action,[]);
    assert.deepEqual((await call(context,[binding.connectionId])).effective.action,[]);
  });
  await task('maintenance uses the configured category for an omitted label and the generic literal Điện máy', async () => {
    const {orderId}=await order(); const p=build(orderId,2,{content:'Vệ sinh máy lạnh và sửa máy giặt'});
    delete p.items[0].category; p.items[1].category='ĐIỆN MÁY'; const {grant}=await bind(p); await install(orderId);
    assert.equal((await apply(p,grant)).kind,'needs_input');
    await db.query('INSERT INTO app_private.hermes_statement_service_categories VALUES($1,$2)',[ORG,CATEGORY]);
    const out=await apply(p,grant); assert.equal(out.kind,'applied',JSON.stringify(out));
  });
  await task('purchase and explicit other labels never use the service default; a newly attested correction can recover an unresolved pair', async () => {
    const {orderId}=await order(); const p=build(orderId,2,{content:'Mua máy giặt mới',category:'Điện máy'});
    await db.query('INSERT INTO app_private.hermes_statement_service_categories VALUES($1,$2)',[ORG,CATEGORY]);
    const {grant}=await bind(p); await install(orderId);
    assert.equal((await apply(p,grant)).kind,'needs_input');
    assert.equal((await examine()).rows.length,0);
    p.items.forEach(row=>{row.category='Sửa chữa';});
    assert.equal((await bind(p)).reason,'request_conflict');
    assert.equal((await order('verified-new-command')).orderId,orderId);
    const replacement=await bind(p); assert.notEqual(replacement.grant,grant);
    assert.equal((await apply(p,grant)).reason,'not_allowed');
    assert.equal((await apply(p,replacement.grant)).kind,'applied');
  });
  // Owner rule of 04/12/2026: service, installation, gas and spare parts of an air conditioner, washing machine or refrigerator take the
  // configured service category even without a repair verb; a purchase without a named part and the appliance's utility bill do not.
  // A row such as "hoàn cọc khách trừ tiền lắp máy lạnh" cannot sit in this batch: public.hermes_expense_system_flow_v1 sends texts it
  // recognises as a system flow (tenant deposit, liquidation / refund to the tenant, commission, salary, profit share, internal transfer)
  // to their web screen as web_only before any category applies. Money-flow texts it does not recognise rely on ie_dien_lanh_text_v1.
  // Expected rows come from the JS mirror the broker uses, so the SQL context and isDienLanhText cannot drift apart.
  await task('the statement context and the broker mirror share one appliance definition for omitted and generic Điện máy labels', async () => {
    const service=['vệ sinh 2 máy giặt','vệ sinh máy giặt','vệ sinh máy lạnh','tháo - lắp máy lạnh','tháo - lắp máy lạnh - bảo hành - sạc gas',
      'làm lại block - thay nhớt - sạc gas - tháo lắp dời tủ','sửa board máy lạnh','xử lý máy lạnh kêu cót két mỡ bò','sửa tủ lạnh','vệ sinh tủ lạnh',
      'thay ron tủ lạnh','thay tụ máy giặt','sạc gas','mua ron tủ lạnh','ve sinh may lanh','vệ sinh may giat P.301'];
    const other=['mua máy lạnh','mua tủ lạnh','mua 2 máy giặt','bán máy giặt','bình gas','bếp gas','Nước Máy Giặt (tự động lập)','tủ quần áo','vệ sinh toà nhà',
      'tiền điện máy lạnh phòng 301','mua hai máy lạnh','mua remote máy lạnh','phí nước máy giặt','mua điều khiển máy lạnh'];
    assert.deepEqual([service.filter(x=>!isDienLanhText(x)),other.filter(isDienLanhText)],[[],[]]);
    const generic=uid(596);
    await db.query("INSERT INTO public.income_expense_types(id,organization_id,type,name) VALUES($1,$2,'expense','Điện máy')",[generic,ORG]);
    await db.query('INSERT INTO app_private.hermes_statement_service_categories VALUES($1,$2)',[ORG,CATEGORY]);
    const contents=[...service,...other];
    const {orderId}=await order(); const p=build(orderId,contents.length);
    // Service rows alternate between no label and the generic literal; every other row says "Điện máy", so only the definition decides.
    p.items.forEach((row,i)=>{ row.content=contents[i]; if(i<service.length && i%2===0) delete row.category; else row.category=i%3?'Điện máy':'ĐIỆN MÁY'; });
    const {grant}=await bind(p); await install(orderId);
    const out=await apply(p,grant); assert.equal(out.kind,'applied',JSON.stringify(out));
    const rows=(await db.query(`SELECT ie.name,it.income_expense_type_id type FROM public.income_expenses ie JOIN public.income_expense_items it ON it.income_expense_id=ie.id
      WHERE ie.code LIKE 'PC2610%' ORDER BY ie.code`)).rows;
    assert.deepEqual(rows.map(r=>[r.name,r.type]),contents.map(x=>[x,isDienLanhText(x)?CATEGORY:generic]));
  });
  await task('the appliance file re-applies only over the pinned statement context body', async () => {
    const body=dienLanh.match(/CREATE OR REPLACE FUNCTION app_private\.hermes_statement_context_v1\([\s\S]*?END \$fn\$;/);
    assert.ok(body); await db.exec(body[0].replace('-- 04/12/2026: cùng định nghĩa','-- sửa tay: cùng định nghĩa'));
    await db.exec('SAVEPOINT rerun');
    await assert.rejects(db.exec(dienLanh),error=>error.message==='hermes_statement_dien_lanh_body_drift');
    await db.exec('ROLLBACK TO SAVEPOINT rerun');
  });
  // 04/12/2026 (bot từng lấy ngày làm dịch vụ trên ảnh làm ngày phiếu và báo sai "kỳ tháng 11 đã chốt"). Ngày tính tương đối theo hôm nay giờ
  // Việt Nam: m2 = tháng trước nữa (đã chốt lợi nhuận trong ca cần), m0 = tháng này.
  const days = async () => (await db.query(`SELECT d::text today,to_char(m2,'YYYY-MM') m2,to_char(m2+14,'YYYY-MM-DD') m2d,to_char(m2+14,'DD/MM') m2dm,
    to_char(m2+15,'YYYY-MM-DD') m2next,to_char(date_trunc('month',d),'YYYY-MM') m0,to_char(d-1,'YYYY-MM-DD') yesterday,to_char(d-2,'YYYY-MM-DD') before,
    to_char(date_trunc('month',d)-interval '1 month','YYYY-MM') m1,to_char(d+1,'YYYY-MM-DD') tomorrow,to_char(d+1,'DD/MM') tomorrowdm,
    to_char(d+1-interval '1 year','YYYY-MM-DD') tomorrowlast,to_char(date_trunc('month',d)+interval '1 month','YYYY-MM') next
    FROM (SELECT d,(date_trunc('month',d)-interval '2 month')::date m2 FROM (SELECT (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date d) x) y`)).rows[0];
  const dated = ids => db.query(`SELECT ie.voucher_date::text d,it.start_date::text s,it.end_date::text e FROM public.income_expenses ie
    JOIN public.income_expense_items it ON it.income_expense_id=ie.id WHERE ie.id=ANY($1::uuid[]) ORDER BY ie.code`, [ids]);
  await task('rows without a date are dated today in Vietnam and counted in the current month; a per-row date or period is refused', async () => {
    const day = await days();
    const {orderId}=await order(); const p=build(orderId,5);
    for (const extra of [{voucherDate:day.today},{period:day.m0},{voucherDatePhrase:'hôm nay'}]) {
      assert.deepEqual(await bind({...p,items:p.items.map((row,i)=>i===2?{...row,...extra}:row)}),{outcome:'rejected',reason:'invalid_params'});
    }
    const {grant}=await bind(p); await install(orderId);
    const out=await apply(p,grant); assert.equal(out.kind,'applied',JSON.stringify(out));
    assert.deepEqual((await dated(out.result.vouchers.map(v=>v.voucherId))).rows,Array.from({length:5},()=>({d:day.today,s:day.today,e:day.today})));
    assert.ok(day.today.startsWith(day.m0));
  });
  // 05/12/2026 (review PR #583): ngày / kỳ chỉ "đã nói" khi đứng NGAY SAU cụm chỉ ý lập / ghi sổ; mỗi câu một ca, dương lẫn âm.
  await task('a table date is bound only after a voucher-date or period phrase of the latest command; service dates, rooms and counts do not count', async () => {
    const day = await days();
    const said=(text,date,period)=>db.query('SELECT app_private.hermes_statement_date_said_v1($1,$2::date,$3) ok',[text,date,period]).then(r=>r.rows[0].ok);
    const [y,m,d]=day.m2d.split('-'); const dm=`${d}/${m}`, D=day.m2d, P=day.m2;
    const cases=[
      [`ngày lập ${dm}`,D,null,true],[`Lập phiếu theo bảng kê, ngày lập ${dm}.`,D,null,true],[`NGÀY LẬP ${dm}/${y}`,D,null,true],
      [`ngay lap ${+d}-${+m}-${y%100}`,D,null,true],[`ngày lập mùng ${+d} tháng ${+m}`,D,null,true],[`lập ngày ${+d} tháng ${+m} năm ${y}`,D,null,true],
      [`Tạo phiếu chi, ngày phiếu: ${d}.${m}`,D,null,true],[`ngày lập phiếu ${dm}`,D,null,true],[`lập phiếu ngày ${dm}`,D,null,true],[`ngày chi ${dm}`,D,null,true],
      [`ngày hạch toán ${dm}`,D,null,true],[`ngày ghi sổ ${dm}`,D,null,true],[`ghi sổ ngày ${dm}`,D,null,true],[`ghi ngày ${dm}`,D,null,true],
      [`lấy ngày ${dm}, gắn cả hai ảnh`,D,null,true],[`ngày lập là ${dm}`,D,null,true],['ngày lập hôm qua',day.yesterday,null,true],
      ['Lập ngày hôm nay',day.today,null,true],['ghi ngày hôm kia',day.before,null,true],
      ...(day.tomorrowdm==='29/02'?[]:[[`ngày lập ${day.tomorrowdm}`,day.tomorrowlast,null,true]]),
      [`Vệ sinh máy lạnh ngày ${dm}`,D,null,false],[`phòng ${dm} toà A`,D,null,false],[`Lập phiếu theo bảng kê, ngày ${dm}`,D,null,false],[dm,D,null,false],
      [`ngày lập ${dm}/${+y-1}`,D,null,false],[`ngày lập ${dm}`,day.m2next,null,false],[`ngày lập ${dm}, ngày lập ${day.m2next.slice(8)}/${m}`,D,null,false],
      ['ngày lập 500.000đ',D,null,false],[`ngày lập PC${y.slice(2)}${m}001`,D,null,false],['ký 12 phiếu chi',D,null,false],['lập ngay 3 phiếu chi',D,null,false],
      ['lập với ngày hôm qua',day.yesterday,null,false],['lập ngày hôm qua',day.today,null,false],[`ngày lập ${day.tomorrowdm}`,day.tomorrow,null,false],
      ['ngày lập 31/02',D,null,false],[sourceText,day.today,null,false],[null,day.today,null,false],
      [`kỳ tháng ${+m}`,null,P,true],[`Lập theo bảng kê, kỳ tháng ${m},`,null,P,true],[`KỲ THÁNG ${+m}/${y}`,null,P,true],[`ky thang ${+m} nam ${y}`,null,P,true],
      [`tính vào tháng ${+m}`,null,P,true],[`ghi vào tháng ${m}`,null,P,true],[`thuộc tháng ${+m}`,null,P,true],[`kỳ ${m}/${y}`,null,P,true],
      ['tính vào tháng này',null,day.m0,true],['kỳ tháng trước',null,day.m1,true],[`ngày lập ${dm}, kỳ tháng ${+m}`,D,P,true],
      [`T${m}`,null,P,false],[`P.T${+m} toà A`,null,P,false],[`ký ${+m} phiếu chi`,null,P,false],[`tháng ${+m}`,null,P,false],[`${m}/${y}`,null,P,false],
      [`kỳ tháng ${m}/${+y-1}`,null,P,false],[`kỳ ${m}/${y.slice(2)}`,null,P,false],['tháng này',null,day.m0,false],[`kỳ tháng ${+day.next.slice(5)}`,null,day.next,false],
      ['không nói tháng',null,P,false],[`ngày lập ${dm}`,D,P,false]];
    const wrong=[];
    for (const [text,date,period,ok] of cases) if (await said(text,date,period)!==ok) wrong.push(`${text} | ${date} | ${period} ⇒ ${!ok}`);
    assert.deepEqual(wrong,[]);
    // Bind: báo đúng trường lỗi; ngày / kỳ sau hôm nay bị từ chối dù câu có nói; lô bị từ chối đặt needs_resolution.
    const flag=async id=>(await db.query('SELECT needs_resolution n FROM app_private.hermes_expense_statement_orders WHERE order_id=$1',[id])).rows[0].n;
    const refused=(field,why)=>({outcome:'rejected',reason:'invalid_params',facts:{field,why}});
    const {orderId}=await order('say0'); const p=build(orderId,2);
    assert.deepEqual(await bind({...p,voucherDate:day.today}),refused('voucherDate','not_said')); assert.equal(await flag(orderId),true);
    assert.deepEqual(await bind({...p,period:day.m0}),refused('period','not_said'));
    assert.equal((await order('say1',{command:`Lập phiếu theo bảng kê, ngày lập ${dm}`})).orderId,orderId);
    assert.deepEqual(await bind({...p,voucherDate:D,period:P}),refused('period','not_said'));
    assert.equal((await order('say2',{command:`ngày lập ${day.tomorrowdm}, kỳ tháng ${+day.next.slice(5)}`})).orderId,orderId);
    assert.deepEqual(await bind({...p,voucherDate:day.tomorrow}),refused('voucherDate','future'));
    assert.deepEqual(await bind({...p,period:day.next}),refused('period','future'));
    assert.equal((await order('say3',{command:`ngày lập ${dm}, kỳ tháng ${+m}`})).orderId,orderId);
    assert.match((await bind({...p,voucherDate:D,period:P})).grant,/^[0-9a-f]{64}$/);
  });
  await task('a said table date in a locked month is refused by source row; the same pair resent for today writes once', async () => {
    const day = await days();
    await db.query('INSERT INTO public.profit_monthly VALUES($1,$2::date,now())',[BUILDING,day.m2+'-01']);
    const {orderId}=await order('dated',{command:'Tạo phiếu chi theo bảng kê, gắn cả hai ảnh, ngày lập '+day.m2dm});
    const base=build(orderId,5); base.items.forEach((row,i)=>{row.sourceRow=[2,3,5,8,9][i];});
    const p={...base,voucherDate:day.m2d};
    const {grant}=await bind(p); await install(orderId);
    const refused=await apply(p,grant);
    assert.deepEqual(refused,{kind:'rejected',reason:'period_locked',facts:{lock:'profit',unit:'row',month:day.m2,building:refused.facts?.building,rows:'2-3, 5, 8-9'}});
    assert.match(refused.facts.building,/^To[aà] A$/i);
    assert.equal((await examine()).rows.length,0);
    // The bot cannot replace the bound plan on its own; a fresh command with the same pair can.
    assert.equal((await bind(base)).reason,'request_conflict');
    assert.equal((await order('resend-today',{command:'Lập lại các phiếu đó với ngày hôm nay'})).orderId,orderId);
    const again=await bind(base); assert.notEqual(again.grant,grant);
    const written=await apply(base,again.grant); assert.equal(written.kind,'applied',JSON.stringify(written));
    assert.deepEqual(written.result.vouchers.map(v=>v.sourceRow),[2,3,5,8,9]);
    assert.deepEqual((await dated(written.result.vouchers.map(v=>v.voucherId))).rows.map(r=>r.d),Array(5).fill(day.today));
    // Sending it again never writes twice.
    assert.equal((await order('resend-again',{command:'Lập lại các phiếu đó với ngày hôm nay'})).orderId,orderId);
    assert.deepEqual(await bind(base),{grant:again.grant,replay:true});
    assert.deepEqual(await apply(base,again.grant),written);
    assert.equal((await examine()).rows.length,5);
  });
  await task('a company without a Hermes policy row uses the effective policy; a connection without all three rights is denied', async () => {
    await db.query('DELETE FROM app_private.hermes_org_policies WHERE organization_id=$1',[ORG]);
    const {orderId}=await order('no-policy-row'); const p=build(orderId,2);
    const {grant}=await bind(p); await install(orderId);
    // Without a row the effective policy version is 0, which is what a live binding of such a company carries.
    const neutral={...binding,expectedPolicyVersion:0};
    const out=await call(writeRpc,[neutral,action,'auto',p.orderId,p,null,null,stage,grant]);
    assert.equal(out.kind,'applied',JSON.stringify(out));
    await db.query("UPDATE app_private.hermes_connections SET action_capabilities=array_remove(action_capabilities,'income_expenses.statement_create')");
    assert.equal(await order('connection-lacks'),null);
    assert.equal((await bind(p)).reason,'not_allowed');
  });
  await task('without a configured service category, appliance rows take the usable dien_lanh category; without one the batch asks', async () => {
    const {orderId}=await order(); const p=build(orderId,3);
    ['vệ sinh máy giặt','sửa tủ lạnh','sạc gas'].forEach((content,i)=>{ p.items[i].content=content; delete p.items[i].category; });
    const {grant}=await bind(p); await install(orderId);
    const asked=await apply(p,grant); assert.equal(asked.kind,'needs_input'); assert.equal(asked.field,'category');
    const cold=uid(597), hidden=uid(598);
    await db.query("INSERT INTO public.income_expense_types(id,organization_id,type,name,rule_key,sort_order,system_only) VALUES($1,$3,'expense','Điện lạnh cũ','dien_lanh',1,true),($2,$3,'expense','Điện lạnh','dien_lanh',40,false)",[hidden,cold,ORG]);
    const out=await apply(p,grant); assert.equal(out.kind,'applied',JSON.stringify(out));
    const types=(await db.query('SELECT it.income_expense_type_id t FROM public.income_expense_items it WHERE it.income_expense_id=ANY($1::uuid[])',[out.result.vouchers.map(v=>v.voucherId)])).rows;
    assert.deepEqual(types.map(r=>r.t),[cold,cold,cold]);
  });
});

test('inherited CRM registry projects statement capability without enrolling a company or expanding legacy connections', { timeout: 120000 }, async t => {
  const {db,call}=await expenseSetup(t);
  const inherited=file('hermes_inherit_crm_limits_v1');
  const from=inherited.indexOf('ALTER TABLE app_private.hermes_connections');
  const to=inherited.indexOf('CREATE OR REPLACE FUNCTION app_private.hermes_validate_exclusions_v2');
  assert.ok(from>=0 && to>from);
  // Exact production DDL and both trigger bodies. Registry writes drive projection.
  await db.exec(inherited.slice(from,to));
  const liveBinding=file('hermes_zalo_stable_binding_v1').match(/CREATE OR REPLACE FUNCTION app_private\.hermes_private_command_connection_v1\([\s\S]*?END \$\$;/i);
  assert.ok(liveBinding); await db.exec(liveBinding[0]);
  await db.exec(file('hermes_expense_create_30_v1'));
  await db.exec("CREATE SCHEMA storage; CREATE TABLE storage.objects(bucket_id text,name text,owner_id text,owner uuid,metadata jsonb,user_metadata jsonb,archived_at timestamptz,is_delete_marker boolean); CREATE TABLE app_private.storage_object_links(bucket_id text,object_name text,organization_id uuid,owner_user_id uuid,derivation text)");
  await db.exec(file('hermes_expense_photo_write_v1')); await db.exec(file('hermes_voucher_photo_batch_v1'));
  const legacy=uid(584);
  await db.query("INSERT INTO app_private.hermes_connections(id,assistant_id,organization_id,user_id,state,credential_ref,activation_operation_id,intent_digest,intent_expires_at,action_capabilities) SELECT $1,assistant_id,organization_id,user_id,'ACTIVE',credential_ref,$1,intent_digest,intent_expires_at,ARRAY['income_expenses.create','income_expenses.add_photo'] FROM app_private.hermes_connections WHERE id=$2",[legacy,binding.connectionId]);
  await db.query("UPDATE app_private.hermes_connections SET permission_mode='inherit_crm',scope_mode='unrestricted' WHERE id=$1",[binding.connectionId]);
  const connection=async id=>(await db.query('SELECT action_capabilities AS actions,epoch,credential_ref FROM app_private.hermes_connections WHERE id=$1',[id])).rows[0];
  const statement=grants[1];
  const before=await connection(binding.connectionId), legacyBefore=await connection(legacy);
  assert.ok(['income_expenses.create','income_expenses.add_photo'].every(k=>before.actions.includes(k)));
  assert.ok(!before.actions.includes(statement));
  await db.exec(file('hermes_zalo_expense_statement_v1'));
  const projected=await connection(binding.connectionId);
  assert.deepEqual(projected,{...before,actions:[...before.actions,statement].sort()});
  assert.deepEqual(await connection(legacy),legacyBefore);
  const workerOrder=async message=>{
    await db.exec('UPDATE public.zalo_worker_lease SET heartbeat_at=clock_timestamp()');
    const tick=Number((await db.query('SELECT floor(extract(epoch FROM clock_timestamp())*1000)::bigint ms')).rows[0].ms);
    return call(sourceRpc,[ACCOUNT,INSTANCE,GENERATION,'456',message,tick,sourceText,JSON.stringify(media)],{role:'service_role'});
  };
  // Cloned fixture already has the old creating right. Give the company its pre-existing
  // add-photo right, then test the separate opt-in exactly as a registry rollout sees it.
  await db.query('UPDATE app_private.hermes_org_policies SET action_capabilities=array_append(action_capabilities,$1) WHERE organization_id=$2',[grants[0],ORG]);
  assert.equal(await workerOrder('company-has-not-enabled'),null);
  await db.query('UPDATE app_private.hermes_org_policies SET action_capabilities=array_append(action_capabilities,$1) WHERE organization_id=$2',[statement,ORG]);
  const {orderId}=await workerOrder('company-enabled');
  const plan=build(orderId,1);
  const trustedBind=()=>call(storeRpc,[{binding,requestId:orderId,params:plan}],{role:'hermes_store_executor'});
  const {grant}=await trustedBind(); assert.match(grant,/^[0-9a-f]{64}$/);
  for(const blocked of [statement,grants[0],'income_expenses.create']) {
    await db.query('UPDATE app_private.hermes_connections SET excluded_action=ARRAY[$1::text] WHERE id=$2',[blocked,binding.connectionId]);
    const excluded=await connection(binding.connectionId);
    assert.ok(!excluded.actions.includes(blocked));
    assert.equal(excluded.epoch,before.epoch);
    assert.equal(await workerOrder('excluded-'+blocked.replaceAll('.','-')),null);
    assert.equal((await trustedBind()).reason,'not_allowed');
  }
  await db.query("UPDATE app_private.hermes_connections SET excluded_action='{}' WHERE id=$1",[binding.connectionId]);
  assert.deepEqual(await trustedBind(),{grant,replay:false});
  await db.query('UPDATE app_private.hermes_org_policies SET action_capabilities=array_remove(action_capabilities,$1) WHERE organization_id=$2',[statement,ORG]);
  assert.equal((await trustedBind()).reason,'not_allowed');
  assert.equal(await workerOrder('company-revoked'),null);
  assert.deepEqual(await connection(binding.connectionId),projected);
  assert.deepEqual(await connection(legacy),legacyBefore);
});
