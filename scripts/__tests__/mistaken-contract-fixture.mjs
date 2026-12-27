import { readFileSync } from 'node:fs';
import { localCluster } from '../../infra/hermes-broker/crm-shared-read-sql-fixture.mjs';
import { thanHamSong } from '../lib/than-ham-song.mjs';

export const file = '20261226144407_huy_hop_dong_lap_nham.sql';
export const roomLockFile = '20261226144408_huy_hop_dong_khong_cho_khoa_phong.sql';
const migration = readFileSync('supabase/migrations/' + file, 'utf8');
export const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
export const [org, user, owner, room, building, contract, bill, book, cash, hold, reservation, boundary, payment, other] =
  Array.from({ length: 14 }, (_, n) => id(n + 1));

// Các bảng dưới đây chỉ có cột cần thiết. Phiếu ghi sổ, quyền và lần thu do fixture cung cấp.
// Dùng mẫu thân trước migration khi kiểm riêng các bản vá trên PostgreSQL.
export async function openMistake(before) {
  const cluster = await localCluster({ diagnostic() {} }, { initdbArgs: ['--no-sync', '--set=fsync=off'] });
  const db = await cluster.pool.connect();
  const close = async () => { db.release(); await cluster.pool.end(); cluster.cleanup(); };
  const row = async (sql, args = []) => (await db.query(sql, args)).rows[0];
  try {
    await db.query(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE SCHEMA auth; CREATE SCHEMA app_private; SET check_function_bodies=off;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT current_setting('request.jwt.claim.sub')::uuid $$;
      CREATE FUNCTION public.my_org_ids() RETURNS uuid[] LANGUAGE sql AS $$SELECT ARRAY['${org}'::uuid]$$;
      CREATE FUNCTION public.org_today_v1(uuid) RETURNS date LANGUAGE sql AS $$ SELECT current_date $$;
      CREATE FUNCTION public.can_access_building(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT $1='${building}'::uuid $$;
      CREATE FUNCTION app_private.ie_actor_is_company_owner_v1(uuid,uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT $2='${owner}'::uuid $$;
      CREATE FUNCTION app_private.is_org_owner_v1(uuid,uuid) RETURNS boolean LANGUAGE sql AS $$
        SELECT $2='${owner}'::uuid AND current_setting('test.owner_alias',true) IS DISTINCT FROM 'yes' $$;
      CREATE FUNCTION public.is_super_admin() RETURNS boolean LANGUAGE sql AS $$
        SELECT coalesce(current_setting('test.super_admin',true)='yes',false) $$;
      CREATE FUNCTION app_private.authorize_tenant_action_v3(uuid,uuid,text,uuid,uuid) RETURNS TABLE(allowed boolean)
        LANGUAGE sql AS $$ SELECT $3='contracts.create' AND $4='${building}'::uuid $$;
      CREATE FUNCTION app_private.lock_org_for_decision_v1(uuid) RETURNS void LANGUAGE sql AS $$ SELECT $$;
      CREATE TABLE contracts(id uuid PRIMARY KEY,organization_id uuid,room_id uuid,user_id uuid,
        status text,actual_end_date date,updated_at timestamptz DEFAULT '2026-12-01',deleted_at timestamptz,
        created_at timestamptz DEFAULT now()-interval '10 minutes',deposit_paid numeric DEFAULT 0,deposit_debt_mode text,
        total_deposit numeric DEFAULT 2800000,start_date date DEFAULT current_date,contract_number text,
        deposit_remaining numeric GENERATED ALWAYS AS (total_deposit-coalesce(deposit_paid,0)) STORED);
      CREATE UNIQUE INDEX active_room ON contracts(room_id) WHERE deleted_at IS NULL AND status='ACTIVE';
      CREATE TABLE rooms(id uuid PRIMARY KEY,organization_id uuid,building_id uuid,status text,deleted_at timestamptz);
      CREATE TABLE organization_memberships(id uuid DEFAULT gen_random_uuid(),user_id uuid,organization_id uuid,status text,
        valid_from timestamptz,valid_to timestamptz);
      CREATE TABLE app_private.canonical_write_operations(
        organization_id uuid NOT NULL, operation text NOT NULL, subject_scope text NOT NULL, actor_id uuid NOT NULL,
        idempotency_key text NOT NULL, payload_hash text NOT NULL CHECK (length(payload_hash)=32),
        subject_id uuid, response_payload jsonb, created_at timestamptz NOT NULL DEFAULT now(), completed_at timestamptz,
        PRIMARY KEY (organization_id,operation,subject_scope,actor_id,idempotency_key),
        CHECK ((completed_at IS NULL)=(response_payload IS NULL) AND (completed_at IS NULL)=(subject_id IS NULL)));
      ${thanHamSong('app_private.guard_canonical_write_operation').sql}
      CREATE TRIGGER canonical_write_operations_immutable BEFORE DELETE OR UPDATE ON app_private.canonical_write_operations
        FOR EACH ROW EXECUTE FUNCTION app_private.guard_canonical_write_operation();
      CREATE TABLE profiles(id uuid,full_name text);
      CREATE FUNCTION app_private.residence_scope_v1(uuid,uuid) RETURNS boolean LANGUAGE sql AS $$
        SELECT $1=ANY(public.my_org_ids()) AND public.can_access_building($2) AND current_setting('test.no_view',true) IS DISTINCT FROM 'yes' $$;
      CREATE TABLE contract_exit_cases(contract_id uuid,id uuid DEFAULT gen_random_uuid(),state text DEFAULT 'PENDING',
        actual_move_out_on date DEFAULT current_date-1); CREATE TABLE contract_terminations(contract_id uuid);
      CREATE TABLE contract_transfers(contract_id uuid); CREATE TABLE contract_extensions(contract_id uuid,new_contract_id uuid);
      CREATE TABLE contract_transfer_links(old_contract_id uuid,new_contract_id uuid);
      CREATE TABLE contract_exit_early_terms(organization_id uuid,new_contract_id uuid,support_amount numeric,exit_case_id uuid,
        early_reason text,linked_at timestamptz,version int,updated_at timestamptz,
        hold_until timestamptz DEFAULT now()-interval '5 days',expiry_notified_at timestamptz DEFAULT now()-interval '3 days',
        reopened_at timestamptz,created_at timestamptz DEFAULT now()-interval '8 days',contract_id uuid,room_id uuid,
        broker_fee numeric DEFAULT 0,fee_applied_at timestamptz);
      CREATE TABLE app_private.rent_support_payout_sources(id uuid,contract_id uuid);
      CREATE TABLE app_private.rent_support_payout_results(source_id uuid,voucher_id uuid);
      CREATE TABLE app_private.rent_support_salary_parts(source_id uuid,voucher_id uuid);
      CREATE TABLE app_private.receipt_parts(receipt_id uuid,collection_id uuid);
      CREATE TABLE excess_amounts(contract_id uuid,amount numeric,credit_lot_id uuid);
      CREATE TABLE customer_credit_lots(contract_id uuid,remaining_amount numeric,status text);
      CREATE TABLE contract_meter_boundary_sets(id uuid,contract_id uuid,organization_id uuid,room_id uuid,kind text);
      CREATE TABLE contract_meter_boundaries(id uuid,set_id uuid,contract_id uuid,kind text);
      CREATE TABLE app_private.contract_meter_boundary_history(set_id uuid);
      CREATE TABLE meter_readings(contract_id uuid,boundary_id uuid,deleted_at timestamptz);
      CREATE TABLE deposits(contract_id uuid,deleted_at timestamptz);
      CREATE TABLE invoices(id uuid,contract_id uuid,organization_id uuid,building_id uuid,status text,invoice_number text,
        paid_amount numeric,kind text,deleted_at timestamptz,notes text,approved_at timestamptz,approved_by uuid,due_date date DEFAULT current_date+5);
      CREATE TABLE customer_credit_applications(id uuid,invoice_id uuid,amount numeric,reversed_at timestamptz,restored_at timestamptz);
      CREATE FUNCTION app_private.can_edit_invoice_building_v1(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
      CREATE FUNCTION app_private.require_building_perm_v1(uuid,text,VARIADIC text[]) RETURNS void LANGUAGE sql AS $$ SELECT $$;
      CREATE TABLE payments(invoice_id uuid,reversed_at timestamptz,amount numeric,collection_id uuid);
      CREATE TABLE invoice_items(invoice_id uuid,accounting_class text);
      CREATE TABLE invoice_payment_collections(id uuid,invoice_id uuid,organization_id uuid,contract_id uuid,actor_id uuid,
        credit_amount numeric,status text,created_at timestamptz);
      CREATE TABLE invoice_payment_allocations(collection_id uuid,accounting_class text);
      CREATE TABLE invoice_payment_tenders(collection_id uuid,voucher_id uuid);
      CREATE TABLE contract_deposit_links(contract_id uuid,income_expense_id uuid,organization_id uuid,link_source text,id uuid DEFAULT gen_random_uuid());
      CREATE TABLE income_expenses(id uuid PRIMARY KEY,organization_id uuid,contract_id uuid,room_id uuid,building_id uuid,user_id uuid,
        account_id uuid,total_amount numeric,code text,system_source text,type text DEFAULT 'INCOME',approval_status text DEFAULT 'APPROVED',
        commission_kind text,deleted_at timestamptz,updated_at timestamptz,locked text,handover_id uuid,
        voucher_date date DEFAULT '2027-01-02',change_account_id uuid,rounding_account_id uuid,
        posting_mode text,posting_status text,review_state text,repeat_cycle text,attachments jsonb);
      CREATE TABLE app_private.ie_flex_writer_xids(income_expense_id uuid,transaction_id xid8,backend_pid int,scope text);
      CREATE FUNCTION app_private.thu_chi_ngay_vao_so_v1(income_expenses) RETURNS date LANGUAGE sql AS $$ SELECT $1.voucher_date $$;
      CREATE FUNCTION app_private.cashbook_closed_through_v1(uuid) RETURNS date LANGUAGE sql AS $$
        SELECT nullif(current_setting('test.book_until',true),'')::date $$;
      CREATE FUNCTION app_private.ie_profit_period_locked_month_v1(income_expenses,boolean) RETURNS date LANGUAGE sql AS $$ SELECT NULL::date $$;
      CREATE FUNCTION app_private.profit_month_locked_v1(uuid,date) RETURNS boolean LANGUAGE sql AS $$
        SELECT coalesce($2<=nullif(current_setting('test.profit_until',true),'')::date,false) $$;
      CREATE FUNCTION app_private.assert_profit_month_open_v2(uuid,date,text) RETURNS void LANGUAGE plpgsql AS $$
        BEGIN IF app_private.profit_month_locked_v1($1,$2) THEN RAISE EXCEPTION 'Đã khoá tháng lợi nhuận'; END IF; END $$;
      CREATE FUNCTION app_private.ie_expense_pay_delta_ok_v1(income_expenses,income_expenses) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
      CREATE FUNCTION public.profit_unpaid_expense_counted_v1(text,text,text) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
      CREATE TABLE income_expense_items(income_expense_id uuid,accounting_class text);
      CREATE TABLE income_expense_postings(id uuid,voucher_id uuid);
      CREATE TABLE income_expense_posting_lines(posting_id uuid);
      CREATE TABLE accounts(id uuid,organization_id uuid,name text,balance numeric);
      CREATE TABLE cash_handovers(id uuid,code text);
      CREATE TABLE contract_draft_signings(contract_id uuid);
      CREATE TABLE asset_handovers(id uuid,organization_id uuid,contract_id uuid,voided_at timestamptz,voided_by uuid,void_reason text);
      CREATE TABLE reservation_receipts(source_voucher_id uuid);
      CREATE TABLE room_reservations(id uuid,organization_id uuid,room_id uuid,status text,converted_contract_id uuid,
        revision int,updated_at timestamptz);
      CREATE TABLE room_next_claims(organization_id uuid,reservation_id uuid,room_id uuid,status text,consumed_contract_id uuid,
        updated_at timestamptz);
      CREATE TABLE app_private.room_reservation_history(reservation_id uuid,revision int,action text,actor_id uuid,
        idempotency_key text,payload_hash text,response jsonb);
      CREATE TABLE events(kind text);
      CREATE FUNCTION app_private.contract_commission_live_voucher_v1(uuid,uuid,text) RETURNS TABLE(id uuid,code text)
        LANGUAGE sql AS $$ SELECT id,code FROM income_expenses WHERE contract_id=$2 AND commission_kind=$3 $$;
      CREATE FUNCTION app_private.ie_supplement_can_read_v1(uuid) RETURNS boolean LANGUAGE sql AS $$
        SELECT position($1::text in coalesce(current_setting('test.hidden',true),''))=0 $$;
      CREATE FUNCTION public.ie_has_deposit_item(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
      CREATE FUNCTION app_private.reservation_deposit_is_settled_v1(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
      CREATE FUNCTION app_private.thu_chi_phien_ban_giao_v1(income_expenses) RETURNS cash_handovers
        LANGUAGE sql AS $$ SELECT h.* FROM cash_handovers h WHERE h.id=$1.handover_id $$;
      CREATE FUNCTION app_private.thu_chi_khoa_ky_v1(income_expenses,text) RETURNS text LANGUAGE sql AS $$ SELECT $1.locked $$;
      CREATE FUNCTION app_private.room_reservation_response_v1(uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{}'::jsonb $$;
      CREATE FUNCTION app_private.invoice_rent_support_lock_v1(uuid) RETURNS void LANGUAGE sql AS $$ SELECT $$;
      CREATE FUNCTION app_private.invoice_rent_support_release_v1(uuid,text) RETURNS void LANGUAGE sql AS $$ INSERT INTO events VALUES ('release') $$;
      CREATE FUNCTION app_private.assert_invoice_credit_cancellable_v1(uuid) RETURNS void LANGUAGE sql AS $$ SELECT $$;
      CREATE FUNCTION app_private.reverse_invoice_customer_credit_v1(uuid,uuid,text,text) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{}'::jsonb $$;
      CREATE FUNCTION app_private.begin_accounting_chain_write_v1() RETURNS void LANGUAGE sql AS $$ SELECT $$;
      CREATE FUNCTION app_private.end_accounting_chain_write_v1() RETURNS void LANGUAGE sql AS $$ SELECT $$;
      CREATE FUNCTION app_private.cancel_income_voucher_core_v1(uuid,text,uuid,uuid) RETURNS void LANGUAGE plpgsql AS $$
      BEGIN
        UPDATE accounts a SET balance=balance-v.total_amount FROM income_expenses v WHERE v.id=$1 AND v.account_id=a.id;
        IF current_setting('test.fail',true)='yes' THEN RAISE EXCEPTION 'Lỗi phiếu giả lập'; END IF;
        UPDATE income_expenses SET approval_status='CANCELLED' WHERE id=$1;
      END $$;
      CREATE FUNCTION public.reverse_invoice_collection_v5(uuid,date,text,text) RETURNS void LANGUAGE plpgsql AS $$
      BEGIN
        PERFORM app_private.cancel_income_voucher_core_v1(voucher_id,$3,auth.uid(),NULL)
          FROM invoice_payment_tenders WHERE collection_id=$1;
        UPDATE invoice_payment_collections SET status='REVERSED' WHERE id=$1;
        UPDATE invoices SET status=CASE WHEN due_date<current_date THEN 'OVERDUE' ELSE 'APPROVED' END,paid_amount=0 WHERE id=(SELECT invoice_id FROM invoice_payment_collections WHERE id=$1);
      END $$;
      CREATE FUNCTION app_private.contract_exit_early_terms_mark_commission_v1(uuid,text,boolean)
        RETURNS void LANGUAGE sql AS $$ INSERT INTO events VALUES ($2) $$;
      CREATE FUNCTION app_private.contract_exit_early_term_event_v1(uuid,text,text,uuid,text,jsonb)
        RETURNS void LANGUAGE sql AS $$ INSERT INTO events VALUES ($2) $$;
      CREATE FUNCTION public.recompute_contract_deposit_paid(uuid) RETURNS void LANGUAGE sql AS $$
        UPDATE contracts SET deposit_paid=coalesce((SELECT sum(total_amount) FROM income_expenses
          WHERE contract_id=$1 AND approval_status='APPROVED' AND type='INCOME'),0) WHERE id=$1 $$;
      CREATE FUNCTION public.room_has_holding_deposit(uuid) RETURNS boolean LANGUAGE sql AS $$
        SELECT EXISTS(SELECT FROM income_expenses WHERE room_id=$1 AND approval_status='APPROVED' AND contract_id IS NULL) $$;
    `);
    if (before) {
      await db.query(before);
      await db.query(migration);
      await db.query(migration);
    } else {
      // Không dựng các hàm báo cáo trong cụm cục bộ. Mỗi trigger dùng thân đã vá.
      await db.query(migration.replace(/DO \$va_than_ham\$[\s\S]*?\$va_than_ham\$;/, ''));
      for (const name of ['cancel_invoice_with_credit_v1','restore_invoice_v1','restore_invoice_with_credit_v1','get_customer_residence_history_v1',
        'income_expenses_check_lock','income_expenses_check_profit_lock']) {
        await db.query(thanHamSong('public.' + name).sql);
      }
      for (const name of ['guard_contract_soft_delete_v1', 'guard_meter_boundary_immutable_v1', 'guard_reservation_voucher_v1',
        'contract_exit_early_terms_on_contract_v1']) {
        await db.query(thanHamSong('app_private.' + name).sql);
      }
    }
    await db.query(thanHamSong('app_private.contract_exit_early_terms_link_v1').sql);
    await db.query(`
      CREATE TRIGGER early AFTER INSERT ON contracts FOR EACH ROW EXECUTE FUNCTION app_private.contract_exit_early_terms_on_contract_v1();
      CREATE TRIGGER book_lock BEFORE UPDATE ON income_expenses FOR EACH ROW EXECUTE FUNCTION public.income_expenses_check_lock();
      CREATE TRIGGER profit_lock BEFORE UPDATE ON income_expenses FOR EACH ROW EXECUTE FUNCTION public.income_expenses_check_profit_lock();
      CREATE TRIGGER soft_delete BEFORE UPDATE OF deleted_at ON contracts FOR EACH ROW EXECUTE FUNCTION app_private.guard_contract_soft_delete_v1();
      CREATE TRIGGER link BEFORE DELETE ON contract_deposit_links FOR EACH ROW EXECUTE FUNCTION app_private.guard_reservation_voucher_v1();
      CREATE TRIGGER meter BEFORE DELETE ON contract_meter_boundary_sets FOR EACH ROW EXECUTE FUNCTION app_private.guard_meter_boundary_immutable_v1();
      CREATE TRIGGER readings BEFORE DELETE ON contract_meter_boundaries FOR EACH ROW EXECUTE FUNCTION app_private.guard_meter_boundary_immutable_v1();
      CREATE TRIGGER history BEFORE DELETE ON app_private.contract_meter_boundary_history FOR EACH ROW EXECUTE FUNCTION app_private.guard_meter_boundary_immutable_v1();
    `);
    await db.query(readFileSync('supabase/migrations/' + roomLockFile, 'utf8'));
    await db.query(readFileSync('supabase/migrations/20261226144409_chan_khoi_phuc_hop_dong_huy_nham.sql', 'utf8'));
    return { db, pool: cluster.pool, close, row };
  } catch (error) { await close(); throw error; }
}

export const base = `
  SET request.jwt.claim.sub='${user}';
  INSERT INTO rooms VALUES ('${room}','${org}','${building}','OCCUPIED');
  INSERT INTO contracts(id,organization_id,room_id,user_id,status,deposit_paid)
    VALUES ('${contract}','${org}','${room}','${owner}','ACTIVE',2800000);
  INSERT INTO organization_memberships(user_id,organization_id,status)
    VALUES ('${user}','${org}','ACTIVE'),('${other}','${org}','ACTIVE');
  INSERT INTO app_private.canonical_write_operations
    (organization_id,operation,subject_scope,actor_id,idempotency_key,payload_hash,subject_id,response_payload,completed_at)
    VALUES ('${org}','contract.create.v2','${room}','${user}',gen_random_uuid()::text,md5('fixture'),
      '${contract}','{"invoice":{"id":"${bill}"}}',now());
  INSERT INTO invoices VALUES ('${bill}','${contract}','${org}','${building}','APPROVED','HD-1',0,'MONTHLY');
  INSERT INTO invoice_items VALUES ('${bill}','REVENUE');
  INSERT INTO accounts VALUES ('${book}','${org}','Sổ cọc',2800000);
  INSERT INTO income_expenses(id,organization_id,contract_id,room_id,building_id,user_id,account_id,total_amount,code,system_source)
    VALUES ('${cash}','${org}','${contract}','${room}','${building}','${owner}','${book}',2800000,'PT-KY','contract.create.v2');
  INSERT INTO income_expense_items VALUES ('${cash}','DEPOSIT');
  INSERT INTO asset_handovers VALUES (gen_random_uuid(),'${org}','${contract}');
`;

export const withHold = `
  UPDATE income_expenses SET total_amount=1800000 WHERE id='${cash}';
  INSERT INTO income_expenses(id,organization_id,contract_id,room_id,building_id,user_id,account_id,total_amount,code,system_source)
    VALUES ('${hold}','${org}','${contract}','${room}','${building}','${owner}','${book}',1000000,'PT-GIU','hold');
  INSERT INTO income_expense_items VALUES ('${hold}','DEPOSIT');
  INSERT INTO contract_deposit_links VALUES ('${contract}','${hold}','${org}','EXPLICIT_V2');
  INSERT INTO room_reservations VALUES ('${reservation}','${org}','${room}','CONVERTED','${contract}',2);
  INSERT INTO room_next_claims VALUES ('${org}','${reservation}','${room}','CONSUMED','${contract}');
`;
export const paid = `
  UPDATE contracts SET deposit_debt_mode='FIRST_INVOICE';
  UPDATE invoices SET paid_amount=2800000,status='PAID';
  UPDATE invoice_items SET accounting_class='DEPOSIT';
  UPDATE income_expenses SET user_id='${owner}',system_source='invoice.collect';
  INSERT INTO invoice_payment_collections VALUES ('${payment}','${bill}','${org}','${contract}','${user}',0,'ACTIVE',now());
  INSERT INTO invoice_payment_tenders VALUES ('${payment}','${cash}');
  INSERT INTO invoice_payment_allocations VALUES ('${payment}','DEPOSIT');
`;
export const signed = `
  INSERT INTO contract_draft_signings VALUES ('${contract}');
  INSERT INTO contract_meter_boundary_sets VALUES ('${boundary}','${contract}','${org}','${room}','MOVE_IN');
  INSERT INTO contract_meter_boundaries VALUES (gen_random_uuid(),'${boundary}','${contract}','MOVE_IN');
  INSERT INTO app_private.contract_meter_boundary_history VALUES ('${boundary}');
  INSERT INTO contract_exit_cases(contract_id,id) VALUES ('${id(71)}','${id(72)}');
  INSERT INTO contract_exit_early_terms(organization_id,new_contract_id,support_amount,exit_case_id,early_reason,
    linked_at,version,contract_id,room_id)
    VALUES ('${org}','${contract}',0,'${id(72)}','SELF_FOUND',now(),1,'${id(71)}','${room}');
`;
export const call = (preview = false) => `SELECT public.cancel_mistaken_contract_v1(
  '${contract}', '2026-12-01', 'Nhầm phòng khi ký','mistake-key-1',${preview}) AS result`;
