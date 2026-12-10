// Bảng kê phiếu chi Zalo, Đợt 3a (09/12/2026, plan «một tin là xong», phương án A chủ chốt): bot TỰ GHI ngay khi đủ bốn điều kiện (lệnh
// worker cấp; số đọc trên ảnh khớp các dòng; mọi dòng tự giải được; không nghi trùng phiếu đã có), thiếu điều nào thì hỏi ĐÚNG MỘT lần (một
// needs_input gom mọi chỗ vướng tên / hạng mục / sổ, hoặc một bản xem trước + «ok»); sau «ok» lượt ghi chỉ mang {orderId} ⇒ SQL áp kế hoạch
// đã gắn (20261209083407_hermes_statement_auto_write_v1). Chạy trên SQL thật của các migration bảng kê (PostgreSQL tạm), cùng khuôn với
// expense-statement-confirm-sql.test.mjs (file đó giữ kỳ vọng của thân Đợt 3 / Đợt 4).
import test from 'node:test';
import assert from 'node:assert/strict';
import { expenseSetup, file, binding, ORG, USER, BUILDING, OTHER_BUILDING, uid, WEB } from './expense-write-fixture.mjs';
import { ACCOUNT, INSTANCE, GENERATION, FOREIGN } from '../hermes-zalo-router/private-command-fixture.mjs';
import { statementPreview, statementPreviewText, statementReceipt } from './expense-statement-receipt.mjs';
import { expenseStatementTotalsGaps } from './expense-statement-input.mjs';
import { statementPreviewLine } from '../../worker/lib/hermes-native-statement.js';

const action = 'expense.statement_create';
const grants = ['income_expenses.add_photo', 'income_expenses.statement_create'];
const media = ['a', 'b'].map((c, i) => ({ sha256: c.repeat(64), mime: i ? 'image/png' : 'image/jpeg', bytes: 1500 + i }));
const photos = media.map((p, i) => ({ ...p, photoRef: 'zimg_' + ['c', 'd'][i].repeat(32) }));
const stage = uid(690);
const directText = 'Tạo tất cả phiếu chi theo bảng kê, gắn cả hai ảnh';
const looseText = 'tạo phiếu chi theo ảnh nha';
const sourceRpc = 'SELECT public.hermes_zalo_expense_statement_order_v1($1,$2,$3,$4,$5,$6,$7,$8::jsonb) result';
const draftRpc = 'SELECT public.hermes_zalo_expense_statement_draft_v1($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb) result';
const shownRpc = 'SELECT public.hermes_zalo_expense_statement_preview_sent_v1($1,$2,$3,$4,$5,$6,$7) result';
const consentRpc = 'SELECT public.hermes_zalo_expense_statement_consent_v1($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) result';
const storeRpc = 'SELECT app_private.hermes_store_bind_expense_statement_v1($1) result';
const writeRpc = 'SELECT public.hermes_expense_statement_v1($1,$2,$3,$4,$5,$6,$7,$8,$9) result';
const statusRpc = 'SELECT public.hermes_action_status_v1($1,$2) result';
const CODE = /· mã (XT-[ACDEFHJKMNPQRTUVWXY34679]{6})$/;
const codeOf = line => CODE.exec(line)?.[1];
const path = (orderId, f) => USER + '/hermes-' + orderId + '-' + stage + '-' + f.sha256 + (f.mime === 'image/png' ? '.png' : '.jpg');
const sum = rows => rows.reduce((s, r) => s + r.amount, 0);
// Kế hoạch KHỚP mặc định: số đọc trên ảnh = tổng của các dòng (không có dòng thu hồi ⇒ offset 0, paid = tổng chi).
const build = (orderId, count = 3, override = {}) => {
  const items = Array.from({length: count}, (_, i) => ({ sourceRow: i + 1, buildingName: 'toa a', roomName: 'P101',
    amount: 30000 + i, content: 'dịch vụ tự ghi ' + i, category: 'Sửa chữa', ...override }));
  return { orderId, items, photos, totals: { count, expense: sum(items), offset: 0, paid: sum(items) } };
};
const recovered = (sourceRow, extra = {}) => ({ sourceRow, buildingName: 'toa a', roomName: 'P101', amount: 20000, content: 'thợ mua lại máy giặt hư', ...extra });
const withIncomes = (p, rows) => ({ ...p, incomes: rows, totals: { ...p.totals, offset: -sum(rows), paid: sum(p.items) - sum(rows) } });
// Hạng mục THU của fixture (như expense-statement-confirm-sql.test.mjs): "Bán đồ cũ" có cụm "máy giặt hư" ⇒ dòng thu hồi tự giải hạng mục.
const [SCRAP, OTHER_INCOME, SCRAP2] = Array.from({length: 3}, (_, i) => uid(741 + i));
const seedIncomeSql = [[SCRAP, 'Bán đồ cũ', ['máy lạnh cũ', 'máy giặt hư']], [OTHER_INCOME, 'Thu khác', []], [SCRAP2, 'Bán phế liệu', ['máy lạnh cũ']]]
  .map(([id, name, keywords], i) => `INSERT INTO public.income_expense_types(id,organization_id,type,name,keywords,sort_order) VALUES('${id}','${ORG}',`
    + `'income','${name}',ARRAY[${keywords.map(k => `'${k}'`).join(',')}]::text[],${(i + 1) * 10});`).join('\n');
const USABLE_INCOME = ['Bán đồ cũ', 'Thu khác', 'Bán phế liệu'];
// Cửa sổ phát hành (migration áp TRƯỚC connector, phiên bot cũ còn câu nhắc cũ): connector bản ba86cb644 luôn gửi ĐỦ kế hoạch (sau «ok» thay
// {orderId} bằng bản giữ trong RAM), chặn số lệch trước SQL (luôn gửi đủ bốn số khớp các dòng) và chỉ nhận các khuôn dưới đây — CHÉP từ
// ba86cb644 (action-adapter / action-runtime / expense-statement-receipt), không dựng lại từ mô-đun đang kiểm.
const thousands = value => String(value).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const OLD_CONNECTOR = Object.freeze({
  needsKeys: ['kind', 'reason', 'field', 'wanted', 'why', 'candidates', 'more', 'item', 'rooms'],
  previewKeys: p => ['voucherCount', 'totals', 'voucherDate', 'rows', 'duplicates', 'line', ...(p.incomes ? ['incomes', 'incomeTotal', 'incomeMode'] : [])],
  line: ({ voucherCount, totals, voucherDate, duplicates, incomes, incomeTotal, incomeMode }, code) => {
    const [y, m, d] = voucherDate.split('-');
    const income = Array.isArray(incomes) && incomeMode === 'create'
      ? ` và ${incomes.length} phiếu thu, tổng ${thousands(incomeTotal)} đ, thực trả ${thousands(totals.paid)} đ` : '';
    return `Trả lời "ok" vào tin này để lập ${voucherCount} phiếu chi, tổng ${thousands(totals.expense)} đ${income}, ngày lập ${d}/${m}/${y}` +
      (duplicates.length ? `, kể cả ${duplicates.length} dòng nghi trùng` : '') +
      (Array.isArray(incomes) && incomeMode === 'skipped' ? `, ${incomes.length} khoản thu hồi lập trên web` : '') + ` · mã ${code}`;
  },
});
const oldBind = (b, replay) => { assert.deepEqual([Object.keys(b).sort(), b.replay], [['grant', 'replay'], replay], JSON.stringify(b)); return b.grant; };
const oldPreview = (out, p) => {
  assert.deepEqual([out.kind, Object.keys(out).sort()], ['preview', ['kind', 'preview']], JSON.stringify(out));
  assert.deepEqual(Object.keys(out.preview).sort(), OLD_CONNECTOR.previewKeys(p).sort());
  assert.deepEqual(out.preview.totals, p.totals, 'đủ bốn số, bằng kế hoạch');
  if (p.incomes) assert.equal(out.preview.incomeTotal, -p.totals.offset);
  assert.equal(out.preview.line, OLD_CONNECTOR.line(out.preview, codeOf(out.preview.line)), 'dòng xác nhận đúng như connector cũ dựng lại');
};
const oldReceipt = (out, p) => {
  assert.equal(out.kind, 'applied', JSON.stringify(out).slice(0, 600));
  const { totals, vouchers, voucherCount, photoCount } = out.result;
  assert.deepEqual(totals, p.totals); assert.deepEqual([photoCount, voucherCount, vouchers.length], [2, vouchers.length, p.totals.count]);
  assert.deepEqual([sum(vouchers), sum(vouchers) + totals.offset], [totals.expense, totals.paid]);
  if (p.incomes) assert.equal(sum(out.result.incomeVouchers), -totals.offset);
};

