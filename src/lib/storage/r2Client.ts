// =============================================================================
// r2Client — client gọi Cloudflare Worker (cổng lưu trữ "storage.<domain>") để:
//   • upload file lên R2 (PUT /upload)            — kèm access token Supabase
//   • ký presigned GET cho file riêng tư (GET /sign) — Phase 2
//
// Bảo mật: KHÔNG có secret R2 ở client. Worker kiểm token Supabase rồi mới ghi/ký.
// =============================================================================

import { supabase } from '@/integrations/supabase/client';
import { STORAGE_GATEWAY, r2PublicUrl } from './r2Config';
import { CONNECT_MS, uploadWithPut, xhrSend, type ResilientUploadOptions } from './resilientUpload';
import { uploadDeadlineMs, UploadTimeoutError } from '../uploadDeadline';

async function authHeader(): Promise<Record<string, string>> {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  return token ? { Authorization: `Bearer ${token}` } : {};
}

/**
 * Upload file lên R2 qua Worker. Trả về URL công khai (<base>/<bucket>/<path>).
 * Ném lỗi nếu Worker từ chối — caller (uploadFile) sẽ xử lý/đẩy toast.
 */
export async function uploadToR2(bucket: string, path: string, file: File, options?: ResilientUploadOptions): Promise<string> {
  if (!STORAGE_GATEWAY) throw new Error('VITE_STORAGE_GATEWAY chưa cấu hình');
  const key = `${bucket}/${path}`;
  if (file.type.startsWith('image/')) {
    const url = r2PublicUrl(bucket, path);
    const query = '?key=' + encodeURIComponent(key);
    await uploadWithPut(bucket, path, file, options ?? {}, {
      put: (body, token, signal, onActivity) => xhrSend({
        method: 'PUT', url: STORAGE_GATEWAY + '/upload' + query, body, signal, onActivity,
        headers: {
          ...(token ? { Authorization: 'Bearer ' + token } : {}),
          'Content-Type': file.type,
          'X-Cache-Control': 'public, max-age=31536000, immutable',
        },
      }),
      matches: receipt => typeof receipt === 'object' && receipt !== null && 'ok' in receipt && receipt.ok === true
        && 'url' in receipt && receipt.url === url,
      // Chỉ chạy khi mất phản hồi rồi nhận 409. /file là đường GET công khai có CORS.
      storedSize: async () => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), CONNECT_MS);
        try {
          const response = await fetch(STORAGE_GATEWAY + '/file' + query, { signal: controller.signal, cache: 'no-store' });
          if (!response.ok) return null;
          const bytes = new Uint8Array(await response.arrayBuffer());
          if (bytes.length !== file.size) return bytes.length;
          const original = new Uint8Array(await file.arrayBuffer());
          return original.every((byte, i) => byte === bytes[i]) ? file.size : -1;
        } finally {
          clearTimeout(timer);
        }
      },
    });
    return url;
  }
  // Hạn chờ bao cả bước lấy token lẫn request; quá hạn thì huỷ request thật (fetch
  // nhận AbortSignal) và báo lỗi rõ — không để "Đang tải..." treo tới khi tắt app.
  const controller = new AbortController();
  const ms = uploadDeadlineMs(file.size);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new UploadTimeoutError(ms));
    }, ms);
  });
  const upload = (async () => {
    const res = await fetch(`${STORAGE_GATEWAY}/upload?key=${encodeURIComponent(key)}`, {
      method: 'PUT',
      headers: {
        ...(await authHeader()),
        'Content-Type': file.type || 'application/octet-stream',
        'X-Cache-Control': 'public, max-age=31536000, immutable',
      },
      body: file,
      signal: controller.signal,
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(`R2 upload failed (${res.status}): ${detail}`);
    }
    return r2PublicUrl(bucket, path);
  })();
  return Promise.race([upload, deadline]).finally(() => clearTimeout(timer));
}

/**
 * Ký presigned GET URL cho file R2 riêng tư qua Worker (Phase 2).
 * Trả null khi lỗi → caller fallback giá trị gốc.
 */
export async function signR2(bucket: string, path: string, expiresIn: number): Promise<string | null> {
  if (!STORAGE_GATEWAY) return null;
  const key = `${bucket}/${path}`;
  try {
    const res = await fetch(
      `${STORAGE_GATEWAY}/sign?key=${encodeURIComponent(key)}&exp=${expiresIn}`,
      { headers: await authHeader() },
    );
    if (!res.ok) return null;
    const j = (await res.json().catch((): null => null)) as { url?: string } | null;
    return j?.url || null;
  } catch {
    return null;
  }
}
