/** Bản nhẹ của ảnh phòng: kho tạo lúc nào, và trang link cho sale có hỏi đúng tên mà kho đã cất không. */
import { beforeEach, expect, it, vi } from 'vitest';
import deployment from '../../web-headers.json';
import worker, { type Env } from '../../infra/cloudflare-worker/src/index';

const KEY = 'room-sale-images/actor/phong-1.jpg';
const LIGHT = 'light-800/room-sale-images/actor/phong-1.jpg.webp';
const ORIGINAL = new Uint8Array([1, 2, 3, 4, 5, 6]).buffer;
const SMALL = new Uint8Array([7, 8]).buffer;

const store = new Map<string, { bytes: ArrayBuffer; httpMetadata: { contentType?: string; cacheControl?: string } }>();
const resize = vi.fn();
const write = vi.fn();
let later: Promise<unknown>[];

const env = {
  FILES: {
    head: async (key: string) => store.get(key) ?? null,
    get: async (key: string) => {
      const kept = store.get(key);
      return kept ? { ...kept, body: new Response(kept.bytes).body, arrayBuffer: async () => kept.bytes } : null;
    },
    put: write,
  },
  IMAGES: { input: () => ({ transform: (size: unknown) => ({ output: (format: unknown) => resize(size, format) }) }) },
  SUPABASE_URL: 'https://auth.example.test',
  R2_PUBLIC_BASE: 'https://img.example.test',
} as unknown as Env;

const call = (path: string, init?: RequestInit) => worker.fetch(
  new Request(`https://storage.example.test${path}`, init), env,
  { waitUntil: (work: Promise<unknown>) => { later.push(work); } } as unknown as Parameters<typeof worker.fetch>[2],
);
const upload = (key: string, contentType: string, body: Uint8Array<ArrayBuffer> = new Uint8Array(ORIGINAL)) => call(`/upload?key=${key}`, {
  method: 'PUT', body, headers: { Authorization: 'Bearer test', 'Content-Type': contentType, 'Content-Length': String(body.length) },
});
const light = (key: string) => call(`/light?key=${encodeURIComponent(key)}`);
const keep = (key: string, contentType: string) => store.set(key, { bytes: ORIGINAL, httpMetadata: { contentType } });

beforeEach(() => {
  store.clear();
  later = [];
  resize.mockReset().mockImplementation(async () => ({ response: () => new Response(SMALL) }));
  write.mockReset().mockImplementation(async (key: string, bytes: ArrayBuffer, options: { httpMetadata: { contentType: string } }) => { store.set(key, { bytes, ...options }); });
  vi.stubGlobal('fetch', async () => Response.json({ id: 'actor' }));
  return () => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.resetModules(); };
});

it('đăng ảnh: trả lời ngay, làm bản nhẹ sau, cất đúng chỗ trang link sẽ hỏi; ảnh gốc giữ nguyên', async () => {
  let finish = () => {};
  resize.mockReturnValue(new Promise((done) => { finish = () => done({ response: () => new Response(SMALL) }); }));
  const answer = await upload(KEY, 'image/jpeg');
  expect(answer.status).toBe(200);
  expect([...store.keys()]).toEqual([KEY]);

  finish();
  await Promise.all(later);
  expect([...store.keys()]).toEqual([KEY, LIGHT]);
  expect(store.get(LIGHT)).toMatchObject({ bytes: SMALL, httpMetadata: { contentType: 'image/webp', cacheControl: expect.stringContaining('immutable') } });
  expect(store.get(KEY)!.bytes).toEqual(ORIGINAL);
  // Chỉ thu nhỏ, không bao giờ phóng to ảnh vốn đã bé.
  expect(resize).toHaveBeenCalledWith({ width: 800, fit: 'scale-down' }, expect.objectContaining({ format: 'image/webp' }));

  vi.stubEnv('VITE_R2_PUBLIC_BASE', 'https://img.example.test');
  vi.stubEnv('VITE_STORAGE_GATEWAY', 'https://storage.example.test');
  vi.resetModules();
  const { lightPhotoUrls } = await import('../../src/lib/storage/r2Config');
  const { url } = await answer.json() as { url: string };
  expect(lightPhotoUrls(url)).toEqual([`https://img.example.test/${LIGHT}`, `https://storage.example.test/light?key=${encodeURIComponent(KEY)}`, url]);
});

