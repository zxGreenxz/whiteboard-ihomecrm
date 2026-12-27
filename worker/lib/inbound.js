import { withoutClientCopies } from './history-identity.js';
// =============================================================
// inbound.js — nghe tin từ Zalo → ghi DB. Port 4 bài học WEB2:
//   §13.7  Tên hội thoại 1-1 không được nhiễm uid SHOP: tin isSelf tạo thread
//          mới → peer_zalo_uid = threadId (uid KHÁCH), KHÔNG lấy dName.
//   §13.11 unread CHỈ cộng khi tin THẬT SỰ mới chèn VÀ có msgId (dedup là
//          partial unique — tin thiếu msgId luôn "mới" giả). Luật này nằm
//          trong hàm SQL zalo_worker_ingest_message_v1.
//   §13.17 Lưu zalo_raw (subset thô) cho tin có msgId — nguyên liệu dựng
//          quote khi reply + params cho sendSeenEvent.
//   §13.9  Reaction ghi bằng MỘT UPDATE (atomic), có nhánh GỠ reaction.
// Mọi INSERT mang organization_id (tách bạch công ty nằm ở DB, worker là
// service-role bypass RLS nên PHẢI tự kỷ luật ở đây).
// =============================================================
import { ThreadType } from 'zca-js';
import { sb, log, chunk, orgOf, sessions } from './ctx.js';
import { xuLyTinDen } from './auto-reply.js';
import { captureSaleQuestion } from './sale-advice-channel.js';
import { laChuoiMay, phanLoaiTinThe } from './message-card.js';
import messageNotices from './message-notices.json' with { type: 'json' };
import { createGroupMemberSync } from './group-members.js';
import { labelSnapshot, syncAccountLabels } from './label-sync.js';
import { publishRoomLabels, serialDirectory } from './work-zalo.js';
import { createHermesIngress, isHermesLinkMessage, redactHermesLinkMessage } from './hermes-link.js';
import { createHermesReplyRunner } from './hermes-reply.js';
import { getNativeBridge } from './hermes-native-bridge.js';
import { registerZaloStatementOrder, registerZaloStatementDraft, confirmZaloStatement, recordZaloStatementPreview } from './hermes-native-statement.js';
import { INSTANCE_ID, isLeaseActive } from './lease.js';
import { inboundHold, temporaryFault } from './inbound-hold.js';

const syncGroupMembers = createGroupMemberSync({ db: sb });
function refreshGroupMembers(api, accountId, conversationId, options = {}) {
  return syncGroupMembers({ api, accountId, conversationId, orgId: orgOf(accountId), ...options })
    .catch(e => log('group member sync failed', conversationId, e.message));
}

// ── Map event message zca-js → row inbound ──
const noticeLabels = new Map(Object.entries(messageNotices));
const MSGTYPE_LABEL = {
  'chat.photo': '[Hình ảnh]', 'chat.sticker': '[Sticker]', 'share.file': '[Tệp tin]',
  'chat.voice': '[Tin nhắn thoại]', 'chat.video.msg': '[Video]', 'chat.gif': '[GIF]',
  'chat.recommended': '[Danh thiếp]', 'share.contact': '[Danh thiếp]',
  'chat.location.new': '[Vị trí]', 'chat.location': '[Vị trí]', 'group.poll': '[Bình chọn]',
};
function pickText(m) {
  const d = m?.data || {};
  const c = d.content;
  if (typeof c === 'string' && c.trim()) return c;
  if (c && typeof c === 'object') {
    // Bỏ chuỗi máy kiểu "sendBubbleMessage": Zalo đặt tên hàm vào title của vài loại tin.
    for (const v of [c.title, c.description, c.text]) {
      if (v && String(v).trim() && !laChuoiMay(v)) return String(v);
    }
  }
  const lbl = MSGTYPE_LABEL[String(d.msgType || '')];
  if (lbl) return lbl;
  return typeof c === 'string' ? c : '[Tin nhắn]';
}

