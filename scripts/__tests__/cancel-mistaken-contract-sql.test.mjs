import { beforeAll, afterAll, beforeEach, afterEach, expect, it } from 'vitest';
import { openMistake, base, paid, signed, withHold, call, contract, bill, org, owner, room, cash, hold, other, id, user, book, building } from './mistaken-contract-fixture.mjs';

let db, row, close;
beforeAll(async () => { ({ db, row, close } = await openMistake()); }, 90000);
afterAll(async () => { await close?.(); });
beforeEach(() => db.query('BEGIN; ' + base));
afterEach(() => db.query('ROLLBACK'));
const snapshot = () => row(`SELECT
  (SELECT status FROM rooms) AS room, (SELECT balance::int FROM accounts) AS balance,
  (SELECT coalesce(deposit_paid,0)::int FROM contracts LIMIT 1) AS deposit,
  (SELECT deleted_at IS NOT NULL AND status='ACTIVE' FROM contracts LIMIT 1) AS gone,
  (SELECT status FROM invoices) AS invoice,
  (SELECT voided_at IS NOT NULL FROM asset_handovers) AS void,
  (SELECT count(*)::int FROM app_private.mistaken_contract_gate) AS gates,
  (SELECT count(*)::int FROM app_private.mistaken_contract_cancellations) AS logs,
  (SELECT count(*)::int FROM contract_terminations) AS terminations,
  (SELECT count(*)::int FROM contract_exit_cases) AS exits`);
const intact = { room:'OCCUPIED',balance:2800000,deposit:2800000,gone:false,invoice:'APPROVED',void:false,gates:0,logs:0,terminations:0,exits:0 };
const finish = async () => (await row(call())).result;
const preview = async () => (await row(call(true))).result;
const asOwner = `SET LOCAL request.jwt.claim.sub='${owner}'`;

it('người lập khác chủ toà có quyền lập, xem trước không ghi, huỷ đúng một lần, ký lại ngay', async () => {
  expect(await preview()).toMatchObject({ cancelled:false, issues:[], actions:[{ code:'PT-KY',amount:2800000,book:'Sổ cọc',kind:'CANCEL' }],invoices:['HD-1'] });
  expect(await snapshot()).toEqual(intact);
  expect(await row('SELECT deposit_remaining::int AS missing FROM contracts')).toEqual({missing:0});
  const result = await finish();
  expect(await row('SELECT deposit_remaining::int AS missing FROM contracts')).toEqual({missing:2800000});
  expect(result.cancelled).toBe(true);
  expect(await finish()).toEqual(result);
  expect(await snapshot()).toEqual({ ...intact,room:'AVAILABLE',balance:0,deposit:0,gone:true,invoice:'CANCELLED',void:true,logs:1 });
  expect((await row('SELECT snapshot FROM app_private.mistaken_contract_cancellations')).snapshot.contract.deposit_paid).toBe(2800000);
  expect(await row("SELECT count(*)::int AS n FROM events WHERE kind='release'")).toEqual({n:1});
  await db.query(`INSERT INTO contracts(id,organization_id,room_id,user_id,status) VALUES (gen_random_uuid(),'${org}','${room}','${owner}','ACTIVE')`);
  await expect(row(call().replace('Nhầm phòng khi ký','Đổi ý'))).rejects.toMatchObject({code:'23505'});
});

it.each([false,true])('giữ phiếu gốc, trả quyền ký lại, có cọc bổ sung %s',async extra => {
  await db.query(withHold);
  if (!extra) await db.query(`DELETE FROM income_expenses WHERE id='${cash}'; UPDATE accounts SET balance=1000000; UPDATE contracts SET deposit_paid=1000000;`);
  expect((await finish()).reserved).toBe(true);
  expect(await snapshot()).toMatchObject({room:'RESERVED',balance:1000000,deposit:0,logs:1,gates:0});
  expect(await row(`SELECT contract_id,approval_status FROM income_expenses WHERE id='${hold}'`)).toEqual({contract_id:null,approval_status:'APPROVED'});
  expect(await row('SELECT status,revision,converted_contract_id FROM room_reservations')).toEqual({status:'HOLD',revision:3,converted_contract_id:null});
  expect(await row('SELECT status,consumed_contract_id FROM room_next_claims')).toEqual({status:'LIVE',consumed_contract_id:null});
  expect(await row('SELECT action FROM app_private.room_reservation_history')).toEqual({action:'UNDO_CONVERT'});
});

