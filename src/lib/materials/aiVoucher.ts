import type { FlowVoucher, MaterialAiReading, MaterialMatchData } from '@/types/materialFlow';
import { createSignedUrlFromStored } from '@/lib/storage';
import { compressImage } from '@/lib/imageCompress';
import { encodeWithinBudget } from '@/lib/quickEntry/billImage';
import { makeCopilotFetch, newTaskId } from '@/copilot/copilotConfig';
import { chatJson } from '@/hooks/quick-entry/quickEntryAi';
import type { AiErrorKind } from '@/lib/quickEntry/errors';
import { buildMaterialReadMessages, materialAiKey, parseMaterialReading } from '@/lib/materials/aiRead';
import { saveMaterialAi } from '@/lib/materials/flowApi';
import { splitVoucherTitle } from '@/lib/materials/text';
import { matchMaterial } from '@/lib/materials/match';

export type AiResult = { reading: MaterialAiReading; model: string | null };
export type AiReadResult = AiResult & { savePromise: Promise<boolean> };
export type VoucherAiState = {
  status: 'reading' | 'done' | 'failed' | 'off';
  result: AiResult | null;
  error: string | null;
};

const OFF_KINDS: readonly AiErrorKind[] = ['disabled', 'not_permitted', 'organization_required'];
const READ_TIMEOUT = 60_000;
const MAX_VOUCHERS = 200;

export class MaterialAiReadError extends Error {
  readonly kind: AiErrorKind | 'timeout';

  constructor(kind: AiErrorKind | 'timeout', message: string) {
    super(kind === 'daily_cap' ? 'Hôm nay đã dùng hết lượt đọc bằng AI.' : message);
    this.name = 'MaterialAiReadError';
    this.kind = kind;
  }

  get off(): boolean {
    return this.kind !== 'timeout' && OFF_KINDS.includes(this.kind);
  }
}

interface ReadingSave {
  input: Parameters<typeof saveMaterialAi>[0];
  promise?: Promise<boolean>;
  saved: boolean;
}

interface Entry {
  state?: VoucherAiState;
  saved?: VoucherAiState;
  inFlight?: Promise<AiReadResult>;
  save?: ReadingSave;
  forced?: boolean;
  listeners: Set<() => void>;
}

const entries = new Map<string, Entry>();

export function voucherAiCacheKey(voucher: FlowVoucher, organizationId: string | null): string {
  return `${organizationId ?? ''}:${voucher.id}:${materialAiKey(voucher)}`;
}

function trimEntries(): void {
  if (entries.size <= MAX_VOUCHERS) return;
  for (const [key, entry] of entries) {
    if (entry.listeners.size || entry.inFlight) continue;
    entries.delete(key);
    if (entries.size <= MAX_VOUCHERS) break;
  }
}

function entryFor(key: string): Entry {
  let entry = entries.get(key);
  if (!entry) {
    entry = { listeners: new Set() };
    entries.set(key, entry);
  }
  return entry;
}

export function subscribeVoucherAi(key: string | null, listener: () => void): () => void {
  if (!key) return () => undefined;
  const entry = entryFor(key);
  entry.listeners.add(listener);
  trimEntries();
  return () => {
    entry.listeners.delete(listener);
    trimEntries();
  };
}

export function setVoucherAiState(key: string, state: VoucherAiState): void {
  const entry = entryFor(key);
  entry.state = state;
  entry.saved = undefined;
  entry.listeners.forEach(listener => listener());
  trimEntries();
}

function saveReading(save: ReadingSave): Promise<boolean> {
  // Các màn cùng chờ một lượt lưu. Chỉ bỏ lời hứa bị lỗi, giữ bản đọc để thử lưu lại.
  save.promise ??= saveMaterialAi(save.input).then(() => {
    save.saved = true;
    return true;
  }, () => {
    save.promise = undefined;
    return false;
  });
  return save.promise;
}

export function clearVoucherAi(key: string): void {
  const entry = entryFor(key);
  if (entry.inFlight) return;
  if (entry.save && !entry.save.saved) {
    void saveReading(entry.save);
    return;
  }
  entry.forced = true;
  entry.state = undefined;
  entry.saved = undefined;
  entry.save = undefined;
  entry.listeners.forEach(listener => listener());
  trimEntries();
}

export function isVoucherAiForced(key: string): boolean {
  return entries.get(key)?.forced ?? false;
}

export function voucherAiState(key: string): VoucherAiState | null {
  return entries.get(key)?.state ?? null;
}

export function voucherAiSnapshot(key: string | null, voucher: FlowVoucher | null): VoucherAiState | null {
  if (!key) return null;
  const state = voucherAiState(key);
  if (state) return state;
  if (!voucher?.review?.ai || isVoucherAiForced(key) || voucher.review.ai_key !== materialAiKey(voucher)) return null;
  const entry = entryFor(key);
  entry.saved ??= { status: 'done', result: { reading: voucher.review.ai, model: voucher.review.ai_model }, error: null };
  return entry.saved;
}

