import { useMemo, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import {
  useMaterialFlowAccess,
  useMaterialFlowJob,
  useMaterialMatchData,
} from '@/hooks/materials/useMaterialFlow';
import { suggestJobMaterials } from '@/lib/materials/jobSuggest';
import JobMaterialsAnswer from './JobMaterialsAnswer';
import ReceiptDialogLoader from './ReceiptDialogLoader';
import { useJobMaterialsAnswer, type UseJobMaterialsAnswerArgs } from './useJobMaterialsAnswer';
import type { FlowJob } from '@/types/materialFlow';

interface JobMaterialsFlowProps {
  id: string;
  disabled?: boolean;
  onBusyChange?: (busy: boolean) => void;
  onEditExisting?: () => void;
  onDone?: () => void;
  doneButton?: ReactNode;
  onLater: () => void;
  legacy: ReactNode;
}

interface OpenJobMaterialsProps extends UseJobMaterialsAnswerArgs {
  doneButton?: ReactNode;
  onLater: () => void;
  onEditExisting?: () => void;
  onOpenVoucher: (voucherId: string) => void;
}

function OpenJobMaterials({ doneButton, onLater, onEditExisting, onOpenVoucher, ...args }: OpenJobMaterialsProps) {
  const answer = useJobMaterialsAnswer(args);
  return (
    <JobMaterialsAnswer
      job={args.job}
      suggestions={args.suggestions}
      materials={args.materials}
      vouchers={args.vouchers}
      answer={answer}
      doneButton={doneButton}
      onLater={onLater}
      onEditExisting={onEditExisting}
      onOpenVoucher={onOpenVoucher}
      disabled={args.disabled}
    />
  );
}

export default function JobMaterialsFlow({
  id, disabled, onBusyChange, onEditExisting, onDone, doneButton, onLater, legacy,
}: JobMaterialsFlowProps) {
  const access = useMaterialFlowAccess();
  const query = useMaterialFlowJob(id, { enabled: access.ready && access.canCreate });
  const matchQuery = useMaterialMatchData({ enabled: access.ready && access.canCreate });
  const [receipt, setReceipt] = useState<{ ids: string[]; attempt: number } | null>(null);
  // Lượt tải lại hỏng thì React Query vẫn giữ dữ liệu cũ, nên khung và món đang chọn còn nguyên.
  const inbox = query.data;
  const matchData = matchQuery.data;
  const job = useMemo<FlowJob | undefined>(() => inbox?.jobs.find((item) => item.id === id), [id, inbox]);
  const vouchers = useMemo(
    () => (inbox && job ? inbox.vouchers.filter((voucher) => job.voucher_ids.includes(voucher.id)) : []),
    [inbox, job],
  );
  const suggestions = useMemo(
    () => (job && matchData ? suggestJobMaterials(job, vouchers, matchData) : undefined),
    [job, matchData, vouchers],
  );

  if (!access.ready) return <>{legacy}</>;
  if (!access.canCreate) return <>{legacy}</>;
  if (query.isPending || matchQuery.isPending) return null;
  if (!inbox || !matchData) return <>{legacy}</>;
  if (!job?.eligible || !suggestions) return <>{legacy}</>;

  const openVoucher = (voucherId: string) => {
    setReceipt(previous => ({ ids: [voucherId], attempt: (previous?.attempt ?? 0) + 1 }));
  };

  const reloadFailed = query.isError || matchQuery.isError;
  const retry = () => {
    void query.refetch();
    void matchQuery.refetch();
  };

  return (
    <>
      {reloadFailed && (
        <div
          role="alert"
          className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-md border p-2 text-sm text-destructive"
        >
          <span>Chưa tải lại được dữ liệu kho.</span>
          <Button type="button" variant="outline" className="h-10" onClick={retry}>Thử lại</Button>
        </div>
      )}
      <OpenJobMaterials
        key={job.id}
        job={job}
        suggestions={suggestions}
        materials={matchData.materials}
        vouchers={vouchers}
        onLater={onLater}
        onDone={onDone ?? onLater}
        doneButton={doneButton}
        onEditExisting={onEditExisting}
        onOpenVoucher={openVoucher}
        onBusyChange={onBusyChange}
        disabled={disabled ?? false}
      />
      {receipt && (
        <ReceiptDialogLoader
          key={receipt.attempt}
          voucherIds={receipt.ids}
          open
          onOpenChange={open => { if (!open) setReceipt(null); }}
          onAnswered={() => {
            setReceipt(null);
            void query.refetch();
          }}
        />
      )}
    </>
  );
}
