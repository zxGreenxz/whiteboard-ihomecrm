import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router-dom";
import { useAuth } from "@/hooks/useAuth";
import { useOrganization } from "@/contexts/OrganizationContext";
import { dateLabel, timeLeft, vnToday, workBook, workRPC } from "@/lib/workBook";
import { BookTasks } from "@/components/my-day/BookTasks";
import { BookScores, Timeline } from "@/components/my-day/BookScores";
import { WorkSettings, CrewSection } from "@/components/my-day/WorkSettings";
import { btn, input, type Controls } from "@/components/my-day/bookControls";

const tabs: Record<string, string> = {
  tasks: "Công việc",
  timeline: "Khung giờ",
  scores: "Điểm ngày",
  crews: "Vệ sinh",
  settings: "Cài đặt",
};
function Page({ org, me }: { org: string; me: string }) {
  const [params, setParams] = useSearchParams(),
    client = useQueryClient();
  const day = params.get("day") || vnToday();
  const person = params.get("person") || me;
  const wrongOrg = !!params.get("org") && params.get("org") !== org;
  const [msg, report] = useState(""),
    [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const query = useQuery({
    queryKey: ["work-book", org, me, person, day],
    enabled: !wrongOrg,
    queryFn: async () => {
      const result = workBook.parse(await workRPC("work_book_v1", { p_org: org, p_day: day, p_user: person }));
      if (result.day !== day || result.person !== person || (person !== me && !result.owner)) {
        throw new Error("Sai ngày hoặc người xem");
      }
      return result;
    },
    retry: false,
    refetchInterval: 180000,
  });
  const b = wrongOrg ? undefined : query.data;
  const reload = () => {
    for (const key of [
      "work-book",
      "org-work-switches",
      "book-settings",
      "contracts",
      "jobs",
      "job-rule-facts",
    ])
      void client.invalidateQueries({ queryKey: [key] });
  };
  const change = (tab: string, date = day, employee = person) => {
    setParams({ tab, day: date, person: employee, org }, { replace: true });
    report("");
  };
  const select = (id: string) => change("tasks", day, id);
  const run = async (message: string, fn: () => Promise<unknown>) => {
    if (pending.current || (message && !window.confirm(message))) return;
    pending.current = true;
    setBusy(true);
    report("");
    try {
      await fn();
      report("Đã lưu.");
      reload();
    } catch (e) {
      report(
        e instanceof Error && e.message.length < 130
          ? e.message
          : "Không lưu được. Hãy tải lại và kiểm tra lựa chọn.",
      );
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  const nav = Object.keys(tabs).filter((k) => b?.owner || !["crews", "settings"].includes(k)),
    tab = nav.find((k) => k === params.get("tab")) ?? "tasks";
  const loading = (
    <div className="rounded-xl bg-white p-4">
      {wrongOrg ? (
        <p role="alert">Thông báo thuộc công ty khác. Hãy chọn đúng công ty để mở sổ ngày.</p>
      ) : query.isError ? (
        <>
          <p role="alert">Chưa mở được sổ ngày. Kiểm tra quyền xem hoặc thử lại.</p>
          <button className={btn} onClick={() => void query.refetch()}>
            Thử lại
          </button>{" "}
          <button className={btn} onClick={() => change("tasks", vnToday(), me)}>
            Về sổ của tôi
          </button>
        </>
      ) : (
        <p>Đang tải…</p>
      )}
    </div>
  );
  const c: Controls | null = b
    ? {
        me,
        org,
        book: b,
        run,
        reload,
        save: (action, data, confirm) =>
          void run(confirm ?? "", () =>
            workRPC("work_record_v1", {
              p_org: org,
              p_action: action,
              p_data: { day, person, ...data },
            }),
          ),
      }
    : null;
  return (
    <main className="min-h-screen bg-slate-50 text-slate-900">
      <div className="mx-auto max-w-2xl space-y-4 px-3 pb-24 pt-5">
        <div className="flex items-center justify-between">
          <Link className="font-semibold text-teal-800" to="/my-day">
            ← Hôm nay
          </Link>
          <button className={btn} onClick={reload}>
            Tải lại
          </button>
        </div>
        <h1 className="text-2xl font-bold">Sổ ngày</h1>
        <fieldset disabled={busy} className="min-w-0 space-y-3">
          <div className="grid min-w-0 gap-2 sm:grid-cols-2">
            <input
              aria-label="Ngày xem"
              className={input}
              type="date"
              max={vnToday()}
              value={day}
              onChange={(e) => {
                if (e.target.value && e.target.value <= vnToday()) {
                  change(tab, e.target.value);
                }
              }}
            />
            {b?.owner && (
              <select
                aria-label="Xem nhân viên"
                className={input}
                value={person}
                onChange={(e) => select(e.target.value)}
              >
                {b.people.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </select>
            )}
          </div>
          {b && c && !query.isError ? (
            <>
              <aside className="space-y-1 rounded-2xl bg-teal-800 p-4 text-white">
                <b>
                  {dateLabel(day)} · {b.enabled ? "Có chấm ngày" : "Chưa áp dụng chấm ngày"}
                </b>
                {day === vnToday() && (
                  <>
                    <p className="text-lg">
                      {b.load.done} xong · {b.load.delayed} đã dời · {b.load.open} đang mở
                    </p>
                    <p className="text-sm text-teal-100">
                      {timeLeft(b.load.minutes, b.load)} theo định mức · {b.load.stops} toà
                    </p>
                  </>
                )}
              </aside>
              <nav className="flex flex-wrap gap-2">
                {nav.map((k) => (
                  <button
                    key={k}
                    aria-pressed={tab === k}
                    className={btn + " aria-pressed:bg-teal-800 aria-pressed:text-white"}
                    onClick={() => change(k)}
                  >
                    {tabs[k]}
                  </button>
                ))}
              </nav>
              {(msg || busy) && (
                <p role="status" className="sticky top-2 z-10 rounded-xl border bg-white p-3 shadow">
                  {busy ? "Đang lưu…" : msg}
                </p>
              )}
              <div className="space-y-3" key={person + day}>
                {tab === "tasks" && <BookTasks c={c} select={select} focus={params.get("job")} />}
                {tab === "timeline" && <Timeline c={c} />}
                {tab === "scores" && (
                  <BookScores
                    c={c}
                    see={(d, id, target) => change(target ?? "timeline", d, id)}
                  />
                )}
                {tab === "crews" && <CrewSection c={c} />}
                {tab === "settings" && <WorkSettings c={c} />}
              </div>
            </>
          ) : (
            loading
          )}
        </fieldset>
      </div>
    </main>
  );
}
export default function WorkBookPage() {
  const { data: actor } = useAuth(),
    { selectedOrganizationId: org } = useOrganization();
  return actor?.id && org ? (
    <Page org={org} me={actor.id} key={actor.id + org} />
  ) : (
    <p className="p-5">Chọn công ty để mở sổ ngày.</p>
  );
}
