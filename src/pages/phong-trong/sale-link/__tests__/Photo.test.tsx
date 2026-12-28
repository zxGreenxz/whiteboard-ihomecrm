// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { makeBuilding, makeRoom } from './data';

vi.mock('../../useTracking', () => ({ useTrack: () => ({ track: vi.fn(), trackError: vi.fn() }) }));

const ORIGINAL = 'https://img.example.test/room-sale-images/u/a.jpg';
const OTHER = 'https://img.example.test/room-sale-images/u/b.jpg';
const kept = (src: string) => `${src.replace('/room-sale-images/', '/light-800/room-sale-images/')}.webp`;
const made = 'https://storage.example.test/light?key=room-sale-images%2Fu%2Fa.jpg';

/** Ảnh gốc được tải ngầm: test tự quyết lúc nào nó về, và về được hay không. */
let hidden: { src: string; naturalWidth: number; finish: () => void }[];
const arrive = (index: number, width = 1600) => act(async () => { Object.assign(hidden[index]!, { naturalWidth: width }); hidden[index]!.finish(); });
let Photo: typeof import('../Photo').Photo;
let ImageViewer: typeof import('../ImageViewer').ImageViewer;
let SavePhotos: typeof import('../SavePhotos').SavePhotos;
let fetchMedia: typeof import('../photoFiles').fetchMedia;
const shown = () => screen.getByRole<HTMLImageElement>('img');
const fail = () => fireEvent.error(shown());
const load = () => fireEvent.load(shown());

