import { useState } from "react";
import { workTimelineLabels } from "@/lib/workEvidenceLabels";
import { useQuery } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router-dom";
import { ArrowLeft, RefreshCw, Sparkles } from "lucide-react";
import { z } from "zod";
import { useOrganization } from "@/contexts/OrganizationContext";
import { useAuth } from "@/hooks/useAuth";
import { readWorkAI } from "@/lib/workAI";
import { vnDateOf, vnTime } from "@/lib/staffDay";
import { useWorkAIAction, type WorkAIAct as Act } from "@/hooks/useWorkAIAction";
import { Suggestion, suggestionSchema } from "@/components/my-day/MorningSuggestions";
import { ManagerPhotoFeedback } from "@/components/my-day/ManagerPhotoFeedback";
import { createSignedUrlFromStored } from "@/lib/storage";

const text = z.string();
const member = z.object({ id: text, name: text });
const reviewSchema = z.object({
  id: text,
  day: text,
  name: text.nullable(),
  actor: text,
  state: text,
  kind: text,
  building: text.nullable(),
  area: text.nullable(),
  feedback: text.nullable(),
  manager_feedback: z.enum(["agree", "wrong"]).nullish(),
  manager_note: text.nullish(),
  redo: text.nullable(),
  image: text.nullable(),
  answer: z
    .object({
      verdict: text.optional(),
      note: text.optional(),
      action: text.nullish(),
      count: z.number().optional(),
      unreadable: z.number().optional(),
      media: z.number().optional(),
    })
    .nullable(),
  metrics: z
    .object({
      due: z.number(),
      done: z.number(),
      urgent: z.number(),
      events: z.array(z.tuple([text, text])),
      plan: z.array(
        z.object({
          minute: z.number(),
          times: z.number(),
          gap: z.number(),
          urgent: z.boolean(),
        }),
      ),
    })
    .nullable(),
});
const boardSchema = z.object({
  owner: z.boolean(),
  revision: z.number(),
  settings: z.object({
    timeline: z.boolean(),
    photos: z.boolean(),
    zalo: z.boolean(),
  }),
  accounts: z.array(
    z.object({
      id: text,
      name: text,
      status: text,
      manager: text.nullable(),
      mine: z.boolean(),
    }),
  ),
  people: z.array(member),
  buildings: z.array(member),
  reviews: z.array(reviewSchema),
  suggestions: z.array(suggestionSchema),
  stats: z.array(z.object({ state: text, n: z.number(), reason: text })),
});
type Board = z.infer<typeof boardSchema>;
type Review = z.infer<typeof reviewSchema>;
const card = "rounded-2xl border border-slate-200 bg-white p-4 shadow-sm";
const btn =
  "inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50";
const primary =
  "inline-flex min-h-11 items-center justify-center rounded-xl bg-teal-700 px-4 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-50";
