// Bảng kê phiếu chi Zalo, Đợt 3b (09/12/2026): 1–6 ảnh, dòng thu hồi chia theo toà, mã đợt + huỷ CẢ ĐỢT (expense.statement_cancel) trên SQL
// thật của các migration bảng kê (PGlite), migration 20261209144613_hermes_statement_batch_cancel_v1 áp HAI lần. Cùng giàn với
// expense-statement-auto-sql.test.mjs (file đó giữ 43 ca của Đợt 3a, cũng chạy trên thân mới). Số giả, tên giả — repo public.
import test from 'node:test';
import assert from 'node:assert/strict';
import { expenseSetup, file, binding, ORG, USER, BUILDING, OTHER_BUILDING, uid, WEB, STRANGER } from './expense-write-fixture.mjs';
import { ACCOUNT, INSTANCE, GENERATION } from '../hermes-zalo-router/private-command-fixture.mjs';
import { statementPreview, statementPreviewText, statementReceipt } from './expense-statement-receipt.mjs';
import { statementCancelReceipt } from './expense-statement-cancel.mjs';
import { actionFacts } from './broker.mjs';
import { statementBatchLine } from '../../worker/lib/hermes-native-statement.js';
import { normalizeExpenseStatementInput } from './expense-statement-input.mjs';

const action = 'expense.statement_create', cancelAction = 'expense.statement_cancel';
const grants = ['income_expenses.add_photo', 'income_expenses.statement_create'];
const stage = uid(690);
const directText = 'Tạo tất cả phiếu chi theo bảng kê, gắn cả các ảnh';
const looseText = 'tạo phiếu chi theo ảnh nha';
const sourceRpc = 'SELECT public.hermes_zalo_expense_statement_order_v1($1,$2,$3,$4,$5,$6,$7,$8::jsonb) result';
const draftRpc = 'SELECT public.hermes_zalo_expense_statement_draft_v1($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb) result';
const shownRpc = 'SELECT public.hermes_zalo_expense_statement_preview_sent_v1($1,$2,$3,$4,$5,$6,$7) result';
const consentRpc = 'SELECT public.hermes_zalo_expense_statement_consent_v1($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) result';
const storeRpc = 'SELECT app_private.hermes_store_bind_expense_statement_v1($1) result';
const writeRpc = 'SELECT public.hermes_expense_statement_v1($1,$2,$3,$4,$5,$6,$7,$8,$9) result';
const cancelRpc = 'SELECT public.hermes_expense_statement_cancel_v1($1,$2,$3,$4,$5,$6,$7) result';
const statusRpc = 'SELECT public.hermes_action_status_v1($1,$2) result';
const BATCH = /^BK-[ACDEFHJKMNPQRTUVWXY34679]{6}$/;
const HEX = '0123456789abcdef';
// Bộ ảnh thứ k (n ảnh): sha256 / photoRef khác nhau giữa các bộ ⇒ mỗi bộ là một lệnh riêng (khoá chứng từ theo bộ ảnh).
const mediaSet = (k, n = 2) => Array.from({length: n}, (_, i) => ({ sha256: HEX[(k * 6 + i) % 16].repeat(63) + HEX[k % 16], mime: i % 2 ? 'image/png' : 'image/jpeg', bytes: 1500 + i }));
const photosOf = (files, k = 0) => files.map((f, i) => ({ ...f, photoRef: 'zimg_' + HEX[(k * 7 + i + 3) % 16].repeat(31) + HEX[i % 16] }));
const path = (orderId, f) => USER + '/hermes-' + orderId + '-' + stage + '-' + f.sha256 + (f.mime === 'image/png' ? '.png' : '.jpg');
const sum = rows => rows.reduce((s, r) => s + r.amount, 0);
// Kế hoạch KHỚP: số đọc trên ảnh = tổng các dòng. tag làm nội dung khác nhau giữa các đợt (không nghi trùng đợt trước).
const build = (orderId, files, { count = 2, tag = 'a', k = 0 } = {}) => {
  const items = Array.from({length: count}, (_, i) => ({ sourceRow: i + 1, buildingName: 'toa a', roomName: 'P101', amount: 41000 + i * 1000,
    content: `dịch vụ đợt ${tag} dòng ${i + 1}`, category: 'Sửa chữa' }));
  return { orderId, items, photos: photosOf(files, k), totals: { count, expense: sum(items), offset: 0, paid: sum(items) } };
};
const withIncomes = (p, rows) => ({ ...p, incomes: rows, totals: { ...p.totals, offset: -sum(rows), paid: sum(p.items) - sum(rows) } });
const [SCRAP, OTHER_INCOME] = Array.from({length: 2}, (_, i) => uid(741 + i));
const seedIncomeSql = [[SCRAP, 'Bán đồ cũ', ['máy giặt hư']], [OTHER_INCOME, 'Thu khác', []]]
  .map(([id, name, keywords], i) => `INSERT INTO public.income_expense_types(id,organization_id,type,name,keywords,sort_order) VALUES('${id}','${ORG}',`
    + `'income','${name}',ARRAY[${keywords.map(k => `'${k}'`).join(',')}]::text[],${(i + 1) * 10});`).join('\n');
// Cửa sổ phát hành: connector 487032dcb chỉ nhận đúng khuôn {grant, replay} ở hàm gắn và biên nhận có photoCount 2 (chép như
// expense-statement-auto-sql.test.mjs OLD_CONNECTOR / oldReceipt — không dựng lại từ mô-đun đang kiểm).
const oldBind = (b, replay) => { assert.deepEqual([Object.keys(b).sort(), b.replay], [['grant', 'replay'], replay], JSON.stringify(b)); return b.grant; };
const oldReceipt = (out, p) => {
  assert.equal(out.kind, 'applied', JSON.stringify(out).slice(0, 600));
  const { totals, vouchers, voucherCount, photoCount } = out.result;
  assert.deepEqual(totals, p.totals); assert.deepEqual([photoCount, voucherCount, vouchers.length], [2, vouchers.length, p.totals.count]);
  assert.deepEqual([sum(vouchers), sum(vouchers) + totals.offset], [totals.expense, totals.paid]);
  for (const v of vouchers) assert.deepEqual([v.photoCount, Object.hasOwn(v, 'part')], [2, false]);
};
// Khoá biên nhận bảng kê của Đợt 3a (thân 20261209083407) — Đợt 3b chỉ thêm batchCode (connector cũ dựng biên nhận từ các khoá nó biết).
const RESULT_KEYS_3A = ['cashbooks', 'photoCount', 'totals', 'uploadId', 'voucherCount', 'vouchers'];