async function blobToDataUrl(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return `data:${blob.type || 'image/jpeg'};base64,${btoa(binary)}`;
}

async function firstImageDataUrl(voucher: FlowVoucher, signal: AbortSignal): Promise<string | null> {
  for (const stored of voucher.attachments ?? []) {
    signal.throwIfAborted();
    try {
      const response = await fetch(await createSignedUrlFromStored(stored), { signal });
      if (!response.ok) continue;
      const blob = await response.blob();
      if (!blob.size || !blob.type.toLowerCase().startsWith('image/')) continue;
      const file = new File([await blob.arrayBuffer()], 'material-receipt.jpg', { type: blob.type || 'image/jpeg' });
      const encoded = await encodeWithinBudget(step => compressImage(file, {
        maxEdge: step.maxEdge, quality: step.quality, profile: 'evidence', targetBytes: 360_000, signal,
      }));
      if (!encoded?.blob.size) continue;
      // Khi giải mã lỗi, bộ nén có thể trả lại chính tệp gốc.
      if (encoded.blob === file && typeof createImageBitmap === 'function') (await createImageBitmap(file)).close();
      return await blobToDataUrl(encoded.blob);
    } catch {
      // Một ảnh hỏng không chặn việc thử ảnh kế tiếp.
    }
  }
  return null;
}

export function usefulWithoutImage(voucher: FlowVoucher, data: MaterialMatchData): boolean {
  const parts = splitVoucherTitle(voucher.name, {
    buildingCode: voucher.building_code, buildingName: voucher.building_name,
    roomName: voucher.room_name, typeNames: voucher.type_names,
  });
  return parts.length > 0 && parts.every(part => {
    const match = matchMaterial(part.text, data);
    return !!match.material_id && (match.kind === 'exact' || match.kind === 'alias' || match.score >= 0.85);
  });
}

async function requestReading(
  voucher: FlowVoucher, data: MaterialMatchData, organizationId: string | null, signal: AbortSignal,
): Promise<AiResult> {
  const imageDataUrl = await firstImageDataUrl(voucher, signal);
  signal.throwIfAborted();
  const { messages, codes } = buildMaterialReadMessages({ voucher, data, imageDataUrl });
  const fetchImpl = makeCopilotFetch('quick_entry', newTaskId('material-ai'), organizationId);
  const result = await chatJson({ messages, fetchImpl, signal }, 4000, content => parseMaterialReading(content, codes));
  if (result.ok === false) throw new MaterialAiReadError(result.error.kind, result.error.message);
  return { reading: result.value, model: result.model };
}

async function readWithTimeout(
  voucher: FlowVoucher, data: MaterialMatchData, organizationId: string | null, signal?: AbortSignal,
): Promise<AiResult> {
  signal?.throwIfAborted();
  const controller = new AbortController();
  const cancel = () => controller.abort(signal?.reason);
  signal?.addEventListener('abort', cancel);
  const timer = setTimeout(() => {
    controller.abort(new MaterialAiReadError('timeout', 'AI chưa trả lời sau 60 giây. Bạn có thể đọc lại hoặc nhập tay.'));
  }, READ_TIMEOUT);
  const aborted = new Promise<never>((_, reject) => {
    controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true });
  });
  try {
    // Cả bước ký đường dẫn ảnh và một số trình tải có thể không nhận tín hiệu hủy.
    return await Promise.race([requestReading(voucher, data, organizationId, controller.signal), aborted]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}

function failedState(error: unknown): VoucherAiState {
  if (error instanceof MaterialAiReadError && error.off) return { status: 'off', result: null, error: null };
  const message = error instanceof MaterialAiReadError ? error.message : 'AI chưa đọc được lần này. Bạn vẫn nhập tay được.';
  return { status: 'failed', result: null, error: message };
}

export async function readMaterialVoucher(
  voucher: FlowVoucher, data: MaterialMatchData, organizationId: string | null, signal?: AbortSignal,
): Promise<AiReadResult> {
  const key = voucherAiCacheKey(voucher, organizationId);
  const entry = entryFor(key);
  if (entry.inFlight) return entry.inFlight;
  if (entry.state?.result && entry.save) return { ...entry.state.result, savePromise: saveReading(entry.save) };

  const aiKey = materialAiKey(voucher);
  entry.inFlight = readWithTimeout(voucher, data, organizationId, signal).then(result => {
    // Hiện ngay bản đọc. Lô chờ lưu xong mới tải lại.
    entry.save = { input: { voucherId: voucher.id, aiKey, ...result }, saved: false };
    const savePromise = saveReading(entry.save);
    entry.forced = false;
    setVoucherAiState(key, { status: 'done', result, error: null });
    return { ...result, savePromise };
  }).catch(error => {
    setVoucherAiState(key, failedState(error));
    throw error;
  }).finally(() => {
    entry.inFlight = undefined;
    trimEntries();
  });
  setVoucherAiState(key, { status: 'reading', result: null, error: null });
  return entry.inFlight;
}