it('giữ vết ký nháp và khách cũ, gỡ mốc nhận phòng với cổng trong giao dịch',async()=>{
  await db.query(signed);
  expect((await preview()).signed_draft).toBe(true);
  await finish();
  expect(await row(`SELECT (SELECT count(*)::int FROM contract_draft_signings) AS signs,
    (SELECT count(*)::int FROM contract_meter_boundary_sets) AS meters,
    (SELECT count(*)::int FROM contract_meter_boundaries) AS boundaries,
    (SELECT count(*)::int FROM app_private.contract_meter_boundary_history) AS history,
    (SELECT count(*)::int FROM events WHERE kind IN ('REOPENED','HOLD_REOPENED')) AS events,
    (SELECT jsonb_array_length(snapshot->'meters') FROM app_private.mistaken_contract_cancellations) AS logged,
    new_contract_id,linked_at,version FROM contract_exit_early_terms`))
    .toEqual({signs:1,meters:0,boundaries:0,history:0,events:2,logged:1,new_contract_id:null,linked_at:null,version:2});
});

it.each([
  ['quá 24 giờ dù đã sửa giờ trên hợp đồng',`INSERT INTO app_private.canonical_write_operations
      (organization_id,operation,subject_scope,actor_id,idempotency_key,payload_hash,subject_id,response_payload,created_at,completed_at)
    SELECT organization_id,operation,subject_scope,actor_id,gen_random_uuid()::text,payload_hash,subject_id,response_payload,
      now()-interval '25 hours',now()-interval '25 hours'
    FROM app_private.canonical_write_operations
    WHERE organization_id='${org}' AND operation='contract.create.v2' AND subject_id='${contract}';
    UPDATE contracts SET created_at=now()`],
  ['khác người lập',`SET LOCAL request.jwt.claim.sub='${other}'`],
  ['khuyết người lập',`ALTER TABLE app_private.canonical_write_operations DISABLE TRIGGER canonical_write_operations_immutable;
    DELETE FROM app_private.canonical_write_operations;
    ALTER TABLE app_private.canonical_write_operations ENABLE TRIGGER canonical_write_operations_immutable`],
  ['mất quyền','DELETE FROM organization_memberships'],
])('chặn %s, chủ vẫn được phép',async(_,sql)=>{
  await db.query(sql+'; SAVEPOINT denied');
  await expect(finish()).rejects.toMatchObject({code:'42501'});
  await db.query('ROLLBACK TO SAVEPOINT denied; '+asOwner);
  expect((await finish()).cancelled).toBe(true);
});

it.each([
  ['quá hạn đã thu 1 đồng',"UPDATE invoices SET status='OVERDUE',paid_amount=1",'ngoài cọc'],
  ['thu 1 đồng','UPDATE invoices SET paid_amount=1','ngoài cọc'],
  ['thu lẫn tiền phòng',paid+"UPDATE invoice_items SET accounting_class='REVENUE'",'ngoài cọc'],
  ['sổ đã chốt',"UPDATE income_expenses SET locked='Sổ Cọc đã chốt'",'Sổ Cọc đã chốt'],
  ['tháng khoá',"UPDATE income_expenses SET locked='Đã khoá tháng 1'",'Đã khoá tháng 1'],
  ['bàn giao',`INSERT INTO cash_handovers VALUES ('${id(25)}','BG-1'); UPDATE income_expenses SET handover_id='${id(25)}'`,'BG-1'],
  ['hoa hồng',"UPDATE income_expenses SET commission_kind='sale'",'hoa hồng PT-KY'],
  ['khách cũ hỗ trợ',signed+'UPDATE contract_exit_early_terms SET support_amount=1','Khách cũ đã hỗ trợ'],
  ['tiền dư',`INSERT INTO excess_amounts VALUES ('${contract}',1,NULL)`,'tiền dư'],
  ['trừ lương',`INSERT INTO app_private.rent_support_payout_sources VALUES ('${other}','${contract}');
    INSERT INTO app_private.rent_support_salary_parts VALUES ('${other}','${cash}')`,'trừ lương'],
  ['ghi chỉ số',signed+`INSERT INTO meter_readings VALUES ('${contract}',NULL,NULL)`,'chỉ số'],
  ['gia hạn',`INSERT INTO contract_extensions VALUES ('${contract}',NULL)`,'gia hạn'],
  ['chuyển phòng',`INSERT INTO contract_transfers VALUES ('${contract}')`,'chuyển'],
  ['hồ sơ trả phòng',`INSERT INTO contract_exit_cases VALUES ('${contract}')`,'trả phòng'],
  ['phiếu trộn loại',`INSERT INTO income_expense_items VALUES ('${cash}','PNL')`,'ngoài cọc'],
])('kể cả chủ phải dừng khi %s',async(_,sql,issue)=>{
  await db.query(asOwner);
  expect((await preview()).issues).toEqual([]);
  await db.query(sql);
  expect((await preview()).issues.join(' ')).toContain(issue);
  await expect(finish()).rejects.toMatchObject({code:'55000'});
});

