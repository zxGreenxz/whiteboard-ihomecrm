// =============================================================
// inbound-hold.js — giữ tin đến trong RAM khi database tạm hỏng, lưu lại khi nó về.
//
//   · Mỗi hội thoại một hàng: tin sau chờ tin trước xong hẳn (đã lưu hoặc đã bỏ). Kể cả lúc database
//     khoẻ, vì lệnh của tin trước có thể đang treo mà chưa ai biết là hỏng.
//   · Chỉ hỏng TẠM THỜI mới thử lại (temporaryFault). Dữ liệu sai, thiếu quyền thì thử lại cũng vậy.
//   · Phiên đóng, nick sang công ty khác hoặc mất lease thì bỏ: canSave() được hỏi lại sau mỗi lần chờ.
//   · Bỏ tin nào cũng đếm vào log. Log của tệp này không bao giờ in nội dung tin hay câu lỗi của database.
//
// Mất hẳn database quá 30 giây thì worker mất lease và tự thoát (lease.js), tin đang giữ mất theo. Vì vậy
// chỗ này cứu được các lần rớt ngắn; trần thời gian bên dưới chỉ có tác dụng khi database chập chờn.
// =============================================================
import { log } from './ctx.js';

const RETRY_MS = [1_000, 2_000, 4_000, 8_000, 15_000]; // lần sau nữa giữ 15 giây
const FLUSH_RETRY_MS = 1_000;   // đang tắt: chỉ còn vài giây nên không giãn nhịp
// Production 7 ngày tới 23/12/2026: 30 giây đông nhất có 959 tin. Mỗi tin vài KB nên đầy trần cũng chỉ vài MB.
const MAX_HELD = 2_000;
const MAX_WAIT_MS = 5 * 60_000;

/**
 * Lệnh lưu hỏng tạm thời thì trả { why, maybeSaved }, hỏng hẳn thì trả null. maybeSaved: database có thể
 * đã ghi xong mà câu trả lời không về tới đây.
 * Không dùng chung danh sách của send-facts.js: ở đó chỉ có 0, 503, 520 cho lệnh ĐỌC; lệnh ghi còn gặp hết
 * chỗ trong pool (504), quá hạn câu lệnh và khoá chờ, và phải biết lần trước đã ghi hay chưa.
 */
export function temporaryFault({ error, status }) {
  const code = String(error?.code || '');
  // Không có câu trả lời nào. Xét trước mã lỗi vì mã mạng như EPIPE trông giống mã của database.
  if (status === 0) return { why: 'mất kết nối', maybeSaved: true };
  // Database trả mã lỗi nghĩa là giao dịch đã lùi trọn: mất kết nối, hết tài nguyên, bị ngắt, kẹt khoá.
  if (/^[0-9A-Z]{5}$/.test(code)) return /^(08|53|57)|^(40001|40P01|55P03)$/.test(code) ? { why: code, maybeSaved: false } : null;
  // PostgREST: 000, 002, 003 là chưa chạy câu lệnh; 001 là đứt giữa chừng.
  if (/^PGRST00[0-3]$/.test(code)) return { why: code, maybeSaved: code === 'PGRST001' };
  return status >= 500 || status === 408 || status === 429 ? { why: `HTTP ${status}`, maybeSaved: status !== 429 } : null;
}

export function createInboundHold({ maxHeld = MAX_HELD, maxWaitMs = MAX_WAIT_MS } = {}) {
  const lines = new Map();    // hội thoại → đuôi hàng, xong khi mọi tin trong hàng đã xong
  const sleepers = new Set(); // tin đang nghỉ giữa hai lần thử
  const losses = new Map();   // lý do → số tin vừa bỏ, gộp thành một dòng log
  let unsaved = 0;            // mọi tin chưa xong, kể cả tin đang gọi database lần đầu
  let held = 0;               // riêng tin đang phải chờ
  let lost = 0;
  let flushing = false;
  const FULL = `đã giữ đủ ${maxHeld} tin`, GONE = 'phiên đã đóng, đổi công ty hoặc mất lease';

  function lose(why) {
    lost += 1;
    if (!losses.size) setTimeout(() => {
      for (const [reason, count] of losses) log(`tin đến: BỎ ${count} tin chưa lưu được (${reason}); từ lúc chạy đã bỏ ${lost}, còn giữ ${held}`);
      losses.clear();
    }, 0);
    losses.set(why, (losses.get(why) || 0) + 1);
  }

  const rest = (ms) => new Promise((resolve) => {
    const wake = () => { clearTimeout(timer); sleepers.delete(wake); resolve(); };
    const timer = setTimeout(wake, ms);
    sleepers.add(wake);
  });

  /**
   * Chạy `attempt(đã phải chờ chưa)` tới khi xong. attempt trả { retry: lý do } là hỏng tạm thời; trả gì khác
   * là kết quả cuối; ném lỗi là hỏng hẳn. Trả về kết quả cuối, hoặc undefined nếu tin bị bỏ.
   */
  async function save(line, attempt, canSave) {
    const startedAt = performance.now();
    const before = lines.get(line);
    const mine = Promise.withResolvers();
    // Đuôi hàng chỉ xong khi cả tin đứng trước đã xong: tin bị bỏ sớm không mở đường cho tin sau vượt lên.
    const tail = Promise.resolve(before).then(() => mine.promise);
    lines.set(line, tail);
    void tail.then(() => { if (lines.get(line) === tail) lines.delete(line); });
    unsaved += 1;
    let waited = false;
    const hold = () => {
      if (!waited && held < maxHeld) { waited = true; held += 1; }
      return waited;
    };
    try {
      if (before) {
        if (!hold()) return lose(FULL);
        await before;
      }
      for (let tries = 1; ; tries++) {
        const age = performance.now() - startedAt;
        if (waited && !canSave()) return lose(GONE);
        if (waited && age >= maxWaitMs) return lose(`chờ quá ${Math.round(maxWaitMs / 1000)} giây`);
        const result = await attempt(waited);
        if (!result?.retry) {
          if (result && tries > 1) log(`tin đến: lưu được ở lần thử ${tries}, sau ${Math.round((performance.now() - startedAt) / 1000)} giây`);
          return result;
        }
        if (!canSave()) return lose(GONE);
        if (!hold()) return lose(FULL);
        if (tries === 1) log(`tin đến: chưa lưu được (${result.retry}), giữ lại thử tiếp; đang giữ ${held}`);
        await rest(flushing ? FLUSH_RETRY_MS : RETRY_MS[Math.min(tries, RETRY_MS.length) - 1]);
      }
    } finally {
      if (waited) held -= 1;
      unsaved -= 1;
      mine.resolve();
    }
  }

  /**
   * Worker sắp tắt: gọi TRƯỚC khi đóng phiên. Tin của phiên còn sống lúc này vẫn được lưu sau khi listener
   * đóng (attachSession đọc session.flushing), và mọi tin thử lại ngay. Trả hàm đếm số tin chưa xong.
   */
  function flush(sessions) {
    flushing = true;
    for (const session of sessions.values()) session.flushing = true;
    for (const wake of [...sleepers]) wake();
    return () => unsaved;
  }

  return { save, flush };
}

export const inboundHold = createInboundHold();
