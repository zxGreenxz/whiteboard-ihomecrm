import { z } from 'zod';
import type { MaterialAiLine, MaterialAiReading } from '@/types/materialFlow';

/** Tăng số này khi đổi câu lệnh để bản đọc cũ được hỏi lại. */
export const MATERIAL_AI_VERSION = 1;

function numericSource(value: unknown): { text: string; negative: boolean } | number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string' || !value.trim()) return null;
  const raw = value.trim().replace(/^x\s*/i, '').replace(/[₫đĐdD\s]/g, '').replace(/[^0-9,.-]/g, '');
  if (!raw || /^-?[.,]+$/.test(raw)) return null;
  return { text: raw.replace(/-/g, ''), negative: raw.startsWith('-') };
}

function normalizeSeparators(text: string): string {
  const commas = (text.match(/,/g) ?? []).length;
  const dots = (text.match(/\./g) ?? []).length;
  if (commas && dots) {
    return text.lastIndexOf(',') > text.lastIndexOf('.') ? text.replace(/\./g, '').replace(',', '.') : text.replace(/,/g, '');
  }
  if (commas > 1 || (commas === 1 && (text.split(',')[1] ?? '').length === 3)) return text.replace(/,/g, '');
  if (commas === 1) return text.replace(',', '.');
  return dots > 1 || (dots === 1 && (text.split('.')[1] ?? '').length === 3) ? text.replace(/\./g, '') : text;
}

const numericText = (value: unknown): number | null => {
  const source = numericSource(value);
  if (source === null) return null;
  if (typeof source === 'number') return source;
  const parsed = Number(`${source.negative ? '-' : ''}${normalizeSeparators(source.text)}`);
  return Number.isFinite(parsed) ? parsed : null;
};

const moneyValue = (value: unknown): number | null => {
  const number = numericText(value);
  return number !== null && Number.isSafeInteger(number) && number >= 0 ? number : null;
};
const quantityValue = (value: unknown): number | null => {
  const number = numericText(value);
  return number !== null && Number.isFinite(number) && number > 0 ? number : null;
};
const textValue = (max: number) => z.preprocess(
  value => typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null,
  z.string().nullable(),
);
const enumValue = <T extends [string, ...string[]]>(values: T, fallback: T[number]) => z.preprocess(
  value => typeof value === 'string' && values.includes(value as T[number]) ? value : fallback,
  z.enum(values),
);
const dateValue = z.preprocess(value => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? value : null;
}, z.string().nullable());

const lineSchema = z.object({
  text: z.preprocess(value => typeof value === 'string' ? value.trim().slice(0, 240) : '', z.string().min(1)),
  source: enumValue(['image', 'title'], 'title'),
  material_id: z.preprocess(value => typeof value === 'string' && /^m\d+$/.test(value) ? value : null, z.string().nullable()),
  new_name: textValue(160),
  unit: textValue(40),
  quantity: z.preprocess(quantityValue, z.number().positive().nullable()),
  line_total: z.preprocess(moneyValue, z.number().int().min(0).nullable()),
  kind: enumValue(['goods', 'asset', 'service', 'fee'], 'goods'),
  confidence: z.preprocess(value => Math.max(0, Math.min(1, numericText(value) ?? 0)), z.number().min(0).max(1)),
}).strip();

const readingSchema = z.object({
  version: z.preprocess(numericText, z.literal(MATERIAL_AI_VERSION)),
  doc_kind: enumValue(['shopee_order', 'shop_bill', 'bank_transfer', 'product_photo', 'other', 'none'], 'other'),
  delivery: enumValue(['not_arrived', 'arrived', 'unknown'], 'unknown'),
  expected_on: dateValue,
  vendor_name: textValue(200),
  document_total: z.preprocess(moneyValue, z.number().int().min(0).nullable()),
  lines: z.array(z.unknown()).max(200),
  note: textValue(400),
}).strip();

const extractJson = (content: string): unknown => {
  const cleaned = content.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '');
  // AI đôi khi viết thêm lời quanh JSON, nên thử cả đoạn rồi tới phần trong ngoặc nhọn.
  const inner = cleaned.slice(cleaned.indexOf('{'), cleaned.lastIndexOf('}') + 1);
  for (const text of [cleaned, inner]) {
    try {
      return JSON.parse(text);
    } catch {
      // Đoạn này không phải JSON. Không đoạn nào đọc được thì nơi gọi báo «AI chưa đọc được».
    }
  }
  return null;
};

const shrink = (value: MaterialAiReading): void => {
  const bytes = () => new TextEncoder().encode(JSON.stringify(value)).length;
  while (bytes() >= 19_000 && value.lines.length > 6) value.lines.pop();
  if (bytes() < 19_000) return;
  value.note = value.note?.slice(0, 80) ?? null;
  value.vendor_name = value.vendor_name?.slice(0, 80) ?? null;
  for (const line of value.lines) {
    line.text = line.text.slice(0, 80);
    line.new_name = line.new_name?.slice(0, 80) ?? null;
    line.unit = line.unit?.slice(0, 20) ?? null;
  }
};

export function parseMaterialReading(content: string, codes: ReadonlyMap<string, string>):
  { ok: true; value: MaterialAiReading } | { ok: false } {
  const parsed = readingSchema.safeParse(extractJson(content));
  if (!parsed.success) return { ok: false };
  const lines: MaterialAiLine[] = [];
  for (const item of parsed.data.lines.slice(0, 60)) {
    const line = lineSchema.safeParse(item);
    if (!line.success) continue;
    lines.push({
      text: line.data.text,
      source: line.data.source as MaterialAiLine['source'],
      material_id: line.data.material_id ? codes.get(line.data.material_id) ?? null : null,
      new_name: line.data.new_name,
      unit: line.data.unit,
      quantity: line.data.quantity,
      line_total: line.data.line_total,
      kind: line.data.kind as MaterialAiLine['kind'],
      confidence: line.data.confidence,
    });
  }
  const value: MaterialAiReading = {
    version: MATERIAL_AI_VERSION,
    doc_kind: parsed.data.doc_kind as MaterialAiReading['doc_kind'],
    delivery: parsed.data.delivery as MaterialAiReading['delivery'],
    expected_on: parsed.data.expected_on,
    vendor_name: parsed.data.vendor_name,
    document_total: parsed.data.document_total,
    lines,
    note: parsed.data.note,
  };
  shrink(value);
  return { ok: true, value };
}
