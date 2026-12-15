// =============================================================
// sale-batch-guard.js — hai phanh cho một đợt đăng phòng trống (sale batch)
// khi worker chập chờn hoặc khởi động lại giữa đợt.
//
// 1. THỨ TỰ TRONG HỘI THOẠI. Một tin của đợt chỉ được gửi khi mọi tin xếp
//    trước nó của CÙNG đợt trong CÙNG hội thoại đã kết thúc (sent/failed).
//    Tick lấy 10 tin theo created_at rồi xử lý lần lượt; tin đầu bị hoãn
//    (chưa có phiên Zalo, chưa đọc được database…) thì các tin sau trong cùng
//    lượt từng được gửi trước nó. Tin phải chờ được dời `not_before` theo tin
//    đứng trước, không đứng chiếm chỗ trong 10 tin của tick (tin người gõ vẫn
//    đi bình thường). Không kẹt vĩnh viễn: tin đứng trước luôn tới lượt trước
//    (created_at nhỏ hơn) và tự kết thúc — gửi được, hỏng, hoặc hết khung giờ
//    ở validateAutomationDelivery.
//
// 2. TỰ DỪNG ĐỢT. Trong HALT_WINDOW tin vừa kết thúc gần nhất của đợt (mọi
//    nhóm), nếu có ≥ HALT_FAILURES tin hỏng kiểu mạng/chưa xác nhận kết quả
//    thì huỷ mọi tin còn chờ của đợt và ghi một dòng zalo_automation_runs.
//    Đếm từ database nên vẫn đúng khi worker khởi động lại liên tục: tin dở
//    dang do worker chết được zalo_worker_recover_jobs_v1 ghi UNKNOWN_EFFECT.
//    Tin hỏng theo dây chuyền (album/vạch ngăn sau tin hỏng), hết giờ, bị huỷ
//    không tính, cũng không xoá chuỗi lỗi.
//
// Chỉ áp cho tin tự động của đợt (payload.tu_dong + sale_batch_id do trigger
// zalo_fence_sale_batch gắn). Tin người gõ, thông báo Lock phòng, trả lời tự
// động và lệnh thu hồi không có sale_batch_id nên đi đường cũ.
// =============================================================

export const ORDER_WAIT_MS = 15_000;
const ORDER_WAIT_MAX_MS = 300_000;
export const HALT_WINDOW = 10;
export const HALT_FAILURES = 5;
export const HALT_ERROR = 'SALE_BATCH_HALTED';

// UNKNOWN_EFFECT phủ mọi lỗi sau khi đã gọi Zalo (kể cả quá hạn album, worker
// chết giữa chừng); phần còn lại là lỗi trước khi gọi Zalo do database/mạng.
const TRANSPORT_FAILURE = /^(?:UNKNOWN_EFFECT|AUTOMATION_UNVERIFIED|PROVIDER_NOT_ADMITTED|SESSION_CHANGED)\b|fetch failed|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|socket hang up/i;

export function saleBatchOf(job) {
  const p = job?.payload;
  if (p?.tu_dong !== true || p.auto_reply === true) return null;
  return typeof p.sale_batch_id === 'string' && p.sale_batch_id ? p.sale_batch_id : null;
}

export const isTransportFailure = row => row?.status === 'failed' && TRANSPORT_FAILURE.test(String(row.last_error || ''));

async function earlierJobsPending(db, job, batchId, now) {
  const { data, error } = await db.from('zalo_send_queue').select('id,not_before')
    .eq('organization_id', job.organization_id).eq('account_id', job.account_id)
    .eq('conversation_id', job.conversation_id).eq('payload->>sale_batch_id', batchId)
    .in('status', ['queued', 'processing']).lt('created_at', job.created_at).limit(100);
  if (error) return { reason: 'WAITING_DATABASE: chưa kiểm được tin trước của đợt', until: now + ORDER_WAIT_MS };
  if (!data?.length) return null;
  // Follow the earliest blocker's own schedule instead of polling every tick.
  const latest = Math.max(0, ...data.map(row => Date.parse(row.not_before)).filter(Number.isFinite));
  return {
    reason: `WAITING_PREVIOUS: chờ ${data.length} tin trước của đợt trong hội thoại này`,
    until: Math.min(Math.max(now + ORDER_WAIT_MS, latest), now + ORDER_WAIT_MAX_MS),
  };
}

