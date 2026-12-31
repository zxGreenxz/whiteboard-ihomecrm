import type { Dispatch, SetStateAction } from "react";
import { draftBalance, splitEstimate, validateReceiptDraft } from "@/lib/materials/receiptDraft";
import type { FlowVoucher, ReceiptDraft } from "@/types/materialFlow";
import type { useMaterialVoucherAi } from "@/hooks/materials/useMaterialVoucherAi";
import type { useReceiptSave } from "./useReceiptSave";

type Problem = ReturnType<typeof validateReceiptDraft>[number];
type SaveApi = ReturnType<typeof useReceiptSave>;
type Edited = { voucherId: string; draft: ReceiptDraft; beforeAi: boolean } | null;

interface ActionArgs {
  voucher: FlowVoucher | null;
  draft: ReceiptDraft | null;
  busy: boolean;
  canWrite: boolean;
  problems: Problem[];
  ai: ReturnType<typeof useMaterialVoucherAi>;
  save: SaveApi;
  ordered: FlowVoucher[];
  index: number;
  onAnswered?: (voucherId: string) => void;
  onOpenChange: (open: boolean) => void;
  setSelectedId: Dispatch<SetStateAction<string | null>>;
  setEdited: Dispatch<SetStateAction<Edited>>;
  setCheckedId: Dispatch<SetStateAction<string | null>>;
  setPickerKey: Dispatch<SetStateAction<string | null>>;
  setFlowError: (message: string | null) => void;
}

const nextVoucher = (args: ActionArgs) => {
  const next = args.ordered[args.index + 1];
  args.onAnswered?.(args.voucher?.id ?? "");
  if (!next) {
    args.onOpenChange(false);
    return;
  }
  args.setSelectedId(next.id);
  args.setEdited(null);
  args.setCheckedId(null);
  args.setPickerKey(null);
  args.setFlowError(null);
};

const focusProblem = (problem: Problem) => {
  let id: string | null = null;
  if (problem.field === "quantity" && problem.key) id = `qty-${problem.key}`;
  else if (problem.field === "material" && problem.key) id = `material-${problem.key}`;
  else if (problem.field === "amount" && problem.key) id = `amount-${problem.key}`;
  else if (problem.field === "use" && problem.key) id = `used-${problem.key}`;
  else if (problem.field === "amount") id = "outside-amount";
  else if (problem.field === "total") id = "allocate-amount";
  else if (problem.field === "lines") id = "add-line";
  if (!id) return;
  document.getElementById(id)?.focus();
};

const answerReceipt = async (args: ActionArgs, state: "WAITING" | "SKIP") => {
  if (!args.canWrite || !args.voucher || args.busy || !args.draft) return;
  try {
    const expectedOn = args.ai.reading?.expected_on ?? args.voucher.review?.expected_on ?? null;
    await args.save.decide(args.voucher, state, args.draft, expectedOn);
    nextVoucher(args);
  } catch (cause) {
    args.setFlowError(cause instanceof Error ? cause.message : "Chưa lưu được lựa chọn.");
  }
};

const submitReceipt = async (args: ActionArgs) => {
  if (!args.canWrite || !args.voucher || !args.draft || args.busy) return;
  args.setCheckedId(args.voucher.id);
  const first = args.problems[0];
  if (first) {
    args.setFlowError(null);
    focusProblem(first);
    return;
  }
  args.setFlowError(null);
  try {
    await args.save.save(args.voucher, args.draft);
    nextVoucher(args);
  } catch (cause) {
    args.setFlowError(cause instanceof Error ? cause.message : "Chưa rõ đã lưu chưa. Nội dung vẫn được giữ nguyên.");
  }
};

const removeLine = (args: ActionArgs, key: string) => {
  if (!args.canWrite || !args.draft || args.draft.lines.length < 2 || args.busy) return;
  const lines = args.draft.lines.filter((line) => line.key !== key);
  if (lines.length === 1 || lines.every((line) => line.amount_estimated)) {
    const total = args.voucher ? args.voucher.total_amount - args.draft.outside_amount : 0;
    const amounts = splitEstimate(total, lines.map((line) => line.line_total));
    amounts.forEach((amount, lineIndex) => {
      const line = lines[lineIndex];
      if (line) lines[lineIndex] = { ...line, line_total: amount ?? 0, amount_estimated: true };
    });
  }
  args.setEdited({ voucherId: args.voucher!.id, draft: { ...args.draft, lines }, beforeAi: args.ai.status === "reading" });
  args.setFlowError(null);
  args.setPickerKey((current) => (current === key ? null : current));
};

export function useReceiptFlowActions(args: ActionArgs) {
  const change = (next: ReceiptDraft) => {
    if (!args.canWrite || !args.voucher) return;
    args.setEdited({ voucherId: args.voucher.id, draft: next, beforeAi: args.ai.status === "reading" });
    args.setFlowError(null);
  };
  const allocate = () => {
    if (!args.canWrite || !args.draft || !args.voucher) return;
    const amounts = splitEstimate(args.voucher.total_amount - args.draft.outside_amount, args.draft.lines.map((line) => line.line_total));
    const lines = args.draft.lines.map((line, lineIndex) => ({
      ...line,
      line_total: amounts[lineIndex] ?? 0,
      amount_estimated: true,
    }));
    change({ ...args.draft, lines });
  };
  const moveShortfallOutside = () => {
    if (!args.canWrite || !args.draft || !args.voucher) return;
    const missing = draftBalance(args.draft, args.voucher.total_amount);
    if (missing > 0) change({ ...args.draft, outside_amount: args.draft.outside_amount + missing });
  };
  return {
    change,
    nextVoucher: () => nextVoucher(args),
    answer: (state: "WAITING" | "SKIP") => answerReceipt(args, state),
    submit: () => submitReceipt(args),
    removeLine: (key: string) => removeLine(args, key),
    allocate,
    moveShortfallOutside,
  };
}