it.each([false,true])('tờ đầu quá hạn chưa thu, huỷ qua hợp đồng, vai chủ %s', async ownerRole => {
  await db.query("UPDATE invoices SET status='OVERDUE',due_date=current_date-1");
  if (ownerRole) await db.query(asOwner);
  expect((await preview()).issues).toEqual([]);
  expect((await finish()).cancelled).toBe(true);
  expect(await snapshot()).toMatchObject({balance:0,invoice:'CANCELLED',gone:true,gates:0,logs:1});
});

it('cọc qua tờ đầu đã quá hạn, hoàn tác về OVERDUE rồi huỷ', async () => {
  await db.query(paid + 'UPDATE invoices SET due_date=current_date-1');
  expect((await preview()).issues).toEqual([]);
  await finish();
  expect(await row('SELECT status FROM invoice_payment_collections')).toEqual({status:'REVERSED'});
  expect(await snapshot()).toMatchObject({balance:0,invoice:'CANCELLED',gone:true});
});

it('lõi huỷ lập nhầm vẫn từ chối tờ quá hạn còn tiền đã thu', async () => {
  await db.query("UPDATE invoices SET status='OVERDUE',paid_amount=1");
  await expect(row(`SELECT app_private.cancel_unpaid_invoice_core_v1('${bill}','mistake.guard','${user}',true)`))
    .rejects.toMatchObject({code:'P0001',message:expect.stringContaining('Không thể huỷ hoá đơn ở trạng thái này')});
});

it('cửa huỷ hoá đơn thường từ chối quá hạn dù tự đặt khoá giống huỷ lập nhầm', async () => {
  await db.query(asOwner + "; UPDATE invoices SET status='OVERDUE',due_date=current_date-1; SAVEPOINT direct");
  await expect(row(`SELECT public.cancel_invoice_with_credit_v1('${bill}','mistake.direct-test')`))
    .rejects.toMatchObject({code:'P0001',message:expect.stringContaining('Không thể huỷ hoá đơn ở trạng thái này')});
  await db.query('ROLLBACK TO direct');
  expect(await snapshot()).toEqual({...intact,invoice:'OVERDUE'});
});

it.each(['DRAFT','APPROVED'])('cửa huỷ hoá đơn thường vẫn cho phép %s khi chưa thu', async status => {
  await db.query('UPDATE invoices SET status=$1',[status]);
  const result = await row(`SELECT public.cancel_invoice_with_credit_v1('${bill}','direct-test-01') AS receipt`);
  expect(result.receipt).toMatchObject({invoice:{status:'CANCELLED'},noop:false});
});

it.each(['PENDING_APPROVAL','PARTIAL_PAID','PAID'])('xem trước có lý do chặn tờ %s không có lần thu để đảo', async status => {
  await db.query('UPDATE invoices SET status=$1',[status]);
  expect((await preview()).issues.join(' ')).toContain('Hoá đơn HD-1 chưa ở trạng thái có thể huỷ');
  await expect(finish()).rejects.toMatchObject({code:'55000'});
});

it('nhật ký lập còn mới, ngày nhập trên hợp đồng cũ không tự rút ngắn 24 giờ', async () => {
  await db.query("UPDATE contracts SET created_at=now()-interval '25 hours'");
  expect((await finish()).cancelled).toBe(true);
});

