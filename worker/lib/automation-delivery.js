import { chuanHoaBroadcast } from './automation-config.js';
import { gioVietNam, trongKhungGio } from './automation-scenario.js';
import { hasContentGuard, validateSaleContent } from './automation-content-guard.js';
import { lockGroupKeyPattern, lockNoticeKey } from './room-lock-notice.js';
import { isUuid } from './send-facts.js';

// Lượt gửi MỘT LẦN còn hiệu lực cho tin đã xếp: đang chạy hoặc đã chốt (kể cả chốt lỗi một
// phần). 'queued' chưa từng có tin; 'cancelled' là người dùng/dừng khẩn cấp đã huỷ.
const HEN_GIO_CON_GUI = new Set(['running', 'done', 'failed']);

const deliveryKind = payload => (payload.auto_reply === true ? 'auto_reply' : 'broadcast_vacant');
// A one-shot is its own authority: the schedule switch and config.recipients do
// not apply, but hours/day/due checks below do (same as zalo_worker_begin_provider_v1).
const oneshotOf = payload => (deliveryKind(payload) === 'broadcast_vacant' && payload.oneshot_id ? String(payload.oneshot_id) : null);

/**
 * Các dòng mà validateAutomationDelivery cần (send-facts.js).
 * @param {'always'|'unless_waiting'|false} [rooms] danh sách phòng là phần nặng nhất của lần đọc
 */
export function deliveryNeeds(job, rooms = 'always') {
  const p = job?.payload;
  if (p?.tu_dong !== true) return {};
  const lock = lockNoticeKey(p);
  const need = { automation: { kind: deliveryKind(p), stats: Boolean(lock) } };
  if (job.conversation_id) need.conversation = job.conversation_id;
  if (p.auto_reply === true) return need;
  if (lock) {
    need.lock = { job: job.id, conversation: job.conversation_id, room: isUuid(lock.roomId) ? lock.roomId : null,
      like: lockGroupKeyPattern(lock.roomId, lock.since) };
  }
  if (isUuid(oneshotOf(p))) need.oneshot = oneshotOf(p);
  if (rooms && hasContentGuard(job)) need.rooms = rooms;
  return need;
}

/** Lần đọc này chưa có danh sách phòng mà tin cần đối chiếu (chưa hỏi, hoặc bỏ qua vì còn tin trước). */
export const roomsUnread = (job, facts) => 'rooms' in deliveryNeeds(job)
  && (facts.rooms === undefined || facts.rooms?.skipped === true);

// Runs on rows read just before a provider side effect: configuration and recipients
// may have changed since enqueue. SQL admission also serializes stop/quota/lease checks.
export function validateAutomationDelivery(job, facts, now = new Date()) {
  if (job?.payload?.tu_dong !== true) return { ok: true };
  const kind = deliveryKind(job.payload);
  const oneshotId = oneshotOf(job.payload);
  const reject = reason => ({ ok: false, reason });
  const lock = lockNoticeKey(job.payload);
  if (facts.error) return reject('AUTOMATION_UNVERIFIED: không đọc được cấu hình hiện tại');
  const auto = facts.automation;
  if (!oneshotId && !auto?.enabled) return reject('CANCELLED_AUTOMATION: tự động hóa đã tắt');
  if (!job.conversation_id) return reject('AUTOMATION_UNVERIFIED: không đọc được người nhận hiện tại');
  const conv = facts.conversation;
  if (!conv || conv.account_id !== job.account_id || conv.organization_id !== job.organization_id) {
    return reject('REJECTED_SCOPE: người nhận tự động không còn đúng phạm vi');
  }
  if (kind === 'auto_reply') {
    return conv.is_sale_partner ? { ok: true } : reject('CANCELLED_AUTOMATION: hội thoại không còn là sale');
  }
  const config = chuanHoaBroadcast(auto?.config);
  if (lock) {
    if (conv.thread_type !== 'group' || lock.groupId !== job.conversation_id) return reject('CANCELLED_AUTOMATION: nhóm nhận tin Lock đã đổi');
    if (!auto.stats?.roomLockWatch?.some(entry => entry.id === lock.roomId && entry.since === lock.since)) {
      return reject('STALE_SALE_CONTENT: đợt Lock phòng đã thay đổi');
    }
    if (facts.lock?.already_sent !== false) return reject('CANCELLED_AUTOMATION: nhóm đã có lần gửi Lock cho đợt này');
  }
  if (oneshotId) {
    if (!facts.oneshot) return reject('AUTOMATION_UNVERIFIED: không đọc được lượt gửi một lần');
    const shot = facts.oneshot.row;
    if (!shot || shot.organization_id !== job.organization_id) {
      return reject('REJECTED_SCOPE: lượt gửi một lần không thuộc công ty này');
    }
    if (!HEN_GIO_CON_GUI.has(shot.status)) return reject('CANCELLED_AUTOMATION: lượt gửi một lần đã bị huỷ');
    if (!Array.isArray(shot.recipients) || !shot.recipients.includes(job.conversation_id)) {
      return reject('CANCELLED_AUTOMATION: hội thoại không thuộc lượt gửi một lần');
    }
    if (conv.thread_type !== 'group' || !conv.is_sale_partner) {
      return reject('CANCELLED_AUTOMATION: hội thoại không còn là nhóm sale');
    }
    // Emergency stop blocks every message of a one-shot, including a finished shot's
    // queued/processing/recovered jobs; a job created before the latest stop never
    // sends, even after the stop is lifted (mirrors app_private.zalo_oneshot_job_bi_dung_v1).
    if (facts.oneshot.last_stop) {
      const stopAt = Date.parse(facts.oneshot.last_stop);
      const jobAt = Date.parse(job.created_at);
      if (!Number.isFinite(stopAt) || !Number.isFinite(jobAt) || jobAt <= stopAt) {
        return reject('CANCELLED_AUTOMATION: tin được xếp trước lần dừng khẩn cấp');
      }
      if (!(Date.parse(facts.oneshot.last_save) > stopAt)) return reject('CANCELLED_AUTOMATION: tự động hóa đang dừng khẩn cấp');
    }
  } else if (!config.recipients.includes(job.conversation_id)) {
    return reject('CANCELLED_AUTOMATION: hội thoại đã bỏ khỏi danh sách nhận');
  }
  const scheduledAt = new Date(job.not_before || job.created_at);
  if (!Number.isFinite(scheduledAt.getTime())) return reject('EXPIRED_AUTOMATION: thiếu thời điểm gửi hợp lệ');
  if (gioVietNam(scheduledAt).ngay !== gioVietNam(now).ngay) {
    return reject('EXPIRED_AUTOMATION: không gửi danh sách phòng của ngày khác');
  }
  const window = trongKhungGio(now, config.antiSpam);
  if (!window.trong) return reject(`EXPIRED_AUTOMATION: ${window.lyDo}`);
  if (scheduledAt > now) return reject('AUTOMATION_NOT_DUE: chưa tới giờ gửi');
  return validateSaleContent(job, facts, config.template, conv.thread_type === 'group' ? config.groupBuildings[conv.thread_id] : null);
}
