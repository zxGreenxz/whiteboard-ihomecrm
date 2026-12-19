import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {assertTestLease,markTestCleanupRequired,withTestCleanup} from './lock.mjs';
import {lit,psql,psqlJson} from './lib.mjs';

const demo = 'dddd0000-0000-4000-8000-000000000001';
const defaultRoles = ['chunha','ketoan','quanly','quanly2'];

function attachMembership(test, sourceEmail, id, email, reportReader) {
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
      IF ${reportReader ? 'TRUE' : 'FALSE'} THEN
        -- New TEST members only. Preserve their building scope and keep restricted finance denied.
        IF EXISTS (SELECT FROM public.member_permission_overrides WHERE membership_id=member_id
                   AND permission_key='reports_finance.analysis') THEN
          RAISE EXCEPTION 'Unexpected report override in DEMO template';
        END IF;
        INSERT INTO public.member_permission_overrides(organization_id,membership_id,permission_key,effect,scope_mode,reason,expires_at)
          VALUES (demo_org,member_id,'reports_finance.analysis','ALLOW','SCOPED','CI TEST report reader',now()+interval '30 minutes')
          RETURNING id INTO new_override;
        INSERT INTO public.member_override_scopes(organization_id,override_id,scope_id)
          SELECT DISTINCT demo_org,new_override,s.id FROM public.role_bindings b
          JOIN public.role_binding_scopes rs ON rs.organization_id=b.organization_id AND rs.role_binding_id=b.id
          JOIN public.authorization_scopes allowed ON allowed.organization_id=b.organization_id AND allowed.id=rs.scope_id
          JOIN public.authorization_scopes s ON s.organization_id=b.organization_id AND s.scope_type='BUILDING'
            AND (allowed.scope_type='ORGANIZATION' OR allowed.id=s.id)
          JOIN public.buildings building ON building.organization_id=s.organization_id AND building.id=s.building_id
            AND NOT building.is_virtual AND building.deleted_at IS NULL
          WHERE b.membership_id=member_id AND b.organization_id=demo_org;
        IF NOT FOUND THEN RAISE EXCEPTION 'Missing DEMO scope for report reader'; END IF;
      END IF;
    END $actor$;
    COMMIT;`);
}

export async function withDemoBrowserActors(context,lease,run,{profitOwner=false,contractOrganization,reportReaders=false}={}) {
  const {cred,test,url} = context;
  const organization = contractOrganization ?? demo;
  if (reportReaders) {
    assert.equal(cred.testRef,'hzulujxgonszuleqticb');
    assert.equal(url,'https://'+cred.testRef+'.supabase.co');
    assert.ok(!contractOrganization && !profitOwner);
  }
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
  const prefix = 'ci-fleet-'+randomUUID()+'-';
  const created = new Map();
  const env = {};
  let uncertainWrite = false;
  try {
    await assertTestLease(lease,test);
    markTestCleanupRequired(lease,test,actorCleanup,()=>({
      kind:'demo-actors',project:cred.testRef,organizationId:organization,users:[...created],
    }));
    const roles = reportReaders ? ['ketoan','quanly'] : contractOrganization ? ['chunha','deposit_maker'] : profitOwner ? [...defaultRoles,'profit_owner'] : defaultRoles;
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
      if (!contractOrganization) attachMembership(test,'demo.'+sourceRole+'@username.ihomecrm.local',id,email,reportReaders);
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
        if (reportReaders) {
          const where = "x.membership_id=m.id AND m.user_id="+owned+" AND x.organization_id="+lit(demo)+
            " AND m.organization_id=x.organization_id AND x.reason='CI TEST report reader' AND x.permission_key='reports_finance.analysis'";
          await runSql(`WITH removed AS (
            DELETE FROM public.member_override_scopes s USING public.member_permission_overrides x, public.organization_memberships m
            WHERE s.override_id=x.id AND s.organization_id=x.organization_id AND ${where}
          ) DELETE FROM public.member_permission_overrides x USING public.organization_memberships m WHERE ${where};`);
          assert.deepEqual(await rows('SELECT x.id FROM public.member_permission_overrides x, public.organization_memberships m WHERE '+where),[]);
        }
        // A single statement revokes every grant atomically on the leased session.
        await runSql(`WITH memberships AS MATERIALIZED (
            SELECT id FROM public.organization_memberships WHERE organization_id=${lit(organization)} AND user_id=${owned}
          ), revoke_staff AS (
            DELETE FROM public.staff_assignments WHERE organization_id=${lit(organization)} AND staff_id=${owned}
          ), revoke_roles AS (
            DELETE FROM public.user_roles WHERE organization_id=${lit(organization)} AND user_id=${owned}
          ), end_possession AS (
            UPDATE public.cashbook_possession_bindings SET valid_to=clock_timestamp()
            WHERE organization_id=${lit(organization)} AND membership_id IN (SELECT id FROM memberships)
              AND (valid_to IS NULL OR valid_to>clock_timestamp())
          )
          UPDATE public.organization_memberships SET status='REVOKED',revoked_at=clock_timestamp(),version=version+1
          WHERE id IN (SELECT id FROM memberships) AND status<>'REVOKED';`);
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
