import { Button } from "@/components/ui/button";
import type { ReceiptDraft } from "@/types/materialFlow";

interface ReceiptDialogFooterProps {
  draft: ReceiptDraft;
  busy: boolean;
  isSaved: boolean;
  canWrite?: boolean;
  suggested?: string;
  submit: () => void;
  answer: (state: "WAITING" | "SKIP") => void;
}

export default function ReceiptDialogFooter({ draft, busy, isSaved, canWrite = true, suggested, submit, answer }: ReceiptDialogFooterProps) {
  if (!canWrite) {
    return (
      <div className="flex shrink-0 items-center border-t bg-background px-4 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] sm:px-6">
        <p role="status" className="text-sm text-muted-foreground">
          {isSaved ? "Tài khoản này chưa có quyền sửa phiếu nhập." : "Tài khoản này chưa có quyền nhập kho."}
        </p>
      </div>
    );
  }
  const hasLines = draft.lines.length > 0;
  const primaryAction = () => {
    if (isSaved) submit();
    else if (!hasLines || suggested === "skip") answer("SKIP");
    else if (suggested === "waiting") answer("WAITING");
    else submit();
  };
  let primaryLabel = `Nhập kho ${draft.lines.length} món`;
  if (isSaved) primaryLabel = "Lưu thay đổi";
  else if (!hasLines || suggested === "skip") primaryLabel = "Không phải vật tư";
  else if (suggested === "waiting") primaryLabel = "Hàng chưa về, để chờ";
  return (
    <div className="flex shrink-0 flex-col gap-2 border-t bg-background px-4 py-3
      pb-[calc(0.75rem+env(safe-area-inset-bottom))] md:flex-row-reverse md:items-center md:justify-between sm:px-6">
      <Button
        type="button"
        className="h-12 min-h-12 w-full md:w-auto md:min-w-52"
        disabled={busy}
        onClick={() => void primaryAction()}
      >
        {busy ? "Đang lưu…" : primaryLabel}
      </Button>
      {!isSaved && hasLines && <div className="grid grid-cols-2 gap-2 md:flex">
        {suggested !== "skip" && suggested !== "waiting" && (
          <Button type="button" variant="ghost" className="h-11" disabled={busy} onClick={() => void answer("WAITING")}>Hàng chưa về</Button>
        )}
        {(suggested === "skip" || suggested === "waiting") && (
          <Button type="button" variant="ghost" className="h-11" disabled={busy} onClick={() => void submit()}>Nhập kho luôn</Button>
        )}
        {suggested !== "skip" && (
          <Button type="button" variant="ghost" className="h-11" disabled={busy} onClick={() => void answer("SKIP")}>Không phải vật tư</Button>
        )}
      </div>}
    </div>
  );
}
