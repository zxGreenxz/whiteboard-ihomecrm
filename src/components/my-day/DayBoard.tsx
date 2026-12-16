import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  CalendarDays,
  Check,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  Clock3,
  Flag,
  LockKeyhole,
  Phone,
  Plus,
  Repeat2,
  Wrench,
} from "lucide-react";
import { toast } from "sonner";
import { useDayWork } from "@/hooks/staff-day/useDayWork";
import {
  clockText,
  labels,
  minuteOf,
  pattern,
  reminders,
  states,
  workRows,
  type Change,
  type Rule,
  type WorkRow,
  type Group,
  type Ticket,
} from "@/lib/dayWork";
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
const tones: Record<Group, string> = {
  mine: "bg-emerald-50 text-emerald-800",
  received: "bg-sky-50 text-sky-800",
  outside: "bg-amber-50 text-amber-900",
  sent: "bg-violet-50 text-violet-800",
};
type Panel = "period" | "repeat" | "add" | "book" | "action" | "confirm" | null;
type Next = "blocked" | "reported" | "done" | "redo" | "cancelled" | "approved";
const prompts: Record<Next, string> = {
  blocked: "Ghi lý do vướng và hẹn xử lý",
  reported: "Báo kết quả cho người giao",
  done: "Xác nhận đã kiểm tra kết quả",
  redo: "Nội dung cần làm lại",
  cancelled: "Lý do hủy lần này",
  approved: "Duyệt kết quả",
};
const spin = "rounded-xl bg-slate-50 p-3 text-sm text-slate-500";

