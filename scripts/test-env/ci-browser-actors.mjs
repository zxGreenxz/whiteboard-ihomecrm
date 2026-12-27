import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {assertTestLease,markTestCleanupRequired,withTestCleanup} from './lock.mjs';
import {lit,psql,psqlJson} from './lib.mjs';

const demo = 'dddd0000-0000-4000-8000-000000000001';
const defaultRoles = ['chunha','ketoan','quanly','quanly2'];

function attachMembership(test, sourceEmail, id, email) {
  // Copy only current assignments belonging to this demo organization. All writes are scoped to the new actor.
  psql(test, `BEGIN;
    DO $actor$
    DECLARE demo_org constant uuid := ${lit(demo)}; reference public.organization_memberships%ROWTYPE;
      member_id uuid; new_binding uuid; new_override uuid; row record;
    BEGIN
      SELECT m.* INTO STRICT reference FROM public.organization_memberships m JOIN auth.users u ON u.id=m.user_id
        JOIN public.organizations o ON o.id=m.organization_id AND o.is_demo
        WHERE o.id=demo_org AND m.status='ACTIVE' AND u.email=${lit(sourceEmail)} AND m.revoked_at IS NULL
          AND (m.valid_to IS NULL OR m.valid_to>now());
      IF NOT EXISTS (SELECT FROM auth.users u WHERE u.id=${lit(id)} AND u.email=${lit(email)})
        OR EXISTS (SELECT FROM public.organization_memberships WHERE user_id=${lit(id)}) THEN
        RAISE EXCEPTION 'Unexpected CI fixture identity'; END IF;
      INSERT INTO public.organization_memberships(organization_id,user_id,member_type,status,valid_from,activated_at)
        VALUES(demo_org,${lit(id)},reference.member_type,'ACTIVE',now(),now()) RETURNING id INTO member_id;
      FOR row IN SELECT b.* FROM public.role_bindings b WHERE b.membership_id=reference.id AND b.organization_id=demo_org
        AND (b.valid_from IS NULL OR b.valid_from<=now()) AND (b.valid_to IS NULL OR b.valid_to>now()) LOOP
        INSERT INTO public.role_bindings(organization_id,membership_id,role_id,valid_from,valid_to)
          VALUES(demo_org,member_id,row.role_id,now(),row.valid_to) RETURNING id INTO new_binding;
        INSERT INTO public.role_binding_scopes(organization_id,role_binding_id,scope_id)
          SELECT demo_org,new_binding,scope_id FROM public.role_binding_scopes WHERE role_binding_id=row.id AND organization_id=demo_org;
      END LOOP;
      FOR row IN SELECT o.* FROM public.member_permission_overrides o WHERE o.membership_id=reference.id AND o.organization_id=demo_org
        AND o.revoked_at IS NULL AND (o.expires_at IS NULL OR o.expires_at>now()) LOOP
        INSERT INTO public.member_permission_overrides(organization_id,membership_id,permission_key,effect,reason,scope_mode,expires_at)
          VALUES(demo_org,member_id,row.permission_key,row.effect,'CI TEST fixture',row.scope_mode,row.expires_at) RETURNING id INTO new_override;
        INSERT INTO public.member_override_scopes(organization_id,override_id,scope_id)
          SELECT demo_org,new_override,scope_id FROM public.member_override_scopes WHERE override_id=row.id AND organization_id=demo_org;
      END LOOP;
      INSERT INTO public.staff_assignments(organization_id,user_id,staff_id,role_id,building_id,area_id,permissions)
        SELECT demo_org,user_id,${lit(id)},role_id,building_id,area_id,permissions FROM public.staff_assignments
        WHERE organization_id=demo_org AND staff_id=reference.user_id;
      INSERT INTO public.user_roles(organization_id,user_id,role_id)
        SELECT demo_org,${lit(id)},role_id FROM public.user_roles WHERE organization_id=demo_org AND user_id=reference.user_id;
      INSERT INTO public.cashbook_possession_bindings(organization_id,membership_id,cashbook_id,possession_kind,valid_from,valid_to,reason)
        SELECT demo_org,member_id,cashbook_id,possession_kind,now(),valid_to,'CI TEST fixture' FROM public.cashbook_possession_bindings
        WHERE membership_id=reference.id AND organization_id=demo_org AND valid_from<=now() AND (valid_to IS NULL OR valid_to>now());
    END $actor$;
    COMMIT;`);
}

