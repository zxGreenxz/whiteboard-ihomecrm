// Cầu nối tới extension "iHome Tạm trú": CRM chuyển gói dữ liệu, extension mở
// cổng DVC và điền. Không có credential nào đi qua kênh này.
//
// VÌ SAO KHÔNG DÙNG window.postMessage
//   Tin trên window đến MỌI listener cùng cửa sổ, kể cả content script của
//   extension khác — và MessageChannel cũng không cứu được, vì cổng nằm trong
//   cùng một sự kiện nên listener nào cũng cầm được. Gói này có CCCD, ngày sinh,
//   SĐT và signed URL 1 giờ tới ảnh giấy tờ, nên phải đi đường riêng:
//   chrome.runtime.sendMessage(<id>, …) nhờ externally_connectable trong manifest
//   của extension. Chrome chuyển thẳng cho đúng extension đó, không ai nghe ké.
//   Id cố định nhờ khoá "key" trong manifest.
import type { TamTruPayload, TamTruXoaPayload } from './tamTruPayload';
import type { ResidenceProcedureCode } from './residenceRegistrations';

export const TAM_TRU_EXT_ATTR = 'data-ihome-tamtru-ext';
export const TAM_TRU_EXT_ID_ATTR = 'data-ihome-tamtru-id';
/** Id cố định của extension (sinh từ "key" trong extensions/tam-tru/manifest.json). */
export const TAM_TRU_EXT_ID = 'kaleeijefebjdhcmkfdbbffmielfjjgf';
/** Gói cài tải thẳng từ web, đóng bằng scripts/extension/dong-goi-tam-tru.mjs. */
export const TAM_TRU_EXT_GOI_CAI = '/downloads/ihome-tam-tru.zip';
/** Phiên bản trong gói cài đó; phải trùng extensions/tam-tru/manifest.json. */
export const TAM_TRU_EXT_BAN = '1.1.1';
/** Bản extension đầu tiên biết điền thủ tục Xóa đăng ký tạm trú (gói version 2). */
export const TAM_TRU_EXT_XOA_TU_BAN = '1.1.0';

/** So hai số phiên bản dạng a.b.c; bản cài thấp hơn mức cần thì phải tải lại extension. */
export function banExtensionDu(dangCai: string | null, canToiThieu: string): boolean {
  if (!dangCai) return false;
  const a = dangCai.split('.').map(n => Number.parseInt(n, 10) || 0);
  const b = canToiThieu.split('.').map(n => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? 0; const y = b[i] ?? 0;
    if (x !== y) return x > y;
  }
  return true;
}

interface AckMessage { ok?: boolean; error?: string }

/** Mã hồ sơ extension đọc được lúc cổng nhận hồ sơ, chờ CRM ghi vào sổ. */
export interface KetQuaNopTamTru {
  submCode: string;
  customerId: string;
  /** Thủ tục của lượt nộp; extension đời cũ không gửi — khi đó là đăng ký (TAMTRU_01). */
  procedureCode?: ResidenceProcedureCode;
  /** Khoá ghi sổ, do CRM gửi kèm trong gói và extension trả lại nguyên vẹn. */
  buildingId?: string;
  organizationId?: string;
  contractId?: string | null;
  receiveOrg?: string;
  /** dd/mm/yyyy như hiện trên cổng. */
  tempResidentFrom?: string;
  tempResidentTo?: string;
  submittedAt: string;
}
interface KetQuaMessage extends AckMessage { ketQua?: KetQuaNopTamTru[] }
interface ChromeRuntimeLike {
  lastError?: { message?: string } | undefined;
  sendMessage?: (id: string, message: unknown, callback: (response?: KetQuaMessage) => void) => void;
}
/** `chrome` do trình duyệt bơm vào trang khi extension khai externally_connectable. */
type WindowWithChrome = Window & { chrome?: { runtime?: ChromeRuntimeLike } };

/** Phiên bản extension đang cài (content script đặt thuộc tính lên <html>), hoặc null. */
export function detectTamTruExtension(doc: Document = document): string | null {
  const v = doc.documentElement.getAttribute(TAM_TRU_EXT_ATTR);
  return v && v.trim() ? v.trim() : null;
}

/** Id extension trang đang thấy; rơi về id cố định khi content script chưa kịp đặt thuộc tính. */
export function tamTruExtensionId(doc: Document = document): string {
  const id = doc.documentElement.getAttribute(TAM_TRU_EXT_ID_ATTR);
  return id && id.trim() ? id.trim() : TAM_TRU_EXT_ID;
}

/** Một lượt hỏi/đáp với extension; trả về phản hồi thô hoặc ném khi extension im lặng. */
function hoiExtension(message: unknown, win: Window = window, timeoutMs = 5000): Promise<KetQuaMessage> {
  const runtime = (win as WindowWithChrome).chrome?.runtime;
  return new Promise<KetQuaMessage>((resolve, reject) => {
    if (!runtime?.sendMessage) { reject(new Error('Extension iHome Tạm trú chưa sẵn sàng.')); return; }
    let done = false;
    const timer = win.setTimeout(() => {
      if (done) return;
      done = true;
      reject(new Error('Extension iHome Tạm trú không phản hồi.'));
    }, timeoutMs);
    runtime.sendMessage(tamTruExtensionId(win.document), message, (response) => {
      if (done) return;
      done = true;
      win.clearTimeout(timer);
      if (runtime.lastError) { reject(new Error('Extension iHome Tạm trú chưa sẵn sàng.')); return; }
      resolve(response ?? {});
    });
  });
}

/** Mã hồ sơ đã nộp mà extension đang giữ hộ, chờ CRM ghi vào sổ. */
export async function layKetQuaNop(win: Window = window): Promise<KetQuaNopTamTru[]> {
  const r = await hoiExtension({ type: 'TAM_TRU_LAY_KET_QUA' }, win);
  return Array.isArray(r.ketQua) ? r.ketQua : [];
}

/** Báo extension xoá các mã CRM đã ghi xong — chỉ gọi SAU khi ghi thành công. */
export async function xacNhanDaGhiSo(maDaLuu: string[], win: Window = window): Promise<void> {
  if (maDaLuu.length === 0) return;
  await hoiExtension({ type: 'TAM_TRU_DA_GHI_SO', maDaLuu }, win);
}

/** Gửi gói cho extension và chờ xác nhận; từ chối nếu extension im lặng hoặc báo lỗi. */
export function sendTamTruPayload(payload: TamTruPayload | TamTruXoaPayload, win: Window = window, timeoutMs = 5000): Promise<void> {
  const runtime = (win as WindowWithChrome).chrome?.runtime;
  const chuaCai = 'Extension iHome Tạm trú chưa sẵn sàng. Kiểm tra extension đã bật chưa rồi tải lại trang.';
  return new Promise<void>((resolve, reject) => {
    if (!runtime?.sendMessage) { reject(new Error(chuaCai)); return; }
    let done = false;
    const timer = win.setTimeout(() => {
      if (done) return;
      done = true;
      reject(new Error('Extension iHome Tạm trú không phản hồi. Kiểm tra extension đã bật chưa rồi thử lại.'));
    }, timeoutMs);
    runtime.sendMessage(tamTruExtensionId(win.document), { type: 'TAM_TRU_PAYLOAD', payload }, (response) => {
      if (done) return;
      done = true;
      win.clearTimeout(timer);
      if (runtime.lastError) { reject(new Error(chuaCai)); return; }
      if (response?.ok) resolve();
      else reject(new Error(response?.error || 'Extension từ chối gói dữ liệu.'));
    });
  });
}
