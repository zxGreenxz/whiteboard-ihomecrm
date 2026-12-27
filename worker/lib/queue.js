// =============================================================
// queue.js — xử lý job trong zalo_send_queue.
//
// Giữ nguyên 2 bất biến của bản cũ:
//   • CLAIM NGUYÊN TỬ: chỉ xử lý nếu chuyển được queued→processing (0 dòng
//     đổi = tick/instance khác đã nhận → bỏ qua, chống gửi trùng).
//   • RẢI NHỊP anti-spam giữa các job do vòng tick lo (700–1500ms).
//
// Mới:
//   • Gửi tin text: dựng QUOTE THÔ từ payload.target_raw; lỗi provider không
//     tự gửi lại vì phản hồi mất không chứng minh tin chưa tới Zalo.
//   • mentions [{pos,uid,len}] truyền thẳng zca.
//   • Job media (image/file/voice/sticker) → media.js.
//   • Job async: find_user (soạn tin theo SĐT), sticker_list — ghi kết quả
//     vào cột result để FE poll.
//   • delete_for_me / seen / typing.
//   • Tôn trọng not_before (job hẹn giờ — bỏ qua tới lúc đến hạn).
// =============================================================
import { ThreadType } from 'zca-js';
import { sb, log, sessions, orgOf, sleep } from './ctx.js';
import { syncDirectory, upsertMessagesForThread, emojiToZca } from './inbound.js';
import { sendMediaJob } from './media.js';
import { sendForwardMediaJob } from './forward-media.js';
import { validateZaloCommandScope, scopeNeeds, formatScopeRejection, logScopeRejection, clampHistoryCount } from './scope-guard.js';
import { groupHistory } from './group-history.js';
import { INSTANCE_ID } from './lease.js';
import { deliveryNeeds, roomsUnread, validateAutomationDelivery } from './automation-delivery.js';
import { LOCK_NOTICE_GAP_MS, lockNoticeKey } from './room-lock-notice.js';
import { finalizeSend, sendReceipt } from './send-finalization.js';
import { deliverSaleAdvice } from './sale-advice-channel.js';
import { finishObsoletePresence, nextSessionWait, presenceDeadline, wakeSessionJobs } from './queue-session.js';
import { saleBatchHealthGate, saleBatchNeeds, saleBatchOrderGate } from './sale-batch-guard.js';
import { readSendFacts } from './send-facts.js';

async function jobDone(jobId, extra = {}) {
  const { data, error } = await sb.from('zalo_send_queue')
    .update({ status: 'sent', last_error: null, processed_at: new Date().toISOString(), ...extra })
    .eq('id', jobId).eq('status', 'processing').eq('processing_instance_id', INSTANCE_ID).select('id');
  if (error || !data?.length) throw new Error(`Không ghi nhận được kết quả job: ${error?.message || 'claim đã đổi chủ'}`);
}
async function jobFail(job, message, { claimed = true, unknown = false, receiptIds = [] } = {}) {
  let query = sb.from('zalo_send_queue').update({
    status: 'failed', last_error: String(message).slice(0, 300), attempts: (job.attempts || 0) + 1,
    processed_at: new Date().toISOString(),
    ...(unknown ? { result: { outcome: 'unknown', requires_reconciliation: true, provider_message_ids: receiptIds } } : {}),
  }).eq('id', job.id).eq('status', claimed ? 'processing' : 'queued');
  if (claimed) query = query.eq('processing_instance_id', INSTANCE_ID);
  const { data, error } = await query.select('id');
  if (error || !data?.length) { log('jobFail chưa ghi nhận được', job.id, error?.message || 'claim đã đổi chủ'); return; }
  const ids = [...new Set([job.message_id, ...(Array.isArray(job.payload?.message_ids) ? job.payload.message_ids : [])].filter(Boolean))];
  if (ids.length) {
    const { error: messageError } = await sb.from('zalo_messages').update({ status: 'failed' })
      .in('id', ids).eq('account_id', job.account_id).eq('organization_id', job.organization_id)
      .eq('conversation_id', job.conversation_id).eq('status', 'pending');
    if (messageError) log('jobFail message', job.id, messageError.message);
  }
}

