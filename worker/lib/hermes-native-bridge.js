import { managedChannel, bindingAllowed } from './hermes-binding-guard.js';
import http from 'node:http';
import { createAssistant, validOperation, codexImage, imageCommand } from './hermes-native-assistant.js';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { blendBed } from './hermes-native-photo-bed.js';
import { createNativeJournal, nativeDigest } from './hermes-native-journal.js';
import { nativeId, nativeUid, readNativeConfig } from './hermes-native-config.js';
import { nativeReconciliationFile, nativeReconciliationFor, readNativeReconciliations } from './hermes-native-reconciliation.js';
import { isHermesLinkMessage } from './hermes-link.js';
import { describeReceiptShape, providerTextReceipt } from './hermes-native-receipt.js';
import { loadNativePhoto, NATIVE_PHOTO_ERRORS, NATIVE_PHOTO_MAX_BYTES } from './hermes-native-media.js';
import { forwardSource } from './hermes-forward-reference.js';
import { ownerVoiceTranscriber } from './hermes-native-voice.js';
import { roomPhotoCommand } from './hermes-native-photo-command.js';
import { brightenRoomPhoto } from './hermes-native-photo-light.js';
import { roomAlbum, roomReceipt, roomReply } from './hermes-native-photo-reply.js';
import { isDirectExpenseStatementOrder, isExpenseStatementIntent, isStatementConfirmation, validStatementOrderId, validPhotoRef,
  encodeStatementAlbum, decodeStatementAlbum, isStatementAlbumReceipt, statementPreviewLine, statementGroupIssue, statementAnchor,
  statementMessagesIssue, statementPhotoCountIssue, statementPhotoCount, statementBatchLine, encodeStatementBatch, decodeStatementBatch, isStatementBatchRecord,
  STATEMENT_ALBUM_TTL_MS, STATEMENT_BATCH_TTL_MS, STATEMENT_PHOTO_MAX, STATEMENT_SOFT_REASONS, STATEMENT_TEXT_AFTER_PHOTOS_MS,
  STATEMENT_TEXT_MAX } from './hermes-native-statement.js';

// Đợt 3: một tin xem trước bảng kê nhận «ok» trong 15 phút kể từ lúc bắt đầu gửi (đồng hồ worker, cùng SQL).
const STATEMENT_PREVIEW_TTL_MS = 900_000;

const own = (value, key) => {
  if (!value || typeof value !== 'object') return undefined;
  const property = Object.getOwnPropertyDescriptor(value, key);
  return property && Object.hasOwn(property, 'value') ? property.value : undefined;
};
const QUOTES = ['quote', 'reference', 'decorLog'], FORWARDS = ['forward', 'isForward', 'fw'];
const flagged = (value, keys) => keys.some(key => {
  const property = Object.getOwnPropertyDescriptor(value, key);
  return property && (!Object.hasOwn(property, 'value') || property.value != null && property.value !== false);
});

// Photo channel defaults. Owner questions 41-52 are still open; each value is
// the proposed default and is meant to be changed here, not inferred elsewhere.
export const NATIVE_MEDIA_DEFAULTS = Object.freeze({
  acceptMs: 60000,      // an adapter re-declares `accept` on every poll
  settleMs: 3000,       // album photos arrive as separate events within this gap
  waitMs: 30000,        // photo without caption waits for a typed command (Q43)
  deliveredMs: 120000,  // bytes kept for /v1/media after delivery, until ack
  unclaimedMs: 300000,  // a captured group nobody claims is dropped
  // Đợt 3 bảng kê: tin chữ có ý lập phiếu chi theo bảng kê gõ TRƯỚC ảnh đợi ảnh tối đa intentHoldMs (đồng hồ worker, kể từ lúc
  // worker nhận tin) để đi cùng một sự kiện; quá hạn thì đi riêng nhưng nhóm ảnh tới NGAY SAU trong intentWindowMs (giờ Zalo) kể từ
  // tin đó vẫn thành lệnh chờ xác nhận và chỉ cần gom xong (settleMs), không chờ waitMs. Đợt 2 (09/12/2026): 60 giây ⇒ 15 giây.
  intentHoldMs: 15000,
  intentWindowMs: 300000,
  photosPerEvent: 10,
  photosPerChannel: 20, // queued or downloaded and not yet acknowledged
  itemsPerChannel: 100,
  ramBytes: 64 * 1024 * 1024,
  downloads: 2,         // concurrent CDN downloads per worker
});
// Non-text kinds the bot answers with one "not supported yet" line (Q52).
// Stickers and unknown kinds stay silent, as before. `chat.recommended` shares
// its Zalo type code with links, so it is not called a contact card.
const NOTICES = new Map([['share.file', 'file'], ['chat.voice', 'voice'], ['chat.video.msg', 'video'],
  ['chat.gif', 'gif'], ['chat.doodle', 'drawing'], ['chat.location.new', 'location'],
  ['chat.recommended', 'shared'], ['chat.link', 'link']]);
const ACCEPT = ['photo', 'notice'];
// Gateway commands (/stop, /new …) are never held behind or merged into a photo group.
const command = record => record.text.trimStart().startsWith('/');
const voicePrefix = '[Bản chép tin nhắn thoại riêng trên Zalo]\n';
const voiceFailure = '[Tin nhắn thoại] Chưa chép được đoạn này. Hãy nhắn chủ gửi lại một đoạn ngắn hoặc nhập bằng chữ.';
const voiceText = record => record.text.startsWith(voicePrefix) || record.text === voiceFailure;
// Bad input answers 400 `native_request_rejected` (also what an older worker
// answers to `accept`); internal failures such as an unwritable journal answer 503.
const CLIENT_ERRORS = new Set(['invalid_request', 'body_too_large', 'generation_mismatch', 'invalid_native_request',
  'event_not_dispatched', 'request_id_conflict']);
const caption = value => typeof value === 'string' && Buffer.byteLength(value, 'utf8') <= 8192
  ? value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim() : '';
const parsed = value => {
  if (value && typeof value === 'object') return value;
  if (typeof value !== 'string' || value.length > 4096) return null;
  try { return JSON.parse(value); } catch { return null; }
};
// Đợt 2: siêu dữ liệu album của Zalo (zca-js gửi số; Zalo PC chưa rõ — có thể là chuỗi hoặc vắng) chỉ để gom và xếp thứ tự.
const albumKey = value => (typeof value === 'string' || Number.isSafeInteger(value)) && nativeId(String(value)) ? String(value) : null;
const counter = value => Number.isSafeInteger(value) && value >= 0 ? value
  : typeof value === 'string' && /^(?:0|[1-9][0-9]{0,5})$/.test(value.trim()) ? Number(value.trim()) : null;
// Một dòng chẩn đoán cho mỗi ảnh nhận vào: chỉ tên khoá và KIỂU giá trị của các trường gom nhóm (không giá trị, UID, URL hay chữ), để
// lần thử thật sau biết Zalo PC gửi gì. Khoá toàn chữ số bị che (describeReceiptShape).
const shapeKind = value => value === undefined ? 'absent' : value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
function describeNested(value) {
  if (typeof value !== 'string') return value && typeof value === 'object' ? describeReceiptShape(value, 0, 40) : shapeKind(value);
  const json = parsed(value);
  return json && typeof json === 'object' ? 'json' + describeReceiptShape(json, 0, 40) : 'string';
}
// previous: ảnh liền trước trong cùng DM (RAM). Chỉ ghi khoá album có TRÙNG ảnh đó không (true / false / nokey; none = chưa có ảnh nào)
// và hai khoảng cách mili giây (giờ Zalo ghi, giờ worker nhận): đủ để biết Zalo PC có dùng chung groupLayoutId cho một lần gửi không.
const gapMs = (later, earlier) => Math.max(-86_400_000, Math.min(86_400_000, Math.trunc(later - earlier)));
function describePhotoShape(data, current, previous) {
  const content = own(data, 'content');
  const top = ['groupLayoutId', 'isGroupLayout', 'idInGroup', 'totalItemInGroup'].map(key => key + ':' + shapeKind(own(data, key))).join(',');
  const same = !previous ? 'none' : !current.key || !previous.key ? 'nokey' : String(current.key === previous.key);
  const gaps = !previous ? 'sentGapMs=na arrivedGapMs=na'
    : `sentGapMs=${gapMs(current.sentAt, previous.sentAt)} arrivedGapMs=${gapMs(current.at, previous.at)}`;
  const prev = `sameLayout=${same} ${gaps}`;
  return `group={${top}} ${prev} data=${describeReceiptShape(data, 1, 40)} content=${describeReceiptShape(content, 1, 40)}` +
    ` extraData=${describeNested(own(data, 'extraData'))} params=${describeNested(own(content, 'params'))}`;
}
class MediaUnavailable extends Error {}
const BINARY = Symbol('native_media_bytes');
const exact = (value, keys) => value && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const validText = (value, bytes) => typeof value === 'string' && value.trim().length > 0 &&
  !value.includes('\0') && Buffer.byteLength(value, 'utf8') <= bytes;
