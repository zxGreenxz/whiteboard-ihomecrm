import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import MaterialSearchPicker from './MaterialSearchPicker';
import JobMaterialRow from './JobMaterialRow';
import { formatQuantity } from '@/lib/materials/quantity';
import type { JobMaterialsAnswerController } from './useJobMaterialsAnswer';
import type { FlowJob, MatchMaterial, MaterialFlowInbox } from '@/types/materialFlow';
import type { JobSuggestions } from '@/lib/materials/jobSuggest';

export interface JobMaterialsAnswerProps {
  job: FlowJob;
  suggestions: JobSuggestions;
  materials?: readonly MatchMaterial[];
  vouchers?: readonly MaterialFlowInbox['vouchers'][number][];
  doneButton?: ReactNode;
  onLater: () => void;
  laterLabel?: string;
  showLater?: boolean;
  onEditExisting?: () => void;
  onOpenVoucher?: (voucherId: string) => void;
  disabled?: boolean;
  /** Kết quả của `useJobMaterialsAnswer`; nơi gọi giữ hook để đóng mở khung không mất những gì đã chọn. */
  answer: JobMaterialsAnswerController;
}

type Answer = JobMaterialsAnswerController;

function VoucherNotices({
  ids,
  vouchers,
  busy,
  disabled,
  onOpen,
}: {
  ids: readonly string[];
  vouchers: readonly MaterialFlowInbox['vouchers'][number][];
  busy: boolean;
  disabled: boolean;
  onOpen?: (id: string) => void;
}) {
  const byId = useMemo(() => new Map(vouchers.map((voucher) => [voucher.id, voucher])), [vouchers]);
  return <>{ids.map((id) => (
    <div
      key={id}
      className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-300 bg-amber-50 p-2 text-xs text-amber-950"
    >
      <span>Phiếu {byId.get(id)?.code ?? id} cần kiểm trước</span>
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="h-10"
        onClick={() => onOpen?.(id)}
        disabled={busy || disabled}
      >Kiểm tra</Button>
    </div>
  ))}</>;
}

function ExistingUsage({ job }: { job: FlowJob }) {
  return (
    <div className="rounded-md border bg-background p-2 text-sm">
      <p className="mb-1 font-medium">Đã ghi vật tư</p>
      <ul className="space-y-1">
        {job.used.map((item) => <li key={item.material_id}>{item.material_name} × {formatQuantity(item.quantity)} {item.unit}</li>)}
      </ul>
    </div>
  );
}

function MaterialRows({ answer, materials, disabled }: { answer: Answer; materials: readonly MatchMaterial[]; disabled: boolean }) {
  const toggle = (key: string) => answer.setPickerKey(answer.pickerKey === key ? null : key);
  if (answer.items.length === 0) return null;
  return (
    <div className="divide-y border-y">
      {answer.items.map((item) => (
        <JobMaterialRow
          key={item.key}
          item={item}
          row={answer.rows[item.key]}
          materials={materials}
          pickerOpen={answer.pickerKey === item.key}
          busy={answer.busy}
          disabled={disabled}
          onChange={(patch) => answer.changeRow(item, patch)}
          onPick={(id) => answer.pickMaterial(item, id)}
          onTogglePicker={() => toggle(item.key)}
          onRemove={() => answer.removeItem(item)}
          isExtra={answer.extraItems.some((extra) => extra.key === item.key)}
        />
      ))}
    </div>
  );
}

const NEW_ITEM = '__new__';

function AddMaterial({ answer, materials, disabled }: { answer: Answer; materials: readonly MatchMaterial[]; disabled: boolean }) {
  const open = answer.pickerKey === NEW_ITEM;
  const locked = answer.busy || disabled;
  return <>
    <Button
      type="button"
      variant="outline"
      className="h-11 w-full border-dashed"
      onClick={() => answer.setPickerKey(open ? null : NEW_ITEM)}
      disabled={locked}
    >
      <Plus aria-hidden />Thêm món
    </Button>
    {open && (
      <MaterialSearchPicker
        materials={materials}
        value={null}
        initialQuery=""
        disabled={locked}
        onPick={answer.addMaterial}
        onClose={() => answer.setPickerKey(null)}
      />
    )}
  </>;
}

