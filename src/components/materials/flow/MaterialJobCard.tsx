import { useEffect, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { formatDate } from '@/lib/formatDate';
import type { JobSuggestions } from '@/lib/materials/jobSuggest';
import { formatQuantity } from '@/lib/materials/quantity';
import { vnTodayISO } from '@/lib/vnDate';
import type { FlowJob, MaterialFlowInbox, MatchMaterial, MaterialMatchData } from '@/types/materialFlow';
import { InboxRow } from './InboxRow';
import JobMaterialsAnswer from './JobMaterialsAnswer';
import { useJobMaterialsAnswer, type JobMaterialsAnswerController } from './useJobMaterialsAnswer';

interface MaterialJobCardProps {
  job: FlowJob;
  inbox: MaterialFlowInbox;
  canCreate?: boolean;
  matchData: MaterialMatchData | undefined;
  suggestions: JobSuggestions;
  onOpenVoucher: (voucherId: string) => void;
  onChanged?: () => void;
  onCompleted: (jobId: string) => void;
  onUndone: (jobId: string) => void;
  onBulkEligible: (jobId: string, eligible: boolean) => void;
  bulkBusy: boolean;
}

const NO_MATERIALS: MatchMaterial[] = [];

function metadata(job: FlowJob) {
  const day = job.completed_at && vnTodayISO(new Date(job.completed_at));
  const completed = day && `xong ${formatDate(`${day}T00:00:00`)}`;
  const assignee = job.assignee_name && `người làm: ${job.assignee_name}`;
  return [job.building_name, job.room_name, completed, assignee].filter(Boolean).join(' · ');
}

function summaryText(items: { name: string | undefined; quantity: number }[]) {
  if (!items.length) return 'Chưa có gợi ý';
  return items.map((item) => {
    const quantity = Number.isFinite(item.quantity) && item.quantity > 0 ? formatQuantity(item.quantity) : '?';
    return `${item.name} ×${quantity}`;
  }).join(', ');
}

function voucherWarning(vouchers: MaterialFlowInbox['vouchers'], id: string) {
  return `Phiếu ${vouchers.find((voucher) => voucher.id === id)?.code} cần kiểm trước`;
}

interface ActionsProps {
  answer: JobMaterialsAnswerController;
  onExpand: () => void;
  disabled: boolean;
}

function CollapsedActions({ answer, onExpand, disabled }: ActionsProps) {
  const count = answer.picked.length;
  const invalid = answer.picked.some(({ quantity }) => !Number.isFinite(quantity) || quantity <= 0);
  const skip = () => void answer.skip();
  return (
    <div className="grid min-w-0 flex-1 grid-cols-2 gap-2 md:flex">
      {count > 0 ? (
        <Button type="button" className="h-11" onClick={() => void answer.save()} disabled={disabled || invalid}>
          Lưu {formatQuantity(count)} món
        </Button>
      ) : (
        <Button type="button" className="h-11 px-2" onClick={skip} disabled={disabled}>Không dùng vật tư</Button>
      )}
      <Button type="button" variant="outline" className="h-11" onClick={onExpand} disabled={disabled}>Chọn món</Button>
      {count > 0 && (
        <Button type="button" variant="ghost" className="h-11 max-md:col-span-2" onClick={skip} disabled={disabled}>
          Không dùng vật tư
        </Button>
      )}
    </div>
  );
}

export default function MaterialJobCard(props: MaterialJobCardProps) {
  if (props.canCreate !== false) return <EditableJobCard {...props} />;

  const { job, inbox, matchData, suggestions } = props;
  const warning = suggestions.blocked_voucher_ids.map((id) => voucherWarning(inbox.vouchers, id)).join(' · ');
  return (
    <InboxRow title={job.title} details={metadata(job)} items={matchData ? summaryText(suggestions.items) : undefined} warning={warning} stacked>
      {null}
    </InboxRow>
  );
}

function EditableJobCard({
  job, inbox, matchData, suggestions, onOpenVoucher, onChanged, onCompleted, onUndone, onBulkEligible, bulkBusy,
}: MaterialJobCardProps) {
  const [expanded, setExpanded] = useState(false);
  const vouchers = useMemo(
    () => inbox.vouchers.filter((voucher) => job.voucher_ids.includes(voucher.id)),
    [inbox.vouchers, job.voucher_ids],
  );
  const materials = matchData?.materials ?? NO_MATERIALS;
  const answer = useJobMaterialsAnswer({
    job, suggestions, materials, vouchers, disabled: bulkBusy,
    onDone: () => {
      onCompleted(job.id);
      onChanged?.();
    },
    onUndone: () => {
      onUndone(job.id);
      onChanged?.();
    },
  });
  const disabled = answer.busy || bulkBusy;
  const canSkipInBulk = !!matchData && !answer.busy && answer.picked.length === 0
    && suggestions.blocked_voucher_ids.length === 0 && !suggestions.items.some((item) => item.source === 'voucher');
  useEffect(() => {
    if (!canSkipInBulk) return;
    onBulkEligible(job.id, true);
    return () => onBulkEligible(job.id, false);
  }, [canSkipInBulk, job.id, onBulkEligible]);

  if (expanded) {
    return (
      <InboxRow title={job.title} details={metadata(job)} stacked>
        <JobMaterialsAnswer
          job={job}
          suggestions={suggestions}
          materials={materials}
          vouchers={vouchers}
          answer={answer}
          onLater={() => setExpanded(false)}
          laterLabel="Thu gọn"
          onOpenVoucher={onOpenVoucher}
          showLater
          disabled={bulkBusy}
        />
      </InboxRow>
    );
  }

  const actions = <CollapsedActions answer={answer} onExpand={() => setExpanded(true)} disabled={disabled} />;
  const blocked = suggestions.blocked_voucher_ids;
  const picked = answer.picked.map((item) => ({
    name: materials.find((material) => material.id === item.material_id)?.name
      ?? answer.items.find((candidate) => candidate.key === item.key)?.name,
    quantity: item.quantity,
  }));
  return (
    <InboxRow
      title={job.title}
      details={metadata(job)}
      items={matchData ? summaryText(picked) : undefined}
      error={answer.error}
    >
      {blocked.length === 0 ? actions : (
        <div className="min-w-0 flex-1 space-y-2">
          {blocked.map((id) => (
            <div key={id} className="flex items-center justify-between gap-2 text-sm text-amber-700">
              <span>{voucherWarning(vouchers, id)}</span>
              <Button type="button" className="h-10" variant="outline" onClick={() => onOpenVoucher(id)} disabled={disabled}>
                Kiểm tra
              </Button>
            </div>
          ))}
          {actions}
        </div>
      )}
    </InboxRow>
  );
}
