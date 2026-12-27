// Chủ đổi hạn việc ngoài luật dời (đợt 2a, set_job_deadline_owner_v1): bắt ghi lý do, có lịch sử, không tính lần dời.
// Chỉ hiện khi công tắc flags.postpone bật và người xem là chủ công ty (máy chủ vẫn gác 42501).
import { useState } from "react";
import { Loader2 } from "lucide-react";
import { useJobFacts, useSetJobDeadlineOwner } from "@/hooks/staff-day/useJobRules";
import { serverRuleMessage } from "@/lib/jobRules";

const btn =
  "inline-flex min-h-11 items-center justify-center gap-1.5 rounded-[10px] px-3 text-sm font-semibold disabled:opacity-50";

function toLocalInput(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export default function OwnerDeadlineForm({
  jobId,
  deadline,
  onCancel,
  onSaved,
}: {
  jobId: string;
  deadline: string | null;
  onCancel: () => void;
  onSaved: () => void;
}) {
  const facts = useJobFacts(jobId, true);
  const save = useSetJobDeadlineOwner();
  const [value, setValue] = useState(() => toLocalInput(deadline));
  const [reason, setReason] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const ready = !!value && reason.trim().length > 0 && !!facts.data && !save.isPending;

  const submit = async () => {
    if (!ready || !facts.data) return;
    setMessage(null);
    try {
      await save.mutateAsync({
        jobId,
        deadline: new Date(value).toISOString(),
        reason,
        expectedUpdatedAt: facts.data.updated_at,
      });
      onSaved();
    } catch (error) {
      if (String((error as { code?: unknown } | null)?.code ?? "") === "PT409") void facts.refetch();
      setMessage(serverRuleMessage(error, "Chưa đổi được hạn việc."));
    }
  };

  return (
    <div className="mt-2 flex flex-col gap-2 rounded-xl border bg-slate-50 p-3">
      <label htmlFor={"han-moi-" + jobId} className="text-[13px] font-semibold">
        Hạn mới
      </label>
      <input
        id={"han-moi-" + jobId}
        type="datetime-local"
        className="min-h-11 w-full rounded-[10px] border bg-white px-3 text-sm"
        value={value}
        onChange={(e) => setValue(e.target.value)}
      />
      <label htmlFor={"ly-do-han-" + jobId} className="text-[13px] font-semibold">
        Lý do đổi hạn (bắt buộc)
      </label>
      <textarea
        id={"ly-do-han-" + jobId}
        className="min-h-[64px] w-full rounded-[10px] border bg-white px-3 py-2 text-sm"
        maxLength={1000}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
      />
      {message && (
        <p role="alert" className="rounded-[10px] border border-amber-300 bg-amber-50 p-2.5 text-sm text-amber-900">
          {message}
        </p>
      )}
      <div className="flex gap-2">
        <button type="button" className={btn + " flex-1 border bg-white"} disabled={save.isPending} onClick={onCancel}>
          Huỷ
        </button>
        <button
          type="button"
          className={btn + " flex-1 bg-emerald-700 text-white"}
          disabled={!ready}
          onClick={() => void submit()}
        >
          {save.isPending && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
          Lưu hạn mới
        </button>
      </div>
      <p className="text-xs text-slate-600">Chủ đổi hạn không tính vào số lần dời của nhân viên.</p>
    </div>
  );
}