const restore = () => row(`SELECT public.restore_invoice_with_credit_v1('${bill}','restore-test-01') AS result`);
it('không phục hồi hoá đơn đầu sau khi huỷ hợp đồng lập nhầm', async () => {
  await finish();
  await db.query(asOwner + '; SAVEPOINT before_restore');
  await expect(restore()).rejects.toMatchObject({ code: 'P0001', hint: 'job_rule:mistaken_contract_invoice', message: 'Hợp đồng này đã huỷ vì lập nhầm, không phục hồi hoá đơn được.' });
  await db.query('ROLLBACK TO before_restore');
  expect(await snapshot()).toMatchObject({ invoice: 'CANCELLED', gone: true, balance: 0 });
});
it('hoá đơn huỷ riêng vẫn được phục hồi khi hợp đồng chưa huỷ', async () => {
  await db.query(asOwner + "; UPDATE invoices SET status='CANCELLED'");
  expect((await restore()).result).toMatchObject({ invoice: { status: 'APPROVED' }, noop: false });
});

it('lần thu chỉ có cọc do người bấm thu, tự hoàn tác',async()=>{
  await db.query(paid);
  const check = await preview();
  expect(check.issues).toEqual([]);
  expect(check.actions[0].kind).toBe('REVERSE');
  await finish();
  expect(await snapshot()).toMatchObject({balance:0,invoice:'CANCELLED',gone:true});
  expect(await row('SELECT status FROM invoice_payment_collections')).toEqual({status:'REVERSED'});
});
it('cọc do người khác thu phải nêu đúng mã phiếu',async()=>{
  await db.query(paid+`UPDATE invoice_payment_collections SET actor_id='${other}'`);
  expect((await preview()).issues[0]).toContain('PT-KY do người khác thu');
  await expect(finish()).rejects.toMatchObject({code:'55000'});
});
it('không còn chặn lần thu đã hoàn tác',async()=>{
  await db.query(`INSERT INTO payments VALUES ('${id(7)}',now(),500000,NULL)`);
  expect((await finish()).cancelled).toBe(true);
});
it('gặp lỗi giữa chừng lùi cả sổ quỹ và hoá đơn',async()=>{
  await db.query("SET LOCAL test.fail='yes'; SAVEPOINT undo");
  await expect(finish()).rejects.toThrow('Lỗi phiếu giả lập');
  await db.query('ROLLBACK TO SAVEPOINT undo');
  expect(await snapshot()).toEqual(intact);
});
it('không có cổng vẫn chặn xoá mềm, người dùng không được mở cổng hoặc gọi lõi',async()=>{
  expect(await row(`SELECT has_table_privilege('authenticated','app_private.mistaken_contract_gate','INSERT') AS gate,
    (SELECT bool_or(has_function_privilege(role_name,
      'app_private.cancel_unpaid_invoice_core_v1(uuid,text,uuid,boolean)','EXECUTE'))
      FROM unnest(ARRAY['anon','authenticated','service_role']) role_name) AS core`))
    .toEqual({gate:false,core:false});
  await expect(db.query('UPDATE contracts SET deleted_at=now()')).rejects.toMatchObject({code:'55000'});
});

it('vai chủ theo tên không đủ quyền hoàn tác phiếu người khác, xem trước và bấm cùng từ chối', async () => {
  await db.query(paid + asOwner + "; SET LOCAL test.owner_alias='yes'");
  expect((await preview()).issues).toContain('Phiếu PT-KY do người khác thu. Nhờ người đó hoặc chủ hoàn tác trước.');
  await expect(finish()).rejects.toThrow(/PT-KY do người khác thu/);
});

it.each(['chủ có vai hệ thống','super admin'])('%s được hoàn tác cọc người khác thu', async role => {
  await db.query(paid + asOwner);
  if (role==='super admin') await db.query("SET LOCAL test.owner_alias='yes'; SET LOCAL test.super_admin='yes'");
  expect((await preview()).issues).toEqual([]);
  expect((await finish()).cancelled).toBe(true);
});

it('hàm phục hồi trực tiếp cũng chặn tờ vừa huỷ vì hợp đồng lập nhầm', async () => {
  await finish();
  await expect(row(`SELECT public.restore_invoice_v1('${bill}')`)).rejects.toMatchObject({
    code:'P0001',hint:'job_rule:mistaken_contract_invoice',message:'Hợp đồng này đã huỷ vì lập nhầm, không phục hồi hoá đơn được.',
  });
});

