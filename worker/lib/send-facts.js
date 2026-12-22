// =============================================================
// send-facts.js — đọc MỘT LẦN mọi dòng mà các phép kiểm trước khi gửi một tin cần.
//
// Trước đây mỗi phép kiểm tự đọc database, nên một tin tốn khoảng 24 lệnh. Nay mỗi phép
// kiểm khai khoá nó cần (…Needs(job), đặt cạnh luật dùng nó), processJob gộp lại và hỏi
// hàm chỉ đọc zalo_worker_send_facts_v1 một lần. Luật vẫn nằm trọn ở JavaScript; hàm SQL
// chỉ trả dòng, không quyết định gì.
//
// Dữ liệu này chỉ sống trong một lần kiểm. Ngay trước mỗi lần gọi Zalo, fencedSession đọc
// lại MỚI: phòng có thể vừa có khách giữ, người dùng có thể vừa tắt.
//
// Đóng khi lỗi: không đọc được, hoặc câu trả lời thiếu một mục đã hỏi, thì cả lần đọc là
// lỗi ({ error }), không phép kiểm nào được hiểu «thiếu dòng» thành «đạt».
// =============================================================
import { sb, sleep } from './ctx.js';

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
/** Mã nằm trong payload có thể hỏng; đưa vào lệnh chung sẽ làm hỏng cả lần đọc. */
export const isUuid = value => typeof value === 'string' && UUID.test(value);

// supabase-js tự thử lại lệnh đọc GET khi mạng rớt hoặc PostgREST chưa sẵn sàng (503, 520), nhưng không
// thử lại POST. Lệnh này là POST và chỉ đọc nên thử lại ở đây, đúng ba lần và đúng quãng chờ của thư viện.
const RETRY_AFTER_MS = [1_000, 2_000, 4_000];
const TRANSIENT = new Set([0, 503, 520]);

export async function readSendFacts(job, need, db = sb) {
  for (let attempt = 0; ; attempt++) {
    let response;
    try {
      response = await db.rpc('zalo_worker_send_facts_v1', { p_org: job.organization_id, p_need: need });
    } catch (error) {
      return { error: error?.message || String(error) };
    }
    const { data, error, status } = response ?? {};
    if (error) {
      if (!TRANSIENT.has(status) || attempt >= RETRY_AFTER_MS.length) return { error: error.message || String(error) };
      await sleep(RETRY_AFTER_MS[attempt]);
      continue;
    }
    const missing = Object.keys(need).filter(key => !data || !Object.hasOwn(data, key));
    return missing.length ? { error: `thiếu dữ liệu: ${missing.join(', ')}` } : data;
  }
}
