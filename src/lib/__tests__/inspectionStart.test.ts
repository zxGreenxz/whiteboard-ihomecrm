import { beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetGpsCache, rememberGpsFix } from '@/lib/gpsFix';
import {
  fullStartBlock,
  fullStartBlockCopy,
  fullOverrideText,
  fullOverrides,
  fullTierSummary,
  groupChecklist,
  isMissingStartSignature,
  locateForFullStart,
  startCheckNote,
  startInspectionArgs,
} from '@/lib/inspectionStart';

type Success = (pos: GeolocationPosition) => void;
type Failure = (err: GeolocationPositionError) => void;

function fakeGeo() {
  const watches: { ok: Success; fail: Failure }[] = [];
  const cleared: number[] = [];
  return {
    watches, cleared,
    geolocation: {
      watchPosition: (ok: Success, fail?: Failure | null) => { watches.push({ ok, fail: fail ?? (() => {}) }); return watches.length; },
      clearWatch: (id: number) => { cleared.push(id); },
    },
    emit(lat: number, lng: number, accuracy: number) {
      watches[watches.length - 1]!.ok({ coords: { latitude: lat, longitude: lng, accuracy } } as GeolocationPosition);
    },
    fail(code: number) {
      watches[watches.length - 1]!.fail({ code, PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 } as GeolocationPositionError);
    },
  };
}

function manualTimer() {
  let fn: (() => void) | null = null;
  return { setTimer: (f: () => void) => { fn = f; return 1; }, clearTimer: () => { fn = null; }, fire: () => fn?.() };
}

beforeEach(() => { __resetGpsCache(); });

describe('locateForFullStart', () => {
  it('trả ngay khi có toạ độ đủ tốt và dừng theo dõi vị trí', async () => {
    const geo = fakeGeo(); const timer = manualTimer();
    const job = locateForFullStart({ geolocation: geo.geolocation, now: () => 1000, ...timer });
    geo.emit(10.8, 106.7, 12);
    await expect(job.promise).resolves.toEqual({ state: 'ok', fix: { lat: 10.8, lng: 106.7, accuracy: 12, at: 1000 } });
    expect(geo.cleared).toEqual([1]);
  });

  it('toạ độ kém thì chờ tới hết giờ rồi gửi toạ độ tốt nhất', async () => {
    const geo = fakeGeo(); const timer = manualTimer();
    const job = locateForFullStart({ geolocation: geo.geolocation, now: () => 1000, ...timer });
    geo.emit(10.8, 106.7, 400);
    geo.emit(10.81, 106.7, 150);
    geo.emit(10.82, 106.7, 300);
    timer.fire();
    await expect(job.promise).resolves.toMatchObject({ state: 'ok', fix: { lat: 10.81, accuracy: 150 } });
  });

  it('không có toạ độ nào tới hết giờ thì báo timeout', async () => {
    const geo = fakeGeo(); const timer = manualTimer();
    const job = locateForFullStart({ geolocation: geo.geolocation, ...timer });
    timer.fire();
    await expect(job.promise).resolves.toEqual({ state: 'timeout', fix: null });
  });

  it('bị chặn quyền hoặc máy không có định vị thì trả ngay', async () => {
    const geo = fakeGeo(); const timer = manualTimer();
    const denied = locateForFullStart({ geolocation: geo.geolocation, ...timer });
    geo.fail(1);
    await expect(denied.promise).resolves.toEqual({ state: 'denied', fix: null });
    await expect(locateForFullStart({ geolocation: null, ...manualTimer() }).promise).resolves.toEqual({ state: 'unavailable', fix: null });
  });

  it('toạ độ trong bộ nhớ dùng được ngay; bấm Thử lại (hạn 0) thì lấy mới', async () => {
    rememberGpsFix({ lat: 1, lng: 2, accuracy: 10, at: 5000 });
    const geo = fakeGeo();
    const cached = locateForFullStart({ geolocation: geo.geolocation, now: () => 6000, maxCacheAgeMs: 30_000, ...manualTimer() });
    await expect(cached.promise).resolves.toMatchObject({ state: 'ok', fix: { lat: 1 } });
    expect(geo.cleared).toEqual([1]);
    const timer = manualTimer();
    const fresh = locateForFullStart({ geolocation: geo.geolocation, now: () => 6000, maxCacheAgeMs: 0, ...timer });
    timer.fire();
    await expect(fresh.promise).resolves.toEqual({ state: 'timeout', fix: null });
  });

  it('huỷ giữa chừng thì dừng theo dõi và không trả kết quả', async () => {
    const geo = fakeGeo(); const timer = manualTimer();
    const job = locateForFullStart({ geolocation: geo.geolocation, ...timer });
    const settled = vi.fn();
    void job.promise.then(settled);
    job.cancel();
    timer.fire();
    await Promise.resolve();
    expect(geo.cleared).toEqual([1]);
    expect(settled).not.toHaveBeenCalled();
  });
});