// Phân loại tin → {msg_type, body, media_url, media_label}. Ảnh giữ URL CDN để FE hiện thật.
export function classifyMessage(m) {
  m = redactHermesLinkMessage(m);
  const d = m?.data || {};
  const mt = String(d.msgType || '');
  const c = d.content;
  const notice = noticeLabels.get(mt);
  if (notice) return { msg_type: 'sys', body: notice, media_url: null, media_label: null, media_meta: null };
  if (mt === 'chat.photo' && c && typeof c === 'object') {
    const url = c.href || c.thumb || c.normalUrl || null;
    const cap = c.title && String(c.title).trim() ? String(c.title) : '';
    return { msg_type: 'image', body: cap || '[Hình ảnh]', media_url: url, media_label: cap || 'Ảnh', media_meta: null };
  }
  if (mt === 'chat.video.msg' && c && typeof c === 'object') {
    const cap = c.title && String(c.title).trim() ? String(c.title) : '';
    let dur = null;
    try { dur = c.params ? JSON.parse(c.params).duration : null; } catch { /* */ }
    return { msg_type: 'video', body: cap || '[Video]', media_url: c.href || null, media_label: cap || 'Video', media_meta: { thumb: c.thumb || null, duration: dur } };
  }
  if (mt === 'chat.voice' && c && typeof c === 'object') {
    return { msg_type: 'voice', body: '[Tin nhắn thoại]', media_url: c.href || null, media_label: 'Voice', media_meta: null };
  }
  if (mt === 'share.file' && c && typeof c === 'object') {
    const name = c.title && String(c.title).trim() ? String(c.title) : 'Tệp tin';
    return { msg_type: 'file', body: name, media_url: c.href || null, media_label: name, media_meta: null };
  }
  // Link có ảnh xem trước, danh thiếp, "bubble": giữ tiêu đề/mô tả/link/ảnh nhỏ cho web vẽ thẻ.
  const the = phanLoaiTinThe(m);
  if (the) return the;
  return { msg_type: 'text', body: pickText(m), media_url: null, media_label: null, media_meta: null };
}

// Subset THÔ đủ để: dựng quote khi reply (§13.17) + params sendSeenEvent.
// Chỉ tin có msgId; content cắt ≤2KB chống phình jsonb.
export function rawSubset(m) {
  m = redactHermesLinkMessage(m);
  const d = m?.data || {};
  if (!d.msgId) return null;
  let content = null;
  if (typeof d.content === 'string') content = d.content.slice(0, 2000).toWellFormed(); // cắt giữa emoji thì jsonb từ chối cả tin
  return {
    uidFrom: d.uidFrom != null ? String(d.uidFrom) : null,
    senderName: typeof (d.dName || d.fromName) === 'string' ? (d.dName || d.fromName).trim().slice(0, 160).toWellFormed() : null,
    idTo: d.idTo != null ? String(d.idTo) : null,
    ts: d.ts ?? null,
    msgType: d.msgType ?? null,
    propertyExt: d.propertyExt ?? null,
    st: d.st ?? null, at: d.at ?? null, cmd: d.cmd ?? null,
    content,
  };
}

// Reaction Zalo (zca code) ↔ emoji hiển thị
const ZCA_REACTIONS = [
  { emoji: '❤️', zca: '/-heart' }, { emoji: '👍', zca: '/-strong' }, { emoji: '😆', zca: ':>' },
  { emoji: '😮', zca: ':o' }, { emoji: '😢', zca: ':-((' }, { emoji: '😠', zca: ':-h' },
];
export const zcaToEmoji = (code) => (ZCA_REACTIONS.find((r) => r.zca === code) || {}).emoji || code;
export const emojiToZca = (e) => (ZCA_REACTIONS.find((r) => r.emoji === e) || {}).zca || e;

export function threadTypeOf(m) {
  return m?.type === ThreadType.Group ? 'group' : 'user';
}
export function threadIdOf(m) {
  return String(m?.threadId ?? m?.data?.threadId ?? m?.data?.uidFrom ?? '');
}

// Điền tên/avatar THẬT cho NHÓM mới tạo từ một tin nhắn — best-effort.
//
// Vì sao cần: `syncContacts` chỉ quét danh sách nhóm MỘT LẦN lúc đăng nhập. Nhóm
// lập sau đó chỉ vào CSDL khi có tin nhắn đầu tiên đi qua, mà tin nhắn KHÔNG mang
// tên nhóm — `dName` trong đó là tên NGƯỜI GỬI. Không có hàm này thì nhóm nằm
// trong danh sách dưới cái tên "Nhóm Zalo", và người dùng không thể chọn nó làm
// nơi nhận tin phòng trống định kỳ vì không biết nó là nhóm nào.
async function fillGroupInfo(api, accountId, convId, groupId) {
  try {
    const info = await api.getGroupInfo([String(groupId)]);
    const g = Object.values(info?.gridInfoMap || {}).find((x) => x && x.groupId);
    if (!g) return;
    await sb.from('zalo_conversations').update({
      ...(g.name ? { peer_name: g.name } : {}),
      ...(g.fullAvt || g.avt ? { peer_avatar_url: g.fullAvt || g.avt } : {}),
    }).eq('id', convId).eq('account_id', accountId).eq('organization_id', orgOf(accountId));
    await refreshGroupMembers(api, accountId, convId, { group: g, includeHistory: true });
    log('điền tên nhóm →', convId, g.name);
  } catch (e) { log('fillGroupInfo', e?.message || e); }
}

