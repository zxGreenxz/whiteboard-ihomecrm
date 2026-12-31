import { useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useAnswerJobMaterials, useDecideMaterialFlow } from '@/hooks/materials/useMaterialFlow';
import { voucherUse } from '@/lib/materials/jobAnswer';
import { toJobAnswerInput, type JobMaterialSuggestion, type JobSuggestions } from '@/lib/materials/jobSuggest';
import { MaterialFlowConflictError } from '@/lib/materials/flowError';
import { isValidQuantity } from '@/lib/materials/quantity';
import type { FlowJob, FlowVoucher, MatchMaterial } from '@/types/materialFlow';

export interface PickedJobMaterial { key: string; material_id: string | null; quantity: number }
export interface JobMaterialRowState { checked: boolean; quantity: number | null; materialId: string | null }

/** Dòng người dùng đã chạm vào. Giữ cả dòng, vì gợi ý có thể mất khi danh sách tải lại. */
interface TouchedRow {
  item: JobMaterialSuggestion;
  /** Chỉ phần đã đổi; phần chưa đụng tới vẫn theo gợi ý mới nhất. */
  patch: Partial<JobMaterialRowState>;
  /** Khoá dòng phiếu chi đang hiện thay cho dòng lấy từ kho này. */
  shownAs?: string;
}

interface TouchedAnswer {
  jobId: string;
  rows: ReadonlyMap<string, TouchedRow>;
  pickerKey: string | null;
}

export interface UseJobMaterialsAnswerArgs {
  job: FlowJob;
  suggestions: JobSuggestions;
  materials: readonly MatchMaterial[];
  vouchers?: readonly FlowVoucher[];
  onDone?: () => void;
  /** Người dùng bấm «Hoàn tác» sau khi ghi «Không dùng vật tư». */
  onUndone?: () => void;
  onBusyChange?: (busy: boolean) => void;
  disabled: boolean;
}

const emptyAnswer = (jobId: string): TouchedAnswer => ({ jobId, rows: new Map(), pickerKey: null });
const isVoucher = (item: JobMaterialSuggestion) => item.source === 'voucher';
export const isExtra = (item: JobMaterialSuggestion) => item.key.startsWith('extra:');

function defaultRow(item: JobMaterialSuggestion, blocked: ReadonlySet<string>): JobMaterialRowState {
  return {
    checked: item.checked && !(item.voucher_id && blocked.has(item.voucher_id)),
    quantity: Number.isFinite(item.quantity) && item.quantity > 0 ? item.quantity : 1,
    materialId: item.material_id,
  };
}

/** Danh sách đang hiện: gợi ý mới nhất, chồng lên là phần người dùng đã đổi. */
function shownAnswer(suggestions: JobSuggestions, touched: TouchedAnswer['rows']) {
  const blocked = new Set(suggestions.blocked_voucher_ids);
  const fromStock = [...touched.values()].filter(({ item }) => !isVoucher(item));
  // Phiếu chi hiện ra sau, đúng món đã chọn từ kho: chỉ để lại dòng phiếu chi, giữ số đã gõ.
  const twins = new Map<string, TouchedRow>();
  const rowOf = (item: JobMaterialSuggestion) => ({
    ...defaultRow(item, blocked),
    ...(twins.get(item.key) ?? touched.get(item.key))?.patch,
  });
  const vouchers = suggestions.items.filter(isVoucher);
  for (const own of fromStock) {
    const { checked, materialId } = rowOf(own.item);
    const voucher = vouchers.find((item) => item.key === own.shownAs) ?? vouchers.find((item) => (
      checked && item.material_id === materialId && !touched.has(item.key) && !twins.has(item.key) && rowOf(item).checked
    ));
    if (voucher) twins.set(voucher.key, own);
  }
  const hidden = new Set([...twins.values()].map(({ item }) => item.key));
  // Dòng đang giữ món lấy từ kho; gợi ý đã bỏ tích thì không giữ gì.
  const holders = new Map(fromStock.flatMap(({ item }) => {
    const { checked, materialId } = rowOf(item);
    return !hidden.has(item.key) && (checked || isExtra(item)) ? [[materialId, item] as const] : [];
  }));
  const listed = suggestions.items.filter((item) => (
    isVoucher(item) || (!hidden.has(item.key) && (holders.get(rowOf(item).materialId)?.key ?? item.key) === item.key)
  ));
  const kept = [...holders.values()].filter((item) => !suggestions.items.some(({ key }) => key === item.key));
  const items = [...listed, ...kept];
  return { items, rows: Object.fromEntries(items.map((item) => [item.key, rowOf(item)])), twins };
}

