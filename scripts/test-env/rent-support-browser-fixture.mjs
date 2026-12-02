import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import PizZip from 'pizzip';
import {signInTest,request} from '../test-voucher-detail-read-authz.mjs';
import {assertTestLease,markTestCleanupRequired,withTestCleanup} from './lock.mjs';
import {lit,psql,psqlJson} from './lib.mjs';

const TEST='hzulujxgonszuleqticb';
const roles=['owner','manager','contracts_only'];
const kinds=['commission_only','bonus_first','net_zero','shortage','invoice','excel'];
const mime='application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const contractPermissions=['contracts.view','contracts.edit','buildings.view','rooms.view'];
const financialPermissions=[...contractPermissions,'contracts.create','contracts.print','customers.view','income_expenses.view','income_expenses.create','income_expenses.edit','income_expenses.approve','income_expenses.post','invoices.view','invoices.create','invoices.edit'];
const orgPermissions=['salary.view','templates.view'];
const ownerBuildingPermissions=['thu_tien.collect','thu_tien.view','excess_amounts.view','meter_readings.view','income_expenses.cancel'];
const id=()=>randomUUID();
const sqlJson=value=>lit(JSON.stringify(value))+'::jsonb';

export async function retireRentSupportLogin({userId, matches, creationPending, retire, readAccess}) {
  assert.ok(matches.length<=1,'Ambiguous TEST fixture identity');
  if(matches.length && userId)assert.equal(matches[0].id,userId);
  const ownedId=userId ?? matches[0]?.id;
  if(!ownedId) {
    assert.ok(!creationPending,'Unconfirmed TEST signup; retain the fixture for recovery');
    return;
  }
  let responseError;
  if(matches.length) {
    try { await retire(ownedId); }
    catch(error) { responseError=error; }
  }
  // A gateway timeout can arrive after GoTrue commits. Verify the original login
  // and all sessions, including when the email was already anonymized.
  const state=await readAccess(ownedId);
  if(state.login!==false || state.sessions!==false || state.membership!==false) {
    throw new Error('Rent support TEST identity retirement is unconfirmed',{cause:responseError});
  }
}

function supportPlan(party,policy='COMMISSION_ONLY') {
  return {version:2,start_billing_month:'2026-09',payer:'SALE',sale_party_id:party,deduction_policy:policy,collection_mode:'UPFRONT_COMMITTED',
    segments:[{month_count:3,monthly_amount:'300000'},{month_count:9,monthly_amount:'100000'}]};
}

