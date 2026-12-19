import { holdUploadScreen } from '@/lib/storage/uploadScreen';
// =============================================================================
// resilientUpload — tải MỘT tệp lên Supabase Storage chịu được mạng điện thoại
// chập chờn (chủ chốt 03/10/2026, "làm sao upload nhanh nhất").
//
// storage-js tải bằng một lệnh fetch duy nhất: không báo %, không huỷ thật được,
// không tự tải lại. Mạng đứng giữa chừng là người dùng ngồi đủ hạn 20 giây rồi
// nhận lỗi và phải chọn lại ảnh — đúng hiện tượng "lúc nhanh lúc chậm, treo".
// Máy chủ thì không chậm: đo trên TEST 03/10/2026, ảnh 45 KB trung vị 232 ms.
//
// Ở đây gọi thẳng REST của Storage (cùng multipart với storage-js) để:
//   • báo % cho ô ảnh (xhr.upload.onprogress);
//   • nhận ra mạng đứng — chưa nối được, không nhích byte nào, hoặc gửi xong mà
//     chờ trả lời quá lâu — rồi huỷ THẬT lần đó và tải lại ngay;
//   • tải lại an toàn: giữ nguyên khoá, `x-upsert: false`. Lần trước thật ra đã
//     lên mà mất trả lời thì lần sau nhận 409 KeyAlreadyExists; hỏi lại cỡ tệp
//     trong kho, đúng cỡ là xong — không tạo bản trùng (đo trên TEST 03/10/2026).
//
// Đường "kiên nhẫn" (`patient`, 04/12/2026) cho ảnh giấy tờ gửi nguyên byte (hồ sơ tạm
// trú, CCCD). Đo log biên production 28/11–04/12/2026 (97 lượt tải ≥150 KB): đường gửi lên
// từ mạng di động tới Cloudflare Hong Kong có trung vị 117 KB/giây trên Viettel, và 1/10 số
// lượt chỉ còn ≤21 KB/giây (thấp nhất 10); máy chủ vẫn trả lời trong 0,2–0,6 giây. Tệp vài
// trăm KB tới vài MB vì thế gửi hàng chục giây mà KHÔNG hề đứng. Đường này:
//   • không cắt lần gửi nào còn nhích byte: khoảng lặng được phép nới theo chính nhịp
//     đã thấy của lần gửi đó (mạng càng chậm, hai lần báo byte càng xa nhau) và theo
//     thời gian lần đó đã gửi (đã gửi lâu thì chờ lâu hơn rồi mới bỏ để gửi lại từ 0);
//   • vẫn cắt và tải lại ngay khi mạng đứng thật (chưa nối được, hết nhích byte);
//   • hạn tổng dài hơn (`patientUploadDeadlineMs`) — chỉ là trần cho lượt còn chạy.
// =============================================================================

import { supabase } from '@/integrations/supabase/client';
import {
  isAbortError,
  patientUploadDeadlineMs,
  resilientUploadDeadlineMs,
  uploadAbortError,
  UploadRejectedError,
  UploadTimeoutError,
} from '../uploadDeadline';

/** Chưa nối được / chưa gửi byte nào trong khoảng này ⇒ coi như mạng đứng. */
export const CONNECT_MS = 8_000;
/** Đang gửi mà không nhích byte nào trong khoảng này ⇒ coi như mạng đứng. */
export const STALL_MS = 6_000;
/**
 * Gửi xong thân mà chờ trả lời quá khoảng này ⇒ coi như mạng đứng. Trình duyệt báo
 * "đã gửi" khi byte mới vào bộ đệm của máy, chưa chắc đã tới máy chủ — nên cộng
 * thêm thời gian đẩy hết tệp ở mạng rất yếu (~32 KB/giây).
 */
export function responseWaitMs(bytes: number): number {
  return 8_000 + Math.ceil(bytes / 32);
}
/**
 * Đường kiên nhẫn: trần cho khoảng lặng giữa hai lần nhích byte, cũng là mức nới tay của
 * lượt cuối. Quá mức này mà không nhích thêm byte nào thì coi là mạng đứng thật.
 */
export const PATIENT_STALL_MAX_MS = 20_000;
/** Đường kiên nhẫn: khoảng lặng được phép = bấy nhiêu lần khoảng lặng dài nhất đã thấy ở lần gửi đó. */
const PATIENT_GAP_FACTOR = 3;
/**
 * Như `responseWaitMs` nhưng tính cho mạng ~16 KB/giây (đo production 28/11–04/12/2026: 1/10
 * số lượt tải chỉ ≤21 KB/giây). Cắt sớm hơn là bỏ phí cả lần gửi sắp xong rồi gửi lại từ byte 0.
 */
