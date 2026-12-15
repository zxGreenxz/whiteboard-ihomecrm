// =============================================================
// sale-batch-guard.js — hai phanh cho một đợt đăng phòng trống (sale batch)
// khi worker chập chờn hoặc khởi động lại giữa đợt.
//
// 1. THỨ TỰ TRONG HỘI THOẠI (saleBatchOrderGate, chạy trước
//    validateAutomationDelivery). Một tin của đợt chỉ được gửi khi mọi tin xếp
//    trước nó của CÙNG đợt trong CÙNG hội thoại đã kết thúc (sent/failed).
//    Tick lấy 10 tin theo created_at rồi xử lý lần lượt; tin đầu bị hoãn (chưa
//    có phiên Zalo, chưa đọc được database…) thì các tin sau trong cùng lượt
//    từng được gửi trước nó. Tin phải chờ được dời `not_before` nên không đứng
//    chiếm chỗ trong 10 tin của tick (tin người gõ vẫn đi): tin đầu còn giờ hẹn
//    thì xếp hàng sau nó, mỗi tin trước một nhịp gapBetweenRoomMsgsSec; tin đầu
//    quá hạn hoặc kẹt thì giãn dần 15 s → 300 s. Khi được thả, tin từng bị hoãn
//    (WAITING_… bất kỳ: chờ phiên, chờ database, chờ tin trước) vẫn cách lần gửi
//    trước của đợt trong hội thoại một nhịp, nên phần dồn lại không bắn liền một
//    mạch vào nhóm. Không kẹt vĩnh viễn: tin chặn có
//    created_at nhỏ hơn nên tới lượt trước và tự kết thúc — gửi được, hỏng,
//    hoặc hết khung giờ.
//
// 2. TỰ DỪNG ĐỢT (saleBatchHealthGate, chạy ngay trước khi chiếm tin). Trong
//    HALT_WINDOW tin vừa kết thúc gần nhất của đợt (mọi nhóm), nếu có
//    ≥ HALT_FAILURES tin hỏng vì mạng, database hoặc worker chết giữa chừng thì
//    huỷ mọi tin còn chờ của đợt và ghi một dòng zalo_automation_runs. Đếm từ
//    database nên vẫn đúng khi worker khởi động lại liên tục (tin dở dang được
//    zalo_worker_recover_jobs_v1 ghi «worker dừng khi chưa xác nhận kết quả»).
//    Dòng nhật ký được ghi TRƯỚC khi huỷ và là dấu dừng bền: tin của đợt xuất
//    hiện sau đó (xếp lại cùng khoá, tin được recover đưa về queued) bị huỷ nốt,
//    và sau khi thu hồi, đợt đó không được dựng lại (tickSaleBatchRecovery) hay
//    gửi lại bằng lượt một lần mới (chayMotHenGio).
//
// Chỉ áp cho tin tự động của đợt (payload.tu_dong + sale_batch_id do trigger
// zalo_fence_sale_batch gắn). Tin người gõ, thông báo Lock phòng, trả lời tự
// động và lệnh thu hồi không có sale_batch_id nên đi đường cũ.
// =============================================================
import { INSTANCE_ID } from './lease.js';
import { chuanHoaBroadcast } from './automation-config.js';

export const ORDER_WAIT_MS = 15_000;
const ORDER_WAIT_MAX_MS = 300_000;
export const HALT_WINDOW = 10;
export const HALT_FAILURES = 5;
export const HALT_ERROR = 'SALE_BATCH_HALTED';
export const HALT_NO_REBUILD = 'Không gửi lại: đợt đã tự dừng vì nhiều tin hỏng do mạng, database hoặc worker khởi động lại giữa chừng.';
const DAY_MS = 86_400_000;

// Chỉ lỗi hạ tầng. Lỗi Zalo trả về sau khi đã gọi (nhóm khoá nhắn, bị mời ra…)
// cũng mang tiền tố UNKNOWN_EFFECT nhưng không nói gì về mạng nên không tính;
// PROVIDER_NOT_ADMITTED hay biên nhận bị từ chối chỉ tính khi chính lệnh RPC
// rớt mạng (thông điệp khi đó mang «fetch failed», ECONN…).
const TRANSPORT_FAILURE = new RegExp([
  'fetch failed', 'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EAI_AGAIN', 'ENOTFOUND', 'socket hang up',
  'PROVIDER_TIMEOUT', 'worker dừng khi chưa xác nhận kết quả', 'chưa ghi được kết quả', 'SESSION_CHANGED', 'AUTOMATION_UNVERIFIED',
  'Không ghi nhận được kết quả job',
].join('|'), 'i');

