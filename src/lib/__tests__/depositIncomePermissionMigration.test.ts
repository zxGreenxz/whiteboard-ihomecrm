import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, afterEach, describe, expect, it } from 'vitest';
import { SQL_STABLE_FN_LOCKS } from '../../../scripts/lib/stable-fn-locks-sql.mjs';

const migrations = 'supabase/migrations/';
const baseline = 'supabase/baseline/schema.sql';
const rls = migrations + '20261018044046_toi_uu_ham_quyen_rls_v1.sql';
const collab = migrations + '20261112093443_manager_collaboration_scopes_v1.sql';
const unified = migrations + '20261125133852_unified_deposit_voucher_workflow.sql';
const change = readFileSync(migrations + '20261203025307_quyen_lap_phieu_thu_coc_theo_toa.sql', 'utf8');
const db = new PGlite();
let legacyReaderBefore: string;
async function legacyReaderCatalog() {
  const {rows} = await db.query<{signature:string}>(`SELECT jsonb_build_array(
    pg_get_functiondef(oid),proowner,proacl)::text signature FROM pg_proc
    WHERE oid='public.get_deposit_income_hold_v1(uuid,uuid)'::regprocedure`);
  return rows[0].signature;
}
const id = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12,'0');
const [org, building, otherBuilding, room, otherRoom, contract, account, category, actor, owner, membership, ownerMember, role] =
  Array.from({length:13},(_,i)=>id(i+1));

// Load the production functions, including the two authorization graphs and all public writer bodies.
function definition(file: string, signature: string) {
  const sql = readFileSync(file,'utf8').replace(/\r/g,'');
  const start = sql.search(new RegExp('^CREATE (?:OR REPLACE )?FUNCTION ' + signature.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),'mi'));
  if (start < 0) throw new Error('Missing function ' + signature);
  const body = sql.slice(start);
  const tag = body.match(/\bAS\s+(\$\w*\$)/i);
  if (!tag?.[1] || tag.index == null) throw new Error('Missing function body ' + signature);
  const end = body.indexOf(tag[1],tag.index+tag[0].length);
  if (end < 0) throw new Error('Missing function end ' + signature);
  return body.slice(0,end+tag[1].length)+';';
}

async function install(file: string, ...signatures: string[]) {
  for (const name of signatures) await db.exec(definition(file,name));
}
async function grantAt(permission: string, target: string, kind='BUILDING',effect='ALLOW') {
  await db.query(`WITH s AS (INSERT INTO public.authorization_scopes(organization_id,scope_type,building_id,cashbook_id)
    VALUES ($1,$2,CASE WHEN $2='BUILDING' THEN $3::uuid END,CASE WHEN $2='CASHBOOK' THEN $3::uuid END) RETURNING id),
    ov AS (INSERT INTO public.member_permission_overrides(organization_id,membership_id,permission_key,effect)
      VALUES ($1,$4,$5,$6) RETURNING id)
    INSERT INTO public.member_override_scopes SELECT $1,ov.id,s.id FROM ov,s`,[org,kind,target,membership,permission,effect]);
}
async function grantLegacyCreate() {
  await db.query('INSERT INTO public.staff_assignments(organization_id,user_id,staff_id,role_id,building_id) VALUES ($1,$2,$3,$4,$5)',
    [org,owner,actor,role,otherBuilding]);
}
async function can(buildingId=building,book: string|null=account) {
  return (await db.query<{allowed:boolean}>('SELECT public.can_create_deposit_income_v1($1,$2,$3) allowed',[org,buildingId,book])).rows[0].allowed;
}
const row = {type:'INCOME',name:'Synthetic rental deposit',building_id:building,room_id:room,
  contract_id:contract,account_id:account,payer_name:'Fixture',voucher_date:'2026-12-01',amount:100};
const dated = {income_expense_type_id:category,quantity:1,unit_price:100,start_date:'2026-12-01',end_date:'2026-12-01'};
const undated = {income_expense_type_id:category,quantity:1,unit_price:100};
const deposit = (items: object[], extra: object={}, terms: object={}) =>
  db.query('SELECT public.create_deposit_income_v1($1,$2,$3,$4,$5) receipt',[org,'test-deposit-001',{...row,...extra},JSON.stringify(items),terms]);
