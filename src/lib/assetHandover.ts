// Tài sản bàn giao theo hợp đồng (chủ chốt 25/12/2026): kiểu dòng tài sản dùng chung cho form hợp đồng, bản nháp, bản in,
// chuyển phòng, thanh lý và lịch sử. Thuần, không gọi mạng. Luật kiểm ở đây khớp `app_private.asset_handover_items_v1`.
import * as z from 'zod';
import type { Json } from '@/integrations/supabase/types';

export const ASSET_CONDITIONS = ['NEW', 'GOOD', 'FAIR', 'POOR', 'BROKEN'] as const;
export type AssetCondition = (typeof ASSET_CONDITIONS)[number];
export const ASSET_CONDITION_LABEL: Record<AssetCondition, string> = { NEW: 'Mới', GOOD: 'Tốt', FAIR: 'Khá', POOR: 'Kém', BROKEN: 'Hỏng' };
/** Nhãn cho giá trị đọc từ máy chủ: rỗng coi là «Tốt» như trang Tài sản, giá trị lạ hiện nguyên. */
export const assetConditionLabel = (value: string | null | undefined): string =>
  !value ? ASSET_CONDITION_LABEL.GOOD : ASSET_CONDITION_LABEL[value as AssetCondition] ?? value;

/** AGREED: danh sách ghi theo hợp đồng khi khách chưa tới ngày nhận phòng. */
export type AssetHandoverType = 'AGREED' | 'CHECK_IN' | 'CHECK_OUT';
export const ASSET_HANDOVER_TYPE_LABEL: Record<AssetHandoverType, string> = { AGREED: 'Theo hợp đồng, chưa nhận phòng', CHECK_IN: 'Nhận phòng', CHECK_OUT: 'Trả phòng' };

export const ASSET_RESULTS = ['OK', 'DAMAGED', 'MISSING'] as const;
export type AssetResult = (typeof ASSET_RESULTS)[number];
export const ASSET_RESULT_LABEL: Record<AssetResult, string> = { OK: 'Đủ', DAMAGED: 'Hư', MISSING: 'Mất' };

export const DEFAULT_ASSET_UNIT = 'cái';
export const MAX_ASSET_LINES = 200;
export const MAX_ASSET_PHOTOS = 30;

export const assetLineSchema = z.object({
  asset_id: z.string().nullable(),
  name: z.string(),
  quantity: z.number(),
  unit: z.string(),
  condition: z.enum(ASSET_CONDITIONS),
  note: z.string(),
  /** Chỉ có ở biên bản trả phòng. */
  result: z.enum(ASSET_RESULTS).optional(),
  affected_quantity: z.number().optional(),
}).strict();
export type AssetLine = z.infer<typeof assetLineSchema>;

export const emptyAssetLine = (): AssetLine => ({ asset_id: null, name: '', quantity: 1, unit: DEFAULT_ASSET_UNIT, condition: 'GOOD', note: '' });

const text = (value: unknown): string => typeof value === 'string' ? value.trim() : '';
const whole = (value: unknown, fallback: number): number => {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : fallback;
};

/**
 * Đọc cột `asset_handovers.items`. Ba dạng đang có: bản chụp {version,items:[{…}]}; chuỗi JSON {"items":["1 bàn"]} do trợ lý
 * Hermes ghi; chuỗi bất kỳ của hộp nhập cũ. Không dạng nào làm hỏng màn: phần không hiểu hiện thành tên món.
 */
export function parseAssetLines(raw: unknown): AssetLine[] {
  let value = raw;
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { return text(raw) ? [{ ...emptyAssetLine(), name: text(raw) }] : []; }
  }
  const rows = Array.isArray(value) ? value : value && typeof value === 'object' ? (value as { items?: unknown }).items : undefined;
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((row): AssetLine[] => {
    if (typeof row === 'string') return text(row) ? [{ ...emptyAssetLine(), name: text(row) }] : [];
    if (!row || typeof row !== 'object') return [];
    const item = row as Record<string, unknown>;
    if (!text(item.name)) return [];
    const quantity = whole(item.quantity, 1);
    const line: AssetLine = {
      asset_id: text(item.asset_id) || null, name: text(item.name), quantity, unit: text(item.unit) || DEFAULT_ASSET_UNIT,
      condition: ASSET_CONDITIONS.find(c => c === item.condition) ?? 'GOOD', note: text(item.note),
    };
    const result = ASSET_RESULTS.find(r => r === item.result);
    return [result ? { ...line, result, affected_quantity: result === 'OK' ? 0 : whole(item.affected_quantity, quantity) } : line];
  });
}

