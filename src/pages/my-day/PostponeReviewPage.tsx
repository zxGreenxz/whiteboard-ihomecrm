import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CalendarDays, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { StaffHeader } from "@/components/staff-day/StaffShell";
import { QueryRegion } from "@/components/errors/QueryRegion";
import { useStaffViewer } from "@/hooks/staff-day/useStaffViewer";
import { useDeferredSend } from "@/hooks/useDeferredSend";
import {
  decideJobPostpone, refreshPostponeQueue, useOwnerPostponeQueue, useWorkSwitches, type DecideArgs,
} from "@/hooks/staff-day/useJobRules";
import { reasonLabel, serverRuleMessage, type PostponeQueueItem } from "@/lib/jobRules";

const day = (v: string | null) => v ? new Date(v).toLocaleDateString("vi-VN", {
  day: "2-digit", month: "2-digit", timeZone: "Asia/Ho_Chi_Minh",
}) : "Chưa có hạn";

function result(row: PostponeQueueItem) {
  if (row.owner_decision === "ACCEPTED") return "Đã chấp nhận";
  if (row.owner_decision === "REJECTED") return "Không chấp nhận";
  if (row.status === "REJECTED") return "Yêu cầu hết hiệu lực";
  return row.review_state === "DONE" ? "Đã xem" : "Chờ bạn chấm";
}

export default function PostponeReviewPage() {
  const { isOwner } = useStaffViewer();
  const { postpone, ready } = useWorkSwitches();
  const query = useOwnerPostponeQueue(isOwner && postpone);
  const qc = useQueryClient();
  const [view, setView] = useState<"pending" | "ai" | "all">("pending");
  const all = view === "all";
  const [sending, setSending] = useState<string[]>([]);
  const { schedule, undo, waiting } = useDeferredSend<DecideArgs>(async (args) => {
    setSending((old) => [...old, args.changeId]);
    try {
      await decideJobPostpone(args);
      toast.success("Đã lưu quyết định.");
    } catch (error) {
      toast.error(serverRuleMessage(error, "Chưa lưu được quyết định. Hãy kiểm tra lại."));
    } finally {
      await refreshPostponeQueue(qc);
      setSending((old) => old.filter((id) => id !== args.changeId));
    }
  });
  const denied = !isOwner || (query.error as { code?: string } | null)?.code === "42501";
  const items = query.data?.items ?? [];
  const pending = [...items.filter((x) => x.review_state === "FOURTH_REQUEST"),
    ...items.filter((x) => x.review_state === "WAITING_REVIEW")];
  const ai = pending.filter((x) => x.ai_verdict === "can_xem" || x.ai_verdict === "khong_hop_ly");
  const rows = all ? items : view === "ai" ? ai : pending;
  return (
    <main className="min-h-dvh bg-slate-50">
      <div className="mx-auto flex max-w-[720px] flex-col gap-3 px-3 pb-20 pt-3 sm:px-4">
        <StaffHeader backTo="/my-day/team" backLabel="Quay lại Cả đội" title="Lý do dời việc" sub="Trong 14 ngày và các yêu cầu còn chờ" />
        {denied ? <p>Chỉ chủ công ty được duyệt lý do dời việc.</p>
          : !postpone ? <p>{ready ? "Công ty chưa bật Dời việc." : "Đang tải cài đặt…"}</p>
          : <QueryRegion label="lý do dời việc" queries={[query]} skeleton="list" rows={3}>
            <div className="flex flex-wrap gap-1 rounded-xl bg-slate-200/70 p-1">
              {(["pending", "ai", "all"] as const).map(v => <button key={v} type="button" aria-pressed={view === v}
                onClick={() => setView(v)} className={"min-h-11 flex-1 rounded-lg px-2 text-sm " + (view === v ? "bg-white font-semibold shadow-sm" : "text-slate-700")}>
                {v === "all" ? `Tất cả · ${items.length}` : v === "ai" ? `AI thấy chưa rõ · ${ai.length}` : `Chờ bạn chấm · ${pending.length}`}
              </button>)}
            </div>
            {!rows.length && <p className="py-8 text-center text-sm text-slate-600">{all ? "Chưa có lần dời nào." : "Không còn lý do nào chờ bạn chấm."}</p>}
            {rows.map((row) => {
              const request = row.review_state === "FOURTH_REQUEST";
              const key = row.change_id;
              const act = (accept: boolean) => schedule(key, { changeId: key, accept });
              return <article key={key} className="space-y-2 rounded-2xl border bg-white p-4 shadow-sm">
                <div className="flex flex-wrap justify-between gap-1 text-sm">
                  <strong>{row.actor_name || "Người nhận việc"}</strong>
                  <span className={request ? "font-semibold text-amber-800" : "text-slate-600"}>
                    {request ? "Xin dời thêm" : "Dời"} lần {row.postpone_no}
                  </span>
                </div>
                <h2 className="break-words font-semibold">{row.job_title || row.job_code || "Việc chưa đặt tên"}</h2>
                <p className="text-sm text-slate-600">{[row.building_name, row.room_name].filter(Boolean).join(" · ")}</p>
                <p className="flex items-center gap-2 text-sm"><CalendarDays size={16} aria-hidden />{day(row.old_deadline)} → {day(row.new_deadline)}</p>
                <div className="rounded-lg bg-slate-50 p-3 text-sm">
                  <strong>{reasonLabel(row.reason_group) || "Lý do"}</strong>
                  <p className="whitespace-pre-wrap break-words">{row.reason_text}</p>
                </div>
                {row.ai_verdict && <p className="rounded-lg bg-teal-50 p-3 text-sm">
                  AI · {row.ai_verdict === "hop_ly" ? "Hợp lý" : row.ai_verdict === "can_xem" ? "Cần xem" : "Không hợp lý"} · {row.ai_note}
                </p>}
                {waiting.includes(key) ? <div className="flex items-center justify-between text-sm" role="status">
                  Sẽ gửi sau 5 giây
                  <button className="flex min-h-11 items-center gap-1 px-2 font-semibold text-blue-700" onClick={() => undo(key)}><Undo2 size={16}/>Hoàn tác</button>
                </div> : sending.includes(key) ? <p role="status">Đang lưu…</p>
                  : all ? <p className="text-sm">{result(row)}</p>
                  : <>
                    <p className="text-xs text-slate-600">{request ? "Chỉ đổi hạn khi bạn cho dời thêm." : "Chấm lý do sẽ giữ nguyên hạn đã dời."}</p>
                    <div className="grid grid-cols-2 gap-2 text-sm font-semibold">
                      <button className="min-h-11 rounded-xl border border-rose-200 text-rose-700" onClick={() => act(false)}>{request ? "Không cho" : "Không chấp nhận"}</button>
                      <button className="min-h-11 rounded-xl bg-blue-700 text-white" onClick={() => act(true)}>{request ? "Cho dời thêm" : "Chấp nhận"}</button>
                    </div>
                  </>}
              </article>;
            })}
          </QueryRegion>}
      </div>
    </main>
  );
}
