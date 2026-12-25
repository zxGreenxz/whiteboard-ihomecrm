import { createSignedUrlFromStored, parseStorageRef } from '@/lib/storage';

export type Box = { x: number; y: number; w: number; h: number };
export const initialCrop: Box = { x: 4, y: 6, w: 92, h: 88 };
const limit = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

export function moveBox(box: Box, dx: number, dy: number, resize: boolean): Box {
  return resize
    ? { ...box, w: limit(box.w + dx, 2, 100 - box.x), h: limit(box.h + dy, 2, 100 - box.y) }
    : { ...box, x: limit(box.x + dx, 0, 100 - box.w), y: limit(box.y + dy, 0, 100 - box.h) };
}

export async function imageSource(value: string, stored: boolean, signal: AbortSignal) {
  let url = value;
  if (stored) {
    const ref = parseStorageRef(value);
    if (
      !ref || !['payment-receipts', 'income-expense-attachments'].includes(ref.bucket) ||
      /(?:^|[/-])xac-nhan-noi-bo-|\.pdf(?:$|\?)/i.test(value)
    ) throw new Error();
    url = await createSignedUrlFromStored(value);
    if (url === value || new URL(url).protocol !== 'https:') throw new Error();
  } else if (!value.startsWith('blob:')) throw new Error();
  const response = await fetch(url, { signal, credentials: 'omit', redirect: 'error' });
  if (!response.ok) throw new Error();
  const blob = await response.blob();
  if (!/^image\/(jpeg|png|webp)$/i.test(blob.type)) throw new Error();
  signal.throwIfAborted();
  return URL.createObjectURL(blob);
}

// Chrome có thể gắn ICC vào JPEG của Canvas. Bỏ các đoạn APP và COM trước khi xem.
export function cleanJpeg(url: string) {
  if (!url.startsWith('data:image/jpeg;base64,')) throw new Error();
  const raw = atob(url.slice(23)), byte = (i: number) => raw.charCodeAt(i);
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

export function renderCrop(img: HTMLImageElement, boxes: Box[]) {
  const [keep, ...masks] = boxes;
  const sx = img.naturalWidth / 100, sy = img.naturalHeight / 100;
  const scale = Math.min(1, 1600 / Math.max(keep.w * sx, keep.h * sy));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.floor(keep.w * sx * scale));
  canvas.height = Math.max(1, Math.floor(keep.h * sy * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx || !sx || !sy) throw new Error();
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, keep.x * sx, keep.y * sy, keep.w * sx, keep.h * sy, 0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#000';
  for (const box of masks) {
    const x = canvas.width / keep.w, y = canvas.height / keep.h;
    // Che lấn hai điểm ảnh để phủ cả viền khử răng cưa.
    ctx.fillRect(
      Math.floor((box.x - keep.x) * x) - 2,
      Math.floor((box.y - keep.y) * y) - 2,
      Math.ceil(box.w * x) + 5,
      Math.ceil(box.h * y) + 5,
    );
  }
  for (const q of [0.92, 0.82, 0.7, 0.55]) {
    const clean = cleanJpeg(canvas.toDataURL('image/jpeg', q));
    if (clean) return clean;
  }
  throw new Error();
}
