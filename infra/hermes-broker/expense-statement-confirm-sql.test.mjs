// Bảng kê phiếu chi Zalo, Đợt 3 (05/12/2026): lệnh chờ xác nhận, bản xem trước có ảnh chụp + mã + dòng xác nhận, tin xem trước do worker
// ghi nhận, lời xác nhận «ok» gắn vào ĐÚNG tin xem trước đó, nghi trùng theo toà (mã / ngày chỉ hiện khi được xem), ngày lập / kỳ "đã nói"
// (phủ định, "ký", năm, 12 tháng) và dữ kiện khoá today (20261205093000_hermes_statement_confirm_v1). Chạy trên SQL thật của các migration
// bảng kê (PostgreSQL tạm), cùng khuôn với expense-statement-sql.test.mjs; file đó giữ kỳ vọng của thân Đợt 2.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { expenseSetup, file, binding, ORG, USER, BUILDING, OTHER_BUILDING, ROOM, OTHER_ROOM, CASHBOOK, FOREIGN_CASHBOOK, CATEGORY, STRANGER, uid, WEB }
  from './expense-write-fixture.mjs';
import { FOREIGN } from './finance-fixture.mjs';
import { ACCOUNT, INSTANCE, GENERATION } from '../hermes-zalo-router/private-command-fixture.mjs';
import { actionFacts, rejectedDetail } from './broker.mjs';
import { statementPreview, statementConfirmLine, statementPreviewText, statementReceipt, STATEMENT_INCOME_SKIPPED_NOTE,
  STATEMENT_INCOME_SKIPPED_RECEIPT } from './expense-statement-receipt.mjs';
import { isStatementConfirmation, statementPreviewLine } from '../../worker/lib/hermes-native-statement.js';

const action = 'expense.statement_create';
const grants = ['income_expenses.add_photo', 'income_expenses.statement_create'];
const media = ['a', 'b'].map((c, i) => ({ sha256: c.repeat(64), mime: i ? 'image/png' : 'image/jpeg', bytes: 1500 + i }));
const photos = media.map((p, i) => ({ ...p, photoRef: 'zimg_' + ['c', 'd'][i].repeat(32) }));
const stage = uid(590);
const directText = 'Tạo tất cả phiếu chi theo bảng kê, gắn cả hai ảnh';
const looseText = 'tạo phiếu chi theo ảnh nha';
const sourceRpc = 'SELECT public.hermes_zalo_expense_statement_order_v1($1,$2,$3,$4,$5,$6,$7,$8::jsonb) result';
const draftRpc = 'SELECT public.hermes_zalo_expense_statement_draft_v1($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb) result';
const shownRpc = 'SELECT public.hermes_zalo_expense_statement_preview_sent_v1($1,$2,$3,$4,$5,$6,$7) result';
const consentRpc = 'SELECT public.hermes_zalo_expense_statement_consent_v1($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) result';
const storeRpc = 'SELECT app_private.hermes_store_bind_expense_statement_v1($1) result';
const writeRpc = 'SELECT public.hermes_expense_statement_v1($1,$2,$3,$4,$5,$6,$7,$8,$9) result';
const draftSig = 'public.hermes_zalo_expense_statement_draft_v1(uuid,uuid,uuid,text,text,bigint,text,jsonb,jsonb)';
const shownSig = 'public.hermes_zalo_expense_statement_preview_sent_v1(uuid,uuid,uuid,text,text,text,bigint)';
const consentSig = 'public.hermes_zalo_expense_statement_consent_v1(uuid,uuid,uuid,text,text,bigint,text,bigint,text,text)';
// Dòng xác nhận do máy chủ dựng: số phiếu, tổng chi, ngày lập (dd/mm/yyyy), [kỳ], [số dòng nghi trùng], mã XT- + 6 ký tự không nhầm lẫn.
const LINE = /^Trả lời "ok" vào tin này để lập ([1-9][0-9]?) phiếu chi, tổng ([0-9.]+) đ, ngày lập ([0-9]{2}\/[0-9]{2}\/20[0-9]{2})(?:, kỳ ([0-9]{2}\/20[0-9]{2}))?(?:, kể cả ([1-9][0-9]?) dòng nghi trùng)? · mã (XT-[ACDEFHJKMNPQRTUVWXY34679]{6})$/;
const codeOf = line => LINE.exec(line)?.[6];
const path = (orderId, f) => USER + '/hermes-' + orderId + '-' + stage + '-' + f.sha256 + (f.mime === 'image/png' ? '.png' : '.jpg');
const build = (orderId, count = 3, override = {}) => {
  const items = Array.from({length: count}, (_, i) => ({ sourceRow: i + 1, buildingName: 'toa a', roomName: 'P101',
    amount: 30000 + i, content: 'dịch vụ kiểm thử ' + i, category: 'Sửa chữa', ...override }));
  const expense = items.reduce((s, i) => s + i.amount, 0);
  return { orderId, items, photos, totals: { count, expense, offset: -1000, paid: expense - 1000 } };
};
const otherMedia = lead => media.map(f => ({ ...f, sha256: f.sha256.replace(/^./, lead) }));
const otherPhotos = lead => photos.map((f, i) => ({ ...f, sha256: otherMedia(lead)[i].sha256 }));
// Đợt 4: dòng xác nhận có dòng thu hồi — thêm "và N phiếu thu, tổng X đ, thực trả Y đ" (lập phiếu thu) hoặc ", N khoản thu hồi lập trên web"
// (người gửi chưa có quyền lập phiếu thu).
const INCOME_LINE = /^Trả lời "ok" vào tin này để lập ([1-9][0-9]?) phiếu chi, tổng ([0-9.]+) đ(?: và ([1-9][0-9]?) phiếu thu, tổng ([0-9.]+) đ, thực trả ([0-9.]+) đ)?, ngày lập ([0-9]{2}\/[0-9]{2}\/20[0-9]{2})(?:, kỳ ([0-9]{2}\/20[0-9]{2}))?(?:, kể cả ([1-9][0-9]?) dòng nghi trùng)?(?:, ([1-9][0-9]?) khoản thu hồi lập trên web)? · mã (XT-[ACDEFHJKMNPQRTUVWXY34679]{6})$/;
const incomeCode = line => INCOME_LINE.exec(line)?.[10];
// Hạng mục THU của fixture: ba hạng mục dùng được (Bán đồ cũ, Thu khác, Bán phế liệu) và mỗi hạng mục bị loại bởi ĐÚNG MỘT điều kiện của tập
// dùng được (để đột biến từng điều kiện đều bị bắt); cụm "hay nói" trên hạng mục bị loại để gợi ý dùng chung chọn trúng nó.
const [SCRAP, OTHER_INCOME, SCRAP2, PREPAID, FLOW_INCOME, SYSTEM_USED, MANUAL_HIDDEN, QUICK_HIDDEN, RESTRICTED_INCOME, ARCHIVED_INCOME, FEE_INCOME,
  SYSTEM_ONLY_INCOME, TRANSFER_INCOME, FEE_NAME_INCOME, RULE_FLOW_INCOME, FOREIGN_INCOME, SYSTEM_VOUCHER] = Array.from({length: 17}, (_, i) => uid(641 + i));
const INCOME_TYPES = [
  // [id, công ty, tên, cụm hay nói, cột bị đặt]
  [SCRAP, ORG, 'Bán đồ cũ', ['máy lạnh cũ', 'máy giặt hư'], {}], [OTHER_INCOME, ORG, 'Thu khác', [], {}], [SCRAP2, ORG, 'Bán phế liệu', ['máy lạnh cũ'], {}],
  [PREPAID, ORG, 'Đặt trước phòng', ['khách đặt trước phòng'], { is_deposit: true }],
  [FLOW_INCOME, ORG, 'Thu tiền sửa xe', ['sửa xe hư'], {}], // luồng hệ thống theo tên (public.hermes_expense_system_flow_v1)
  [SYSTEM_USED, ORG, 'Thu hộ khách', ['thu hộ khách hàng'], {}], // đã gắn với phiếu do hệ thống sinh
  [MANUAL_HIDDEN, ORG, 'Thu ẩn tay', ['khoản ẩn tay'], { manual_hidden: true }], [QUICK_HIDDEN, ORG, 'Thu ẩn nhanh', ['khoản ẩn nhanh'], { quick_entry_hidden: true }],
  [RESTRICTED_INCOME, ORG, 'Thu hạn chế', ['khoản hạn chế'], { is_restricted: true }], [ARCHIVED_INCOME, ORG, 'Thu lưu trữ', ['khoản lưu trữ'], { archived_at: 'now()' }],
  [FEE_INCOME, ORG, 'Khoản điện', ['khoản điện kế'], { fee_category: "'dien'" }], [SYSTEM_ONLY_INCOME, ORG, 'Thu hệ thống', ['khoản hệ thống'], { system_only: true }],
  [TRANSFER_INCOME, ORG, 'Chuyển sổ', ['khoản chuyển sổ'], { internal_transfer: true }], [FEE_NAME_INCOME, ORG, 'Khoản quản lý', ['khoản quản lý toà'], {}],
  [RULE_FLOW_INCOME, ORG, 'Thưởng khách', ['thưởng khách quen'], { rule_key: "'thuong_nong_sale'" }], [FOREIGN_INCOME, FOREIGN, 'Bán đồ cũ ngoài', ['máy giặt hư'], {}]];
const USABLE_INCOME = ['Bán đồ cũ', 'Thu khác', 'Bán phế liệu'];
const seedIncomeSql = INCOME_TYPES.map(([id, org, name, keywords, extra], i) => {
  const cols = Object.keys(extra), values = Object.values(extra);
  return `INSERT INTO public.income_expense_types(id,organization_id,type,name,keywords,sort_order${cols.map(c => ',' + c).join('')}) VALUES('${id}','${org}','income','${name}',`
    + `ARRAY[${keywords.map(k => `'${k}'`).join(',')}]::text[],${(i + 1) * 10}${values.map(v => ',' + v).join('')});`;
}).join('\n') + `
  INSERT INTO public.income_expenses(id,organization_id,user_id,code,type,name,building_id,voucher_date,total_amount,system_source)
    VALUES('${SYSTEM_VOUCHER}','${ORG}','${STRANGER}','PT-HT-01','INCOME','Thu hộ của hệ thống','${OTHER_BUILDING}',current_date-90,1000,'invoice_payment');
  INSERT INTO public.income_expense_items(income_expense_id,income_expense_type_id,amount,start_date,end_date) VALUES('${SYSTEM_VOUCHER}','${SYSTEM_USED}',1000,current_date-90,current_date-90);`;
const recovered = (sourceRow, extra = {}) => ({ sourceRow, buildingName: 'toa a', roomName: 'P101', amount: 20000, content: 'thợ mua lại máy giặt hư', ...extra });
// Bảng kê có dòng thu hồi: totals.offset = −tổng thu hồi, totals.paid = chi − thu.
const withIncomes = (p, rows) => {
  const total = rows.reduce((s, r) => s + r.amount, 0);
  return { ...p, incomes: rows, totals: { ...p.totals, offset: -total, paid: p.totals.expense - total } };
};

