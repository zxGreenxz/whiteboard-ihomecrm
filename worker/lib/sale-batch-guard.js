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
//    (kể cả đã tới hạn mà tick chưa nhặt) thì xếp hàng sau nó, mỗi tin trước một
//    nhịp gapBetweenRoomMsgsSec — WAITING_PREVIOUS khi chính tin này từng bị
//    hoãn, mất giờ hẹn, hoặc quá hạn hơn BACKLOG_AFTER_MS (phần dồn); còn lại
//    PACE_SLOT (giữ nhịp, không tính là bị hoãn). Nhịp lấy theo lần đọc gần nhất
//    của worker, chỉ đọc cấu hình khi vừa khởi động lại. Tin đầu mất
//    giờ hẹn hoặc kẹt thì giãn dần 15 s → 300 s. Không kẹt vĩnh viễn: tin chặn có
//    created_at nhỏ hơn nên tới lượt trước và tự kết thúc — gửi được, hỏng,
//    hoặc hết khung giờ.
//
// 2. NHỊP TRONG HỘI THOẠI (saleBatchPace). Mốc là tin trước của đợt trong hội
//    thoại đó đã gọi Zalo.
//    - Lượt của tin: giờ hẹn của nó, hoặc giờ hẹn tin trước + một nhịp
//      gapBetweenRoomMsgsSec nếu nhóm đã lùi. Độ trễ riêng của tin trước sau lúc
//      được chiếm (kiểm nội dung, tải album) không làm cả nhóm lùi, như trước.
//    - Tin đang bắt kịp lịch đi sau LẦN GỌI ZALO của tin trước đúng một nhịp
//      (WAITING_PACE). Tin đang bắt kịp là tin:
//      · từng bị hoãn (WAITING_… bất kỳ) hoặc mất giờ hẹn vì wakeSessionJobs;
//      · phần dồn: quá hạn hơn BACKLOG_AFTER_MS (worker tắt lâu, recover xếp
//        lại, tick quá tải);
//      · hoặc bị nhặt sớm hơn tin trước quá nửa nhịp và quá 10 giây (lateAfter:
//        độ lệch nhặt tin của tick khi lịch đúng giờ), tính theo độ
//        trễ của mỗi tin so với lượt của nó: tin trước bị tick nghẽn (album nhóm
//        khác tải lâu) giữ lại, nên nếu thả thì hai tin dồn lại hơn nửa nhịp.
//    - Tin còn lại chỉ không đi trước lượt của nó (PACE_SLOT, không tính là bị
//      hoãn). Độ trễ mà hai tin liên tiếp cùng chịu (nhóm đứng thứ tư trong tick
//      có bốn nhóm cùng giây, tải album vài giây) không phải bắt kịp: lịch rải
//      đúng giờ, kể cả nhiều nhóm chồng giờ, không bị hoãn ở đây, như trước.
//    Sau một lần lùi, phần còn lại của nhóm giữ nhịp giờ hẹn mới (mỗi tin một
//    lượt PACE_SLOT, hoãn ngay ở cổng thứ tự): độ trễ nhặt tin không cộng dồn dọc
//    nhóm. Tin đang bắt kịp chờ lần gọi Zalo thật nên cộng thêm độ trễ xử lý của
//    chính nó: phần dồn và tick quá tải xong muộn hơn lịch thay vì dồn tin. Dữ
//    liệu tin trước đến từ chính truy vấn của cổng thứ tự, nhịp từ cấu hình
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
// Lịch chạy đúng giờ mà hai tin liên tiếp của một nhóm vẫn được nhặt lệch nhau tới
// khoảng 10 giây: tick 2 s, rải 0,7–1,5 s giữa hai tin, tin của nhóm khác cùng giây
// đứng trước trong lượt, album của chúng tải lên trong cùng tick. Lệch hơn thế và hơn
// nửa nhịp mới là dồn.
const PICKUP_JITTER_MS = 10_000;
export const lateAfter = gapMs => Math.max(gapMs / 2, PICKUP_JITTER_MS);
// Muộn hơn một phút so với giờ hẹn: worker đang tồn việc (tắt lâu, recover xếp lại,
// tick quá tải), không còn là trễ do thứ tự trong tick (trong giả lập, đợt mà bản cũ
// còn chạy kịp lịch trễ dưới 40 giây). Từ đó mỗi tin cách lần gọi Zalo trước một nhịp.
// Worker ngừng dưới một phút thì chỉ luật «dồn» (lateAfter) canh phần quá hạn.
export const BACKLOG_AFTER_MS = 60_000;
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
  // A queued head with a due time keeps it, even when it fell due a while ago:
  // it only waits for a tick (one held by album uploads can run long).
  if (head > now || (blockers[0].status === 'queued' && Number.isFinite(head))) {
    // Wake at this job's turn behind it, one room-message gap per earlier job,
    // not all together. No backoff step. The gap this worker last read for the
    // organization is enough to pick the wake time (the pace check after
    // validateAutomationDelivery has the gap it has just read): read it only
    // after a restart.
    const gap = knownGap.get(job.organization_id) ?? await roomMessageGap(db, job);
    // A head that fell due counts from its own due time, not from now, so the
    // wait behind it never adds up along the group (at worst one more check: a
    // head overdue long enough gives a time already past, so this job is checked
    // again at the next tick).
    const until = Math.max(latest, head + blockers.length * gap);
    // Held (catching up, a full gap per provider request at release): this job
    // was deferred before, woken, or is part of a backlog (more than
    // BACKLOG_AFTER_MS overdue). Otherwise queueing behind earlier jobs is rhythm
    // (PACE_SLOT, not a hold): at release it keeps their slots, so pickup latency
    // never adds up along the rest of the group.
    const slot = Date.parse(job.not_before);
    const held = HELD.test(job.last_error ?? '') || !(now - slot <= BACKLOG_AFTER_MS);
    return { defer: true, reason: `${held ? 'WAITING_PREVIOUS' : 'PACE_SLOT'}: theo giờ hẹn của tin đầu — ${waiting}`,
      until: Math.min(until, now + ORDER_WAIT_MAX_MS) };
  }
  // The head has no due time (woken) or a dead worker holds it: back off.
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
    .select('id,status,last_error,not_before,processing_instance_id,processing_started_at,provider_started_at,message_id,payload,organization_id,account_id,conversation_id')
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
  // due by the pace yet waits here, before the content reads; the check after
  // validateAutomationDelivery uses the gap it has just read. A job is never let
  // through early this way, but if the owner lowers the gap mid-batch, one job
  // per conversation may still wait the old one.
  // Compared with the clock after the read: never deferred to a time already past.
  return paceDefer(job, previous, knownGap.get(job.organization_id), Date.now(), now) ?? { previous, at: now };
}

