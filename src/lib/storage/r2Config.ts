// =============================================================================
// r2Config — định tuyến lưu trữ giữa Supabase Storage và Cloudflare R2.
//
// Nguyên tắc (KHÔNG chắp vá): chỉ một bảng cấu hình quyết định bucket nào nằm
// trên R2. Code call-site KHÔNG cần biết — uploadFile()/createSignedUrlFromStored()
// trong storage.ts tự đọc bảng này.
//
//  - R2_PUBLIC_BUCKETS : bucket công khai, đọc thẳng qua custom domain (img.<domain>),
//                        KHÔNG ký URL. Dùng cho trang Phòng trống công khai.
//  - R2_PRIVATE_BUCKETS: bucket riêng tư trên R2, đọc qua presigned GET của Worker
//                        (Phase 2). Egress vẫn $0.
//
// Bucket KHÔNG nằm trong 2 set trên ⇒ vẫn dùng Supabase Storage như cũ.
// =============================================================================

export const R2_PUBLIC_BASE = (import.meta.env.VITE_R2_PUBLIC_BASE || '').replace(/\/+$/, '');
export const STORAGE_GATEWAY = (import.meta.env.VITE_STORAGE_GATEWAY || '').replace(/\/+$/, '');

// Phase 1: để TRỐNG cho tới khi Worker + custom domain sẵn sàng, rồi mới thêm
// 'room-sale-images' (đây là bước "go-live" cuối của Phase 1).
export const R2_PUBLIC_BUCKETS = new Set<string>([
  'room-sale-images',
]);

// Phase 2: thêm dần các bucket riêng tư sau khi Phase 1 xanh.
export const R2_PRIVATE_BUCKETS = new Set<string>([
  // 'payment-receipts', 'customer-images', 'customer-id-cards',
  // 'income-expense-attachments', 'job-attachments', 'meter-images',
  // 'contract-files', 'document-templates', 'avatars', 'documents',
]);

/** Có cấu hình R2 hợp lệ chưa (tránh route sang R2 khi env chưa set). */
export function r2Configured(): boolean {
  return !!R2_PUBLIC_BASE && !!STORAGE_GATEWAY;
}

export function isR2Bucket(bucket: string): boolean {
  return r2Configured() && (R2_PUBLIC_BUCKETS.has(bucket) || R2_PRIVATE_BUCKETS.has(bucket));
}

export function isR2PublicBucket(bucket: string): boolean {
  return R2_PUBLIC_BUCKETS.has(bucket);
}

/** URL công khai của object R2: <base>/<bucket>/<path> (path đã encode từng segment). */
export function r2PublicUrl(bucket: string, path: string): string {
  const encoded = path.split('/').map(encodeURIComponent).join('/');
  return `${R2_PUBLIC_BASE}/${bucket}/${encoded}`;
}

/**
 * URL để FETCH ảnh R2 công khai có CORS (qua Worker `/file`) — dùng cho tải/chia sẻ
 * ảnh (fetch→blob). Hiển thị <img> KHÔNG cần cái này (dùng URL img trực tiếp, cache
 * edge); chỉ fetch cross-origin mới cần CORS. URL không phải R2 → trả nguyên.
 */
export function corsFetchUrl(value: string): string {
  const ref = parseR2Ref(value);
  if (!ref || !STORAGE_GATEWAY) return value;
  return `${STORAGE_GATEWAY}/file?key=${encodeURIComponent(`${ref.bucket}/${ref.path}`)}`;
}

/**
 * Ảnh thu nhỏ qua Cloudflare Image Transformations (`/cdn-cgi/image/…`) trên zone ảnh R2.
 * MẶC ĐỊNH TẮT: zone `img.<domain>` chưa bật Image Transformations nên `/cdn-cgi/image/` trả 404
 * (đo 06/12/2026). Chủ bật trong Cloudflare Dashboard rồi đặt `VITE_R2_IMAGE_RESIZE=1` mới có hiệu lực.
 */
export const R2_IMAGE_RESIZE = import.meta.env.VITE_R2_IMAGE_RESIZE === '1';

/**
 * URL ảnh thu nhỏ bề ngang `width` px (ảnh điểm, đã tính mật độ điểm ảnh) cho ô ảnh trong danh sách,
 * thẻ phòng và hàng ảnh nhỏ. Tắt cờ, không phải URL R2 công khai hoặc là video ⇒ trả NGUYÊN URL gốc.
 * Ảnh xem lớn, ảnh chia sẻ và ảnh tải về luôn dùng ảnh gốc — không gọi hàm này ở đó.
 */
export function r2ThumbUrl(value: string, width: number, enabled: boolean = R2_IMAGE_RESIZE): string {
  if (!enabled || !value || !R2_PUBLIC_BASE || !Number.isFinite(width) || width <= 0) return value;
  if (!value.startsWith(R2_PUBLIC_BASE + '/') || !parseR2Ref(value)) return value;
  const source = value.slice(R2_PUBLIC_BASE.length + 1).split(/[?#]/)[0] ?? '';
  if (/\.(mp4|mov|webm|m4v)$/i.test(source)) return value;
  const w = Math.min(2000, Math.max(64, Math.round(width)));
  return `${R2_PUBLIC_BASE}/cdn-cgi/image/width=${w},quality=75,format=auto,fit=scale-down/${source}`;
}

/** Tên tệp tải về: mỗi cụm ký tự cấm trên Windows/macOS (\ / : * ? " < > | và ký tự điều khiển) thành một «-». */
function safeFileName(name: string): string {
  let out = '';
  let prevBad = false;
  for (const ch of name) {
    const bad = ch.charCodeAt(0) < 0x20 || '\\/:*?"<>|'.includes(ch);
    if (!bad) out += ch;
    else if (!prevBad) out += '-';
    prevBad = bad;
  }
  return out.trim();
}

/**
 * Link TẢI VỀ một ảnh R2 công khai qua Worker `/file?key=…&dl=1&name=…` — Worker trả
 * `Content-Disposition: attachment` khi đã có tham số `dl=1` (Đợt 3). Worker cũ bỏ qua
 * hai tham số lạ nên link vẫn chỉ MỞ ảnh, không hỏng. URL không phải R2 → trả nguyên.
 */
export function corsDownloadUrl(value: string, name: string): string {
  const ref = parseR2Ref(value);
  if (!ref || !STORAGE_GATEWAY) return value;
  const key = encodeURIComponent(`${ref.bucket}/${ref.path}`);
  const safeName = safeFileName(name);
  return `${STORAGE_GATEWAY}/file?key=${key}&dl=1${safeName ? `&name=${encodeURIComponent(safeName)}` : ''}`;
}

/**
 * Tách { bucket, path } từ một URL R2 đã lưu (khớp R2_PUBLIC_BASE). Trả null nếu
 * không phải URL R2. Dùng để nhận diện giá trị đã migrate sang R2.
 */
export function parseR2Ref(value: string): { bucket: string; path: string } | null {
  if (!value || !R2_PUBLIC_BASE) return null;
  if (!value.startsWith(R2_PUBLIC_BASE + '/')) return null;
  const rest = value.slice(R2_PUBLIC_BASE.length + 1).split('?')[0] ?? '';
  const slash = rest.indexOf('/');
  if (slash < 0) return null;
  const bucket = rest.slice(0, slash);
  const raw = rest.slice(slash + 1);
  let path: string;
  try {
    path = decodeURIComponent(raw);
  } catch {
    path = raw;
  }
  if (!bucket || !path) return null;
  return { bucket, path };
}