function useTouchedAnswer(job: FlowJob, suggestions: JobSuggestions) {
  const [draft, setDraft] = useState<TouchedAnswer>(() => emptyAnswer(job.id));
  const active = useMemo(() => draft.jobId === job.id ? draft : emptyAnswer(job.id), [draft, job.id]);
  const { items, rows, twins } = useMemo(() => shownAnswer(suggestions, active.rows), [suggestions, active.rows]);

  const setActive = (update: (current: TouchedAnswer) => TouchedAnswer) => {
    setDraft((current) => update(current.jobId === job.id ? current : active));
  };
  const setPickerKey = (pickerKey: string | null) => setActive((current) => ({ ...current, pickerKey }));
  /** Dòng phiếu chi đang thay cho dòng lấy từ kho thì ghi vào dòng đó, để phiếu chi mất thì món vẫn còn. */
  const touch = (current: TouchedAnswer, shown: JobMaterialSuggestion, patch: Partial<JobMaterialRowState>): TouchedAnswer => {
    const twin = twins.get(shown.key);
    const item = twin?.item ?? shown;
    const before = current.rows.get(item.key);
    const shownAs = twin ? shown.key : before?.shownAs;
    return { ...current, rows: new Map(current.rows).set(item.key, { item, patch: { ...before?.patch, ...patch }, shownAs }) };
  };
  /** Dòng thêm tay thì bỏ hẳn, dòng gợi ý thì bỏ tích. */
  const drop = (current: TouchedAnswer, item: JobMaterialSuggestion): TouchedAnswer => {
    if (!isExtra(item)) return touch(current, item, { checked: false });
    return { ...current, rows: new Map([...current.rows].filter(([key]) => key !== item.key)) };
  };
  const pickMaterial = (item: JobMaterialSuggestion, materialId: string) => {
    const same = items.filter((other) => other.key !== item.key && rows[other.key].materialId === materialId);
    const vouchers = same.filter(isVoucher);
    const stock = same.filter((other) => !isVoucher(other));
    // Hai dòng cùng món thì chỉ một dòng được tích: ưu tiên dòng phiếu chi, rồi tới dòng có sẵn.
    const holders = vouchers.length > 0 ? vouchers : stock.slice(0, 1);
    const kept = isVoucher(item) ? [] : holders;
    setActive((current) => {
      let next = kept.length > 0 ? drop(current, item) : touch(current, item, { materialId, checked: true });
      const typed = current.rows.get(item.key)?.patch.quantity;
      for (const other of kept) {
        next = touch(next, other, { checked: true, ...(typed && !rows[other.key].checked && { quantity: typed }) });
      }
      if (isVoucher(item)) for (const other of stock) next = drop(next, other);
      return { ...next, pickerKey: null };
    });
  };
  return {
    items,
    rows,
    pickerKey: active.pickerKey,
    setPickerKey,
    pickMaterial,
    changeRow: (item: JobMaterialSuggestion, patch: Partial<JobMaterialRowState>) => setActive((current) => touch(current, item, patch)),
    removeItem: (item: JobMaterialSuggestion) => setActive((current) => drop(current, item)),
    addItem: (item: JobMaterialSuggestion) => setActive((current) => (
      { ...current, rows: new Map(current.rows).set(item.key, { item, patch: {} }), pickerKey: null }
    )),
  };
}

export type JobMaterialsAnswerController = ReturnType<typeof useJobMaterialsAnswer>;

const messageOf = (cause: unknown, fallback: string) => (cause instanceof Error ? cause.message : fallback);

function useUndoSkip(
  jobId: string,
  decideMutation: ReturnType<typeof useDecideMaterialFlow>,
  onUndone?: () => void,
) {
  const undoingRef = useRef(false);
  return async () => {
    if (undoingRef.current) return;
    undoingRef.current = true;
    try {
      await decideMutation.mutateAsync({ job_ids: [jobId], state: null });
      onUndone?.();
    } catch (cause) {
      toast.error(messageOf(cause, 'Chưa hoàn tác được. Hãy thử lại.'));
    } finally {
      undoingRef.current = false;
    }
  };
}

