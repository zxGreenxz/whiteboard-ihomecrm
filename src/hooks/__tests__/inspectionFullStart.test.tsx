// @vitest-environment jsdom
// Bắt đầu kiểm tra FULL: gửi vị trí, hiện khối bị chặn kèm khoảng cách và nút Thử lại,
// nhóm danh sách việc theo tầng; máy chủ cũ chưa nhận vị trí thì gọi lại ba tham số.
import { cleanup, fireEvent, render, renderHook, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';

const h = vi.hoisted(() => ({ rpc: vi.fn(), close: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: h.rpc } }));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ data: { id: 'user-demo' } }) }));
vi.mock('@/components/tasks/JobCaptureCamera', () => ({ default: () => null }));
vi.mock('@/lib/storage', () => ({ uploadFile: vi.fn() }));
vi.mock('@/components/ui/storage-image', () => ({ StorageImage: () => null }));
vi.mock('@/lib/authSession', () => ({ getSessionUserId: async () => 'user-demo' }));

import InspectionRunner from '@/components/inspections/InspectionRunner';
import { useSubmitInspectionPhoto } from '@/hooks/useMyDay';
import { __resetGpsCache } from '@/lib/gpsFix';

const session = {
  session_id: 'session-demo', type: 'FULL', status: 'open', session_date: '2026-12-18',
  checklist: [
    { key: 'hanh_lang_t1', label: 'Hành lang tầng 1', required: true, done: true, floor: 1, kind: 'floor' },
    { key: 'hanh_lang_t2', label: 'Hành lang tầng 2', required: true, done: false, floor: 2, kind: 'floor' },
    { key: 'san_thuong', label: 'Sân thượng / mái', required: true, done: false, kind: 'fixed' },
    { key: 'pccc', label: 'PCCC — bình + lối thoát', required: true, done: false, random: true, kind: 'random' },
  ],
  reqs: { rooms: 8, size_idx: 0, photos_min: 7, dwell_min_seconds: 600, items_required: 4, random_count: 1, items_short: 0, start_gps_required: true },
  photos_count: 1, dwell_seconds: 0, started_at: '2026-12-18T01:00:00Z', slot_counts: { hanh_lang_t1: 1 },
  start_check: { status: 'no_coords', distance_m: null, accuracy_m: null, enforced: true },
};
const far = { code: 'P0001', hint: 'full_start_location', message: 'Bạn đang cách toà 1112 m.',
  details: '{"reason": "out_of_range", "radius_m": 70, "accuracy_m": 15, "distance_m": 1112}' };

let client: QueryClient;
beforeEach(() => {
  h.rpc.mockReset(); h.close.mockReset(); __resetGpsCache();
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
});
afterEach(() => { cleanup(); client.clear(); });
const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;

/** Trả lời RPC theo tên hàm; `start` quyết định từng lần gọi start_inspection. */
function routeRpc(start: (args: Record<string, unknown>) => { data: unknown; error: unknown }) {
  h.rpc.mockImplementation(async (fn: string, args: Record<string, unknown>) => {
    if (fn === 'start_inspection') return start(args);
    if (fn === 'get_acceptance_geofence_config') return { data: { enabled: true, radius_m: 70 }, error: null };
    return { data: null, error: null };
  });
}