export function patientResponseWaitMs(bytes: number): number {
  return 8_000 + Math.ceil(bytes / 16);
}
export const MAX_ATTEMPTS = 3;
/** Nghỉ trước lần tải lại thứ 2, thứ 3. */
const BACKOFF_MS = [500, 1_500];

export type UploadPhase = 'sending' | 'waiting' | 'retrying' | 'offline';

export interface UploadProgress {
  loaded: number;
  total: number;
  /** Lần tải thứ mấy (bắt đầu từ 1). */
  attempt: number;
  phase: UploadPhase;
}

/** Trạng thái của ảnh hiện tại. Chỉ báo đã lưu sau khi kho trả biên nhận. */
export function uploadProgressText(progress: UploadProgress): string {
  if (progress.phase === 'offline') return 'Đang chờ kết nối mạng…';
  if (progress.phase === 'retrying') return `Đang thử tải lại lần ${progress.attempt}…`;
  if (progress.phase === 'waiting') return 'Đã gửi ảnh, đang chờ xác nhận…';
  if (progress.total <= 0) return 'Đang gửi ảnh…';
  return `Đang gửi ảnh ${Math.min(99, Math.round(100 * progress.loaded / progress.total))}%…`;
}

export interface ResilientUploadOptions {
  /** Chỉ dành cho lần gửi đã lưu đúng byte, đúng khoá trên máy. */
  resume?: boolean;
  ownerId?: string;
  keepForRetry?: boolean;
  onProgress?: (progress: UploadProgress) => void;
  /**
   * Tệp gửi nguyên byte trên mạng chậm (ảnh giấy tờ): hạn tổng dài hơn và không cắt lần gửi
   * nào còn nhích byte — xem phần đầu tệp.
   */
  patient?: boolean;
  /**
   * `false` = kho chỉ cho đọc tệp sau khi có dòng hồ sơ gắn với đường dẫn đó (residence-docs):
   * gửi lại mà trùng khoá thì chưa hỏi được cỡ để đối chiếu — trả `unverified`, nơi gọi tự
   * đối chiếu sau khi gắn dòng hồ sơ.
   */
  readableBeforeAttach?: boolean;
  /** Huỷ thật lệnh tải (gỡ ảnh, đóng hộp). Ném AbortError. */
  signal?: AbortSignal;
}

export interface ResilientUploadResult {
  path: string;
  attempts: number;
  elapsedMs: number;
  /**
   * Lần gửi LẠI nhận 409 (lần trước đã lên mà mất trả lời) ở kho chưa cho đọc tệp: tệp đã nằm
   * trong kho nhưng CHƯA đối chiếu được cỡ. Chỉ có khi `readableBeforeAttach: false`.
   */
  unverified?: boolean;
}

export { UploadRejectedError };

export interface SendActivity {
  loaded: number;
  total: number;
  /** Đã gửi hết thân, đang chờ máy chủ trả lời. */
  done: boolean;
}

export interface SendRequest {
  url: string;
  headers: Record<string, string>;
  body: FormData;
  signal: AbortSignal;
  onActivity: (activity: SendActivity) => void;
}

export interface SendResult {
  status: number;
  text: string;
}

/** Phần chạm mạng/phiên — tách ra để test thay bằng bản giả. */
export interface UploadDeps {
  send: (request: SendRequest) => Promise<SendResult>;
  getToken: () => Promise<string | null>;
  /** Cỡ tệp đang nằm ở khoá này trong kho; null = không có hoặc không đọc được. */
  storedSize: (bucket: string, key: string) => Promise<number | null>;
  remove: (bucket: string, key: string) => Promise<void>;
  baseUrl: string;
  apiKey: string;
  isOnline: () => boolean;
  /** Chờ có mạng lại, tối đa `ms`. */
  waitOnline: (ms: number, signal: AbortSignal) => Promise<void>;
}

type AttemptOutcome =
  | { kind: 'ok' }
  | { kind: 'conflict' }
  | { kind: 'retry'; status: number | null; /** Đồng hồ cắt lúc đã giao hết byte, đang chờ trả lời. */ cutWaiting?: boolean }
  | { kind: 'reject'; error: UploadRejectedError };

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(uploadAbortError());
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(uploadAbortError());
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, Math.max(0, ms));
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function parseFailure(result: SendResult): { status: number; message: string } {
  try {
    const body = JSON.parse(result.text) as { statusCode?: unknown; message?: unknown; error?: unknown };
    const status = Number(body.statusCode) || result.status;
    const message = [body.error, body.message].filter((v) => typeof v === 'string').join(': ');
    return { status, message: message || `HTTP ${result.status}` };
  } catch {
    return { status: result.status, message: `HTTP ${result.status}` };
  }
}