async function deferJob(job, reason, claimed = false, until = Date.now() + 15_000) {
  let query = sb.from('zalo_send_queue').update({
    not_before: new Date(until).toISOString(), last_error: reason,
    ...(claimed ? { status: 'queued', processing_instance_id: null, processing_started_at: null } : {}),
  }).eq('id', job.id).eq('status', claimed ? 'processing' : 'queued');
  if (claimed) query = query.eq('processing_instance_id', INSTANCE_ID).is('provider_started_at', null);
  const { error } = await query;
  if (error) log('deferJob', job.id, error.message);
}

const nextLockSendAt = new Map();
let nextLockAfterRecovery = 0;

export async function recoverInterruptedJobs() {
  const { data, error } = await sb.rpc('zalo_worker_recover_jobs_v1', { p_instance_id: INSTANCE_ID });
  if (error) throw new Error(`Không đối soát được hàng đợi sau khởi động: ${error.message}`);
  if (data?.reason === 'lease_lost') throw new Error('Không còn lease để đối soát hàng đợi');
  // The previous lease holder may have just sent an overdue Lock before handing off.
  nextLockAfterRecovery = performance.now() + LOCK_NOTICE_GAP_MS;
  log('queue recovery', data);
  return data;
}

// Fence every provider request against the database lease and latest user
// intent. Once admitted, an error is an unknown effect; never resend blindly.
function fencedSession(session, job, delivery) {
  return { ...session, api: new Proxy(session.api, {
    get(target, key) {
      const method = target[key];
      if (typeof method !== 'function') return method;
      return async (...args) => {
        const isLock = key === 'sendMessage' && args[2] === ThreadType.Group && lockNoticeKey(job.payload);
        if (isLock) {
          const remaining = Math.max(nextLockSendAt.get(job.organization_id) ?? 0, nextLockAfterRecovery) - performance.now();
          if (remaining > 0) await sleep(Math.ceil(remaining));
        }
        if (sessions.get(job.account_id) !== session) throw new Error('SESSION_CHANGED: phiên đã dừng hoặc thay thế');
        // Read again, now, with one command: the room may just have been taken,
        // the recipient dropped or the automation stopped since the first check.
        const automation = validateAutomationDelivery(job, job.payload?.tu_dong === true
          ? await readSendFacts(job, deliveryNeeds(job)) : null);
        if (!automation.ok) {
          if (automation.restartBatch) await stopStaleBatch(job);
          throw new Error(automation.reason);
        }
        const ingress = job.hermes_group_dispatch_id ? session.hermesIngress?.privateReplySource() : null;
        if (job.hermes_group_dispatch_id && (key !== 'sendMessage' || args.length !== 3 ||
            !args[0] || Object.keys(args[0]).length !== 1 || typeof args[0].msg !== 'string' ||
            args[2] !== ThreadType.Group || !ingress || ingress.accountId !== job.account_id ||
            ingress.organizationId !== job.organization_id || ingress.instanceId !== INSTANCE_ID)) {
          throw new Error('HERMES_DELIVERY_CHANGED: nội dung hoặc phiên gửi không khớp');
        }
        const expiresAt = presenceDeadline(job);
        if (expiresAt !== null && Date.now() >= expiresAt) throw new Error('PRESENCE_EXPIRED');
        const { data, error } = await sb.rpc(job.hermes_group_dispatch_id ?
          'zalo_worker_begin_hermes_group_provider_v1' : 'zalo_worker_begin_provider_v1', {
          p_job_id: job.id, p_instance_id: INSTANCE_ID,
          ...(job.hermes_group_dispatch_id ? { p_delivery: {
            method: 'sendMessage', body: args[0].msg, threadId: args[1], threadType: 'group',
            ownUid: ingress.ownUid, generation: ingress.generation,
          } } : {}),
        });
        if (error || data !== true) throw new Error(`PROVIDER_NOT_ADMITTED: ${error?.message || 'lease, tài khoản hoặc job đã thay đổi'}`);
        // The admission round trip can outlast a typing/seen signal. No provider
        // method has been invoked for this signal yet.
        if (expiresAt !== null && Date.now() >= expiresAt) throw new Error('PRESENCE_EXPIRED');
        delivery.started = true;
        // Admission awaited database/network work. A stop/relogin may have
        // replaced the RAM session while it was in flight. Keep the admitted
        // outcome conservative, but never call the stale provider instance.
        if (sessions.get(job.account_id) !== session) throw new Error('SESSION_CHANGED: phiên đã dừng hoặc thay thế');
        if (ingress) {
          const current = session.hermesIngress?.privateReplySource();
          if (!current || current.generation !== ingress.generation || current.ownUid !== ingress.ownUid) {
            throw new Error('SESSION_CHANGED: phiên Hermes đã dừng hoặc thay thế');
          }
        }
        const album = job.payload?.tu_dong === true && job.payload?.automation_request_key?.endsWith(':album');
        const timeoutMs = album && ['sendMessage', 'uploadAttachment'].includes(key) ? 180_000 : 60_000;
        let deadline;
        let result;
        try {
          if (isLock) nextLockSendAt.set(job.organization_id, performance.now() + LOCK_NOTICE_GAP_MS);
          result = await Promise.race([
            method.apply(target, args),
            new Promise((_, reject) => { deadline = setTimeout(() => reject(new Error('PROVIDER_TIMEOUT: chưa xác nhận kết quả sau ' + timeoutMs / 1000 + ' giây')), timeoutMs); }),
          ]);
        } finally { clearTimeout(deadline); }
        const ids = [result?.msgId, result?.message?.msgId, ...(Array.isArray(result?.attachment) ? result.attachment.map(row => row?.msgId) : [])].filter(Boolean).map(String);
        delivery.receiptIds.push(...ids);
        return result;
      };
    },
  }) };
}

