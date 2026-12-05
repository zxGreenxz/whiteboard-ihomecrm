import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { localCluster, jwt, id, ORG, FOREIGN, USER } from './crm-shared-read-sql-fixture.mjs';
import { DIEN_LANH_MONEY_FLOW, DIEN_LANH_PATTERNS, isDienLanhText, quickText } from './expense-statement-input.mjs';

// Hàm dùng chung web + Hermes của "Báo chi nhanh" (Đợt 2 Thu chi, THU-CHI-THAO-TAC-GHI.md mục 4.2–4.3) trên PostgreSQL 17 dùng
// một lần, locale builtin C.UTF-8 (lower()/[[:alpha:]] theo Unicode như ICU en_US.UTF-8 của production — đã đọc TEST 22/10).
// (1) public.ie_category_suggest_v1 == bộ vector VÀNG do suggestCategory (TypeScript) sinh — cùng {rule_key, lý do} trên mọi
// câu (414 câu thật + ca dễ nhầm + cụm phí + mã khách hàng phí). Mốc 6: web gọi hàm này, bản TypeScript đã xoá ⇒ bộ vàng là đặc tả
// cố định (đổi luật = đổi hàm SQL bằng migration + sửa vàng).
// (2) lọc công ty / hạn chế / ẩn; (3) public.ie_default_cashbook_v1 đúng thứ tự pickDefaultAccount cũ; (4) đầu vào sai ⇒ 22023;
// (5) bảng đứng thay SQL của vitest (src/lib/quickEntry/__tests__/fixtures/goi-y-hang-muc-test.json) == hàm SQL.
// Lượt 11 (nghiệm thu 24/10): ie_quick_entry_shared_rules_v2 thêm lớp (3b) từ vựng vật tư / sửa chữa / văn phòng phẩm, áp lên thân v1. Bộ
// vàng đổi đúng 15 ca (đều từ không ra gì / gợi ý yếu ⇒ khoá cứng đúng hạng mục, đã soát tay) và thêm 37 câu chi thường gặp (vòi nước, ốc
// vít, ổ cắm, dây điện, văn phòng phẩm…, cả ca phải ra null).
const read = slug => {
  const files = readdirSync('supabase/migrations').filter(name => new RegExp(`^\\d{14}_${slug}\\.sql$`).test(name));
  assert.equal(files.length, 1, slug);
  return readFileSync(`supabase/migrations/${files[0]}`, 'utf8').replaceAll('\r\n', '\n');
};
// Lượt 14 (nghiệm thu vòng 1, 24/10): ie_quick_entry_shared_rules_v3 thêm từ vựng nội thất / điện máy / ăn uống / bỏ rác, mở rộng dụng cụ / vật
// tư điện nước, và "Chi khác" không bao giờ thắng trùng chữ tên; áp lên thân v2. Bộ vàng đổi đúng 32 ca (soát tay: không ra gì / trùng chữ sai ⇒
// khoá cứng đúng hạng mục; "chi phí …" ⇒ không còn ra "Chi khác") và thêm 60 câu (nệm, giường, tủ, kệ, quạt, ấm đun, cơm, pizza … cả ca phải ra
// null hoặc giữ nguyên: "mua nem", "sửa tủ", "vận chuyển giường", "giặt rèm", "mua bàn chải").
// 04/12/2026 (chủ dặn: máy lạnh, máy giặt, tủ lạnh đều là Điện lạnh): ie_quick_entry_shared_rules_v4 thêm public.ie_dien_lanh_text_v1 — một định
// nghĩa "thiết bị điện lạnh" dùng chung với bảng kê Zalo, soi gương ở expense-statement-input.mjs — và chen luật đó NGAY SAU ba luật dòng tiền,
// trước mọi luật còn lại; áp lên thân v3. Bộ vàng đổi đúng VANG_DOI_V4 (soát tay: đều là câu về thiết bị điện lạnh, gas, linh kiện, lắp đặt) và
// thêm câu nghiệm thu từ bảng kê thật của nhân viên + ca phải giữ nguyên (mua / thanh lý nguyên máy, bình gas, tiền nước máy giặt, tủ quần áo…).
// Sửa sau review: mua / sắm / bán / thanh lý chỉ là Điện lạnh khi câu nêu linh kiện (remote / pin / điều khiển KHÔNG phải linh kiện — ba câu remote
// giữ "Dụng cụ, vật tư điện nước"); tiền / phí / đóng / chi điện, nước của thiết bị giữ như cũ; câu khớp mẫu ba luật dòng tiền (kể cả bị loại
// trừ gạt ra) giữ như cũ — chính ie_dien_lanh_text_v1 trả false, nên bảng kê Zalo cũng vậy; cụm thiết bị gõ không dấu trong câu có dấu vẫn
// khớp; "sạc / bơm / nạp ga" có dấu. Mọi ca âm có kết quả v3 tường minh. Review lượt 3: linh kiện chỉ cứu câu mua khi là tân ngữ trực
// tiếp của MỌI chữ mua và đứng trước thiết bị ("mua máy lạnh + ống đồng" giữ v3); bán / thanh lý luôn giữ v3; gas xe / bật lửa / bình
// giữ v3; "bán tự động" không phải bán. Review lượt 4–6: thiết bị đứng NGAY sau từ nối (và, kèm, với, cùng; chen được từ số lượng và từ
// đệm theo / cả / lại / các / những) là món mua thứ hai, dấu phẩy / chấm phẩy / + / & và gạch có dấu cách hai bên đổi thành "và" trước khi
// xét ("mua ống đồng và máy lạnh", "mua vật tư kèm theo máy lạnh", "mua ống đồng - máy lạnh mới" giữ v3); số đếm, từ nối ở chỗ khác không
// chặn ("mua ống đồng 5 mét lắp máy lạnh", "mua ron, tụ máy giặt" là Điện lạnh). Ca vàng có "note" ghi quyết định của chủ cho câu mơ hồ.
const sql = read('ie_quick_entry_shared_rules_v1'), sql2 = read('ie_quick_entry_shared_rules_v2'), sql3 = read('ie_quick_entry_shared_rules_v3');
const sql4 = read('ie_quick_entry_shared_rules_v4');
// Câu ngẫu nhiên tất định (LCG 32-bit, hạt cố định) trộn mua / bán, thiết bị, linh kiện, gas, từ nối, số đếm, dấu câu, chữ hoa, không dấu —
// bản JS phải cho cùng kết quả với SQL trên từng câu (ranh giới khoảng trắng của lookahead, dấu câu đổi thành "và").
const FUZZ = (() => {
  const words = ['mua', 'sắm', 'bán', 'ban', 'thanh lý', 'máy lạnh', 'may lanh', 'máy giặt', 'may giat', 'tủ lạnh', 'tu lanh', 'tủ mát', 'điều hòa',
    'dieu hoa', 'tụ', 'tu', 'ron', 'gas', 'ga', 'lạnh', 'lanh', 'bình', 'bếp', 'bật lửa', 'xe', 'mini', 'sạc', 'nạp', 'bơm', 'nap', 'sac', 'ống đồng',
    'ong dong', 'vật tư', 'vat tu', 'linh kiện', 'van', 'cấp', 'xả', 'điện', 'dien', 'nước', 'nuoc', 'phí', 'tiền', '2', '3m', '5', 'mét', 'một', 'hai',
    'sáu', 'sau', 'năm', 'nam', 'bon', 'cái', 'bộ', 'thêm', 'tự động', 'tu dong', 'và', 'va', 'kèm', 'kem', 'với', 'voi', 'cùng', 'cung', ',', ';', '+',
    '&', ', ', ' ,', 'cho', 'phòng', '301', 'mới', 'cũ', 'hoàn cọc', 'khách', 'lắp', 'sửa', 'vệ sinh', 'thay', 'board', 'block', 'phao', 'nhớt',
    'MÁY LẠNH', 'Mua', 'Tụ', 'VÀ', '(', ')', '-', '/', 'x', '1,5'];
  let seed = 20261205;
  const rnd = n => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) % n;
  return Array.from({ length: 3000 }, () => {
    const w = rnd(2) ? [rnd(3) ? 'mua' : 'Mua'] : [];
    for (let k = 2 + rnd(10); k > 0; k--) w.push(words[rnd(words.length)]);
    return w.join(rnd(5) ? ' ' : '  ').replace(/ ([,;+&]) /g, (m, c) => rnd(2) ? `${c} ` : m);
  });
})();
// Ca vàng mà v4 cố ý đổi: [câu, vàng v3, vàng v4]. Câu thật đã có trong bộ vàng từ trước.
const VANG_DOI_V4 = [
  ['báo hãng kiểm tra máy lạnh - lỗi ngoại quan', { key: 'thang_may', reason: 'name_overlap' }, { key: 'dien_lanh', reason: 'rule' }],
  ['lắp máy giặt berlin', { key: 'dien_may', reason: 'rule' }, { key: 'dien_lanh', reason: 'rule' }],
  ['Thanh toán Điện Lạnh tháng 5 cụm của Lâm - Sửa Board máy lạnh', null, { key: 'dien_lanh', reason: 'rule' }],
  ['Vệ sinh và xử lý máy lạnh chảy nước', null, { key: 'dien_lanh', reason: 'rule' }],
  ['sửa máy lạnh thợ điện lạnh', null, { key: 'dien_lanh', reason: 'rule' }],
];
const golden = JSON.parse(readFileSync('src/lib/quickEntry/__tests__/fixtures/goi-y-hang-muc-vang.json', 'utf8'));
const spec = JSON.parse(readFileSync('supabase/migrations/20261003151608_danh_muc_chi_du_lieu.sql', 'utf8').split('$spec$')[1]);
const lit = value => value === null || value === undefined ? 'NULL' : `'${String(value).replaceAll("'", "''")}'`;
const typeId = new Map(spec.map((s, i) => [s.k, id(500 + i)]));
const [BUILDING, OTHER, CB_BUILDING, CB_LAST, CB_DEFAULT, CB_FIRST, CB_VIRTUAL, CB_FOREIGN, CB_NOT_HELD] = [40, 41, 60, 61, 62, 63, 64, 65, 66].map(id);
const code = expected => error => error.code === expected;

