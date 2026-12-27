// Chỉ chạy trên project TEST có khoá độc quyền và công ty tạm của runner.
// DDL và nghiệp vụ ở cùng giao dịch ROLLBACK. Fixture nền được runner đóng sau khi xác minh.
import { readFileSync, readdirSync } from 'node:fs';
import { credential, ketNoi, kiemCongCu, lit, psql } from './lib.mjs';
import { assertTestLease, withTestLock } from './lock.mjs';
import { withPartialCollectionFixture } from './partial-collection-fixture.mjs';
import { signInTest } from '../test-voucher-detail-read-authz.mjs';

// Nền TEST đã có các migration tiền dư và huỷ cọc. Chỉ vá phần thu theo hợp đồng trong giao dịch này.
const dir = new URL('../../supabase/migrations/', import.meta.url);
const files = readdirSync(dir).filter(f => f.endsWith('_contract_receipt_foundation.sql'));
if (files.length !== 1) throw Error('Không xác định được đúng một migration thu theo hợp đồng');
const ddl = readFileSync(new URL(files[0], dir), 'utf8');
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
          IF EXISTS (SELECT FROM app_private.server_feature_flags WHERE feature_key='thu_tien.no_o_to_cu.v1' AND mode<>'OFF') THEN
            RAISE EXCEPTION 'Đòi hỏi công tắc tắt trước khi thử';
          END IF;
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
      today date:=public.org_today_v1(org);
      lines jsonb:=jsonb_build_array(jsonb_build_object('payment_method','TM','gross_amount',30000,
        'account_id',current_setting('qa.cash'),'contract_plan',jsonb_build_array(jsonb_build_array(a,60000,0,60000),jsonb_build_array(b,5239000,0,5239000))),
        jsonb_build_object('payment_method','TT','gross_amount',50000,'account_id',current_setting('qa.book')));
      res jsonb; again jsonb;`;
    run(`
      SAVEPOINT off_case;
      DO $off$ ${vars} BEGIN
        res:=public.record_invoice_collection_v5(b,today,lines#-'{0,contract_plan}','REJECT',false,NULL,NULL,0,'qa-off-0001');
        IF res?'parts' OR (res->'invoice'->>'paid_amount')::numeric IS DISTINCT FROM 80000 THEN
          RAISE EXCEPTION 'Khi tắt, vẫn phải thu riêng trên tờ đã chọn';
        END IF;
        RAISE NOTICE 'QA-PASS khi tắt chỉ ghi ở tờ đang chọn';
      END $off$;
      ROLLBACK TO off_case;
      RESET ROLE;
      UPDATE app_private.server_feature_flags SET mode='ON',commit_sha='qa-rollback',migration_sha256=repeat('a',64),
        maintenance_window_id='qa-rollback',approval_reference='qa-rollback' WHERE feature_key='thu_tien.no_o_to_cu.v1';
      ${asOwner}
      SAVEPOINT start_case;
      DO $two$ ${vars} BEGIN
        res:=public.record_invoice_collection_v5(b,today,lines,'REJECT',false,NULL,NULL,0,'qa-multi-0001');
        IF (res#>>'{invoice,id}')::uuid IS DISTINCT FROM b OR (res#>>'{parts,0,invoice_id}')::uuid IS DISTINCT FROM a
          OR (res#>>'{parts,0,applied_amount}')::numeric IS DISTINCT FROM 60000
          OR (res#>>'{parts,1,applied_amount}')::numeric IS DISTINCT FROM 20000
          OR (res->>'remaining_contract')::numeric IS DISTINCT FROM 5219000 THEN RAISE EXCEPTION 'Sai thứ tự chia'; END IF;
        again:=public.record_invoice_collection_v5(b,today,lines,'REJECT',false,NULL,NULL,0,'qa-multi-0001');
        IF again IS DISTINCT FROM res THEN RAISE EXCEPTION 'Ghi trùng khi gửi lại'; END IF;
        BEGIN
          PERFORM public.record_invoice_collection_v5(b,today,lines,'REJECT',false,NULL,NULL,20000,'qa-stale-0001');
          RAISE EXCEPTION 'Kế hoạch cũ vẫn thu được';
        EXCEPTION WHEN SQLSTATE 'PT409' THEN
          IF SQLERRM NOT LIKE 'Công nợ vừa đổi%' THEN RAISE; END IF;
        END;
        PERFORM public.reverse_invoice_collection_v5((res#>>'{parts,1,collection_id}')::uuid,today,'Thu nhầm','qa-return-0001');
        IF EXISTS (SELECT FROM public.invoices i WHERE i.id IN(a,b) AND i.paid_amount<>0) THEN RAISE EXCEPTION 'Huỷ sót tờ'; END IF;
        RAISE NOTICE 'QA-PASS chia, giữ mã, chặn kế hoạch cũ và huỷ cả nhóm';
      END $two$;
      ROLLBACK TO start_case;
      DO $change$ ${vars} BEGIN
        lines:=jsonb_set(lines,'{0}',(lines->0)||jsonb_build_object('requested_change_amount',5000,
          'change_account_id',current_setting('qa.virtual')));
        res:=public.record_invoice_collection_v5(a,today,lines,'REFUND',false,NULL,NULL,0,'qa-change-0001');
        IF (res->>'change_amount')::numeric<>5000 OR (res->>'applied_amount')::numeric<>75000 THEN RAISE EXCEPTION 'Sai tiền thối'; END IF;
        RAISE NOTICE 'QA-PASS thối đúng tiền mặt';
      END $change$;
      ROLLBACK TO start_case;
      DO $round$ ${vars} BEGIN
        lines:=jsonb_set(lines,'{1}',(lines->1)||jsonb_build_object('gross_amount',5264000,
          'rounding_account_id',current_setting('qa.virtual')));
        res:=public.record_invoice_collection_v5(a,today,lines,'REJECT',true,NULL,NULL,0,'qa-round-0001');
        IF (res->>'rounding_amount')::numeric IS DISTINCT FROM 5000 THEN RAISE EXCEPTION 'Sai làm tròn'; END IF;
        RAISE NOTICE 'QA-PASS làm tròn một lần cuối';
      END $round$;
    `);
  });
});
console.log('QA-PASS đã rollback và đóng công ty TEST tạm');