// Điền tên/avatar thật cho hội thoại 1-1 tạo từ tin isSelf — best-effort.
async function fillPeerInfo(api, convId, uid) {
  try {
    const r = await api.getUserInfo(String(uid));
    const p = r?.changed_profiles?.[String(uid)] || r?.[String(uid)] || r;
    const name = p?.displayName || p?.zaloName || p?.username || null;
    const avatar = p?.avatar || null;
    if (name || avatar) {
      await sb.from('zalo_conversations').update({
        ...(name ? { peer_name: name } : {}),
        ...(avatar ? { peer_avatar_url: avatar } : {}),
      }).eq('id', convId);
    }
  } catch (e) { log('fillPeerInfo', e?.message || e); }
}

// Hội thoại mà tin này thuộc về. Tên và uid chỉ dùng khi database phải TẠO hội thoại.
function conversationOf(m) {
  const threadId = threadIdOf(m);
  const ttype = threadTypeOf(m);
  const isSelf = !!m?.isSelf;
  return {
    thread_id: threadId, thread_type: ttype,
    // §13.7 — tin MÌNH gửi tạo thread mới: uidFrom/dName là của SHOP, không
    // phải khách → uid khách = threadId (1-1), tên đặt tạm rồi điền async.
    peer_zalo_uid: ttype === 'user'
      ? (isSelf ? threadId : String(m?.data?.uidFrom ?? threadId))
      : String(m?.data?.uidFrom ?? ''),
    // NHÓM: `dName`/`fromName` là tên NGƯỜI GỬI, không phải tên nhóm — dùng nó
    // sẽ đặt cho nhóm cái tên của người tình cờ nhắn đầu tiên. Đặt tạm rồi hỏi
    // Zalo tên thật sau khi lưu.
    peer_name: ttype === 'group'
      ? 'Nhóm Zalo'
      : String((!isSelf && (m?.data?.dName || m?.data?.fromName)) || 'Khách Zalo'),
  };
}

// 'shared' là câu trả lời DUY NHẤT cho phép lưu tin riêng vào hộp thư chung.
async function inboxPrivacy(ingress) {
  try { return (await ingress?.privacy())?.status; }
  catch { return undefined; } // An unknown decision must never release private content.
}
const sharedInboxAllowed = async (accountId) => await inboxPrivacy(sessions.get(accountId)?.hermesIngress) === 'shared';
// Chưa hỏi được, khác với bị từ chối: hỏi lại được, và chưa có câu trả lời thì vẫn chưa lưu.
const PRIVACY_UNKNOWN = new Set(['outcome_unknown', 'overloaded', 'inactive']);

// Database tự ngắt câu lệnh sau 8 giây, nên quá hạn này là câu trả lời đã mất chứ không phải còn đang chạy.
const SAVE_TIMEOUT_MS = 15_000;
// Trả lời tự động vốn đi sau khoảng 8 giây. Sau một phút, người thật có thể đã trả lời trên điện thoại mà
// worker chưa biết, nên câu trả lời máy tới muộn dễ thừa hoặc sai lúc: im lặng để người trả lời.
const AUTO_REPLY_MAX_WAIT_MS = 60_000;

/**
 * Lưu một tin vừa tới rồi chạy các bước sau khi lưu. Database tạm hỏng thì tin được giữ lại và thử tiếp
 * (inbound-hold.js) chừng nào canSave() còn đúng; không truyền canSave thì hỏng là bỏ, không giữ.
 * retryIngress hỏi lại quyền riêng tư cho tin đang giữ, kể cả khi worker đang tắt và ingress của phiên đã đóng.
 */
