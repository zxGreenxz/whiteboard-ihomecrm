// =============================================================
// Worker zca-js cho Chat Zalo (CRM iHomeCRM) — bootstrap.
//
// Vai trò: giữ phiên Zalo CÁ NHÂN (QR login), đọc hàng đợi gửi
// (zalo_send_queue) rồi gửi bằng zca-js, nghe tin đến rồi ghi vào
// zalo_messages. Web chỉ nói chuyện với Supabase; Realtime đẩy sang trình
// duyệt. Logic nằm trong lib/: ctx (state chung) · session-store (mã hoá
// phiên AES-256-GCM) · lease (đơn-instance) · login (QR/re-login/backoff/
// kick) · watchdog (keepalive + proactive re-login) · inbound (tin đến) ·
// wake-channel (database gọi khi có việc, thay cho hỏi mỗi 2 giây) ·
// media (gửi ảnh/file/voice/sticker) · queue (job dispatch).
//
// Chạy LOCAL trước để quét QR/test, rồi VPS (pm2, kill_timeout ≥15s).
// KHÔNG deploy lên Vercel. Xem ../docs/zalo/ZALO-WORKER-SETUP.md
//
// MULTI-ORG: mỗi công ty (organization) có account Zalo riêng; worker stamp
// organization_id vào MỌI dòng nó ghi (service-role bypass RLS nên kỷ luật
// nằm ở code + trigger autofill fail-closed phía DB). Muốn tách hẳn worker
// theo công ty → đặt WORKER_ORG_IDS="uuid1,uuid2" trong .env.
//
// ⚠️ zca-js là API Zalo cá nhân KHÔNG chính thức (rủi ro khoá nick) — dùng
// tài khoản phụ, KHÔNG mở Zalo Web nơi khác cùng nick.
// =============================================================
import {
  sb, log, sleep, POLL_MS, POLL_ONLY, ORG_FILTER,
  SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY,
  sessions, loggingIn, orgCache,
} from './lib/ctx.js';
import { sessionKeyReady } from './lib/session-store.js';
import { claimLease, heartbeatWithCheck, startLeaseHeartbeat, releaseLease, INSTANCE_ID, isLeaseActive } from './lib/lease.js';
import { refreshWorkZalo } from './lib/work-zalo.js';
import { startLoginQR, tryRelogin, shouldRelogin } from './lib/login.js';
import { watchdogTick, WATCHDOG_MS } from './lib/watchdog.js';
import { processJob, recoverInterruptedJobs } from './lib/queue.js';
import { tickTuDongHoa, AUTOMATION_MS } from './lib/automation.js';
import { reconcileAccountSessions, stopAccountSession } from './lib/session-lifecycle.js';
import { startNativeBridge } from './lib/hermes-native-bridge.js';
import { createShutdownPolicy } from './lib/shutdown-policy.js';
import { pollHistory } from './lib/phone-runner.js';
import { createWorkFlags, startWakeChannel } from './lib/wake-channel.js';
import { createPhotoWake } from './lib/photo-wake.js';
import { inboundHold } from './lib/inbound-hold.js';

// ── Fail-closed từ boot: thiếu credential/khoá là DỪNG, không chạy nửa vời ──
if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
  console.error('Thiếu SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY trong worker/.env');
  console.error('→ Điền SUPABASE_SERVICE_ROLE_KEY (Supabase ▸ Settings ▸ API ▸ service_role).');
  process.exit(1);
}
if (!sessionKeyReady()) {
  console.error('Thiếu hoặc sai ZALO_SESSION_KEY trong worker/.env (phải là 64 ký tự hex).');
  console.error('Phiên Zalo được mã hoá at-rest AES-256-GCM — worker TỪ CHỐI chạy không có khoá.');
  console.error('Sinh khoá: node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"');
  process.exit(1);
}

let ticking = false;
let shuttingDown = false;

