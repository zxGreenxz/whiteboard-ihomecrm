import { createSignedUrlFromStored, parseStorageRef } from '@/lib/storage';

async function readBill(value: string, stored: boolean, signal: AbortSignal) {
  signal.throwIfAborted();
  let url = value;
  if (stored) {
    const ref = parseStorageRef(value);
    if (
      !ref || !['payment-receipts', 'income-expense-attachments'].includes(ref.bucket) ||
      /(?:^|[/-])xac-nhan-noi-bo-|\.pdf(?:$|\?)/i.test(value)
    ) throw new Error();
    url = await createSignedUrlFromStored(value);
    signal.throwIfAborted();
    if (url === value || new URL(url).protocol !== 'https:') throw new Error();
  } else if (!value.startsWith('blob:')) throw new Error();
  const response = await fetch(url, { signal, credentials: 'omit', redirect: 'error' });
  if (!response.ok) throw new Error();
  const blob = await response.blob();
  if (!/^image\/(jpeg|png|webp)$/i.test(blob.type)) throw new Error();
  signal.throwIfAborted();
  return blob;
}

// Chrome có thể gắn ICC vào JPEG của Canvas. Bỏ các đoạn APP và COM trước khi gửi.
export function cleanJpeg(url: string) {
  if (!url.startsWith('data:image/jpeg;base64,')) throw new Error();
  const raw = atob(url.slice(23)), byte = (i: number) => raw.charCodeAt(i);
  if (!raw.startsWith('\xff\xd8') || !raw.endsWith('\xff\xd9')) throw new Error();
  let clean = raw.slice(0, 2);
  for (let i = 2; i < raw.length - 3;) {
    if (byte(i) !== 255) throw new Error();
    const marker = byte(i + 1);
    if (marker === 0xda) {
      clean += raw.slice(i);
      if (clean.length > 2 * 1024 * 1024) return null;
      return 'data:image/jpeg;base64,' + btoa(clean);
    }
    const size = byte(i + 2) * 256 + byte(i + 3);
    if (size < 2 || size + i + 2 > raw.length) throw new Error();
    if (!(marker >= 0xe0 && marker <= 0xef) && marker !== 0xfe) clean += raw.slice(i, i + size + 2);
    i += size + 2;
  }
  throw new Error();
}

function fullFrame(img: HTMLImageElement) {
  const { naturalWidth: width, naturalHeight: height } = img;
  if (!width || !height) throw new Error();
  const scale = Math.min(1, 1600 / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error();
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  for (const q of [0.92, 0.82, 0.7, 0.55]) {
    const clean = cleanJpeg(canvas.toDataURL('image/jpeg', q));
    if (clean) return clean;
  }
  throw new RangeError('JPEG exceeds 2 MiB');
}

export async function prepareBillImage(value: string, stored: boolean, signal: AbortSignal) {
  const blob = await readBill(value, stored, signal);
  signal.throwIfAborted();
  const img = new Image();
  const local = URL.createObjectURL(blob);
  // Chỉ thu hồi URL tạm của bản đọc. URL ảnh trong phiếu vẫn do màn hình nhập quản lý.
  const release = () => {
    img.removeAttribute('src');
    URL.revokeObjectURL(local);
  };
  signal.addEventListener('abort', release, { once: true });
  try {
    img.src = local;
    await img.decode();
    signal.throwIfAborted();
    return fullFrame(img);
  } finally {
    signal.removeEventListener('abort', release);
    if (!signal.aborted) release();
  }
}
