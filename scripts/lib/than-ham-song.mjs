// Thân hàm SQL ĐANG SỐNG, dựng lại từ thư mục migration: lần CREATE cuối cùng, rồi áp các mẩu vá đến sau nó.
//
// Vì sao cần: từ 25/12/2026 có migration đổi hàm bằng cách VÁ (khối `DO $va_than_ham$`, ghim md5 trước và sau) thay vì chép
// lại cả thân. Test nào chỉ lấy lần CREATE cuối sẽ đo thân cũ và xanh mãi.
//
// Mỗi mẩu vá được kiểm md5 hai đầu như lúc chạy thật: hàm có mẩu vá thì kết quả đúng bằng thân sau khi áp, hoặc ném lỗi.
// Giới hạn: migration cũ hơn từng vá thân bằng khối DO kiểu khác (replace trên pg_get_functiondef). Hàm chỉ bị vá theo kiểu
// đó, về sau không có CREATE hay mẩu vá mới, thì kết quả ở đây là thân TRƯỚC lần vá cũ. Cần chắc thì so với production.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const goc = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const THU_MUC = join(goc, 'supabase', 'migrations');
const doc = (p) => readFileSync(p, 'utf8').replaceAll('\r', '');
const md5 = (s) => createHash('md5').update(s, 'utf8').digest('hex');

let kho = null;
/** Mọi migration theo thứ tự tên, baseline đứng đầu (tên rỗng). */
function docKho() {
  kho ??= [{ tep: '', sql: doc(join(goc, 'supabase', 'baseline', 'schema.sql')) },
    ...readdirSync(THU_MUC).filter((f) => f.endsWith('.sql')).sort().map((tep) => ({ tep, sql: doc(join(THU_MUC, tep)) }))];
  return kho;
}

/** Các mẩu vá của một migration: [{ ten, md5Cu, md5Moi, cap: [[cũ, mới], …] }]. */
export function mauVaCua(sql) {
  // Một migration có thể có nhiều khối vá.
  return [...sql.matchAll(/^DO \$va_than_ham\$[\s\S]*?\n\$va_than_ham\$;/gm)].flatMap((k) => mauVaCuaKhoi(k[0]));
}
function mauVaCuaKhoi(khoi) {
  const ra = [];
  const dongHam = /^ {4}\('([a-z_]+\.[a-z0-9_]+)\([^']*\)', '([0-9a-f]{32})', '([0-9a-f]{32})', ARRAY\[\n/gm;
  for (const m of khoi.matchAll(dongHam)) {
    const cap = [];
    let i = m.index + m[0].length;
    for (;;) {
      const mo = /^ARRAY\[(\$v\d+a\$)/.exec(khoi.slice(i, i + 40));
      if (!mo) throw new Error(`${m[1]}: không đọc được mẩu vá thứ ${cap.length + 1}`);
      const a = i + mo[0].length, hetA = khoi.indexOf(mo[1], a);
      const nhanB = mo[1].replace('a$', 'b$'), b = khoi.indexOf(nhanB, hetA) + nhanB.length, hetB = khoi.indexOf(nhanB, b);
      if (hetA < 0 || hetB < 0) throw new Error(`${m[1]}: mẩu vá thứ ${cap.length + 1} hở`);
      cap.push([khoi.slice(a, hetA), khoi.slice(b, hetB)]);
      i = hetB + nhanB.length + 1; // qua dấu `]`
      if (khoi.startsWith(',\n', i)) { i += 2; continue; }
      break;
    }
    ra.push({ ten: m[1], md5Cu: m[2], md5Moi: m[3], cap });
  }
  return ra;
}

/**
 * Định nghĩa đang sống của một hàm.
 * @param {string} ten  'schema.ten', hoặc 'schema.ten(p_tham_so_dau' để chọn một bản khi hàm có nhiều chữ ký.
 * @param {{ truoc?: string }} [luaChon]  `truoc`: chỉ xét migration có tên nhỏ hơn (để dựng lại bản cũ).
 */