test('Đợt 3a: tự ghi khi đủ bốn điều kiện; thiếu ⇒ hỏi đúng một lần; sau «ok» chỉ {orderId} áp kế hoạch đã gắn', { timeout: 600000 }, async t => {
  const { db, call, run, rollbackCase } = await expenseSetup(t);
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
  // Đợt 3a: áp hai lần (md5 ghim nhận thân của chính file).
  const auto = file('hermes_statement_auto_write_v1'); await db.exec(auto); await db.exec(auto);
  // Đợt 3b (20261209144613): mọi ca của Đợt 3a chạy trên thân MỚI NHẤT (1–6 ảnh, tách dòng thu hồi, mã đợt / huỷ đợt), áp hai lần.
  const cancel = file('hermes_statement_batch_cancel_v1'); await db.exec(cancel); await db.exec(cancel);
  // Review #612 Nit A (20261210012808): bảng một dòng chi, không dòng thu hồi, luôn xem trước — cũng là thân MỚI NHẤT của bước ghi, áp hai lần.
  const singleRow = file('hermes_statement_single_row_preview_v1'); await db.exec(singleRow); await db.exec(singleRow);
  // Hàm ghi port nhận phiếu THU như production (phiếu THU sinh đã duyệt, mã PT; quyền toà qua hàm cộng tác) — như expense-statement-confirm-sql.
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
  // RLS như production trên hai bảng phiếu (như expense-statement-confirm-sql.test.mjs): người gửi chỉ thấy phiếu ở toà được phân công.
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
  const order = async (message = 'event1', custom = {}) => {
    await heartbeat();
    const a = { sender: '456', sent: await nowMs(), command: directText, images: media, ...custom };
    return call(sourceRpc, [ACCOUNT,INSTANCE,GENERATION,a.sender,message,a.sent,a.command,JSON.stringify(a.images)], { role: 'service_role' });
  };
  const draft = async (message = 'album1', custom = {}) => {
    await heartbeat();
    const sent = custom.sent ?? await nowMs();
    const a = { sender: '456', text: looseText, images: media, messages: [{ messageId: message + '-text', sentAt: sent - 2000 }], ...custom, sent };
    return call(draftRpc, [ACCOUNT,INSTANCE,GENERATION,a.sender,message,a.sent,a.text,JSON.stringify(a.images),JSON.stringify(a.messages)], { role: 'service_role' });
  };
  const row = id => db.query('SELECT * FROM app_private.hermes_expense_statement_orders WHERE order_id=$1', [id]).then(r => r.rows[0]);
  let workerAt = 1_900_000_000_000, seq = 0;
  const shown = async orderId => {
    await heartbeat();
    const r = await row(orderId); const message = String(900000 + (++seq)), sent = (workerAt += 1000);
    const out = await call(shownRpc, [ACCOUNT,INSTANCE,GENERATION,'456',r.preview_line,message,sent], { role: 'service_role' });
    return { out, message, sent };
  };
  // «ok» thật do worker ghi nhận: tin kế tiếp sau đúng tin xem trước đang ghi nhận, worker thấy 1 giây sau lúc gửi tin đó.
  const consent = async orderId => {
    await heartbeat();
    const r = await row(orderId);
    return call(consentRpc, [ACCOUNT,INSTANCE,GENERATION,'456','ok-' + (++seq),1_700_000_000_000 + seq,'ok',Number(r.preview_sent_ms ?? workerAt) + 1000,
      r.preview_message ?? '999999','next'], { role: 'service_role' });
  };
  const bind = (p, requestId = p.orderId) => call(storeRpc, [JSON.stringify({binding, requestId, params:p})], {role:'hermes_store_executor'});
  // Lượt sau «ok» của connector: params CHỈ {orderId} ⇒ hàm gắn trả grant + kế hoạch đầy đủ đã gắn; connector gửi đúng kế hoạch đó xuống bước ghi.
  const bindStored = orderId => call(storeRpc, [JSON.stringify({binding, requestId: orderId, params:{orderId}})], {role:'hermes_store_executor'});
  const apply = (p, grant) => call(writeRpc, [binding,action,'auto',p.orderId,p,null,null,stage,grant]);
  const applyStored = async orderId => { const b = await bindStored(orderId); assert.match(b.grant ?? '', /^[0-9a-f]{64}$/, JSON.stringify(b)); return [await apply(b.params, b.grant), b]; };
  const install = async orderId => {
    for (const f of media) {
      const name = path(orderId, f);
      await db.query("INSERT INTO storage.objects(bucket_id,name,owner_id,metadata,user_metadata) VALUES('income-expense-attachments',$1,$2,$3,$4)", [name,USER,{size:f.bytes,mimetype:f.mime},{sha256:f.sha256}]);
      await db.query("INSERT INTO app_private.storage_object_links(bucket_id,object_name,owner_user_id,derivation) VALUES('income-expense-attachments',$1,$2,'QUARANTINE')", [name,USER]);
    }
  };
  const counts = async () => [
    (await db.query("SELECT count(*)::int n FROM public.income_expenses WHERE code LIKE 'PC2610%'")).rows[0].n,
    (await db.query("SELECT count(*)::int n FROM public.income_expenses WHERE code LIKE 'PT2610%'")).rows[0].n];
  const attachments = ids => db.query('SELECT jsonb_array_length(attachments) n FROM public.income_expenses WHERE id=ANY($1::uuid[])', [ids]).then(r => r.rows.map(x => x.n));
  const day = (await db.query("SELECT to_char(date_trunc('month',(now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date),'YYYY-MM') m0")).rows[0];
  const task = (title, fn) => t.test(title, () => rollbackCase(fn));
  // Lượt ghi đầu (kế hoạch đầy đủ) ⇒ kết quả; kèm grant để gọi lại.
  const first = async (p, { installed = true } = {}) => { const b = await bind(p); assert.match(b.grant ?? '', /^[0-9a-f]{64}$/, JSON.stringify(b));
    assert.deepEqual(Object.keys(b).sort(), ['grant', 'replay'], 'lượt đầy đủ trả đúng khuôn cũ (connector bản trước Đợt 3a vẫn nhận)');
    if (installed) await install(p.orderId); return [await apply(p, b.grant), b.grant]; };

  // Dáng của ca thật 08/12 (lệnh lỏng kèm album, 23 dòng chi + 1 dòng thu hồi, 2 ảnh); số tiền là số giả — repo public, không chép số production.
  await task('Dáng ca thật 08/12 (số giả): 23 dòng chi + 1 dòng thu hồi, 2 ảnh ⇒ MỘT lần gọi ghi 23 phiếu chi + 1 phiếu thu, mỗi phiếu 2 ảnh, không xem trước', async () => {
    const {orderId}=await draft('shape-0812');
    assert.equal((await row(orderId)).confirm_required,true,'lệnh lỏng (album) — luật cũ bắt xác nhận');
    const items=Array.from({length:23},(_,i)=>({sourceRow:i+1,buildingName:'toa a',roomName:'P101',amount:i===22?610000:350000,
      content:'vật tư sửa chữa dòng '+(i+1),category:'Sửa chữa'}));
    const p={orderId,items,photos,incomes:[recovered(24,{amount:1500000})],totals:{count:23,expense:8310000,offset:-1500000,paid:6810000}};
    assert.equal(sum(items),8310000);
    const [out]=await first(p);
    assert.equal(out.kind,'applied',JSON.stringify(out).slice(0,600));
    assert.deepEqual([out.result.voucherCount,out.result.vouchers.length,out.result.incomeMode,out.result.incomeVouchers.length],[23,23,'create',1]);
    assert.deepEqual(await counts(),[23,1]);
    const ids=[...out.result.vouchers,...out.result.incomeVouchers].map(v=>v.voucherId);
    assert.deepEqual(await attachments(ids),Array(24).fill(2),'mỗi phiếu gắn đủ 2 ảnh');
    const state=await row(orderId);
    assert.deepEqual([state.preview_code,state.preview_line,state.asked_rows],[null,null,null],'không có bản xem trước nào');
    // Biên nhận đủ khuôn của connector + tin kết quả do máy chủ dựng.
    const receipt=statementReceipt(out.result,p);
    assert.deepEqual(receipt.cashbooks,out.result.cashbooks); assert.equal(receipt.cashbooks.length,1);
    assert.match(receipt.tinKetQua,/^Đã lập 23 phiếu chi, tổng 8\.310\.000 đ; 1 phiếu thu cho khoản thu hồi, tổng 1\.500\.000 đ; thực trả 6\.810\.000 đ\.\n/);
    // Đợt 3b (buộc đổi): dòng cuối tin kết quả giờ chỉ cách huỷ cả đợt kèm mã đợt của chính biên nhận; dòng số ảnh đứng ngay trước nó.
    assert.match(receipt.tinKetQua,/\nMỗi phiếu gắn 2 ảnh bảng kê\.\nMuốn huỷ cả đợt này thì trả lời "huỷ đợt" vào tin này · mã BK-[ACDEFHJKMNPQRTUVWXY34679]{6}$/);
    assert.ok(receipt.tinKetQua.endsWith(' · mã '+out.result.batchCode),'mã đợt của chính biên nhận');
    const posted=[...out.result.vouchers,...out.result.incomeVouchers].filter(v=>v.postingStatus==='POSTED').length;
    assert.ok(receipt.tinKetQua.includes(`Vào sổ ngay: ${posted} phiếu`),receipt.tinKetQua);
    // Gọi lại / mất phản hồi: phát lại đúng biên nhận, không phiếu nào thêm; lượt {orderId} báo đã ghi (replay), tra crm_action_status thấy applied.
    const again=await bind(p); assert.equal(again.replay,true);
    assert.deepEqual(await apply(p,again.grant),out);
    const stored=await bindStored(orderId); assert.deepEqual([stored.replay,stored.params],[true,p]);
    assert.deepEqual(await apply(stored.params,stored.grant),out);
    const status=await call(statusRpc,[binding,orderId]);
    assert.deepEqual([status.kind,status.outcome,status.action],['status','applied',action]); assert.deepEqual(status.result,out.result);
    assert.deepEqual(await counts(),[23,1]);
  });

  await task('Bỏ luật cũ: lệnh đúng mẫu không dòng thu hồi tự ghi khi khớp', async () => {
    const {orderId}=await order('direct-ok'); const [out]=await first(build(orderId,2));
    assert.equal(out.kind,'applied',JSON.stringify(out)); assert.deepEqual(await counts(),[2,0]);
  });

  await task('Hai dòng giống hệt nhau trong cùng bảng KHÔNG là nghi trùng của nhau ⇒ vẫn tự ghi cả hai', async () => {
    const {orderId}=await draft('twins');
    const twin={sourceRow:1,buildingName:'toa a',roomName:'P101',amount:45000,content:'thay bóng đèn',category:'Sửa chữa'};
    const [out]=await first({orderId,items:[twin,{...twin,sourceRow:2}],photos,totals:{count:2,expense:90000,offset:0,paid:90000}});
    assert.equal(out.kind,'applied',JSON.stringify(out)); assert.deepEqual(await counts(),[2,0]);
  });

  // ===== Review #612 Nit A (20261210012808): bảng kê chỉ có MỘT dòng chi và không có dòng thu hồi (một hoá đơn lẻ 2–6 ảnh mà mô hình đi nhầm
  // sang bảng kê rồi tự điền totals) ⇒ KHÔNG tự ghi: luôn bản xem trước + «ok» thật, bất kể số ảnh (3 / 6 ảnh: expense-statement-cancel-sql)
  // và totals. Từ hai dòng chi khớp số vẫn tự ghi (hai ca ngay trên); một dòng chi KÈM dòng thu hồi khớp số vẫn tự ghi (ca cuối khối này).
  for (const [label, issue] of [['lệnh đúng mẫu', order], ['lệnh lỏng kèm album', draft]]) {
    await task(`[#612 Nit A] một dòng chi, 2 ảnh, đủ bốn số khớp (${label}) ⇒ bản xem trước không nêu chỗ lệch, 0 phiếu; «ok» thật ⇒ lượt {orderId} ghi đúng kế hoạch đã gắn`, async () => {
      const {orderId}=await issue('single-'+(issue===order?'direct':'loose')); const p=build(orderId,1);
      const [out,grant]=await first(p);
      assert.equal(out.kind,'preview','một dòng chi khớp số KHÔNG được tự ghi: '+JSON.stringify(out).slice(0,300)); assert.deepEqual(await counts(),[0,0]);
      // Khuôn bản xem trước: bộ kiểm của connector đang chạy (2c1e732e8 — thay đổi này không sửa connector) và khuôn của connector trước Đợt 3a.
      const preview=statementPreview(out.preview,p); assert.deepEqual(preview,out.preview); oldPreview(out,p);
      assert.deepEqual([out.preview.duplicates,expenseStatementTotalsGaps({items:out.preview.rows,totals:out.preview.totals})],[[],[]],'không nghi trùng, không chỗ lệch');
      const text=statementPreviewText(preview);
      assert.match(text,/^Xem trước bảng kê — CHƯA lập phiếu nào\.\nPhiếu chi: 1 phiếu, tổng 30\.000 đ\.\n- Dòng 1: /); assert.doesNotMatch(text,/chưa khớp|Nghi trùng/);
      assert.match(out.preview.line,/^Trả lời "ok" vào tin này để lập 1 phiếu chi, tổng 30\.000 đ, ngày lập \d{2}\/\d{2}\/\d{4} · mã XT-/);
      assert.equal(statementPreviewLine(text),out.preview.line,'worker nhận đúng dòng xác nhận ở cuối tin');
      const before=await row(orderId);
      assert.deepEqual([before.preview_code,before.confirm_required,before.review_required],[codeOf(out.preview.line),true,null],
        'dấu dính là chính bản xem trước (preview_code); không bật review_required');
      // Chưa «ok»: lượt {orderId} và lượt gửi lại ĐỦ kế hoạch đều trả lại đúng bản xem trước (cùng mã), 0 phiếu.
      const [early,stored0]=await applyStored(orderId); assert.deepEqual([early,stored0.params],[out,p]);
      assert.deepEqual(await apply(p,oldBind(await bind(p),false)),out); assert.deepEqual(await counts(),[0,0]);
      assert.deepEqual((await shown(orderId)).out,{orderId}); assert.deepEqual(await consent(orderId),{orderId});
      const [written,stored]=await applyStored(orderId);
      const after=await row(orderId);
      assert.deepEqual([stored.params,after.bound_params,after.bound_input],[p,before.bound_params,before.bound_input],
        'kế hoạch đã gắn không lệch qua bản xem trước + «ok»');
      assert.equal(written.kind,'applied',JSON.stringify(written).slice(0,300)); assert.deepEqual(await counts(),[1,0]);
      assert.deepEqual([written.result.voucherCount,written.result.totals],[1,p.totals]);
      assert.deepEqual(await attachments(written.result.vouchers.map(v=>v.voucherId)),[2]);
      assert.equal(statementReceipt(written.result,p).vouchers.length,1);
      assert.deepEqual(await apply(p,grant),written,'gọi lại bằng kế hoạch đầy đủ chỉ phát lại biên nhận'); assert.deepEqual(await counts(),[1,0]);
    });
  }

  await task('[#612 Nit A] cửa sổ phát hành: connector trước Đợt 3a gửi lại ĐỦ kế hoạch sau «ok» của bảng một dòng ⇒ ghi đúng một lần, biên nhận khuôn cũ', async () => {
    const {orderId}=await order('single-old-connector'); const p=build(orderId,1);
    const [out]=await first(p); oldPreview(out,p); assert.deepEqual(await counts(),[0,0]);
    await shown(orderId); assert.deepEqual(await consent(orderId),{orderId});
    const written=await apply(p,oldBind(await bind(p),false)); oldReceipt(written,p); assert.deepEqual(await counts(),[1,0]);
    assert.deepEqual(await apply(p,oldBind(await bind(p),true)),written); assert.deepEqual(await counts(),[1,0]);
  });

  await task('[#612 Nit A] một dòng chi vướng tên toà ⇒ một câu hỏi; sửa xong (số khớp) ⇒ vẫn bản xem trước, không tự ghi; gửi lại HAI dòng khớp ⇒ bản xem trước mã mới (luật dính), «ok» ⇒ ghi hai phiếu', async () => {
    const {orderId}=await order('single-asked'); const p=build(orderId,1);
    const [asked]=await first({...p,items:[{...p.items[0],buildingName:'toà không có'}]});
    assert.deepEqual([asked.kind,asked.reason,asked.field,asked.item],['needs_input','name_unresolved','building',1],JSON.stringify(asked));
    assert.deepEqual([(await row(orderId)).preview_code,await counts()],[null,[0,0]]);
    const b=await bind(p); const out=await apply(p,b.grant);
    assert.equal(out.kind,'preview','trả lời xong câu hỏi tên, bảng một dòng vẫn phải chờ «ok»: '+JSON.stringify(out).slice(0,300));
    assert.deepEqual(statementPreview(out.preview,p),out.preview); assert.deepEqual(await counts(),[0,0]);
    const two=build(orderId,2); const b2=await bind(two); const again=await apply(two,b2.grant);
    assert.equal(again.kind,'preview',JSON.stringify(again).slice(0,300)); assert.notEqual(codeOf(again.preview.line),codeOf(out.preview.line),'ảnh chụp đổi ⇒ mã mới');
    assert.deepEqual(await counts(),[0,0]);
    await shown(orderId); assert.deepEqual(await consent(orderId),{orderId});
    const [written,stored]=await applyStored(orderId); assert.deepEqual(stored.params,two);
    assert.equal(written.kind,'applied',JSON.stringify(written).slice(0,300)); assert.deepEqual(await counts(),[2,0]);
  });

  await task('[#612 Nit A] một dòng chi vướng tên, sửa bằng kế hoạch HAI dòng khớp khi lệnh chưa có bản xem trước nào ⇒ tự ghi như cũ (luật xét theo kế hoạch đang gửi)', async () => {
    const {orderId}=await order('single-then-two'); const p=build(orderId,1);
    const [asked]=await first({...p,items:[{...p.items[0],buildingName:'toà không có'}]});
    assert.deepEqual([asked.kind,asked.field],['needs_input','building'],JSON.stringify(asked));
    const two=build(orderId,2); const b=await bind(two); const written=await apply(two,b.grant);
    assert.equal(written.kind,'applied',JSON.stringify(written).slice(0,300)); assert.deepEqual(await counts(),[2,0]);
  });

  await task('[#612 Nit A] một dòng chi KÈM một dòng thu hồi, số khớp ⇒ vẫn tự ghi (bảng kê có khấu trừ, không phải hoá đơn lẻ)', async () => {
    const {orderId}=await order('single-income'); const p=withIncomes(build(orderId,1),[recovered(2,{amount:10000})]);
    const [out]=await first(p);
    assert.equal(out.kind,'applied',JSON.stringify(out).slice(0,300)); assert.deepEqual(await counts(),[1,1]);
    assert.deepEqual([out.result.voucherCount,out.result.incomeMode,out.result.incomeVouchers.length,(await row(orderId)).preview_code],[1,'create',1,null]);
  });

  // Review độc lập 10/12/2026 (Nit): luật không phụ thuộc khoá nào khác của kế hoạch — ngày lập / kỳ do người gửi nêu không mở lại đường tự ghi.
  await task('[#612 Nit A] một dòng chi kèm ngày lập + kỳ người gửi nêu, số khớp ⇒ vẫn bản xem trước, 0 phiếu; «ok» ⇒ ghi một phiếu đúng ngày đó', async () => {
    const day=(await db.query(`SELECT to_char(d-1,'YYYY-MM-DD') yesterday,to_char(date_trunc('month',d),'YYYY-MM') m0
      FROM (SELECT (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date d) t`)).rows[0];
    const [,m,d]=day.yesterday.split('-');
    const {orderId}=await draft('single-dated',{text:`lập phiếu chi theo bảng kê giúp anh, ngày lập ${d}/${m}, kỳ tháng ${+day.m0.slice(5)}`});
    const p={...build(orderId,1),voucherDate:day.yesterday,period:day.m0};
    const [out]=await first(p);
    assert.equal(out.kind,'preview','một dòng chi kèm ngày lập / kỳ KHÔNG được tự ghi: '+JSON.stringify(out).slice(0,300)); assert.deepEqual(await counts(),[0,0]);
    assert.deepEqual([out.preview.voucherDate,statementPreview(out.preview,p)],[day.yesterday,out.preview]);
    await shown(orderId); assert.deepEqual(await consent(orderId),{orderId});
    const [written,stored]=await applyStored(orderId); assert.deepEqual(stored.params,p);
    assert.equal(written.kind,'applied',JSON.stringify(written).slice(0,300)); assert.deepEqual(await counts(),[1,0]);
  });

  // ===== Thiếu một điều kiện ⇒ đúng MỘT câu hỏi hoặc MỘT bản xem trước, 0 phiếu.
  await task('Lệch 1 đồng ở tổng chi ⇒ một bản xem trước nêu chỗ lệch + dòng xác nhận theo tổng các dòng; «ok» thật ⇒ lượt {orderId} ghi đúng kế hoạch đã gắn', async () => {
    const {orderId}=await order('off-by-one'); const base=build(orderId,3);
    const p={...base,totals:{...base.totals,expense:base.totals.expense+1}};
    const [out,grant]=await first(p);
    assert.equal(out.kind,'preview',JSON.stringify(out)); assert.deepEqual(await counts(),[0,0]);
    const preview=statementPreview(out.preview,p); assert.deepEqual(preview,out.preview,'khuôn bản xem trước khớp bộ kiểm của connector');
    assert.ok(out.preview.line.includes('tổng 90.003 đ'),'dòng xác nhận dùng tổng của các dòng, không dùng số đọc');
    const text=statementPreviewText(preview);
    assert.ok(text.includes('Số trên bảng kê chưa khớp với các dòng: tổng chi trên ảnh 90.004 đ, theo các dòng 90.003 đ'),text);
    assert.ok(!text.includes('thực trả trên ảnh'),'chỉ nêu đúng chỗ lệch');
    assert.equal(statementPreviewLine(text),out.preview.line,'worker nhận đúng dòng xác nhận ở cuối tin');
    // {orderId} TRƯỚC «ok» ⇒ lại đúng bản xem trước (cùng mã), 0 phiếu.
    const [early]=await applyStored(orderId); assert.deepEqual(early,out); assert.deepEqual(await counts(),[0,0]);
    assert.deepEqual((await shown(orderId)).out,{orderId}); assert.deepEqual(await consent(orderId),{orderId});
    const [written,stored]=await applyStored(orderId);
    assert.deepEqual(stored.params,p,'kế hoạch đã gắn, không phải chữ mô hình gõ lại');
    assert.equal(written.kind,'applied',JSON.stringify(written)); assert.deepEqual(await counts(),[3,0]);
    assert.deepEqual(written.result.totals,p.totals,'biên nhận giữ số đọc trên ảnh');
    assert.equal(statementReceipt(written.result,p).vouchers.length,3);
    assert.deepEqual(await apply(p,grant),written,'gọi lại bằng kế hoạch đầy đủ chỉ phát lại biên nhận');
  });

  await task('Tổng chi / thực trả đọc không được (null) ⇒ một bản xem trước, 0 phiếu; khoản thu hồi > 0 hay thực trả âm vẫn bị từ chối ở hàm gắn', async () => {
    const {orderId}=await order('nulls'); const base=build(orderId,2); await install(orderId);
    for (const totals of [{count:2,expense:null,offset:0,paid:null},{count:2,offset:0},{count:2,expense:base.totals.expense,offset:0},{count:3,expense:base.totals.expense,offset:0,paid:base.totals.paid}]) {
      const p={...base,totals}; const b=await bind(p); assert.match(b.grant ?? '',/^[0-9a-f]{64}$/,JSON.stringify(b));
      const out=await apply(p,b.grant);
      assert.equal(out.kind,'preview',JSON.stringify(totals)+' '+JSON.stringify(out));
      const expected={...p,totals:Object.fromEntries(Object.entries(totals).filter(([,v])=>v!==null))};
      assert.deepEqual(statementPreview(out.preview,expected),out.preview,JSON.stringify(totals));
      assert.ok(statementPreviewText(out.preview).includes('Số trên bảng kê chưa khớp'),JSON.stringify(totals));
    }
    for (const totals of [{count:2,expense:base.totals.expense,offset:1,paid:base.totals.paid},{count:2,paid:-1}]) {
      assert.deepEqual(await bind({...base,totals}),{outcome:'rejected',reason:'invalid_params'},JSON.stringify(totals));
    }
    assert.deepEqual(await counts(),[0,0]);
  });

  await task('Không có dòng thu hồi mà totals.offset âm ⇒ chưa khớp ⇒ bản xem trước (không tự ghi)', async () => {
    const {orderId}=await order('offset-no-income'); const base=build(orderId,2);
    const [out]=await first({...base,totals:{...base.totals,offset:-1000,paid:base.totals.expense-1000}});
    assert.equal(out.kind,'preview',JSON.stringify(out)); assert.deepEqual(await counts(),[0,0]);
  });

  await task('Một dòng nghi trùng phiếu đã có ⇒ một bản xem trước nêu dòng đó, 0 phiếu mới', async () => {
    const {orderId}=await order('dup'); const p=build(orderId,3);
    const legacy={items:[{...p.items[1]}]}; delete legacy.items[0].sourceRow;
    const prev=await run('expense.create','preview',uid(691),legacy);
    assert.equal((await run('expense.create','apply',uid(691),legacy,{resolved:prev.resolved,basis:prev.basis})).kind,'applied');
    const [out]=await first(p);
    assert.equal(out.kind,'preview',JSON.stringify(out));
    assert.deepEqual(out.preview.duplicates.map(d=>d.sourceRow),[2]);
    assert.deepEqual(statementPreview(out.preview,p),out.preview);
    assert.deepEqual(await counts(),[1,0],'chỉ có phiếu cũ');
  });

  await task('Một dòng không giải được toà + một dòng không giải được phòng ⇒ MỘT câu hỏi liệt kê đủ hai chỗ, 0 phiếu; sửa kế hoạch ⇒ gắn lại, tự ghi, tin kết quả nêu dòng đã hỏi', async () => {
    const {orderId}=await order('names'); const p=build(orderId,3);
    const bad={...p,items:p.items.map(r=>r.sourceRow===2?{...r,buildingName:'toà không có'}:r.sourceRow===3?{...r,roomName:'P999'}:r)};
    const [out]=await first(bad);
    assert.deepEqual([out.kind,out.reason],['needs_input','name_unresolved'],JSON.stringify(out));
    assert.deepEqual(out.problems.map(x=>[x.item,x.field]),[[2,'building'],[3,'room']],JSON.stringify(out.problems));
    assert.ok(out.problems.every(x=>typeof x.wanted==='string' && Array.isArray(x.candidates ?? [])));
    assert.deepEqual(await counts(),[0,0]);
    const state=await row(orderId); assert.deepEqual([state.asked_rows,state.needs_resolution,state.review_required],[[2,3],true,null],
      'chỉ vướng tên, số khớp ⇒ không bật dấu dính (review #609 N1 (d): trả lời xong tự ghi trong một vòng)');
    const b=await bind(p); assert.match(b.grant,/^[0-9a-f]{64}$/,'kế hoạch đã sửa gắn lại được (lệnh chưa ghi)');
    const written=await apply(p,b.grant); assert.equal(written.kind,'applied',JSON.stringify(written));
    assert.deepEqual(written.result.askedRows,[2,3]);
    assert.ok(statementReceipt(written.result,p).tinKetQua.includes('Dòng vừa hỏi thêm: dòng 2, dòng 3.'));
    assert.deepEqual(await counts(),[3,0]);
  });

  await task('Hạng mục THU của dòng thu hồi không giải được ⇒ một câu hỏi (kèm hạng mục THU dùng được), 0 phiếu; có cả dòng chi vướng toà ⇒ vẫn MỘT câu hỏi gom cả hai', async () => {
    const {orderId}=await order('income-cat'); const p=withIncomes(build(orderId,3),[recovered(4,{content:'khoản lạ không rõ'})]);
    const [out]=await first(p);
    // Đúng MỘT chỗ ⇒ khuôn một chỗ của bản trước Đợt 3a (không khoá problems): connector bản trước vẫn hỏi được trong cửa sổ phát hành.
    assert.deepEqual([out.kind,out.reason,out.field,out.why,out.item,out.problems],['needs_input','name_unresolved','category','unspecified',4,undefined],JSON.stringify(out));
    assert.ok(out.candidates.every(c=>USABLE_INCOME.includes(c.name)) && out.candidates.length>0);
    assert.deepEqual(await counts(),[0,0]); assert.deepEqual((await row(orderId)).asked_rows,[4]);
    const both={...p,items:p.items.map(r=>r.sourceRow===1?{...r,buildingName:'toà không có'}:r)};
    const b=await bind(both); const out2=await apply(both,b.grant);
    assert.deepEqual(out2.problems.map(x=>[x.item,x.field]),[[1,'building'],[4,'category']],JSON.stringify(out2));
    assert.deepEqual(await counts(),[0,0]); assert.deepEqual((await row(orderId)).asked_rows,[1,4]);
    const fixed=withIncomes(build(orderId,3),[recovered(4,{content:'khoản lạ không rõ',category:'Thu khác'})]);
    const b2=await bind(fixed); const written=await apply(fixed,b2.grant);
    assert.equal(written.kind,'applied',JSON.stringify(written)); assert.deepEqual(written.result.askedRows,[1,4]);
    assert.deepEqual(await counts(),[3,1]);
  });

  await task('Thiếu quyền lập phiếu thu ⇒ một bản xem trước (khoản thu hồi lập trên web), 0 phiếu; «ok» ⇒ chỉ phiếu chi', async () => {
    await db.query('INSERT INTO public.fixture_income_deny VALUES($1)',[BUILDING]);
    const {orderId}=await order('no-income-right'); const p=withIncomes(build(orderId,2),[recovered(3)]);
    const [out]=await first(p);
    assert.deepEqual([out.kind,out.preview?.incomeMode],['preview','skipped'],JSON.stringify(out));
    assert.deepEqual(statementPreview(out.preview,p),out.preview);
    assert.ok(statementPreviewText(out.preview).includes('khoản thu hồi không lập được phiếu thu'));
    assert.deepEqual(await counts(),[0,0]);
    await shown(orderId); assert.deepEqual(await consent(orderId),{orderId});
    const [written]=await applyStored(orderId);
    assert.deepEqual([written.kind,written.result?.incomeMode,written.result?.incomesSkipped],['applied','skipped',1]);
    assert.deepEqual(await counts(),[2,0]);
  });

  await task('Kỳ đã chốt ⇒ từ chối cứng kèm dữ kiện khoá, 0 phiếu (cả khi số liệu khớp)', async () => {
    await db.query('INSERT INTO public.profit_monthly VALUES($1,$2::date,now())',[BUILDING,day.m0+'-01']);
    const {orderId}=await order('locked'); const [out]=await first(build(orderId,2));
    assert.deepEqual([out.kind,out.reason,out.facts?.lock],['rejected','period_locked','profit'],JSON.stringify(out));
    assert.deepEqual(await counts(),[0,0]);
  });

  // ===== Lượt {orderId}, cửa sổ «ok», kế hoạch đổi sau «ok», lệnh không do worker cấp.
  await task('{orderId} khi lệnh chưa có kế hoạch nào ⇒ invalid_params (plan/missing); lệnh không do worker cấp / của kết nối khác ⇒ not_allowed', async () => {
    const {orderId}=await order('stored-missing');
    assert.deepEqual(await bindStored(orderId),{outcome:'rejected',reason:'invalid_params',facts:{field:'plan',why:'missing'}});
    const forged=uid(699);
    assert.deepEqual(await bind({...build(forged,2)}),{outcome:'rejected',reason:'not_allowed'},'orderId không do worker cấp');
    assert.deepEqual(await bindStored(forged),{outcome:'rejected',reason:'not_allowed'});
    assert.deepEqual(await bind(build(orderId,2),uid(698)),{outcome:'rejected',reason:'invalid_params'},'requestId khác orderId');
    assert.deepEqual(await call(storeRpc,[JSON.stringify({binding,requestId:orderId,params:{orderId:uid(697)}})],{role:'hermes_store_executor'}),
      {outcome:'rejected',reason:'invalid_params'},'{orderId} của lệnh khác');
    assert.deepEqual(await counts(),[0,0]);
  });

  await task('Cửa sổ 15 phút: «ok» quá hạn lúc ghi ⇒ lượt {orderId} trả lại bản xem trước cùng mã, 0 phiếu', async () => {
    const {orderId}=await order('stale'); const base=build(orderId,2);
    const p={...base,totals:{...base.totals,paid:base.totals.paid+1}};
    const [out]=await first(p); assert.equal(out.kind,'preview');
    await shown(orderId); assert.deepEqual(await consent(orderId),{orderId});
    await db.query("UPDATE app_private.hermes_expense_statement_orders SET consented_at=consented_at-interval '16 minutes' WHERE order_id=$1",[orderId]);
    const [again]=await applyStored(orderId);
    assert.equal(again.kind,'preview',JSON.stringify(again)); assert.equal(codeOf(again.preview.line),codeOf(out.preview.line));
    assert.deepEqual(await counts(),[0,0]);
  });

  await task('Kế hoạch đổi sau «ok» ⇒ xét lại từ đầu: đổi người nhận (vẫn lệch) ⇒ mã mới, «ok» cũ không theo, 0 phiếu; đổi cho khớp ⇒ vẫn bản xem trước (luật dính), «ok» mới ⇒ ghi kế hoạch mới', async () => {
    const {orderId}=await order('changed'); const base=build(orderId,2);
    const p={...base,totals:{...base.totals,expense:base.totals.expense+5}};
    const [out]=await first(p); assert.equal(out.kind,'preview');
    await shown(orderId); assert.deepEqual(await consent(orderId),{orderId});
    const payee={...p,items:p.items.map(r=>({...r,payee:'Anh Ba'}))};
    const b=await bind(payee); assert.match(b.grant,/^[0-9a-f]{64}$/);
    const changed=await apply(payee,b.grant);
    assert.equal(changed.kind,'preview',JSON.stringify(changed)); assert.notEqual(codeOf(changed.preview.line),codeOf(out.preview.line),'ảnh chụp đổi ⇒ mã mới');
    assert.deepEqual([(await row(orderId)).consent_code,(await row(orderId)).consented_at],[null,null]);
    const [stored]=await applyStored(orderId); assert.equal(stored.kind,'preview','{orderId} áp kế hoạch MỚI đã gắn, «ok» cũ không theo');
    assert.deepEqual(await counts(),[0,0]);
    // Review #609 N1: lệnh đã có bản xem trước ⇒ kế hoạch sửa cho khớp (đủ bốn điều) KHÔNG tự ghi: bản xem trước mới, chờ «ok» mới.
    const b2=await bind(base); const fixed=await apply(base,b2.grant);
    assert.equal(fixed.kind,'preview',JSON.stringify(fixed).slice(0,300)); assert.deepEqual(await counts(),[0,0]);
    await shown(orderId); assert.deepEqual(await consent(orderId),{orderId});
    const [written,again]=await applyStored(orderId); assert.deepEqual(again.params,base);
    assert.equal(written.kind,'applied',JSON.stringify(written)); assert.deepEqual(await counts(),[2,0]);
    assert.deepEqual(await bind(payee),{outcome:'rejected',reason:'request_conflict'},'lệnh đã ghi không gắn được kế hoạch khác');
  });

  await task('Cửa sổ phát hành: connector bản ba86cb644 trên SQL mới ⇒ đúng các khuôn cũ, «ok» vẫn bắt buộc, ghi đúng một lần', async () => {
    // (a) Nghi trùng ⇒ bản xem trước khuôn cũ; connector cũ gửi lại ĐỦ kế hoạch TRƯỚC «ok» ⇒ lại đúng bản xem trước cùng mã, 0 phiếu mới.
    const {orderId}=await order('old-connector'); const p=build(orderId,3);
    const legacy={items:[{...p.items[1]}]}; delete legacy.items[0].sourceRow;
    const prev=await run('expense.create','preview',uid(693),legacy);
    assert.equal((await run('expense.create','apply',uid(693),legacy,{resolved:prev.resolved,basis:prev.basis})).kind,'applied');
    const [out]=await first(p); oldPreview(out,p);
    assert.deepEqual(await apply(p,oldBind(await bind(p),false)),out); assert.deepEqual(await counts(),[1,0]);
    // (b) «ok» thật ⇒ connector cũ gửi lại ĐỦ kế hoạch (bản giữ trong RAM) — trùng bản đã gắn ⇒ giữ «ok», ghi một lần, biên nhận khuôn cũ.
    await shown(orderId); assert.deepEqual(await consent(orderId),{orderId});
    const written=await apply(p,oldBind(await bind(p),false)); oldReceipt(written,p); assert.deepEqual(await counts(),[4,0]);
    // (c) Gọi lại / mất phản hồi ⇒ hàm gắn báo replay, bước ghi phát lại biên nhận, không phiếu nào thêm.
    assert.deepEqual(await apply(p,oldBind(await bind(p),true)),written); assert.deepEqual(await counts(),[4,0]);
  });

  await task('Cửa sổ phát hành: connector bản ba86cb644 — lệnh lỏng kèm dòng thu hồi, số khớp ⇒ tự ghi ở lần gọi đầu, biên nhận qua bộ kiểm cũ', async () => {
    const {orderId}=await draft('old-connector-loose'); const q=withIncomes(build(orderId,2),[recovered(3)]);
    const [auto]=await first(q); oldReceipt(auto,q); assert.deepEqual(await counts(),[2,1]);
  });

  await task('Cửa sổ phát hành: connector bản ba86cb644 — MỘT chỗ vướng ⇒ needs_input chỉ mang các khoá connector cũ nhận (hỏi được), 0 phiếu', async () => {
    // Từ hai chỗ (problems), hay kèm gaps (ca dưới), connector cũ coi khuôn lệch SAU khi đã gửi lệnh ghi (runtime ba86cb644 fail sau onDispatch)
    // ⇒ broker trả action_outcome_unknown kèm requestId (bot báo «chưa rõ kết quả» rồi tra trạng thái), không phải backend_unavailable; 0 phiếu.
    const {orderId}=await order('old-connector-one'); const p=build(orderId,2);
    const [single]=await first({...p,items:p.items.map(r=>r.sourceRow===2?{...r,buildingName:'toà không có'}:r)});
    assert.deepEqual([single.kind,single.reason,single.field,single.item],['needs_input','name_unresolved','building',2],JSON.stringify(single));
    assert.ok(Object.keys(single).every(k=>OLD_CONNECTOR.needsKeys.includes(k)),Object.keys(single).join());
    assert.deepEqual(await counts(),[0,0]);
  });

  await task('Cửa sổ phát hành: connector ba86cb644 — ca DUY NHẤT nó gửi được kế hoạch lệch số (không dòng thu hồi, totals.offset âm) mà vướng tên ⇒ khoá gaps ngoài khuôn cũ, 0 phiếu', async () => {
    // Bộ kiểm cũ chỉ so offset với dòng thu hồi khi CÓ dòng thu hồi ⇒ kế hoạch này qua được nó (count, expense đúng; expense + offset = paid).
    const {orderId}=await order('old-connector-gaps'); const base=build(orderId,2);
    const p={...base,items:base.items.map(r=>r.sourceRow===2?{...r,buildingName:'toà không có'}:r),totals:{...base.totals,offset:-1000,paid:base.totals.expense-1000}};
    const [out]=await first(p);
    assert.deepEqual([out.kind,out.field,out.item],['needs_input','building',2],JSON.stringify(out));
    assert.deepEqual(out.gaps,[{key:'offset',read:-1000,rows:0},{key:'paid',read:p.totals.paid,rows:base.totals.expense}]);
    assert.deepEqual(Object.keys(out).filter(k=>!OLD_CONNECTOR.needsKeys.includes(k)),['gaps'],'connector cũ ⇒ action_outcome_unknown');
    assert.deepEqual(await counts(),[0,0]);
  });

  // ===== Review #609 (lượt 1). N1 LUẬT DÍNH: máy chủ đã phát hiện cho lệnh một lý do bắt phải có người xem (số lệch / chưa khớp, nghi trùng phiếu
  // đã có, thiếu quyền lập phiếu thu) ⇒ MỌI kế hoạch gửi sau của lệnh — kể cả kế hoạch nay đủ bốn điều — chỉ ghi sau «ok» của đúng ảnh chụp
  // hiện tại; dấu chỉ mất khi tin lệnh MỚI làm mới lệnh. N2: câu hỏi tên kèm chỗ lệch số (gaps) và bật dấu ⇒ hai vòng. N3: ca cách ly / tiền.
  const sp = async (name, fn) => { await db.exec('SAVEPOINT ' + name); try { return await fn(); } finally { await db.exec('ROLLBACK TO SAVEPOINT ' + name + '; RELEASE SAVEPOINT ' + name); } };
  const yesterday = async () => (await db.query("SELECT to_char((now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date-1,'YYYY-MM-DD') d")).rows[0].d;
  const dupOf = async (p, sourceRow, actor) => {
    const legacy={items:[{...p.items.find(r=>r.sourceRow===sourceRow)}]}; delete legacy.items[0].sourceRow;
    const prev=await run('expense.create','preview',actor,legacy);
    assert.equal((await run('expense.create','apply',actor,legacy,{resolved:prev.resolved,basis:prev.basis})).kind,'applied');
  };

  await task('R11 [N1] bản xem trước vì số lệch ⇒ gửi lại cùng các dòng, chỉ sửa totals cho khớp ⇒ bản xem trước MỚI (mã mới), 0 phiếu; «ok» ⇒ ghi đúng bản đó', async () => {
    const {orderId}=await order('r11'); const base=build(orderId,3);
    const p={...base,totals:{...base.totals,expense:base.totals.expense+1}};
    const [out]=await first(p); assert.equal(out.kind,'preview');
    const b=await bind(base); const w=await apply(base,b.grant);
    assert.equal(w.kind,'preview',JSON.stringify(w).slice(0,300)); assert.notEqual(codeOf(w.preview.line),codeOf(out.preview.line));
    assert.deepEqual(statementPreview(w.preview,base),w.preview);
    assert.ok(!statementPreviewText(w.preview).includes('chưa khớp'),'kế hoạch nay khớp ⇒ tin xem trước không nêu lệch');
    assert.deepEqual(await counts(),[0,0]);
    const [early]=await applyStored(orderId); assert.equal(early.kind,'preview','{orderId} chưa «ok» ⇒ không ghi'); assert.deepEqual(await counts(),[0,0]);
    await shown(orderId); assert.deepEqual(await consent(orderId),{orderId});
    const [written,stored]=await applyStored(orderId); assert.deepEqual(stored.params,base);
    assert.equal(written.kind,'applied',JSON.stringify(written).slice(0,300)); assert.deepEqual(await counts(),[3,0]);
  });

  await task('R12 [N1] bản xem trước vì nghi trùng ⇒ gửi lại, đổi chữ dòng nghi trùng (hết trùng) ⇒ vẫn bản xem trước, 0 phiếu mới', async () => {
    const {orderId}=await order('r12'); const p=build(orderId,3); await dupOf(p,2,uid(695));
    const [out]=await first(p); assert.equal(out.kind,'preview'); assert.deepEqual(out.preview.duplicates.map(d=>d.sourceRow),[2]);
    const q={...p,items:p.items.map(r=>r.sourceRow===2?{...r,content:r.content+' đợt 2'}:r)};
    const b=await bind(q); const w=await apply(q,b.grant);
    assert.equal(w.kind,'preview',JSON.stringify(w).slice(0,300)); assert.deepEqual(w.preview.duplicates,[]);
    assert.deepEqual(await counts(),[1,0],'chỉ có phiếu cũ');
  });

  await task('R14 [N1, Nit 1] bản xem trước vì nghi trùng; phiếu cũ bị huỷ sau đó; lượt {orderId} KHÔNG có «ok» ⇒ bản xem trước mới, không ghi', async () => {
    const {orderId}=await order('r14'); const p=build(orderId,3); await dupOf(p,2,uid(697));
    const [out]=await first(p); assert.equal(out.kind,'preview');
    await db.query("UPDATE public.income_expenses SET approval_status='CANCELLED' WHERE code LIKE 'PC2610%'");
    const [w]=await applyStored(orderId);
    assert.equal(w.kind,'preview',JSON.stringify(w).slice(0,300)); assert.deepEqual(w.preview.duplicates,[]);
    assert.notEqual(codeOf(w.preview.line),codeOf(out.preview.line),'tập nghi trùng đổi ⇒ ảnh chụp đổi ⇒ mã mới');
    assert.deepEqual(await counts(),[1,0],'chỉ có phiếu cũ (đã huỷ)');
    const r=await row(orderId); assert.deepEqual([r.consented_at,r.consent_code],[null,null],'không có «ok» nào');
  });

  await task('[N1] lệnh có bản xem trước dựng TRƯỚC migration (cột review_required còn NULL) ⇒ kế hoạch sửa cho khớp vẫn ra bản xem trước', async () => {
    const {orderId}=await order('in-flight'); const base=build(orderId,2);
    const [out]=await first({...base,totals:{...base.totals,paid:base.totals.paid+1}}); assert.equal(out.kind,'preview');
    await db.query('UPDATE app_private.hermes_expense_statement_orders SET review_required=NULL WHERE order_id=$1',[orderId]);
    const b=await bind(base); const w=await apply(base,b.grant);
    assert.equal(w.kind,'preview',JSON.stringify(w).slice(0,300)); assert.deepEqual(await counts(),[0,0]);
  });

  await task('[N1] nghi trùng phát hiện ở lượt hỏi hạng mục ⇒ bật dấu (câu hỏi giữ khuôn cũ); trả lời xong, hết vướng và hết trùng ⇒ vẫn bản xem trước', async () => {
    const {orderId}=await order('dup-ask'); const p=withIncomes(build(orderId,3),[recovered(4,{content:'khoản lạ không rõ'})]); await dupOf(p,2,uid(696));
    const [ask]=await first(p);
    assert.deepEqual([ask.kind,ask.field,ask.item,ask.gaps],['needs_input','category',4,undefined],JSON.stringify(ask));
    assert.ok(Object.keys(ask).every(k=>OLD_CONNECTOR.needsKeys.includes(k)),Object.keys(ask).join());
    assert.equal((await row(orderId)).review_required,true);
    const fixed=withIncomes({...p,items:p.items.map(r=>r.sourceRow===2?{...r,content:r.content+' đợt 2'}:r)},[recovered(4,{content:'khoản lạ không rõ',category:'Thu khác'})]);
    const b=await bind(fixed); const w=await apply(fixed,b.grant);
    assert.equal(w.kind,'preview',JSON.stringify(w).slice(0,300)); assert.deepEqual(w.preview.duplicates,[]); assert.deepEqual(await counts(),[1,0]);
  });

  await task('[N1] dấu chỉ mất khi tin lệnh MỚI làm mới lệnh: lệnh lỏng xem trước vì số lệch ⇒ người gửi nhắn lệnh mới kèm đúng hai ảnh ⇒ kế hoạch khớp tự ghi', async () => {
    const {orderId}=await draft('renew'); const base=build(orderId,2);
    const [out]=await first({...base,totals:{...base.totals,expense:base.totals.expense+1}}); assert.equal(out.kind,'preview');
    const again=await draft('renew-2'); assert.equal(again.orderId,orderId);
    const r=await row(orderId);
    assert.deepEqual([r.preview_code,r.bound_params,r.review_required],[null,null,true],'tin lệnh mới xoá bản xem trước; cột dấu xoá ở lần gắn đầu sau đó');
    const [w]=await first(base,{installed:false}); assert.equal(w.kind,'applied',JSON.stringify(w).slice(0,300)); assert.deepEqual(await counts(),[2,0]);
  });

  // Review #609 lượt 2 (L2-N1): ba ca của reviewer — «ok» của bản A không cho qua kế hoạch sạch B (S9), thiếu quyền phiếu thu phát hiện ở lượt bị
  // khoá kỳ vẫn bật dấu (S5a), gắn lại cùng kế hoạch với mã ảnh mới không gỡ dấu (S7e).
  const misBuilding = (p, k = 2) => ({ ...p, items: p.items.map(r => r.sourceRow === k ? { ...r, buildingName: 'toà không có' } : r) });

  await task('L2-K [N1] «ok» cho bản A (lệch số) rồi mô hình gửi kế hoạch B SẠCH trước lượt {orderId} ⇒ bản xem trước mã mới, «ok» cũ bị xoá, 0 phiếu', async () => {
    const {orderId}=await order('l2k'); const base=build(orderId,2);
    const [pv]=await first({...base,totals:{...base.totals,expense:base.totals.expense+1}}); assert.equal(pv.kind,'preview');
    await shown(orderId); assert.deepEqual(await consent(orderId),{orderId}); assert.ok((await row(orderId)).consented_at,'đã có «ok» cho bản A');
    const b=await bind(base); const w=await apply(base,b.grant);
    assert.equal(w.kind,'preview','«ok» của bản A không dùng cho kế hoạch B: '+JSON.stringify(w).slice(0,200));
    assert.notEqual(codeOf(w.preview.line),codeOf(pv.preview.line)); assert.equal((await row(orderId)).consented_at,null,'«ok» cũ bị xoá');
    assert.deepEqual(await counts(),[0,0]);
    await shown(orderId); assert.deepEqual(await consent(orderId),{orderId});
    const [written]=await applyStored(orderId); assert.equal(written.kind,'applied',JSON.stringify(written).slice(0,300)); assert.deepEqual(await counts(),[2,0]);
  });

  await task('L2-M [N1] thiếu quyền phiếu thu phát hiện ở lượt bị từ chối vì kỳ đã chốt ⇒ bật dấu; mở khoá + cấp quyền, gửi lại ĐÚNG kế hoạch ⇒ vẫn bản xem trước', async () => {
    await db.query('INSERT INTO public.fixture_income_deny VALUES($1)',[BUILDING]);
    await db.query('INSERT INTO public.profit_monthly VALUES($1,$2::date,now())',[BUILDING,day.m0+'-01']);
    const {orderId}=await order('l2m'); const q=withIncomes(build(orderId,2),[recovered(3)]);
    const [out,grant]=await first(q); assert.deepEqual([out.kind,out.reason],['rejected','period_locked'],JSON.stringify(out).slice(0,200));
    assert.equal((await row(orderId)).review_required,true,'phát hiện thiếu quyền phiếu thu ⇒ bật dấu, dù lượt này từ chối cứng');
    await db.query('DELETE FROM public.profit_monthly WHERE building_id=$1',[BUILDING]);
    await db.query('DELETE FROM public.fixture_income_deny WHERE building_id=$1',[BUILDING]);
    const w=await apply(q,grant);
    assert.equal(w.kind,'preview','luật dính: đã phát hiện thiếu quyền phiếu thu ⇒ không tự ghi: '+JSON.stringify(w).slice(0,200)); assert.deepEqual(await counts(),[0,0]);
  });

  await task('L2-N [N1] như L2-M nhưng gửi lại cùng kế hoạch với mã ảnh (photoRef) MỚI (ảnh chuẩn bị lại) ⇒ gắn lại không gỡ dấu ⇒ vẫn bản xem trước', async () => {
    await db.query('INSERT INTO public.fixture_income_deny VALUES($1)',[BUILDING]);
    await db.query('INSERT INTO public.profit_monthly VALUES($1,$2::date,now())',[BUILDING,day.m0+'-01']);
    const {orderId}=await order('l2n'); const q=withIncomes(build(orderId,2),[recovered(3)]);
    const [out]=await first(q); assert.equal(out.reason,'period_locked');
    await db.query('DELETE FROM public.profit_monthly WHERE building_id=$1',[BUILDING]);
    await db.query('DELETE FROM public.fixture_income_deny WHERE building_id=$1',[BUILDING]);
    const fresh={...q,photos:q.photos.map((f,i)=>({...f,photoRef:'zimg_'+['e','f'][i].repeat(32)}))};
    const b=await bind(fresh); const w=await apply(fresh,b.grant);
    assert.equal(w.kind,'preview','mã ảnh mới không gỡ dấu: '+JSON.stringify(w).slice(0,200)); assert.deepEqual(await counts(),[0,0]);
    assert.equal((await row(orderId)).review_required,true);
  });

  // Review #609 lượt 2 (L2-1): làm mới lệnh qua order_v1 (tin lệnh ĐÚNG MẪU mới, cùng hai ảnh) với luật dính. order_v1 chỉ làm mới khi lệnh đang
  // needs_resolution hoặc hết hạn, và chỉ xoá bound_params (không xoá preview_* / «ok») ⇒ review_required gỡ ở lần gắn đầu sau đó, preview_code thì còn.
  await task('L2-1 (a) order_v1 làm mới lệnh CHỈ mang review_required (câu hỏi + gaps, chưa có bản xem trước) ⇒ kế hoạch sạch tự ghi', async () => {
    const {orderId}=await order('l2a-1'); const base=build(orderId,2);
    const [ask]=await first({...misBuilding(base),totals:{...base.totals,expense:base.totals.expense+1}});
    assert.deepEqual([ask.kind,ask.gaps?.map(g=>g.key)],['needs_input',['expense']],JSON.stringify(ask).slice(0,200));
    let r=await row(orderId); assert.deepEqual([r.review_required,r.needs_resolution,r.preview_code],[true,true,null]);
    const again=await order('l2a-2'); assert.equal(again?.orderId,orderId,'cùng ảnh ⇒ cùng lệnh');
    r=await row(orderId); assert.deepEqual([r.bound_params,r.review_required,r.preview_code],[null,true,null],'order_v1 xoá bound_params; dấu gỡ ở lần gắn đầu');
    const [w]=await first(base,{installed:false}); assert.equal(w.kind,'applied',JSON.stringify(w).slice(0,300)); assert.deepEqual(await counts(),[2,0]);
  });

  await task('L2-1 (b) order_v1 làm mới lệnh ĐÃ có bản xem trước (lượt hỏi sau đó đặt needs_resolution) ⇒ kế hoạch sạch vẫn bản xem trước; «ok» xong mới ghi', async () => {
    const {orderId}=await order('l2b-1'); const base=build(orderId,2);
    const [pv]=await first({...base,totals:{...base.totals,expense:base.totals.expense+1}}); assert.equal(pv.kind,'preview');
    const b1=await bind(misBuilding(base)); const ask=await apply(misBuilding(base),b1.grant); assert.equal(ask.kind,'needs_input',JSON.stringify(ask).slice(0,200));
    assert.equal((await row(orderId)).needs_resolution,true);
    const again=await order('l2b-2'); assert.equal(again?.orderId,orderId);
    let r=await row(orderId); assert.deepEqual([r.bound_params,r.preview_code],[null,codeOf(pv.preview.line)],'order_v1 làm mới nhưng giữ preview_code');
    const [w]=await first(base,{installed:false});
    assert.equal(w.kind,'preview','preview_code còn ⇒ vẫn dính: '+JSON.stringify(w).slice(0,200)); assert.notEqual(codeOf(w.preview.line),codeOf(pv.preview.line));
    assert.deepEqual(await counts(),[0,0]);
    const [early]=await applyStored(orderId); assert.equal(early.kind,'preview','{orderId} chưa «ok» ⇒ không ghi'); assert.deepEqual(await counts(),[0,0]);
    await shown(orderId); assert.deepEqual(await consent(orderId),{orderId});
    const [done]=await applyStored(orderId); assert.equal(done.kind,'applied',JSON.stringify(done).slice(0,300)); assert.deepEqual(await counts(),[2,0]);
  });

  await task('L2-1 (c) bản xem trước đang hiệu lực (không cần làm rõ, chưa hết hạn) ⇒ order_v1 KHÔNG làm mới ⇒ kế hoạch sạch vẫn bản xem trước; «ok» xong mới ghi', async () => {
    const {orderId}=await order('l2c-1'); const base=build(orderId,2);
    const [pv]=await first({...base,totals:{...base.totals,expense:base.totals.expense+1}}); assert.equal(pv.kind,'preview');
    const before=await row(orderId);
    const again=await order('l2c-2'); assert.equal(again?.orderId,orderId);
    const r=await row(orderId);
    assert.deepEqual([r.bound_params,r.preview_code,r.review_required],[before.bound_params,before.preview_code,true],'không làm mới: kế hoạch đã gắn, bản xem trước, dấu giữ nguyên');
    const [w]=await first(base,{installed:false}); assert.equal(w.kind,'preview',JSON.stringify(w).slice(0,200)); assert.deepEqual(await counts(),[0,0]);
    await shown(orderId); assert.deepEqual(await consent(orderId),{orderId});
    const [done]=await applyStored(orderId); assert.equal(done.kind,'applied',JSON.stringify(done).slice(0,300)); assert.deepEqual(await counts(),[2,0]);
  });

  await task('R7 [N2] vướng toà + tổng chi lệch ⇒ MỘT câu hỏi kèm gaps (bật dấu); trả lời sửa CẢ tên lẫn số ⇒ vẫn bản xem trước + «ok» (hai vòng)', async () => {
    const {orderId}=await order('r7'); const base=build(orderId,2);
    const bad={...base,items:base.items.map(r=>r.sourceRow===2?{...r,buildingName:'toà không có'}:r),totals:{...base.totals,expense:base.totals.expense+1}};
    const [ask]=await first(bad);
    assert.deepEqual([ask.kind,ask.reason,ask.field,ask.item,ask.problems],['needs_input','name_unresolved','building',2,undefined],JSON.stringify(ask));
    assert.deepEqual(ask.gaps,[{key:'expense',read:bad.totals.expense,rows:base.totals.expense}]);
    assert.deepEqual(ask.gaps,expenseStatementTotalsGaps(bad),'SQL và connector tính chỗ lệch như nhau');
    assert.deepEqual([(await row(orderId)).review_required,await counts()],[true,[0,0]]);
    const b=await bind(base); const w=await apply(base,b.grant);
    assert.equal(w.kind,'preview',JSON.stringify(w).slice(0,300)); assert.deepEqual(await counts(),[0,0]);
    assert.equal((await row(orderId)).review_required,true,'gắn lại không xoá dấu');
    await shown(orderId); assert.deepEqual(await consent(orderId),{orderId});
    const [written]=await applyStored(orderId); assert.equal(written.kind,'applied',JSON.stringify(written).slice(0,300));
    assert.deepEqual([written.result.askedRows,await counts()],[[2],[2,0]]);
  });

  await task('[N2] hai chỗ vướng + tổng chi / thực trả đọc không được ⇒ needs_input kèm problems + gaps (đọc không được = read null)', async () => {
    const {orderId}=await order('n2-many'); const p=build(orderId,3);
    const bad={...p,items:p.items.map(r=>r.sourceRow===2?{...r,buildingName:'toà không có'}:r.sourceRow===3?{...r,roomName:'P999'}:r),totals:{count:3,offset:0}};
    const [ask]=await first(bad);
    assert.deepEqual(ask.problems.map(x=>[x.item,x.field]),[[2,'building'],[3,'room']],JSON.stringify(ask));
    assert.deepEqual(ask.gaps,[{key:'expense',read:null,rows:sum(p.items)},{key:'paid',read:null,rows:sum(p.items)}]);
    assert.deepEqual(ask.gaps,expenseStatementTotalsGaps(bad)); assert.deepEqual(await counts(),[0,0]);
  });

  await task('[N2] câu hỏi hạng mục THU (nhánh hỏi hạng mục) + thực trả lệch ⇒ khuôn một chỗ kèm gaps, bật dấu', async () => {
    const {orderId}=await order('n2-pick'); const q=withIncomes(build(orderId,2),[recovered(3,{content:'khoản lạ không rõ'})]);
    const bad={...q,totals:{...q.totals,paid:q.totals.paid+5}};
    const [ask]=await first(bad);
    assert.deepEqual([ask.kind,ask.field,ask.item,ask.problems],['needs_input','category',3,undefined],JSON.stringify(ask));
    assert.deepEqual(ask.gaps,[{key:'paid',read:bad.totals.paid,rows:q.totals.paid}]); assert.deepEqual(ask.gaps,expenseStatementTotalsGaps(bad));
    assert.equal((await row(orderId)).review_required,true); assert.deepEqual(await counts(),[0,0]);
  });

  await task('R1 [N3] cách ly: lệnh của user / tổ chức / epoch kết nối / epoch binding khác ⇒ hàm gắn (đủ kế hoạch và {orderId}) not_allowed, không lộ kế hoạch', async () => {
    const {orderId}=await order('r1'); const base=build(orderId,2);
    const q={...base,totals:{...base.totals,expense:base.totals.expense+1}};
    const [out]=await first(q); assert.equal(out.kind,'preview');
    for (const [col,val] of [['user_id',uid(777)],['organization_id',FOREIGN],['connection_epoch',2],['binding_epoch',2]]) {
      await sp('r1', async () => {
        await db.query(`UPDATE app_private.hermes_expense_statement_orders SET ${col}=$1 WHERE order_id=$2`,[val,orderId]);
        assert.deepEqual(await bindStored(orderId),{outcome:'rejected',reason:'not_allowed'},col+' {orderId}');
        assert.deepEqual(await bind(q),{outcome:'rejected',reason:'not_allowed'},col+' đủ kế hoạch');
      });
    }
    assert.deepEqual(await counts(),[0,0]);
  });

  await task('R2 [N3] thu hồi lớn hơn chi khi số đọc (offset / paid) để null ⇒ hàm gắn invalid_params, 0 phiếu', async () => {
    const {orderId}=await order('r2'); const base=build(orderId,1);
    assert.deepEqual(await bind({...base,incomes:[recovered(2,{amount:base.items[0].amount+1})],totals:{count:1}}),{outcome:'rejected',reason:'invalid_params'});
    assert.deepEqual(await bind({...base,incomes:[recovered(2,{amount:base.items[0].amount})],totals:{count:1}}).then(b=>Object.keys(b).sort()),['grant','replay'],
      'thu hồi bằng chi (thực trả 0) vẫn nhận');
    assert.deepEqual(await counts(),[0,0]);
  });

  await task('R4 [N3] lệnh quá 24 giờ ⇒ hàm gắn (đủ / {orderId}) evidence_required; bước ghi với grant cũ cũng không ghi', async () => {
    const {orderId}=await order('r4'); const base=build(orderId,2);
    const q={...base,totals:{...base.totals,expense:base.totals.expense+1}};
    const b=await bind(q); await install(orderId);
    await db.query("UPDATE app_private.hermes_expense_statement_orders SET expires_at=clock_timestamp()-interval '1 second' WHERE order_id=$1",[orderId]);
    assert.deepEqual(await bind(q),{outcome:'rejected',reason:'evidence_required'});
    assert.deepEqual(await bindStored(orderId),{outcome:'rejected',reason:'evidence_required'});
    assert.notEqual((await apply(base,b.grant)).kind,'applied'); assert.notEqual((await apply(q,b.grant)).kind,'applied');
    assert.deepEqual(await counts(),[0,0]);
  });

  await task('R16 [N3] kế hoạch KHỚP đã gắn (có grant) nhưng lệnh hết hạn trước bước ghi ⇒ evidence_required, 0 phiếu', async () => {
    const {orderId}=await order('r16'); const p=build(orderId,2);
    const b=await bind(p); await install(orderId);
    await db.query("UPDATE app_private.hermes_expense_statement_orders SET expires_at=clock_timestamp()-interval '1 second' WHERE order_id=$1",[orderId]);
    assert.deepEqual(await apply(p,b.grant),{kind:'rejected',reason:'evidence_required'}); assert.deepEqual(await counts(),[0,0]);
  });

  await task('R6 [N3] có dòng thu hồi: chỉ paid lệch / chỉ offset lệch / chỉ count lệch / offset null / paid null ⇒ bản xem trước, 0 phiếu', async () => {
    const {orderId}=await order('r6'); const p=withIncomes(build(orderId,2),[recovered(3)]);
    for (const totals of [{...p.totals,paid:p.totals.paid+1},{...p.totals,offset:p.totals.offset+1000},{...p.totals,count:3},{...p.totals,offset:null},
      {...p.totals,paid:null}]) {
      await sp('r6', async () => {
        const q={...p,totals}; const b=await bind(q); assert.match(b.grant ?? '',/^[0-9a-f]{64}$/,JSON.stringify(b));
        await install(orderId);
        const out=await apply(q,b.grant); assert.equal(out.kind,'preview',JSON.stringify(totals)+' '+JSON.stringify(out).slice(0,200));
        assert.deepEqual(await counts(),[0,0]);
      });
    }
  });

  await task('R9 [N3] «ok» rồi {orderId}: bước ghi chỉ nhận ĐÚNG kế hoạch đã gắn (params khác ⇒ request_conflict, 0 phiếu), rồi ghi đúng bản đó', async () => {
    const {orderId}=await order('r9'); const base=build(orderId,2);
    const p={...base,totals:{...base.totals,expense:base.totals.expense+1}};
    const [out]=await first(p); assert.equal(out.kind,'preview');
    await shown(orderId); assert.deepEqual(await consent(orderId),{orderId});
    const b=await bindStored(orderId);
    const other={...p,items:p.items.map(r=>({...r,content:r.content+'x'}))};
    assert.deepEqual(await apply(other,b.grant),{kind:'rejected',reason:'request_conflict'}); assert.deepEqual(await counts(),[0,0]);
    const good=await apply(b.params,b.grant); assert.equal(good.kind,'applied',JSON.stringify(good).slice(0,300)); assert.deepEqual(await counts(),[2,0]);
  });

  await task('R13 [N3] grant của kế hoạch A dùng cho kế hoạch B (thêm voucherDate chưa nói) ⇒ request_conflict, 0 phiếu', async () => {
    const {orderId}=await order('r13'); const p=build(orderId,2);
    const b=await bind(p); await install(orderId);
    assert.deepEqual(await apply({...p,voucherDate:await yesterday()},b.grant),{kind:'rejected',reason:'request_conflict'}); assert.deepEqual(await counts(),[0,0]);
  });

  await task('[Nit 4] totals.count bắt buộc (số nguyên 1–999): thiếu / null / 0 / chuỗi / thập phân / 1000 ⇒ hàm gắn invalid_params, 0 phiếu', async () => {
    const {orderId}=await order('count'); const p=build(orderId,2); const {count,...rest}=p.totals; assert.equal(count,2);
    for (const totals of [rest,{...rest,count:null},{...rest,count:0},{...rest,count:'2'},{...rest,count:2.5},{...rest,count:1000}]) {
      assert.deepEqual(await bind({...p,totals}),{outcome:'rejected',reason:'invalid_params'},JSON.stringify(totals));
    }
    assert.deepEqual(await counts(),[0,0]);
  });

  await task('Catalog: thân ghim, quyền chạy hàm, ba cột mới; áp lại migration được', async () => {
    const acl=(await db.query(`SELECT p.proname,has_function_privilege('authenticated',p.oid,'EXECUTE') a,has_function_privilege('hermes_store_executor',p.oid,'EXECUTE') s,
      has_function_privilege('anon',p.oid,'EXECUTE') n FROM pg_proc p WHERE p.proname IN ('hermes_store_bind_expense_statement_v1','hermes_statement_write_v1','hermes_expense_statement_v1','hermes_statement_plan_v1') ORDER BY 1`)).rows;
    assert.deepEqual(acl.map(r=>[r.proname,r.a,r.s,r.n]),[['hermes_expense_statement_v1',true,false,false],['hermes_statement_plan_v1',false,false,false],
      ['hermes_statement_write_v1',true,false,false],['hermes_store_bind_expense_statement_v1',false,true,false]]);
    const cols=(await db.query(`SELECT column_name,data_type FROM information_schema.columns WHERE table_schema='app_private' AND table_name='hermes_expense_statement_orders'
      AND column_name IN ('bound_input','asked_rows','review_required') ORDER BY 1`)).rows.map(r=>[r.column_name,r.data_type]);
    assert.deepEqual(cols,[['asked_rows','ARRAY'],['bound_input','jsonb'],['review_required','boolean']]);
  });
});
