// Bảng kê phiếu chi Zalo, Đợt 3 (05/12/2026): lệnh chờ xác nhận, bản xem trước, lời xác nhận «ok» do worker ghi nhận, nghi trùng theo toà,
// ngày lập / kỳ "đã nói" (phủ định, "ký", năm, 12 tháng) và dữ kiện khoá today (20261205093000_hermes_statement_confirm_v1). Chạy trên SQL thật
// của các migration bảng kê (PostgreSQL tạm), cùng khuôn với expense-statement-sql.test.mjs; file đó giữ kỳ vọng của thân Đợt 2.
import test from 'node:test';
import assert from 'node:assert/strict';
import { expenseSetup, file, binding, ORG, USER, BUILDING, OTHER_BUILDING, STRANGER, uid } from './expense-write-fixture.mjs';
import { FOREIGN } from './finance-fixture.mjs';
import { ACCOUNT, INSTANCE, GENERATION } from '../hermes-zalo-router/private-command-fixture.mjs';
import { actionFacts, rejectedDetail } from './broker.mjs';
import { statementPreview } from './expense-statement-receipt.mjs';
import { isStatementConfirmation } from '../../worker/lib/hermes-native-statement.js';

const action = 'expense.statement_create';
const grants = ['income_expenses.add_photo', 'income_expenses.statement_create'];
const media = ['a', 'b'].map((c, i) => ({ sha256: c.repeat(64), mime: i ? 'image/png' : 'image/jpeg', bytes: 1500 + i }));
const photos = media.map((p, i) => ({ ...p, photoRef: 'zimg_' + ['c', 'd'][i].repeat(32) }));
const stage = uid(590);
const directText = 'Tạo tất cả phiếu chi theo bảng kê, gắn cả hai ảnh';
const looseText = 'tạo phiếu chi theo ảnh nha';
const sourceRpc = 'SELECT public.hermes_zalo_expense_statement_order_v1($1,$2,$3,$4,$5,$6,$7,$8::jsonb) result';
const draftRpc = 'SELECT public.hermes_zalo_expense_statement_draft_v1($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb) result';
const consentRpc = 'SELECT public.hermes_zalo_expense_statement_consent_v1($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) result';
const storeRpc = 'SELECT app_private.hermes_store_bind_expense_statement_v1($1) result';
const writeRpc = 'SELECT public.hermes_expense_statement_v1($1,$2,$3,$4,$5,$6,$7,$8,$9) result';
const draftSig = 'public.hermes_zalo_expense_statement_draft_v1(uuid,uuid,uuid,text,text,bigint,text,jsonb,jsonb)';
const consentSig = 'public.hermes_zalo_expense_statement_consent_v1(uuid,uuid,uuid,text,text,bigint,text,bigint,bigint,bigint)';
const path = (orderId, f) => USER + '/hermes-' + orderId + '-' + stage + '-' + f.sha256 + (f.mime === 'image/png' ? '.png' : '.jpg');
const build = (orderId, count = 3, override = {}) => {
  const items = Array.from({length: count}, (_, i) => ({ sourceRow: i + 1, buildingName: 'toa a', roomName: 'P101',
    amount: 30000 + i, content: 'dịch vụ kiểm thử ' + i, category: 'Sửa chữa', ...override }));
  const expense = items.reduce((s, i) => s + i.amount, 0);
  return { orderId, items, photos, totals: { count, expense, offset: -1000, paid: expense - 1000 } };
};