// Dựng quote THÔ đúng shape SendMessageQuote của zca — thiếu nguyên liệu thì
// trả null (gửi thường), KHÔNG đoán.
function buildQuote(p) {
  if (!p.target_msg_id || !p.target_raw) return null;
  const r = p.target_raw;
  return {
    content: r.content ?? (p.target_body || ''),
    msgType: r.msgType || 'webchat',
    propertyExt: r.propertyExt ?? null,
    uidFrom: r.uidFrom || '',
    msgId: String(p.target_msg_id),
    cliMsgId: String(p.target_cli_msg_id || ''),
    ts: String(r.ts || ''),
    ttl: 0,
  };
}

// Album và vạch ngăn đi sau tin chữ của phòng (vạch ngăn đi sau cả album).
function roomPart(job) {
  const part = /^(.*:room:[^:]+):(album|divider)$/.exec(job.payload.automation_request_key || '');
  if (!part) return null;
  const [, roomKey, kind] = part;
  return { kind, keys: kind === 'album' ? [roomKey] : [roomKey, roomKey + ':album'] };
}

/** Các dòng mà roomPartReady cần (send-facts.js). */
function roomPartNeeds(job) {
  if (job.payload?.tu_dong !== true) return {};
  const at = { account: job.account_id, conversation: job.conversation_id };
  const key = job.payload.automation_request_key || '';
  // CHECK status giới hạn đúng bốn giá trị. Thứ tự tăng dần cho biết
  // cả lô có lỗi (failed), còn chờ (processing, queued) hay đã đủ (sent),
  // nên với tin liên hệ database chỉ trả về một dòng đầu.
  if (key.endsWith(':contact')) return { parts: { ...at, like: key.slice(0, -'contact'.length) + 'room:%' } };
  const part = roomPart(job);
  return part ? { parts: { ...at, keys: part.keys, before: job.created_at } } : {};
}

// Chỉ gửi phần tiếp theo của phòng khi phần đứng trước đã có biên nhận.
// Album của lượt cũ có thể được xếp trước tin chữ, khi đó nó chưa phụ thuộc tin nào.
async function roomPartReady(job, facts) {
  if (job.payload?.tu_dong !== true) return true;
  const statuses = facts.parts;
  if ((job.payload.automation_request_key || '').endsWith(':contact')) {
    const keptRooms = job.payload.sale_retained_parts?.some(part => part.startsWith('room:'));
    if ((!statuses.length && !keptRooms) || statuses.includes('failed')) {
      await jobFail(job, 'Chưa gửi đủ phòng của tòa để báo nhóm.', { claimed: false });
      return false;
    }
    return statuses.every(status => status === 'sent');
  }
  const part = roomPart(job);
  if (!part) return true;
  const kept = job.payload.sale_retained_parts ?? [];
  const missing = part.keys.filter(k => !kept.includes(k.split(':' + job.conversation_id + ':')[1]));
  if ((part.kind === 'divider' && statuses.length !== missing.length) || statuses.includes('failed')) {
    await jobFail(job, 'Chưa gửi đủ nội dung trước đó của phòng.', { claimed: false });
    return false;
  }
  return statuses.every(status => status === 'sent');
}

// Mọi dòng mà các phép kiểm trước khi chiếm tin cần, trong một lệnh.
const readBeforeClaim = (job, rooms) => readSendFacts(job, {
  ...scopeNeeds(job), ...deliveryNeeds(job, rooms), ...saleBatchNeeds(job), ...roomPartNeeds(job),
});

