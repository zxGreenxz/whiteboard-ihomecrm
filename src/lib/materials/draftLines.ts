import type { FlowVoucher, MaterialAiLine, MaterialAiReading, MaterialMatchData, ReceiptDraftLine } from '@/types/materialFlow';
import { matchMaterial } from './match';
import { isValidQuantity, roundQuantity } from './quantity';
import { namesAnItem, splitVoucherTitle, type TitlePart } from './text';
import { foldMaterialText, itemWords, readWords } from './words';

export type LineKind = 'goods' | 'asset' | 'service' | 'fee';
export type WorkingLine = ReceiptDraftLine & {
  kind: LineKind;
  mismatch: boolean;
  ai?: { confidence: number; amountOnly?: boolean };
};

const clean = (value: string | null | undefined): string => String(value ?? '').trim();
const integer = (value: unknown): number | null => typeof value === 'number' && Number.isSafeInteger(value) ? value : null;
const words = (value: string | null | undefined) => itemWords(readWords(value)).map(word => word.base);

function readQuantity(value: number | null) {
  const quantity = roundQuantity(value ?? 0);
  return isValidQuantity(quantity) ? { quantity, quantity_guessed: false } : { quantity: 1, quantity_guessed: true };
}

function exists(id: string | null, data: MaterialMatchData): boolean {
  return Boolean(id && data.materials.some(material => material.id === id));
}

function newMaterial(name: string | null, unit: string | null, allowed: boolean): ReceiptDraftLine['new_material'] {
  if (!allowed || !name) return null;
  return { name, unit: clean(unit) || 'cái', category_id: null };
}

function blankLine(voucher: FlowVoucher, index: number, source: string, origin: ReceiptDraftLine['origin']): ReceiptDraftLine {
  return {
    key: `${voucher.id}:${index + 1}`, source_text: source, origin, material_id: null, new_material: null,
    match: 'none', confidence: 0, quantity: 1, quantity_guessed: true, line_total: null,
    amount_estimated: true, use: null,
  };
}

function titleMatch(source: string, data: MaterialMatchData) {
  const found = matchMaterial(source, data);
  if (found.kind !== 'exact' || !found.material_id) return found;
  const material = data.materials.find(item => item.id === found.material_id);
  const sourceWords = foldMaterialText(source).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const materialWords = material ? foldMaterialText(material.name).split(/[^\p{L}\p{N}]+/u).filter(Boolean) : [];
  const start = materialWords.findIndex((word, index) => sourceWords.every((part, offset) => materialWords[index + offset] === part));
  const extra = start >= 0 && materialWords.length - sourceWords.length > 1;
  return extra ? { ...found, kind: 'fuzzy' as const, score: Math.min(found.score, 0.85) } : found;
}

function titleLine(voucher: FlowVoucher, part: TitlePart, index: number, data: MaterialMatchData): WorkingLine {
  const source = clean(part.text);
  const found = titleMatch(source, data);
  const canCreate = !found.material_id && found.others.length === 0 && Boolean(source);
  return {
    ...blankLine(voucher, index, source, 'title'), material_id: found.material_id, match: found.kind,
    confidence: found.score, new_material: newMaterial(source, part.unit, canCreate),
    ...readQuantity(part.quantity), kind: 'goods', mismatch: false,
  };
}

function aiLine(voucher: FlowVoucher, line: MaterialAiLine, index: number, data: MaterialMatchData): WorkingLine {
  const source = clean(line.text);
  const direct = exists(line.material_id, data) ? line.material_id : null;
  const found = direct ? null : matchMaterial(source, data);
  const machine = found?.material_id && found.score >= 0.72 ? found.material_id : null;
  const materialId = direct ?? machine;
  const confidence = Math.max(0, Math.min(1, line.confidence));
  return {
    ...blankLine(voucher, index, source, line.source === 'image' ? 'image' : 'title'),
    material_id: materialId, match: direct ? 'ai' : found?.kind ?? 'none',
    confidence, ai: { confidence },
    new_material: newMaterial(clean(line.new_name), line.unit, !materialId),
    ...readQuantity(line.quantity),
    line_total: integer(line.line_total), amount_estimated: line.line_total === null,
    kind: direct ? 'goods' : line.kind, mismatch: false,
  };
}

function sharesWord(left: string, right: string): boolean {
  const wanted = new Set(words(left));
  return words(right).some(word => wanted.has(word));
}

function documentTotal(ai: MaterialAiReading): number | null {
  if (ai.document_total !== null) return ai.document_total;
  const totals = ai.lines.map(line => integer(line.line_total)).filter((value): value is number => value !== null);
  return totals.length ? totals.reduce((sum, value) => sum + value, 0) : null;
}

export function imageBelongs(voucher: FlowVoucher, ai: MaterialAiReading, data?: MaterialMatchData): boolean {
  if (ai.doc_kind !== 'shopee_order' && ai.doc_kind !== 'shop_bill') return false;
  const total = documentTotal(ai);
  const close = total !== null && Math.abs(total - voucher.total_amount) <= Math.max(1000, voucher.total_amount * 0.02);
  const titleIds = data ? new Set(splitVoucherTitle(clean(voucher.name), {
    buildingCode: voucher.building_code, buildingName: voucher.building_name, roomName: voucher.room_name,
    typeNames: voucher.type_names,
  }).map(part => matchMaterial(part.text, data).material_id).filter((id): id is string => Boolean(id))) : new Set<string>();
  return Boolean(close || ai.lines.some(line => (line.material_id && titleIds.has(line.material_id)) || sharesWord(voucher.name, line.text)));
}

