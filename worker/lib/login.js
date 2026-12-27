// =============================================================
// login.js — đăng nhập QR, re-login từ phiên mã hoá, backoff, xử lý kick.
//
// Máy trạng thái re-login (bài học WEB2 §5.5 + §13.3):
//   • Rớt mạng/1006 → backoff [5s,15s,30s,60s,120s], tối đa 10 lần → gaveUp
//     (chờ người bấm "Đăng nhập lại").
//   • Bị KICK (close 3000/3003 = nick đang mở Zalo Web nơi khác): đếm
//     consecutiveKicks; <4 → thử lại sau 30s; ≥4 → nghỉ 10 phút (đấu phiên
//     vô hạn chỉ làm cả hai bên cùng chết).
//   • WRONG_ACCOUNT: uid sau login KHÁC uid đã gắn với slot → KHÔNG attach,
//     KHÔNG ghi đè file phiên (chặn gắn nhầm nick của người khác vào slot).
// =============================================================
import { Zalo } from 'zca-js';
import QRCode from 'qrcode';
import { sb, log, sessions, loggingIn, reloginState, uaFor } from './ctx.js';
import { saveSession, loadSession } from './session-store.js';
import { attachSession } from './inbound.js';
import { wakeSessionJobs } from './queue-session.js';
import { isCurrentLogin, stopAccountSession } from './session-lifecycle.js';
import { isLeaseActive } from './lease.js';

const BACKOFF_MS = [5000, 15000, 30000, 60000, 120000];
const MAX_RECONNECT_ATTEMPTS = 10;
const KICK_CODES = new Set([3000, 3003]);
const KICK_RECONNECT_MS = 30_000;
const KICK_CAP = 4;
const KICK_COOLDOWN_MS = 10 * 60_000;
const RECONNECT_COOLDOWN_MS = 3000; // chờ WS cũ đóng hẳn — tránh tự-kick

async function connectionError(id, last_error) {
  if (!isLeaseActive()) return;
  const { error } = await sb.from('zalo_accounts').update({ status: 'error', last_error, updated_at: new Date().toISOString() })
    .eq('id', id).in('status', ['connected', 'error']);
  if (error) log('connectionError', id, error.message);
}

function stateOf(id) {
  if (!reloginState.has(id)) reloginState.set(id, { attempts: 0, nextAt: 0, kicks: 0, gaveUp: false });
  return reloginState.get(id);
}
export function resetReloginState(id) {
  reloginState.set(id, { attempts: 0, nextAt: 0, kicks: 0, gaveUp: false });
}

// Gọi khi listener báo closed/error. Quyết định lịch thử lại.
export function noteDisconnect(accountId, code) {
  stopAccountSession(accountId, sessions);
  const st = stateOf(accountId);
  if (KICK_CODES.has(Number(code))) {
    st.kicks += 1;
    if (st.kicks >= KICK_CAP) {
      st.nextAt = Date.now() + KICK_COOLDOWN_MS;
      connectionError(accountId, 'Bị đá phiên liên tục (nick đang mở Zalo Web nơi khác?) — tạm nghỉ 10 phút rồi tự thử lại.');
      log('kick cap', accountId, '→ nghỉ 10 phút');
    } else {
      st.nextAt = Date.now() + KICK_RECONNECT_MS;
      connectionError(accountId, `Bị đá phiên (lần ${st.kicks}) — tự kết nối lại sau 30s.`);
      log('kicked', accountId, 'lần', st.kicks);
    }
    return;
  }
  st.attempts += 1;
  if (st.attempts > MAX_RECONNECT_ATTEMPTS) {
    st.gaveUp = true;
    connectionError(accountId, 'Mất kết nối quá 10 lần liên tiếp — bấm "Đăng nhập lại" để nối lại.');
    log('gave up relogin', accountId);
    return;
  }
  const delay = BACKOFF_MS[Math.min(st.attempts - 1, BACKOFF_MS.length - 1)];
  st.nextAt = Date.now() + delay;
  log('mất kết nối', accountId, 'code', code, '→ thử lại sau', delay / 1000, 's (lần', st.attempts + ')');
}

// Tick hỏi: account này giờ có nên thử re-login không?
export function shouldRelogin(accountId) {
  if (sessions.has(accountId) || loggingIn.has(accountId)) return false;
  const st = stateOf(accountId);
  if (st.gaveUp) return false;
  return Date.now() >= st.nextAt;
}

