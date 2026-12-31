import DayResult, { DayHistory } from "./DayResult";
import { DaySettingsMenu } from "./DaySettingsMenu";
import { useWorkSwitches } from "@/hooks/staff-day/useJobRules";
import { DayList, AssignmentList, TodayList, type Visit } from "./DayList";
import {
  type ReactNode,
  lazy,
  Suspense,
  useEffect,
  useRef,
  useState,
} from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import {
  CalendarDays,
  Check,
  ChevronDown,
  CheckSquare,
  ArrowLeftRight,
  Clock3,
  LockKeyhole,
  Phone,
  Plus,
  Repeat2,
  Wrench,
} from "lucide-react";
import { toast } from "sonner";
import { useDayWork } from "@/hooks/staff-day/useDayWork";
import { useIsCompanyOwner } from "@/hooks/useIsCompanyOwner";
import {
  canFinish,
  canReopen,
  clockText,
  vnMinuteAt,
  reminderAt,
  splitDayResults,
  pattern,
  reminders,
  states,
  workRows,
  type Change,
  type Rule,
  type WorkRow,
  type Ticket,
} from "@/lib/dayWork";
import { journeyLink, selectedWorkDate, workProgress } from "@/lib/teamWork";
import { Route } from "lucide-react";
import { ReconcileBoundary } from "@/components/bank-reconcile/ReconcileBoundary";
import { importInBackground } from "@/lib/chunkReload";
import { dayTitle, shortDate, vnDateOf, vnTime } from "@/lib/staffDay";
import {
  WorkModal,
  WorkForm,
  Directory,
  primary,
  outline,
  input,
} from "./WorkForm";

const MonthJobs = lazy(() => import("./MonthJobs"));
const DayJob = lazy(() => import("./DayJob"));
const DayQuickEntry = lazy(() => import("./DayQuickEntry"));
const MaterialFlowChip = lazy(() =>
  importInBackground(() => import("@/components/materials/flow/MaterialFlowChip")),
);
type Panel =
  | "period"
  | "repeat"
  | "add"
  | "book"
  | "action"
  | "confirm"
  | "full"
  | null;
type Next = "blocked" | "done" | "cancelled";
const prompts: Record<Next, string> = {
  blocked: "Ghi lý do vướng và hẹn xử lý",
  done: "Xác nhận đã kiểm tra kết quả",
  cancelled: "Lý do hủy lần này",
};
const spin = "rounded-xl bg-slate-50 p-3 text-sm text-slate-500";

