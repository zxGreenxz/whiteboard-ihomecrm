// Dời việc (đợt 2a, hình mẫu DoiViec + DoiViecBiChan). Chỉ mở khi công tắc flags.postpone bật.
// Chọn ngày trong hạn mức, chọn nhóm lý do hoặc tự ghi (bắt buộc) ⇒ postpone_job_v1. Đủ số lần dời thì thành «Gửi chủ xem»
// (máy chủ ghi yêu cầu chờ chủ, hạn giữ nguyên). Máy chủ từ chối ⇒ hiện đúng câu của máy chủ, không cho bấm tiếp.
import { useState } from "react";
import { AlertTriangle, CheckCircle2, Clock3, Loader2 } from "lucide-react";
import { QueryRegion } from "@/components/errors/QueryRegion";
import { BottomSheet } from "@/components/my-day/BottomSheet";
import { useJobFacts, usePostponeJob, useWorkSwitches } from "@/hooks/staff-day/useJobRules";
import { useAuth } from "@/hooks/useAuth";
import { jobRuleReason } from "@/lib/friendlyError";
import {
  POSTPONE_REASONS,
  postponeBlock,
  postponeDays,
  serverRuleMessage,
  type JobFacts,
  type PostponeResult,
} from "@/lib/jobRules";
import { dayTitle, vnDateOf } from "@/lib/staffDay";

// Máy chủ từ chối hẳn (bấm lại cũng vậy) ⇒ thành màn «không dời được».
const BLOCKING = new Set([
  "postpone_urgent",
  "postpone_inspection",
  "postpone_no_deadline",
  "postpone_pending",
  "postpone_off",
  "not_assignee",
]);

const btn =
  "inline-flex min-h-11 items-center justify-center gap-1.5 rounded-[10px] px-3 text-sm font-semibold disabled:opacity-50";

function Blocked({ title, text, onClose }: { title: string; text: string; onClose: () => void }) {
  return (
    <div className="flex flex-col gap-3 pb-2">
      <div role="alert" className="flex gap-2.5 rounded-xl border border-amber-300 bg-amber-50 p-3 text-amber-900">
        <AlertTriangle className="mt-0.5 size-5 shrink-0" aria-hidden="true" />
        <div className="min-w-0">
          <div className="font-semibold">{title}</div>
          <p className="text-sm">{text}</p>
        </div>
      </div>
      <button type="button" className={btn + " w-full border bg-white"} onClick={onClose}>
        Đóng
      </button>
    </div>
  );
}

