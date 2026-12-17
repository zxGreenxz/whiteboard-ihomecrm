import { describe, expect, it } from 'vitest';
import worker from '../../infra/cloudflare-worker/src/index';
import { attachmentDisposition, MAX_DOWNLOAD_NAME_CHARS } from '../../infra/cloudflare-worker/src/download-name';

// Worker ảnh R2 (infra/cloudflare-worker): GET /file thêm tuỳ chọn tải về `dl=1&name=<tên>` cho nút «Tải ảnh» của trang
// «Phòng trống» công khai. Không có dl=1 thì header y như cũ; prefix room-sale-images/, kiểm key, CORS, cache giữ nguyên.
// R2 giả trong bộ nhớ; không gọi mạng.
const KEY = 'room-sale-images/00000000-0000-4000-8000-000000000001/1733400000-abc.jpg';
const objects: Record<string, { body: string; contentType?: string }> = {
  [KEY]: { body: 'jpeg-bytes', contentType: 'image/jpeg' },
  'room-sale-images/u/anh-toa.png': { body: 'png-bytes', contentType: 'image/png' },
  'room-sale-images/u/khong-loai': { body: 'raw' },
  'room-sale-docs/u/hop-dong.pdf': { body: 'pdf', contentType: 'application/pdf' },
};
const env = {
  FILES: {
    get: async (key: string) => (objects[key] ? { body: objects[key].body, httpMetadata: { contentType: objects[key].contentType } } : null),
  },
  SUPABASE_URL: 'https://example.invalid', SUPABASE_ANON_KEY: 'anon', R2_PUBLIC_BASE: 'https://img.example.invalid',
  ALLOWED_ORIGINS: 'https://app.example.invalid',
} as unknown as Parameters<typeof worker.fetch>[1];
const get = (query: Record<string, string>) =>
  worker.fetch(new Request(`https://storage.example.invalid/file?${new URLSearchParams(query)}`, { headers: { Origin: 'https://khach.example.invalid' } }), env);
const headersOf = (res: Response) => Object.fromEntries([...res.headers.entries()].sort());

describe('GET /file không có dl=1: y như cũ', () => {
  it('trả đúng ba header cũ (Content-Type, Cache-Control immutable, CORS *), không có Content-Disposition', async () => {
    const res = await get({ key: KEY });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('jpeg-bytes');
    expect(headersOf(res)).toEqual({ 'access-control-allow-origin': '*', 'cache-control': 'public, max-age=31536000, immutable', 'content-type': 'image/jpeg' });
    for (const dl of ['0', 'true', '']) expect((await get({ key: KEY, dl, name: 'Phòng 101' })).headers.has('content-disposition')).toBe(false);
  });

  it('kiểm key và prefix bucket công khai như cũ, kể cả khi có dl=1', async () => {
    expect((await get({ key: 'room-sale-docs/u/hop-dong.pdf', dl: '1', name: 'x' })).status).toBe(403);
    expect((await get({ key: 'room-sale-images/../room-sale-docs/u/hop-dong.pdf', dl: '1' })).status).toBe(400);
    expect((await get({ key: 'room-sale-images/u/khong-co.jpg', dl: '1' })).status).toBe(404);
  });
});

describe('GET /file?dl=1&name=…: tải về với tên đã lọc', () => {
  it('tên có dấu: bản ASCII bỏ dấu + bản UTF-8 mã hoá RFC 8187; đuôi theo Content-Type; giữ CORS và cache', async () => {
    const res = await get({ key: KEY, dl: '1', name: 'Phòng 101 – Đường Trần Thái Tông' });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toBe(
      "attachment; filename=\"Phong 101 _ Duong Tran Thai Tong.jpg\"; filename*=UTF-8''Ph%C3%B2ng%20101%20%E2%80%93%20%C4%90%C6%B0%E1%BB%9Dng%20Tr%E1%BA%A7n%20Th%C3%A1i%20T%C3%B4ng.jpg");
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    expect(res.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(res.headers.get('content-type')).toBe('image/jpeg');
  });

  it('bỏ / \\ " ` và ký tự điều khiển (CR/LF không chèn được header); không còn ký tự nào ngoài phạm vi an toàn', () => {
    const value = attachmentDisposition('45/3 "TTT"\\`P101`\r\nSet-Cookie: x=1\u0000', 'image/jpeg', KEY);
    expect(value).not.toMatch(/[\r\n]/);
    expect(value.includes('\u0000')).toBe(false);
    expect(value).toBe("attachment; filename=\"45 3 TTT P101 Set-Cookie x_1.jpg\"; filename*=UTF-8''45%203%20TTT%20P101%20Set-Cookie%20x%3D1.jpg");
    const ascii = /filename="([^"]*)"/.exec(value)![1];
    expect(ascii).toMatch(/^[A-Za-z0-9 ._()-]+$/);
    expect(/filename\*=UTF-8''(.*)$/.exec(value)![1]).toMatch(/^[A-Za-z0-9%._~-]+$/);
  });

  it('đuôi theo loại thật của object, không theo chữ client gửi; tên dài cắt còn giới hạn nhưng giữ đuôi', async () => {
    expect((await get({ key: 'room-sale-images/u/anh-toa.png', dl: '1', name: 'anh.JPG' })).headers.get('content-disposition'))
      .toBe("attachment; filename=\"anh.png\"; filename*=UTF-8''anh.png");
    const long = attachmentDisposition('ả'.repeat(300), 'image/webp', KEY);
    const full = decodeURIComponent(/filename\*=UTF-8''(.*)$/.exec(long)![1]);
    expect(full).toBe(`${'ả'.repeat(MAX_DOWNLOAD_NAME_CHARS)}.webp`);
    expect(/filename="([^"]*)"/.exec(long)![1]).toBe(`${'a'.repeat(MAX_DOWNLOAD_NAME_CHARS)}.webp`);
  });

  it('thiếu tên hoặc tên chỉ còn ký tự bị bỏ ⇒ lấy tên object trong key; loại không biết ⇒ không tự thêm đuôi', async () => {
    expect((await get({ key: KEY, dl: '1' })).headers.get('content-disposition'))
      .toBe("attachment; filename=\"1733400000-abc.jpg\"; filename*=UTF-8''1733400000-abc.jpg");
    expect(attachmentDisposition(' /\\"` ', 'image/png', 'room-sale-images/u/anh-toa.png'))
      .toBe("attachment; filename=\"anh-toa.png\"; filename*=UTF-8''anh-toa.png");
    expect((await get({ key: 'room-sale-images/u/khong-loai', dl: '1', name: 'Tệp' })).headers.get('content-disposition'))
      .toBe("attachment; filename=\"Tep\"; filename*=UTF-8''T%E1%BB%87p");
    // Tên toàn chữ không có bản ASCII (vd chữ Hán) ⇒ bản ASCII «anh», bản UTF-8 giữ nguyên.
    expect(attachmentDisposition('房间', 'image/jpeg', KEY)).toBe("attachment; filename=\"anh.jpg\"; filename*=UTF-8''%E6%88%BF%E9%97%B4.jpg");
  });
});