export default function DayBoard({
  me,
  onJobChange,
}: {
  me: string;
  onJobChange: () => void;
}) {
  const [params, setParams] = useSearchParams();
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const interval = setInterval(() => setNow(new Date()), 30000);
    return () => clearInterval(interval);
  }, []);
  const today = vnDateOf(now);
  const [chosen, choose] = useState("");
  const date = chosen || today;
  const candidate = params.get("ke-hoach") ?? "";
  const who = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(candidate)
    ? candidate
    : me;
  const { org, planner, tickets, save, view, create, permissions } = useDayWork(
    me,
    who,
    date,
    today,
  );
  const data = planner.data;
  const [exchange, changeTab] = useState(false);
  const [panel, open] = useState<Panel>(null);
  const [job, setJob] = useState<Ticket | "new" | null>(null);
  const [rule, edit] = useState<Rule>();
  const [contact, pick] = useState<string>();
  const [repeat, setRepeat] = useState(false);
  const [active, select] = useState<WorkRow>();
  const [action, act] = useState<Next>();
  const [note, write] = useState("");
  const [stopping, stop] = useState("");
  const [collapsed, toggle] = useState<Partial<Record<Group, boolean>>>({});
  const notified = useRef(new Set<string>());
  const busy = save.isPending;
  const context = [org, me, who].join("/");
  useEffect(() => {
    open(null);
    setJob(null);
    select(undefined);
    edit(undefined);
    pick(undefined);
    stop("");
    notified.current.clear();
  }, [context]);
  const self = who === me;
  const rows = workRows(
    data,
    view ? (tickets.data ?? []) : [],
    who,
    date,
    today,
    exchange,
  );
  const groups: Group[] = exchange
    ? ["received", "sent", "outside"]
    : ["received", "mine", "outside"];
  const finished = rows.filter((x) => x.finished).length;
  const due = rows.filter((x) => !x.finished && x.day < today).length;
  const mine =
    data?.rules.filter((r) => r.freq !== "once" && !r.stopped_from) ?? [];
  const viewerName = data?.members.find((m) => m.id === who)?.name;
  const currentMinute = minuteOf(vnTime(now.toISOString()));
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
  const submit = async (c: Change) => {
    if (busy) return;
    try {
      return await save.mutateAsync(c);
    } catch (e) {
      const code = (e as { code?: string }).code;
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
  const doAction = async (row: WorkRow, op: Next, text = "") => {
    if (
      row.item &&
      (await submit({
        op,
        id: row.item.id,
        seq: row.item.seq,
        date: row.day,
        note: text,
      }))
    )
      open(null);
  };
  const inspect = (row: WorkRow, quick = false) => {
    if (row.ticket) {
      setJob(row.ticket);
      return;
    }
    const simple =
      quick &&
      self &&
      row.day <= today &&
      row.group === "mine" &&
      row.item?.state === "open" &&
      data?.confirmed;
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
      const k = [today, i.id, currentMinute].join("/");
      if (
        !r ||
        r.assignee !== me ||
        i.day !== today ||
        !["open", "redo"].includes(i.state) ||
        notified.current.has(k)
      )
        continue;
      if (reminders(r).includes(currentMinute)) {
        notified.current.add(k);
        toast(r.title, {
          description: "Đến giờ · " + clockText(currentMinute),
        });
      }
    }
  }, [data, self, date, today, me, currentMinute]);

  const person =
    active?.rule && data?.contacts.find((c) => c.id === active.rule?.contact);
  const canAct =
    active?.rule?.assignee === me &&
    active.day <= today &&
    !active.finished &&
    active.item?.state !== "reported";
  const canReview =
    active?.rule?.author === me &&
    active.item?.state === "reported" &&
    data?.owner;
  const waitingForPlan = self && date === today && !data?.confirmed;
  const hasPlan = !!data?.items.some(
    (i) =>
      i.day === today &&
      i.state !== "cancelled" &&
      data.rules.some((r) => r.id === i.id && r.assignee === me),
  );
  const confirmDay = () => {
    choose("");
    write("");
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
  return (
    <section
      aria-label="Bảng công việc"
      className="min-w-0 space-y-3 rounded-2xl border border-slate-200 bg-white p-3 text-sm text-slate-900 shadow-sm sm:p-4"
    >
      <div className="flex items-center gap-1">
        <div className="mr-auto min-w-0">
          <h2 className="truncate text-base font-bold">
            {self ? "Công việc" : (viewerName ?? "Kế hoạch quản lý")}
          </h2>
          <button
            className="text-xs font-medium text-emerald-700"
            onClick={() => choose("")}
          >
            {date === today ? "Hôm nay · " + shortDate(today) : "Về hôm nay"}
          </button>
        </div>
        <label className={outline + " relative !px-2"} title="Chọn ngày">
          <CalendarDays size={17} />
          <span className="hidden sm:inline">{dayTitle(date)}</span>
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
        <button
          className={outline + " !px-2.5"}
          title="Quản lý định kỳ"
          aria-label="Quản lý định kỳ"
          disabled={!data}
          onClick={() => open("repeat")}
        >
          <Clock3 size={18} />
        </button>
        <button
          className={outline + " !px-2.5"}
          title="Danh bạ thợ"
          aria-label="Danh bạ thợ"
          disabled={!data}
          onClick={() => open("book")}
        >
          <Wrench size={17} />
        </button>
        {data && (
          <button
            aria-label="Thêm việc"
            className={primary + " !px-2.5"}
            onClick={() => add()}
          >
            <Plus size={18} />
            <span className="hidden sm:block">Thêm</span>
          </button>
        )}
      </div>
      {!self && (
        <button
          className="text-sm font-medium text-emerald-700"
          onClick={() => setParams({})}
        >
          ← Về việc của tôi
        </button>
      )}
      <div className="grid grid-cols-[0.85fr_1.15fr] rounded-xl bg-slate-100 p-1 text-[13px] font-semibold">
        {["Của tôi", "Giao Nhận Việc"].map((text, index) => (
          <button
            key={text}
            aria-pressed={exchange === !!index}
            className={
              "min-h-10 rounded-lg " +
              (exchange === !!index
                ? "bg-white text-emerald-700 shadow-sm"
                : "text-slate-500")
            }
            onClick={() => changeTab(!!index)}
          >
            {!self && !index ? "Của quản lý" : text}
          </button>
        ))}
      </div>
      {date !== today && (
        <div className={spin}>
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
          {planner.isError &&
            retry(
              "Chưa tải được kế hoạch, lịch lặp và danh bạ.",
              planner.refetch,
            )}
          {view &&
            tickets.isError &&
            retry("Chưa tải được phiếu công việc.", tickets.refetch)}
          {((!planner.isError && planner.isPending) ||
            permissions.isPending ||
            (view && tickets.isLoading)) && (
            <div className={spin}>Đang tải việc…</div>
          )}
          {data && !exchange && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="text-slate-500">
                <b className="text-slate-800">
                  {finished}/{rows.length}
                </b>{" "}
                đã xử lý{" "}
                {due > 0 && <b className="text-amber-700"> · {due} tồn</b>}
              </span>
              {data.confirmed ? (
                <span className="text-emerald-700">
                  Đã lên kế hoạch · {vnTime(data.confirmed)}
                </span>
              ) : waitingForPlan ? (
                <button
                  className="rounded-lg bg-emerald-50 px-2 py-2 font-semibold text-emerald-800"
                  onClick={confirmDay}
                >
                  Xác nhận kế hoạch
                </button>
              ) : (
                date <= today && <span>Chưa xác nhận kế hoạch</span>
              )}
              {data.summary && (
                <p className="w-full break-words text-slate-600">
                  {data.summary}
                </p>
              )}
            </div>
          )}
          {groups.map((g) => {
            const list = rows.filter((r) => r.group === g);
            const remaining = list.filter((x) => !x.finished).length;
            const folded = collapsed[g] ?? false;
            if (!list.length && (!data || (view && !tickets.data))) return null;
            return (
              <section key={g}>
                <button
                  aria-expanded={!folded}
                  onClick={() => toggle({ ...collapsed, [g]: !folded })}
                  className={
                    "flex w-full items-center gap-2 rounded-xl px-3 py-2.5 text-left text-[13px] font-bold " +
                    tones[g]
                  }
                >
                  {labels[g]}
                  <span className="rounded-md bg-white/80 px-1.5 text-xs">
                    {remaining}
                  </span>
                  <span className="ml-auto text-xs font-normal">
                    {remaining !== list.length
                      ? "Xong " + (list.length - remaining) + "/" + list.length
                      : ""}
                  </span>
                  {folded ? (
                    <ChevronRight size={16} />
                  ) : (
                    <ChevronDown size={16} />
                  )}
                </button>
                {!folded &&
                  list.map((row) => {
                    const late = !row.finished && row.day < today;
                    const state = row.item?.state;
                    const when = row.ticket ? "Phiếu" : clockText(row.time);
                    return (
                      <div
                        className="flex items-center border-b border-slate-100 last:border-none"
                        key={row.key}
                      >
                        <button
                          disabled={busy}
                          className="grid min-h-11 w-10 shrink-0 place-items-center"
                          aria-label={"Xử lý " + row.title}
                          onClick={() => inspect(row, true)}
                        >
                          {row.ticket ? (
                            <ClipboardList
                              size={19}
                              className={
                                row.finished
                                  ? "text-emerald-600"
                                  : "text-sky-700"
                              }
                            />
                          ) : (
                            <span
                              className={
                                "grid size-5 place-items-center rounded-md border-2 " +
                                (row.finished
                                  ? "border-emerald-600 bg-emerald-600 text-white"
                                  : "border-slate-300")
                              }
                            >
                              {row.finished && <Check size={14} />}
                            </span>
                          )}
                        </button>
                        <button
                          className="min-w-0 flex-1 py-3 pr-1 text-left"
                          onClick={() => inspect(row)}
                        >
                          <span
                            className={
                              "block break-words font-semibold " +
                              (row.finished ? "text-slate-500" : "")
                            }
                          >
                            {row.urgent && (
                              <Flag
                                className="mr-1 inline text-amber-600"
                                size={14}
                              />
                            )}
                            {row.title}
                          </span>
                          <span className="block break-words text-xs leading-5 text-slate-500">
                            {late && (
                              <b className="text-amber-700">
                                Tồn {shortDate(row.day)} ·{" "}
                              </b>
                            )}
                            {row.detail}
                            {state && state !== "open" && (
                              <b className="text-emerald-700">
                                {" "}
                                {states[state]}
                              </b>
                            )}
                            {row.ticket && row.finished ? " · Đã xong" : ""}
                          </span>
                        </button>
                        <button
                          onClick={() => inspect(row)}
                          className="flex min-h-10 shrink-0 items-center gap-0.5 pl-1 text-xs font-semibold text-slate-600"
                        >
                          {when}
                          <ChevronRight size={14} />
                        </button>
                      </div>
                    );
                  })}
              </section>
            );
          })}
        </>
      )}
      <div className="flex flex-wrap items-center gap-2 border-t pt-3">
        {data && (
          <button className={primary + " flex-1"} onClick={() => add()}>
            <Plus size={16} />
            {exchange ? "Giao việc" : "Thêm việc"}
          </button>
        )}
        {create && self && (
          <button className={outline + " flex-1"} onClick={() => setJob("new")}>
            <ClipboardList size={16} />
            Tạo phiếu
          </button>
        )}
        {view && (
          <Link
            className="px-1 py-2 text-xs font-semibold text-emerald-700"
            to={{
              pathname: "/my-day",
              search: "?" + new URLSearchParams([...params, ["phieu", "1"]]),
            }}
          >
            Tất cả phiếu →
          </Link>
        )}
      </div>
      {view && org && data && (
        <button
          className="w-full rounded-xl bg-slate-50 py-2 text-xs font-semibold text-slate-600"
          onClick={() => open("period")}
        >
          Đối chiếu phiếu theo kỳ lương →
        </button>
      )}
      {view && org && data && panel === "period" && (
        <Suspense fallback={<div className={spin}>Đang mở…</div>}>
          <MonthJobs org={org} me={me} data={data} day={date} close={close} />
        </Suspense>
      )}
      {job && view && (
        <Suspense fallback={<div className={spin}>Đang mở phiếu…</div>}>
          <DayJob
            job={job}
            close={() => setJob(null)}
            refresh={onJobChange}
            created={(deadline, recipient) => {
              const next = vnDateOf(deadline);
              choose(next === today ? "" : next);
              changeTab(!!recipient && recipient !== me);
              toggle({});
            }}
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
            choose(day === today ? "" : day);
            changeTab(sent && self);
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
      {data && panel === "confirm" && (
        <WorkModal title="Xác nhận kế hoạch hôm nay" close={close}>
          <p className="mb-3 text-slate-600">
            Đã ghi đủ lịch hẹn, việc được giao, giao ngoài và các tòa cần ghé?
            Việc phát sinh vẫn thêm được trong ngày.
          </p>
          <textarea
            className={input}
            value={note}
            maxLength={500}
            placeholder={
              hasPlan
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
              disabled={busy || (!note.trim() && !hasPlan)}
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
      {panel === "action" && active?.item && active.rule && (
        <WorkModal title={active.title} close={close}>
          <div className="space-y-3 pb-4">
            <div className="break-words text-slate-600">
              {dayTitle(active.day)} · {clockText(active.time)} ·{" "}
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
            {active.item.happened && (
              <p className="break-words rounded-xl bg-slate-50 p-3">
                {vnTime(active.item.happened)} ·{" "}
                {shortDate(vnDateOf(active.item.happened))} {active.item.note}
              </p>
            )}
            {action ? (
              <>
                <label className="block font-medium">
                  {prompts[action]}
                  <textarea
                    autoFocus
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
                  Lưu kết quả
                </button>
              </>
            ) : (
              <div className="flex flex-wrap gap-2">
                {canAct && (
                  <>
                    {!data?.confirmed ? (
                      <button className={primary} onClick={confirmDay}>
                        Xác nhận kế hoạch
                      </button>
                    ) : (
                      <button
                        disabled={busy}
                        className={primary}
                        onClick={() =>
                          active.group === "received"
                            ? act("reported")
                            : person
                              ? act("done")
                              : void doAction(active, "done")
                        }
                      >
                        {active.group === "received"
                          ? "Báo xong"
                          : person
                            ? "Nghiệm thu"
                            : "Hoàn thành"}
                      </button>
                    )}
                    <button className={outline} onClick={() => act("blocked")}>
                      Báo vướng
                    </button>
                  </>
                )}
                {canReview && (
                  <>
                    <button
                      className={primary}
                      disabled={busy}
                      onClick={() => void doAction(active, "approved")}
                    >
                      Duyệt
                    </button>
                    <button className={outline} onClick={() => act("redo")}>
                      Yêu cầu làm lại
                    </button>
                  </>
                )}
                {active.rule.author === me &&
                  !active.finished &&
                  active.day <= today &&
                  active.item.state !== "reported" && (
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
