import { AlertTriangle, Check, Plus, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CurrencyInput } from "@/components/ui/currency-input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { StorageImage } from "@/components/ui/storage-image";
import { AttachmentLightbox } from "@/components/ui/attachment-lightbox";
import { formatDate } from "@/lib/formatDate";
import { formatVND } from "@/lib/utils";
import type { useReceiptFlow } from "./useReceiptFlow";
import ReceiptDialogFooter from "./ReceiptDialogFooter";
import ReceiptLineEditor from "./ReceiptLineEditor";

type ReceiptFlow = ReturnType<typeof useReceiptFlow>;
type Voucher = NonNullable<ReceiptFlow["voucher"]>;
const placeOf = (voucher: Voucher) => [voucher.room_name, voucher.building_name ?? voucher.building_code].filter(Boolean).join(" · ");
const dialogClassName = [
  "flex h-[100dvh] w-full max-w-2xl flex-col gap-0 overflow-hidden p-0",
  "max-md:max-w-none max-md:rounded-none md:max-h-[90dvh] md:h-auto",
].join(" ");

function ReceiptDialogHeader({ flow, voucher }: { flow: ReceiptFlow; voucher: Voucher | null }) {
  return <DialogHeader className="shrink-0 space-y-1 border-b px-4 pb-3 pt-4 text-left sm:px-6">
    <div>
      <div className="flex items-center gap-2 pr-12">
        <DialogTitle className="text-base">Nhập kho</DialogTitle>
        {flow.ordered.length > 1 && <span>Phiếu {flow.index + 1}/{flow.ordered.length}</span>}
      </div>
    </div>
    <div className="flex items-start gap-3">
      <div className="min-w-0 flex-1 space-y-0.5">
        <DialogDescription className="min-w-0 space-y-0.5 text-left">
          {voucher ? <>
            <strong className="line-clamp-2 font-semibold text-foreground">{voucher.name}</strong>
            <span className="block">{placeOf(voucher)} · {formatDate(voucher.voucher_date)} · {voucher.code}</span>
          </> : "Đang tải phiếu…"}
        </DialogDescription>
        {voucher && <p className="text-base font-semibold text-foreground">{formatVND(voucher.total_amount)}</p>}
      </div>
      {voucher?.attachments[0] && (
        <button type="button" aria-label="Xem ảnh chứng từ" onClick={() => flow.setLightbox(0)} className="size-14 shrink-0 rounded border p-1">
          <StorageImage value={voucher.attachments[0]} alt="Ảnh chứng từ" className="size-12 rounded object-cover" />
        </button>
      )}
    </div>
  </DialogHeader>;
}

function ReceiptDialogStatus({ flow, draft }: { flow: ReceiptFlow; draft: NonNullable<ReceiptFlow["draft"]> }) {
  const StatusIcon = flow.isSaved ? Check : Sparkles;
  return <>
    <div role="status" className="flex min-h-10 items-center gap-2 text-sm text-muted-foreground">
      <StatusIcon aria-hidden className="size-4 shrink-0" />
      <span>{flow.savedStatus}</span>
      {flow.ai.status === "failed" && <Button type="button" variant="link" className="h-10 px-1" onClick={flow.ai.retry}>Đọc lại</Button>}
      {flow.ai.status === "done" && flow.edited && (
        <Button type="button" variant="link" className="h-10 px-1" onClick={flow.useAiVersion}>Dùng bản AI</Button>
      )}
    </div>
    {!flow.edited && draft.reasons.length > 0 && <ul className="list-disc space-y-0.5 pl-5 text-sm text-amber-700">
      {draft.reasons.map((reason) => <li key={reason}>{reason}</li>)}
    </ul>}
  </>;
}

function ReceiptDialogBalance({ flow }: { flow: ReceiptFlow }) {
  if (flow.balance === 0 || flow.draft?.lines.length === 0) return null;
  const disabled = flow.busy || !flow.canWrite;
  const totalProblem = flow.showProblems ? flow.problems.find((problem) => problem.field === "total") : null;
  return <div className="rounded border border-amber-400/60 bg-amber-50 p-3 text-sm" role={totalProblem ? "alert" : undefined}>
    <p className="flex items-center gap-2">
      <AlertTriangle aria-hidden className="size-4" />
      {flow.balance > 0 ? `Còn thiếu ${formatVND(flow.balance)}` : `Đang dư ${formatVND(-flow.balance)}`}
    </p>
    <div className="mt-2 flex flex-wrap gap-2">
      <Button id="allocate-amount" type="button" variant="outline" disabled={disabled} onClick={flow.allocate}>Chia vào các món</Button>
      {flow.balance > 0 && (
        <Button type="button" variant="outline" disabled={disabled} onClick={flow.moveShortfallOutside}>
          Đưa vào phần không vào kho
        </Button>
      )}
    </div>
    {totalProblem && <p className="sr-only">{totalProblem.message}</p>}
  </div>;
}

