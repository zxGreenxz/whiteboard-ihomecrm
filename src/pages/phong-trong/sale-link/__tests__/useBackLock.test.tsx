// @vitest-environment jsdom
/** Nút quay lại thật của trình duyệt (kể cả luật bỏ qua nấc khi chưa ai chạm) kiểm bằng E2E; ở đây kiểm phần của trang. */
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useBackLock, type Layer } from '../useBackLock';

const room: Layer = { kind: 'room', id: 'Toà A-101' };
const roomInUrl = () => new URLSearchParams(window.location.search).get('phong');
const openPage = (url = '/r/thu', keepZoomed: () => boolean = () => false) => {
  // Một nấc sạch cho mỗi ca: đứng ở đây là «trang vừa mở».
  window.history.pushState({ usr: null, key: 'router' }, '', url);
  return renderHook(() => useBackLock(keepZoomed));
};
const back = () => act(async () => {
  const popped = new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));
  window.history.back();
  await popped;
});
const touch = () => act(() => { window.dispatchEvent(new Event('pointerup')); });

beforeEach(() => { window.history.pushState(null, '', '/truoc-do'); });
afterEach(cleanup);

describe('quay lại chỉ đóng thứ đang mở', () => {
  it('xem phòng → quay lại về danh sách → quay lại nữa thì hỏi, chưa thoát', async () => {
    const { result } = openPage();
    act(() => result.current.open(room));
    expect(result.current.layers).toEqual([room]);
    expect(roomInUrl()).toBe('Toà A-101');
    await back();
    expect(result.current).toMatchObject({ layers: [], leaving: false });
    expect(roomInUrl()).toBeNull();
    await back();
    expect(result.current.leaving).toBe(true);
    expect(window.location.pathname).toBe('/r/thu');
  });

  it('«Ở lại» dựng lại chốt chặn: lần sau lỡ tay vẫn được hỏi', async () => {
    const { result } = openPage();
    touch();
    await back();
    expect(result.current.leaving).toBe(true);
    act(() => result.current.stay());
    expect(result.current).toMatchObject({ layers: [], leaving: false });
    await back();
    expect(result.current.leaving).toBe(true);
  });

  it('ảnh đang phóng to: quay lại không đóng ảnh; ảnh cỡ thường thì đóng luôn trong một lần', async () => {
    let zoomed = true;
    const { result } = openPage('/r/thu', () => zoomed);
    for (const layer of [room, { kind: 'photo' }, { kind: 'zoom' }] as Layer[]) act(() => result.current.open(layer));
    await back();
    expect(result.current.layers).toEqual([room, { kind: 'photo' }]);

    act(() => result.current.open({ kind: 'zoom' }));
    zoomed = false;
    await back();
    await waitFor(() => expect(result.current.layers).toEqual([room]));
  });

  it('bấm ✕ đóng một lượt mọi lớp phía trên và trả lại đúng nấc lịch sử', async () => {
    const { result } = openPage();
    for (const layer of [room, { kind: 'photo' }, { kind: 'zoom' }] as Layer[]) act(() => result.current.open(layer));
    act(() => result.current.closeFrom(0));
    await waitFor(() => expect(result.current.layers).toEqual([]));
    expect(result.current.leaving).toBe(false);
    await back();
    expect(result.current.leaving).toBe(true);
  });

  it('đổi sang phòng khác thì thay tại chỗ, không chồng thêm nấc', async () => {
    const { result } = openPage();
    act(() => result.current.open(room));
    act(() => result.current.open({ kind: 'room', id: 'Toà A-102' }, { replaceTop: true }));
    expect(result.current.layers).toEqual([{ kind: 'room', id: 'Toà A-102' }]);
    await back();
    expect(result.current.layers).toEqual([]);
  });
});

describe('mở lại đúng chỗ', () => {
  it('đường dẫn có phòng: mở thẳng phòng đó; chạm một cái là quay lại về danh sách chứ không văng ra', async () => {
    const { result } = openPage('/r/thu?phong=To%C3%A0+A-101');
    expect(result.current.layers).toEqual([room]);
    touch();
    await back();
    expect(result.current).toMatchObject({ layers: [], leaving: false });
  });

  it('tải lại trang giữ nguyên lớp đang xem', () => {
    const first = openPage();
    act(() => first.result.current.open({ kind: 'list' }));
    first.unmount();
    expect(renderHook(() => useBackLock(() => false)).result.current.layers).toEqual([{ kind: 'list' }]);
  });

  it('không ghi đè phần react-router cất trong lịch sử; dữ liệu lạ thì bỏ qua', () => {
    const { result } = openPage();
    act(() => result.current.open(room));
    expect(window.history.state).toMatchObject({ key: 'router' });
    window.history.replaceState({ saleLink: [room, { kind: 'la' }, null, 'x'] }, '');
    expect(renderHook(() => useBackLock(() => false)).result.current.layers).toEqual([room]);
  });
});

it('trình duyệt lùi mà không báo thì trang tự đọc lại, không kẹt', async () => {
  vi.useFakeTimers();
  const go = vi.spyOn(window.history, 'go').mockImplementation(() => undefined);
  try {
    const { result } = openPage();
    act(() => result.current.open(room));
    act(() => result.current.closeFrom(0));
    // Đang chờ lùi thì cú bấm chồng lên không được làm lệch nấc.
    act(() => result.current.open({ kind: 'list' }));
    expect(result.current.layers).toEqual([room]);
    window.history.replaceState({ saleLink: [] }, '', '/r/thu');
    act(() => { vi.advanceTimersByTime(1000); });
    expect(result.current.layers).toEqual([]);
    expect(go).toHaveBeenCalledTimes(1);
  } finally {
    go.mockRestore();
    vi.useRealTimers();
  }
});
