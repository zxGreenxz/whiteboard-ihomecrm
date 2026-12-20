import { useReportJobBlocked } from "@/hooks/staff-day/useJobRules";
import { toast } from "sonner";
import { useDayWork } from "@/hooks/staff-day/useDayWork";
import { postponedLabel, sourceLabel, serverRuleMessage } from "@/lib/jobRules";
import { addDays } from "@/lib/staffDay";
import { workRows } from "@/lib/dayWork";
import { BottomSheet } from "./BottomSheet";
import { PostponeSheet } from "./PostponeSheet";
import { useState, type ReactNode } from "react";
import {
  Building2,
  Check,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  ClipboardCheck,
  ClipboardList,
  Flag,
  History,
  Inbox,
  Users,
} from "lucide-react";
import {
  canFinish,
  clockText,
  isOverdue,
  labels,
  states,
  type Group,
  type WorkRow,
  type WorkDay,
} from "@/lib/dayWork";
import { shortDate, vnTime } from "@/lib/staffDay";
import type { fullAction } from "@/lib/v5Routing";

export type Visit = {
  id: string;
  kind?: "QUICK" | "FULL";
  title: string;
  detail: string;
  action: string;
  start?: () => void;
  done?: boolean;
  history?: ReactNode;
  full?: NonNullable<ReturnType<typeof fullAction>> & {
    last: string | null;
    name: string;
  };
  note?: string;
  report?: () => void;
};
const styles = {
  mine: [
    "text-emerald-800",
    "bg-emerald-100",
    "border-l-emerald-500/70",
    CheckSquare,
  ],
  received: ["text-blue-700", "bg-blue-100", "border-l-blue-500/70", Inbox],
  outside: ["text-amber-800", "bg-orange-100", "border-l-amber-500/70", Users],
  sent: [
    "text-emerald-800",
    "bg-emerald-100",
    "border-l-emerald-500/70",
    ClipboardCheck,
  ],
} as const;

const card =
  "flex items-center min-w-0 rounded-xl bg-white border border-l-[3px] shadow-sm text-[13px] leading-5 ";
const chip = "shrink-0 mr-2 rounded-lg px-2 py-1.5 text-[11px] font-semibold ";

function VisitLine({ v }: { v: Visit }) {
  const [expand, set] = useState(false);
  return (
    <div
      className={
        card +
        "flex-wrap " +
        (v.full?.required
          ? "border-l-red-500"
          : v.full
            ? "border-l-blue-500"
            : "border-l-emerald-500/70")
      }
    >
      <button
        className="flex min-w-0 flex-1 items-center py-1.5 text-left"
        aria-expanded={v.history ? expand : undefined}
        onClick={() => (v.history ? set(!expand) : v.start?.())}
      >
        <span className="mx-2 grid size-7 shrink-0 place-items-center rounded-lg bg-emerald-50 text-emerald-800">
          {v.done === false || v.start ? (
            <Building2 size={16} />
          ) : (
            <Check size={16} />
          )}
        </span>
        <span className="min-w-0">
          <b className="block break-words font-semibold">{v.title}</b>
          <span
            className={
              "flex items-center gap-1 text-[11px] " +
              (v.full?.required
                ? "font-semibold text-red-700"
                : v.full
                  ? "text-blue-700"
                  : "text-slate-500")
            }
          >
            {v.detail}
            {v.history && <ChevronDown size={12} />}
          </span>
        </span>
      </button>
      {v.done != null ? (
        <span
          className={
            chip + (v.done ? "text-emerald-700" : "bg-slate-50 text-slate-600")
          }
        >
          {v.action}
        </span>
      ) : (
        <button
          className={
            chip +
            (v.start
              ? "bg-emerald-50 text-emerald-800 hover:bg-emerald-100"
              : "text-emerald-700")
          }
          disabled={!v.start}
          onClick={v.start}
        >
          {v.action}
        </button>
      )}
      {expand && (
        <div className="w-full border-t px-3 pb-2 text-xs text-slate-500">
          {v.history}
          {v.full && (
            <p className="mt-1">
              Chỉ FULL đạt mới tính lại chu kỳ. Ghé tòa và kiểm nhanh vẫn giữ
              hạn FULL.
            </p>
          )}
          {v.note ? (
            <p className="mt-1 break-words text-amber-800">
              Đã báo chủ · {v.note}
            </p>
          ) : (
            v.report && (
              <button
                className="mt-1 min-h-10 rounded-lg bg-amber-50 px-3 font-semibold text-amber-900"
                onClick={v.report}
              >
                {v.full?.report}
              </button>
            )
          )}
        </div>
      )}
    </div>
  );
}

