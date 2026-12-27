// Nền chung cho các test chạy thật của lõi thu chi (mot-duong-thu-chi-*-sql, sua-phieu-da-chi-sql, ghi-so-khoa-cong-ty-truoc-sql, loi-nhuan-thang-phat-sinh-sql): một cụm
// PostgreSQL tạm, dựng TỪ REPO, không có bản chép tay nào của hàm tiền.
//
// - Hàm: đi từ các RPC gốc, hàm nào được gọi thì lấy thân đang sống (scripts/lib/than-ham-song.mjs, tính cả mẩu vá). Không có
//   hàm giả. Lõi đổi, gọi thêm hàm mới thì nền tự lấy theo.
// - Bảng: CREATE TABLE, khoá chính, khoá ngoại, chỉ mục từ baseline, rồi các lệnh ALTER, CREATE INDEX của migration sau baseline; view lấy lần tạo cuối.
//   Khoá ngoại trỏ sang bảng không dựng thì bỏ. Khoá ngoại sang công ty, sổ quỹ đều giữ: chúng lấy KEY SHARE, có dự phần vào khoá chéo.
// - Trigger: chỉ các trigger ở TRIGGER bên dưới. Trigger của cọc, hoàn khách, lương, tính lại hoá đơn, sổ cam kết chi KHÔNG dựng, trừ khi test xin
//   đủ trigger của một bảng bằng `duTrigger` (mot-duong-thu-chi-ho-so.mjs).
//
// Mọi id, tên, số tiền đều là GIẢ.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { localCluster } from '../../infra/hermes-broker/crm-shared-read-sql-fixture.mjs';
import { splitSqlStatements } from '../network-center-function-bodies.mjs';
import { mauVaCua, thanHamSong } from '../lib/than-ham-song.mjs';

const THU_MUC = 'supabase/migrations';
const doc = (p) => readFileSync(p, 'utf8').replaceAll('\r', '');
export const md5 = (s) => createHash('md5').update(s, 'utf8').digest('hex');
/** Ngày ở Việt Nam, lệch `lech` ngày so với hôm nay. Lõi từ chối ngày chi ở tương lai và ngày lùi quá một năm, nên test không ghim ngày. */
export const homNay = (lech = 0) => new Date(Date.now() + 7 * 3_600_000 + lech * 86_400_000).toISOString().slice(0, 10);
export const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const MOC = JSON.parse(doc('supabase/migration-policy.json')).provisionalCutoff.version;
const tenA = readdirSync(THU_MUC).find((f) => f.endsWith('_mot_duong_thu_chi.sql'));
const tenB = readdirSync(THU_MUC).find((f) => f.endsWith('_loi_nhuan_theo_thang_phat_sinh.sql'));
const tenC = readdirSync(THU_MUC).find((f) => f.endsWith('_thu_chi_sua_phieu_da_chi.sql'));

// RPC và hàm trong mà các test gọi thẳng.
const GOC = ['public.thu_chi_chi_v1', 'public.thu_chi_chi_nhieu_v1', 'public.thu_chi_hoan_tac_v1', 'public.thu_chi_huy_v1', 'public.thu_chi_thao_tac_v1',
  'app_private.thu_chi_chi_ngay_v1', 'public.create_income_expense_v1',
  // cửa cũ: web bản cũ, app điện thoại và Hermes còn gọi; chín cửa của khối $giu_cua_cu$ thêm ở dưới
  'public.approve_income_expense_v2'];

const TRIGGER = ['a000_ie_defaults_fill', 'a001_ie_lifecycle_normalize', 'a00_ie_owned_payload_freeze', 'a01_ie_annotate_scope_delta', 'a01_ie_revise_scope_delta',
  'a02_ie_profit_lock_ins', 'a02_ie_profit_lock_upd', 'a02_ie_profit_lock_del', 'a75_ie_cancel_close_request', 'a85_finance_v2_auto_posting_bridge',
  'a85b_finance_v2_auto_posting_bridge_ins', 'a86_finance_v2_birth_provenance', 'a87_finance_v2_request_close_sync', 'set_income_expenses_updated_at',
  'trg_guard_ie_financial', 'trg_ie_check_lock_ins', 'trg_ie_check_lock_upd', 'trg_ie_check_lock_del', 'trg_ie_handover_guard', 'z95_notify_ie_ins', 'z95_notify_ie_upd',
  'z98_commission_reason', 'z99_ie_change_log', 'a00_income_expense_postings_immutable', 'a00_income_expense_posting_lines_immutable',
  'a01_ie_posting_lines_check_lock', 'a01_ie_items_check_lock', 'a00_ie_item_owned_payload_freeze', 'a00_accounts_closed_book_guard', 'trigger_auto_recalc_total_amount',
  'trigger_auto_calc_item_amount', 'set_ie_item_accounting_class', 'ie_business_result', 'ie_items_business_result', 'trigger_auto_generate_voucher_code', 'a00_ie_cancellations_append_only'];