async function batchHealth(db, job, batchId) {
  let query = db.from('zalo_send_queue').select('id,status,last_error,processed_at')
    .eq('organization_id', job.organization_id).eq('payload->>sale_batch_id', batchId)
    .in('status', ['sent', 'failed']).not('processed_at', 'is', null);
  // A batch never spans two days; the bound lets the planner use (status, created_at).
  const created = Date.parse(job.created_at);
  if (Number.isFinite(created)) query = query.gte('created_at', new Date(created - 86_400_000).toISOString());
  const { data, error } = await query.order('processed_at', { ascending: false }).limit(HALT_WINDOW * 4);
  if (error) return { unverified: true };
  const recent = (data || []).filter(row => row.status === 'sent' || isTransportFailure(row)).slice(0, HALT_WINDOW);
  const failures = recent.filter(row => row.status === 'failed');
  if (failures.length < HALT_FAILURES) return null;
  return { failures: failures.length, window: recent.length, samples: failures.slice(0, 3).map(row => String(row.last_error).slice(0, 120)) };
}

// Cancel every still-unstarted job of the batch in all conversations. Started
// or uncertain jobs are left alone: UNKNOWN_EFFECT is never retried or hidden.
export async function haltSaleBatch(db, job, health, now = new Date()) {
  const batchId = saleBatchOf(job);
  const reason = `${HALT_ERROR}: tự dừng đợt vì ${health.failures}/${health.window} tin vừa kết thúc của đợt hỏng do mạng hoặc chưa xác nhận được kết quả`;
  const { data: stopped, error } = await db.from('zalo_send_queue').update({
    status: 'failed', last_error: reason, processed_at: now.toISOString(),
    result: { outcome: 'skipped', reason: HALT_ERROR, sale_batch_unreserved: true },
  }).eq('organization_id', job.organization_id).eq('payload->>sale_batch_id', batchId)
    .eq('status', 'queued').is('provider_started_at', null)
    .select('id,message_id,payload,conversation_id');
  if (error) throw new Error(`Chưa dừng được đợt gửi: ${error.message}`);
  if (!stopped?.length) return 0;
  const ids = [...new Set(stopped.flatMap(row => [row.message_id,
    ...(Array.isArray(row.payload?.message_ids) ? row.payload.message_ids : [])]).filter(Boolean))];
  for (let i = 0; i < ids.length; i += 100) {
    const { error: messageError } = await db.from('zalo_messages').update({ status: 'failed' })
      .eq('organization_id', job.organization_id).in('id', ids.slice(i, i + 100)).eq('status', 'pending');
    if (messageError) throw new Error(`Chưa đánh dấu được tin đã huỷ: ${messageError.message}`);
  }
  const conversations = new Set(stopped.map(row => row.conversation_id)).size;
  const { error: logError } = await db.from('zalo_automation_runs').insert({
    organization_id: job.organization_id, account_id: job.account_id, kind: 'broadcast_vacant', mode: 'failed',
    reason: `Tự dừng đợt đăng phòng trống: ${health.failures}/${health.window} tin vừa kết thúc gần nhất hỏng do mạng `
      + `hoặc chưa xác nhận được kết quả gửi. Đã huỷ ${stopped.length} tin còn chờ ở ${conversations} hội thoại. `
      + 'Tin đã gửi dở không tự thu hồi và tin chưa rõ kết quả không tự gửi lại; kiểm tra mạng rồi gửi lại bằng tay.',
    detail: { sale_batch: batchId, auto_halt: true, code: 'transport_failures', so_loi: health.failures,
      cua_so: health.window, so_tin_huy: stopped.length, so_hoi_thoai: conversations, loi_gan_nhat: health.samples },
  });
  if (logError) throw new Error(`Đã dừng đợt nhưng chưa ghi được nhật ký: ${logError.message}`);
  return stopped.length;
}

/**
 * Quyết định trước khi chiếm một tin của đợt đăng phòng.
 * @returns null = được gửi; { defer, reason, until } = để lại hàng đợi tới `until`;
 *          { halted } = đợt vừa bị dừng (tin này đã bị huỷ cùng đợt).
 */
export async function saleBatchGate(db, job, now = Date.now()) {
  const batchId = saleBatchOf(job);
  if (!batchId || !job.created_at) return null;
  const pending = await earlierJobsPending(db, job, batchId, now);
  if (pending) return { defer: true, ...pending };
  const health = await batchHealth(db, job, batchId);
  if (!health) return null;
  if (health.unverified) return { defer: true, reason: 'WAITING_DATABASE: chưa kiểm được tình trạng của đợt', until: now + ORDER_WAIT_MS };
  try {
    return { halted: await haltSaleBatch(db, job, health, new Date(now)) };
  } catch (error) {
    return { defer: true, reason: `WAITING_DATABASE: ${error.message}`.slice(0, 300), until: now + ORDER_WAIT_MS };
  }
}