function docxTemplate() {
  const zip=new PizZip();
  zip.file('[Content_Types].xml','<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('_rels/.rels','<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  const paragraphs=['Khách thuê {REPRESENT_NAME}','{RENT_SUPPORT_SCHEDULE}','Tổng hỗ trợ {RENT_SUPPORT_TOTAL}'];
  zip.file('word/document.xml','<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>'+paragraphs.map(p=>'<w:p><w:r><w:t>'+p+'</w:t></w:r></w:p>').join('')+'<w:sectPr/></w:body></w:document>');
  return zip.generate({type:'nodebuffer'});
}

function seedOrganization(test,f,actors) {
  const org=lit(f.organization_id), user=lit(actors.owner.id), building=lit(f.building_id), account=lit(f.account_id), marker=lit(f.marker);
  const virtualId=id(), virtual=lit(virtualId), scope=lit(id()), virtualScope=lit(id()), orgScope=lit(id());
  const permissions=roles.map(role=>{
    const member=lit(actors[role].membership);
    const grants=(role==='contracts_only'?contractPermissions:financialPermissions).map(permission=>[permission,'SCOPED']);
    if(role==='owner') grants.push(...ownerBuildingPermissions.map(permission=>[permission,'SCOPED']),['salary.manage_salary','ORGANIZATION'],['categories.view','ORGANIZATION']);
    if(role!=='contracts_only') grants.push(...orgPermissions.map(permission=>[permission,'ORGANIZATION']));
    return `INSERT INTO public.organization_memberships(id,organization_id,user_id,member_type,status,valid_from)
      VALUES(${member},${org},${lit(actors[role].id)},'STAFF','ACTIVE',now()-interval '1 day');\n`+grants.map(([permission,mode])=>{
      const grant=lit(id()); const targetScopes=mode==='ORGANIZATION'?[orgScope]:ownerBuildingPermissions.includes(permission)?[scope]:[scope,virtualScope];
      return `INSERT INTO public.member_permission_overrides(id,organization_id,membership_id,permission_key,effect,reason,scope_mode)
        VALUES(${grant},${org},${member},${lit(permission)},'ALLOW',${marker},${lit(mode)});
        INSERT INTO public.member_override_scopes(organization_id,override_id,scope_id) VALUES ${targetScopes.map(s=>'('+org+','+grant+','+s+')').join(',')};`;
    }).join('\n');
  }).join('\n');
  const set=lit(id()), rule=lit(id()), step=lit(id());
  psql(test,`BEGIN; SET LOCAL session_replication_role=replica;
    INSERT INTO public.organizations(id,slug,name,is_demo) VALUES(${org},${marker},${marker},true);
    INSERT INTO public.buildings(id,organization_id,user_id,name,status,province,district,ward,commission_tiers,is_virtual) VALUES
      (${building},${org},${user},${marker},'ACTIVE','','','','[{"min_months":12,"max_months":12,"rate_percent":60}]',false),
      (${virtual},${org},${user},'Sổ lương TEST','ACTIVE','','','','[]',true);
    INSERT INTO public.authorization_scopes(id,organization_id,scope_type,building_id) VALUES
      (${scope},${org},'BUILDING',${building}),(${virtualScope},${org},'BUILDING',${virtual}),(${orgScope},${org},'ORGANIZATION',NULL);
    INSERT INTO public.accounts(id,user_id,organization_id,name,code,initial_amount,initial_date) VALUES(${account},${user},${org},${marker},${account},0,'2026-09-01');
    INSERT INTO public.manager_salary_config(user_id,staff_id,organization_id,is_active,effective_from) VALUES(${user},${user},${org},true,'2026-09-01');
    INSERT INTO public.organization_invoice_settings(organization_id,auto_approve_invoice,updated_by) VALUES(${org},false,${user});
    ${permissions}
    INSERT INTO public.cashbook_possession_bindings(organization_id,cashbook_id,membership_id,possession_kind,granted_by,reason)
      VALUES(${org},${account},${lit(actors.owner.membership)},'CUSTODIAN',${user},${marker});
    INSERT INTO public.approval_rule_sets(id,organization_id,transaction_domain,version,status) VALUES(${set},${org},'FINANCIAL_VOUCHER',1,'DRAFT');
    INSERT INTO public.approval_rules(id,organization_id,rule_set_id,name,priority,effect,is_fallback) VALUES(${rule},${org},${set},${marker},1000,'REQUIRE_APPROVAL',true);
    INSERT INTO public.approval_rule_steps(id,organization_id,rule_id,step_no,min_approvals,mode) VALUES(${step},${org},${rule},1,1,'ANY');
    INSERT INTO public.approval_step_approvers(organization_id,step_id,approver_type,permission_key) VALUES(${org},${step},'PERMISSION','income_expenses.approve');
    UPDATE public.approval_rule_sets SET status='ACTIVE' WHERE id=${set} AND organization_id=${org};
    INSERT INTO app_private.commission_tier_versions(organization_id,building_id,effective_from_month,min_months,max_months,rate_percent,status,created_by)
      VALUES(${org},${building},'2026-09-01',12,12,60,'PUBLISHED',${user});
    COMMIT;`);
  return virtualId;
}

function newRoom(test,f,user,key,contract=false) {
  const room=id(), customer=id(), contractId=id();
  const number=id().replaceAll('-','').slice(0,10), name=f.marker+' '+key, identity=String(BigInt('0x'+number)).padStart(12,'0').slice(-12);
  const phone='09'+String(BigInt('0x'+number)).padStart(8,'0').slice(-8);
  const org=lit(f.organization_id);
  psql(test,`BEGIN; SET LOCAL session_replication_role=replica;
    INSERT INTO public.rooms(id,organization_id,building_id,name,description,rent_price,deposit_amount,status)
      VALUES(${lit(room)},${org},${lit(f.building_id)},${lit(name)},${lit(f.marker)},5000000,0,${lit(contract?'OCCUPIED':'AVAILABLE')});
    INSERT INTO public.customers(id,organization_id,user_id,full_name,phone,id_number,notes)
      VALUES(${lit(customer)},${org},${lit(user)},${lit(name)},${lit(phone)},${lit(identity)},${lit(f.marker)});
    ${contract?`INSERT INTO public.contracts(id,organization_id,user_id,room_id,status,signed_date,start_date,end_date,rent_price,total_deposit,public_code,contract_number,notes,payment_cycle,start_billing_date,end_billing_date,discounts)
      VALUES(${lit(contractId)},${org},${lit(user)},${lit(room)},'ACTIVE','2026-09-01','2026-09-01','2027-09-01',5000000,0,${lit('task8-'+contractId)},${lit('RS-'+number)},${lit(f.marker)},'MONTHLY','2026-09-01','2026-09-30','{"version":2,"kind":"RENT_SUPPORT_SCHEDULE"}'::jsonb);
      INSERT INTO public.contract_customers(id,organization_id,contract_id,customer_id,is_representative)
        VALUES(${lit(id())},${org},${lit(contractId)},${lit(customer)},true);`:''}
    COMMIT;`);
  return {room,customer,name,phone,identity,subject:{contract_id:contractId,contract_number:'RS-'+number,room_name:name}};
}

function installPlan(test,f,user,contract,policy) {
  psql(test,`BEGIN; SELECT set_config('request.jwt.claim.sub',${lit(user)},true);
    SELECT app_private.persist_contract_rent_support_v1(${lit(f.organization_id)},${lit(contract)},${sqlJson(supportPlan(f.party_id,policy))}); COMMIT;`);
}

export async function withRentSupportBrowserFixture({context,lease,directory,env},run) {
  const {cred,test,url}=context;
  assert.equal(cred.testRef,TEST); assert.equal(url,'https://'+TEST+'.supabase.co');
  assert.equal(env.FLEET_TARGET_ENV,'TEST'); assert.equal(env.FLEET_BASE_URL,'http://127.0.0.1:5197');
  assert.match(env.EXPECTED_SOURCE_SHA,/^[a-f0-9]{40}$/);
  assert.ok(cred.testSecretKey && cred.testPublishableKey,'Need TEST auth/storage and public client keys');
  await assertTestLease(lease,test);
  assert.equal(psqlJson(test,'SELECT app_private.rent_support_writers_enabled_v1() AS enabled')[0].enabled,true,'Rent support writers must be enabled by the deployed TEST schema');
  const org=id(), marker='task8-'+org, fixtureDir=join(directory,marker), fixtureFile=join(fixtureDir,'fixture.json');
  await mkdir(fixtureDir,{recursive:true});
  const f={project:TEST,organization_id:org,marker,source_sha:env.EXPECTED_SOURCE_SHA,app_url:env.FLEET_BASE_URL,
    building_id:id(),building_name:marker,account_id:id(),actors:{},subjects:{}};
  const adminHeaders={apikey:cred.testSecretKey,authorization:'Bearer '+cred.testSecretKey,'content-type':'application/json'};
  const actors={}, variables={RENT_SUPPORT_BROWSER_FIXTURE:fixtureFile,RENT_SUPPORT_CURRENT_COMMISSION_PROOF:join(fixtureDir,'commission.json')};
  const ownership=Symbol('rent support '+org), template=id(), identities=new Map();
  const recoveryFile=join(fixtureDir,'owned-fixture.json');
  const writeRecovery=()=>writeFile(recoveryFile,JSON.stringify({
    project:TEST,organization_id:org,marker,users:Object.fromEntries(identities),templatePath:templatePath||null,
  }));
  let templatePath,ownerJwt,pendingCreationEmail;
  const http=async(path,method,body,headers=adminHeaders,accepted=[200])=>{
    const result=await fetch(url+path,{method,headers,redirect:'error',body,signal:AbortSignal.timeout(45_000)});
    assert(accepted.includes(result.status),'TEST '+method+' '+path.split('/').slice(0,4).join('/')+' HTTP '+result.status);
    return result;
  };
  const rpc=async(name,body)=>{
    await assertTestLease(lease,test);
    const response=await request(context,ownerJwt,'rpc/'+name,body);
    assert.equal(response.status,200,name+' '+(response.json?.message||''));
    return response.json;
  };
  try {
    markTestCleanupRequired(lease,test,ownership,()=>({
      kind:'rent-support',project:TEST,organizationId:org,templateId:template,templatePath:templatePath||null,users:[...identities],
    }));
    for (const role of roles) {
      const password=randomBytes(32).toString('base64url'),email=marker+'-'+role+'@example.invalid';
      const passwordEnv='RENT_SUPPORT_TEST_PASS_'+role.toUpperCase();
      await assertTestLease(lease,test);
      identities.set(email,null); await writeRecovery();
      pendingCreationEmail=email;
      const actor=await (await http('/auth/v1/admin/users','POST',JSON.stringify({email,password,email_confirm:true}))).json();
      assert.equal(actor.email,email); assert.match(actor.id,/^[a-f0-9-]{36}$/); identities.set(email,actor.id);
      pendingCreationEmail=undefined; await writeRecovery();
      actors[role]={id:actor.id,membership:id()}; f.actors[role]={id:actor.id,email,password_env:passwordEnv};
      variables[passwordEnv]=password;
    }
    await assertTestLease(lease,test);
    const virtual=seedOrganization(test,f,actors);
    const owner=actors.owner.id;
    ownerJwt=(await signInTest(context,f.actors.owner.email,variables.RENT_SUPPORT_TEST_PASS_OWNER)).access_token;
    for(const role of roles) {
      const {email,password_env}=f.actors[role];
      const token=role==='owner'?ownerJwt:(await signInTest(context,email,variables[password_env])).access_token;
      const directory=await request(context,token,'rpc/list_my_copilot_organizations_v1',{});
      assert.equal(directory.status,200,'Scoped TEST actor organization reader');
      assert.deepEqual(directory.json.organizations.map(o=>o.id),[org],role+' must belong only to the new DEMO organization');
    }
    const scoped=psql(test,`BEGIN READ ONLY;
      SET LOCAL request.jwt.claim.sub=${lit(owner)};
      \\pset tuples_only on
      \\pset format unaligned
      SELECT coalesce(json_agg(b),'[]') FROM (SELECT id,organization_id FROM public.buildings
        WHERE app_private.can_edit_invoice_building_v1(id)) b;
      ROLLBACK;`);
    const editable=JSON.parse(scoped.stdout.trim());
    assert.deepEqual(editable.map(b=>b.id).sort(),[f.building_id,virtual].sort(),'Overdue writer must see just the two DEMO buildings');
    assert(editable.every(b=>b.organization_id===org));
    variables.RENT_SUPPORT_OVERDUE_SCOPE_PROOF=join(fixtureDir,'overdue-scope.json');
    await writeFile(variables.RENT_SUPPORT_OVERDUE_SCOPE_PROOF,JSON.stringify({actor:owner,organization:org,canonical_editable_buildings:editable}));
    f.party_id=(await rpc('register_rent_support_party_v1',{p_organization_id:org,p_building_id:f.building_id,p_profile_id:owner,
      p_display_name:marker+' sale',p_reason:'Fixture TEST',p_request_id:id()})).party_id;
    assert.ok(f.party_id);
    templatePath=owner+'/'+marker+'/'+template+'.docx'; await writeRecovery();
    const bytes=docxTemplate();
    await http('/storage/v1/object/document-templates/'+templatePath,'POST',bytes,{...adminHeaders,'content-type':mime});
    const templateName=marker+' lịch hỗ trợ';
    psql(test,`INSERT INTO public.document_templates(id,organization_id,user_id,code,name,category,type,file_name,file_url,file_size,file_type,is_active,description)
      VALUES(${lit(template)},${lit(org)},${lit(owner)},${lit(template)},${lit(templateName)},'CONTRACT_NEW','lease_contract','schedule.docx',
        ${lit(url+'/storage/v1/object/authenticated/document-templates/'+templatePath)},${bytes.length},'docx',true,${lit(marker)});`);
    for (const key of ['draft','role_draft']) {
      const {room,customer,name,phone,identity}=newRoom(test,f,owner,key);
      const draft=id(), payload={form:{room_id:room,signed_date:'2026-09-20',start_date:'2026-09-20',end_date:'2027-09-20',
        rent_price:5000000,total_deposit:0,payment_cycle:'MONTHLY',start_billing_date:'2026-09-20',end_billing_date:'2026-10-05',notes:marker,discount_months:0,discount_amount_per_month:0},
        customers:[{id:customer,full_name:name,phone,id_number:identity,is_representative:true,notes:null}],services:[],use_custom_services:false,
        owner:{name:marker,phone:'0900000001',birthday:'',id_number:'000000000001',id_issue_place:'TEST',id_issue_date:'2020-01-01'},
        ...(key==='role_draft'?{rent_support:supportPlan(f.party_id)}:{})};
      const saved=await rpc('save_contract_draft',{p_organization_id:org,p_building_id:f.building_id,p_room_id:room,p_payload:payload,
        p_template_id:template,p_draft_id:draft,p_expected_revision:null,p_request_id:id()});
      assert.equal(saved.id,draft); assert.equal(saved.revision,1);
      f[key]={id:draft,room_id:room,customer_name:name,...(key==='draft'?{template_name:templateName}:{})};
    }
    for (const key of kinds) {
      const {subject}=newRoom(test,f,owner,key,true);
      installPlan(test,f,owner,subject.contract_id,key==='bonus_first'?'BONUS_THEN_COMMISSION':'COMMISSION_ONLY');
      f.subjects[key]=subject;
    }
    const {subject}=newRoom(test,f,owner,'bonus-coc',true);
    const requestId=id();
    await rpc('prepare_commission_requests_v1',{p_organization_id:org,p_intents:[{contract_id:subject.contract_id,kind:'sale',
      request_id:requestId,amount:500000,voucher_date:'2026-09-30',account_id:f.account_id,commission_reason:'Khôi phục thưởng cọc cũ cho fixture TEST.'}]});
    const bonus=await rpc('execute_commission_request_v1',{p_organization_id:org,p_contract_id:subject.contract_id,p_kind:'sale',p_request_id:requestId});
    const deposit=id(),claim=id();
    psql(test,`BEGIN; SET LOCAL session_replication_role=replica;
      UPDATE public.income_expenses SET contract_id=NULL WHERE id=${lit(bonus.id)} AND organization_id=${lit(org)} AND contract_id=${lit(subject.contract_id)};
      INSERT INTO public.income_expenses(id,user_id,organization_id,contract_id,building_id,type,code,name,approval_status,total_amount,voucher_date)
        VALUES(${lit(deposit)},${lit(owner)},${lit(org)},${lit(subject.contract_id)},${lit(f.building_id)},'INCOME',${lit('QA-'+deposit)},${lit(marker)},'APPROVED',1000000,'2026-09-30');
      INSERT INTO app_private.sale_bonus_claims(id,organization_id,deposit_voucher_id,bonus_voucher_id,amount,created_by)
        VALUES(${lit(claim)},${lit(org)},${lit(deposit)},${lit(bonus.id)},500000,${lit(owner)}); COMMIT;`);
    installPlan(test,f,owner,subject.contract_id,'BONUS_THEN_COMMISSION');
    const candidate=await rpc('read_rent_support_deposit_candidate_v1',{p_organization_id:org,p_contract_id:subject.contract_id});
    assert.equal(candidate.state,'NEEDS_REVIEW'); assert.equal(candidate.verification?.claim_id,claim);
    f.deposit_v3={...subject,deposit_claim_id:claim,deposit_voucher_id:deposit,bonus_voucher_id:bonus.id,bonus_gross:'500000'};
    await writeFile(fixtureFile,JSON.stringify(f));
    await assertTestLease(lease,test);
    return await run(variables);
  } finally {
    await withTestCleanup(lease,test,async cleanupLease=>{
      await assertTestLease(cleanupLease,test);
      // Remove exact objects through Storage first. Signing may have committed before the UI response arrived.
      const files=psqlJson(test,`SELECT bucket_id,name FROM storage.objects o WHERE
        (bucket_id='document-templates' AND name=${lit(templatePath||'')}) OR
        (bucket_id IN ('contract-draft-documents','contract-signed-documents') AND split_part(name,'/',1)=${lit(org)}) OR
        (bucket_id='contract-signed-documents' AND EXISTS(SELECT FROM public.contract_draft_signings s WHERE s.organization_id=${lit(org)} AND s.official_document_path=o.name))`);
      for (const file of files) await http('/storage/v1/object/'+file.bucket_id,'DELETE',JSON.stringify({prefixes:[file.name]}));
      const cleanup=await readFile(new URL('./rent-support-fixture-cleanup.sql',import.meta.url),'utf8');
      psql(test,`BEGIN; SET LOCAL lock_timeout='15s'; SET LOCAL statement_timeout='120s'; SET LOCAL session_replication_role=replica;
        SELECT set_config('test_fixture.organization',${lit(org)},true),set_config('test_fixture.marker',${lit(marker)},true);
        ${cleanup} COMMIT;`);
      assert.equal(psqlJson(test,`SELECT count(*) n FROM public.organizations WHERE id=${lit(org)}`)[0].n,0);
      for(const [email,userId] of identities) {
        await assertTestLease(cleanupLease,test);
        const matches=psqlJson(test,'SELECT id FROM auth.users WHERE email='+lit(email));
        await retireRentSupportLogin({userId,matches,creationPending:pendingCreationEmail===email,
          retire:ownedId=>http('/auth/v1/admin/users/'+ownedId,'DELETE',JSON.stringify({should_soft_delete:true})),
          readAccess:ownedId=>psqlJson(test,`SELECT
            EXISTS(SELECT FROM auth.users WHERE (id=${lit(ownedId)} AND deleted_at IS NULL) OR email=${lit(email)}) AS login,
            EXISTS(SELECT FROM auth.sessions WHERE user_id=${lit(ownedId)}) AS sessions,
            EXISTS(SELECT FROM public.organization_memberships WHERE user_id=${lit(ownedId)} AND status='ACTIVE') AS membership`)[0],
        });
      }
      assert.equal(psqlJson(test,`SELECT count(*) n FROM auth.users WHERE email IN (${[...identities.keys()].map(lit).join(',')||'NULL'})`)[0].n,0);
    },ownership);
  }
}
