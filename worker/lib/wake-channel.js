// =============================================================
// wake-channel.js — database gọi worker khi có việc, thay cho hỏi mỗi 2 giây.
//
// Trigger zz_zalo_goi_worker_* (migration 20261222155125) phát tên loại việc vào
// kênh riêng tư `zalo-worker`: 'queue' = có tin tới hạn, 'accounts' = nick đổi.
// Lời gọi chỉ là tiếng chuông, mất nó thì chậm chứ không sai:
//   • nhịp báo còn sống 5 giây (lease.js) hỏi kèm việc tới hạn sớm nhất và dấu
//     vân tay danh sách nick → lời gọi rớt thì trễ nhất 5 giây;
//   • chưa nghe được kênh, hoặc nhịp trên chưa trả lời → hỏi mỗi 2 giây như cũ;
//   • kênh báo sống mà câm (3 nhịp liền thấy việc không ai gọi) → dựng lại kênh.
// =============================================================
export const WAKE_TOPIC = 'zalo-worker';
const ACCOUNTS_MAX_AGE_MS = 60 * 60_000;
const SILENT_LIMIT = 3;

// Tick có cần hỏi database không. Hạ cờ TRƯỚC khi đọc (start*): lời gọi tới giữa
// lúc đọc hay đang gửi dựng cờ lại, nên không mất.
export function createWorkFlags({ pollOnly = false, now = Date.now } = {}) {
  let listening = false, checked = false;
  let queue = true, accounts = true, again = false;
  let dueAt = Infinity, accountsAt = -Infinity, accountsRev, silent = 0;
  const polling = () => pollOnly || !listening || !checked;
  const needsQueue = () => polling() || queue || now() >= dueAt;
  const readAll = () => { queue = true; accounts = true; again = true; };
  return {
    polling,
    needsQueue,
    needsAccounts: () => polling() || accounts || now() - accountsAt >= ACCOUNTS_MAX_AGE_MS,
    startQueue() { queue = false; dueAt = Infinity; },
    startAccounts() { accounts = false; accountsAt = now(); },
    failQueue() { queue = true; },
    failAccounts() { accounts = true; },
    // Còn việc phải làm ngay (được gọi giữa chừng, hoặc vừa đọc đủ một lô).
    more() { again = true; queue = true; },
    takeAgain() { const value = again && !pollOnly; again = false; return value; },
    // Việc sớm nhất còn chờ: đã tới hạn mà chưa đi được → tick sau (2 giây) hỏi lại.
    nextDue(value) {
      if (!value) return;
      const at = Date.parse(value);
      if (at <= now()) queue = true;
      else dueAt = Math.min(dueAt, at);
    },
    call(kind) {
      silent = 0; again = true;
      if (kind === 'accounts') accounts = true; else queue = true;
    },
    // Mỗi lần nghe được (lại) đều đọc đủ một lượt SAU khi đã nghe.
    setListening(value) { listening = value; silent = 0; if (value) readAll(); },
    // state = kết quả nhịp còn sống; null = nhịp không kiểm được việc sót.
    // Trả true khi kênh có vẻ câm và cần dựng lại.
    check(state, busy) {
      if (!state) { checked = false; return false; }
      if (!checked) { checked = true; readAll(); }
      if (state.accounts_rev !== accountsRev) { accountsRev = state.accounts_rev; accounts = true; }
      const missed = !busy && !needsQueue() && Date.parse(state.queue_due_at) <= now();
      this.nextDue(state.queue_due_at);
      if (missed) silent += 1;
      return silent >= SILENT_LIMIT;
    },
  };
}

// Giữ một kênh nghe. Rớt kiểu gì cũng bỏ hẳn socket cũ rồi dựng cái mới; trong lúc
// đó onListening(false) đưa worker về cách hỏi 2 giây.
export function startWakeChannel({ client, onCall, onListening, log = () => {}, retryMs = 5_000, maxRetryMs = 60_000 }) {
  let channel = null, timer = null, stopped = false, delay = retryMs, down = false;

  async function open() {
    timer = null;
    try {
      await client.removeAllChannels();
      await client.realtime.setAuth(); // kênh riêng tư cần khoá trước khi join
      if (stopped) return;
      const mine = client.channel(WAKE_TOPIC, { config: { private: true } });
      channel = mine;
      mine.on('broadcast', { event: '*' }, message => { if (channel === mine) onCall(message.event); })
        .subscribe((status, error) => {
          if (channel !== mine) return;
          if (status !== 'SUBSCRIBED') { lost(`${status} ${error?.message || ''}`.trim()); return; }
          delay = retryMs; down = false;
          log('đang nghe database gọi việc');
          onListening(true);
        });
    } catch (error) { lost(error?.message || String(error)); }
  }

  function lost(reason) {
    channel = null;
    if (stopped || timer) return;
    if (!down) log('mất kênh gọi việc → tạm hỏi mỗi 2 giây:', reason);
    down = true;
    onListening(false);
    timer = setTimeout(open, delay);
    delay = Math.min(delay * 2, maxRetryMs);
  }

  void open();
  return {
    restart: lost,
    stop() {
      stopped = true; channel = null;
      clearTimeout(timer);
      void client.removeAllChannels().catch(() => {});
    },
  };
}
