/**
 * Bản nhẹ của ảnh phòng, cho danh sách trên trang link cho sale: ngang 800 điểm, đủ nét ở ô ảnh trên điện thoại, nặng
 * khoảng một phần năm ảnh gốc. Mỗi ảnh chỉ thu nhỏ một lần rồi cất vào kho, web đọc thẳng từ kho.
 */
import type { Env } from './index';

export const FOREVER = 'public, max-age=31536000, immutable';
/** Đổi cỡ thì tên thư mục đổi theo: máy người xem giữ bản cũ một năm. */
const WIDTH = 800;

/** Phải khớp `lightPhotoUrls` trong src/lib/storage/r2Config.ts. */
export const lightKey = (key: string): string => `light-${WIDTH}/${key}.webp`;

/** null: không có ảnh gốc, hoặc tệp đó là video. Dịch vụ thu nhỏ lỗi hay hết lượt miễn phí trong tháng thì ném lỗi. */
export async function lightPhoto(env: Env, key: string): Promise<ArrayBuffer | null> {
  const kept = await env.FILES.get(lightKey(key));
  if (kept) return kept.arrayBuffer();
  const original = await env.FILES.get(key);
  if (!original?.httpMetadata?.contentType?.startsWith('image/')) return null;
  const made = await env.IMAGES.input(original.body)
    .transform({ width: WIDTH, fit: 'scale-down' })
    .output({ format: 'image/webp', quality: 75 });
  const bytes = await made.response().arrayBuffer();
  // Hai người hỏi cùng lúc thì kho chỉ nhận một lượt ghi; lượt kia vẫn có ảnh để trả.
  await env.FILES.put(lightKey(key), bytes, { httpMetadata: { contentType: 'image/webp', cacheControl: FOREVER } }).catch(() => null);
  return bytes;
}