/** Câu báo lỗi đầu tiên của danh sách, hoặc null khi gửi được. Danh sách trống là hợp lệ: không chặn hợp đồng nào. */
export function assetLinesError(lines: readonly AssetLine[]): string | null {
  if (lines.length > MAX_ASSET_LINES) return `Danh sách tài sản tối đa ${MAX_ASSET_LINES} dòng.`;
  const seen = new Set<string>();
  for (const [index, line] of lines.entries()) {
    const at = `Tài sản dòng ${index + 1}`;
    if (!line.name.trim()) return `${at}: chưa có tên.`;
    if (line.name.trim().length > 200) return `${at}: tên tối đa 200 ký tự.`;
    if (!Number.isInteger(line.quantity) || line.quantity < 1 || line.quantity > 9999) return `${at} (${line.name.trim()}): số lượng phải là số nguyên từ 1 tới 9999.`;
    if (line.unit.length > 30) return `${at} (${line.name.trim()}): đơn vị tối đa 30 ký tự.`;
    if (line.note.length > 500) return `${at} (${line.name.trim()}): ghi chú tối đa 500 ký tự.`;
    if (line.asset_id && seen.has(line.asset_id)) return `${at} (${line.name.trim()}): món này đã có ở dòng trên.`;
    if (line.asset_id) seen.add(line.asset_id);
    if (line.result && line.result !== 'OK' && (!Number.isInteger(line.affected_quantity) || line.affected_quantity! < 1 || line.affected_quantity! > line.quantity)) {
      return `${at} (${line.name.trim()}): số lượng ${line.result === 'MISSING' ? 'mất' : 'hư'} phải từ 1 tới ${line.quantity}.`;
    }
  }
  return null;
}

/** Bỏ dòng người dùng thêm rồi để trống hoàn toàn; không coi đó là lỗi nhập. */
export const withoutBlankLines = (lines: readonly AssetLine[]): AssetLine[] => lines.filter(line => line.asset_id || line.name.trim() || line.note.trim());

/** Danh sách gửi máy chủ. Biên bản nhận và danh sách theo hợp đồng không mang kết quả kiểm. */
export function assetLinesPayload(lines: readonly AssetLine[], type: AssetHandoverType): Json {
  return withoutBlankLines(lines).map(line => ({
    asset_id: line.asset_id, name: line.name.trim(), quantity: line.quantity, unit: line.unit.trim() || DEFAULT_ASSET_UNIT, condition: line.condition, note: line.note.trim(),
    ...(type === 'CHECK_OUT' ? { result: line.result ?? 'OK', affected_quantity: line.result && line.result !== 'OK' ? line.affected_quantity ?? line.quantity : 0 } : {}),
  }));
}

export interface AssetHandoverRecord {
  id: string;
  contract_id: string;
  room_id: string;
  type: AssetHandoverType;
  handover_date: string;
  created_at: string;
  room_name: string | null;
  building_name: string | null;
  customer_name: string | null;
  actor_name: string | null;
  notes: string | null;
  lines: AssetLine[];
  photos: string[];
  voided_at: string | null;
  void_reason: string | null;
  /** Hồ sơ trả phòng mà biên bản này thuộc về; chuyển phòng và biên bản nhận thì null. */
  exit_case_id: string | null;
}

/** Trong MỘT hợp đồng thì bản lập sau thắng, bất kể ngày ghi trên biên bản: bản lập lại để sửa ngày, hay ngày chuyển ghi lùi, vẫn đúng. */
const writtenLast = (a: AssetHandoverRecord, b: AssetHandoverRecord) => Date.parse(b.created_at) - Date.parse(a.created_at);
/** Giữa các khách của một phòng thì theo ngày bàn giao: biên bản trả lập bù cho khách cũ không được đè lần trả sau nó. */
const newestFirst = (a: AssetHandoverRecord, b: AssetHandoverRecord) => b.handover_date.localeCompare(a.handover_date) || b.created_at.localeCompare(a.created_at);

/** Danh sách khách đã nhận ở phòng này, kể cả khi đã trả: biên bản nhận mới nhất, chưa có thì danh sách theo hợp đồng. */
export function receivedHandover(records: readonly AssetHandoverRecord[], roomId: string | null | undefined): AssetHandoverRecord | null {
  const live = records.filter(r => !r.voided_at && r.room_id === roomId && r.type !== 'CHECK_OUT').sort(writtenLast);
  return live.find(r => r.type === 'CHECK_IN') ?? live[0] ?? null;
}