type Props = {
  me: string;
  rows: WorkRow[];
  today: string;
  minute: number;
  busy: boolean;
  inspect: (r: WorkRow, quick?: boolean) => void;
};
function TaskLine({
  row: r,
  paired,
  todayMode = false,
  me,
  today,
  minute,
  busy,
  inspect,
}: Omit<Props, "rows"> & { row: WorkRow; paired?: Visit; todayMode?: boolean }) {
  const quick = canFinish(r, me, today, todayMode) && r.ticket?.sys_type?.system_key !== "kiem_tra_nha";
  const late = isOverdue(r, today, minute);
  const state = r.item?.state;
  const who = r.group;
  const status = quick
    ? todayMode ? "Xong" : "Đã hoàn thành"
    : r.finished
      ? state === "cancelled"
        ? states.cancelled
        : "Đã xử lý"
      : who === "sent"
        ? "Đang làm"
        : r.ticket
          ? "Phiếu"
          : clockText(r.time);
  const detail = [
    todayMode ? labels[who] : "",
    r.detail,
    !r.ticket && r.day !== today ? shortDate(r.day) : "",
    !r.ticket && status !== clockText(r.time) ? clockText(r.time) : "",
    state === "blocked"
      ? "Đang vướng"
      : state === "redo"
        ? "Cần xử lý tiếp"
        : state === "open" && who === "outside"
          ? "Chờ kiểm"
          : r.rule?.freq === "once" && who === "mine"
            ? "Lịch hẹn"
            : "",
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <div
      className={
        card + (late ? "border-amber-300 border-l-amber-500" : styles[who][2])
      }
    >
      <button
        disabled={busy}
        className={
          "grid min-h-11 w-10 shrink-0 place-items-center " + styles[who][0]
        }
        aria-label={
          (quick ? (todayMode ? "Đánh dấu xong " : "Đã hoàn thành ") : r.finished ? "Xem kết quả " : "Xử lý ") +
          r.title
        }
        onClick={() => inspect(r, true)}
      >
        {r.finished ? (
          <Check size={17} />
        ) : r.ticket || who === "outside" || who === "sent" ? (
          <ClipboardList size={17} />
        ) : (
          <span className="size-[19px] rounded-md border border-slate-400" />
        )}
      </button>
      <button
        disabled={busy}
        className="flex min-w-0 flex-1 items-center justify-between gap-1 py-1.5 text-left"
        onClick={() => inspect(r)}
      >
        <span className="min-w-0">
          <span
            className={
              "block break-words font-semibold " +
              (r.finished ? "text-slate-500" : "")
            }
          >
            {r.urgent && (
              <Flag className="mr-1 inline text-amber-600" size={13} />
            )}
            {r.title}
          </span>
          <span className="block break-words text-[11px] leading-[18px] text-slate-500">
            {late && <b className="font-medium text-amber-700">Quá giờ · </b>}
            {detail || "Công việc"}
            {paired && (
              <span className="font-semibold text-blue-700">
                {" "}
                · {paired.full?.label}
              </span>
            )}
            {quick && (r.item || !r.ticket) && (
              <span className="text-blue-700"> · Ghi kết quả / ảnh</span>
            )}
          </span>
          {r.item?.note && (
            <span className="line-clamp-2 break-words text-xs text-slate-600">
              {r.item.note}
            </span>
          )}
        </span>
        {!quick && (
          <span
            className={
              chip +
              (late
                ? "bg-amber-50 text-amber-800"
                : who === "received"
                  ? "bg-blue-50 text-blue-700"
                  : who === "sent"
                    ? "bg-emerald-50 text-emerald-800"
                    : "bg-slate-100 text-slate-700")
            }
          >
            {status}
          </span>
        )}
      </button>
      {quick && (
        <button
          className={
            chip +
            "min-h-9 bg-blue-50 text-blue-800 hover:bg-blue-100 disabled:opacity-50"
          }
          disabled={busy}
          onClick={() => inspect(r, true)}
        >
          {status}
        </button>
      )}
    </div>
  );
}

function Yesterday({ me, today }: { me: string; today: string }) {
  const day = addDays(today, -1);
  const query = useDayWork(me, me, day, today, true);
  if (!query.view || !query.tickets.isSuccess) return null;
  const rows = workRows(undefined, query.tickets.data, me, day, today, false);
  return rows.length ? <p className="text-xs text-slate-600">Hôm qua xong {rows.filter((r) => r.finished).length}/{rows.length} phiếu</p> : null;
}

