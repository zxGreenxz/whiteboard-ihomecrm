// Khối «Cần bạn xem» trên Cả đội (/my-day/team): chỉ chủ công ty thấy, ẩn khi không có gì chờ quyết.
// Đợt 1 có một loại mục: việc máy đang giữ (người nhận nghỉ phép / toà chưa có người phụ trách) — bấm vào mở màn
// /my-day/nghi-phep. Lỗi đọc thì báo lỗi, không giả là «không có gì».
import { AlertCircle, ChevronRight, PauseCircle, UserX } from "lucide-react";
import { useOwnerPostponeQueue, useWorkSwitches } from "@/hooks/staff-day/useJobRules";
import { Link } from "react-router-dom";
import { QueryRegion } from "@/components/errors/QueryRegion";
import { useOwnerReviewQueue } from "@/hooks/staff-day/useOwnerReviewQueue";
import { groupHeldJobs, heldGroupLine, heldPageLink, UNASSIGNED_KEY } from "@/lib/heldJobs";

export function OwnerReviewCard({ isOwner }: { isOwner: boolean }) {
  const query = useOwnerReviewQueue(isOwner);
  const { postpone } = useWorkSwitches();
  const review = useOwnerPostponeQueue(isOwner && postpone);
  if (!isOwner) return null;
  // Không phải chủ của công ty đang chọn (chủ ở công ty khác): máy chủ từ chối ⇒ không hiện khối.
  if ((query.error as { code?: string } | null)?.code === "42501") return null;
  const groups = groupHeldJobs(query.data?.held_jobs ?? []);
  const showQueue = postpone && (review.error as { code?: string } | null)?.code !== "42501";
  const items = showQueue ? review.data?.items ?? [] : [];
  const requests = items.filter((row) => row.review_state === "FOURTH_REQUEST").length;
  const reasons = items.filter((row) => row.review_state === "WAITING_REVIEW").length;
  if (!query.isError && !(showQueue && review.isError) && !groups.length && !requests && !reasons) return null;
  const total = groups.reduce((n, g) => n + g.jobs.length, requests + reasons);
  return (
    <QueryRegion label="mục cần bạn xem" queries={showQueue ? [query, review] : [query]} skeleton="none">
      {total > 0 ? (
        <section
          aria-label="Cần bạn xem"
          className="flex flex-col gap-1.5 rounded-2xl border border-amber-300 bg-white p-3 shadow-sm"
        >
          <div className="flex items-center gap-2 px-0.5 pb-1 text-[15px] font-bold">
            <AlertCircle className="h-[18px] w-[18px] text-amber-800" aria-hidden="true" />
            <h2>Cần bạn xem</h2>
            <span className="ml-auto rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-xs font-semibold text-amber-800">
              {total}
            </span>
          </div>
          {requests + reasons > 0 && (
            <Link to="/my-day/ly-do-doi" className="flex min-h-14 items-center justify-between rounded-xl bg-amber-50 p-3 text-sm font-semibold text-amber-950">
              <span>{[requests ? `Xin dời thêm · ${requests}` : "", reasons ? `Lý do dời chờ chấm · ${reasons}` : ""].filter(Boolean).join("  /  ")}</span>
              <ChevronRight size={18} aria-hidden />
            </Link>
          )}
          {groups.map((group) => {
            const line = heldGroupLine(group);
            const Icon = group.key === UNASSIGNED_KEY ? UserX : PauseCircle;
            return (
              <Link
                key={group.key}
                to={heldPageLink(group.key)}
                className="flex min-h-[52px] items-center gap-2.5 rounded-xl bg-slate-50 px-2.5 py-2 hover:bg-slate-100"
              >
                <span
                  className={
                    "flex h-8 w-8 shrink-0 items-center justify-center rounded-full " +
                    (group.key === UNASSIGNED_KEY ? "bg-amber-100 text-amber-800" : "bg-sky-100 text-sky-700")
                  }
                >
                  <Icon className="h-4 w-4" aria-hidden="true" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold">{line.title}</span>
                  <span className="block text-xs text-muted-foreground">{line.sub}</span>
                </span>
                <ChevronRight className="h-[18px] w-[18px] shrink-0 text-slate-500" aria-hidden="true" />
              </Link>
            );
          })}
        </section>
      ) : null}
    </QueryRegion>
  );
}