beforeAll(async () => {
  vi.stubEnv('VITE_R2_PUBLIC_BASE', 'https://img.example.test');
  vi.stubEnv('VITE_STORAGE_GATEWAY', 'https://storage.example.test');
  vi.resetModules();
  ({ Photo } = await import('../Photo'));
  ({ ImageViewer } = await import('../ImageViewer'));
  ({ SavePhotos } = await import('../SavePhotos'));
  ({ fetchMedia } = await import('../photoFiles'));
  return () => { vi.unstubAllEnvs(); vi.resetModules(); };
});
beforeEach(() => {
  hidden = [];
  vi.stubGlobal('Image', class {
    src = ''; naturalWidth = 0; finish = () => {};
    constructor() { hidden.push(this); }
    decode() { return new Promise<void>((done) => { this.finish = done; }); }
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('danh sách dùng bản nhẹ và dừng ở đó, không tải thêm ảnh gốc', () => {
  const settled = vi.fn();
  render(<Photo src={ORIGINAL} alt="Phòng" onSettled={settled} />);
  expect(shown().src).toBe(kept(ORIGINAL));
  expect(settled).not.toHaveBeenCalled();
  load();
  expect(settled).toHaveBeenCalledTimes(1);
  expect(hidden).toEqual([]);
  // Lớp `light` chặn nhấn giữ, để không ai lưu nhầm bản nhẹ.
  expect(shown().className).toBe('light');
});

it('kho chưa có bản nhẹ thì nhờ tạo, vẫn không được thì hiện ảnh gốc; hỏng cả ba mới thôi chờ', () => {
  const settled = vi.fn();
  render(<Photo src={ORIGINAL} alt="Phòng" onSettled={settled} />);
  fail();
  expect(shown().src).toBe(made);
  fail();
  expect(shown().src).toBe(ORIGINAL);
  expect(shown().className).toBe('');
  expect(settled).not.toHaveBeenCalled();
  fail();
  expect(settled).toHaveBeenCalledTimes(1);
  expect(shown().src).toBe(ORIGINAL);
});

it('xem phòng: bản nhẹ hiện trước, ảnh gốc về đủ mới thay vào', async () => {
  render(<Photo sharp src={ORIGINAL} alt="Phòng" />);
  expect(hidden).toEqual([]);
  load();
  expect(hidden.map((image) => image.src)).toEqual([ORIGINAL]);
  expect(shown().src).toBe(kept(ORIGINAL));
  await arrive(0);
  expect(shown().src).toBe(ORIGINAL);
  expect(shown().className).toBe('');
});

it('ảnh gốc không về được thì giữ bản nhẹ đang hiện', async () => {
  render(<Photo sharp src={ORIGINAL} alt="Phòng" />);
  load();
  await arrive(0, 0);
  expect(shown().src).toBe(kept(ORIGINAL));
});

it('sang ảnh khác khi ảnh gốc chưa về: bỏ lượt tải cũ, ảnh mới bắt đầu lại từ bản nhẹ', async () => {
  const view = render(<Photo sharp src={ORIGINAL} alt="Phòng" />);
  load();
  view.rerender(<Photo sharp src={OTHER} alt="Phòng" />);
  expect(hidden.map((image) => image.src)).toEqual(['']);
  expect(shown().src).toBe(kept(OTHER));
  load();
  // Ảnh cũ có về muộn cũng không được chen vào.
  await arrive(0);
  expect(shown().src).toBe(kept(OTHER));
  await arrive(1);
  expect(shown().src).toBe(OTHER);
});

it('ảnh nằm ngoài kho: dùng thẳng, không hỏi bản nhẹ', () => {
  render(<Photo sharp src="https://anh.test/a.jpg" alt="Phòng" />);
  load();
  expect(shown().src).toBe('https://anh.test/a.jpg');
  expect(hidden).toEqual([]);
});

const viewer = (src: string) => (
  <ImageViewer kind="photo" name="Ảnh phòng" heading={() => 'Phòng'} note="" src={src} alt="Ảnh 1" covered={false}
    zoomed={{ current: false }} onZoomed={vi.fn()} onClose={vi.fn()} />
);

it('xem cả màn hình: trong lúc chờ ảnh gốc đã thấy bản nhẹ, không phải khối tối', () => {
  const { container } = render(viewer(ORIGINAL));
  const soft = container.querySelector<HTMLImageElement>('.sl-view-soft img')!;
  expect(soft.src).toBe(kept(ORIGINAL));
  expect(container.querySelector('.sl-view-wait')).toBeTruthy();
  fireEvent.load(soft);
  expect(container.querySelector('.sl-view-wait')).toBeNull();
  const original = container.querySelector<HTMLImageElement>('img[alt="Ảnh 1"]')!;
  expect(original.src).toBe(ORIGINAL);
  // Mạng rớt giữa chừng: báo chưa tải được, ảnh đang thấy không biến mất.
  fireEvent.error(original);
  expect(screen.getByText(/Chưa tải được ảnh này/)).toBeTruthy();
  expect(container.querySelector<HTMLImageElement>('.sl-view-soft img')!.src).toBe(kept(ORIGINAL));
});

it('xem cả màn hình rồi sang ảnh sau: lớp bản nhẹ dựng lại, để khoảng chờ trước khi hiện tính từ đầu', () => {
  const { container, rerender } = render(viewer(ORIGINAL));
  const first = container.querySelector('.sl-view-soft')!;
  rerender(viewer(OTHER));
  const next = container.querySelector('.sl-view-soft')!;
  expect(next).not.toBe(first);
  expect(next.querySelector('img')!.src).toBe(kept(OTHER));
});

it('lưu ảnh về máy luôn lấy ảnh gốc', async () => {
  const get = vi.fn(async () => ({ ok: true, status: 200, blob: async () => new Blob(['ảnh'], { type: 'image/jpeg' }) }));
  vi.stubGlobal('fetch', get);
  await fetchMedia(ORIGINAL, 'phong-01');
  expect(get.mock.calls).toEqual([['https://storage.example.test/file?key=room-sale-images%2Fu%2Fa.jpg', undefined]]);
});

it('Zalo trên Android phải nhấn giữ từng ảnh: các ảnh đó là ảnh gốc và nhấn giữ được', () => {
  vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Linux; Android 15; wv) Chrome/149.0.0.0 Mobile Safari/537.36 Zalo android/500', maxTouchPoints: 5 });
  const room = makeRoom({ images: [ORIGINAL, OTHER] });
  render(<SavePhotos offer={{ room, building: makeBuilding({ rooms: [room] }) }} covered={false} copied={false} onCopy={vi.fn()} onCopyLink={vi.fn()} onClose={vi.fn()} say={vi.fn()} />);
  const photos = screen.getAllByRole<HTMLImageElement>('img');
  expect(photos.map((photo) => photo.src)).toEqual([ORIGINAL, OTHER]);
  expect(photos.map((photo) => photo.className)).toEqual(['', '']);
});