function ReceiptDialogDraft({
  flow, voucher, draft, addLine,
}: { flow: ReceiptFlow; voucher: Voucher; draft: NonNullable<ReceiptFlow["draft"]>; addLine: () => void }) {
  const noLinesProblem = flow.showProblems ? flow.problems.find((problem) => problem.field === "lines") : null;
  const outsideProblems = flow.showProblems
    ? flow.problems.filter((problem) => problem.field === "amount" && !problem.key)
    : [];
  const disabled = flow.busy || !flow.canWrite;
  return <div className="space-y-4">
    <ReceiptDialogStatus flow={flow} draft={draft} />
    {draft.lines.map((line, lineIndex) => <ReceiptLineEditor
      key={line.key} voucher={voucher} draft={draft} line={line} lineIndex={lineIndex}
      materials={flow.matchData?.materials ?? []} pickerKey={flow.pickerKey} busy={disabled}
      problems={flow.showProblems ? flow.problems : []} onChange={flow.change} onPickerChange={flow.setPickerKey} onRemove={flow.removeLine}
    />)}
    {noLinesProblem && <p role="alert" className="text-sm text-destructive">{noLinesProblem.message}</p>}
    <Button id="add-line" type="button" variant="outline" className="h-11 w-full border-dashed" disabled={disabled} onClick={addLine}>
      <Plus aria-hidden />Thêm món
    </Button>
    <div className="flex items-start gap-3">
      <Label htmlFor="outside-amount" className="flex-1 pt-2">Không vào kho (ship, tiền công)</Label>
      <div className="w-36 shrink-0">
        <CurrencyInput
          id="outside-amount"
          aria-label="Không vào kho (ship, tiền công)"
          value={draft.outside_amount}
          disabled={disabled}
          onChange={(value) => flow.change({ ...draft, outside_amount: Math.max(0, Math.round(value)) })}
        />
        {outsideProblems.map((problem) => <p key={problem.message} role="alert" className="mt-1 text-sm text-destructive">{problem.message}</p>)}
      </div>
    </div>
    <ReceiptDialogBalance flow={flow} />
    {flow.error && <p role="alert" className="rounded border border-destructive/40 p-3 text-destructive">{flow.error}</p>}
  </div>;
}

function ReceiptDialogBody({
  flow, voucher, draft, addLine,
}: { flow: ReceiptFlow; voucher: Voucher | null; draft: NonNullable<ReceiptFlow["draft"]> | null; addLine: () => void }) {
  return <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3 sm:px-6">
    {flow.vouchersLoading && <p role="status">Đang tải phiếu…</p>}
    {flow.vouchersError && <p role="alert">
      {flow.vouchersError instanceof Error ? flow.vouchersError.message : "Không tải được phiếu."}{" "}
      <Button type="button" variant="link" className="h-10 px-1" onClick={() => void flow.refetchVouchers()}>Thử lại</Button>
    </p>}
    {flow.matchLoading && !flow.matchData && <p role="status">Đang tải danh mục vật tư…</p>}
    {flow.matchError && <p role="alert">
      {flow.matchError instanceof Error ? flow.matchError.message : "Không tải được danh mục vật tư."}{" "}
      <Button type="button" variant="link" className="h-10 px-1" onClick={() => void flow.refetchMatchData()}>Thử lại</Button>
    </p>}
    {!flow.vouchersLoading && !flow.vouchersError && !voucher && <p className="py-8 text-center">Không có phiếu cần nhập.</p>}
    {voucher && draft && <ReceiptDialogDraft flow={flow} voucher={voucher} draft={draft} addLine={addLine} />}
  </div>;
}

export default function ReceiptDialogView({ flow, open, onOpenChange }: { flow: ReceiptFlow; open: boolean; onOpenChange: (open: boolean) => void }) {
  const { voucher, draft } = flow;
  const addLine = () => {
    if (!draft || !flow.canWrite) return;
    const key = `manual-${Date.now()}-${draft.lines.length}`;
    const empty = draft.lines.length === 0;
    flow.change({
      ...draft,
      lines: [...draft.lines, {
        key, source_text: "", origin: "manual", material_id: null, new_material: null, match: "none", confidence: 0,
        quantity: 1, quantity_guessed: false, line_total: empty ? draft.outside_amount : 0, amount_estimated: false, use: null,
      }],
      outside_amount: empty ? 0 : draft.outside_amount, suggested: empty ? "receive" : draft.suggested, reasons: empty ? [] : draft.reasons,
    });
    flow.setPickerKey(key);
  };
  return <Dialog open={open} onOpenChange={flow.handleOpenChange}>
    <DialogContent
      className={`${dialogClassName} outline-none`}
      data-testid="voucher-receipt-dialog"
      tabIndex={-1}
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus();
      }}
    >
      <ReceiptDialogHeader flow={flow} voucher={voucher} />
      <ReceiptDialogBody flow={flow} voucher={voucher} draft={draft} addLine={addLine} />
      {voucher && draft && (
        <ReceiptDialogFooter
          draft={draft}
          busy={flow.busy}
          isSaved={flow.isSaved}
          canWrite={flow.canWrite}
          suggested={flow.suggested}
          submit={() => void flow.submit()}
          answer={(state) => void flow.answer(state)}
        />
      )}
    </DialogContent>
    <AttachmentLightbox attachments={voucher?.attachments ?? []} index={flow.lightbox} onIndexChange={flow.setLightbox} />
  </Dialog>;
}
