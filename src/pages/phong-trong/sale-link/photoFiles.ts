/**
 * Lấy ảnh, video của phòng về máy. Mỗi loại máy nhận tệp một kiểu:
 *  - 'share': bảng chia sẻ của iPhone có «Lưu hình ảnh», ảnh vào thẳng Thư viện.
 *  - 'files': vào thư mục Tải về (máy tính, Android mở bằng trình duyệt).
 *  - 'hold': khung web trong Zalo, Facebook trên Android không nhận tệp; chỉ còn cách nhấn giữ từng ảnh.
 */
import { corsFetchUrl } from '@/lib/storage/r2Config';

export type SavingWay = 'share' | 'files' | 'hold';
/** Chrome từ chối cả lượt chia sẻ khi có hơn 10 tệp. */
export const PER_SHARE = 10;
const AT_ONCE = 4;

export interface Device { ua: string; touchPoints: number; sharesFiles: boolean }

/** Khung web nằm trong app khác: Zalo, Facebook, Messenger, Instagram, WebView Android. */
export const isInApp = (ua: string): boolean => /zalo|FBAN|FBAV|FB_IAB|FB4A|Messenger|Instagram|\bLine\/|; wv\)/i.test(ua);
/** iPad tự khai là máy Mac nên phải xét thêm màn cảm ứng. */
const isApple = ({ ua, touchPoints }: Device) => /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && touchPoints > 1);

export const isComputer = (device: Device): boolean =>
  !isApple(device) && !isInApp(device.ua) && !/Android|Mobile/i.test(device.ua);

export function savingWay(device: Device): SavingWay {
  if (!isApple(device) && !isInApp(device.ua)) return 'files';
  return device.sharesFiles ? 'share' : 'hold';
}

export function readDevice(): Device {
  let sharesFiles = false;
  try {
    sharesFiles = typeof navigator.share === 'function'
      && !!navigator.canShare?.({ files: [new File([new Uint8Array(1)], 'thu.jpg', { type: 'image/jpeg' })] });
  } catch { /* máy ném lỗi khi hỏi: coi như không chia sẻ tệp được */ }
  return { ua: navigator.userAgent, touchPoints: navigator.maxTouchPoints || 0, sharesFiles };
}

const TYPES: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', mp4: 'video/mp4' };
const EXTENSIONS: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'video/mp4': 'mp4' };

/** Kho không ghi loại tệp thì dựa vào đuôi đường dẫn; trang báo lỗi (JSON, HTML) không được lọt thành «ảnh». */
function mediaType(declared: string, src: string): string {
  const type = declared.split(';')[0]?.trim().toLowerCase() ?? '';
  if (type && type !== 'application/octet-stream') return type;
  return TYPES[/\.([a-z0-9]+)(?:[?#]|$)/i.exec(src)?.[1]?.toLowerCase() ?? ''] ?? '';
}

/** `name` chưa có đuôi: đuôi lấy theo loại tệp thật. Máy chủ ảnh của Zalo từ chối lượt lấy có kèm địa chỉ trang. */
export async function fetchMedia(src: string, name: string, signal?: AbortSignal, referrerPolicy?: ReferrerPolicy): Promise<File> {
  const response = await fetch(corsFetchUrl(src), signal || referrerPolicy ? { signal, referrerPolicy } : undefined);
  if (!response.ok) throw new Error(`Không lấy được tệp (HTTP ${response.status})`);
  const blob = await response.blob();
  const type = mediaType(blob.type, src);
  if (!/^(?:image|video)\//.test(type)) throw new Error('Không phải ảnh hay video');
  return new File([blob], `${name}.${EXTENSIONS[type] ?? type.split('/')[1]}`, { type });
}

/** Lấy nhiều ảnh, mỗi lúc tối đa 4; ảnh hỏng báo null và không chặn ảnh khác. */
export async function fetchPhotos(
  photos: readonly { src: string; name: string }[], onPhoto: (index: number, file: File | null) => void, signal?: AbortSignal,
): Promise<void> {
  let next = 0;
  const lane = async () => {
    while (next < photos.length && !signal?.aborted) {
      const index = next++;
      const { src, name } = photos[index]!;
      let file: File | null = null;
      try { file = await fetchMedia(src, name, signal); } catch { /* ảnh hỏng báo null: nơi gọi hiện ô ảnh lỗi và mời thử lại */ }
      if (!signal?.aborted) onPhoto(index, file);
    }
  };
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, photos.length) }, lane));
}

export function inLots<T>(items: readonly T[], size: number): T[][] {
  const lots: T[][] = [];
  for (let start = 0; start < items.length; start += size) lots.push(items.slice(start, start + size));
  return lots;
}

/** Phải gọi ngay trong cú bấm. 'closed': người dùng tự đóng bảng; 'refused': máy không nhận, phải đi đường khác. */
export async function shareFiles(files: File[]): Promise<'done' | 'closed' | 'refused'> {
  try {
    await navigator.share({ files });
    return 'done';
  } catch (error) {
    return typeof error === 'object' && error !== null && 'name' in error && error.name === 'AbortError' ? 'closed' : 'refused';
  }
}

export async function saveToDownloads(files: readonly File[]): Promise<void> {
  for (const [index, file] of files.entries()) {
    // Bấm liền một loạt thì trình duyệt chặn bớt.
    if (index) await new Promise((resolve) => setTimeout(resolve, 350));
    const link = document.createElement('a');
    link.href = URL.createObjectURL(file);
    link.download = file.name;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
  }
}

/** Khung web cũ không có bộ nhớ tạm kiểu mới thì chép bằng cách cũ. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch { /* thử cách cũ bên dưới */ }
  const area = document.createElement('textarea');
  area.value = text;
  area.readOnly = true;
  area.style.cssText = 'position:fixed;top:0;opacity:0';
  document.body.append(area);
  area.select();
  let copied = false;
  try { copied = document.execCommand('copy'); } catch { /* máy không cho chép */ }
  area.remove();
  return copied;
}
