// Màn «Việc của người nghỉ phép» (/my-day/nghi-phep, hình mẫu NghiPhep): việc máy đang giữ, nhóm theo người nghỉ;
// nhóm «chưa có người nhận» (toà chưa có người phụ trách) ở cuối. `?nguoi=<id>` chỉ xem một nhóm.
// Mỗi việc ba nút: Tôi xử lý · Hoãn lại cho người nghỉ (chỉ việc giữ vì nghỉ phép) · Đóng (bắt ghi lý do).
// Bấm xong việc rời hộp (máy chủ là nguồn đúng); màn giữ một dòng kết quả tại chỗ cho tới khi rời màn. Máy chủ chưa có
// thao tác «đổi lại», nên màn không vẽ nút đó (khác hình mẫu).
import { useDeferredSend } from "@/hooks/useDeferredSend";
import { useWorkSwitches } from "@/hooks/staff-day/useJobRules";
import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { CheckCircle2, ClipboardList, Home, Info } from "lucide-react";
import { QueryRegion } from "@/components/errors/QueryRegion";
import { StaffHeader, StatusPill } from "@/components/staff-day/StaffShell";
import { useStaffViewer } from "@/hooks/staff-day/useStaffViewer";
import { useHandleHeldJob, useOwnerReviewQueue } from "@/hooks/staff-day/useOwnerReviewQueue";
import {
  groupHeldJobs,
  heldJobSub,
  isAutoInspection,
  isUrgent,
  weekdayDate,
  type HeldGroup,
  type HeldJob,
  type HeldJobAction,
} from "@/lib/heldJobs";
import { dayTitle, shortDate, vnDateOf } from "@/lib/staffDay";

type Done = { action: HeldJobAction; returnDay: string | null };

const button =
  "inline-flex min-h-11 flex-1 items-center justify-center rounded-[10px] px-3 text-sm font-semibold disabled:opacity-60";

function HeldRow({
  job,
  group,
  today,
  done,
  busy,
  working,
  first,
  onAction,
}: {
  job: HeldJob;
  group: HeldGroup;
  today: string;
  done: Done | undefined;
  busy: boolean;
  working: HeldJobAction | null;
  first: boolean;
  onAction: (job: HeldJob, action: HeldJobAction, note?: string) => void;
}) {
  const [closing, setClosing] = useState(false);
  const [note, setNote] = useState("");
  const urgent = isUrgent(job);
  const Icon = isAutoInspection(job) ? Home : ClipboardList;
  const title = job.title?.trim() || job.job_type_name || job.code;
  return (
    <div className={"flex flex-col gap-2.5 p-3" + (first ? "" : " border-t border-slate-100")}>
      <div className="flex min-h-11 items-center gap-3">
        <span
          className={
            "flex h-10 w-10 shrink-0 items-center justify-center rounded-full " +
            (urgent ? "bg-orange-100 text-orange-700" : "bg-emerald-50 text-emerald-700")
          }
        >
          <Icon className="h-[18px] w-[18px]" aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="break-words text-sm font-semibold">{title}</div>
          <div className="text-xs text-muted-foreground">{heldJobSub(job, today)}</div>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1">
          {job.source_kind === "SYSTEM" ? <StatusPill tone="neutral">Máy giao</StatusPill> : null}
          {urgent ? <StatusPill tone="danger">Gấp</StatusPill> : null}
        </div>
      </div>

      {done ? (
        <div
          role="status"
          className={
            "flex min-h-11 items-center gap-2 rounded-[10px] px-3 text-[13px] font-semibold " +
            (done.action === "TAKE"
              ? "bg-emerald-50 text-emerald-800"
              : done.action === "DEFER_TO_STAFF"
                ? "bg-sky-50 text-sky-800"
                : "bg-slate-100 text-slate-700")
          }
        >
          <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
          {done.action === "TAKE"
            ? "Bạn nhận xử lý việc này. Việc đã vào Hôm nay của bạn."
            : done.action === "DEFER_TO_STAFF"
              ? `Vào Hôm nay của ${group.name} ngày ${done.returnDay ? shortDate(done.returnDay) : "đi làm lại"}.`
              : "Đã đóng việc."}
        </div>
      ) : closing ? (
        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (note.trim()) onAction(job, "CLOSE", note);
          }}
        >
          <label className="text-[13px] font-medium" htmlFor={"ly-do-" + job.job_id}>
            Lý do đóng việc (bắt buộc)
          </label>
          <textarea
            id={"ly-do-" + job.job_id}
            className="min-h-[72px] rounded-[10px] border px-3 py-2 text-sm"
            maxLength={500}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            autoFocus
          />
          <div className="flex gap-2">
            <button type="button" className={button + " border bg-white"} disabled={busy} onClick={() => setClosing(false)}>
              Huỷ
            </button>
            <button
              type="submit"
              className={button + " bg-red-600 text-white"}
              disabled={busy || !note.trim()}
            >
              {working === "CLOSE" ? "Đang đóng…" : "Đóng việc"}
            </button>
          </div>
        </form>
      ) : (
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className={button + " border bg-white"}
            disabled={busy}
            aria-label={"Tôi xử lý: " + title}
            onClick={() => onAction(job, "TAKE")}
          >
            {working === "TAKE" ? "Đang nhận…" : "Tôi xử lý"}
          </button>
          {group.kind === "LEAVE" ? (
            <button
              type="button"
              className={button + " flex-[1.5] bg-primary text-primary-foreground"}
              disabled={busy}
              aria-label={`Hoãn lại cho ${group.name}: ${title}`}
              onClick={() => onAction(job, "DEFER_TO_STAFF")}
            >
              {working === "DEFER_TO_STAFF" ? "Đang hoãn…" : "Hoãn lại cho " + group.name}
            </button>
          ) : null}
          <button
            type="button"
            className={button + " flex-none border border-transparent bg-transparent px-3 text-slate-700 underline"}
            disabled={busy}
            aria-label={"Đóng việc: " + title}
            onClick={() => setClosing(true)}
          >
            Đóng
          </button>
        </div>
      )}
    </div>
  );
}

