import type { FlowJob, FlowVoucher, MaterialMatchData, ReceiptDraft, ReceiptDraftLine } from '@/types/materialFlow';
import { materialAiKey } from './aiRead';
import { priceFits } from './amounts';
import { guessJobMaterials, type JobGuess } from './jobHistory';
import { buildReceiptDraft, draftBalance, validateReceiptDraft } from './receiptDraft';

export interface JobMaterialSuggestion {
  key: string;
  material_id: string | null;
  name: string;
  unit: string;
  quantity: number;
  on_hand: number | null;
  source: 'voucher' | 'title' | 'history';
  voucher_id: string | null;
  voucher_code: string | null;
  checked: boolean;
  reason: string;
  /** Chỉ có ở món đến từ phiếu chi. */
  bought?: BoughtQuantity;
  /** Phiếu chi đang chờ hàng về. */
  waiting?: boolean;
}

/** Số đã mua ở dòng phiếu chi. Phiếu không ghi số lượng thì máy để là 1, chưa chắc đúng. */
export interface BoughtQuantity {
  quantity: number;
  /** Phiếu ghi rõ số lượng. */
  stated: boolean;
  /** Phiếu ghi rõ, hoặc tiền hợp với giá lần trước. */
  sure: boolean;
}

export interface JobSuggestions {
  items: JobMaterialSuggestion[];
  drafts: Record<string, ReceiptDraft>;
  blocked_voucher_ids: string[];
}

type PlaceUse = FlowJob['place_used'][number];
type PlaceMap = ReadonlyMap<string, PlaceUse>;

function materialById(data: MaterialMatchData, id: string | null) {
  return id ? data.materials.find(item => item.id === id) ?? null : null;
}

function dateText(value: string): string | null {
  const parts = value.slice(0, 10).split('-');
  if (parts.length !== 3 || !parts[1] || !parts[2]) return null;
  return `${parts[2]}/${parts[1]}`;
}

function placeReason(place: PlaceUse | undefined): string | null {
  if (!place) return null;
  const date = dateText(place.usage_date);
  if (date) return `Đã ghi ở phòng này ngày ${date}, không tính lại.`;
  return 'Đã ghi ở phòng này, không tính lại.';
}

function currentDraft(voucher: FlowVoucher, data: MaterialMatchData): ReceiptDraft {
  const review = voucher.review;
  if (review?.draft && draftBalance(review.draft, voucher.total_amount) === 0) return review.draft;
  const ai = review?.ai && review.ai_key === materialAiKey(voucher) ? review.ai : null;
  return buildReceiptDraft(voucher, data, ai);
}

function draftForVoucher(voucher: FlowVoucher, job: FlowJob, data: MaterialMatchData): ReceiptDraft | null {
  const draft = currentDraft(voucher, data);
  if (draft.suggested === 'skip') return null;
  // Nháp chờ có thể vẫn mang gợi ý ban đầu sau khi người dùng đã chọn đủ món.
  if (draft.suggested !== 'receive' && voucher.review?.state !== 'WAITING') return null;
  const lines = draft.lines.map(line => {
    const use = line.quantity && line.quantity > 0
      ? { target: 'JOB' as const, job_id: job.id, quantity: line.quantity }
      : null;
    return { ...line, use };
  });
  const result = { ...draft, lines };
  return validateReceiptDraft(result, voucher.total_amount).length ? null : result;
}

function voucherChoice(voucher: FlowVoucher, line: ReceiptDraftLine, place: PlaceUse | undefined) {
  const waiting = voucher.review?.state === 'WAITING';
  const recorded = placeReason(place);
  const reasons: string[] = [];
  if (waiting) reasons.push(`Phiếu ${voucher.code} đang chờ hàng về.`);
  if (recorded) reasons.push(recorded);
  if (!waiting && !place) reasons.push(`Phiếu ${voucher.code} mua cho phòng này.`);
  if (line.quantity_guessed) reasons.push('Số lượng đang đoán.');
  if (line.new_material) reasons.push('Món mới, sẽ tạo trong kho.');
  return { checked: !place && !waiting, waiting, reason: reasons.join(' ') };
}

