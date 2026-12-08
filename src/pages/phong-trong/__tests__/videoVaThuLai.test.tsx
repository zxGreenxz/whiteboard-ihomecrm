// @vitest-environment jsdom
// Đợt 2 (06/12/2026): video gửi RIÊNG (không trộn vào lô 10 ảnh, quá lớn/không gửi được tệp thì lùi về link);
// «Thử lại» trên máy tính tải về như lần bấm đầu (lỗi Đợt 1: luôn ra bảng lô chia sẻ); link «Tải ảnh này».
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DetailSheet } from '../PhongTrongSheet';
import { SaveImagesView } from '../SaveImagesPanel';
import { SAMPLE_BUILDINGS } from '../sampleData';

const nav = navigator as Navigator & { share?: unknown; canShare?: unknown; clipboard?: unknown };
type ShareData = { title?: string; text?: string; url?: string; files?: File[] };
const flush = () => act(async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0)); });

/** Điện thoại chia sẻ tệp được (canShare từ chối quá 10 tệp như Chromium). */
function phone(share = vi.fn<(d: ShareData) => Promise<void>>().mockResolvedValue(undefined)) {
  Object.defineProperty(nav, 'share', { value: share, configurable: true });
  Object.defineProperty(nav, 'canShare', { value: (d: ShareData) => (d.files?.length ?? 0) <= 10, configurable: true });
  return share;
}
/** Máy tính: chuột (pointer: fine), không chia sẻ tệp. */
function desktop() {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (q: string) => ({ matches: q === '(pointer: fine)', media: q, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false }),
  });
}
/** Bắt mọi <a>.click() (tải ảnh/video) thay vì để jsdom điều hướng. */
function spyAnchors() {
  const clicked: { href: string; download: string; target: string }[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    clicked.push({ href: this.href, download: this.download, target: this.target });
  });
  return clicked;
}
const image = () => new Response(new Blob(['x'], { type: 'image/jpeg' }), { headers: { 'content-type': 'image/jpeg' } });

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  for (const key of ['share', 'canShare', 'clipboard']) Reflect.deleteProperty(nav, key);
  Reflect.deleteProperty(window, 'matchMedia');
});

const base = SAMPLE_BUILDINGS[0].rooms[0];
const video = '/tour.MP4?version=2';
const renderSheet = (images: string[], onToast = vi.fn()) => {
  const room = { ...base, images };
  render(<DetailSheet room={room} buildings={SAMPLE_BUILDINGS} onClose={vi.fn()} onToast={onToast} onGo={vi.fn()} show />);
  return { onToast, room };
};

describe('«Thử lại» đi đúng đường của lần bấm đầu', () => {
  it('máy tính: tải hỏng → «Thử lại» tải về bằng <a download>, KHÔNG ra bảng lô chia sẻ', async () => {
    desktop();
    Object.defineProperty(URL, 'createObjectURL', { value: vi.fn(() => 'blob:anh'), configurable: true });
    Object.defineProperty(URL, 'revokeObjectURL', { value: vi.fn(), configurable: true });
    const clicked = spyAnchors();
    let up = false;
    vi.stubGlobal('fetch', vi.fn(async () => (up ? image() : new Response('', { status: 503 }))));
    const { onToast } = renderSheet(['/anh-1.jpg', '/anh-2.jpg']);

    fireEvent.click(screen.getByRole('button', { name: 'Tải ảnh' }));
    const retry = await screen.findByRole('button', { name: 'Thử lại' });
    expect(clicked).toHaveLength(0);

    up = true;
    fireEvent.click(retry);
    await waitFor(() => expect(clicked).toHaveLength(2), { timeout: 3000 });
    expect(clicked.every((c) => c.download.endsWith('.jpg'))).toBe(true);
    expect(screen.queryByRole('dialog', { name: 'Lưu ảnh về máy' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Lưu ảnh 1/ })).toBeNull();
    await waitFor(() => expect(onToast).toHaveBeenCalledWith('Đã gửi lệnh tải 2 ảnh — kiểm tra thư mục Tải về'));
  });
});