async function sendText(s, job, p, threadId, type) {
  const content = { msg: p.body || '' };
  if (Array.isArray(p.mentions) && p.mentions.length && type === ThreadType.Group) {
    content.mentions = p.mentions
      .filter((m) => m && m.uid)
      .map((m) => ({ pos: Number(m.pos) || 0, uid: String(m.uid), len: Number(m.len) || 0 }));
  }
  if (type === ThreadType.Group && lockNoticeKey(p) && content.msg.startsWith('@all ')) {
    content.mentions = [{ pos: 0, uid: '-1', len: 4 }];
  }
  const footer = p.automation_request_key?.split(':').at(-1);
  if (p.tu_dong === true && type === ThreadType.Group && footer === 'contact' && /(?:^|\n)@all$/.test(content.msg)) {
    content.mentions = [{ pos: content.msg.length - 4, uid: '-1', len: 4 }];
  }
  if (p.tu_dong === true && type === ThreadType.Group && footer === 'link'
      && /(?:^|\n)@all$/.test(content.msg)) {
    const prefix = p.automation_request_key.slice(0, -footer.length);
    const { data: prior, error } = await sb.from('zalo_send_queue').select('status,payload->>automation_request_key')
      .eq('organization_id', job.organization_id).eq('account_id', job.account_id)
      .eq('conversation_id', job.conversation_id).like('payload->>automation_request_key', prefix + '%').neq('id', job.id);
    if (error) throw new Error('Chưa kiểm được kết quả gửi của lượt phòng trống');
    if (prior?.some(row => row.automation_request_key === prefix + 'table_image')
        && prior.every(row => row.status === 'sent')) {
      content.mentions = [{ pos: content.msg.length - 4, uid: '-1', len: 4 }];
    } else {
      content.msg = content.msg.slice(0, -4).trimEnd();
    }
  }
  const quote = buildQuote(p);
  const res = await s.api.sendMessage(quote ? { ...content, quote } : content, threadId, type);
  await finalizeSend(job, job.message_id ? [sendReceipt(job.message_id, res?.message || res)] : []);
  log('sent', job.id);
}

// Soạn tin theo SĐT: findUser → tạo hội thoại 1-1 → result.conversation_id.
async function findUserJob(s, job, p) {
  const u = await s.api.findUser(String(p.phone || ''));
  const uid = u?.uid ? String(u.uid) : null;
  if (!uid) {
    await jobFail(job, 'Số điện thoại này không dùng Zalo (hoặc chặn tìm kiếm).');
    return;
  }
  const row = {
    user_id: job.user_id,
    organization_id: job.organization_id || orgOf(job.account_id),
    account_id: job.account_id, thread_id: uid, thread_type: 'user',
    peer_name: u.display_name || u.zalo_name || 'Khách Zalo',
    peer_avatar_url: u.avatar || null,
    peer_phone: String(p.phone || '') || null,
    peer_zalo_uid: uid, kind: 'unknown',
  };
  const { data: conv, error } = await sb.from('zalo_conversations')
    .upsert(row, { onConflict: 'account_id,thread_id', ignoreDuplicates: false })
    .select('id').single();
  if (error) throw new Error(error.message);
  await jobDone(job.id, { result: { conversation_id: conv.id } });
  log('find_user →', p.phone, '→', conv.id);
}

async function stickerListJob(s, job, p) {
  const ids = await s.api.getStickers(String(p.keyword || ''));
  const top = (Array.isArray(ids) ? ids : []).slice(0, 30);
  let detail = [];
  if (top.length) {
    const d = await s.api.getStickersDetail(top);
    detail = (Array.isArray(d) ? d : []).map((x) => ({
      id: x.id, cateId: x.cateId, type: x.type, text: x.text || null,
      url: x.stickerUrl || null, spriteUrl: x.stickerSpriteUrl || null, webpUrl: x.stickerWebpUrl || null,
    }));
  }
  await jobDone(job.id, { result: detail });
  log('sticker_list', p.keyword, '→', detail.length);
}

