import { useMemo, useState, type ReactNode } from 'react';
import { ReconcileBoundary } from '@/components/bank-reconcile/ReconcileBoundary';
import {
  useMaterialFlowAccess,
  useMaterialFlowJob,
  useMaterialMatchData,
} from '@/hooks/materials/useMaterialFlow';
import { importInBackground } from '@/lib/chunkReload';
import { deferDialog } from '@/lib/deferDialog';
import { suggestJobMaterials } from '@/lib/materials/jobSuggest';
import JobMaterialsAnswer from './JobMaterialsAnswer';
import { useJobMaterialsAnswer, type UseJobMaterialsAnswerArgs } from './useJobMaterialsAnswer';
import type { VoucherReceiptDialogProps } from './VoucherReceiptDialog';
import type { FlowJob } from '@/types/materialFlow';

function JobReceiptDialog(props: VoucherReceiptDialogProps) {
  const [VoucherReceiptDialog] = useState(() => deferDialog(
    () => importInBackground(() => import('./VoucherReceiptDialog')),
  ));
  return (
    <ReconcileBoundary fallback={() => (
      <p role="alert" className="text-sm text-destructive">Chưa mở được bảng Nhập kho. Bấm «Kiểm tra» để thử lại.</p>
    )}>
      <VoucherReceiptDialog {...props} />
    </ReconcileBoundary>
  );
}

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
  const job = useMemo<FlowJob | undefined>(() => query.data?.jobs.find((item) => item.id === id), [id, query.data]);
  const vouchers = useMemo(
    () => (query.data && job ? query.data.vouchers.filter((voucher) => job.voucher_ids.includes(voucher.id)) : []),
    [job, query.data],
  );
  const suggestions = useMemo(
    () => (job && matchQuery.data ? suggestJobMaterials(job, vouchers, matchQuery.data) : undefined),
    [job, matchQuery.data, vouchers],
  );

  if (!access.ready) return <>{legacy}</>;
  if (!access.canCreate) return <>{legacy}</>;
  if (query.isPending || matchQuery.isPending) return null;
  if (query.isError || matchQuery.isError || !query.data || !matchQuery.data) return <>{legacy}</>;
  if (!job?.eligible || !suggestions) return <>{legacy}</>;

  const openVoucher = (voucherId: string) => {
    setReceipt(previous => ({ ids: [voucherId], attempt: (previous?.attempt ?? 0) + 1 }));
  };

  return (
    <>
      <OpenJobMaterials
        key={job.id}
        job={job}
        suggestions={suggestions}
        materials={matchQuery.data.materials}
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
        <JobReceiptDialog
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
