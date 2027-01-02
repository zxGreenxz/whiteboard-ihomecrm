import type { MaterialAiReading } from '@/types/materialFlow';
import type { MaterialReadSubject } from '@/lib/materials/aiPrompt';
import { MATERIAL_AI_VERSION } from '@/lib/materials/aiSchema';

function keySource(voucher: MaterialReadSubject): string {
  return JSON.stringify({
    name: voucher.name ?? '',
    notes: voucher.notes ?? '',
    total_amount: voucher.total_amount,
    voucher_date: voucher.voucher_date,
    type_names: voucher.type_names ?? [],
    building_name: voucher.building_name ?? null,
    building_code: voucher.building_code ?? null,
    building_is_virtual: voucher.building_is_virtual,
    room_name: voucher.room_name ?? null,
    attachments: (voucher.attachments ?? []).map(String),
  });
}

export function materialAiKey(voucher: MaterialReadSubject): string {
  const source = keySource(voucher);
  let hash = 2166136261;
  for (let index = 0; index < source.length; index += 1) {
    hash ^= source.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return `material-ai-v${MATERIAL_AI_VERSION}-${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

export type { MaterialReadSubject } from '@/lib/materials/aiPrompt';
export { buildMaterialReadMessages } from '@/lib/materials/aiPrompt';
export { parseMaterialReading } from '@/lib/materials/aiSchema';
export type MaterialReadingResult = { ok: true; value: MaterialAiReading } | { ok: false };