export default function DayBoard({
  me,
  myName,
  onJobChange,
  visits,
  header,
  account,
  route,
  attendance,
  notice,
  supervisor,
  restDay = false,
}: {
  restDay?: boolean;
  supervisor?: {
    owner: boolean;
    person?: { id: string; name: string };
    loadingVisits: boolean;
  };
  myName?: string;
  visits: Visit[];
  header: ReactNode;
  account: ReactNode;
  route: ReactNode;
  attendance: ReactNode;
  notice: ReactNode;
  me: string;
  onJobChange: () => void;
}) {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const interval = setInterval(() => setNow(new Date()), 30000);
    return () => clearInterval(interval);
  }, []);
  const today = vnDateOf(now);
  const date = selectedWorkDate(params.get("ngay"), today);
  const who = supervisor?.person?.id ?? me;
  const ticketsOnly = !!supervisor && !supervisor.owner;
  const exchange = params.get("giao") === "1";
  const choose = (day: string, tab = exchange) => {
    const next = new URLSearchParams(params);
    if (day && day !== today) next.set("ngay", day);
    else next.delete("ngay");
    if (tab) next.set("giao", "1");
    else next.delete("giao");
    setParams(next, { replace: true });
  };
  // Việc «kiểm tra nhà» máy sinh chỉ hiện thành thẻ khi chủ xem Hôm nay của chính mình (xem hiddenFromDay).
  const companyOwner = useIsCompanyOwner();
  const switches = useWorkSwitches();
  const todayList = switches.postpone && who === me && !exchange && !supervisor && !ticketsOnly && date === today;
  const { org, planner, tickets, save, view, create, permissions } = useDayWork(
    me,
    who,
    date,
    today,
    ticketsOnly,
    todayList || (who === me && companyOwner.data === true),
  );
  const data = ticketsOnly ? undefined : planner.data;
  const [panel, open] = useState<Panel>(null);
  const [reportId, setReportId] = useState("");
  const [completeJob, setCompleteJob] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [job, setJob] = useState<Ticket | null>(null);
  const [rule, edit] = useState<Rule>();
  const [contact, pick] = useState<string>();
  const [repeat, setRepeat] = useState(false);
  const [active, select] = useState<WorkRow>();
  const [action, act] = useState<Next>();
  const [note, write] = useState("");
  const [stopping, stop] = useState("");
  const notified = useRef(new Set<string>());
  const busy = save.isPending || uploading;
  const context = [org, me, who].join("/");
  useEffect(() => {
    open(null);
    setJob(null);
    setUploading(false);
    select(undefined);
    edit(undefined);
    pick(undefined);
    stop("");
    notified.current.clear();
  }, [context]);
  const self = who === me;
  const { current: work, references } = splitDayResults(workRows(
    data,
    view ? (tickets.data ?? []) : [],
    who,
    date,
    today,
    exchange,
  ), date);
  const currentVisits: Visit[] =
    !self && !exchange && date === today
      ? visits
      : self && !exchange && date === today
        ? visits.map((v) =>
            !v.full
              ? v
              : {
                  ...v,
                  note: data?.full_notes?.find((n) => n.building === v.id)
                    ?.note,
                  report:
                    data
                      ? () => {
                          setReportId(v.id);
                          write("");
                          open("full");
                        }
                      : undefined,
                },
          )
        : [];
  // Chỉ gộp khi có thẻ tuyến cùng toà, để không mất việc nếu tuyến chưa tải hoặc chủ nhận thay.
  const rows = todayList ? work.filter(({ ticket }) => !(ticket?.source_kind === "SYSTEM" &&
    ticket.sys_type?.system_key === "kiem_tra_nha" && currentVisits.some((v) => v.id === ticket.building_id))) : work;
  const reportVisit = currentVisits.find((v) => v.id === reportId);
  const requiredCount = currentVisits.filter((v) => v.full).length;
  const team = !!data?.owner && self && exchange;

  const mine =
    data?.rules.filter((r) => r.freq !== "once" && !r.stopped_from) ?? [];
  const viewerName = self
    ? myName || (data?.owner ? "Chủ" : "Tôi")
    : supervisor?.person?.name;
  const currentMinute = vnMinuteAt(now);
  const { total, finished, cancelled, due } = workProgress(
    rows,
    currentVisits,
    today,
    currentMinute,
  );
  const countsReady =
    !supervisor ||
    (org &&
      !supervisor.loadingVisits &&
      (data || ticketsOnly) &&
      permissions.isSuccess &&
      (!view || tickets.isSuccess));
  const close = () => {
    if (!busy) {
      open(null);
      stop("");
    }
  };
  const add = (repeated = false, initial?: Rule, person?: string) => {
    edit(initial);
    pick(person);
    setRepeat(repeated);
    open("add");
  };
  // Lối tắt Giao việc từ Cả đội, chỉ mở khi máy chủ đã xác nhận đúng người nhận.
  const startAssignment =
    params.get("them") === "1" &&
    !self &&
    data?.owner &&
    data.members.some((m) => m.id === who);
  useEffect(() => {
    if (!startAssignment) return;
    open("add");
    const next = new URLSearchParams(params);
    next.delete("them");
    setParams(next, { replace: true });
  }, [startAssignment, params, setParams]);
  const submit = async (c: Change) => {
    if (busy) return;
    try {
      return await save.mutateAsync(c);
    } catch (e) {
      const code = (e as { code?: string }).code;
      if ((e as { message?: string }).message === "day_confirm_first") {
        void planner.refetch();
        toast.info("Hãy xác nhận kế hoạch hôm nay trước khi hoàn thành việc.");
        return;
      }
      toast.error(
        code === "PT409"
          ? "Việc đã thay đổi. Mở lại để xem bản mới."
          : code === "42501"
            ? "Bạn không có quyền thực hiện thao tác này."
            : code === "23505"
              ? "Mục này đã được lưu."
              : code === "23514"
                ? "Kiểm tra lại nội dung và số điện thoại."
                : "Chưa xác nhận được kết quả lưu. Kiểm tra và thử lại.",
      );
    }
  };
  const doAction = async (
    row: WorkRow,
    op: Next | "reported" | "redo" | "review",
    text = "",
    files?: string[],
  ) => {
    if (
      row.item &&
      (await submit({
        op,
        id: row.item.id,
        seq: row.item.seq,
        date: row.item.day,
        files,
        ...(row.ticket
          ? {
              job_id: row.ticket.id,
              completed: row.ticket.completion_time ?? undefined,
              assignee: row.ticket.assignee_id ?? undefined,
              author: row.ticket.user_id,
            }
          : {}),
        note: text,
      }))
    ) {
      open(null);
      if (op === "reported") toast.success("Đã hoàn thành");
      if (op === "review") toast.success("Đã lưu nhận xét");
      if (op === "redo") toast.success("Đã chuyển về Đang làm");
    }
  };
  const inspect = (row: WorkRow, quick = false) => {
    if (!supervisor && self && !ticketsOnly && !data && !row.finished) {
      toast.info("Chờ tải kế hoạch trước khi xử lý việc.");
      return;
    }
    if (waitingForPlan && !row.finished && (quick || (row.ticket && !row.item))) {
      confirmDay();
      return;
    }
    if (row.ticket && !row.finished && who === me && ["hoi_gia_han","chot_hd_qua_han","hoi_can_don"].includes(row.ticket.sys_type?.system_key ?? "")) {
      navigate("/my-day/so-ngay?job=" + encodeURIComponent(row.ticket.id));
      return;
    }
    const finish = quick && canFinish(row, me, today, todayList);
    if (row.ticket && !row.item) {
      setCompleteJob(finish);
      setJob(row.ticket);
      return;
    }
    if (finish) {
      void doAction(row, "reported");
      return;
    }
    const simple =
      quick &&
      self &&
      row.day <= today &&
      row.group === "mine" &&
      row.item?.state === "open" &&
      !waitingForPlan;
    if (simple) {
      void doAction(row, "done");
      return;
    }
    select(row);
    act(undefined);
    write("");
    open("action");
  };
  useEffect(() => {
    if (!data || !self || date !== today || data.today !== today) return;
    const schedules = new Map(data.rules.map((r) => [r.id, r]));
    for (const i of data.items) {
      const r = schedules.get(i.id);
      if (
        !r ||
        r.assignee !== me ||
        i.day !== today ||
        !["open", "redo"].includes(i.state)
      )
        continue;
      const minute = reminderAt(r, currentMinute);
      if (minute === null) continue;
      const k = [today, i.id, minute].join("/");
      if (notified.current.has(k)) continue;
      notified.current.add(k);
      toast(r.title, {
        description: "Đến giờ · " + clockText(minute),
      });
    }
  }, [data, self, date, today, me, currentMinute]);

  const person =
    active?.rule && data?.contacts.find((c) => c.id === active.rule?.contact);
  const canAct =
    active?.rule?.assignee === me && active.day <= today && !active.finished;
  const canReturn = active && canReopen(active, me, !!data?.owner);
  const reportNow = active && canFinish(active, me, today);
  const waitingForPlan = !supervisor && self && !!data &&
    (data.pending_today ?? (date === today && (data.plan_required ?? !restDay) && !data.confirmed));
  const hasPlan = visits.length > 0 || rows.some((row) => row.item?.state !== "cancelled");
  const planSummary = hasPlan ? "Đã rà soát danh sách việc và lịch hôm nay." : "";
  const confirmDay = () => {
    if (date !== today) {
      open(null);
      choose("");
      toast.info("Hãy xác nhận kế hoạch hôm nay trước khi xử lý việc còn tồn.");
      return;
    }
    choose("");
    write(planSummary);
    open("confirm");
  };
  const retry = (text: string, fn: () => void) => (
    <div
      className="rounded-xl bg-amber-50 p-3 text-xs text-amber-900"
      role="alert"
    >
      {text}{" "}
      <button onClick={fn} className="font-bold underline">
        Thử lại
      </button>
    </div>
  );
  const saved = (day: string, sent: boolean) => {
    choose(day, sent && self);
  };
  const chip =
    "inline-flex min-h-9 items-center justify-center gap-1 whitespace-nowrap rounded-xl border bg-white px-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 sm:px-3";
  const listProps = { me, rows, today, minute: currentMinute, busy, inspect };
  return (
    <section
      aria-label="Bảng công việc"
      className="min-w-0 space-y-2 text-sm text-slate-900 sm:space-y-3"
    >
      <div className="flex items-center gap-1.5">
        {header}
        <h1 className="truncate text-[17px] font-bold sm:text-xl">
          {!self ? (viewerName ?? "Kế hoạch") : team ? "Cả đội" : "Hôm nay"}
        </h1>
        <label className={chip + " relative"} title="Chọn ngày">
          <CalendarDays size={15} />
          <span className="sm:hidden">{shortDate(date)}</span>
          <span className="hidden sm:inline">
            {dayTitle(date)}/{date.slice(0, 4)}
          </span>
          <ChevronDown size={12} />
          <input
            aria-label="Chọn ngày"
            type="date"
            value={date}
            onChange={(e) =>
              choose(e.target.value === today ? "" : e.target.value)
            }
            onClick={(e) => e.currentTarget.showPicker?.()}
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
          />
        </label>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {self && !team && account}
          {self && viewerName && (
            <span className="inline-flex items-center gap-1 text-xs">
              <b className="grid size-6 place-items-center rounded-full bg-emerald-600 text-white">
                {viewerName.slice(0, 1)}
              </b>
              <span className="hidden max-w-14 truncate sm:max-w-40 min-[375px]:inline">
                {viewerName}
              </span>
            </span>
          )}
        </div>
      </div>
      {notice}

      <div className="flex flex-col gap-1.5 min-[760px]:flex-row-reverse min-[760px]:items-center min-[760px]:justify-between">
        <div className="flex flex-wrap items-center justify-between gap-1.5 sm:gap-2">
          {!self && date <= today && (
            <Link
              className={chip + " !bg-emerald-50 !text-emerald-800"}
              to={journeyLink(who, date, exchange)}
            >
              <Route size={15} /> Xem hành trình
            </Link>
          )}
          {self && (supervisor ? <DaySettingsMenu className={chip} owner={supervisor.owner} /> : attendance)}
          <div className="ml-auto flex items-center gap-1.5 sm:gap-2">
            {!ticketsOnly && (
              <button
                className={chip}
                title="Danh bạ thợ"
                aria-label="Danh bạ thợ"
                disabled={!data}
                onClick={() => open("book")}
              >
                <Wrench size={15} />
                <span className="hidden sm:inline">Danh bạ</span>Thợ
              </button>
            )}
            {self && date === today && !team && route}
            {self && date === today && !team && (
              <ReconcileBoundary>
                <Suspense fallback={null}>
                  <MaterialFlowChip />
                </Suspense>
              </ReconcileBoundary>
            )}
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          {[self ? "Của tôi" : "Công việc", "Giao Nhận Việc"].map(
            (label, i) => (
              <button
                key={label}
                aria-pressed={exchange === !!i}
                onClick={() => choose(date, !!i)}
                className={
                  "inline-flex min-h-9 items-center gap-1 whitespace-nowrap rounded-full border px-2 text-xs font-semibold sm:px-4 sm:text-[13px] " +
                  (exchange === !!i
                    ? "border-emerald-600 bg-emerald-600 text-white"
                    : "bg-white")
                }
              >
                {i ? <ArrowLeftRight size={14} /> : <CheckSquare size={14} />}
                {label}
              </button>
            ),
          )}
          {!ticketsOnly && (
            <button
              className={chip + " ml-auto"}
              title="Quản lý định kỳ"
              aria-label="Quản lý định kỳ"
              disabled={!data}
              onClick={() => open("repeat")}
            >
              <Clock3 size={16} />
              <span className="hidden min-[340px]:inline">Định kỳ</span>
            </button>
          )}
        </div>
      </div>
      {date !== today && (
        <div className={spin}>
          <button
            className="mr-3 font-semibold text-emerald-700"
            onClick={() => choose("")}
          >
            ← Về hôm nay
          </button>{" "}
          Đang xem {dayTitle(date)}/{date.slice(0, 4)} ·{" "}
          {date < today ? "Theo hạn và ngày xong" : "Việc sắp tới"}
        </div>
      )}
      {!org ? (
        <div className={spin}>Cần chọn công ty để tải việc.</div>
      ) : (
        <>
          {permissions.isError &&
            retry("Chưa tải được quyền công việc.", permissions.refetch)}
          {ticketsOnly && (
            <p className="text-xs text-slate-500">
              Chỉ hiển thị phiếu và lịch kiểm tra trong phạm vi được xem.
            </p>
          )}
          {!ticketsOnly &&
            planner.isError &&
            retry(
              "Chưa tải được kế hoạch, lịch lặp và danh bạ.",
              planner.refetch,
            )}
          {view &&
            tickets.isError &&
            retry("Chưa tải được phiếu công việc.", tickets.refetch)}
          {((!ticketsOnly && !planner.isError && planner.isPending) ||
            permissions.isPending ||
            (view && tickets.isLoading)) && (
            <div className={spin}>Đang tải việc…</div>
          )}
        </>
      )}
      <div
        className={
          team
            ? "grid min-w-0 items-start gap-3 lg:grid-cols-[minmax(0,1.85fr)_minmax(0,1fr)] lg:gap-x-5"
            : "space-y-2"
        }
      >
        {org && !ticketsOnly && (data || create) && (self || data?.owner) && (
          <div className="min-w-0">
            <Suspense
              fallback={<div className={spin}>Đang mở ô nhập nhanh…</div>}
            >
              <DayQuickEntry
                key={context}
                {...{ me, who, data, today, date, busy, onJobChange }}
                canCreate={create}
                save={submit}
                onSaved={saved}
              />
            </Suspense>
          </div>
        )}
        {team && data ? (
          <AssignmentList {...listProps} data={data} />
        ) : (
          <>
            {waitingForPlan && date === today && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950">
                <span className="min-w-36 flex-1">Kiểm tra kế hoạch trước khi chốt việc. Có thể bổ sung sau.</span>
                <button type="button" className={primary + " !px-3 !text-xs"}
                  disabled={busy || !permissions.isSuccess || (view && !tickets.isSuccess)}
                  onClick={() => {
                    if (!planSummary || exchange) confirmDay();
                    else void submit({ op: "confirm", date: today, note: planSummary });
                  }}>
                  <Check size={14} /> Xác nhận đủ việc
                </button>
              </div>
            )}
            {!exchange && countsReady && (
              <div className={todayList ? "space-y-3 rounded-2xl border border-emerald-100 bg-emerald-50/60 p-4" : "space-y-2 pt-1"}>
                <div className="flex items-center justify-between gap-1">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <b>Còn {total - finished} việc</b>
                      {requiredCount > 0 && (
                        <span className="text-xs font-semibold text-red-700">
                          {requiredCount} FULL bắt buộc
                        </span>
                      )}
                      {due > 0 && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800">
                          <Clock3 size={13} />
                          {due} quá giờ
                        </span>
                      )}
                    </div>
                    <span className="text-xs text-slate-500">
                      Xong {finished}/{total}
                      {cancelled > 0 ? " · " + cancelled + " đã hủy" : ""}
                    </span>
                  </div>
                  {(!supervisor || !self) && data?.confirmed ? (
                    <span className="text-xs text-emerald-700">
                      Đã xác nhận · {vnTime(data.confirmed)}
                    </span>
                  ) : null}
                </div>
                <div className="h-1 overflow-hidden rounded-full bg-slate-200">
                  <div
                    className="h-full bg-emerald-600"
                    style={{
                      width: (100 * finished) / Math.max(1, total) + "%",
                    }}
                  />
                </div>
              </div>
            )}
            {/* Chỉ giữ trạng thái đóng/mở khi mã công ty tải sau danh sách tòa.
                Dữ liệu và quyền vẫn lấy theo org, mỗi tòa có key riêng. */}
            {todayList ? <TodayList key={context + date} {...listProps} visits={currentVisits} max={switches.postponeMax} /> : <DayList
              key={[me, who, date, exchange].join("/")}
              {...listProps}
              groups={
                exchange
                  ? ["received", "sent", "outside"]
                  : ["mine", "received", "outside"]
              }
              visits={currentVisits}
            />}
          </>
        )}
      </div>
      {references.length > 0 && (
        <details className="mt-2 rounded-xl border bg-white p-3 text-xs text-slate-600">
          <summary className="cursor-pointer font-semibold">Đã xử lý ngày khác · {references.length}</summary>
          {references.map((row) => (
            <button key={row.key} onClick={() => inspect(row)} className="block min-h-11 w-full break-words text-left">
              {row.title} · {row.resultDay! < date ? "Đã làm trước" : "Đã xử lý"} {dayTitle(row.resultDay!)}
            </button>
          ))}
        </details>
      )}
      {view && (
        <div className="flex flex-wrap items-center justify-between gap-2 py-2 text-xs font-semibold text-emerald-700">
          <Link
            className="py-2"
            to={{
              pathname: "/my-day",
              search: "?" + new URLSearchParams([...params, ["phieu", "1"]]),
            }}
          >
            Tất cả phiếu →
          </Link>
          {org && data && (!supervisor || team) && (
            <button className="py-2" onClick={() => open("period")}>
              Đối chiếu phiếu theo kỳ lương →
            </button>
          )}
        </div>
      )}
      {view && org && data && panel === "period" && (
        <Suspense fallback={<div className={spin}>Đang mở…</div>}>
          <MonthJobs org={org} me={me} data={data} day={date} close={close} />
        </Suspense>
      )}
      {job && view && (
        <Suspense fallback={<div className={spin}>Đang mở phiếu…</div>}>
          <DayJob
            readOnly={!self}
            complete={completeJob}
            job={job}
            close={() => setJob(null)}
            refresh={onJobChange}
          />
        </Suspense>
      )}
      {data && panel === "add" && (
        <WorkForm
          {...{ data, close, busy, repeat, save: submit, date }}
          existing={rule}
          initialContact={contact}
          initialWho={self ? undefined : who}
          onSaved={(day, sent) => {
            open(null);
            choose(day, sent && self);
            toast.success(
              rule
                ? "Đã lưu thay đổi cho các lần sau."
                : sent
                  ? "Đã giao việc."
                  : "Đã thêm vào lịch.",
            );
          }}
        />
      )}
      {data && panel === "book" && (
        <Directory
          {...{ data, close, busy, save: submit }}
          pick={(id) => add(false, undefined, id)}
        />
      )}
      {data && panel === "repeat" && (
        <WorkModal title="Việc định kỳ" close={close}>
          <div className="mb-3 flex items-center justify-between">
            <b>{mine.filter((r) => !r.paused_from).length} lịch đang chạy</b>
            <button className={primary} onClick={() => add(true)}>
              <Plus size={16} />
              Thêm lịch
            </button>
          </div>
          {mine.length === 0 && (
            <p className="mb-4 text-slate-500">Chưa có lịch định kỳ.</p>
          )}
          {mine.map((r) => (
            <div className="space-y-1.5 border-t py-3" key={r.id}>
              <div className="flex gap-2 font-semibold">
                <Repeat2
                  size={16}
                  className="mt-0.5 shrink-0 text-emerald-600"
                />
                <span className="break-words">{r.title}</span>
              </div>
              <div className="text-xs leading-5 text-slate-600">
                {pattern(r)} · từ {shortDate(r.starts)}{" "}
                {r.assignee !== me &&
                  " · " +
                    (data.members.find((m) => m.id === r.assignee)?.name ??
                      "Quản lý")}{" "}
                {r.paused_from && " · Tạm dừng từ " + shortDate(r.paused_from)}
                <br />
                {reminders(r).map(clockText).join(" → ")}
              </div>
              {r.author !== me ? (
                <p className="flex items-center gap-1 text-xs text-sky-700">
                  <LockKeyhole size={14} />
                  Chủ giao · chỉ xem lịch
                </p>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {!r.paused_from && (
                    <button className={outline} onClick={() => add(true, r)}>
                      Sửa
                    </button>
                  )}
                  <button
                    disabled={busy}
                    className={outline}
                    onClick={() =>
                      void submit({
                        op: r.paused_from ? "resume" : "pause",
                        id: r.id,
                        revision: r.revision,
                      })
                    }
                  >
                    {r.paused_from ? "Tiếp tục" : "Tạm dừng"}
                  </button>
                  <button
                    disabled={busy}
                    className="px-2 text-xs text-amber-800"
                    onClick={() => {
                      if (stopping === r.id)
                        void submit({
                          op: "stop",
                          id: r.id,
                          revision: r.revision,
                        });
                      else stop(r.id);
                    }}
                  >
                    {stopping === r.id ? "Xác nhận dừng từ mai" : "Kết thúc"}
                  </button>
                </div>
              )}
            </div>
          ))}
        </WorkModal>
      )}
      {panel === "full" && (
        <WorkModal title={reportVisit?.title ?? "Kiểm tra FULL"} close={close}>
          {reportVisit?.full && !reportVisit.note ? (
            <>
              <p className="mb-3 text-sm">
                Báo cho chủ biết lý do. FULL vẫn bắt buộc hôm nay và giữ nguyên hạn.
              </p>
              <textarea
                className={input}
                rows={3}
                value={note}
                maxLength={300}
                aria-label="Lý do báo chủ"
                placeholder="Lý do chưa thể kiểm tra…"
                onChange={(e) => write(e.target.value)}
              />
              <button
                className={primary + " mt-3 w-full"}
                disabled={busy || !note.trim()}
                onClick={async () => {
                  if (!reportVisit.full) return;
                  if (
                    await submit({
                      op: "full_note",
                      date,
                      building: reportVisit.id,
                      last_full: reportVisit.full.last,
                      note: note.trim(),
                    })
                  ) {
                    toast.success("Đã báo chủ trên màn hình Cả đội.");
                    open(null);
                  }
                }}
              >
                Báo chủ, giữ nguyên hạn
              </button>
            </>
          ) : (
            <p>Lịch đã thay đổi. Đóng để xem lại.</p>
          )}
        </WorkModal>
      )}
      {data && panel === "confirm" && (
        <WorkModal title="Xác nhận kế hoạch hôm nay" close={close}>
          <p className="mb-3 text-slate-600">
            {supervisor
              ? "Xác nhận danh sách việc cá nhân để lưu kết quả?"
              : "Đã ghi đủ lịch hẹn, việc được giao, giao ngoài và các tòa cần ghé?"}{" "}
            Việc phát sinh vẫn thêm được trong ngày.
          </p>
          <textarea
            className={input}
            value={note}
            maxLength={500}
            placeholder={
              planSummary
                ? "Ghi chú nếu có"
                : "Ghi việc dự kiến hoặc các phiếu, tuyến cần đi"
            }
            onChange={(e) => write(e.target.value)}
          />
          <div className="flex gap-2 py-3">
            <button className={outline} onClick={() => add()}>
              Bổ sung
            </button>
            <button
              className={primary + " flex-1"}
              disabled={busy || !note.trim()}
              onClick={async () => {
                if (await submit({ op: "confirm", date, note: note.trim() }))
                  open(null);
              }}
            >
              Đã liệt kê đủ
            </button>
          </div>
        </WorkModal>
      )}
      {panel === "action" && active?.item && (
        <WorkModal title={active.title} close={close}>
          <div className="space-y-3 pb-4">
            <div className="break-words text-slate-600">
              {!active.ticket && (
                <>
                  {dayTitle(active.day)} · {clockText(active.time)} ·{" "}
                </>
              )}
              {states[active.item.state]}
              <br />
              {active.detail}
            </div>
            {person && (
              <a className={outline} href={"tel:" + person.phone}>
                <Phone size={14} />
                {person.name} · {person.phone}
              </a>
            )}
            <DayHistory row={active} me={me} />
            {active.ticket && (
              <button
                className="text-xs font-semibold text-emerald-800 underline"
                onClick={() => {
                  setCompleteJob(false);
                  setJob(active.ticket!);
                }}
              >
                Xem phiếu gốc · {active.ticket.code}
              </button>
            )}
            {reportNow && waitingForPlan ? (
              <button className={primary} onClick={confirmDay}>Xác nhận kế hoạch</button>
            ) : canReturn || reportNow ? (
              <DayResult
                me={me}
                busy={save.isPending}
                sender={!!canReturn}
                uploading={uploading}
                onUploading={setUploading}
                save={(op, text, files) =>
                  void doAction(active, op, text, files)
                }
              />
            ) : action ? (
              <>
                <label className="block font-medium">
                  {prompts[action]}
                  <textarea
                    autoFocus
                    rows={2}
                    maxLength={500}
                    className={input + " mt-2"}
                    value={note}
                    onChange={(e) => write(e.target.value)}
                  />
                </label>
                <button
                  className={primary + " w-full"}
                  disabled={!note.trim() || busy}
                  onClick={() => void doAction(active, action, note.trim())}
                >
                  {action === "blocked" ? "Lưu lý do" : "Lưu kết quả"}
                </button>
              </>
            ) : (
              <div className="flex flex-wrap gap-2">
                {canAct && (
                  <>
                    {waitingForPlan ? (
                      <button className={primary} onClick={confirmDay}>
                        Xác nhận kế hoạch
                      </button>
                    ) : (
                      <button
                        disabled={busy}
                        className={primary}
                        onClick={() =>
                          person ? act("done") : void doAction(active, "done")
                        }
                      >
                        {person ? "Nghiệm thu" : "Đã xử lý"}
                      </button>
                    )}
                    <button className={outline} onClick={() => act("blocked")}>
                      Báo vướng
                    </button>
                  </>
                )}
                {active.rule?.author === me &&
                  !active.finished &&
                  active.day <= today && (
                    <button
                      className="px-1 text-xs text-amber-800"
                      onClick={() => act("cancelled")}
                    >
                      Hủy lần này
                    </button>
                  )}
              </div>
            )}
          </div>
        </WorkModal>
      )}
    </section>
  );
}
