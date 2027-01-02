import { useMemo, useState } from "react";
import { useMaterialFlowAccess, useMaterialFlowVouchers, useMaterialMatchData } from "@/hooks/materials/useMaterialFlow";
import { useMaterialVoucherAi } from "@/hooks/materials/useMaterialVoucherAi";
import { buildReceiptDraft, draftBalance } from "@/lib/materials/receiptDraft";
import type { FlowVoucher, MaterialAiReading, MaterialMatchData, ReceiptDraft } from "@/types/materialFlow";
import {
  aiEnabledFor, draftFor, errorForVoucher, handleReceiptOpenChange, machineDraftFor, problemsFor,
  receiptStatusText, savedStatusFor, setReceiptError,
} from "./ReceiptDraftUtils";
import { useReceiptFlowActions } from "./receiptFlowActions";
import { useReceiptSave } from "./useReceiptSave";

export interface UseReceiptFlowArgs {
  voucherIds: string[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAnswered?: (voucherId: string) => void;
}

const uniqueIds = (values: readonly string[]) => [...new Set(values.filter(Boolean))];

const canWriteFor = (voucher: FlowVoucher | null, access: ReturnType<typeof useMaterialFlowAccess>) => {
  if (!voucher) return false;
  if (voucher.receipt) return access.canEdit;
  return access.canCreate;
};

interface EditedDraft {
  voucherId: string;
  draft: ReceiptDraft;
  beforeAi: boolean;
  /** Bản AI vừa lấy bằng «Dùng bản AI», người dùng chưa sửa gì thêm. */
  fromAi?: boolean;
}

/** Phiếu chờ hàng luôn mở bằng nháp đã lưu, nên muốn xem bản AI phải đặt nó làm bản đang sửa. */
const aiVersionFor = (
  voucher: FlowVoucher | null, matchData: MaterialMatchData | undefined, reading: MaterialAiReading | null,
): EditedDraft | null => {
  if (!voucher?.review?.draft || voucher.review.state !== "WAITING" || !matchData || !reading) return null;
  const draft: ReceiptDraft = { ...buildReceiptDraft(voucher, matchData, reading), suggested: "receive", sure: false, reasons: [] };
  return { voucherId: voucher.id, draft, beforeAi: false, fromAi: true };
};

export function useReceiptFlow({ voucherIds, open, onOpenChange, onAnswered }: UseReceiptFlowArgs) {
  const [ids] = useState(() => uniqueIds(voucherIds));
  const [selectedId, setSelectedId] = useState<string | null>(() => ids[0] ?? null);
  const [edited, setEdited] = useState<EditedDraft | null>(null);
  const [checkedId, setCheckedId] = useState<string | null>(null);
  const [pickerKey, setPickerKey] = useState<string | null>(null);
  const [error, setError] = useState<{ voucherId: string; message: string } | null>(null);
  const [lightbox, setLightbox] = useState<number | null>(null);
  const access = useMaterialFlowAccess();
  const vouchersQuery = useMaterialFlowVouchers(ids, { enabled: open && ids.length > 0 });
  const matchQuery = useMaterialMatchData({ enabled: open });
  const matchData = matchQuery.data;
  const ordered = useMemo(() => {
    const rows = new Map((vouchersQuery.data?.vouchers ?? []).map((item) => [item.id, item]));
    return ids.map((id) => rows.get(id)).filter((item): item is FlowVoucher => Boolean(item));
  }, [ids, vouchersQuery.data?.vouchers]);
  const voucher = ordered.find((item) => item.id === selectedId) ?? ordered[0] ?? null;
  const index = Math.max(0, ordered.findIndex((item) => item.id === voucher?.id));
  const canWrite = canWriteFor(voucher, access);
  const ai = useMaterialVoucherAi(voucher, matchData, { enabled: aiEnabledFor(open && canWrite, voucher) });
  const machine = useMemo(() => machineDraftFor(voucher, matchData, ai.reading), [ai.reading, matchData, voucher]);
  const draft = draftFor(edited, voucher, machine);
  const showProblems = checkedId === voucher?.id;
  const problems = useMemo(() => problemsFor(draft, voucher), [draft, voucher]);
  const save = useReceiptSave({ canDelete: access.canDelete });
  const busy = save.busy;
  const currentError = errorForVoucher(error, voucher);

  const setFlowError = (message: string | null) => setReceiptError(setError, voucher, message);
  const actions = useReceiptFlowActions({
    voucher,
    draft,
    busy,
    problems,
    ai,
    canWrite,
    save,
    ordered,
    index,
    onAnswered,
    onOpenChange,
    setSelectedId,
    setEdited,
    setCheckedId,
    setPickerKey,
    setFlowError,
  });
  const useAiVersion = () => setEdited(aiVersionFor(voucher, matchData, ai.reading));
  const statusText = receiptStatusText(
    ai.status, ai.error, Boolean(edited?.beforeAi), Boolean(ai.reading), ai.reading?.doc_kind, Boolean(ai.reading),
  );
  const isSaved = Boolean(voucher?.receipt);
  const suggested = draft?.suggested;
  const balance = draft && voucher ? draftBalance(draft, voucher.total_amount) : 0;
  const savedStatus = savedStatusFor(voucher, statusText);
  const handleOpenChange = (next: boolean) => handleReceiptOpenChange(next, busy, onOpenChange);
  return {
    access, balance, busy, canWrite, change: actions.change, draft, handleOpenChange,
    edited: edited !== null && edited.voucherId === voucher?.id && !edited.fromAi,
    index, isSaved, lightbox, matchData, matchError: matchQuery.error,
    matchLoading: matchQuery.isLoading, refetchMatchData: matchQuery.refetch,
    ordered, pickerKey, problems, removeLine: actions.removeLine, setLightbox, setPickerKey, savedStatus,
    showProblems, suggested, submit: actions.submit, answer: actions.answer, voucher, vouchersError: vouchersQuery.error,
    vouchersLoading: vouchersQuery.isLoading, refetchVouchers: vouchersQuery.refetch, ai, allocate: actions.allocate,
    moveShortfallOutside: actions.moveShortfallOutside,
    error: currentError, useAiVersion,
  };
}