export function thanHamSong(ten, { truoc } = {}) {
  const [ham, thamSo = ''] = ten.split('(');
  const mau = new RegExp(`^CREATE\\s+(?:OR\\s+REPLACE\\s+)?FUNCTION\\s+${ham.replace('.', '\\.')}\\s*\\(\\s*${thamSo}`, 'gim');
  let song = null, loi = null, baseline = null;
  for (const { tep, sql } of docKho()) {
    if (truoc && tep >= truoc) break;
    const vaDuyetBoCoc = ham === 'public.set_termination_forfeit_status_v1' && tep === '20260730290000_unapprove_resets_review_state.sql';
    if (!sql.includes(ham) && !vaDuyetBoCoc) continue;
    const lan = [...sql.matchAll(mau)].at(-1);
    if (lan) {
      const con = sql.slice(lan.index);
      const nhan = /\bAS\s+(\$\w*\$)/i.exec(con);
      if (!nhan) throw new Error(`${ham}: định nghĩa trong ${tep || 'baseline'} không bọc thân bằng dấu đô la`);
      const a = nhan.index + nhan[0].length, b = con.indexOf(nhan[1], a);
      song = { tep: tep || 'baseline', dau: con.slice(0, a), than: con.slice(a, b), cuoi: `${nhan[1]};`, va: [] };
      if (!tep) baseline = song;
      loi = null; // chép lại trọn thân thì mẩu vá không khớp ở trước đó hết ý nghĩa
    }
    // 141739 vá trên thân đã qua DO $patch$ của quy trình trả phòng, không phải lần CREATE cuối.
    if (ham === 'public.terminate_contract_forfeit_impl' && tep === '20260928015559_contract_exit_case_workflow.sql') {
      const flag = 'app_private.is_contract_exit_settlement_v1(p_contract_id,p_forfeit_date)';
      const than = song?.than
        .replace("IF v_contract.status IN ('TERMINATED','EXPIRED') THEN",
          "IF v_contract.status IN ('TERMINATED','EXPIRED') AND NOT (v_contract.status = 'TERMINATED' AND " + flag + ") THEN")
        .replace(/  UPDATE contracts\s+SET status\s*=\s*'TERMINATED'[\s\S]*?WHERE id = p_contract_id;/,
          update => '  IF NOT ' + flag + ' THEN\n' + update + '\n  END IF;');
      if (!than || !sql.includes('app_private.is_contract_exit_settlement_v1(p_contract_id,') ||
          md5(than) !== 'cf6132f968dbaaa9824f43d7147ec834') throw new Error(tep + ': lệch thân bỏ cọc sau vá trả phòng');
      song = { ...song, than, va: [...song.va, tep] };
    }
    // Đối chiếu đợt cọc và xác nhận phòng pass dùng DO với cặp $a$/$b$ trước mẫu $va_than_ham$.
    if (ham === 'app_private.write_deposit_income_v1' && ['20261126030341', '20261218024630'].includes(tep.slice(0, 14))) {
      let than = song?.than;
      const cap = [...sql.matchAll(/\('app_private\.write_deposit_income_v1\([^']+\)'::regprocedure,\s*\$a\$([\s\S]*?)\$a\$,\s*\$b\$([\s\S]*?)\$b\$\)/g)];
      if (!than || cap.length !== (tep.startsWith('202611') ? 1 : 3)) throw new Error(tep + ': thiếu mẩu vá cọc');
      for (const [, cu, moi] of cap) {
        if (than.split(cu).length !== 2) throw new Error(tep + ': đoạn neo cọc không khớp');
        than = than.replace(cu, () => moi);
      }
      song = { ...song, than, va: [...song.va, tep] };
    }
    // Bản tháng 11 đã thêm chốt giữ chỗ bằng DO $revision$, trước khi có mẫu $va_than_ham$.
    // Đọc nguyên đoạn từ migration để các lần vá sau kiểm đúng thân đang chạy.
    if (ham === 'app_private.commission_reason_revise_before_v1' && tep === '20261125133852_unified_deposit_voucher_workflow.sql') {
      const guard = sql.split('guard text:=$guard$')[1]?.split('$guard$')[0];
      const anchor = "PERFORM app_private.begin_ie_flex_write_v1(p_voucher, 'REVISE');";
      if (!song || !guard || song.than.split(anchor).length !== 2) throw new Error(`${ham}: thiếu chốt giữ chỗ`);
      const than = song.than.replace(anchor, () => guard + anchor);
      if (md5(than) !== '2579cf30c46826a4b96286164e786634') throw new Error(`${ham}: lệch thân sau chốt giữ chỗ`);
      song = { ...song, than, va: [...song.va, tep] };
    }
    // Adapter báo dọn đã ghép quyết toán chuyển phòng và chốt giữ chỗ trước mẫu $va_than_ham$.
    if (ham === 'app_private.apply_contract_notice_transition_v1' && ['20261120093840', '20261219152545'].includes(tep.slice(0, 14))) {
      const adapter = sql.split('DO $adapter$')[1];
      const [cu, moi] = tep.startsWith('202611')
        ? [adapter?.match(/anchor text:='(.*)';/)?.[1], adapter?.match(/replace\(f,anchor,'(.*)'\);/)?.[1]]
          .map(s => s?.replaceAll("''", "'"))
        : sql.split("('app_private.apply_contract_notice_transition_v1(")[1]
          ?.match(/\$a\$([\s\S]*?)\$a\$,\s*\$b\$([\s\S]*?)\$b\$/)?.slice(1) ?? [];
      if (!song || !cu || !moi || song.than.split(cu).length !== 2) throw new Error(tep + ': thiếu đoạn neo của adapter báo dọn');
      song = { ...song, than: song.than.replace(cu, () => moi), va: [...song.va, tep] };
    }
    // Mẫu $patch$ tháng 7 đặt lại trạng thái duyệt cho cả cặp khi huỷ duyệt.
    if (vaDuyetBoCoc) {
      const block = sql.split('-- 2. set_termination_forfeit_status_v1')[1]?.split('$patch$;')[0];
      const strings = text => [...text.matchAll(/^    '(.*)'(?: \|\| chr\(10\) \|\||\)?;)$/gm)].map(m => m[1].replaceAll("''", "'")).join('\n');
      const old = strings(block?.split('BEGIN')[0] ?? '');
      const next = strings(block?.split('v_def := replace(v_def, v_anchor,')[1] ?? '');
      if (!song || !old || !next || song.than.split(old).length !== 2) throw new Error(tep + ': thiếu chốt duyệt cặp bỏ cọc');
      const than = song.than.replace(old, () => next);
      if (md5(than) !== 'e0da2b670f37574bcde6aa443dd97868') throw new Error(tep + ': lệch thân sau khi trả trạng thái duyệt');
      song = { ...song, than, va: [...song.va, tep] };
    }
    // Hai migration trả phòng trước hạn dùng danh sách edits trước khi có mẫu $va_than_ham$.
    if (ham === 'public.confirm_contract_return_v1' && tep === '20261124075933_tra_phong_truoc_han_ba_truong_hop.sql') {
      const patch = sql.split("(9,'public.confirm_contract_return_v1(")[1]?.split("'app.exit_early_terms_v2'),")[0];
      const parts = patch?.trimEnd().split('\n').slice(1).map(s => s.trim().match(/^(?:\|\|)?'(.*)'(?:,|\|\|chr\(10\))$/)?.[1]?.replaceAll("''", "'"));
      const [old, ...lines] = parts ?? [];
      if (!song || !old || lines.length !== 4 || lines.some(s => !s) || song.than.split(old).length !== 2) throw new Error(tep + ': thiếu chốt trả phòng ngay');
      song = { ...song, than: song.than.replace(old, () => lines.join('\n')), va: [...song.va, tep] };
    }
    if (ham === 'public.finalize_contract_exit_case_v1' && tep === '20261201225831_gop_phi_moi_gioi_ho_so_nhuong.sql') {
      const old = 'PERFORM app_private.assert_contract_transfer_exit_terms_v1(e.id,p_current_kind,p_settlement);';
      const next = 'PERFORM app_private.assert_exit_transfer_fees_v1(e.id,p_current_kind,p_settlement);';
      if (!song || !sql.includes(old) || !sql.includes(next) || song.than.split(old).length !== 2) throw new Error(tep + ': thiếu chốt phí môi giới');
      song = { ...song, than: song.than.replace(old, next), va: [...song.va, tep] };
    }
    if (tep === '20261201225831_gop_phi_moi_gioi_ho_so_nhuong.sql'
      && ['app_private.contract_exit_early_terms_link_v1','app_private.contract_exit_early_terms_on_contract_v1'].includes(ham)) {
      const edit = sql.split("'" + ham + "(")[1]?.split('\n').slice(1,3)
        .map(line => line.trim().match(/^'(.*)'\)?,$/)?.[1]?.replaceAll("''", "'"));
      if (!song || !edit?.[0] || !edit[1] || song.than.split(edit[0]).length !== 2) throw new Error(tep + ': thiếu chốt nối hồ sơ trả phòng');
      song = { ...song, than: song.than.replace(edit[0], () => edit[1]), va: [...song.va, tep] };
    }
    // Ngày kinh doanh của link khách được thêm trước mẫu $va_than_ham$.
    if (ham === 'public.get_public_latest_invoice_by_contract' && tep === '20261219152338_ly_do_hoan_va_ngay_han_hoa_don.sql') {
      const edit = /\$old\$( +[']due_date['], i\.due_date,)\$old\$, \$new\$([\s\S]*?)\$new\$/.exec(sql);
      if (!song || !edit || song.than.split(edit[1]).length !== 2) throw new Error(`${ham}: thiếu mẩu vá ngày kinh doanh`);
      const than = song.than.replace(edit[1], () => edit[2]);
      if (md5(than) !== '25c17937cef1171444cad1eb9cd4332f') throw new Error(`${ham}: lệch thân sau vá ngày kinh doanh`);
      song = { ...song, than, va: [...song.va, tep] };
    }
    for (const v of mauVaCua(sql).filter((x) => x.ten === ham)) {
      // Bản CREATE của hàm này có trước các lần sửa tại chỗ. Baseline đã có đủ
      // những lần sửa đó, khớp chính xác thân ghim trước khi tách tháng thu nợ.
      if (ham === 'app_private.effective_profit_contributions_v2' && v.md5Cu === 'cc82437d5b8c7acf81788635d82c24f0') {
        if (!baseline || md5(baseline.than) !== v.md5Cu) throw new Error(ham + ': baseline khác thân trước khi ghi tháng thu nợ');
        song = baseline;
      }
      const dang = song && md5(song.than);
      if (dang === v.md5Moi) continue;
      if (dang !== v.md5Cu) {
        loi = new Error(`${ham}: ${tep} vá thân ${v.md5Cu} nhưng repo đang dựng ra ${dang ?? 'trống'} (production từng đổi hàm này theo cách khác). Lấy thân production làm bản mẫu cho test.`);
        continue;
      }
      let than = song.than;
      for (const [cu, moi] of v.cap) {
        if (than.split(cu).length !== 2) throw new Error(`${ham}: đoạn neo trong ${tep} không xuất hiện đúng một lần`);
        than = than.replace(cu, () => moi);
      }
      if (md5(than) !== v.md5Moi) throw new Error(`${ham}: vá theo ${tep} ra thân khác bản đã ghim`);
      song = { ...song, than, va: [...song.va, tep] };
    }
  }
  if (loi) throw loi;
  if (!song) throw new Error(`Không thấy định nghĩa ${ham}`);
  return { ten: ham, tep: song.tep, va: song.va, than: song.than, sql: `${song.dau}${song.than}${song.cuoi}` };
}
