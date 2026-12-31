import { useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { toast } from 'sonner';
import { useAnswerJobMaterials, useDecideMaterialFlow } from '@/hooks/materials/useMaterialFlow';
import { toJobAnswerInput, type JobSuggestions } from '@/lib/materials/jobSuggest';
import { MaterialFlowConflictError } from '@/lib/materials/flowError';
import type { FlowJob, FlowVoucher, MatchMaterial } from '@/types/materialFlow';

export interface PickedJobMaterial { key: string; material_id: string | null; quantity: number }
export interface JobMaterialRowState { checked: boolean; quantity: number | null; materialId: string | null }

interface TouchedAnswer {
  jobId: string;
  rows: Map<string, JobMaterialRowState>;
  extraItems: JobSuggestions['items'];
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

function defaultRow(item: JobSuggestions['items'][number], blocked: ReadonlySet<string>): JobMaterialRowState {
  return {
    checked: item.checked && !(item.voucher_id && blocked.has(item.voucher_id)),
    quantity: Number.isFinite(item.quantity) && item.quantity > 0 ? item.quantity : 1,
    materialId: item.material_id,
  };
}

function answerItems(
  suggestions: JobSuggestions,
  active: TouchedAnswer,
): JobSuggestions['items'] {
  const suggestionItems = suggestions.items.filter((item) => {
    if (item.source === 'voucher') return true;
    const row = active.rows.get(item.key);
    const selectedMaterialId = row?.materialId ?? item.material_id;
    return !active.extraItems.some((extra) => {
      const extraRow = active.rows.get(extra.key);
      return (extraRow?.materialId ?? extra.material_id) === selectedMaterialId;
    });
  });
  const suggestionKeys = new Set(suggestions.items.map((item) => item.key));
  return [
    ...suggestionItems,
    ...active.extraItems.filter((extra) => !suggestionKeys.has(extra.key)),
  ];
}

function pickedRows(
  rows: Map<string, JobMaterialRowState>,
  item: JobSuggestions['items'][number],
  materialId: string,
  items: JobSuggestions['items'],
  blocked: ReadonlySet<string>,
): Map<string, JobMaterialRowState> {
  const next = new Map(rows);
  const currentRow = next.get(item.key) ?? defaultRow(item, blocked);
  const duplicates = items.filter((candidate) => {
    const candidateRow = next.get(candidate.key) ?? defaultRow(candidate, blocked);
    return candidate.key !== item.key && candidateRow.materialId === materialId
      && !(item.source === 'voucher' && candidate.source === 'voucher');
  });
  const voucherDuplicates = duplicates.filter((candidate) => candidate.source === 'voucher');
  if (item.source === 'voucher') {
    next.set(item.key, { ...currentRow, materialId, checked: true });
    for (const duplicate of duplicates) {
      if (duplicate.source === 'voucher') continue;
      const duplicateRow = next.get(duplicate.key) ?? defaultRow(duplicate, blocked);
      next.set(duplicate.key, { ...duplicateRow, checked: false });
    }
  } else if (voucherDuplicates.length > 0) {
    next.set(item.key, { ...currentRow, materialId, checked: false });
    for (const duplicate of voucherDuplicates) {
      const duplicateRow = next.get(duplicate.key) ?? defaultRow(duplicate, blocked);
      next.set(duplicate.key, { ...duplicateRow, checked: true });
    }
  } else if (duplicates.length > 0) {
    next.set(item.key, { ...currentRow, materialId, checked: false });
    const duplicate = duplicates[0];
    const duplicateRow = next.get(duplicate.key) ?? defaultRow(duplicate, blocked);
    next.set(duplicate.key, { ...duplicateRow, checked: true });
  } else {
    next.set(item.key, { ...currentRow, materialId, checked: true });
  }
  return next;
}

function useTouchedAnswer(job: FlowJob, suggestions: JobSuggestions) {
  const [draft, setDraft] = useState<TouchedAnswer>(() => ({
    jobId: job.id,
    rows: new Map(),
    extraItems: [],
    pickerKey: null,
  }));
  const active = useMemo(() => draft.jobId === job.id ? draft : {
    jobId: job.id,
    rows: new Map<string, JobMaterialRowState>(),
    extraItems: [],
    pickerKey: null,
  }, [draft, job.id]);
  const blocked = useMemo(() => new Set(suggestions.blocked_voucher_ids), [suggestions.blocked_voucher_ids]);
  const items = useMemo(
    () => answerItems(suggestions, active),
    [active, suggestions],
  );
  const rows = useMemo(() => Object.fromEntries(items.map((item) => [
    item.key,
    active.rows.get(item.key) ?? defaultRow(item, blocked),
  ])), [active.rows, blocked, items]);

  const setActive = (update: (current: TouchedAnswer) => TouchedAnswer) => {
    setDraft((current) => update(current.jobId === job.id ? current : active));
  };
  const setPickerKey: Dispatch<SetStateAction<string | null>> = (value) => {
    setActive((current) => ({ ...current, pickerKey: typeof value === 'function' ? value(current.pickerKey) : value }));
  };
  const changeRow = (item: JobSuggestions['items'][number], patch: Partial<JobMaterialRowState>) => {
    setActive((current) => {
      const previous = current.rows.get(item.key) ?? defaultRow(item, blocked);
      const next = new Map(current.rows);
      next.set(item.key, { ...previous, ...patch });
      return { ...current, rows: next };
    });
  };
  const pickMaterial = (item: JobSuggestions['items'][number], materialId: string) => {
    setActive((current) => ({
      ...current,
      rows: pickedRows(current.rows, item, materialId, items, blocked),
      pickerKey: null,
    }));
  };
  return {
    draft: active,
    extraItems: active.extraItems,
    pickerKey: active.pickerKey,
    setActive,
    setPickerKey,
    changeRow,
    pickMaterial,
    items,
    rows,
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
    const item: JobSuggestions['items'][number] = {
      key: `extra:${material.id}`,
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
    state.setActive((current) => ({
      ...current,
      extraItems: current.extraItems.some((candidate) => candidate.key === item.key)
        ? current.extraItems
        : [...current.extraItems, item],
      rows: new Map(current.rows).set(item.key, { checked: true, quantity: 1, materialId: material.id }),
      pickerKey: null,
    }));
  };
  const removeItem = (item: JobSuggestions['items'][number]) => {
    if (!state.draft.extraItems.some((extra) => extra.key === item.key)) {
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
  const submit = useAnswerSubmit(args, picked);
  const items = useAnswerItems(state, args.materials);
  return {
    ...state,
    ...items,
    picked,
    ...submit,
  };
}