// Seen best-effort: cần params thô của tin inbound cuối (đã lưu ở zalo_raw).
async function seenJob(s, job, p, type) {
  const { data: msg, error } = await sb.from('zalo_messages')
    .select('zalo_msg_id, cli_msg_id, zalo_raw')
    .eq('account_id', job.account_id).eq('zalo_msg_id', String(p.target_msg_id || '')).maybeSingle();
  if (error) throw new Error(error.message);
  const r = msg?.zalo_raw;
  if (!msg || !r || !r.uidFrom) { await jobDone(job.id); return; } // thiếu nguyên liệu → bỏ qua êm
  await s.api.sendSeenEvent({
    msgId: String(msg.zalo_msg_id), cliMsgId: String(msg.cli_msg_id || ''),
    uidFrom: String(r.uidFrom), idTo: String(r.idTo || ''),
    msgType: String(r.msgType || 'webchat'),
    st: Number(r.st) || 0, at: Number(r.at) || 0, cmd: Number(r.cmd) || 0,
    ts: String(r.ts || ''),
  }, type);
  await jobDone(job.id);
}

async function stopStaleBatch(job) {
  const { data, error } = await sb.rpc('zalo_worker_stop_sale_batch_v1', { p_instance: INSTANCE_ID, p_job: job.id });
  if (error || data !== true) throw new Error('AUTOMATION_UNVERIFIED: chưa xác nhận dừng đợt gửi');
}

