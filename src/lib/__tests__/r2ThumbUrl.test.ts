// Ảnh thu nhỏ R2 (Cloudflare Image Transformations) MẶC ĐỊNH TẮT — zone ảnh chưa bật, /cdn-cgi/image/ trả 404
// (06/12/2026). Link tải từng ảnh qua Worker /file?dl=1 — Worker cũ bỏ qua tham số lạ nên chỉ mở ảnh.
import { afterEach, describe, expect, it, vi } from 'vitest';

const BASE = 'https://img.example.test';
const GATEWAY = 'https://storage.example.test';

async function load(resize?: string) {
  vi.resetModules();
  vi.stubEnv('VITE_R2_PUBLIC_BASE', BASE);
  vi.stubEnv('VITE_STORAGE_GATEWAY', GATEWAY);
  vi.stubEnv('VITE_R2_IMAGE_RESIZE', resize ?? '');
  return import('../storage/r2Config');
}
afterEach(() => { vi.unstubAllEnvs(); });

const photo = `${BASE}/room-sale-images/org/b1/phòng 503/anh%201.jpg`;

describe('r2ThumbUrl', () => {
  it('cờ tắt (mặc định): trả NGUYÊN URL gốc', async () => {
    const m = await load();
    expect(m.R2_IMAGE_RESIZE).toBe(false);
    expect(m.r2ThumbUrl(photo, 720)).toBe(photo);
  });

  it('VITE_R2_IMAGE_RESIZE=1: ảnh R2 đi qua /cdn-cgi/image với bề ngang đã chặn', async () => {
    const m = await load('1');
    expect(m.R2_IMAGE_RESIZE).toBe(true);
    expect(m.r2ThumbUrl(`${BASE}/room-sale-images/a/b.jpg?v=2`, 720))
      .toBe(`${BASE}/cdn-cgi/image/width=720,quality=75,format=auto,fit=scale-down/room-sale-images/a/b.jpg`);
    expect(m.r2ThumbUrl(`${BASE}/room-sale-images/a/b.jpg`, 10)).toContain('width=64,');
    expect(m.r2ThumbUrl(`${BASE}/room-sale-images/a/b.jpg`, 9000)).toContain('width=2000,');
  });

  it('không phải ảnh R2, là video, hay bề ngang hỏng: trả nguyên', async () => {
    const m = await load('1');
    expect(m.r2ThumbUrl('https://xyz.supabase.co/storage/v1/object/public/a.jpg', 720)).toBe('https://xyz.supabase.co/storage/v1/object/public/a.jpg');
    expect(m.r2ThumbUrl(`${BASE}/room-sale-images/a/tour.MP4`, 720)).toBe(`${BASE}/room-sale-images/a/tour.MP4`);
    expect(m.r2ThumbUrl(`${BASE}/room-sale-images/a/b.jpg`, Number.NaN)).toBe(`${BASE}/room-sale-images/a/b.jpg`);
    expect(m.r2ThumbUrl('', 720)).toBe('');
  });
});

describe('corsDownloadUrl', () => {
  it('ghép key + dl=1 + tên tệp an toàn qua Worker /file', async () => {
    const m = await load();
    const url = new URL(m.corsDownloadUrl(photo, '950NK/503:01.jpg'));
    expect(url.origin + url.pathname).toBe(`${GATEWAY}/file`);
    expect(url.searchParams.get('key')).toBe('room-sale-images/org/b1/phòng 503/anh 1.jpg');
    expect(url.searchParams.get('dl')).toBe('1');
    expect(url.searchParams.get('name')).toBe('950NK-503-01.jpg');
    // Ký tự điều khiển liền nhau gộp thành một «-»; tên chỉ còn khoảng trắng thì bỏ tham số name.
    expect(new URL(m.corsDownloadUrl(photo, 'a\u0001\u0002b.jpg')).searchParams.get('name')).toBe('a-b.jpg');
    expect(new URL(m.corsDownloadUrl(photo, '   ')).searchParams.has('name')).toBe(false);
  });

  it('URL không phải R2 → trả nguyên (không hỏng ảnh cũ trên Supabase Storage)', async () => {
    const m = await load();
    expect(m.corsDownloadUrl('/anh-1.jpg', 'x.jpg')).toBe('/anh-1.jpg');
  });
});