const denied = {code:'42501',message:'Không có quyền lập phiếu thu cọc tại tòa này'};

beforeAll(async()=>{
  await db.exec(readFileSync('src/lib/__tests__/fixtures/permission-scope-tables.sql','utf8'));
  await db.exec(`
    ALTER TABLE public.organizations ADD authorization_version bigint DEFAULT 1;
    ALTER TABLE public.organization_memberships ADD member_type text;
    ALTER TABLE public.member_permission_overrides ADD scope_mode text DEFAULT 'SCOPED';
    ALTER TABLE public.rooms ADD deleted_at timestamptz, ADD status text, ADD updated_at timestamptz;
    ALTER TABLE public.contracts ADD deleted_at timestamptz, ADD deposit_paid numeric, ADD updated_at timestamptz;
    CREATE TABLE public.areas(id uuid PRIMARY KEY, organization_id uuid, status text, deleted_at timestamptz);
    CREATE TABLE public.roles(id uuid PRIMARY KEY, organization_id uuid, user_id uuid, permissions jsonb);
    CREATE TABLE public.staff_assignments(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid, user_id uuid,
      staff_id uuid, role_id uuid, building_id uuid, area_id uuid, permissions jsonb);
    CREATE TABLE app_private.manager_collaboration_roles(source_role_id uuid);
    CREATE TABLE public.profiles(id uuid PRIMARY KEY, full_name text, email text);
    CREATE TABLE public.tenants(id uuid PRIMARY KEY, organization_id uuid, deleted_at timestamptz);
    CREATE TABLE public.room_reservations(id uuid PRIMARY KEY,organization_id uuid,created_by uuid,idempotency_key text,
      room_id uuid,revision bigint,customer_hint text,hold_until date,intended_move_in_on date,topup_due_on date,deposit_target numeric,status text);
    CREATE TABLE public.room_next_claims(reservation_id uuid,status text);
    CREATE TABLE public.reservation_receipts(reservation_id uuid,amount numeric,received boolean,released boolean);
    CREATE FUNCTION app_private.reservation_receipt_projection_v1(uuid) RETURNS TABLE(amount numeric,received boolean,released boolean)
      LANGUAGE sql AS $$ SELECT amount,received,released FROM public.reservation_receipts WHERE reservation_id=$1 $$;
    CREATE TABLE public.income_expense_types(id uuid PRIMARY KEY, organization_id uuid, type text, is_deposit boolean, is_restricted boolean, system_only boolean);
    ALTER TABLE public.income_expenses ALTER id SET DEFAULT gen_random_uuid(), ADD room_id uuid, ADD contract_id uuid, ADD type text,
      ADD name text, ADD voucher_date date, ADD total_amount numeric, ADD approval_status text, ADD approved_by uuid, ADD approved_at timestamptz,
      ADD attachments jsonb, ADD creator_name text, ADD system_source text, ADD idempotency_key text, ADD payer_name text, ADD code text;
    CREATE TABLE public.income_expense_items(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),income_expense_id uuid,organization_id uuid,
      income_expense_type_id uuid,description text,quantity numeric,unit_price numeric,amount numeric,start_date date,end_date date,accounting_class text);
    CREATE TABLE app_private.canonical_write_operations(completed_at timestamptz);
    CREATE TABLE public.income_expense_revisions(id uuid PRIMARY KEY);
    CREATE TYPE public.payment_method AS ENUM ('CASH','BANK_TRANSFER');
    CREATE TABLE app_private.server_feature_flags(feature_key text);
    CREATE TABLE app_private.finance_v2_semantic_event_log(organization_id uuid,event_kind text,source_table text,source_id uuid,source_kind text,actor uuid,txid xid8);
    CREATE TABLE app_private.deposit_income_requests(organization_id uuid,actor_id uuid,request_key text,input_hash text,voucher_id uuid,
      reservation_id uuid,PRIMARY KEY(organization_id,actor_id,request_key));
    INSERT INTO public.organizations(id,status) VALUES ('${org}','ACTIVE');
    INSERT INTO auth.users(id,email) VALUES ('${actor}','cashier@example.invalid'),('${owner}','owner@example.invalid');
    INSERT INTO public.organization_memberships(id,organization_id,user_id,status,member_type) VALUES
      ('${membership}','${org}','${actor}','ACTIVE','STAFF'), ('${ownerMember}','${org}','${owner}','ACTIVE','OWNER');
    INSERT INTO public.roles VALUES ('${role}','${org}','${owner}','{"income_expenses":{"create":true,"all_buildings":true}}');
    INSERT INTO public.buildings(id,organization_id,user_id) VALUES ('${building}','${org}','${owner}'),('${otherBuilding}','${org}','${owner}');
    INSERT INTO public.rooms(id,building_id,organization_id) VALUES ('${room}','${building}','${org}'),('${otherRoom}','${otherBuilding}','${org}');
    INSERT INTO public.contracts(id,room_id,organization_id) VALUES ('${contract}','${room}','${org}');
    INSERT INTO public.accounts(id,organization_id,user_id) VALUES ('${account}','${org}','${actor}');
    INSERT INTO public.income_expense_types VALUES ('${category}','${org}','income',true,false,false);
    INSERT INTO public.permission_definitions(key,is_active,scope_kinds,required_dimensions,requires_cashbook_possession,accepted_possession_kinds)
      SELECT k,true,ARRAY['BUILDING','CASHBOOK','ORGANIZATION'],'{}',false,'{}'
      FROM unnest(ARRAY['buildings.view','income_expenses.create','deposits.create','deposits.view','thu_tien.collect']) k;
  `);
  await install(rls,'public.is_super_admin(','public.is_admin(','public.my_org_ids(','public.demo_user_ids(',
    'app_private.scope_covers_v3(','app_private.can_v3(','public.can_access_building(');
  await install(baseline,'public.sandbox_org_ids(','app_private.current_uid_v1(','app_private.ie_actor_display_name_v1(',
    'app_private.authorize_income_expense_on_building(','app_private.raise_malformed_override(','app_private.authorize_tenant_action_v3(',
    'app_private.ie_compat_actor_v2(','app_private.resolve_finance_actor_v2(p_organization_id','app_private.is_actor_offboarded_v1(','public.can_do_on_building(');
  await install(migrations+'20260731040000_fix_org_lock_upgrade_deadlock.sql','app_private.lock_org_for_decision_v1(');
  await install(collab,'app_private.authorize_collaborative_income_expense_v1(','public.create_income_expense_v1(',
    'app_private.commission_reason_revise_before_v1(');
  await install(migrations+'20261115084108_so_tong_loi_nhuan_tao.sql','public.ie_compat_insert_v2(');
  await install(migrations+'20260915154608_phieu_writer_v2_so_luong_le.sql','public.create_income_expense_v2(');
  await install(migrations+'20260925083655_dong_duong_cu_sua_phieu.sql','public.record_invoice_collection_v5(');
  await install(unified,'app_private.write_deposit_income_v1(','public.create_deposit_income_v1(','public.get_deposit_income_hold_v1(');
  await db.exec(`REVOKE ALL ON FUNCTION public.get_deposit_income_hold_v1(uuid,uuid) FROM PUBLIC,anon,service_role;
    GRANT EXECUTE ON FUNCTION public.get_deposit_income_hold_v1(uuid,uuid) TO authenticated`);
  legacyReaderBefore = await legacyReaderCatalog();
  await db.exec(change);
  await db.exec(change);
},120_000);
beforeEach(async()=>{await db.exec('BEGIN'); await db.query("SELECT set_config('request.jwt.claim.sub',$1,true)",[actor]);});
afterEach(async()=>{await db.exec('ROLLBACK');});
afterAll(async()=>db.close());

