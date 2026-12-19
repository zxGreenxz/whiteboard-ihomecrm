import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
const read = file => readFileSync(new URL(file, import.meta.url), 'utf8').replaceAll('\r', '');
const migration = name => read('../../supabase/migrations/' + name + '.sql');
const baseline = read('../../supabase/baseline/schema.sql');
const scope = migration('20260813100000_zalo_khu_rieng_theo_cong_ty');
const utility = migration('20260813120000_zalo_tien_ich_rpc');
const days = migration('20261218092724_lich_ngay_lam_va_cai_dat_cong_ty');
const resolve = migration('20261021132433_hermes_write_name_resolve_v1');
import { WEB_ACTIONS_SPEC } from '../../infra/hermes-broker/web-action-spec.mjs';
const web = read('../../supabase/migrations/20261219153054_hermes_web_actions_v1.sql');
const fn = (source,name,end='$$;') => block(source,'CREATE OR REPLACE FUNCTION ' + name, end);
const lookup = fn(web,'app_private.hermes_web_lookup_v1(', '$lookup$;');
const spec = WEB_ACTIONS_SPEC.find(d => d.id === 'chat_zalo.manage_templates');
const uuid = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const sql = s => s.replace(/@(\d+)/g, (_, i) => uuid(i));
function block(source, start, end) {
  const i = source.indexOf(start), j = source.indexOf(end, i);
  assert(i >= 0 && j > i, start);
  return source.slice(i,j + end.length) + '\n';
}
test('Private quick replies use the real Zalo save RPC, organization helper and audit triggers', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const exec = s => db.exec(sql(s));
  const row = async s => (await db.query(sql(s))).rows[0];
  const deny = (run,code='42501') => assert.rejects(run, { code });
  async function changed(s, run) {
    await exec('BEGIN;' + s);
    try { await run(); } finally { await exec('ROLLBACK'); }
  }
  await exec(read('fixtures/hermes-web/quick-fixture.sql') +
    block(baseline,'CREATE TABLE public.zalo_message_templates (','\n);') +
    block(baseline,'CREATE FUNCTION public.set_user_id_from_auth()', '$$;') +
    block(baseline,'CREATE FUNCTION public.update_updated_at_column()', '$$;') +
    block(baseline,'CREATE TRIGGER zalo_message_templates_set_user_id_audit ', ';') +
    block(baseline,'CREATE TRIGGER set_zalo_message_templates_updated_at ', ';') +
    fn(scope,'public.zalo_authorized_org_ids(') + fn(scope,'public.zalo_can(_action text, _org uuid)') +
    fn(scope,'app_private.autofill_org_zalo()', '$f$;') + fn(utility,'public.zalo_save_template(') +
    fn(days,'app_private.org_active_member_v1(', '$fn$;') + fn(resolve,'public.hermes_name_fold_v1(', '$fn$;') +
    read('fixtures/hermes-web/quick-data.sql') + fn(web,'app_private.hermes_next_directory_apply_v1(', '$next_directory$;') +
    block(web,'ALTER FUNCTION app_private.hermes_next_directory_apply_v1(', 'hermes_store_executor;') + lookup);
  const call = async (input,write=false,org=1,user=2,action=spec.id) =>
    (await db.query('SELECT app_private.hermes_next_directory_apply_v1($1,$2,$3::uuid[],$4,$5::jsonb,$6) r',
      [uuid(org),uuid(user),[],action,JSON.stringify(input),write])).rows[0].r;
  const find = async (search,org=1,user=2,field='id') =>
    (await db.query('SELECT app_private.hermes_web_lookup_v1($1,$2,$3::uuid[],$4,$5,$6) r',
      [uuid(org),uuid(user),[],spec.id,field,search])).rows[0].r;
  const create = {operation:'CREATE',title:'Xác nhận lịch',body:'Xin chào anh chị.'};
  const edit = {operation:'EDIT', id:uuid(10), isActive:false};
  const snapshot = async () => row('SELECT jsonb_agg(t ORDER BY t.id) AS s FROM zalo_message_templates t');
  const original = await snapshot();
  assert.equal(spec.id,'chat_zalo.manage_templates');
  assert.equal(spec.scope,'organization_scope');
  assert.deepEqual(Object.keys(spec.fields), ['operation','id','title','body','color','isActive']);
  await t.test('Lookup excludes bodies, cross-organization rows, ZNS, variables and partial numbers',async () => {
    assert.deepEqual(await find('bao phong 101'),[{id:uuid(10),title:'Báo tiền phòng 101 · Đang dùng'}]);
    assert.deepEqual(await find('1010'),[{id:uuid(11),title:'Báo tiền phòng 1010 · Tắt'}]);
    assert.equal((await find('bao')).length,2);
    assert.deepEqual(await find('private'),[]);
    await deny(() => find('bao',1,2,'body'),'22023');
    await deny(() => find(''),'22023');
    await deny(() => find('bao',1,3));
    await changed("INSERT INTO zalo_message_templates(user_id,organization_id,title,body) SELECT '@2','@1','Nhắc '||n,'test' FROM generate_series(1,10) n",
      async () => assert.equal((await find('nhac')).length,5));
  });
  await t.test('UI permission, active membership and both V3 checks are enforced independently', async () => {
    const cases = [
      "UPDATE organization_memberships SET status='INACTIVE' WHERE user_id='@2' AND organization_id='@1'",
      "UPDATE organization_memberships SET valid_to=now() WHERE organization_id='@1'",
      "UPDATE organization_memberships SET revoked_at=now() WHERE organization_id='@1'",
      ...['role','ui.view','ui.manage_templates','scope.chat_zalo.view','scope.chat_zalo.manage_templates','chat_zalo.view',spec.id]
        .map(k => "INSERT INTO denied VALUES('" + k + "')")
    ];
    for (const patch of cases) {
      for (const run of [()=>call(edit),()=>call(create,true),()=>call(edit,true),()=>find('bao')])
        await changed(patch, () => deny(run));
    }
    for (const run of [()=>call(create,true,9),()=>find('bao',9)])
      await changed("INSERT INTO denied VALUES('admin')", () => deny(run));
    await deny(()=>call(create,true,1,3));
    await deny(()=>call(create,true,3));
    for (const id of [12,13,14,99]) await deny(()=>call({...edit,id:uuid(id)},true));
  });
  await t.test('No deletion, send, ZNS, arbitrary payloads, empty values or silent no-ops', async () => {
    for (const input of [{...create,id:uuid(10)},{...create,title:' '},{...create,body:' '},
      {...create,title:'X'.repeat(101)},{...create,body:'X'.repeat(2001)},{...create,color:'#zzzzzz'},
      {...create,isActive:'false'},{...create,send:true},{...create,organizationId:uuid(9)},
      {...edit,operation:'DELETE'}, {...edit,operation:'SEND'}, {...edit,znsTemplateId:'id'},
      {operation:'EDIT', id:uuid(10)}, {...edit,id:null},{...edit,isActive:true},
      {operation:'CREATE',title:'Tên thiếu nội dung'}, {operation:'EDIT',title:'Tên thiếu mã'}])
      await deny(()=>call(input,true),'22023');
    await deny(()=>call(create,true,1,2,'chat_zalo.send'),'22023');
    await deny(()=>call({...create,title:'Bao tien phong 101'},true),'40001');
    assert.deepEqual(await snapshot(),original);
  });
  await t.test('Preview is read-only, contains no body or metadata, and tracks body-only edits',async () => {
    const c = await call(create), e = await call(edit);
    assert.equal(c.before,null);
    assert.equal(e.before.id,edit.id);
    assert.doesNotMatch(JSON.stringify([c,e]),/Private|Nhắc lịch|Xin chào/);
    assert.deepEqual(await snapshot(),original);
    await changed("UPDATE zalo_message_templates SET body='Concurrent change' WHERE id='@10'", async () =>
      assert.notEqual((await call(edit)).before.version,e.before.version));
  });
  await t.test('Create, update and deactivate preserve owner, order and unrelated data without any message tables', async () => {
    const created = await call(create,true);
    const saved = await row("SELECT * FROM zalo_message_templates WHERE title='Xác nhận lịch'");
    assert.equal(created.id,saved.id);
    assert.deepEqual([saved.organization_id,saved.user_id,saved.body,saved.is_active,saved.color,saved.sort_order],
      [uuid(1),uuid(2),create.body,true,'#0f9960',4]);
    await deny(()=>call(create,true),'40001');
    const disabled = await call(edit,true);
    assert.equal(disabled.id,uuid(10));
    const td = await row("SELECT * FROM zalo_message_templates WHERE id='@10'");
    assert.deepEqual([td.user_id,td.color,td.category,td.sort_order,td.body,td.is_active],[uuid(3),'#00ccdd','Nhắc lịch',78,'Private body',false]);
    await call({...edit,title:'Mẫu mới',color:'#123456',isActive:true,body:'Nội dung mới'},true);
    assert.deepEqual(await row("SELECT title,color,body,is_active FROM zalo_message_templates WHERE id='@10'"),
      {title:'Mẫu mới',color:'#123456',body:'Nội dung mới',is_active:true});
    const after = (await snapshot()).s;
    assert.deepEqual(after.filter(x => x.id!==uuid(10)&&x.id!==saved.id),original.s.filter(x => x.id!==uuid(10)));
  });
  assert.equal((await row("SELECT has_function_privilege('authenticated','app_private.hermes_next_directory_apply_v1(uuid,uuid,uuid[],text,jsonb,boolean)','execute') granted")).granted,false);
});
