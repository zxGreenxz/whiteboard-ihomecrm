// Phần giống nhau của mọi chỗ bấm trả lương (một người, hàng loạt; máy tính, điện thoại): tiền ra từ sổ nào, ngày nào, ảnh
// chứng từ nào. Ô nhập nằm ở SalaryPayFields; lệnh trả ở useSalaryPayment.
import { useState } from "react";
import { useDeferredPostingEvidence, type DeferredPostingEvidence } from "@/hooks/income-expenses/deferredPostingEvidence";
import type { SalaryPayPlace } from "@/hooks/useSalaryPayment";
import { todayISO } from "@/lib/collect";
import { FinancialWorkflowError } from "@/lib/financialWorkflow";

export interface SalaryAccount { id: string; name: string; }

export interface SalaryPayForm {
  /** Sổ quỹ người bấm đang giữ. */
  accounts: readonly SalaryAccount[];
  account: string;
  setAccount: (id: string) => void;
  date: string;
  setDate: (date: string) => void;
  note: string;
  setNote: (note: string) => void;
  evidence: DeferredPostingEvidence;
  /** Ô còn thiếu, tên ô như useSalaryFormFeedback cần. */
  invalid: { account?: string; date?: string; evidenceIds?: string };
  /** Chờ ảnh tải xong rồi gọi `pay`. Dừng thì ném lỗi có câu cho người dùng; ảnh còn nguyên để bấm lại. */
  send: <T>(pay: (place: SalaryPayPlace) => Promise<T>) => Promise<T>;
}

export function useSalaryPayForm({ accounts, period }: { accounts: readonly SalaryAccount[]; period: { label: string; year: number } }): SalaryPayForm {
  const evidence = useDeferredPostingEvidence(true);
  const [picked, setAccount] = useState("");
  const [date, setDate] = useState(todayISO());
  const [note, setNote] = useState(`Lương ${period.label}/${period.year}`);
  // Chỉ chọn sẵn khi người bấm giữ đúng một sổ; nhiều sổ thì phải tự chọn, không chi nhầm sổ.
  const account = accounts.some((a) => a.id === picked) ? picked : accounts.length === 1 ? accounts[0].id : "";
  return {
    accounts, account, setAccount, date, setDate, note, setNote, evidence,
    invalid: {
      account: account ? undefined : accounts.length ? "Chọn sổ quỹ chi lương." : "Bạn không giữ sổ quỹ nào nên chưa chi lương được.",
      date: !date ? "Chọn ngày chi lương." : date > todayISO() ? "Ngày chi không được sau hôm nay." : undefined,
      evidenceIds: evidence.readyCount + evidence.pendingUploads.length ? undefined : "Thêm ít nhất một ảnh chứng từ.",
    },
    send: async (pay) => {
      const problem = await evidence.ensureReady("Chi");
      if (problem !== null) throw new FinancialWorkflowError(problem || "Màn trả lương đã đóng, chưa chi đồng nào.", "failure", []);
      return evidence.sendUrls((attachmentUrls) => pay({ cashbookId: account, paidOn: date, note, attachmentUrls }));
    },
  };
}
