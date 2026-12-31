import { useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Link } from "react-router-dom";
import { Skeleton } from "@/components/ui/skeleton";
import { useMaterialAiBatch } from "@/hooks/materials/useMaterialVoucherAi";
import {
  useMaterialFlowAccess,
  useMaterialFlowInbox,
  useMaterialMatchData,
} from "@/hooks/materials/useMaterialFlow";
import { materialAiKey } from "@/lib/materials/aiRead";
import { useIncomeExpenseTypes } from "@/hooks/useIncomeExpenseTypes";
import { useJobTypes } from "@/hooks/useJobTypes";
import type { FlowVoucher, ReceiptDraft } from "@/types/materialFlow";
import MaterialJobsToAnswer from "./MaterialJobsToAnswer";
import InboxControls from "./InboxControls";
import InboxDialogs from "./InboxDialogs";
import InboxIssueSection from "./InboxIssueSection";
import { currentAi, draftFor, quickAction } from "./InboxUtils";
import InboxVoucherSection from "./InboxVoucherSection";
import InboxWaitingSection from "./InboxWaitingSection";
import { useReceiptSave } from "./useReceiptSave";

function useInboxWrites(access: ReturnType<typeof useMaterialFlowAccess>, draftMap: Map<string, ReceiptDraft>) {
  const receiptSave = useReceiptSave({ canDelete: access.canDelete });
  const [batch, setBatch] = useState({ done: 0, total: 0 });
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});
  const [savingIds, setSavingIds] = useState<ReadonlySet<string>>(new Set());
  const inFlight = useRef(new Set<string>());

  const direct = async (voucher: FlowVoucher, silent = false): Promise<boolean> => {
    const draft = draftMap.get(voucher.id);
    const action = quickAction(draft);
    if (!draft || !action || !access.canCreate || inFlight.current.has(voucher.id)) return false;
    inFlight.current.add(voucher.id);
    setSavingIds(new Set(inFlight.current));
    setRowErrors((current) => ({ ...current, [voucher.id]: "" }));
    try {
      if (action === "receive") {
        await receiptSave.save(voucher, draft, { notify: !silent });
      } else {
        const expectedOn = currentAi(voucher)?.expected_on ?? voucher.review?.expected_on ?? null;
        await receiptSave.decide(voucher, action === "waiting" ? "WAITING" : "SKIP", draft, expectedOn);
      }
      return true;
    } catch (cause) {
      setRowErrors((current) => ({ ...current, [voucher.id]: cause instanceof Error ? cause.message : "Chưa rõ đã lưu chưa." }));
      return false;
    } finally {
      inFlight.current.delete(voucher.id);
      setSavingIds(new Set(inFlight.current));
    }
  };
  const bulkReceive = async (sure: FlowVoucher[]) => {
    if (batch.total || inFlight.current.size || !access.canCreate || !sure.length) return;
    setBatch({ done: 0, total: sure.length });
    let ok = 0;
    for (const [index, voucher] of sure.entries()) {
      if (await direct(voucher, true)) ok += 1;
      setBatch({ done: index + 1, total: sure.length });
    }
    const failed = sure.length - ok;
    if (failed) toast.warning(`Đã nhập ${ok} phiếu, ${failed} phiếu chưa được`);
    else toast.success(`Đã nhập ${ok} phiếu`);
    setBatch({ done: 0, total: 0 });
  };
  const removeIssue = async (voucher: FlowVoucher) => {
    if (!voucher.receipt || !access.canDelete) return;
    try {
      await receiptSave.remove({ voucherId: voucher.id, purchaseId: voucher.receipt.purchase_id });
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "Chưa gỡ được vật tư khỏi kho.";
      setRowErrors((current) => ({ ...current, [voucher.id]: message }));
    }
  };
  return { batch, rowErrors, savingIds, direct, bulkReceive, removeIssue };
}

function LoadError({ message, retry }: { message: string; retry: () => void }) {
  return (
    <div role="alert" className="flex items-center gap-2 rounded border border-destructive/40 p-3 text-sm">
      <span className="flex-1">{message}</span>
      <Button type="button" variant="outline" className="h-11" onClick={retry}>Thử lại</Button>
    </div>
  );
}

