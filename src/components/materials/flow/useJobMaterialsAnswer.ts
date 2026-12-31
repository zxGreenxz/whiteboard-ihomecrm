import { useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { toast } from 'sonner';
import { useAnswerJobMaterials, useDecideMaterialFlow } from '@/hooks/materials/useMaterialFlow';
import { voucherUse } from '@/lib/materials/jobAnswer';
import { toJobAnswerInput, type JobMaterialSuggestion, type JobSuggestions } from '@/lib/materials/jobSuggest';
import { MaterialFlowConflictError } from '@/lib/materials/flowError';
import { isValidQuantity } from '@/lib/materials/quantity';
import type { FlowJob, FlowVoucher, MatchMaterial } from '@/types/materialFlow';

export interface PickedJobMaterial { key: string; material_id: string | null; quantity: number }
export interface JobMaterialRowState { checked: boolean; quantity: number | null; materialId: string | null }

interface TouchedAnswer {
  jobId: string;
  /** Chỉ giữ phần người dùng đã đổi; phần chưa đụng tới vẫn theo gợi ý mới nhất. */
  rows: ReadonlyMap<string, Partial<JobMaterialRowState>>;
  extraItems: readonly JobMaterialSuggestion[];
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

const emptyAnswer = (jobId: string): TouchedAnswer => ({ jobId, rows: new Map(), extraItems: [], pickerKey: null });

function defaultRow(item: JobMaterialSuggestion, blocked: ReadonlySet<string>): JobMaterialRowState {
  return {
    checked: item.checked && !(item.voucher_id && blocked.has(item.voucher_id)),
    quantity: Number.isFinite(item.quantity) && item.quantity > 0 ? item.quantity : 1,
    materialId: item.material_id,
  };
}

/** Danh sách đang hiện: gợi ý mới nhất, chồng lên là phần người dùng đã đổi. */
function shownAnswer(suggestions: JobSuggestions, active: TouchedAnswer) {
  const blocked = new Set(suggestions.blocked_voucher_ids);
  const rowOf = (item: JobMaterialSuggestion) => ({ ...defaultRow(item, blocked), ...active.rows.get(item.key) });
  // Phiếu chi hiện ra sau, đúng món đã thêm tay: chỉ để lại dòng phiếu chi, giữ số đã gõ.
  const replaced = new Map<string, JobMaterialSuggestion>();
  for (const extra of active.extraItems) {
    const row = rowOf(extra);
    const voucher = row.checked && suggestions.items.find((item) => (
      item.source === 'voucher' && item.material_id === row.materialId && rowOf(item).checked
      && !active.rows.has(item.key) && !replaced.has(item.key)
    ));
    if (voucher) replaced.set(voucher.key, extra);
  }
  const hidden = new Set(replaced.values());
  const addedByHand = new Set(active.extraItems.map((extra) => rowOf(extra).materialId));
  const items = [
    ...suggestions.items.filter((item) => item.source === 'voucher' || !addedByHand.has(rowOf(item).materialId)),
    ...active.extraItems.filter((extra) => !hidden.has(extra)),
  ];
  const rows = Object.fromEntries(items.map((item) => {
    const extra = replaced.get(item.key);
    return [item.key, extra ? { ...rowOf(item), ...active.rows.get(extra.key) } : rowOf(item)];
  }));
  return { items, rows, replaced };
}

function useTouchedAnswer(job: FlowJob, suggestions: JobSuggestions) {
  const [draft, setDraft] = useState<TouchedAnswer>(() => emptyAnswer(job.id));
  const active = useMemo(() => draft.jobId === job.id ? draft : emptyAnswer(job.id), [draft, job.id]);
  const { items, rows, replaced } = useMemo(() => shownAnswer(suggestions, active), [suggestions, active]);

  const setActive = (update: (current: TouchedAnswer) => TouchedAnswer) => {
    setDraft((current) => update(current.jobId === job.id ? current : active));
  };
  const setPickerKey: Dispatch<SetStateAction<string | null>> = (value) => {
    setActive((current) => ({ ...current, pickerKey: typeof value === 'function' ? value(current.pickerKey) : value }));
  };
  /** Dòng phiếu chi đang thay cho một dòng thêm tay thì nhận luôn phần đã gõ ở dòng đó. */
  const touch = (current: TouchedAnswer, item: JobMaterialSuggestion, patch: Partial<JobMaterialRowState>): TouchedAnswer => {
    const extra = replaced.get(item.key);
    const typed = extra && current.rows.get(extra.key);
    return {
      ...current,
      rows: new Map(current.rows).set(item.key, { ...typed, ...current.rows.get(item.key), ...patch }),
      extraItems: current.extraItems.filter((candidate) => candidate !== extra),
    };
  };
  const changeRow = (item: JobMaterialSuggestion, patch: Partial<JobMaterialRowState>) => {
    setActive((current) => touch(current, item, patch));
  };
  const pickMaterial = (item: JobMaterialSuggestion, materialId: string) => {
    const isVoucher = item.source === 'voucher';
    const same = items.filter((other) => (
      other.key !== item.key && rows[other.key].materialId === materialId && !(isVoucher && other.source === 'voucher')
    ));
    // Hai dòng cùng món thì chỉ một dòng được tích: ưu tiên dòng phiếu chi, rồi tới dòng có sẵn.
    const vouchers = same.filter((other) => other.source === 'voucher');
    const kept = vouchers.length > 0 ? vouchers : same.slice(0, 1);
    setActive((current) => {
      let next = touch(current, item, { materialId, checked: isVoucher || same.length === 0 });
      for (const other of isVoucher ? same : kept) next = touch(next, other, { checked: !isVoucher });
      return { ...next, pickerKey: null };
    });
  };
  return { extraItems: active.extraItems, pickerKey: active.pickerKey, setActive, setPickerKey, changeRow, pickMaterial, items, rows };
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

function useAnswerItems(
  state: ReturnType<typeof useTouchedAnswer>,
  materials: readonly MatchMaterial[],
) {
  const addMaterial = (materialId: string) => {
    const material = materials.find((candidate) => candidate.id === materialId);
    if (!material) return;
    const duplicate = state.items.find((candidate) => state.rows[candidate.key]?.materialId === material.id);
    if (duplicate) {
      state.changeRow(duplicate, { checked: true });
      state.setPickerKey(null);
      return;
    }
    // Khoá riêng cho mỗi lần thêm: thêm A, đổi thành B rồi thêm A lần nữa vẫn là hai dòng.
    const item: JobMaterialSuggestion = {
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
    };
    state.setActive((current) => ({ ...current, extraItems: [...current.extraItems, item], pickerKey: null }));
  };
  const removeItem = (item: JobMaterialSuggestion) => {
    if (!state.extraItems.some((extra) => extra.key === item.key)) {
      state.changeRow(item, { checked: false });
      return;
    }
    state.setActive((current) => {
      const rows = new Map(current.rows);
      rows.delete(item.key);
      return { ...current, rows, extraItems: current.extraItems.filter((extra) => extra.key !== item.key) };
    });
  };
  return { addMaterial, removeItem };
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
  const items = useAnswerItems(state, args.materials);
  return {
    ...state,
    ...items,
    picked,
    /** Có dòng đang tích mà chưa ghi được: thiếu số, hoặc món mới dùng nhiều hơn số mua. */
    invalid,
    ...submit,
  };
}