/** Phiên hết hạn đúng lúc gửi: lấy phiên mới rồi tải lại là được. */
function isExpiredToken(status: number, message: string): boolean {
  return [400, 401, 403].includes(status) && /jwt|token|expired/i.test(message);
}

function objectUrl(baseUrl: string, bucket: string, key: string): string {
  const path = key.split('/').map(encodeURIComponent).join('/');
  return `${baseUrl.replace(/\/+$/, '')}/storage/v1/object/${encodeURIComponent(bucket)}/${path}`;
}

const TIMED_OUT = Symbol('timed-out');

/**
 * Chờ `work` tối đa `ms`, dừng ngay khi `signal` huỷ. Dùng cho các bước KHÔNG tự có
 * hạn (lấy phiên — auth-js chờ khoá không giới hạn; hỏi cỡ tệp): kẹt ở đó thì ô ảnh
 * đứng "0%" mãi và chiếm chỗ tải.
 */
function within<T>(work: Promise<T>, ms: number, signal: AbortSignal): Promise<T | typeof TIMED_OUT> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(uploadAbortError());
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(uploadAbortError());
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve(TIMED_OUT);
    }, Math.max(0, ms));
    signal.addEventListener('abort', onAbort, { once: true });
    work.then(
      (value) => {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

/** `navigator.onLine` có thể báo sai (WebView, VPN): chỉ chờ có mạng chừng này rồi vẫn gửi. */
const OFFLINE_WAIT_MS = 3_000;

/**
 * Cách canh "mạng đứng" của MỘT lần gửi. `null` = pha đó không cắt, chờ tới hạn tổng.
 * Mốc nào cũng bị chặn trên bởi phần còn lại của hạn tổng.
 */
interface AttemptWatch {
  /** Chờ byte đầu tiên. */
  connectMs: number | null;
  /** Chờ lần nhích byte kế tiếp, theo nhịp đã thấy và thời gian đã gửi của chính lần gửi này. */
  stallMs: (seen: { longestGapMs: number; sendingMs: number; loaded: number }) => number | null;
  /** Chờ trả lời sau khi đã giao hết byte, theo thời gian lần này đã gửi. */
  responseMs: (sendingMs: number) => number | null;
}

function attemptWatch(input: {
  patient: boolean;
  /** Lượt cuối: cắt nữa là hết lượt, người dùng phải tải lại từ đầu. */
  last: boolean;
  bytes: number;
  /** Trình duyệt đã báo được byte nào ở lần tải này chưa (kể cả các lượt trước). */
  sawBytes: boolean;
  /** Mốc mà đường thường sẽ bỏ cuộc — trần chờ khi trình duyệt chưa báo byte nào. */
  quietUntil: number;
  /** Một lần gửi trước của lượt tải này đã bị cắt khi đang chờ trả lời (đường kiên nhẫn). */
  waitedOut: boolean;
}): AttemptWatch {
  const { patient, last, bytes } = input;
  if (!patient) {
    // Đường thường (chủ chốt 03/10/2026): lượt cuối không cắt vì "đứng" — mạng rất yếu mà
    // vẫn nhích thì cho chạy tới hạn tổng, khỏi tải lại từ 0 byte lần nữa.
    if (last) return { connectMs: null, stallMs: () => null, responseMs: () => null };
    return { connectMs: CONNECT_MS, stallMs: () => STALL_MS, responseMs: () => responseWaitMs(bytes) };
  }
  if (last) {
    return {
      // Chưa từng thấy byte nào: không phân biệt được "mạng chết" với "trình duyệt không báo
      // tiến độ", nên chờ tới mốc đường thường bỏ cuộc. Đã thấy byte rồi mà lượt này im: đứng thật.
      connectMs: input.sawBytes ? PATIENT_STALL_MAX_MS : Math.max(PATIENT_STALL_MAX_MS, input.quietUntil - Date.now()),
      stallMs: () => PATIENT_STALL_MAX_MS,
      // Đã giao hết byte: cắt ở đây là bỏ cả tệp vừa gửi mà không còn lượt nào gửi lại.
      responseMs: () => null,
    };
  }
  return {
    connectMs: CONNECT_MS,
    // Khoảng lặng được phép lớn dần theo (a) nhịp báo byte đã thấy — mạng càng chậm, hai lần
    // báo càng xa nhau — và (b) công đã bỏ ra: lần gửi đã chạy N giây thì chờ thêm tới N giây
    // rồi mới bỏ, vì cắt là gửi lại từ byte 0. Lần gửi mới chạy vài giây thì cắt sớm như đường
    // thường: gửi lại gần như không mất gì.
    // WebKit có thể giao hàng trăm KB cho bộ đệm ngay lập tức, rồi im lặng
    // trong lúc đẩy dần qua mạng. Đừng bỏ lượt này sau đúng 6 giây.
    stallMs: ({ longestGapMs, sendingMs, loaded }) =>
      Math.min(PATIENT_STALL_MAX_MS, Math.max(loaded >= 64 * 1024 ? 15_000 : STALL_MS,
        PATIENT_GAP_FACTOR * longestGapMs, sendingMs)),
    // Gửi mất bao lâu thì đẩy nốt phần còn trong bộ đệm của máy cũng cỡ đó. Mốc này chỉ cắt MỘT
    // lần trong cả lượt tải: lần trước đã bị cắt ở đây thì hoặc mạng chậm hơn mức giả định (cắt
    // lại ở cùng mốc chỉ hỏng y hệt rồi hết hạn), hoặc tệp đã lên mà mất trả lời (lần này kho
    // trả 409 ngay) — cả hai đều nên chờ tới hạn tổng thay vì bỏ thêm một lần gửi.
    responseMs: input.waitedOut ? () => null : (sendingMs) => Math.max(patientResponseWaitMs(bytes), sendingMs + 8_000),
  };
}

function multipart(file: File) {
  const body = new FormData();
  body.append('cacheControl', '31536000');
  body.append('', file);
  return body;
}

export interface PutTransport {
  put: (file: File, token: string | null, signal: AbortSignal, onActivity: SendRequest['onActivity']) => Promise<SendResult>;
  matches: (receipt: unknown) => boolean;
  verify: (signal: AbortSignal) => Promise<boolean | null>;
}

type Transport = UploadDeps | (PutTransport & Pick<UploadDeps, 'getToken' | 'isOnline' | 'waitOnline'>);

async function attemptOnce(
  deps: Transport,
  url: string,
  file: File,
  token: string | null,
  /** Lần gửi thứ mấy — chỉ để báo % theo lần. */
  attempt: number,
  watch: AttemptWatch,
  outer: AbortSignal,
  deadlineAt: number,
  onProgress: ((progress: UploadProgress) => void) | undefined,
  expectedKey: string,
): Promise<AttemptOutcome> {
  // Listener gắn lên signal ĐÃ huỷ không bao giờ chạy ⇒ phải kiểm trước.
  if (outer.aborted) throw uploadAbortError();
  const controller = new AbortController();
  const onOuterAbort = () => controller.abort();
  outer.addEventListener('abort', onOuterAbort, { once: true });
  let stalled = false;
  let sentBytes = 0;
  let bodySent = false;
  const sendStarted = Date.now();
  let lastTick = sendStarted;
  let longestGap = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = (ms: number | null) => {
    clearTimeout(timer);
    const remaining = deadlineAt - Date.now();
    timer = setTimeout(() => {
      stalled = true;
      controller.abort();
    }, Math.max(0, ms === null ? remaining : Math.min(ms, remaining)));
  };
  arm(watch.connectMs);

  try {
    const onActivity = ({ loaded, total, done }: SendActivity) => {
      if (controller.signal.aborted || (!done && loaded <= sentBytes)) return;
      sentBytes = loaded;
      if (done) bodySent = true;
      const now = Date.now();
      longestGap = Math.max(longestGap, now - lastTick);
      lastTick = now;
      onProgress?.({ loaded, total: total || file.size, attempt, phase: done ? 'waiting' : 'sending' });
      const sendingMs = now - sendStarted;
      arm(done ? watch.responseMs(sendingMs) : watch.stallMs({ longestGapMs: longestGap, sendingMs, loaded }));
    };
    const signal = controller.signal;
    const result = 'put' in deps
      ? await deps.put(file, token, signal, onActivity)
      : await deps.send({
          url, signal, onActivity,
          headers: {
            apikey: deps.apiKey,
            Authorization: `Bearer ${token ?? deps.apiKey}`,
            'x-upsert': 'false',
          },
          body: multipart(file),
        });
    if (result.status >= 200 && result.status < 300) {
      // HTTP 200 rỗng, HTML hoặc biên nhận của khoá khác không xác nhận được tệp.
      const receipt = JSON.parse(result.text);
      const matches = 'put' in deps ? deps.matches(receipt) : receipt?.Key === expectedKey;
      if (!matches) return { kind: 'retry', status: null };
      return { kind: 'ok' };
    }
    const failure = parseFailure(result);
    if (failure.status === 409) return { kind: 'conflict' };
    if (failure.status >= 500 || [408, 425, 429].includes(failure.status) || isExpiredToken(failure.status, failure.message)) {
      return { kind: 'retry', status: failure.status };
    }
    return { kind: 'reject', error: new UploadRejectedError(failure.status, failure.message) };
  } catch (error) {
    if (outer.aborted) throw uploadAbortError();
    // Mạng đứng (đồng hồ huỷ) hoặc rớt mạng (xhr.onerror): tải lại.
    if (stalled || !isAbortError(error)) return { kind: 'retry', status: null, cutWaiting: stalled && bodySent };
    throw error;
  } finally {
    clearTimeout(timer);
    outer.removeEventListener('abort', onOuterAbort);
  }
}

/**
 * Tải `file` vào `bucket/key`. Trả về khi máy chủ đã xác nhận tệp nằm trong kho.
 * Ném: AbortError (người dùng huỷ), UploadRejectedError (máy chủ từ chối hẳn),
 * UploadTimeoutError (hết lượt tải lại hoặc quá hạn tổng — tệp KHÔNG được ghi nhận).
 */
export async function uploadResilient(
  bucket: string,
  key: string,
  file: File,
  options: ResilientUploadOptions = {},
  deps: UploadDeps = browserDeps(options.ownerId),
): Promise<ResilientUploadResult> {
  const release = file.type.startsWith('image/') ? holdUploadScreen() : undefined;
  try {
    return await sendWithRetries(bucket, key, file, options, deps);
  } finally {
    release?.();
  }
}

/**
 * Một lần chụp giữ một khoá và đúng các byte đã nén, kể cả khi bấm «Gửi lại».
 * Ảnh /jobs/ và /inspections/ không được xoá hoặc ghi đè. Nếu lạc phản hồi,
 * hỏi kho trước khi gửi lại. Không nhận tệp trùng ngay lần đầu.
 */
export function createJobPhotoSender(key: string, file: File, injected?: UploadDeps, ownerId?: string) {
  const deps = injected ?? browserDeps(ownerId);
  const bucket = 'job-attachments';
  const photo = { uncertain: false };
  return async (onProgress: (progress: UploadProgress) => void, signal: AbortSignal) => {
    if (signal.aborted) throw uploadAbortError();
    if (photo.uncertain) {
      onProgress({ loaded: file.size, total: file.size, attempt: 1, phase: 'waiting' });
      const size = await within(deps.storedSize(bucket, key), CONNECT_MS, signal);
      if (size === file.size) return { path: key };
      if (typeof size === 'number') throw new UploadRejectedError(409, 'Ảnh trong kho khác kích thước');
    }
    return sendWithRetries(bucket, key, file, { patient: true, onProgress, signal }, deps, photo);
  };
}

async function sendWithRetries(
  bucket: string,
  key: string,
  file: File,
  options: ResilientUploadOptions,
  deps: Transport,
  photo?: { uncertain: boolean },
): Promise<ResilientUploadResult> {
  const started = Date.now();
  const patient = options.patient === true;
  let deadlineAt = started + (patient ? patientUploadDeadlineMs(file.size) : resilientUploadDeadlineMs(file.size));
  const outer = options.signal ?? new AbortController().signal;
  const report = options.onProgress;
  /** Trình duyệt đã báo được byte nào chưa — lượt cuối của đường kiên nhẫn dựa vào đây. */
  let sawBytes = false;
  const reportSend = (progress: UploadProgress) => {
    sawBytes = true;
    report?.(progress);
  };
  const url = 'put' in deps ? '' : objectUrl(deps.baseUrl, bucket, key);
  const state = photo ?? { uncertain: options.resume === true };
  if (outer.aborted) throw uploadAbortError();

  /** Dọn khoá của lần gửi dở — hỏng thì chỉ để lại một tệp rác, không chặn người dùng. */
  const cleanup = () => {
    if (options.keepForRetry || photo || 'put' in deps || bucket === 'meter-capture-media') return;
    void deps.remove(bucket, key).catch((error: unknown) => {
      console.warn('[tai-anh] không dọn được lần gửi dở:', key, error);
    });
  };

  // iOS có thể ngắt kết nối sau khi kho đã nhận tệp. Dùng chung bước
  // đối chiếu khi quay lại ứng dụng và khi mở lại trang từ bản tạm.
  let checkOnReturn = options.resume === true;
  const alreadyStored = async () => {
    if (options.readableBeforeAttach === false) return false;
    const remaining = deadlineAt - Date.now();
    if ('put' in deps) {
      const check = new AbortController();
      try {
        const same = await within(deps.verify(check.signal).catch((): null => null), remaining, outer);
        if (same === false) throw new UploadRejectedError(409, 'Ảnh trong kho không khớp');
        return same === true;
      } finally {
        check.abort();
      }
    }
    const size = await within(deps.storedSize(bucket, key).catch((): null => null), Math.min(CONNECT_MS, remaining), outer);
    if (typeof size !== 'number') return false;
    if (size !== file.size) throw new UploadRejectedError(409, 'Ảnh trong kho khác kích thước');
    return true;
  };

  let lastStatus: number | null = null;
  /**
   * Số lần ĐÃ THẬT SỰ gửi tệp đi. Khác `attempt` (số lượt bị tính): mất sóng rồi có
   * mạng lại thì không tính lượt, nhưng tệp có thể đã lên ở lần gửi trước — luật 409
   * và nhịp nghỉ phải dựa vào số lần gửi thật.
   */
  let sends = 0;
  /** Đã có lần gửi bị cắt khi đang chờ trả lời — xem `attemptWatch`. */
  let waitedOut = false;
  // iOS có thể đóng băng JS dù tệp đang đi trên mạng. Chỉ trừ thời gian
  // nền, không tạo thêm lệnh gửi khi yêu cầu cũ chưa có kết quả.
  const page = patient && typeof document !== 'undefined' ? document : null;
  let hiddenAt: number | undefined;
  let resume: (() => void) | undefined;
  const visibility = () => {
    if (page?.visibilityState === 'hidden') {
      hiddenAt ??= Date.now();
      if (sends > 0) checkOnReturn = true;
    } else if (hiddenAt !== undefined) {
      deadlineAt += Math.min(Date.now() - hiddenAt, 86_400_000);
      hiddenAt = undefined;
      resume?.();
    }
  };
  page?.addEventListener('visibilitychange', visibility);
  try {
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      if (hiddenAt !== undefined) {
        await within(new Promise<void>(resolve => { resume = resolve; }), 86_400_000, outer);
        resume = undefined;
      }
      if (Date.now() >= deadlineAt) break;
      if (sends > 0) {
        report?.({ loaded: 0, total: file.size, attempt: sends + 1, phase: 'retrying' });
        await sleep(Math.min(BACKOFF_MS[Math.min(sends, BACKOFF_MS.length) - 1] ?? 1_500, deadlineAt - Date.now()), outer);
      }
      if (!deps.isOnline()) {
        report?.({ loaded: 0, total: file.size, attempt, phase: 'offline' });
        await deps.waitOnline(Math.min(OFFLINE_WAIT_MS, deadlineAt - Date.now()), outer);
      }
      if (Date.now() >= deadlineAt) break;

      if (checkOnReturn && state.uncertain && deps.isOnline()) {
        checkOnReturn = false;
        if (await alreadyStored()) return { path: key, attempts: sends, elapsedMs: Date.now() - started };
        if (Date.now() >= deadlineAt) break;
      }
      const token = await within(deps.getToken(), Math.min(CONNECT_MS, deadlineAt - Date.now()), outer);
      if (token === TIMED_OUT) {
        lastStatus = null; // lấy phiên kẹt: tính như một lượt đứng mạng
        continue;
      }
      sends += 1;
      const watch = attemptWatch({
        patient,
        last: attempt >= MAX_ATTEMPTS,
        bytes: file.size,
        sawBytes,
        quietUntil: started + resilientUploadDeadlineMs(file.size),
        waitedOut,
      });
      // Trên điện thoại, XHR có thể báo đã gửi hết vào bộ đệm trong khi ảnh
      // vẫn đang truyền. Đã gặp lượt 242 KB tới kho ở giây 31.
      if (patient && !waitedOut && attempt < MAX_ATTEMPTS) {
        const responseMs = watch.responseMs;
        watch.responseMs = ms => Math.max(35_000, responseMs(ms) ?? 0);
      }
      const outcome = await attemptOnce(deps, url, file, token, sends, watch, outer, deadlineAt, reportSend,
        `${bucket}/${key}`);
      if (outcome.kind === 'ok') return { path: key, attempts: sends, elapsedMs: Date.now() - started };
      if (outcome.kind === 'reject') throw outcome.error;
      if (outcome.kind === 'conflict') {
        // Lần gửi ĐẦU TIÊN mà trùng khoá (có đuôi ngẫu nhiên) là chuyện lạ: không nhận vơ.
        if (!state.uncertain) throw new UploadRejectedError(409, 'Không xác nhận được tệp trùng tên trong kho');
        if ('put' in deps) {
          // R2 phải đọc lại toàn bộ ảnh, có thể lâu ngang lúc gửi. Sau 409 chỉ
          // thử đọc lại, không PUT thêm. Cả hai chiều dùng chung hạn theo cỡ ảnh.
          for (let read = 0; read < 2 && Date.now() < deadlineAt; read++) {
            if (read) await sleep(Math.min(1_500, deadlineAt - Date.now()), outer);
            if (!deps.isOnline()) await deps.waitOnline(deadlineAt - Date.now(), outer);
            if (Date.now() >= deadlineAt) break;
            const controller = new AbortController();
            report?.({ loaded: file.size, total: file.size, attempt: sends, phase: 'waiting' });
            try {
              const match = await within(deps.verify(controller.signal).catch((): null => null), deadlineAt - Date.now(), outer);
              if (match === true) return { path: key, attempts: sends, elapsedMs: Date.now() - started };
              if (match === false) throw new UploadRejectedError(409, 'Đã có tệp khác cùng tên trong kho');
            } finally {
              controller.abort();
            }
          }
          lastStatus = null;
          break;
        }
        // Từ lần gửi thứ 2: trùng nghĩa là CHÍNH tệp này đã lên ở lần trước mà mất trả lời.
        // Kho chỉ cho đọc sau khi gắn hồ sơ thì chưa hỏi được cỡ: khoá mang đuôi ngẫu nhiên
        // của riêng lần tải này và kho chỉ ghi nhận tệp khi đã nhận trọn thân, nên tệp đã nằm
        // đó — báo `unverified` để nơi gọi đối chiếu cỡ sau khi gắn dòng hồ sơ.
        if (options.readableBeforeAttach === false) {
          return { path: key, attempts: sends, elapsedMs: Date.now() - started, unverified: true };
        }
        const size = await within(
          deps.storedSize(bucket, key).catch((): null => null),
          Math.min(CONNECT_MS, deadlineAt - Date.now()),
          outer,
        );
        if (size === file.size) return { path: key, attempts: sends, elapsedMs: Date.now() - started };
        // Chưa đọc được cỡ (mạng chập chờn): hỏi lại ở lượt sau; hết lượt thì dọn khoá.
        if (size === null || size === TIMED_OUT) {
          lastStatus = null;
          continue;
        }
        throw new UploadRejectedError(409, 'Đã có tệp khác cùng tên trong kho');
      }
      if (outcome.status === null || outcome.status >= 500 || outcome.status === 408) {
        state.uncertain = true;
      }
      lastStatus = outcome.status;
      if (outcome.cutWaiting) waitedOut = true;
      // Rớt mạng mà máy cũng báo đang mất mạng: chờ có mạng tới hết hạn tổng, KHÔNG tính
      // lượt — đi qua thang máy, vùng mất sóng 15 giây vẫn tự tải tiếp.
      if (outcome.status === null && !deps.isOnline()) {
        report?.({ loaded: 0, total: file.size, attempt: sends, phase: 'offline' });
        await deps.waitOnline(deadlineAt - Date.now(), outer);
        if (deps.isOnline()) attempt -= 1;
      }
    }
  } catch (error) {
    // Huỷ giữa chừng: lần gửi cuối có thể đã kịp lên — dọn cho khỏi rác.
    if (sends > 0 && isAbortError(error)) {
      if (photo) photo.uncertain = true;
      cleanup();
    }
    throw error;
  } finally {
    page?.removeEventListener('visibilitychange', visibility);
  }

  // Hết lượt: dọn nếu lần sau dùng tên mới. Ảnh công việc còn giữ khoá để đối chiếu.
  if (sends > 0) cleanup();
  if (lastStatus !== null && lastStatus >= 500) {
    throw new UploadRejectedError(lastStatus, 'Máy chủ lưu trữ đang lỗi');
  }
  throw new UploadTimeoutError(Math.max(1_000, Date.now() - started));
}

// ── Bản chạy trên trình duyệt ────────────────────────────────────────────────

export function xhrSend(request: SendRequest | (Omit<SendRequest, 'body'> & { body: File; method: 'PUT' })): Promise<SendResult> {
  return new Promise((resolve, reject) => {
    if (request.signal.aborted) {
      reject(uploadAbortError());
      return;
    }
    const xhr = new XMLHttpRequest();
    let last = { loaded: 0, total: 0 };
    const onAbort = () => {
      xhr.abort();
      reject(uploadAbortError());
    };
    const settle = () => request.signal.removeEventListener('abort', onAbort);
    request.signal.addEventListener('abort', onAbort, { once: true });
    xhr.open('method' in request ? request.method : 'POST', request.url, true);
    for (const [name, value] of Object.entries(request.headers)) xhr.setRequestHeader(name, value);
    xhr.upload.onprogress = (event) => {
      last = { loaded: event.loaded, total: event.lengthComputable ? event.total : 0 };
      request.onActivity({ ...last, done: false });
    };
    xhr.upload.onload = () => request.onActivity({ loaded: last.total || last.loaded, total: last.total, done: true });
    xhr.onload = () => {
      settle();
      resolve({ status: xhr.status, text: xhr.responseText });
    };
    xhr.onerror = () => {
      settle();
      reject(new TypeError('Network request failed'));
    };
    xhr.onabort = () => {
      settle();
      reject(uploadAbortError());
    };
    xhr.send(request.body);
  });
}

function waitOnline(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const done = () => {
      clearTimeout(timer);
      window.removeEventListener('online', done);
      signal.removeEventListener('abort', onAbort);
      resolve();
    };
    const onAbort = () => {
      clearTimeout(timer);
      window.removeEventListener('online', done);
      reject(uploadAbortError());
    };
    const timer = setTimeout(done, Math.max(0, ms));
    window.addEventListener('online', done, { once: true });
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Cỡ tệp đang nằm ở khoá này trong kho; null = không có, kho không cho đọc, hoặc quá `waitMs`
 * chưa có trả lời. storage-js gói lỗi mạng và lỗi kho vào `error` nên cũng là null — nơi gọi coi
 * null là "chưa đối chiếu được", không phải "không có tệp". Lỗi NGOÀI dự kiến (không phải lỗi
 * kho) thì storage-js ném và hàm này để nó nổi lên, không nuốt: nơi gọi sau khi gắn dòng hồ sơ
 * sẽ báo "kết quả chưa rõ". Phải có hạn chờ: lệnh hỏi không tự có hạn (lấy phiên có thể chờ khoá
 * vô hạn, mạng đứng thì fetch treo), mà kẹt ở đây là ô ảnh quay mãi sau khi ảnh đã vào hồ sơ.
 */
export async function storedObjectSize(bucket: string, key: string, waitMs: number = CONNECT_MS): Promise<number | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), waitMs); });
  const asked = supabase.storage.from(bucket).info(key)
    .then(({ data, error }) => (error || !data || typeof data.size !== 'number' ? null : data.size));
  try {
    return await Promise.race([asked, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Ảnh phòng dùng PUT nguyên tệp và biên nhận riêng, chung đồng hồ và cách chờ mạng. */
export function uploadWithPut(bucket: string, key: string, file: File, options: ResilientUploadOptions, target: PutTransport) {
  const { getToken, isOnline, waitOnline } = browserDeps(options.ownerId);
  return sendWithRetries(bucket, key, file, { ...options, patient: true }, { getToken, isOnline, waitOnline, ...target });
}

function browserDeps(ownerId?: string): UploadDeps {
  return {
    send: xhrSend,
    getToken: async () => {
      const { data } = await supabase.auth.getSession();
      if (ownerId && data.session?.user.id !== ownerId) throw new UploadRejectedError(401, 'Phiên tải ảnh đã thay đổi');
      return data.session?.access_token ?? null;
    },
    storedSize: storedObjectSize,
    remove: async (bucket, key) => {
      // remove() báo lỗi qua `error`, không ném — phải đọc mới biết dọn hỏng.
      const { error } = await supabase.storage.from(bucket).remove([key]);
      if (error) throw error;
    },
    baseUrl: import.meta.env.VITE_SUPABASE_URL ?? '',
    apiKey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? '',
    isOnline: () => typeof navigator === 'undefined' || navigator.onLine !== false,
    waitOnline,
  };
}

let warmedAt = 0;

/**
 * Chuẩn bị đường tải TRƯỚC khi người dùng chọn xong ảnh (mở hộp, bấm "Thêm chứng
 * từ"): làm mới phiên nếu sắp hết hạn và mở sẵn kết nối tới máy chủ. App vừa nằm
 * nền thì lần tải đầu đỡ được khoảng một giây bắt tay mạng (đo TEST: 971 ms lạnh).
 * Không bao giờ ném.
 */
export function warmUploadConnection(): void {
  const now = Date.now();
  if (now - warmedAt < 15_000) return;
  warmedAt = now;
  try {
    void supabase.auth.getSession().catch(() => {
      /* chỉ là bước chuẩn bị: lệnh tải tự lấy phiên lại và báo lỗi nếu có */
    });
  } catch {
    // Không có phiên/khách giả lập: chỉ là bước chuẩn bị, bỏ qua.
  }
  try {
    const base = import.meta.env.VITE_SUPABASE_URL;
    if (!base || typeof document === 'undefined') return;
    const link = document.createElement('link');
    link.rel = 'preconnect';
    link.href = new URL(base).origin;
    // Lệnh tải không gửi cookie ⇒ dùng chung nhóm kết nối "anonymous".
    link.crossOrigin = 'anonymous';
    document.head.appendChild(link);
    setTimeout(() => link.remove(), 10_000);
  } catch {
    // URL cấu hình hỏng: bỏ qua, lệnh tải tự mở kết nối như thường.
  }
}