function voucherLine(
  voucher: FlowVoucher,
  line: ReceiptDraftLine,
  data: MaterialMatchData,
  places: PlaceMap,
): JobMaterialSuggestion {
  const material = materialById(data, line.material_id);
  const place = line.material_id ? places.get(line.material_id) : undefined;
  return {
    key: `voucher:${voucher.id}:${line.key}`,
    material_id: line.material_id,
    name: material?.name ?? line.new_material?.name ?? line.source_text,
    unit: material?.unit ?? line.new_material?.unit ?? 'cái',
    quantity: line.quantity ?? 1,
    on_hand: material?.on_hand ?? null,
    source: 'voucher',
    voucher_id: voucher.id,
    voucher_code: voucher.code,
    bought: { quantity: line.quantity ?? 1, stated: !line.quantity_guessed, sure: !line.quantity_guessed || priceFits(line, data.materials) },
    ...voucherChoice(voucher, line, place),
  };
}

interface VoucherContext {
  job: FlowJob;
  vouchers: readonly FlowVoucher[];
  data: MaterialMatchData;
  places: PlaceMap;
  used: ReadonlySet<string>;
}

function voucherItems(context: VoucherContext): {
  items: JobMaterialSuggestion[];
  drafts: Record<string, ReceiptDraft>;
  blocked: string[];
} {
  const items: JobMaterialSuggestion[] = [];
  const drafts: Record<string, ReceiptDraft> = {};
  const blocked: string[] = [];
  for (const voucherId of context.job.voucher_ids) {
    const voucher = context.vouchers.find(item => item.id === voucherId);
    if (!voucher || voucher.receipt || voucher.review?.state === 'SKIP') continue;
    const draft = draftForVoucher(voucher, context.job, context.data);
    if (!draft) {
      blocked.push(voucher.id);
      continue;
    }
    drafts[voucher.id] = draft;
    for (const line of draft.lines) {
      const item = voucherLine(voucher, line, context.data, context.places);
      if (item.material_id && context.used.has(item.material_id)) continue;
      items.push(item);
    }
  }
  return { items, drafts, blocked };
}

function stockItem(
  guess: JobGuess,
  data: MaterialMatchData,
  used: ReadonlySet<string>,
  places: PlaceMap,
): JobMaterialSuggestion | null {
  const material = materialById(data, guess.material_id);
  if (!material || used.has(material.id)) return null;
  const place = places.get(material.id);
  const placeMessage = placeReason(place);
  return {
    key: `stock:${material.id}`,
    material_id: material.id,
    name: material.name,
    unit: material.unit,
    quantity: 1,
    on_hand: material.on_hand,
    source: guess.source,
    voucher_id: null,
    voucher_code: null,
    checked: !place && guess.checked,
    reason: placeMessage ?? guess.reason,
  };
}

function outsideItems(
  job: FlowJob,
  data: MaterialMatchData,
  voucherItems: readonly JobMaterialSuggestion[],
  places: PlaceMap,
): JobMaterialSuggestion[] {
  const used = new Set(job.used.map(item => item.material_id));
  const inVoucher = new Set(voucherItems.flatMap(item => item.material_id ? [item.material_id] : []));
  const guesses = guessJobMaterials(job.title, data.job_history, data.materials);
  const candidates = guesses.flatMap(guess => {
    const item = stockItem(guess, data, used, places);
    const materialId = item?.material_id;
    if (!item || !materialId || inVoucher.has(materialId)) return [];
    return [{ ...item, material_id: materialId }];
  });
  const checked = candidates.filter(item => item.checked).slice(0, 5);
  const selected = new Set(checked.map(item => item.key));
  const unchecked = candidates
    .filter(item => !selected.has(item.key) && !item.checked)
    .slice(0, Math.min(3, 5 - checked.length));
  return [...checked, ...unchecked];
}

export function suggestJobMaterials(
  job: FlowJob,
  vouchers: readonly FlowVoucher[],
  data: MaterialMatchData,
): JobSuggestions {
  const places = new Map(job.place_used.map(item => [item.material_id, item]));
  const used = new Set(job.used.map(item => item.material_id));
  const vouchersResult = voucherItems({ job, vouchers, data, places, used });
  const outside = outsideItems(job, data, vouchersResult.items, places);
  return {
    items: [...vouchersResult.items, ...outside],
    drafts: vouchersResult.drafts,
    blocked_voucher_ids: [...new Set(vouchersResult.blocked)],
  };
}

export { toJobAnswerInput } from './jobAnswer';
export type { JobAnswerArgs, PickedMaterial } from './jobAnswer';
