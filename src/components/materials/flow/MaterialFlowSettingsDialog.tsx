import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { DateInput } from "@/components/ui/date-input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { useIncomeExpenseTypes } from "@/hooks/useIncomeExpenseTypes";
import { useJobTypes } from "@/hooks/useJobTypes";
import { useOrganization } from "@/contexts/OrganizationContext";
import { useMaterialFlowAccess, useMaterialFlowCounts, useSaveMaterialFlowSettings } from "@/hooks/materials/useMaterialFlow";
import type { MaterialFlowSettings } from "@/types/materialFlow";

export interface MaterialFlowSettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}
type Named = { id: string; name?: string | null; organization_id?: string | null };

const forOrganization = (items: Named[], organizationId: string | null): Named[] => items.filter((item) => {
  if (!item.organization_id || !organizationId) return true;
  return item.organization_id === organizationId;
});

interface SettingsFormProps {
  initial: MaterialFlowSettings;
  organizationId: string;
  expenses: Named[];
  jobs: Named[];
  onClose: () => void;
}

function SettingsForm({ initial, organizationId, expenses, jobs, onClose }: SettingsFormProps) {
  const [startDate, setStartDate] = useState(() => initial.start_date);
  const [voucherTypeIds, setVoucherTypeIds] = useState(() => [...initial.voucher_type_ids]);
  const [jobTypeIds, setJobTypeIds] = useState(() => [...initial.job_type_ids]);
  const [error, setError] = useState<string | null>(null);
  const save = useSaveMaterialFlowSettings();
  const toggle = (ids: string[], setIds: (next: string[]) => void, id: string) =>
    setIds(ids.includes(id) ? ids.filter((item) => item !== id) : [...ids, id]);
  const submit = async () => {
    if (!startDate) return;
    setError(null);
    try {
      await save.mutateAsync({
        organization_id: organizationId, start_date: startDate, voucher_type_ids: voucherTypeIds, job_type_ids: jobTypeIds,
      });
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Chưa lưu được cài đặt.");
    }
  };
  return (
    <>
      <div className="shrink-0 space-y-1 px-4 pt-3 sm:px-6">
        <label htmlFor="material-flow-start-date" className="text-sm font-medium">Theo dõi từ ngày</label>
        <DateInput id="material-flow-start-date" aria-label="Theo dõi từ ngày" value={startDate} onChange={setStartDate} />
        {startDate && startDate < initial.start_date && (
          <p className="text-sm text-amber-700">Phiếu cũ từ ngày này sẽ hiện vào danh sách.</p>
        )}
      </div>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3 sm:px-6">
        <fieldset className="min-w-0 space-y-2">
          <legend className="text-sm font-medium">Loại chi</legend>
          {expenses.length === 0 ? <p className="text-sm text-muted-foreground">Chưa có loại chi.</p> : expenses.map((item) => (
            <label key={item.id} className="flex min-h-11 items-center gap-2">
              <Checkbox checked={voucherTypeIds.includes(item.id)} onCheckedChange={() => toggle(voucherTypeIds, setVoucherTypeIds, item.id)} />
              <span className="min-w-0 break-words">{item.name ?? item.id}</span>
            </label>
          ))}
        </fieldset>
        <fieldset className="min-w-0 space-y-2">
          <legend className="text-sm font-medium">Loại việc</legend>
          {jobs.length === 0 ? <p className="text-sm text-muted-foreground">Chưa có loại việc.</p> : jobs.map((item) => (
            <label key={item.id} className="flex min-h-11 items-center gap-2">
              <Checkbox checked={jobTypeIds.includes(item.id)} onCheckedChange={() => toggle(jobTypeIds, setJobTypeIds, item.id)} />
              <span className="min-w-0 break-words">{item.name ?? item.id}</span>
            </label>
          ))}
        </fieldset>
      </div>
      <div className="shrink-0 space-y-2 border-t bg-background px-4 pb-[calc(0.5rem+env(safe-area-inset-bottom))] pt-3 sm:px-6 md:pb-3">
        <div aria-live="polite" className="text-sm text-amber-700">
          {!voucherTypeIds.length && <p>Sẽ không theo dõi phiếu chi nào.</p>}
          {!jobTypeIds.length && <p>Sẽ không theo dõi việc nào.</p>}
        </div>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <div className="flex flex-col gap-1 md:flex-row-reverse md:items-center md:justify-between">
          <Button type="button" className="h-12 w-full md:w-auto md:min-w-52" disabled={!startDate || save.isPending} onClick={() => void submit()}>
            {save.isPending ? "Đang lưu…" : "Lưu"}
          </Button>
          <Button type="button" className="h-11 px-2" variant="ghost" onClick={onClose}>Huỷ</Button>
        </div>
      </div>
    </>
  );
}

export default function MaterialFlowSettingsDialog({ open, onOpenChange }: MaterialFlowSettingsDialogProps) {
  const { selectedOrganizationId } = useOrganization();
  const access = useMaterialFlowAccess();
  const counts = useMaterialFlowCounts({ enabled: open && access.canView });
  const expenseTypes = useIncomeExpenseTypes("expense", { enabled: open });
  const jobTypes = useJobTypes();
  const initial = counts.data?.settings;
  const expenses = useMemo(() => {
    const tracked = new Set(initial?.voucher_type_ids);
    return forOrganization(expenseTypes.data ?? [], selectedOrganizationId)
      .sort((a, b) => Number(tracked.has(b.id)) - Number(tracked.has(a.id)));
  }, [expenseTypes.data, selectedOrganizationId, initial?.voucher_type_ids]);
  const jobs = useMemo(
    () => forOrganization(jobTypes.data ?? [], selectedOrganizationId),
    [jobTypes.data, selectedOrganizationId],
  );
  const failed = [counts, expenseTypes, jobTypes].find(query => query.isError && !query.data);
  let body = <p role="status" className="p-4 text-sm">Đang tải cài đặt…</p>;
  if (failed) {
    body = (
      <div className="space-y-2 p-4">
        <p role="alert" className="text-sm text-destructive">{failed.error?.message || "Chưa tải được cài đặt."}</p>
        <Button type="button" variant="outline" className="h-11" onClick={() => void failed.refetch()}>Thử lại</Button>
      </div>
    );
  } else if (initial && selectedOrganizationId && expenseTypes.data && jobTypes.data) {
    body = (
      <SettingsForm
        key={selectedOrganizationId}
        initial={initial}
        organizationId={selectedOrganizationId}
        expenses={expenses}
        jobs={jobs}
        onClose={() => onOpenChange(false)}
      />
    );
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          (event.currentTarget as HTMLElement).focus();
        }}
        className={[
          "flex max-h-[90dvh] max-w-2xl flex-col gap-0 overflow-hidden p-0 outline-none",
          "max-md:h-[100dvh] max-md:max-h-[100dvh] max-md:max-w-none max-md:rounded-none max-md:border-0",
        ].join(" ")}
      >
        <DialogHeader className="shrink-0 space-y-1 border-b px-4 pb-3 pt-4 text-left sm:px-6">
          <DialogTitle className="pr-10 text-base">Cài đặt kho vật tư</DialogTitle>
          <DialogDescription>Chọn loại phiếu và việc cần theo dõi trong công ty đang chọn.</DialogDescription>
        </DialogHeader>
        {body}
      </DialogContent>
    </Dialog>
  );
}