describe('effective voucher privileges at the building that receives the deposit',()=>{
  it('passes the restore lock check for both hold readers',async()=>{
    expect(await legacyReaderCatalog()).toBe(legacyReaderBefore);
    const {rows} = await db.query(`SELECT proname,pronargs,provolatile,proargnames,pg_get_function_result(oid) AS result,
      prosrc LIKE '%public.can_create_deposit_income_v1(%' AS checks_book
      FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname IN
        ('get_deposit_income_hold_v1','get_deposit_income_hold_v2') ORDER BY proname,pronargs`);
    expect(rows).toEqual([
      {proname:'get_deposit_income_hold_v1',pronargs:2,provolatile:'s',proargnames:['p_organization_id','p_room_id'],result:'jsonb',checks_book:false},
      {proname:'get_deposit_income_hold_v2',pronargs:3,provolatile:'v',proargnames:['p_organization_id','p_room_id','p_account_id'],result:'jsonb',checks_book:true},
    ]);
    const readers = await db.query<{fn_name:string;volatility:string;lock_from:string}>(SQL_STABLE_FN_LOCKS);
    expect(readers.rows.filter(row=>row.fn_name.startsWith('get_deposit_income_hold_'))).toEqual([]);
  });
  it('detects an incorrectly STABLE book-aware reader in the unchanged restore security gate',async()=>{
    await db.exec('ALTER FUNCTION public.get_deposit_income_hold_v2(uuid,uuid,uuid) STABLE');
    const {rows} = await db.query(SQL_STABLE_FN_LOCKS);
    expect(rows).toContainEqual({fn_name:'get_deposit_income_hold_v2',volatility:'STABLE',lock_from:'can_create_deposit_income_v1'});
  });
  it('only exposes the two cash selectors to authenticated users and rejects targets outside the active organization',async()=>{
    const acl=await db.query(`SELECT has_function_privilege('authenticated',f,'EXECUTE') member,
      has_function_privilege('anon',f,'EXECUTE') anonymous FROM unnest(ARRAY[
      'public.can_create_deposit_income_v1(uuid,uuid,uuid)','public.get_deposit_income_hold_v2(uuid,uuid,uuid)',
      'app_private.assert_manual_deposit_income_scope_v1(uuid,uuid,uuid,uuid,uuid,text,jsonb,boolean)',
      'app_private.assert_revised_deposit_income_scope_v1(uuid,uuid,uuid,uuid,uuid,uuid,text,jsonb,boolean)']) AS f`);
    expect(acl.rows).toEqual([true,true,false,false].map(member=>({member,anonymous:false})));
    const otherOrg=id(115), foreignBook=id(116);
    await db.query("INSERT INTO public.organizations(id,status) VALUES ($1,'ACTIVE')",[otherOrg]);
    await db.query('INSERT INTO public.accounts(id,organization_id,user_id) VALUES ($1,$2,$3)',[foreignBook,otherOrg,actor]);
    await grantAt('buildings.view',building); await grantLegacyCreate();
    expect(await can(building,foreignBook)).toBe(false);
    await db.query("SELECT set_config('request.jwt.claim.sub',$1,true)",[id(117)]);
    expect(await can()).toBe(false);
  });
  it('requires building visibility even when a legacy assignment grants create across all buildings',async()=>{
    await grantLegacyCreate();
    expect(await can()).toBe(false);
    await grantAt('buildings.view',building);
    expect(await can()).toBe(true);
    expect(await can(otherBuilding)).toBe(false);
  });
  it('uses the selected V3 cashbook and the current actor, without deriving create from a view or contract permission',async()=>{
    await grantAt('buildings.view',building);
    await grantAt('thu_tien.collect',building);
    await grantAt('deposits.create',building);
    expect(await can()).toBe(false);
    await grantAt('income_expenses.create',account,'CASHBOOK');
    expect(await can()).toBe(true);
    expect(await can(building,null)).toBe(false);
    await db.query("SELECT set_config('request.jwt.claim.sub',$1,true)",[owner]);
    expect(await can()).toBe(false);
  });
  it.each(['BUILDING','CASHBOOK','emergency','suspended','expired','revoked','role-deny'])(
    'honors %s over a broad legacy assignment',async condition=>{
      await grantAt('buildings.view',building); await grantAt('income_expenses.create',building); await grantLegacyCreate();
      expect(await can()).toBe(true);
      if(condition==='emergency') await db.query("INSERT INTO app_private.tenant_emergency_denies(organization_id,permission_key,active_from) VALUES ($1,'income_expenses.create',now())",[org]);
      else if(condition==='suspended') await db.query("UPDATE public.organization_memberships SET status='SUSPENDED' WHERE id=$1",[membership]);
      else if(condition==='expired') await db.query("UPDATE public.organization_memberships SET valid_to=now()-interval '1 second' WHERE id=$1",[membership]);
      else if(condition==='revoked') await db.query("UPDATE public.organization_memberships SET status='REVOKED', revoked_at=now() WHERE id=$1",[membership]);
      else if(condition==='role-deny') {
        const denyRole=id(71),binding=id(72),target=id(73);
        await db.query("INSERT INTO public.organization_roles(id,organization_id,name,status) VALUES ($1,$2,'cashbook restriction','ACTIVE')",[denyRole,org]);
        await db.query("INSERT INTO public.role_permissions VALUES ($1,$2,'income_expenses.create','DENY')",[org,denyRole]);
        await db.query("INSERT INTO public.role_bindings(id,organization_id,membership_id,role_id) VALUES ($1,$2,$3,$4)",[binding,org,membership,denyRole]);
        await db.query("INSERT INTO public.authorization_scopes(id,organization_id,scope_type,cashbook_id) VALUES ($1,$2,'CASHBOOK',$3)",[target,org,account]);
        await db.query('INSERT INTO public.role_binding_scopes VALUES ($1,$2,$3)',[org,binding,target]);
      }
      else await grantAt('income_expenses.create',condition==='CASHBOOK'?account:building,condition,'DENY');
      expect(await can()).toBe(false);
    });
  it.each([['finance dated',[dated],{}],['finance undated',[undated],{}],['reservation',[],{channel:'reservation'}],
    ['sale',[],{channel:'sale'}]] as const)('rejects %s before a voucher or hold is recorded',async(_label,items,terms)=>{
    await grantLegacyCreate();
    await expect(deposit([...items],{contract_id:null},terms)).rejects.toMatchObject(denied);
  });
  it('rejects cash at signing when the actor can collect but cannot create a voucher',async()=>{
    await grantAt('buildings.view',building); await grantAt('thu_tien.collect',building);
    await expect(db.query('SELECT app_private.write_deposit_income_v1($1,$2,$3,$4,$5,NULL,$6)',
      [org,'test-sign-001',row,JSON.stringify([undated]),{},owner])).rejects.toMatchObject(denied);
  });
  it('records the actual cash at signing once both rights and the collection grant exist',async()=>{
    await grantAt('buildings.view',building); await grantAt('thu_tien.collect',building); await grantLegacyCreate();
    await db.query('SELECT app_private.write_deposit_income_v1($1,$2,$3,$4,$5,NULL,$6)',
      [org,'test-sign-001',row,JSON.stringify([undated]),{},owner]);
    expect((await db.query('SELECT contract_id,account_id,total_amount::int amount,system_source FROM public.income_expenses')).rows)
      .toEqual([{contract_id:contract,account_id:account,amount:100,system_source:'contract.create.v2'}]);
    expect((await db.query('SELECT amount::int amount, accounting_class FROM public.income_expense_items')).rows)
      .toEqual([{amount:100,accounting_class:'DEPOSIT'}]);
  });
  it('requires the actual room from the V2 JSON payload to match the authorized building',async()=>{
    await grantAt('buildings.view',building); await grantAt('income_expenses.create',building);
    await expect(db.query('SELECT public.create_income_expense_v2($1)',[{type:'INCOME',name:'fixture',buildingId:building,
      roomId:otherRoom,cashbookId:account,idempotencyKey:'test-wrong-room-001',totalAmount:100,
      voucherDate:'2026-12-01',items:[{typeId:category,accountingClass:'DEPOSIT'}]}])).rejects.toMatchObject(denied);
  });
  it('returns the selected hold for a book-scoped grant and reveals its amount only with deposits.view',async()=>{
    const hold=id(60);
    await db.query("INSERT INTO public.room_reservations(id,organization_id,room_id,status,revision) VALUES ($1,$2,$3,'HOLD',1)",[hold,org,room]);
    await db.query("INSERT INTO public.room_next_claims VALUES ($1,'LIVE')",[hold]);
    await db.query("INSERT INTO public.reservation_receipts VALUES ($1,100,true,false)",[hold]);
    await grantAt('buildings.view',building); await grantAt('income_expenses.create',account,'CASHBOOK');
    const lookup=(book:string|null)=>db.query('SELECT public.get_deposit_income_hold_v2($1,$2,$3) data',[org,room,book]);
    expect((await lookup(account)).rows).toMatchObject([{data:{hold:{id:hold,received_amount:null}}}]);
    await grantAt('deposits.view',building);
    expect((await lookup(account)).rows).toMatchObject([{data:{hold:{id:hold,received_amount:100}}}]);
    await expect(lookup(null)).rejects.toMatchObject({code:'42501'});
  });
  it('preserves the two-argument reader for reservations without a cash receipt',async()=>{
    await grantAt('buildings.view',building); await grantAt('deposits.create',building);
    const result=await db.query('SELECT public.get_deposit_income_hold_v1($1,$2) data',[org,room]);
    expect(result.rows).toEqual([{data:{hold:null}}]);
    expect(await can()).toBe(false);
  });
  it.each(['canonical','compat','v2'])('checks the public %s voucher writer even outside the deposit facade',async(writer)=>{
    await grantLegacyCreate();
    const request = writer==='canonical'
      ? db.query("SELECT public.create_income_expense_v1('INCOME','fixture',$1,$2,NULL,$3,NULL,NULL,NULL,$4,'[]',NULL,NULL,'2026-12-01',$5,'test-case-001')",
        [building,room,contract,account,JSON.stringify([dated])])
      : writer==='compat'
        ? db.query('SELECT public.ie_compat_insert_v2($1,$2)',[row,JSON.stringify([undated])])
        : db.query('SELECT public.create_income_expense_v2($1)',[{type:'INCOME',name:'fixture',buildingId:building,cashbookId:account,
          idempotencyKey:'test-case-001',totalAmount:100,voucherDate:'2026-12-01',items:[{typeId:category,accountingClass:'DEPOSIT'}]}]);
    await expect(request).rejects.toMatchObject(denied);
  });
  it('preserves ordinary categories and enforces the actual room and contract on a manual deposit',async()=>{
    const call = (targetRoom:string,items:object[],side='INCOME') =>
      db.query('SELECT app_private.assert_manual_deposit_income_scope_v1($1,$2,$3,$4,$5,$6,$7,false)',
        [org,building,account,targetRoom,contract,side,JSON.stringify(items)]);
    await call(room,[{income_expense_type_id:id(100)}]);
    await call(room,[undated],'EXPENSE');
    await grantAt('buildings.view',building); await grantLegacyCreate();
    await call(room,[undated]);
    await expect(call(otherRoom,[undated])).rejects.toMatchObject(denied);
  });
  it('preserves edit access for a pending deposit unless the revision adds deposit money or changes its target',async()=>{
    const voucher=id(108);
    const revise=(price:number|null,move=false)=>db.query(
      "SELECT app_private.assert_revised_deposit_income_scope_v1($1,$2,$3,$4,$5,$6,'INCOME',$7,$8)",
      [org,voucher,building,account,room,contract,price===null?null:JSON.stringify([{t:category,q:1,p:price}]),move]);
    await db.query("INSERT INTO public.income_expense_items(income_expense_id,organization_id,income_expense_type_id,quantity,unit_price,accounting_class) VALUES ($1,$2,$3,1,100,'DEPOSIT')",
      [voucher,org,category]);
    await revise(null);
    await revise(75);
    await revise(100);
    await db.exec('SAVEPOINT target_guard');
    await expect(revise(null,true)).rejects.toMatchObject(denied);
    await db.exec('ROLLBACK TO SAVEPOINT target_guard');
    await expect(revise(125)).rejects.toMatchObject(denied);
    await db.exec('ROLLBACK TO SAVEPOINT target_guard');
    await db.query('DELETE FROM public.income_expense_items WHERE income_expense_id=$1',[voucher]);
    await expect(revise(100)).rejects.toMatchObject(denied);
    await db.exec('ROLLBACK TO SAVEPOINT target_guard');
    await grantAt('buildings.view',building); await grantAt('income_expenses.create',building);
    await revise(125); await revise(null,true);
  });
});