describe('video gửi riêng, không trộn vào lô ảnh', () => {
  it('điện thoại: «Gửi video» chuẩn bị tệp rồi gửi ĐÚNG một tệp video, lô ảnh không có video', async () => {
    const share = phone();
    vi.stubGlobal('fetch', vi.fn(async (u: RequestInfo | URL) => String(u).includes('tour')
      ? new Response(new Blob(['0123456789'], { type: 'video/mp4' }), { headers: { 'content-type': 'video/mp4', 'content-length': '10' } })
      : image()));
    renderSheet(['/anh-1.jpg', video, '/anh-2.jpg']);
    expect(screen.getByText('Video gửi riêng, không kèm lô ảnh')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Gửi video' }));
    const dialog = await screen.findByRole('dialog', { name: 'Gửi video phòng' });
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Gửi video' }));
    expect(share).toHaveBeenCalledTimes(1); // trong chính cú chạm
    const sent = share.mock.calls[0][0];
    expect(sent.files).toHaveLength(1);
    expect(sent.files![0].type).toBe('video/mp4');
    expect(sent.files![0].name).toMatch(/-video\.mp4$/);
    await flush();
    expect(screen.queryByRole('dialog', { name: 'Gửi video phòng' })).toBeNull();

    // Nút ảnh: ảnh đã tải sẵn (2 ≤ 10) → gửi một chạm, chỉ ảnh, không có tệp video.
    fireEvent.click(screen.getByRole('button', { name: 'Chia sẻ' }));
    const photos = share.mock.calls[1][0].files!;
    expect(photos).toHaveLength(2);
    expect(photos.every((f) => f.type.startsWith('image/'))).toBe(true);
  });

  it('video quá lớn: không gửi tệp, báo trung thực kèm dung lượng, sao chép link được', async () => {
    const share = phone();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(nav, 'clipboard', { value: { writeText }, configurable: true });
    vi.stubGlobal('fetch', vi.fn(async (u: RequestInfo | URL) => String(u).includes('tour')
      ? new Response(new Blob(['v'], { type: 'video/mp4' }), { headers: { 'content-type': 'video/mp4', 'content-length': String(50 * 1024 * 1024) } })
      : image()));
    const { onToast } = renderSheet([video, '/anh-1.jpg']);

    fireEvent.click(screen.getByRole('button', { name: 'Gửi video' }));
    const dialog = await screen.findByRole('dialog', { name: 'Gửi video phòng' });
    await within(dialog).findByText(/Video 50,0 MB quá lớn để gửi thành tệp/);
    expect(within(dialog).queryByRole('button', { name: 'Gửi video' })).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Gửi link video' })).toBeTruthy();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Sao chép link video' }));
    await flush();
    expect(writeText).toHaveBeenCalledWith(video);
    expect(onToast).toHaveBeenCalledWith('Đã sao chép link video — dán vào Zalo để gửi khách');
    expect(share.mock.calls.some(([d]) => d.files?.some((f) => f.type.startsWith('video/')))).toBe(false);
  });

  it('máy tính: «Tải video» mở link tải riêng, câu báo KHÔNG nói «đã tải»', () => {
    desktop();
    const clicked = spyAnchors();
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const { onToast, room } = renderSheet([video, '/anh-1.jpg']);

    fireEvent.click(screen.getByRole('button', { name: 'Tải video' }));
    expect(clicked).toHaveLength(1);
    expect(clicked[0].download).toBe(`${room.buildingName}-${room.code}-video.mp4`);
    expect(clicked[0].target).toBe('_blank');
    expect(fetchSpy).not.toHaveBeenCalled(); // không kéo cả video vào bộ nhớ trên máy tính
    const message = String(onToast.mock.calls[0][0]);
    expect(message).toContain('Đã mở link tải video');
    expect(message).not.toMatch(/đã tải/i);
  });
});

describe('màn «Lưu ảnh»: link tải từng ảnh', () => {
  it('có link Worker thì hiện «Tải ảnh này» đúng tên tệp; không có thì chỉ ảnh', () => {
    render(<SaveImagesView title="Lưu ảnh về máy" hint="Nhấn giữ ảnh" actions={[]} onClose={vi.fn()} images={[
      { src: '/a.jpg', alt: 'Ảnh 1', download: { href: 'https://storage.example.test/file?key=a&dl=1&name=503-01.jpg', name: '503-01.jpg' } },
      { src: '/b.jpg', alt: 'Ảnh 2' },
    ]} />);
    const links = screen.getAllByRole('link', { name: 'Tải ảnh này' });
    expect(links).toHaveLength(1);
    expect(links[0].getAttribute('href')).toContain('dl=1');
    expect(links[0].getAttribute('download')).toBe('503-01.jpg');
    expect(screen.getAllByRole('img')).toHaveLength(2);
  });
});