// The personal journal keeps 8192 UTF-8 bytes. Quote only the new message body; reference/decorLog contain other people's identifiers.
function messageBody(content) {
  return content.replace(/[1-9][0-9]{12}\.[0-9a-f]{64}/gi, '[mã trong lời nhắn]')
    .replace(/forwardRef\s*=/gi, 'mã chép lại ').replace(/\[Nội dung Zalo chuyển tiếp/gi, '(trích lời nhắn');
}
function sourceLabel(source, index) {
  const provenance = source?.ref ? 'Mã đối chiếu CRM forwardRef=' + source.ref
    : source?.forwarded ? 'Tin forward, thiếu mã đối chiếu. Chỉ cần mã khi người gửi yêu cầu đối chiếu CRM.'
      : 'Nội dung tham khảo từ tin có trích dẫn.';
  return '[Nội dung Zalo chuyển tiếp' + (index == null ? '' : ', ảnh ' + (index + 1)) + '. ' + provenance + ']';
}
function clipBody(content, available) {
  if (Buffer.byteLength(content) <= available) return content;
  if (available < 3) return '';
  const clipped = Buffer.from(content).subarray(0, available - 3).toString('utf8').replace(/\uFFFD$/u, '');
  return clipped + '…';
}
function forwardedNote(content, source) {
  const prefix = sourceLabel(source) + '\n';
  return prefix + clipBody(messageBody(content), 8192 - Buffer.byteLength(prefix));
}
const publicChannel = c => ({ accountId: c.accountId, ownUid: c.ownUid, pairedUid: c.pairedUid,
  mainUid: c.mainUid, profile: c.profile, generation: c.generation });

// zca-js single-text result (shared parser; no provider SDK import here). The
// existing worker injects its logged-in API.
export const nativeTextReceipt = providerTextReceipt;

/** Shared transport only. It never creates a Zalo login, CRM client or model.
 * Every destination comes from the trusted local grant, never an HTTP body.
 * Without reconciliationFile (the operator ledger of the running config) an
 * outcome_unknown send keeps the channel quarantined permanently. */
export function createNativeBridge({ config, reconciliationFile = null, now = Date.now, providerTimeoutMs = 60000, maxProviderPending = 8,
  authorizeBinding = async () => false, onFault = () => {}, fetchMedia = (...args) => fetch(...args), transcribeOwnerVoice = null,
  brighten = brightenRoomPhoto, media: mediaOverrides = {} }) {
  if (!Number.isInteger(maxProviderPending) || maxProviderPending < 1 || maxProviderPending > 32 ||
      !Number.isInteger(providerTimeoutMs) || providerTimeoutMs < 1 || providerTimeoutMs > 60000) throw new Error('invalid_native_limits');
  const limits = { ...NATIVE_MEDIA_DEFAULTS, ...mediaOverrides };
  // Operator diagnostics only; a failing logger never changes a send outcome.
  const fault = code => { try { onFault(code); } catch { /* diagnostics only */ } };
  // Đợt 2: một dòng có cấu trúc cho mỗi lần có ý lập phiếu chi theo bảng kê (cấp hay không cấp lệnh). Chỉ mã đóng và số đếm:
  // reason ∈ STATEMENT_REASONS, path ∈ text_first | photo_first | caption | reply, merged = chữ và ảnh cùng một sự kiện.
  const statementNote = (outcome, fields) => fault(`native_statement_${outcome} ` +
    Object.entries(fields).map(([key, value]) => `${key}=${value}`).join(' '));
  const assistant = createAssistant({ now, fetchMedia });
  const channels = config.channels.map(channel => {
    const journal = createNativeJournal(config.stateRoot, channel);
    // Every claim gets a dispatchedAt no other claim of this journal has, so the
    // records of one media group are found again by it (late ack, restart).
    const lastStamp = journal.values('inbound').reduce((max, record) => Math.max(max, record.dispatchedAt || 0), 0);
    // Media lives only in RAM: captured items wait here (arrival order), then a
    // claimed group keeps its bytes until ack. The journal never sees bytes/URLs.
    // Đợt 3, chỉ trong RAM (khởi động lại ⇒ rỗng ⇒ không «ok» nào được chuyển đi xác nhận, an toàn): previews = tin xem trước
    // bảng kê SQL đã ghi nhận (id tin bot → lúc bắt đầu gửi); recordings = lượt ghi nhận đang chạy; echoes = tin chính tài khoản
    // gửi vào DM này (kể cả từ thiết bị khác); lastInboundAt = lúc worker thấy tin gần nhất của người gửi; consentPending = tin
    // «ok» đã vào sổ đang chờ RPC xác nhận (/v1/receive chờ, tin sau không vượt lên).
    // Đợt 2, cũng chỉ RAM (khởi động lại ⇒ rỗng ⇒ không cấp lệnh, an toàn): lastPhotos = nhóm ảnh vừa giao một mình (không chữ, không
    // chú thích) để lệnh gõ ngay sau dùng; replyMisses = tin Trả lời vào ảnh của chính người gửi mà không còn nhóm ảnh dùng được;
    // seq = số thứ tự lúc nhận của MỌI tin người gửi đã ghép (cả tin bị bỏ hay nuốt: nhãn dán, trích dẫn, quá hạn, sai khuôn), quietSeqs
    // = số của tin chỉ là bản lặp của tin đã có, arrivals = số thứ tự và giờ worker nhận của tin chữ (giữ 15 giây theo giờ này);
    // lastPhotoSeen = ảnh liền trước (dòng chẩn đoán).
    // Đợt 3b, cũng chỉ RAM: lastAlbum = khoá album và số ảnh của nhóm ảnh vừa giao (ảnh cùng khoá tới sau là phần tràn / phần sau của cùng
    // album, không bao giờ mang lệnh riêng); batchReplies = tin Trả lời vào tin kết quả bảng kê của bot (id tin → mã đợt) chờ giao. Mã đợt
    // của tin bot thì ghi bền trong sổ (recordStatementBatch), nên khởi động lại giữa lúc bot gửi và lúc người gửi Trả lời vẫn nhận mã.
    // Review #612 N3: staleReplies = tin Trả lời một tin của bot KHÔNG còn mã đợt (không vượt hàng, chỉ gắn cờ statementBatchStale).
    return { channel, assistantTurns: new Map(), pending: new Set(), voices: new Set(), journal, lastStamp, lastAlbumSweep: 0, albumReplies: new Map(),
      confirmations: new Map(), lastIntent: null, lastPhotos: null, replyMisses: new Map(), accept: { photo: 0, notice: 0 }, items: [],
      delivered: new Map(), room: null, roomJob: null, previews: new Map(), recordings: new Set(), echoes: [], lastInboundAt: 0, consentPending: new Set(),
      seq: 0, quietSeqs: new Set(), arrivals: new Map(), lastPhotoSeen: null, lastAlbum: null, batchReplies: new Map(), staleReplies: new Set(),
      textReplies: new Map() };
  });
  const stamp = entry => (entry.lastStamp = Math.max(now(), entry.lastStamp + 1));
  // Đợt 2 (B1): "không có tin nào chen giữa" xét theo thứ tự worker NHẬN tin, không theo thứ tự giao: một tin bị nuốt (nhãn dán) hay bị
  // bỏ không bao giờ được giao nhưng vẫn chen giữa ảnh và lệnh. Hai số liền nhau khi mọi số ở giữa chỉ là bản lặp (quietSeqs).
  const bounded = (collection, max = 256) => { while (collection.size > max) collection.delete(collection.keys().next().value); };
  const quiet = (entry, seq) => { entry.quietSeqs.add(seq); bounded(entry.quietSeqs); };
  const adjacent = (entry, earlier, later) => {
    if (!Number.isSafeInteger(earlier) || !Number.isSafeInteger(later) || later <= earlier || later - earlier - 1 > entry.quietSeqs.size) return false;
    for (let seq = earlier + 1; seq < later; seq++) if (!entry.quietSeqs.has(seq)) return false;
    return true;
  };
  const seqOf = (entry, record) => entry.arrivals.get(record.id)?.seq;
  // Mọi tin làm nên một sự kiện mang quyền (ảnh, chữ trước, chữ sau) nhận liền nhau, không tin nào khác chen giữa.
  const contiguous = (entry, seqs) => seqs.every(Number.isSafeInteger) &&
    [...seqs].sort((a, b) => a - b).every((seq, index, sorted) => index === 0 || adjacent(entry, sorted[index - 1], seq));
  const attached = new Map();
  const providers = new Set();
  let closing = null, requests = 0;
  const isPrivateThread = (accountId, threadId) => channels.some(({ channel: c }) =>
    c.accountId === accountId && c.pairedUid === threadId);

  // ── Media RAM queue ──
  const downloads = [];
  let downloading = 0, ramBytes = 0, reservedBytes = 0;
  const photosOf = item => item.photos || item.entries;
  const release = item => {
    for (const photo of item.photos || []) {
      photo.dropped = true;
      if (photo.bytes) { ramBytes -= photo.bytes.length; photo.bytes = null; }
    }
  };
  // One original DM album per peer. Transfer ownership on ACK or successful
  // edit, never duplicate the buffer or extend /v1/media access after ACK.
  const roomTTL = Math.min(120000, limits.deliveredMs);
  function forgetRoom(entry) {
    if (entry.room) release(entry.room);
    entry.room = null;
  }
  function resetRoom(entry) {
    forgetRoom(entry);
    if (entry.roomJob) {
      entry.roomJob.cancelled = true;
      entry.roomJob.frame?.finish(null);
    }
    for (const group of entry.delivered.values()) group.keepRoom = false;
  }
  const known = (entry, id) => !!entry.journal.get('inbound', id) ||
    entry.items.some(item => photosOf(item).some(part => part.id === id)) ||
    [...entry.delivered.values()].some(({ item }) => photosOf(item).some(part => part.id === id));
  const accepts = (entry, kind) => entry.accept[kind] > now();
  const discard = (entry, keep, code) => {
    const dropped = entry.items.filter(item => !keep(item));
    if (!dropped.length) return;
    dropped.forEach(release);
    entry.items = entry.items.filter(keep);
    fault(code);
  };
  function sweep() {
    const at = now();
    for (const entry of channels) {
      if (entry.room && at - entry.room.lastAt > roomTTL) forgetRoom(entry);
      for (const [eventId, group] of entry.delivered) {
        if (at - group.dispatchedAt > limits.deliveredMs) { release(group.item); entry.delivered.delete(eventId); }
      }
      discard(entry, item => at - item.lastAt <= limits.unclaimedMs, 'native_media_unclaimed');
    }
  }
  const sweeper = setInterval(sweep, 5000);
  sweeper.unref?.();
  function pump() {
    while (!closing && downloading < limits.downloads && downloads.length) {
      const job = downloads.shift();
      downloading++;
      job().finally(() => { downloading--; pump(); });
    }
  }
  function download(photo, urls) {
    downloads.push(async () => {
      if (photo.dropped || closing) return;
      if (ramBytes + reservedBytes + NATIVE_PHOTO_MAX_BYTES > limits.ramBytes) { photo.state = 'error'; photo.error = 'busy'; return; }
      reservedBytes += NATIVE_PHOTO_MAX_BYTES;
      try {
        const result = await loadNativePhoto(urls, { fetchImpl: fetchMedia });
        if (photo.dropped || closing) return;
        Object.assign(photo, result, { state: 'ready' });
        ramBytes += result.bytes.length;
      } catch (error) {
        // Only a closed code leaves the bridge: never a URL or provider text.
        photo.state = 'error';
        photo.error = NATIVE_PHOTO_ERRORS.includes(error?.code) ? error.code : 'download_failed';
      } finally { reservedBytes -= NATIVE_PHOTO_MAX_BYTES; }
    });
    pump();
  }
  const pendingPhotos = entry => [...entry.items, ...[...entry.delivered.values()].map(({ item }) => item), ...(entry.roomJob?.item ? [entry.roomJob.item] : [])]
    .reduce((count, item) => count + (item.photos ? item.photos.filter(photo => photo.state !== 'error').length : 0), 0);
  function capturePhoto(entry, data, part, forwarded, source, session, seq, copied) {
    if (!accepts(entry, 'photo')) { fault('native_photo_dropped:not_declared'); return; }
    const content = own(data, 'content');
    const params = parsed(own(content, 'params'));
    const urls = [own(params, 'hd'), own(params, 'rawUrl'), own(content, 'href')].filter(url => typeof url === 'string');
    // Only the current attachment's caption is evidence. Embedded quote/reference bodies never enter the DM.
    const rawTitle = own(content, 'title');
    const title = caption(rawTitle);
    const text = messageBody(title);
    const groupMedia = own(parsed(own(data, 'extraData')), 'groupMediaMsg');
    // Đợt 2: khoá album gom ảnh (cùng khoá ⇒ cửa sổ waitMs thay cho settleMs, statementGroupIssue); vị trí chỉ để xếp thứ tự. Đọc được ở
    // đâu thì dùng (số hay chuỗi số), vắng hay lệch kiểu thì bỏ qua. Tổng số ảnh album tự khai chỉ làm nhóm mất tư cách khi nói số khác.
    const key = albumKey(own(groupMedia, 'groupLayoutId')) ?? albumKey(own(data, 'groupLayoutId'));
    const position = [own(data, 'idInGroup'), own(groupMedia, 'idInGroup'), own(params, 'idInGroup')].map(counter).find(value => value !== null) ?? null;
    const declaredTotal = [own(data, 'totalItemInGroup'), own(groupMedia, 'totalItemInGroup'), own(params, 'totalItemInGroup')]
      .map(counter).filter(value => value !== null);
    const seen = { key, sentAt: part.sentAt, at: now() };
    fault('native_photo_shape ' + describePhotoShape(data, seen, entry.lastPhotoSeen));
    if (known(entry, part.id)) {
      quiet(entry, seq);
      const pending = entry.items.find(item => item.photos?.some(photo => photo.id === part.id));
      const original = pending?.photos.find(photo => photo.id === part.id);
      // Cùng một tin ảnh lặp lại với thời điểm, phiên hay dấu chuyển tiếp khác: không còn rõ ảnh nào là bằng chứng ⇒ nhóm mất tư cách.
      if (original && (original.sentAt !== part.sentAt || original.session !== session || (original.sourceNote === null) === forwarded))
        pending.statementFrameConflict = true;
      fault('native_photo_dropped:duplicate'); return;
    }
    forgetRoom(entry);
    entry.lastPhotoSeen = seen;
    const at = seen.at;
    let group = entry.items.at(-1);
    // Same album, or the open group has no caption yet, or within the album gap.
    const near = !!group?.photos && (key && group.key === key || !group.caption.length || at - group.lastAt <= limits.settleMs);
    const join = near && group.photos.length < limits.photosPerEvent;
    if (!join) {
      if (entry.items.length >= limits.itemsPerChannel) { fault('native_media_busy'); return; }
      // Đợt 3b: ảnh lẽ ra nhập nhóm đang mở nhưng nhóm đã đủ photosPerEvent ⇒ cùng một lần gửi đã quá trần: cả nhóm trước lẫn phần tràn
      // mang statementOverflow (photo_limit, không lệnh nào). Ảnh cùng khoá album với nhóm vừa giao là phần tới sau của album đó: quá trần
      // khi cộng lại thì photo_limit, không thì photos_apart (statementSplit = số ảnh đã giao của album).
      const previous = key && entry.lastAlbum?.keys.has(key) && at - entry.lastAlbum.at <= limits.unclaimedMs ? entry.lastAlbum : null;
      if (near) group.statementOverflow = true;
      group = { startedAt: part.sentAt, lastAt: at, key, caption: [], photos: [],
        ...(near ? { statementOverflow: true } : previous ? { statementSplit: previous.count } : {}) };
      entry.items.push(group);
    }
    group.lastAt = at; group.key ||= key;
    if (text) group.caption.push(text);
    const photo = { ...part, state: 'loading', sourceNote: forwarded ? sourceLabel(source, group.photos.length) : null,
      layout: key, idInGroup: position, declaredTotal, arrivedAt: at, seq,
      // PC forwards the current photo with snake_case counters. Keep these
      // hints local to brightness processing, never change statement evidence.
      roomCopy: copied && (rawTitle == null || typeof rawTitle === 'string' && !rawTitle.trim()),
      roomPosition: counter(own(params, 'id_in_group')), roomTotal: counter(own(params, 'total_item_in_group')),
      directCaption: forwarded ? null : typeof rawTitle === 'string' ? rawTitle : '', session };
    const busy = pendingPhotos(entry) >= limits.photosPerChannel;
    group.photos.push(photo);
    if (busy) { photo.state = 'error'; photo.error = 'busy'; return; }
    download(photo, urls);
  }
  function captureNotice(entry, notice, part, seq, file, source) {
    if (!accepts(entry, 'notice')) { fault('native_notice_dropped:not_declared'); return; }
    if (known(entry, part.id)) { quiet(entry, seq); fault('native_notice_dropped:duplicate'); return; }
    const last = entry.items.at(-1), at = now();
    if (notice === 'file') {
      const doc = assistant.remember(entry, source, file);
      if (doc) part.document = doc;
    }
    // A burst of the same kind becomes one reply.
    if (last?.notice === notice && last.entries.length < limits.photosPerEvent) { last.entries.push(part); last.lastAt = at; return; }
    if (entry.items.length >= limits.itemsPerChannel) { fault('native_media_busy'); return; }
    entry.items.push({ notice, startedAt: part.sentAt, lastAt: at, entries: [part] });
  }

  // zca-js TQuote identifies the original provider message. Never read or
  // interpret quote.msg/attach as an instruction or as photo evidence.
  function replyTarget(entry, quote) {
    const digits = value => typeof value === 'string' && /^[1-9][0-9]{0,31}$/.test(value) ? value
      : Number.isSafeInteger(value) && value > 0 ? String(value) : null;
    const messageId = digits(own(quote, 'globalMsgId')), sentAt = digits(own(quote, 'ts'));
    return messageId && sentAt && own(quote, 'ownerId') === entry.channel.pairedUid ? { messageId, sentAt: Number(sentAt) } : null;
  }

  // Nhóm ảnh đã giao và được adapter ACK kèm mã ảnh (bằng chứng v3 trong sổ), tìm theo một ảnh của nhóm. Bằng chứng dùng MỘT lần: nơi
  // dùng xoá chữ của bản ghi neo trong cùng lần ghi sổ với lần giao tin lệnh (không await chen giữa), nên poll đua, Trả lời lặp hay
  // khởi động lại không cấp lệnh thứ hai cho cùng nhóm ảnh. Trả { record, rows } hoặc null.
  function cachedStatementAlbum(entry, target) {
    const { channel, journal } = entry;
    const at = now(), key = part => nativeDigest([channel.accountId, channel.generation, channel.pairedUid, part.messageId]);
    const original = journal.get('inbound', key(target));
    if (!original || original.status !== 'accepted' || original.sentAt !== target.sentAt || at < original.sentAt || at - original.sentAt >= STATEMENT_ALBUM_TTL_MS) return null;
    const members = journal.values('inbound').filter(record => record.dispatchedAt === original.dispatchedAt);
    if (!statementPhotoCount(members) || members.some(record => record.status !== 'accepted')) return null;
    const record = members.find(member => decodeStatementAlbum(member)), rows = decodeStatementAlbum(record);
    if (!rows || rows.length !== members.length || record.digest !== nativeDigest([record.messageId, record.sentAt, record.text]) || !rows.every(photo => {
      const member = journal.get('inbound', key(photo));
      return member?.status === 'accepted' && member.dispatchedAt === original.dispatchedAt && member.sentAt === photo.sentAt &&
        at >= photo.sentAt && at - photo.sentAt < STATEMENT_ALBUM_TTL_MS && (member.id === record.id ||
          member.digest === nativeDigest([photo.messageId, photo.sentAt, 'photo', photo.sha256]));
    })) return null;
    return { record, rows };
  }
  const cachedPhotos = rows => rows.map(({ photoRef, sha256, mime, bytes }) => ({ photoRef, sha256, mime, bytes }));

  function pruneAlbumReceipts(entry) {
    const at = now();
    if (at - entry.lastAlbumSweep < 3600_000) return;
    entry.lastAlbumSweep = at;
    // Cả bằng chứng bản cũ (v1/v2, không còn cấp lệnh) cũng chỉ giữ 24 giờ; mã đợt bảng kê của tin bot (Đợt 3b) giữ STATEMENT_BATCH_TTL_MS
    // (30 ngày — review #612 N3: Trả lời tin kết quả cũ vẫn mang đúng mã, CRM tự báo đợt quá hạn huỷ qua bot).
    const expired = entry.journal.values('inbound').filter(record => record.status === 'accepted' &&
      (at - record.sentAt >= STATEMENT_ALBUM_TTL_MS && isStatementAlbumReceipt(record.text) ||
        at - record.sentAt >= STATEMENT_BATCH_TTL_MS && isStatementBatchRecord(record.text)));
    if (expired.length) entry.journal.updateMany('inbound', expired.map(({text: _text, ...tombstone}) => tombstone));
  }
  // Đợt 3b: mã đợt của một tin bot vừa gửi thật (id tin nhà cung cấp, lúc bắt đầu gửi theo đồng hồ worker). Bản ghi inbound «accepted»
  // khuôn cũ, id theo đúng công thức của sổ với id tin bot; không bao giờ ghi đè một bản ghi đã có. Lỗi ghi chỉ mất mã (người gửi vẫn huỷ
  // được bằng «huỷ đợt» không Trả lời), không đổi kết cục gửi.
  function recordStatementBatch(entry, messageId, startedAt, code) {
    const { channel, journal } = entry;
    try {
      const id = nativeDigest([channel.accountId, channel.generation, channel.pairedUid, messageId]), text = encodeStatementBatch(code);
      if (!text || journal.get('inbound', id)) { fault('native_statement_batch_unrecordable'); return; }
      const at = stamp(entry);
      journal.update('inbound', id, { id, messageId, sentAt: startedAt, senderUid: channel.pairedUid, status: 'accepted',
        text, digest: nativeDigest([messageId, startedAt, text]), dispatchedAt: at, acknowledgedAt: at });
    } catch { fault('native_statement_batch_unrecordable'); }
  }
  // Tin Trả lời của người đã ghép vào ĐÚNG một tin bot (quotedBotMessageId: ownerId = uid bot, chỉ globalMsgId, không đọc thân tin trích dẫn)
  // có mã đợt ghi bền, bắt đầu gửi chưa quá STATEMENT_BATCH_TTL_MS (30 ngày) trước lúc worker thấy tin Trả lời ⇒ mã đợt; không thì null. Hạn
  // 24 giờ của việc huỷ cả đợt do CRM xét (statement_batch_expired), không do worker.
  function statementBatchFor(entry, messageId, observedAt) {
    if (!messageId) return null;
    const { channel, journal } = entry;
    const record = journal.get('inbound', nativeDigest([channel.accountId, channel.generation, channel.pairedUid, messageId]));
    const code = decodeStatementBatch(record);
    return code && observedAt >= record.sentAt && observedAt - record.sentAt < STATEMENT_BATCH_TTL_MS ? code : null;
  }
  // B1: /new (phiên Hermes mới) cắt mọi đường tới ảnh gửi trước nó, kể cả bằng chứng v3 đã ACK (tiêu ngay, ghi sổ đồng bộ).
  function resetStatements(entry) {
    resetRoom(entry);
    for (const item of entry.items) if (item.photos) item.statementReset = true;
    for (const group of entry.delivered.values()) group.statementAlbum = false;
    entry.lastPhotos = null; entry.lastIntent = null;
    const receipts = entry.journal.values('inbound').filter(record => record.status === 'accepted' && isStatementAlbumReceipt(record.text));
    if (receipts.length) entry.journal.updateMany('inbound', receipts.map(({ text: _text, ...tombstone }) => tombstone));
  }

  async function captureVoice(entry, part, url, source, seq) {
    const { journal, channel, voices } = entry;
    if (known(entry, part.id)) { quiet(entry, seq); return; }
    const active = () => activeSource(channel) === source;
    // Reserve before touching the CDN. Duplicate events, including after restart, cannot bill twice.
    const record = { ...part, senderUid: channel.pairedUid };
    journal.update('inbound', part.id, { ...record, digest: nativeDigest([part.messageId, part.sentAt, 'voice']),
      status: 'dispatch_unknown', dispatchedAt: stamp(entry) });
    let text = voiceFailure;
    if (voices.size < 2) {
      voices.add(part.id);
      try {
        const words = (await transcribeOwnerVoice(url, fetchMedia, active)).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
        const transcript = voicePrefix + messageBody(words);
        if (words && Buffer.byteLength(transcript) <= 8192) text = transcript;
      } catch { fault('native_owner_voice_unavailable'); }
      finally { voices.delete(part.id); }
    } else { fault('native_owner_voice_busy'); }
    if (active()) journal.update('inbound', part.id, { ...record, text, digest: nativeDigest([part.messageId, part.sentAt, text]), status: 'queued' });
  }
  // A photo group is ripe when every download settled, the album gap passed,
  // and it has a caption, something followed it, or the command wait elapsed.
  const ripe = (item, followed) => item.notice ? true : item.photos.every(photo => photo.state !== 'loading') &&
    now() - item.lastAt >= limits.settleMs && (item.caption.length > 0 || followed || now() - item.lastAt >= limits.waitMs);
  // leading: tin có ý lập phiếu chi gõ TRƯỚC album (Đợt 3); đứng trước chú thích, rồi tới chữ gõ sau.
  function claim(entry, item, texts, leading = []) {
    const { channel, journal } = entry;
    const dispatchedAt = stamp(entry), merged = [];
    const labels = (item.photos || []).map(photo => photo.sourceNote).filter(Boolean);
    const parts = [...labels];
    let before = 0;
    for (const record of [...leading, ...texts]) {
      if (Buffer.byteLength([...parts, record.text].join('\n'), 'utf8') > 8192) break;
      parts.push(record.text); merged.push(record);
      if (leading.includes(record)) before++;
    }
    const captionBudget = 8192 - Buffer.byteLength(parts.join('\n')) - (parts.length ? 1 : 0);
    const captions = clipBody((item.caption || []).join('\n'), captionBudget);
    if (captions) parts.splice(labels.length + before, 0, captions);
    const base = part => ({ id: part.id, messageId: part.messageId, sentAt: part.sentAt, senderUid: channel.pairedUid,
      status: 'dispatch_unknown', dispatchedAt });
    // Same durable shape as a claimed text, so an older worker reads this journal.
    const records = [
      ...photosOf(item).map(part => ({ ...base(part), digest: item.notice
        ? nativeDigest([part.messageId, part.sentAt, 'notice', item.notice])
        : nativeDigest([part.messageId, part.sentAt, 'photo', part.sha256 || part.error]) })),
      ...merged.map(record => ({ ...record, status: 'dispatch_unknown', dispatchedAt })),
    ];
    journal.updateMany('inbound', records);
    entry.items.splice(entry.items.indexOf(item), 1);
    const id = records[0].id, text = parts.join('\n');
    entry.delivered.set(id, { item, dispatchedAt });
    // merged: chữ đã vào sự kiện này (tin vượt ngân sách 8 KB vẫn "queued" và đi riêng sau).
    return { merged, envelope: { status: 'message', ...publicChannel(channel), event: {
      id, messageId: records[0].messageId, sentAt: item.startedAt, senderUid: channel.pairedUid,
      ...(text ? { text } : {}), parts: records.length,
      ...(item.notice ? { notice: item.notice } : { media: item.photos.map((photo, index) => photo.state === 'ready'
        ? { index, mime: photo.mime, bytes: photo.bytes.length, width: photo.width, height: photo.height, sha256: photo.sha256 }
        : { index, error: photo.error }) }) } } };
  }

  // Plain text of the user (not forwarded / quoted note, voice transcript or gateway command) with statement intent.
  const plainText = piece => !command(piece) && !voiceText(piece) && !piece.text.startsWith('[Nội dung Zalo chuyển tiếp');
  // Only a contiguous prefix belongs to this album. Do not pull a later correction
  // across a voice note or an explicit reply. Keep multi-part orders together so
  // the existing checks see *all* instructions, including "đừng ghi" and corrections.
  function photoTexts(entry, following) {
    const end = following.findIndex(r => voiceText(r) || entry.textReplies.has(r.id));
    const prefix = end < 0 ? following : following.slice(0, end);
    if (prefix.length < 2 || prefix.some(r => isExpenseStatementIntent(r.text) ||
        roomPhotoCommand(r.text) || !plainText(r))) return prefix;
    // One caption, then independent messages unless the sender amends that caption.
    const next = prefix.findIndex((r, i) => i > 0 && !/^(?:đính chính|sửa lại|ý (?:anh|em|mình|tôi)|à |nhầm|không[, ]|khoan|đừng|thôi|bổ sung|chưa |thay vì)/iu.test(r.text.trim()));
    return next < 0 ? prefix : prefix.slice(0, next);
  }
  const intentText = (entry, record) => plainText(record) && !entry.albumReplies.has(record.id) && !entry.confirmations.has(record.id) &&
    isExpenseStatementIntent(record.text);
  // An intent text that went alone applies to the photo group the worker received RIGHT AFTER it (no other message of the person in
  // between, by arrival order), of the same session, within intentWindowMs.
  const awaitedBy = (entry, item) => {
    const remembered = entry.lastIntent, source = activeSource(entry.channel);
    return !!(source && remembered?.source === source && item.photos && adjacent(entry, remembered.seq, item.photos[0].seq) &&
      item.startedAt >= remembered.sentAt && item.startedAt - remembered.sentAt <= limits.intentWindowMs) && remembered;
  };
  // Đợt 2 mục 3: nhóm ảnh vừa giao một mình (entry.lastPhotos) dùng được cho lệnh worker nhận NGAY SAU ảnh cuối của nhóm: cùng phiên,
  // không có tin nào xen giữa (theo thứ tự nhận), chữ gõ trong STATEMENT_TEXT_AFTER_PHOTOS_MS (SQL) và intentWindowMs kể từ ảnh cuối.
  const photosBefore = (entry, record, source) => {
    const photos = entry.lastPhotos;
    return !!(source && photos?.source === source && adjacent(entry, photos.seq, seqOf(entry, record)) && record.sentAt >= photos.latestSentAt &&
      record.sentAt - photos.latestSentAt <= Math.min(limits.intentWindowMs, STATEMENT_TEXT_AFTER_PHOTOS_MS)) && photos;
  };
  // Nhóm ảnh vừa giao một mình còn trong cửa sổ của một lệnh gõ sau (để chọn mã lý do đúng khi không dùng được).
  const nearPhotos = (entry, record) => {
    const photos = entry.lastPhotos;
    return !!(photos && record.sentAt >= photos.latestSentAt && record.sentAt - photos.latestSentAt <= limits.intentWindowMs) && photos;
  };
  // soft: tin phiếu chi thường (STATEMENT_SOFT_REASONS, Đợt 3b chỉ còn no_photos) — adapter không thêm dòng lý do, dùng lời nhắc thường.
  const markNotIssued = (event, reason, fields, soft = false) => {
    event.statementReason = reason;
    if (soft && STATEMENT_SOFT_REASONS.includes(reason)) event.statementReasonSoft = true;
    statementNote('not_issued', { reason, ...fields });
  };

  // A single frame, single-use ticket bound to the live DM and current job.
  // The paired adapter can only return a candidate for the indicated photo.
  function proposedBed(job, bytes, current) {
    return new Promise(resolve => {
      const ticket = randomBytes(32).toString('hex');
      const finish = result => {
        clearTimeout(timer);
        job.frame = null;
        resolve(result);
      };
      const timer = setTimeout(() => finish(null), Math.min(370000, job.until - now()));
      job.frame = { ticket, bytes, current, finish, claimed: false };
    });
  }

  // The authenticated worker owns the originals, prompt policy and destination.
  // No chat turn, CRM tool or model-selected path, recipient or whole new scene.
  // Polling remains responsive while the provider is sending an album.
  function handleRoom(entry, eventId, item, rows, selection, source, lastSeq) {
    const { journal } = entry;
    const claimed = journal.get('inbound', eventId);
    const job = { cancelled: false, item, until: now() + 720000, sending: false };
    const previous = item?.lastEdit;
    const chosen = selection.more && previous ? previous.selection : selection;
    const level = previous ? Math.min(2, previous.level + 1) : 0;
    // A new instruction (including "không gửi") before provider admission
    // invalidates this turn. A duplicate of a known event is harmless.
    const current = () => !job.cancelled && !!source && activeSource(entry.channel) === source &&
      adjacent(entry, lastSeq, entry.seq + 1);
    entry.roomJob = job;
    entry.delivered.delete(eventId);
    const run = async () => {
      try {
        const members = journal.values('inbound').filter(r => r.status === 'dispatch_unknown' && r.dispatchedAt === claimed.dispatchedAt);
        journal.updateMany('inbound', members.map(({ text, ...record }) => ({ ...record, status: 'accepted', acknowledgedAt: now() })));
        if (!current()) return;
        let applied = 0, skipped = 0;
        const reply = await roomReply(rows, chosen, async bytes => {
          const adjusted = await brighten(bytes, level, chosen);
          if (!chosen.bedding || !current()) return adjusted;
          if (entry.editUntil > now() && now() < job.until && adjusted.length <= 8 * 1024 * 1024) {
            const answer = await proposedBed(job, adjusted, current);
            if (answer?.status === 'no_bed') return adjusted;
            if (answer?.status === 'edited' && current()) {
              try {
                const blended = await blendBed(adjusted, answer);
                applied++;
                return blended;
              } catch { fault('native_room_edit_rejected'); }
            }
          }
          skipped++;
          return adjusted;
        }, current);
        if (!reply || !current()) return;
        job.sending = true;
        const result = await sendNative(entry, { requestId: 'room_' + eventId, text: reply.text ?? '' },
          { current, attachments: reply.attachments });
        // Only a fully receipted album may be edited again. Keep the same
        // original bytes and deadline, never the JPEG we sent or CRM evidence.
        if (result.status === 'sent' && reply.attachments && current() && now() - item.lastAt <= roomTTL) {
          forgetRoom(entry);
          item.lastEdit = { seq: lastSeq, sentAt: Math.max(...members.map(m => m.sentAt), ...rows.map(p => p.sentAt)),
            selection: chosen, level };
          entry.room = item;
        }
        fault('native_room_photo:' + result.status);
        if (result.status === 'sent' && reply.attachments && current() && (chosen.bedding || chosen.neutral)) {
          const color = chosen.neutral ? ' và cân bằng màu' : '';
          const bed = !chosen.bedding ? '' : applied ? ` Đã chỉnh gọn phần nệm trong ${applied} ảnh.` :
            skipped ? ' Chưa chỉnh được nệm nên em giữ nguyên phần này.' : ' Em không thấy rõ nệm để chỉnh.';
          const warning = applied && skipped ? ` Có ${skipped} ảnh em chưa thể xác minh phần nệm nên chỉ chỉnh ánh sáng và màu.` : '';
          await sendNative(entry, { requestId: 'note_' + eventId,
            text: `Em đã làm sáng${color} ${reply.attachments.length} ảnh từ bản gốc.${bed}${warning}` }, { current });
        }
      } finally {
        // If a new explicit edit interrupted inference, let only that adjacent
        // instruction take the originals before the initial deadline. Never
        // transfer on a cancellation, unrelated message or uncertain send.
        if (rows && chosen.bedding && !job.sending && !job.cancelled && !entry.room &&
            activeSource(entry.channel) === source && now() - item.lastAt <= roomTTL) {
          const next = journal.values('inbound').find(r => r.status === 'queued');
          if (next && typedRoom(entry, next, source) && adjacent(entry, lastSeq, seqOf(entry, next)) &&
              adjacent(entry, seqOf(entry, next), entry.seq + 1)) {
            item.lastEdit = { seq: lastSeq, sentAt: Math.max(claimed.sentAt,...rows.map(p => p.sentAt)),
              selection: chosen, level: level - 1 };
            entry.room = item;
          }
        }
        if (item && entry.room !== item) release(item);
        entry.roomJob = null;
      }
    };
    job.promise = run().catch(() => fault('native_room_photo:failed'));
    return { status: 'empty' };
  }
  const typedRoom = (entry, record, source) =>
    source && entry.arrivals.get(record.id)?.directSource === source.identity && roomPhotoCommand(record.text);
  const followsRoom = (entry, record, source) => {
    const item = entry.room, seq = seqOf(entry, record);
    if (!item || now() - item.lastAt > roomTTL) return false;
    if (!item.lastEdit) return photosBefore(entry, record, source) &&
      adjacent(entry, Math.max(...item.photos.map(p => p.seq)), seq);
    return adjacent(entry, item.lastEdit.seq, seq) && record.sentAt >= item.lastEdit.sentAt &&
      record.sentAt - Math.max(...item.photos.map(p => p.sentAt)) <= roomTTL && item.photos.every(p => p.session === source);
  };

  async function deliver(entry, item, texts, leading = [], interrupted = false) {
    // Claim first, synchronously, before a privileged or slow call. A racing
    // poll or a listener restart cannot register another order for this claim.
    const { envelope, merged: taken } = claim(entry, item, texts, leading);
    const event = envelope.event;
    // An intent text that went alone applies only to the next photo group, within the window.
    const remembered = awaitedBy(entry, item);
    entry.lastIntent = null;
    const photos = item.photos;
    if (!photos) {
      if (item.notice === 'file' && item.entries.some(e => e.document)) {
        event.documents = item.entries.map(e => e.document ?? null);
      }
      return envelope;
    }
    // Đợt 3b: nhớ khoá album của nhóm vừa giao (kể cả phần đã giao trước của cùng album) để ảnh cùng khoá tới sau không mang lệnh riêng.
    const keys = photos.map(photo => photo.layout).filter(Boolean);
    if (keys.length) entry.lastAlbum = { keys: new Set(keys), at: now(),
      count: item.statementOverflow ? STATEMENT_PHOTO_MAX + 1 : photos.length + (item.statementSplit || 0) };
    const source = activeSource(entry.channel);
    // Clients can repeat the same caption on every photo. Any difference is ambiguous and must not issue authority for the group.
    const withCaption = photos.filter(photo => typeof photo.directCaption === 'string' && photo.directCaption.trim());
    const sameCaption = withCaption.every(photo => photo.directCaption === withCaption[0].directCaption);
    const prior = leading.length ? leading : remembered ? [remembered] : [];
    const pieces = [...prior, ...(withCaption.length ? [{ messageId: withCaption[0].messageId, sentAt: withCaption[0].sentAt,
      text: withCaption[0].directCaption.trim() }] : []), ...texts];
    const directOrder = !texts.length && !leading.length && withCaption.length > 0 && sameCaption &&
      isDirectExpenseStatementOrder(withCaption[0].directCaption);
    const replyOrder = !withCaption.length && !leading.length && texts.length === 1 && item.statementReplyId === texts[0].id;
    // Có ý lập phiếu chi theo bảng kê ở bất kỳ mảnh chữ thuần nào của sự kiện (hoặc lệnh đã đi một mình trước đó).
    const wanted = directOrder || replyOrder || prior.length > 0 || pieces.some(piece => plainText(piece) && isExpenseStatementIntent(piece.text)) ||
      texts.some(record => record.id === item.statementReplyId);
    // Ảnh, chữ trước và chữ sau của sự kiện phải được nhận liền nhau (B1: nhãn dán, lệnh /…, tin bị bỏ hay «ok» chen giữa ⇒ không
    // còn là một lần gửi); ảnh gửi trước /new (phiên mới) không bao giờ mang lệnh. Cả hai vẫn đi chung một sự kiện, kèm mã lý do.
    const together = contiguous(entry, [...photos.map(photo => photo.seq), ...[...prior, ...texts].map(record => record.seq ?? seqOf(entry, record))]);
    if (!remembered && taken.length === leading.length + texts.length && sameCaption) {
      const selection = !taken.length && withCaption.length ? roomPhotoCommand(withCaption[0].directCaption) :
        !withCaption.length && taken.length === 1 && typedRoom(entry, taken[0], source);
      if (selection) {
        const seqs = photos.map(p => p.seq);
        const typedSeq = taken.length ? seqOf(entry, taken[0]) : null;
        const ordered = !taken.length || (leading.length ? typedSeq < Math.min(...seqs) : typedSeq > Math.max(...seqs));
        const anchor = leading.length ? item.startedAt : Math.max(...photos.map(p => p.sentAt));
        const rows = together && !item.statementReset && now() - item.lastAt <= roomTTL &&
          ordered && (!taken.length || Math.abs(taken[0].sentAt - anchor) <= roomTTL)
          ? roomAlbum(item, source, limits, { allowCopies: !leading.length && texts.length === 1 }) : null;
        return handleRoom(entry, event.id, item, rows, selection, source, Math.max(...seqs, typedSeq ?? 0));
      }
    }
    const issue = statementGroupIssue(photos, { session: source, settleMs: limits.settleMs, waitMs: limits.waitMs,
      conflict: !!item.statementFrameConflict, overflow: !!item.statementOverflow ||
        Number.isSafeInteger(item.statementSplit) && item.statementSplit + photos.length > STATEMENT_PHOTO_MAX,
      split: Number.isSafeInteger(item.statementSplit) }) ?? (item.statementReset || !together ? 'text_between' : null);
    // A reply order to a photo no longer held (captured as a quoted note) that merged into this group still reports its reason.
    const missed = texts.map(record => entry.replyMisses.get(record.id)).find(Boolean);
    texts.forEach(record => entry.replyMisses.delete(record.id));
    if (!wanted) {
      if (missed) markNotIssued(event, missed.reason, { photos: photos.length, path: 'reply', merged: 'yes' });
      const photosOnly = !texts.length && !leading.length && !withCaption.length;
      if (photosOnly && together && roomAlbum(item, source, limits, { allowCopies: true })) entry.delivered.get(event.id).keepRoom = true;
      // Nhóm ảnh đủ tư cách giao một mình: adapter ghi mã ảnh lúc ACK (bằng chứng v3) để lệnh gõ sau / Trả lời dùng MỘT lần.
      if (photosOnly && !issue && (source.registerStatementOrder || source.registerStatementDraft)) {
        event.statementAlbum = true;
        entry.delivered.get(event.id).statementAlbum = true;
      }
      if (photosOnly) entry.lastPhotos = { source, target: { messageId: photos[0].messageId, sentAt: photos[0].sentAt },
        messageIds: photos.map(photo => photo.messageId), latestSentAt: Math.max(...photos.map(photo => photo.sentAt)),
        seq: Math.max(...photos.map(photo => photo.seq)), count: photos.length,
        issue: issue ?? (event.statementAlbum ? null : 'server_unavailable') };
      return envelope;
    }
    const fields = { photos: photos.length, path: directOrder || !prior.length && !texts.length ? 'caption' : replyOrder ? 'reply'
      : prior.length ? 'text_first' : 'photo_first', merged: leading.length || texts.length || withCaption.length ? 'yes' : 'no' };
    const text = pieces.map(piece => piece.text).join('\n');
    // Cả hai đường có thể ghi ngay khi đủ điều kiện. Kiểm số ảnh trước khi xin mã ở cả hai.
    // Neo là ảnh gửi sau cùng (một lệnh cho một nhóm ảnh); mọi tin khác (chữ, chú thích trên ảnh kia) là chứng cứ.
    // Chú thích nằm trên chính ảnh neo là neo, không bao giờ là một tin riêng (N1).
    const anchor = statementAnchor(photos);
    const messages = pieces.filter(piece => piece.messageId !== anchor.messageId).map(({ messageId, sentAt }) => ({ messageId, sentAt }));
    // Nit 5: a text left out by the 8 KB budget is delivered on its own later; it must never also carry or shape an order.
    // B4: độ dài xét trước ngữ pháp (isExpenseStatementIntent từ chối chữ quá STATEMENT_TEXT_MAX, nên không thì luôn ra text_unclear).
    const direct = source?.registerStatementOrder && (directOrder || replyOrder);
    // Tin tách ra sau ảnh có thể đính chính hoặc hoãn lệnh. Vẫn giao riêng theo thứ tự,
    // nhưng không cấp quyền từ một phần câu chuyện khi còn lời chưa xét.
    const reason = interrupted ? 'text_between' : taken.length !== leading.length + texts.length ? 'text_too_long' : issue ? issue
      : direct ? statementPhotoCountIssue(text, photos.length)
        : text.length > STATEMENT_TEXT_MAX ? 'text_too_long'
          : !sameCaption || pieces.some(piece => !plainText(piece)) || !isExpenseStatementIntent(text) ? 'text_unclear'
            : !source.registerStatementDraft ? 'server_unavailable' : statementMessagesIssue(anchor, messages) ?? statementPhotoCountIssue(text, photos.length);
    if (reason) { markNotIssued(event, reason, fields); return envelope; }
    const order = !direct ? null : directOrder ? { messageId: withCaption[0].messageId, sentAt: withCaption[0].sentAt,
      text: withCaption[0].directCaption } : texts[0];
    const evidence = photos.map(({ sha256, mime, bytes }) => ({ sha256, mime, bytes: bytes.length }));
    try {
      const orderId = order
        ? await source.registerStatementOrder({ senderUid: entry.channel.pairedUid, providerMessageId: order.messageId,
          sentAt: order.sentAt, text: order.text, photos: evidence })
        : await source.registerStatementDraft({ senderUid: entry.channel.pairedUid, providerMessageId: anchor.messageId,
          sentAt: anchor.sentAt, text, photos: evidence, messages });
      if (validStatementOrderId(orderId) && source === activeSource(entry.channel) && entry.delivered.has(event.id)) {
        event.statementOrderId = orderId;
        if (!order) event.statementConfirm = true;
        event.text = order ? order.text : text;
        statementNote('issued', { kind: order ? 'order' : 'draft', ...fields });
      } else markNotIssued(event, validStatementOrderId(orderId) ? 'server_unavailable' : 'server_refused', fields);
    } catch {
      fault(order ? 'native_statement_order_unavailable' : 'native_statement_draft_unavailable');
      markNotIssued(event, 'server_unavailable', fields);
    }
    return envelope;
  }

  // One queued text record as its own event. Đợt 2: a statement intent here either uses the photo group delivered alone just
  // before it (mục 3) or carries a closed reason; a reply to a cached group keeps the Đợt 3 semantics.
  async function deliverText(entry, next) {
    const { channel, journal } = entry;
    // Claim-before-delivery: a lost response/crash is ambiguous and is never replayed.
    const claimed = { ...next, status: 'dispatch_unknown', dispatchedAt: stamp(entry) };
    const event = { id: next.id, messageId: next.messageId, text: next.text, sentAt: next.sentAt, senderUid: next.senderUid };
    // The durable record retains only the new message. Losing the in-memory pointer must never select the last draft.
    const textReply = entry.textReplies.get(next.id);
    if (textReply) {
      entry.textReplies.delete(next.id);
      if (textReply.source === activeSource(channel)) event.replyTo = textReply.context;
    }
    // Đợt 3b: Trả lời vào tin kết quả của một đợt bảng kê ⇒ sự kiện mang mã đợt (chỉ là gợi ý cho mô hình; không lệnh, không SQL).
    const batchCode = entry.batchReplies.get(next.id);
    entry.batchReplies.delete(next.id);
    if (batchCode) event.statementBatchCode = batchCode;
    // Review #612 N3: Trả lời một tin của bot không còn mã đợt ⇒ cờ (adapter nhắc: muốn huỷ đợt thì staleReply, CRM không tự chọn đợt khác).
    if (entry.staleReplies.delete(next.id)) event.statementBatchStale = true;
    const source = activeSource(channel), seq = seqOf(entry, next);
    const selection = typedRoom(entry, next, source);
    if (selection) {
      journal.update('inbound', next.id, claimed);
      const item = entry.room;
      const rows = followsRoom(entry, next, source) ? roomAlbum(item, source, limits, { allowCopies: true }) : null;
      entry.room = null;
      return handleRoom(entry, next.id, item, rows, selection, source, seq);
    }
    // Ảnh đã ACK. Nếu tin tiếp theo (vd kỳ hoặc "chỉ xem trước") còn chờ, không cấp
    // mã theo riêng tin đầu. Cả hai đường tiêu bằng chứng trước khi kiểm để không phát lại.
    const cachedIssue = count => journal.values('inbound').some(record =>
      record.status === 'queued' && (seqOf(entry, record) ?? Infinity) > (seq ?? -1))
      ? 'text_between' : statementPhotoCountIssue(next.text, count);
    const wants = intentText(entry, next), usable = wants && photosBefore(entry, next, source);
    // B2: chữ có ý đi riêng TRƯỚC một nhóm ảnh đang chờ (tin vượt hàng hay tin khác tách hai bên) báo lý do một lần; ý này không còn
    // mang lệnh cho nhóm đó (một nhóm ảnh + một ý = một kết cục).
    const waiting = wants && !usable && entry.items.some(item => item.photos);
    // An intent text that goes alone (hold expired, or nothing to attach) still applies to the photo group received right after it
    // (awaitedBy: adjacent by arrival order, so any message in between, delivered or not, breaks the link).
    if (wants) entry.lastIntent = !usable && !waiting ? { ...next, source, seq } : null;
    const confirmation = entry.confirmations.get(next.id);
    entry.confirmations.delete(next.id);
    if (confirmation && confirmation.source === source) {
      event.statementOrderId = confirmation.orderId; event.statementConfirmed = true;
    }
    const miss = entry.replyMisses.get(next.id);
    entry.replyMisses.delete(next.id);
    const reply = entry.albumReplies.get(next.id);
    entry.albumReplies.delete(next.id);
    if (reply) {
      const cached = reply.source === source && cachedStatementAlbum(entry, reply.target);
      const fields = { photos: cached ? cached.rows.length : 0, path: 'reply', merged: 'no' };
      if (!cached) {
        journal.update('inbound', next.id, claimed);
        markNotIssued(event, reply.source === source ? 'photos_unavailable' : 'server_unavailable', fields);
        return { status: 'message', ...publicChannel(channel), event };
      }
      // One photo group produces at most one grant even if two replies race or a
      // registrar times out after effect. Preserve the original tombstone.
      const { text: _manifest, ...spent } = cached.record;
      journal.updateMany('inbound', [claimed, spent]);
      const mismatch = cachedIssue(cached.rows.length);
      if (mismatch) {
        markNotIssued(event, mismatch, fields);
        return { status: 'message', ...publicChannel(channel), event };
      }
      try {
        const orderId = await reply.source.registerStatementOrder({ senderUid: channel.pairedUid, providerMessageId: next.messageId,
          sentAt: next.sentAt, text: next.text, photos: cached.rows.map(({ sha256, mime, bytes }) => ({ sha256, mime, bytes })) });
        if (validStatementOrderId(orderId) && reply.source === activeSource(channel)) {
          event.statementOrderId = orderId; event.statementCachedPhotos = cachedPhotos(cached.rows);
          statementNote('issued', { kind: 'order', ...fields });
        } else markNotIssued(event, validStatementOrderId(orderId) ? 'server_unavailable' : 'server_refused', fields);
      } catch {
        fault('native_statement_order_unavailable');
        markNotIssued(event, 'server_unavailable', fields);
      }
      return { status: 'message', ...publicChannel(channel), event };
    }
    if (!usable) {
      journal.update('inbound', next.id, claimed);
      if (miss) markNotIssued(event, miss.reason, { photos: 0, path: 'reply', merged: 'no' });
      else if (wants) {
        // B5: nhóm ảnh vừa giao thuộc kết nối Zalo trước (listener gắn lại) ⇒ ảnh không còn dùng được, không phải "chưa có ảnh".
        const near = nearPhotos(entry, next);
        const reason = waiting ? 'text_between' : near && near.source !== source ? 'photos_unavailable'
          : near && !adjacent(entry, near.seq, seq) ? 'text_between' : near ? 'photos_too_old' : 'no_photos';
        markNotIssued(event, reason, { photos: 0, path: 'text_first', merged: 'no' }, reason === 'no_photos');
      }
      return { status: 'message', ...publicChannel(channel), event };
    }
    // Mục 3: the group went alone just before this text. Its v3 receipt is spent in the same synchronous journal write that
    // claims this text, so a racing poll, a second text or a restart never issues a second order for the same photos.
    const fields = { photos: usable.count, path: 'photo_first', merged: 'no' };
    const cached = !usable.issue && source.registerStatementDraft ? cachedStatementAlbum(entry, usable.target) : null;
    const records = [claimed];
    if (cached) { const { text: _manifest, ...spent } = cached.record; records.push(spent); }
    journal.updateMany('inbound', records);
    entry.lastPhotos = null;
    const reason = usable.issue || (!source.registerStatementDraft ? 'server_unavailable' : !cached ? 'photos_unavailable' : null);
    if (!reason) {
      const mismatch = cachedIssue(cached.rows.length);
      if (mismatch) {
        // Nhóm đã giao thiếu / thừa ảnh: kết thúc lượt, không tự ghép lệnh với một nhóm mới.
        markNotIssued(event, mismatch, fields);
        return { status: 'message', ...publicChannel(channel), event };
      }
      const anchor = statementAnchor(cached.rows);
      try {
        const orderId = await source.registerStatementDraft({ senderUid: channel.pairedUid, providerMessageId: anchor.messageId,
          sentAt: anchor.sentAt, text: next.text, photos: cached.rows.map(({ sha256, mime, bytes }) => ({ sha256, mime, bytes })),
          messages: [{ messageId: next.messageId, sentAt: next.sentAt }] });
        if (validStatementOrderId(orderId) && source === activeSource(channel)) {
          event.statementOrderId = orderId; event.statementConfirm = true; event.statementCachedPhotos = cachedPhotos(cached.rows);
          statementNote('issued', { kind: 'draft', ...fields });
          return { status: 'message', ...publicChannel(channel), event };
        }
        markNotIssued(event, validStatementOrderId(orderId) ? 'server_unavailable' : 'server_refused', fields);
      } catch {
        fault('native_statement_draft_unavailable');
        markNotIssued(event, 'server_unavailable', fields);
      }
    } else markNotIssued(event, reason, fields);
    // Not issued: the text still applies to a NEW photo group received right after it (never to these photos again: the receipt is
    // spent and lastPhotos cleared). A group delivered while the registrar ran was not linked (lastIntent was null then).
    entry.lastIntent = { ...next, source, seq };
    return { status: 'message', ...publicChannel(channel), event };
  }

  // zca-js TQuote of a message THIS bot sent in the paired DM: only the quoted provider ID
  // (never the quoted body or a client timestamp). Whether it is a recorded preview is decided later.
  function quotedBotMessageId(entry, quote) {
    const id = own(quote, 'globalMsgId');
    const messageId = typeof id === 'string' && /^[1-9][0-9]{0,31}$/.test(id) ? id : Number.isSafeInteger(id) && id > 0 ? String(id) : null;
    return messageId && own(quote, 'ownerId') === entry.channel.ownUid ? messageId : null;
  }

  // The provider quote alone proves neither authorship nor text. Match an exact receipt in
  // this account + generation + paired DM before passing context, never as a new command.
  function quotedContext(entry, quote) {
    const body = own(quote, 'msg');
    if (typeof body !== 'string' || !body.trim() || Buffer.byteLength(body) > 32768) return null;
    const botId = quotedBotMessageId(entry, quote);
    if (botId) {
      const digest = nativeDigest(body);
      const sent = entry.journal.values('outbound').some(row =>
        row.status === 'sent' && row.messageId === botId && row.digest === digest);
      return sent ? { messageId: botId, text: messageBody(body), author: 'assistant' } : null;
    }
    const target = replyTarget(entry, quote);
    if (!target) return null;
    const { channel, journal } = entry;
    const { messageId, sentAt } = target;
    const original = journal.get('inbound', nativeDigest([channel.accountId, channel.generation, channel.pairedUid, messageId]));
    if (!original || original.status !== 'accepted' || original.sentAt !== sentAt || original.senderUid !== channel.pairedUid ||
        original.digest !== nativeDigest([messageId, sentAt, body])) return null;
    return { messageId, text: messageBody(body), author: 'user' };
  }
  // The most recent bot message to this person: the latest /v1/send record by start time (an unfinished
  // or unknown send counts and blocks), unless this account sent anything else into the DM since then
  // (an echo whose ID is no /v1/send receipt, e.g. typed on the account's phone).
  function latestBotMessage(entry) {
    const outbound = entry.journal.values('outbound');
    let latest = null;
    for (const record of outbound) if (Number.isSafeInteger(record.startedAt) && (!latest || record.startedAt >= latest.startedAt)) latest = record;
    if (!latest || latest.status !== 'sent' || latest.messageId === undefined || latest.messageId === null) return null;
    const receipts = new Set(outbound.filter(record => record.status === 'sent' && record.messageId != null).map(record => String(record.messageId)));
    if (entry.echoes.some(echo => echo.at >= latest.startedAt && (echo.id === null || !receipts.has(echo.id)))) return null;
    return { messageId: String(latest.messageId), startedAt: latest.startedAt };
  }
  // Đợt 3: a sent text carrying the server's confirmation line is recorded by SQL as the preview message
  // (provider ID + worker send start). Only a recorded preview can later receive an «ok».
  function recordPreview(entry, source, line, messageId, startedAt) {
    const job = (async () => {
      try {
        const orderId = await source.recordStatementPreview({ senderUid: entry.channel.pairedUid, line, messageId, sentMs: startedAt });
        if (!validStatementOrderId(orderId) || activeSource(entry.channel) !== source) return;
        const at = now();
        for (const [id, preview] of entry.previews) if (at - preview.startedAt > STATEMENT_PREVIEW_TTL_MS) entry.previews.delete(id);
        entry.previews.set(messageId, { startedAt, orderId });
        while (entry.previews.size > 16) entry.previews.delete(entry.previews.keys().next().value);
      } catch { fault('native_statement_preview_unavailable'); }
    })();
    entry.recordings.add(job);
    job.finally(() => entry.recordings.delete(job));
  }
  // N3: the «ok» is already admitted (arrival order kept); /v1/receive waits while consentPending holds it.
  async function confirmPreview(entry, source, part, candidate) {
    const { channel, journal } = entry;
    entry.consentPending.add(part.id);
    try {
      await Promise.allSettled([...entry.recordings]);
      const preview = entry.previews.get(candidate.previewMessageId);
      if (!preview || part.observedAt - preview.startedAt > STATEMENT_PREVIEW_TTL_MS || activeSource(channel) !== source) return;
      let orderId = null;
      try {
        orderId = await source.confirmStatement({ senderUid: channel.pairedUid, providerMessageId: part.messageId, sentAt: part.sentAt,
          text: part.content.trim(), observedMs: part.observedAt, previewMessageId: candidate.previewMessageId, mode: candidate.mode });
      } catch { fault('native_statement_consent_unavailable'); }
      const record = journal.get('inbound', part.id);
      if (!validStatementOrderId(orderId) || activeSource(channel) !== source || record?.status !== 'queued') return;
      const plain = clipBody(messageBody(part.content), 8192);
      if (record.text !== plain) journal.update('inbound', part.id, { ...record, text: plain, digest: nativeDigest([part.messageId, part.sentAt, plain]) });
      entry.confirmations.set(part.id, { orderId, source });
    } finally { entry.consentPending.delete(part.id); }
  }

  function attach({ accountId, ownUid, api, isActive, confirmDeposit, registerStatementOrder, registerStatementDraft, recordStatementPreview, confirmStatement }) {
    if (closing) throw new Error('native_bridge_closed');
    const candidates = channels.filter(({ channel: c }) => c.accountId === accountId);
    if (!candidates.length) return null;
    if (!nativeUid(ownUid) || candidates.some(({ channel: c }) => c.ownUid !== ownUid)) throw new Error('native_session_identity_mismatch');
    const source = { ownUid, api, isActive, registerStatementOrder, registerStatementDraft, recordStatementPreview, confirmStatement,
      connectedAt: now(), identity: Symbol() };
    attached.set(accountId, source);
    // Đợt 3: phiên mới không thấy được tin chính tài khoản gửi lúc mất kết nối ⇒ bỏ mọi tin xem trước đã ghi nhận (an toàn).
    // Đợt 2 (B1): người gửi có thể đã nhắn trong lúc mất kết nối mà worker không thấy ⇒ chừa một số thứ tự, nên tin nhận trước và sau
    // lần gắn lại không bao giờ «liền nhau» (kể cả chữ có ý đang được giữ chờ ảnh).
    for (const entry of candidates) {
      assistant.clearPdfHints(entry);
      resetRoom(entry); entry.previews.clear(); entry.seq++;
    }
    return {
      close() {
        if (attached.get(accountId) !== source) return;
        attached.delete(accountId);
        for (const entry of candidates) { assistant.clearPdfHints(entry, source); resetRoom(entry); }
      },
      async capture(event) {
        try {
          if (own(event, 'type') !== 0) return false;
          const data = own(event, 'data');
          const threadId = own(event, 'threadId');
          const entry = candidates.find(({ channel: c }) => c.pairedUid === threadId ||
            c.pairedUid === own(data, 'uidFrom') || c.pairedUid === own(data, 'idTo'));
          if (!entry) return false;
          // Linking remains a separate redacted CRM protocol, including echoes,
          // malformed codes and quoted markers; none enters personal memory.
          if (isHermesLinkMessage(event)) return false;
          // The paired DM remains private even if malformed, stale or an echo.
          const { channel, journal } = entry;
          const msgType = own(data, 'msgType');
          const kind = msgType === 'chat.photo' ? 'photo' : typeof msgType === 'string' && NOTICES.has(msgType) ? 'notice' : null;
          // Every dropped photo/notice leaves a code-only fault (no URL, ID or
          // content), so a provider payload shape that is always filtered shows up.
          const drop = reason => { if (kind) fault(`native_${kind}_dropped:${reason}`); return true; };
          if (attached.get(accountId) !== source || !isActive()) {
            // Đợt 2 (B1): tin của người đã ghép bị bỏ vì listener không hoạt động hay đã bị thay vẫn chừa một số thứ tự, để chữ và ảnh
            // hai bên tin đó không bao giờ «liền nhau» (bảo thủ: thà cắt liên kết còn hơn nối qua tin worker không giao). Ghi chú: worker
            // thật (inbound.js) đã lọc tin khi phiên không hoạt động trước khi gọi capture; mất lease thì tiến trình thoát (RAM về rỗng),
            // phiên mới luôn qua attach() (đã chừa số). Nhánh này giữ đúng hợp đồng của chính bridge.
            if (own(data, 'uidFrom') === channel.pairedUid) entry.seq++;
            return drop('inactive');
          }
          if (own(event, 'isSelf') !== false) {
            // Đợt 3: remember what this account itself sent into the paired DM (any device, any path), so a plain «ok» is
            // never pinned on a preview that is no longer the latest bot message. IDs only, never content. Any self event of
            // this thread counts (a malformed one too: it only ever blocks).
            if (threadId === channel.pairedUid) {
              const echoId = own(data, 'msgId');
              entry.echoes.push({ id: typeof echoId === 'string' && nativeId(echoId) || Number.isSafeInteger(echoId) ? String(echoId) : null, at: now() });
              if (entry.echoes.length > 64) entry.echoes.splice(0, entry.echoes.length - 64);
            }
            return drop('echo');
          }
          if (own(data, 'uidFrom') !== channel.pairedUid || own(data, 'idTo') !== ownUid ||
              threadId !== channel.pairedUid) return drop('peer');
          // Đợt 3: worker clock of every message from the paired person (even one dropped below as quoted, invalid or
          // stale), read before any await: no message of theirs may sit between a preview and a plain «ok».
          const observedAt = now(), previousInboundAt = entry.lastInboundAt;
          entry.lastInboundAt = Math.max(entry.lastInboundAt, observedAt);
          // Đợt 2 (B1): số thứ tự lúc nhận, trước mọi await và mọi nhánh bỏ / nuốt tin (xem adjacent).
          const seq = ++entry.seq;
          // A reply can carry a new photo of its own. Read only that attachment, never the quoted message or its caption.
          const quoted = flagged(event, QUOTES) || flagged(data, QUOTES);
          if (quoted && kind !== 'photo' && msgType !== 'webchat') return drop('quoted');
          const sourceRef = forwardSource(event, data);
          const forwarded = sourceRef.forwarded || flagged(event, FORWARDS) || flagged(data, FORWARDS);
          sourceRef.forwarded = forwarded;
          const messageId = own(data, 'msgId');
          const timestamp = own(data, 'ts');
          const sentAt = typeof timestamp === 'string' && /^[1-9][0-9]{0,15}$/.test(timestamp) ? Number(timestamp) : timestamp;
          if (!nativeId(messageId) || !Number.isSafeInteger(sentAt)) return drop('invalid');
          if (sentAt < Math.max(source.connectedAt - 30000, now() - 300000) || sentAt > now() + 30000) return drop('stale');
          if (managedChannel(channel) && (!(await authorizeBinding(channel)) || activeSource(channel) !== source)) return true;
          const id = nativeDigest([channel.accountId, channel.generation, channel.pairedUid, messageId]);
          if (msgType === 'webchat') {
            const content = own(data, 'content');
            if (!validText(content, 8192)) return true;
            const referenced = forwarded || quoted;
            const target = quoted && !forwarded && isDirectExpenseStatementOrder(content) ? replyTarget(entry, own(data, 'quote')) : null;
            // Đợt 2: nhóm ảnh đang chờ chứa đúng ảnh được trả lời (gửi trực tiếp, cùng phiên) nhận tin này làm chữ đi kèm; tư cách
            // của nhóm xét lúc giao (statementGroupIssue), không còn đòi siêu dữ liệu album.
            const quotedPhoto = item => item.photos?.find(photo => photo.messageId === target.messageId && photo.sentAt === target.sentAt);
            const album = target && entry.items.find(item => quotedPhoto(item)?.session === source && quotedPhoto(item).sourceNote === null);
            const cached = target && !album && source.registerStatementOrder ? cachedStatementAlbum(entry, target) : null;
            // Trả lời bằng lệnh vào ảnh của chính người gửi mà không còn nhóm ảnh dùng được: tin đi như cũ (dạng trích dẫn) kèm mã lý do.
            const pendingQuoted = target && !album ? entry.items.map(quotedPhoto).find(Boolean) : null;
            const miss = target && !album && !cached ? (!source.registerStatementOrder ? 'server_unavailable'
              : pendingQuoted ? (pendingQuoted.sourceNote !== null ? 'forwarded' : 'photo_conflict')
                : entry.lastPhotos?.messageIds.includes(target.messageId) && entry.lastPhotos.issue || 'photos_unavailable') : null;
            // Đợt 3: lời xác nhận bản xem trước bảng kê chỉ đến từ tin THẬT này của người gửi đã ghép (chữ thuần trong tập đóng,
            // không chuyển tiếp), gắn vào ĐÚNG một tin xem trước SQL đã ghi nhận: Trả lời đúng tin đó, hoặc tin kế tiếp khi tin bot
            // gần nhất là chính tin đó và không có tin nào của người gửi xen giữa. Chỉ xét khi kênh có tin xem trước (RAM).
            // Không ghi nhận được ⇒ đi như tin thường.
            let consentCandidate = null;
            if (!forwarded && source.confirmStatement && (entry.previews.size || entry.recordings.size) && isStatementConfirmation(content)) {
              if (quoted) {
                const previewMessageId = quotedBotMessageId(entry, own(data, 'quote'));
                if (previewMessageId) consentCandidate = { previewMessageId, mode: 'reply' };
              } else {
                const latest = latestBotMessage(entry);
                if (latest && previousInboundAt < latest.startedAt) consentCandidate = { previewMessageId: latest.messageId, mode: 'next' };
              }
            }
            // Đợt 3b: Trả lời (không chuyển tiếp) vào tin kết quả bảng kê của chính bot còn trong 24 giờ ⇒ mã đợt ghi bền lúc gửi. Chỉ đọc
            // globalMsgId và ownerId = uid bot của trích dẫn, không đọc thân tin trích dẫn; chữ mới của người gửi đi như tin thường của họ.
            const botQuoted = quoted && !forwarded ? quotedBotMessageId(entry, own(data, 'quote')) : null;
            const batchCode = botQuoted ? statementBatchFor(entry, botQuoted, observedAt) : null;
            // Review #612 N3: Trả lời một tin của bot mà không còn mã đợt (tin kết quả quá hạn giữ mã, tin xem trước, tin khác của bot), trừ câu
            // xác nhận thuần («ok» — đường xác nhận bản xem trước) ⇒ cờ statementBatchStale trên sự kiện.
            const cancelText = content.normalize('NFD').replace(/\p{M}/gu, '').replace(/[đĐ]/g, 'd');
            const batchStale = botQuoted !== null && !batchCode && !isStatementConfirmation(content) &&
              /(?:\b(?:huy|xoa|bo|hoan tac)\b|\bBK-[A-Z0-9]{6}\b)/i.test(cancelText);
            const context = quoted && !forwarded && !target && !batchCode && !consentCandidate &&
              !isStatementConfirmation(content) ? quotedContext(entry, own(data, 'quote')) : null;
            const text = referenced && !album && !cached && !batchCode ? forwardedNote(content, sourceRef) : clipBody(messageBody(content), 8192);
            // Only a fresh, plain DM from this peer can approve a pending deposit. The model never attests consent.
            const confirmation = text.trim().normalize('NFC');
            const consent = /^Xác nhận cọc [0-9A-F]{12} · [^\r\n]+$/u.test(confirmation) && confirmation.length <= 1600;
            if (!referenced && consent && confirmDeposit) {
              try {
                await confirmDeposit({ senderUid: channel.pairedUid, providerMessageId: messageId, sentAt, text: confirmation });
              } catch { fault('native_deposit_confirmation_unavailable'); }
              if (activeSource(channel) !== source) return true;
            }
            const admitted = journal.admit(id, { id, messageId, text, sentAt, senderUid: channel.pairedUid,
              digest: nativeDigest([messageId, sentAt, text]), status: 'queued' });
            if (admitted === 'duplicate') quiet(entry, seq);
            if (admitted === 'queued') {
              entry.arrivals.set(id, { seq, at: observedAt, directSource: referenced ? null : source.identity });
              bounded(entry.arrivals);
            }
            // B1: /new (hay /reset) mở phiên Hermes mới: ảnh gửi trước nó không bao giờ mang lệnh bảng kê nữa (nhóm đang chờ, nhóm đã
            // giao chưa ACK, nhóm vừa giao một mình, bằng chứng v3 đã ACK cho Trả lời).
            if (admitted === 'queued' && !referenced && /^\s*\/(?:new|reset)(?:\s|$)/i.test(content)) resetStatements(entry);
            if (admitted === 'queued' && album) album.statementReplyId = id;
            if (admitted === 'queued' && cached) entry.albumReplies.set(id, { target, source });
            if (admitted === 'queued' && miss) {
              entry.replyMisses.set(id, { reason: miss });
              if (entry.replyMisses.size > 64) entry.replyMisses.delete(entry.replyMisses.keys().next().value);
            }
            if (admitted === 'queued' && batchCode) { entry.batchReplies.set(id, batchCode); bounded(entry.batchReplies, 64); }
            if (admitted === 'queued' && batchStale) { entry.staleReplies.add(id); bounded(entry.staleReplies, 64); }
            if (admitted === 'queued' && quoted && !forwarded && !target && !batchCode && !consentCandidate && !isStatementConfirmation(content)) {
              entry.textReplies.set(id, { context: context || { unavailable: true }, source });
              bounded(entry.textReplies, 64);
            }
            if (admitted === 'queued' && consentCandidate) await confirmPreview(entry, source, { id, messageId, sentAt, content, observedAt }, consentCandidate);
          } else if (msgType === 'chat.voice' && channel.profile === 'owner' && transcribeOwnerVoice && !forwarded && !quoted) {
            await captureVoice(entry, { id, messageId, sentAt }, own(own(data, 'content'), 'href'), source, seq);
          } else if (kind === 'photo') {
            // Only the current attachment is eligible. An actual quote, or a
            // generic forward flag without a typed reference, is not enough.
            const copied = [3, '3'].includes(own(parsed(own(data, 'reference')), 'type')) &&
              !flagged(data, ['quote', 'decorLog']) && !flagged(event, QUOTES);
            capturePhoto(entry, data, { id, messageId, sentAt }, forwarded || quoted, sourceRef, source, seq, copied);
          }
          else if (kind === 'notice') captureNotice(entry, NOTICES.get(msgType), { id, messageId, sentAt }, seq, own(data, 'content'), source);
          // Stickers and unknown kinds are swallowed: still never CRM inbox.
          return true;
        } catch { onFault('native_capture_failed'); return true; } // Never leak a personal DM into CRM.
      },
    };
  }

  const activeSource = channel => {
    const source = attached.get(channel.accountId);
    return !closing && source?.ownUid === channel.ownUid && source.isActive() ? source : null;
  };
  // A human decision (sent or not_sent) recorded by the operator reconcile
  // command releases quarantine for NEW request IDs only when it matches every
  // unknown record of this channel exactly. Synchronous by design: no await may
  // separate this read from the durable admission that follows it. Never
  // releases while this process still awaits the provider for that record.
  const reconciled = ({ channel, pending }, unknown) => {
    if (!reconciliationFile || unknown.some(record => pending.has(record.id))) return false;
    let entries;
    try { ({ entries } = readNativeReconciliations(reconciliationFile)); }
    catch { onFault('native_reconciliation_unreadable'); return false; }
    return unknown.every(record => nativeReconciliationFor(entries, channel, record) !== null);
  };
  async function handleAssistant(entry, body) {
    const { channel, journal } = entry;
    const { messageId } = body;
    const turn = entry.assistantTurns.get(messageId);
    const isImage = body.operation?.action === 'image' || Object.hasOwn(body,'ticket');
    const current = () => !closing && !!turn && turn.source && turn.source === activeSource(channel) &&
      (!body.operation?.ref || entry.assistantTurns.get(messageId) === turn) &&
      now() - turn.at < 900000 && ['dispatch_unknown', 'accepted'].includes(journal.get('inbound', turn.id)?.status);
    const authorized = async () => {
      // An obsolete message must not invalidate a newer read on the same session.
      if (!current()) return false;
      if (managedChannel(channel)) {
        let bound = false;
        try { bound = await authorizeBinding(channel); }
        finally { if (!bound) assistant.clearPdfHints(entry, turn.source); }
        if (!bound) return false;
      }
      return current();
    };
    if (!(await authorized())) return { status: 'unavailable' };
    // A turn may deliver several distinct formats, never a second copy on a retry.
    if (isImage && !turn.prompt) return { status:'direct_image_request_required' };
    const operation = isImage ? {action:'image',prompt:turn.prompt} : body.operation;
    const requestId = 'doc_' + nativeDigest([channel.generation, messageId, operation]);
    const prior = journal.get('outbound', requestId);
    if (prior) return { status: prior.status };
    let result, commitRead;
    if (Object.hasOwn(body,'ticket')) {
      if (!turn.ticket || body.ticket !== turn.ticket) return {status:'unavailable'};
      delete turn.ticket;
      result = codexImage(body.png);
    } else {
      if (isImage && turn.requested) return {status:'already_requested'};
      if (isImage) turn.requested = true;
      result = await assistant.run(entry, turn.source, operation, current, commit => { commitRead = commit; });
      if (isImage && result.status === 'busy') turn.requested = false;
      if (isImage && result.status === 'image_not_configured' && await authorized()) {
        turn.ticket = randomBytes(24).toString('hex');
        return {status:'codex_image',ticket:turn.ticket,prompt:turn.prompt};
      }
    }
    if (!(await authorized())) {
      commitRead?.(false);
      return { status: 'unavailable' };
    }
    if (result.status !== 'ready') {
      if (commitRead && !commitRead()) return { status: 'file_expired' };
      return result;
    }
    const data = result.data;
    const filename = operation.action === 'image' ? 'minh-hoa.png' : operation.action === 'card' ? 'bao-cao.png' :
      (operation.title.normalize('NFD').replace(/[Đđ]/g,'d').replace(/[\u0300-\u036f]/g,'')
        .replace(/[^a-zA-Z0-9]+/g,'-').slice(0,60).replace(/^-|-$/g,'') || 'tai-lieu') + '.' + operation.format;
    const metadata = { totalSize: data.length, ...(result.width ? { width: result.width, height: result.height } : {}) };
    const receipt = await sendNative(entry, { text: '', requestId }, { current, commitRead, attachments: [{ data, filename, metadata }] });
    return { status: receipt.status, ...(receipt.status === 'sent' ? { filename } : {}) };
  }
  async function dispatch(entry, route, body, editing) {
    const { channel, journal } = entry;
    if (closing) return { status: 'unavailable' };
    if (route === '/v1/channel' && exact(body, [])) return { ...publicChannel(channel), connected: !!activeSource(channel) };
    if (body.generation !== channel.generation) throw new Error('generation_mismatch');
    if (route === '/v1/room-edit' && exact(body, ['generation','ticket','status','polygon','png'])) {
      const frame = entry.roomJob?.frame;
      if (!frame?.claimed || body.ticket !== frame.ticket || !frame.current() ||
          !['failed','edited','no_bed'].includes(body.status)) return { status: 'unavailable' };
      frame.finish(body);
      return { status: 'accepted' };
    }
    if (route === '/v1/assistant-image' && exact(body,['generation','accountId','messageId','ticket','png']) &&
        body.accountId === channel.accountId && nativeId(body.messageId) && typeof body.ticket === 'string') {
      return handleAssistant(entry,body);
    }
    if (route === '/v1/assistant' && exact(body, ['generation','accountId','messageId','operation']) &&
        body.accountId === channel.accountId && nativeId(body.messageId) && validOperation(body.operation)) {
      return handleAssistant(entry, body);
    }
    if (route === '/v1/receive' && (exact(body, ['generation']) || exact(body, ['generation', 'accept']) &&
        Array.isArray(body.accept) && body.accept.length <= ACCEPT.length &&
        new Set(body.accept).size === body.accept.length && body.accept.every(kind => ACCEPT.includes(kind)))) {
      // Handshake: only an adapter that declares a kind on this poll gets it.
      // A poll without `accept` (older adapter) can never take queued media.
      const declared = body.accept || [], until = now() + limits.acceptMs;
      entry.accept = { photo: declared.includes('photo') ? until : 0, notice: declared.includes('notice') ? until : 0 };
      discard(entry, item => declared.includes(item.notice ? 'notice' : 'photo'), 'native_media_not_accepted');
      if (!activeSource(channel)) return { status: 'unavailable' };
      // N3: an admitted «ok» awaiting its consent RPC (≤ 5 s) holds every later message behind it.
      entry.editUntil = ['1','busy'].includes(editing) && declared.includes('photo') ? until : 0;
      if (entry.consentPending.size) return { status: 'empty' };
      const frame = entry.roomJob?.frame;
      if (frame && !frame.current()) frame.finish(null);
      else if (frame && !frame.claimed && editing === '1' && entry.editUntil > now()) {
        if (managedChannel(channel) && !(await authorizeBinding(channel))) return { status: 'unavailable' };
        if (entry.roomJob?.frame !== frame || frame.claimed || !frame.current()) return { status: 'empty' };
        frame.claimed = true;
        return { status: 'room_edit', ...publicChannel(channel), ticket: frame.ticket,
          sha256: createHash('sha256').update(frame.bytes).digest('hex'), jpeg: frame.bytes.toString('base64') };
      }
      if (entry.roomJob) return { status: 'empty' };
      pruneAlbumReceipts(entry);
      if (managedChannel(channel) && (entry.items.length || journal.values('inbound').some(record => record.status === 'queued'))) {
        if (!(await authorizeBinding(channel)) || !activeSource(channel)) return { status: 'unavailable' };
      }
      if (entry.roomJob) return { status: 'empty' };
      sweep();
      const inbound = journal.values('inbound');
      const barrier = entry.voices.size ? inbound.findIndex(record => entry.voices.has(record.id)) : -1;
      const ready = barrier < 0 ? inbound : inbound.slice(0, barrier);
      const queued = ready.filter(record => record.status === 'queued');
      // Only typed gateway commands may overtake a voice note that is still being transcribed.
      if (barrier >= 0) queued.push(...inbound.slice(barrier).filter(record => record.status === 'queued' && command(record)));
      const [first, after] = entry.items;
      const item = barrier >= 0 && first?.startedAt >= inbound[barrier].sentAt ? null : first;
      let next = queued[0];
      // Đợt 3b: Trả lời vào tin kết quả bảng kê cũng vượt hàng, đi riêng một sự kiện chữ (mã đợt không nhập vào nhóm ảnh).
      const overtakes = record => command(record) || entry.albumReplies.has(record.id) || entry.confirmations.has(record.id) ||
        entry.batchReplies.has(record.id);
      // Đợt 3: tin chữ có ý lập phiếu chi theo bảng kê gõ TRƯỚC ảnh đợi ảnh (tối đa intentHoldMs khi chưa có ảnh nào) để đi
      // CÙNG một sự kiện. Đợt 2: khi nhóm ảnh đã tới trong intentWindowMs thì chữ và ảnh LUÔN đi chung, kể cả khi nhóm không đủ
      // tư cách (sự kiện mang mã lý do). Chỉ giữ khi MỌI tin đang chờ trước ảnh là chữ có ý (intentText). B2: tin vượt hàng
      // («ok», Trả lời, lệnh /…) đi TRƯỚC, không làm chữ có ý tách khỏi nhóm ảnh (không còn «chưa lập» rồi lại cấp lệnh); tin đó nằm
      // giữa chữ và ảnh theo thứ tự nhận thì sự kiện chung mang mã text_between (deliver, contiguous).
      const before = barrier >= 0 || !next ? [] : queued.filter(record => !item || record.sentAt < item.startedAt);
      // A single edit instruction just ahead of an album may wait the same
      // short interval. It is never remembered as a financial instruction.
      if (before.length === 1 && before[0] === next && queued.length === 1 && typedRoom(entry, next, activeSource(channel))) {
        const gap = (item?.photos?.[0].arrivedAt ?? now()) - entry.arrivals.get(next.id).at;
        if (!item && gap < limits.intentHoldMs && !followsRoom(entry, next, activeSource(channel))) return { status: 'empty' };
        if (item?.photos && !item.caption.length && gap >= 0 && gap <= limits.intentHoldMs && seqOf(entry, next) < item.photos[0].seq) {
          return ripe(item, true) ? deliver(entry, item, [], before) : { status: 'empty' };
        }
      }
      if (before.length && before.every(record => intentText(entry, record))) {
        const overtaking = queued.find(overtakes);
        if (overtaking) return deliverText(entry, overtaking);
        const latest = before.at(-1).sentAt;
        if (!item) {
          // Mục 3: nhóm ảnh vừa giao một mình ngay trước tin này ⇒ không giữ, tin đi ngay kèm lệnh cho đúng nhóm đó.
          // B6: giữ tính theo đồng hồ worker kể từ lúc worker nhận tin có ý cuối (lệch đồng hồ Zalo không kéo dài thời gian giữ);
          // tin nhận trước khi worker khởi động lại không còn mốc ⇒ không giữ.
          const arrived = entry.arrivals.get(before.at(-1).id)?.at;
          if (!photosBefore(entry, next, activeSource(channel)) && Number.isFinite(arrived) && now() - arrived < limits.intentHoldMs)
            return { status: 'empty' };
        } else if (!item.notice && item.startedAt - latest <= limits.intentWindowMs) {
          const following = queued.filter(record => record.sentAt >= item.startedAt && !(record.sentAt >= after?.startedAt));
          // The typed command already came first: the group only needs to settle, not the 30-second command wait.
          if (!ripe(item, true)) return { status: 'empty' };
          const texts = photoTexts(entry, following);
          return deliver(entry, item, texts, before, texts.length < following.length);
        }
      }
      if (item && !(next?.sentAt < item.startedAt)) {
        next = queued.find(overtakes);
        if (!next) {
          // Text typed after a photo joins its event; the text stays durable in
          // the journal while the group settles. A typed command that already went alone (intent remembered)
          // means the group only needs to settle, not the 30-second command wait.
          const following = queued.filter(record => record.sentAt >= item.startedAt && !(record.sentAt >= after?.startedAt));
          const texts = item.notice ? [] : photoTexts(entry, following);
          return ripe(item, following.length > 0 || !!after || !!awaitedBy(entry, item))
            ? deliver(entry, item, texts, [], texts.length < following.length) : { status: 'empty' };
        }
      }
      if (!next) return { status: 'empty' };
      return deliverText(entry, next);
    }
    if (route === '/v1/media' && exact(body, ['generation', 'eventId', 'index']) &&
        Number.isInteger(body.index) && body.index >= 0 && body.index < limits.photosPerEvent) {
      // Only a delivered, unacknowledged group of this channel, for a bounded time.
      if (managedChannel(channel) && !(await authorizeBinding(channel))) throw new MediaUnavailable();
      const group = typeof body.eventId === 'string' ? entry.delivered.get(body.eventId) : undefined;
      const photo = group && now() - group.dispatchedAt <= limits.deliveredMs ? group.item.photos?.[body.index] : null;
      if (!photo?.bytes) throw new MediaUnavailable();
      return { [BINARY]: photo };
    }
    if (route === '/v1/ack' && (exact(body, ['generation', 'eventId', 'status']) ||
        exact(body, ['generation', 'eventId', 'status','statementPhotoRefs']) && statementPhotoCount(body.statementPhotoRefs) &&
        body.statementPhotoRefs.every(validPhotoRef)) &&
        ['accepted', 'rejected', 'dispatch_unknown'].includes(body.status)) {
      const event = journal.get('inbound', body.eventId);
      if (!event || event.status === 'queued') throw new Error('event_not_dispatched');
      // A claim stamps all its records with one dispatchedAt no other claim has, so
      // the whole media group closes even after byte expiry or a worker restart.
      const members = event.status !== 'dispatch_unknown' ? [event] : journal.values('inbound')
        .filter(record => record.status === 'dispatch_unknown' && record.dispatchedAt === event.dispatchedAt);
      // After admission the text lives in Hermes' own profile; keep only the tombstone here.
      const group = entry.delivered.get(event.id);
      const manifest = body.status === 'accepted' && group?.statementAlbum && body.statementPhotoRefs ?
        encodeStatementAlbum(group.item.photos, body.statementPhotoRefs) : null;
      journal.updateMany('inbound', members.map(({ text: previous, ...receipt }) => {
        const next = { ...receipt, status: body.status, acknowledgedAt: now() };
        const kept = receipt.id === event.id && manifest ? manifest : body.status === 'accepted' && decodeStatementAlbum({ ...receipt, text: previous }) ? previous : null;
        return kept ? { ...next, text: kept, digest: nativeDigest([receipt.messageId, receipt.sentAt, kept]) } : next;
      }));
      if (group) {
        entry.delivered.delete(event.id);
        if (group.keepRoom && body.status === 'accepted' && now() - group.item.lastAt <= roomTTL &&
            entry.lastPhotos?.target.messageId === event.messageId && !entry.items.some(item => item.photos)) {
          forgetRoom(entry);
          entry.room = group.item;
        } else release(group.item);
      }
      return { status: body.status };
    }
    if (route === '/v1/send' && exact(body, ['generation', 'requestId', 'text']) &&
        nativeId(body.requestId) && validText(body.text, 32768)) {
      return sendNative(entry, body);
    }
    throw new Error('invalid_native_request');
  }
  // Local renderers or a validated single-use image ticket. No paths or recipient supplied by the model.
  async function sendNative(entry, body, room = null) {
      const { channel, journal, pending } = entry;
      const allowed = !managedChannel(channel) || await authorizeBinding(channel);
      if (!allowed || (room && !room.current())) {
        room?.commitRead?.(false);
        return { status: 'unavailable' };
      }
      // The PDF can expire or be replaced during the last binding check.
      // Reject it before recording any possible delivery in the journal.
      if (room?.commitRead && !room.commitRead()) return { status: 'file_expired' };
      const digest = room?.attachments ? nativeDigest(['room', body.requestId, room.attachments.map(a => a.filename)]) : nativeDigest(body.text);
      const prior = journal.get('outbound', body.requestId);
      if (prior) {
        if (prior.digest !== digest) throw new Error('request_id_conflict');
        return { status: prior.status, messageId: prior.messageId || null };
      }
      const outbound = journal.values('outbound');
      // Upstream callers can retry with a new ID AND transformed text (cron
      // live -> standalone). Without a stable delivery identity, any unresolved
      // provider effect quarantines this channel, including across restart,
      // until a human reconciles every such record. The unknown record itself
      // stays outcome_unknown and is never resent. This check and the durable
      // admission below contain no await.
      const unknown = outbound.filter(record => record.status === 'outcome_unknown');
      if (unknown.length && !reconciled(entry, unknown)) return { status: 'outcome_unknown' };
      if (outbound.length >= 100000) throw new Error('native_journal_capacity');
      const source = activeSource(channel);
      if (!source) return { status: 'unavailable' };
      if (providers.size >= maxProviderPending) return { status: 'busy' };
      const record = { id: body.requestId, digest, status: 'outcome_unknown', startedAt: now() };
      journal.update('outbound', body.requestId, record);
      if (activeSource(channel) !== source) return { status: 'outcome_unknown' };
      // Đợt 3: a statement preview carries the server's confirmation line (exactly one); recorded after a real receipt.
      const previewLine = source.recordStatementPreview ? statementPreviewLine(body.text) : null;
      // Đợt 3b: tin kết quả bảng kê có dòng mã đợt ở DÒNG CUỐI ⇒ ghi bền mã đợt gắn với id tin thật sau khi có biên nhận.
      const batchCode = statementBatchLine(body.text);
      let timer;
      try {
        const provider = Promise.resolve().then(() => {
          if (activeSource(channel) !== source || (room && !room.current())) throw new Error('native_session_changed');
          return source.api.sendMessage(room?.attachments ? { msg: '', attachments: room.attachments } : { msg: body.text }, channel.pairedUid, 0);
        }).then(result => {
          const messageId = room?.attachments ? roomReceipt(result, room.attachments.length) : nativeTextReceipt(result);
          // Unrecognized receipt stays outcome_unknown; the operator sees only a
          // redacted shape (key names and kinds), never text or IDs.
          if (!messageId) { fault(`native_receipt_unrecognized ${describeReceiptShape(result)}`); return { status: 'outcome_unknown' }; }
          // Persist terminal proof even when the HTTP observation timed out.
          // Slot release and shutdown drain wait for this write as well.
          try { journal.update('outbound', body.requestId, { ...record, status: 'sent', messageId, finishedAt: now() }); }
          catch (error) { fault('native_receipt_unrecordable'); throw error; }
          if (previewLine) recordPreview(entry, source, previewLine, String(messageId), record.startedAt);
          if (batchCode) recordStatementBatch(entry, String(messageId), record.startedAt, batchCode);
          return { status: 'sent', messageId };
        });
        providers.add(provider); pending.add(body.requestId);
        // Observation timeout does not release this admission slot, ownership
        // or the in-process hold on reconciliation release for this record.
        const settle = () => { providers.delete(provider); pending.delete(body.requestId); };
        provider.then(settle, settle);
        return await Promise.race([
          provider,
          new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('provider_timeout')), providerTimeoutMs); }),
        ]);
      } catch { return { status: 'outcome_unknown' }; }
      finally { clearTimeout(timer); }
  }

  const server = http.createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json'); res.setHeader('Cache-Control', 'no-store');
    if (closing || requests >= 32) { res.writeHead(503); res.end('{"error":"native_busy"}'); return; }
    requests++;
    try {
      if (req.method !== 'POST' || req.headers.origin || !/^127\.0\.0\.1:\d+$/.test(req.headers.host || '')) throw new Error('invalid_request');
      const supplied = Buffer.from(String(req.headers.authorization || '').replace(/^Bearer /, ''));
      const entry = channels.find(({ channel }) => supplied.length === Buffer.byteLength(channel.token) &&
        timingSafeEqual(supplied, Buffer.from(channel.token)));
      if (!entry) { res.writeHead(401); res.end('{"error":"unauthorized"}'); return; }
      const parts = []; let length = 0;
      // A 32 KiB text may expand six-fold when JSON-escaped. Decode once after
      // framing so a UTF-8 character split across TCP chunks stays intact.
      for await (const part of req) {
        length += part.length;
        if (length > (['/v1/assistant-image','/v1/room-edit'].includes(req.url) ? 11200000 : 200000)) throw new Error('body_too_large');
        parts.push(part);
      }
      const raw = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts));
      const body = JSON.parse(raw || '{}');
      if (!body || Array.isArray(body) || typeof body !== 'object') throw new Error('invalid_request');
      const result = await dispatch(entry, req.url, body, req.headers['x-room-edit']);
      if (req.url === '/v1/receive' && result?.status === 'message' && result.event) {
        const { id, messageId } = result.event;
        entry.assistantTurns.set(messageId, { id, at: now(), source: activeSource(entry.channel), prompt:imageCommand(result.event) });
        bounded(entry.assistantTurns, 64);
      }
      const photo = result?.[BINARY];
      if (photo) {
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader('X-Media-Type', photo.mime); res.setHeader('X-Media-Sha256', photo.sha256);
        res.setHeader('Content-Length', photo.bytes.length);
        res.writeHead(200); res.end(photo.bytes); return;
      }
      res.writeHead(200); res.end(JSON.stringify(result));
    } catch (error) {
      const missing = error instanceof MediaUnavailable;
      const rejected = error instanceof SyntaxError || error?.code === 'ERR_ENCODING_INVALID_ENCODED_DATA' ||
        CLIENT_ERRORS.has(error?.message);
      if (!res.headersSent) res.writeHead(missing ? 404 : rejected ? 400 : 503);
      res.end(missing ? '{"error":"media_unavailable"}' : rejected ? '{"error":"native_request_rejected"}' : '{"error":"native_unavailable"}');
    } finally { requests--; }
  });
  server.requestTimeout = 65000; server.headersTimeout = 10000;
  server.maxConnections = 64;
  const bridge = {
    attach, isPrivateThread,
    async listen(port = config.listenPort) {
      await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
      return `http://127.0.0.1:${server.address().port}`;
    },
    close() {
      if (!closing) {
        attached.clear();
        clearInterval(sweeper);
        for (const entry of channels) {
          assistant.clearPdfHints(entry);
          resetRoom(entry);
          entry.items.forEach(release); entry.items = [];
          for (const { item } of entry.delivered.values()) release(item);
          entry.delivered.clear();
        }
        closing = (async () => {
          await new Promise(resolve => server.close(resolve));
          await Promise.allSettled(channels.map(entry => entry.roomJob?.promise));
          await Promise.allSettled([...providers]);
          if (nativeBridge === bridge) nativeBridge = null;
        })();
      }
      return closing;
    },
  };
  return bridge;
}

let nativeBridge = null;
export const getNativeBridge = () => nativeBridge;
export async function startNativeBridge({ onFault } = {}) {
  const configFile = process.env.HERMES_ZALO_NATIVE_CONFIG;
  const config = readNativeConfig(configFile);
  if (!config) return null;
  if (nativeBridge) throw new Error('native_bridge_already_started');
  // The operator ledger beside this exact config is re-read before each new
  // send on a quarantined channel; no restart is needed after reconcile.
  const bridge = createNativeBridge({ config, onFault, transcribeOwnerVoice: ownerVoiceTranscriber(process.env),
    authorizeBinding: channel => bindingAllowed(configFile, channel), reconciliationFile: nativeReconciliationFile(configFile) });
  await bridge.listen(); nativeBridge = bridge;
  return bridge;
}