function BlockedReport({ jobId, version, close }: { jobId: string; version: string; close: () => void }) {
  const [note, writeNote] = useState("");
  const report = useReportJobBlocked();
  return (
    <BottomSheet open title="Báo vướng" onClose={close} busy={report.isPending}>
      <div className="space-y-3 p-4">
        <p className="text-sm text-slate-600">Người giao hoặc chủ sẽ nhận thông báo trong ứng dụng. Hạn việc vẫn giữ nguyên.</p>
        <label className="block text-sm font-semibold">Bạn đang vướng gì?
          <textarea className="mt-2 w-full rounded-xl border p-3 text-base font-normal" rows={4} maxLength={500}
            value={note} onChange={(e) => writeNote(e.target.value)} disabled={report.isPending} />
        </label>
        {report.isError && <p role="alert" className="text-sm text-red-700">{serverRuleMessage(report.error, "Chưa gửi được. Hãy kiểm tra lại.")}</p>}
        <button className="min-h-12 w-full rounded-xl bg-blue-700 font-semibold text-white disabled:opacity-50"
          disabled={!note.trim() || report.isPending} onClick={() => report.mutate(
            { jobId, note: note.trim(), expectedUpdatedAt: version },
            { onSuccess: () => { toast.success("Đã báo vướng. Hạn việc không đổi."); close(); } },
          )}>{report.isPending ? "Đang gửi…" : "Gửi báo vướng"}</button>
      </div>
    </BottomSheet>
  );
}

export function TodayList({ rows, visits, max, ...props }: Props & { visits: Visit[]; max: number }) {
  const [selectedKey, select] = useState<string>();
  const selected = rows.find((row) => row.key === selectedKey && !row.finished);
  const [postpone, setPostpone] = useState(false);
  const [report, setReport] = useState<string>();
  const [expanded, show] = useState(false);
  const close = () => { select(undefined); setPostpone(false); setReport(undefined); };
  const done = rows.filter((r) => r.finished);
  const open = rows.filter((r) => !r.finished);
  const completed = visits.filter((v) => v.done ?? !v.start);
  const active = visits.filter((v) => !(v.done ?? !v.start));
  const renew = (r: WorkRow) => r.ticket?.sys_type?.system_key === "hoi_gia_han";
  const last = open.filter(renew);
  const time = (r: WorkRow) => r.ticket?.deadline ? Date.parse(r.ticket.deadline) :
    Date.parse(r.day + "T00:00:00+07:00") + r.time * 60000;
  const other = open.filter((r) => !renew(r)).sort((a, b) => time(a) - time(b));
  const route = new Set(active.map((v) => v.id));
  const inspect = (r: WorkRow, quick?: boolean) => {
    if (r.ticket && !r.finished && !quick) select(r.key);
    else props.inspect(r, quick);
  };
  const line = (r: WorkRow) => {
    const label = [r.urgent && "Gấp", sourceLabel(r.ticket?.source_kind), postponedLabel(r.ticket?.postpone_count, max)]
      .filter(Boolean).join(" · ");
    return <div key={r.key}>
      {label && <p className={"mb-1 text-xs font-semibold " + (r.urgent ? "text-rose-700" : "text-slate-600")}>{label}</p>}
      <TaskLine row={r} todayMode {...props} inspect={inspect} />
    </div>;
  };
  const canAct = selected?.ticket && canFinish(selected, props.me, props.today, true);
  return <div className="space-y-3">
    <Yesterday me={props.me} today={props.today} />
    <h2 className="text-sm font-bold">Còn phải làm · {open.length + active.length}</h2>
    {other.filter((r) => r.urgent).map(line)}
    {active.map((v) => <div className="space-y-2" key={v.id}>
      <VisitLine v={v} />
      {other.filter((r) => !r.urgent && r.ticket?.building_id === v.id).map(line)}
    </div>)}
    {other.filter((r) => !r.urgent && !route.has(r.ticket?.building_id ?? "")).map(line)}
    {!!last.length && <section className="space-y-2"><h2 className="text-sm font-bold">Nhắn khách gia hạn · {last.length}</h2>{last.map(line)}</section>}
    {done.length + completed.length > 0 && <>
      <button className="min-h-11 text-sm font-semibold text-emerald-800" aria-expanded={expanded} onClick={() => show(!expanded)}>
        {expanded ? "Thu gọn" : "Đã xử lý"} · {done.length + completed.length}
      </button>
      {expanded && <>{done.map(line)}{completed.map((v) => <VisitLine key={v.id} v={v} />)}</>}
    </>}
    {selected?.ticket && (report && canAct ?
      <BlockedReport jobId={selected.ticket.id} version={report} close={close} /> : postpone ?
      <PostponeSheet jobId={selected.ticket.id} title={selected.title} open onClose={close} onChanged={close} /> :
      <BottomSheet open onClose={close} title={selected.title} sub={selected.detail}>
        <div className="space-y-3 p-4">
          {selected.ticket.description && <p className="whitespace-pre-wrap break-words text-sm">{selected.ticket.description}</p>}
          {canAct && <div className="flex gap-2">
            <button className="min-h-12 flex-1 rounded-xl bg-emerald-700 font-semibold text-white" onClick={() => { close(); props.inspect(selected, true); }}>Xong</button>
            <button className="min-h-12 flex-1 rounded-xl border font-semibold" onClick={() => setPostpone(true)}>Dời việc</button>
          </div>}
          {canAct && selected.ticket.updated_at && (
            <button className="min-h-11 w-full rounded-xl border border-amber-300 bg-amber-50 font-semibold text-amber-900"
              onClick={() => setReport(selected.ticket?.updated_at)}>Báo vướng</button>
          )}
          <button className="min-h-11 w-full text-sm font-semibold text-blue-700" onClick={() => { close(); props.inspect(selected); }}>Xem chi tiết</button>
        </div>
      </BottomSheet>)}
  </div>;
}