test('Đợt 3: lệnh chờ xác nhận, bản xem trước, «ok» do worker ghi nhận, nghi trùng theo toà và ngày lập đã nói', { timeout: 240000 }, async t => {
  const { db, call, run, rollbackCase } = await expenseSetup(t);
  await db.exec(file('hermes_expense_create_30_v1'));
  await db.exec("CREATE SCHEMA storage; CREATE TABLE storage.objects(bucket_id text,name text,owner_id text,owner uuid,metadata jsonb,user_metadata jsonb,archived_at timestamptz,is_delete_marker boolean);");
  await db.exec("CREATE TABLE app_private.storage_object_links(bucket_id text,object_name text,organization_id uuid,owner_user_id uuid,derivation text);");
  await db.exec("CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT jsonb_build_object('session_id',current_setting('request.jwt.claim.session',true),'iss','https://example.supabase.co/auth/v1') $$;");
  await db.exec(file('hermes_expense_photo_write_v1')); await db.exec(file('hermes_voucher_photo_batch_v1'));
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
  for (const slug of ['hermes_zalo_expense_statement_v1', 'hermes_statement_dien_lanh_v1', 'hermes_statement_today_policy_v1', 'hermes_statement_confirm_v1']) {
    const sql = file(slug); await db.exec(sql); await db.exec(sql); // Áp hai lần: md5 ghim nhận thân của chính file.
  }
  for (const table of ['hermes_connections', 'hermes_org_policies']) {
    await db.query('UPDATE app_private.' + table + ' SET action_capabilities=action_capabilities||$1::text[]', [grants]);
  }
  const nowMs = async () => Number((await db.query('SELECT floor(extract(epoch FROM clock_timestamp())*1000)::bigint AS ms')).rows[0].ms);
  const heartbeat = () => db.exec('UPDATE public.zalo_worker_lease SET heartbeat_at=clock_timestamp()');
  const order = async (message = 'event1', custom = {}) => {
    await heartbeat();
    const a = { sender: '456', sent: await nowMs(), command: directText, images: media, ...custom };
    return call(sourceRpc, [ACCOUNT,INSTANCE,GENERATION,a.sender,message,a.sent,a.command,JSON.stringify(a.images)], { role: 'service_role' });
  };
  const draft = async (message = 'album1', custom = {}, options = { role: 'service_role' }) => {
    await heartbeat();
    const sent = custom.sent ?? await nowMs();
    const a = { sender: '456', text: looseText, images: media, messages: [{ messageId: message + '-text', sentAt: sent - 2000 }], generation: GENERATION, ...custom, sent };
    return call(draftRpc, [ACCOUNT,INSTANCE,a.generation,a.sender,message,a.sent,a.text,JSON.stringify(a.images),JSON.stringify(a.messages)], options);
  };
  const row = id => db.query('SELECT * FROM app_private.hermes_expense_statement_orders WHERE order_id=$1', [id]).then(r => r.rows[0]);
  const previewMs = async id => Number((await db.query('SELECT floor(extract(epoch FROM previewed_at)*1000)::bigint ms FROM app_private.hermes_expense_statement_orders WHERE order_id=$1', [id])).rows[0].ms);
  let seq = 0;
  // «ok» mặc định hợp lệ: gửi sau bản xem trước, tin bot gần nhất bắt đầu gửi đúng lúc bản xem trước, tin người dùng trước đó 10 giây trước.
  const consent = async (orderId, custom = {}, options = { role: 'service_role' }) => {
    await heartbeat();
    const p = orderId ? await previewMs(orderId) : await nowMs() - 60000;
    const a = { sender: '456', message: 'ok-msg-' + (++seq), sent: await nowMs() + 1, text: 'ok', reply: null, previous: p - 10000, outbound: p, generation: GENERATION, ...custom };
    return call(consentRpc, [ACCOUNT,INSTANCE,a.generation,a.sender,a.message,a.sent,a.text,a.reply,a.previous,a.outbound], options);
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
  const examine = () => db.query("SELECT id,user_id FROM public.income_expenses WHERE code LIKE 'PC2610%' ORDER BY code");
  const days = async () => (await db.query(`SELECT d::text today,to_char(m2,'YYYY-MM') m2,to_char(m2+14,'YYYY-MM-DD') m2d,to_char(m2+14,'DD/MM') m2dm,
    to_char(m2+15,'YYYY-MM-DD') m2next,to_char(date_trunc('month',d),'YYYY-MM') m0,to_char(d-1,'YYYY-MM-DD') yesterday,to_char(d-2,'YYYY-MM-DD') before,
    to_char(date_trunc('month',d)-interval '1 month','YYYY-MM') m1,to_char(d+1,'YYYY-MM-DD') tomorrow,to_char(d+1,'DD/MM') tomorrowdm,
    to_char(d+1-interval '1 year','YYYY-MM-DD') tomorrowlast,to_char(date_trunc('month',d)+interval '1 month','YYYY-MM') next,
    to_char(d-interval '13 months','YYYY-MM-DD') old,to_char(d-interval '13 months','YYYY-MM') oldm,
    to_char(make_date(y4,2,29),'YYYY-MM-DD') leap
    FROM (SELECT d,(date_trunc('month',d)-interval '2 month')::date m2,
      (SELECT max(g) FROM generate_series(extract(year FROM d)::int-8,extract(year FROM d)::int) g WHERE (g%4=0 AND g%100<>0) OR g%400=0) y4
      FROM (SELECT (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date d) x) y`)).rows[0];
  const dated = ids => db.query(`SELECT ie.voucher_date::text d FROM public.income_expenses ie WHERE ie.id=ANY($1::uuid[]) ORDER BY ie.code`, [ids]);
  const task = (title, fn) => t.test(title, () => rollbackCase(fn));

  await task('TC1 + TC8: lệnh đúng mẫu không nghi trùng ghi thẳng; kế hoạch có khoá "confirmed" / "consent" bị từ chối trước SQL ghi', async () => {
    const {orderId}=await order(); const p=build(orderId,3);
    for (const extra of [{confirmed:true},{consent:'ok'},{confirmMessageId:'m1'},{previewed:true}]) {
      assert.deepEqual(await bind({...p,...extra}),{outcome:'rejected',reason:'invalid_params'},JSON.stringify(extra));
    }
    assert.deepEqual(await bind({...p,items:p.items.map((r,i)=>i?r:{...r,confirmed:true})}),{outcome:'rejected',reason:'invalid_params'});
    const {grant}=await bind(p); await install(orderId);
    const out=await apply(p,grant); assert.equal(out.kind,'applied',JSON.stringify(out)); assert.equal(out.result.voucherCount,3);
    assert.equal((await row(orderId)).confirm_required,false);
  });

  await task('TC2 + TC4 + TC5: lệnh chờ xác nhận chỉ trả bản xem trước (ngày lập trong chữ hiện rõ); «ok» thật ghi đúng một lần, «ok» lặp lại không ghi trùng', async () => {
    const day=await days(); const [, m, d]=day.yesterday.split('-');
    const text=`lập giúp phiếu chi theo bảng kê này, hạng mục điện lạnh, kèm 2 hình, ngày lập ${d}/${m}`;
    const {orderId}=await draft('album-tc2',{text});
    assert.equal((await row(orderId)).confirm_required,true);
    assert.equal((await db.query('SELECT command_text t FROM app_private.hermes_expense_statement_events WHERE order_id=$1',[orderId])).rows[0].t,text);
    const p={...build(orderId,3),voucherDate:day.yesterday};
    const {grant}=await bind(p); await install(orderId);
    const first=await apply(p,grant);
    assert.equal(first.kind,'preview',JSON.stringify(first));
    assert.deepEqual(statementPreview(first.preview,p),first.preview,'khuôn bản xem trước khớp đúng bộ kiểm của broker');
    assert.deepEqual([first.preview.voucherCount,first.preview.voucherDate,first.preview.duplicates],[3,day.yesterday,[]]);
    assert.deepEqual(first.preview.totals,p.totals);
    assert.deepEqual(first.preview.rows.map(r=>[r.sourceRow,r.amount,r.content]),p.items.map(r=>[r.sourceRow,r.amount,r.content]));
    assert.ok(first.preview.rows.every(r=>r.building && r.cashbook && r.room && r.category===first.preview.rows[0].category),JSON.stringify(first.preview.rows));
    assert.match(first.preview.rows[0].category,/^s[uử]a ch[uữ]a$/i);
    assert.equal((await examine()).rows.length,0);
    // Gọi lại cùng kế hoạch khi chưa có «ok»: vẫn chỉ bản xem trước, giữ mốc.
    const at=(await row(orderId)).previewed_at;
    assert.deepEqual(await apply(p,grant),first); assert.deepEqual((await row(orderId)).previewed_at,at);
    assert.deepEqual(await consent(orderId),{orderId});
    const written=await apply(p,grant); assert.equal(written.kind,'applied',JSON.stringify(written));
    assert.equal(written.result.voucherCount,3);
    assert.deepEqual((await dated(written.result.vouchers.map(v=>v.voucherId))).rows.map(r=>r.d),Array(3).fill(day.yesterday));
    // «ok» lặp lại sau khi đã ghi: không còn lệnh chờ nào, gọi lại chỉ phát lại biên nhận.
    assert.equal(await consent(orderId),null);
    assert.deepEqual(await apply(p,grant),written);
    assert.equal((await examine()).rows.length,3);
  });

  await task('TC5: hai tin «ok» trước khi ghi đều được ghi vết nhưng bản xem trước giữ lời xác nhận đầu; chỉ ghi một lần', async () => {
    const {orderId}=await draft('album-tc5'); const p=build(orderId,2); const {grant}=await bind(p); await install(orderId);
    assert.equal((await apply(p,grant)).kind,'preview');
    assert.deepEqual(await consent(orderId,{message:'ok-first'}),{orderId});
    assert.deepEqual(await consent(orderId,{message:'ok-second',text:'Đồng ý!'}),{orderId});
    assert.deepEqual(await consent(orderId,{message:'ok-first',text:'oke'}),null,'cùng id tin nhưng nội dung khác ⇒ không nhận');
    assert.equal((await row(orderId)).consent_message,'ok-first');
    assert.equal((await db.query('SELECT count(*)::int n FROM app_private.hermes_expense_statement_consents WHERE order_id=$1',[orderId])).rows[0].n,2);
    const out=await apply(p,grant); assert.equal(out.kind,'applied');
    assert.deepEqual(await apply(p,grant),out); assert.equal((await examine()).rows.length,2);
  });

  await task('TC6: «ok» không có lệnh chờ, của người khác, kèm chữ, không phải tin kế tiếp, trả lời tin bot cũ hoặc quá 15 phút ⇒ không ghi', async () => {
    assert.equal(await consent(null),null,'không có lệnh chờ xác nhận');
    const {orderId}=await draft('album-tc6'); const p=build(orderId,2); const {grant}=await bind(p); await install(orderId);
    assert.equal(await consent(orderId),null,'lệnh chưa có bản xem trước');
    assert.equal((await apply(p,grant)).kind,'preview');
    const pm=await previewMs(orderId);
    for (const [label,custom] of [['người khác',{sender:'999'}],['chính tài khoản bot',{sender:'123'}],['kèm chữ',{text:'ok nhưng sửa dòng 2'}],
      ['câu hỏi',{text:'ok?'}],['hai lần ok',{text:'ok ok'}],['không phải tin kế tiếp',{previous:pm+1}],['bot chưa gửi gì sau bản xem trước',{outbound:pm-6000}],
      ['tin bot gửi sau tin ok',{outbound:Number.MAX_SAFE_INTEGER}],['trả lời vào tin bot cũ',{reply:pm-6000,outbound:null}],
      ['không có tin bot nào',{reply:null,outbound:null}],['gửi trước bản xem trước',{sent:pm}],['thế hệ worker khác',{generation:uid(511)}]]) {
      assert.equal(await consent(orderId,custom),null,label);
    }
    assert.equal((await row(orderId)).consent_message,null);
    await db.query("UPDATE app_private.hermes_expense_statement_orders SET previewed_at=previewed_at-interval '16 minutes' WHERE order_id=$1",[orderId]);
    assert.equal(await consent(orderId),null,'quá 15 phút sau bản xem trước');
    assert.equal((await apply(p,grant)).kind,'preview','bản xem trước cũ ⇒ xem trước lại');
    assert.equal((await examine()).rows.length,0);
    // Tin Trả lời vào tin bot gửi sau bản xem trước vẫn nhận dù người gửi đã nhắn tin khác.
    const fresh=await previewMs(orderId);
    assert.deepEqual(await consent(orderId,{reply:fresh+1,outbound:null,previous:fresh+5}),{orderId});
    assert.equal((await apply(p,grant)).kind,'applied');
  });

  await task('TC5 + TC6: tập xác nhận của SQL đúng bằng tập của worker (có / không dấu, hoa / thường, dấu chấm cuối)', async () => {
    const {orderId}=await draft('album-words'); const p=build(orderId,1); const {grant}=await bind(p);
    assert.equal((await apply(p,grant)).kind,'preview');
    const words=['ok','OK','Ok.','ok!!','oke','Oke!','okay','OKAY.','đồng ý','Đồng ý','ĐỒNG Ý!','dong y','xác nhận','Xác nhận.','xac nhan','ghi đi','Ghi đi!','lập đi','LẬP ĐI',
      ' ok ','ok nhé','okk','không ok','ok ok','được','đồng ý không','ok?','👍','xác  nhận lập','ghi đi rồi','o k'];
    const wrong=[];
    for (const text of words) {
      const sql=(await consent(orderId,{text}))!==null;
      if (sql!==isStatementConfirmation(text)) wrong.push(`${JSON.stringify(text)} sql=${sql} worker=${isStatementConfirmation(text)}`);
    }
    assert.deepEqual(wrong,[]);
    assert.equal(isStatementConfirmation('Đồng ý'),true); assert.equal(isStatementConfirmation('ok nhé'),false);
  });

  await task('TC7: kế hoạch đổi sau «ok» ⇒ không ghi, xem trước lại; «ok» cũ không theo sang kế hoạch mới; grant cũ hết hiệu lực', async () => {
    const {orderId}=await draft('album-tc7'); const p=build(orderId,2); const {grant}=await bind(p); await install(orderId);
    assert.equal((await apply(p,grant)).kind,'preview'); assert.deepEqual(await consent(orderId),{orderId});
    const changed={...p,items:p.items.map(r=>({...r,content:r.content+' (sửa)'}))};
    const again=await bind(changed); assert.notEqual(again.grant,grant); assert.equal(again.replay,false);
    assert.equal(await consent(orderId),null,'kế hoạch đang gắn khác kế hoạch đã xem ⇒ không nhận «ok»');
    assert.equal((await apply(p,grant)).reason,'not_allowed','grant cũ');
    const second=await apply(changed,again.grant);
    assert.equal(second.kind,'preview',JSON.stringify(second));
    assert.deepEqual(second.preview.rows.map(r=>r.content),changed.items.map(r=>r.content));
    const state=await row(orderId);
    assert.deepEqual([state.consent_message,state.consent_plan,state.consented_at],[null,null,null]);
    assert.equal((await examine()).rows.length,0);
    // Quay lại kế hoạch cũ cũng phải xem trước và xác nhận lại.
    const back=await bind(p); assert.equal((await apply(p,back.grant)).kind,'preview');
    assert.deepEqual(await consent(orderId),{orderId});
    assert.equal((await apply(p,back.grant)).kind,'applied'); assert.equal((await examine()).rows.length,2);
  });

  await task('TC8: chỉ worker (service_role) gọi được hai hàm lệnh chờ / xác nhận; model không có đường nào đổi trạng thái xác nhận', async () => {
    for (const sig of [draftSig,consentSig]) {
      for (const role of ['anon','authenticated','hermes_store_executor','service_role']) {
        const allowed=(await db.query('SELECT has_function_privilege($1,$2,$3) ok',[role,sig,'EXECUTE'])).rows[0].ok;
        assert.equal(allowed,role==='service_role',sig+' '+role);
      }
    }
    const {orderId}=await draft('album-tc8'); const p=build(orderId,1); const {grant}=await bind(p);
    assert.equal((await apply(p,grant)).kind,'preview');
    await assert.rejects(consent(orderId,{},{role:'authenticated'}),error=>error.code==='42501');
    await assert.rejects(consent(orderId,{},{role:'hermes_store_executor'}),error=>error.code==='42501');
    await assert.rejects(draft('album-tc8b',{},{role:'authenticated'}),error=>error.code==='42501');
    await assert.rejects(call("SELECT 1 result FROM app_private.hermes_expense_statement_orders WHERE order_id=$1",[orderId]),error=>error.code==='42501');
    await assert.rejects(call("UPDATE app_private.hermes_expense_statement_orders SET consented_at=now() RETURNING 1 result",[],{role:'hermes_store_executor'}),error=>error.code==='42501');
    // Bước ghi không nhận kết quả giải tên hay mốc từ người gọi; chưa có «ok» thì gọi bao nhiêu lần cũng chỉ là bản xem trước.
    assert.equal((await call(writeRpc,[binding,action,'auto',orderId,p,{items:[]},null,stage,grant])).reason,'invalid_params');
    assert.equal((await call(writeRpc,[binding,action,'apply',orderId,p,null,null,stage,grant])).reason,'invalid_params');
    for (let i=0;i<3;i+=1) assert.equal((await apply(p,grant)).kind,'preview');
    assert.equal((await row(orderId)).consented_at,null); assert.equal((await examine()).rows.length,0);
  });

  await task('TC11 + TC12 + TC13: nghi trùng xét phiếu của mọi người lập trong toà của người gửi, nêu mã + ngày lập trong bản xem trước, «ok» ghi cả dòng đó một lần', async () => {
    const {orderId}=await order('dup-direct'); const batch=build(orderId,5); const {grant}=await bind(batch); await install(orderId);
    const legacy={items:[{...batch.items[3]}]}; delete legacy.items[0].sourceRow;
    const prev=await run('expense.create','preview',uid(530),legacy);
    assert.equal((await run('expense.create','apply',uid(530),legacy,{resolved:prev.resolved,basis:prev.basis})).kind,'applied');
    const prior=(await db.query("SELECT id,code,voucher_date::text d FROM public.income_expenses WHERE code LIKE 'PC2610%'")).rows[0];
    // Phiếu cũ do NGƯỜI KHÁC lập trong cùng toà (trong phạm vi của người gửi).
    await db.query('UPDATE public.income_expenses SET user_id=$2 WHERE id=$1',[prior.id,STRANGER]);
    const probe=async (label,change)=>{
      await db.exec('SAVEPOINT probe');
      if (change) await db.query(change,[prior.id]);
      const out=await apply(batch,grant); const count=(await examine()).rows.length;
      await db.exec('ROLLBACK TO SAVEPOINT probe'); t.diagnostic(`${label}: ${out.kind} vouchers=${count}`);
      return [out,count];
    };
    for (const [label,change] of [['toà ngoài phạm vi lô (toà khác)',`UPDATE public.income_expenses SET building_id='${OTHER_BUILDING}',room_id=NULL WHERE id=$1`],
      ['công ty khác',`UPDATE public.income_expenses SET organization_id='${FOREIGN}' WHERE id=$1`],
      ['phiếu đã huỷ',"UPDATE public.income_expenses SET approval_status='CANCELLED' WHERE id=$1"],
      ['lập quá 60 ngày',"UPDATE public.income_expenses SET created_at=now()-interval '61 days' WHERE id=$1"]]) {
      const [out,count]=await probe(label,change);
      assert.deepEqual([out.kind,count],['applied',6],label);
    }
    const found=await apply(batch,grant);
    assert.equal(found.kind,'preview',JSON.stringify(found));
    assert.deepEqual(found.preview.duplicates,[{sourceRow:4,code:prior.code,voucherDate:prior.d}]);
    assert.deepEqual(statementPreview(found.preview,batch),found.preview);
    assert.ok(!JSON.stringify(found).includes(STRANGER),'không lộ người lập');
    assert.equal((await row(orderId)).confirm_required,true,'lệnh đúng mẫu gặp nghi trùng chuyển sang chờ xác nhận');
    assert.equal((await examine()).rows.length,1,'không «ok» thì không ghi');
    assert.equal((await apply(batch,grant)).kind,'preview');
    // Tập nghi trùng đổi sau «ok» (phiếu cũ bị huỷ) ⇒ xem trước lại, không ghi.
    await db.exec('SAVEPOINT changed');
    assert.deepEqual(await consent(orderId),{orderId});
    await db.query("UPDATE public.income_expenses SET approval_status='CANCELLED' WHERE id=$1",[prior.id]);
    const redo=await apply(batch,grant);
    assert.deepEqual([redo.kind,redo.preview?.duplicates],['preview',[]]); assert.equal((await examine()).rows.length,1);
    await db.exec('ROLLBACK TO SAVEPOINT changed');
    assert.deepEqual(await consent(orderId),{orderId});
    const written=await apply(batch,grant); assert.equal(written.kind,'applied',JSON.stringify(written));
    assert.deepEqual(written.result.vouchers.map(v=>v.sourceRow),[1,2,3,4,5]);
    assert.equal(await consent(orderId),null); assert.deepEqual(await apply(batch,grant),written);
    assert.equal((await examine()).rows.length,6);
  });

  await task('lệnh chờ xác nhận: chỉ người gửi đã ghép, đúng khuôn tin chữ; gửi lại cùng tin trả cùng lệnh; cặp ảnh của lệnh chưa ghi được làm mới, lệnh đã ghi thì không', async () => {
    const sent=await nowMs();
    for (const [label,custom] of [['người lạ',{sender:'999'}],['một ảnh',{images:[media[0]]}],['không tin chữ',{messages:[]}],
      ['tin chữ trùng neo',{messages:[{messageId:'bad-anchor',sentAt:sent}]}],['tin chữ lặp',{messages:[{messageId:'x1',sentAt:sent},{messageId:'x1',sentAt:sent}]}],
      ['tin chữ quá xa',{messages:[{messageId:'x2',sentAt:sent-400000}]}],['khoá lạ trong tin chữ',{messages:[{messageId:'x3',sentAt:sent,text:'a'}]}],
      ['chữ rỗng',{text:'   '}],['chữ quá dài',{text:'a'.repeat(2001)}],['thế hệ khác',{generation:uid(511)}],['quá 5 phút',{sent:sent-400000}]]) {
      const message=label==='tin chữ trùng neo'?'bad-anchor':'bad-'+label.length;
      assert.equal(await draft(message,custom),null,label);
    }
    const {orderId}=await draft('album-a',{sent});
    assert.deepEqual(await draft('album-a',{sent}),{orderId},'worker gửi lại đúng lệnh');
    assert.equal(await draft('album-a',{sent,text:'lập phiếu chi theo bảng kê khác'}),null,'cùng neo, chữ khác');
    // Lệnh chờ xác nhận của cùng cặp ảnh, chưa ghi, được làm mới khi có lệnh lỏng mới: xoá kế hoạch, bản xem trước, lời xác nhận.
    const p=build(orderId,1); const {grant}=await bind(p); assert.equal((await apply(p,grant)).kind,'preview');
    assert.deepEqual(await consent(orderId),{orderId});
    assert.deepEqual(await draft('album-b'),{orderId});
    const renewed=await row(orderId);
    assert.deepEqual([renewed.bound_params,renewed.preview_plan,renewed.consent_message,renewed.confirm_required],[null,null,null,true]);
    const fresh=await bind(p); assert.notEqual(fresh.grant,grant); await install(orderId);
    assert.equal((await apply(p,fresh.grant)).kind,'preview'); assert.deepEqual(await consent(orderId),{orderId});
    const written=await apply(p,fresh.grant); assert.equal(written.kind,'applied');
    assert.deepEqual(await draft('album-c'),{orderId}); const kept=await row(orderId);
    assert.ok(kept.bound_params!==null && kept.grant_key===fresh.grant && kept.consent_message!==null,'lệnh đã có biên nhận không bị làm mới');
    assert.deepEqual(await apply(p,fresh.grant),written);
    // Lệnh đúng mẫu (cặp ảnh khác) gặp chữ lỏng mới trước khi ghi ⇒ chờ xác nhận.
    const other=media.map(f=>({...f,sha256:f.sha256.replace(/^./,'e')}));
    const {orderId:direct}=await order('direct-x',{images:other}); assert.equal((await row(direct)).confirm_required,false);
    assert.deepEqual(await draft('album-x',{images:other}),{orderId:direct}); assert.equal((await row(direct)).confirm_required,true);
  });

  await task('TC14: ngày lập / kỳ đã nói — phủ định, "ký" không phải kỳ, 29/02 không lùi năm nhuận, lùi quá 12 tháng bị từ chối', async () => {
    const day=await days();
    const said=(text,date,period)=>db.query('SELECT app_private.hermes_statement_date_said_v1($1,$2::date,$3) ok',[text,date,period]).then(r=>r.rows[0].ok);
    const [y,m,d]=day.m2d.split('-'); const dm=`${d}/${m}`, D=day.m2d, P=day.m2;
    const [, ym, yd]=day.yesterday.split('-'); const ydm=`${yd}/${ym}`;
    const [oy, om, od]=day.old.split('-');
    const cases=[
      // Các ca của thân Đợt 2 (expense-statement-sql.test.mjs) giữ nguyên kết quả.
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
      ['ngày lập 31/02',D,null,false],[directText,day.today,null,false],[null,day.today,null,false],
      [`kỳ tháng ${+m}`,null,P,true],[`Lập theo bảng kê, kỳ tháng ${m},`,null,P,true],[`KỲ THÁNG ${+m}/${y}`,null,P,true],[`ky thang ${+m} nam ${y}`,null,P,true],
      [`tính vào tháng ${+m}`,null,P,true],[`ghi vào tháng ${m}`,null,P,true],[`thuộc tháng ${+m}`,null,P,true],[`kỳ ${m}/${y}`,null,P,true],
      ['tính vào tháng này',null,day.m0,true],['kỳ tháng trước',null,day.m1,true],[`ngày lập ${dm}, kỳ tháng ${+m}`,D,P,true],
      [`T${m}`,null,P,false],[`P.T${+m} toà A`,null,P,false],[`ký ${+m} phiếu chi`,null,P,false],[`tháng ${+m}`,null,P,false],[`${m}/${y}`,null,P,false],
      [`kỳ tháng ${m}/${+y-1}`,null,P,false],[`kỳ ${m}/${y.slice(2)}`,null,P,false],['tháng này',null,day.m0,false],[`kỳ tháng ${+day.next.slice(5)}`,null,day.next,false],
      ['không nói tháng',null,P,false],[`ngày lập ${dm}`,D,P,false],
      // 05/12/2026 (Đợt 3): phủ định / hoãn ngay trước cụm không tính; "đúng" không phải "đừng".
      [`không lập ngày ${dm}, lập hôm nay`,D,null,false],[`không lập ngày ${dm}, lập hôm nay`,day.today,null,false],[`đừng ghi ngày ${dm}`,D,null,false],
      [`ĐỪNG GHI NGÀY ${dm}`,D,null,false],[`ko lập ngày ${dm} nhé, ngày lập ${ydm}`,day.yesterday,null,true],[`không phải ngày lập ${dm}`,D,null,false],
      [`chưa lấy ngày ${dm}`,D,null,false],[`k cần ghi ngày ${dm}`,D,null,false],[`ghi đúng ngày lập ${dm}`,D,null,true],[`không, ngày lập ${dm}`,D,null,true],
      [`chưa tính vào tháng ${+m}`,null,P,false],[`không thuộc tháng ${+m}`,null,P,false],[`không phải kỳ tháng ${+m}`,null,P,false],
      // "ký" (ký tên) không phải "kỳ".
      [`ký tháng ${+m} rồi`,null,P,false],[`KÝ THÁNG ${+m}`,null,P,false],[`Ký tháng ${+m}, kỳ tháng ${+m}`,null,P,true],
      // Không ghi năm: năm gần nhất không ở tương lai, ngày không có trong năm đó không tính (không lùi về năm nhuận).
      ...(+day.leap.slice(0,4)<+day.today.slice(0,4)-1?[['ngày lập 29/02',day.leap,null,false]]:[]),['ngày lập 30/02',D,null,false],
      // Lùi quá 12 tháng (giờ Việt Nam) không tính dù câu có nói.
      [`ngày lập ${od}/${om}/${oy}`,day.old,null,false],[`kỳ tháng ${+om}/${oy}`,null,day.oldm,false]];
    const wrong=[];
    for (const [text,date,period,ok] of cases) if (await said(text,date,period)!==ok) wrong.push(`${text} | ${date} | ${period} ⇒ ${!ok}`);
    assert.deepEqual(wrong,[]);
    // Bind: lùi quá 12 tháng báo why='too_old' (câu riêng của broker), kể cả khi tin lệnh nói đúng ngày / kỳ đó.
    const refused=(field,why)=>({outcome:'rejected',reason:'invalid_params',facts:{field,why}});
    const {orderId}=await draft('album-old',{text:`lập phiếu chi theo bảng kê, ngày lập ${od}/${om}/${oy}, kỳ tháng ${+om}/${oy}`});
    const p=build(orderId,2);
    const tooOld=await bind({...p,voucherDate:day.old}); assert.deepEqual(tooOld,refused('voucherDate','too_old'));
    assert.match(rejectedDetail('invalid_params',undefined,actionFacts('invalid_params',tooOld.facts)),/^Ngày lập chung \(voucherDate\) lùi quá 12 tháng/);
    assert.deepEqual(await bind({...p,period:day.oldm}),refused('period','too_old'));
    // Lệnh chờ xác nhận được gắn lại kế hoạch khác; ngày đã nói trong chữ lỏng áp làm ngày chung.
    const {orderId:said2}=await draft('album-said',{text:`làm phiếu chi bảng kê tháng này giúp anh, ngày lập ${ydm}`,images:media.map(f=>({...f,sha256:f.sha256.replace(/^./,'f')}))});
    const q={...build(said2,1),photos:photos.map((f,i)=>({...f,sha256:media[i].sha256.replace(/^./,'f')}))};
    assert.deepEqual(await bind({...q,voucherDate:day.today}),refused('voucherDate','not_said'));
    const g=await bind({...q,voucherDate:day.yesterday}); assert.match(g.grant,/^[0-9a-f]{64}$/);
    const out=await apply({...q,voucherDate:day.yesterday},g.grant); assert.equal(out.kind,'preview'); assert.equal(out.preview.voucherDate,day.yesterday);
    const g2=await bind(q); assert.notEqual(g2.grant,g.grant,'lệnh chờ xác nhận gắn lại kế hoạch khác');
    assert.equal((await apply(q,g2.grant)).preview.voucherDate,day.today,'không nói ngày ⇒ hôm nay, vẫn hiện rõ trong bản xem trước');
  });

  await task('TC14: dữ kiện khoá nêu today=locked khi hôm nay dính BẤT KỲ khoá nào (sổ chốt tới hôm nay dù dòng bị khoá lợi nhuận tháng cũ)', async () => {
    const day=await days();
    await db.query('INSERT INTO public.profit_monthly VALUES($1,$2::date,now())',[BUILDING,day.m2+'-01']);
    const cashbook=(await db.query('SELECT id FROM public.accounts WHERE organization_id=$1 ORDER BY id LIMIT 1',[ORG])).rows[0].id;
    const facts=async date=>(await db.query("SELECT app_private.hermes_expense_lock_facts_v1($1::jsonb,NULL,'row',false) f",[JSON.stringify([{
      buildingId:BUILDING,buildingName:'Toà A',voucherDate:date,cashbookId:cashbook,cashbookName:'Tiền mặt',periodStart:date,periodEnd:date}])])).rows[0].f;
    const before=await facts(day.m2d);
    assert.deepEqual([before.lock,before.today],['profit',undefined],'hôm nay chưa dính khoá nào');
    assert.match(rejectedDetail('period_locked',undefined,actionFacts('period_locked',before)),/lập lại với ngày hôm nay/);
    await db.query("INSERT INTO app_private.cashbook_closures(cashbook_id,closed_through) VALUES($1,(now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date)",[cashbook]);
    const after=await facts(day.m2d);
    assert.deepEqual([after.lock,after.today],['profit','locked'],'dòng bị khoá lợi nhuận, hôm nay dính khoá sổ');
    const detail=rejectedDetail('period_locked',undefined,actionFacts('period_locked',after));
    assert.ok(!detail.includes('lập lại với ngày hôm nay'),detail); assert.match(detail,/Ngày hôm nay cũng đang bị khoá\./);
  });
});
