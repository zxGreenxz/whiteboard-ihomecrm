// =============================================================
// sale-batch-guard.js — ba phanh cho một đợt đăng phòng trống (sale batch)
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
//    quá hạn hoặc kẹt thì giãn dần 15 s → 300 s. Không kẹt vĩnh viễn: tin chặn có
//    created_at nhỏ hơn nên tới lượt trước và tự kết thúc — gửi được, hỏng,
//    hoặc hết khung giờ.
//
// 2. NHỊP TRONG HỘI THOẠI (saleBatchPace). Mốc là tin trước của đợt trong hội
//    thoại đó đã gọi Zalo.
//    - Tin đang bắt kịp lịch — từng bị hoãn (WAITING_… bất kỳ), mất giờ hẹn vì
//      wakeSessionJobs, hoặc được nhặt trễ quá PICKUP_SLACK_MS (worker tắt lâu,
//      recover xếp lại, tick nghẽn vì album tải lâu): đi sau LẦN GỌI ZALO của tin
//      trước đúng một nhịp gapBetweenRoomMsgsSec.
//    - Tin còn đúng giờ hẹn: tin trước được nhặt đúng giờ (chiếm trễ không quá
//      PICKUP_SLACK_MS, gọi Zalo trong PREP_SLACK_MS kể từ lúc chiếm) thì giữ nhịp
//      theo GIỜ HẸN của nó; tin trước đi trễ thì cũng một nhịp sau lần gọi Zalo.
//    Lịch rải đúng giờ vì thế không bao giờ bị hoãn ở đây, dù tải ảnh hay tick
//    chậm vài giây. Sau một tin đi trễ, phần còn đúng giờ của nhóm lùi theo đúng
//    khoảng trễ đó (PACE_SLOT, không tính là bị hoãn) thay vì dồn sát tin trước,
//    và giữ nhịp giờ hẹn mới nên độ trễ nhặt tin không cộng dồn. Tin đang bắt kịp
//    thì chờ đúng lần gọi Zalo thật của tin trước nên mỗi tin cộng thêm độ trễ xử
//    lý của chính nó: đợt bị nghẽn nhiều (album nhiều nhóm tải lâu) xong muộn hơn
//    lịch, đổi lại không có hai tin nào cách nhau dưới một nhịp. Dữ liệu tin trước
//    đến từ chính truy vấn của cổng thứ tự, nhịp từ cấu hình
//    validateAutomationDelivery vừa đọc; worker nhớ nhịp đó theo công ty để hoãn
//    tin chưa tới nhịp ngay ở cổng thứ tự, trước lượt đọc nội dung sale. Tin đúng
//    lịch không tốn thêm lượt đọc nào.
//
// 3. TỰ DỪNG ĐỢT (saleBatchHealthGate, chạy sau validateAutomationDelivery). Trong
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
// Tick 2 s, vài tin đứng trước trong cùng lượt và các lượt đọc trước khi chiếm
// tin: tin đúng lịch được chiếm muộn vài giây (trần một phần tư nhịp).
export const PICKUP_SLACK_MS = 5_000;
// Từ lúc chiếm tới lúc gọi Zalo: kiểm lại nội dung, tải album từ storage.
export const PREP_SLACK_MS = 10_000;
// Trần gapBetweenRoomMsgsSec (automation-config.js): lần gọi cũ hơn không còn ảnh hưởng nhịp.
const PACE_LOOKBACK_MS = 600_000;
// Một hội thoại nhận tối đa 92 tin mỗi đợt (maxRoomsPerRun ≤ 30): không chạm tới.
const ORDER_ROWS = 200;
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
// Deferred at least once (session, database, earlier jobs, a late previous
// request): it is no longer on its own schedule, so it gets the full gap.
// PACE_SLOT (a job kept in its group's rhythm) is not a hold.
const HELD = /^WAITING_[A-Z_]+:/;
// gapBetweenRoomMsgsSec (ms) last read by validateAutomationDelivery, per organization.
const knownGap = new Map();

