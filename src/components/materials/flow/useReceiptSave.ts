import { useRef } from "react";
import { toast } from "sonner";
import {
  useDecideMaterialFlow,
  useReceiveVoucher,
  useUnreceiveVoucher,
} from "@/hooks/materials/useMaterialFlow";
import { formatQuantity } from "@/lib/materials/quantity";
import { toReceiveInput } from "@/lib/materials/receiptDraft";
import type { FlowVoucher, ReceiptDraft } from "@/types/materialFlow";
import { draftToStore, newRequestId } from "./ReceiptDraftUtils";

type UndoInput = { voucherId: string; purchaseId: string };
type RequestIds = Map<string, { signature: string; id: string }>;

export interface ReceiptSaveOptions {
  canDelete?: boolean;
  /** false: nhập cả lô, nơi gọi tự tải lại một lần khi xong. */
  refresh?: boolean;
}

function receiptDescription(voucher: FlowVoucher, draft: ReceiptDraft): string | undefined {
  const uses = new Set<string>();
  for (const { use } of draft.lines) {
    if (!use) continue;
    if (use.target === "PLACE") {
      uses.add(`tại ${voucher.room_name ?? voucher.building_code ?? voucher.building_name ?? "đây"}`);
    } else {
      const job = voucher.jobs.find(item => item.id === use.job_id);
      if (job) uses.add(`cho việc «${job.title}»`);
    }
  }
  return uses.size ? `Đã ghi dùng ${[...uses].join(", ")}` : undefined;
}

function requestIdFor(ids: RequestIds, voucherId: string, draft: ReceiptDraft) {
  const signature = JSON.stringify(draft);
  const previous = ids.get(voucherId);
  if (previous?.signature === signature) return previous.id;
  const id = newRequestId();
  ids.set(voucherId, { signature, id });
  return id;
}

function undoAction(undo: () => void) {
  let clicked = false;
  return {
    label: "Hoàn tác",
    onClick: () => {
      if (clicked) return;
      clicked = true;
      undo();
    },
  };
}

function reportUndoError(cause: unknown) {
  toast.error(cause instanceof Error ? cause.message : "Chưa hoàn tác được.");
}

function restoreDecision(voucher: FlowVoucher) {
  const previous = voucher.review;
  if (previous?.state === "WAITING") {
    return { state: "WAITING" as const, expected_on: previous.expected_on ?? null, draft: previous.draft ?? null };
  }
  if (previous?.state === "SKIP") return { state: "SKIP" as const };
  return { state: null };
}

/** Nơi duy nhất gọi các mutation ghi của luồng nhập kho. */
export function useReceiptSave({ canDelete = false, refresh = true }: ReceiptSaveOptions = {}) {
  const receive = useReceiveVoucher({ refresh });
  const unreceive = useUnreceiveVoucher();
  const decideMutation = useDecideMaterialFlow();
  const requestIds = useRef<RequestIds>(new Map());

  const undo = (input: UndoInput) => {
    void unreceive.mutateAsync(input)
      .then(() => toast.success("Đã hoàn tác nhập kho."))
      .catch(reportUndoError);
  };

  const save = async (voucher: FlowVoucher, draft: ReceiptDraft, { notify = true }: { notify?: boolean } = {}) => {
    const result = await receive.mutateAsync(toReceiveInput({
      voucher,
      draft,
      requestId: requestIdFor(requestIds.current, voucher.id, draft),
      expectedPurchaseId: voucher.receipt?.purchase_id ?? null,
    }));
    if (!notify) return result;
    if (voucher.receipt) {
      toast.success("Đã lưu thay đổi phiếu nhập.");
      return result;
    }
    toast.success(`Đã nhập kho ${formatQuantity(result.line_count)} món từ phiếu ${voucher.code}`, {
      description: receiptDescription(voucher, draft),
      action: canDelete ? undoAction(() => undo({ voucherId: voucher.id, purchaseId: result.purchase_id })) : undefined,
    });
    return result;
  };

  const decide = async (voucher: FlowVoucher, state: "WAITING" | "SKIP", draft: ReceiptDraft | null, expectedOn: string | null) => {
    const waiting = state === "WAITING";
    const voucher_ids = [voucher.id];
    const restore = restoreDecision(voucher);
    await decideMutation.mutateAsync({
      voucher_ids,
      state,
      expected_on: waiting ? expectedOn : null,
      draft: waiting && draft ? draftToStore(draft) : null,
    });
    toast.success(waiting ? "Đã để phiếu chờ hàng về." : "Đã đánh dấu không phải vật tư.", {
      action: undoAction(() => {
        void decideMutation.mutateAsync({ voucher_ids, ...restore }).catch(reportUndoError);
      }),
    });
  };

  const remove = async (input: UndoInput) => {
    const result = await unreceive.mutateAsync(input);
    toast.success("Đã gỡ vật tư khỏi kho.");
    return result;
  };

  return {
    busy: receive.isPending || unreceive.isPending || decideMutation.isPending,
    save,
    decide,
    remove,
    undo,
  };
}