export function saleBatchOf(job) {
  const p = job?.payload;
  if (p?.tu_dong !== true || p.auto_reply === true) return null;
  return typeof p.sale_batch_id === 'string' && p.sale_batch_id ? p.sale_batch_id : null;
}

export const isTransportFailure = row => row?.status === 'failed' && TRANSPORT_FAILURE.test(String(row.last_error || ''));

const waitDb = (reason, now) => ({ defer: true, reason: `WAITING_DATABASE: ${reason}`.slice(0, 300), until: now + ORDER_WAIT_MS });
// Deferred at least once (session, database, earlier jobs of its batch): its
// slot may have passed while the rest of the conversation piled up behind it.
const HELD = /^WAITING_[A-Z_]+:/;

async function roomMessageGap(db, job) {
  const { data, error } = await db.from('zalo_automations').select('config')
    .eq('organization_id', job.organization_id).eq('kind', 'broadcast_vacant').maybeSingle();
  if (error) throw new Error(`chưa đọc được nhịp gửi của đợt: ${error.message}`);
  return chuanHoaBroadcast(data?.config).antiSpam.gapBetweenRoomMsgsSec * 1000;
}

// Latest provider request of the batch in this conversation (sent or uncertain).
async function lastProviderStart(db, job, batchId) {
  let query = db.from('zalo_send_queue').select('provider_started_at')
    .eq('organization_id', job.organization_id).eq('account_id', job.account_id)
    .eq('conversation_id', job.conversation_id).eq('payload->>sale_batch_id', batchId)
    .not('provider_started_at', 'is', null);
  const created = Date.parse(job.created_at);
  if (Number.isFinite(created)) query = query.gte('created_at', new Date(created - DAY_MS).toISOString());
  const { data, error } = await query.order('provider_started_at', { ascending: false }).limit(1);
  if (error) throw new Error(`chưa đọc được lần gửi trước của đợt: ${error.message}`);
  return Date.parse(data?.[0]?.provider_started_at);
}

// A held job goes no sooner than one room-message gap after the previous
// provider request of its batch here, so a released backlog keeps the pace.
async function paceRelease(db, job, batchId, now) {
  const last = await lastProviderStart(db, job, batchId);
  if (!Number.isFinite(last)) return null;
  const gap = await roomMessageGap(db, job);
  if (now >= last + gap) return null;
  return { defer: true, reason: `WAITING_PACE: giãn ${gap / 1000}s sau tin trước của đợt trong hội thoại này`, until: last + gap };
}

async function holdBehind(db, job, blockers, now) {
  const head = Date.parse(blockers[0].not_before);
  // Never due before the latest blocker: it must be processed first anyway.
  const latest = Math.max(0, ...blockers.map(row => Date.parse(row.not_before)).filter(Number.isFinite));
  const waiting = `chờ ${blockers.length} tin trước của đợt trong hội thoại này`;
  if (head > now) {
    // The head keeps its own due time: wake at this job's turn behind it, one
    // room-message gap per earlier job, not all together. No backoff step.
    const until = Math.max(latest, head + blockers.length * await roomMessageGap(db, job));
    return { defer: true, reason: `WAITING_PREVIOUS: theo giờ hẹn của tin đầu — ${waiting}`, until: Math.min(until, now + ORDER_WAIT_MAX_MS) };
  }
  // The head is overdue or held by a dead worker: back off.
  const previous = /^WAITING_PREVIOUS: (\d+)s\b/.exec(job.last_error ?? '');
  const seconds = previous ? Math.min(ORDER_WAIT_MAX_MS / 1000, Math.max(15, Number(previous[1]) * 2)) : ORDER_WAIT_MS / 1000;
  return { defer: true, reason: `WAITING_PREVIOUS: ${seconds}s — ${waiting}`,
    until: Math.min(Math.max(now + seconds * 1000, latest), now + ORDER_WAIT_MAX_MS) };
}

