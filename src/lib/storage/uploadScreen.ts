// Các ảnh tải đồng thời chia sẻ một yêu cầu giữ sáng. iOS có thể thu hồi
// khi tab ẩn hoặc pin yếu. Việc giữ sáng không được chặn đường truyền.
let users = 0;
let requesting = false;
let held: WakeLockSentinel | undefined;

function release() {
  const lock = held;
  held = undefined;
  if (lock) void lock.release().catch(() => { /* Hệ điều hành có thể đã nhả khoá khi tab bị ẩn. */ });
}

function sync() {
  if (!users || document.visibilityState !== 'visible') { release(); return; }
  if (requesting || held) return;
  requesting = true;
  void (async () => {
    try {
      const lock = await navigator.wakeLock.request('screen');
      if (!users || document.visibilityState !== 'visible') { await lock.release(); return; }
      held = lock;
      lock.addEventListener('release', () => {
        if (held === lock) held = undefined;
      }, { once: true });
    } catch {
      // Thiết bị không hỗ trợ hoặc từ chối. Thử lại khi người dùng quay lại trang.
    } finally {
      requesting = false;
    }
  })();
}

export function holdUploadScreen() {
  if (typeof document === 'undefined' || typeof navigator === 'undefined' || !navigator.wakeLock) return () => {};
  if (++users === 1) {
    document.addEventListener('visibilitychange', sync);
    window.addEventListener('pageshow', sync);
  }
  sync();
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (--users) return;
    document.removeEventListener('visibilitychange', sync);
    window.removeEventListener('pageshow', sync);
    release();
  };
}