describe('InspectionRunner — bắt đầu FULL theo vị trí', () => {
  it('bị chặn vì ở xa: nói còn cách bao xa, Thử lại gửi lại và mở được phiên nhóm theo tầng', async () => {
    let calls = 0;
    routeRpc(() => (++calls === 1 ? { data: null, error: far } : { data: session, error: null }));
    render(<InspectionRunner open onOpenChange={h.close} buildingId="building-demo" buildingName="Toà Demo" type="FULL" />, { wrapper });

    const block = await screen.findByTestId('full-start-block');
    expect(block.textContent).toContain('Bạn chưa ở toà');
    expect(block.textContent).toContain('Máy báo bạn đang cách toà 1112 m (sai số ±15 m). Cần đứng trong 70 m quanh toà');
    expect(screen.queryByRole('button', { name: 'Hoàn tất' })).toBeNull();
    // jsdom không có định vị ⇒ gửi rõ là máy không lấy được vị trí, không im lặng bỏ tham số.
    expect(h.rpc).toHaveBeenCalledWith('start_inspection', expect.objectContaining({ p_type: 'FULL', p_lat: null, p_gps_state: 'unavailable' }));

    fireEvent.click(within(block).getByRole('button', { name: /Thử lại/ }));
    await screen.findByRole('button', { name: 'Hoàn tất' });
    expect(calls).toBe(2);
    expect(screen.queryByTestId('full-start-block')).toBeNull();
    const floors = screen.getByRole('region', { name: 'Hành lang từng tầng' });
    expect(within(floors).getByText('1/2')).toBeTruthy();
    // Tên từng tầng hiện nguyên văn; tầng 1 đã có 1 ảnh nên kèm nhãn số ảnh.
    expect(within(floors).getAllByRole('button').map((b) => b.textContent)).toEqual(['Hành lang tầng 11 ảnh', 'Hành lang tầng 2']);
    expect(screen.getByRole('region', { name: 'Khu chung' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Mục ngẫu nhiên hôm nay' })).toBeTruthy();
    expect(screen.getByTestId('full-start-note').textContent).toContain('chưa có toạ độ');
    expect(screen.getByText(/Cần ≥7 ảnh/)).toBeTruthy();
    // Danh sách theo tầng dài hơn màn điện thoại: hộp phải tự cuộn để còn bấm được Hoàn tất.
    expect(screen.getByRole('dialog').className).toEqual(expect.stringMatching(/(^|\s)max-h-\[90dvh\](\s|$)/));
    expect(screen.getByRole('dialog').className).toEqual(expect.stringMatching(/(^|\s)overflow-y-auto(\s|$)/));
  });

  it('Thử lại đo vị trí mới: không dùng lại toạ độ trình duyệt còn giữ từ lần bấm trước', async () => {
    // Máy giả: lần đo đầu ở xa; trình duyệt chỉ đo lại khi maximumAge = 0, không thì trả toạ độ cũ.
    let here = { latitude: 10.51, longitude: 106.5, accuracy: 15 };
    const asked: PositionOptions[] = [];
    let last: typeof here | null = null;
    const geolocation = {
      watchPosition: (ok: PositionCallback, _fail: PositionErrorCallback, opts?: PositionOptions) => {
        asked.push(opts ?? {});
        const coords = last && opts?.maximumAge !== 0 ? last : here;
        last = coords;
        queueMicrotask(() => ok({ coords, timestamp: Date.now() } as unknown as GeolocationPosition));
        return asked.length;
      },
      clearWatch: () => {},
    };
    Object.defineProperty(navigator, 'geolocation', { configurable: true, value: geolocation });
    try {
      let calls = 0;
      routeRpc(() => (++calls === 1 ? { data: null, error: far } : { data: session, error: null }));
      render(<InspectionRunner open onOpenChange={h.close} buildingId="building-demo" buildingName="Toà Demo" type="FULL" />, { wrapper });
      const block = await screen.findByTestId('full-start-block');
      here = { latitude: 10.5, longitude: 106.5, accuracy: 8 };
      fireEvent.click(within(block).getByRole('button', { name: /Thử lại/ }));
      await screen.findByRole('button', { name: 'Hoàn tất' });
      const starts = h.rpc.mock.calls.filter((c) => c[0] === 'start_inspection').map((c) => c[1] as Record<string, unknown>);
      expect(starts.map((a) => a.p_lat)).toEqual([10.51, 10.5]);
      expect(asked.at(-1)).toMatchObject({ maximumAge: 0 });
    } finally {
      Reflect.deleteProperty(navigator, 'geolocation');
    }
  });

  it('lỗi khác vẫn là "chưa xác nhận được", không hiện khối vị trí', async () => {
    routeRpc(() => ({ data: null, error: { code: 'XX000', message: 'boom' } }));
    render(<InspectionRunner open onOpenChange={h.close} buildingId="building-demo" buildingName="Toà Demo" type="FULL" />, { wrapper });
    await screen.findByText('Chưa xác nhận được phiên kiểm tra.');
    expect(screen.queryByTestId('full-start-block')).toBeNull();
  });

  it('QUICK gửi cả trạng thái khi không có GPS', async () => {
    routeRpc(() => ({ data: { ...session, type: 'QUICK', checklist: [{ key: 'pccc', label: 'PCCC', required: true, done: false }], start_check: null }, error: null }));
    render(<InspectionRunner open onOpenChange={h.close} buildingId="building-demo" buildingName="Toà Demo" type="QUICK" />, { wrapper });
    await screen.findByRole('button', { name: 'Hoàn tất' });
    const startCall = h.rpc.mock.calls.find((c) => c[0] === 'start_inspection')!;
    expect(startCall[1]).toMatchObject({ p_building: 'building-demo', p_type: 'QUICK', p_gps_state: 'unavailable', p_lat: null });
  });
});

describe('useStartInspection qua màn kiểm tra', () => {
  it('không tự thử lại bằng lệnh không có vị trí khi máy chủ báo PGRST202', async () => {
    routeRpc(() => ({ data: null, error: { code: 'PGRST202', message: 'Could not find the function' } }));
    render(<InspectionRunner open onOpenChange={h.close} buildingId="building-demo" buildingName="Toà Demo" type="FULL" />, { wrapper });
    await screen.findByText('Chưa xác nhận được phiên kiểm tra.');
    expect(h.rpc.mock.calls.filter((c) => c[0] === 'start_inspection')).toHaveLength(1);
  });
  it.each(['FULL', 'QUICK'] as const)('%s đo lại khi hoàn tất và cho thử lại sau lỗi GPS', async (type) => {
    const calls: Record<string, unknown>[] = [];
    h.rpc.mockImplementation(async (fn: string, args: Record<string, unknown>) => {
      if (fn === 'start_inspection') return { data: { ...session, type }, error: null };
      if (fn === 'complete_inspection') {
        calls.push(args);
        return { data: null, error: far };
      }
      return { data: { enabled: true, radius_m: 70 }, error: null };
    });
    render(<InspectionRunner open onOpenChange={h.close} buildingId="building-demo" buildingName="Toà Demo" type={type} />, { wrapper });
    const button = await screen.findByRole('button', { name: 'Hoàn tất' });
    for (const n of [1, 2]) {
      fireEvent.click(button);
      expect((await screen.findByTestId('finish-location-error')).textContent).toContain('Toà Demo');
      expect(calls).toHaveLength(n);
      expect(calls[n-1]).toMatchObject({ p_gps_state: 'unavailable', p_lat: null, p_lng: null });
      expect(h.close).not.toHaveBeenCalled();
    }
  });
});

describe('useSubmitInspectionPhoto', () => {
  it('gửi giờ bấm chụp của camera; thiếu thì gửi giờ nộp như trước', async () => {
    h.rpc.mockResolvedValue({ data: { accepted: true, geofence_status: 'ok', distance_m: 12 }, error: null });
    const { result } = renderHook(() => useSubmitInspectionPhoto(), { wrapper });
    const base = { sessionId: 's', slot: 'hanh_lang_t1', storagePath: 'u/inspections/s/1.jpg', sha256: 'h', lat: 1, lng: 2 };
    await result.current.mutateAsync({ ...base, capturedAt: '2026-12-18T01:02:03.000Z' });
    expect(h.rpc).toHaveBeenLastCalledWith('submit_inspection_photo', expect.objectContaining({ p_exif_time: '2026-12-18T01:02:03.000Z' }));
    await result.current.mutateAsync(base);
    expect(h.rpc.mock.lastCall?.[1]).toHaveProperty('p_exif_time', expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/));
  });
});