// Cờ «có cần hỏi database không» — xem wake-channel.js.
const flags = createWorkFlags({ pollOnly: POLL_ONLY });
const JOB_BATCH = 10;
const jobGap = () => 700 + Math.floor(Math.random() * 800);
let accountRows = [];
let accountsSeq = 0;
let accountsApplied = 0;
let lastJobAt = -Infinity; // performance.now(): đồng hồ máy bị chỉnh lùi không làm hàng đợi ngủ dài

// Đọc danh sách nick rồi đóng phiên của nick không còn 'connected'. Tick và watchdog
// có thể cùng đọc: chỉ nhận lượt hỏi SAU cùng, lượt cũ về muộn thì bỏ.
async function loadAccounts() {
  const seq = ++accountsSeq;
  flags.startAccounts();
  try {
    let accQ = sb.from('zalo_accounts')
      .select('id, user_id, organization_id, name, status, meta, zalo_uid, login_requested_at')
      .eq('kind', 'personal');
    if (ORG_FILTER.length) accQ = accQ.in('organization_id', ORG_FILTER);
    const { data, error } = await accQ;
    // Dừng theo tín hiệu thì lease vẫn còn hiệu lực: không chặn ở đây là lượt đang chờ
    // query sẽ đăng nhập lại đúng các phiên shutdown vừa đóng.
    if (shuttingDown || seq < accountsApplied) return;
    if (error) throw new Error(`Không đọc được tài khoản: ${error.message}`);
    accountsApplied = seq;
    accountRows = data || [];
    reconcileAccountSessions(accountRows, sessions);
    for (const a of accountRows) orgCache.set(a.id, a.organization_id);
  } catch (error) { flags.failAccounts(); throw error; }
}

const wantsQR = (a) => a.status === 'connecting' || a.status === 'waiting_scan';

// accounts: luồng đăng nhập / re-login
async function tickAccounts() {
  // QR chỉ bắt đầu từ dòng VỪA ĐỌC: lượt quét trước vừa hỏng thì bản nhớ còn ghi
  // 'waiting_scan', đăng nhập theo nó là chiếm chỗ của lần bấm kế tiếp.
  if (flags.needsAccounts() || accountRows.some((a) => wantsQR(a) && !sessions.has(a.id) && !loggingIn.has(a.id))) {
    await loadAccounts();
    if (shuttingDown) return;
  }
  for (const a of accountRows) {
    pollHistory(a, () => shuttingDown);
    if (wantsQR(a)) {
      startLoginQR(a);
    } else if ((a.status === 'connected' || a.status === 'error')
               && !sessions.has(a.id) && shouldRelogin(a.id)) {
      // 'connected' mà không có phiên RAM = vừa boot / rớt âm thầm;
      // 'error' = máy trạng thái backoff/kick trong login.js quyết nhịp thử lại.
      // 'disconnected' là Ý NGƯỜI DÙNG — tuyệt đối không tự nối lại.
      tryRelogin(a);
    }
  }
}

const queued = (columns) => {
  const query = sb.from('zalo_send_queue').select(columns).eq('channel', 'personal').eq('status', 'queued');
  return ORG_FILTER.length ? query.in('organization_id', ORG_FILTER) : query;
};