it('hàm phục hồi trực tiếp vẫn mở được tờ huỷ riêng', async () => {
  await db.query("UPDATE invoices SET status='CANCELLED'");
  expect(await row(`SELECT (public.restore_invoice_v1('${bill}')).status`)).toEqual({status:'APPROVED'});
});

it('lịch sử lưu trú chỉ cho thấy hợp đồng ký lại, không hiện thẻ đang hiệu lực của tờ lập nhầm', async () => {
  const customer=id(91), again=id(92);
  await db.query(`
    ALTER TABLE contracts ADD signed_date date, ADD end_date date;
    ALTER TABLE rooms ADD name text;
    CREATE TABLE buildings(id uuid,name text);
    INSERT INTO buildings SELECT building_id,'Toà A' FROM rooms;
    CREATE TABLE contract_customers(contract_id uuid,customer_id uuid);
    INSERT INTO contract_customers VALUES ('${contract}','${customer}');
    CREATE TABLE app_private.customer_residence_events(id bigint,organization_id uuid,customer_id uuid,contract_id uuid,building_id uuid);
    CREATE FUNCTION app_private.assert_residence_reader_v1(uuid,uuid[]) RETURNS void LANGUAGE sql AS 'SELECT';
    CREATE FUNCTION app_private.residence_iso_date_v1(date) RETURNS text LANGUAGE sql AS 'SELECT $1::text';
    CREATE FUNCTION public.get_room_residence_segments_v1(uuid[]) RETURNS TABLE(contract_id uuid,room_id uuid,room_name text,
      from_date date,to_date date,source_path text,trusted boolean,diagnostic text,seg_index int)
      LANGUAGE sql AS 'SELECT NULL::uuid,NULL::uuid,NULL::text,NULL::date,NULL::date,NULL::text,false,NULL::text,1 WHERE false';
  `);
  const contexts=async ()=>(await row(`SELECT public.get_customer_residence_history_v1('${org}','${customer}')->'contract_contexts' c`)).c;
  expect(await contexts()).toMatchObject([{contract_id:contract,status:'ACTIVE'}]);
  await finish();
  expect(await contexts()).toEqual([]);
  await db.query(`INSERT INTO contracts(id,organization_id,room_id,user_id,status) VALUES ('${again}','${org}','${room}','${owner}','ACTIVE');
    INSERT INTO contract_customers VALUES ('${again}','${customer}')`);
  expect(await contexts()).toMatchObject([{contract_id:again,status:'ACTIVE'}]);
});

it.each([
  ['PENDING','SELF_FOUND',false],
  ['FINALIZED','SELF_FOUND',false],
  ['FINALIZED','SALE_ASSISTED',false],
  ['FINALIZED','SELF_FOUND',true],
  ['FINALIZED','SALE_ASSISTED',true],
])('hồ sơ %s %s, ký lại quá ba ngày %s',async (state,reason,expired)=>{
  await db.query(signed);
  await db.query('UPDATE contract_exit_cases SET state=$1',[state]);
  await db.query(`UPDATE contract_exit_early_terms SET early_reason=$1,
    broker_fee=CASE WHEN $1='SALE_ASSISTED' THEN 1400000 ELSE 0 END,
    fee_applied_at=CASE WHEN $2='FINALIZED' THEN now()-interval '4 days' END`,[reason,state]);
  expect((await preview()).will_relink).toBe(true);
  await finish();
  const reopen=await row(`SELECT new_contract_id,hold_until>=now()+interval '3 days' AS renewed,
    expiry_notified_at IS NULL AS cleared FROM contract_exit_early_terms`);
  expect(reopen).toEqual({new_contract_id:null,renewed:state==='PENDING',cleared:state==='PENDING'});
  if(expired) await db.query("UPDATE app_private.mistaken_contract_cancellations SET cancelled_at=now()-interval '4 days'");
  await db.query(`INSERT INTO contracts(id,organization_id,room_id,user_id,status,contract_number)
    VALUES ('${id(81)}','${org}','${room}','${owner}','ACTIVE','HĐ-ĐÚNG')`);
  expect(await row(`SELECT new_contract_id,linked_at IS NOT NULL linked,broker_fee::int fee,
    (SELECT count(*)::int FROM events WHERE kind='NOT_APPLICABLE') waived,
    (SELECT count(*)::int FROM events WHERE kind='NEW_CONTRACT_LINKED') events FROM contract_exit_early_terms`))
    .toEqual({new_contract_id:expired?null:id(81),linked:!expired,fee:reason==='SALE_ASSISTED'?1400000:0,
      waived:reason==='SELF_FOUND'&&!expired?1:0,events:expired?0:1});
});