function GroupSection({
  group,
  focused,
  today,
  done,
  busy,
  working,
  onAction,
}: {
  group: HeldGroup;
  /** Màn đang chỉ xem nhóm này (tên người đã ở tiêu đề màn). */
  focused: boolean;
  today: string;
  done: Record<string, Done>;
  busy: boolean;
  working: { jobId: string; action: HeldJobAction } | null;
  onAction: (job: HeldJob, action: HeldJobAction, note?: string) => void;
}) {
  const left = group.jobs.filter((j) => !done[j.job_id]).length;
  const leave = group.kind === "LEAVE";
  return (
    <div className="flex flex-col gap-3">
      <div className="flex gap-2.5 rounded-xl bg-sky-50 p-3 text-[13px] text-sky-800">
        <Info className="mt-0.5 h-[18px] w-[18px] shrink-0" aria-hidden="true" />
        <span>
          {leave
            ? `${group.name} nghỉ ${group.leaveDays.map(shortDate).join(", ")}. Không có người thay: việc có hạn trong ngày nghỉ tạm hoãn và nằm ở đây.`
            : "Toà chưa có người phụ trách nên máy chưa giao. Chọn người phụ trách ở Cả đội → Người phụ trách theo toà, lượt sau máy tự giao."}
        </span>
      </div>
      <div className="flex items-baseline gap-2">
        <h2 className="min-w-0 text-[15px] font-bold">
          {leave ? (focused ? "Việc phát sinh khi nghỉ" : group.name + " nghỉ phép") : "Việc chưa có người nhận"} ·{" "}
          {group.jobs.length}
        </h2>
        <span className="ml-auto shrink-0 whitespace-nowrap text-xs text-muted-foreground">còn {left} việc chờ bạn</span>
      </div>
      <section
        aria-label={leave ? "Việc phát sinh trong ngày nghỉ của " + group.name : "Việc chưa có người nhận"}
        className="overflow-hidden rounded-2xl border bg-white shadow-sm"
      >
        {group.jobs.map((job, i) => (
          <HeldRow
            key={job.job_id}
            job={job}
            group={group}
            today={today}
            done={done[job.job_id]}
            busy={busy}
            working={working?.jobId === job.job_id ? working.action : null}
            first={i === 0}
            onAction={onAction}
          />
        ))}
      </section>
      {leave && group.returnDay ? (
        <p className="text-xs text-muted-foreground">
          {group.name} đi làm lại {weekdayDate(group.returnDay)}. Việc bạn bấm hoãn lại sẽ nằm trong Hôm nay của{" "}
          {group.name} ngày đó.
        </p>
      ) : null}
    </div>
  );
}

