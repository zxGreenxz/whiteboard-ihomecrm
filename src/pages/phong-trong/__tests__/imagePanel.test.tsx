// @vitest-environment jsdom
// Nút «Tải ảnh» / «Chia sẻ» của thẻ phòng: mỗi lần chia sẻ ≤10 ảnh, ảnh chưa sẵn thì bảng lô (mỗi nút một cú chạm),
// máy không chia sẻ tệp / webview thì màn «Lưu ảnh» nhấn giữ; Esc đóng lớp trên cùng trước; không còn nút Tim.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DetailSheet } from '../PhongTrongSheet';
import { SAMPLE_BUILDINGS } from '../sampleData';

const nav = navigator as Navigator & { share?: unknown; canShare?: unknown };
type ShareData = { title?: string; text?: string; files?: File[] };

/** Như Chromium: canShare từ chối quá 10 tệp (kMaxSharedFileCount). */
function stubShare(share = vi.fn<(data: ShareData) => Promise<void>>().mockResolvedValue(undefined)) {
  Object.defineProperty(nav, 'share', { value: share, configurable: true });
  Object.defineProperty(nav, 'canShare', { value: (d: ShareData) => (d.files?.length ?? 0) <= 10, configurable: true });
  return share;
}
const stubImages = () => vi.stubGlobal('fetch', vi.fn(async () => new Response(new Blob(['x'], { type: 'image/jpeg' }), { headers: { 'content-type': 'image/jpeg' } })));
const flush = () => act(async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0)); });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  for (const key of ['share', 'canShare', 'userAgent']) Reflect.deleteProperty(nav, key);
});

const base = SAMPLE_BUILDINGS[0].rooms[0];
const roomWith = (n: number) => ({ ...base, images: Array.from({ length: n }, (_, i) => `/anh-${i + 1}.jpg`) });
const renderSheet = (n: number, extra: Partial<Parameters<typeof DetailSheet>[0]> = {}) => {
  const props = { room: roomWith(n), buildings: SAMPLE_BUILDINGS, onClose: vi.fn(), onToast: vi.fn(), onGo: vi.fn(), show: true, ...extra };
  return { ...render(<DetailSheet {...props} />), props };
};