/** Biên bản trả phòng còn hiệu lực gần nhất của phòng (bất kỳ khách nào). */
export const latestCheckOut = (records: readonly AssetHandoverRecord[], roomId: string | null | undefined): AssetHandoverRecord | null =>
  records.filter(r => !r.voided_at && r.room_id === roomId && r.type === 'CHECK_OUT').sort(newestFirst)[0] ?? null;

/** Danh sách khách đang giữ: đã lập biên bản trả sau lần nhận đó thì không còn (kể cả khi khách quay lại đúng phòng cũ). */
export function currentHandover(records: readonly AssetHandoverRecord[], roomId: string | null | undefined): AssetHandoverRecord | null {
  const received = receivedHandover(records, roomId);
  return received && records.some(r => !r.voided_at && r.room_id === roomId && r.type === 'CHECK_OUT' && writtenLast(r, received) < 0) ? null : received;
}

export interface RoomAssetRow { id: string; name: string | null; quantity: number | null; condition: string | null; description?: string | null; updated_at?: string | null }

/**
 * Danh sách gợi ý khi khách sắp nhận phòng: đồ đang ghi trong kho của phòng, phủ thêm kết quả lần trả phòng gần nhất (món hư
 * thành «Hỏng», món mất trừ bớt số lượng). Món đã sửa trong kho SAU lần trả đó thì theo kho.
 */
export function suggestedAssetLines(assets: readonly RoomAssetRow[], lastCheckOut: AssetHandoverRecord | null): { lines: AssetLine[]; notes: string[] } {
  const found = new Map((lastCheckOut?.lines ?? []).filter(l => l.asset_id && l.result && l.result !== 'OK').map(l => [l.asset_id, l]));
  const notes: string[] = [];
  const lines = assets.flatMap((asset): AssetLine[] => {
    const base: AssetLine = { ...emptyAssetLine(), asset_id: asset.id, name: asset.name?.trim() || 'Tài sản chưa đặt tên', quantity: whole(asset.quantity, 1),
      condition: ASSET_CONDITIONS.find(c => c === asset.condition) ?? 'GOOD' };
    const last = found.get(asset.id);
    if (!last || (asset.updated_at && lastCheckOut && Date.parse(asset.updated_at) > Date.parse(lastCheckOut.created_at))) return [base];
    if (last.result === 'DAMAGED') { notes.push(`${base.name}: hư ở lần trả phòng trước`); return [{ ...base, condition: 'BROKEN' }]; }
    const left = base.quantity - (last.affected_quantity ?? base.quantity);
    notes.push(`${base.name}: mất ${last.affected_quantity ?? base.quantity} ở lần trả phòng trước`);
    return left > 0 ? [{ ...base, quantity: left }] : [];
  });
  return { lines, notes };
}

/** Bắt đầu kiểm đồ trả: từ danh sách lúc nhận, mọi món mặc định «Đủ». */
export const returnLines = (lines: readonly AssetLine[]): AssetLine[] => lines.map(line => ({ ...line, result: 'OK', affected_quantity: 0 }));

/** Dòng đề xuất trừ cọc cho món hư, mất. Số tiền để 0: người quyết toán tự nhập. */
export function suggestedCharges(lines: readonly AssetLine[]): { name: string; amount: number }[] {
  return withoutBlankLines(lines).filter(l => l.result === 'DAMAGED' || l.result === 'MISSING').map(l => ({
    name: `${l.result === 'MISSING' ? 'Đền mất' : 'Đền hư'}: ${l.name.trim()} (${l.affected_quantity ?? l.quantity} ${l.unit.trim() || DEFAULT_ASSET_UNIT})`, amount: 0,
  }));
}

/** Dòng cho bảng tài sản trong hợp đồng in. */
export const assetLinesForPrint = (lines: readonly AssetLine[]): { name: string; quantity: number; unit: string; condition: string }[] =>
  withoutBlankLines(lines).map(l => ({ name: l.name.trim(), quantity: l.quantity, unit: l.unit.trim() || DEFAULT_ASSET_UNIT,
    condition: [ASSET_CONDITION_LABEL[l.condition], l.note.trim()].filter(Boolean).join(', ') }));

/** Một câu tóm tắt cho danh sách: «5 món, 1 hư, 2 mất». */
export function assetLinesSummary(lines: readonly AssetLine[]): string {
  const count = (result: AssetResult) => lines.filter(l => l.result === result).length;
  return [`${lines.length} món`, count('DAMAGED') ? `${count('DAMAGED')} hư` : '', count('MISSING') ? `${count('MISSING')} mất` : ''].filter(Boolean).join(', ');
}