it('hồ sơ đã chốt chỉ nối đúng phòng, đúng ngày và đúng ảnh huỷ',async()=>{
  await db.query(signed+"UPDATE contract_exit_cases SET state='FINALIZED'");
  await finish();
  await db.query(`INSERT INTO contracts(id,organization_id,room_id,start_date,status)
      VALUES (gen_random_uuid(),'${org}','${id(84)}',current_date,'ACTIVE'),
             (gen_random_uuid(),'${org}','${room}',current_date-5,'ACTIVE');
    UPDATE app_private.mistaken_contract_cancellations SET snapshot=snapshot-'earlyTerms';
    INSERT INTO contracts(id,organization_id,room_id,start_date,status)
      VALUES (gen_random_uuid(),'${org}','${room}',current_date,'EXTENDED')`);
  expect(await row('SELECT new_contract_id FROM contract_exit_early_terms')).toEqual({new_contract_id:null});
});

it('hai hồ sơ đã chốt cùng phòng chỉ nối hồ sơ từng gắn với hợp đồng huỷ',async()=>{
  // Hồ sơ khác được lập trước và đủ điều kiện ngày nên sẽ đứng đầu nếu bỏ so exit_case_id trong ảnh.
  await db.query(signed+`
    UPDATE contract_exit_cases SET state='FINALIZED';
    INSERT INTO contract_exit_cases(contract_id,id,state,actual_move_out_on)
      VALUES ('${id(73)}','${id(74)}','FINALIZED',current_date-20);
    INSERT INTO contract_exit_early_terms(organization_id,contract_id,room_id,exit_case_id,early_reason,
      support_amount,version,created_at,fee_applied_at)
      VALUES ('${org}','${id(73)}','${room}','${id(74)}','SELF_FOUND',0,1,now()-interval '20 days',now()-interval '19 days');
  `);
  await finish();
  await db.query(`INSERT INTO contracts(id,organization_id,room_id,user_id,status,contract_number)
    VALUES ('${id(81)}','${org}','${room}','${owner}','ACTIVE','HĐ-ĐÚNG')`);
  const terms=await db.query('SELECT exit_case_id,new_contract_id,linked_at IS NOT NULL linked FROM contract_exit_early_terms ORDER BY created_at');
  expect(terms.rows).toEqual([
    {exit_case_id:id(74),new_contract_id:null,linked:false},
    {exit_case_id:id(72),new_contract_id:id(81),linked:true},
  ]);
});

const cleaning=`
  DELETE FROM income_expenses WHERE id='${cash}';
  UPDATE contracts SET deposit_paid=0;
  UPDATE accounts SET balance=850000;
  INSERT INTO income_expenses(id,organization_id,contract_id,room_id,building_id,user_id,account_id,total_amount,code,type,posting_status)
    VALUES ('${id(82)}','${org}','${contract}','${room}','${building}','${owner}','${book}',150000,'PC-DON','EXPENSE','POSTED');
  INSERT INTO income_expense_items VALUES ('${id(82)}','PNL');
`;
it('phiếu dọn phòng đã chi giữ nguyên cả phiếu và sổ',async()=>{
  await db.query(cleaning);
  const saved=await row('SELECT to_jsonb(v) v FROM income_expenses v');
  expect(await preview()).toMatchObject({issues:[],actions:[{kind:'KEEP_EXPENSE',code:'PC-DON',amount:150000,book:'Sổ cọc'}]});
  await finish();
  expect(await row('SELECT to_jsonb(v) v FROM income_expenses v')).toEqual(saved);
  expect(await snapshot()).toMatchObject({balance:850000,gone:true});
});
it.each(["UPDATE income_expense_items SET accounting_class='DEPOSIT'","UPDATE income_expenses SET system_source='rent.support'"])(
  'vẫn chặn hoàn cọc hoặc phiếu hệ thống %s',async sql=>{
    await db.query(cleaning+sql);
    expect((await preview()).issues[0]).toContain('PC-DON');
    await expect(finish()).rejects.toMatchObject({code:'55000'});
  });