describe('chia sẻ theo lô ≤10 ảnh', () => {
  it('18 ảnh: bảng tiến độ rồi hai nút «Lưu ảnh 1–10» / «Lưu ảnh 11–18», mỗi nút gửi đúng lô', async () => {
    const share = stubShare();
    stubImages();
    renderSheet(18);
    fireEvent.click(screen.getByRole('button', { name: 'Tải ảnh' }));
    expect(screen.getByRole('dialog', { name: 'Lưu ảnh về máy' })).toBeTruthy();
    const first = await screen.findByRole('button', { name: 'Lưu ảnh 1–10' });
    const second = screen.getByRole('button', { name: 'Lưu ảnh 11–18' });
    fireEvent.click(first);
    expect(share).toHaveBeenCalledTimes(1); // gọi ngay trong cú chạm
    expect(share.mock.calls[0][0].files).toHaveLength(10);
    expect(share.mock.calls[0][0].text).toBeUndefined();
    await flush();
    expect(first.className).toContain('sent');
    fireEvent.click(second);
    expect(share.mock.calls[1][0].files).toHaveLength(8);
    expect(document.body.textContent).not.toMatch(/bấm lần nữa/i);
  });

  it('Chia sẻ 18 ảnh: lô đầu kèm tiêu đề + chữ, lô sau chỉ ảnh', async () => {
    const share = stubShare();
    stubImages();
    renderSheet(18);
    fireEvent.click(screen.getByRole('button', { name: 'Chia sẻ' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Gửi ảnh 1–10 + thông tin' }));
    expect(share.mock.calls[0][0]).toMatchObject({ title: expect.any(String), text: expect.stringContaining('Phòng') });
    fireEvent.click(screen.getByRole('button', { name: 'Gửi ảnh 11–18' }));
    expect(share.mock.calls[1][0].text).toBeUndefined();
    expect(share.mock.calls[1][0].files).toHaveLength(8);
  });

  it('ảnh đã tải sẵn và ≤10 tệp: chia sẻ ngay một chạm, không mở bảng', async () => {
    const share = stubShare();
    stubImages();
    renderSheet(3);
    await flush(); // tải sẵn khi mở thẻ (máy chia sẻ tệp được)
    fireEvent.click(screen.getByRole('button', { name: 'Chia sẻ' }));
    expect(share).toHaveBeenCalledTimes(1);
    expect(share.mock.calls[0][0].files).toHaveLength(3);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('bị từ chối thật (NotAllowedError, ảnh sẵn ≤10): lùi về màn «Lưu ảnh», có nút gửi thông tin', async () => {
    stubShare(vi.fn().mockRejectedValue(Object.assign(new Error('denied'), { name: 'NotAllowedError' })));
    stubImages();
    renderSheet(3);
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Chia sẻ' }));
    await flush();
    expect(screen.getByRole('dialog', { name: /^Lưu ảnh · / })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Gửi thông tin phòng' })).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/bấm lần nữa/i);
  });

  it('người dùng tự huỷ (AbortError): im lặng, không mở màn nào', async () => {
    stubShare(vi.fn().mockRejectedValue(Object.assign(new Error('abort'), { name: 'AbortError' })));
    stubImages();
    const { props } = renderSheet(3);
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Tải ảnh' }));
    await flush();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(props.onToast).not.toHaveBeenCalled();
  });
});

describe('máy không chia sẻ tệp được', () => {
  it('điện thoại / webview: màn «Lưu ảnh» xếp ảnh gốc để nhấn giữ, không tải blob', () => {
    const fetchFile = vi.fn();
    vi.stubGlobal('fetch', fetchFile);
    const { container } = renderSheet(4);
    fireEvent.click(screen.getByRole('button', { name: 'Tải ảnh' }));
    expect(screen.getByRole('dialog', { name: /^Lưu ảnh · / })).toBeTruthy();
    expect(container.ownerDocument.querySelectorAll('.ip-img')).toHaveLength(4);
    expect(fetchFile).not.toHaveBeenCalled();
  });

  it('trong Zalo: có nút «Sao chép link để mở bằng trình duyệt»', () => {
    Object.defineProperty(nav, 'userAgent', { value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Zalo iOS/24.05', configurable: true });
    vi.stubGlobal('fetch', vi.fn());
    renderSheet(4);
    fireEvent.click(screen.getByRole('button', { name: 'Tải ảnh' }));
    expect(screen.getByRole('button', { name: 'Sao chép link để mở bằng trình duyệt' })).toBeTruthy();
  });
});

describe('thanh nút và phím Esc', () => {
  it('Tải ảnh + Chia sẻ nằm trong thanh nút cố định; không còn nút Tim', () => {
    vi.stubGlobal('fetch', vi.fn());
    const { container } = renderSheet(2);
    const bar = container.querySelector('.sh-actions')!;
    expect(bar.textContent).toContain('Tải ảnh');
    expect(bar.textContent).toContain('Chia sẻ');
    expect(container.querySelector('.sh-actions2')).toBeNull();
    expect(screen.queryByRole('button', { name: /lưu phòng|yêu thích|bỏ lưu/i })).toBeNull();
    expect(screen.getByRole('button', { name: /Chỉ đường/ })).toBeTruthy();
  });

  it('Esc đóng bảng ảnh / khung xem ảnh trước, rồi mới đóng thẻ phòng', () => {
    vi.stubGlobal('fetch', vi.fn());
    const { container, props } = renderSheet(2);
    fireEvent.click(screen.getByRole('button', { name: 'Tải ảnh' }));
    expect(screen.getByRole('dialog', { name: /^Lưu ảnh · / })).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(props.onClose).not.toHaveBeenCalled();
    fireEvent.click(container.querySelector('.gallery img')!);
    expect(container.querySelector('.lb-slide')).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(container.querySelector('.lb-slide')).toBeNull();
    expect(props.onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });
});