async function roomMessageGap(db, job) {
  const { data, error } = await db.from('zalo_automations').select('config')
    .eq('organization_id', job.organization_id).eq('kind', 'broadcast_vacant').maybeSingle();
  if (error) throw new Error(`chưa đọc được nhịp gửi của đợt: ${error.message}`);
  return chuanHoaBroadcast(data?.config).antiSpam.gapBetweenRoomMsgsSec * 1000;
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
 * @returns null = không phải tin của đợt; { defer, reason, until } = để lại hàng đợi
 *          tới `until`; { previous, at } = đi tiếp, kèm tin trước của đợt trong hội
 *          thoại này đã gọi Zalo (null nếu chưa có) và lúc nhặt tin, cho saleBatchPace.
 */
export async function saleBatchOrderGate(db, job, now = Date.now()) {
  const batchId = saleBatchOf(job);
  if (!batchId || !job.created_at) return null;
  // Same read as the order check: earlier live jobs (blockers) plus earlier jobs
  // whose provider request began recently (the pace reference). A batch never
  // spans two days; the status list and that bound keep it on (status, created_at).
  let query = db.from('zalo_send_queue')
    .select('id,status,not_before,processing_instance_id,processing_started_at,provider_started_at,message_id,payload,organization_id,account_id,conversation_id')
    .eq('organization_id', job.organization_id).eq('account_id', job.account_id)
    .eq('conversation_id', job.conversation_id).eq('payload->>sale_batch_id', batchId)
    .in('status', ['queued', 'processing', 'sent', 'failed'])
    .or(`status.in.(queued,processing),provider_started_at.gte."${new Date(now - PACE_LOOKBACK_MS).toISOString()}"`)
    .lt('created_at', job.created_at);
  const created = Date.parse(job.created_at);
  if (Number.isFinite(created)) query = query.gte('created_at', new Date(created - DAY_MS).toISOString());
  const { data, error } = await query.order('created_at', { ascending: true }).limit(ORDER_ROWS);
  if (error) return waitDb('chưa kiểm được tin trước của đợt', now);
  // Never decide on a cut list: a blocker or the latest provider request could be missing.
  if (data?.length >= ORDER_ROWS) return waitDb('quá nhiều tin trước của đợt trong hội thoại này', now);
  const blockers = [];
  let previous = null;
  for (const row of data || []) {
    const started = Date.parse(row.provider_started_at);
    if (Number.isFinite(started) && (!previous || started > previous.started)) {
      previous = { started, slot: Date.parse(row.not_before), claimed: Date.parse(row.processing_started_at) };
    }
    if (row.status !== 'queued' && row.status !== 'processing') continue;
    if (row.status === 'processing' && row.processing_instance_id === INSTANCE_ID) {
      if (!await settleDeadAttempt(db, row, now)) return waitDb('chưa xử lý được tin trước bị kẹt của đợt', now);
      // Settled as UNKNOWN_EFFECT: finished. Requeued: it goes ahead of this job.
      if (row.provider_started_at) continue;
    }
    blockers.push(row);
  }
  if (blockers.length) {
    try {
      return await holdBehind(db, job, blockers, now);
    } catch (error) {
      return waitDb(error.message, now);
    }
  }
  // With the gap this worker last read for the organization, a job that is not
  // due by the pace yet waits here, before the content reads. The check after
  // validateAutomationDelivery, with the gap it has just read, has the last word.
  return paceDefer(job, previous, knownGap.get(job.organization_id), now) ?? { previous, at: now };
}

/**
 * Nhịp của tin `job` so với tin trước của đợt trong hội thoại (`previous` =
 * { started: lần gọi Zalo, slot: giờ hẹn not_before, claimed: lúc chiếm tin }, ms).
 * `pickedAt` = lúc cổng thứ tự nhặt tin (mặc định `now`). Không đọc database.
 * @returns null = tới nhịp; { defer, reason, until } = để lại hàng đợi tới `until`.
 */
export function paceDefer(job, previous, gapMs, now = Date.now(), pickedAt = now) {
  if (!Number.isFinite(previous?.started) || !Number.isFinite(gapMs) || gapMs <= 0) return null;
  const slack = Math.min(PICKUP_SLACK_MS, gapMs / 4);
  // Catching up: deferred before, woken (no slot) or picked up late. One full gap
  // after the previous provider request, as a held job always got. Judged at
  // pickup, so the reads in between never turn an on-time job into a late one.
  const slot = Date.parse(job.not_before);
  if (HELD.test(job.last_error ?? '') || !(pickedAt - slot <= slack)) {
    const until = previous.started + gapMs;
    return now >= until ? null : { defer: true, reason: `WAITING_PACE: giãn ${gapMs / 1000}s sau tin trước của đợt trong hội thoại này`, until };
  }
  // On its own schedule. Previous job picked up and sent on time: keep its slot's
  // rhythm, so pickup and upload latency neither defers this job nor adds up
  // along the group. Previous job late (no slot or claim time compares as NaN):
  // one full gap after its provider request.
  const onSlot = previous.claimed - previous.slot <= slack && previous.started - previous.claimed <= PREP_SLACK_MS;
  const until = (onSlot ? previous.slot : previous.started) + gapMs;
  // Not a hold: at its new slot the job is on schedule again, so the rest of the
  // group keeps that rhythm instead of waiting for each provider request.
  return now >= until ? null : { defer: true, reason: `PACE_SLOT: giữ nhịp ${gapMs / 1000}s theo tin trước của đợt trong hội thoại này`, until };
}

/**
 * Sau validateAutomationDelivery (gapMs = nhịp gapBetweenRoomMsgsSec nó vừa đọc,
 * tính bằng ms), trước khi chiếm tin. `order` = kết quả saleBatchOrderGate.
 * @returns null = được gửi; { defer, reason, until } = để lại hàng đợi tới `until`.
 */
export function saleBatchPace(job, order, gapMs, now = Date.now()) {
  if (!order || !Number.isFinite(gapMs) || gapMs <= 0) return null;
  knownGap.set(job.organization_id, gapMs);
  return paceDefer(job, order.previous, gapMs, now, order.at ?? now);
}

/** Cho test: quên nhịp đã nhớ theo công ty. */
export function forgetKnownGaps() {
  knownGap.clear();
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