function useAnswerSubmit(args: UseJobMaterialsAnswerArgs, picked: PickedJobMaterial[]) {
  const { job, suggestions, vouchers = [], onDone, onUndone, onBusyChange, disabled } = args;
  const answerMutation = useAnswerJobMaterials();
  const decideMutation = useDecideMaterialFlow();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busyRef = useRef(false);
  const requestIds = useRef(new Map<string, string>());
  const requestSignature = useRef<string | null>(null);
  const undoSkip = useUndoSkip(job.id, decideMutation, onUndone);
  const run = async (kind: 'save' | 'skip', explicitPicked = picked) => {
    if (busyRef.current || busy || disabled) return;
    busyRef.current = true;
    setBusy(true);
    onBusyChange?.(true);
    setError(null);
    try {
      if (kind === 'save') {
        const signature = `${job.id}:${JSON.stringify(explicitPicked)}`;
        if (requestSignature.current !== signature) {
          requestIds.current.clear();
          requestSignature.current = signature;
        }
        const input = toJobAnswerInput({
          job,
          vouchers,
          suggestions,
          picked: explicitPicked,
          requestIdFor: (voucherId) => {
            const current = requestIds.current.get(voucherId);
            if (current) return current;
            const next = crypto.randomUUID();
            requestIds.current.set(voucherId, next);
            return next;
          },
        });
        await answerMutation.mutateAsync(input);
        requestIds.current.clear();
        toast.success(`Đã ghi ${explicitPicked.length} món cho việc này`);
      } else {
        await decideMutation.mutateAsync({ job_ids: [job.id], state: 'SKIP' });
        toast.success('Đã ghi: không dùng vật tư', { action: { label: 'Hoàn tác', onClick: () => void undoSkip() } });
      }
      onDone?.();
    } catch (cause) {
      const message = messageOf(cause, 'Chưa lưu được vật tư. Hãy thử lại.');
      setError(message);
      if (cause instanceof MaterialFlowConflictError) toast.error(message);
    } finally {
      busyRef.current = false;
      setBusy(false);
      onBusyChange?.(false);
    }
  };
  return {
    busy,
    error,
    run,
    save: (items?: ReadonlyArray<PickedJobMaterial>) => run('save', items ? [...items] : picked),
    skip: () => run('skip'),
  };
}

function addMaterialTo(state: ReturnType<typeof useTouchedAnswer>, material: MatchMaterial) {
  const duplicate = state.items.find((candidate) => state.rows[candidate.key].materialId === material.id);
  if (duplicate) {
    state.changeRow(duplicate, { checked: true });
    state.setPickerKey(null);
    return;
  }
  // Khoá riêng cho mỗi lần thêm: thêm A, đổi thành B rồi thêm A lần nữa vẫn là hai dòng.
  state.addItem({
    key: `extra:${crypto.randomUUID()}`,
    material_id: material.id,
    name: material.name,
    unit: material.unit,
    quantity: 1,
    on_hand: material.on_hand,
    source: 'title',
    voucher_id: null,
    voucher_code: null,
    checked: true,
    reason: 'Đã chọn thêm vật tư.',
  });
}

export function useJobMaterialsAnswer(args: UseJobMaterialsAnswerArgs) {
  const state = useTouchedAnswer(args.job, args.suggestions);
  const picked = useMemo(() => state.items.flatMap((item) => {
    const row = state.rows[item.key];
    return row?.checked ? [{ key: item.key, material_id: row.materialId, quantity: row.quantity ?? 0 }] : [];
  }), [state.items, state.rows]);
  const invalid = state.items.some((item) => {
    const { checked, quantity, materialId } = state.rows[item.key];
    return checked && (!isValidQuantity(quantity) || Boolean(voucherUse(item, quantity, materialId)?.refused));
  });
  const submit = useAnswerSubmit(args, picked);
  return {
    ...state,
    addMaterial: (materialId: string) => {
      const material = args.materials.find((candidate) => candidate.id === materialId);
      if (material) addMaterialTo(state, material);
    },
    picked,
    /** Có dòng đang tích mà chưa ghi được: thiếu số, hoặc món mới dùng nhiều hơn số mua. */
    invalid,
    ...submit,
  };
}