// Hàm mà lần CREATE cuối trong repo không ra thân production, vì một migration cũ sửa thân tại chỗ bằng replace() trong khối DO. Ở đây áp lại đúng
// lần sửa đó, đoạn chữ lấy từ chính tệp ấy, rồi so md5 với bản đã ghim: lệch một ký tự là báo ngay, không chạy test trên thân sai.
const doanCua = (tep, mau) => mau.exec(doc(`${THU_MUC}/${readdirSync(THU_MUC).find((f) => f.endsWith(tep))}`))[1];
const thayMot = (than, cu, moi) => { if (than.split(cu).length !== 2) throw new Error(`đoạn neo không xuất hiện đúng một lần: ${cu.slice(0, 80)}`); return than.replace(cu, () => moi); };
const SUA_TAI_CHO = {
  // Bản xem trước phí đã được sửa tại chỗ tháng 8. Dùng bản chụp đó trước khi áp bản vá tháng 12.
  'public.preview_special_fees_v1': () => {
    const ten = 'public.preview_special_fees_v1', r = thanHamSong(ten, { truoc: '2026' });
    const va = mauVaCua(doc(`${THU_MUC}/${readdirSync(THU_MUC).find((f) => f.endsWith('_thu_chi_chu_va_luong_dot_2.sql'))}`)).find((v) => v.ten === ten);
    if (md5(r.than) !== va.md5Cu) throw new Error('Sai thân gốc ' + ten);
    return { r, than: va.cap.reduce((t, [cu, moi]) => thayMot(t, cu, moi), r.than), md5: va.md5Moi };
  },
  // Phiếu hoa hồng: 20260929154941 thêm một lời gọi vào public.create_commission_voucher, rồi 20260930101338 chép nó sang tên này và sửa ba chỗ.
  'app_private.rent_support_legacy_commission_v1': () => {
    const r = thanHamSong('public.create_commission_voucher', { truoc: '20260929154941' }), kiem = 'app_private.commission_autopay_check_v1(p_contract_id, ';
    const goi = doanCua('_commission_failure_retry.sql', /bridge constant text:='([^']+)'/), neo = "RETURN jsonb_build_object('id', v_id, 'code', v_code);";
    const than = [[neo, `${goi}\n  ${neo}`], [`${kiem}p_amount)`, `${kiem}app_private.rent_support_autopay_gross_v1(p_contract_id,p_kind,p_amount))`],
      ['INSERT INTO public.income_expenses (', 'INSERT INTO public.income_expenses (total_amount,'], [') VALUES (\n    v_uid,', ') VALUES (\n    p_amount,\n    v_uid,']].reduce((t, [cu, moi]) => thayMot(t, cu, moi), r.than);
    return { r, than, md5: '0177452b0824db833f18d01d370b6488' };
  },
  // Ô tổng Thu chi: 20260724080000 thêm p_posting tại chỗ, nên lấy thân từ baseline rồi áp mẩu vá của migration dựng view phieu_thu_chi_v1.
  'public.get_income_expense_layer_stats': () => {
    const ten = 'public.get_income_expense_layer_stats', r = thanHamSong(ten, { truoc: '2026' });
    const va = mauVaCua(doc(`${THU_MUC}/${readdirSync(THU_MUC).find((f) => f.endsWith('_doc_phieu_thu_chi.sql'))}`)).find((v) => v.ten === ten);
    return { r, than: va.cap.reduce((t, [cu, moi]) => thayMot(t, cu, moi), r.than), md5: va.md5Moi };
  },
};
/** Định nghĩa đã áp lần sửa tại chỗ, mang đúng tên `ten`. */
function suaTaiCho(ten) {
  const { r, than, md5: cho } = SUA_TAI_CHO[ten]();
  if (md5(than) !== cho) throw new Error(`${ten}: thân dựng lại có md5 ${md5(than)}, chờ ${cho}`);
  return [r.sql.replace(r.than, () => than).replace(r.ten, ten)];
}
// Hàm có hai chữ ký cùng sống.
const NHIEU_CHU_KY = {
  'app_private.resolve_finance_actor_v2': ['app_private.resolve_finance_actor_v2(\\)', 'app_private.resolve_finance_actor_v2(p_'],
};