// hàng đợi gửi — RẢI NHỊP giữa các job (chống Zalo coi broadcast là spam)
async function tickQueue() {
  if (!flags.needsQueue()) return;
  flags.startQueue();
  try {
    const { data, error } = await queued('id,user_id,organization_id,account_id,conversation_id,message_id,payload,attempts,last_error,created_at,not_before,hermes_group_dispatch_id')
      .or(`not_before.is.null,not_before.lte."${new Date().toISOString()}"`)
      .order('created_at', { ascending: true }).limit(JOB_BATCH);
    if (error) { flags.failQueue(); log('không đọc được hàng đợi:', error.message); return; }
    const jobs = data || [];
    // Được gọi là đọc ngay, nên khoảng nghỉ sau tin của lượt trước phải tự giữ.
    if (jobs.length && !POLL_ONLY) await sleep(Math.max(0, lastJobAt + jobGap() - performance.now()));
    for (let i = 0; i < jobs.length; i++) {
      if (shuttingDown) return;
      await processJob(jobs[i]);
      lastJobAt = performance.now();
      if (i < jobs.length - 1) await sleep(jobGap());
    }
    if (flags.polling()) return;
    if (jobs.length === JOB_BATCH) { flags.more(); return; }
    // Hết việc tới hạn → hẹn giờ theo việc sớm nhất. Việc tới hạn mà chưa đi được
    // (chờ tin phòng đứng trước) thì nextDue giữ cờ để tick sau hỏi lại.
    const next = await queued('not_before,created_at').order('not_before', { ascending: true, nullsFirst: true }).limit(1);
    if (next.error) { flags.failQueue(); log('không đọc được giờ hẹn kế tiếp:', next.error.message); return; }
    const row = next.data?.[0];
    if (row) flags.nextDue(row.not_before ?? row.created_at);
  } catch (error) { flags.failQueue(); throw error; }
}

async function tick() {
  if (ticking || shuttingDown) return;   // CHỐNG tick chồng nhau
  ticking = true;
  try {
    do {
      flags.takeAgain();
      await tickAccounts();
      if (shuttingDown) return;
      await tickQueue();
    } while (!shuttingDown && flags.takeAgain());
  } finally { ticking = false; }
}
const runTick = () => { tick().catch((e) => log('tick error', e.message)); };

let tickTimer = null;
let watchdogTimer = null;
let automationTimer = null;
let stopHeartbeat = null;
let nativeBridge = null;
let wakeChannel = null;

async function main() {
  log('Zalo worker khởi động →', SUPABASE_URL, '· instance', INSTANCE_ID.slice(0, 8));
  if (ORG_FILTER.length) log('chỉ phục vụ org:', ORG_FILTER.join(', '));

  // Giành lease trước khi làm bất cứ gì — instance cũ có 30s để nhả.
  for (let i = 0; ; i++) {
    if (await claimLease()) break;
    if (i === 0) log('lease đang thuộc instance khác — chờ nhả (tối đa ~35s)…');
    await sleep(5000);
    if (i > 12) { console.error('Không giành được lease sau 60s — kiểm tra instance khác còn sống?'); process.exit(1); }
  }
  log('đã giữ lease đơn-instance.');

  // Lời gọi rớt thì nhịp còn sống thấy việc sót: trễ nhất một nhịp (5 giây).
  const onState = (state, wasBusy) => {
    if (flags.check(state, wasBusy || ticking)) wakeChannel?.restart('kênh câm: có việc mà không lời gọi nào tới');
    // tickTimer có rồi mới chạy: lúc khởi động còn phải đối soát hàng đợi trước lượt đầu.
    // Đang hỏi mỗi 2 giây thì vòng tick tự lo.
    if (tickTimer && !flags.polling() && (flags.needsAccounts() || flags.needsQueue())) runTick();
  };
  stopHeartbeat = startLeaseHeartbeat({
    ...(POLL_ONLY ? {} : { heartbeat: () => {
      const wasBusy = ticking;
      return heartbeatWithCheck((state) => onState(state, wasBusy));
    } }),
    onLost: () => {
      log('không còn lease hợp lệ — dừng phiên rồi thoát để được dựng lại.');
      return shutdownPolicy.onLeaseLost();
    },
  });
  nativeBridge = await startNativeBridge({ onFault: code => log('native hermes', code) });
  await recoverInterruptedJobs();

  await tick();
  // Mất lease/nhận tín hiệu ngay trong lúc khởi động: shutdown đã clearInterval khi
  // ba nhịp dưới đây chưa tồn tại — dựng chúng lúc này là để lại handle không ai gỡ.
  if (shuttingDown) return;
  // Nhịp 2 giây vẫn chạy trong RAM: pollHistory, nhịp nối lại và QR sống nhờ nó. Nó chỉ
  // hỏi database khi cờ bảo.
  tickTimer = setInterval(runTick, POLL_MS);
  if (POLL_ONLY) log('ZALO_WORKER_POLL_ONLY: hỏi database mỗi 2 giây, không nghe gọi việc.');
  else {
    const wakePhotos = createPhotoWake({
      client: sb, instanceId: INSTANCE_ID, orgs: ORG_FILTER,
      active: () => !shuttingDown && isLeaseActive(), log,
    });
    wakeChannel = startWakeChannel({
      client: sb, log,
      onCall: (kind) => {
        if (kind === 'work-photo') return wakePhotos();
        if (kind === 'queue' || kind === 'accounts') { flags.call(kind); runTick(); }
      },
      onListening: (listening) => {
        flags.setListening(listening);
        if (listening) { runTick(); wakePhotos(); }
      },
    });
  }
  watchdogTimer = setInterval(async () => {
    try {
      if (flags.needsAccounts()) await loadAccounts();
      if (!shuttingDown) await watchdogTick(accountRows);
    } catch (e) { log('watchdog error', e?.message || e); }
  }, WATCHDOG_MS);

  // Tự động hoá chạy nhịp riêng (1 phút): lịch tính theo phút nên không cần bám
  // tick 2 giây, và một lượt broadcast có thể mất vài giây (render ảnh, upload)
  // — để nó chen vào tick gửi tin là làm chậm cả đường gửi thường.
  automationTimer = setInterval(() => {
    if (shuttingDown) return;
    for (const [id, session] of sessions) {
      const active = () => !shuttingDown && isLeaseActive() && sessions.get(id) === session;
      void refreshWorkZalo(sb, orgCache.get(id), id, session, active)
        .catch(() => log('Không đối chiếu được thẻ phòng Zalo, sẽ thử lại.'));
    }
    tickTuDongHoa(ORG_FILTER).catch((e) => log('automation error', e?.message || e));
  }, AUTOMATION_MS);
}