export async function processJob(job) {
  let claimed = false;
  const delivery = { started: false, receiptIds: [] };
  try {
    // A legacy batch may still be draining during the rollout. Only execute
    // automatic recalls explicitly selected by the per-message comparison.
    if (job.payload?.action === 'recall' && job.payload.sale_recall_batch && job.payload.sale_edit_v1 !== true) {
      await jobFail(job, 'CANCELLED_AUTOMATION: không thu hồi hàng loạt', { claimed: false });
      return;
    }
    const initialSession = sessions.get(job.account_id);
    // Danh sách phòng nặng nên chỉ đọc khi tin có cơ hội đi ngay: đã có phiên Zalo và
    // không còn tin nào của đợt đứng trước.
    let facts = await readBeforeClaim(job, initialSession ? 'unless_waiting' : false);
    const scope = validateZaloCommandScope(job, facts);
    if (!scope.ok) {
      logScopeRejection(job, scope);
      if (scope.reason.startsWith('không đọc được')) await deferJob(job, 'WAITING_DATABASE: chưa xác minh được phạm vi');
      else await jobFail(job, formatScopeRejection(scope), { claimed: false });
      return;
    }
    if (scope.account.status === 'disconnected') {
      await jobFail(job, 'ACCOUNT_DISCONNECTED: người dùng đã ngắt kết nối', { claimed: false });
      return;
    }
    try {
      if (await finishObsoletePresence(sb, job)) return;
    } catch (error) {
      log('presence queue', job.id, error.message);
      await deferJob(job, 'WAITING_DATABASE: chưa kiểm tra được tín hiệu hội thoại');
      return;
    }
    const session = sessions.get(job.account_id);
    if (!session || scope.account.status !== 'connected') {
      const { error } = await sb.from('zalo_send_queue').update(nextSessionWait(job))
        .eq('id', job.id).eq('status', 'queued').is('provider_started_at', null);
      if (error) { log('wait for session', job.id, error.message); return; }
      // Login can finish while the defer write is in flight.
      const current = sessions.get(job.account_id);
      if (current && current !== initialSession) {
        const wake = await wakeSessionJobs(sb, job.account_id, job.organization_id);
        if (wake.error) log('wake queue', job.account_id, wake.error.message);
      }
      return;
    }
    // Sale-batch order (sale-batch-guard.js): a restart must not let a later room
    // overtake an earlier one.
    for (let reread = false; ; reread = true) {
      const order = await saleBatchOrderGate(sb, job, facts);
      if (order?.defer) { await deferJob(job, order.reason, false, order.until); return; }
      if (!order?.settled && !roomsUnread(job, facts)) break;
      // The gate just settled a dead attempt (the later checks must see it), or
      // the room list was left out of the first read: decide on one fresh read.
      if (!reread) facts = await readBeforeClaim(job, 'unless_waiting');
      if (reread || facts.error) { await deferJob(job, 'WAITING_DATABASE: chưa đọc lại được dữ liệu kiểm trước khi gửi'); return; }
    }
    const automation = validateAutomationDelivery(job, facts);
    if (!automation.ok) {
      if (automation.restartBatch) { await stopStaleBatch(job); return; }
      if (lockNoticeKey(job.payload) && automation.reason.startsWith('AUTOMATION_UNVERIFIED:')) await deferJob(job, automation.reason);
      else await jobFail(job, automation.reason, { claimed: false });
      return;
    }
    // Sale-batch auto-stop: many infrastructure failures must not keep sending
    // fragments to the groups that have not received the batch yet.
    const health = await saleBatchHealthGate(sb, job, facts);
    if (health) {
      if (health.defer) await deferJob(job, health.reason, false, health.until);
      return;
    }
    if (!await roomPartReady(job, facts)) return;
    const { data: claim, error: claimError } = await sb.rpc('zalo_worker_claim_job_v1', { p_job_id: job.id, p_instance_id: INSTANCE_ID });
    if (claimError) throw new Error(claimError.message);
    if (!claim?.ok) return;
    claimed = true;
    const s = fencedSession(session, job, delivery);
    const p = job.payload || {};
    // thread/type lấy từ hội thoại ĐÃ KIỂM (scope.conv), không tin payload.
    const threadId = scope.conv ? String(scope.conv.thread_id) : (p.thread_id ? String(p.thread_id) : null);
    const ttype = scope.conv ? scope.conv.thread_type : (p.thread_type || null);
    const type = ttype === 'group' ? ThreadType.Group : ThreadType.User;

    if (p.action === 'hermes_sale_advice') {
      await deliverSaleAdvice(job, session.hermesIngress?.privateReplySource(), (...args) => s.api.sendMessage(...args));
      await jobDone(job.id);
    } else if (p.kind === 'forward_media') {
      if (!threadId) throw new Error('Không tìm thấy hội thoại chuyển tiếp');
      await sendForwardMediaJob(s, job, threadId, type);
    } else if (p.action === 'react') {
      await s.api.addReaction(emojiToZca(p.emoji), { data: { msgId: String(p.target_msg_id || ''), cliMsgId: String(p.target_cli_msg_id || '') }, threadId, type });
      log('reacted', job.id, p.emoji);
      await jobDone(job.id);
    } else if (p.action === 'recall') {
      await s.api.undo({ msgId: String(p.target_msg_id || ''), cliMsgId: String(p.target_cli_msg_id || '') }, threadId, type);
      log('recalled', job.id);
      await jobDone(job.id);
    } else if (p.action === 'load_history') {
      const recent = await groupHistory(s.api, threadId, clampHistoryCount(p.count));
      const n = await upsertMessagesForThread(job.account_id, job.user_id, threadId, 'group', recent, s.api);
      log('history', job.id, '→', n, 'tin');
      await jobDone(job.id);
    } else if (p.action === 'delete_for_me') {
      await s.api.deleteMessage({
        data: {
          msgId: String(p.target_msg_id || ''),
          cliMsgId: String(p.target_cli_msg_id || ''),
          uidFrom: String(p.target_uid_from || s.ownId || ''),
        },
        threadId, type,
      }, true);
      log('deleted for me', job.id);
      await jobDone(job.id);
    } else if (p.action === 'seen') {
      await seenJob(s, job, p, type);
    } else if (p.action === 'typing') {
      await s.api.sendTypingEvent(threadId, type);
      await jobDone(job.id);
    } else if (p.action === 'sync_groups') {
      const result = await syncDirectory(session, job.account_id, scope.account.user_id, job.organization_id, { api: s.api });
      await jobDone(job.id, { result });
    } else if (p.action === 'find_user') {
      await findUserJob(s, job, p);
    } else if (p.action === 'sticker_list') {
      await stickerListJob(s, job, p);
    } else if (['image', 'file', 'voice', 'sticker'].includes(String(p.type))) {
      if (!threadId) throw new Error('Không tìm thấy hội thoại của job media');
      await sendMediaJob(s, job, p, threadId, type);
    } else {
      if (!threadId) throw new Error('Không tìm thấy hội thoại của job');
      await sendText(s, job, p, threadId, type);
    }
  } catch (e) {
    log('job error', job.id, e?.message || e);
    if (claimed && !delivery.started && job.payload?.tu_dong === true && e?.message?.startsWith('AUTOMATION_UNVERIFIED:')) {
      await deferJob(job, e.message, true);
      return;
    }
    const unknown = delivery.started && job.payload?.action !== 'sync_groups';
    if (claimed) await jobFail(job, `${unknown ? 'UNKNOWN_EFFECT: cần đối soát, không tự gửi lại. ' : ''}${e?.message || e}`, {
      claimed, unknown, receiptIds: delivery.receiptIds,
    });
  }
}
