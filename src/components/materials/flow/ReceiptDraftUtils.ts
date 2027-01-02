import type { DraftProblem, FlowVoucher, MaterialAiReading, ReceiptDraft, ReceiptDraftLine } from "@/types/materialFlow";
import { buildReceiptDraft, draftBalance, draftFromReceipt, validateReceiptDraft } from "@/lib/materials/receiptDraft";
import { formatDate } from "@/lib/formatDate";

export const newRequestId = () =>
  globalThis.crypto?.randomUUID?.() ?? `receive-${Date.now()}-${Math.random().toString(36).slice(2)}`;

export function patchLine(
  draft: ReceiptDraft,
  key: string,
  update: (line: ReceiptDraftLine) => ReceiptDraftLine,
): ReceiptDraft {
  return { ...draft, lines: draft.lines.map((line) => (line.key === key ? update(line) : line)) };
}

const CHOSEN_BEFORE = "Việc đã chọn trước đó";

/** Việc chọn được ở «Dùng cho»: danh sách máy chủ gợi ý, cộng việc mà phiếu nhập hay bản nháp đang ghi cho. */
export function receiptJobsFor(voucher: FlowVoucher, draft: ReceiptDraft): Array<{ id: string; label: string }> {
  const labels = new Map(voucher.jobs.map((job) => [job.id, `Việc: ${job.title} (${job.room_name ?? voucher.building_code ?? ""})`]));
  const add = (id: string, label: string) => {
    if (!labels.has(id)) labels.set(id, label);
  };
  for (const line of voucher.receipt?.lines ?? []) {
    if (line.used_job_id) add(line.used_job_id, line.used_job_title ? `Việc: ${line.used_job_title}` : CHOSEN_BEFORE);
  }
  for (const line of [...(voucher.review?.draft?.lines ?? []), ...draft.lines]) {
    if (line.use?.target === "JOB") add(line.use.job_id, CHOSEN_BEFORE);
  }
  return [...labels].map(([id, label]) => ({ id, label }));
}

/** Bản nháp để lưu lên máy chủ: bỏ `use_wanted`, số chỉ để màn hình nhớ trong lúc gõ. */
export function draftToStore(draft: ReceiptDraft): ReceiptDraft {
  return { ...draft, lines: draft.lines.map(({ use_wanted: _wanted, ...line }) => line) };
}

export function setQuantity(draft: ReceiptDraft, key: string, quantity: number | null): ReceiptDraft {
  return patchLine(draft, key, (line) => {
    const next = { ...line, quantity, quantity_guessed: false };
    if (!line.use) return next;
    const kept = line.use_wanted ?? (line.use.quantity === line.quantity ? "all" : line.use.quantity);
    // «Dùng ngay» đang bỏ trống thì chưa có số nào để giữ.
    const wanted = kept === 0 ? "all" : kept;
    const bought = quantity ?? 0;
    const used = wanted === "all" ? bought : Math.min(wanted, bought);
    return { ...next, use_wanted: wanted, use: { ...line.use, quantity: used } };
  });
}

export function waitingDraft(
  voucher: FlowVoucher,
  data: Parameters<typeof buildReceiptDraft>[1],
  ai: Parameters<typeof buildReceiptDraft>[2],
): ReceiptDraft {
  const saved = voucher.review?.draft;
  if (saved && draftBalance(saved, voucher.total_amount) === 0) {
    return { ...saved, suggested: "receive", sure: false, reasons: [] };
  }
  return { ...buildReceiptDraft(voucher, data, ai), suggested: "receive", sure: false, reasons: [] };
}

export const receiptStatusText = (
  status: string, error: string | null | undefined, editedBeforeAi: boolean,
  reading: boolean, readingKind: string | null | undefined, hasReading: boolean,
): string => {
  if (status === "reading") return "Đang đọc ảnh…";
  if (status === "failed") return error ?? "AI chưa đọc được.";
  if (editedBeforeAi && reading) return "AI đọc xong";
  if (status === "done" || status === "cached") return readingKind === "shopee_order" ? "Đọc từ ảnh Shopee" : "Đọc từ hoá đơn";
  return hasReading ? "Đọc từ ảnh chứng từ" : "Đọc từ tên phiếu";
};

export const machineDraftFor = (
  voucher: FlowVoucher | null,
  data: Parameters<typeof buildReceiptDraft>[1] | undefined,
  reading: MaterialAiReading | null,
) => {
  if (!voucher || !data) return null;
  if (voucher.receipt) return draftFromReceipt(voucher, voucher.receipt);
  if (voucher.review?.state === "WAITING") return waitingDraft(voucher, data, reading);
  if (voucher.review?.draft && draftBalance(voucher.review.draft, voucher.total_amount) === 0) return voucher.review.draft;
  return buildReceiptDraft(voucher, data, reading);
};

export const errorForVoucher = (error: { voucherId: string; message: string } | null, voucher: FlowVoucher | null) => {
  if (!error || !voucher || error.voucherId !== voucher.id) return null;
  return error.message;
};

export const savedStatusFor = (voucher: FlowVoucher | null, statusText: string) => (
  voucher?.receipt ? `Đã nhập kho ${formatDate(voucher.receipt.purchase_date)}, mã ${voucher.receipt.code}` : statusText
);

export const aiEnabledFor = (open: boolean, voucher: FlowVoucher | null) => Boolean(open && voucher && !voucher.receipt);
export const draftFor = (edited: { voucherId: string; draft: ReceiptDraft } | null, voucher: FlowVoucher | null, machine: ReceiptDraft | null) => (
  edited && edited.voucherId === voucher?.id ? edited.draft : machine
);
export const problemsFor = (draft: ReceiptDraft | null, voucher: FlowVoucher | null): DraftProblem[] => (
  draft && voucher ? validateReceiptDraft(draft, voucher.total_amount) : []
);
export const setReceiptError = (
  setError: (value: { voucherId: string; message: string } | null) => void,
  voucher: FlowVoucher | null, message: string | null,
) => {
  if (!message || !voucher) {
    setError(null);
    return;
  }
  setError({ voucherId: voucher.id, message });
};
export const handleReceiptOpenChange = (next: boolean, busy: boolean, onOpenChange: (open: boolean) => void) => {
  if (next || !busy) onOpenChange(next);
};
