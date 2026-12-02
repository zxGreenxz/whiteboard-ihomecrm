import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import PizZip from 'pizzip';
import { lit, psql, psqlJson } from './lib.mjs';
import { assertTestLease, markTestCleanupRequired, withTestCleanup } from './lock.mjs';

const org='dddd0000-0000-4000-8000-000000000001';
const ref='hzulujxgonszuleqticb';
const mime='application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const ns='http://schemas.openxmlformats.org/';
function templateBytes(){
  const zip=new PizZip();
  zip.file('[Content_Types].xml',`<Types xmlns="${ns}package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`);
  zip.file('_rels/.rels',`<Relationships xmlns="${ns}package/2006/relationships"><Relationship Id="rId1" Type="${ns}officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`);
  zip.file('word/document.xml',`<w:document xmlns:w="${ns}wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>{CONTRACT_NUMBER}</w:t></w:r></w:p><w:p><w:r><w:t>{REPRESENT_NAME}</w:t></w:r></w:p><w:sectPr/></w:body></w:document>`);
  return zip.generate({type:'nodebuffer'});
}

export function signingFixtureCleanupSql({draft,room,customer,template,marker,owner}){
  return `BEGIN; SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='30s';
        CREATE TEMP TABLE signing_fixture_contract ON COMMIT DROP AS SELECT c.id FROM public.contracts c
          JOIN public.contract_draft_signings s ON s.contract_id=c.id WHERE s.draft_id=${lit(draft)}
          AND s.room_id=${lit(room)} AND c.room_id=s.room_id AND s.organization_id=${lit(org)} AND s.signed_by=${lit(owner.id)};
        -- Giữ các khoá ngoại hoạt động khi dọn bản ký, bản nháp và biên bàn giao của phòng fixture không có đồng hồ.
        DO $guard$ BEGIN
          IF (SELECT count(*) FROM pg_catalog.pg_trigger WHERE tgenabled='O' AND
            ((tgrelid='public.contract_draft_signings'::regclass AND tgname='guard_contract_draft_signing_source_v1')
            OR (tgrelid='public.contract_drafts'::regclass AND tgname='guard_signed_contract_draft_v1')
            OR (tgrelid='public.contract_meter_boundary_sets'::regclass AND tgname='guard_meter_boundary_set_history')))<>3
          THEN RAISE EXCEPTION 'Signing fixture guard state changed'; END IF;
        END $guard$;
        ALTER TABLE public.contract_draft_signings DISABLE TRIGGER guard_contract_draft_signing_source_v1;
        ALTER TABLE public.contract_drafts DISABLE TRIGGER guard_signed_contract_draft_v1;
        DELETE FROM public.contract_draft_signings WHERE draft_id=${lit(draft)} AND signed_by=${lit(owner.id)} AND room_id=${lit(room)};
        DELETE FROM public.contract_draft_documents WHERE draft_id=${lit(draft)} AND created_by=${lit(owner.id)};
        DELETE FROM public.contract_draft_versions WHERE draft_id=${lit(draft)} AND created_by=${lit(owner.id)};
        DELETE FROM public.contract_drafts WHERE id=${lit(draft)} AND room_id=${lit(room)} AND created_by=${lit(owner.id)};
        ALTER TABLE public.contract_draft_signings ENABLE TRIGGER guard_contract_draft_signing_source_v1;
        ALTER TABLE public.contract_drafts ENABLE TRIGGER guard_signed_contract_draft_v1;
        ALTER TABLE public.contract_meter_boundary_sets DISABLE TRIGGER guard_meter_boundary_set_history;
        DELETE FROM public.contract_meter_boundary_sets WHERE contract_id IN (SELECT id FROM signing_fixture_contract)
          AND room_id=${lit(room)} AND kind='MOVE_IN' AND state='VERIFIED' AND revision=1 AND recorded_by=${lit(owner.id)};
        ALTER TABLE public.contract_meter_boundary_sets ENABLE TRIGGER guard_meter_boundary_set_history;
        DELETE FROM public.contract_customers WHERE contract_id IN (SELECT id FROM signing_fixture_contract) AND customer_id=${lit(customer)};
        DELETE FROM public.contracts WHERE id IN (SELECT id FROM signing_fixture_contract);
        DELETE FROM public.room_price_history WHERE room_id=${lit(room)};
        DELETE FROM public.rooms WHERE id=${lit(room)} AND description=${lit(marker)} AND organization_id=${lit(org)};
        DELETE FROM public.customers WHERE id=${lit(customer)} AND notes=${lit(marker)} AND organization_id=${lit(org)};
        DELETE FROM public.document_templates WHERE id=${lit(template)} AND description=${lit(marker)} AND user_id=${lit(owner.id)};
        SET CONSTRAINTS ALL IMMEDIATE;`;
}