const select = "min-h-11 min-w-0 max-w-full rounded-xl border border-slate-200 bg-white px-3 text-sm";
const todayVN = () => new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
const dayBefore = (d: string) => new Date(Date.parse(d + "T00:00:00Z") - 86400000).toISOString().slice(0, 10);
const short = (d: string) => d.slice(8) + "/" + d.slice(5, 7);
const names: Record<string, string> = {
  on_track: "Đúng tiến độ",
  attention: "Cần xem lại",
  insufficient: "Thiếu dữ liệu",
  pass: "Đạt",
  redo: "Cần làm lại",
  unclear: "Chưa nhìn rõ",
  pending: "Chờ đánh giá",
  running: "Đang xem",
  failed: "Chưa đánh giá được",
  new: "Chờ xem",
  created: "Đã tạo nhanh",
  confirmed: "Đã tự tạo",
  ignored: "Bỏ qua",
  resolved: "Đã giải quyết",
};
function ResolutionTimes({ reported_at, resolved_at }: Board["suggestions"][number]) {
  const dayOf = (at?: string | null) => at && Number.isFinite(Date.parse(at)) ? vnDateOf(at) : null;
  const reportedDay = dayOf(reported_at);
  const resolvedDay = dayOf(resolved_at);
  const showDay = reportedDay && resolvedDay && reportedDay !== resolvedDay;
  const label = (at: string | null | undefined, day: string | null) =>
    at && day ? vnTime(at) + (showDay ? " " + short(day) : "") : "—";
  return (
    <span className="text-slate-600 tabular-nums">
      {" "}<span className="whitespace-nowrap">· Khách báo {label(reported_at, reportedDay)}</span>{" "}
      <span className="whitespace-nowrap">· QL giải quyết {label(resolved_at, resolvedDay)}</span>
    </span>
  );
}
function largestGap(events: NonNullable<Review["metrics"]>["events"]) {
  const minutes = events
    .map(([t]) => (t ? Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5)) : NaN))
    .filter((t) => t >= 540 && t <= 1020)
    .sort((a, b) => a - b);
  if (!minutes.length) return "";
  const points = [540, ...minutes, 1020];
  const hm = (n: number) =>
    String(Math.floor(n / 60)).padStart(2, "0") + ":" + String(n % 60).padStart(2, "0");
  const spans = points
    .slice(1)
    .map((to, i) => ({ from: points[i] ?? 540, to }))
    .sort((a, b) => b.to - b.from - (a.to - a.from));
  const gap = spans[0];
  return gap
    ? "Khoảng dài nhất chưa có mốc từ " +
        hm(gap.from) +
        " đến " +
        hm(gap.to) +
        ". Có thể gồm giờ nghỉ hoặc việc ngoài CRM."
    : "";
}
const tabs = {
  zalo: "Việc từ Zalo",
  day: "Lịch trình",
  photo: "Kiểm tra nhà",
  settings: "Cài đặt",
};
const labels = {
  zalo: "Gợi ý việc từ Zalo",
  day: "Nhận xét lịch trình",
  photo: "Xem ảnh kiểm tra FULL",
};
function Settings({ data, act }: { data: Board; act: Act }) {
  return (
    <div className="space-y-4">
      <section className={card}>
        <h2 className="font-bold">Nick Zalo công việc</h2>
        <p className="mt-1 text-sm text-slate-600">
          Chọn người sẽ nhận gợi ý cho mỗi nick. Khi đã gán, chỉ chủ và người được giao có quyền Chat Zalo mới
          xem được tin của nick đó. Bỏ gán sẽ trở về quyền Chat Zalo ban đầu.
        </p>
        {data.accounts.length === 0 && <p className="mt-3">Chưa nối nick trong Chat Zalo.</p>}
        {data.accounts.map((a) => (
          <label key={a.id} className="mt-3 grid gap-2 border-t pt-3 sm:grid-cols-2 sm:items-center">
            <span className="break-words font-semibold">
              {a.name}
              <span className="block text-xs font-normal text-slate-500">
                {a.id.slice(-6)} ·{" "}
                {a.status === "connected"
                  ? "Đang kết nối"
                  : a.status === "error"
                    ? "Lỗi kết nối"
                    : "Chưa kết nối"}
              </span>
            </span>
            <select
              aria-label={"Quản lý " + a.name + " " + a.id.slice(-6)}
              className={select}
              value={a.manager ?? ""}
              onChange={(e) =>
                act({
                  action: "assign",
                  options: {
                    account: a.id,
                    manager: e.target.value || null,
                    revision: data.revision,
                  },
                })
              }
            >
              <option value="">Chưa gán</option>
              {data.people.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </label>
        ))}
      </section>
      <section className={card}>
        <h2 className="font-bold">Cho phép AI đánh giá</h2>
        <p className="my-2 text-sm leading-relaxed text-slate-600">
          Khi bật, CRM gửi dữ liệu cần thiết đến nguồn AI của công ty. Khoảng 15 phút một lần, CRM kiểm tra
          tin nhắn riêng, ảnh, tin thoại và video của khách khớp thẻ tòa và phòng đang thuê. Lần đầu kiểm tra
          tối đa 7 ngày, từ lúc gán nick. Lịch trình được xem từ 1 giờ sáng. Ảnh FULL ở khu vực chung được xếp
          mỗi 3 phút sau khi phiên đạt, có lượt quét bù mỗi 15 phút. Tránh chụp người và giấy tờ.
        </p>
        {(["timeline", "photos", "zalo"] as const).map((k) => (
          <label
            key={k}
            className="flex min-h-14 items-center justify-between gap-3 border-t text-sm font-semibold"
          >
            {k === "timeline" ? labels.day : k === "photos" ? labels.photo : labels.zalo}
            <input
              className="size-5 accent-teal-700"
              type="checkbox"
              checked={data.settings[k]}
              onChange={(e) =>
                act({
                  action: "settings",
                  options: {
                    ...data.settings,
                    [k]: e.target.checked,
                    revision: data.revision,
                  },
                })
              }
            />
          </label>
        ))}
      </section>
    </div>
  );
}

function Photo({ item }: { item: Review }) {
  const [open, setOpen] = useState(false);
  const photo = useQuery({
    queryKey: ["work-ai-image", item.id, item.image],
    enabled: open && !!item.image,
    retry: false,
    queryFn: () => createSignedUrlFromStored(item.image!),
  });
  if (!open)
    return (
      <button className={btn} onClick={() => setOpen(true)}>
        Xem ảnh
      </button>
    );
  if (photo.isError)
    return (
      <button className={btn} onClick={() => void photo.refetch()}>
        Tải lại ảnh
      </button>
    );
  return photo.data ? (
    <img
      className="my-2 max-h-96 w-full rounded-xl bg-slate-100 object-contain"
      alt={"Ảnh " + item.area}
      src={photo.data}
    />
  ) : (
    <p>Đang mở ảnh…</p>
  );
}
function Outcome({ x, owner, act }: { x: Review; owner: boolean; act: Act }) {
  const v = x.answer?.verdict ?? x.state;
  const metrics = x.metrics;
  return (
    <article className={card}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="font-semibold">
            {x.building ? x.building + " · " + x.area?.replace(/_/g, " ") : x.name}
          </h3>
          <p className="text-xs text-slate-500">
            {short(x.day)} {x.building && " · " + x.name}
          </p>
        </div>
        <span
          className={
            "rounded-lg px-2 py-1 text-xs font-bold " +
            (["redo", "attention", "failed"].includes(v)
              ? "bg-amber-100 text-amber-900"
              : "bg-teal-50 text-teal-800")
          }
        >
          {names[v] ?? "Chưa có kết quả"}
        </span>
      </div>
      {metrics && (
        <p className="mt-2 text-sm">
          Đã xong đến cuối ngày {metrics.done}/{metrics.due} việc đến hạn · {metrics.urgent} gấp ·{" "}
          {metrics.events.length} mốc ghi nhận
        </p>
      )}
      {x.answer?.note && <p className="mt-2 break-words text-sm leading-relaxed">{x.answer.note}</p>}
      {x.answer?.action && (
        <p className="mt-2 break-words text-sm font-medium text-teal-800">{x.answer.action}</p>
      )}
      {metrics && metrics.events.length > 0 && (
        <p className="mt-2 text-xs text-slate-600">{largestGap(metrics.events)}</p>
      )}
      {metrics && (
        <details className="mt-3 text-sm">
          <summary className="cursor-pointer font-semibold">Xem các mốc trong ngày</summary>
          {metrics.plan.map((p, i) => (
            <p key={i}>
              Kế hoạch lúc {Math.floor(p.minute / 60)} giờ {p.minute % 60} phút · {p.times} lượt
            </p>
          ))}
          {metrics.events.map(([t, k], i) => (
            <div className="flex gap-4 border-b py-2" key={i}>
              <span className="tabular-nums text-slate-500">{t}</span>
              <span>{workTimelineLabels[k] ?? "Thao tác CRM"}</span>
            </div>
          ))}
          {!metrics.events.length && <p className="py-2">Chưa có mốc hoạt động.</p>}
        </details>
      )}
      {x.kind === "photo" && x.image && (
        <div className="mt-3">
          <Photo item={x} />
        </div>
      )}
      {owner && x.state === "failed" && (
        <button className={btn} onClick={() => act({ action: "retry", options: { id: x.id } })}>
          Thử lại
        </button>
      )}
      {!owner && x.kind === "photo" && x.state === "done" && (
        <ManagerPhotoFeedback id={x.id} vote={x.manager_feedback} note={x.manager_note} act={act} />
      )}
      {owner && (x.manager_feedback || x.manager_note) && x.kind === "photo" && x.state === "done" && (
        <div className="my-2 rounded-xl bg-slate-50 p-3 text-sm">
          <strong>Quản lý phản hồi</strong>
          {x.manager_feedback && (x.manager_feedback === "agree" ? " · Đồng ý" : " · AI sai")}
          {x.manager_note && <p className="mt-1 whitespace-pre-wrap break-words">{x.manager_note}</p>}
        </div>
      )}
      {owner && x.kind === "photo" && x.state === "done" && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <button
            className={btn}
            aria-pressed={x.feedback === "agree"}
            onClick={() => act({ action: "agree", options: { id: x.id } })}
          >
            {x.feedback === "agree" ? "✓ Đồng ý" : "Đồng ý"}
          </button>
          <button
            className={btn}
            aria-pressed={x.feedback === "wrong"}
            onClick={() => act({ action: "wrong", options: { id: x.id } })}
          >
            {x.feedback === "wrong" ? "✓ AI sai" : "AI sai"}
          </button>
          {v === "redo" && x.feedback !== "wrong" && (
            <button
              className={primary}
              disabled={!!x.redo}
              onClick={() => act({ action: "redo", options: { id: x.id } })}
            >
              {x.redo ? "Đã tạo việc" : "Tạo việc làm lại"}
            </button>
          )}
        </div>
      )}
    </article>
  );
}

