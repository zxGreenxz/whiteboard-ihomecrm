// =============================================================================
// inspectionStart.ts — vị trí lúc bấm Bắt đầu kiểm tra FULL và lỗi chặn từ máy chủ.
//
// Máy chủ (`start_inspection`) tự đo khoảng cách bằng toạ độ toà và bán kính
// nghiệm thu; web chỉ gửi toạ độ đọc được, hoặc lý do không có toạ độ. Khi cờ
// `coverage_v5.full_start_gps_required` bật, máy chủ từ chối với
// HINT = 'full_start_location' và DETAIL = JSON {reason, distance_m, radius_m,
// accuracy_m}. Không phụ thuộc React để test bằng vitest (geolocation tiêm vào).
// =============================================================================
import { acquireGpsFix, type AcquireGpsOptions, type GpsFix } from '@/lib/gpsFix';

/** Trạng thái vị trí gửi kèm `p_gps_state`. */
export type StartGpsState = 'ok' | 'denied' | 'unavailable' | 'timeout';

export interface StartLocation {
  state: StartGpsState;
  fix: GpsFix | null;
}

/** Chờ tối đa bấy nhiêu để có toạ độ trước khi gửi «không có vị trí». */
export const START_GPS_WAIT_MS = 15_000;
/** Có toạ độ sai số trong mức này thì gửi ngay, không chờ thêm. */
export const START_GPS_GOOD_ACCURACY_M = 50;
/** Lần bấm đầu được dùng toạ độ vừa lấy trong 30 giây; bấm Thử lại thì lấy mới. */
export const START_GPS_CACHE_MS = 30_000;

export interface LocateOptions extends AcquireGpsOptions {
  waitMs?: number;
  goodAccuracyM?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

/**
 * Lấy toạ độ cho lần bắt đầu FULL: trả ngay khi có toạ độ đủ tốt, hết giờ chờ thì
 * trả toạ độ tốt nhất đã có, không có thì `timeout`. Quyền vị trí bị chặn hoặc
 * máy không có định vị thì trả ngay.
 */
export function locateForFullStart(opts: LocateOptions = {}): { promise: Promise<StartLocation>; cancel: () => void } {
  const waitMs = opts.waitMs ?? START_GPS_WAIT_MS;
  const goodAccuracyM = opts.goodAccuracyM ?? START_GPS_GOOD_ACCURACY_M;
  const setTimer = opts.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimer = opts.clearTimer ?? ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  let best: GpsFix | null = null;
  let done = false;
  let stop: () => void = () => {};
  let timer: unknown = null;
  let resolveFn: (value: StartLocation) => void = () => {};
  const promise = new Promise<StartLocation>((resolve) => { resolveFn = resolve; });
  const finish = (state: StartGpsState) => {
    if (done) return;
    done = true;
    if (timer !== null) clearTimer(timer);
    stop();
    resolveFn({ state, fix: state === 'ok' ? best : null });
  };
  timer = setTimer(() => finish(best ? 'ok' : 'timeout'), waitMs);
  stop = acquireGpsFix((fix, phase) => {
    if (fix && (!best || fix.accuracy <= best.accuracy || fix.at > best.at + 5_000)) best = fix;
    if (phase === 'denied' || phase === 'unavailable') finish(best ? 'ok' : phase);
    else if (phase === 'ok' && best && best.accuracy <= goodAccuracyM) finish('ok');
  }, opts);
  // acquireGpsFix có thể gọi lại ngay (toạ độ trong bộ nhớ) trước khi `stop` được gán.
  if (done) stop();
  return { promise, cancel: () => { if (!done) { done = true; if (timer !== null) clearTimer(timer); stop(); } } };
}

/** Tham số gửi `start_inspection`; QUICK và bản gọi không vị trí giữ nguyên ba tham số cũ. */
export function startInspectionArgs(args: {
  buildingId: string; type: 'FULL' | 'QUICK'; pairedIncomeExpenseId?: string; location?: StartLocation | null;
}): Record<string, unknown> {
  const base = { p_building: args.buildingId, p_type: args.type, p_paired_income_expense_id: args.pairedIncomeExpenseId ?? null };
  if (args.type !== 'FULL' || !args.location) return base;
  const fix = args.location.fix;
  return {
    ...base,
    p_lat: fix?.lat ?? null,
    p_lng: fix?.lng ?? null,
    p_accuracy_m: fix ? Math.round(fix.accuracy * 10) / 10 : null,
    p_gps_state: args.location.state,
  };
}

/** Máy chủ chưa nhận tham số vị trí (chưa áp migration): PostgREST báo không có hàm khớp. */
export function isMissingStartSignature(error: unknown): boolean {
  return !!error && typeof error === 'object' && (error as { code?: unknown }).code === 'PGRST202';
}

export type FullStartBlockReason = 'out_of_range' | 'no_gps' | 'not_sent';

export interface FullStartBlock {
  reason: FullStartBlockReason;
  message: string;
  distanceM: number | null;
  radiusM: number | null;
  accuracyM: number | null;
}

const num = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

/** Lỗi chặn bắt đầu FULL vì vị trí; lỗi khác trả null để màn hình xử lý như cũ. */
export function fullStartBlock(error: unknown): FullStartBlock | null {
  if (!error || typeof error !== 'object') return null;
  const e = error as { hint?: unknown; details?: unknown; message?: unknown };
  if (e.hint !== 'full_start_location') return null;
  let detail: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(typeof e.details === 'string' ? e.details : '');
    if (parsed && typeof parsed === 'object') detail = parsed as Record<string, unknown>;
  } catch {
    detail = {};
  }
  const reason: FullStartBlockReason =
    detail.reason === 'out_of_range' || detail.reason === 'not_sent' ? detail.reason : 'no_gps';
  return {
    reason,
    message: typeof e.message === 'string' ? e.message : '',
    distanceM: num(detail.distance_m),
    radiusM: num(detail.radius_m),
    accuracyM: num(detail.accuracy_m),
  };
}