export async function handleInbound(accountId, ownerId, m, api, {
  ingress = sessions.get(accountId)?.hermesIngress, ticket, retryIngress = ingress, canSave = () => false,
} = {}) {
  const linkMessage = isHermesLinkMessage(m);
  const personal = !linkMessage && threadTypeOf(m) !== 'group';
  if (personal && getNativeBridge()?.isPrivateThread(accountId, threadIdOf(m))) return;
  m = redactHermesLinkMessage(m);
  try {
    const receivedAt = performance.now();
    const organizationId = orgOf(accountId);
    // Tin riêng của Hermes chỉ có một nơi nhận là native bridge (đã trả về ở trên).
    // Không có native bridge thì dừng ở đây: không lưu nội dung, không báo là đã nhận.
    // Hỏi ngay, không đợi tới lượt trong hội thoại: loạt tin tới cùng lúc dùng chung một câu trả lời.
    let privacy = personal ? inboxPrivacy(ingress) : 'shared';
    // isSelf = tin do CHÍNH tài khoản gửi (kể cả từ điện thoại) → lưu là 'out'.
    const out = !!m?.isSelf;
    const conversation = conversationOf(m);
    const cm = classifyMessage(m);
    const body = cm.body;
    const msgId = m?.data?.msgId ? String(m.data.msgId) : null;

    // Echo identity comes only from the provider ID. Matching pending messages
    // by body/type/time can attach phone sends or reordered album echoes to the
    // wrong row. The atomic send finalizer merges the exact echo into canonical.
    //
    // MỘT lệnh, một giao dịch: tìm hoặc tạo hội thoại, ghi tin nếu chưa có, cập
    // nhật tin cuối và số chưa đọc. Luật cộng chưa đọc (§13.11) nằm trong hàm SQL.
    // Dựng một lần lúc tin tới: lần thử lại gửi đúng lời gọi này, cùng công ty, cùng giờ nhận.
    const call = {
      p_account_id: accountId, p_organization_id: organizationId, p_conversation: conversation,
      p_message: {
        direction: out ? 'out' : 'in', msg_type: cm.msg_type, body,
        media_url: cm.media_url, media_label: cm.media_label, media_meta: cm.media_meta || null,
        zalo_msg_id: msgId,
        cli_msg_id: m?.data?.cliMsgId ? String(m.data.cliMsgId) : null,
        zalo_raw: rawSubset(m),
        created_at: new Date().toISOString(),
      },
    };
    let maybeSaved = false; // một lần thử trước có thể đã ghi xong mà mất câu trả lời
    const saved = await inboundHold.save(`${accountId}:${conversation.thread_id}`, async (waited) => {
      if (waited && PRIVACY_UNKNOWN.has(await privacy)) privacy = inboxPrivacy(retryIngress);
      const decision = await privacy;
      if (PRIVACY_UNKNOWN.has(decision)) return { retry: `hermes ${decision}` };
      if (decision !== 'shared') { log('hermes private ingress', 'suppressed'); return null; }
      const response = await sb.rpc('zalo_worker_ingest_message_v1', call).abortSignal(AbortSignal.timeout(SAVE_TIMEOUT_MS));
      const fault = response.error && temporaryFault(response);
      // Hàm SQL chống trùng theo mã Zalo, nên tin có mã thử lại lúc nào cũng được. Tin không mã chỉ thử lại
      // khi chắc chắn chưa ghi: thà mất còn hơn hiện hai lần. Production 7 ngày tới 23/12/2026: 52.434 tin
      // lưu, không tin nào thiếu mã, nên không đáng thêm lệnh dò trùng riêng.
      if (fault && (msgId || !fault.maybeSaved)) { maybeSaved ||= fault.maybeSaved; return { retry: fault.why }; }
      if (response.error || !response.data?.conversation?.id) {
        throw new Error(linkMessage ? 'hermes_link_persist_failed' : response.error?.message || 'database không xác nhận đã lưu tin');
      }
      return response.data;
    }, () => canSave() && orgOf(accountId) === organizationId);
    if (!saved) return;
    const conv = saved.conversation;
    // Lần trước đã ghi mà mất câu trả lời thì lần này database báo «đã có», nhưng các bước dưới đây chưa chạy.
    const savedEarlier = maybeSaved && saved.message_new !== true;
    const isNew = saved.message_new === true || savedEarlier;
    if ((saved.conversation_created || savedEarlier) && api) {
      if (conversation.thread_type === 'group') fillGroupInfo(api, accountId, conv.id, conversation.thread_id);
      else if (out) fillPeerInfo(api, conv.id, conversation.thread_id);
    }
    // Observe only after a new, redacted identity row exists. History and
    // duplicates cannot propose a sender; this RPC never confirms the binding.
    if (linkMessage && isNew && ticket && ingress) {
      const result = await ingress.observe(ticket);
      log('hermes link', result.status);
    }
    log(out ? 'self →' : 'inbound →', conv.id, (body || '').slice(0, 40));
    if (api && threadTypeOf(m) === 'group' && !out) {
      void refreshGroupMembers(api, accountId, conv.id, { senderIds: [String(m?.data?.uidFrom || '')] });
    }

    if (!out && isNew && !linkMessage) {
      if (performance.now() - receivedAt > AUTO_REPLY_MAX_WAIT_MS) { log('auto-reply bỏ qua: tin đã chờ lưu quá lâu', conv.id); return; }
      // Tự động trả lời sale — fire & forget. Hàm tự nuốt mọi lỗi: đường NHẬN
      // tin không được hỏng vì một tính năng phụ, và người dùng thà mất một tin
      // trả lời tự động còn hơn mất một tin của khách.
      xuLyTinDen({ accountId, conv: { ...conv, user_id: conv.user_id || ownerId }, body, zaloMsgId: msgId })
        .catch((e) => log('auto-reply (nuốt)', e?.message || e));
    }
  } catch (e) { log('handleInbound error', linkMessage ? 'hermes_link_failed' : e.message); }
}