const pageSize = 24;
const photoFilters = [
  ["redo", "Cần làm lại"], ["unclear", "Chưa nhìn rõ"], ["pass", "Đạt"],
  ["pending", "Đang chờ"], ["failed", "Chưa đánh giá được"],
] as const;

function Report({
  tab,
  data,
  act,
  day,
  days,
}: {
  tab: "zalo" | "photo" | "day";
  data: Board;
  act: Act;
  day: string;
  days: number;
}) {
  const [person, setPerson] = useState(""),
    [area, setArea] = useState(""),
    [building, setBuilding] = useState("");
  const [outcome, setOutcome] = useState("");
  const [params] = useSearchParams();
  const [feedback, setFeedback] = useState(() => !data.owner && params.get("feedback") === "none" ? "none" : "");
  const [limit, setLimit] = useState(pageSize);
  const reviews = data.reviews.filter((x) => x.kind === tab);
  const selected = reviews.filter(
    (x) =>
      (!person || x.actor === person) && (!area || x.area === area) && (!building || x.building === building),
  );
  // Đếm trên cả khoảng xem đã lọc theo người và điểm kiểm tra, kể cả ảnh chưa mở.
  const filtered = tab === "photo" ? selected.filter((x) => {
    const status = x.state === "done" ? x.answer?.verdict : x.state === "running" ? "pending" : x.state;
    if (outcome && status !== outcome) return false;
    if (!feedback) return true;
    if (x.state !== "done") return false;
    if (data.owner && feedback === "manager") return !!(x.manager_feedback || x.manager_note);
    const vote = data.owner ? x.feedback : x.manager_feedback;
    return feedback === "none" ? !vote && (data.owner || !x.manager_note) : vote === feedback;
  }) : selected;
  const visible = tab === "photo" ? filtered.slice(0, limit) : filtered;
  const enabled = data.settings[tab === "day" ? "timeline" : tab === "photo" ? "photos" : "zalo"];
  const ownAccount = data.accounts.some((a) => a.mine);
  const drafts = data.suggestions.filter((s) => s.state === "new");
  const canRun = tab === "zalo" ? ownAccount : tab === "photo" ? data.owner : true;
  const runDay = tab === "day" && day === todayVN() ? dayBefore(day) : day;
  const pending = selected.filter((x) => x.state === "running" || x.state === "pending").length;
  const { data: viewer } = useAuth();
  const unread = selected.filter((x) => x.state === "failed" || (x.answer?.unreadable ?? 0) > 0);
  const assessed = selected.filter((x) => x.state === "done");
  const agreed = assessed.filter((x) => x.feedback === "agree").length,
    wrong = assessed.filter((x) => x.feedback === "wrong").length;
  return (
    <div className="space-y-3">
      <section className={card}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-bold">{labels[tab]}</h2>
          {enabled && canRun && (
            <button className={primary} onClick={() => act({ action: tab, options: { day: runDay } })}>
              {tab === "zalo"
                ? "Đọc tin ngay"
                : tab === "day"
                  ? "Đánh giá " + short(runDay)
                  : "Xem ảnh ngày " + short(runDay)}
            </button>
          )}
        </div>
        {!enabled && (
          <p className="mt-2 text-sm text-slate-600">
            {data.owner
              ? "Chưa bật. Mở Cài đặt để chọn dữ liệu cho AI."
              : "Chủ công ty chưa bật tính năng này."}
          </p>
        )}
        {tab === "zalo" && (
          <p className="mt-2 text-sm text-slate-600">
            {ownAccount
              ? "CRM kiểm tra tin riêng của khách khoảng 15 phút một lần, gồm chữ, ảnh, tin thoại và video. Đọc tin ngay dùng ngày đã chọn."
              : "Chưa có nick gán cho bạn."}{" "}
            Chỉ xét phòng đang thuê khớp thẻ tòa và tên gợi nhớ. Chỉ bạn thấy gợi ý của mình. AI không tự gửi
            tin hay tạo việc.
          </p>
        )}
        {tab === "day" && (
          <p className="mt-2 text-sm text-slate-600">
            Dựa trên mốc hoạt động, các việc đến hạn và kế hoạch đã lưu. Khoảng trống chưa đủ chứng minh nhân
            viên nghỉ. Không dùng AI để trừ lương.
          </p>
        )}
        {tab === "photo" && (
          <p className="mt-2 text-sm text-slate-600">
            Nhận xét độc lập với kết quả lượt FULL. Báo AI sai để chủ đối chiếu lại.
          </p>
        )}
        {pending > 0 && (
          <p role="status" className="mt-2 text-sm font-semibold text-teal-700">
            Đang chờ {pending} lượt. Màn hình tự cập nhật.
          </p>
        )}
        {tab === "zalo" && data.owner && (
          <div className="mt-3 flex flex-wrap gap-2 text-xs">
            <strong>{days} ngày</strong>
            {data.stats.map((s) => (
              <span key={s.state + s.reason}>
                {names[s.state]} {s.reason} · {s.n}
              </span>
            ))}
          </div>
        )}
      </section>
      {tab === "zalo" ? (
        <>
          {unread.map((r) => (
            <div
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-amber-50 p-3 text-sm text-amber-950"
              key={r.id}
            >
              <span>
                {short(r.day)} · {r.building ?? r.name} {r.area} ·{" "}
                {r.state === "failed"
                  ? "Chưa đọc được hội thoại"
                  : "Chưa đọc được " + r.answer?.unreadable + "/" + r.answer?.media + " tệp"}
              </span>
              {r.actor === viewer?.id && enabled && (
                <button className={btn} onClick={() => act({ action: "retry_zalo", options: { id: r.id } })}>
                  Đọc lại
                </button>
              )}
            </div>
          ))}
          <h2 className="font-bold">Gợi ý từ Zalo · {drafts.length} đang chờ</h2>
          {!drafts.length && <p className="py-3 text-sm text-slate-600">Chưa có việc mới cần bạn xem.</p>}
          {drafts.length > 0 && (
            <p className="text-sm text-slate-600">
              Bấm Tạo nhanh để thêm việc vào Hôm nay. Bạn cũng có thể{" "}
              <Link className="font-semibold text-teal-800 underline" to="/my-day">
                tự tạo trong Hôm nay
              </Link>{" "}
              rồi xác nhận trên đúng gợi ý.
            </p>
          )}
          {drafts.map((s) => (
            <Suggestion key={s.id} item={s} buildings={data.buildings} act={act} />
          ))}
          {data.suggestions
            .filter((s) => s.state !== "new")
            .map((s) => (
              <p key={s.id} className="break-words border-t py-2 text-sm">
                {names[s.state]} · {s.title}
                {s.state === "resolved" && <ResolutionTimes {...s} />}
              </p>
            ))}
        </>
      ) : (
        <>
          <div className="flex flex-wrap gap-2" onChange={() => setLimit(pageSize)}>
            {data.owner && (
              <select
                className={select}
                aria-label="Lọc theo người"
                value={person}
                onChange={(e) => setPerson(e.target.value)}
              >
                <option value="">Cả đội</option>
                {data.people.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            )}
            {tab === "photo" && (
              <>
                <select
                  className={select}
                  aria-label="Lọc theo toà"
                  value={building}
                  onChange={(e) => setBuilding(e.target.value)}
                >
                  <option value="">Mọi toà</option>
                  {[...new Set(reviews.map((x) => x.building).filter(Boolean))].map((b) => (
                    <option key={b}>{b}</option>
                  ))}
                </select>
                <select
                  className={select}
                  aria-label="Lọc theo khu vực"
                  value={area}
                  onChange={(e) => setArea(e.target.value)}
                >
                  <option value="">Mọi khu vực</option>
                  {[...new Set(reviews.map((x) => x.area).filter(Boolean))].map((a) => (
                    <option key={a}>{a}</option>
                  ))}
                </select>
              </>
            )}
          </div>
          <div className="rounded-xl bg-teal-50 p-3 text-sm leading-relaxed text-teal-950">
            <strong>
              {days} ngày · {assessed.length} {tab === "photo" ? "ảnh" : "lượt"} đã đánh giá
            </strong>
            {tab === "photo" ? (
              <>
                <p>
                  Đạt {assessed.filter((x) => x.answer?.verdict === "pass").length} · Cần làm lại{" "}
                  {assessed.filter((x) => x.answer?.verdict === "redo").length} · Chưa rõ{" "}
                  {assessed.filter((x) => x.answer?.verdict === "unclear").length}
                </p>
                <p>
                  {data.owner ? (
                    <>Chủ đã phản hồi {agreed + wrong}/{assessed.length} ảnh
                      {agreed + wrong > 0 && <> · Đồng ý {agreed} · Báo sai {wrong}</>}</>
                  ) : (
                    <>Bạn đã phản hồi {assessed.filter((x) => x.manager_feedback || x.manager_note).length}/{assessed.length} ảnh</>
                  )}
                </p>
              </>
            ) : (
              <p>
                Đã xong {assessed.reduce((sum, x) => sum + (x.metrics?.done ?? 0), 0)}/
                {assessed.reduce((sum, x) => sum + (x.metrics?.due ?? 0), 0)} việc đến hạn ·{" "}
                {assessed.filter((x) => x.answer?.verdict === "attention").length} lượt cần xem lại ·{" "}
                {assessed.filter((x) => x.answer?.verdict === "insufficient").length} lượt thiếu dữ liệu
              </p>
            )}
          </div>
          {tab === "photo" && (
            <div className="flex flex-wrap items-center gap-2">
              <select aria-label="Lọc theo kết quả AI" className={select} value={outcome}
                onChange={(e) => { setOutcome(e.target.value); setLimit(pageSize); }}>
                <option value="">Mọi kết quả</option>
                {photoFilters.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
              <select aria-label="Lọc theo phản hồi" className={select} value={feedback}
                onChange={(e) => { setFeedback(e.target.value); setLimit(pageSize); }}>
                <option value="">Mọi phản hồi</option>
                <option value="none">Chưa phản hồi</option>
                <option value="agree">Đã đồng ý</option>
                <option value="wrong">Đã báo sai</option>
                {data.owner && <option value="manager">Quản lý đã phản hồi</option>}
              </select>
              <span role="status" className="text-sm text-slate-600">
                Đang hiện {visible.length}/{filtered.length} ảnh
              </span>
            </div>
          )}
          {!filtered.length && (
            <p className="py-3 text-sm text-slate-600">
              {selected.length ? "Không có ảnh khớp bộ lọc." : "Chưa có kết quả trong khoảng này."}
            </p>
          )}
          {visible.map((x) => (
            <Outcome key={x.id} x={x} owner={data.owner} act={act} />
          ))}
          {visible.length < filtered.length && (
            <button type="button" className={btn + " w-full"} onClick={() => setLimit(limit + pageSize)}>
              Xem thêm {Math.min(pageSize, filtered.length - visible.length)} ảnh
            </button>
          )}
        </>
      )}
    </div>
  );
}

export default function WorkAIPage() {
  const { selectedOrganizationId: org } = useOrganization();
  const { data: user } = useAuth();
  if (!org || !user?.id) return <p className="p-4">Chọn công ty để xem đánh giá.</p>;
  return <Workspace key={org + user.id} org={org} actor={user.id} />;
}
function Workspace({ org, actor }: { org: string; actor: string }) {
  const [params, setParams] = useSearchParams();
  const [day, setDay] = useState(todayVN),
    [days, setDays] = useState(7);
  const active = params.get("tab");
  const query = useQuery({
    queryKey: ["work-ai", org, actor, day, days],
    queryFn: async () => boardSchema.parse(await readWorkAI(org, day, days)),
    retry: false,
    refetchInterval: (q) =>
      q.state.data?.reviews.some((r) => r.state === "pending" || r.state === "running")
        ? 20000
        : active === "photo" && day === todayVN() && q.state.data?.settings.photos
          ? 180000
          : !active || active === "zalo"
          ? 300000
          : false,
  });
  const data = query.data;
  const mutation = useWorkAIAction(org);
  const tab =
    active === "settings" && data?.owner
      ? "settings"
      : active === "day" || active === "photo"
        ? active
        : "zalo";
  return (
    <main className="min-h-dvh bg-slate-50 pb-24 text-slate-900">
      <div className="mx-auto max-w-[850px] space-y-4 px-3 py-5 sm:px-6">
        <header className="flex items-center gap-3">
          <Link to="/my-day" aria-label="Về Hôm nay" className={btn}>
            <ArrowLeft size={18} />
          </Link>
          <div className="min-w-0 flex-1">
            <p className="flex items-center gap-1 text-xs font-bold uppercase tracking-wider text-teal-700">
              <Sparkles size={14} /> Hôm nay
            </p>
            <h1 className="text-xl font-bold">Gợi ý và đánh giá</h1>
          </div>
          <button aria-label="Tải lại" className={btn} onClick={() => void query.refetch()}>
            <RefreshCw size={17} />
          </button>
        </header>
        {!data ? (
          <p role="status">{query.isError ? "Chưa mở được đánh giá. Hãy tải lại." : "Đang tải…"}</p>
        ) : (
          <>
            <nav
              aria-label="Nội dung AI"
              className="grid grid-cols-2 gap-1 rounded-2xl bg-slate-200 p-1 sm:flex"
            >
              {Object.entries(tabs)
                .filter(([k]) => k !== "settings" || data.owner)
                .map(([k, v]) => (
                  <button
                    key={k}
                    aria-pressed={tab === k}
                    onClick={() => setParams({ tab: k })}
                    className={
                      "min-h-11 flex-1 rounded-xl px-2 text-sm font-semibold " +
                      (tab === k ? "bg-white text-teal-800 shadow-sm" : "text-slate-600")
                    }
                  >
                    {v}
                  </button>
                ))}
            </nav>
            {tab !== "settings" && (
              <div className="flex flex-wrap items-end gap-2">
                <label className="grid max-w-full gap-1 text-xs text-slate-600">
                  Ngày kết thúc
                  <input
                    type="date"
                    className={select}
                    value={day}
                    max={todayVN()}
                    onChange={(e) => {
                      if (e.target.value && e.target.value <= todayVN()) setDay(e.target.value);
                    }}
                  />
                </label>
                <label className="grid gap-1 text-xs text-slate-600">
                  Khoảng xem
                  <select className={select} value={days} onChange={(e) => setDays(Number(e.target.value))}>
                    {![1, 7, 30, 31].includes(days) && <option value={days}>{days} ngày</option>}
                    <option value={1}>1 ngày</option>
                    <option value={7}>7 ngày</option>
                    <option value={30}>30 ngày</option>
                    <option value={31}>31 ngày</option>
                  </select>
                </label>
                <button className={btn} onClick={() => setDays(Number(day.slice(-2)))}>
                  Từ đầu tháng
                </button>
              </div>
            )}
            {query.isError && <p role="alert">Dữ liệu có thể chưa mới. Hãy tải lại.</p>}
            <fieldset className="min-w-0" disabled={mutation.isPending || query.isError}>
              {tab === "settings" ? (
                <Settings data={data} act={mutation.mutate} />
              ) : (
                <Report key={tab + day + days} tab={tab} data={data} act={mutation.mutate} day={day} days={days} />
              )}
            </fieldset>
          </>
        )}
      </div>
    </main>
  );
}