function AnswerActions({
  answer,
  job,
  doneButton,
  onEdit,
  disabled,
}: { answer: Answer; job: FlowJob; doneButton?: ReactNode; onEdit?: () => void; disabled: boolean }) {
  if (job.used.length > 0) {
    return <>{doneButton}<Button type="button" variant="outline" onClick={onEdit} disabled={answer.busy || disabled || !onEdit}>Sửa</Button></>;
  }
  const invalid = answer.picked.some((item) => !Number.isFinite(item.quantity) || item.quantity <= 0);
  if (answer.picked.length === 0) {
    return (
      <Button type="button" className="h-12 w-full sm:w-auto" onClick={() => void answer.run('skip')} disabled={answer.busy || disabled}>
        Không dùng vật tư
      </Button>
    );
  }
  return (
    <Button
      type="button"
      className="h-12 w-full sm:w-auto"
      onClick={() => void answer.run('save')}
      disabled={answer.busy || disabled || invalid}
    >
      Lưu {answer.picked.length} món và xong
    </Button>
  );
}

function DoneAction({ doneButton, onLater }: { doneButton?: ReactNode; onLater: () => void }) {
  return doneButton ?? (
    <Button type="button" variant="outline" className="h-10 w-full sm:w-auto" onClick={onLater}>
      Xong
    </Button>
  );
}

type AnswerPanelProps = Omit<JobMaterialsAnswerProps, 'materials' | 'vouchers' | 'disabled'> & {
  materials: readonly MatchMaterial[];
  vouchers: readonly MaterialFlowInbox['vouchers'][number][];
  disabled: boolean;
};

function AnswerPanel({
  job,
  suggestions,
  materials,
  vouchers,
  answer,
  doneButton,
  onLater,
  laterLabel,
  showLater,
  onEditExisting,
  onOpenVoucher,
  disabled,
}: AnswerPanelProps) {
  const existing = job.used.length > 0;
  const skipRecorded = !existing && job.review?.state === 'SKIP';
  const [editingSkip, setEditingSkip] = useState(!skipRecorded);
  useEffect(() => {
    setEditingSkip(!skipRecorded);
  }, [job.id, skipRecorded]);
  if (skipRecorded && !editingSkip) {
    return (
      <section aria-label="Vật tư đã dùng" className="w-full space-y-3 rounded-lg border bg-card p-3 text-left">
        <h3 className="font-semibold">Vật tư đã dùng</h3>
        <p className="rounded-md border bg-background p-2 text-sm">Đã ghi: không dùng vật tư</p>
        <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
          <Button type="button" className="h-10 w-full sm:w-auto" onClick={() => setEditingSkip(true)} disabled={answer.busy || disabled}>
            Ghi lại
          </Button>
          <DoneAction doneButton={doneButton} onLater={onLater} />
        </div>
      </section>
    );
  }
  return (
    <section aria-label="Vật tư đã dùng" className="w-full space-y-3 rounded-lg border bg-card p-3 text-left">
      <h3 className="font-semibold">Vật tư đã dùng</h3>
      {existing && <ExistingUsage job={job} />}
      <VoucherNotices ids={suggestions.blocked_voucher_ids} vouchers={vouchers} busy={answer.busy} disabled={disabled} onOpen={onOpenVoucher} />
      {!existing && answer.items.length === 0 && <p className="text-sm text-muted-foreground">Chưa có gợi ý vật tư.</p>}
      {!existing && <MaterialRows answer={answer} materials={materials} disabled={disabled} />}
      {!existing && <AddMaterial answer={answer} materials={materials} disabled={disabled} />}
      {answer.error && <p role="alert" className="rounded-md border border-destructive p-2 text-sm text-destructive">{answer.error}</p>}
      <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
        <AnswerActions answer={answer} job={job} doneButton={doneButton} onEdit={onEditExisting} disabled={disabled} />
        {showLater && (!doneButton || !existing) && (
          <Button type="button" variant="ghost" className="h-10 w-full sm:w-auto" onClick={onLater} disabled={answer.busy || disabled}>
            {existing ? 'Xong' : laterLabel}
          </Button>
        )}
      </div>
    </section>
  );
}

export default function JobMaterialsAnswer(props: JobMaterialsAnswerProps) {
  return (
    <AnswerPanel
      {...props}
      materials={props.materials ?? []}
      vouchers={props.vouchers ?? []}
      disabled={props.disabled ?? false}
      laterLabel={props.laterLabel ?? 'Để sau'}
      showLater={props.showLater ?? true}
    />
  );
}