/**
 * Nhịp của tin `job` so với tin trước của đợt trong hội thoại (`previous` =
 * { started: lần gọi Zalo, slot: giờ hẹn not_before, claimed: lúc chiếm tin }, ms).
 * `pickedAt` = lúc cổng thứ tự nhặt tin (mặc định `now`). Không đọc database.
 * @returns null = tới nhịp; { defer, reason, until } = để lại hàng đợi tới `until`.
 */
export function paceDefer(job, previous, gapMs, now = Date.now(), pickedAt = now) {
  if (!Number.isFinite(previous?.started) || !Number.isFinite(gapMs) || gapMs <= 0) return null;
  const full = previous.started + gapMs;
  // This job's turn: its own slot, or one gap after the previous job's slot when
  // the group moved later. The previous job's own latency after pickup (content
  // check, album download) does not move it.
  const slot = Date.parse(job.not_before);
  const turn = Math.max(slot, previous.slot + gapMs);
  // Catching up: deferred before, woken (no slot), part of a backlog (more than
  // BACKLOG_AFTER_MS overdue: worker down, recovered, tick overloaded), or
  // picked up more than lateAfter (half a gap, at least the tick's 10 s of
  // pickup jitter) less late for its turn than the previous job was claimed for
  // its slot, so the pair would shrink by more than that (previous job held by a
  // tick blocked by uploads). Lateness the two share
  // (a group fourth in a tick of four groups due the same second) is no
  // catching up. No slot or claim time compares as NaN. Judged at pickup, so the
  // reads in between never change it. One full gap after the previous provider
  // request, as a held job always got.
  const lag = Math.max(0, pickedAt - turn);
  if (HELD.test(job.last_error ?? '') || pickedAt - slot > BACKLOG_AFTER_MS
    || !(previous.claimed - previous.slot - lag <= lateAfter(gapMs))) {
    return now >= full ? null : { defer: true, reason: `WAITING_PACE: giãn ${gapMs / 1000}s sau tin trước của đợt trong hội thoại này`, until: full };
  }
  // On its own schedule: not before its turn. Deferred it is not a hold: the
  // rest of a group that moved keeps the new slots and pickup latency never adds
  // up along it.
  return now >= turn ? null : { defer: true, reason: `PACE_SLOT: giữ nhịp ${gapMs / 1000}s theo tin trước của đợt trong hội thoại này`, until: turn };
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