export async function withDraftDeleteFixture(options,run) {
  const {context:{test,cred},lease,env}=options;
  assert.equal(cred.testRef,ref);
  const manager=env.FLEET_USER_ID_QUANLY, email=env.FLEET_EMAIL_QUANLY, owner=env.FLEET_USER_ID_CHUNHA;
  assert.match(manager,/^[a-f0-9-]{36}$/);
  assert.match(owner,/^[a-f0-9-]{36}$/);
  // Only the account provisioned for this run receives a denial. Select a building within its actual read scope.
  assert.match(email,/^ci-fleet-[a-f0-9-]{36}-quanly@example[.]invalid$/);
  const override=randomUUID(),reason='E2E draft delete '+override,cleanup=Symbol(reason);
  await assertTestLease(lease,test);
  markTestCleanupRequired(lease,test,cleanup,()=>({
    kind:'draft-delete',project:ref,organizationId:org,overrideId:override,
  }));
  try {
    const scope=psql(test,`BEGIN; SET LOCAL lock_timeout='5s';
      INSERT INTO public.member_permission_overrides(id,organization_id,membership_id,permission_key,effect,reason,scope_mode,expires_at)
        SELECT ${lit(override)},m.organization_id,m.id,'contracts.delete','DENY',${lit(reason)},'ORGANIZATION',now()+interval '1 hour'
        FROM public.organization_memberships m JOIN auth.users u ON u.id=m.user_id JOIN public.organizations o ON o.id=m.organization_id
        WHERE o.id=${lit(org)} AND o.is_demo AND m.status='ACTIVE' AND m.user_id=${lit(manager)} AND u.email=${lit(email)};
      INSERT INTO public.member_override_scopes(organization_id,override_id,scope_id)
        SELECT s.organization_id,x.id,s.id FROM public.authorization_scopes s
        JOIN public.member_permission_overrides x ON x.organization_id=s.organization_id
        WHERE x.id=${lit(override)} AND s.organization_id=${lit(org)} AND s.scope_type='ORGANIZATION';
      \\pset tuples_only on
      \\pset format unaligned
      SELECT b.id FROM public.buildings b WHERE b.organization_id=${lit(org)} AND b.deleted_at IS NULL AND NOT coalesce(b.is_virtual,false)
        AND EXISTS(SELECT 1 FROM public.member_permission_overrides WHERE id=${lit(override)} AND reason=${lit(reason)})
        AND (SELECT allowed FROM app_private.authorize_tenant_action_v3(${lit(manager)},${lit(org)},'contracts.view',b.id,NULL))
        AND NOT (SELECT allowed FROM app_private.authorize_tenant_action_v3(${lit(manager)},${lit(org)},'contracts.delete',b.id,NULL))
        AND (SELECT allowed FROM app_private.authorize_tenant_action_v3(${lit(owner)},${lit(org)},'contracts.delete',b.id,NULL))
        ORDER BY b.id LIMIT 1;
      COMMIT;`).stdout.trim();
    assert.match(scope,/^[a-f0-9-]{36}$/,'No DEMO building permits the manager to view this draft and only the owner to delete it');
    await withContractDraftSigningFixture({...options,deleteBuilding:scope},run);
  } finally {
    await withTestCleanup(lease,test,async held=>{
      await assertTestLease(held,test);
      psql(test,`BEGIN;
        DELETE FROM public.member_override_scopes s USING public.member_permission_overrides x,public.organization_memberships m
        WHERE s.override_id=x.id AND x.id=${lit(override)} AND x.organization_id=${lit(org)} AND x.membership_id=m.id AND m.user_id=${lit(manager)} AND x.reason=${lit(reason)};
        DELETE FROM public.member_permission_overrides x USING public.organization_memberships m
        WHERE x.id=${lit(override)} AND x.organization_id=${lit(org)} AND x.membership_id=m.id AND m.user_id=${lit(manager)}
          AND x.reason=${lit(reason)} AND x.permission_key='contracts.delete' AND x.effect='DENY'; COMMIT;`);
      assert.equal(psqlJson(test,'SELECT id FROM public.member_permission_overrides WHERE id='+lit(override)).length,0);
    },cleanup);
  }
}