// Hàm đổi tên bằng ALTER FUNCTION … RENAME: thân nằm dưới tên cũ, ở migration trước lần đổi tên.
const DOI_TEN = {
  'app_private.ie_spend_gate_core_v1': ['app_private.ie_spend_gate_v1', '20260926160000'],
  'app_private.profit_preview_before_house_pool_v1': ['public._profit_close_preview_core_v2', '20261126015743'],
  'app_private.house_pool_positions_before_expenses_v1': ['app_private.house_pool_positions_v1', '20261126035812'],
  'app_private.commission_reason_cancel_before_v1': ['public.cancel_income_expense_v1', '20261011074456'],
  'app_private.commission_reason_cancel_unposted_before_v1': ['public.cancel_unposted_income_expense_v2', '20261011074456'],
  // Production có thêm đoạn kiểm quyền mà lần CREATE cuối trong repo không có. Các test này không chạy tới thân đó.
  'app_private.commission_reason_compat_cancel_before_v1': ['public.ie_compat_cancel_v2', '20261011074456'],
  'app_private.rent_support_salary_payout_before_v1': ['public.salary_payout_v1', '20260930112705'],
  'app_private.invoice_rent_support_restore_before_lifecycle_v1': ['app_private.invoice_rent_support_restore_v1', '20260930113158'],
  'app_private.invoice_rent_support_quote_before_lifecycle_v1': ['app_private.invoice_rent_support_quote_v1', '20260930113158'],
  'app_private.rent_support_source_funding_before_lifecycle_v1': ['app_private.rent_support_source_funding_evidence_v1', '20260930113158'],
};
// Chín cửa cũ mà migration A viết lại: khối $giu_cua_cu$ chép thân trước A sang app_private.cu_<tên> để chạy khi công tắc tắt.
for (const [, ten, md5Cu] of doc(`${THU_MUC}/${tenA}`).matchAll(/^ {4}\('(\w+)', '[^']*', '([0-9a-f]{32})', '[0-9a-f]{32}'\)/gm)) {
  if (md5(thanHamSong(`public.${ten}`, { truoc: tenA }).than) !== md5Cu) throw new Error(`public.${ten}: thân trước ${tenA} trong repo khác md5 đã ghim`);
  DOI_TEN[`app_private.cu_${ten}`] = [`public.${ten}`, tenA];
  GOC.push(`public.${ten}`);
}

/** Định nghĩa đang sống. thanHamSong quét lại mọi migration cho từng hàm, nên chỉ hỏi nó khi hàm có mẩu vá hoặc có nhiều chữ ký;
 *  còn lại lấy lần CREATE cuối trong `lanTao`. Hàm chỉ sửa trước mốc thì lấy baseline: baseline chụp production nên đúng hơn tệp đời đó. */
function dinhNghia(ten, { lanTao, coVa }) {
  if (SUA_TAI_CHO[ten]) return suaTaiCho(ten);
  if (DOI_TEN[ten]) { const [cu, truoc] = DOI_TEN[ten]; return [thanHamSong(cu, { truoc }).sql.replace(cu, ten)]; }
  if (NHIEU_CHU_KY[ten] || coVa.has(ten)) return (NHIEU_CHU_KY[ten] ?? [ten]).map((t) => thanHamSong(t).sql);
  const con = lanTao.get(ten)(), nhan = /\bAS\s+(\$\w*\$)/i.exec(con), dau = nhan.index + nhan[0].length;
  return [`${con.slice(0, con.indexOf(nhan[1], dau) + nhan[1].length)};`];
}

const boChuThich = (sql) => sql.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ');

/** Mọi lệnh DDL về bảng, theo thứ tự thời gian: baseline rồi các migration sau mốc. */
function docLenhBang() {
  const goc = doc('supabase/baseline/schema.sql'), ra = [], kieu = [], view = new Map(), lanTao = new Map([...Object.keys(DOI_TEN), ...Object.keys(SUA_TAI_CHO)].map((t) => [t, null])), coVa = new Set();
  const ghiHam = (sql) => {
    for (const m of sql.matchAll(/^CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+((?:public|app_private)\.\w+)\s*\(/gim)) lanTao.set(m[1].toLowerCase(), () => sql.slice(m.index));
    for (const v of mauVaCua(sql)) coVa.add(v.ten);
  };
  ghiHam(goc);
  const khoi = goc.split(/\n--\n-- Name: /).slice(1);
  for (const k of khoi) {
    const dau = /^(.*?); Type: ([A-Z ]+); Schema: ([^;]+);/.exec(k);
    if (!dau) continue;
    const than = k.slice(k.indexOf('\n--\n') + 4).trim(), loai = dau[2];
    if (loai === 'TYPE') kieu.push(than);
    else if (loai === 'VIEW') view.set(`${dau[3]}.${dau[1]}`, splitSqlStatements(than)[0]);
    else if (['TABLE', 'DEFAULT', 'CONSTRAINT', 'CHECK CONSTRAINT', 'FK CONSTRAINT', 'INDEX', 'TRIGGER', 'POLICY', 'SEQUENCE', 'SEQUENCE OWNED BY'].includes(loai)) {
      for (const c of splitSqlStatements(than)) ra.push({ loai, sql: c, chuoi: loai.startsWith('SEQUENCE') ? `${dau[3]}.${dau[1]}` : null });
    }
  }
  for (const tep of readdirSync(THU_MUC).filter((f) => f.endsWith('.sql') && f.slice(0, 14) > MOC).sort()) {
    const sql = doc(`${THU_MUC}/${tep}`);
    ghiHam(sql);
    for (const m of sql.matchAll(/^CREATE\s+(?:OR\s+REPLACE\s+)?VIEW\s+((?:public|app_private)\.\w+)[^;]*;/gim)) view.set(m[1].toLowerCase(), m[0]);
    if (tep === tenA || tep === tenB || !/^\s*(?:CREATE\s+(?:TABLE|TYPE|SEQUENCE|(?:UNIQUE\s+)?INDEX|(?:CONSTRAINT\s+)?TRIGGER|POLICY)|ALTER\s+TABLE|DROP\s+(?:INDEX|TRIGGER|POLICY))\b/im.test(sql)) continue;
    for (const lenh of splitSqlStatements(sql)) {
      const c = lenh.replace(/^(?:\s|--[^\n]*\n|\/\*[\s\S]*?\*\/)*/, '');
      const loai = /^CREATE\s+TABLE/i.test(c) ? 'TABLE' : /^ALTER\s+TABLE/i.test(c) ? 'ALTER' : /^(CREATE\s+(UNIQUE\s+)?|DROP\s+)INDEX/i.test(c) ? 'INDEX'
        : /^(CREATE\s+(CONSTRAINT\s+)?|DROP\s+)TRIGGER/i.test(c) ? 'TRIGGER' : /^(CREATE|DROP|ALTER)\s+POLICY/i.test(c) ? 'POLICY' : /^CREATE\s+TYPE/i.test(c) ? 'TYPE' : /^CREATE\s+SEQUENCE/i.test(c) ? 'SEQUENCE' : null;
      if (loai === 'TYPE') kieu.push(c);
      else if (loai) ra.push({ loai, sql: c, chuoi: loai === 'SEQUENCE' ? /(?:public|app_private)\.\w+/.exec(c)?.[0] : null });
    }
  }
  return { ra, kieu, view, ham: new Set(lanTao.keys()), lanTao, coVa };
}
const LOAI_DUNG = new Set(['TABLE', 'DEFAULT', 'CONSTRAINT', 'CHECK CONSTRAINT', 'FK CONSTRAINT', 'INDEX', 'ALTER', 'SEQUENCE']);
const TEN = '"?(public|app_private)"?\\."?(\\w+)"?';
/** Bảng mà lệnh này tạo hoặc sửa. */
function bangCua({ loai, sql }) {
  const m = (loai === 'TRIGGER' || loai === 'POLICY' || (loai === 'INDEX' && !/^DROP/i.test(sql)) ? new RegExp(`\\sON\\s+(?:ONLY\\s+)?${TEN}`, 'i') : loai === 'INDEX' ? null
    : new RegExp(`^(?:CREATE|ALTER)\\s+TABLE\\s+(?:IF\\s+(?:NOT\\s+)?EXISTS\\s+)?(?:ONLY\\s+)?${TEN}`, 'i'))?.exec(sql);
  return m ? `${m[1]}.${m[2]}`.toLowerCase() : null;
}

/** Đi từ `goc` và các trigger: gom mọi hàm được gọi và mọi bảng được nhắc. */
function gom({ ra, ham, view, ...kho }, them) {
  const bangCo = new Set(ra.filter((r) => r.loai === 'TABLE').map(bangCua).filter(Boolean));
  const ngan = (tap) => { const m = new Map(); for (const t of tap) { const n = t.split('.')[1]; m.set(n, m.has(n) ? null : t); } return m; };
  const bangNgan = ngan(bangCo), hamNgan = ngan(ham);
  const a = doc(`${THU_MUC}/${tenA}`);
  // Trigger: lần tạo cuối; hai trigger mới nằm trong chính migration A, chạy ở bước sau.
  const trg = new Map(), canTrigger = [...TRIGGER, ...(them.trigger ?? [])];
  for (const r of ra.filter((x) => x.loai === 'TRIGGER' && /^CREATE/i.test(x.sql))) { const t = /TRIGGER\s+(\w+)/i.exec(r.sql)[1]; if (canTrigger.includes(t)) trg.set(`${t} ${bangCua(r)}`, r.sql); }
  const thieu = canTrigger.filter((t) => ![...trg.keys()].some((k) => k.startsWith(`${t} `)));
  if (thieu.length) throw new Error(`không thấy trigger trong repo: ${thieu.join(', ')}`);
  // `them.duTrigger`: các bảng cần MỌI trigger đang sống theo repo (lần CREATE sau cùng, chưa bị DROP).
  for (const r of ra.filter((x) => x.loai === 'TRIGGER' && (them.duTrigger ?? []).includes(bangCua(x)))) {
    const [, viec, t] = /^(CREATE|DROP)\s+(?:CONSTRAINT\s+)?TRIGGER\s+(?:IF\s+EXISTS\s+)?(\w+)/i.exec(r.sql);
    if (/^CREATE/i.test(viec)) trg.set(`${t} ${bangCua(r)}`, r.sql); else trg.delete(`${t} ${bangCua(r)}`);
  }
  const hoi = [...GOC, ...(them.goc ?? []), ...[...trg.values(), a].flatMap((s) => [...s.matchAll(/EXECUTE\s+(?:FUNCTION|PROCEDURE)\s+((?:public|app_private)\.\w+)/gi)].map((m) => m[1]))];
  const hamDung = new Map(), bang = new Set([...trg.keys()].map((k) => k.split(' ')[1])), viewDung = new Map(), daXem = new Set(), khongCo = new Set();
  // Có dữ liệu mẫu giao việc cũ kể cả khi các hàm lập phiếu không còn đọc hai bảng này.
  bang.add('public.roles');
  bang.add('public.staff_assignments');
  const theoBang = new Map();
  for (const r of ra) { const b = LOAI_DUNG.has(r.loai) && bangCua(r); if (b) theoBang.set(b, [...(theoBang.get(b) ?? []), r]); }
  let canHoTroTienPhong = false;
  const quet = (sql) => {
    const s = boChuThich(sql);
    for (const m of s.matchAll(/\b(public|app_private)\s*\.\s*(\w+)(\s*\()?/gi)) {
      const t = `${m[1]}.${m[2]}`.toLowerCase();
      if (t === 'app_private.create_invoice_rent_support_core_v1' && !ham.has(t)) {
        // Lõi được tạo động từ create_invoice_v1 nên không có dòng CREATE riêng để bộ quét lần theo.
        if (!canHoTroTienPhong) hoi.push('public.create_invoice_v1','app_private.invoice_rent_support_before_v1',
          'app_private.invoice_rent_support_items_open_v1','app_private.invoice_rent_support_items_close_v1',
          'app_private.resolve_invoice_rent_support_v1','app_private.invoice_rent_support_context_v1');
        canHoTroTienPhong = true;
        continue;
      }
      if (ham.has(t) && m[3]) hoi.push(t); else if (bangCo.has(t)) bang.add(t); else if (view.has(t)) { if (!viewDung.has(t)) { viewDung.set(t, view.get(t)); quet(view.get(t)); } } else if (m[3]) khongCo.add(t);
    }
    for (const m of s.matchAll(/(?<![.\w])(\w+)\s*\(/g)) { const t = hamNgan.get(m[1].toLowerCase()); if (t) hoi.push(t); }
    for (const m of s.matchAll(/\b(?:from|join|into|update|only)\s+(?:only\s+)?(\w+)\b(?!\s*[.(])/gi)) { const t = bangNgan.get(m[1].toLowerCase()); if (t) bang.add(t); }
  };
  // Nạp cả các hàm của policy từ baseline + các migration sau mốc, trước khi bật RLS.
  const rls = new Set(['public.income_expenses', ...(them.rls ?? [])]);
  for (const table of rls) {
    if (!bangCo.has(table)) throw new Error('Không có bảng RLS ' + table);
    bang.add(table);
  }
  const chinhSach = ra.filter((r) => r.loai === 'POLICY' && rls.has(bangCua(r))).map((r) => r.sql);
  chinhSach.forEach(quet);
  while (hoi.length || bang.size > daXem.size) {
    // Cột sinh, ràng buộc, chỉ mục của bảng cũng gọi hàm (vd. rooms.name_sort). Bảng nó trỏ khoá ngoại sang thì KHÔNG kéo theo.
    for (const b of bang) if (!daXem.has(b)) { daXem.add(b); for (const r of theoBang.get(b) ?? []) for (const m of r.sql.matchAll(/\b((?:public|app_private)\.\w+)\s*\(/g)) if (ham.has(m[1]) && !bangCo.has(m[1])) hoi.push(m[1]); }
    const ten = hoi.pop();
    if (!ten || hamDung.has(ten)) continue;
    const sql = dinhNghia(ten, kho);
    hamDung.set(ten, sql);
    quet(sql.join('\n'));
  }
  for (const m of a.matchAll(/^CREATE TABLE IF NOT EXISTS (app_private\.\w+)/gm)) khongCo.delete(m[1]);
  if (khongCo.size) throw new Error(`hàm được gọi mà repo không có định nghĩa: ${[...khongCo].join(', ')}`);
  // Lệnh dựng bảng: bỏ khoá ngoại sang bảng không dựng, và lệnh bật tắt trigger không dựng.
  const ngoai = `(?:CONSTRAINT\\s+\\w+\\s+)?FOREIGN\\s+KEY\\s*\\([^)]*\\)\\s*`, duoi = '\\s*(?:\\([^)]*\\))?(?:\\s+(?:MATCH\\s+\\w+|ON\\s+(?:DELETE|UPDATE)\\s+(?:SET\\s+NULL(?:\\s*\\([^)]*\\))?|SET\\s+DEFAULT|NO\\s+ACTION|CASCADE|RESTRICT)|(?:NOT\\s+)?DEFERRABLE|INITIALLY\\s+\\w+|NOT\\s+VALID))*';
  const boNgoai = (sql) => sql.replace(new RegExp(`(,\\s*)?(${ngoai})?REFERENCES\\s+${TEN}${duoi}`, 'gi'), (cu, phay, ca, s, t) => (bang.has(`${s}.${t}`.toLowerCase()) ? cu : ca ? '' : (phay ?? '')));
  const ddl = [];
  for (const r of ra) {
    if (/^DROP\s+INDEX/i.test(r.sql)) { ddl.push(r.sql.replace(/^DROP\s+INDEX\s+(?:CONCURRENTLY\s+)?(?:IF\s+EXISTS\s+)?/i, 'DROP INDEX IF EXISTS ')); continue; }
    if (r.loai === 'SEQUENCE' && !bangCua(r)) { if (/^CREATE/.test(r.sql) && [...bang].some((b) => theoBang.get(b).some((x) => x.sql.includes(`nextval('${r.chuoi}'`)))) ddl.push(r.sql); continue; }
    if (!LOAI_DUNG.has(r.loai) || !bang.has(bangCua(r)) || /\b(?:ENABLE|DISABLE)\s+(?:ALWAYS\s+|REPLICA\s+)?TRIGGER\b/i.test(r.sql)) continue;
    const sach = boChuThich(r.sql), sql = boNgoai(sach);
    if (sql !== sach && /^ALTER\s+TABLE[^,]*\bADD\s*$/i.test(sql.trim())) continue;
    ddl.push(sql);
  }
  return { hamDung, bang, trg: [...trg.values()], ddl: [...ddl, ...viewDung.values()], chinhSach, canHoTroTienPhong };
}

const THIEU = new Set(['42P01', '42883', '42704', '42703', '3F000']);
/** Chạy cả loạt; lệnh thiếu phụ thuộc thì thử lại lượt sau, như cách khôi phục baseline. Trả các lệnh còn hỏng. */
async function chayHet(pool, lenh) {
  let con = lenh;
  for (;;) {
    const hong = [];
    for (const l of con) {
      try { await pool.query(l); } catch (e) {
        if (!THIEU.has(e.code)) throw new Error(`${e.code} ${e.message}\n${l.slice(0, 400)}`);
        hong.push({ l, e });
      }
    }
    if (!hong.length || hong.length === con.length) return hong;
    con = hong.map((h) => h.l);
  }
}

/** Chạy phần còn lại của chính tệp migration A, B, C lên nền: bảng, trigger, chính sách, quyền, công tắc. Hàm thì nền đã dựng theo thân đang sống nên bỏ,
 *  cùng với khối vá và khối tự kiểm; quyền của hàm không dựng (lương, cọc, Hermes…) cũng bỏ. Tệp C chỉ có ALTER TABLE, docLenhBang đã đọc. */
export async function apMigration(phien, sql, boThem) {
  for (const lenh of splitSqlStatements(sql)) {
    const c = lenh.replace(/^(?:\s|--[^\n]*\n|\/\*[\s\S]*?\*\/)*/, '');
    if (/^(?:BEGIN|COMMIT|SET\s+LOCAL|DO|CREATE\s+OR\s+REPLACE\s+FUNCTION)\b/i.test(c) || boThem?.test(c)) continue;
    try { await phien.query(c); } catch (e) {
      if (!(e.code === '42883' && /^(?:REVOKE|GRANT|COMMENT|ALTER\s+FUNCTION)\b/i.test(c))) throw new Error(`${e.code} ${e.message}\n${c.slice(0, 300)}`);
    }
  }
}

/** Dựng cụm tạm với đúng phần lược đồ mà lõi thu chi chạm tới. */
async function dungNen(them) {
  const lenh = docLenhBang(), { hamDung, bang, trg, ddl, chinhSach, canHoTroTienPhong } = gom(lenh, them);
  const cum = await localCluster({ diagnostic: () => {} }, { initdbArgs: ['--no-sync', '--set=fsync=off'] });
  const { pool } = cum;
  // Lõi nuốt lỗi của phần báo tin (RAISE WARNING rồi chi tiếp). Gom lại để test thấy, không thì cảnh báo mất mà test vẫn xanh.
  const loiNuot = [];
  pool.on('connect', (c) => c.on('notice', (x) => { if (x.severity === 'WARNING') loiNuot.push(x.message); }));
  try {
    await pool.query("ALTER SYSTEM SET deadlock_timeout='100ms'");
    await pool.query('ALTER SYSTEM SET synchronous_commit=off');
    await pool.query('SELECT pg_reload_conf()');
    await pool.query(doc('supabase/baseline/platform-shim.sql'));
    await pool.query(doc('supabase/baseline/roles.sql'));
    await pool.query(`CREATE ROLE ie_detail_reader NOLOGIN NOBYPASSRLS INHERIT; GRANT authenticated TO ie_detail_reader;
      CREATE SCHEMA app_private; CREATE EXTENSION btree_gist WITH SCHEMA public; CREATE EXTENSION pg_trgm WITH SCHEMA public;
      GRANT USAGE ON SCHEMA app_private TO authenticated;
      ALTER TABLE auth.users ADD COLUMN raw_user_meta_data jsonb;
      CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub','')::uuid $$;
      CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claims',true),'')::jsonb $$;
      CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'role' $$;
      `);
    const phien = await pool.connect();
    try {
      await phien.query('SET check_function_bodies=off');
      const hong = [...await chayHet(phien, [...lenh.kieu, ...ddl, ...[...hamDung.values()].flat()]), ...await chayHet(phien, [...trg, ...chinhSach])];
      if (hong.length) throw new Error(`nền còn thiếu:\n${hong.map((h) => `${h.e.message} | ${h.l.slice(0, 160)}`).join('\n')}`);
      if (canHoTroTienPhong) {
        // Chạy đúng hai mẩu của migration gốc dành riêng cho hàm lập, không thay các hàm còn lại trên nền.
        const sql = doc(`${THU_MUC}/20260930065906_invoice_rent_support_claims.sql`);
        const tao = sql.slice(sql.indexOf('DO $migration$ DECLARE f text; old regprocedure; args text; argnames text;'),
          sql.indexOf(" old:=to_regprocedure('public.create_invoice_with_credit_v1("));
        const tu = sql.indexOf('DO $migration$ DECLARE r record; f text; anchor text; ending text; invoice_var text;');
        const quyen = sql.slice(tu, sql.indexOf('END $migration$;',tu))
          .replace(/ OR \(n\.nspname='public' AND p\.proname IN \('update_invoice_v1'.*?\)\) LOOP/,' LOOP');
        await phien.query(tao+'END $migration$;');
        await phien.query(quyen+'END $migration$;');
        const {rows:[r]} = await phien.query("SELECT md5(prosrc) h FROM pg_proc WHERE proname='create_invoice_rent_support_core_v1'");
        if (r?.h !== '61f75b0d8306583f8e35d66ac7a491be') throw new Error('Sai thân lõi lập hoá đơn có hỗ trợ tiền phòng '+r?.h);
      }
      for (const tep of [tenB, tenA]) await apMigration(phien, doc(`${THU_MUC}/${tep}`));
      await apMigration(phien, doc(`${THU_MUC}/${tenC}`), /^ALTER\s+TABLE\b/i);
      // Hàm hỏi «thấy phiếu này không» chạy bằng vai đọc riêng, chịu RLS (20260928091816); để superuser làm chủ thì ai cũng thấy hết.
      await phien.query(`ALTER TABLE public.income_expenses ENABLE ROW LEVEL SECURITY; GRANT USAGE,CREATE ON SCHEMA app_private TO ie_detail_reader;
        ALTER FUNCTION app_private.ie_supplement_can_read_v1(uuid) OWNER TO ie_detail_reader; REVOKE CREATE ON SCHEMA app_private FROM ie_detail_reader`);
      for (const table of them.rls ?? []) await phien.query('ALTER TABLE ' + table + ' ENABLE ROW LEVEL SECURITY');
      return { ...cum, loiNuot, hamDung, bang, trg };
    } finally { phien.release(); }
  } catch (e) { await pool.end(); cum.cleanup(); throw e; }
}

// ───────────────────────────── người, sổ, toà ─────────────────────────────
// CHU là chủ công ty, tự giữ sổ B. GIU_AB giữ sổ A và B, đủ quyền duyệt, đảo, huỷ. GIU_A chỉ giữ sổ A, không có quyền duyệt. LAP lập phiếu, không giữ sổ.
// NGOAI là chủ của CÔNG TY KHÁC, giữ sổ bên đó.
export const [CTY, CTY_KHAC, TOA, TOA_KHAC, CHU, GIU_AB, GIU_A, LAP, NGOAI] = [1, 2, 11, 12, 21, 22, 23, 24, 25].map(id);
export const [SO_A, SO_B, SO_KHOA, SO_KHAC, SO_SAP_CHOT] = [31, 32, 33, 34, 35].map(id);
export const LOAI_CHI = id(41);
const [LOAI_CHI_KHAC, VAI_LAP] = [42, 43].map(id);
const QUYEN = ['buildings.view', 'income_expenses.view', 'income_expenses.create', 'income_expenses.approve', 'income_expenses.reverse', 'income_expenses.cancel',
  'income_expenses.edit', 'income_expenses.edit_draft'];
/** Mức bắt đầu cảnh báo «vượt mức» của hai công ty thử. */
export const NGUONG = 500_000;

const gieoCongTy = (cty, toa, loai, ten, nguoi, so) => `
  INSERT INTO public.organizations(id,name,slug,status) VALUES('${cty}','${ten}','cty-${cty.slice(-3)}','ACTIVE');
  INSERT INTO public.buildings(id,organization_id,user_id,name,province,district,ward) VALUES('${toa}','${cty}','${CHU}','Toà thử ${toa.slice(-2)}','-','-','-');
  INSERT INTO public.income_expense_types(id,organization_id,user_id,name,type) VALUES('${loai}','${cty}','${CHU}','Chi thử','expense');
  INSERT INTO app_private.ie_auto_approve_config(organization_id,threshold) VALUES('${cty}',${NGUONG});
  INSERT INTO app_private.org_accounting_mode(organization_id,strict_mode,effective_from,reason) VALUES('${cty}',false,'2026-01-01','thu chi linh hoạt như production');
  ${so.map(([s, tenSo, khoa]) => `INSERT INTO public.accounts(id,organization_id,user_id,code,name,lock_date) VALUES('${s}','${cty}','${CHU}','SO${s.slice(-2)}','${tenSo}',${khoa ? `'${khoa}'` : 'NULL'});`).join('\n')}
  ${nguoi.map(([u, loaiTv, vai, quyen, giu], i) => {
    const k = Number(cty.slice(-3)) * 1000 + i * 10, [tv, r, rb, pv] = [k, k + 1, k + 2, k + 3].map(id);
    return `
  INSERT INTO public.organization_memberships(id,organization_id,user_id,member_type,status,valid_from) VALUES('${tv}','${cty}','${u}','${loaiTv}','ACTIVE','2020-01-01');
  INSERT INTO public.organization_roles(id,organization_id,name,is_system,system_key,status) VALUES('${r}','${cty}','${vai} ${i}',${vai === 'Chủ' ? "true,'TENANT_OWNER'" : 'false,NULL'},'ACTIVE');
  INSERT INTO public.role_bindings(id,organization_id,membership_id,role_id,valid_from) VALUES('${rb}','${cty}','${tv}','${r}','2020-01-01');
  INSERT INTO public.authorization_scopes(id,organization_id,scope_type) VALUES('${pv}','${cty}','ORGANIZATION') ON CONFLICT DO NOTHING;
  INSERT INTO public.role_binding_scopes(organization_id,role_binding_id,scope_id) SELECT '${cty}','${rb}',id FROM public.authorization_scopes WHERE organization_id='${cty}' AND scope_type='ORGANIZATION' LIMIT 1;
  ${quyen.map((q) => `INSERT INTO public.role_permissions(organization_id,role_id,permission_key,effect) VALUES('${cty}','${r}','${q}','ALLOW');`).join('\n')}
  ${giu.map((s) => `INSERT INTO public.cashbook_possession_bindings(organization_id,cashbook_id,membership_id,possession_kind,valid_from) VALUES('${cty}','${s}','${tv}','CUSTODIAN','2020-01-01');`).join('\n')}`;
  }).join('\n')}`;

const GIEO = `
  ${[[CHU, 'Người Chủ'], [GIU_AB, 'Người Giữ Hai Sổ'], [GIU_A, 'Người Giữ Một Sổ'], [LAP, 'Người Lập'], [NGOAI, 'Người Ngoài']].map(([u, ten]) => `
  INSERT INTO auth.users(id,email,raw_user_meta_data) VALUES('${u}','${u.slice(-2)}@vi-du.test','{"full_name":"${ten}"}'); INSERT INTO public.profiles(id,full_name) VALUES('${u}','${ten}');`).join('')}
  INSERT INTO storage.buckets(id,name,public) VALUES('income-expense-attachments','income-expense-attachments',true);
  INSERT INTO public.permission_definitions(key,resource,action,sensitivity,permission_domain,is_active,scope_kinds,required_dimensions)
    SELECT k,split_part(k,'.',1),split_part(k,'.',2),'MANAGE','TENANT',true,'{ORGANIZATION,AREA,BUILDING,CASHBOOK}',
      CASE WHEN split_part(k,'.',2) IN ('approve','cancel','create','restricted_create') THEN '{BUILDING}' ELSE '{}' END::text[]
      FROM unnest(ARRAY['${QUYEN.join("','")}','income_expenses.restricted_create','income_expenses.all_buildings']) k;
  ${gieoCongTy(CTY, TOA, LOAI_CHI, 'Công ty thử', [[CHU, 'OWNER', 'Chủ', QUYEN, [SO_B]], [GIU_AB, 'STAFF', 'Giữ sổ', QUYEN, [SO_A, SO_B, SO_KHOA, SO_SAP_CHOT]],
    [GIU_A, 'STAFF', 'Giữ một sổ', QUYEN.slice(0, 3), [SO_A]], [LAP, 'STAFF', 'Lập phiếu', QUYEN.slice(0, 3), []]], [[SO_A, 'Sổ A'], [SO_B, 'Sổ B'], [SO_KHOA, 'Sổ đã chốt', homNay(-20)], [SO_SAP_CHOT, 'Sổ sắp chốt']])}
  ${gieoCongTy(CTY_KHAC, TOA_KHAC, LOAI_CHI_KHAC, 'Công ty khác', [[NGOAI, 'OWNER', 'Chủ', QUYEN, [SO_KHAC]]], [[SO_KHAC, 'Sổ khác']])}
  -- Dữ liệu của bảng cũ không được phép thắng lệnh Cấm trên màn Phân quyền.
  INSERT INTO public.roles(id,organization_id,user_id,name,permissions) VALUES('${VAI_LAP}','${CTY}','${CHU}','Lập phiếu','{"income_expenses":{"create":true,"all_buildings":true}}');
  ${[GIU_AB, GIU_A, LAP].map((u) => `INSERT INTO public.staff_assignments(organization_id,user_id,staff_id,role_id) VALUES('${CTY}','${CHU}','${u}','${VAI_LAP}');`).join('\n')}
  -- Các công tắc đang bật trên production. Bộ máy chi theo cam kết để tắt: hai test này đo mức tiền của công ty.
  INSERT INTO app_private.server_feature_flags(feature_key,domain,risk_class,mode,reason,commit_sha,migration_sha256,maintenance_window_id,approval_reference)
    SELECT k,'income_expense','MONEY','ON','thử','thu',repeat('a',64),'thu','thu' FROM unnest(ARRAY['income_expense.create_draft.v1','income_expense.workflow.v2','income_expense.posting.v2','income_expense.read_semantics.v2']) k
    ON CONFLICT (feature_key) DO UPDATE SET mode='ON',commit_sha='thu',migration_sha256=repeat('a',64),maintenance_window_id='thu',approval_reference='thu';`;

// Câu lệnh của các RPC, đúng tham số web gửi (THIET-KE mục 3).
const mot1 = (ten) => (dau) => [`SELECT public.${ten}($1::jsonb) r`, [JSON.stringify(dau)]];
const [goiChi, goiChiNhieu, goiHoanTac, goiHuy, goiSua] = ['thu_chi_chi_v1', 'thu_chi_chi_nhieu_v1', 'thu_chi_hoan_tac_v1', 'thu_chi_huy_v1', 'thu_chi_sua_v1'].map(mot1);
let demMa = 0;
export const maBam = () => `lan-bam-${++demMa}`;
export const lenh = {
  chi: (ie, so, them = {}) => goiChi({ voucherId: ie, cashbookId: so, postedOn: homNay(), idempotencyKey: maBam(), ...them }),
  chiNhieu: (ds, so, them = {}) => goiChiNhieu({ voucherIds: ds, cashbookId: so, postedOn: homNay(), idempotencyKey: maBam(), ...them }),
  hoanTac: (ie, them = {}) => goiHoanTac({ voucherId: ie, reason: 'chi nhầm sổ quỹ', idempotencyKey: maBam(), ...them }),
  huy: (ie, them = {}) => goiHuy({ voucherId: ie, reason: 'lập trùng phiếu', idempotencyKey: maBam(), ...them }),
  /** Sửa phiếu. Hai phiên bản đang xem là bắt buộc nên truyền vào `them`. Cần moNen({ goc: ['public.thu_chi_sua_v1'] }). */
  sua: (ie, them = {}) => goiSua({ voucherId: ie, idempotencyKey: maBam(), ...them }),
  thaoTac: (...ds) => ['SELECT public.thu_chi_thao_tac_v1($1::uuid[]) r', [ds]],
};

const URL_ANH = 'https://du-an-thu.supabase.co/storage/v1/object/public/income-expense-attachments/';

/** Cụm đã gieo dữ liệu, kèm các phép gọi và phép đo. `them.goc`, `them.trigger`: hàm và trigger riêng của một test (vd. chốt lợi nhuận); `them.duTrigger`:
 *  các bảng cần đủ mọi trigger đang sống. */
export async function moNen(them = {}) {
  const nen = await dungNen(them), { pool } = nen;
  try { await pool.query(GIEO); } catch (e) { await pool.end(); nen.cleanup(); throw e; }
  let so = 0;
  const mot = async (sql, p) => (await pool.query(sql, p)).rows[0];

  /** Một lời gọi như PostgREST: một giao dịch, vai authenticated, claim của người bấm. Trả { ok } hoặc { ma, loi }. */
  async function goi(client, nguoi, [sql, thamSo]) {
    await client.query('BEGIN');
    try {
      await client.query("SELECT set_config('request.jwt.claims',$1,true)", [JSON.stringify({ sub: nguoi, role: 'authenticated' })]);
      await client.query('SET LOCAL ROLE authenticated');
      const { rows } = await client.query(sql, thamSo);
      await client.query('COMMIT');
      return { ok: rows[0].r };
    } catch (e) { await client.query('ROLLBACK'); return { ma: e.code, loi: e.message }; }
  }
  const bam = async (nguoi, lenh) => { const c = await pool.connect(); try { return await goi(c, nguoi, lenh); } finally { c.release(); } };

  /** Một ảnh trong kho, trả đường dẫn công khai như web lưu vào phiếu. */
  async function anh(nguoi = LAP) {
    const ten = `thu/${++so}.jpg`;
    await pool.query(`INSERT INTO storage.objects(bucket_id,name,owner,metadata) VALUES('income-expense-attachments',$1,$2,'{"size":1000,"mimetype":"image/jpeg"}')`, [ten, nguoi]);
    return URL_ANH + ten;
  }
  /** Lập phiếu chi bằng RPC thật của web. `anh`: số ảnh kèm lúc lập, hoặc mảng đường dẫn. `ky`: [từ ngày, đến ngày] của hạng mục. */
  async function lap({ nguoi = LAP, tien = 1_000_000, anh: a = 1, so: soQuy = null, ngay = homNay(-1), ky = [ngay, ngay], toa = TOA, ten = 'Phiếu thử' } = {}) {
    const ds = Array.isArray(a) ? a : await Promise.all(Array.from({ length: a }, () => anh(nguoi)));
    return bam(nguoi, [`SELECT to_jsonb(public.create_income_expense_v1('EXPENSE',$1,$2,NULL,NULL,NULL,NULL,NULL,NULL,$3,$4::jsonb,true,NULL,$5,$6::jsonb,$7)) r`,
      [ten, toa, soQuy, JSON.stringify(ds), ngay, JSON.stringify([{ income_expense_type_id: LOAI_CHI, quantity: 1, unit_price: tien, start_date: ky[0], end_date: ky[1] }]), `lap-phieu-${++so}`]]);
  }
  const phieu = (ie) => mot(`SELECT approval_status duyet, posting_status so, review_state xem, account_id "soQuy", approval_version::int "bacDuyet", posting_version::int "bacSo",
    jsonb_array_length(COALESCE(attachments,'[]')) anh FROM public.income_expenses WHERE id=$1`, [ie]);
  /** Bút toán của phiếu theo thứ tự ghi: 'POSTING -1000000 A'. */
  const butToan = async (ie) => (await pool.query(`SELECT p.event_kind||' '||l.signed_amount::bigint||' '||a.name v FROM public.income_expense_postings p
    JOIN public.income_expense_posting_lines l ON l.posting_id=p.id JOIN public.accounts a ON a.id=l.account_id WHERE p.voucher_id=$1 ORDER BY p.created_at,p.event_kind`, [ie])).rows.map((r) => r.v);
  const soDu = async (s) => Number((await mot('SELECT COALESCE(sum(signed_amount),0) t FROM public.income_expense_posting_lines WHERE account_id=$1', [s])).t);
  const batMotDuong = (bat) => pool.query(`UPDATE app_private.server_feature_flags SET mode=$1,commit_sha='thu',migration_sha256=repeat('a',64),maintenance_window_id='thu',approval_reference='thu' WHERE feature_key='thu_chi.mot_duong.v1'`, [bat ? 'ON' : 'OFF']);
  // Ép thứ tự nhiều phiên: một kết nối khác giữ đúng dòng mà các lời gọi sẽ phải chờ, đợi tới lúc MỌI lời gọi đều đang chờ rồi mới
  // thả. Không dựa vào may rủi thời gian.
  /** Gửi một lời gọi rồi đợi tới lúc nó thật sự chờ khoá; xong sớm hơn thì ca đó không đo được gì ⇒ báo luôn kết quả. */
  async function guiRoiCho(client, nguoi, cau) {
    const { rows: [{ pid }] } = await client.query('SELECT pg_backend_pid() pid');
    let som;
    const ketQua = goi(client, nguoi, cau).then((r) => (som = r));
    for (let i = 0; i < 1000 && !som; i++) {
      if ((await mot('SELECT wait_event_type w FROM pg_stat_activity WHERE pid=$1', [pid]))?.w === 'Lock') return { ketQua };
      await delay(5);
    }
    throw new Error(`lời gọi không chờ khoá: ${JSON.stringify(som)}`);
  }
  /** Giữ `giu`, cho từng lời gọi chạy tới lúc phải chờ, rồi thả cùng lúc. Trả kết quả theo thứ tự gọi. */
  async function cungLuc(giu, viec) {
    const nguoiGiu = await pool.connect(), khach = [], cho = [];
    try {
      await nguoiGiu.query('BEGIN');
      await nguoiGiu.query(...giu);
      for (const [nguoi, cau] of viec) { const c = await pool.connect(); khach.push(c); cho.push(await guiRoiCho(c, nguoi, cau)); }
      await nguoiGiu.query('COMMIT');
      return await Promise.all(cho.map((x) => x.ketQua));
    } catch (e) { await nguoiGiu.query('ROLLBACK'); await Promise.all(cho.map((x) => x.ketQua)); throw e; } finally { nguoiGiu.release(); khach.forEach((c) => c.release()); }
  }
  /** Thay thân một hàm, để chứng minh test đỏ được. */
  const datHam = async (sql) => { const c = await pool.connect(); try { await c.query('SET check_function_bodies=off'); await c.query(sql); } finally { c.release(); } };
  return { ...nen, datHam, goi, bam, guiRoiCho, cungLuc, anh, lap, phieu, butToan, soDu, batMotDuong, mot, dong: async () => { await pool.end(); nen.cleanup(); } };
}