/** Chữ hiển thị cho khối bị chặn: tiêu đề, câu chính, các bước làm tiếp. */
export function fullStartBlockCopy(block: FullStartBlock): { title: string; body: string; steps: string[] } {
  if (block.reason === 'out_of_range') {
    const accuracy = block.accuracyM !== null ? ` (sai số ±${Math.round(block.accuracyM)} m)` : '';
    return {
      title: 'Bạn chưa ở toà',
      body: `Máy báo bạn đang cách toà ${block.distanceM ?? '?'} m${accuracy}. Cần đứng trong ${block.radiusM ?? '?'} m quanh toà mới bắt đầu kiểm tra FULL được.`,
      steps: [
        'Đến toà rồi bấm Thử lại.',
        'Đang đứng tại toà mà vẫn báo xa: ra chỗ thoáng (sân, vỉa hè), đợi vài giây rồi bấm Thử lại.',
      ],
    };
  }
  if (block.reason === 'not_sent') {
    return { title: 'Cần tải lại ứng dụng', body: block.message, steps: ['Tải lại trang hoặc mở lại ứng dụng rồi bấm Bắt đầu lại.'] };
  }
  return {
    title: 'Chưa lấy được vị trí',
    body: 'Cần vị trí của bạn để xác nhận đang ở toà trước khi bắt đầu kiểm tra FULL.',
    steps: [
      'Bật định vị (GPS) của điện thoại.',
      'Cho phép ứng dụng hoặc trình duyệt dùng vị trí (biểu tượng ổ khoá cạnh địa chỉ trang, hoặc Cài đặt ứng dụng).',
      'Ra chỗ thoáng (sân, vỉa hè) rồi bấm Thử lại.',
    ],
  };
}

export interface StartCheck {
  status: string;
  distance_m: number | null;
  accuracy_m: number | null;
  enforced: boolean;
}

/** Ghi chú nhẹ khi được bắt đầu nhưng vị trí lúc bắt đầu chưa xác nhận được. */
export function startCheckNote(check: StartCheck | undefined): string | null {
  if (!check) return null;
  if (check.status === 'no_coords') return 'Toà chưa có toạ độ nên chưa kiểm được vị trí lúc bắt đầu.';
  if (check.status === 'out_of_range' && check.distance_m !== null) return `Lúc bắt đầu, máy báo bạn cách toà ${check.distance_m} m.`;
  return null;
}

export type ChecklistGroupKind = 'floor' | 'fixed' | 'random' | 'vacant' | 'other';

export interface ChecklistGroup<T> {
  kind: ChecklistGroupKind;
  title: string;
  items: T[];
  done: number;
}

const GROUP_ORDER: ChecklistGroupKind[] = ['floor', 'fixed', 'random', 'vacant', 'other'];
const GROUP_TITLE: Record<ChecklistGroupKind, string> = {
  floor: 'Hành lang từng tầng',
  fixed: 'Khu chung',
  random: 'Mục ngẫu nhiên hôm nay',
  vacant: 'Phòng trống',
  other: 'Mục khác',
};

/**
 * Chia danh sách việc theo nhóm máy chủ ghi ở `kind`. Danh sách cũ (QUICK, phiên mở
 * trước khi đổi luật) không có `kind` thì trả một nhóm không tiêu đề, hiển thị như cũ.
 */