it('thu nhỏ hỏng hoặc hết lượt trong tháng: ảnh vẫn đăng được, lượt xem sau tạo bù', async () => {
  resize.mockRejectedValueOnce(new Error('9422')).mockRejectedValueOnce(new Error('9422'));
  expect((await upload(KEY, 'image/jpeg')).status).toBe(200);
  await expect(Promise.all(later)).resolves.toBeDefined();
  expect((await light(KEY)).status).toBe(500);
  expect([...store.keys()]).toEqual([KEY]);

  expect((await light(KEY)).status).toBe(200);
  expect([...store.keys()]).toEqual([KEY, LIGHT]);
});

it('ảnh cũ: chỉ thu nhỏ một lần, các lượt sau lấy bản đã cất', async () => {
  keep(KEY, 'image/jpeg');
  for (let turn = 0; turn < 3; turn++) {
    const answer = await light(KEY);
    expect(answer.headers.get('Content-Type')).toBe('image/webp');
    expect(answer.headers.get('Cache-Control')).toContain('immutable');
    expect(await answer.arrayBuffer()).toEqual(SMALL);
  }
  expect(resize).toHaveBeenCalledTimes(1);
});

it('hai người hỏi cùng lúc: kho từ chối một lượt ghi mà cả hai vẫn nhận được ảnh', async () => {
  keep(KEY, 'image/jpeg');
  write.mockRejectedValueOnce(new Error('ghi quá nhanh vào cùng một tên'));
  const answers = await Promise.all([light(KEY), light(KEY)]);
  expect(answers.map((answer) => answer.status)).toEqual([200, 200]);
  expect(await answers[0]!.arrayBuffer()).toEqual(SMALL);
  expect([...store.keys()]).toEqual([KEY, LIGHT]);
});

it('video không có bản nhẹ, lúc đăng cũng như lúc hỏi', async () => {
  const clip = 'room-sale-images/actor/tour.mp4';
  expect((await upload(clip, 'video/mp4', new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 105, 115, 111, 109]))).status).toBe(200);
  expect(later).toEqual([]);
  expect((await light(clip)).status).toBe(404);
  expect(resize).not.toHaveBeenCalled();
});

it('chỉ làm cho ảnh phòng có thật: không đụng kho riêng tư, không làm bản nhẹ của bản nhẹ', async () => {
  keep('payment-receipts/actor/bien-lai.jpg', 'image/jpeg');
  keep(LIGHT, 'image/webp');
  expect((await light('payment-receipts/actor/bien-lai.jpg')).status).toBe(403);
  expect((await light(LIGHT)).status).toBe(403);
  expect((await light('room-sale-images/../payment-receipts/actor/bien-lai.jpg')).status).toBe(403);
  expect((await call('/light')).status).toBe(403);
  expect((await light('room-sale-images/actor/khong-co.jpg')).status).toBe(404);
  expect(resize).not.toHaveBeenCalled();
  expect(store.size).toBe(2);
});

it('web thật cho trình duyệt tải ảnh từ mọi địa chỉ mà trang link sẽ thử', async () => {
  vi.stubEnv('VITE_R2_PUBLIC_BASE', 'https://img.chillhome.io.vn');
  vi.stubEnv('VITE_STORAGE_GATEWAY', 'https://storage.chillhome.io.vn');
  vi.resetModules();
  const { lightPhotoUrls } = await import('../../src/lib/storage/r2Config');
  const policy = deployment.headers.flatMap((rule) => rule.headers).find((header) => header.key === 'Content-Security-Policy');
  const allowed = policy?.value.split(';').map((part) => part.trim().split(/\s+/)).find(([name]) => name === 'img-src');
  const origins = lightPhotoUrls(`https://img.chillhome.io.vn/${KEY}`).map((url) => new URL(url).origin);
  expect(new Set(origins)).toEqual(new Set(['https://img.chillhome.io.vn', 'https://storage.chillhome.io.vn']));
  expect(allowed).toEqual(expect.arrayContaining(origins));
});