export default function HeldJobsPage() {
  const viewer = useStaffViewer();
  const [params] = useSearchParams();
  const only = params.get("nguoi");
  const query = useOwnerReviewQueue(viewer.isOwner);
  const handle = useHandleHeldJob();
  // Việc đã bấm trong lượt xem này: giữ bản chụp để vẽ dòng kết quả sau khi việc rời hộp.
  const [handled, setHandled] = useState<Record<string, { job: HeldJob; done: Done }>>({});
  const today = query.data?.today ?? vnDateOf();

  const live = query.data?.held_jobs ?? [];
  const kept = Object.values(handled)
    .map((h) => h.job)
    .filter((job) => !live.some((j) => j.job_id === job.job_id));
  const groups = groupHeldJobs([...live, ...kept]).filter((g) => !only || g.key === only);
  const done = Object.fromEntries(Object.entries(handled).map(([id, h]) => [id, h.done]));
  const focus = only ? groups[0] : undefined;
  const title = focus
    ? focus.kind === "LEAVE"
      ? focus.name + " nghỉ phép"
      : "Việc chưa có người nhận"
    : "Việc chờ bạn quyết";
  const denied = (query.error as { code?: string } | null)?.code === "42501";

  const send = (job: HeldJob, action: HeldJobAction, note?: string) => {
    handle.mutate(
      { jobId: job.job_id, action, note, expectedUpdatedAt: job.updated_at },
      {
        onSuccess: (result) =>
          setHandled((prev) => ({ ...prev, [job.job_id]: { job, done: { action, returnDay: result.return_day } } })),
      },
    );
  };

  const switches = useWorkSwitches();
  const deferred = useDeferredSend(({ job, action, note }: { job: HeldJob; action: HeldJobAction; note?: string }) =>
    send(job, action, note),
  );
  const onAction = (job: HeldJob, action: HeldJobAction, note?: string) => {
    if (switches.postpone) deferred.schedule(job.job_id, { job, action, note });
    else send(job, action, note);
  };

  return (
    <div className="min-h-dvh bg-slate-50">
      <div className="mx-auto flex max-w-[720px] flex-col gap-3 px-3 pb-20 pt-3 sm:px-4 sm:pt-5">
        <StaffHeader
          backTo="/my-day/team"
          backLabel="Quay lại Cả đội"
          title={title}
          sub={dayTitle(today) + " · xem với quyền Chủ công ty"}
        />
        {!viewer.isOwner || denied ? (
          <p className="rounded-xl border bg-white p-4 text-sm">Chỉ chủ công ty xem được việc đang giữ.</p>
        ) : (
          <QueryRegion label="việc đang giữ" queries={[query]} skeleton="list" rows={3}>
            {groups.length === 0 ? (
              <div className="flex items-center gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-[13px] font-semibold text-emerald-800">
                <CheckCircle2 className="h-[18px] w-[18px] shrink-0" aria-hidden="true" />
                Không còn việc nào chờ bạn quyết.
                <Link to="/my-day/team" className="ml-auto underline">
                  Về Cả đội
                </Link>
              </div>
            ) : (
              groups.map((group) => (
                <GroupSection
                  key={group.key}
                  group={group}
                  focused={!!focus}
                  today={today}
                  done={done}
                  busy={handle.isPending || deferred.waiting.length > 0}
                  working={handle.isPending && handle.variables ? { jobId: handle.variables.jobId, action: handle.variables.action } : null}
                  onAction={onAction}
                />
              ))
            )}
            {deferred.waiting.map((id) => (
              <div key={id} role="status" className="sticky bottom-3 z-10 flex items-center justify-between rounded-xl bg-slate-900 px-4 text-sm text-white">
                Sẽ gửi quyết định sau 5 giây
                <button className="min-h-12 font-semibold underline" onClick={() => deferred.undo(id)}>Đổi lại</button>
              </div>
            ))}
          </QueryRegion>
        )}
      </div>
    </div>
  );
}