describe('startInspectionArgs', () => {
  it('QUICK và lần gọi không vị trí giữ ba tham số cũ', () => {
    const base = { p_building: 'b', p_type: 'QUICK', p_paired_income_expense_id: null };
    expect(startInspectionArgs({ buildingId: 'b', type: 'QUICK', location: { state: 'ok', fix: { lat: 1, lng: 2, accuracy: 3, at: 0 } } })).toEqual(base);
    expect(startInspectionArgs({ buildingId: 'b', type: 'FULL' })).toEqual({ ...base, p_type: 'FULL' });
  });

  it('FULL gửi toạ độ, sai số và trạng thái vị trí', () => {
    expect(startInspectionArgs({ buildingId: 'b', type: 'FULL', pairedIncomeExpenseId: 'ie',
      location: { state: 'ok', fix: { lat: 10.8, lng: 106.7, accuracy: 12.345, at: 0 } } }))
      .toEqual({ p_building: 'b', p_type: 'FULL', p_paired_income_expense_id: 'ie', p_lat: 10.8, p_lng: 106.7, p_accuracy_m: 12.3, p_gps_state: 'ok' });
    expect(startInspectionArgs({ buildingId: 'b', type: 'FULL', location: { state: 'denied', fix: null } }))
      .toMatchObject({ p_lat: null, p_lng: null, p_accuracy_m: null, p_gps_state: 'denied' });
  });

  it('nhận ra máy chủ chưa có tham số vị trí', () => {
    expect(isMissingStartSignature({ code: 'PGRST202' })).toBe(true);
    expect(isMissingStartSignature({ code: 'P0001' })).toBe(false);
    expect(isMissingStartSignature(null)).toBe(false);
  });
});

describe('lỗi chặn bắt đầu FULL', () => {
  const far = { code: 'P0001', hint: 'full_start_location', message: 'Bạn đang cách toà 1112 m.',
    details: '{"reason": "out_of_range", "radius_m": 70, "accuracy_m": 15, "distance_m": 1112}' };

  it('đọc lý do và số đo từ DETAIL', () => {
    expect(fullStartBlock(far)).toEqual({ reason: 'out_of_range', message: 'Bạn đang cách toà 1112 m.', distanceM: 1112, radiusM: 70, accuracyM: 15 });
    expect(fullStartBlock({ ...far, details: 'không phải JSON' })).toMatchObject({ reason: 'no_gps', distanceM: null });
    expect(fullStartBlock({ ...far, details: '{"reason":"not_sent"}' })).toMatchObject({ reason: 'not_sent' });
    expect(fullStartBlock({ ...far, hint: null })).toBeNull();
    expect(fullStartBlock(new Error('x'))).toBeNull();
  });

  it('chữ hiển thị nói còn cách bao xa và cách làm tiếp', () => {
    const copy = fullStartBlockCopy(fullStartBlock(far)!);
    expect(copy.title).toBe('Bạn chưa ở toà');
    expect(copy.body).toBe('Máy báo bạn đang cách toà 1112 m (sai số ±15 m). Cần đứng trong 70 m quanh toà mới bắt đầu kiểm tra FULL được.');
    expect(copy.steps.join(' ')).toContain('Thử lại');
    const noGps = fullStartBlockCopy({ reason: 'no_gps', message: '', distanceM: null, radiusM: 70, accuracyM: null });
    expect(noGps.title).toBe('Chưa lấy được vị trí');
    expect(noGps.steps.join(' ')).toContain('Bật định vị');
  });

  it('ghi chú khi được bắt đầu nhưng chưa xác nhận vị trí', () => {
    expect(startCheckNote({ status: 'no_coords', distance_m: null, accuracy_m: null, enforced: true })).toContain('chưa có toạ độ');
    expect(startCheckNote({ status: 'out_of_range', distance_m: 480, accuracy_m: 10, enforced: false })).toBe('Lúc bắt đầu, máy báo bạn cách toà 480 m.');
    expect(startCheckNote({ status: 'ok', distance_m: 20, accuracy_m: 10, enforced: true })).toBeNull();
    expect(startCheckNote(undefined)).toBeNull();
  });
});

