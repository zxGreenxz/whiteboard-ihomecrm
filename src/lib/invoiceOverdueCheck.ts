import { browserLocalStorage, browserSessionStorage } from "./accountBrowserState";

const TTL = 10 * 60_000;
const checking = new Set<string>();

function fresh(storage: Storage | null, key: string, calendar: Intl.DateTimeFormat) {
  try {
    const timestamp = Number(storage?.getItem(key));
    const now = Date.now();
    const age = now - timestamp;
    return timestamp > 0 && age >= 0 && age < TTL && calendar.format(timestamp) === calendar.format(now);
  } catch {
    return false;
  }
}

/** Chặn lần mở trùng trong tab và dùng Web Locks khi hai tab cùng mở.
 * localStorage chỉ chia sẻ mốc thành công theo tài khoản và công ty,
 * không lưu kết quả hay thông tin hoá đơn. */
export async function checkOverdueOnce(
  actorId: string,
  organizationId: string,
  sweep: (today: string | null) => Promise<number>,
  timeZone: string | null = "Asia/Ho_Chi_Minh",
): Promise<number> {
  if (!actorId || !organizationId) throw new Error("Chưa xác định tài khoản và công ty.");
  const key = `invoices:overdue-checked-at:${actorId}:${organizationId}`;
  const check = async (day: string | null) => {
    const count = await sweep(day);
    if (!Number.isSafeInteger(count) || count < 0) throw new Error("Chưa xác nhận được số hoá đơn quá hạn.");
    return count;
  };
  // RPC tự xác định ngày. Thiếu múi giờ chỉ tắt mốc 10 phút và nhánh dự phòng.
  if (!timeZone) return check(null);
  let calendar: Intl.DateTimeFormat;
  try {
    calendar = new Intl.DateTimeFormat("en-CA", {
      timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    });
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return check(null);
  }
  const session = browserSessionStorage();
  const pendingKey = `${key}:${calendar.format(Date.now())}`;
  if (checking.has(pendingKey) || fresh(session, key, calendar)) return 0;
  checking.add(pendingKey);
  const run = async () => {
    const shared = browserLocalStorage();
    if (fresh(shared, key, calendar)) return 0;
    const startedAt = Date.now();
    const day = calendar.format(startedAt);
    const parts = Object.fromEntries(calendar.formatToParts(startedAt).map(part => [part.type, part.value]));
    const count = await check(`${parts.year}-${parts.month}-${parts.day}`);
    const completedAt = Date.now();
    // Một lượt chạy qua nửa đêm không xác nhận được việc quét ngày mới.
    if (calendar.format(completedAt) !== day) return count;
    for (const storage of [session, shared]) {
      try {
        storage?.setItem(key, String(completedAt));
      } catch {
        // Bộ nhớ có thể bị chặn. Lần mở sau được phép kiểm lại.
      }
    }
    return count;
  };
  try {
    return await (typeof navigator !== "undefined" && navigator.locks
      ? navigator.locks.request(key, run)
      : run());
  } finally {
    checking.delete(pendingKey);
  }
}