export function DayList({
  rows,
  groups,
  visits,
  ...props
}: Props & { groups: Group[]; visits: Visit[] }) {
  const [closed, toggle] = useState<Record<string, boolean>>({});
  return (
    <>
      {[...groups, "done" as const].map((g) => {
        const done = g === "done";
        const lines = rows.filter((r) =>
          done ? r.finished : !r.finished && r.group === g,
        );
        const buildings = visits.filter((v) => {
          const complete = v.done ?? !v.start;
          return done ? complete : g === "mine" && !complete;
        });
        const count = lines.length + buildings.length;
        if (!count && done) return null;
        const folded = closed[g] ?? done;
        const [color, tone, , Icon] = done
          ? (["text-slate-500", "bg-slate-200", "", Check] as const)
          : styles[g];
        const split = lines.findIndex(
          (r) => !isOverdue(r, props.today, props.minute) && !r.urgent,
        );
        const at = split < 0 ? lines.length : split;
        const row = (r: WorkRow) => {
          const paired =
            !done &&
            visits.find(
              (v) =>
                v.full &&
                (r.ticket
                  ? r.ticket.building_id === v.id
                  : (
                      " " +
                      r.title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ") +
                      " "
                    ).includes(
                      " " +
                        v.full.name
                          .trim()
                          .toLowerCase()
                          .replace(/[^\p{L}\p{N}]+/gu, " ") +
                        " ",
                    )),
            );
          return (
            <TaskLine
              key={r.key}
              row={r}
              paired={paired || undefined}
              {...props}
            />
          );
        };
        return (
          <section key={g} className="space-y-1">
            <button
              aria-expanded={!folded}
              onClick={() => toggle({ ...closed, [g]: !folded })}
              className={
                "flex min-h-7 w-full items-center gap-1.5 text-left text-xs font-bold " +
                color
              }
            >
              <Icon size={16} />
              {done ? "Đã xử lý" : labels[g]}
              <span
                className={"rounded-full px-1.5 py-0.5 text-[11px] " + tone}
              >
                {count}
              </span>
              {folded ? (
                <ChevronRight className="ml-auto text-slate-500" size={16} />
              ) : (
                <ChevronDown className="ml-auto text-slate-500" size={16} />
              )}
            </button>
            {!folded && (
              <>
                {lines.slice(0, at).map(row)}
                {buildings.map((v) => (
                  <VisitLine key={v.id} v={v} />
                ))}
                {lines.slice(at).map(row)}
              </>
            )}
          </section>
        );
      })}
    </>
  );
}

