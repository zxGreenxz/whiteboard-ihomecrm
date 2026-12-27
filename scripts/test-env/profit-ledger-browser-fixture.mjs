import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { assertTestLease, markTestCleanupRequired, withTestCleanup } from './lock.mjs';
import { lit, psql, psqlJson } from './lib.mjs';

const org='dddd0000-0000-4000-8000-000000000001';
export async function withProfitLedgerBrowserFixture({context,lease,env},run){
  const {test,cred}=context;
  assert.equal(cred.testRef,'hzulujxgonszuleqticb');
  await assertTestLease(lease,test);
  const actor=role=>{
    const email=env['FLEET_EMAIL_'+role],user=env['FLEET_USER_ID_'+role];
    assert(email && /^ci-fleet-[a-f0-9-]+-[a-z0-9_-]+@example\.invalid$/i.test(email),'Dedicated TEST actor required for '+role);
    const [member]=psqlJson(test,`SELECT m.id,m.member_type FROM public.organization_memberships m JOIN auth.users u ON u.id=m.user_id
      JOIN public.organizations o ON o.id=m.organization_id AND o.is_demo WHERE o.id=${lit(org)}
      AND u.id=${lit(user)} AND u.email=${lit(email)} AND m.status='ACTIVE' AND m.revoked_at IS NULL`);
    assert(member,'Active TEST/DEMO membership required for '+role);
    return {user,email,member:member.id,type:member.member_type,password:env['FLEET_PASS_'+role]};
  };
  const owner=actor('CHUNHA'),maker=actor('PROFIT_OWNER'),holder=actor('QUANLY2');
  assert.equal(owner.type,'OWNER');assert.equal(maker.type,'OWNER');
  assert.equal(new Set([owner.user,maker.user,holder.user]).size,3);
  const workflowId=randomUUID(),runTag=workflowId.slice(0,8),marker='E2E-profit-'+workflowId;
  const building=randomUUID(),virtualBuilding=randomUUID(),month=randomUUID(),allocation=randomUUID();
  const target=randomUUID(),other=randomUUID(),advanceBook=randomUUID(),payoutBook=randomUUID();
  const advanceName=marker+' tạm ứng', payoutName=marker+' thực chi';
  const rightIds=[randomUUID(),randomUUID()];
  const ownedPayouts=`SELECT p.voucher_id AS id,p.account_id,p.maker_user_id,p.payee_user_id,p.ledger_seq,
    v.approval_status,v.posting_status FROM app_private.profit_ledger_payouts p JOIN public.income_expenses v
    ON v.id=p.voucher_id WHERE p.shareholder_id=${lit(target)} AND p.organization_id=${lit(org)}`;
  const cleanupToken=Symbol('TEST profit ledger');
  markTestCleanupRequired(lease,test,cleanupToken,()=>({
    kind:'profit-ledger',project:cred.testRef,organizationId:org,workflowId,buildingId:building,
    virtualBuildingId:virtualBuilding,monthId:month,allocationId:allocation,shareholderId:target,
    otherShareholderId:other,advanceAccountId:advanceBook,payoutAccountId:payoutBook,
  }));
  try{
    // Sổ tổng đọc nguồn tháng đã khoá theo cặp (tòa, tháng). Tòa, kỳ, sổ tiền và hai cổ đông đều thuộc lượt này.
    psql(test,`BEGIN;
      INSERT INTO public.buildings(id,organization_id,user_id,name,code,province,district,ward,description)
        VALUES(${lit(building)},${lit(org)},${lit(owner.user)},${lit(marker)},${lit(marker)},'TEST','TEST','TEST',${lit(marker)});
      INSERT INTO public.buildings(id,organization_id,user_id,name,code,province,district,ward,description,is_virtual)
        SELECT ${lit(virtualBuilding)},${lit(org)},${lit(owner.user)},${lit(marker+' hạch toán')},${lit('QA-'+virtualBuilding)},'TEST','TEST','TEST',${lit(marker)},true
        WHERE NOT EXISTS(SELECT FROM public.buildings WHERE organization_id=${lit(org)} AND is_virtual AND deleted_at IS NULL);
      INSERT INTO public.accounts(id,organization_id,user_id,name,code,description,initial_amount,is_virtual,is_default,initial_date)
        VALUES(${lit(advanceBook)},${lit(org)},${lit(holder.user)},${lit(advanceName)},${lit('QA-'+advanceBook)},${lit(marker)},20000,false,false,current_date),
          (${lit(payoutBook)},${lit(org)},${lit(maker.user)},${lit(payoutName)},${lit('QA-'+payoutBook)},${lit(marker)},20000,false,false,current_date);
      INSERT INTO public.cashbook_possession_bindings(organization_id,membership_id,cashbook_id,possession_kind,reason)
        VALUES(${lit(org)},${lit(holder.member)},${lit(advanceBook)},'CUSTODIAN',${lit(marker)}),
              -- Chủ cùng giữ sổ tạm ứng: phiếu chia lợi nhuận chỉ chi được từ sổ này, bởi người giữ sổ có quyền duyệt.
              (${lit(org)},${lit(owner.member)},${lit(advanceBook)},'CUSTODIAN',${lit(marker)}),
              (${lit(org)},${lit(maker.member)},${lit(payoutBook)},'CUSTODIAN',${lit(marker)});
      ${['reports_finance.profit_distribution','shareholder_profit.advance_own_cashbook'].map((key,i)=>`
        WITH granted AS (INSERT INTO public.member_permission_overrides(id,organization_id,membership_id,permission_key,effect,reason,scope_mode)
          SELECT ${lit(rightIds[i])},${lit(org)},${lit(holder.member)},${lit(key)},'ALLOW',${lit(marker)},'ORGANIZATION'
          WHERE NOT EXISTS(SELECT 1 FROM public.member_permission_overrides WHERE membership_id=${lit(holder.member)}
            AND permission_key=${lit(key)} AND (expires_at IS NULL OR expires_at>now())) RETURNING id)
        INSERT INTO public.member_override_scopes(organization_id,override_id,scope_id)
          SELECT ${lit(org)},g.id,s.id FROM granted g CROSS JOIN public.authorization_scopes s
          WHERE s.organization_id=${lit(org)} AND s.scope_type='ORGANIZATION';`).join('\n')}
      INSERT INTO public.shareholders(id,user_id,organization_id,auth_user_id,name,note,is_active)
        VALUES(${lit(target)},${lit(owner.user)},${lit(org)},${lit(holder.user)},${lit(marker+' cổ đông')},${lit(marker)},true),
          (${lit(other)},${lit(owner.user)},${lit(org)},NULL,${lit(marker+' người khác')},${lit(marker)},true);
      INSERT INTO public.profit_monthly(id,organization_id,user_id,building_id,period_month,status,locked_at,locked_by,
        computed_profit,adjusted_profit,source_revenue,source_expense,source_net_profit,source_hash,source_captured_at,
        shareholder_allocated_amount,shareholder_percent_total,note)
        VALUES(${lit(month)},${lit(org)},${lit(owner.user)},${lit(building)},(date_trunc('month',current_date)-interval '1 month')::date,
          'LOCKED',clock_timestamp(),${lit(owner.user)},10000,10000,10000,0,10000,md5(${lit(marker)}),clock_timestamp(),10000,100,${lit(marker)});
      INSERT INTO public.profit_allocations(id,user_id,organization_id,profit_monthly_id,shareholder_id,percent,amount)
        VALUES(${lit(allocation)},${lit(owner.user)},${lit(org)},${lit(month)},${lit(target)},100,10000);
      COMMIT;`);
    // Use the real readers and their authorization checks before the first voucher.
    psql(test,`BEGIN; SELECT set_config('request.jwt.claim.sub',${lit(holder.user)},true); SET LOCAL ROLE authenticated;
      DO $check$ DECLARE o jsonb; mine jsonb; BEGIN
        mine:=public.shareholder_profit_my_ledger_v1(${lit(org)});
        IF mine->'shareholder'->>'id' IS DISTINCT FROM ${lit(target)} THEN RAISE EXCEPTION 'TEST ledger shareholder mismatch'; END IF;
        o:=public.shareholder_profit_advance_options_v1(${lit(org)});
        IF NOT EXISTS (SELECT FROM jsonb_array_elements(o->'accounts') a WHERE a->>'account_id'=${lit(advanceBook)})
          OR NOT EXISTS(SELECT FROM jsonb_array_elements(o->'payees') p WHERE p->>'shareholder_id'=${lit(target)} AND (p->>'is_self')::boolean)
        THEN RAISE EXCEPTION 'TEST shareholder lacks own cashbook or advance permission'; END IF;
      END $check$;
      RESET ROLE; SELECT set_config('request.jwt.claim.sub',${lit(maker.user)},true); SET LOCAL ROLE authenticated;
      DO $quote$ DECLARE q jsonb; BEGIN
        q:=public.shareholder_profit_settlement_preview_v1(${lit(target)},NULL,${lit(payoutBook)});
        IF q->>'through_month' IS NULL OR (q->>'cash_amount')::numeric IS DISTINCT FROM 10000
          OR (q->>'advance_offset_amount')::numeric IS DISTINCT FROM 0
        THEN RAISE EXCEPTION 'TEST payout month, amount or deductions mismatch'; END IF;
      END $quote$; ROLLBACK;`);
    return await run({FLEET_PROFIT_DEMO:'1',FLEET_PROFIT_RUN_TAG:runTag,FLEET_PROFIT_SHAREHOLDER_ID:target,
      FLEET_PROFIT_MAKER_EMAIL:maker.email,FLEET_PROFIT_MAKER_PASSWORD:maker.password,
      FLEET_TEST_SHAREHOLDER_EMAIL:holder.email,FLEET_PASS_TEST_SHAREHOLDER:holder.password,
      FLEET_PROFIT_ADVANCE_BOOK:advanceName,FLEET_PROFIT_PAYOUT_BOOK_ID:payoutBook});
  }finally{
    await withTestCleanup(lease,test,async cleanupLease=>{
      await assertTestLease(cleanupLease,test);
      const payouts=psqlJson(test,ownedPayouts+' ORDER BY ledger_seq DESC');
      for(const row of payouts){
        const own=row.account_id===payoutBook ? maker : holder;
        assert([payoutBook,advanceBook].includes(row.account_id) && row.payee_user_id===holder.user && row.maker_user_id===own.user,
          'Unexpected ledger voucher ownership');
        if(row.approval_status==='CANCELLED')continue;
        const state=row.approval_status==='UNAPPROVED'?'PENDING':row.posting_status==='POSTED'?'POSTED':'APPROVED_UNPOSTED';
        const actorId=state==='POSTED' && row.account_id===payoutBook ? maker.user : owner.user;
        psql(test,`BEGIN; SELECT set_config('request.jwt.claim.sub',${lit(actorId)},true); SET LOCAL ROLE authenticated;
          SELECT public.profit_ledger_payout_cancel_v1(${lit(row.id)},${lit(marker+' cleanup')},md5(${lit(marker+row.id)}),${lit(state)}); COMMIT;`);
      }
      assert.equal(psqlJson(test,ownedPayouts+" AND v.approval_status IS DISTINCT FROM 'CANCELLED'").length,0,'Live fixture payout remains');
      // A browser worker may have exited between routeOn and its afterAll. Restore only this run's window.
      psql(test,`DO $route$ DECLARE f app_private.server_feature_flags%ROWTYPE; BEGIN
        SELECT * INTO f FROM app_private.server_feature_flags WHERE feature_key='shareholder_profit.ledger_payout.v1' FOR UPDATE;
        IF f.mode='ON' AND f.maintenance_window_id=${lit('TEST-E2E-profit-ledger-'+runTag)} THEN
          PERFORM app_private.set_feature_route_v1(f.feature_key,f.config_version,'OFF',NULL,NULL,NULL,NULL,NULL,
            NULL,NULL,NULL,NULL,NULL,${lit(marker+' cleanup')});
        END IF;
      END $route$;`);
      const archive=payouts.length>0;
      psql(test,`BEGIN; DELETE FROM public.member_override_scopes WHERE organization_id=${lit(org)} AND override_id IN(${rightIds.map(lit).join(',')});
        DELETE FROM public.member_permission_overrides WHERE organization_id=${lit(org)} AND reason=${lit(marker)} AND membership_id=${lit(holder.member)} AND id IN(${rightIds.map(lit).join(',')});
        DELETE FROM public.cashbook_possession_bindings WHERE organization_id=${lit(org)} AND reason=${lit(marker)} AND cashbook_id IN(${lit(advanceBook)},${lit(payoutBook)});
        DELETE FROM public.profit_allocations WHERE id=${lit(allocation)} AND profit_monthly_id=${lit(month)} AND shareholder_id=${lit(target)};
        DELETE FROM public.profit_monthly WHERE id=${lit(month)} AND building_id=${lit(building)} AND organization_id=${lit(org)} AND note=${lit(marker)};
        DELETE FROM public.authorization_scopes WHERE organization_id=${lit(org)} AND building_id=${lit(building)};
        ${archive?'':`DELETE FROM public.authorization_scopes WHERE organization_id=${lit(org)} AND (cashbook_id IN(${lit(advanceBook)},${lit(payoutBook)}) OR building_id=${lit(virtualBuilding)});`}
        DELETE FROM public.buildings WHERE id=${lit(building)} AND organization_id=${lit(org)} AND description=${lit(marker)};
        ${archive?'UPDATE public.buildings SET deleted_at=clock_timestamp()':'DELETE FROM public.buildings'} WHERE id=${lit(virtualBuilding)} AND organization_id=${lit(org)} AND description=${lit(marker)} AND is_virtual;
        DELETE FROM public.shareholders WHERE id=${lit(other)} AND note=${lit(marker)} AND organization_id=${lit(org)};
        ${archive?'UPDATE public.shareholders SET is_active=false,deleted_at=clock_timestamp()':'DELETE FROM public.shareholders'} WHERE id=${lit(target)} AND organization_id=${lit(org)} AND note=${lit(marker)};
        ${archive?'UPDATE public.accounts SET deleted_at=clock_timestamp()':'DELETE FROM public.accounts'} WHERE id IN(${lit(advanceBook)},${lit(payoutBook)}) AND organization_id=${lit(org)} AND description=${lit(marker)};
        SET CONSTRAINTS ALL IMMEDIATE; COMMIT;`);
      assert.equal(psqlJson(test,`SELECT id FROM public.profit_monthly WHERE id=${lit(month)} UNION ALL SELECT id FROM public.buildings WHERE id IN(${lit(building)},${lit(virtualBuilding)}) AND deleted_at IS NULL
        UNION ALL SELECT id FROM public.shareholders WHERE id IN(${lit(target)},${lit(other)}) AND is_active
        UNION ALL SELECT id FROM public.accounts WHERE id IN(${lit(advanceBook)},${lit(payoutBook)}) AND deleted_at IS NULL`).length,0);
    },cleanupToken);
  }
}
