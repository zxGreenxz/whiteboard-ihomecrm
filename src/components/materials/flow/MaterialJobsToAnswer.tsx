import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { useDecideMaterialFlow } from '@/hooks/materials/useMaterialFlow';
import { suggestJobMaterials, type JobSuggestions } from '@/lib/materials/jobSuggest';
import { formatQuantity } from '@/lib/materials/quantity';
import type { FlowJob, FlowVoucher, MaterialFlowInbox, MaterialMatchData } from '@/types/materialFlow';
import { InboxSection } from './InboxRow';
import MaterialJobCard from './MaterialJobCard';

export interface MaterialJobsToAnswerProps {
  inbox: MaterialFlowInbox;
  matchData: MaterialMatchData | undefined;
  onOpenVoucher: (voucherId: string) => void;
  onChanged?: () => void;
  /** false: chỉ xem, không có nút ghi nào. */
  canCreate?: boolean;
}

const EMPTY_SUGGESTIONS: JobSuggestions = { items: [], drafts: {}, blocked_voucher_ids: [] };

function createSuggestionLookup(matchData: MaterialMatchData | undefined) {
  // React Query giữ tham chiếu của từng việc và phiếu không thay đổi khi tải lại.
  const cache = new WeakMap<FlowJob, { vouchers: FlowVoucher[]; suggestions: JobSuggestions }>();
  return (job: FlowJob, byId: ReadonlyMap<string, FlowVoucher>) => {
    if (!matchData) return EMPTY_SUGGESTIONS;
    const vouchers = job.voucher_ids.flatMap((id) => byId.get(id) ?? []);
    const previous = cache.get(job);
    if (previous && previous.vouchers.length === vouchers.length && vouchers.every((v, i) => v === previous.vouchers[i])) {
      return previous.suggestions;
    }
    const suggestions = suggestJobMaterials(job, vouchers, matchData);
    cache.set(job, { vouchers, suggestions });
    return suggestions;
  };
}

function useJobList(jobs: FlowJob[]) {
  const [completed, setCompleted] = useState<ReadonlySet<string>>(() => new Set());
  const [eligible, setEligible] = useState<ReadonlySet<string>>(() => new Set());
  // Chỉ ẩn trong lúc chờ danh sách mới. Việc có thể cần ghi lại sau khi hoàn tác ở máy khác.
  useEffect(() => setCompleted(new Set()), [jobs]);

  const onBulkEligible = useCallback((id: string, include: boolean) => {
    setEligible((current) => {
      const next = new Set(current);
      if (include) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  const complete = (ids: string[]) => setCompleted((current) => new Set([...current, ...ids]));
  const restore = (ids: string[]) => setCompleted((current) => {
    const next = new Set(current);
    for (const id of ids) next.delete(id);
    return next;
  });
  const visible = jobs.filter((job) => job.eligible && !job.review?.state && job.used.length === 0 && !completed.has(job.id));
  const bulkIds = visible.filter((job) => eligible.has(job.id)).map((job) => job.id);
  return { visible, bulkIds, onBulkEligible, complete, restore };
}

function useBulkSkip(list: ReturnType<typeof useJobList>, onChanged?: () => void) {
  const decide = useDecideMaterialFlow();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef(false);

  const showUndo = (ids: string[]) => {
    let undone = false;
    const undo = async () => {
      if (undone) return;
      undone = true;
      try {
        await decide.mutateAsync({ job_ids: ids, state: null });
        list.restore(ids);
        onChanged?.();
      } catch (cause) {
        toast.error(cause instanceof Error ? cause.message : 'Chưa hoàn tác được. Hãy thử lại.');
      }
    };
    toast.success(`Đã ghi ${formatQuantity(ids.length)} việc không dùng vật tư`, {
      action: { label: 'Hoàn tác', onClick: () => void undo() },
    });
  };

  const skip = async () => {
    const ids = list.bulkIds;
    if (request.current || ids.length < 2) return;
    request.current = true;
    setBusy(true);
    setError(null);
    try {
      await decide.mutateAsync({ job_ids: ids, state: 'SKIP' });
      list.complete(ids);
      setOpen(false);
      showUndo(ids);
      onChanged?.();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Chưa đánh dấu được các việc. Hãy thử lại.');
    } finally {
      request.current = false;
      setBusy(false);
    }
  };
  return { open, setOpen, busy, error, skip };
}

function BulkSkip({ count, bulk }: { count: number; bulk: ReturnType<typeof useBulkSkip> }) {
  return (
    <>
      <Button
        type="button"
        variant="outline"
        className="h-auto min-h-11 w-full whitespace-normal md:w-auto"
        onClick={() => bulk.setOpen(true)}
        disabled={bulk.busy}
      >
        Đánh dấu {formatQuantity(count)} việc không có gợi ý là không dùng vật tư
      </Button>
      <AlertDialog open={bulk.open} onOpenChange={bulk.setOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Đánh dấu việc không dùng vật tư?</AlertDialogTitle>
            <AlertDialogDescription>Thao tác này chỉ áp dụng cho {formatQuantity(count)} việc không có món tích sẵn.</AlertDialogDescription>
          </AlertDialogHeader>
          {bulk.error && <p role="alert" className="text-sm text-destructive">{bulk.error}</p>}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={bulk.busy}>Huỷ</AlertDialogCancel>
            <AlertDialogAction
              onClick={(event) => {
                event.preventDefault();
                void bulk.skip();
              }}
              disabled={bulk.busy}
            >
              Xác nhận
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

export default function MaterialJobsToAnswer({ inbox, matchData, onOpenVoucher, onChanged, canCreate = true }: MaterialJobsToAnswerProps) {
  const list = useJobList(inbox.jobs);
  const bulk = useBulkSkip(list, onChanged);
  const suggestionsFor = useMemo(() => createSuggestionLookup(matchData), [matchData]);
  const byId = useMemo(() => new Map(inbox.vouchers.map((voucher) => [voucher.id, voucher])), [inbox.vouchers]);
  const shown = list.visible.length;
  const total = shown + Math.max(0, inbox.counts.jobs - inbox.jobs.length);
  if (!total) return null;
  const suffix = total > shown ? `, đang hiện ${formatQuantity(shown)}` : '';

  return (
    <div className="space-y-2">
      {!matchData && <p role="status" className="text-sm text-muted-foreground">Đang tải gợi ý vật tư…</p>}
      <InboxSection title={`Việc đã xong chưa ghi vật tư · ${formatQuantity(total)}${suffix}`}>
        {list.visible.map((job) => (
          <MaterialJobCard
            key={job.id}
            job={job}
            inbox={inbox}
            canCreate={canCreate}
            matchData={matchData}
            suggestions={suggestionsFor(job, byId)}
            onOpenVoucher={onOpenVoucher}
            onChanged={onChanged}
            onCompleted={(id) => list.complete([id])}
            onUndone={(id) => list.restore([id])}
            onBulkEligible={list.onBulkEligible}
            bulkBusy={bulk.busy}
          />
        ))}
      </InboxSection>
      {canCreate && matchData && list.bulkIds.length >= 2 && <BulkSkip count={list.bulkIds.length} bulk={bulk} />}
    </div>
  );
}