// Sau khi login OK: lưu phiên MỚI (cookie xoay theo mỗi login) + reset counters.
async function afterLogin(account, api, { viaQR = false } = {}) {
  const id = account.id;
  const { data: latest, error: latestError } = await sb.from('zalo_accounts')
    .select('id, organization_id, user_id, zalo_uid, status, login_requested_at').eq('id', id).maybeSingle();
  if (!isLeaseActive() || latestError || !isCurrentLogin(account, latest, viaQR) || latest.user_id !== account.user_id) {
    try { api.listener?.stop?.(); } catch { /* cancelled login */ }
    log('bỏ phiên đăng nhập đã bị huỷ/thay thế', id);
    return null;
  }
  const currentUid = latest.zalo_uid ?? null;
  let uid = '';
  try { uid = String((await api.getOwnId?.()) || '').trim(); } catch { /* */ }

  // Quét lại QR cũng phải đúng nick. Kiểm cả phiên đã lưu lẫn UID hiện tại trên CRM.
  if (!uid || [account.zalo_uid, currentUid].some(value => value && String(value).trim() !== uid)) {
    try { api.listener?.stop?.(); } catch { /* từ chối phiên */ }
    const changed = await updateLoginAccount(account, {
      status: 'error', qr_data: null, qr_expires_at: null,
      last_error: uid ? 'WRONG_ACCOUNT: Hãy quét lại bằng đúng tài khoản Zalo đã kết nối.'
        : 'Không xác minh được tài khoản Zalo. Hãy kết nối lại.',
    }, viaQR, currentUid);
    if (changed) stateOf(id).gaveUp = true;
    log(uid ? 'WRONG_ACCOUNT' : 'MISSING_ACCOUNT', id);
    return null;
  }

  let name = account.name, avatar = null;
  try {
    const info = await api.fetchAccountInfo?.();
    const p = info?.profile || info;
    name = p?.displayName || p?.zaloName || name;
    avatar = p?.avatar || null;
  } catch { /* */ }

  const savedAt = Date.now();
  const attached = await updateLoginAccount(account, {
    status: 'connected', qr_data: null, qr_expires_at: null, last_error: null,
    name, zalo_uid: uid, ...(avatar ? { avatar_url: avatar } : {}),
  }, viaQR, currentUid);
  if (!attached || !isLeaseActive()) {
    try { api.listener?.stop?.(); } catch { /* user disconnected meanwhile */ }
    return null;
  }
  try {
    const ctx = api.getContext?.();
    if (ctx) {
      const cookie = ctx.cookie && typeof ctx.cookie.toJSON === 'function' ? ctx.cookie.toJSON() : ctx.cookie;
      saveSession(id, {
        creds: { imei: ctx.imei, userAgent: ctx.userAgent, cookie },
        savedAt,
        expectedUid: uid,
      });
    }
  } catch (e) { log('save ctx error', e.message); }

  await attachSession(id, account.user_id, api, {
    onClosed: (code) => noteDisconnect(id, code),
    sessionSavedAt: savedAt,
    loginRequestedAt: account.login_requested_at || null,
  });
  resetReloginState(id);
  // A queue outage must not turn a successful provider login into a login error.
  try {
    if (isLeaseActive() && sessions.get(id)?.api === api) {
      const { error } = await wakeSessionJobs(sb, id, account.organization_id);
      if (error) log('wake queue', id, error.message);
    }
  } catch (error) { log('wake queue', id, error.message); }
  return api;
}

// Conditional write: a delayed QR/login callback cannot undo a user's latest
// disconnect or a newer connection request.
async function updateLoginAccount(account, patch, viaQR = false, currentUid) {
  if (!isLeaseActive()) return false;
  let query = sb.from('zalo_accounts').update({ ...patch, updated_at: new Date().toISOString() })
    .eq('id', account.id).eq('organization_id', account.organization_id).eq('user_id', account.user_id)
    .in('status', viaQR ? ['connecting', 'waiting_scan'] : ['connected', 'error']);
  if (currentUid !== undefined) query = currentUid === null ? query.is('zalo_uid', null) : query.eq('zalo_uid', currentUid);
  query = account.login_requested_at
    ? query.eq('login_requested_at', account.login_requested_at)
    : query.is('login_requested_at', null);
  const { data, error } = await query.select('id');
  if (error) log('updateLoginAccount', account.id, error.message);
  return !error && !!data?.length;
}