// ── Upsert N tin vào 1 hội thoại; tạo hội thoại nếu chưa có ──
// `api` là TUỲ CHỌN và chỉ dùng để hỏi tên nhóm thật; thiếu nó thì hội thoại
// nhóm vẫn được tạo, chỉ mang tên tạm "Nhóm Zalo".
export async function upsertMessagesForThread(accountId, ownerId, threadId, tt, msgs, api = null) {
  if (!Array.isArray(msgs) || !msgs.length) return 0;
  if (tt !== 'group' && getNativeBridge()?.isPrivateThread(accountId, threadId)) {
    msgs = msgs.filter(isHermesLinkMessage);
    if (!msgs.length) return 0;
  }
  if (tt !== 'group' && !msgs.every(isHermesLinkMessage) && !await sharedInboxAllowed(accountId)) {
    msgs = msgs.filter(isHermesLinkMessage);
    if (!msgs.length) return 0;
  }
  msgs = msgs.map(redactHermesLinkMessage);
  let { data: conv } = await sb.from('zalo_conversations').select('id').eq('account_id', accountId).eq('thread_id', threadId).maybeSingle();
  if (!conv) {
    const f = msgs.find((x) => !x?.isSelf) || msgs[0];
    const isSelf = !!f?.isSelf;
    const ins = await sb.from('zalo_conversations').insert({
      user_id: ownerId, organization_id: orgOf(accountId),
      account_id: accountId, thread_id: threadId, thread_type: tt,
      // Cùng lý do như conversationOf: với NHÓM thì `dName` là tên người
      // gửi, không phải tên nhóm.
      peer_name: tt === 'group' ? 'Nhóm Zalo' : ((!isSelf && f?.data?.dName) || 'Khách Zalo'),
      peer_zalo_uid: tt === 'user' ? (isSelf ? threadId : String(f?.data?.uidFrom || threadId)) : String(f?.data?.uidFrom || ''),
    }).select('id').single();
    conv = ins.data;
    if (conv && tt === 'group' && api) fillGroupInfo(api, accountId, conv.id, threadId);
  }
  if (!conv) return 0;
  const candidates = msgs.map((m) => {
    const cm = classifyMessage(m);
    return {
      user_id: ownerId, organization_id: orgOf(accountId),
      conversation_id: conv.id, account_id: accountId,
      direction: m.isSelf ? 'out' : 'in', msg_type: cm.msg_type, body: cm.body,
      media_url: cm.media_url, media_label: cm.media_label, media_meta: cm.media_meta || null,
      zalo_msg_id: m?.data?.msgId ? String(m.data.msgId) : null,
      cli_msg_id: m?.data?.cliMsgId ? String(m.data.cliMsgId) : null,
      zalo_raw: rawSubset(m),
      status: m.isSelf ? 'sent' : 'delivered',
      created_at: m?.data?.ts ? new Date(Number(m.data.ts)).toISOString() : new Date().toISOString(),
    };
  }).filter((r) => r.zalo_msg_id && r.zalo_msg_id !== '0');
  const scope = q => q.eq('organization_id', orgOf(accountId)).eq('account_id', accountId);
  const rows = await withoutClientCopies(sb, scope, candidates);
  if (!rows.length) return 0;
  const { data: added, error } = await sb.from('zalo_messages')
    .upsert(rows, { onConflict: 'account_id,zalo_msg_id', ignoreDuplicates: true }).select('zalo_msg_id');
  if (error) throw new Error('Không ghi được lịch sử: ' + error.message);
  // Never put a replayed hidden or recalled message back in the preview.
  const ids = new Set(added.map(row => row.zalo_msg_id));
  const last = rows.filter(row => ids.has(row.zalo_msg_id)).sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
  if (last) {
    await scope(sb.from('zalo_conversations').update({
      last_message_text: last.body || '[Tin nhắn]', last_message_at: last.created_at, last_message_dir: last.direction,
    })).eq('id', conv.id).lt('last_message_at', last.created_at);
  }
  if (tt === 'group' && api) await refreshGroupMembers(api, accountId, conv.id, {
    senderIds: msgs.filter(m => !m.isSelf).map(m => String(m?.data?.uidFrom || '')),
  });
  return rows.length;
}

// ── Đồng bộ TIN GẦN ĐÂY (event old_messages) — gom theo thread rồi upsert ──
export async function handleOldMessages(accountId, ownerId, messages, type, api = null) {
  try {
    if (!Array.isArray(messages) || !messages.length) return;
    const tt = type === ThreadType.Group ? 'group' : 'user';
    const byThread = new Map();
    for (const m of messages) {
      const tid = threadIdOf(m);
      if (!tid) continue;
      if (!byThread.has(tid)) byThread.set(tid, []);
      byThread.get(tid).push(m);
    }
    let total = 0;
    for (const [tid, msgs] of byThread) total += await upsertMessagesForThread(accountId, ownerId, tid, tt, msgs, api);
    log('old_messages', tt, '→', total, 'tin /', byThread.size, 'hội thoại');
  } catch (e) { log('handleOldMessages', e?.message || e); }
}