export async function withContractDraftSigningFixture({context,lease,directory,env,deleteBuilding},run){
  const {test,cred}=context;
  assert.equal(cred.testRef,ref);
  assert(cred.testSecretKey,'TEST Storage secret required for disposable signing documents');
  await assertTestLease(lease,test);
  const [owner]=psqlJson(test,`SELECT m.user_id AS id FROM public.organization_memberships m
    JOIN auth.users u ON u.id=m.user_id JOIN public.organizations o ON o.id=m.organization_id AND o.is_demo
    WHERE o.id=${lit(org)} AND u.email=${lit(env.FLEET_EMAIL_CHUNHA || 'demo.chunha@username.ihomecrm.local')}
      AND m.member_type='OWNER' AND m.status='ACTIVE'`);
  assert(owner,'TEST DEMO signer missing');
  if(env.FLEET_USER_ID_CHUNHA)assert.equal(owner.id,env.FLEET_USER_ID_CHUNHA);
  const [building]=psqlJson(test,`SELECT id FROM public.buildings WHERE organization_id=${lit(org)}
    AND deleted_at IS NULL AND NOT coalesce(is_virtual,false) ${deleteBuilding ? 'AND id='+lit(deleteBuilding) : ''} ORDER BY id LIMIT 1`);
  assert(building,'TEST DEMO building missing');
  const draft=randomUUID(),room=randomUUID(),customer=randomUUID(),template=randomUUID();
  const customerIdNumber=String(parseInt(customer.slice(0,8),16)).padStart(12,'0');
  const marker='E2E-sign-'+draft,customerName='Khách QA '+draft.slice(0,12),templateName='Owned signing DOCX '+draft.slice(0,12);
  const sourcePath=`${owner.id}/${marker}.docx`,bucket='document-templates';
  const origin=`https://${ref}.supabase.co`;
  const artifactDirectory=join(directory,marker);
  await mkdir(artifactDirectory,{recursive:true});
  const fixtureFile=join(artifactDirectory,'fixture.json');
  await writeFile(fixtureFile,JSON.stringify({target:ref,draft,customerName,templateName,artifactDirectory,name:customerName,role:'chunha',canDelete:true,deleteRoleMatrix:Boolean(deleteBuilding)}));
  const storage=async(path,method,body,contentType)=>{
    const response=await fetch(origin+'/storage/v1/object/'+path,{method,body,redirect:'error',signal:AbortSignal.timeout(45000),
      headers:{apikey:cred.testSecretKey,authorization:'Bearer '+cred.testSecretKey,'content-type':contentType}});
    assert(response.ok,`Signing fixture Storage ${method} HTTP ${response.status}`);
  };
  const draftPrefix=`${org}/${building.id}/${draft}/`;
  const filesSql=`SELECT o.bucket_id,o.name FROM storage.objects o WHERE
    (o.bucket_id='document-templates' AND o.name=${lit(sourcePath)}) OR
    (o.bucket_id='contract-draft-documents' AND left(o.name,${draftPrefix.length})=${lit(draftPrefix)}) OR
    (o.bucket_id='contract-signed-documents' AND EXISTS(SELECT FROM public.contract_draft_signings s
      WHERE s.draft_id=${lit(draft)} AND s.organization_id=${lit(org)} AND s.room_id=${lit(room)} AND s.signed_by=${lit(owner.id)} AND s.official_document_path=o.name))`;
  markTestCleanupRequired(lease,test,undefined,()=>({
    kind:'draft-sign',project:ref,organizationId:org,draftId:draft,roomId:room,customerId:customer,
    templateId:template,ownerId:owner.id,buildingId:building.id,
  }));
  try{
    const docx=templateBytes();
    await storage(bucket+'/'+sourcePath,'POST',docx,mime);
    psql(test,`BEGIN;
      INSERT INTO public.document_templates(id,user_id,organization_id,code,name,type,category,file_name,file_url,file_size,file_type,is_default,is_active,description)
        VALUES(${lit(template)},${lit(owner.id)},${lit(org)},${lit('QA'+draft)},${lit(templateName)},'lease_contract','CONTRACT_NEW','fixture.docx',
          ${lit(origin+'/storage/v1/object/public/'+bucket+'/'+sourcePath)},${docx.length},'docx',false,true,${lit(marker)});
      INSERT INTO public.rooms(id,organization_id,building_id,name,description,rent_price,deposit_amount,status)
        VALUES(${lit(room)},${lit(org)},${lit(building.id)},${lit(marker)},${lit(marker)},1000000,0,'AVAILABLE');
      INSERT INTO public.customers(id,organization_id,user_id,full_name,phone,id_number,notes)
        VALUES(${lit(customer)},${lit(org)},${lit(owner.id)},${lit(customerName)},'09'||lpad(floor(random()*100000000)::text,8,'0'),${lit(customerIdNumber)},${lit(marker)});
      SELECT set_config('request.jwt.claim.sub',${lit(owner.id)},true);
      SET LOCAL ROLE authenticated;
      SELECT public.save_contract_draft(${lit(org)},${lit(building.id)},${lit(room)},jsonb_build_object(
        'form',jsonb_build_object('room_id',${lit(room)}::text,'signed_date',d.day,'start_date',d.day,'end_date',d.day+90,
          'rent_price',1000000,'total_deposit',0,'payment_cycle','MONTHLY','start_billing_date',d.day,
          'end_billing_date',(date_trunc('month',d.day::timestamp)+interval '1 month - 1 day')::date,
          'discount_months',0,'discount_amount_per_month',0,'notes',${lit(marker)}),
        'customers',jsonb_build_array(jsonb_build_object('id',c.id,'full_name',c.full_name,'phone',c.phone,'is_representative',true,'notes',NULL,'id_number',c.id_number)),
        'services','[]'::jsonb,'use_custom_services',false),NULL,${lit(draft)},NULL,gen_random_uuid())
        FROM public.customers c CROSS JOIN (SELECT public.org_today_v1(${lit(org)}) AS day) d WHERE c.id=${lit(customer)};
      COMMIT;`);
    assert.equal(psqlJson(test,`SELECT id FROM public.contract_drafts WHERE id=${lit(draft)} AND room_id=${lit(room)}
      AND created_by=${lit(owner.id)} AND payload#>>'{customers,0,id_number}'=${lit(customerIdNumber)}`).length,1,
      'DEMO signing draft must include the synthetic representative identity used to export the document');
    await run({LIFECYCLE_FIXTURE_FILE:fixtureFile});
  }finally{
    await withTestCleanup(lease,test,async cleanupLease=>{
      await assertTestLease(cleanupLease,test);
      const [guard]=psqlJson(test,`SELECT EXISTS(SELECT 1 FROM public.contracts c WHERE c.room_id=${lit(room)} AND
        NOT EXISTS(SELECT 1 FROM public.contract_draft_signings s WHERE s.draft_id=${lit(draft)} AND s.signed_by=${lit(owner.id)} AND s.contract_id=c.id))
        OR EXISTS(SELECT 1 FROM public.income_expenses WHERE room_id=${lit(room)})
        OR EXISTS(SELECT 1 FROM public.invoices i JOIN public.contracts c ON c.id=i.contract_id WHERE c.room_id=${lit(room)}) AS unrelated`);
      assert.equal(guard.unrelated,false,'Signing fixture has money or a contract from another request');
      const cleanupSql=signingFixtureCleanupSql({draft,room,customer,template,marker,owner});
      psql(test,cleanupSql+'ROLLBACK;');
      for(const group of ['contract-signed-documents','contract-draft-documents',bucket]){
        const prefixes=psqlJson(test,filesSql).filter(row=>row.bucket_id===group).map(row=>row.name);
        if(prefixes.length)await storage(group,'DELETE',JSON.stringify({prefixes}),'application/json');
      }
      assert.equal(psqlJson(test,filesSql).length,0,'Signing fixture Storage objects remain');
      psql(test,cleanupSql+'COMMIT;');
      assert.equal(psqlJson(test,`SELECT 1 FROM public.contract_drafts WHERE id=${lit(draft)} UNION ALL
        SELECT 1 FROM public.rooms WHERE id=${lit(room)} UNION ALL SELECT 1 FROM public.customers WHERE id=${lit(customer)}
        UNION ALL SELECT 1 FROM public.document_templates WHERE id=${lit(template)}`).length,0);
    });
  }
}