test('Đợt 3: lệnh chờ xác nhận, bản xem trước có mã, «ok» gắn vào đúng tin xem trước, nghi trùng theo toà và ngày lập đã nói', { timeout: 300000 }, async t => {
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
    const sql = file(slug); await db.exec(sql); await db.exec(sql); // Áp hai lần: md5 ghim nhận thân của chính file.
  }
  // Đợt 4 (20261205153000_hermes_statement_income_v1): hàm kiểm quyền cộng tác của hàm ghi web (bản fixture: quyền tạo phiếu ở toà như web,
  // trừ toà ghi trong fixture_income_deny) và cột khách / hợp đồng của phiếu; mọi ca Đợt 3 ở trên chạy trên thân bước ghi của Đợt 4.
  await db.exec(`CREATE TABLE public.fixture_income_deny(building_id uuid PRIMARY KEY);
    CREATE FUNCTION app_private.authorize_collaborative_income_expense_v1(p_actor uuid,p_org uuid,p_action text,p_building uuid) RETURNS boolean
      LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,app_private AS $f$
      SELECT app_private.authorize_income_expense_on_building(p_actor,p_org,p_action,p_building)
        AND NOT EXISTS(SELECT 1 FROM public.fixture_income_deny d WHERE d.building_id=p_building) $f$;
    REVOKE ALL ON FUNCTION app_private.authorize_collaborative_income_expense_v1(uuid,uuid,text,uuid) FROM PUBLIC;
    ALTER TABLE public.income_expenses ADD COLUMN IF NOT EXISTS tenant_id uuid,ADD COLUMN IF NOT EXISTS contract_id uuid;
    GRANT SELECT ON public.income_expense_items TO authenticated;`);
  const income = file('hermes_statement_income_v1'); await db.exec(income); await db.exec(income);
  // Hàm ghi port nhận phiếu THU như public.create_income_expense_v1 production: phiếu THU luôn sinh đã duyệt (chủ chốt 27/07/2026), mã PT;
  // sổ của người lập hoặc đang giữ CUSTODIAN / OPERATOR (KNOWER chỉ cho phiếu thu); quyền toà qua hàm cộng tác.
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
  // Quyền xem phiếu (Nit 6): mặc định được xem phiếu ở cả hai toà.
  await db.query("INSERT INTO public.fixture_acl(permission,building_ids) VALUES('income_expenses.view',$1) ON CONFLICT(permission) DO UPDATE SET building_ids=excluded.building_ids,allowed=true,org_wide=false", [[BUILDING, OTHER_BUILDING]]);
  // RLS như production trên hai bảng phiếu (review #588 N1), cho MỌI ca: income_expenses_select_rbac — vai người dùng chỉ thấy phiếu ở toà
  // trong phạm vi (accessible_building_ids(); bản fixture: toà được phân công), income_expense_items_select_rbac — thấy dòng khi thấy phiếu
  // cha. Người gửi của fixture chỉ được phân công toà A (một phần số toà của công ty); phiếu hệ thống PT-HT-01 của seedIncome nằm ở toà B.
  // Hàm DEFINER (bước ghi, hàm kiểm, tập hạng mục, hàm ghi web) chạy dưới chủ sở hữu bảng nên không bị lọc, như production.
  await db.exec(`CREATE FUNCTION public.fx_visible_buildings() RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public
      AS $f$ SELECT s.building_id FROM public.fixture_staff_assignments s WHERE s.user_id=auth.uid() $f$;
    GRANT EXECUTE ON FUNCTION public.fx_visible_buildings() TO authenticated;
    ALTER TABLE public.income_expenses ENABLE ROW LEVEL SECURITY;
    CREATE POLICY fx_ie_select ON public.income_expenses FOR SELECT TO authenticated USING (building_id IS NOT NULL AND building_id IN (SELECT public.fx_visible_buildings()));
    ALTER TABLE public.income_expense_items ENABLE ROW LEVEL SECURITY;
    CREATE POLICY fx_iei_select ON public.income_expense_items FOR SELECT TO authenticated
      USING (EXISTS(SELECT 1 FROM public.income_expenses v WHERE v.id=income_expense_items.income_expense_id));`);
  const nowMs = async () => Number((await db.query('SELECT floor(extract(epoch FROM clock_timestamp())*1000)::bigint AS ms')).rows[0].ms);
  const heartbeat = () => db.exec('UPDATE public.zalo_worker_lease SET heartbeat_at=clock_timestamp()');
  const order = async (message = 'event1', custom = {}) => {
    await heartbeat();
    const a = { sender: '456', sent: await nowMs(), command: directText, images: media, ...custom };
    return call(sourceRpc, [ACCOUNT,INSTANCE,GENERATION,a.sender,message,a.sent,a.command,JSON.stringify(a.images)], { role: 'service_role' });
  };
  const draft = async (message = 'album1', custom = {}, options = { role: 'service_role' }) => {
    await heartbeat();
    const sent = custom.sent ?? await nowMs();
    const a = { sender: '456', text: looseText, images: media, messages: [{ messageId: message + '-text', sentAt: sent - 2000 }], generation: GENERATION, ...custom, sent };
    return call(draftRpc, [ACCOUNT,INSTANCE,a.generation,a.sender,message,a.sent,a.text,JSON.stringify(a.images),JSON.stringify(a.messages)], options);
  };
  const row = id => db.query('SELECT * FROM app_private.hermes_expense_statement_orders WHERE order_id=$1', [id]).then(r => r.rows[0]);
  // Đồng hồ worker (khác đồng hồ DB và Zalo): lúc bắt đầu gửi tin xem trước và lúc worker thấy «ok» cùng đồng hồ này.
  let workerAt = 1_900_000_000_000, seq = 0;
  const tick = (ms = 1000) => (workerAt += ms);
  // Worker gửi xong một tin có dòng xác nhận ⇒ ghi id tin bot + lúc bắt đầu gửi. Mặc định: đúng dòng hiện tại của lệnh.
  const shown = async (orderId, custom = {}, options = { role: 'service_role' }) => {
    await heartbeat();
    const r = orderId ? await row(orderId) : null;
    const a = { sender: '456', line: r?.preview_line ?? null, message: String(800000 + (++seq)), sent: tick(), generation: GENERATION, ...custom };
    const out = await call(shownRpc, [ACCOUNT,INSTANCE,a.generation,a.sender,a.line,a.message,a.sent], options);
    return { out, message: a.message, sent: a.sent };
  };
  // «ok» thật do worker ghi nhận. Mặc định: tin kế tiếp sau đúng tin xem trước đang ghi nhận, worker thấy 1 giây sau lúc gửi tin đó.
  const consent = async (orderId, custom = {}, options = { role: 'service_role' }) => {
    await heartbeat();
    const r = orderId ? await row(orderId) : null;
    const a = { sender: '456', message: 'ok-msg-' + (++seq), sent: 1_700_000_000_000 + seq, text: 'ok',
      observed: Number(r?.preview_sent_ms ?? workerAt) + 1000, preview: r?.preview_message ?? '999999', mode: 'next', generation: GENERATION, ...custom };
    return call(consentRpc, [ACCOUNT,INSTANCE,a.generation,a.sender,a.message,a.sent,a.text,a.observed,a.preview,a.mode], options);
  };
  const bind = (p, b = binding) => call(storeRpc, [JSON.stringify({binding:b, requestId:p.orderId,params:p})], {role:'hermes_store_executor'});
  const apply = (p, grant, upload = stage) => call(writeRpc, [binding,action,'auto',p.orderId,p,null,null,upload,grant]);
  const previewOf = async (p, grant) => { const out = await apply(p, grant); assert.equal(out.kind, 'preview', JSON.stringify(out)); return out.preview; };
  const install = async (orderId, fs = media) => {
    for (const f of fs) {
      const name = path(orderId, f);
      await db.query("INSERT INTO storage.objects(bucket_id,name,owner_id,metadata,user_metadata) VALUES('income-expense-attachments',$1,$2,$3,$4)", [name,USER,{size:f.bytes,mimetype:f.mime},{sha256:f.sha256}]);
      await db.query("INSERT INTO app_private.storage_object_links(bucket_id,object_name,owner_user_id,derivation) VALUES('income-expense-attachments',$1,$2,'QUARANTINE')", [name,USER]);
    }
  };
  const examine = () => db.query("SELECT id,user_id FROM public.income_expenses WHERE code LIKE 'PC2610%' ORDER BY code");
  const days = async () => (await db.query(`SELECT d::text today,to_char(m2,'YYYY-MM') m2,to_char(m2+14,'YYYY-MM-DD') m2d,to_char(m2+14,'DD/MM') m2dm,
    to_char(m2+15,'YYYY-MM-DD') m2next,to_char(date_trunc('month',d),'YYYY-MM') m0,to_char(d-1,'YYYY-MM-DD') yesterday,to_char(d-2,'YYYY-MM-DD') before,
    to_char(date_trunc('month',d)-interval '1 month','YYYY-MM') m1,to_char(d+1,'YYYY-MM-DD') tomorrow,to_char(d+1,'DD/MM') tomorrowdm,
    to_char(d+1-interval '1 year','YYYY-MM-DD') tomorrowlast,to_char(date_trunc('month',d)+interval '1 month','YYYY-MM') next,
    to_char(d-interval '13 months','YYYY-MM-DD') old,to_char(d-interval '13 months','YYYY-MM') oldm,
    to_char(make_date(y4,2,29),'YYYY-MM-DD') leap
    FROM (SELECT d,(date_trunc('month',d)-interval '2 month')::date m2,
      (SELECT max(g) FROM generate_series(extract(year FROM d)::int-8,extract(year FROM d)::int) g WHERE (g%4=0 AND g%100<>0) OR g%400=0) y4
      FROM (SELECT (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date d) x) y`)).rows[0];
  const dated = ids => db.query(`SELECT ie.voucher_date::text d FROM public.income_expenses ie WHERE ie.id=ANY($1::uuid[]) ORDER BY ie.code`, [ids]);
  const dmy = iso => iso.split('-').reverse().join('/');
  const task = (title, fn) => t.test(title, () => rollbackCase(fn));

  await task('TC1 + TC8: lệnh đúng mẫu không nghi trùng ghi thẳng; kế hoạch có khoá "confirmed" / "consent" bị từ chối trước SQL ghi', async () => {
    const {orderId}=await order(); const p=build(orderId,3);
    for (const extra of [{confirmed:true},{consent:'ok'},{confirmMessageId:'m1'},{previewed:true},{previewCode:'XT-ACDEFH'}]) {
      assert.deepEqual(await bind({...p,...extra}),{outcome:'rejected',reason:'invalid_params'},JSON.stringify(extra));
    }
    assert.deepEqual(await bind({...p,items:p.items.map((r,i)=>i?r:{...r,confirmed:true})}),{outcome:'rejected',reason:'invalid_params'});
    const {grant}=await bind(p); await install(orderId);
    const out=await apply(p,grant); assert.equal(out.kind,'applied',JSON.stringify(out)); assert.equal(out.result.voucherCount,3);
    assert.equal((await row(orderId)).confirm_required,false);
  });

  await task('TC2 + TC4 + TC5: bản xem trước kèm dòng xác nhận có mã (ngày lập hiện rõ); chỉ «ok» gắn vào tin xem trước đã ghi nhận mới ghi, đúng một lần', async () => {
    const day=await days(); const [, m, d]=day.yesterday.split('-');
    const text=`lập giúp phiếu chi theo bảng kê này, hạng mục điện lạnh, kèm 2 hình, ngày lập ${d}/${m}`;
    const {orderId}=await draft('album-tc2',{text});
    assert.equal((await row(orderId)).confirm_required,true);
    assert.equal((await db.query('SELECT command_text t FROM app_private.hermes_expense_statement_events WHERE order_id=$1',[orderId])).rows[0].t,text);
    const p={...build(orderId,3),voucherDate:day.yesterday};
    const {grant}=await bind(p); await install(orderId);
    const first=await previewOf(p,grant);
    assert.deepEqual(statementPreview(first,p),first,'khuôn bản xem trước khớp đúng bộ kiểm của broker');
    assert.deepEqual([first.voucherCount,first.voucherDate,first.duplicates],[3,day.yesterday,[]]);
    assert.deepEqual(first.totals,p.totals);
    assert.deepEqual(first.rows.map(r=>[r.sourceRow,r.amount,r.content]),p.items.map(r=>[r.sourceRow,r.amount,r.content]));
    assert.ok(first.rows.every(r=>r.building && r.cashbook && r.room && r.category===first.rows[0].category),JSON.stringify(first.rows));
    assert.match(first.rows[0].category,/^s[uử]a ch[uữ]a$/i);
    // Dòng xác nhận: số phiếu, tổng chi có dấu chấm nghìn, ngày lập dd/mm/yyyy, mã; worker nhận ra đúng dòng này.
    const parts=LINE.exec(first.line); assert.ok(parts,first.line);
    assert.deepEqual(parts.slice(1,6),['3','90.003',dmy(day.yesterday),undefined,undefined]);
    assert.equal(statementPreviewLine('Bảng kê …\n\n'+first.line+'\n'),first.line);
    assert.equal((await row(orderId)).preview_code,codeOf(first.line));
    assert.equal((await examine()).rows.length,0);
    // Gọi lại cùng kế hoạch khi chưa có «ok»: cùng ảnh chụp ⇒ cùng mã, cùng dòng.
    assert.deepEqual(await previewOf(p,grant),first);
    // Chưa có tin xem trước nào được ghi nhận ⇒ «ok» nào cũng không nhận.
    assert.equal(await consent(orderId,{preview:'777001'}),null,'chưa ghi nhận tin xem trước');
    const sent=await shown(orderId); assert.deepEqual(sent.out,{orderId});
    assert.deepEqual(await shown(orderId,{message:sent.message,sent:sent.sent}),{out:{orderId},message:sent.message,sent:sent.sent},'worker gửi lại đúng kết quả gửi');
    assert.deepEqual(await consent(orderId),{orderId});
    const written=await apply(p,grant); assert.equal(written.kind,'applied',JSON.stringify(written));
    assert.equal(written.result.voucherCount,3);
    assert.deepEqual((await dated(written.result.vouchers.map(v=>v.voucherId))).rows.map(r=>r.d),Array(3).fill(day.yesterday));
    // «ok» lặp lại sau khi đã ghi: không nhận; gọi lại chỉ phát lại biên nhận.
    assert.equal(await consent(orderId),null);
    assert.equal((await shown(orderId,{line:first.line})).out,null,'lệnh đã ghi không nhận tin xem trước');
    assert.deepEqual(await apply(p,grant),written);
    assert.equal((await examine()).rows.length,3);
  });

  await task('TC5: hai tin «ok» trước khi ghi đều được ghi vết nhưng mã giữ lời xác nhận đầu; gửi lại cùng tin trả cùng kết quả; chỉ ghi một lần', async () => {
    const {orderId}=await draft('album-tc5'); const p=build(orderId,2); const {grant}=await bind(p); await install(orderId);
    await previewOf(p,grant); const {message}=await shown(orderId);
    assert.deepEqual(await consent(orderId,{message:'ok-first',sent:11}),{orderId});
    assert.deepEqual(await consent(orderId,{message:'ok-second',sent:12,text:'Đồng ý!',mode:'reply'}),{orderId});
    assert.deepEqual(await consent(orderId,{message:'ok-first',sent:11}),{orderId},'worker gửi lại đúng tin cũ');
    assert.equal(await consent(orderId,{message:'ok-first',sent:11,text:'oke'}),null,'cùng id tin nhưng nội dung khác ⇒ không nhận');
    assert.equal(await consent(orderId,{message:'ok-first',sent:11,mode:'reply'}),null,'cùng id tin nhưng cách gắn khác ⇒ không nhận');
    const state=await row(orderId);
    assert.deepEqual([state.consent_message,state.consent_code,state.preview_message],['ok-first',state.preview_code,message]);
    assert.equal((await db.query('SELECT count(*)::int n FROM app_private.hermes_expense_statement_consents WHERE order_id=$1',[orderId])).rows[0].n,2);
    const out=await apply(p,grant); assert.equal(out.kind,'applied');
    assert.deepEqual(await apply(p,grant),out); assert.equal((await examine()).rows.length,2);
  });

  await task('TC6 + C1/R1/R3: «ok» không gắn vào đúng tin xem trước đã ghi nhận (tin bot khác, tin trước bản xem trước), của người khác, kèm chữ, ngoài 15 phút ⇒ không ghi', async () => {
    assert.equal(await consent(null),null,'không có lệnh chờ xác nhận');
    const {orderId}=await draft('album-tc6'); const p=build(orderId,2); const {grant}=await bind(p); await install(orderId);
    assert.equal(await consent(orderId),null,'lệnh chưa có bản xem trước');
    await previewOf(p,grant);
    // R3: tin bot gửi TRƯỚC bản xem trước (vd "em đang đọc bảng kê") không phải tin xem trước.
    const early=String(700000+(++seq));
    assert.equal(await consent(orderId,{preview:early,mode:'reply'}),null,'Trả lời vào tin bot gửi trước bản xem trước');
    const {message,sent}=await shown(orderId);
    // R1: người gửi hỏi việc khác, bot trả lời bằng một tin KHÁC (không có dòng xác nhận); «ok» Trả lời vào tin đó ⇒ không nhận.
    const other=String(700000+(++seq));
    assert.equal(await consent(orderId,{preview:other,mode:'reply',observed:sent+3000}),null,'Trả lời vào tin bot khác gửi sau bản xem trước');
    assert.equal(await consent(orderId,{preview:other,mode:'next',observed:sent+3000}),null,'tin bot gần nhất là tin khác');
    for (const [label,custom] of [['người khác',{sender:'999'}],['chính tài khoản bot',{sender:'123'}],['kèm chữ',{text:'ok nhưng sửa dòng 2'}],
      ['câu hỏi',{text:'ok?'}],['hai lần ok',{text:'ok ok'}],['hỏi lại',{text:'được không'}],['cách gắn lạ',{mode:'any'}],['không cách gắn',{mode:null}],
      ['tin xem trước là chính tin ok',{message,preview:message}],['worker thấy «ok» trước lúc gửi tin xem trước',{observed:sent}],
      ['quá 15 phút sau lúc gửi tin xem trước',{observed:sent+900001}],['thế hệ worker khác',{generation:uid(511)}],['không mốc worker',{observed:null}]]) {
      assert.equal(await consent(orderId,custom),null,label);
    }
    assert.equal((await row(orderId)).consent_message,null);
    assert.equal((await apply(p,grant)).kind,'preview','chưa có lời xác nhận ⇒ vẫn chỉ xem trước');
    assert.equal((await examine()).rows.length,0);
    // Biên 15 phút tính cả đầu cuối, cùng đồng hồ worker; không so mốc Zalo (p_sent_ms) với đồng hồ DB.
    assert.deepEqual(await consent(orderId,{observed:sent+900000,sent:1}),{orderId});
    assert.equal((await apply(p,grant)).kind,'applied'); assert.equal((await examine()).rows.length,2);
  });

  await task('C1/R4: hai lệnh chờ cùng lúc — lệnh được chọn THEO tin xem trước; «ok» Trả lời bản xem trước của A chỉ xác nhận A', async () => {
    const {orderId:a}=await draft('r4a'); const pa=build(a,2); const ga=await bind(pa); await install(a);
    // B khác nội dung A (ghi A xong thì dòng của B không thành nghi trùng, ảnh chụp B giữ nguyên).
    const {orderId:b}=await draft('r4b',{images:otherMedia('9')}); const pb={...build(b,1,{content:'dịch vụ B'}),photos:otherPhotos('9')};
    const gb=await bind(pb); await install(b,otherMedia('9'));
    const va=await previewOf(pa,ga.grant); const sa=await shown(a);
    const vb=await previewOf(pb,gb.grant); const sb=await shown(b);
    assert.notEqual(codeOf(va.line),codeOf(vb.line));
    assert.deepEqual(await consent(a,{preview:sa.message,mode:'reply',observed:sb.sent+1000}),{orderId:a},'Trả lời bản xem trước A (cũ hơn) ⇒ A');
    assert.deepEqual([(await row(a)).consent_message!==null,(await row(b)).consent_message!==null],[true,false]);
    assert.equal((await apply(pb,gb.grant)).kind,'preview','B chưa được xác nhận ⇒ không ghi');
    assert.equal((await apply(pa,ga.grant)).kind,'applied');
    assert.equal((await examine()).rows.length,2);
    assert.deepEqual(await consent(b,{preview:sb.message}),{orderId:b});
    assert.equal((await apply(pb,gb.grant)).kind,'applied'); assert.equal((await examine()).rows.length,3);
  });

  await task('C1/N2/R2: bản xem trước lặng — mô hình cho xem P1 rồi gọi lại P2 không gửi ⇒ mã P1 hết hiệu lực, «ok» và dòng P1 không mở được lần ghi P2', async () => {
    const {orderId}=await draft('r2'); const p1=build(orderId,2); const g1=await bind(p1); await install(orderId);
    const v1=await previewOf(p1,g1.grant); const s1=await shown(orderId);
    assert.deepEqual(s1.out,{orderId});
    const p2={...p1,items:p1.items.map(r=>({...r,content:r.content+' KHÁC'}))};
    const g2=await bind(p2); const v2=await previewOf(p2,g2.grant);
    assert.notEqual(codeOf(v2.line),codeOf(v1.line),'ảnh chụp đổi ⇒ mã mới');
    assert.deepEqual([(await row(orderId)).preview_message,(await row(orderId)).preview_code],[null,codeOf(v2.line)],'tin xem trước cũ bị xoá');
    assert.equal(await consent(orderId,{preview:s1.message,observed:s1.sent+1000}),null,'«ok» gắn vào tin P1');
    assert.equal(await consent(orderId,{preview:s1.message,mode:'reply',observed:s1.sent+1000}),null,'«ok» Trả lời tin P1');
    assert.equal((await shown(orderId,{line:v1.line})).out,null,'mô hình gửi dòng xác nhận cũ ⇒ không ghi nhận (mã cũ)');
    assert.equal((await shown(orderId,{line:v2.line.replace('"ok"','“ok”')})).out,null,'dòng bị sửa chữ ⇒ không ghi nhận');
    // Đúng mã đang hiệu lực nhưng số trong dòng khác bản máy chủ dựng (mô hình chép sai tổng / số phiếu) ⇒ không ghi nhận.
    assert.equal((await shown(orderId,{line:v2.line.replace(/tổng [0-9.]+ đ/,'tổng 1 đ')})).out,null,'sai tổng, đúng mã');
    assert.equal((await shown(orderId,{line:v2.line.replace(/lập [0-9]+ phiếu/,'lập 9 phiếu')})).out,null,'sai số phiếu, đúng mã');
    assert.equal((await apply(p2,g2.grant)).kind,'preview'); assert.equal((await examine()).rows.length,0);
    // Chỉ khi tin có đúng dòng P2 được gửi và được Trả lời mới ghi P2.
    const s2=await shown(orderId,{line:v2.line}); assert.deepEqual(s2.out,{orderId});
    assert.equal((await shown(orderId,{line:v2.line,sent:s2.sent-1})).out,null,'tin cũ hơn tin đã ghi nhận');
    assert.equal((await shown(orderId,{line:v2.line,message:s2.message,sent:s2.sent+5})).out,null,'cùng id tin, khác lúc gửi');
    assert.deepEqual(await consent(orderId,{preview:s2.message,mode:'reply'}),{orderId});
    const out=await apply(p2,g2.grant); assert.equal(out.kind,'applied');
    assert.deepEqual((await db.query('SELECT name FROM public.income_expenses WHERE id=$1',[out.result.vouchers[0].voucherId])).rows[0].name,p2.items[0].content);
  });

  await task('N2: ngày lập mặc định đổi giữa lúc xem trước và lúc ghi (qua nửa đêm) ⇒ ảnh chụp lệch, mã mới, không ghi', async () => {
    const day=await days();
    const {orderId}=await draft('midnight'); const p=build(orderId,2); const {grant}=await bind(p); await install(orderId);
    const v=await previewOf(p,grant); assert.equal(v.voucherDate,day.today,'không nói ngày ⇒ hôm nay, hiện rõ trong bản xem trước');
    const s=await shown(orderId); assert.deepEqual(await consent(orderId),{orderId});
    // Nit mới 1 (review #586): ảnh chụp đã lưu PHẢI có ngày lập và toà / phòng / hạng mục / sổ theo id của TỪNG dòng; giả lập dưới đây chỉ
    // sửa khoá đã có (jsonb_set …, false) nên thân bỏ ngày lập hay bỏ items khỏi ảnh chụp bị bắt ngay ở đây.
    const saved=(await row(orderId)).preview_snapshot;
    assert.deepEqual(saved.items.map(x=>x.voucherDate),[day.today,day.today],JSON.stringify(saved.items));
    assert.ok(saved.items.every(x=>x.buildingId===BUILDING && x.roomId===ROOM && x.typeId && x.cashbookId && x.periodStart && x.periodEnd),JSON.stringify(saved.items));
    // Bản xem trước đã lưu là của hôm qua (giả lập: người dùng xem trước nửa đêm, máy chủ ghi sau nửa đêm).
    await db.query(`UPDATE app_private.hermes_expense_statement_orders SET preview_snapshot=jsonb_set(preview_snapshot,'{items}',
      (SELECT jsonb_agg(jsonb_set(x.v,'{voucherDate}',to_jsonb($2::text),false) ORDER BY x.i) FROM jsonb_array_elements(preview_snapshot->'items') WITH ORDINALITY x(v,i)),false)
      WHERE order_id=$1`,[orderId,day.yesterday]);
    assert.deepEqual((await row(orderId)).preview_snapshot.items.map(x=>x.voucherDate),[day.yesterday,day.yesterday]);
    const again=await previewOf(p,grant);
    assert.notEqual(codeOf(again.line),codeOf(v.line),'mã mới');
    const state=await row(orderId);
    assert.deepEqual([state.consent_code,state.consented_at,state.preview_message],[null,null,null],'lời xác nhận và tin xem trước cũ bị xoá');
    assert.equal(await consent(orderId,{preview:s.message,observed:s.sent+2000}),null,'«ok» cũ không theo sang ảnh chụp mới');
    assert.equal((await examine()).rows.length,0);
  });

  await task('Nit 1: lời xác nhận quá 15 phút (đồng hồ DB) lúc ghi ⇒ không ghi, xem trước lại cùng mã, phải gửi lại tin xem trước và trả lời lại', async () => {
    const {orderId}=await draft('stale-consent'); const p=build(orderId,2); const {grant}=await bind(p); await install(orderId);
    const v=await previewOf(p,grant); const s=await shown(orderId); assert.deepEqual(await consent(orderId),{orderId});
    await db.query("UPDATE app_private.hermes_expense_statement_orders SET consented_at=consented_at-interval '16 minutes' WHERE order_id=$1",[orderId]);
    const again=await previewOf(p,grant);
    assert.equal(again.line,v.line,'cùng ảnh chụp ⇒ cùng mã');
    const state=await row(orderId);
    assert.deepEqual([state.consent_code,state.consented_at,state.preview_message,state.preview_sent_ms],[null,null,null,null]);
    assert.equal((await examine()).rows.length,0);
    assert.equal(await consent(orderId,{preview:s.message,observed:s.sent+5000}),null,'tin xem trước cũ không còn được ghi nhận');
    const fresh=await shown(orderId); assert.deepEqual(fresh.out,{orderId});
    assert.deepEqual(await consent(orderId),{orderId});
    assert.equal((await apply(p,grant)).kind,'applied'); assert.equal((await examine()).rows.length,2);
  });

  await task('Nit 4: tập xác nhận của SQL đúng bằng tập của worker (lời xác nhận + tối đa hai tiểu từ; có / không dấu, hoa / thường, dấu chấm cuối)', async () => {
    const {orderId}=await draft('album-words'); const p=build(orderId,1); const {grant}=await bind(p);
    await previewOf(p,grant); await shown(orderId);
    const yes=['ok','OK','Ok.','ok!!','oke','Oke!','okay','OKAY.','oki','okie','okê','OKÊ','đồng ý','Đồng ý','ĐỒNG Ý!','dong y','xác nhận','Xác nhận.',
      'xac nhan','ghi đi','Ghi đi!','lập đi','LẬP ĐI','lap di','được','duoc','đc','dc','ừ','Ừ','ừm','uh','yes','Yes!','u','um','Ok ạ','ok ạ.','ok a','oki nha',
      'ok em','ok nhé','được rồi','ok luôn','xác nhận nha anh','ok anh nhé','ok\u00a0ạ','  ok  ','xác  nhận','dong y nhe','đồng ý nè','ok chị','ok bạn','ghi đi rồi'];
    const no=['','okk','không ok','ok ok','ok?','ok nhưng sửa dòng 3','ok chưa?','được không?','được không','đồng ý không','👍','xác nhận lập',
      'ghi đi rồi nha em','o k','ok à','ừ ok','ok ạ ạ ạ','okay okay','ok, sửa dòng 2','lập','ừa','chi','a','ok '+'a'.repeat(40),'ok\u200bạ','ok…','ok,'];
    const wrong=[];
    for (const [text,expected] of [...yes.map(x=>[x,true]),...no.map(x=>[x,false])]) {
      const sql=(await consent(orderId,{text}))!==null, worker=isStatementConfirmation(text);
      if (sql!==expected || worker!==expected) wrong.push(`${JSON.stringify(text)} sql=${sql} worker=${worker} expected=${expected}`);
    }
    assert.deepEqual(wrong,[]);
  });

  await task('TC7: kế hoạch đổi sau «ok» ⇒ không ghi, xem trước lại với mã mới; «ok» cũ không theo sang; quay lại kế hoạch cũ cũng mã mới', async () => {
    const {orderId}=await draft('album-tc7'); const p=build(orderId,2); const {grant}=await bind(p); await install(orderId);
    const v1=await previewOf(p,grant); const s1=await shown(orderId); assert.deepEqual(await consent(orderId),{orderId});
    const changed={...p,items:p.items.map(r=>({...r,content:r.content+' (sửa)'}))};
    const again=await bind(changed); assert.notEqual(again.grant,grant); assert.equal(again.replay,false);
    assert.equal(await consent(orderId,{preview:s1.message,observed:s1.sent+2000}),null,'kế hoạch đang gắn khác kế hoạch đã xem ⇒ không nhận «ok»');
    assert.equal((await apply(p,grant)).reason,'not_allowed','grant cũ');
    const v2=await previewOf(changed,again.grant);
    assert.deepEqual(v2.rows.map(r=>r.content),changed.items.map(r=>r.content));
    assert.notEqual(codeOf(v2.line),codeOf(v1.line));
    const state=await row(orderId);
    assert.deepEqual([state.consent_message,state.consent_code,state.consented_at,state.preview_message],[null,null,null,null]);
    assert.equal((await examine()).rows.length,0);
    const back=await bind(p); const v3=await previewOf(p,back.grant);
    assert.ok(![codeOf(v1.line),codeOf(v2.line)].includes(codeOf(v3.line)),'mã cũ không sống lại');
    assert.equal((await shown(orderId,{line:v1.line})).out,null);
    await shown(orderId); assert.deepEqual(await consent(orderId),{orderId});
    assert.equal((await apply(p,back.grant)).kind,'applied'); assert.equal((await examine()).rows.length,2);
  });

  await task('TC8: chỉ worker (service_role) gọi được ba hàm lệnh chờ / tin xem trước / xác nhận; model không có đường nào đổi trạng thái xác nhận', async () => {
    for (const sig of [draftSig,shownSig,consentSig]) {
      for (const role of ['anon','authenticated','hermes_store_executor','service_role']) {
        const allowed=(await db.query('SELECT has_function_privilege($1,$2,$3) ok',[role,sig,'EXECUTE'])).rows[0].ok;
        assert.equal(allowed,role==='service_role',sig+' '+role);
      }
    }
    const {orderId}=await draft('album-tc8'); const p=build(orderId,1); const {grant}=await bind(p);
    await previewOf(p,grant);
    await assert.rejects(shown(orderId,{},{role:'authenticated'}),error=>error.code==='42501');
    await assert.rejects(shown(orderId,{},{role:'hermes_store_executor'}),error=>error.code==='42501');
    await shown(orderId);
    await assert.rejects(consent(orderId,{},{role:'authenticated'}),error=>error.code==='42501');
    await assert.rejects(consent(orderId,{},{role:'hermes_store_executor'}),error=>error.code==='42501');
    await assert.rejects(draft('album-tc8b',{},{role:'authenticated'}),error=>error.code==='42501');
    await assert.rejects(call("SELECT 1 result FROM app_private.hermes_expense_statement_orders WHERE order_id=$1",[orderId]),error=>error.code==='42501');
    await assert.rejects(call("UPDATE app_private.hermes_expense_statement_orders SET consented_at=now() RETURNING 1 result",[],{role:'hermes_store_executor'}),error=>error.code==='42501');
    // Bước ghi không nhận kết quả giải tên hay mốc từ người gọi; chưa có «ok» thì gọi bao nhiêu lần cũng chỉ là bản xem trước.
    assert.equal((await call(writeRpc,[binding,action,'auto',orderId,p,{items:[]},null,stage,grant])).reason,'invalid_params');
    assert.equal((await call(writeRpc,[binding,action,'apply',orderId,p,null,null,stage,grant])).reason,'invalid_params');
    for (let i=0;i<3;i+=1) assert.equal((await apply(p,grant)).kind,'preview');
    assert.equal((await row(orderId)).consented_at,null); assert.equal((await examine()).rows.length,0);
  });

  await task('TC11 + TC12 + TC13 + Nit 6: nghi trùng xét phiếu của mọi người lập trong toà; mã + ngày chỉ hiện khi được xem phiếu; «ok» ghi cả dòng đó một lần', async () => {
    const {orderId}=await order('dup-direct'); const batch=build(orderId,5); const {grant}=await bind(batch); await install(orderId);
    const legacy={items:[{...batch.items[3]}]}; delete legacy.items[0].sourceRow;
    const prev=await run('expense.create','preview',uid(530),legacy);
    assert.equal((await run('expense.create','apply',uid(530),legacy,{resolved:prev.resolved,basis:prev.basis})).kind,'applied');
    const prior=(await db.query("SELECT id,code,voucher_date::text d FROM public.income_expenses WHERE code LIKE 'PC2610%'")).rows[0];
    // Phiếu cũ do NGƯỜI KHÁC lập trong cùng toà (trong phạm vi của người gửi).
    await db.query('UPDATE public.income_expenses SET user_id=$2 WHERE id=$1',[prior.id,STRANGER]);
    const probe=async (label,change)=>{
      await db.exec('SAVEPOINT probe');
      if (change) await db.query(change,[prior.id]);
      const out=await apply(batch,grant); const count=(await examine()).rows.length;
      await db.exec('ROLLBACK TO SAVEPOINT probe'); t.diagnostic(`${label}: ${out.kind} vouchers=${count}`);
      return [out,count];
    };
    for (const [label,change] of [['toà ngoài phạm vi lô (toà khác)',`UPDATE public.income_expenses SET building_id='${OTHER_BUILDING}',room_id=NULL WHERE id=$1`],
      ['công ty khác',`UPDATE public.income_expenses SET organization_id='${FOREIGN}' WHERE id=$1`],
      ['phiếu đã huỷ',"UPDATE public.income_expenses SET approval_status='CANCELLED' WHERE id=$1"],
      ['lập quá 60 ngày',"UPDATE public.income_expenses SET created_at=now()-interval '61 days' WHERE id=$1"]]) {
      const [out,count]=await probe(label,change);
      assert.deepEqual([out.kind,count],['applied',6],label);
    }
    // Nit 6: không được xem phiếu ở toà đó ⇒ vẫn báo dòng 4 nghi trùng nhưng không lộ mã / ngày của phiếu người khác. Theo mô hình quyền
    // hiện tại, gắn ảnh (expense.attach_photos) đã đòi income_expenses.view ở chính toà đó nên nhánh này chỉ là phòng thủ; để chạm được
    // nhánh, phần giả lập cho quyền gắn ảnh đi qua income_expenses.create rồi tắt income_expenses.view.
    await db.exec('SAVEPOINT hidden');
    await db.query("UPDATE app_private.hermes_action_policies SET crm_permission='income_expenses.create' WHERE action='expense.attach_photos'");
    const shownDup=[{sourceRow:4,code:prior.code,voucherDate:prior.d}];
    for (const [label,acl,expected] of [['không có quyền xem phiếu','allowed=false',[{sourceRow:4}]],
      ['chỉ được xem ở toà khác',`allowed=true,org_wide=false,building_ids=ARRAY['${OTHER_BUILDING}'::uuid]`,[{sourceRow:4}]],
      ['được xem toàn công ty',"allowed=true,org_wide=true,building_ids='{}'",shownDup],
      ['được xem ở đúng toà',`allowed=true,org_wide=false,building_ids=ARRAY['${BUILDING}'::uuid]`,shownDup]]) {
      await db.query(`UPDATE public.fixture_acl SET ${acl} WHERE permission='income_expenses.view'`);
      const out=await previewOf(batch,grant);
      assert.deepEqual(out.duplicates,expected,label); assert.deepEqual(statementPreview(out,batch),out,label);
      assert.ok(/kể cả 1 dòng nghi trùng/.test(out.line),label);
      assert.equal(JSON.stringify(out).includes(prior.code),expected===shownDup,label);
    }
    // Chính người gửi lập phiếu cũ ⇒ luôn thấy mã / ngày, kể cả khi không có quyền xem.
    await db.query("UPDATE public.fixture_acl SET allowed=false WHERE permission='income_expenses.view'");
    await db.query('UPDATE public.income_expenses SET user_id=$2 WHERE id=$1',[prior.id,USER]);
    assert.deepEqual((await previewOf(batch,grant)).duplicates,shownDup);
    await db.exec('ROLLBACK TO SAVEPOINT hidden');
    const found=await previewOf(batch,grant);
    assert.deepEqual(found.duplicates,[{sourceRow:4,code:prior.code,voucherDate:prior.d}]);
    assert.deepEqual(statementPreview(found,batch),found);
    assert.ok(!JSON.stringify(found).includes(STRANGER),'không lộ người lập');
    assert.equal((await row(orderId)).confirm_required,true,'lệnh đúng mẫu gặp nghi trùng chuyển sang chờ xác nhận');
    assert.equal((await examine()).rows.length,1,'không «ok» thì không ghi');
    // Tập nghi trùng đổi sau «ok» (phiếu cũ bị huỷ) ⇒ ảnh chụp lệch, mã mới, không ghi.
    await db.exec('SAVEPOINT changed');
    await shown(orderId); assert.deepEqual(await consent(orderId),{orderId});
    await db.query("UPDATE public.income_expenses SET approval_status='CANCELLED' WHERE id=$1",[prior.id]);
    const redo=await previewOf(batch,grant);
    assert.deepEqual(redo.duplicates,[]); assert.notEqual(codeOf(redo.line),codeOf(found.line)); assert.equal((await examine()).rows.length,1);
    await db.exec('ROLLBACK TO SAVEPOINT changed');
    await shown(orderId); assert.deepEqual(await consent(orderId),{orderId});
    const written=await apply(batch,grant); assert.equal(written.kind,'applied',JSON.stringify(written));
    assert.deepEqual(written.result.vouchers.map(v=>v.sourceRow),[1,2,3,4,5]);
    assert.equal(await consent(orderId),null); assert.deepEqual(await apply(batch,grant),written);
    assert.equal((await examine()).rows.length,6);
  });

  await task('lệnh chờ xác nhận: chỉ người gửi đã ghép, đúng khuôn tin chữ (0–10, khác neo); gửi lại cùng tin trả cùng lệnh; lệnh chưa ghi được làm mới, lệnh đã ghi thì không', async () => {
    const sent=await nowMs();
    for (const [label,custom] of [['người lạ',{sender:'999'}],['một ảnh',{images:[media[0]]}],
      ['tin chữ trùng neo',{messages:[{messageId:'bad-anchor',sentAt:sent}]}],['tin chữ lặp',{messages:[{messageId:'x1',sentAt:sent},{messageId:'x1',sentAt:sent}]}],
      ['tin chữ quá xa',{messages:[{messageId:'x2',sentAt:sent-400000}]}],['khoá lạ trong tin chữ',{messages:[{messageId:'x3',sentAt:sent,text:'a'}]}],
      ['quá mười tin chữ',{messages:Array.from({length:11},(_,i)=>({messageId:'y'+i,sentAt:sent}))}],
      ['chữ rỗng',{text:'   '}],['chữ quá dài',{text:'a'.repeat(2001)}],['thế hệ khác',{generation:uid(511)}],['quá 5 phút',{sent:sent-400000}]]) {
      const message=label==='tin chữ trùng neo'?'bad-anchor':'bad-'+label.length;
      assert.equal(await draft(message,custom),null,label);
    }
    // N1: chữ chỉ là chú thích trên chính khung neo ⇒ không còn tin chữ nào khác neo, vẫn là lệnh chờ xác nhận.
    const {orderId:captionOnly}=await draft('anchor-caption',{sent,messages:[],images:otherMedia('7'),text:'Lập phiếu chi theo 2 hình này, hạng mục điện lạnh'});
    assert.equal((await row(captionOnly)).confirm_required,true);
    const {orderId}=await draft('album-a',{sent});
    assert.deepEqual(await draft('album-a',{sent}),{orderId},'worker gửi lại đúng lệnh');
    assert.equal(await draft('album-a',{sent,text:'lập phiếu chi theo bảng kê khác'}),null,'cùng neo, chữ khác');
    // Lệnh chờ xác nhận của cùng cặp ảnh, chưa ghi, được làm mới khi có lệnh lỏng mới: xoá kế hoạch, bản xem trước, mã, tin xem trước, lời xác nhận.
    const p=build(orderId,1); const {grant}=await bind(p); await previewOf(p,grant);
    await shown(orderId); assert.deepEqual(await consent(orderId),{orderId});
    assert.deepEqual(await draft('album-b'),{orderId});
    const renewed=await row(orderId);
    assert.deepEqual([renewed.bound_params,renewed.preview_snapshot,renewed.preview_code,renewed.preview_message,renewed.consent_message,renewed.confirm_required],
      [null,null,null,null,null,true]);
    const fresh=await bind(p); assert.notEqual(fresh.grant,grant); await install(orderId);
    await previewOf(p,fresh.grant); await shown(orderId); assert.deepEqual(await consent(orderId),{orderId});
    const written=await apply(p,fresh.grant); assert.equal(written.kind,'applied');
    assert.deepEqual(await draft('album-c'),{orderId}); const kept=await row(orderId);
    assert.ok(kept.bound_params!==null && kept.grant_key===fresh.grant && kept.consent_message!==null,'lệnh đã có biên nhận không bị làm mới');
    assert.deepEqual(await apply(p,fresh.grant),written);
    // Lệnh đúng mẫu (cặp ảnh khác) gặp chữ lỏng mới trước khi ghi ⇒ chờ xác nhận.
    const {orderId:direct}=await order('direct-x',{images:otherMedia('e')}); assert.equal((await row(direct)).confirm_required,false);
    assert.deepEqual(await draft('album-x',{images:otherMedia('e')}),{orderId:direct}); assert.equal((await row(direct)).confirm_required,true);
  });

  await task('TC14 + Nit 2: ngày lập / kỳ đã nói — phủ định trong cùng mệnh đề, "ký" không phải kỳ, 29/02 không lùi năm nhuận, lùi quá 12 tháng bị từ chối', async () => {
    const day=await days();
    const said=(text,date,period)=>db.query('SELECT app_private.hermes_statement_date_said_v1($1,$2::date,$3) ok',[text,date,period]).then(r=>r.rows[0].ok);
    const [y,m,d]=day.m2d.split('-'); const dm=`${d}/${m}`, D=day.m2d, P=day.m2;
    const [, ym, yd]=day.yesterday.split('-'); const ydm=`${yd}/${ym}`;
    const [oy, om, od]=day.old.split('-');
    const cases=[
      // Các ca của thân Đợt 2 (expense-statement-sql.test.mjs) giữ nguyên kết quả.
      [`ngày lập ${dm}`,D,null,true],[`Lập phiếu theo bảng kê, ngày lập ${dm}.`,D,null,true],[`NGÀY LẬP ${dm}/${y}`,D,null,true],
      [`ngay lap ${+d}-${+m}-${y%100}`,D,null,true],[`ngày lập mùng ${+d} tháng ${+m}`,D,null,true],[`lập ngày ${+d} tháng ${+m} năm ${y}`,D,null,true],
      [`Tạo phiếu chi, ngày phiếu: ${d}.${m}`,D,null,true],[`ngày lập phiếu ${dm}`,D,null,true],[`lập phiếu ngày ${dm}`,D,null,true],[`ngày chi ${dm}`,D,null,true],
      [`ngày hạch toán ${dm}`,D,null,true],[`ngày ghi sổ ${dm}`,D,null,true],[`ghi sổ ngày ${dm}`,D,null,true],[`ghi ngày ${dm}`,D,null,true],
      [`lấy ngày ${dm}, gắn cả hai ảnh`,D,null,true],[`ngày lập là ${dm}`,D,null,true],['ngày lập hôm qua',day.yesterday,null,true],
      ['Lập ngày hôm nay',day.today,null,true],['ghi ngày hôm kia',day.before,null,true],
      ...(day.tomorrowdm==='29/02'?[]:[[`ngày lập ${day.tomorrowdm}`,day.tomorrowlast,null,true]]),
      [`Vệ sinh máy lạnh ngày ${dm}`,D,null,false],[`phòng ${dm} toà A`,D,null,false],[`Lập phiếu theo bảng kê, ngày ${dm}`,D,null,false],[dm,D,null,false],
      [`ngày lập ${dm}/${+y-1}`,D,null,false],[`ngày lập ${dm}`,day.m2next,null,false],[`ngày lập ${dm}, ngày lập ${day.m2next.slice(8)}/${m}`,D,null,false],
      ['ngày lập 500.000đ',D,null,false],[`ngày lập PC${y.slice(2)}${m}001`,D,null,false],['ký 12 phiếu chi',D,null,false],['lập ngay 3 phiếu chi',D,null,false],
      ['lập với ngày hôm qua',day.yesterday,null,false],['lập ngày hôm qua',day.today,null,false],[`ngày lập ${day.tomorrowdm}`,day.tomorrow,null,false],
      ['ngày lập 31/02',D,null,false],[directText,day.today,null,false],[null,day.today,null,false],
      [`kỳ tháng ${+m}`,null,P,true],[`Lập theo bảng kê, kỳ tháng ${m},`,null,P,true],[`KỲ THÁNG ${+m}/${y}`,null,P,true],[`ky thang ${+m} nam ${y}`,null,P,true],
      [`tính vào tháng ${+m}`,null,P,true],[`ghi vào tháng ${m}`,null,P,true],[`thuộc tháng ${+m}`,null,P,true],[`kỳ ${m}/${y}`,null,P,true],
      ['tính vào tháng này',null,day.m0,true],['kỳ tháng trước',null,day.m1,true],[`ngày lập ${dm}, kỳ tháng ${+m}`,D,P,true],
      [`T${m}`,null,P,false],[`P.T${+m} toà A`,null,P,false],[`ký ${+m} phiếu chi`,null,P,false],[`tháng ${+m}`,null,P,false],[`${m}/${y}`,null,P,false],
      [`kỳ tháng ${m}/${+y-1}`,null,P,false],[`kỳ ${m}/${y.slice(2)}`,null,P,false],['tháng này',null,day.m0,false],[`kỳ tháng ${+day.next.slice(5)}`,null,day.next,false],
      ['không nói tháng',null,P,false],[`ngày lập ${dm}`,D,P,false],
      // 05/12/2026 (Đợt 3): phủ định / hoãn trong cùng mệnh đề không tính; "đúng" không phải "đừng"; mệnh đề khác vẫn tính.
      [`không lập ngày ${dm}, lập hôm nay`,D,null,false],[`không lập ngày ${dm}, lập hôm nay`,day.today,null,false],[`đừng ghi ngày ${dm}`,D,null,false],
      [`ĐỪNG GHI NGÀY ${dm}`,D,null,false],[`ko lập ngày ${dm} nhé, ngày lập ${ydm}`,day.yesterday,null,true],[`không phải ngày lập ${dm}`,D,null,false],
      [`chưa lấy ngày ${dm}`,D,null,false],[`k cần ghi ngày ${dm}`,D,null,false],[`ghi đúng ngày lập ${dm}`,D,null,true],[`không, ngày lập ${dm}`,D,null,true],
      [`chưa tính vào tháng ${+m}`,null,P,false],[`không thuộc tháng ${+m}`,null,P,false],[`không phải kỳ tháng ${+m}`,null,P,false],
      // Nit 2: sáu câu của review và các dạng phủ định khác trong cùng mệnh đề.
      [`không nên ghi ngày ${dm}`,D,null,false],[`không phải là ngày lập ${dm}`,D,null,false],[`đâu phải ngày lập ${dm}`,D,null,false],
      [`chả lập ngày ${dm}`,D,null,false],[`khỏi ghi ngày ${dm}`,D,null,false],[`không bao giờ lập ngày ${dm}`,D,null,false],
      [`chẳng ghi ngày ${dm}`,D,null,false],[`chớ lập ngày ${dm}`,D,null,false],[`Hông lấy ngày ${dm}`,D,null,false],[`hok tính vào tháng ${+m}`,null,P,false],
      [`bảng kê này không cần hỏi lại, ngày lập ${dm}`,D,null,true],[`lập phiếu chi theo bảng kê\nngày lập ${dm}`,D,null,true],
      [`ngày lập ${dm}. Không ghi kỳ`,D,null,true],[`đầu tháng ghi ngày ${dm}`,D,null,true],[`khói bụi, ngày lập ${dm}`,D,null,true],
      // "ký" (ký tên) không phải "kỳ".
      [`ký tháng ${+m} rồi`,null,P,false],[`KÝ THÁNG ${+m}`,null,P,false],[`Ký tháng ${+m}, kỳ tháng ${+m}`,null,P,true],
      // Không ghi năm: năm gần nhất không ở tương lai, ngày không có trong năm đó không tính (không lùi về năm nhuận).
      ...(+day.leap.slice(0,4)<+day.today.slice(0,4)-1?[['ngày lập 29/02',day.leap,null,false]]:[]),['ngày lập 30/02',D,null,false],
      // Lùi quá 12 tháng (giờ Việt Nam) không tính dù câu có nói.
      [`ngày lập ${od}/${om}/${oy}`,day.old,null,false],[`kỳ tháng ${+om}/${oy}`,null,day.oldm,false]];
    const wrong=[];
    for (const [text,date,period,ok] of cases) if (await said(text,date,period)!==ok) wrong.push(`${text} | ${date} | ${period} ⇒ ${!ok}`);
    assert.deepEqual(wrong,[]);
    // Bind: lùi quá 12 tháng báo why='too_old' (câu riêng của broker), kể cả khi tin lệnh nói đúng ngày / kỳ đó.
    const refused=(field,why)=>({outcome:'rejected',reason:'invalid_params',facts:{field,why}});
    const {orderId}=await draft('album-old',{text:`lập phiếu chi theo bảng kê, ngày lập ${od}/${om}/${oy}, kỳ tháng ${+om}/${oy}`});
    const p=build(orderId,2);
    const tooOld=await bind({...p,voucherDate:day.old}); assert.deepEqual(tooOld,refused('voucherDate','too_old'));
    assert.match(rejectedDetail('invalid_params',undefined,actionFacts('invalid_params',tooOld.facts)),/^Ngày lập chung \(voucherDate\) lùi quá 12 tháng/);
    assert.deepEqual(await bind({...p,period:day.oldm}),refused('period','too_old'));
    // Lệnh chờ xác nhận được gắn lại kế hoạch khác; ngày đã nói trong chữ lỏng áp làm ngày chung; kỳ hiện trong dòng xác nhận.
    const {orderId:said2}=await draft('album-said',{text:`làm phiếu chi bảng kê tháng này giúp anh, ngày lập ${ydm}, kỳ tháng ${+day.m0.slice(5)}`,images:otherMedia('f')});
    const q={...build(said2,1),photos:otherPhotos('f')};
    assert.deepEqual(await bind({...q,voucherDate:day.today}),refused('voucherDate','not_said'));
    const g=await bind({...q,voucherDate:day.yesterday,period:day.m0}); assert.match(g.grant,/^[0-9a-f]{64}$/);
    const out=await previewOf({...q,voucherDate:day.yesterday,period:day.m0},g.grant); assert.equal(out.voucherDate,day.yesterday);
    assert.equal(LINE.exec(out.line)?.[4],day.m0.slice(5)+'/'+day.m0.slice(0,4),out.line);
    const g2=await bind(q); assert.notEqual(g2.grant,g.grant,'lệnh chờ xác nhận gắn lại kế hoạch khác');
    const plain=await previewOf(q,g2.grant);
    assert.equal(plain.voucherDate,day.today,'không nói ngày ⇒ hôm nay, vẫn hiện rõ trong bản xem trước');
    assert.equal(LINE.exec(plain.line)?.[3],dmy(day.today));
  });

  await task('TC14: dữ kiện khoá nêu today=locked khi hôm nay dính BẤT KỲ khoá nào (sổ chốt tới hôm nay dù dòng bị khoá lợi nhuận tháng cũ)', async () => {
    const day=await days();
    await db.query('INSERT INTO public.profit_monthly VALUES($1,$2::date,now())',[BUILDING,day.m2+'-01']);
    const cashbook=(await db.query('SELECT id FROM public.accounts WHERE organization_id=$1 ORDER BY id LIMIT 1',[ORG])).rows[0].id;
    const facts=async date=>(await db.query("SELECT app_private.hermes_expense_lock_facts_v1($1::jsonb,NULL,'row',false) f",[JSON.stringify([{
      buildingId:BUILDING,buildingName:'Toà A',voucherDate:date,cashbookId:cashbook,cashbookName:'Tiền mặt',periodStart:date,periodEnd:date}])])).rows[0].f;
    const before=await facts(day.m2d);
    assert.deepEqual([before.lock,before.today],['profit',undefined],'hôm nay chưa dính khoá nào');
    assert.match(rejectedDetail('period_locked',undefined,actionFacts('period_locked',before)),/lập lại với ngày hôm nay/);
    await db.query("INSERT INTO app_private.cashbook_closures(cashbook_id,closed_through) VALUES($1,(now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date)",[cashbook]);
    const after=await facts(day.m2d);
    assert.deepEqual([after.lock,after.today],['profit','locked'],'dòng bị khoá lợi nhuận, hôm nay dính khoá sổ');
    const detail=rejectedDetail('period_locked',undefined,actionFacts('period_locked',after));
    assert.ok(!detail.includes('lập lại với ngày hôm nay'),detail); assert.match(detail,/Ngày hôm nay cũng đang bị khoá\./);
  });

  // ===== Đợt 4 (20261205153000_hermes_statement_income_v1): dòng thu hồi của bảng kê thành phiếu THU trong cùng lệnh, sau bản xem trước + «ok».
  const seedIncome = () => db.exec(seedIncomeSql);
  const incomeVouchers = () => db.query("SELECT id,user_id FROM public.income_expenses WHERE code LIKE 'PT2610%' ORDER BY code");
  const headers = ids => db.query(`SELECT ie.id::text id,ie.type,ie.account_id::text account,ie.voucher_date::text d,ie.attachments,ie.contract_id,ie.tenant_id,
      ie.building_id::text building,ie.room_id::text room,ie.approval_status,ie.posting_status,ie.total_amount::float8 amount,ie.name,ie.user_id::text actor,
      (SELECT array_agg(it.income_expense_type_id::text ORDER BY it.id) FROM public.income_expense_items it WHERE it.income_expense_id=ie.id) types
    FROM public.income_expenses ie WHERE ie.id=ANY($1::uuid[]) ORDER BY ie.code`, [ids]).then(r => r.rows);
  const counts = async () => [(await examine()).rows.length, (await incomeVouchers()).rows.length];
  // Toà B vào phạm vi của người gửi (phân công + phạm vi công ty), như ca toà ảo của expense-write-sql.test.mjs.
  const openOtherBuilding = async () => {
    await db.query('INSERT INTO public.fixture_staff_assignments VALUES($1,$2)', [USER, OTHER_BUILDING]);
    await db.query("UPDATE public.authorization_scopes SET scope_type='ORGANIZATION',building_id=NULL WHERE organization_id=$1 AND scope_type='BUILDING'", [ORG]);
  };

  await task('Đợt 4 TC2 + TC3 + TC4: dòng thu hồi ⇒ LUÔN bản xem trước (cả lệnh đúng mẫu) tách chi / thu / thực trả kèm hạng mục và sổ; chưa «ok» không ghi gì; «ok» thật ghi đúng một lần phiếu chi và phiếu thu, cùng sổ / ngày lập / hai ảnh', async () => {
    await seedIncome(); const day=await days();
    const {orderId}=await order('inc-direct'); assert.equal((await row(orderId)).confirm_required,false,'lệnh đúng mẫu');
    const p=withIncomes(build(orderId,3),[recovered(4)]);
    const {grant}=await bind(p); await install(orderId);
    const first=await previewOf(p,grant);
    assert.equal((await row(orderId)).confirm_required,true,'có dòng thu hồi ⇒ lệnh đúng mẫu chuyển hẳn sang chờ xác nhận');
    assert.deepEqual(statementPreview(first,p),first,'khuôn bản xem trước + dòng xác nhận khớp đúng bộ kiểm của broker');
    assert.deepEqual([first.voucherCount,first.voucherDate,first.incomeTotal,first.incomeMode,first.duplicates],[3,day.today,20000,'create',[]]);
    assert.deepEqual(first.totals,{count:3,expense:90003,offset:-20000,paid:70003});
    const cashbook=first.rows[0].cashbook; assert.ok(first.rows.every(r=>r.cashbook===cashbook));
    assert.deepEqual(first.incomes,[{sourceRow:4,amount:20000,building:'Toà A',room:'P101',content:'thợ mua lại máy giặt hư',category:'Bán đồ cũ',cashbook}]);
    const parts=INCOME_LINE.exec(first.line); assert.ok(parts,first.line);
    assert.deepEqual(parts.slice(1,10),['3','90.003','1','20.000','70.003',dmy(day.today),undefined,undefined,undefined]);
    // Tin xem trước broker dựng (mô hình gửi nguyên văn): phiếu chi / phiếu thu / thực trả tách riêng; worker nhận đúng dòng xác nhận ở cuối.
    const text=statementPreviewText(first);
    assert.match(text,/^Xem trước bảng kê — CHƯA lập phiếu nào\.\nPhiếu chi: 3 phiếu, tổng 90\.003 đ\.\n- Dòng 1: /);
    assert.ok(text.includes('\nPhiếu thu cho khoản thu hồi: 1 phiếu, tổng 20.000 đ.\n- Dòng 4: thợ mua lại máy giặt hư · 20.000 đ · Toà A / phòng P101 · hạng mục Bán đồ cũ · sổ '+cashbook+'\n'),text);
    assert.ok(text.includes(`\nThực trả: 70.003 đ. Ngày lập: ${dmy(day.today)}.\n`),text);
    assert.equal(statementPreviewLine(text),first.line);
    // Chưa có «ok»: gọi lại bao nhiêu lần cũng chỉ là bản xem trước cùng mã; không phiếu chi / phiếu thu nào.
    for (let i=0;i<2;i+=1) assert.deepEqual(await previewOf(p,grant),first);
    assert.deepEqual(await counts(),[0,0]);
    await shown(orderId); assert.deepEqual(await consent(orderId),{orderId});
    const written=await apply(p,grant); assert.equal(written.kind,'applied',JSON.stringify(written));
    assert.deepEqual([written.result.voucherCount,written.result.incomeMode],[3,'create']);
    assert.equal(statementReceipt(written.result,p).incomeVouchers.length,1,'bộ kiểm biên nhận của broker nhận đúng khuôn');
    assert.deepEqual(written.result.incomeVouchers.map(v=>[v.sourceRow,v.amount,v.building,v.approvalStatus,v.postingStatus,v.photoCount]),[[4,20000,'Toà A','APPROVED','POSTED',2]]);
    assert.match(written.result.incomeVouchers[0].code,/^PT2610/);
    const all=await headers([...written.result.vouchers,...written.result.incomeVouchers].map(v=>v.voucherId));
    const income=all.filter(r=>r.type==='INCOME'), expense=all.filter(r=>r.type==='EXPENSE');
    assert.deepEqual([expense.length,income.length],[3,1]);
    assert.deepEqual([income[0].building,income[0].room,income[0].amount,income[0].name,income[0].types,income[0].contract_id,income[0].tenant_id,income[0].actor,income[0].d],
      [BUILDING,ROOM,20000,'thợ mua lại máy giặt hư',[SCRAP],null,null,USER,day.today]);
    assert.ok(expense.every(r=>r.account===income[0].account && r.d===income[0].d && JSON.stringify(r.attachments)===JSON.stringify(income[0].attachments)),JSON.stringify(all));
    assert.equal(income[0].attachments.length,2);
    // «ok» lặp lại / gọi lại sau khi ghi: không nhận, chỉ phát lại biên nhận; không phiếu nào thêm.
    assert.equal(await consent(orderId),null); assert.deepEqual(await apply(p,grant),written);
    assert.deepEqual(await counts(),[3,1]);
  });

  await task('Đợt 4 TC5: tổng thu hồi lệch −offset / thực trả lệch / số dòng trùng hay lùi / quá 30 dòng cả hai loại / ô lạ (sổ, ngày, người nộp, xác nhận…) ⇒ bind từ chối trước bản xem trước', async () => {
    const {orderId}=await draft('inc-bad'); const p=withIncomes(build(orderId,3),[recovered(4)]);
    const {buildingName,...noBuilding}=recovered(4); assert.ok(buildingName);
    const bad=[['tổng thu hồi khác −offset',{...p,totals:{...p.totals,offset:-19999,paid:p.totals.expense-19999}}],
      ['offset 0 mà có dòng thu hồi',{...p,totals:{...p.totals,offset:0,paid:p.totals.expense}}],
      ['thực trả lệch',{...p,totals:{...p.totals,paid:p.totals.paid+1}}],
      ['trùng số dòng chi',withIncomes(build(orderId,3),[recovered(3)])],
      ['số dòng thu hồi lùi',withIncomes(build(orderId,3),[recovered(6),recovered(5)])],
      ['số dòng thu hồi lặp',withIncomes(build(orderId,3),[recovered(5),recovered(5)])],
      ['mảng rỗng',{...p,incomes:[]}],['mảng rỗng, bảng không có khoản thu hồi',withIncomes(build(orderId,3),[])],
      ['không phải mảng',{...p,incomes:recovered(4)}],['null',{...p,incomes:null}],
      ['31 dòng cả hai loại',withIncomes(build(orderId,29),[recovered(30,{amount:1}),recovered(31,{amount:1})])],
      // Review #588 Nit 2 (ca R5): thu hồi lớn hơn chi (thực trả âm) — bot giữ từ chối (chờ chủ chốt), connector nói đúng lý do trước khi tới đây.
      ['thu hồi lớn hơn chi (thực trả âm)',withIncomes(build(orderId,1),[recovered(2,{amount:30001})])],
      ['thu hồi lớn hơn chi, hai dòng',withIncomes(build(orderId,1),[recovered(2,{amount:20000}),recovered(3,{amount:10001})])],
      ['tiền 0',withIncomes(build(orderId,3),[recovered(4,{amount:0})])],['tiền lẻ',withIncomes(build(orderId,3),[recovered(4,{amount:1.5})])],
      ['tiền là chữ',{...p,incomes:[recovered(4,{amount:'20000'})]}],['nội dung rỗng',{...p,incomes:[recovered(4,{content:'  '})]}],
      ['không có toà',{...p,incomes:[noBuilding]}],['dòng không phải object',{...p,incomes:['dòng 4']}],
      ...['cashbook','payee','voucherDate','period','typeId','type','incomeExpenseType','confirmed','buildingId','note'].map(k=>[`ô ${k}`,{...p,incomes:[{...recovered(4),[k]:k==='confirmed'?true:'x'}]}])];
    for (const [label,plan] of bad) assert.deepEqual(await bind(plan),{outcome:'rejected',reason:'invalid_params'},label);
    const state=await row(orderId); assert.deepEqual([state.bound_params,state.preview_code],[null,null]);
    // Kế hoạch đúng (kể cả 30 dòng cả hai loại, thu hồi đúng bằng chi ⇒ thực trả 0) vẫn gắn được.
    assert.match((await bind(withIncomes(build(orderId,29),[recovered(30,{amount:1})]))).grant,/^[0-9a-f]{64}$/);
    const even=withIncomes(build(orderId,1),[recovered(2,{amount:30000})]); assert.equal(even.totals.paid,0);
    assert.match((await bind(even)).grant,/^[0-9a-f]{64}$/);
    assert.match((await bind(p)).grant,/^[0-9a-f]{64}$/);
    assert.deepEqual(await counts(),[0,0]);
  });

  await task('Đợt 4 TC6: hạng mục THU — đúng MỘT hạng mục khớp cụm "hay nói" ⇒ dùng; không / nhiều khớp ⇒ hỏi trong các hạng mục THU dùng được; hạng mục luồng hệ thống / cọc / ẩn / phí / công ty khác / CHI ⇒ không bao giờ', async () => {
    await seedIncome();
    const {orderId}=await draft('inc-cat');
    const outcome=async extra=>{ const p=withIncomes(build(orderId,2),[recovered(3,extra)]); const {grant}=await bind(p); return [await apply(p,grant),p]; };
    // Không nêu hạng mục, nội dung khớp cụm của ĐÚNG MỘT hạng mục (khoá cứng 'rule' của gợi ý dùng chung) ⇒ dùng, không hỏi.
    let [out,p]=await outcome({}); assert.equal(out.kind,'preview',JSON.stringify(out)); assert.equal(out.preview.incomes[0].category,'Bán đồ cũ');
    assert.deepEqual(statementPreview(out.preview,p),out.preview);
    // Nêu đúng tên (khác hoa / dấu) ⇒ dùng.
    [out]=await outcome({category:'thu khac',content:'khoản lạ không rõ'}); assert.equal(out.preview?.incomes[0].category,'Thu khác',JSON.stringify(out));
    [out]=await outcome({category:'Bán phế liệu',content:'khoản lạ không rõ'}); assert.equal(out.preview?.incomes[0].category,'Bán phế liệu',JSON.stringify(out));
    // Nêu một phần tên ⇒ hỏi lại tên đầy đủ (như dòng chi), không tự đổi chữ người gửi.
    [out]=await outcome({category:'phế liệu'});
    assert.deepEqual([out.kind,out.field,out.why,out.item,out.candidates],['needs_input','category','ambiguous',3,[{name:'Bán phế liệu'}]],JSON.stringify(out));
    const asks=[['không khớp cụm nào',{content:'khoản lạ không rõ'},'unspecified'],['hai hạng mục cùng cụm',{content:'thu lại máy lạnh cũ'},'unspecified'],
      ['nêu tên mơ hồ',{category:'bán'},'ambiguous'],['nêu tên không có',{category:'Thu nhập lạ'},'not_visible'],
      // Nội dung trúng cụm của hạng mục bị loại (gợi ý dùng chung chọn nó, kể cả khoá cứng) ⇒ không dùng, hỏi.
      ...['khách đặt trước phòng','thu sửa xe hư','thu hộ khách hàng','khoản điện kế','khoản chuyển sổ','khoản quản lý toà','thưởng khách quen',
        'khoản ẩn tay','khoản ẩn nhanh','khoản hạn chế','khoản lưu trữ','khoản hệ thống'].map(content=>[`cụm của hạng mục bị loại: ${content}`,{content},'unspecified']),
      // Nêu đúng tên hạng mục bị loại / của công ty khác / hạng mục CHI ⇒ không thấy, hỏi.
      ...INCOME_TYPES.filter(([, , name])=>!USABLE_INCOME.includes(name)).map(([, , name])=>[`nêu tên bị loại: ${name}`,{category:name,content:'khoản lạ không rõ'},'not_visible']),
      ['nêu tên hạng mục CHI',{category:'Sửa chữa',content:'khoản lạ không rõ'},'not_visible']];
    for (const [label,extra,why] of asks) {
      [out]=await outcome(extra);
      assert.deepEqual([out.kind,out.reason,out.field,out.why,out.item],['needs_input','name_unresolved','category',why,3],label+' '+JSON.stringify(out));
      assert.ok(out.candidates.length>0 && out.candidates.every(c=>USABLE_INCOME.includes(c.name)),label+' '+JSON.stringify(out.candidates));
    }
    // Tên nêu khớp nhiều hạng mục ⇒ hỏi với ĐỦ các hạng mục khớp (không tự lấy hạng mục đầu).
    [out]=await outcome({category:'bán'});
    assert.deepEqual(out.candidates.map(c=>c.name),USABLE_INCOME.filter(name=>name.startsWith('Bán')),JSON.stringify(out));
    assert.equal(USABLE_INCOME.filter(name=>name.startsWith('Bán')).length,2);
    // Gợi ý dùng chung chỉ TRÙNG CHỮ tên (không khoá cứng) ⇒ không tự dùng; hạng mục được gợi ý đứng đầu danh sách hỏi.
    [out]=await outcome({content:'bán phế liệu sắt vụn'});
    assert.deepEqual([out.kind,out.why,out.candidates?.[0]?.name],['needs_input','unspecified','Bán phế liệu'],JSON.stringify(out));
    assert.deepEqual(await counts(),[0,0]);
    // Không nêu, không khớp ⇒ ứng viên là MỌI hạng mục THU dùng được (≤ 8), theo thứ tự hiển thị.
    [out]=await outcome({content:'khoản lạ không rõ'}); assert.deepEqual(out.candidates.map(c=>c.name),USABLE_INCOME);
    assert.equal(out.more,false);
  });

  await task('Đợt 4 TC6 (tập dùng được, RLS như production): người gửi chỉ có một phần số toà — tập bộ giải tự nhận / mời chọn chỉ lấy từ tập hàm DEFINER tính bằng đúng hàm kiểm của bước ghi (tập con của tập bước ghi nhận); hàm tập chỉ trả cho thành viên ACTIVE của đúng công ty', async () => {
    await seedIncome();
    // Tiền đề: dưới RLS người gửi KHÔNG thấy phiếu hệ thống PT-HT-01 ở toà B (chủ sở hữu thấy) — đúng điều kiện làm hai tập lệch ở vòng 1.
    assert.equal(await call("SELECT count(*)::int result FROM public.income_expenses WHERE code='PT-HT-01'",[]),0,'RLS áp vào vai người gửi');
    assert.equal(await call("SELECT count(*)::int result FROM public.income_expense_items WHERE income_expense_type_id=$1",[SYSTEM_USED]),0);
    assert.equal((await db.query("SELECT count(*)::int n FROM public.income_expenses WHERE code='PT-HT-01'")).rows[0].n,1);
    await db.exec('GRANT USAGE ON SCHEMA app_private TO authenticated'); // chỉ trong ca này (lùi cùng ca) để gọi thẳng bộ giải / hàm tập
    const nameOf=async ids=>(await db.query('SELECT name FROM public.income_expense_types WHERE id=ANY($1::uuid[]) ORDER BY sort_order',[ids])).rows.map(r=>r.name);
    const usable=await call('SELECT app_private.hermes_statement_income_types_v1($1) result',[ORG]);
    const okNames=(await db.query(`SELECT t.name FROM public.income_expense_types t WHERE t.organization_id=$1
      AND app_private.hermes_statement_income_category_ok_v1($1,t.id) ORDER BY t.sort_order`,[ORG])).rows.map(r=>r.name);
    assert.deepEqual(okNames,USABLE_INCOME);
    assert.deepEqual(await nameOf(usable),okNames,'hàm tập (vai người gửi, dưới RLS) = đúng tập hàm kiểm của bước ghi');
    const resolve=(p_usable,content='zzz không khớp gì',org=ORG)=>call('SELECT app_private.hermes_statement_income_resolve_v1($1,$2::uuid[],$3,$4,$5::uuid[]) result',
      [org,[BUILDING],{status:'resolved',resolved:{items:[{}]}},[{sourceRow:2,buildingName:'toa a',amount:1,content}],p_usable]);
    const resolved=await resolve(usable);
    const pick=resolved.resolved.incomes[0].pick;
    assert.deepEqual([pick.field,pick.why,pick.more],['category','unspecified',false],JSON.stringify(resolved));
    assert.deepEqual(pick.candidates.map(c=>c.name),okNames,'tập mời chọn của bộ giải ⊆ (ở đây =) tập bước ghi nhận');
    // Cụm "hay nói" của hạng mục đã gắn phiếu hệ thống ở toà B (khoá cứng 'rule') ⇒ bộ giải không tự nhận, chỉ hỏi trong tập dùng được.
    const auto=(await resolve(usable,'thu hộ khách hàng')).resolved.incomes[0];
    assert.deepEqual([auto.typeId,auto.pick?.candidates?.map(c=>c.name)],[undefined,okNames],JSON.stringify(auto));
    // Bộ giải chỉ lọc thêm công ty và loại THU trên tập được truyền: id công ty khác / hạng mục CHI bị bỏ; không có tập ⇒ không ứng viên nào.
    const forged=(await resolve([FOREIGN_INCOME,CATEGORY,...usable])).resolved.incomes[0].pick.candidates.map(c=>c.name);
    assert.deepEqual(forged,okNames);
    assert.deepEqual((await resolve(null)).resolved.incomes[0].pick.candidates,[]);
    // Hàm tập không thành kênh dò công ty khác: công ty người gọi không là thành viên, thành viên không ACTIVE, công ty NULL ⇒ rỗng.
    assert.deepEqual(await call('SELECT app_private.hermes_statement_income_types_v1($1) result',[FOREIGN]),[]);
    assert.deepEqual(await call('SELECT app_private.hermes_statement_income_types_v1($1) result',[null]),[]);
    assert.deepEqual(await call('SELECT app_private.hermes_statement_income_types_v1($1) result',[ORG],{actor:STRANGER}),[]);
    assert.ok((await db.query("SELECT count(*)::int n FROM public.organization_memberships WHERE user_id=$1 AND organization_id=$2 AND status='ACTIVE'",[USER,ORG])).rows[0].n>0);
    await db.query("UPDATE public.organization_memberships SET status='SUSPENDED' WHERE user_id=$1 AND organization_id=$2",[USER,ORG]);
    assert.deepEqual(await call('SELECT app_private.hermes_statement_income_types_v1($1) result',[ORG]),[]);
    await db.query("UPDATE public.organization_memberships SET status='ACTIVE' WHERE user_id=$1 AND organization_id=$2",[USER,ORG]);
    const ok=(org,id)=>db.query('SELECT app_private.hermes_statement_income_category_ok_v1($1,$2) ok',[org,id]).then(r=>r.rows[0].ok);
    assert.equal(await ok(ORG,FOREIGN_INCOME),false,'hạng mục của công ty khác'); assert.equal(await ok(FOREIGN,FOREIGN_INCOME),true,'đúng công ty của nó thì dùng được');
    assert.equal(await ok(ORG,CATEGORY),false,'hạng mục CHI'); assert.equal(await ok(ORG,null),false);
    // Hạng mục THU không bao giờ qua kiểm hạng mục của phiếu CHI (expense.create, bảng kê phiếu chi).
    for (const id of [SCRAP,OTHER_INCOME,SCRAP2]) {
      assert.equal((await db.query('SELECT app_private.hermes_expense_category_ok_v1($1,$2) ok',[ORG,id])).rows[0].ok,false,id);
    }
    // Bộ giải chỉ chạy dưới vai người dùng (authenticated), không chạy dưới vai chủ sở hữu / dịch vụ.
    await assert.rejects(call('SELECT app_private.hermes_statement_income_resolve_v1($1,$2::uuid[],$3,$4,$5::uuid[]) result',
      [ORG,[BUILDING],{status:'resolved',resolved:{items:[{}]}},[{sourceRow:2,buildingName:'toa a',amount:1,content:'x'}],usable],{role:'postgres'}),error=>error.code==='42501');
  });

  await task('Đợt 4 N1 (review #588, RLS như production): hạng mục đã gắn phiếu hệ thống ở toà ngoài phạm vi người gửi ⇒ không nhận tên, không tự chọn, không mời chọn; bước ghi gặp hạng mục không qua hàm kiểm ⇒ hỏi lại đúng dòng thu hồi với ứng viên đã lọc, không từ chối trống', async () => {
    await seedIncome();
    const {orderId}=await draft('inc-n1');
    const outcome=async rows=>{ const p=withIncomes(build(orderId,2),rows); const {grant}=await bind(p); return apply(p,grant); };
    const usableAsk=(out,why,wanted,item=3)=>{
      assert.deepEqual([out.kind,out.reason,out.field,out.why,out.wanted,out.item],['needs_input','name_unresolved','category',why,wanted,item],JSON.stringify(out));
      assert.ok(out.candidates.length>0 && out.candidates.every(c=>USABLE_INCOME.includes(c.name)),JSON.stringify(out.candidates));
    };
    // Ca R1 của review: vòng 1 bộ giải (dưới RLS) nhận / tự chọn 'Thu hộ khách' rồi bước ghi từ chối not_allowed không dòng, không ứng viên.
    usableAsk(await outcome([recovered(3,{category:'Thu hộ khách',content:'khoản lạ không rõ'})]),'not_visible','Thu hộ khách');
    usableAsk(await outcome([recovered(3,{content:'thu hộ khách hàng'})]),'unspecified','');
    const listed=await outcome([recovered(3,{content:'khoản lạ không rõ'})]);
    assert.deepEqual(listed.candidates.map(c=>c.name),USABLE_INCOME,'danh sách mời chọn không chứa hạng mục bước ghi sẽ từ chối');
    // Phòng thủ ở bước ghi (khi tập của vỏ / bộ giải lệch tập bước ghi, vd hàm tập đổi): hàm tập giả trả MỌI hạng mục THU của công ty (cùng OID
    // nên vỏ gọi bản giả) ⇒ bộ giải nhận / tự chọn / mời chọn hạng mục bị loại; bước ghi lọc qua hàm kiểm và hỏi lại, item = số dòng chi + k.
    await db.exec('SAVEPOINT loose_types');
    await db.exec(`CREATE OR REPLACE FUNCTION app_private.hermes_statement_income_types_v1(p_org uuid) RETURNS uuid[] LANGUAGE sql STABLE SECURITY DEFINER
      SET search_path=pg_catalog,public,app_private AS $f$ SELECT array_agg(t.id ORDER BY t.id) FROM public.income_expense_types t
        WHERE t.organization_id=p_org AND lower(t.type)='income' $f$`);
    usableAsk(await outcome([recovered(3,{category:'Thu hộ khách',content:'khoản lạ không rõ'})]),'not_visible','Thu hộ khách');
    const autoPicked=await outcome([recovered(3,{content:'thu hộ khách hàng'})]);
    usableAsk(autoPicked,'unspecified','');
    assert.deepEqual(autoPicked.candidates.map(c=>c.name),USABLE_INCOME,'không còn ứng viên của bộ giải ⇒ các hạng mục dùng được');
    const filtered=await outcome([recovered(3,{content:'khoản lạ không rõ'})]);
    usableAsk(filtered,'unspecified','');
    assert.deepEqual([filtered.candidates.map(c=>c.name),filtered.more],[USABLE_INCOME,false],'ứng viên của bộ giải lọc qua hàm kiểm');
    usableAsk(await outcome([recovered(3),recovered(4,{category:'Thu hộ khách',content:'khoản lạ không rõ',amount:5000})]),'not_visible','Thu hộ khách',4);
    assert.deepEqual(await counts(),[0,0]);
    await db.exec('ROLLBACK TO SAVEPOINT loose_types');
    // Đối chứng: hạng mục dùng được vẫn qua bình thường.
    const fine=await outcome([recovered(3)]); assert.deepEqual([fine.kind,fine.preview?.incomes?.[0]?.category],['preview','Bán đồ cũ'],JSON.stringify(fine));
  });

  await task('Đợt 4 TC7: người gửi chưa có quyền lập phiếu thu ở sổ / toà ⇒ không chặn: bản xem trước, dòng xác nhận, biên nhận nói rõ «ok» chỉ lập phiếu chi; không ghi phiếu thu nào, không ghi một phần', async () => {
    await seedIncome(); const day=await days();
    await db.query('INSERT INTO public.fixture_income_deny VALUES($1)',[BUILDING]);
    const {orderId}=await draft('inc-skip',{text:`lập phiếu chi theo bảng kê, kỳ tháng ${+day.m0.slice(5)}`});
    // Không cần hạng mục THU khi không lập phiếu thu (nội dung không khớp hạng mục nào vẫn không bị hỏi).
    const p={...withIncomes(build(orderId,2),[recovered(3,{content:'khoản lạ không rõ'})]),period:day.m0};
    const {grant}=await bind(p); await install(orderId);
    const first=await previewOf(p,grant);
    assert.deepEqual(statementPreview(first,p),first);
    assert.deepEqual([first.incomeMode,first.incomeTotal,first.incomes[0].category],['skipped',20000,undefined]);
    const parts=INCOME_LINE.exec(first.line); assert.ok(parts,first.line);
    assert.deepEqual(parts.slice(1,10),['2','60.001',undefined,undefined,undefined,dmy(day.today),day.m0.slice(5)+'/'+day.m0.slice(0,4),undefined,'1']);
    const text=statementPreviewText(first,p.period);
    assert.ok(text.includes('\nKhoản thu hồi: 1 khoản, tổng 20.000 đ (không lập phiếu thu).\n'),text);
    assert.ok(text.includes('\n'+STATEMENT_INCOME_SKIPPED_NOTE(1)+'\n'),text);
    assert.equal(STATEMENT_INCOME_SKIPPED_NOTE(1),'1 khoản thu hồi không lập được phiếu thu vì chưa có quyền lập phiếu thu ở sổ này; trả lời ok thì chỉ lập phiếu chi, khoản thu hồi cần lập trên web.');
    assert.equal(statementPreviewLine(text),first.line);
    await shown(orderId); assert.deepEqual(await consent(orderId),{orderId});
    const written=await apply(p,grant); assert.equal(written.kind,'applied',JSON.stringify(written));
    assert.deepEqual([written.result.voucherCount,written.result.incomeMode,written.result.incomesSkipped,written.result.incomeVouchers],[2,'skipped',1,undefined]);
    assert.equal(statementReceipt(written.result,p).ghiChu,STATEMENT_INCOME_SKIPPED_RECEIPT(1));
    assert.deepEqual(await counts(),[2,0]);
    // Hàm quyền theo đúng hàm ghi web: sổ của người gửi hoặc đang giữ (KNOWER chỉ phiếu thu) + quyền toà của MỌI dòng thu hồi.
    const right=(cashbook,buildings,org=ORG,user=USER)=>db.query('SELECT app_private.hermes_statement_income_right_v1($1,$2,$3,$4::uuid[]) ok',[org,user,cashbook,buildings]).then(r=>r.rows[0].ok);
    assert.equal(await right(CASHBOOK,[BUILDING]),false,'toà bị chặn quyền lập phiếu thu');
    await db.query('DELETE FROM public.fixture_income_deny');
    assert.equal(await right(CASHBOOK,[BUILDING]),true,'sổ của chính người gửi');
    for (const [label,args] of [['không toà',[CASHBOOK,[]]],['toà không được phân công',[CASHBOOK,[OTHER_BUILDING]]],['một toà rỗng',[CASHBOOK,[BUILDING,null]]],
      ['công ty khác',[CASHBOOK,[BUILDING],FOREIGN]],['người khác',[CASHBOOK,[BUILDING],ORG,STRANGER]],['sổ người khác chưa giữ',[FOREIGN_CASHBOOK,[BUILDING]]],['không sổ',[null,[BUILDING]]]]) {
      assert.equal(await right(...args),false,label);
    }
    // Quyền toà nhận cả toà rỗng (như người có quyền toàn công ty) vẫn không đủ: toà rỗng bị từ chối trước quyền toà.
    await db.exec('SAVEPOINT orgwide');
    await db.exec(`CREATE OR REPLACE FUNCTION app_private.authorize_collaborative_income_expense_v1(p_actor uuid,p_org uuid,p_action text,p_building uuid)
      RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,app_private AS $f$ SELECT true $f$`);
    assert.equal(await right(CASHBOOK,[OTHER_BUILDING]),true,'quyền toà nhận mọi toà');
    assert.equal(await right(CASHBOOK,[null]),false,'toà rỗng, quyền toàn công ty');
    assert.equal(await right(CASHBOOK,[BUILDING,null]),false,'một toà rỗng, quyền toàn công ty');
    await db.exec('ROLLBACK TO SAVEPOINT orgwide');
    // Sổ của chính người gửi nhưng thuộc công ty khác ⇒ không (dù có quyền toà của công ty lệnh).
    await db.exec('SAVEPOINT otherorg');
    await db.query('UPDATE public.accounts SET organization_id=$1 WHERE id=$2',[FOREIGN,CASHBOOK]);
    assert.equal(await right(CASHBOOK,[BUILDING]),false,'sổ của người gửi ở công ty khác');
    await db.exec('ROLLBACK TO SAVEPOINT otherorg');
    for (const [kind,expected] of [['KNOWER',true],['OPERATOR',true],['CUSTODIAN',true],['VIEWER',false]]) {
      await db.exec('SAVEPOINT holder');
      await db.query('INSERT INTO public.cashbook_possession_bindings(organization_id,cashbook_id,membership_id,possession_kind) VALUES($1,$2,$3,$4)',[ORG,FOREIGN_CASHBOOK,USER,kind]);
      assert.equal(await right(FOREIGN_CASHBOOK,[BUILDING]),expected,kind);
      // Tư cách giữ sổ là của người gửi, không phải của người khác (người khác có quyền toà vẫn không mượn được).
      await db.query('INSERT INTO public.fixture_staff_assignments VALUES($1,$2)',[STRANGER,BUILDING]);
      assert.equal(await right(FOREIGN_CASHBOOK,[BUILDING],ORG,STRANGER),false,kind+' của người khác');
      await db.query('UPDATE public.cashbook_possession_bindings SET valid_to=now()');
      assert.equal(await right(FOREIGN_CASHBOOK,[BUILDING]),false,kind+' đã hết hạn');
      await db.query('UPDATE public.cashbook_possession_bindings SET valid_to=NULL');
      await db.query("UPDATE public.organization_memberships SET status='SUSPENDED' WHERE id=$1",[USER]);
      assert.equal(await right(FOREIGN_CASHBOOK,[BUILDING]),false,kind+' thành viên không còn hoạt động');
      await db.exec('ROLLBACK TO SAVEPOINT holder');
    }
  });

  await task('Đợt 4 TC8: khoá chốt lợi nhuận / sổ quỹ đã chốt xét cả dòng thu hồi sẽ thành phiếu thu, nêu đúng số dòng bảng kê; từ chối cứng, không ghi', async () => {
    await seedIncome(); await openOtherBuilding(); const day=await days();
    const {orderId}=await draft('inc-lock'); const p=withIncomes(build(orderId,2),[recovered(3,{buildingName:'toa b',roomName:'P201'})]);
    const {grant}=await bind(p); await install(orderId);
    const open=await previewOf(p,grant); assert.deepEqual([open.incomes[0].building,open.incomes[0].room],['Toà B','P201']);
    // Chỉ toà B (của dòng thu hồi) chốt lợi nhuận tháng này ⇒ dữ kiện khoá nêu ĐÚNG dòng 3.
    await db.exec('SAVEPOINT lock');
    await db.query('INSERT INTO public.profit_monthly VALUES($1,$2::date,now())',[OTHER_BUILDING,day.m0+'-01']);
    let out=await apply(p,grant);
    assert.deepEqual([out.kind,out.reason,out.facts?.lock,out.facts?.building,out.facts?.rows,out.facts?.otherRows],['rejected','period_locked','profit','Toà B','3',undefined],JSON.stringify(out));
    assert.match(rejectedDetail('period_locked',undefined,actionFacts('period_locked',out.facts)),/3/);
    // Người gửi chưa có quyền lập phiếu thu ở toà B ⇒ dòng thu hồi không thành phiếu thu ⇒ không xét khoá của nó.
    await db.query('INSERT INTO public.fixture_income_deny VALUES($1)',[OTHER_BUILDING]);
    out=await apply(p,grant); assert.deepEqual([out.kind,out.preview?.incomeMode],['preview','skipped'],JSON.stringify(out));
    await db.exec('ROLLBACK TO SAVEPOINT lock');
    // Sổ của cả bảng (cũng là sổ của phiếu thu) đã chốt tới hôm nay ⇒ dòng thu hồi bị nêu: khác toà ⇒ "dòng khác" 3; cùng toà ⇒ trong dải 1-3.
    const cashbookId=(await db.query('SELECT id FROM public.accounts WHERE organization_id=$1 AND name=$2',[ORG,open.rows[0].cashbook])).rows[0].id;
    await db.query("INSERT INTO app_private.cashbook_closures(cashbook_id,closed_through) VALUES($1,(now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date)",[cashbookId]);
    out=await apply(p,grant);
    assert.deepEqual([out.kind,out.reason,out.facts?.lock,out.facts?.building,out.facts?.rows,out.facts?.otherRows],['rejected','period_locked','cashbook','Toà A','1-2','3'],JSON.stringify(out));
    const same=withIncomes(build(orderId,2),[recovered(3)]); const g2=await bind(same);
    out=await apply(same,g2.grant);
    assert.deepEqual([out.kind,out.reason,out.facts?.lock,out.facts?.rows,out.facts?.otherRows],['rejected','period_locked','cashbook','1-3',undefined],JSON.stringify(out));
    assert.deepEqual(await counts(),[0,0]);
  });

  await task('Đợt 4 TC9: nghi trùng trên phiếu THU hiện trong bản xem trước; tập nghi trùng / dòng thu hồi / quyền lập phiếu thu đổi sau «ok» ⇒ mã mới, «ok» cũ không theo sang, không ghi', async () => {
    await seedIncome();
    const {orderId}=await draft('inc-dup'); const p=withIncomes(build(orderId,2),[recovered(3)]); const {grant}=await bind(p); await install(orderId);
    const clean=await previewOf(p,grant); assert.deepEqual(clean.duplicates,[]);
    const cashbookId=(await db.query('SELECT id FROM public.accounts WHERE organization_id=$1 AND name=$2',[ORG,clean.rows[0].cashbook])).rows[0].id;
    // Phiếu THU cũ y hệt dòng 3 (cùng toà, phòng, sổ, tiền, nội dung, hạng mục), do NGƯỜI KHÁC lập 3 ngày trước.
    const prior=(await db.query(`INSERT INTO public.income_expenses(organization_id,user_id,code,type,name,building_id,room_id,account_id,voucher_date,total_amount,approval_status,created_at)
      VALUES($1,$2,'PT-CU-01','INCOME',$3,$4,$5,$6,current_date-3,20000,'APPROVED',now()-interval '3 days') RETURNING id,voucher_date::text d`,
      [ORG,STRANGER,'thợ mua lại máy giặt hư',BUILDING,ROOM,cashbookId])).rows[0];
    await db.query('INSERT INTO public.income_expense_items(income_expense_id,income_expense_type_id,amount,start_date,end_date) VALUES($1,$2,20000,current_date,current_date)',[prior.id,SCRAP]);
    const probe=async (label,change)=>{
      await db.exec('SAVEPOINT probe'); await db.query(change,[prior.id]);
      const out=await previewOf(p,grant); await db.exec('ROLLBACK TO SAVEPOINT probe'); return out.duplicates;
    };
    for (const [label,change] of [['phiếu CHI (khác loại)',"UPDATE public.income_expenses SET type='EXPENSE' WHERE id=$1"],
      ['công ty khác',`UPDATE public.income_expenses SET organization_id='${FOREIGN}' WHERE id=$1`],['phiếu đã huỷ',"UPDATE public.income_expenses SET approval_status='CANCELLED' WHERE id=$1"],
      ['lập quá 60 ngày',"UPDATE public.income_expenses SET created_at=now()-interval '61 days' WHERE id=$1"],
      ['hạng mục khác',`UPDATE public.income_expense_items SET income_expense_type_id='${OTHER_INCOME}' WHERE income_expense_id=$1`],
      ['sổ khác',`UPDATE public.income_expenses SET account_id='${FOREIGN_CASHBOOK}' WHERE id=$1`],['phòng khác',`UPDATE public.income_expenses SET room_id=NULL WHERE id=$1`],
      ['toà ngoài phạm vi',`UPDATE public.income_expenses SET building_id='${OTHER_BUILDING}',room_id='${OTHER_ROOM}' WHERE id=$1`]]) {
      assert.deepEqual(await probe(label,change),[],label);
    }
    const found=await previewOf(p,grant);
    assert.deepEqual(found.duplicates,[{sourceRow:3,code:'PT-CU-01',voucherDate:prior.d}]);
    assert.deepEqual(statementPreview(found,p),found);
    assert.equal(INCOME_LINE.exec(found.line)?.[8],'1',found.line); assert.notEqual(incomeCode(found.line),incomeCode(clean.line));
    assert.ok(statementPreviewText(found).includes(`Nghi trùng phiếu đã có: dòng 3 (phiếu PT-CU-01 lập ${dmy(prior.d)}) — trả lời ok là vẫn lập cả các dòng này.`));
    assert.ok(!JSON.stringify(found).includes(STRANGER),'không lộ người lập');
    // Tập nghi trùng đổi sau «ok» (phiếu cũ bị huỷ) ⇒ mã mới, không ghi.
    await db.exec('SAVEPOINT changed');
    await shown(orderId); assert.deepEqual(await consent(orderId),{orderId});
    await db.query("UPDATE public.income_expenses SET approval_status='CANCELLED' WHERE id=$1",[prior.id]);
    let redo=await previewOf(p,grant); assert.deepEqual(redo.duplicates,[]); assert.notEqual(incomeCode(redo.line),incomeCode(found.line));
    assert.deepEqual(await counts(),[0,0]);
    await db.exec('ROLLBACK TO SAVEPOINT changed');
    // Quyền lập phiếu thu mất sau «ok» ⇒ chế độ đổi sang chỉ lập phiếu chi ⇒ mã mới, không ghi.
    await db.exec('SAVEPOINT denied');
    await shown(orderId); assert.deepEqual(await consent(orderId),{orderId});
    await db.query('INSERT INTO public.fixture_income_deny VALUES($1)',[BUILDING]);
    redo=await previewOf(p,grant); assert.equal(redo.incomeMode,'skipped'); assert.notEqual(incomeCode(redo.line),incomeCode(found.line));
    assert.deepEqual(await counts(),[0,0]);
    await db.exec('ROLLBACK TO SAVEPOINT denied');
    // Dòng thu hồi đổi sau «ok» (gắn lại kế hoạch) ⇒ grant cũ hết hiệu lực, mã mới.
    await db.exec('SAVEPOINT rebind');
    const s=await shown(orderId); assert.deepEqual(await consent(orderId),{orderId});
    const changed=withIncomes(build(orderId,2),[recovered(3,{content:'thợ mua lại máy giặt hư (sửa)'})]);
    const again=await bind(changed); assert.equal((await apply(p,grant)).reason,'not_allowed','grant cũ');
    redo=await previewOf(changed,again.grant); assert.notEqual(incomeCode(redo.line),incomeCode(found.line));
    assert.equal(await consent(orderId,{preview:s.message,observed:s.sent+2000}),null,'«ok» cũ không theo sang');
    await db.exec('ROLLBACK TO SAVEPOINT rebind');
    // Ảnh chụp như lúc xem trước ⇒ «ok» thật ghi một lần cả dòng nghi trùng.
    await shown(orderId); assert.deepEqual(await consent(orderId),{orderId});
    const written=await apply(p,grant); assert.equal(written.kind,'applied',JSON.stringify(written));
    assert.deepEqual(written.result.incomeVouchers.map(v=>v.sourceRow),[3]);
    assert.deepEqual(await apply(p,grant),written); assert.deepEqual(await counts(),[2,1]);
    assert.equal((await db.query("SELECT count(*)::int n FROM public.income_expenses WHERE type='INCOME' AND organization_id=$1 AND code<>'PT-HT-01'",[ORG])).rows[0].n,2,'phiếu cũ + một phiếu mới');
  });

  await task('Đợt 4 N2 + Nit mới 1: ảnh chụp có ngày lập + id từng dòng chi và id từng dòng thu hồi; đổi ngày lập (qua nửa đêm) hay hạng mục / toà dòng thu hồi ⇒ mã mới, «ok» cũ không theo sang', async () => {
    await seedIncome(); const day=await days();
    const {orderId}=await draft('inc-midnight'); const p=withIncomes(build(orderId,2),[recovered(3)]); const {grant}=await bind(p); await install(orderId);
    const v=await previewOf(p,grant); const s=await shown(orderId); assert.deepEqual(await consent(orderId),{orderId});
    const saved=(await row(orderId)).preview_snapshot;
    assert.deepEqual(saved.items.map(x=>x.voucherDate),[day.today,day.today],JSON.stringify(saved.items));
    assert.ok(saved.items.every(x=>x.buildingId===BUILDING && x.roomId===ROOM && x.typeId && x.cashbookId),JSON.stringify(saved.items));
    assert.deepEqual(saved.incomes,[{buildingId:BUILDING,roomId:ROOM,typeId:SCRAP}]);
    assert.deepEqual([saved.incomeMode,saved.incomeRows,saved.plan.incomes],['create',v.incomes,p.incomes]);
    for (const [label,expr,value] of [
      ['ngày lập mặc định qua nửa đêm',`jsonb_set(preview_snapshot,'{items}',(SELECT jsonb_agg(jsonb_set(x.v,'{voucherDate}',to_jsonb($2::text),false) ORDER BY x.i) FROM jsonb_array_elements(preview_snapshot->'items') WITH ORDINALITY x(v,i)),false)`,day.yesterday],
      ['hạng mục dòng thu hồi',`jsonb_set(preview_snapshot,'{incomes,0,typeId}',to_jsonb($2::text),false)`,OTHER_INCOME],
      ['toà dòng thu hồi',`jsonb_set(preview_snapshot,'{incomes,0,buildingId}',to_jsonb($2::text),false)`,OTHER_BUILDING],
      ['chế độ lập phiếu thu',`jsonb_set(preview_snapshot,'{incomeMode}',to_jsonb($2::text),false)`,'skipped']]) {
      await db.exec('SAVEPOINT snap');
      await db.query(`UPDATE app_private.hermes_expense_statement_orders SET preview_snapshot=${expr} WHERE order_id=$1`,[orderId,value]);
      assert.notDeepEqual((await row(orderId)).preview_snapshot,saved,label+': giả lập đã đổi ảnh chụp');
      const again=await previewOf(p,grant);
      assert.notEqual(incomeCode(again.line),incomeCode(v.line),label);
      assert.deepEqual([(await row(orderId)).consent_code,(await row(orderId)).preview_message],[null,null],label);
      assert.equal(await consent(orderId,{preview:s.message,observed:s.sent+2000}),null,label);
      assert.deepEqual(await counts(),[0,0],label);
      await db.exec('ROLLBACK TO SAVEPOINT snap');
    }
    const written=await apply(p,grant); assert.equal(written.kind,'applied'); assert.deepEqual(await counts(),[2,1]);
  });

  await task('Đợt 4 TC10 + TC11: không đường phiếu thu nào khác (expense.create, hạng mục THU, hàm Hermes khác, gọi thẳng bước ghi); dòng thu hồi ngoài toà / công ty của người gửi ⇒ hỏi lại, không ghi, không lộ', async () => {
    await seedIncome();
    // expense.create với hạng mục THU ⇒ không bao giờ thành phiếu (THU hay CHI) ở hạng mục đó.
    for (const category of USABLE_INCOME) {
      const out=await run('expense.create','preview',uid(532),{items:[{buildingName:'toa a',roomName:'P101',amount:20000,content:'thợ mua lại máy giặt hư',category}]});
      assert.notEqual(out.kind,'preview',category+' '+JSON.stringify(out));
    }
    // Hàm Hermes duy nhất gọi hàm ghi web với 'INCOME' là bước ghi của bảng kê (một chỗ); mọi lời gọi khác của migration Hermes đều 'EXPENSE'.
    const calls=[];
    for (const name of readdirSync('supabase/migrations').filter(n=>/^\d{14}_hermes_.*\.sql$/.test(n))) {
      const body=readFileSync('supabase/migrations/'+name,'utf8').replace(/--[^\n]*/g,''); // bỏ chú thích
      for (const m of body.matchAll(/create_income_expense_v1\(\s*('[A-Z]+'|[a-z_][a-z0-9_.]*)/g)) {
        if (m[1]!=='text') calls.push(`${name.slice(15)}:${m[1]}`); // 'text' = chữ ký trong to_regprocedure / danh sách hàm
      }
    }
    // Đợt 3a (20261209083407), Đợt 3b (20261209144613) rồi review #612 Nit A (20261210012808) thay thân đúng bước ghi đó: vẫn một chỗ, bốn
    // tệp (các thân cũ đã áp + thân mới).
    assert.deepEqual(calls.filter(c=>!c.endsWith(":'EXPENSE'")),["hermes_statement_income_v1.sql:'INCOME'","hermes_statement_auto_write_v1.sql:'INCOME'",
      "hermes_statement_batch_cancel_v1.sql:'INCOME'","hermes_statement_single_row_preview_v1.sql:'INCOME'"],calls.join('\n'));
    // Quyền: bộ giải và tập hạng mục THU dùng được chỉ authenticated (qua vỏ); hai hàm kiểm không ai gọi thẳng được; vai người dùng không gọi
    // thẳng được bước ghi (không có USAGE).
    for (const [sig,allowed] of [['app_private.hermes_statement_income_resolve_v1(uuid,uuid[],jsonb,jsonb,uuid[])','authenticated'],
      ['app_private.hermes_statement_income_types_v1(uuid)','authenticated'],
      ['app_private.hermes_statement_income_category_ok_v1(uuid,uuid)',null],['app_private.hermes_statement_income_right_v1(uuid,uuid,uuid,uuid[])',null]]) {
      for (const role of ['anon','authenticated','service_role','hermes_store_executor']) {
        assert.equal((await db.query('SELECT has_function_privilege($1,$2,$3) ok',[role,sig,'EXECUTE'])).rows[0].ok,role===allowed,sig+' '+role);
      }
    }
    const {orderId}=await draft('inc-iso'); const p=withIncomes(build(orderId,2),[recovered(3)]);
    await assert.rejects(call('SELECT app_private.hermes_statement_write_v1($1,$2,$3,$4,$5,$6) result',
      [binding,orderId,p,stage,{kind:'ready',organizationId:ORG,buildingIds:[BUILDING],items:p.items},{status:'resolved',resolved:{items:[{},{}],incomes:[{sourceRow:3}]}}]),error=>error.code==='42501');
    // Bước ghi tự kiểm bản giải dòng thu hồi khớp ĐÚNG kế hoạch (bản giải đến từ vỏ, đây là phòng thủ khi vỏ đổi).
    const ctx={kind:'ready',organizationId:ORG,buildingIds:[BUILDING],items:p.items}, today=(await days()).today;
    const items=[{voucherDate:today},{voucherDate:today}], plain=build(orderId,2);
    const direct=(plan,resolved)=>call('SELECT app_private.hermes_statement_write_v1($1,$2,$3,$4,$5,$6) result',[binding,orderId,plan,stage,ctx,{status:'resolved',resolved}],{role:'postgres'});
    for (const [label,plan,resolved] of [['kế hoạch không có dòng thu hồi, bản giải có',plain,{items,incomes:[]}],['kế hoạch có, bản giải không',p,{items}],
      ['sai số dòng',p,{items,incomes:[{sourceRow:4}]}],['thừa dòng',p,{items,incomes:[{sourceRow:3},{sourceRow:4}]}],['không phải mảng',p,{items,incomes:{sourceRow:3}}]]) {
      assert.deepEqual(await direct(plan,resolved),{kind:'rejected',reason:'invalid_params'},label);
    }
    assert.deepEqual(await direct(p,{items,incomes:[{sourceRow:3}]}),{kind:'rejected',reason:'not_allowed'},'qua cửa khớp kế hoạch, dừng ở kiểm dòng');
    // Bản giải đúng khuôn nhưng sai nội dung: toà ngoài phạm vi / công ty khác, phòng của toà khác ⇒ bước ghi tự kiểm lại và từ chối; hạng mục
    // THU công ty khác / luồng hệ thống / cọc / đã gắn phiếu hệ thống, hạng mục CHI, thiếu hạng mục ⇒ không ghi, hỏi lại đúng dòng thu hồi chỉ
    // với các hạng mục THU dùng được (review #588 N1: không từ chối trống, không lộ tên hạng mục công ty khác); bản giải đúng ⇒ bản xem trước.
    const good={buildingId:BUILDING,buildingName:'Toà A',roomId:ROOM,roomName:'P101',typeId:CATEGORY,typeName:'Sửa chữa',cashbookId:CASHBOOK,
      cashbookName:'Quỹ VCB 0123456789',voucherDate:today,periodStart:today,periodEnd:today};
    const okIncome={sourceRow:3,buildingId:BUILDING,buildingName:'Toà A',roomId:ROOM,roomName:'P101',typeId:SCRAP,typeName:'Bán đồ cũ'};
    for (const [label,forged] of [['toà công ty khác',{buildingId:FOREIGN,buildingName:'Ngoài',roomId:undefined}],['toà ngoài phạm vi',{buildingId:OTHER_BUILDING,roomId:undefined}],
      ['phòng của toà khác',{roomId:OTHER_ROOM}]]) {
      assert.deepEqual(await direct(p,{items:[good,good],incomes:[{...okIncome,...forged}]}),{kind:'rejected',reason:'not_allowed'},label);
    }
    const reask={kind:'needs_input',reason:'name_unresolved',field:'category',wanted:'',why:'unspecified',candidates:USABLE_INCOME.map(name=>({name})),more:false,item:3};
    for (const [label,forged] of [['hạng mục THU của công ty khác',{typeId:FOREIGN_INCOME,typeName:'Bán đồ cũ ngoài'}],['hạng mục CHI',{typeId:CATEGORY,typeName:'Sửa chữa'}],
      ['hạng mục luồng hệ thống',{typeId:FLOW_INCOME}],['hạng mục cọc',{typeId:PREPAID}],['hạng mục đã gắn phiếu hệ thống',{typeId:SYSTEM_USED}],['thiếu hạng mục',{typeId:undefined}],
      ['câu hỏi giả có hạng mục công ty khác',{typeId:undefined,pick:{field:'category',wanted:'',why:'unspecified',candidates:[{name:'Bán đồ cũ ngoài'}],more:false}}]]) {
      const out=await direct(p,{items:[good,good],incomes:[{...okIncome,...forged}]});
      assert.deepEqual(out,reask,label);
      assert.ok(!JSON.stringify(out).includes('ngoài'),label);
    }
    // Câu hỏi của bộ giải chỉ gồm hạng mục dùng được ⇒ bước ghi chuyển nguyên câu hỏi (kèm số dòng thu hồi).
    const asked={field:'category',wanted:'bán',why:'ambiguous',candidates:[{name:'Bán đồ cũ'},{name:'Bán phế liệu'}],more:false};
    assert.deepEqual(await direct(p,{items:[good,good],incomes:[{...okIncome,typeId:undefined,pick:asked}]}),
      {...asked,kind:'needs_input',reason:'name_unresolved',item:3});
    assert.deepEqual(await counts(),[0,0]);
    const control=await direct(p,{items:[good,good],incomes:[okIncome]});
    assert.deepEqual([control.kind,control.preview?.incomes?.[0]?.category],['preview','Bán đồ cũ'],'bản giải đúng (đối chứng)');
    // Toà / phòng ngoài phạm vi của người gửi, toà của công ty khác ⇒ hỏi lại tên ở đúng dòng thu hồi (item = số dòng chi + k), không ghi.
    for (const [label,extra,field] of [['toà B ngoài phạm vi',{buildingName:'toa b',roomName:undefined},'building'],['toà công ty khác',{buildingName:'Ngoài',roomName:undefined},'building'],
      ['phòng của toà khác',{roomName:'P201'},'room']]) {
      const plan=withIncomes(build(orderId,2),[recovered(3,extra)]); const {grant}=await bind(plan);
      const out=await apply(plan,grant);
      assert.deepEqual([out.kind,out.field,out.item],['needs_input',field,3],label+' '+JSON.stringify(out));
      assert.ok(!JSON.stringify(out).includes('Ngoài') || label==='toà công ty khác' && out.wanted==='Ngoài' && !JSON.stringify(out.candidates).includes('Ngoài'),label);
    }
    assert.deepEqual(await counts(),[0,0]);
  });

  await task('Đợt 4 Nit 1 (review #588, ca R4): hàm ghi web từ chối phiếu THU thứ hai sau «ok» ⇒ lùi cả lô (0 chi, 0 thu, 0 biên nhận), lỗi nêu item = số dòng chi + 2 (connector báo incomes#2); hết lỗi ⇒ «ok» còn hạn ghi đúng một lần', async () => {
    await seedIncome();
    const {orderId}=await draft('inc-r4');
    const p=withIncomes(build(orderId,2),[recovered(3),recovered(4,{content:'thợ mua lại tủ lạnh cũ',category:'Bán phế liệu',amount:5000})]);
    const {grant}=await bind(p); await install(orderId);
    const v=await previewOf(p,grant); assert.deepEqual(v.incomes.map(r=>r.category),['Bán đồ cũ','Bán phế liệu']);
    await shown(orderId); assert.deepEqual(await consent(orderId),{orderId});
    const receipts=async()=>(await db.query('SELECT count(*)::int n FROM app_private.hermes_action_receipts WHERE request_id=$1',[orderId])).rows[0].n;
    await db.query("UPDATE public.fixture_writer SET rejected_message='lỗi giả của hàm ghi web',reject_name=$1",[p.incomes[1].content]);
    const failed=await apply(p,grant);
    assert.deepEqual(failed,{kind:'rejected',reason:'crm_refused',item:4},'dòng thu hồi thứ hai đánh số tiếp sau 2 dòng chi');
    assert.deepEqual([await counts(),await receipts()],[[0,0],0],'lùi cả phiếu chi đã ghi trong lô, không biên nhận');
    // Đối chứng: lỗi ở dòng CHI thứ hai nêu item 2.
    await db.query('UPDATE public.fixture_writer SET reject_name=$1',[p.items[1].content]);
    assert.deepEqual(await apply(p,grant),{kind:'rejected',reason:'crm_refused',item:2});
    await db.query('UPDATE public.fixture_writer SET rejected_message=NULL,reject_name=NULL');
    const ok=await apply(p,grant); assert.equal(ok.kind,'applied',JSON.stringify(ok));
    assert.deepEqual(ok.result.incomeVouchers.map(x=>[x.sourceRow,x.amount]),[[3,20000],[4,5000]]);
    assert.deepEqual(await counts(),[2,2]); assert.deepEqual(await apply(p,grant),ok); assert.deepEqual(await counts(),[2,2]);
  });

  await task('Đợt 4: các dòng chi ở nhiều sổ ⇒ hỏi MỘT sổ cho cả bảng (không đoán sổ của phiếu thu), không ghi; cùng một sổ ⇒ phiếu thu vào đúng sổ đó', async () => {
    await seedIncome();
    const {orderId}=await draft('inc-books'); const base=build(orderId,2);
    const books=items=>items.map((r,i)=>({...r,cashbook:i?'Tiền mặt toà A':'Quỹ VCB 0123456789'}));
    const p=withIncomes({...base,items:books(base.items)},[recovered(3)]);
    const {grant}=await bind(p);
    assert.deepEqual(await apply(p,grant),{kind:'needs_input',reason:'name_unresolved',field:'cashbook',wanted:'',why:'unspecified',
      candidates:[{name:'Quỹ VCB 0123456789'},{name:'Tiền mặt toà A'}],more:false});
    const one=withIncomes({...base,items:base.items.map(r=>({...r,cashbook:'Tiền mặt toà A'}))},[recovered(3)]);
    const g=await bind(one); const v=await previewOf(one,g.grant);
    assert.deepEqual([v.incomes[0].cashbook,v.rows.map(r=>r.cashbook)],['Tiền mặt toà A',['Tiền mặt toà A','Tiền mặt toà A']]);
    // Không có dòng thu hồi ⇒ nhiều sổ vẫn như Đợt 3 (không hỏi sổ).
    const plain={...base,items:books(base.items)}; const g3=await bind(plain);
    assert.deepEqual((await previewOf(plain,g3.grant)).rows.map(r=>r.cashbook),['Quỹ VCB 0123456789','Tiền mặt toà A']);
    assert.deepEqual(await counts(),[0,0]);
  });

  await task('Đợt 4: dòng xác nhận dài nhất (30 dòng, tiền 15 chữ số, kỳ, 30 dòng nghi trùng) vẫn qua bộ nhận dòng của worker và hàm ghi nhận tin xem trước của SQL', async () => {
    // Đợt 3a: tổng trong dòng xác nhận là tổng CÁC DÒNG (không phải số đọc trên ảnh) ⇒ 15 dòng cộng đúng 999.999.999.999.999.
    const longest=mode=>statementConfirmLine({voucherCount:15,totals:{count:15,expense:999999999999999,offset:-499999999999999,paid:500000000000000},
      rows:[...Array.from({length:14},()=>({amount:1})),{amount:999999999999985}],
      voucherDate:'2026-12-31',duplicates:Array.from({length:30},(_,i)=>({sourceRow:i+1})),incomes:Array.from({length:15},()=>({})),
      incomeTotal:499999999999999,incomeMode:mode},'2026-12','XT-ACDEFH');
    for (const mode of ['create','skipped']) {
      const line=longest(mode); assert.ok(INCOME_LINE.test(line),line);
      assert.ok(line.length>=40 && line.length<=300,String(line.length));
      assert.equal(statementPreviewLine('Xem trước bảng kê — CHƯA lập phiếu nào.\n…\n'+line),line,mode);
      const {orderId}=await draft('inc-long-'+mode); const p=build(orderId,1); const {grant}=await bind(p); await previewOf(p,grant);
      await db.query('UPDATE app_private.hermes_expense_statement_orders SET preview_line=$2,preview_code=$3 WHERE order_id=$1',[orderId,line,'XT-ACDEFH']);
      assert.deepEqual((await shown(orderId)).out,{orderId},mode);
      await db.query('UPDATE app_private.hermes_expense_statement_orders SET preview_code=NULL,preview_line=NULL WHERE order_id=$1',[orderId]);
    }
  });
});