// The tick runs one job at a time, so our own 'processing' row seen here is a
// dead attempt whose final write was lost; zalo_worker_recover_jobs_v1 only
// settles other instances' rows, at boot. Settle it the same way now: back to
// the queue if no provider request began, otherwise UNKNOWN_EFFECT (never resent).
async function settleDeadAttempt(db, row, now) {
  const own = query => query.eq('id', row.id).eq('status', 'processing').eq('processing_instance_id', INSTANCE_ID);
  if (!row.provider_started_at) {
    const { error } = await own(db.from('zalo_send_queue').update({
      status: 'queued', processing_instance_id: null, processing_started_at: null,
      last_error: 'WAITING_DATABASE: lần trước chưa ghi được kết quả, chưa gọi Zalo nên xếp lại',
    })).is('provider_started_at', null);
    return !error;
  }
  const { data, error } = await own(db.from('zalo_send_queue').update({
    status: 'failed', processed_at: new Date(now).toISOString(),
    last_error: 'UNKNOWN_EFFECT: worker chưa ghi được kết quả sau khi đã gọi Zalo; không gửi lại tự động',
    result: { outcome: 'unknown', requires_reconciliation: true },
  })).not('provider_started_at', 'is', null).select('id');
  if (error) return false;
  const ids = [row.message_id, ...(Array.isArray(row.payload?.message_ids) ? row.payload.message_ids : [])].filter(Boolean);
  if (data?.length && ids.length) {
    const { error: messageError } = await db.from('zalo_messages').update({ status: 'failed' })
      .in('id', ids).eq('organization_id', row.organization_id).eq('account_id', row.account_id)
      .eq('conversation_id', row.conversation_id).eq('status', 'pending');
    if (messageError) return false;
  }
  return true;
}

/**
 * Trước validateAutomationDelivery: tin chờ không tốn lượt đọc nội dung sale.
 * @returns null = đi tiếp; { defer, reason, until } = để lại hàng đợi tới `until`.
 */
export async function saleBatchOrderGate(db, job, now = Date.now()) {
  const batchId = saleBatchOf(job);
  if (!batchId || !job.created_at) return null;
  const { data, error } = await db.from('zalo_send_queue')
    .select('id,status,not_before,processing_instance_id,provider_started_at,message_id,payload,organization_id,account_id,conversation_id')
    .eq('organization_id', job.organization_id).eq('account_id', job.account_id)
    .eq('conversation_id', job.conversation_id).eq('payload->>sale_batch_id', batchId)
    .in('status', ['queued', 'processing']).lt('created_at', job.created_at)
    .order('created_at', { ascending: true }).limit(100);
  if (error) return waitDb('chưa kiểm được tin trước của đợt', now);
  const blockers = [];
  for (const row of data || []) {
    if (row.status === 'processing' && row.processing_instance_id === INSTANCE_ID) {
      if (!await settleDeadAttempt(db, row, now)) return waitDb('chưa xử lý được tin trước bị kẹt của đợt', now);
      // Settled as UNKNOWN_EFFECT: finished. Requeued: it goes ahead of this job.
      if (row.provider_started_at) continue;
    }
    blockers.push(row);
  }
  try {
    if (blockers.length) return await holdBehind(db, job, blockers, now);
    return HELD.test(job.last_error ?? '') ? await paceRelease(db, job, batchId, now) : null;
  } catch (error) {
    return waitDb(error.message, now);
  }
}

/** Dấu dừng bền của đợt (dòng nhật ký haltSaleBatch ghi). `since` giới hạn lượt quét. */
export async function saleBatchHalted(db, organizationId, batchId, since = NaN) {
  let query = db.from('zalo_automation_runs').select('id')
    .eq('organization_id', organizationId).eq('kind', 'broadcast_vacant').eq('mode', 'failed')
    .eq('detail->>sale_batch', batchId).eq('detail->>auto_halt', 'true');
  if (Number.isFinite(since)) query = query.gte('created_at', new Date(since).toISOString());
  const { data, error } = await query.limit(1);
  if (error) throw new Error(`chưa đọc được trạng thái dừng của đợt: ${error.message}`);
  return data.length > 0;
}

const haltRecorded = (db, job, batchId) => saleBatchHalted(db, job.organization_id, batchId, Date.parse(job.created_at) - DAY_MS);

async function batchHealth(db, job, batchId) {
  let query = db.from('zalo_send_queue').select('id,status,last_error,processed_at')
    .eq('organization_id', job.organization_id).eq('payload->>sale_batch_id', batchId)
    .in('status', ['sent', 'failed']).not('processed_at', 'is', null);
  // A batch never spans two days; the bound lets the planner use (status, created_at).
  const created = Date.parse(job.created_at);
  if (Number.isFinite(created)) query = query.gte('created_at', new Date(created - DAY_MS).toISOString());
  const { data, error } = await query.order('processed_at', { ascending: false }).limit(HALT_WINDOW * 6);
  if (error) throw new Error(`chưa kiểm được tình trạng của đợt: ${error.message}`);
  // Chain failures, expiry and cancellations neither count nor reset the window.
  const recent = (data || []).filter(row => row.status === 'sent' || isTransportFailure(row)).slice(0, HALT_WINDOW);
  const failures = recent.filter(row => row.status === 'failed');
  if (failures.length < HALT_FAILURES) return null;
  return { failures: failures.length, window: recent.length, samples: failures.slice(0, 3).map(row => String(row.last_error).slice(0, 120)) };
}