async function schema(pool) {
  await pool.query(`CREATE ROLE authenticated NOLOGIN; CREATE ROLE anon NOLOGIN;
    CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    GRANT USAGE ON SCHEMA auth TO authenticated;
    CREATE TABLE public.income_expense_types(id uuid PRIMARY KEY,organization_id uuid,type text NOT NULL,name text NOT NULL,category text,rule_key text,
      keywords text[] NOT NULL DEFAULT '{}',fee_category text,sort_order integer,archived_at timestamptz,system_only boolean DEFAULT false,
      manual_hidden boolean DEFAULT false,quick_entry_hidden boolean DEFAULT false,is_restricted boolean DEFAULT false);
    -- Như production: RLS hạng mục cho thấy cả hạng mục của công ty khác (hàm phải tự lọc công ty).
    ALTER TABLE public.income_expense_types ENABLE ROW LEVEL SECURITY;
    CREATE POLICY fixture_all ON public.income_expense_types FOR SELECT TO authenticated USING(true);
    CREATE TABLE public.accounts(id uuid PRIMARY KEY,organization_id uuid,name text,quick_default_building_id uuid,is_default boolean DEFAULT false,
      is_virtual boolean DEFAULT false,deleted_at timestamptz);
    ALTER TABLE public.accounts ENABLE ROW LEVEL SECURITY;
    CREATE POLICY fixture_all ON public.accounts FOR SELECT TO authenticated USING(true);
    GRANT SELECT ON public.income_expense_types,public.accounts TO authenticated;
    -- Sổ người gọi đang giữ, như list_cashbooks_for_expense_v2 (không theo công ty, có thứ tự).
    CREATE TABLE public.fixture_custodian(user_id uuid,account_id uuid,ord int);
    CREATE FUNCTION public.list_cashbooks_for_expense_v2() RETURNS TABLE(id uuid,name text) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public
      AS $$ SELECT a.id,a.name FROM public.fixture_custodian c JOIN public.accounts a ON a.id=c.account_id WHERE c.user_id=auth.uid() ORDER BY c.ord $$;
    GRANT EXECUTE ON FUNCTION public.list_cashbooks_for_expense_v2() TO authenticated;
    INSERT INTO public.income_expense_types(id,organization_id,type,name,category,rule_key,keywords,manual_hidden,quick_entry_hidden,sort_order) VALUES
      ${spec.map((s, i) => `(${lit(typeId.get(s.k))},'${ORG}','expense',${lit(s.n)},${lit(s.g)},${lit(s.k)},ARRAY[${(s.kw ?? []).map(lit).join(',')}]::text[],${s.hid === true},${s.qeh === true},${(i + 1) * 10})`).join(',\n      ')},
      -- Công ty khác, cùng cụm "hay nói" và cùng tên: không bao giờ được chọn.
      ('${id(900)}','${FOREIGN}','expense','Tiền nhà','Cố định hằng tháng','tien_nha',ARRAY['tiền nhà','vòi nước'],false,false,1),
      -- Hạn chế: chỉ khi include_restricted.
      ('${id(901)}','${ORG}','expense','Lương quản lý','Nhân sự','luong_quan_ly',ARRAY['lương quản lý'],false,false,9999);
    UPDATE public.income_expense_types SET is_restricted=true WHERE id='${id(901)}';
    INSERT INTO public.accounts(id,organization_id,name,quick_default_building_id,is_default,is_virtual) VALUES
      ('${CB_BUILDING}','${ORG}','Sổ gắn toà','${BUILDING}',false,false),('${CB_LAST}','${ORG}','Sổ dùng lần trước',null,false,false),
      ('${CB_DEFAULT}','${ORG}','Sổ mặc định',null,true,false),('${CB_FIRST}','${ORG}','Sổ đầu',null,false,false),
      ('${CB_VIRTUAL}','${ORG}','Sổ ảo','${OTHER}',true,true),('${CB_FOREIGN}','${FOREIGN}','Sổ công ty khác','${OTHER}',true,false),
      ('${CB_NOT_HELD}','${ORG}','Sổ không giữ','${OTHER}',true,false);
    INSERT INTO public.fixture_custodian VALUES('${USER}','${CB_VIRTUAL}',1),('${USER}','${CB_FOREIGN}',2),('${USER}','${CB_FIRST}',3),
      ('${USER}','${CB_BUILDING}',4),('${USER}','${CB_LAST}',5),('${USER}','${CB_DEFAULT}',6);`);
}