export function AssignmentList({
  rows,
  data,
  ...props
}: Props & { data: WorkDay }) {
  const [finished, showFinished] = useState(false);
  const [member, choose] = useState("");
  const [section, change] = useState<Group | "all">("sent");
  const id = (r: WorkRow) => r.rule?.assignee ?? r.ticket?.assignee_id ?? "";
  const person = (r: WorkRow) =>
    (r.group === "received" ? "Tôi" : undefined) ??
    data.members.find((m) => m.id === id(r))?.name ??
    r.ticket?.assignee_name ??
    "Giao ngoài";
  const scope = rows.filter(
    (r) =>
      (!member || id(r) === member) &&
      (section === "all" ||
        (section === "outside"
          ? r.group === "outside" || !!r.rule?.contact
          : r.group === section)),
  );
  const selected = scope.filter((r) => r.finished === finished);
  const actor = (r: WorkRow) =>
    r.item?.history?.[0]?.state === "review"
      ? "Tôi"
      : r.item?.state === "approved" || r.item?.state === "redo"
        ? "Chủ"
        : person(r);
  const stamp = (r: WorkRow) =>
    r.item?.history?.[0]?.happened ??
    r.item?.happened ??
    r.ticket?.completion_time;
  const activity = scope
    .filter((r) => stamp(r))
    .sort((a, b) => Date.parse(stamp(b)!) - Date.parse(stamp(a)!))
    .slice(0, 6);
  return (
    <>
      <div className="min-w-0 space-y-3 lg:col-start-1 lg:row-start-2">
        <div className="space-y-2 rounded-xl border bg-white p-3 shadow-sm">
          <div className="flex items-center justify-between gap-2">
            <select
              aria-label="Nhóm giao nhận"
              className="h-9 min-w-0 rounded-lg border bg-white px-2 text-xs font-semibold"
              value={section}
              onChange={(e) => change(e.target.value as Group | "all")}
            >
              <option value="sent">Tôi đã giao</option>
              <option value="received">Được giao</option>
              <option value="outside">Giao ngoài</option>
              <option value="all">Tất cả nhóm</option>
            </select>
            <select
              aria-label="Lọc người nhận"
              className="h-9 max-w-[52%] rounded-lg border bg-white px-2 text-xs"
              value={member}
              onChange={(e) => choose(e.target.value)}
            >
              <option value="">Mọi người</option>
              {data.members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </div>
          <div className="grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1">
            {[false, true].map((done) => (
              <button
                key={String(done)}
                aria-pressed={finished === done}
                onClick={() => showFinished(done)}
                className={
                  "flex min-h-9 items-center justify-center gap-2 rounded-lg text-[13px] font-semibold " +
                  (finished === done
                    ? "bg-emerald-700 text-white shadow-sm"
                    : "text-slate-600")
                }
              >
                {done ? "Đã xử lý" : "Đang làm"}{" "}
                <span className="rounded-full bg-white/20 px-1.5 text-xs">
                  {scope.filter((r) => r.finished === done).length}
                </span>
              </button>
            ))}
          </div>
        </div>
        {selected.length === 0 && (
          <p className="p-2 text-sm text-slate-500">
            {finished ? "Chưa có việc đã xử lý." : "Không còn việc đang làm."}
          </p>
        )}
        {[...new Set(selected.map(id))].map((key) => {
          const lines = selected.filter((r) => id(r) === key);
          return (
            <section key={key} className="space-y-2">
              <h3 className="flex items-center gap-2 py-1 text-sm font-semibold">
                <span className="grid size-7 place-items-center rounded-full bg-teal-900 text-xs text-white">
                  {person(lines[0]).slice(0, 1)}
                </span>
                {person(lines[0])}
                <span className="ml-auto text-xs font-normal text-slate-500">
                  {lines.length} việc
                </span>
              </h3>
              {lines.map((r) => (
                <TaskLine key={r.key} row={r} {...props} />
              ))}
            </section>
          );
        })}
      </div>
      <aside className="min-w-0 rounded-xl border bg-white px-4 py-3 shadow-sm lg:col-start-2 lg:row-start-1 lg:row-span-2">
        <h3 className="mb-2 flex items-center gap-2 py-1 font-semibold">
          <History size={17} className="text-sky-700" />
          Hoạt động giao việc
        </h3>
        {activity.length === 0 && (
          <p className="py-2 text-xs text-slate-500">
            Chưa có cập nhật trong ngày.
          </p>
        )}
        {activity.map((r) => (
          <button
            key={r.key}
            onClick={() => props.inspect(r)}
            className="block w-full break-words border-b py-2.5 text-left text-[13px] last:border-b-0"
          >
            <span className="block text-xs text-slate-500">
              {actor(r)} · {vnTime(stamp(r)!)}
            </span>
            <b>
              {r.item?.history?.[0]?.state === "review"
                ? "Đã nhận xét"
                : r.item
                  ? states[r.item.state]
                  : "Đã xử lý"}
            </b>{" "}
            · {r.title}
          </button>
        ))}
      </aside>
    </>
  );
}