// ── Đồng bộ bạn bè + nhóm → zalo_conversations ──
async function upsertConvRows(rows, ignoreDuplicates) {
  for (const c of chunk(rows, 200)) {
    const { error } = await sb.from('zalo_conversations').upsert(c, { onConflict: 'account_id,thread_id', ignoreDuplicates });
    if (error) throw new Error('Chưa lưu được danh bạ Zalo');
  }
}

// Login also warms the member cache. A manual refresh only needs the directory.
export async function syncAccountGroups(api, accountId, ownerId, orgId, loadMembers = false) {
  const result = await api.getAllGroups();
  if (!result?.gridVerMap || typeof result.gridVerMap !== 'object' || Array.isArray(result.gridVerMap)) {
    throw new Error('Zalo chưa trả về danh sách nhóm');
  }
  const allIds = Object.keys(result.gridVerMap);
  let saved = 0;
  let batchError;
  for (const ids of chunk(allIds, 50)) {
    try {
      const info = await api.getGroupInfo(ids);
      const rows = ids.flatMap(id => {
        const group = info?.gridInfoMap?.[id];
        return group ? [{
          user_id: ownerId, organization_id: orgId, account_id: accountId,
          thread_id: id, thread_type: 'group', peer_name: group.name || 'Nhóm Zalo',
          peer_avatar_url: group.fullAvt || group.avt || null,
        }] : [];
      });
      if (!rows.length) continue;
      const { data, error } = await sb.from('zalo_conversations')
        .upsert(rows, { onConflict: 'account_id,thread_id' }).select('id,thread_id');
      if (error) throw new Error('Không lưu được danh sách nhóm: ' + error.message);
      saved += data.length;
      if (loadMembers) {
        for (const conv of data) {
          await refreshGroupMembers(api, accountId, conv.id, { group: info.gridInfoMap[conv.thread_id], includeHistory: true });
        }
      }
    } catch (error) {
      batchError = error;
      log('sync group batch', accountId, error.message);
    }
  }
  if (saved !== allIds.length) {
    const detail = batchError ? ' ' + batchError.message : '';
    throw new Error(`Đã đồng bộ ${saved}/${allIds.length} nhóm. Hãy đồng bộ lại để lấy các nhóm còn thiếu.${detail}`);
  }
  return saved;
}

async function syncFriends(api, accountId, ownerId, orgId, onLogin) {
  const friends = await api.getAllFriends(20000, 0);
  if (!Array.isArray(friends)) throw new Error('Zalo chưa trả về danh bạ');
  const friendRows = friends.filter((u) => u && u.userId).map((u) => ({
    user_id: ownerId, organization_id: orgId,
    account_id: accountId, thread_id: String(u.userId), thread_type: 'user',
    peer_name: u.displayName || u.zaloName || 'Bạn Zalo', peer_avatar_url: u.avatar || null,
    peer_phone: u.phoneNumber || null, peer_zalo_uid: String(u.userId),
  }));
  // Manual refresh fills gaps without overwriting existing contact details.
  if (friendRows.length) await upsertConvRows(friendRows, !onLogin);
}

// A queued refresh calls Zalo through the job proxy, but belongs to the original login session.
export async function syncDirectory(session, accountId, ownerId, orgId, { api = session.api, onLogin = false } = {}) {
  if (!orgId || orgOf(accountId) !== orgId) throw new Error('Sai công ty của nick Zalo');
  const originalApi = session.api;
  const active = () => session.api === originalApi && session.ownerId === ownerId && sessions.get(accountId) === session
    && orgOf(accountId) === orgId && isLeaseActive();
  return serialDirectory(accountId, async () => {
    if (!active()) throw new Error('stale_session');
    const [friends, groups] = await Promise.allSettled([
      syncFriends(api, accountId, ownerId, orgId, onLogin),
      syncAccountGroups(api, accountId, ownerId, orgId, onLogin),
    ]);
    if (onLogin) await linkContacts(accountId);
    if (groups.status === 'rejected') throw groups.reason;
    if (friends.status === 'rejected') throw new Error('Chưa tải đủ danh bạ để đồng bộ nhãn');
    if (!active()) throw new Error('stale_session');
    delete session.labelStamp;
    const snapshot = labelSnapshot(await api.getLabels());
    const receipt = await syncAccountLabels(api, sb, accountId, ownerId, orgId, { snapshot, active });
    // Lỗi đối chiếu phòng không được làm hỏng kết quả đồng bộ danh bạ thông thường.
    await publishRoomLabels(sb, orgId, accountId, session, active, { snapshot, receipt, api })
      .catch(() => log('Không đối chiếu được thẻ phòng Zalo, sẽ thử lại.'));
    log('synced', groups.value, 'nhóm,', receipt.label_count, 'nhãn,', receipt.tagged_count, 'hội thoại, thiếu', receipt.missing_count);
    return { group_count: groups.value, ...receipt };
  });
}