function matching(base: WorkingLine, candidates: readonly WorkingLine[], used: Set<string>): WorkingLine | null {
  return candidates.find(line => {
    if (used.has(line.key)) return false;
    return Boolean(base.material_id && line.material_id === base.material_id)
      || sharesWord(base.source_text, line.source_text)
      || (candidates.length === 1 && (words(base.source_text).length > 0 || !base.source_text));
  }) ?? null;
}

function mergedItem(base: WorkingLine, image: WorkingLine) {
  const keepTitle = (base.match === 'alias' || base.match === 'exact') && Boolean(base.material_id);
  const material_id = keepTitle ? base.material_id : (image.material_id ?? base.material_id);
  const new_material = material_id ? null : image.new_material ?? base.new_material;
  const match = !keepTitle && image.material_id ? 'ai' as const : base.match;
  return { material_id, new_material, match };
}

function merge(base: WorkingLine, image: WorkingLine): WorkingLine {
  const item = mergedItem(base, image);
  const mismatch = Boolean(base.material_id && image.material_id && base.material_id !== image.material_id);
  const count = !image.quantity_guessed && (image.origin === 'image' || base.quantity_guessed) ? image : base;
  const pickedByAi = item.match === 'ai' || (item.new_material && item.new_material === image.new_material);
  const amountOnly = !pickedByAi && count !== image;
  const usedAi = !amountOnly || (image.line_total ?? -1) >= 0;
  return {
    ...base, ...item,
    confidence: mismatch ? Math.min(base.confidence, 0.7) : Math.max(base.confidence, image.confidence),
    ai: usedAi ? { confidence: image.confidence, amountOnly } : undefined,
    quantity: count.quantity, quantity_guessed: count.quantity_guessed,
    line_total: image.line_total, amount_estimated: image.line_total === null,
    kind: item.material_id ? 'goods' : image.kind, mismatch,
  };
}

function imageOnly(voucher: FlowVoucher, line: WorkingLine, index: number): WorkingLine {
  return { ...line, key: `${voucher.id}:${index + 1}` };
}

function titleLines(voucher: FlowVoucher, data: MaterialMatchData): WorkingLine[] {
  const parts = splitVoucherTitle(clean(voucher.name), {
    buildingCode: voucher.building_code, buildingName: voucher.building_name, roomName: voucher.room_name,
    typeNames: voucher.type_names,
  });
  const lines = parts.map((part, index) => titleLine(voucher, part, index, data));
  return !lines.length && clean(voucher.name) && !namesAnItem(voucher.name) ? [genericTitleLine(voucher)] : lines;
}

export function buildDraftLines(voucher: FlowVoucher, data: MaterialMatchData, ai: MaterialAiReading | null): {
  lines: WorkingLine[]; imageUsed: boolean; imageIgnored: boolean;
} {
  let titles = titleLines(voucher, data);
  const supported = Boolean(ai && (ai.doc_kind === 'shopee_order' || ai.doc_kind === 'shop_bill'));
  const belongs = Boolean(ai && supported && imageBelongs(voucher, ai, data));
  if (!ai) return { lines: titles, imageUsed: false, imageIgnored: false };
  if (!titles.length && !clean(voucher.name) && ai.lines.length) {
    return {
      lines: ai.lines.map((line, index) => imageOnly(voucher, aiLine(voucher, line, index, data), index)),
      imageUsed: true, imageIgnored: false,
    };
  }
  if (supported && belongs) {
    const images = ai.lines.map((line, index) => aiLine(voucher, line, index, data));
    if (!titles.length) {
      return {
        lines: images.map((line, index) => imageOnly(voucher, line, index)), imageUsed: true, imageIgnored: false,
      };
    }
    const used = new Set<string>();
    titles = titles.map(base => {
      const image = matching(base, images, used);
      if (!image) return base;
      used.add(image.key);
      return merge(base, image);
    });
    const extra = images.filter(image => !used.has(image.key));
    return {
      lines: [...titles, ...extra.map((line, index) => imageOnly(voucher, line, titles.length + index))],
      imageUsed: true, imageIgnored: false,
    };
  }
  if (supported && ai.lines.length) return { lines: titles, imageUsed: false, imageIgnored: true };
  if (!titles.length && ai.lines.length) {
    return {
      lines: ai.lines.map((line, index) => imageOnly(voucher, aiLine(voucher, line, index, data), index)),
      imageUsed: true, imageIgnored: false,
    };
  }
  const suggestions = ai.lines.map((line, index) => aiLine(voucher, line, index, data));
  const used = new Set<string>();
  return {
    lines: titles.map(base => {
      const suggestion = matching(base, suggestions, used);
      if (!suggestion) return base;
      used.add(suggestion.key);
      return merge(base, suggestion);
    }), imageUsed: false, imageIgnored: false,
  };
}

export function genericTitleLine(voucher: FlowVoucher): WorkingLine {
  return { ...blankLine(voucher, 0, '', 'title'), kind: 'goods', mismatch: false };
}

export function stripWorking(line: WorkingLine): ReceiptDraftLine {
  const { kind: _kind, mismatch: _mismatch, ai: _ai, ...publicLine } = line;
  return publicLine;
}

export function classifyLines(lines: readonly WorkingLine[]) {
  return {
    goods: lines.filter(line => line.kind === 'goods' || Boolean(line.material_id)),
    assets: lines.filter(line => line.kind === 'asset' && !line.material_id),
    outside: lines.filter(line => (line.kind === 'service' || line.kind === 'fee') && !line.material_id),
  };
}