export async function withDemoBrowserActors(context,lease,run,{profitOwner=false,contractOrganization,voucherActors=false}={}) {
  const {cred,test,url} = context;
  const organization = contractOrganization ?? demo;
  if (contractOrganization) {
    assert.equal(cred.testRef,'hzulujxgonszuleqticb');
    assert.equal(url,'https://' + cred.testRef + '.supabase.co');
    assert.match(contractOrganization,/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.notEqual(contractOrganization,demo);
    assert.equal(psqlJson(test,'SELECT id FROM public.organizations WHERE id='+lit(contractOrganization)).length,0);
  }
  assert.ok(cred.testSecretKey,'TEST auth administrator key is required to provision disposable browser roles');
  const headers = {apikey:cred.testSecretKey,Authorization:'Bearer '+cred.testSecretKey,'Content-Type':'application/json'};
  const actorCleanup = Symbol('DEMO actor cleanup');
  // useAccounts only includes DEMO-coded accounts for a demo.* identity.
  if (voucherActors) {
    assert.equal(organization,demo);
    assert.equal(cred.testRef,'hzulujxgonszuleqticb');
    assert.equal(url,'https://'+cred.testRef+'.supabase.co');
  }
  const prefix = (voucherActors?'demo.':'')+'ci-fleet-'+randomUUID()+'-';
  const created = new Map();
  const env = {};
  let uncertainWrite = false;
  try {
    await assertTestLease(lease,test);
    markTestCleanupRequired(lease,test,actorCleanup,()=>({
      kind:'demo-actors',project:cred.testRef,organizationId:organization,users:[...created],
    }));
    const roles = contractOrganization ? ['chunha','deposit_maker'] : profitOwner ? [...defaultRoles,'profit_owner'] : defaultRoles;
    for (const role of roles) {
      await assertTestLease(lease,test);
      const email = prefix+role+'@example.invalid';
      const password = randomBytes(32).toString('base64url');
      created.set(email,null);
      uncertainWrite = true;
      const response = await fetch(url+'/auth/v1/admin/users',{method:'POST',headers,redirect:'error',signal:AbortSignal.timeout(45_000),
        body:JSON.stringify({email,password,email_confirm:true,user_metadata:{full_name:'CI TEST '+role}})});
      if (response.status<500) uncertainWrite = false;
      assert.equal(response.status,200,'TEST auth actor creation failed');
      const {id} = await response.json();
      assert.match(id,/^[a-f0-9-]{36}$/);
      created.set(email,id);
      const sourceRole = role==='profit_owner' ? 'chunha' : role;
      if (!contractOrganization) attachMembership(test,'demo.'+sourceRole+'@username.ihomecrm.local',id,email);
      const key = role.toUpperCase();
      env['FLEET_EMAIL_'+key]=email;
      env['FLEET_PASS_'+key]=password;
      env['FLEET_USER_ID_'+key]=id;
    }
    return await run(env);
  } finally {
    if (created.size) await withTestCleanup(lease,test,async (cleanupLease, runSql) => {
      const rows = async select => JSON.parse((await runSql(
        "SELECT COALESCE(json_agg(row_to_json(found)), '[]'::json) FROM (" + select + ") AS found;"
      )).trim());
      for (const [email,id] of created) {
        await assertTestLease(cleanupLease,test);
        const users = await rows('SELECT id FROM auth.users WHERE email='+lit(email));
        if (!users.length) {
          if (id) {
            const [state]=await rows(`SELECT EXISTS(SELECT FROM auth.users WHERE id=${lit(id)} AND deleted_at IS NULL)
              OR EXISTS(SELECT FROM auth.sessions WHERE user_id=${lit(id)})
              OR EXISTS(SELECT FROM public.organization_memberships WHERE user_id=${lit(id)} AND status='ACTIVE') AS active`);
            assert.equal(state.active,false,'Temporary actor changed email before retirement was confirmed');
          }
          continue;
        }
        assert.equal(users.length,1);
        if (id) assert.equal(users[0].id,id);
        const owned = lit(users[0].id);
        // A single statement revokes every grant atomically on the leased session.
        await runSql(`WITH memberships AS MATERIALIZED (
            SELECT id FROM public.organization_memberships WHERE organization_id=${lit(organization)} AND user_id=${owned}
          ), revoke_staff AS (
            DELETE FROM public.staff_assignments WHERE organization_id=${lit(organization)} AND staff_id=${owned}
          ), revoke_roles AS (
            DELETE FROM public.user_roles WHERE organization_id=${lit(organization)} AND user_id=${owned}
          ), end_voucher_grants AS (
            UPDATE public.member_permission_overrides SET revoked_at=clock_timestamp()
            WHERE organization_id=${lit(organization)} AND membership_id IN (SELECT id FROM memberships)
              AND reason='CI TEST voucher only' AND revoked_at IS NULL
          ), end_possession AS (
            UPDATE public.cashbook_possession_bindings SET valid_to=clock_timestamp()
            WHERE organization_id=${lit(organization)} AND membership_id IN (SELECT id FROM memberships)
              AND (valid_to IS NULL OR valid_to>clock_timestamp())
          )
          UPDATE public.organization_memberships SET status='REVOKED',revoked_at=clock_timestamp(),version=version+1
          WHERE id IN (SELECT id FROM memberships) AND status<>'REVOKED';`);
        if (voucherActors && env.FLEET_USER_ID_CHUNHA) {
          await runSql(`DELETE FROM public.roles WHERE organization_id=${lit(organization)}
            AND user_id=${lit(env.FLEET_USER_ID_CHUNHA)} AND name='ci-voucher-'||${owned}
            AND description='Disposable TEST voucher creator' AND NOT is_system;`);
        }
        const [remaining]=await rows(`SELECT count(*)::int AS active FROM public.member_permission_overrides x
          JOIN public.organization_memberships m ON m.id=x.membership_id
          WHERE m.user_id=${owned} AND m.organization_id=${lit(organization)}
            AND x.reason='CI TEST voucher only' AND x.revoked_at IS NULL`);
        assert.equal(remaining.active,0,'Temporary voucher grants must be revoked');
        // Keep the actor UUID of immutable meter evidence and accounting documents. GoTrue removes sign-in credentials.
        const response=await fetch(url+'/auth/v1/admin/users/'+users[0].id,{method:'DELETE',headers,redirect:'error',signal:AbortSignal.timeout(45_000),
          body:JSON.stringify({should_soft_delete:true})});
        assert.equal(response.status,200,'Temporary TEST actor cleanup failed');
        const [retired]=await rows(
          'SELECT EXISTS(SELECT FROM auth.users WHERE id='+owned+' AND deleted_at IS NOT NULL AND email IS DISTINCT FROM '+lit(email)+') AS removed, '+
          'EXISTS(SELECT FROM auth.sessions WHERE user_id='+owned+') AS sessions, '+
          "EXISTS(SELECT FROM public.organization_memberships WHERE user_id="+owned+" AND status='ACTIVE') AS active_membership");
        assert.deepEqual(retired,{removed:true,sessions:false,active_membership:false},'Temporary actor retains a sign-in or active tenant membership');
      }
      assert.equal(uncertainWrite,false,'TEST auth write outcome uncertain; hold TEST lease for recovery');
    },actorCleanup);
  }
}

// Run only for these finance cases. Temporary identities are retired by withDemoBrowserActors.
export function configureVoucherActors({test,cred},env,files) {
  assert.equal(cred.testRef,'hzulujxgonszuleqticb');
  const requests=[
    ['ie-create.spec.ts','CHUNHA'],['ie-create.spec.ts','KETOAN'],
    ['finance-v2.spec.ts','KETOAN'],['ie-income-auto-approve.spec.ts','QUANLY'],
    ['ie-deposit-all-buildings.spec.ts','QUANLY2'],['ie-deposit-all-buildings.spec.ts','CHUNHA'],['income-voucher-cancel.spec.ts','CHUNHA'],
    ['ie-income-auto-approve.spec.ts','CHUNHA'],
  ];
  for(const [name,role] of requests) {
    if(!files.some(file=>file==='.e2e-fleet/specs/'+name))continue;
    assert.equal(files.length,1,'Voucher permissions require an isolated spec');
    const id=env['FLEET_USER_ID_'+role];
    const email=env['FLEET_EMAIL_'+role];
    assert.match(email,/^demo\.ci-fleet-[a-f0-9-]{36}-(chunha|ketoan|quanly|quanly2)@example\.invalid$/);
    assert.ok(email.endsWith('-'+role.toLowerCase()+'@example.invalid'));
    const principal = env.FLEET_USER_ID_CHUNHA;
    assert.equal(env.FLEET_EMAIL_CHUNHA,email.replace('-'+role.toLowerCase()+'@','-chunha@'));
    psql(test,`DO $fixture$
    DECLARE org constant uuid := ${lit(demo)}; member_id uuid; book uuid; org_scope uuid; legacy_role uuid;
    BEGIN
      SELECT m.id INTO STRICT member_id FROM public.organization_memberships m
        JOIN auth.users u ON u.id=m.user_id JOIN public.organizations o ON o.id=m.organization_id
        WHERE o.id=org AND o.is_demo AND u.id=${lit(id)} AND u.email=${lit(email)}
          AND m.member_type=${lit(role==='CHUNHA'?'OWNER':'STAFF')} AND m.status='ACTIVE' AND m.revoked_at IS NULL;
      IF NOT EXISTS(SELECT FROM public.organization_memberships m JOIN auth.users u ON u.id=m.user_id
          WHERE m.organization_id=org AND m.status='ACTIVE' AND m.member_type='OWNER'
            AND u.id=${lit(principal)} AND u.email=${lit(env.FLEET_EMAIL_CHUNHA)})
        THEN RAISE EXCEPTION 'Missing temporary voucher owner'; END IF;
      -- Keep legacy fixtures for older TEST schemas. The new writer checks V3 by building.
      INSERT INTO public.roles(organization_id,user_id,name,description,permissions)
        VALUES(org,${lit(principal)},'ci-voucher-'||${lit(id)},'Disposable TEST voucher creator',
               '{"income_expenses":{"create":true}}') RETURNING id INTO legacy_role;
      INSERT INTO public.staff_assignments(organization_id,user_id,staff_id,role_id,building_id)
        SELECT org,${lit(principal)},${lit(id)},legacy_role,b.id FROM public.buildings b
        WHERE b.organization_id=org AND b.deleted_at IS NULL
          AND (${name==='ie-create.spec.ts'?'NOT b.is_virtual':'true'}) AND b.name=ANY(${name==='ie-create.spec.ts'?"ARRAY['DEMO Toà B']":name==='ie-deposit-all-buildings.spec.ts'?"ARRAY['DEMO Toà D']":role==='CHUNHA'?"ARRAY['DEMO Toà A','DEMO Toà B']":"ARRAY['DEMO Toà A']"});
      IF NOT FOUND THEN RAISE EXCEPTION 'Missing TEST building'; END IF;
      SELECT id INTO STRICT book FROM public.accounts WHERE organization_id=org
        AND name='DEMO Quỹ tiền mặt' AND NOT is_virtual AND deleted_at IS NULL;
      INSERT INTO public.cashbook_possession_bindings(organization_id,membership_id,cashbook_id,possession_kind,reason)
        SELECT org,member_id,book,'CUSTODIAN','CI TEST voucher actor'
        WHERE NOT EXISTS(SELECT FROM public.cashbook_possession_bindings x WHERE x.membership_id=member_id
          AND x.cashbook_id=book AND x.valid_to IS NULL AND x.possession_kind='CUSTODIAN');
      IF ${role!=='CHUNHA'?'true':'false'} THEN
        SELECT id INTO STRICT org_scope FROM public.authorization_scopes
          WHERE organization_id=org AND scope_type='ORGANIZATION';
        WITH created AS (
          INSERT INTO public.member_permission_overrides(organization_id,membership_id,permission_key,effect,reason,scope_mode)
            SELECT org,member_id,v.permission_key,v.effect,'CI TEST voucher only','ORGANIZATION'
              FROM (VALUES ('categories.view','ALLOW'),('buildings.view','DENY'),
                           ('income_expenses.all_buildings','ALLOW'),('income_expenses.approve','DENY')) v(permission_key,effect)
              WHERE v.permission_key='categories.view'
                 OR (v.permission_key='income_expenses.approve' AND ${role==='KETOAN'?'true':'false'})
                 OR (v.permission_key IN ('buildings.view','income_expenses.all_buildings') AND ${role==='QUANLY2'?'true':'false'})
            RETURNING id
        )
        INSERT INTO public.member_override_scopes(organization_id,override_id,scope_id)
          SELECT org,id,org_scope FROM created;
      END IF;
    END $fixture$;`);
  }
}