async function linkContacts(accountId) {
  // Gắn hội thoại ↔ hồ sơ CRM theo SĐT vừa đổ về từ danh bạ (matcher nằm trọn
  // trong SQL — trigger phủ dòng mới, RPC này phủ dòng đã tồn tại trước đó).
  try {
    const { data, error } = await sb.rpc('zalo_backfill_crm_links', { p_account_id: accountId });
    if (error) log('backfill CRM', error.message);
    else log('backfill CRM →', data, 'hội thoại gắn hồ sơ');
  } catch (e) { log('backfill CRM', e?.message || e); }
}

// ── Inbound: reaction / undo / seen (best-effort, defensive) ──
function evMsgIds(e) {
  const d = e?.data || e;
  const ids = [];
  const push = (x) => { if (x) ids.push(String(x)); };
  push(d?.msgId); push(d?.globalMsgId); push(d?.content?.rMsg?.[0]?.gMsgID);
  if (Array.isArray(d?.msgIds)) d.msgIds.forEach(push);
  return ids;
}
function evThreadId(e) { const d = e?.data || e; return String(e?.threadId ?? d?.threadId ?? d?.idTo ?? d?.uidFrom ?? ''); }

export async function handleReaction(accountId, e) {
  try {
    const d = e?.data || e;
    const icon = d?.content?.rIcon || d?.rIcon || d?.icon;
    const ids = evMsgIds(e);
    if (!ids.length) return;
    // icon rỗng / '-1' = GỠ reaction. Một UPDATE duy nhất (atomic) cho cả hai nhánh.
    const removed = !icon || icon === '-1';
    await sb.from('zalo_messages')
      .update({ reaction_emoji: removed ? null : zcaToEmoji(icon) })
      .eq('account_id', accountId).in('zalo_msg_id', ids);
    log('reaction', accountId, removed ? '(gỡ)' : zcaToEmoji(icon));
  } catch (err) { log('handleReaction', err?.message || err); }
}
export async function handleUndo(accountId, e) {
  try {
    const ids = evMsgIds(e);
    if (!ids.length) return;
    await sb.from('zalo_messages').update({ body: '(Tin đã được thu hồi)', msg_type: 'sys' }).eq('account_id', accountId).in('zalo_msg_id', ids);
    log('undo', accountId, ids.join(','));
  } catch (err) { log('handleUndo', err?.message || err); }
}
export async function handleSeen(accountId, e) {
  try {
    const tid = evThreadId(e);
    if (!tid) return;
    const { data: conv } = await sb.from('zalo_conversations').select('id').eq('account_id', accountId).eq('thread_id', tid).maybeSingle();
    if (!conv) return;
    await sb.from('zalo_messages').update({ status: 'seen' })
      .eq('conversation_id', conv.id).eq('direction', 'out').in('status', ['sent', 'delivered']);
    log('seen', accountId, tid);
  } catch (err) { log('handleSeen', err?.message || err); }
}