const closedHold=withHold+`
  DELETE FROM income_expenses WHERE id='${cash}';
  UPDATE accounts SET balance=1000000;
  UPDATE contracts SET deposit_paid=1000000,start_date='2027-01-02';
  INSERT INTO cash_handovers VALUES ('${id(25)}','BG-1');
  UPDATE income_expenses SET voucher_date='2026-12-28',handover_id='${id(25)}',locked='Sổ cọc đã chốt';
  SET LOCAL test.book_until='2026-12-31';
  SET LOCAL test.profit_until='2026-12-31';
`;
it('giữ chỗ ngày 28, sổ và tháng chốt ngày 31, đã bàn giao, ký ngày 02',async()=>{
  await db.query(closedHold);
  const read=()=>row("SELECT to_jsonb(v)-ARRAY['contract_id','updated_at'] kept FROM income_expenses v");
  const saved=await read();
  expect(await preview()).toMatchObject({issues:[],actions:[{kind:'KEEP'}]});
  await finish();
  expect(await read()).toEqual(saved);
  expect(await snapshot()).toMatchObject({room:'RESERVED',balance:1000000,deposit:0});
  expect(await row('SELECT status,converted_contract_id FROM room_reservations')).toEqual({status:'HOLD',converted_contract_id:null});
  expect(await row('SELECT contract_id FROM income_expenses')).toEqual({contract_id:null});
});
it.each(['book','profit'])('không có cổng, sai phiếu hoặc đổi thêm tiền vẫn bị chốt %s chặn',async mode=>{
  await db.query(closedHold);
  if(mode==='profit') await db.query("SET LOCAL test.book_until=''");
  const locked=mode==='profit'?/Đã khoá tháng lợi nhuận/:/CASHBOOK_CLOSED/;
  for(const gate of ['none','wrong','extra']){
    await db.query('SAVEPOINT unauthorized');
    if(gate!=='none') await db.query(`INSERT INTO app_private.mistaken_contract_gate
      VALUES (txid_current(),auth.uid(),'${org}','${contract}',ARRAY[$1::uuid],'{}')`,[gate==='wrong'?cash:hold]);
    await expect(db.query('UPDATE income_expenses SET contract_id=NULL'+(gate==='extra'?',total_amount=5':''))).rejects.toThrow(locked);
    await db.query('ROLLBACK TO unauthorized');
  }
});
it.each(['CANCEL','REVERSE'])('cọc lúc ký vẫn chặn bàn giao và kỳ đóng khi %s',async kind=>{
  if(kind==='REVERSE') await db.query(paid);
  await db.query(`INSERT INTO cash_handovers VALUES ('${id(25)}','BG-1');
    UPDATE income_expenses SET voucher_date='2026-12-28',handover_id='${id(25)}',locked='Sổ cọc đã chốt'`);
  expect((await preview()).issues.join(' ')).toMatch(/BG-1.*Sổ cọc đã chốt/);
  await expect(finish()).rejects.toMatchObject({code:'55000'});
});
it('chỉ nhắc một lần về cùng phiếu hoa hồng',async()=>{
  await db.query("UPDATE income_expenses SET commission_kind='sale'");
  expect((await preview()).issues.filter(x=>x.includes('hoa hồng PT-KY'))).toHaveLength(1);
});
it('thông báo đường dẫn cũ chỉ hiện tên người bấm và thời điểm trong phạm vi được xem',async()=>{
  const info=async()=> (await row(`SELECT public.mistaken_contract_cancellation_info_v1('${contract}') info`)).info;
  await db.query(`INSERT INTO profiles VALUES ('${user}','Người bấm huỷ'),('${owner}','Chủ toà')`);
  expect(await info()).toBeNull();
  await finish();
  expect(await info()).toEqual({cancelled_at:expect.any(String),cancelled_by:'Người bấm huỷ'});
  await db.query("SET LOCAL test.no_view='yes'");
  expect(await info()).toBeNull();
  expect(await row("SELECT has_function_privilege('anon','public.mistaken_contract_cancellation_info_v1(uuid)','EXECUTE') granted"))
    .toEqual({granted:false});
});
