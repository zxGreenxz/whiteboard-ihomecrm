// =============================================================
// scope-guard.js — kiểm PHẠM VI của một job trước khi gọi Zalo.
//
// VÌ SAO (re-anchor bảo mật 02/09/2026, PZALO-C01 ×4 — P1):
//   Browser role vẫn INSERT thẳng được vào zalo_send_queue (grant 20260626000001
//   chưa revoke; policy _org_write FOR ALL). Trước đây worker tin nguyên
//   payload.thread_id / target_msg_id / account_id → một người có
//   chat_zalo.send trong công ty forge được job gửi/react/recall/kéo lịch sử
//   qua account khác hoặc thread không thuộc hội thoại nào — kể cả vòng qua bản
//   vá RPC zalo_load_history. Guard này chạy SAU claim queued→processing và
//   TRƯỚC mọi lời gọi provider: trượt = fail job với REJECTED_SCOPE, không gọi
//   Zalo. Thuần worker, rollback bằng deploy lại.
//
// Luật:
//   1. job.account_id phải tồn tại và cùng org với job.organization_id.
//   2. Có conversation_id → conversation phải thuộc đúng account + org, và
//      payload.thread_id (nếu có) phải TRÙNG conversation.thread_id.
//   3. Không có conversation_id nhưng có thread_id → phải khớp một hội thoại
//      của CHÍNH account đó (worker chỉ nói chuyện với thread đã biết).
//   4. load_history: chỉ cho hội thoại NHÓM đã biết; count kẹp 1..200.
//   5. react/recall/delete_for_me: target_msg_id phải là tin của đúng hội thoại
//      (account-scoped); recall thêm: tin OUT do chính job.user_id gửi.
//   6. Job không đụng thread (find_user, sticker_list) chỉ cần luật 1.
// =============================================================
import { log } from './ctx.js';
import { checkForwardSources, forwardSourceIds } from './forward-source.js';
import { isUuid } from './send-facts.js';

export const MAX_HISTORY_COUNT = 200;
const KHONG_DUNG_THREAD = new Set(['find_user', 'sticker_list']);
const CAN_TIN_DICH = new Set(['react', 'recall', 'delete_for_me']);

function bad(reason, detail) {
  return { ok: false, reason, detail: detail ?? null };
}

export function clampHistoryCount(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v < 1) return 50;
  return Math.min(Math.floor(v), MAX_HISTORY_COUNT);
}

const writableIds = job => [...new Set([job.message_id,
  ...(Array.isArray(job.payload?.message_ids) ? job.payload.message_ids : [])].filter(Boolean))];
const isMedia = p => ['image', 'file', 'voice', 'sticker'].includes(String(p.type));
// Only the exact string 'sticker' carries no file; anything else that reads as media must prove its attachments.
const hasStoredMedia = p => isMedia(p) && p.type !== 'sticker';

function attachmentRef(attachment) {
  const bucket = attachment?.bucket || 'zalo-media';
  const path = attachment?.path;
  return !['zalo-media', 'room-sale-images'].includes(bucket) || typeof path !== 'string'
    || !path || path.startsWith('/') || /[\\\x00]/.test(path)
    || path.split('/').some(segment => segment === '.' || segment === '..') ? null : { bucket, path };
}

/** Các dòng mà validateZaloCommandScope cần (send-facts.js). */
export function scopeNeeds(job) {
  const p = job?.payload || {};
  const action = String(p.action || '');
  const need = { account: job.account_id };
  if (action === 'sync_groups') return need;
  if (job.conversation_id) need.conversation = job.conversation_id;
  else if (p.thread_id != null && !KHONG_DUNG_THREAD.has(action)) {
    need.thread = { account: job.account_id, thread_id: String(p.thread_id) };
  }
  if (CAN_TIN_DICH.has(action) && p.target_msg_id) {
    need.target = { account: job.account_id, zalo_msg_id: String(p.target_msg_id) };
  }
  const ids = writableIds(job).filter(isUuid);
  if (ids.length) need.messages = ids;
  if (p.kind === 'forward_media') {
    const sources = forwardSourceIds(job);
    if (sources) need.forward = sources;
  }
  if (hasStoredMedia(p) && Array.isArray(p.attachments) && p.attachments.length <= 12) {
    // One question for the whole album, up to the first malformed path (rejected in JS).
    const refs = p.attachments.map(attachmentRef);
    const items = refs.includes(null) ? refs.slice(0, refs.indexOf(null)) : refs;
    if (items.length) need.attachments = { account: job.account_id, items };
  }
  return need;
}

/**
 * @param {object} job — dòng zalo_send_queue
 * @param {object} facts — kết quả readSendFacts(job, scopeNeeds(job))
 * @returns {{ok:true, conv:object|null, account:object} | {ok:false, reason:string, detail:any}}
 */
