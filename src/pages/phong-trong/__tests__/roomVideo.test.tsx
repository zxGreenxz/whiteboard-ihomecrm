// @vitest-environment jsdom
import { fireEvent, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { DetailSheet } from '../PhongTrongSheet';
import { SAMPLE_BUILDINGS } from '../sampleData';

const nav = navigator as Navigator & { share?: unknown; canShare?: unknown };
const canShareFiles = () => {
  Object.defineProperty(nav, 'share', { value: vi.fn(), configurable: true });
  Object.defineProperty(nav, 'canShare', { value: () => true, configurable: true });
};
afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(nav, 'share');
  Reflect.deleteProperty(nav, 'canShare');
  Reflect.deleteProperty(nav, 'connection');
});

const photos = ['/cover.jpg', '/detail.jpg'];
const video = '/tour.MP4?version=2';
const room = { ...SAMPLE_BUILDINGS[0].rooms[0], images: [photos[0], video, photos[1]] };
const props = { room, buildings: SAMPLE_BUILDINGS, onClose: vi.fn(), onToast: vi.fn(), onGo: vi.fn() };

it('shows videos before the original photos and only prefetches photos for sharing', () => {
  // Tải sẵn chỉ ở máy chia sẻ tệp được (điện thoại có bảng chia sẻ).
  canShareFiles();
  const fetchFile = vi.fn().mockResolvedValue(new Response(new Blob(['photo'], { type: 'image/jpeg' })));
  vi.stubGlobal('fetch', fetchFile);
  const { container, rerender } = render(<DetailSheet {...props} show />);
  const items = [...container.querySelectorAll('.gallery video, .gallery img')];
  expect(items.map(item => item.getAttribute('src'))).toEqual([video, ...photos]);
  expect(items[0].tagName).toBe('VIDEO');
  expect(items[0].hasAttribute('controls')).toBe(true);
  expect(fetchFile.mock.calls.map(([url]) => url)).toEqual(photos);
  fireEvent.click(items[1]);
  expect(container.querySelector('.lb-slide video')).toBeTruthy();
  rerender(<DetailSheet {...props} show={false} />);
  expect(container.querySelector('video')).toBeNull();
});

it('does not download original photos on open when the device cannot share files', () => {
  const fetchFile = vi.fn().mockResolvedValue(new Response(new Blob(['photo'], { type: 'image/jpeg' })));
  vi.stubGlobal('fetch', fetchFile);
  render(<DetailSheet {...props} show />);
  expect(fetchFile).not.toHaveBeenCalled();
});

it('skips prefetch when Data Saver is on even if files can be shared', () => {
  canShareFiles();
  Object.defineProperty(nav, 'connection', { value: { saveData: true }, configurable: true });
  const fetchFile = vi.fn();
  vi.stubGlobal('fetch', fetchFile);
  render(<DetailSheet {...props} show />);
  expect(fetchFile).not.toHaveBeenCalled();
});