// ── Gắn toàn bộ listener cho 1 phiên vừa login ──
// onClosed(code): login.js truyền vào để xử lý kick/reconnect (tránh import vòng).
export async function attachSession(accountId, ownerId, api, { onClosed, sessionSavedAt, loginRequestedAt = null } = {}) {
  let ownId = '';
  try { ownId = await api.getOwnId?.(); } catch { /* ignore */ }
  sessions.get(accountId)?.hermesReply?.close();
  sessions.get(accountId)?.hermesIngress?.close();
  sessions.get(accountId)?.hermesNative?.close();
  const session = {
    api, ownId, ownerId,
    connectedAt: Date.now(),
    probeFails: 0,
    sessionSavedAt: sessionSavedAt || Date.now(),
  };
  sessions.set(accountId, session);
  const active = () => sessions.get(accountId) === session && isLeaseActive();
  // Tin đang giữ còn được lưu không. Worker đang tắt thì phiên đã đóng nhưng lease vẫn của mình.
  const canSave = () => active() || (session.flushing === true && isLeaseActive());
  let retryIngress;
  try {
    session.hermesNative = getNativeBridge()?.attach({
      accountId, ownUid: String(ownId), api, isActive: active,
      async registerStatementOrder(order) {
        if (!active()) return null;
        return registerZaloStatementOrder(sb, accountId, session.hermesIngress?.privateCommandSource(), order);
      },
      async registerStatementDraft(draft) {
        if (!active()) return null;
        return registerZaloStatementDraft(sb, accountId, session.hermesIngress?.privateCommandSource(), draft);
      },
      async recordStatementPreview(preview) {
        if (!active()) return null;
        return recordZaloStatementPreview(sb, accountId, session.hermesIngress?.privateCommandSource(), preview);
      },
      async confirmStatement(reply) {
        if (!active()) return null;
        return confirmZaloStatement(sb, accountId, session.hermesIngress?.privateCommandSource(), reply);
      },
      async confirmDeposit(confirmation) {
        const source = session.hermesIngress?.privateCommandSource();
        if (!source || !active()) throw new Error('inactive');
        const { error } = await sb.rpc('hermes_zalo_deposit_consent_v1', {
          p_account: accountId, p_instance: source.instanceId, p_generation: source.generation,
          p_sender: confirmation.senderUid, p_message: confirmation.providerMessageId,
          p_sent_ms: confirmation.sentAt, p_confirmation: confirmation.text,
        }).abortSignal(AbortSignal.timeout(5000));
        if (error) throw new Error('confirmation_unavailable');
      },
    });
  } catch {
    sessions.delete(accountId);
    try { api.listener.stop(); } catch { /* no listener yet */ }
    log('native hermes session rejected', accountId);
    return;
  }
  try {
    const channel = {
      source: { accountId, organizationId: orgOf(accountId), instanceId: INSTANCE_ID,
        accountOwnerId: ownerId, ownUid: String(ownId), loginRequestedAt },
      rpc: ({ functionName, args, signal }) => sb.rpc(functionName, args).abortSignal(signal),
    };
    session.hermesIngress = createHermesIngress({ ...channel, isActive: active });
    retryIngress = createHermesIngress({ ...channel, isActive: canSave });
    const registration = session.hermesIngress.register().then(result => log('hermes ingress', accountId, result.status));
    if (session.hermesNative) {
      // The native DM grant does not depend on CRM registration or its token.
      void registration.catch(() => log('hermes ingress', accountId, 'unavailable'));
    } else await registration;
  } catch { log('hermes ingress', accountId, 'unavailable'); }
  if (!active()) { session.hermesIngress?.close(); session.hermesNative?.close(); return; }
  try {
    api.listener.on('message', async (m) => {
      if (!active()) return;
      // A paired personal DM belongs to its CRM assistant for every message topic.
      if (await session.hermesNative?.capture(m)) return;
      if (!active()) return;
      let saleHandled = false;
      try {
        saleHandled = await captureSaleQuestion(m, session.hermesIngress?.privateCommandSource());
      } catch {
        // An intake may already have committed. Never dispatch the same DM twice.
        saleHandled = true;
        log('sale advice intake unavailable');
      }
      if (!active() || (saleHandled && m.type === ThreadType.User)) return;
      const ingress = session.hermesIngress;
      const ticket = await ingress?.captureLive(m);
      if (!active()) return;
      return handleInbound(accountId, ownerId, m, api, { ingress, ticket, retryIngress, canSave });
    });
    api.listener.on('old_messages', (msgs, type) => active() && handleOldMessages(accountId, ownerId, msgs, type, api));
    api.listener.on('reaction', (e) => active() && handleReaction(accountId, e));
    api.listener.on('undo', (e) => active() && handleUndo(accountId, e));
    api.listener.on('seen_messages', (e) => active() && handleSeen(accountId, e));
    api.listener.on('error', () => {
      if (!active()) return;
      session.hermesReply?.close();
      session.hermesIngress?.close();
      session.hermesNative?.close();
      log('listener error', accountId, 'transport_error');
      onClosed?.(1006);
    });
    // zca-js phát 'closed' kèm CloseReason (3000 DuplicateConnection / 3003 Kick).
    try { api.listener.on('closed', (code) => {
      if (!active()) return;
      session.hermesReply?.close();
      session.hermesIngress?.close();
      session.hermesNative?.close();
      onClosed?.(Number(code) || 1006);
    }); } catch { /* phiên bản không có event này → watchdog lo */ }
    api.listener.start();
    if (!session.hermesNative) session.hermesReply = createHermesReplyRunner({
      getSource: () => session.hermesIngress?.privateReplySource(),
      isActive: active,
      rpc: ({ functionName, args, signal }) => sb.rpc(functionName, args).abortSignal(signal),
      sendMessage: (...args) => api.sendMessage(...args),
      onFault: code => log('hermes reply', code),
    });
    session.hermesReply?.start();
    // Yêu cầu Zalo đẩy TIN GẦN ĐÂY (1-1 + nhóm); tin về qua event 'old_messages'.
    setTimeout(() => {
      if (!active()) return;
      try { api.listener.requestOldMessages(ThreadType.User); } catch (e) { log('reqOld user', e?.message || e); }
      try { api.listener.requestOldMessages(ThreadType.Group); } catch (e) { log('reqOld group', e?.message || e); }
    }, 2000);
  } catch (e) { log('listener start error', e.message); }
  syncDirectory(session, accountId, ownerId, orgOf(accountId), { onLogin: true }).catch(() => log('Zalo directory sync failed', accountId));
}
