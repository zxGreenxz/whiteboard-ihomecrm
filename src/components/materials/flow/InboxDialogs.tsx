import { AttachmentLightbox } from "@/components/ui/attachment-lightbox";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import type { FlowVoucher } from "@/types/materialFlow";
import { formatQuantity } from "@/lib/materials/quantity";
import { money } from "./InboxUtils";
import MaterialFlowSettingsDialog from "./MaterialFlowSettingsDialog";
import ReceiptDialogLoader from "./ReceiptDialogLoader";

interface InboxDialogsProps {
  dialogIds: string[];
  setDialogIds: (ids: string[]) => void;
  settingsOpen: boolean;
  setSettingsOpen: (open: boolean) => void;
  bulkOpen: boolean;
  setBulkOpen: (open: boolean) => void;
  issueTarget: FlowVoucher | null;
  setIssueTarget: (voucher: FlowVoucher | null) => void;
  sureCount: number;
  itemCount: number;
  totalAmount: number;
  outsideAmount: number;
  bulkReceive: () => void;
  removeIssue: (voucher: FlowVoucher) => void;
  lightbox: { attachments: string[]; index: number } | null;
  setLightbox: (value: { attachments: string[]; index: number } | null) => void;
}

export default function InboxDialogs({
  dialogIds, setDialogIds, settingsOpen, setSettingsOpen, bulkOpen, setBulkOpen,
  issueTarget, setIssueTarget, sureCount, itemCount, totalAmount, outsideAmount, bulkReceive, removeIssue, lightbox, setLightbox,
}: InboxDialogsProps) {
  return <>
    <MaterialFlowSettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} />
    <ReceiptDialogLoader voucherIds={dialogIds} open={dialogIds.length > 0} onOpenChange={(open) => { if (!open) setDialogIds([]); }} />
    <AttachmentLightbox
      attachments={lightbox?.attachments ?? []}
      index={lightbox?.index ?? null}
      onIndexChange={(index) => setLightbox(index === null || !lightbox ? null : { ...lightbox, index })}
    />
    <AlertDialog open={bulkOpen} onOpenChange={setBulkOpen}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Nhập {sureCount} phiếu chắc chắn?</AlertDialogTitle>
          <AlertDialogDescription>
            {formatQuantity(itemCount)} món, tổng tiền các phiếu là {money(totalAmount)}.
            {outsideAmount > 0 && <> Trong đó {money(outsideAmount)} không vào kho.</>}
            {" "}Các phiếu sẽ được ghi lần lượt. Phiếu lỗi vẫn giữ nguyên để bạn kiểm tra lại.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Huỷ</AlertDialogCancel>
          <AlertDialogAction disabled={!sureCount} onClick={() => void bulkReceive()}>Nhập {sureCount} phiếu</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    <AlertDialog open={Boolean(issueTarget)} onOpenChange={(open) => { if (!open) setIssueTarget(null); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Gỡ vật tư khỏi kho?</AlertDialogTitle>
          <AlertDialogDescription>Phiếu chi này đã huỷ. Tồn kho sẽ về như trước khi nhập phiếu, kể cả phần đã ghi dùng ngay.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Huỷ</AlertDialogCancel>
          <AlertDialogAction onClick={() => { if (issueTarget) removeIssue(issueTarget); }}>Gỡ khỏi kho</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </>;
}