// Graceful shutdown (bài học WEB2 §13.22): đóng listener + nhả lease TRƯỚC khi
// thoát, để instance mới không phải "đấu" phiên với xác chết (kick 3000/3003).
// Hàm này chỉ DỌN; thoát lúc nào, mã nào do shutdownPolicy quyết (gọi đúng một lần).
async function shutdown({ reason, armDeadline }) {
  shuttingDown = true;
  log('shutting down…');
  clearInterval(tickTimer);
  clearInterval(watchdogTimer);
  clearInterval(automationTimer);
  wakeChannel?.stop();
  const unsavedInbound = inboundHold.flush(sessions);
  // Close listeners immediately so disconnect/shutdown cannot keep ingesting
  // events while an in-flight provider call is waiting for its response.
  for (const [id] of sessions) {
    stopAccountSession(id, sessions);
    log('stopped', id);
  }
  await nativeBridge?.close();
  // Đường tín hiệu: bước drain provider native ở trên được chờ không hạn (runbook
  // native); từ đây mọi bước phải xong trước hạn chót. Mất lease thì hạn chót đã
  // chạy từ đầu.
  armDeadline();
  // đợi job đang processing và tin đến đang lưu dở xong (tối đa 10s); mất lease thì không còn quyền lưu
  for (let i = 0; i < 20 && (ticking || (reason === 'signal' && unsavedInbound())); i++) await sleep(500);
  // Keep renewing ownership while native sends drain, even after their HTTP
  // observation timed out. Stop renewing only immediately before release.
  stopHeartbeat?.();
  await releaseLease();
  if (unsavedInbound()) log('tắt khi còn', unsavedInbound(), 'tin đến chưa lưu xong.');
}
const shutdownPolicy = createShutdownPolicy({ cleanup: shutdown, log });
process.on('SIGTERM', () => shutdownPolicy.onSignal('SIGTERM'));
process.on('SIGINT', () => shutdownPolicy.onSignal('SIGINT'));

main().catch((e) => { console.error('boot error', e); process.exit(1); });