// ── Đăng nhập QR cho account đang 'connecting' ──
export async function startLoginQR(account) {
  const id = account.id;
  if (!isLeaseActive() || loggingIn.has(id) || sessions.has(id)) return;
  loggingIn.add(id);
  log('loginQR start', id);

  const ua = account.meta?.userAgent || uaFor(id);
  // selfListen: true → listener phát cả tin MÌNH gửi từ thiết bị khác.
  const zalo = new Zalo({ selfListen: true, logging: false });
  try {
    const api = await zalo.loginQR({ userAgent: ua }, async (ev) => {
      const t = String(ev?.type ?? '');
      const d = ev?.data || {};
      const img = d.image || d.qrCode || d.content?.image;
      const codeStr = d.code || d.url || d.content?.code;
      if (img || (/qr/i.test(t) && codeStr)) {
        let dataUrl = null;
        if (img) dataUrl = String(img).startsWith('data:') ? img : `data:image/png;base64,${img}`;
        else if (codeStr) dataUrl = await QRCode.toDataURL(String(codeStr));
        if (dataUrl) {
          await updateLoginAccount(account, { status: 'waiting_scan', qr_data: dataUrl, qr_expires_at: new Date(Date.now() + 4 * 60000).toISOString() }, true);
          log('QR ready', id);
        }
      }
    });
    await updateLoginAccount(account, { meta: { ...(account.meta || {}), userAgent: ua } }, true);
    if (await afterLogin(account, api, { viaQR: true })) log('connected (QR)', id);
  } catch (e) {
    log('loginQR error', id, e?.message || e);
    await updateLoginAccount(account, { status: 'error', qr_data: null, last_error: String(e?.message || e).slice(0, 300) }, true);
  } finally {
    loggingIn.delete(id);
  }
}

// ── Re-login từ phiên đã lưu (boot / rớt mạng / proactive) ──
export async function tryRelogin(account) {
  const id = account.id;
  if (!isLeaseActive() || sessions.has(id) || loggingIn.has(id)) return;
  const payload = loadSession(id);
  if (!payload) {
    // Máy này chưa từng đăng nhập nick này, vd vừa chuyển worker sang VPS mới. Để
    // nguyên 'connected' thì web hiện chấm xanh dù không ai giữ phiên: báo thật, một lần.
    if (account.status === 'connected') {
      stateOf(id).gaveUp = true;
      // loadSession trả null cả khi không đọc được file (EACCES…), nên câu này nói cả hai khả năng.
      await updateLoginAccount(account, { status: 'error', last_error: 'Máy chạy worker chưa có (hoặc không đọc được) phiên của tài khoản này — bấm "Kết nối lại" để quét QR.' });
      log('chưa có phiên trên máy này', id);
    }
    return;
  }
  if (payload.corrupt) {
    // FAIL-CLOSED: không giải mã được (đổi key / hỏng file) — không đoán.
    stateOf(id).gaveUp = true;
    await updateLoginAccount(account, { status: 'error', last_error: 'Không giải mã được phiên đã lưu — kiểm tra ZALO_SESSION_KEY hoặc bấm "Đăng nhập lại".' });
    return;
  }
  loggingIn.add(id);
  try {
    await new Promise((r) => setTimeout(r, RECONNECT_COOLDOWN_MS));
    if (!isLeaseActive()) return;
    const zalo = new Zalo({ selfListen: true, logging: false });
    const api = await zalo.login(payload.creds);
    // File đi cùng cookie. afterLogin đối chiếu thêm UID mới đọc trong DB.
    const acc = { ...account, zalo_uid: payload.expectedUid || account.zalo_uid };
    const ok = await afterLogin(acc, api);
    if (ok) log('re-login ok', id);
  } catch (e) {
    log('re-login fail', id, e?.message || e);
    noteDisconnect(id, 1006);
    // Cookie hết hạn thật sự thì mọi lần thử đều fail → sau MAX attempts sẽ
    // gaveUp với hướng dẫn quét QR lại.
    await updateLoginAccount(account, { status: 'error', last_error: 'Phiên Zalo lỗi/hết hạn — đang tự thử lại; nếu không được hãy bấm "Đăng nhập lại" để quét QR.' });
  } finally { loggingIn.delete(id); }
}
