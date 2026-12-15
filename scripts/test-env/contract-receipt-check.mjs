// Chỉ chạy trên project TEST có khoá độc quyền và công ty tạm của runner.
// DDL và nghiệp vụ ở cùng giao dịch ROLLBACK. Fixture nền được runner đóng sau khi xác minh.
import { readFileSync } from 'node:fs';
import { credential, ketNoi, kiemCongCu, lit, psql } from './lib.mjs';
import { assertTestLease, withTestLock } from './lock.mjs';
import { withPartialCollectionFixture } from './partial-collection-fixture.mjs';
import { signInTest } from '../test-voucher-detail-read-authz.mjs';

const ddl = readFileSync(new URL('../../supabase/migrations/20261215120607_thu_theo_hop_dong_va_ky_loi_nhuan.sql', import.meta.url), 'utf8');
kiemCongCu();
const cred = credential();
const { test } = await ketNoi(cred);
const context = { test, cred, url: 'https://' + cred.testRef + '.supabase.co' };

await withTestLock(context, async lease => {
  await withPartialCollectionFixture({ context, lease }, async actors => {
    const { id, org, building, marker } = JSON.parse(actors.FLEET_KEYPAD_INVOICE);
    const session = await signInTest(context, actors.FLEET_EMAIL_CHUNHA, actors.FLEET_PASS_CHUNHA);
    const { sub, role, aal } = JSON.parse(Buffer.from(session.access_token.split('.')[1], 'base64url').toString());
    if (sub !== actors.FLEET_USER_ID_CHUNHA || role !== 'authenticated') throw Error('Sai chủ công ty TEST');
    const staff = await signInTest(context, actors.FLEET_EMAIL_DEPOSIT_MAKER, actors.FLEET_PASS_DEPOSIT_MAKER);
    if (staff.user.id !== actors.FLEET_USER_ID_DEPOSIT_MAKER || staff.user.id === sub) throw Error('Sai nhân viên TEST');
    const asStaff = `SET LOCAL ROLE authenticated;
      SELECT set_config('request.jwt.claims',${lit(JSON.stringify({sub:staff.user.id,role,aal}))},true);`;
    const asOwner = `SET LOCAL ROLE authenticated;
      SELECT set_config('request.jwt.claims',${lit(JSON.stringify({sub,role,aal}))},true);`;
    await assertTestLease(lease, test);
    const run = (cases) => {
      const result = psql(test, `BEGIN;
        SET LOCAL lock_timeout='8s';
        SET LOCAL statement_timeout='60s';
        SET LOCAL client_min_messages='warning';
        ${ddl}
        ${ddl}
        SET LOCAL client_min_messages='notice';
        SELECT set_config('qa.org',${lit(org)},true),set_config('qa.building',${lit(building)},true),
          set_config('qa.owner',${lit(sub)},true),set_config('qa.current',${lit(id)},true),
          set_config('qa.book',${lit(actors.FLEET_CI_FINANCE_CASHBOOK)},true);
        DO $fixture$
        DECLARE inv public.invoices; old_id uuid; old_id_dummy uuid; today date; tm uuid;
        BEGIN
          SELECT * INTO STRICT inv FROM public.invoices WHERE id=${lit(id)} AND organization_id=${lit(org)}
            AND notes=${lit(marker)} AND building_id=${lit(building)};
          INSERT INTO public.organization_invoice_settings(organization_id,auto_approve_invoice,updated_by)
            VALUES(inv.organization_id,true,inv.user_id);
          today:=public.org_today_v1(inv.organization_id);
          IF inv.status NOT IN ('APPROVED','OVERDUE') OR inv.paid_amount<>0 OR inv.total_amount<>5239000 THEN
            RAISE EXCEPTION 'Sai số dư fixture %',inv.status;
          END IF;
          SELECT id INTO STRICT tm FROM public.accounts WHERE organization_id=inv.organization_id
            AND name LIKE 'TM ci-finance-%' AND NOT is_virtual;
          INSERT INTO public.invoices(organization_id,user_id,contract_id,building_id,room_id,kind,
            billing_month,issue_date,due_date,status,subtotal,total_amount,notes)
            VALUES(inv.organization_id,inv.user_id,inv.contract_id,inv.building_id,inv.room_id,'MONTHLY',
              to_char(today-interval '1 month','YYYY-MM'),(today-interval '1 month')::date,today,'APPROVED',60000,60000,'QA A')
            RETURNING id INTO old_id;
          INSERT INTO public.invoice_items(invoice_id,accounting_class,type,description,unit_price,quantity,coefficient,amount,sort_order)
            VALUES(old_id,'REVENUE','RENT','QA A',60000,1,1,60000,1);
          PERFORM public.recompute_invoice_for_id(old_id);
          WITH added AS (INSERT INTO public.accounts(user_id,organization_id,name,is_virtual)
            VALUES(inv.user_id,inv.organization_id,'QA thối',true) RETURNING id)
            SELECT id INTO old_id_dummy FROM added;
          PERFORM set_config('qa.virtual',old_id_dummy::text,true);
          PERFORM set_config('qa.old',old_id::text,true);
          PERFORM set_config('qa.cash',tm::text,true);
          PERFORM set_config('qa.contract',inv.contract_id::text,true);
          WITH added AS (INSERT INTO public.shareholders(user_id,organization_id,name,is_active)
            VALUES(inv.user_id,inv.organization_id,'QA A',true) RETURNING id)
          INSERT INTO public.building_shareholders(user_id,organization_id,building_id,shareholder_id,percent)
            SELECT inv.user_id,inv.organization_id,inv.building_id,id,100 FROM added;
          WITH granted AS (INSERT INTO public.member_permission_overrides(organization_id,membership_id,permission_key,effect,reason,scope_mode)
            SELECT inv.organization_id,v.id,key,'ALLOW','QA A','ORGANIZATION' FROM public.organization_memberships v
            CROSS JOIN unnest(ARRAY['invoices.cancel','excess_amounts.edit','shareholder_profit.view','shareholder_profit.lock','shareholder_profit.unlock']) key
            WHERE v.organization_id=inv.organization_id AND v.user_id=inv.user_id RETURNING id)
          INSERT INTO public.member_override_scopes(organization_id,override_id,scope_id)
            SELECT inv.organization_id,g.id,s.id FROM granted g CROSS JOIN public.authorization_scopes s
            WHERE s.organization_id=inv.organization_id AND s.scope_type='ORGANIZATION';
        END $fixture$;
        ${asOwner}
        ${cases}
        RESET ROLE;
        ROLLBACK;`);
      console.log(result.stderr.split(/\r?\n/).filter(line => line.includes('QA-PASS')).map(line => line.slice(line.indexOf('QA-PASS'))).join('\n'));
    };
    const vars = `DECLARE
      a uuid:=current_setting('qa.old')::uuid; b uuid:=current_setting('qa.current')::uuid;
      org uuid:=current_setting('qa.org')::uuid; building uuid:=current_setting('qa.building')::uuid;
      contract uuid:=current_setting('qa.contract')::uuid;
      today date:=public.org_today_v1(org); m date:=date_trunc('month',today)::date;
      prior date:=(m-interval '1 month')::date;
      lines jsonb:=jsonb_build_array(jsonb_build_object('payment_method','TM','gross_amount',30000,
        'account_id',current_setting('qa.cash'),'contract_plan',jsonb_build_array(jsonb_build_array(a,60000,0),jsonb_build_array(b,5239000,0))),
        jsonb_build_object('payment_method','TT','gross_amount',50000,'account_id',current_setting('qa.book')));
      res jsonb; second uuid; receipt uuid; total numeric; report numeric; claimed numeric; `;
    run(`
      SAVEPOINT termination;
      RESET ROLE;
      DO $staff_setup$
      DECLARE org uuid:=current_setting('qa.org')::uuid; member uuid; book uuid;
      BEGIN
        SELECT id INTO STRICT member FROM public.organization_memberships WHERE organization_id=org AND user_id=${lit(staff.user.id)};
        INSERT INTO public.accounts(organization_id,user_id,name,is_virtual)
          VALUES(org,${lit(staff.user.id)},'QA nhân viên',false) RETURNING id INTO book;
        INSERT INTO public.authorization_scopes(organization_id,scope_type,cashbook_id) VALUES(org,'CASHBOOK',book);
        INSERT INTO public.cashbook_possession_bindings(organization_id,membership_id,cashbook_id,possession_kind,reason,valid_from)
          VALUES(org,member,book,'CUSTODIAN','QA nhân viên',now());
        INSERT INTO app_private.personal_cash_books(organization_id,membership_id,account_id,created_by)
          VALUES(org,member,book,${lit(sub)});
        UPDATE public.buildings SET default_account_id_tk=current_setting('qa.book')::uuid WHERE id=current_setting('qa.building')::uuid;
        WITH granted AS (INSERT INTO public.member_permission_overrides(organization_id,membership_id,permission_key,effect,reason,scope_mode)
          SELECT org,member,key,'ALLOW','QA nhân viên','SCOPED' FROM unnest(ARRAY['thu_tien.collect','thu_tien.view','invoices.view','invoices.record_payment']) key
          RETURNING id,permission_key)
        INSERT INTO public.member_override_scopes(organization_id,override_id,scope_id)
          SELECT org,g.id,s.id FROM granted g CROSS JOIN public.authorization_scopes s WHERE s.organization_id=org
          AND (s.scope_type='BUILDING' OR (s.scope_type='CASHBOOK' AND g.permission_key='thu_tien.collect'));
        IF NOT app_private.ie_has_cashbook_possession_v1(org,book,member) THEN RAISE EXCEPTION 'TEST không thấy sổ TM của nhân viên'; END IF;
        PERFORM set_config('qa.staff_cash',book::text,true);
      END $staff_setup$;
      ${asOwner}
      DO $lock$ ${vars} BEGIN
        FOREACH m IN ARRAY ARRAY[prior,m] LOOP
          res:=public.profit_close_preview_v2(org,m,ARRAY[building],'[]');
          PERFORM public.profit_close_v2(org,m,res->>'source_hash','QA khoá trước thu','qa-two-close-'||m,ARRAY[building],'[]');
        END LOOP;
      END $lock$;
      ${asStaff}
      DO $send$ ${vars} BEGIN
        lines:=jsonb_set(lines,'{1,payment_method}','"TK"');
        BEGIN
          PERFORM public.record_invoice_collection_v5(a,today,lines,'REJECT',false,NULL,NULL,0,'qa-wrong-user-001');
          RAISE EXCEPTION 'Sai sổ vẫn được gửi';
        EXCEPTION WHEN insufficient_privilege THEN NULL; END;
        lines:=jsonb_set(lines,'{0,account_id}',to_jsonb(current_setting('qa.staff_cash')));
        res:=public.record_invoice_collection_v5(a,today,lines,'REJECT',false,NULL,NULL,0,'qa-collector-001');
        receipt:=(res->>'pending_review_id')::uuid;
        PERFORM set_config('qa.review',receipt::text,true);
        BEGIN
          PERFORM public.contract_receipt_decide_v1(receipt,true,'QA tự duyệt');
          RAISE EXCEPTION 'Nhân viên tự duyệt';
        EXCEPTION WHEN insufficient_privilege THEN NULL; END;
        RAISE NOTICE 'QA-PASS chặn sổ sai và tự duyệt trước ghi';
      END $send$;
      ${asOwner}
      DO $approve$ ${vars} BEGIN
        PERFORM public.profit_unlock_v2(org,m,'QA mở cho nhân viên','qa-owner-unlock-001',ARRAY[building],NULL);
        res:=public.contract_receipt_decide_v1(current_setting('qa.review')::uuid,true,'QA chủ kỳ duyệt');
        IF res->>'awaiting_collector' IS DISTINCT FROM 'true' OR EXISTS (SELECT FROM public.invoices WHERE id IN(a,b) AND paid_amount>0)
          THEN RAISE EXCEPTION 'Chủ kỳ ghi thay'; END IF;
        BEGIN
          res:=public.profit_close_preview_v2(org,m,ARRAY[building],'[]');
          PERFORM public.profit_close_v2(org,m,res->>'source_hash','QA chặn chờ ghi','qa-collector-lock-01',ARRAY[building],'[]');
          RAISE EXCEPTION 'Đã chốt khi chờ nhân viên';
        EXCEPTION WHEN SQLSTATE 'PT409' THEN IF SQLERRM NOT LIKE 'Còn giao dịch chờ%' THEN RAISE; END IF; END;
        RAISE NOTICE 'QA-PASS duyệt khác người chưa ghi và chặn chốt';
      END $approve$;
      ${asStaff}
      DO $post$ ${vars} BEGIN
        receipt:=current_setting('qa.review')::uuid;
        IF NOT EXISTS (SELECT FROM public.contract_receipt_queue_v1(building) WHERE review_id=receipt AND reviewed AND is_collector AND NOT can_decide)
          THEN RAISE EXCEPTION 'Thiếu thông tin xác nhận'; END IF;
        res:=public.contract_receipt_decide_v1(receipt,true,'QA nhân viên ghi');
        IF (res->>'applied_amount')::numeric IS DISTINCT FROM 80000 THEN RAISE EXCEPTION 'Sai tiền ghi'; END IF;
        BEGIN
          PERFORM public.contract_receipt_decide_v1(receipt,true,'QA nhân viên ghi lại');
          RAISE EXCEPTION 'Ghi sau duyệt lần hai';
        EXCEPTION WHEN SQLSTATE 'PT409' THEN NULL; END;
      END $post$;
      RESET ROLE;
      DO $ledger$ ${vars} BEGIN
        SELECT sum(t.retained_amount) FILTER(WHERE t.payment_method='TM' AND t.account_id=current_setting('qa.staff_cash')::uuid),
          sum(t.retained_amount) FILTER(WHERE t.payment_method='TK' AND t.account_id=current_setting('qa.book')::uuid)
          INTO total,report FROM app_private.contract_receipts r JOIN app_private.receipt_parts x ON x.receipt_id=r.id
          JOIN public.invoice_payment_collections c ON c.id=x.collection_id
          JOIN public.invoice_payment_tenders t ON t.collection_id=c.id
          JOIN public.income_expenses v ON v.id=t.voucher_id
          WHERE r.id=current_setting('qa.review')::uuid AND r.review_owner=${lit(sub)} AND r.actor_id=${lit(staff.user.id)}
            AND c.actor_id=r.actor_id AND v.approved_by=r.actor_id AND v.profit_recognition_month=m;
        IF total IS DISTINCT FROM 30000 OR report IS DISTINCT FROM 50000 THEN RAISE EXCEPTION 'Sai sổ người thu % %',total,report; END IF;
        RAISE NOTICE 'QA-PASS đúng người thu sổ TM riêng và TK chung sau duyệt';
      END $ledger$;
      ROLLBACK TO termination;
      DO $move$ ${vars} BEGIN
        res:=public.terminate_contract_move_out(contract,today,0,0,0,5299000,'QA trả phòng','[]','PAID',current_setting('qa.book')::uuid,'[]');
        SELECT sum(revenue) INTO total FROM public.fa_monthly_pnl_accrual(prior,m,ARRAY[building]);
        IF total IS DISTINCT FROM 5299000 THEN RAISE EXCEPTION 'Thanh lý cộng trùng hoặc bỏ sót %',total; END IF;
        RAISE NOTICE 'QA-PASS thanh lý thu thêm chỉ một lần';
      END $move$;
      ROLLBACK TO termination;
      DO $debt$ ${vars} BEGIN
        res:=public.terminate_contract_move_out(contract,today,0,0,0,5299000,'QA để nợ','[]','DEBT',NULL,'[]');
        IF EXISTS(SELECT FROM public.invoices WHERE contract_id=contract AND paid_amount>0) THEN RAISE EXCEPTION 'Gạch nợ ảo'; END IF;
        RAISE NOTICE 'QA-PASS trả phòng còn nợ';
      END $debt$;
      ROLLBACK TO termination;
      DO $partial$ ${vars} BEGIN
        PERFORM public.terminate_contract_move_out(contract,today,0,0,0,5299000,'QA cấn một phần','[]','DEBT',NULL,'[{"amount":10000,"description":"QA hoàn phòng"}]');
        IF (SELECT paid_amount FROM public.invoices WHERE id=a) IS DISTINCT FROM 10000 THEN RAISE EXCEPTION 'Cấn thiếu'; END IF;
        res:=public.record_invoice_collection_v5(a,today,jsonb_set(lines,'{0,contract_plan,0,2}','10000'),'REJECT',false,NULL,NULL,10000,'qa-collect-ct01');
        SELECT sum(revenue) INTO total FROM public.fa_monthly_pnl_accrual(prior,m,ARRAY[building]);
        IF total IS DISTINCT FROM 90000 THEN RAISE EXCEPTION 'Sai sau cấn %',total; END IF;
        RAISE NOTICE 'QA-PASS thu tiếp sau cấn trừ một phần';
      END $partial$;
      ROLLBACK TO termination;
      DO $change$ ${vars} BEGIN
        lines:=jsonb_set(lines,'{0}',(lines->0)||jsonb_build_object('requested_change_amount',5000,
          'change_account_id',current_setting('qa.virtual')));
        res:=public.record_invoice_collection_v5(a,today,lines,'REFUND',false,NULL,NULL,0,'qa-change-0001');
        IF (res->>'change_amount')::numeric<>5000 OR (res->>'applied_amount')::numeric<>75000 THEN RAISE EXCEPTION 'Sai tiền thối'; END IF;
        RAISE NOTICE 'QA-PASS thối đúng tiền mặt';
      END $change$;
      ROLLBACK TO termination;
      DO $round$ ${vars} BEGIN
        lines:=jsonb_set(lines,'{1}',(lines->1)||jsonb_build_object('gross_amount',5264000,
          'rounding_account_id',current_setting('qa.virtual')));
        res:=public.record_invoice_collection_v5(a,today,lines,'REJECT',true,NULL,NULL,0,'qa-round-0001');
        IF (res->>'rounding_amount')::numeric IS DISTINCT FROM 5000 THEN RAISE EXCEPTION 'Sai làm tròn'; END IF;
        RAISE NOTICE 'QA-PASS làm tròn một lần cuối';
      END $round$;
      ROLLBACK TO termination;
      RESET ROLE;
      UPDATE public.organization_invoice_settings SET auto_approve_invoice=false WHERE organization_id=current_setting('qa.org')::uuid;
      ${asOwner}
      DO $credit$ ${vars} BEGIN
        lines:=jsonb_set(lines,'{1,gross_amount}','5279000');
        res:=public.record_invoice_collection_v5(a,today,lines,'CREDIT',false,NULL,NULL,0,'qa-credit-0001');
        SELECT sum(revenue) INTO total FROM public.fa_monthly_pnl_accrual(prior,m,ARRAY[building]);
        IF total IS DISTINCT FROM 5299000 OR (res->>'credit_amount')::numeric IS DISTINCT FROM 10000 THEN RAISE EXCEPTION 'Tiền dư vào doanh thu'; END IF;
        RAISE NOTICE 'QA-PASS giữ hộ phần trả dư';
        res:=public.create_invoice_with_credit_v1(contract,building,(SELECT room_id FROM public.invoices WHERE id=a),
          to_char(m+interval '1 month','YYYY-MM'),today,today,'MONTHLY',30000,6000,24000,0,
          '[{"type":"RENT","accounting_class":"REVENUE","description":"QA cấn tiền dư","unit_price":30000,"quantity":1,"coefficient":1,"amount":30000,"sort_order":1}]',
          'qa-credit-next-001',p_applied_credit=>6000);
        receipt:=(res->>'invoice_id')::uuid;
        IF NOT EXISTS (SELECT FROM public.invoices WHERE id=receipt AND status='DRAFT') THEN RAISE EXCEPTION 'Thiếu nháp'; END IF;
        BEGIN
          res:=public.profit_close_preview_v2(org,(m+interval '1 month')::date,ARRAY[building],'[]');
          PERFORM public.profit_close_v2(org,(m+interval '1 month')::date,res->>'source_hash','QA chặn nháp','qa-credit-lock-0001',ARRAY[building],'[]');
          RAISE EXCEPTION 'Đã chốt khi có nháp';
        EXCEPTION WHEN SQLSTATE 'PT409' THEN IF SQLERRM NOT LIKE 'Còn tiền dư cấn%' THEN RAISE; END IF; END;
        RAISE NOTICE 'QA-PASS chặn chốt khi còn cấn trên nháp';
        IF public.bulk_approve_invoices_v1(ARRAY[receipt])<>1 THEN RAISE EXCEPTION 'Duyệt nháp'; END IF;
        SELECT sum(revenue) INTO total FROM public.fa_monthly_pnl_accrual(prior,(m+interval '1 month')::date,ARRAY[building]);
        IF total IS DISTINCT FROM 5305000 THEN RAISE EXCEPTION 'Dùng dư % %',total,(SELECT status FROM public.invoices WHERE id=receipt); END IF;
        RAISE NOTICE 'QA-PASS dùng một phần tiền dư';
        BEGIN
          res:=public.profit_close_preview_v2(org,(m+interval '1 month')::date,ARRAY[building],'[]');
          IF (res->'buildings'->0->>'source_revenue')::numeric IS DISTINCT FROM 6000 THEN RAISE EXCEPTION 'Thiếu cấn đã duyệt'; END IF;
          PERFORM public.profit_close_v2(org,(m+interval '1 month')::date,res->>'source_hash','QA chốt đã duyệt','qa-credit-lock-0002',ARRAY[building],'[]');
          BEGIN
            PERFORM public.unapprove_invoice_v1(receipt);
            RAISE EXCEPTION 'Cho bỏ duyệt sau chốt';
          EXCEPTION WHEN SQLSTATE 'PT409' THEN IF SQLERRM NOT LIKE 'Khoản cấn trên%' THEN RAISE; END IF; END;
          RAISE NOTICE 'QA-PASS chốt đủ tiền cấn và chặn bỏ duyệt';
          RAISE SQLSTATE 'Q0001';
        EXCEPTION WHEN SQLSTATE 'Q0001' THEN NULL; END;
        PERFORM public.cancel_invoice_with_credit_v1(receipt,'qa-credit-cancel-01');
        SELECT sum(revenue) INTO total FROM public.fa_monthly_pnl_accrual(prior,(m+interval '1 month')::date,ARRAY[building]);
        IF total IS DISTINCT FROM 5299000 THEN RAISE EXCEPTION 'Huỷ hoá đơn dư %',total; END IF;
        RAISE NOTICE 'QA-PASS huỷ hoá đơn đã cấn tiền dư';
      END $credit$;
      ROLLBACK TO termination;
      DO $forfeit$ ${vars} BEGIN
        PERFORM public.record_invoice_collection_v5(a,today,lines,'REJECT',false,NULL,NULL,0,'qa-collect-0001');
        PERFORM public.terminate_contract_forfeit(contract,today,'[]');
        SELECT sum(revenue) INTO total FROM public.fa_monthly_pnl_accrual(prior,m,ARRAY[building]);
        IF total IS DISTINCT FROM 80000 THEN RAISE EXCEPTION 'Bỏ cọc mất tiền đã thu'; END IF;
        RAISE NOTICE 'QA-PASS bỏ cọc giữ đúng phần đã thu';
      END $forfeit$;
      ROLLBACK TO termination;
      DO $forfeit_credit$ ${vars} BEGIN
        PERFORM public.record_invoice_collection_v5(a,today,jsonb_set(lines,'{1,gross_amount}','5279000'),'CREDIT',false,NULL,NULL,0,'qa-forfeit-credit');
        PERFORM public.terminate_contract_forfeit_with_credit_v1(contract,today,'[]','qa-forfeit-credit-02');
        SELECT sum(revenue) INTO total FROM public.fa_monthly_pnl_accrual(prior,m,ARRAY[building]);
        IF total IS DISTINCT FROM 5309000 THEN RAISE EXCEPTION 'Bỏ cọc thiếu hoặc trùng %',total; END IF;
        RAISE NOTICE 'QA-PASS bỏ cọc dùng hết tiền dư';
      END $forfeit_credit$;
      ROLLBACK TO termination;
      DO $return$ ${vars} BEGIN
        PERFORM public.record_invoice_collection_v5(a,today,jsonb_set(lines,'{1,gross_amount}','5279000'),'CREDIT',false,NULL,NULL,0,'qa-return-0001');
        res:=public.terminate_contract_move_out_with_credit_v1(contract,today,0,0,10000,0,'QA hoàn dư','[]','PAID',NULL,'qa-return-0002','[]');
        SELECT sum(revenue),sum(expense) INTO total,report FROM public.fa_monthly_pnl_accrual(prior,m,ARRAY[building]);
        IF total IS DISTINCT FROM 5299000 OR report IS DISTINCT FROM 0 OR (res->'termination'->>'refund_excess')::numeric IS DISTINCT FROM 10000 THEN RAISE EXCEPTION 'Hoàn dư % %',total,report; END IF;
        RAISE NOTICE 'QA-PASS trả tiền giữ hộ khi thanh lý';
      END $return$;
      ROLLBACK TO termination;
      DO $duplicate$ ${vars} BEGIN
        lines:=jsonb_set(lines,'{0,bank_ref}','"QA123456"');
        res:=public.record_invoice_collection_v5(a,today,lines,'REJECT',false,NULL,NULL,0,'qa-duplicate-0001');
        lines:=jsonb_set(lines,'{0,contract_plan}',jsonb_build_array(jsonb_build_array(b,5239000,20000)));
        BEGIN
          PERFORM public.record_invoice_collection_v5(b,today,lines,'REJECT',false,NULL,NULL,20000,'qa-duplicate-0002');
          RAISE EXCEPTION 'Đã nhận trùng mã ngân hàng';
        EXCEPTION WHEN unique_violation THEN NULL; END;
        BEGIN
          PERFORM public.record_invoice_collection_v5(b,today,jsonb_set(lines,'{0,bank_ref}','"QAOTHER"'),'REJECT',false,NULL,NULL,20000,'qa-other-ref-0001');
          RAISE EXCEPTION 'Đổi mã bỏ qua xác minh';
        EXCEPTION WHEN SQLSTATE 'PT409' THEN IF SQLERRM NOT LIKE 'Trùng hợp đồng%' THEN RAISE; END IF; END;
        RAISE NOTICE 'QA-PASS khác mã vẫn hỏi khi trùng tổng đợt';
        lines:=lines#-'{0,bank_ref}';
        BEGIN
          PERFORM public.record_invoice_collection_v5(b,today,lines,'REJECT',false,NULL,NULL,20000,'qa-duplicate-0003');
          RAISE EXCEPTION 'Không hỏi xác minh';
        EXCEPTION WHEN SQLSTATE 'PT409' THEN NULL; END;
        res:=public.record_invoice_collection_v5(b,today,jsonb_set(lines,'{0,duplicate_confirmed}','true'),'REJECT',false,NULL,NULL,20000,'qa-duplicate-0004');
        IF (SELECT paid_amount FROM public.invoices WHERE id=b)<>100000 THEN RAISE EXCEPTION 'Trùng lần thu'; END IF;
        RAISE NOTICE 'QA-PASS trùng mã và hai lần thu đã xác minh';
      END $duplicate$;
      ROLLBACK TO termination;
      DO $bad$ ${vars} BEGIN
        BEGIN
          PERFORM public.record_invoice_collection_v5(a,today,jsonb_set(lines,'{1,account_id}',to_jsonb(gen_random_uuid())),'REJECT',false,NULL,NULL,0,'qa-rollback-01');
          RAISE EXCEPTION 'Nhận sổ sai';
        EXCEPTION WHEN insufficient_privilege THEN NULL; END;
        IF EXISTS(SELECT FROM public.invoices WHERE id IN(a,b) AND paid_amount>0) THEN RAISE EXCEPTION 'Ghi một phần'; END IF;
        RAISE NOTICE 'QA-PASS rollback khi sai sổ';
      END $bad$;
      DO $test$ ${vars} BEGIN
        BEGIN
          PERFORM public.record_invoice_collection_v5(b,today,lines,'REJECT',false,NULL,NULL,0,'qa-order-0001');
          RAISE EXCEPTION 'Ghi sai thứ tự';
        EXCEPTION WHEN SQLSTATE 'PT409' THEN NULL; END;
        RAISE NOTICE 'QA-PASS ưu tiên kỳ cũ';
        BEGIN
          PERFORM public.record_invoice_collection_v5(a,today,jsonb_set(lines,'{0,contract_plan,1,1}','12345'),'REJECT',false,NULL,NULL,0,'qa-stale-0001');
          RAISE EXCEPTION 'Nhận kế hoạch cũ';
        EXCEPTION WHEN SQLSTATE 'PT409' THEN NULL; END;
        RAISE NOTICE 'QA-PASS từ chối dư nợ cũ';
        res:=public.profit_close_preview_v2(org,prior,ARRAY[building],'[]');
        PERFORM set_config('qa.hash',res->>'source_hash',true);
        res:=public.record_invoice_collection_v5(a,today,lines,'REJECT',false,NULL,NULL,0,'qa-collect-0001');
        BEGIN
          PERFORM public.profit_close_v2(org,prior,current_setting('qa.hash'),'QA bản xem cũ','qa-stale-profit1',ARRAY[building],'[]');
          RAISE EXCEPTION 'Chốt nguồn cũ';
        EXCEPTION WHEN SQLSTATE 'PT409' THEN NULL; END;
        RAISE NOTICE 'QA-PASS chặn chốt bản xem cũ';
        second:=(res->'parts'->1->>'collection_id')::uuid;
        IF (res->>'applied_amount')::numeric IS DISTINCT FROM 80000 OR second IS NULL
          OR (SELECT paid_amount FROM public.invoices WHERE id=a) IS DISTINCT FROM 60000
          OR (SELECT paid_amount FROM public.invoices WHERE id=b) IS DISTINCT FROM 20000 THEN
          RAISE EXCEPTION 'Sai phân bổ';
        END IF;
        RAISE NOTICE 'QA-PASS hai kỳ hai sổ';
        IF public.record_invoice_collection_v5(a,today,lines,'REJECT',false,NULL,NULL,0,'qa-collect-0001') IS DISTINCT FROM res
          THEN RAISE EXCEPTION 'Ghi lặp'; END IF;
        RAISE NOTICE 'QA-PASS gửi lại';
        SELECT sum(revenue) FILTER (WHERE month=prior),sum(revenue) FILTER (WHERE month=m) INTO total,report
          FROM public.fa_monthly_pnl_accrual(prior,m,ARRAY[building]);
        IF total IS DISTINCT FROM 60000 OR report IS DISTINCT FROM 20000 THEN RAISE EXCEPTION 'Sai lợi nhuận theo kỳ % %',total,report; END IF;
        RAISE NOTICE 'QA-PASS lợi nhuận theo kỳ gốc';
        receipt:=(res->'tenders'->0->>'voucher_id')::uuid;
        IF (SELECT mode FROM public.can_reverse_collection_v1(ARRAY[second])) IS DISTINCT FROM 'IN_PLACE_CANCEL'
          OR (SELECT eligible FROM public.can_cancel_income_voucher_v1(ARRAY[receipt])) IS NOT TRUE THEN
          RAISE EXCEPTION 'Hai cửa huỷ khác nhau'; END IF;
        res:=public.receipt_undo_preview_v1(second,NULL);
        IF (res->>'retained')::numeric IS DISTINCT FROM 80000 OR jsonb_array_length(res->'invoices')<>2
          OR (res->'invoices'->0->>'applied')::numeric IS DISTINCT FROM 60000
          OR (res->'invoices'->1->>'applied')::numeric IS DISTINCT FROM 20000
          OR res IS DISTINCT FROM public.receipt_undo_preview_v1(NULL,receipt) THEN RAISE EXCEPTION 'Thiếu nhóm huỷ %',res; END IF;
        RAISE NOTICE 'QA-PASS cùng tổng và hai hoá đơn ở hai cửa huỷ';
        PERFORM public.cancel_income_voucher_v1(receipt,'QA huỷ cả hai kỳ');
        PERFORM public.cancel_income_voucher_v1(receipt,'QA huỷ cả hai kỳ');
        IF EXISTS(SELECT FROM public.invoices WHERE id IN(a,b) AND paid_amount<>0)
          OR EXISTS(SELECT FROM public.fa_monthly_pnl_accrual(prior,m,ARRAY[building])) THEN RAISE EXCEPTION 'Còn tiền sau huỷ'; END IF;
        RAISE NOTICE 'QA-PASS huỷ Thu chi hai lần, trả đúng nợ';
      END $test$;
      DO $closing$ ${vars} BEGIN
        res:=public.profit_close_preview_v2(org,prior,ARRAY[building],'[]');
        PERFORM public.profit_close_v2(org,prior,res->>'source_hash','QA khoá tháng cũ','qa-profit-001',ARRAY[building],'[]');
        res:=public.profit_close_preview_v2(org,prior,ARRAY[building],'[]');
        PERFORM public.profit_reclose_v2(org,prior,res->>'source_hash','QA chốt lại tháng cũ','qa-profit-002',ARRAY[building],'[]');
        PERFORM public.profit_unlock_v2(org,prior,'QA kiểm tra mở khoá','qa-profit-003',ARRAY[building],NULL);
        RAISE NOTICE 'QA-PASS chốt, chốt lại, mở khoá';
      END $closing$;
      DO $late$ ${vars} BEGIN
        res:=public.record_invoice_collection_v5(a,today,lines,'REJECT',false,NULL,NULL,0,'qa-collect-0002');
        SELECT sum(revenue) FILTER (WHERE month=prior),sum(revenue) FILTER (WHERE month=m) INTO total,report
          FROM public.fa_monthly_pnl_accrual(prior,m,ARRAY[building]);
        IF total IS NOT NULL OR report IS DISTINCT FROM 80000 THEN RAISE EXCEPTION 'Sai kỳ sau chốt'; END IF;
        RAISE NOTICE 'QA-PASS đã chốt và đang mở sửa';
        PERFORM public.reverse_invoice_collection_v5((res->'parts'->1->>'collection_id')::uuid,today,'QA đảo từ hoá đơn','qa-undo-0001');
        IF EXISTS(SELECT FROM public.invoices WHERE id IN(a,b) AND paid_amount<>0) THEN RAISE EXCEPTION 'Còn nợ sai sau đảo'; END IF;
        RAISE NOTICE 'QA-PASS huỷ Thu tiền từ phần thứ hai';
      END $late$;
      DO $review$ ${vars} BEGIN
        res:=public.profit_close_preview_v2(org,prior,ARRAY[building],'[]');
        PERFORM public.profit_close_v2(org,prior,res->>'source_hash','QA chốt sau khi mở','qa-profit-004',ARRAY[building],'[]');
        res:=public.profit_close_preview_v2(org,m,ARRAY[building],'[]');
        PERFORM public.profit_close_v2(org,m,res->>'source_hash','QA chốt cả hai','qa-profit-005',ARRAY[building],'[]');
        res:=public.record_invoice_collection_v5(a,today,lines,'REJECT',false,NULL,NULL,0,'qa-collect-0003');
        receipt:=(res->>'pending_review_id')::uuid;
        IF receipt IS NULL OR NOT EXISTS (SELECT FROM public.contract_receipt_queue_v1(building) WHERE review_id=receipt AND can_decide)
          OR EXISTS(SELECT FROM public.invoices WHERE id IN(a,b) AND paid_amount>0) THEN RAISE EXCEPTION 'Mất hồ sơ chờ'; END IF;
        RAISE NOTICE 'QA-PASS cả hai kỳ chốt chỉ lưu hồ sơ';
        PERFORM public.profit_unlock_v2(org,m,'QA duyệt khoản thực nhận','qa-profit-006',ARRAY[building],NULL);
        res:=public.contract_receipt_decide_v1(receipt,true,'QA xác minh và duyệt');
        SELECT sum(revenue) FILTER(WHERE month=prior),sum(revenue) FILTER(WHERE month=m) INTO total,report
          FROM public.fa_monthly_pnl_accrual(prior,m,ARRAY[building]);
        IF total IS NOT NULL OR report IS DISTINCT FROM 80000 THEN RAISE EXCEPTION 'Sai số sau duyệt'; END IF;
        res:=public.profit_close_preview_v2(org,m,ARRAY[building],'[]');
        IF jsonb_array_length(res->'changes')<3 THEN RAISE EXCEPTION 'Thiếu dòng so sánh'; END IF;
        RAISE NOTICE 'QA-PASS so sánh bản chốt cũ theo ID';
        PERFORM public.profit_close_v2(org,m,res->>'source_hash','QA chốt đã duyệt','qa-profit-007',ARRAY[building],'[]');
        res:=public.profit_close_preview_v2(org,prior,ARRAY[building],'[]');
        PERFORM public.profit_reclose_v2(org,prior,res->>'source_hash','QA không kéo về kỳ gốc','qa-profit-008',ARRAY[building],'[]');
        RAISE NOTICE 'QA-PASS duyệt vào kỳ thực nhận, chốt lại kỳ gốc';
        res:=public.profit_close_state_v2(org,prior);
        PERFORM public.profit_reset_checked_v2(p_organization_id=>org,p_period_month=>prior,
          p_reason=>'QA đặt lại tháng trước',p_idempotency_key=>'qa-reset-0001',p_expected_state_hash=>res->>'state_hash',
          p_expected_snapshot_ids=>ARRAY(SELECT jsonb_array_elements_text(res->'snapshot_ids')::uuid),
          p_target_building_ids=>ARRAY[building]);
        res:=public.profit_close_preview_v2(org,prior,ARRAY[building],'[]');
        IF (res->'buildings'->0->>'source_revenue')::numeric IS DISTINCT FROM 0 THEN RAISE EXCEPTION 'Đặt lại bị trùng'; END IF;
        RAISE NOTICE 'QA-PASS đặt lại vẫn giữ kỳ thực nhận';
      END $review$;
    `);
  });
});
console.log('QA-PASS đã rollback và đóng công ty TEST tạm');