export default function MaterialFlowInbox() {
  const access = useMaterialFlowAccess();
  const enabled = access.ready && access.canView;
  const inbox = useMaterialFlowInbox({ enabled });
  const match = useMaterialMatchData({ enabled });
  const aiBatch = useMaterialAiBatch();
  const expenseTypes = useIncomeExpenseTypes("expense");
  const jobTypes = useJobTypes();
  const [dialogIds, setDialogIds] = useState<string[]>([]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [issueTarget, setIssueTarget] = useState<FlowVoucher | null>(null);
  const [lightbox, setLightbox] = useState<{ attachments: string[]; index: number } | null>(null);
  const data = inbox.data;
  const draftMap = useMemo(() => {
    const catalog = match.data;
    if (!data || !catalog) return new Map<string, ReceiptDraft>();
    return new Map(data.vouchers.map((voucher) => [voucher.id, draftFor(voucher, catalog)]));
  }, [data, match.data]);
  const { batch, rowErrors, savingIds, direct, bulkReceive, removeIssue } = useInboxWrites(access, draftMap);
  if (!access.ready || inbox.isLoading) {
    return <div role="status" className="space-y-3"><Skeleton className="h-12 w-full" /><Skeleton className="h-48 w-full" /></div>;
  }
  if (!access.canView) return <p role="alert" className="rounded border p-4 text-sm">Bạn không có quyền xem kho vật tư.</p>;
  if (inbox.error) return <LoadError message={inbox.error.message} retry={() => void inbox.refetch()} />;
  if (!data) return null;
  const { vouchers } = data;
  const issues = vouchers.filter((voucher) => voucher.issue);
  const waiting = vouchers.filter((voucher) => !voucher.issue && voucher.review?.state === "WAITING");
  const newVouchers = vouchers.filter((voucher) => !voucher.issue && !voucher.receipt && voucher.review?.state !== "WAITING");
  const sure = newVouchers.filter((voucher) => quickAction(draftMap.get(voucher.id)) === "receive");
  const aiCandidates = newVouchers.filter(
    (voucher) =>
      voucher.review?.ai_key !== materialAiKey(voucher) &&
      (voucher.attachments.length > 0 || !draftMap.get(voucher.id)?.sure),
  );
  const bulkBusy = batch.total > 0;
  const negativeCount = match.data?.materials.filter((material) => material.on_hand < 0).length ?? 0;
  const hasRows = issues.length + newVouchers.length + waiting.length + data.jobs.length > 0;
  const aiProblem = aiBatch.error
    ?? (!aiBatch.running && aiBatch.failed ? `AI chưa đọc được ${aiBatch.failed} phiếu. Phiếu đó vẫn nhập tay được.` : null);
  const startAi = () => {
    if (match.data && !aiBatch.running) aiBatch.start(aiCandidates, match.data);
  };
  return <div className="space-y-5" data-testid="material-flow-inbox">
    <h2 className="sr-only">Cần ghi</h2>
    {match.error && <LoadError message={match.error.message} retry={() => void match.refetch()} />}
    <InboxControls
      running={aiBatch.running}
      done={aiBatch.done}
      total={aiBatch.total}
      aiProblem={aiProblem}
      aiCount={match.data ? aiCandidates.length : 0}
      sureCount={batch.total || sure.length}
      bulkBusy={bulkBusy}
      bulkProgress={batch.done}
      saving={savingIds.size > 0}
      empty={!hasRows}
      canCreate={access.canCreate}
      showSettings={Boolean(access.canEdit && expenseTypes.data?.length && jobTypes.data?.length)}
      onStop={aiBatch.stop}
      onStartAi={startAi}
      onBulk={() => setBulkOpen(true)}
      onSettings={() => setSettingsOpen(true)}
    />
    <InboxIssueSection
      issues={issues}
      canDelete={access.canDelete}
      rowErrors={rowErrors}
      onRemove={setIssueTarget}
      onOpen={(voucher) => setDialogIds([voucher.id])}
    />
    <InboxVoucherSection
      vouchers={newVouchers}
      draftMap={draftMap}
      matchData={match.data}
      loading={match.isLoading}
      canCreate={access.canCreate}
      bulkBusy={bulkBusy}
      savingIds={savingIds}
      rowErrors={rowErrors}
      onDirect={direct}
      onOpen={(id) => setDialogIds([id])}
      onImage={(attachments) => setLightbox({ attachments, index: 0 })}
    />
    <InboxWaitingSection vouchers={waiting} onOpen={(id) => setDialogIds([id])} />
    {data.jobs.length > 0 && (
      <MaterialJobsToAnswer inbox={data} matchData={match.data} onOpenVoucher={(id) => setDialogIds([id])} />
    )}
    {negativeCount > 0 && (
      <Link className="text-sm text-amber-700 underline" to="/materials/adjustments">
        {negativeCount} món đang âm kho, kiểm kê để sửa
      </Link>
    )}
    <InboxDialogs
      dialogIds={dialogIds}
      setDialogIds={setDialogIds}
      settingsOpen={settingsOpen}
      setSettingsOpen={setSettingsOpen}
      bulkOpen={bulkOpen}
      setBulkOpen={setBulkOpen}
      issueTarget={issueTarget}
      setIssueTarget={setIssueTarget}
      sureCount={sure.length}
      itemCount={sure.reduce((sum, voucher) => sum + (draftMap.get(voucher.id)?.lines.length ?? 0), 0)}
      totalAmount={sure.reduce((sum, voucher) => sum + voucher.total_amount, 0)}
      bulkReceive={() => bulkReceive(sure)}
      removeIssue={removeIssue}
      lightbox={lightbox}
      setLightbox={setLightbox}
    />
  </div>;
}