describe('groupChecklist', () => {
  it('danh sách cũ không có kind: một nhóm không tiêu đề, giữ thứ tự', () => {
    const items = [{ key: 'pccc', done: true }, { key: 'tu_dien', done: false }];
    expect(groupChecklist(items)).toEqual([{ kind: 'other', title: '', items, done: 1 }]);
  });

  it('chia theo tầng, khu chung, ngẫu nhiên, phòng trống và đếm tiến độ', () => {
    const groups = groupChecklist([
      { key: 'nha_xe', kind: 'fixed', done: false },
      { key: 'hanh_lang_t1', kind: 'floor', done: true },
      { key: 'pccc', kind: 'random', done: false },
      { key: 'phong_trong', kind: 'vacant', done: false },
      { key: 'hanh_lang_t2', kind: 'floor', done: true },
      { key: 'la', kind: 'khac', done: false },
    ]);
    expect(groups.map((g) => [g.title, g.done, g.items.length])).toEqual([
      ['Hành lang từng tầng', 2, 2], ['Khu chung', 0, 1], ['Mục ngẫu nhiên hôm nay', 0, 1], ['Phòng trống', 0, 1], ['Mục khác', 0, 1],
    ]);
    expect(groups[0]!.items.map((i) => i.key)).toEqual(['hanh_lang_t1', 'hanh_lang_t2']);
  });
});

describe('fullTierSummary', () => {
  it('đọc mức theo cỡ toà, cùng mặc định với máy chủ', () => {
    expect(fullTierSummary({})).toEqual({
      tiers: [
        { label: 'Đến 9 phòng', items: 7, photos: 7, minutes: 10 },
        { label: '10–19 phòng', items: 10, photos: 10, minutes: 12 },
        { label: 'Từ 20 phòng', items: 12, photos: 12, minutes: 15 },
      ],
      randomMin: 1, gpsRequired: false,
    });
    const custom = fullTierSummary({ size_breaks: [10, 20], items_min: [5, 8, 10], photos_min: [4, 5, 7],
      dwell_min_minutes: [8, 12, 18], random_min: 0, full_start_gps_required: true });
    expect(custom.tiers.map((t) => [t.label, t.items, t.photos, t.minutes])).toEqual([
      ['Đến 10 phòng', 5, 5, 8], ['11–20 phòng', 8, 8, 12], ['Từ 21 phòng', 10, 10, 15]]);
    expect(custom).toMatchObject({ randomMin: 0, gpsRequired: true });
    expect(fullTierSummary({ full_start_gps_required: 'true', items_min: [1, 'x', 3] }).gpsRequired).toBe(false);
  });
});

describe('fullOverrides', () => {
  it('liệt kê toà có mức riêng, cùng luật đọc với máy chủ', () => {
    const list = fullOverrides({ building_overrides: {
      a: { items_min: 3, photos_min: 3, skip: ['nha_xe', 'san_thuong'] },
      b: { dwell_min_minutes: 40, photos_min: -2, items_min: 2.6 },
      c: { items_min: '3', skip: 'nha_xe' },
      d: 'x',
      e: { skip: [1, 'khu_phoi'] },
    } });
    expect(list).toEqual([
      { buildingId: 'a', items: 3, photos: 3, minutes: null, skip: ['nha_xe', 'san_thuong'] },
      { buildingId: 'b', items: 3, photos: 0, minutes: 15, skip: [] },
      { buildingId: 'e', items: null, photos: null, minutes: null, skip: ['khu_phoi'] },
    ]);
    expect(fullOverrideText(list[0]!)).toBe('3 việc · 3 ảnh · phút theo cỡ toà · bỏ nhà xe, sân thượng');
    expect(fullOverrideText(list[2]!)).toBe('việc theo cỡ toà · ảnh theo cỡ toà · phút theo cỡ toà · bỏ khu_phoi');
    expect(fullOverrides({})).toEqual([]);
    expect(fullOverrides({ building_overrides: [] })).toEqual([]);
    expect(fullOverrides(null)).toEqual([]);
  });
});