test('ie_quick_entry_shared_rules_v1 → v4: gợi ý hạng mục == vàng; điện lạnh; lọc công ty/hạn chế; sổ mặc định; đầu vào sai; idempotent', { timeout: 240000 }, async t => {
  const { pool, cleanup } = await localCluster(t, { initdbArgs: ['--locale-provider=builtin', '--builtin-locale=C.UTF-8'] });
  t.after(async () => { await pool.end(); cleanup(); });
  await schema(pool);
  await pool.query(sql); await pool.query(sql); // Idempotent.
  // v2 ghim md5 thân đang chạy (= thân v1) hoặc thân của chính nó: thân lạ ⇒ dừng, không thay.
  await pool.query('BEGIN');
  await pool.query(`CREATE OR REPLACE FUNCTION public.ie_category_suggest_v1(p_organization_id uuid,p_items jsonb,p_type text DEFAULT 'expense',
    p_include_restricted boolean DEFAULT false) RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $f$ SELECT '[]'::jsonb $f$`);
  await assert.rejects(pool.query(sql2), error => error.message === 'ie_quick_entry_rules_v2_body_drift');
  await pool.query('ROLLBACK');
  await pool.query(sql2); await pool.query(sql2); // Áp lên thân v1, rồi áp lại.
  // v3 ghim md5 thân v2 hoặc thân của chính nó: thân lạ ⇒ dừng, không thay.
  await pool.query('BEGIN');
  await pool.query(`CREATE OR REPLACE FUNCTION public.ie_category_suggest_v1(p_organization_id uuid,p_items jsonb,p_type text DEFAULT 'expense',
    p_include_restricted boolean DEFAULT false) RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $f$ SELECT '[]'::jsonb $f$`);
  await assert.rejects(pool.query(sql3), error => error.message === 'ie_quick_entry_rules_v3_body_drift');
  await pool.query('ROLLBACK');
  await pool.query(sql3); await pool.query(sql3); // Áp lên thân v2, rồi áp lại.
  const suggest = (items, { org = ORG, type = 'expense', restricted = false } = {}) => jwt(pool, async c =>
    (await c.query('SELECT public.ie_category_suggest_v1($1::uuid,$2::jsonb,$3,$4) value', [org, JSON.stringify(items), type, restricted])).rows[0].value);
  const keyOf = new Map([...typeId].map(([key, value]) => [value, key]));
  const label = got => got === null ? null : { key: keyOf.get(got.typeId), reason: got.reason };
  const suggestAll = async cases => {
    const out = [];
    for (let start = 0; start < cases.length; start += 100) {
      const batch = cases.slice(start, start + 100);
      out.push(...(await suggest(batch.map(c => ({ text: c.text, feeCategory: c.fee })))).map(label));
    }
    return out;
  };
  // Kết quả thân v3 (= production trước đợt này) trên mọi câu vàng: v4 chỉ được đổi câu mà luật điện lạnh bắt.
  const beforeV4 = await suggestAll(golden);
  // v4 ghim md5 thân v3 (= production 04/12/2026) hoặc thân của chính nó: thân lạ ⇒ dừng; hàm điện lạnh mang thân lạ ⇒ dừng.
  await pool.query('BEGIN');
  await pool.query(`CREATE OR REPLACE FUNCTION public.ie_category_suggest_v1(p_organization_id uuid,p_items jsonb,p_type text DEFAULT 'expense',
    p_include_restricted boolean DEFAULT false) RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $f$ SELECT '[]'::jsonb $f$`);
  await assert.rejects(pool.query(sql4), error => error.message === 'ie_quick_entry_rules_v4_body_drift');
  await pool.query('ROLLBACK');
  await pool.query('BEGIN');
  await pool.query("CREATE FUNCTION public.ie_dien_lanh_text_v1(p_text text) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path='' AS $f$ SELECT true $f$");
  await assert.rejects(pool.query(sql4), error => error.message === 'ie_quick_entry_rules_v4_helper_drift');
  await pool.query('ROLLBACK');
  await pool.query(sql4); await pool.query(sql4); // Áp lên thân v3, rồi áp lại.

  await t.test('mọi ca vàng: cùng hạng mục (rule_key) và cùng lý do với suggestCategory', async () => {
    const wrong = [];
    for (let start = 0; start < golden.length; start += 100) {
      const batch = golden.slice(start, start + 100);
      const got = await suggest(batch.map(c => ({ text: c.text, feeCategory: c.fee })));
      assert.equal(got.length, batch.length);
      batch.forEach((c, i) => {
        const value = got[i] === null ? null : { key: keyOf.get(got[i].typeId), reason: got[i].reason };
        if (got[i] !== null) assert.equal(got[i].ruleKey, value.key, 'ruleKey khớp typeId');
        if (JSON.stringify(value) !== JSON.stringify(c.expect)) wrong.push(`${c.text} [${c.fee}] ⇒ ${JSON.stringify(value)} (TS: ${JSON.stringify(c.expect)})`);
      });
    }
    assert.deepEqual(wrong, [], `${wrong.length}/${golden.length} lệch`);
    t.diagnostic(`${golden.length} ca vàng khớp`);
  });

  await t.test('v4 điện lạnh: chỉ đổi câu luật điện lạnh bắt (thành dien_lanh khoá cứng), sau ba luật dòng tiền; đúng danh sách vàng đổi', async () => {
    const afterV4 = await suggestAll(golden);
    const hit = await jwt(pool, async c => (await c.query('SELECT array_agg(public.ie_dien_lanh_text_v1(x) ORDER BY n) v FROM unnest($1::text[]) WITH ORDINALITY u(x,n)',
      [golden.map(c => c.text)])).rows[0].v);
    const flow = new Set(['bo_sung_hoan_coc', 'tra_tien_thua_khach', 'noi_bo']);
    const wrong = [];
    golden.forEach((c, i) => {
      const changed = JSON.stringify(afterV4[i]) !== JSON.stringify(beforeV4[i]);
      const cool = JSON.stringify(afterV4[i]) === JSON.stringify({ key: 'dien_lanh', reason: 'rule' });
      if (changed && !(cool && hit[i])) wrong.push(`đổi ngoài luật: ${c.text} ${JSON.stringify(beforeV4[i])} ⇒ ${JSON.stringify(afterV4[i])}`);
      if (hit[i] && !cool && !flow.has(afterV4[i]?.key)) wrong.push(`luật bắt mà không ra Điện lạnh: ${c.text} ⇒ ${JSON.stringify(afterV4[i])}`);
    });
    assert.deepEqual(wrong, []);
    for (const [text, v3, v4] of VANG_DOI_V4) {
      const i = golden.findIndex(c => c.text === text && c.fee === null);
      assert.ok(i >= 0, text);
      assert.deepEqual([beforeV4[i], golden[i].expect], [v3, v4], text);
    }
    t.diagnostic(`${golden.filter((c, i) => JSON.stringify(afterV4[i]) !== JSON.stringify(beforeV4[i])).length} câu vàng đổi so với thân v3`);
  });

  await t.test('v4 điện lạnh: chỉ phiếu CHI; công ty không có hạng mục dien_lanh dùng được thì bỏ qua luật', async () => {
    const texts = ['vệ sinh tủ lạnh', 'thay ron tủ lạnh', 'sạc gas', 'vệ sinh 2 máy giặt'];
    const cool = { key: 'dien_lanh', reason: 'rule' };
    assert.deepEqual((await suggest(texts.map(text => ({ text })))).map(label), texts.map(() => cool));
    await pool.query('BEGIN');
    try {
      // Hạng mục THU mang rule_key dien_lanh (tên không trùng chữ câu nào): chiều thu không bao giờ áp luật điện lạnh.
      await pool.query(`INSERT INTO public.income_expense_types(id,organization_id,type,name,rule_key,sort_order) VALUES('${id(950)}','${ORG}','income','Thu khác XYZ','dien_lanh',1)`);
      assert.deepEqual(await suggest(texts.map(text => ({ text })), { type: 'income' }), texts.map(() => null));
      // Hạng mục Điện lạnh bị ẩn khỏi Báo chi nhanh ⇒ luật bỏ qua, các lớp sau chạy như thân v3.
      await pool.query(`UPDATE public.income_expense_types SET quick_entry_hidden=true WHERE id='${typeId.get('dien_lanh')}'`);
      assert.deepEqual((await suggest(texts.map(text => ({ text })))).map(label),
        [{ key: 'don_ve_sinh', reason: 'rule' }, { key: 'dien_may', reason: 'rule' }, null, { key: 'don_ve_sinh', reason: 'name_overlap' }]);
    } finally { await pool.query('ROLLBACK'); }
  });

  await t.test('v4 điện lạnh: bản soi gương JS (expense-statement-input.mjs) cùng chuỗi mẫu và cùng kết quả với public.ie_dien_lanh_text_v1', async () => {
    for (const [key, pattern] of Object.entries(DIEN_LANH_PATTERNS)) assert.equal(sql4.split(`'${pattern}'`).length, 2, `mẫu ${key} có đúng một lần trong v4`);
    // Mẫu dòng tiền của định nghĩa điện lạnh = đúng chuỗi của ba luật đầu c_owner — đọc từ THÂN ĐANG SỐNG trong pg_proc sau khi áp mọi
    // migration, nên một bản sau đổi c_owner mà quên ie_dien_lanh_text_v1 (hay ngược lại) thì đỏ. Bản JS bằng đúng thân đang sống.
    const live = Object.fromEntries((await pool.query(`SELECT p.proname,p.prosrc FROM pg_catalog.pg_proc p
      WHERE p.oid IN ('public.ie_category_suggest_v1(uuid,jsonb,text,boolean)'::regprocedure,'public.ie_dien_lanh_text_v1(text)'::regprocedure)`))
      .rows.map(r => [r.proname, r.prosrc]));
    const liveArray = name => live.ie_dien_lanh_text_v1.match(new RegExp(`${name} CONSTANT text\\[\\]:=ARRAY\\['(.*?)'\\];`))[1].split("','");
    const owner = ['bo_sung_hoan_coc', 'tra_tien_thua_khach', 'noi_bo'].map(rk => {
      const m = live.ie_category_suggest_v1.match(new RegExp(`jsonb_build_array\\('${rk}',\\s*'([^']*)',\\s*'([^']*)'`));
      assert.ok(m, `c_owner đang sống thiếu ${rk}`);
      return [m[1], m[2]];
    });
    assert.deepEqual([liveArray('c_flow_acc'), liveArray('c_flow_bare')], [owner.map(o => o[0]), owner.map(o => o[1])], 'mẫu dòng tiền: định nghĩa == c_owner');
    assert.deepEqual([[...DIEN_LANH_MONEY_FLOW.acc], [...DIEN_LANH_MONEY_FLOW.bare]], [liveArray('c_flow_acc'), liveArray('c_flow_bare')], 'JS == thân đang sống');
    for (const [key, pattern] of Object.entries(DIEN_LANH_PATTERNS)) assert.ok(live.ie_dien_lanh_text_v1.includes(`'${pattern}'`), `mẫu ${key} trong thân đang sống`);
    const texts = [...new Set([...golden.map(c => c.text), 'vệ sinh may lanh', 'VSML', 'Điều Hoà', 'ĐIỀU HÒA', 'tu dong', 'thanh li may lanh', 'MUA 02 CÁI MÁY GIẶT',
      'mua giùm tủ lạnh', 'hoá đơn nước máy giặt', 'tien dien may lanh', 'nuoc may giat t11', 'nap gas', 'bom gas', 'sac ga', '', '   ', '!!!',
      'MUA RON TỦ LẠNH', 'mua phao tủ lạnh', 'mua lốc máy lạnh', 'mua remote may lanh', 'ban 2 may giat', 'ban cong may lanh', 'thanh ly tu lanh',
      'SẮM MÁY GIẶT', 'Nước máy giặt', 'dien may lanh t11', 'phi nuoc may giat', 'kiem tra dien may lanh', 'gas bếp', 'ga bep', 'nạp ga bình ga',
      'vệ sinh tu mat', 'sửa dieu hoa', 'Thay Tụ Máy Giặt', 'tra lai coc tho may lanh', 'ket so sac gas', 'chuyen tien dum anh Lam sua may lanh',
      'thoi tien khach may giat', 'hoàn lại 3 ngày tiền phòng máy lạnh hỏng', 'hoan coc khach tru tien lap may lanh',
      'MUA 2 CÁI TỤ MÁY LẠNH', 'mua vat tu sua may lanh', 'mua ong dong lap may lanh', 'may giat ban tu dong', 'nap ga xe', 'mua tụ', 'sắm ron tủ lạnh',
      'mua ron tủ lạnh, bật lửa', 'mua ga tu lanh', 'mua gas cho máy lạnh', 'mua tu dien may lanh', 'mua 1 bộ tụ, ron máy giặt', 'thanh ly ron tu lanh',
      'mua tụ kèm 2 máy lạnh', 'mua ống đồng, 2 máy lạnh', 'mua vat tu va 2 may lanh', 'mua 2 cái tụ và 1 ron cho máy giặt', 'mua ống đồng 3m lắp máy lạnh',
      'mua - tụ máy lạnh', 'mua vật tư  -  máy lạnh', 'mua vật tư kèm theo 2 máy lạnh', 'mua vật tư cùng với máy lạnh', 'mua ống đồng 2-3 m lắp máy lạnh',
      'vệ sinh máy lạnh - mua tụ', 'tháo - lắp máy lạnh', 'mua ron cho những tủ lạnh',
      ...FUZZ])];
    const rows = await jwt(pool, async c => (await c.query(`SELECT x,public.ie_quick_text_v1(x,false) a,public.ie_quick_text_v1(x,true) b,public.ie_dien_lanh_text_v1(x) hit
      FROM unnest($1::text[]) x`, [texts])).rows);
    const wrong = rows.filter(r => r.a !== quickText(r.x) || r.b !== quickText(r.x, true) || r.hit !== isDienLanhText(r.x)).map(r => r.x);
    assert.deepEqual(wrong, []);
    assert.equal(await jwt(pool, async c => (await c.query('SELECT public.ie_dien_lanh_text_v1(NULL) v')).rows[0].v), false);
    assert.equal(isDienLanhText(null), false);
    t.diagnostic(`${rows.length} câu (${FUZZ.length} câu ngẫu nhiên): JS == SQL (${rows.filter(r => r.hit).length} câu điện lạnh)`);
  });

  await t.test('chỉ hạng mục của công ty được hỏi; hạn chế chỉ khi include_restricted; chiều thu không thấy hạng mục chi', async () => {
    assert.deepEqual(await suggest([{ text: 'mua vòi nước' }], { org: FOREIGN }), [{ typeId: id(900), ruleKey: 'tien_nha', reason: 'rule' }],
      'công ty khác thấy đúng hạng mục của mình');
    const own = await suggest([{ text: 'tiền nhà tháng 10 512TT' }]);
    assert.equal(own[0].typeId, typeId.get('tien_nha'));
    assert.notEqual((await suggest([{ text: 'trả lương quản lý tháng 9' }]))[0]?.typeId, id(901), 'không có quyền hạng mục hạn chế ⇒ không bao giờ ra nó');
    assert.deepEqual((await suggest([{ text: 'trả lương quản lý tháng 9' }], { restricted: true }))[0]?.typeId, id(901));
    assert.deepEqual(await suggest([{ text: 'tiền nhà tháng 10 512TT' }], { type: 'income' }), [null]);
    assert.deepEqual(await suggest([]), []);
    assert.deepEqual(await suggest([{ text: '   ' }]), [null]);
  });

  await t.test('đầu vào sai ⇒ 22023', async () => {
    for (const items of [{ text: 'x' }, [{ text: 1 }], [{ text: 'x', feeCategory: 3 }], ['x'], Array.from({ length: 101 }, () => ({ text: 'x' })),
      [{ text: 'x'.repeat(1001) }]]) await assert.rejects(suggest(items), code('22023'), JSON.stringify(items).slice(0, 60));
    await assert.rejects(suggest([{ text: 'x' }], { type: 'EXPENSE' }), code('22023'));
    await assert.rejects(jwt(pool, c => c.query("SELECT public.ie_category_suggest_v1(NULL,'[]'::jsonb)")), code('22023'));
  });

  await t.test('sổ mặc định: gắn toà → dùng lần trước → mặc định → đầu tiên; chỉ sổ đang giữ, đúng công ty, không ảo', async () => {
    const pick = (building, last, org = ORG) => jwt(pool, async c =>
      (await c.query('SELECT public.ie_default_cashbook_v1($1::uuid,$2::uuid,$3::uuid) value', [org, building, last])).rows[0].value);
    assert.equal(await pick(BUILDING, CB_LAST), CB_BUILDING);
    assert.equal(await pick(OTHER, CB_LAST), CB_LAST, 'sổ gắn toà OTHER là ảo / công ty khác / không giữ');
    assert.equal(await pick(null, CB_NOT_HELD), CB_DEFAULT, 'sổ nhớ mà không còn giữ thì bỏ qua');
    assert.equal(await pick(null, null), CB_DEFAULT);
    await pool.query(`UPDATE public.accounts SET is_default=false WHERE id='${CB_DEFAULT}'`);
    assert.equal(await pick(null, null), CB_FIRST, 'sổ đầu theo thứ tự list_cashbooks_for_expense_v2, bỏ sổ ảo và sổ công ty khác');
    assert.equal(await pick(null, null, FOREIGN), CB_FOREIGN);
    assert.equal(await pick(null, null, id(999)), null);
  });

  await t.test('Mốc 6: bảng đứng thay SQL của vitest (goi-y-hang-muc-test.json) == hàm SQL trên đúng các danh sách hạng mục đó', async () => {
    const stub = JSON.parse(readFileSync('src/lib/quickEntry/__tests__/fixtures/goi-y-hang-muc-test.json', 'utf8'));
    const wrong = [];
    for (const [r, rows] of stub.rowsets.entries()) {
      const org = id(2000 + r), toDb = new Map(rows.map((row, j) => [row.id, id(3000 + r * 100 + j)])), fromDb = new Map([...toDb].map(([a, b]) => [b, a]));
      if (rows.length) await pool.query(`INSERT INTO public.income_expense_types(id,organization_id,type,name,category,rule_key,keywords,fee_category,sort_order,
          archived_at,system_only,manual_hidden,quick_entry_hidden,is_restricted) VALUES ${rows.map((row, j) => `(${lit(toDb.get(row.id))},${lit(org)},${lit(row.type)},
          ${lit(row.name)},${lit(row.category)},${lit(row.rule_key)},ARRAY[${(row.keywords ?? []).map(lit).join(',')}]::text[],${lit(row.fee_category)},${j},
          ${lit(row.archived_at)},${row.system_only === true},${row.manual_hidden === true},${row.quick_entry_hidden === true},${row.is_restricted === true})`).join(',')}`);
      for (const c of stub.cases.filter(x => x.rowset === r)) {
        const [got] = await suggest([{ text: c.text, feeCategory: c.fee }], { org, type: c.type, restricted: true });
        const value = got === null ? null : { id: fromDb.get(got.typeId), reason: got.reason };
        if (JSON.stringify(value) !== JSON.stringify(c.out)) wrong.push(`#${r} ${c.type} ${c.text} [${c.fee}] ⇒ ${JSON.stringify(value)} (bảng: ${JSON.stringify(c.out)})`);
      }
    }
    assert.deepEqual(wrong, [], `${wrong.length}/${stub.cases.length} lệch`);
    t.diagnostic(`${stub.cases.length} câu của bảng đứng thay khớp hàm SQL`);
  });

  await t.test('catalog: INVOKER, đúng độ biến động, anon không gọi được, search_path rỗng', async () => {
    const rows = (await pool.query(`SELECT p.proname,p.prosecdef,p.provolatile,p.proconfig,has_function_privilege('anon',p.oid,'EXECUTE') anon,
      has_function_privilege('authenticated',p.oid,'EXECUTE') auth FROM pg_proc p WHERE p.proname IN ('ie_quick_text_v1','ie_category_suggest_v1','ie_default_cashbook_v1','ie_dien_lanh_text_v1') ORDER BY 1`)).rows;
    assert.deepEqual(rows.map(r => [r.proname, r.prosecdef, r.provolatile, r.proconfig, r.anon, r.auth]), [
      ['ie_category_suggest_v1', false, 's', ['search_path=""'], false, true], ['ie_default_cashbook_v1', false, 's', ['search_path=""'], false, true],
      ['ie_dien_lanh_text_v1', false, 'i', ['search_path=""'], false, true], ['ie_quick_text_v1', false, 'i', ['search_path=""'], false, true]]);
    assert.equal((await pool.query("SELECT public.ie_quick_text_v1('Đóng TIỀN Điện, T10!') a,public.ie_quick_text_v1('Đóng TIỀN Điện, T10!',true) b")).rows[0].b,
      ' dong tien dien t10 ');
  });
});