export function groupChecklist<T extends { kind?: string; done: boolean }>(items: T[]): ChecklistGroup<T>[] {
  if (!items.some((item) => item.kind)) return [{ kind: 'other', title: '', items, done: items.filter((i) => i.done).length }];
  const groups = new Map<ChecklistGroupKind, T[]>();
  for (const item of items) {
    const kind: ChecklistGroupKind = GROUP_ORDER.includes(item.kind as ChecklistGroupKind) ? item.kind as ChecklistGroupKind : 'other';
    groups.set(kind, [...(groups.get(kind) ?? []), item]);
  }
  return GROUP_ORDER.filter((kind) => groups.has(kind)).map((kind) => {
    const list = groups.get(kind) ?? [];
    return { kind, title: GROUP_TITLE[kind], items: list, done: list.filter((i) => i.done).length };
  });
}

export interface FullTier { label: string; items: number; photos: number; minutes: number }
export interface FullTierSummary { tiers: FullTier[]; randomMin: number; gpsRequired: boolean }

/**
 * Mức FULL theo cỡ toà đọc từ `coverage_v5`, cùng mặc định và cùng cách so `<=` với
 * `v5_building_reqs` (số phút kẹp 15). Chỉ để hiển thị; máy chủ vẫn là nơi chấm.
 */
export function fullTierSummary(coverage: unknown): FullTierSummary {
  const c = coverage && typeof coverage === 'object' ? coverage as Record<string, unknown> : {};
  const triple = (value: unknown, fallback: [number, number, number]): [number, number, number] =>
    Array.isArray(value) && value.length >= 3 && value.slice(0, 3).every((v) => typeof v === 'number' && Number.isFinite(v))
      ? [value[0] as number, value[1] as number, value[2] as number] : fallback;
  const breaks = Array.isArray(c.size_breaks) && c.size_breaks.length >= 2 && c.size_breaks.slice(0, 2).every((v) => typeof v === 'number')
    ? [c.size_breaks[0] as number, c.size_breaks[1] as number] : [9, 19];
  const items = triple(c.items_min, [7, 10, 12]);
  const photos = triple(c.photos_min, [7, 10, 12]);
  const minutes = triple(c.dwell_min_minutes, [10, 12, 15]).map((m) => Math.min(m, 15));
  const labels = [`Đến ${breaks[0]} phòng`, `${breaks[0]! + 1}–${breaks[1]} phòng`, `Từ ${breaks[1]! + 1} phòng`];
  return {
    tiers: labels.map((label, i) => ({ label, items: items[i]!, photos: Math.max(photos[i]!, items[i]!), minutes: minutes[i]! })),
    randomMin: typeof c.random_min === 'number' ? c.random_min : 1,
    gpsRequired: c.full_start_gps_required === true,
  };
}

/** Mức riêng của một toà; `null` = khoá đó theo mức của cỡ toà. */
export interface FullOverride { buildingId: string; items: number | null; photos: number | null; minutes: number | null; skip: string[] }

/**
 * Toà có mức riêng trong `coverage_v5.building_overrides`, đọc cùng luật với `v5_building_reqs`: khoá là
 * số mới tính (kẹp 0–1000, phút kẹp 15), `skip` chỉ lấy chuỗi; toà không có khoá hợp lệ nào thì bỏ.
 * Chỉ để hiển thị; máy chủ vẫn là nơi chấm.
 */
export function fullOverrides(coverage: unknown): FullOverride[] {
  const c = coverage && typeof coverage === 'object' ? coverage as Record<string, unknown> : {};
  const map = c.building_overrides && typeof c.building_overrides === 'object' && !Array.isArray(c.building_overrides)
    ? c.building_overrides as Record<string, unknown> : {};
  const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v) ? Math.min(Math.max(v, 0), 1000) : null;
  return Object.entries(map).flatMap(([buildingId, raw]) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
    const o = raw as Record<string, unknown>;
    const items = num(o.items_min);
    const photos = num(o.photos_min);
    const minutes = num(o.dwell_min_minutes);
    const skip = Array.isArray(o.skip) ? o.skip.filter((k): k is string => typeof k === 'string') : [];
    if (items === null && photos === null && minutes === null && skip.length === 0) return [];
    return [{ buildingId, items: items === null ? null : Math.round(items), photos: photos === null ? null : Math.round(photos),
      minutes: minutes === null ? null : Math.min(minutes, 15), skip }];
  });
}

const SKIP_LABEL: Record<string, string> = { san_thuong: 'sân thượng', nha_xe: 'nhà xe' };

/** "3 việc · 3 ảnh · phút theo cỡ toà · bỏ nhà xe, sân thượng" */
export function fullOverrideText(o: FullOverride): string {
  const part = (value: number | null, unit: string) => value === null ? `${unit} theo cỡ toà` : `${value} ${unit}`;
  const parts = [part(o.items, 'việc'), part(o.photos, 'ảnh'), part(o.minutes, 'phút')];
  if (o.skip.length) parts.push(`bỏ ${o.skip.map((k) => SKIP_LABEL[k] ?? k).join(', ')}`);
  return parts.join(' · ');
}
