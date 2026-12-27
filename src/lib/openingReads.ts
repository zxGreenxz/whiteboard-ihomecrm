// =============================================================================
// openingReads — hai lần đọc LÚC MỞ APP được dùng lại cho nơi khác hỏi đúng thông tin đó ngay sau.
//
//   · profile    dòng hồ sơ của chính mình: chọn công ty, tuỳ chọn giao diện và hồ sơ (3 lệnh → 1);
//   · directory  danh bạ công ty, đã kèm cờ is_super do chính public.is_super_admin() trả (2 lệnh → 1).
//
// KHÔNG PHẢI CACHE: mỗi nơi chỉ được nhận MỘT lần, trong 30 giây, đúng người đang đăng nhập. Lần đọc sau (làm mới, ghi
// xong đọc lại) luôn hỏi server.
// =============================================================================
const TTL_MS = 30_000;

export interface OpeningRead<T> {
  remember: (userId: string, read: Promise<T>) => void;
  /** Lần đọc đang chạy hoặc vừa xong; null khi không có, đã nhận rồi, quá hạn hoặc khác người. */
  take: (userId: string | null, consumer: string) => Promise<T> | null;
  /**
   * Nhận lần đọc lúc mở app; chưa ai đọc thì tự đọc và để lại cho nơi sau (không phụ thuộc hook nào chạy trước). Chỉ lần
   * đọc ĐẦU TIÊN của mỗi người được để lại; từ đó về sau mỗi nơi tự hỏi server.
   */
  share: (userId: string, consumer: string, read: () => Promise<T>) => Promise<T>;
  /** Gọi trước khi ghi: không ai được nhận bản đọc trước lúc ghi. */
  forget: () => void;
}

export function createOpeningRead<T>(): OpeningRead<T> {
  let current: { userId: string; at: number; read: Promise<T>; taken: Set<string> } | null = null;
  let openedFor: string | null = null;
  const remember = (userId: string, read: Promise<T>, taken: string[] = []) => {
    const entry = { userId, at: Date.now(), read, taken: new Set(taken) };
    current = entry;
    read.catch(() => { if (current === entry) current = null; });
  };
  const take = (userId: string | null, consumer: string) => {
    if (!current || !userId || current.userId !== userId || current.taken.has(consumer)
      || Date.now() - current.at > TTL_MS) return null;
    current.taken.add(consumer);
    return current.read;
  };
  return {
    remember: (userId, read) => remember(userId, read),
    take,
    async share(userId, consumer, read) {
      const early = take(userId, consumer);
      if (early) {
        try { return await early; } catch { return read(); } // lần đọc chung hỏng: tự đọc, lỗi (nếu có) là của mình
      }
      const reading = read();
      if (openedFor !== userId) { openedFor = userId; remember(userId, reading, [consumer]); }
      return reading;
    },
    forget() { current = null; },
  };
}

/** Dòng `profiles` (mọi cột) của người đang đăng nhập. */
export const openingProfile = createOpeningRead<Record<string, unknown>>();
/** Gói `list_my_copilot_organizations_v1` nguyên trạng. */
export const openingDirectory = createOpeningRead<unknown>();