export function validateZaloCommandScope(job, facts) {
  const p = job?.payload || {};
  const action = String(p.action || '');
  if (!job?.account_id) return bad('job thiếu account_id');

  if (facts.error) return bad('không đọc được account', facts.error);
  const account = facts.account;
  if (!account) return bad('account không tồn tại', job.account_id);
  if (!job.organization_id || account.organization_id !== job.organization_id) {
    return bad('account khác org với job', { account: account.organization_id, job: job.organization_id });
  }

  if (action === 'sync_groups') {
    if (job.conversation_id || job.message_id || Object.keys(p).some(k => k !== 'action')) {
      return bad('đồng bộ nhóm chỉ dùng tài khoản');
    }
    return { ok: true, conv: null, account };
  }

  let conv = null;
  if (job.conversation_id) {
    conv = facts.conversation;
    if (!conv) return bad('conversation không tồn tại', job.conversation_id);
    if (conv.account_id !== job.account_id) return bad('conversation thuộc account khác', conv.account_id);
    if (conv.organization_id !== account.organization_id) return bad('conversation khác org', conv.organization_id);
    if (p.thread_id != null && String(p.thread_id) !== String(conv.thread_id)) {
      return bad('payload.thread_id lệch conversation', { payload: String(p.thread_id), conv: String(conv.thread_id) });
    }
  } else if (p.thread_id != null && !KHONG_DUNG_THREAD.has(action)) {
    conv = facts.thread;
    if (!conv) return bad('thread_id không thuộc hội thoại nào của account', String(p.thread_id));
  }

  if (action === 'load_history') {
    if (!conv) return bad('load_history cần hội thoại đã biết');
    if (conv.thread_type !== 'group') return bad('load_history chỉ cho hội thoại nhóm', conv.thread_type);
  }

  if (CAN_TIN_DICH.has(action)) {
    if (!p.target_msg_id) return bad(`${action} thiếu target_msg_id`);
    if (!conv) return bad(`${action} cần hội thoại đã biết`);
    const msg = facts.target;
    if (!msg || msg.conversation_id !== conv.id) return bad('target_msg_id không thuộc hội thoại', String(p.target_msg_id));
    if (action === 'recall') {
      if (msg.direction !== 'out') return bad('chỉ thu hồi được tin đi', msg.direction);
      if (msg.sent_by && job.user_id && msg.sent_by !== job.user_id) return bad('chỉ thu hồi được tin do chính mình gửi', msg.sent_by);
    }
  }

  // Every writable row identifier is checked, including IDs nested in media
  // payloads. Never let service-role persistence touch an unrelated message.
  if (p.message_ids != null && !Array.isArray(p.message_ids)) return bad('message_ids phải là mảng');
  const ids = writableIds(job);
  if (ids.length) {
    if (!conv) return bad('message_ids cần hội thoại đã biết');
    const messages = new Map((facts.messages ?? []).map(row => [row.id, row]));
    for (const id of ids) {
      if (!isUuid(id)) return bad('không đọc được message_ids', id);
      const msg = messages.get(id.toLowerCase());
      if (!msg || msg.account_id !== job.account_id || msg.organization_id !== job.organization_id
        || msg.conversation_id !== conv.id || msg.direction !== 'out') return bad('message_ids ngoài phạm vi', id);
    }
  }

  if (p.kind === 'forward_media') {
    if (!conv || !ids.length) return bad('chuyển tiếp cần hội thoại và message_ids hợp lệ');
    try { checkForwardSources(job, facts.forward); }
    catch (error) { return bad(error.message.startsWith('FORWARD_DATABASE:') ? 'không đọc được nguồn chuyển tiếp' : error.message); }
  }

  if (isMedia(p)) {
    if (!conv || !ids.length) return bad('job media cần hội thoại và message_ids hợp lệ');
    if (hasStoredMedia(p)) {
      if (!Array.isArray(p.attachments) || !p.attachments.length || p.attachments.length > 12) return bad('attachments không hợp lệ');
      for (const [index, attachment] of p.attachments.entries()) {
        const ref = attachmentRef(attachment);
        if (!ref) return bad('attachment bucket/path không hợp lệ');
        // Sale images have user-based paths, not org-based paths. The DB checks
        // their reference in rooms/buildings of this organization. Table images
        // may belong to another account in the same org (shared broadcast).
        if (facts.attachments?.[index] !== true) return bad('attachment ngoài phạm vi', ref.path);
      }
    }
  }

  return { ok: true, conv, account };
}

/** Ghi lý do từ chối gọn cho last_error (jobFail cắt 300 ký tự). */
export function formatScopeRejection(res) {
  const detail = res.detail == null ? '' : ` ${typeof res.detail === 'string' ? res.detail : JSON.stringify(res.detail)}`;
  return `REJECTED_SCOPE: ${res.reason}${detail}`;
}

export function logScopeRejection(job, res) {
  log('REJECTED_SCOPE', job?.id, res.reason, res.detail ?? '');
}