// Cancel every still-unstarted job of the batch in all conversations. Started
// or uncertain jobs are left alone: UNKNOWN_EFFECT is never retried or hidden.
// The run row goes first and doubles as the durable stop marker, so a retry
// after a partial failure finishes the stop without a second log row.
export async function haltSaleBatch(db, job, health, { recorded = false, now = new Date() } = {}) {
  const batchId = saleBatchOf(job);
  const { data: live, error } = await db.from('zalo_send_queue').select('id,message_id,payload,conversation_id')
    .eq('organization_id', job.organization_id).eq('payload->>sale_batch_id', batchId)
    .eq('status', 'queued').is('provider_started_at', null);
  if (error) throw new Error(`chưa đọc được tin còn chờ của đợt: ${error.message}`);
  if (!live?.length) return 0;
  const conversations = new Set(live.map(row => row.conversation_id)).size;
  if (!recorded) {
    const { error: logError } = await db.from('zalo_automation_runs').insert({
      organization_id: job.organization_id, account_id: job.account_id, kind: 'broadcast_vacant', mode: 'failed',
      reason: `Tự dừng đợt đăng phòng trống: ${health.failures}/${health.window} tin vừa kết thúc gần nhất hỏng vì mạng, `
        + `database hoặc worker khởi động lại giữa chừng. Huỷ ${live.length} tin còn chờ ở ${conversations} hội thoại. `
        + 'Tin đã gửi dở không tự thu hồi và tin chưa rõ kết quả không tự gửi lại; kiểm tra mạng rồi gửi lại bằng tay.',
      detail: { sale_batch: batchId, auto_halt: true, code: 'transport_failures', so_loi: health.failures,
        cua_so: health.window, so_tin_huy: live.length, so_hoi_thoai: conversations, loi_gan_nhat: health.samples },
    });
    if (logError) throw new Error(`chưa ghi được nhật ký dừng đợt: ${logError.message}`);
  }
  const messageIds = [...new Set(live.flatMap(row => [row.message_id,
    ...(Array.isArray(row.payload?.message_ids) ? row.payload.message_ids : [])]).filter(Boolean))];
  for (let i = 0; i < messageIds.length; i += 100) {
    const { error: messageError } = await db.from('zalo_messages').update({ status: 'failed' })
      .eq('organization_id', job.organization_id).in('id', messageIds.slice(i, i + 100)).eq('status', 'pending');
    if (messageError) throw new Error(`chưa đánh dấu được tin đã huỷ: ${messageError.message}`);
  }
  const reason = `${HALT_ERROR}: đợt đã tự dừng vì nhiều tin hỏng do mạng, database hoặc worker khởi động lại giữa chừng`;
  let stopped = 0;
  const jobIds = live.map(row => row.id);
  for (let i = 0; i < jobIds.length; i += 100) {
    const { data, error: stopError } = await db.from('zalo_send_queue').update({
      status: 'failed', last_error: reason, processed_at: now.toISOString(),
      result: { outcome: 'skipped', reason: HALT_ERROR, sale_batch_unreserved: true },
    }).eq('organization_id', job.organization_id).in('id', jobIds.slice(i, i + 100))
      .eq('status', 'queued').is('provider_started_at', null).select('id');
    if (stopError) throw new Error(`chưa huỷ được tin còn chờ của đợt: ${stopError.message}`);
    stopped += data?.length ?? 0;
  }
  return stopped;
}

/**
 * Ngay trước khi chiếm tin của đợt.
 * @returns null = được gửi; { defer, reason, until } = để lại hàng đợi;
 *          { halted } = đợt đã dừng (tin này bị huỷ cùng đợt).
 */
export async function saleBatchHealthGate(db, job, now = Date.now()) {
  const batchId = saleBatchOf(job);
  if (!batchId || !job.created_at) return null;
  try {
    if (await haltRecorded(db, job, batchId)) {
      return { halted: await haltSaleBatch(db, job, null, { recorded: true, now: new Date(now) }) };
    }
    const health = await batchHealth(db, job, batchId);
    if (!health) return null;
    return { halted: await haltSaleBatch(db, job, health, { now: new Date(now) }) };
  } catch (error) {
    return waitDb(error.message, now);
  }
}
