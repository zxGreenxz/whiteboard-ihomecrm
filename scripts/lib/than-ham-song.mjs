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
  let song = null, loi = null;
  for (const { tep, sql } of docKho()) {
    if (truoc && tep >= truoc) break;
    if (!sql.includes(ham)) continue;
    const lan = [...sql.matchAll(mau)].at(-1);
    if (lan) {
      const con = sql.slice(lan.index);
      const nhan = /\bAS\s+(\$\w*\$)/i.exec(con);
      if (!nhan) throw new Error(`${ham}: định nghĩa trong ${tep || 'baseline'} không bọc thân bằng dấu đô la`);
      const a = nhan.index + nhan[0].length, b = con.indexOf(nhan[1], a);
      song = { tep: tep || 'baseline', dau: con.slice(0, a), than: con.slice(a, b), cuoi: `${nhan[1]};`, va: [] };
      loi = null; // chép lại trọn thân thì mẩu vá không khớp ở trước đó hết ý nghĩa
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
    for (const v of mauVaCua(sql).filter((x) => x.ten === ham)) {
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
