import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { openForfeit, building, contract, bill, listing, pt, org, user, id } from './forfeit-test-fixture.mjs';
import { thanHamSong } from '../lib/than-ham-song.mjs';

const file='20261226134430_lui_lai_bo_coc.sql';
const migration=readFileSync('supabase/migrations/'+file,'utf8');

async function install(db) {
  await db.query(`
    SET check_function_bodies=off;
    UPDATE public.contracts SET deposit_paid=2800000,total_deposit=2800000;
    UPDATE public.invoices SET total_amount=4673000,paid_amount=323000;
    UPDATE public.income_expenses SET total_amount=2800000;
    ALTER TABLE public.income_expense_items ADD COLUMN amount numeric, ADD COLUMN unit_price numeric, ADD COLUMN quantity numeric;
    UPDATE public.income_expense_items SET amount=2800000;
    CREATE FUNCTION app_private.demo_offset() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        INSERT INTO public.income_expense_items(income_expense_id,accounting_class,amount) VALUES(NEW.id,'DEPOSIT',NEW.total_amount);
        RETURN NEW;
      END $$;
    CREATE TRIGGER demo_offset AFTER INSERT ON public.income_expenses FOR EACH ROW
      WHEN (NEW.system_source='termination.forfeit_offset') EXECUTE FUNCTION app_private.demo_offset();
    ALTER TABLE public.customer_credit_lots ADD COLUMN status text NOT NULL DEFAULT 'ACTIVE';
    ALTER TABLE public.meter_readings ADD COLUMN meter_id uuid DEFAULT gen_random_uuid(), ADD COLUMN status text DEFAULT 'APPROVED',
      ADD COLUMN previous_reading numeric DEFAULT 1200, ADD COLUMN current_reading numeric DEFAULT 1234, ADD COLUMN notes text;
    CREATE TABLE public.contract_exit_early_terms(exit_case_id uuid PRIMARY KEY,contract_id uuid,organization_id uuid,
      building_id uuid,room_id uuid,early_reason text,sale_name text,deposit_base numeric DEFAULT 0,broker_fee numeric DEFAULT 0,
      fee_applied_at timestamptz,hold_until timestamptz,reopened_at timestamptz,reopened_by uuid,expiry_notified_at timestamptz,
      new_contract_id uuid,linked_at timestamptz,support_amount numeric DEFAULT 0,commission_voucher_id uuid,version bigint DEFAULT 1,
      created_by uuid DEFAULT auth.uid(),created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now());
    CREATE TABLE app_private.contract_exit_early_term_events(exit_case_id uuid REFERENCES public.contract_exit_early_terms,
      organization_id uuid,event text CHECK(event IN ('FEE_CHANGED','FEE_APPLIED','CASE_CHANGED')),version bigint,actor_id uuid,
      reason text,request_id uuid UNIQUE,intent_hash text,payload jsonb);
    ALTER TABLE public.contract_exit_cases ADD FOREIGN KEY (legacy_termination_id) REFERENCES public.contract_terminations(id);
    CREATE TABLE public.room_next_claims(organization_id uuid,room_id uuid,status text);
    CREATE TABLE public.room_reservation_holds(organization_id uuid,room_id uuid,contract_id uuid,status text,expires_at timestamptz);
    ALTER TABLE public.rooms ADD COLUMN rent_price numeric;
    CREATE FUNCTION app_private.demo_set_available() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN UPDATE public.rooms SET status='AVAILABLE' WHERE id=NEW.room_id; RETURN NEW; END $$;
    CREATE TRIGGER demo_room AFTER UPDATE OF status ON contracts FOR EACH ROW WHEN (NEW.status='TERMINATED')
      EXECUTE FUNCTION app_private.demo_set_available();
    ALTER TABLE public.income_expenses ADD COLUMN business_result_accounting boolean DEFAULT true, ADD COLUMN kqkd_amount numeric;
    ALTER TABLE public.income_expenses ADD COLUMN posting_status text DEFAULT 'POSTED',
      ADD COLUMN change_amount numeric DEFAULT 0, ADD COLUMN rounding_amount numeric DEFAULT 0;
    ALTER TABLE public.income_expenses ADD COLUMN approved_at timestamptz, ADD COLUMN approved_by uuid,
      ADD COLUMN review_state text, ADD COLUMN review_version bigint DEFAULT 1;
    ALTER TABLE public.income_expenses ADD COLUMN building_id uuid, ADD COLUMN name text, ADD COLUMN handover_transfer_id uuid,
      ADD COLUMN reversal_of_income_expense_id uuid, ADD COLUMN approval_version bigint, ADD COLUMN posting_version bigint;
    CREATE TABLE app_private.income_expense_flow_ownership(income_expense_id uuid,flow_kind text);
    CREATE TABLE app_private.invoice_refund_reservations(id uuid);
    CREATE TABLE public.approval_requests(state text,outcome_kind text,outcome_reason text,closed_by_membership_id uuid,
      closed_at timestamptz,organization_id uuid,subject_type text,subject_id uuid);
    CREATE TABLE public.contract_transfer_links(old_exit_case_id uuid);
    CREATE TABLE public.income_expense_postings(id uuid);
    CREATE TABLE public.cash_handovers(id uuid);
    CREATE TABLE public.customer_credit_applications(id uuid,organization_id uuid,application_kind text,reversed_at timestamptz,applied_at timestamptz);
    CREATE TABLE public.job_sources(id uuid,organization_id uuid,source_type text,source_key text,meta jsonb);
    CREATE TABLE app_private.invoice_loss_requests(invoice_id uuid,status text);
    CREATE TABLE app_private.customer_residence_events(organization_id uuid,contract_id uuid,customer_id uuid,source_key text);
    CREATE TABLE app_private.contract_exit_pre_states(case_id uuid);
    CREATE TABLE app_private.accounting_chain_writer_xids(transaction_id bigint,backend_pid int);
    CREATE TABLE app_private.ie_transition_authorization(income_expense_id uuid,xid xid8,purpose text);
    CREATE TABLE app_private.income_expense_cancellations(income_expense_id uuid PRIMARY KEY,organization_id uuid,cancelled_by uuid,
      cancel_reason text,cancellation_kind text,created_at_snap timestamptz,approved_at_snap timestamptz,amount_snap numeric,cashbook_snap uuid);
    CREATE TABLE public.demo(owner_ok boolean,locked boolean,closed boolean,allow_offset boolean);
    INSERT INTO public.demo VALUES(true,false,false,true);
    ALTER TABLE public.demo ADD COLUMN locked_voucher_month date;
    CREATE TABLE public.resident_summary(customer_id uuid PRIMARY KEY,remaining_events int);
    CREATE FUNCTION app_private.thu_chi_ly_do_v1(text,text) RETURNS text LANGUAGE sql AS $$SELECT $1$$;
    CREATE FUNCTION app_private.thu_chi_ma_lan_bam_v1(text) RETURNS text LANGUAGE sql AS $$SELECT $1$$;
    CREATE FUNCTION app_private.thu_chi_nguoi_bam_v1(uuid) RETURNS TABLE(user_id uuid,membership_id uuid) LANGUAGE sql AS $$SELECT auth.uid(),auth.uid()$$;
    CREATE FUNCTION app_private.ie_supplement_can_read_v1(uuid) RETURNS boolean LANGUAGE sql AS $$SELECT true$$;
    CREATE FUNCTION app_private.thu_chi_ten_phieu_v1(text,text) RETURNS text LANGUAGE sql AS $$SELECT 'Phiếu thử'::text$$;
    CREATE FUNCTION app_private.thu_chi_mo_lan_bam_v1(uuid,text,uuid,uuid,uuid,text,text,boolean)
      RETURNS app_private.canonical_write_operations LANGUAGE sql AS $$ SELECT NULL::app_private.canonical_write_operations $$;
    CREATE FUNCTION app_private.thu_chi_ho_so_nguoi_v1(uuid,uuid[]) RETURNS jsonb LANGUAGE sql AS $$SELECT '{}'::jsonb$$;
    CREATE FUNCTION app_private.thu_chi_trang_thai_v1(public.income_expenses) RETURNS text LANGUAGE sql AS $$SELECT 'GHI_NHAN'::text$$;
    CREATE FUNCTION app_private.thu_chi_but_toan_song_v1(uuid) RETURNS public.income_expense_postings LANGUAGE sql AS $$SELECT NULL::public.income_expense_postings$$;
    CREATE FUNCTION app_private.thu_chi_phien_ban_giao_v1(public.income_expenses) RETURNS public.cash_handovers LANGUAGE sql AS $$SELECT NULL::public.cash_handovers$$;
    CREATE FUNCTION app_private.thu_chi_luong_cua_phieu_tru_phong_v1(uuid) RETURNS uuid LANGUAGE sql AS $$SELECT NULL::uuid$$;
    CREATE FUNCTION app_private.thu_chi_la_can_cu_dau_ky_v1(public.income_expenses) RETURNS boolean LANGUAGE sql AS $$SELECT false$$;
    CREATE FUNCTION app_private.thu_chi_phieu_so_ngung_v1(uuid[]) RETURNS text LANGUAGE sql AS $$SELECT NULL::text$$;
    CREATE FUNCTION app_private.finance_v2_finish_canonical_op(uuid,text,text,uuid,text,uuid,jsonb,text,bigint,text,text)
      RETURNS void LANGUAGE plpgsql AS $$BEGIN RETURN; END$$;
    CREATE FUNCTION app_private.forfeit_deposit_contracts_v1(uuid) RETURNS TABLE(contract_id uuid,organization_id uuid)
      LANGUAGE sql AS $$SELECT contract_id,organization_id FROM public.income_expenses WHERE id=$1$$;
    CREATE FUNCTION app_private.ie_actor_is_company_owner_v1(uuid,uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT owner_ok FROM public.demo $$;
    CREATE FUNCTION app_private.profit_month_locked_v1(uuid,date) RETURNS boolean LANGUAGE sql AS $$ SELECT locked FROM public.demo $$;
    CREATE FUNCTION app_private.thu_chi_khoa_ky_v1(public.income_expenses,text) RETURNS text LANGUAGE sql AS $$
      SELECT CASE WHEN date_trunc('month',($1).voucher_date)::date=locked_voucher_month THEN 'Tháng của phiếu đã chốt.' END FROM public.demo $$;
    CREATE FUNCTION app_private.cashbook_closed_through_v1(uuid) RETURNS date LANGUAGE sql AS $$SELECT CASE WHEN closed THEN '2027-02-05'::date END FROM public.demo$$;
    CREATE FUNCTION app_private.authorize_tenant_action_v3(uuid,uuid,text,uuid,uuid) RETURNS TABLE(allowed boolean) LANGUAGE sql AS $$SELECT true$$;
    CREATE FUNCTION app_private.assert_no_engine_request_v1(uuid) RETURNS void LANGUAGE plpgsql AS $$BEGIN RETURN; END$$;
    CREATE FUNCTION public.is_super_admin() RETURNS boolean LANGUAGE sql AS $$SELECT false$$;
    CREATE FUNCTION public.recompute_invoice_for_id(uuid) RETURNS void LANGUAGE plpgsql AS $$BEGIN RETURN; END$$;
    CREATE FUNCTION app_private.turnover_notice_sync_v1(uuid) RETURNS void LANGUAGE plpgsql AS $$BEGIN RETURN; END$$;
    CREATE FUNCTION app_private.refresh_residence_customer_v1(uuid) RETURNS void LANGUAGE sql AS $$
      INSERT INTO public.resident_summary SELECT $1,count(*) FROM app_private.customer_residence_events WHERE customer_id=$1
        ON CONFLICT(customer_id) DO UPDATE SET remaining_events=excluded.remaining_events $$;
    CREATE FUNCTION app_private.exit_cancel_allowed_v1(uuid,uuid,uuid) RETURNS boolean LANGUAGE sql AS $$SELECT false$$;
    CREATE OR REPLACE FUNCTION app_private.contract_customer_credit_balance_v1(uuid,uuid) RETURNS numeric
      LANGUAGE sql AS $$SELECT coalesce(sum(remaining_amount),0) FROM public.customer_credit_lots WHERE contract_id=$1$$;
    CREATE FUNCTION app_private.apply_customer_credit_fifo_v1(uuid,uuid,uuid,numeric,text,text,text) RETURNS jsonb LANGUAGE plpgsql AS $$
      DECLARE a uuid:=gen_random_uuid();
      BEGIN
        INSERT INTO public.customer_credit_applications SELECT a,organization_id,$5,NULL,clock_timestamp() FROM public.contracts WHERE id=$2;
        UPDATE public.customer_credit_lots SET remaining_amount=0,status='CONSUMED' WHERE status='ACTIVE';
        RETURN jsonb_build_object('applied_amount',100000,'applications',jsonb_build_array(jsonb_build_object('application_id',a)));
      END$$;
    CREATE FUNCTION app_private.reverse_customer_credit_application_lifo_v1(uuid,uuid,text,text) RETURNS void LANGUAGE plpgsql AS $$
      BEGIN UPDATE public.customer_credit_lots SET remaining_amount=100000,status='ACTIVE' WHERE status='CONSUMED';
        UPDATE public.customer_credit_applications SET reversed_at=now() WHERE id=$2; END$$;
    -- Cùng cách lan trạng thái như trg_forfeit_settle_on_approve. Có thể thử lỗi ở chân thứ hai.
    CREATE FUNCTION app_private.demo_pair() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.system_source='termination.forfeit_revenue' AND (SELECT allow_offset FROM public.demo) THEN
          UPDATE public.income_expenses SET approval_status=NEW.approval_status,updated_at=now()
            WHERE id=(SELECT offset_voucher_id FROM app_private.termination_forfeit_authorizations WHERE revenue_voucher_id=NEW.id);
          UPDATE public.invoices SET paid_amount=0 WHERE id=(SELECT invoice_id FROM app_private.termination_forfeit_authorizations WHERE revenue_voucher_id=NEW.id);
        END IF;
        RETURN NEW;
      END$$;
    CREATE TRIGGER pair AFTER UPDATE OF approval_status ON public.income_expenses FOR EACH ROW EXECUTE FUNCTION app_private.demo_pair();
  `);
  for(const name of ['public.rooms_clear_sale_status_note','public.contract_deposit_paid_derived','public.recompute_contract_deposit_paid',
    'app_private.contract_exit_early_term_event_v1','app_private.guard_contract_exit_early_terms_v1'])
    await db.query(thanHamSong(name,{truoc:file}).sql);
  await db.query('CREATE TRIGGER trg_rooms_clear_sale_status_note BEFORE UPDATE OF status ON public.rooms FOR EACH ROW EXECUTE FUNCTION public.rooms_clear_sale_status_note()');
  for(const [,name] of migration.matchAll(/^    \('([a-z_0-9.]+)\(.*?\)', '[a-f0-9]+'/gm)) {
    if(!['public.confirm_contract_return_v1','public.finalize_contract_exit_case_v1','public.terminate_contract_forfeit_with_credit_v1'].includes(name))
      await db.query(thanHamSong(name,{truoc:file}).sql);
  }
  await db.query(migration);
  await db.query(migration);
  await db.query(`
    SET check_function_bodies=on;
    CREATE TRIGGER case_guard BEFORE UPDATE OR DELETE ON public.contract_exit_cases FOR EACH ROW EXECUTE FUNCTION app_private.guard_contract_exit_case_v1();
    CREATE TRIGGER terms_guard BEFORE UPDATE OR DELETE ON public.contract_exit_early_terms FOR EACH ROW EXECUTE FUNCTION app_private.guard_contract_exit_early_terms_v1();
    CREATE TRIGGER history_guard BEFORE UPDATE OR DELETE ON app_private.contract_exit_kind_history FOR EACH ROW EXECUTE FUNCTION app_private.guard_contract_exit_history_v1();
    CREATE TRIGGER meter_guard BEFORE UPDATE OR DELETE ON public.contract_meter_boundary_sets FOR EACH ROW EXECUTE FUNCTION app_private.guard_meter_boundary_immutable_v1();
    CREATE TRIGGER event_guard BEFORE UPDATE OR DELETE ON app_private.customer_residence_events FOR EACH ROW EXECUTE FUNCTION app_private.guard_customer_residence_events_v1();
  `);
}

it('chủ lùi đúng bộ một lần, kiểm lại khi ghi và giữ nguyên tiền đã thu', async () => {
  const {db,row,close,confirm,settle}=await openForfeit({extra:true,withMeter:true});
  const reverse=async(check=false,key='reverse-01')=>(await row('SELECT public.reverse_contract_forfeit_v1($1,$2,$3,$4) r',[contract,check?null:'Nhầm bỏ cọc',key,check])).r;
  const counts=()=>row(`SELECT (SELECT count(*)::int FROM public.contract_terminations) term,
    (SELECT count(*)::int FROM app_private.termination_forfeit_authorizations) pair,
    (SELECT count(*)::int FROM app_private.income_expense_cancellations) cancelled,
    (SELECT count(*)::int FROM public.contract_exit_cases) cases,
    (SELECT count(*)::int FROM public.meter_readings) readings,
    (SELECT count(*)::int FROM public.contract_meter_boundaries WHERE meter_id IS NOT NULL) boundaries,
    (SELECT count(*)::int FROM app_private.forfeit_reversal_archive) archive`);
  const stored={term:1,pair:1,cancelled:0,cases:1,readings:1,boundaries:1,archive:0};
  const done={term:0,pair:0,cancelled:2,cases:0,readings:0,boundaries:0,archive:1};
  try {
    await install(db);
    await db.query('BEGIN');
    await confirm();
    expect(await counts()).toEqual(stored);
    expect(await reverse(true)).toMatchObject({deposit:2800000,revenue:2800000,debts:[{code:'HD-A',due:4350000}],immediate:true});
    expect(await counts()).toEqual(stored);
    for (const [sql,message] of [
      ['UPDATE demo SET owner_ok=false',/Chỉ chủ/],
      ['UPDATE demo SET locked=true',/đã chốt/],
      ["UPDATE demo SET locked_voucher_month='2027-02-01'",/Tháng của phiếu đã chốt/],
      ["INSERT INTO room_next_claims SELECT organization_id,id,'LIVE' FROM rooms",/giữ chỗ/],
      ["INSERT INTO room_reservation_holds SELECT organization_id,id,NULL,'APPROVED',now()+interval '1 day' FROM rooms",/giữ chỗ/],
      ["UPDATE rooms SET status='RESERVED'",/phòng hoặc tin/],
      ["UPDATE contracts SET total_deposit=total_deposit+1",/phòng hoặc tin/],
      ["UPDATE room_pass_listings SET active=true",/phòng hoặc tin/],
      ['UPDATE demo SET closed=true',/Sổ của phiếu/],
      ["UPDATE invoices SET paid_amount=300000 WHERE invoice_number='EXTRA'",/EXTRA đã thu tiền/],
      ["INSERT INTO contracts(id,organization_id,room_id,status) SELECT gen_random_uuid(),organization_id,room_id,'ACTIVE' FROM contracts",/hợp đồng mới/],
      ["INSERT INTO app_private.invoice_loss_requests SELECT id,'APPROVED' FROM invoices WHERE invoice_number='HD-A'",/HD-A đã đóng nợ/],
      ["UPDATE invoices SET total_amount=total_amount+1 WHERE invoice_number='HD-A'",/HD-A đã thay đổi/],
      ["UPDATE invoices SET status='APPROVED' WHERE invoice_number='HD-A'",/HD-A đã thay đổi/],
      ["UPDATE invoices SET deleted_at=clock_timestamp() WHERE invoice_number='HD-A'",/HD-A đã thay đổi/],
      ["UPDATE income_expenses SET total_amount=2 WHERE system_source='termination.forfeit_revenue'",/Phiếu cọc gốc/],
      ["UPDATE income_expenses SET approval_status='CANCELLED' WHERE system_source IS NULL",/Phiếu cọc gốc/],
      ["UPDATE income_expenses SET posting_status='REVERSED' WHERE system_source IS NULL",/Phiếu cọc gốc/],
      ["UPDATE income_expenses SET change_amount=1 WHERE system_source IS NULL",/Phiếu cọc gốc/],
      ["UPDATE income_expenses SET rounding_amount=1 WHERE system_source IS NULL",/Phiếu cọc gốc/],
      ["UPDATE meter_readings SET current_reading=current_reading+1",/Mốc điện nước/],
      ["UPDATE meter_readings SET previous_reading=1",/Mốc điện nước/],
      ["UPDATE meter_readings SET meter_id=gen_random_uuid()",/Mốc điện nước/],
      ["UPDATE meter_readings SET status='UNAPPROVED'",/Mốc điện nước/],
      ["DELETE FROM meter_readings",/Mốc điện nước/],
      ["INSERT INTO income_expenses(id,organization_id,type,reversal_of_income_expense_id) SELECT gen_random_uuid(),organization_id,'EXPENSE',id FROM income_expenses WHERE system_source IS NULL",/Phiếu cọc gốc/],
      ['DELETE FROM app_private.contract_forfeit_snapshots',/có trước bản mới/],
      ['UPDATE demo SET allow_offset=false',/Chưa huỷ đủ/],
    ]) {
      await db.query('SAVEPOINT blocked');
      await db.query(sql);
      await expect(reverse()).rejects.toThrow(message);
      await db.query('ROLLBACK TO blocked');
      expect(await counts()).toEqual(stored);
    }
    const chan=async()=> (await row("SELECT app_private.forfeit_deposit_block_v1($1) ly_do",[pt])).ly_do;
    expect(await chan()).toContain('Lùi lại bỏ cọc trước');
    await db.query('SAVEPOINT old_booking; DELETE FROM app_private.contract_forfeit_snapshots');
    expect(await chan()).toBe('Lần bỏ cọc này có trước bản mới, không huỷ riêng phiếu cọc được. Báo chủ.');
    await db.query('ROLLBACK TO old_booking');
    await db.query(`INSERT INTO app_private.customer_residence_events
      SELECT c.organization_id,c.id,c.user_id,'contract_terminations:'||t.id||':event' FROM contracts c
      JOIN contract_terminations t ON t.contract_id=c.id;`);
    await db.query(`INSERT INTO app_private.customer_residence_events
      SELECT organization_id,contract_id,customer_id,'old_event' FROM app_private.customer_residence_events;
      INSERT INTO app_private.customer_residence_events
      SELECT organization_id,contract_id,gen_random_uuid(),'contract_exit_cases:'||id||':event' FROM public.contract_exit_cases`);
    await db.query("UPDATE meter_readings SET notes='Thêm ghi chú',updated_at=clock_timestamp()");
    const result=await reverse();
    expect((await db.query('SELECT remaining_events FROM resident_summary ORDER BY remaining_events')).rows)
      .toEqual([{remaining_events:0},{remaining_events:1}]);
    expect(await reverse()).toEqual(result);
    expect(await counts()).toEqual(done);
    expect(await row('SELECT status,notes,actual_end_date FROM contracts')).toEqual({status:'ACTIVE',notes:'Ghi chú gốc',actual_end_date:null});
    expect(await row("SELECT status FROM invoices WHERE invoice_number='EXTRA'")).toEqual({status:'CANCELLED'});
    expect(await row('SELECT active FROM room_pass_listings WHERE id=$1',[listing])).toEqual({active:true});
    expect(await row('SELECT total_amount::int,paid_amount::int,status,notes FROM invoices WHERE id=$1',[bill]))
      .toEqual({total_amount:4673000,paid_amount:323000,status:'PARTIAL_PAID',notes:'Ghi chú tờ gốc'});
    expect(await row('SELECT approval_status FROM income_expenses WHERE id=$1',[pt])).toEqual({approval_status:'APPROVED'});
    expect(await row("SELECT status,paid_amount::int FROM invoices WHERE invoice_number='QT'")).toEqual({status:'CANCELLED',paid_amount:0});
    await db.query('SAVEPOINT stale');
    await expect(confirm()).rejects.toThrow(/Lần bỏ cọc này đã được lùi/);
    await db.query('ROLLBACK TO stale');
    await confirm('IMMEDIATE','confirm-002');
    expect(await counts()).toEqual({...stored,cancelled:2,archive:1});
    await db.query('ROLLBACK; BEGIN');
    const e=await confirm('DEFERRED');
    // Mô phỏng trường hợp chính quyết toán ghi phiên bản số mới, nên mốc bị sửa tiếp vẫn phải chặn.
    await db.query(`ALTER TABLE app_private.contract_meter_boundary_history ADD COLUMN actor_id uuid;
      CREATE FUNCTION app_private.demo_revision() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        INSERT INTO app_private.contract_meter_boundary_history(set_id,revision,actor_id)
          SELECT id,revision+1,auth.uid() FROM public.contract_meter_boundary_sets;
        UPDATE public.contract_meter_boundary_sets SET revision=revision+1,updated_at=clock_timestamp();
        RETURN NEW;
      END $$;
      CREATE TRIGGER revision AFTER INSERT ON meter_readings FOR EACH ROW EXECUTE FUNCTION app_private.demo_revision()`);
    await settle(e.id);
    await db.query('SAVEPOINT changed_meter; UPDATE contract_meter_boundaries SET reading=reading+1');
    await expect(reverse()).rejects.toThrow(/Mốc điện nước đã thay đổi/);
    await db.query('ROLLBACK TO changed_meter');
    expect(await reverse()).toMatchObject({immediate:false});
    expect(await row('SELECT revision FROM contract_meter_boundary_sets')).toEqual({revision:1});
    expect(await counts()).toEqual({...done,cases:1,boundaries:1});
    expect(await row('SELECT state,current_kind,version::int,legacy_termination_id FROM contract_exit_cases'))
      .toEqual({state:'PENDING',current_kind:'NATURAL_EXPIRY',version:1,legacy_termination_id:null});
    expect(await row('SELECT status FROM contracts')).toEqual({status:'TERMINATED'});
    expect(await row("SELECT app_private.forfeit_unchanged_after_reversal_v1($1,'invoices',id,updated_at) ok FROM invoices WHERE id=$2",[e.id,bill])).toEqual({ok:true});
    await db.query('SAVEPOINT stale');
    await expect(settle(e.id)).rejects.toThrow(/Lần bỏ cọc này đã được lùi/);
    await db.query('ROLLBACK TO stale');
    await settle(e.id,'settle-002');
    expect(await counts()).toEqual({...stored,cancelled:2,archive:1});
    await db.query(`ROLLBACK; BEGIN;
      INSERT INTO customer_credit_lots SELECT gen_random_uuid(),organization_id,id,100000 FROM contracts;
      INSERT INTO invoices(id,organization_id,contract_id,status,total_amount,paid_amount,invoice_number)
        SELECT gen_random_uuid(),organization_id,id,'OVERDUE',700000,0,'HD-B' FROM contracts
        UNION ALL SELECT gen_random_uuid(),organization_id,id,'APPROVED',200000,0,'HD-C' FROM contracts;`);
    await confirm();
    const restored=await reverse();
    expect(restored.credit).toBe(100000);
    expect(restored.debts).toHaveLength(3);
    expect(await row('SELECT remaining_amount::int n FROM customer_credit_lots')).toEqual({n:100000});
    expect(await row("SELECT total_amount::int n,status FROM invoices WHERE invoice_number='HD-B'")).toEqual({n:700000,status:'OVERDUE'});
    expect(await row("SELECT total_amount::int n,status FROM invoices WHERE invoice_number='HD-C'")).toEqual({n:200000,status:'APPROVED'});
    for (const leg of ['termination.forfeit_revenue','termination.forfeit_offset']) {
      await db.query('ROLLBACK; BEGIN');
      await confirm();
      await db.query('UPDATE demo SET owner_ok=false');
      const decision=async()=> (await row("SELECT app_private.thu_chi_xet_huy_v1(v,'{}') d FROM income_expenses v WHERE system_source=$1",[leg])).d;
      expect(await decision()).toMatchObject({mode:'BO_COC',allowed:false,reason:'Chỉ chủ lùi được bỏ cọc'});
      await db.query('UPDATE demo SET owner_ok=true');
      const allowed=await decision();
      expect(allowed).toMatchObject({mode:'BO_COC',allowed:true,effects:expect.arrayContaining([
        'Trả về cọc 2.800.000đ. Giảm doanh thu 2.800.000đ.','Hoá đơn HD-A nợ lại 4.350.000đ.','Sổ quỹ không đổi.'])});
      expect(allowed.effects.join(' ')).not.toContain('tiền dư');
      const out=await row("SELECT app_private.thu_chi_huy_loi_v1(id,'Lùi nhầm bộ cọc','cancel-001') r FROM income_expenses WHERE system_source=$1",[leg]);
      expect(out.r).toMatchObject({changed:true,mode:'BO_COC',alsoCancelled:[{voucherId:expect.any(String)}]});
      expect(await counts()).toEqual(done);
    }
    await db.query('ROLLBACK');
  } finally {await close();}
},90000);

it('giữ phiếu đã đảo từ trước và khoản dư mới đã hoàn tác, chặn sai cọc hoặc tiền dư ngay khi xem trước', async () => {
  const {db,row,close,confirm}=await openForfeit({extra:true});
  const reverse=check=>row("SELECT public.reverse_contract_forfeit_v1($1,'Lùi nhầm','reverse-credit', $2) r",[contract,check]);
  try {
    await install(db);
    await db.query(`BEGIN;
      INSERT INTO contract_deposit_links SELECT contract_id,id FROM income_expenses;
      INSERT INTO customer_credit_lots SELECT gen_random_uuid(),organization_id,id,100000 FROM contracts;
      WITH thu AS (
        INSERT INTO income_expenses(id,organization_id,contract_id,type,total_amount,posting_status)
        SELECT gen_random_uuid(),organization_id,id,'INCOME',50000,'REVERSED' FROM contracts RETURNING *
      ), dao AS (
        INSERT INTO income_expenses(id,organization_id,contract_id,type,total_amount,reversal_of_income_expense_id)
        SELECT gen_random_uuid(),organization_id,contract_id,'EXPENSE',total_amount,id FROM thu RETURNING *
      )
      INSERT INTO income_expense_items(income_expense_id,accounting_class,unit_price,quantity)
      SELECT id,'DEPOSIT',total_amount,1 FROM thu UNION ALL SELECT id,'DEPOSIT',total_amount,1 FROM dao`);
    await confirm();
    // Sau cấn cọc, số dẫn xuất đã về 0. Bỏ hạng mục cọc hay hoàn riêng đều vẫn ra 0.
    expect(await row('SELECT public.contract_deposit_paid_derived($1)::int n',[contract])).toEqual({n:0});
    for(const [sql,message] of [
      ["INSERT INTO customer_credit_lots SELECT gen_random_uuid(),organization_id,id,50000,'ACTIVE' FROM contracts",/Tiền dư đã thay đổi/],
      ["INSERT INTO customer_credit_lots SELECT gen_random_uuid(),organization_id,id,1,'REVERSED' FROM contracts",/Tiền dư đã thay đổi/],
      ["INSERT INTO customer_credit_lots SELECT gen_random_uuid(),organization_id,id,0,'CONSUMED' FROM contracts",/Tiền dư đã thay đổi/],
      ["DELETE FROM customer_credit_lots",/Tiền dư đã thay đổi/],
      ["UPDATE customer_credit_lots SET remaining_amount=1",/Tiền dư đã thay đổi/],
      ["UPDATE customer_credit_lots SET status='REVERSED',remaining_amount=0",/Tiền dư đã thay đổi/],
      // Dòng liên kết còn nguyên nên số cọc tính lại vẫn đủ, chỉ phép so contract_id bắt được.
      [`UPDATE income_expenses SET contract_id=gen_random_uuid() WHERE id='${pt}'`,/Phiếu cọc gốc/],
      [`UPDATE income_expense_items SET accounting_class='OTHER' WHERE income_expense_id='${pt}'`,/Cọc gốc chưa khớp/],
      [`WITH tra AS (INSERT INTO income_expenses(id,organization_id,contract_id,type,total_amount)
          SELECT gen_random_uuid(),organization_id,id,'EXPENSE',50000 FROM contracts RETURNING id)
        INSERT INTO income_expense_items(income_expense_id,accounting_class,amount) SELECT id,'DEPOSIT',50000 FROM tra`,/Cọc gốc chưa khớp/],
    ]) {
      for(const check of [true,false]) {
        await db.query('SAVEPOINT changed');
        await db.query(sql);
        await expect(reverse(check)).rejects.toThrow(message);
        await db.query('ROLLBACK TO changed');
      }
    }
    // Lúc kiểm trước vẫn đúng, chỉ tới khi huỷ cặp phiếu mới có lỗi. Phải lùi cả giao dịch.
    await db.query(`SAVEPOINT mismatch;
      CREATE FUNCTION app_private.demo_change_item() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN UPDATE public.income_expense_items SET amount=amount-1 WHERE income_expense_id='${pt}'; RETURN NEW; END $$;
      CREATE TRIGGER change_item AFTER UPDATE OF approval_status ON public.income_expenses FOR EACH ROW
      WHEN (NEW.system_source='termination.forfeit_offset') EXECUTE FUNCTION app_private.demo_change_item()`);
    expect((await reverse(true)).r).toMatchObject({deposit:2800000});
    await expect(reverse(false)).rejects.toThrow(/Cọc gốc chưa khớp/);
    await db.query('ROLLBACK TO mismatch');
    await db.query("INSERT INTO customer_credit_lots SELECT gen_random_uuid(),organization_id,id,0,'REVERSED' FROM contracts");
    expect((await reverse(true)).r).toMatchObject({credit:100000,checkOnly:true});
    expect((await reverse(false)).r).toMatchObject({credit:100000,checkOnly:false});
    expect((await db.query('SELECT status,remaining_amount::int n FROM customer_credit_lots ORDER BY status')).rows)
      .toEqual([{status:'ACTIVE',n:100000},{status:'REVERSED',n:0}]);
    expect(await row('SELECT public.contract_deposit_paid_derived($1)::int n',[contract])).toEqual({n:2800000});
    await db.query('ROLLBACK');
  } finally {await close();}
},90000);

it('lùi quyết toán bỏ cọc trả sớm, gỡ dấu phí và đổi lại được trường hợp bằng RPC', async () => {
  const {db,row,close,settle}=await openForfeit();
  try {
    await install(db);
    await db.query(`CREATE FUNCTION app_private.contract_exit_early_terms_response_v1(uuid) RETURNS jsonb LANGUAGE sql AS $$
        SELECT to_jsonb(t) FROM public.contract_exit_early_terms t WHERE t.exit_case_id=$1 $$;
      CREATE OR REPLACE FUNCTION app_private.assert_exit_transfer_fees_v1(uuid,text,jsonb) RETURNS void LANGUAGE plpgsql AS $$
        BEGIN PERFORM app_private.assert_exit_early_terms_settlement_v1($1,$2,$3); END $$`);
    for(const name of ['app_private.assert_exit_early_terms_settlement_v1','app_private.contract_exit_early_terms_link_existing_v1',
      'public.set_contract_exit_early_terms_v1']) await db.query(thanHamSong(name,{truoc:file}).sql);
    const {id}=await row(`SELECT (public.confirm_contract_return_v1(organization_id,id,updated_at,'early-001','2027-02-05',
      'EARLY_RETURN','DEFERRED',NULL,NULL,'Kiểm tra')->>'id')::uuid id FROM contracts`);
    await db.query(`INSERT INTO contract_exit_early_terms(exit_case_id,contract_id,organization_id,building_id,room_id,early_reason)
      SELECT id,contract_id,organization_id,building_id,room_at_handover_id,'LANDLORD_AGREEMENT' FROM contract_exit_cases`);
    await settle(id);
    const fee=()=>row("SELECT version::int,fee_applied_at IS NOT NULL applied FROM contract_exit_early_terms");
    expect(await fee()).toEqual({version:2,applied:true});
    const undo=check=>row("SELECT public.reverse_contract_forfeit_v1($1,'Nhầm quyết toán','reverse-early',$2)",[contract,check]);
    await undo(true);
    expect(await fee()).toEqual({version:2,applied:true});
    await undo(false);
    await undo(false);
    expect(await fee()).toEqual({version:3,applied:false});
    expect((await db.query(`SELECT exit_case_id,actor_id,version::int,reason FROM app_private.contract_exit_early_term_events
      WHERE event='FEE_CHANGED'`)).rows).toEqual([{exit_case_id:id,actor_id:user,version:3,reason:'Lùi bỏ cọc: Nhầm quyết toán'}]);
    const {r}=await row(`SELECT public.set_contract_exit_early_terms_v1($1,$2,3,gen_random_uuid(),'SELF_FOUND',NULL,'Khách tự tìm') r`,[org,id]);
    expect(r).toMatchObject({early_reason:'SELF_FOUND',version:4,fee_applied_at:null});
  } finally {await close();}
},90000);

// Các lệnh sau chạy ở giao dịch khác nhau để lịch qua đêm và lần hoàn thu đổi được updated_at.
it('lùi sau lịch quá hạn, hoàn thu và sửa thông tin bán phòng, giữ cờ KQKD đã đổi', async () => {
  const {db,row,close,confirm}=await openForfeit({extra:true});
  const reverse=(key,reason='Ghi nhầm')=>row('SELECT public.reverse_contract_forfeit_v1($1,$2,$3,false) r',[contract,reason,key]);
  try {
    await install(db);
    expect(migration).not.toMatch(/public\.set_forfeit_voucher_kqkd_v1/);
    await db.query('INSERT INTO customer_credit_lots SELECT gen_random_uuid(),organization_id,id,100000 FROM contracts');
    await confirm();
    // Cột bổ sung sau lúc chụp không làm hỏng bản cũ.
    await db.query(`ALTER TABLE contract_exit_cases ADD COLUMN later_note text DEFAULT 'mới';
      ALTER TABLE customer_credit_lots ADD COLUMN later_marker integer DEFAULT 42;`);
    // Lấy riêng định nghĩa hàm thật, không cài lịch. Cụm tạm chỉ có một công ty và một tờ đến hạn.
    const tick=readFileSync('supabase/migrations/20261226033021_hoa_don_qua_han_theo_gio_cong_ty.sql','utf8')
      .match(/CREATE OR REPLACE FUNCTION app_private\.invoice_overdue_tick_v1\(\)[\s\S]*?\$tick\$;/)[0];
    await db.query(`CREATE TABLE public.organizations AS SELECT organization_id id,'ACTIVE'::text status FROM contracts;
      CREATE FUNCTION app_private.org_timezone_v1(uuid) RETURNS text LANGUAGE sql AS $$
        SELECT CASE WHEN (now() AT TIME ZONE 'UTC')::time<time '00:05' THEN 'Asia/Ho_Chi_Minh' ELSE 'UTC' END $$;
      ALTER TABLE invoices ADD COLUMN due_date date;
      UPDATE invoices SET due_date=current_date-2,updated_at=clock_timestamp() WHERE invoice_number='EXTRA';`);
    await db.query(tick);
    expect(await row('SELECT app_private.invoice_overdue_tick_v1() n')).toEqual({n:1});
    expect(await row("SELECT status FROM invoices WHERE invoice_number='EXTRA'")).toEqual({status:'OVERDUE'});
    await expect(reverse('reverse-overnight','x'.repeat(1001))).rejects.toMatchObject({code:'22023'});
    const first=await reverse('reverse-overnight','x'.repeat(1000));
    expect(await reverse('reverse-overnight','x'.repeat(1000))).toEqual(first);
    expect(await row("SELECT status FROM invoices WHERE invoice_number='EXTRA'")).toEqual({status:'CANCELLED'});
    for(const check of [true,false]) {
      await expect(row("SELECT public.reverse_contract_forfeit_v1($1,'Dùng tab khác','another-tab',$2)",[contract,check]))
        .rejects.toMatchObject({code:'PT409',hint:'job_rule:forfeit_already_reversed',message:'Lần bỏ cọc này đã được lùi rồi.'});
    }
    await confirm('IMMEDIATE','second-01');
    await db.query("UPDATE invoices SET paid_amount=total_amount,status='PAID',updated_at=clock_timestamp() WHERE invoice_number='EXTRA' AND status='APPROVED'");
    await expect(reverse('reverse-paid')).rejects.toThrow(/Hoàn tác lần thu trước/);
    await db.query("UPDATE invoices SET paid_amount=0,status='APPROVED',updated_at=clock_timestamp() WHERE invoice_number='EXTRA' AND status='PAID'");
    await reverse('reverse-paid');
    expect(await row("SELECT count(*)::int n FROM invoices WHERE invoice_number='EXTRA' AND status='CANCELLED'")).toEqual({n:2});
    await confirm('IMMEDIATE','third-01');
    await db.query(`UPDATE rooms SET sale_status_note='Ghi chú mới',sale_status_note_key='new',rent_price=4567000,updated_at=clock_timestamp();
      UPDATE contracts SET updated_at=clock_timestamp();
      UPDATE room_pass_listings SET updated_at=clock_timestamp();
      UPDATE income_expenses SET business_result_accounting=false,kqkd_amount=0,updated_at=clock_timestamp()
        WHERE system_source='termination.forfeit_revenue' AND approval_status='APPROVED'`);
    await reverse('reverse-room');
    expect(await row('SELECT status,sale_status_note,sale_status_note_key,rent_price::int FROM rooms'))
      .toEqual({status:'OCCUPIED',sale_status_note:'Ghi chú mới',sale_status_note_key:'new',rent_price:4567000});
    expect(await row("SELECT approval_status FROM income_expenses WHERE NOT business_result_accounting"))
      .toEqual({approval_status:'CANCELLED'});
    await confirm('IMMEDIATE','fourth-01');
    await db.query(`UPDATE invoices SET status='CANCELLED',updated_at=clock_timestamp()
      WHERE invoice_number='EXTRA' AND status='APPROVED'`);
    const cancelled=await row("SELECT id,updated_at::text FROM invoices WHERE invoice_number='EXTRA' ORDER BY updated_at DESC LIMIT 1");
    await reverse('reverse-cancelled-extra');
    expect(await row("SELECT id,updated_at::text FROM invoices WHERE id=$1 AND status='CANCELLED'",[cancelled.id])).toEqual(cancelled);
  } finally {await close();}
},90000);

it.each(['IMMEDIATE','DEFERRED'])('bổ sung số điện còn thiếu sau khi bỏ cọc, chỉ gỡ bộ do lần đó tạo (%s)', async mode => {
  const {db,row,close,confirm,settle}=await openForfeit();
  try {
    await install(db);
    // Bổ sung các cột cần cho hàm sửa số thật. Phòng này có một đồng hồ và chưa tính tiền điện.
    await db.query(`
      ALTER TABLE contract_meter_boundary_sets ADD COLUMN building_id uuid DEFAULT '${building}';
      ALTER TABLE contract_meter_boundaries ALTER COLUMN id SET DEFAULT gen_random_uuid(),
        ADD COLUMN organization_id uuid, ADD COLUMN building_id uuid, ADD COLUMN room_id uuid,
        ADD COLUMN meter_code text, ADD COLUMN meter_type text, ADD COLUMN effective_on date,
        ADD COLUMN measured_at timestamptz, ADD COLUMN evidence text, ADD COLUMN recorded_by uuid;
      ALTER TABLE app_private.contract_meter_boundary_history ADD COLUMN actor_id uuid,
        ADD COLUMN payload_hash text, ADD COLUMN reason text, ADD COLUMN before_snapshot jsonb, ADD COLUMN requested_payload jsonb;
      CREATE TABLE meters(id uuid DEFAULT gen_random_uuid(), organization_id uuid, room_id uuid,
        building_id uuid, code text, meter_type text, status text, deleted_at timestamptz);
      INSERT INTO meters(organization_id,room_id,building_id,code,meter_type,status)
        SELECT organization_id,id,building_id,'D-1','ELECTRICITY','ACTIVE' FROM rooms;
      CREATE FUNCTION app_private.move_out_billed_readings_v1(uuid) RETURNS TABLE(meter_id uuid,current_reading numeric)
        LANGUAGE sql AS $$ SELECT NULL::uuid,NULL::numeric WHERE false $$;
      CREATE FUNCTION app_private.assert_meter_boundary_writer_v1(uuid,uuid) RETURNS void LANGUAGE plpgsql AS $$BEGIN RETURN; END$$;
      CREATE FUNCTION app_private.meter_boundary_set_response_v1(uuid) RETURNS jsonb LANGUAGE sql AS $$
        SELECT to_jsonb(s) FROM public.contract_meter_boundary_sets s WHERE s.id=$1 $$;
      CREATE TRIGGER protect_reading BEFORE UPDATE OR DELETE ON contract_meter_boundaries
        FOR EACH ROW EXECUTE FUNCTION app_private.guard_meter_boundary_immutable_v1();
      CREATE TRIGGER protect_revision BEFORE UPDATE OR DELETE ON app_private.contract_meter_boundary_history
        FOR EACH ROW EXECUTE FUNCTION app_private.guard_meter_boundary_immutable_v1();
    `);
    for(const name of ['app_private.validate_meter_boundary_payload_v1','app_private.insert_meter_boundary_revision_v1',
      'public.revise_contract_meter_boundary_set_v1']) await db.query(thanHamSong(name,{truoc:file}).sql);
    const e=await confirm(mode);
    if(mode==='DEFERRED') await settle(e.id);
    expect(await row('SELECT state,revision FROM contract_meter_boundary_sets')).toEqual({state:'MISSING',revision:1});
    await db.query(`SELECT public.revise_contract_meter_boundary_set_v1(s.organization_id,s.id,s.revision,'update-meter-01',
      'Ghi bổ sung',jsonb_build_object('state','VERIFIED','readings',jsonb_build_array(
        jsonb_build_object('meter_id',m.id,'reading',124,'measured_at',now()))))
      FROM contract_meter_boundary_sets s CROSS JOIN meters m`);
    expect(await row('SELECT state,revision,reading::int FROM contract_meter_boundaries')).toEqual({state:'VERIFIED',revision:2,reading:124});
    expect(await row('SELECT revision FROM app_private.contract_meter_boundary_history')).toEqual({revision:2});
    const meter=()=>row(`SELECT to_jsonb(s) meter,to_jsonb(b) reading,to_jsonb(h) history FROM contract_meter_boundary_sets s
      JOIN contract_meter_boundaries b ON b.set_id=s.id JOIN app_private.contract_meter_boundary_history h ON h.set_id=s.id`);
    const recorded=await meter();
    await row("SELECT public.reverse_contract_forfeit_v1($1,'Ghi nhầm','reverse-meter-01',false)",[contract]);
    if(mode==='DEFERRED') {
      expect(await meter()).toEqual(recorded);
      expect(await row('SELECT state FROM contract_exit_cases')).toEqual({state:'PENDING'});
      return;
    }
    expect(await row(`SELECT
      (SELECT count(*)::int FROM contract_meter_boundary_sets) sets,
      (SELECT count(*)::int FROM contract_meter_boundaries) readings,
      (SELECT count(*)::int FROM app_private.contract_meter_boundary_history) revisions`)).toEqual({sets:0,readings:0,revisions:0});
  } finally {await close();}
},90000);

// Cùng ba cửa ghi hoá đơn của web và RPC cũ. Chỉ mô phỏng quyền theo toà và phần tiền dư
// không phát sinh trong các mẫu này. Mỗi lệnh phục hồi chạy dưới vai authenticated.
const restoreFile='20261227060004_chan_phuc_hoi_hoa_don_bo_coc.sql';
const restoreGuard=readFileSync('supabase/migrations/'+restoreFile,'utf8');
const manager=id(71), admin=id(72);
const reversedMessage='Hoá đơn này thuộc lần bỏ cọc đã lùi, không phục hồi được.';
const activeMessage='Hoá đơn này huỷ theo lần bỏ cọc. Muốn mở lại thì chủ bấm «Lùi lại bỏ cọc» trên hợp đồng.';

async function withRestore(run,{extra=false,partial=false}={}) {
  const {db,row,close,confirm}=await openForfeit({extra});
  try {
    await install(db);
    await db.query(`
      ALTER TABLE public.invoices ADD COLUMN building_id uuid DEFAULT '${building}',
        ADD COLUMN approved_at timestamptz, ADD COLUMN approved_by uuid,
        ADD COLUMN remaining_amount numeric GENERATED ALWAYS AS (total_amount-paid_amount) STORED;
      ALTER TABLE public.customer_credit_applications ADD COLUMN invoice_id uuid,
        ADD COLUMN amount numeric, ADD COLUMN restored_at timestamptz;
      CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
        SELECT coalesce(nullif(current_setting('request.jwt.claim.sub',true),''),'${user}')::uuid $$;
      CREATE OR REPLACE FUNCTION public.is_super_admin() RETURNS boolean LANGUAGE sql AS $$
        SELECT auth.uid()='${admin}' $$;
      CREATE OR REPLACE FUNCTION app_private.ie_actor_is_company_owner_v1(uuid,uuid) RETURNS boolean LANGUAGE sql AS $$
        SELECT $1='${org}' AND $2='${user}' $$;
      CREATE FUNCTION app_private.can_edit_invoice_building_v1(uuid) RETURNS boolean LANGUAGE sql AS $$
        SELECT $1='${building}' AND (auth.uid()='${manager}' OR public.is_super_admin()
          OR app_private.ie_actor_is_company_owner_v1('${org}',auth.uid())) $$;
      CREATE FUNCTION app_private.require_building_perm_v1(uuid,text,text,text) RETURNS void LANGUAGE plpgsql AS $$
        BEGIN
          IF NOT app_private.can_edit_invoice_building_v1($1) OR $3<>'invoices.cancel' OR $4<>'invoices.delete'
            THEN RAISE insufficient_privilege; END IF;
        END $$;
      CREATE FUNCTION app_private.invoice_rent_support_lock_v1(uuid) RETURNS void LANGUAGE sql AS $$ SELECT $$;
      CREATE FUNCTION app_private.assert_invoice_credit_cancellable_v1(uuid) RETURNS void LANGUAGE sql AS $$ SELECT $$;
      CREATE FUNCTION app_private.reverse_invoice_customer_credit_v1(uuid,uuid,text,text) RETURNS jsonb LANGUAGE sql AS $$ SELECT NULL::jsonb $$;
    `);
    await db.query('CREATE TABLE IF NOT EXISTS app_private.mistaken_contract_cancellations(contract_id uuid PRIMARY KEY, organization_id uuid)');
    await db.query(thanHamSong('app_private.cancel_unpaid_invoice_core_v1',{truoc:restoreFile}).sql);
    for(const name of ['cancel_invoice_with_credit_v1','restore_invoice_with_credit_v1','restore_invoice_v1'])
      await db.query(thanHamSong('public.'+name,{truoc:restoreFile}).sql);
    await db.query(restoreGuard);
    await db.query(restoreGuard);
    if(!partial) await db.query("UPDATE invoices SET status='APPROVED',paid_amount=0 WHERE id=$1",[bill]);
    const status=async invoice=>row('SELECT status,paid_amount::int paid,remaining_amount::int due FROM invoices WHERE id=$1',[invoice]);
    const debt=async()=> (await row(`SELECT coalesce(sum(remaining_amount),0)::int due FROM invoices
      WHERE contract_id=$1 AND deleted_at IS NULL AND status NOT IN ('CANCELLED','DRAFT')`,[contract])).due;
    async function as(actor,sql,invoice) {
      await db.query("SELECT set_config('request.jwt.claim.sub',$1,false)",[actor]);
      await db.query('SET ROLE authenticated');
      try {return await row(sql,[invoice]);}
      finally {await db.query('RESET ROLE; RESET request.jwt.claim.sub');}
    }
    const cancel=(invoice,actor=user)=>as(actor,'SELECT public.cancel_invoice_with_credit_v1($1,gen_random_uuid()::text)',invoice);
    const restore=(invoice,actor=user)=>as(actor,'SELECT public.restore_invoice_with_credit_v1($1,gen_random_uuid()::text)',invoice);
    const restoreOld=(invoice,actor=user)=>as(actor,'SELECT public.restore_invoice_v1($1)',invoice);
    const blocked=async(invoice,message,actor=user)=>{
      const error={code:'P0001',hint:'job_rule:forfeit_invoice_restore',message};
      await expect(restore(invoice,actor)).rejects.toMatchObject(error);
      await expect(restoreOld(invoice,actor)).rejects.toMatchObject(error);
      expect(await status(invoice)).toMatchObject({status:'CANCELLED'});
    };
    const forfeit=async(n=1)=>{
      await confirm('IMMEDIATE','confirm-restore-'+n);
      const docs=await row(`SELECT writer_result#>>'{termination,settlement_invoice_id}' settlement,
        writer_result#>>'{termination,extra_invoice_id}' extra FROM app_private.contract_forfeit_snapshots
        WHERE contract_id=$1 AND reversed_at IS NULL`,[contract]);
      expect(docs.settlement).toBeTruthy();
      return docs;
    };
    const undo=async(n=1)=>{
      const {r}=await row("SELECT public.reverse_contract_forfeit_v1($1,'Nhầm bỏ cọc',$2,false) r",[contract,'undo-restore-'+n]);
      expect(r).toMatchObject({contractId:contract,immediate:true,checkOnly:false});
    };
    await run({forfeit,undo,blocked,cancel,restore,status,debt});
  } finally {await close();}
}

it('chặn phục hồi cả tờ quyết toán và thu thêm đã lùi, kể cả chủ, quản lý và quản trị', async () => {
  await withRestore(async({forfeit,undo,blocked,debt})=>{
    const before=await debt();
    const docs=await forfeit();
    expect(docs.extra).toBeTruthy();
    expect(docs.extra).not.toBe(docs.settlement);
    await undo();
    expect(await debt()).toBe(before);
    for(const invoice of [docs.settlement,docs.extra]) for(const actor of [manager,user,admin]) {
      await blocked(invoice,reversedMessage,actor);
      expect(await debt()).toBe(before);
    }
  },{extra:true});
},90000);

it('tờ thu một phần huỷ theo bỏ cọc chỉ được chủ lùi về đúng số đã thu và số nợ', async () => {
  await withRestore(async({forfeit,undo,blocked,status,debt})=>{
    const before=await status(bill);
    expect(before).toEqual({status:'PARTIAL_PAID',paid:323000,due:4350000});
    await forfeit();
    for(const actor of [manager,user]) await blocked(bill,activeMessage,actor);
    await undo();
    expect(await status(bill)).toEqual(before);
    expect(await debt()).toBe(before.due);
  },{partial:true});
},90000);

it('sau hai vòng bỏ cọc và lùi trên một hợp đồng, cả hai tờ quyết toán vẫn bị chặn', async () => {
  await withRestore(async({forfeit,undo,blocked,debt})=>{
    const before=await debt();
    const first=await forfeit(1);
    await undo(1);
    const second=await forfeit(2);
    await undo(2);
    expect(second.settlement).not.toBe(first.settlement);
    for(const invoice of [first.settlement,second.settlement]) await blocked(invoice,reversedMessage);
    expect(await debt()).toBe(before);
  });
},90000);

it('không bỏ cọc, cả ba vai được huỷ và phục hồi tờ tháng chưa thu', async () => {
  await withRestore(async({cancel,restore,status})=>{
    const before=await status(bill);
    for(const actor of [manager,user,admin]) {
      await cancel(bill,actor);
      expect(await status(bill)).toMatchObject({status:'CANCELLED'});
      await restore(bill,actor);
      expect(await status(bill)).toEqual(before);
    }
  });
},90000);

it('đã lùi bỏ cọc, tờ tháng huỷ bằng tay sau đó vẫn phục hồi được', async () => {
  await withRestore(async({forfeit,undo,cancel,restore,status})=>{
    const before=await status(bill);
    await forfeit();
    await undo();
    await cancel(bill);
    expect(await status(bill)).toMatchObject({status:'CANCELLED'});
    await restore(bill);
    expect(await status(bill)).toEqual(before);
  });
},90000);

it('đang bỏ cọc vẫn phục hồi được tờ thu thêm huỷ tay, rồi lùi cả lần bỏ cọc', async () => {
  await withRestore(async({forfeit,undo,cancel,restore,status,debt})=>{
    const before=await debt();
    const {extra}=await forfeit();
    expect(await status(extra)).toEqual({status:'APPROVED',paid:0,due:300000});
    await cancel(extra);
    expect(await status(extra)).toMatchObject({status:'CANCELLED'});
    await restore(extra);
    expect(await status(extra)).toEqual({status:'APPROVED',paid:0,due:300000});
    await undo();
    expect(await status(extra)).toMatchObject({status:'CANCELLED'});
    expect(await debt()).toBe(before);
  },{extra:true});
},90000);