function PostponeForm({
  facts,
  ask,
  max,
  windowDays,
  today,
  onDone,
  onBlocked,
  onStale,
}: {
  facts: JobFacts;
  /** Đã dời đủ lần ⇒ gửi chủ xem thay vì dời ngay. */
  ask: boolean;
  max: number;
  windowDays: number;
  today: string;
  onDone: (result: PostponeResult) => void;
  onBlocked: (text: string) => void;
  onStale: () => void;
}) {
  const postpone = usePostponeJob();
  const days = facts.deadline ? postponeDays(facts.deadline, today, windowDays) : [];
  const [day, setDay] = useState<string | null>(null);
  const [group, setGroup] = useState<string>("OTHER");
  const [reason, setReason] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const picked = days.find((d) => d.day === day);
  const ready = !!picked && reason.trim().length > 0 && !postpone.isPending;
  const count = facts.postpone_count ?? 0;

  const submit = async () => {
    if (!ready || !day) return;
    setMessage(null);
    try {
      const result = await postpone.mutateAsync({
        jobId: facts.id,
        to: day,
        reasonGroup: group,
        reason,
        expectedUpdatedAt: facts.updated_at,
      });
      onDone(result);
    } catch (error) {
      const rule = jobRuleReason(error);
      const text = serverRuleMessage(error, "Chưa dời được việc này.");
      if (rule && BLOCKING.has(rule)) return onBlocked(text);
      if (String((error as { code?: unknown } | null)?.code ?? "") === "PT409") onStale();
      setMessage(text);
    }
  };

  return (
    <form
      className="flex flex-col gap-3 pb-2"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <span className="inline-flex w-fit items-center gap-1 rounded-full bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-800">
        <Clock3 className="size-3.5" aria-hidden="true" />
        {ask ? `Xin chủ cho dời lần ${count + 1}` : `Lần dời ${count + 1}/${max} · mỗi lần tối đa ${windowDays} ngày`}
      </span>
      <fieldset className="min-w-0">
        <legend className="mb-1.5 text-[13px] font-semibold">Dời đến ngày</legend>
        <div role="radiogroup" aria-label="Dời đến ngày" className="grid grid-cols-5 gap-1.5">
          {days.map((d) => (
            <button
              key={d.day}
              type="button"
              role="radio"
              aria-checked={day === d.day}
              aria-label={d.rest ? d.label + " (ngày nghỉ)" : d.label}
              disabled={d.rest}
              onClick={() => setDay(d.day)}
              className={
                "flex min-h-16 min-w-0 flex-col items-center justify-center rounded-xl border text-center text-xs " +
                (d.rest
                  ? "border-dashed text-slate-400"
                  : day === d.day
                    ? "border-emerald-700 bg-emerald-700 font-semibold text-white"
                    : "bg-white text-slate-800")
              }
            >
              <span className="truncate">{d.short}</span>
              <span className="text-sm font-bold">{d.day.slice(8, 10) + "/" + d.day.slice(5, 7)}</span>
              {d.rest && <span className="text-[11px]">nghỉ</span>}
            </button>
          ))}
        </div>
      </fieldset>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="ly-do-doi" className="text-[13px] font-semibold">
          Lý do (bắt buộc)
        </label>
        <textarea
          id="ly-do-doi"
          className="min-h-[72px] w-full rounded-[10px] border px-3 py-2 text-sm"
          maxLength={1000}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
        <div className="flex flex-wrap gap-1.5">
          {POSTPONE_REASONS.map((r) => (
            <button
              key={r.group}
              type="button"
              aria-pressed={group === r.group}
              onClick={() => {
                setGroup(group === r.group ? "OTHER" : r.group);
                if (group !== r.group && (!reason.trim() || POSTPONE_REASONS.some((x) => x.label === reason.trim())))
                  setReason(r.label);
              }}
              className={
                "min-h-11 rounded-full border px-3 text-[13px] font-medium " +
                (group === r.group ? "border-emerald-700 bg-emerald-50 text-emerald-800" : "bg-white text-slate-700")
              }
            >
              {r.label}
            </button>
          ))}
        </div>
      </div>
      {message && (
        <p role="alert" className="rounded-[10px] border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          {message}
        </p>
      )}
      <button type="submit" disabled={!ready} className={btn + " min-h-12 w-full bg-emerald-700 text-white"}>
        {postpone.isPending && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
        {ask ? "Gửi chủ xem" : picked ? "Dời đến " + picked.label : "Dời việc"}
      </button>
      {!ready && !postpone.isPending && (
        <p className="text-center text-xs text-slate-600">Chọn ngày, ghi hoặc chọn lý do thì nút mới bấm được.</p>
      )}
    </form>
  );
}

export function PostponeSheet({
  jobId,
  title,
  open,
  onClose,
  onChanged,
}: {
  jobId: string;
  title: string;
  open: boolean;
  onClose: () => void;
  /** Đã dời hoặc đã gửi chủ: nơi gọi tải lại danh sách. */
  onChanged?: () => void;
}) {
  const { data: me } = useAuth();
  const switches = useWorkSwitches();
  const facts = useJobFacts(jobId, open);
  const today = vnDateOf();
  const [stage, setStage] = useState<"form" | "ask">("form");
  const [done, setDone] = useState<PostponeResult | null>(null);
  const [serverBlock, setServerBlock] = useState<string | null>(null);
  const close = () => {
    if (done) onChanged?.();
    setDone(null);
    setServerBlock(null);
    setStage("form");
    onClose();
  };

  let body = null;
  const data = facts.data;
  if (done) {
    body =
      done.status === "APPLIED" ? (
        <div className="flex flex-col gap-3 pb-2">
          <p role="status" className="flex items-center gap-2 rounded-xl bg-emerald-50 p-3 font-semibold text-emerald-800">
            <CheckCircle2 className="size-5 shrink-0" aria-hidden="true" />
            Đã dời đến {dayTitle(vnDateOf(done.deadline)).replace(",", "")}.
          </p>
          <button type="button" className={btn + " w-full border bg-white"} onClick={close}>
            Xong
          </button>
        </div>
      ) : (
        <div className="flex flex-col gap-3 pb-2">
          <div role="status" className="rounded-xl bg-sky-50 p-3 text-sky-900">
            <div className="font-semibold">Chờ chủ quyết</div>
            <p className="text-sm">Đã gửi chủ. Chủ chọn cho dời thêm hoặc không.</p>
          </div>
          <button type="button" className={btn + " w-full border bg-white"} onClick={close}>
            Đóng
          </button>
        </div>
      );
  } else if (serverBlock) {
    body = <Blocked title="Không dời được" text={serverBlock} onClose={close} />;
  } else if (data) {
    const block = postponeBlock(data, me?.id, today, switches.windowDays);
    const full = (data.postpone_count ?? 0) >= switches.postponeMax;
    if (block) body = <Blocked title={block.title} text={block.text} onClose={close} />;
    else if (full && stage === "form")
      body = (
        <div className="flex flex-col gap-3 pb-2">
          <p className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
            Việc này đã dời đủ {switches.postponeMax} lần. Muốn dời nữa phải chờ chủ quyết.
          </p>
          <div className="flex gap-2">
            <button type="button" className={btn + " flex-1 border bg-white"} onClick={close}>
              Làm hôm nay
            </button>
            <button type="button" className={btn + " flex-1 bg-emerald-700 text-white"} onClick={() => setStage("ask")}>
              Gửi chủ xem
            </button>
          </div>
        </div>
      );
    else
      body = (
        <PostponeForm
          facts={data}
          ask={full}
          max={switches.postponeMax}
          windowDays={switches.windowDays}
          today={today}
          onDone={setDone}
          onBlocked={setServerBlock}
          onStale={() => void facts.refetch()}
        />
      );
  }

  return (
    <BottomSheet open={open} onClose={close} title="Dời việc" sub={title}>
      <QueryRegion label="việc cần dời" queries={[facts]} skeleton="inline">
        {body}
      </QueryRegion>
    </BottomSheet>
  );
}