test('Đợt 3b: 1–6 ảnh, dòng thu hồi chia theo toà, mã đợt và huỷ cả đợt (tất cả hoặc không, chỉ đợt của chính người gửi, 24 giờ)', { timeout: 600000 }, async t => {
  const { db, call, rollbackCase } = await expenseSetup(t);
  await db.exec(file('hermes_expense_create_30_v1'));
  await db.exec("CREATE SCHEMA storage; CREATE TABLE storage.objects(bucket_id text,name text,owner_id text,owner uuid,metadata jsonb,user_metadata jsonb,archived_at timestamptz,is_delete_marker boolean);");
  await db.exec("CREATE TABLE app_private.storage_object_links(bucket_id text,object_name text,organization_id uuid,owner_user_id uuid,derivation text);");
  await db.exec("CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT jsonb_build_object('session_id',current_setting('request.jwt.claim.session',true),'iss','https://example.supabase.co/auth/v1') $$;");
  await db.exec(file('hermes_expense_photo_write_v1')); await db.exec(file('hermes_voucher_photo_batch_v1'));
  await db.exec(`CREATE FUNCTION app_private.authorize_tenant_action_v3(u uuid,o uuid,k text,b uuid,c uuid) RETURNS TABLE(allowed boolean)
      LANGUAGE sql AS $$ SELECT EXISTS(SELECT 1 FROM public.fixture_acl a WHERE a.permission=k AND a.allowed AND u=auth.uid() AND o='${ORG}'::uuid) $$;
    CREATE FUNCTION public.hermes_org_policy_options_v9(o uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT jsonb_build_object(
      'organizationId',o,'userId',auth.uid(),'choices',jsonb_build_object('action','[]'::jsonb)) $$;
    CREATE FUNCTION public.hermes_connection_options_v9(o uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT jsonb_build_object(
      'organizationId',o,'userId',auth.uid(),'authorizationVersion',1,'policyVersion',1,'enabled',true,'action','[]'::jsonb,'scopes','[]'::jsonb) $$;
    CREATE FUNCTION public.hermes_connection_context_v9(cid uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT jsonb_build_object(
      'organizationId',c.organization_id,'userId',auth.uid(),'authorizationVersion',1,'policyVersion',p.version,'scopeIds',c.scope_ids,
      'restrictions',jsonb_build_object('action',c.action_capabilities),'companyCeilings',jsonb_build_object('action',p.action_capabilities),
      'effective',jsonb_build_object('action','[]'::jsonb)) FROM app_private.hermes_connections c JOIN app_private.hermes_org_policies p ON p.organization_id=c.organization_id WHERE c.id=cid $$;`);
  const perm = file('authz_admin_write_rpcs').match(/create or replace function app_private\.require_perm_v1\([\s\S]*?\$fn\$;/i);
  assert.ok(perm); await db.exec(perm[0]);
  for (const slug of ['hermes_zalo_expense_statement_v1', 'hermes_statement_dien_lanh_v1', 'hermes_statement_today_policy_v1', 'hermes_statement_confirm_v1']) {
    const sql = file(slug); await db.exec(sql); await db.exec(sql);
  }
  await db.exec(`CREATE TABLE public.fixture_income_deny(building_id uuid PRIMARY KEY);
    CREATE FUNCTION app_private.authorize_collaborative_income_expense_v1(p_actor uuid,p_org uuid,p_action text,p_building uuid) RETURNS boolean
      LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,app_private AS $f$
      SELECT app_private.authorize_income_expense_on_building(p_actor,p_org,p_action,p_building)
        AND NOT EXISTS(SELECT 1 FROM public.fixture_income_deny d WHERE d.building_id=p_building) $f$;
    REVOKE ALL ON FUNCTION app_private.authorize_collaborative_income_expense_v1(uuid,uuid,text,uuid) FROM PUBLIC;
    ALTER TABLE public.income_expenses ADD COLUMN IF NOT EXISTS tenant_id uuid,ADD COLUMN IF NOT EXISTS contract_id uuid;
    GRANT SELECT ON public.income_expense_items TO authenticated;`);
  const income = file('hermes_statement_income_v1'); await db.exec(income); await db.exec(income);
  const auto = file('hermes_statement_auto_write_v1'); await db.exec(auto); await db.exec(auto);
  // Đợt 3b: áp hai lần (md5 ghim nhận thân của chính file).
  const batchCancel = file('hermes_statement_batch_cancel_v1'); await db.exec(batchCancel); await db.exec(batchCancel);
  // Review #612 Nit A (10/12/2026): bảng một dòng chi luôn xem trước — áp hai lần (md5 ghim nhận thân của chính file).
  const singleRow = file('hermes_statement_single_row_preview_v1'); await db.exec(singleRow); await db.exec(singleRow);
  const port = WEB.match(/CREATE OR REPLACE FUNCTION public\.create_income_expense_v1\([\s\S]*?\$w\$;/)[0];
  const patched = [
    ["NOT app_private.authorize_income_expense_on_building(app_private.current_uid_v1(),v_org,'create',p_building_id)",
      "NOT (CASE WHEN p_type='INCOME' THEN app_private.authorize_collaborative_income_expense_v1(app_private.current_uid_v1(),v_org,'create',p_building_id) ELSE app_private.authorize_income_expense_on_building(app_private.current_uid_v1(),v_org,'create',p_building_id) END)"],
    ['a.organization_id=v_org AND a.user_id=auth.uid())',
      "a.organization_id=v_org AND (a.user_id=auth.uid() OR EXISTS(SELECT 1 FROM public.cashbook_possession_bindings b JOIN public.organization_memberships m ON m.id=b.membership_id WHERE b.cashbook_id=a.id AND m.user_id=auth.uid() AND m.status='ACTIVE' AND b.valid_to IS NULL AND (b.possession_kind IN ('CUSTODIAN','OPERATOR') OR (b.possession_kind='KNOWER' AND p_type='INCOME')))))"],
    ["IF app_private.can_v3('income_expenses.approve',p_building_id) THEN", "IF p_type='INCOME' THEN v_status:='APPROVED'; v_reason:='INCOME_BIRTH';\n      ELSIF app_private.can_v3('income_expenses.approve',p_building_id) THEN"],
    ["'PC2610'||lpad(", "CASE WHEN p_type='INCOME' THEN 'PT2610' ELSE 'PC2610' END||lpad("],
  ].reduce((sql, [from, to]) => { assert.ok(sql.includes(from), from); return sql.replace(from, to); }, port);
  await db.exec(patched);
  for (const table of ['hermes_connections', 'hermes_org_policies']) {
    await db.query('UPDATE app_private.' + table + ' SET action_capabilities=action_capabilities||$1::text[]', [grants]);
  }
  await db.query("INSERT INTO public.fixture_acl(permission,building_ids) VALUES('income_expenses.view',$1) ON CONFLICT(permission) DO UPDATE SET building_ids=excluded.building_ids,allowed=true,org_wide=false", [[BUILDING, OTHER_BUILDING]]);
  await db.exec(`CREATE FUNCTION public.fx_visible_buildings() RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public
      AS $f$ SELECT s.building_id FROM public.fixture_staff_assignments s WHERE s.user_id=auth.uid() $f$;
    GRANT EXECUTE ON FUNCTION public.fx_visible_buildings() TO authenticated;
    ALTER TABLE public.income_expenses ENABLE ROW LEVEL SECURITY;
    CREATE POLICY fx_ie_select ON public.income_expenses FOR SELECT TO authenticated USING (building_id IS NOT NULL AND building_id IN (SELECT public.fx_visible_buildings()));
    ALTER TABLE public.income_expense_items ENABLE ROW LEVEL SECURITY;
    CREATE POLICY fx_iei_select ON public.income_expense_items FOR SELECT TO authenticated
      USING (EXISTS(SELECT 1 FROM public.income_expenses v WHERE v.id=income_expense_items.income_expense_id));`);
  await db.exec(seedIncomeSql);
  const nowMs = async () => Number((await db.query('SELECT floor(extract(epoch FROM clock_timestamp())*1000)::bigint AS ms')).rows[0].ms);
  const heartbeat = () => db.exec('UPDATE public.zalo_worker_lease SET heartbeat_at=clock_timestamp()');
  const order = async (message, images) => {
    await heartbeat();
    return call(sourceRpc, [ACCOUNT,INSTANCE,GENERATION,'456',message,await nowMs(),directText,JSON.stringify(images)], { role: 'service_role' });
  };
  const draft = async (message, images) => {
    await heartbeat();
    const sent = await nowMs();
    return call(draftRpc, [ACCOUNT,INSTANCE,GENERATION,'456',message,sent,looseText,JSON.stringify(images),JSON.stringify([{ messageId: message + '-text', sentAt: sent - 2000 }])], { role: 'service_role' });
  };
  const row = id => db.query('SELECT * FROM app_private.hermes_expense_statement_orders WHERE order_id=$1', [id]).then(r => r.rows[0]);
  let workerAt = 1_900_000_000_000, seq = 0;
  const shown = async orderId => {
    await heartbeat();
    const r = await row(orderId);
    return call(shownRpc, [ACCOUNT,INSTANCE,GENERATION,'456',r.preview_line,String(900000 + (++seq)),(workerAt += 1000)], { role: 'service_role' });
  };
  const consent = async orderId => {
    await heartbeat();
    const r = await row(orderId);
    return call(consentRpc, [ACCOUNT,INSTANCE,GENERATION,'456','ok-' + (++seq),1_700_000_000_000 + seq,'ok',Number(r.preview_sent_ms ?? workerAt) + 1000,
      r.preview_message ?? '999999','next'], { role: 'service_role' });
  };
  const bind = (p, requestId = p.orderId) => call(storeRpc, [JSON.stringify({binding, requestId, params:p})], {role:'hermes_store_executor'});
  const bindStored = orderId => call(storeRpc, [JSON.stringify({binding, requestId: orderId, params:{orderId}})], {role:'hermes_store_executor'});
  const apply = (p, grant) => call(writeRpc, [binding,action,'auto',p.orderId,p,null,null,stage,grant]);
  const applyStored = async orderId => { const b = await bindStored(orderId); assert.match(b.grant ?? '', /^[0-9a-f]{64}$/, JSON.stringify(b)); return apply(b.params, b.grant); };
  const install = async (orderId, files) => {
    for (const f of files) {
      const name = path(orderId, f);
      await db.query("INSERT INTO storage.objects(bucket_id,name,owner_id,metadata,user_metadata) VALUES('income-expense-attachments',$1,$2,$3,$4)", [name,USER,{size:f.bytes,mimetype:f.mime},{sha256:f.sha256}]);
      await db.query("INSERT INTO app_private.storage_object_links(bucket_id,object_name,owner_user_id,derivation) VALUES('income-expense-attachments',$1,$2,'QUARANTINE')", [name,USER]);
    }
  };
  const first = async (p, files) => { const b = await bind(p); assert.match(b.grant ?? '', /^[0-9a-f]{64}$/, JSON.stringify(b));
    await install(p.orderId, files); return [await apply(p, b.grant), b.grant]; };
  const counts = async () => (await db.query(`SELECT count(*) FILTER (WHERE code LIKE 'PC2610%')::int pc,count(*) FILTER (WHERE code LIKE 'PT2610%')::int pt,
    count(*) FILTER (WHERE approval_status='CANCELLED')::int cancelled FROM public.income_expenses`)).rows[0];
  const attachments = ids => db.query('SELECT jsonb_array_length(attachments) n FROM public.income_expenses WHERE id=ANY($1::uuid[]) ORDER BY code', [ids]).then(r => r.rows.map(x => x.n));
  const statuses = ids => db.query('SELECT approval_status s FROM public.income_expenses WHERE id=ANY($1::uuid[]) ORDER BY code', [ids]).then(r => r.rows.map(x => x.s));
  const task = (title, fn) => t.test(title, () => rollbackCase(fn));
  // Một đợt đã tự ghi (kế hoạch khớp) với bộ ảnh k; trả lệnh, kế hoạch, biên nhận và id các phiếu.
  const written = async (k, { count = 2, n = 2, incomes } = {}) => {
    const files = mediaSet(k, n);
    const { orderId } = await order('batch-' + k + '-' + (++seq), files);
    let p = build(orderId, files, { count, tag: String(k), k });
    if (incomes) p = withIncomes(p, incomes);
    const [out, grant] = await first(p, files);
    assert.equal(out.kind, 'applied', JSON.stringify(out).slice(0, 400));
    assert.match(out.result.batchCode, BATCH);
    return { orderId, p, out, grant, files, ids: [...out.result.vouchers, ...(out.result.incomeVouchers ?? [])].map(v => v.voucherId) };
  };
  let reqSeq = 0;
  const req = () => uid(8000 + (++reqSeq));
  const cancel = (phase, requestId, params = {}, extra = {}) =>
    call(cancelRpc, [binding, cancelAction, phase, requestId, params, extra.resolved ?? null, extra.basis ?? null]);
  const cancelPreview = async (params = {}) => { const requestId = req(); return { out: await cancel('preview', requestId, params), requestId }; };
  const cancelBatch = async (params = {}) => {
    const { out, requestId } = await cancelPreview(params);
    assert.equal(out.kind, 'preview', JSON.stringify(out));
    return { preview: out, requestId, done: await cancel('apply', requestId, params, { resolved: out.resolved, basis: out.basis }) };
  };
  const cancellations = () => db.query('SELECT count(*)::int n FROM public.fixture_cancellations').then(r => r.rows[0].n);
  // Toà B vào phạm vi của người gửi (phân công + phạm vi công ty), như expense-statement-confirm-sql.test.mjs.
  const openOtherBuilding = async () => {
    await db.query('INSERT INTO public.fixture_staff_assignments VALUES($1,$2)', [USER, OTHER_BUILDING]);
    await db.query("UPDATE public.authorization_scopes SET scope_type='ORGANIZATION',building_id=NULL WHERE organization_id=$1 AND scope_type='BUILDING'", [ORG]);
  };

  // ===== Phần 1: số ảnh 1–6.
  await task('1 ảnh (không có ảnh chuyển khoản, paid null) ⇒ bản xem trước + «ok», KHÔNG tự ghi; mỗi phiếu gắn đúng 1 ảnh', async () => {
    const files = mediaSet(1, 1);
    const { orderId } = await draft('one-photo', files);
    const base = build(orderId, files, { tag: 'one' }); const { paid, ...rest } = base.totals; const p = { ...base, totals: rest };
    const [out] = await first(p, files);
    assert.equal(out.kind, 'preview', 'không ảnh chuyển khoản ⇒ chưa khớp ⇒ xem trước: ' + JSON.stringify(out).slice(0, 300));
    assert.deepEqual(await counts(), { pc: 0, pt: 0, cancelled: 0 });
    const preview = statementPreview(out.preview, p);
    assert.match(statementPreviewText(preview), /Số trên bảng kê chưa khớp với các dòng: thực trả chưa đọc được trên ảnh, theo các dòng 83\.000 đ\./);
    await shown(orderId); assert.deepEqual(await consent(orderId), { orderId });
    const done = await applyStored(orderId);
    assert.equal(done.kind, 'applied', JSON.stringify(done).slice(0, 300));
    assert.equal(done.result.photoCount, 1);
    assert.deepEqual(await attachments(done.result.vouchers.map(v => v.voucherId)), [1, 1]);
    const receipt = statementReceipt(done.result, p);
    assert.match(receipt.tinKetQua, /\nMỗi phiếu gắn 1 ảnh bảng kê\.\nMuốn huỷ cả đợt này thì trả lời "huỷ đợt" vào tin này · mã BK-/);
    assert.equal(statementBatchLine(receipt.tinKetQua), done.result.batchCode);
  });

  await task('6 ảnh (bảng kê + ảnh chuyển khoản), số khớp ⇒ tự ghi ngay, mỗi phiếu gắn đủ 6 ảnh', async () => {
    const { out, p, ids } = await written(2, { n: 6 });
    assert.deepEqual([out.result.photoCount, out.result.vouchers.every(v => v.photoCount === 6)], [6, true]);
    assert.deepEqual(await attachments(ids), [6, 6]);
    assert.equal(statementReceipt(out.result, p).photoCount, 6);
  });

  // Review #612 Nit A (20261210012808): hoá đơn lẻ 2–6 ảnh mà mô hình đi nhầm sang bảng kê rồi tự điền đủ bốn số (2 ảnh, lệnh lỏng, câu hỏi
  // tên, luật dính: expense-statement-auto-sql.test.mjs). Ca 6 ảnh hai dòng ngay trên giữ luật cũ: từ hai dòng chi khớp số vẫn tự ghi.
  await task('[#612 Nit A] MỘT dòng chi kèm 3 / 6 ảnh, đủ bốn số khớp ⇒ bản xem trước + «ok», KHÔNG tự ghi; sau «ok» phiếu gắn đủ số ảnh, có mã đợt, kế hoạch gắn không đổi', async () => {
    for (const [k, n] of [[2, 3], [3, 6]]) {
      const files = mediaSet(k, n);
      const { orderId } = await order('single-row-' + n, files);
      const p = build(orderId, files, { count: 1, tag: 'single' + n, k });
      assert.deepEqual([p.items.length, p.photos.length, p.totals], [1, n, { count: 1, expense: 41000, offset: 0, paid: 41000 }]);
      const [out] = await first(p, files);
      assert.equal(out.kind, 'preview', n + ' ảnh, một dòng chi khớp số KHÔNG được tự ghi: ' + JSON.stringify(out).slice(0, 300));
      assert.deepEqual(await counts(), { pc: n === 3 ? 0 : 1, pt: 0, cancelled: 0 });
      const text = statementPreviewText(statementPreview(out.preview, p));
      assert.doesNotMatch(text, /chưa khớp|Nghi trùng/); assert.equal(text.split('\n').at(-1), out.preview.line);
      assert.match(out.preview.line, /^Trả lời "ok" vào tin này để lập 1 phiếu chi, tổng 41\.000 đ, /);
      const before = await row(orderId);
      await shown(orderId); assert.deepEqual(await consent(orderId), { orderId });
      const done = await applyStored(orderId);
      assert.equal(done.kind, 'applied', JSON.stringify(done).slice(0, 300));
      assert.deepEqual([done.result.photoCount, done.result.voucherCount], [n, 1]); assert.match(done.result.batchCode, BATCH);
      assert.deepEqual(await attachments(done.result.vouchers.map(v => v.voucherId)), [n]);
      assert.equal(statementReceipt(done.result, p).photoCount, n);
      const after = await row(orderId);
      assert.deepEqual([after.bound_params, after.bound_input], [before.bound_params, before.bound_input], 'kế hoạch đã gắn không lệch qua bản xem trước + «ok»');
    }
    assert.deepEqual(await counts(), { pc: 2, pt: 0, cancelled: 0 });
  });

  await task('7 ảnh ⇒ worker không lập được lệnh (hàm nhận lệnh trả NULL), kế hoạch 7 ảnh bị hàm gắn từ chối; 0 phiếu', async () => {
    const files = mediaSet(3, 7);
    assert.equal(await order('seven-photos', files), null);
    assert.equal(await draft('seven-draft', files), null);
    const { orderId } = await order('six-photos', files.slice(0, 6));
    const p = build(orderId, files, { tag: 'seven' });
    assert.deepEqual(await bind(p), { outcome: 'rejected', reason: 'invalid_params' });
    // Hai ảnh trùng sha256 / trùng photoRef cũng bị từ chối.
    const six = build(orderId, files.slice(0, 6), { tag: 'six' });
    assert.deepEqual(await bind({ ...six, photos: [...six.photos.slice(0, 5), { ...six.photos[5], photoRef: six.photos[0].photoRef }] }), { outcome: 'rejected', reason: 'invalid_params' });
    assert.deepEqual(await counts(), { pc: 0, pt: 0, cancelled: 0 });
  });

  // ===== Phần 2: dòng thu hồi chia theo toà.
  const part = (k, buildingName, amount) => ({ sourceRow: 3, buildingName, roomName: /b\s*$/i.test(buildingName) ? 'P201' : 'P101', amount,
    content: 'thợ mua lại máy giặt hư', part: k });
  await task('Dòng thu hồi chia hai toà, tổng khớp ⇒ tự ghi: 2 phiếu thu, khoá idempotency riêng từng phần, biên nhận qua bộ kiểm connector', async () => {
    await openOtherBuilding();
    const { out, p, ids } = await written(4, { incomes: [part(1, 'toa a', 12000), part(2, 'toa b', 8000)] });
    assert.deepEqual(out.result.incomeVouchers.map(v => [v.sourceRow, v.part, v.amount]), [[3, 1, 12000], [3, 2, 8000]]);
    const keys = (await db.query("SELECT o.idempotency_key k FROM public.fixture_canonical_ops o JOIN public.income_expenses v ON v.id=o.voucher_id WHERE v.id=ANY($1::uuid[]) AND v.type='INCOME' ORDER BY k", [ids])).rows.map(r => r.k);
    assert.deepEqual(keys, ['hermes-statement:' + p.orderId + ':3:1', 'hermes-statement:' + p.orderId + ':3:2']);
    const receipt = statementReceipt(out.result, p);
    assert.match(receipt.tinKetQua, /2 phiếu thu cho khoản thu hồi, tổng 20\.000 đ/);
    // Gọi lại ⇒ phát lại, không phiếu nào thêm.
    const again = await bind(p); assert.equal(again.replay, true);
    assert.deepEqual(await apply(p, again.grant), out);
    assert.deepEqual(await counts(), { pc: 2, pt: 2, cancelled: 0 });
  });

  await task('Dòng thu hồi chia hai toà, tổng LỆCH số đọc ⇒ bản xem trước nêu từng phần (phần k/n), 0 phiếu; khuôn chia sai ⇒ invalid_params', async () => {
    await openOtherBuilding();
    const files = mediaSet(5);
    const { orderId } = await order('split-gap', files);
    const ok = withIncomes(build(orderId, files, { tag: 'gap', k: 5 }), [part(1, 'toa a', 12000), part(2, 'toa b', 8000)]);
    const p = { ...ok, totals: { ...ok.totals, offset: -25000, paid: ok.totals.paid - 5000 } };
    const [out] = await first(p, files);
    assert.equal(out.kind, 'preview', JSON.stringify(out).slice(0, 300));
    const preview = statementPreview(out.preview, p);
    assert.deepEqual(preview.incomes.map(r => [r.sourceRow, r.part, r.amount]), [[3, 1, 12000], [3, 2, 8000]]);
    const text = statementPreviewText(preview);
    assert.match(text, /- Dòng 3 \(phần 1\/2\): thợ mua lại máy giặt hư · 12\.000 đ/); assert.match(text, /khoản thu hồi trên ảnh 25\.000 đ, theo các dòng 20\.000 đ/);
    assert.deepEqual(await counts(), { pc: 0, pt: 0, cancelled: 0 });
    for (const bad of [[part(1, 'toa a', 1)], [part(1, 'toa a', 1), part(2, 'TOA A ', 1)], [part(1, 'toa a', 1), part(3, 'toa b', 1)],
      [part(2, 'toa a', 1), part(3, 'toa b', 1)], [{ ...part(1, 'toa a', 1), part: 0 }, part(1, 'toa b', 1)], [{ ...part(1, 'toa a', 1), part: '1' }, part(2, 'toa b', 1)]]) {
      assert.deepEqual(await bind(withIncomes(build(orderId, files, { tag: 'gap', k: 5 }), bad)), { outcome: 'rejected', reason: 'invalid_params' }, JSON.stringify(bad));
    }
  });

  // ===== Phần 3: huỷ cả đợt.
  await task('Huỷ đủ điều kiện (Trả lời có mã): xem trước do máy chủ dựng ⇒ huỷ MỌI phiếu đúng một lần; gọi lặp phát lại; lệnh gốc không ghi lại được', async () => {
    const batch = await written(6, { count: 3, incomes: [{ sourceRow: 4, buildingName: 'toa a', roomName: 'P101', amount: 20000, content: 'thợ mua lại máy giặt hư' }] });
    const code = batch.out.result.batchCode;
    const before = await cancellations();
    const { preview, requestId, done } = await cancelBatch({ batchCode: code });
    assert.deepEqual(Object.keys(preview).sort(), ['basis', 'confirm', 'kind', 'preview', 'resolved', 'warnings']);
    assert.deepEqual([preview.confirm, preview.resolved], ['required', { orderId: batch.orderId, batchCode: code }]);
    assert.deepEqual([preview.preview.expenseVouchers, preview.preview.incomeVouchers, preview.preview.expenseTotal, preview.preview.incomeTotal],
      [3, 1, sum(batch.p.items), 20000]);
    assert.match(preview.preview.summary, new RegExp('^Huỷ cả đợt bảng kê ' + code + ' \\(ghi lúc '));
    assert.equal(done.kind, 'applied', JSON.stringify(done));
    const receipt = statementCancelReceipt(done.result);
    assert.match(receipt.tinKetQua, new RegExp('^Đã huỷ cả đợt bảng kê ' + code + ': 3 phiếu chi, tổng [0-9.]+ đ; 1 phiếu thu, tổng 20\\.000 đ\\.'));
    assert.deepEqual(await statuses(batch.ids), Array(4).fill('CANCELLED'));
    assert.equal(await cancellations(), before + 4);
    const state = await row(batch.orderId);
    assert.ok(state.cancelled_at); assert.equal(state.cancel_request_id, requestId); assert.equal(state.evidence_key, 'cancelled:' + batch.orderId);
    // Gọi lặp (cùng requestId) ⇒ đúng kết quả cũ; requestId mới ⇒ xem trước báo đã huỷ, lượt huỷ thật chốt biên nhận TỪ CHỐI statement_cancelled
    // (review #612 Nit 3: không ghi biên nhận «applied» thứ hai cho lượt không huỷ gì); không huỷ thêm.
    assert.deepEqual(await cancel('apply', requestId, { batchCode: code }, { resolved: preview.resolved, basis: preview.basis }), done);
    const again = await cancelPreview({ batchCode: code });
    assert.deepEqual(again.out, { kind: 'rejected', reason: 'statement_cancelled', facts: { batch: code } });
    assert.ok(actionFacts('statement_cancelled', again.out.facts));
    assert.deepEqual(await cancelPreview({}).then(r => r.out.reason), 'statement_cancelled', 'không mã ⇒ đợt vừa huỷ, báo đã huỷ');
    const lateRequest = req();
    const late = await cancel('apply', lateRequest, { batchCode: code }, { resolved: preview.resolved, basis: preview.basis });
    assert.deepEqual(late, { kind: 'rejected', reason: 'statement_cancelled', facts: { batch: code } });
    const lateStatus = await call(statusRpc, [binding, lateRequest]);
    assert.deepEqual([lateStatus.outcome, lateStatus.reason], ['rejected', 'statement_cancelled']);
    assert.equal(await cancellations(), before + 4);
    // Review #612 N2: phiếu CHI qua cửa huỷ phiếu chi (flex), phiếu THU qua «một cửa huỷ phiếu thu» (cancel_income_voucher_v1 ⇒ kind '/income').
    const kinds = (await db.query("SELECT v.type,c.kind FROM public.fixture_cancellations c JOIN public.income_expenses v ON v.id=c.voucher_id WHERE v.id=ANY($1::uuid[]) ORDER BY v.code", [batch.ids])).rows;
    assert.deepEqual(kinds.map(r => [r.type, r.kind.endsWith('/income')]), [['EXPENSE', false], ['EXPENSE', false], ['EXPENSE', false], ['INCOME', true]]);
    // Lệnh gốc: gắn lại / {orderId} ⇒ statement_cancelled; gọi lại bước ghi bằng grant cũ ⇒ chỉ phát lại biên nhận gốc, không ghi phiếu nào;
    // tra trạng thái vẫn là biên nhận đã ghi.
    assert.deepEqual(await bind(batch.p), { outcome: 'rejected', reason: 'statement_cancelled' });
    assert.deepEqual(await bindStored(batch.orderId), { outcome: 'rejected', reason: 'statement_cancelled' });
    const tally = await counts();
    assert.deepEqual(await apply(batch.p, batch.grant), batch.out);
    assert.deepEqual(await counts(), tally);
    const status = await call(statusRpc, [binding, batch.orderId]);
    assert.deepEqual([status.outcome, status.result.batchCode], ['applied', code]);
    const cancelStatus = await call(statusRpc, [binding, requestId]);
    assert.deepEqual([cancelStatus.outcome, cancelStatus.action, cancelStatus.result], ['applied', cancelAction, done.result]);
    // Gửi lại đúng bộ ảnh ⇒ lệnh MỚI (đợt mới), ghi được.
    const { orderId: fresh } = await order('resend-' + (++seq), batch.files);
    assert.notEqual(fresh, batch.orderId);
    const [rewritten] = await first({ ...batch.p, orderId: fresh }, batch.files);
    assert.equal(rewritten.kind, 'applied', JSON.stringify(rewritten).slice(0, 300));
    assert.notEqual(rewritten.result.batchCode, code);
  });

  await task('Không Trả lời ⇒ đợt còn hiệu lực gần nhất; hai đợt trong 24 giờ ⇒ hỏi MỘT câu nêu cả hai mã; có mã ⇒ đúng đợt đó', async () => {
    const a = await written(7);
    const solo = await cancelPreview({});
    assert.deepEqual(solo.out.resolved, { orderId: a.orderId, batchCode: a.out.result.batchCode });
    const b = await written(8);
    const asked = await cancelPreview({});
    assert.deepEqual([asked.out.kind, asked.out.reason], ['rejected', 'statement_batch_ambiguous']);
    assert.ok(asked.out.facts.batches.includes(a.out.result.batchCode) && asked.out.facts.batches.includes(b.out.result.batchCode), asked.out.facts.batches);
    assert.ok(actionFacts('statement_batch_ambiguous', asked.out.facts));
    const { done } = await cancelBatch({ batchCode: a.out.result.batchCode });
    assert.equal(done.kind, 'applied');
    assert.deepEqual([await statuses(a.ids), await statuses(b.ids)], [['CANCELLED', 'CANCELLED'], b.out.result.vouchers.map(v => v.approvalStatus)]);
    // Còn một đợt hiệu lực ⇒ không mã lại chọn được đúng đợt đó.
    assert.deepEqual((await cancelPreview({})).out.resolved, { orderId: b.orderId, batchCode: b.out.result.batchCode });
  });

  await task('Đợt quá 24 giờ ⇒ statement_batch_expired (có mã) / statement_batch_none (không mã); quá hạn giữa xem trước và huỷ ⇒ không huỷ gì', async () => {
    const a = await written(9);
    const code = a.out.result.batchCode;
    const fresh = await cancelPreview({ batchCode: code });
    await db.query("UPDATE app_private.hermes_expense_statement_orders SET written_at=now()-interval '25 hours' WHERE order_id=$1", [a.orderId]);
    assert.deepEqual((await cancelPreview({ batchCode: code })).out, { kind: 'rejected', reason: 'statement_batch_expired', facts: { batch: code } });
    assert.deepEqual((await cancelPreview({})).out, { kind: 'rejected', reason: 'statement_batch_none' });
    const late = await cancel('apply', fresh.requestId, { batchCode: code }, { resolved: fresh.out.resolved, basis: fresh.out.basis });
    assert.deepEqual(late, { kind: 'rejected', reason: 'statement_batch_expired', facts: { batch: code } });
    assert.deepEqual(await statuses(a.ids), a.out.result.vouchers.map(v => v.approvalStatus));
    assert.equal((await row(a.orderId)).cancelled_at, null);
  });

  await task('Đợt của người khác / tổ chức khác / kết nối khác ⇒ statement_batch_none, không huỷ gì; huỷ khi chưa «ok» (chưa ghi) ⇒ không có đợt', async () => {
    const a = await written(10);
    const code = a.out.result.batchCode;
    for (const [col, value] of [['user_id', STRANGER], ['organization_id', uid(9901)]]) {
      await db.query(`UPDATE app_private.hermes_expense_statement_orders SET ${col}=$2 WHERE order_id=$1`, [a.orderId, value]);
      assert.deepEqual((await cancelPreview({ batchCode: code })).out, { kind: 'rejected', reason: 'statement_batch_none' }, col);
      assert.deepEqual((await cancelPreview({})).out, { kind: 'rejected', reason: 'statement_batch_none' }, col);
      await db.query(`UPDATE app_private.hermes_expense_statement_orders SET ${col}=$2 WHERE order_id=$1`, [a.orderId, col === 'user_id' ? USER : ORG]);
    }
    // Kết nối khác của CHÍNH người gửi (bản sao kết nối, khoá token khác).
    const other = uid(9902);
    await db.query(`INSERT INTO app_private.hermes_connections SELECT (jsonb_populate_record(NULL::app_private.hermes_connections,
      to_jsonb(c)||jsonb_build_object('id',$1::uuid,'token_digest',repeat('e',64),'activation_operation_id',gen_random_uuid()))).* FROM app_private.hermes_connections c WHERE c.id=$2`, [other, binding.connectionId]);
    await db.query('UPDATE app_private.hermes_expense_statement_orders SET connection_id=$2 WHERE order_id=$1', [a.orderId, other]);
    assert.deepEqual((await cancelPreview({ batchCode: code })).out, { kind: 'rejected', reason: 'statement_batch_none' }, 'kết nối khác');
    await db.query('UPDATE app_private.hermes_expense_statement_orders SET connection_id=$2 WHERE order_id=$1', [a.orderId, binding.connectionId]);
    assert.equal((await cancelPreview({ batchCode: code })).out.kind, 'preview', 'trả lại đúng người / kết nối ⇒ xem trước được');
    assert.deepEqual(await statuses(a.ids), a.out.result.vouchers.map(v => v.approvalStatus));
    // Lệnh mới đang chờ «ok» (bản xem trước) chưa có đợt ⇒ không huỷ được gì; đợt đã ghi vẫn là đợt duy nhất.
    const files = mediaSet(11);
    const { orderId } = await order('pending-ok', files);
    const base = build(orderId, files, { tag: 'pending', k: 11 });
    const [pending] = await first({ ...base, totals: { ...base.totals, paid: base.totals.paid + 1 } }, files);
    assert.equal(pending.kind, 'preview');
    assert.equal((await row(orderId)).batch_code, null);
    assert.deepEqual((await cancelPreview({})).out.resolved, { orderId: a.orderId, batchCode: code });
    await db.query("UPDATE app_private.hermes_expense_statement_orders SET written_at=now()-interval '25 hours' WHERE order_id=$1", [a.orderId]);
    assert.deepEqual((await cancelPreview({})).out, { kind: 'rejected', reason: 'statement_batch_none' }, 'chỉ còn lệnh chưa «ok» ⇒ không có đợt');
  });

  await task('Một phiếu vướng (đã có người duyệt / chi, người khác đã huỷ, kỳ đã chốt) ⇒ không huỷ phiếu nào, nêu từng phiếu vướng kèm lối ra', async () => {
    for (const [k, label, mutate, why] of [
      [12, 'đã duyệt sau khi lập', id => db.query("UPDATE public.income_expenses SET approval_status='APPROVED',approval_version=approval_version+1 WHERE id=$1", [id]),
        'đã có người duyệt, chi hoặc sửa sau khi lập đợt'],
      [13, 'đã chi (vào sổ)', id => db.query("UPDATE public.income_expenses SET posting_status='POSTED',posting_version=posting_version+1 WHERE id=$1", [id]),
        'đã có người duyệt, chi hoặc sửa sau khi lập đợt'],
      [14, 'người khác đã huỷ', id => db.query("UPDATE public.income_expenses SET approval_status='CANCELLED' WHERE id=$1", [id]), 'đã bị huỷ trước đó'],
      [15, 'kỳ đã chốt', () => db.query("UPDATE public.fixture_writer SET rejected_message='[PROFIT_LOCKED] Tháng đã chốt lợi nhuận',reject_name='cancel'"),
        'kỳ hoặc sổ quỹ đã chốt']]) {
      const a = await written(k, { count: 3 });
      const victim = a.out.result.vouchers[1];
      await mutate(victim.voucherId);
      const before = await statuses(a.ids);
      const { out } = await cancelPreview({ batchCode: a.out.result.batchCode });
      assert.deepEqual([out.kind, out.reason], ['rejected', 'statement_cancel_blocked'], label + ': ' + JSON.stringify(out));
      assert.ok(out.facts.blocked.includes(victim.code + ' (' + why + ')'), label + ': ' + out.facts.blocked);
      assert.ok(actionFacts('statement_cancel_blocked', out.facts), label);
      assert.equal(out.facts.batch, a.out.result.batchCode);
      assert.deepEqual(await statuses(a.ids), before, label + ': không huỷ phiếu nào');
      assert.equal((await row(a.orderId)).cancelled_at, null, label);
      await db.query("UPDATE public.fixture_writer SET rejected_message=NULL,reject_name=NULL");
      await db.query("UPDATE app_private.hermes_expense_statement_orders SET written_at=now()-interval '25 hours' WHERE order_id=$1", [a.orderId]);
    }
  });

  await task('Đổi sau bản xem trước ⇒ state_changed; lỗi ở phiếu thứ hai lúc huỷ thật ⇒ lùi cả phiếu đầu (tất cả hoặc không), biên nhận từ chối nêu phiếu lỗi', async () => {
    const a = await written(1, { count: 3 });
    const code = a.out.result.batchCode;
    const first1 = await cancelPreview({ batchCode: code });
    await db.query('UPDATE public.income_expenses SET approval_version=approval_version+1 WHERE id=$1', [a.ids[2]]);
    assert.deepEqual(await cancel('apply', first1.requestId, { batchCode: code }, { resolved: first1.out.resolved, basis: first1.out.basis }),
      { kind: 'rejected', reason: 'state_changed' });
    await db.query('UPDATE public.income_expenses SET approval_version=approval_version-1 WHERE id=$1', [a.ids[2]]);
    const before = await cancellations();
    const second = await cancelPreview({ batchCode: code });
    assert.equal(second.out.kind, 'preview');
    // Hàm web từ chối đúng phiếu thứ hai lúc huỷ thật (sau bản xem trước): phiếu đầu đã huỷ trong cùng giao dịch phải lùi.
    await db.exec(`CREATE FUNCTION public.fx_fail_second() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN
        IF NEW.id='${a.ids[1]}'::uuid AND NEW.approval_status='CANCELLED' THEN RAISE EXCEPTION '[PROFIT_LOCKED] Tháng đã chốt lợi nhuận'; END IF; RETURN NEW; END $f$;
      CREATE TRIGGER fx_fail_second BEFORE UPDATE ON public.income_expenses FOR EACH ROW EXECUTE FUNCTION public.fx_fail_second();`);
    const failed = await cancel('apply', second.requestId, { batchCode: code }, { resolved: second.out.resolved, basis: second.out.basis });
    assert.deepEqual([failed.kind, failed.reason, failed.facts.batch], ['rejected', 'statement_cancel_blocked', code], JSON.stringify(failed));
    assert.equal(failed.facts.blocked, a.out.result.vouchers[1].code + ' (kỳ hoặc sổ quỹ đã chốt)');
    assert.deepEqual(await statuses(a.ids), a.out.result.vouchers.map(v => v.approvalStatus), 'phiếu đầu đã lùi');
    assert.equal(await cancellations(), before);
    assert.equal((await row(a.orderId)).cancelled_at, null);
    // Gọi lặp cùng requestId ⇒ đúng kết quả từ chối đã chốt.
    assert.deepEqual(await cancel('apply', second.requestId, { batchCode: code }, { resolved: second.out.resolved, basis: second.out.basis }), failed);
    await db.exec('DROP TRIGGER fx_fail_second ON public.income_expenses');
    const status = await call(statusRpc, [binding, second.requestId]);
    assert.deepEqual([status.outcome, status.reason], ['rejected', 'statement_cancel_blocked']);
  });

  await task('Khuôn tham số huỷ đợt: khoá lạ / mã sai / lượt huỷ thiếu resolved ⇒ 22023; mã đợt không có ⇒ statement_batch_none', async () => {
    await written(16);
    for (const [phase, params, extra] of [['preview', { batchCode: 'BK-ABCDE' }], ['preview', { batchCode: 'BK-OOOOOO' }], ['preview', { other: 1 }],
      ['apply', {}, {}], ['apply', {}, { resolved: { orderId: uid(1) }, basis: 'x' }]]) {
      await assert.rejects(cancel(phase, req(), params, extra), error => error.code === '22023', JSON.stringify([phase, params]));
    }
    assert.deepEqual((await cancelPreview({ batchCode: 'BK-ACDEFH' })).out, { kind: 'rejected', reason: 'statement_batch_none' });
  });

  // ===== Review #612 lượt 1.
  await task('[C1] lệnh MỘT ảnh, mô hình điền totals.paid khớp ⇒ KHÔNG tự ghi: bản xem trước + dấu dính; «ok» của worker mới ghi', async () => {
    const files = mediaSet(19, 1);
    const { orderId } = await order('c1-one-' + (++seq), files);
    const p = build(orderId, files, { tag: 'c1', k: 19 });
    assert.equal(p.totals.paid, sum(p.items), 'paid khớp đúng các dòng');
    const [out] = await first(p, files);
    assert.equal(out.kind, 'preview', JSON.stringify(out).slice(0, 300));
    assert.equal((await row(orderId)).review_required, true);
    assert.deepEqual(await counts(), { pc: 0, pt: 0, cancelled: 0 });
    // Máy chủ so số đọc KHÔNG có paid nhưng kế hoạch giữ nguyên tham số ⇒ bản xem trước qua bộ kiểm connector với đúng tham số đã gửi;
    // connector thật bỏ paid trước khi gửi (normalizeExpenseStatementInput) ⇒ tin xem trước nêu «thực trả chưa đọc được» (expense-statement-cancel.test).
    assert.deepEqual(statementPreview(out.preview, p).totals, p.totals);
    assert.equal(Object.hasOwn(normalizeExpenseStatementInput(p).totals, 'paid'), false);
    // Người gửi trả lời «ok» vào tin xem trước (worker ghi nhận) ⇒ mới ghi, mỗi phiếu gắn 1 ảnh.
    await shown(orderId); assert.deepEqual(await consent(orderId), { orderId });
    const done = await applyStored(orderId);
    assert.deepEqual([done.kind, done.result.photoCount], ['applied', 1]);
  });

  await task('[C1] lệnh hai ảnh (bảng kê + chuyển khoản), số khớp ⇒ vẫn tự ghi như Đợt 3a (lớp ≥ 2 ảnh không đổi)', async () => {
    const two = await written(20);
    assert.equal(two.out.result.photoCount, 2);
    assert.equal((await row(two.orderId)).review_required, null);
  });

  // Review #611 lượt 2 (luật tách phiếu lẻ / bảng kê): kênh cấp lệnh cho tin «lập phiếu chi … kèm ảnh hoá đơn» + 1 ảnh; mô hình thấy ảnh
  // là MỘT hoá đơn nên KHÔNG gọi expense.statement_create (lập bằng expense.create kèm photos). Lệnh bỏ đó không để lại gì cho lượt sau.
  await task('[review #611] lệnh bảng kê không dùng (ảnh là MỘT hoá đơn) không để lại dấu dính / kế hoạch; đợt sau vẫn tự ghi; huỷ đợt không thấy nó', async () => {
    const { orderId: unused } = await draft('single-invoice', mediaSet(40, 1));
    const untouched = async () => {
      const r = await row(unused);
      return [r.bound_params, r.grant_key, r.review_required, r.preview_code, r.batch_code, r.written_at];
    };
    assert.deepEqual(await untouched(), [null, null, null, null, null, null]);
    const later = await written(41);
    assert.equal(later.out.result.photoCount, 2);
    assert.equal((await row(later.orderId)).review_required, null, 'đợt sau tự ghi, không dính luật xem trước');
    assert.deepEqual(await untouched(), [null, null, null, null, null, null]);
    assert.deepEqual(await counts(), { pc: 2, pt: 0, cancelled: 0 });
    // Huỷ đợt không Trả lời chỉ thấy đợt đã ghi (lệnh bỏ không có mã đợt) ⇒ không hỏi chọn giữa hai.
    const solo = await cancelPreview({});
    assert.deepEqual(solo.out.resolved, { orderId: later.orderId, batchCode: later.out.result.batchCode });
  });

  await task('[N2] phiếu THU của đợt qua cửa huỷ phiếu thu: STRICT_MODE chỉ chặn phiếu CHI, khoá kỳ của cửa thu chặn phiếu THU; tất cả hoặc không', async () => {
    const a = await written(21, { count: 2, incomes: [{ sourceRow: 3, buildingName: 'toa a', roomName: 'P101', amount: 20000, content: 'thợ mua lại máy giặt hư' }] });
    const income = a.out.result.incomeVouchers[0], expenses = a.out.result.vouchers;
    const before = await statuses(a.ids);
    await db.query("UPDATE public.fixture_writer SET rejected_message='[STRICT_MODE] Công ty đang bật chế độ kế toán chặt',reject_name='cancel'");
    const strict = (await cancelPreview({ batchCode: a.out.result.batchCode })).out;
    assert.deepEqual([strict.kind, strict.reason], ['rejected', 'statement_cancel_blocked'], JSON.stringify(strict));
    for (const v of expenses) assert.ok(strict.facts.blocked.includes(v.code + ' (công ty đang bật chế độ kế toán chặt)'), strict.facts.blocked);
    assert.ok(!strict.facts.blocked.includes(income.code), 'phiếu thu không vướng STRICT_MODE: ' + strict.facts.blocked);
    await db.query("UPDATE public.fixture_writer SET rejected_message='[PROFIT_LOCKED] Tháng đã chốt lợi nhuận',reject_name='cancel-income'");
    const locked = (await cancelPreview({ batchCode: a.out.result.batchCode })).out;
    assert.equal(locked.facts.blocked, income.code + ' (kỳ hoặc sổ quỹ đã chốt)');
    assert.deepEqual(await statuses(a.ids), before, 'không huỷ phiếu nào');
    await db.query("UPDATE public.fixture_writer SET rejected_message=NULL,reject_name=NULL");
    const { done } = await cancelBatch({ batchCode: a.out.result.batchCode });
    assert.equal(done.kind, 'applied', JSON.stringify(done));
    assert.deepEqual(await statuses(a.ids), Array(3).fill('CANCELLED'));
  });

  await task('[N3] Trả lời tin kết quả của đợt A hôm qua khi đợt B ghi hôm nay: có mã ⇒ A quá hạn; không còn mã (staleReply) ⇒ KHÔNG chọn B', async () => {
    const a = await written(22);
    await db.query("UPDATE app_private.hermes_expense_statement_orders SET written_at=now()-interval '25 hours' WHERE order_id=$1", [a.orderId]);
    const b = await written(23);
    assert.deepEqual((await cancelPreview({ batchCode: a.out.result.batchCode })).out,
      { kind: 'rejected', reason: 'statement_batch_expired', facts: { batch: a.out.result.batchCode } });
    assert.deepEqual((await cancelPreview({ staleReply: true })).out, { kind: 'rejected', reason: 'statement_reply_stale' });
    // Không có cờ (người gửi nhắn «huỷ đợt» không Trả lời) ⇒ đường cũ: đợt còn hiệu lực gần nhất là B.
    assert.deepEqual((await cancelPreview({})).out.resolved, { orderId: b.orderId, batchCode: b.out.result.batchCode });
    assert.deepEqual((await cancelPreview({ staleReply: false })).out.resolved, { orderId: b.orderId, batchCode: b.out.result.batchCode });
    for (const params of [{ staleReply: true, batchCode: b.out.result.batchCode }, { staleReply: 'true' }, { staleReply: 1 }])
      await assert.rejects(cancel('preview', req(), params), error => error.code === '22023', JSON.stringify(params));
    assert.deepEqual([await statuses(a.ids), await statuses(b.ids)], [a.out.result.vouchers.map(v => v.approvalStatus), b.out.result.vouchers.map(v => v.approvalStatus)]);
    assert.deepEqual([(await row(a.orderId)).cancelled_at, (await row(b.orderId)).cancelled_at], [null, null]);
  });

  await task('[review #612 lượt 2 Nit 1] Trả lời câu hỏi chọn đợt (tin bot không mã ⇒ cờ tin cũ): mã người gửi tự gõ ⇒ batchCode đúng đợt; không mã ⇒ không chọn', async () => {
    const a = await written(42);
    const b = await written(43);
    const asked = await cancelPreview({});
    assert.deepEqual([asked.out.kind, asked.out.reason], ['rejected', 'statement_batch_ambiguous']);
    // Người gửi Trả lời câu hỏi đó: tin của bot không mang mã đợt ⇒ worker gắn cờ tin cũ. Không gõ mã ⇒ staleReply ⇒ KHÔNG chọn đợt nào.
    assert.deepEqual((await cancelPreview({ staleReply: true })).out, { kind: 'rejected', reason: 'statement_reply_stale' });
    // Gõ mã của đợt A (lời nhắc tin cũ cho gửi batchCode khi CHÍNH người gửi gõ mã BK-) ⇒ xem trước đúng đợt A rồi huỷ đúng đợt A.
    const { preview, done } = await cancelBatch({ batchCode: a.out.result.batchCode });
    assert.deepEqual(preview.resolved, { orderId: a.orderId, batchCode: a.out.result.batchCode });
    assert.equal(done.kind, 'applied', JSON.stringify(done));
    assert.deepEqual([await statuses(a.ids), await statuses(b.ids)], [['CANCELLED', 'CANCELLED'], b.out.result.vouchers.map(v => v.approvalStatus)]);
  });

  await task('[N4 S12] phiếu của đợt ở toà đã ra khỏi phạm vi kết nối ⇒ vướng (không có quyền huỷ), không huỷ gì', async () => {
    await openOtherBuilding();
    const a = await written(24, { incomes: [{ sourceRow: 3, buildingName: 'toa b', roomName: 'P201', amount: 20000, content: 'thợ mua lại máy giặt hư' }] });
    const income = a.out.result.incomeVouchers[0];
    // Chủ thu hẹp phạm vi của kết nối về lại toà A sau khi đợt đã ghi.
    await db.query("UPDATE public.authorization_scopes SET scope_type='BUILDING',building_id=$2 WHERE organization_id=$1 AND scope_type='ORGANIZATION'", [ORG, BUILDING]);
    const { out } = await cancelPreview({ batchCode: a.out.result.batchCode });
    assert.deepEqual([out.kind, out.reason, out.facts?.blocked], ['rejected', 'statement_cancel_blocked', income.code + ' (không có quyền huỷ phiếu này)'], JSON.stringify(out));
    assert.equal((await row(a.orderId)).cancelled_at, null);
  });

  await task('[N4 S17] hai ảnh trùng sha256 (mã ảnh khác nhau) ⇒ hàm gắn từ chối, không phiếu nào', async () => {
    const files = mediaSet(25, 3);
    const { orderId } = await order('s17-' + (++seq), files);
    const p = build(orderId, files, { tag: 's17', k: 25 });
    const twin = { ...p, photos: [p.photos[0], p.photos[1], { ...p.photos[2], sha256: p.photos[0].sha256, mime: p.photos[0].mime, bytes: p.photos[0].bytes }] };
    assert.notEqual(twin.photos[2].photoRef, twin.photos[0].photoRef);
    assert.deepEqual(await bind(twin), { outcome: 'rejected', reason: 'invalid_params' });
    assert.deepEqual(await counts(), { pc: 0, pt: 0, cancelled: 0 });
  });

  await task('[N4 S20] dòng thu hồi chia A + B, người gửi không lập được phiếu thu ở toà B ⇒ bỏ phiếu thu + bản xem trước + dấu dính', async () => {
    await openOtherBuilding();
    await db.query('INSERT INTO public.fixture_income_deny VALUES($1)', [OTHER_BUILDING]);
    const files = mediaSet(26);
    const { orderId } = await order('s20-' + (++seq), files);
    const p = withIncomes(build(orderId, files, { tag: 's20', k: 26 }), [part(1, 'toa a', 12000), part(2, 'toa b', 8000)]);
    const [out] = await first(p, files);
    assert.deepEqual([out.kind, out.preview?.incomeMode], ['preview', 'skipped'], JSON.stringify(out).slice(0, 300));
    assert.equal((await row(orderId)).review_required, true);
    assert.deepEqual(await counts(), { pc: 0, pt: 0, cancelled: 0 });
  });

  await task('[Q1] kết nối không có khoá huỷ phiếu (income_expenses.cancel) ⇒ không huỷ được đợt', async () => {
    const a = await written(27);
    await db.query("UPDATE app_private.hermes_connections SET action_capabilities=array_remove(action_capabilities,'income_expenses.cancel')");
    const denied = await cancelPreview({ batchCode: a.out.result.batchCode }).then(r => r.out, error => ({ code: error.code }));
    assert.ok(denied.code === '42501' || denied.kind === 'rejected' && ['action_disabled', 'forbidden'].includes(denied.reason), JSON.stringify(denied));
    assert.equal((await row(a.orderId)).cancelled_at, null);
  });

  // ===== Review #609 L2-4 (gộp vào Đợt 3b): dấu dính bật NGAY khi gặp nghi trùng. Nhánh trả sớm sau đó (phòng thủ not_allowed /
  // cashbook_not_held của từng dòng) không tới được bằng dữ liệu (bản giải dùng cùng hàm kiểm) ⇒ dựng bản giải lệch hàm kiểm sổ: hàm kiểm sổ trả
  // false ở lần gọi thứ hai TỪ bước ghi (dòng 2), mọi lần gọi khác giữ thân thật. Huỷ cùng ca (rollback).
  await task('[L2-4] nghi trùng ở dòng 1 rồi nhánh phòng thủ trả sớm ở dòng 2 ⇒ dấu dính đã bật; hết trùng, số khớp ⇒ vẫn bản xem trước, không ghi', async () => {
    const a = await written(17);
    const files = mediaSet(18);
    const { orderId } = await order('l24-' + (++seq), files);
    const p = build(orderId, files, { tag: '17', k: 18 });
    await db.exec(`DO $d$ DECLARE fn regprocedure:='app_private.hermes_expense_cashbook_ok_v1(uuid,uuid,uuid)'::regprocedure;
      BEGIN
        EXECUTE replace(pg_get_functiondef(fn),'FUNCTION app_private.hermes_expense_cashbook_ok_v1(','FUNCTION app_private.fx_cashbook_ok_orig(');
        EXECUTE format($s$CREATE OR REPLACE FUNCTION app_private.hermes_expense_cashbook_ok_v1(%s) RETURNS boolean LANGUAGE plpgsql AS $f$
          DECLARE stack text; n int;
          BEGIN
            GET DIAGNOSTICS stack=PG_CONTEXT;
            IF split_part(stack,chr(10),2) LIKE '%%hermes_statement_write_v1%%' THEN
              n:=COALESCE(NULLIF(current_setting('fx.write_calls',true),''),'0')::int+1; PERFORM set_config('fx.write_calls',n::text,false);
              IF n::text=current_setting('fx.deny_at',true) THEN RETURN false; END IF;
            END IF;
            RETURN app_private.fx_cashbook_ok_orig($1,$2,$3);
          END $f$$s$,pg_get_function_arguments(fn));
      END $d$;`);
    await db.query("SELECT set_config('fx.write_calls','0',false),set_config('fx.deny_at','2',false)");
    const [out] = await first(p, files);
    assert.deepEqual(out, { kind: 'rejected', reason: 'cashbook_not_held' });
    assert.equal((await row(orderId)).review_required, true, 'dòng 1 nghi trùng ⇒ dấu dính bật trước nhánh trả sớm của dòng 2');
    await db.query("SELECT set_config('fx.deny_at','',false)");
    await db.query("UPDATE public.income_expenses SET approval_status='CANCELLED' WHERE id=ANY($1::uuid[])", [a.ids]);
    const b = await bind(p);
    const again = await apply(p, b.grant);
    assert.equal(again.kind, 'preview', JSON.stringify(again).slice(0, 300));
    assert.deepEqual(again.preview.duplicates, []);
    assert.deepEqual(await counts(), { pc: 2, pt: 0, cancelled: 2 }, 'chỉ có phiếu của đợt trước (đã huỷ)');
  });

  // ===== Cửa sổ phát hành: SQL mới + connector 487032dcb + worker ba86cb644 (khuôn 2 ảnh, không part, không huỷ đợt).
  await task('[cửa sổ phát hành] SQL mới + connector / worker bản trước: 2 ảnh, không part ⇒ hàm gắn đúng khuôn {grant, replay}, biên nhận chỉ thêm batchCode', async () => {
    const files = mediaSet(13);
    const { orderId } = await order('old-window', files);
    const p = withIncomes(build(orderId, files, { tag: 'old', k: 13 }), [{ sourceRow: 3, buildingName: 'toa a', roomName: 'P101', amount: 20000, content: 'thợ mua lại máy giặt hư' }]);
    const grant = oldBind(await bind(p), false);
    await install(orderId, files);
    const out = await apply(p, grant);
    oldReceipt(out, p);
    assert.deepEqual(Object.keys(out.result).filter(k => !['incomeMode', 'incomeVouchers'].includes(k)).sort(), [...RESULT_KEYS_3A, 'batchCode'].sort());
    assert.ok(out.result.incomeVouchers.every(v => !Object.hasOwn(v, 'part') && v.photoCount === 2));
    const key = (await db.query("SELECT o.idempotency_key k FROM public.fixture_canonical_ops o JOIN public.income_expenses v ON v.id=o.voucher_id WHERE v.type='INCOME' AND o.idempotency_key LIKE $1", ['hermes-statement:' + orderId + '%'])).rows.map(r => r.k);
    assert.deepEqual(key, ['hermes-statement:' + orderId + ':3'], 'dòng không chia giữ khoá idempotency cũ');
    oldBind(await bind(p), true);
  });

  await task('Catalog: thân ghim, quyền chạy hàm, cột / chỉ mục / chính sách mới; áp lại migration được', async () => {
    const acl = (await db.query(`SELECT p.proname,has_function_privilege('authenticated',p.oid,'EXECUTE') a,has_function_privilege('hermes_store_executor',p.oid,'EXECUTE') s,
      has_function_privilege('anon',p.oid,'EXECUTE') n,has_function_privilege('service_role',p.oid,'EXECUTE') r,p.prosecdef d FROM pg_proc p
      WHERE p.proname IN ('hermes_statement_cancel_v1','hermes_expense_statement_cancel_v1','hermes_statement_cancel_why_v1','hermes_statement_photos_ok_v1') ORDER BY 1`)).rows;
    assert.deepEqual(acl.map(r => [r.proname, r.a, r.s, r.n, r.r, r.d]), [['hermes_expense_statement_cancel_v1', true, false, false, false, false],
      ['hermes_statement_cancel_v1', true, false, false, false, true], ['hermes_statement_cancel_why_v1', false, false, false, false, false],
      ['hermes_statement_photos_ok_v1', false, false, false, false, false]]);
    const policy = (await db.query("SELECT capability,crm_permission,action_class,confirm,private_only FROM app_private.hermes_action_policies WHERE action=$1", [cancelAction])).rows;
    // Review #612 Q1: khoá Hermes của huỷ phiếu (như expense.cancel).
    assert.deepEqual(policy, [{ capability: 'income_expenses.cancel', crm_permission: 'income_expenses.create', action_class: 'irreversible', confirm: 'always', private_only: true }]);
    // Review #612 Nit A: thân bước ghi đang chạy là thân của 20261210012808 (cổng một dòng chi) ⇒ tệp đó áp lại được; tệp Đợt 3b ghim thân
    // CŨ của bước ghi nên không áp lại được nữa (body_drift — đúng cơ chế «supersededBy» của sổ chạy lại migration).
    const gate = (await db.query(`SELECT position('(n_items=1 AND NOT has_incomes)' IN p.prosrc)>0 single_row FROM pg_proc p
      WHERE p.oid='app_private.hermes_statement_write_v1(jsonb,uuid,jsonb,uuid,jsonb,jsonb)'::regprocedure`)).rows;
    assert.deepEqual(gate, [{ single_row: true }]);
    await db.exec(singleRow);
    await assert.rejects(db.exec(batchCancel), /hermes_statement_batch_cancel_body_drift/);
  });
});
