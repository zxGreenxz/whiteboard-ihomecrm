import { expect, it } from 'vitest';
import { openForfeit,org,contract,bill,listing,pt } from './forfeit-test-fixture.mjs';

it('cất đúng trạng thái phòng, tờ nợ và chứng từ cho cả ba đường bỏ cọc', async () => {
  const {db,row,close,confirm,settle}=await openForfeit();
  const snap=()=>row('SELECT * FROM app_private.contract_forfeit_snapshots');
  try {
    expect(await row(`SELECT bool_or(has_table_privilege(r,t,'SELECT')) can_read
      FROM unnest(ARRAY['anon','authenticated','service_role']) r
      CROSS JOIN unnest(ARRAY['app_private.contract_forfeit_snapshots','app_private.contract_forfeit_physical_states']) t`))
      .toEqual({can_read:false});
    expect(await row("SELECT has_function_privilege('authenticated','public.terminate_contract_forfeit(uuid,date,jsonb)','EXECUTE') can_call"))
      .toEqual({can_call:false});
    await db.query('BEGIN; SET LOCAL ROLE authenticated');
    await expect(row("SELECT public.terminate_contract_forfeit($1,'2027-02-05','[]')",[contract])).rejects.toMatchObject({code:'42501'});
    await db.query('ROLLBACK; BEGIN');
    const e=await confirm();
    const a=await snap();
    expect(a.case_id).toBe(e.id);
    expect(a.before_state.room.status).toBe('OCCUPIED');
    expect(a.after_state.room).toEqual((await row('SELECT to_jsonb(r) data FROM public.rooms r')).data);
    expect(a.before_state.contract).toMatchObject({status:'ACTIVE',notes:'Ghi chú gốc'});
    expect(a.before_state.listings[listing]).toMatchObject({active:true});
    expect(a.after_state.listings[listing].active).toBe(false);
    expect(a.before_state.invoices[bill]).toMatchObject({total_amount:3000000,paid_amount:1000000,status:'PARTIAL_PAID',notes:'Ghi chú tờ gốc'});
    expect(a.after_state.invoices[bill]).toMatchObject({total_amount:1000000,status:'CANCELLED'});
    expect(a.after_state.exit_case).toMatchObject({state:'FINALIZED'});
    expect(a.after_state.meter.state).toBe('MISSING');
    expect(a.after_state.vouchers[pt].approval_status).toBe('APPROVED');
    expect(a.after_state.vouchers[a.after_state.pair.revenue_voucher_id].updated_at).toBeTruthy();
    expect(a.after_state.termination.id).toBeTruthy();
    expect(Object.values(a.after_state.readings)[0].reading_code).toBe('TLY-MAU');
    await db.query('ROLLBACK;BEGIN');
    const deferred=await confirm('DEFERRED');
    expect(await snap()).toBeUndefined();
    await db.query(`INSERT INTO customer_credit_lots SELECT gen_random_uuid(),organization_id,id,100000 FROM contracts;
      INSERT INTO contract_meter_boundaries(id,set_id,meter_id,contract_id,kind,state,revision,reading)
        SELECT gen_random_uuid(),id,gen_random_uuid(),contract_id,kind,state,revision,1234 FROM contract_meter_boundary_sets;
      INSERT INTO app_private.contract_meter_boundary_history
        SELECT id,revision,'revision-01' FROM contract_meter_boundary_sets;`);
    await settle(deferred.id);
    const b=await snap();
    for (const phase of [b.before_state,b.after_state]) {
      expect(Object.values(phase.lots)).toEqual([expect.objectContaining({contract_id:contract,remaining_amount:100000})]);
      expect(Object.values(phase.boundaries)).toEqual([expect.objectContaining({set_id:phase.meter.id,reading:1234})]);
      expect(phase.revisions['1']).toMatchObject({set_id:phase.meter.id,idempotency_key:'revision-01'});
    }
    expect(b.before_state.exit_case).toMatchObject({state:'PENDING',current_kind:'NATURAL_EXPIRY',version:1});
    expect(b.before_state.contract.status).toBe('TERMINATED');
    expect(b.after_state.exit_case).toMatchObject({state:'FINALIZED',current_kind:'FORFEIT',version:2});
    expect(b.after_state.kind_history['2'].after_kind).toBe('FORFEIT');
    await db.query('ROLLBACK;BEGIN');
    const call=()=>row("SELECT public.terminate_contract_forfeit_with_credit_v1($1,'2027-02-05','[]','direct-001') r",[contract]);
    const first=await call();
    expect(await call()).toEqual(first);
    expect(await snap()).toMatchObject({organization_id:org,writer_result:first.r});
    await db.query('SAVEPOINT again');
    await expect(row("SELECT public.terminate_contract_forfeit_with_credit_v1($1,'2027-02-05','[]','direct-002')",[contract]))
      .rejects.toMatchObject({code:'PT409',hint:'job_rule:contract_terminated'});
    await db.query('ROLLBACK TO again');
    await expect(db.query(`INSERT INTO app_private.contract_forfeit_snapshots
      (organization_id,contract_id,actor_id,source_key,before_state)
      SELECT organization_id,contract_id,actor_id,'duplicate',before_state FROM app_private.contract_forfeit_snapshots`))
      .rejects.toMatchObject({code:'23505',constraint:'contract_forfeit_one_pending'});
    await db.query('ROLLBACK TO again');
    expect(await row('SELECT count(*)::int n FROM app_private.contract_forfeit_snapshots')).toEqual({n:1});
    await db.query('ROLLBACK');
    await db.query('ALTER TABLE app_private.contract_forfeit_snapshots ADD CHECK(after_state IS NULL)');
    await expect(confirm()).rejects.toMatchObject({code:'23514'});
    expect(await snap()).toBeUndefined();
    expect(await row('SELECT total_amount::int FROM invoices')).toEqual({total_amount:3000000});
    expect(await row('SELECT active FROM room_pass_listings')).toEqual({active:true});
  } finally {await close();}
},60000);
