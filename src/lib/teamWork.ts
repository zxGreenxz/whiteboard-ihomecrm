import { isOverdue, type WorkRow } from "./dayWork";
import type { StaffRouteItem } from "./staffDay";
import { fullAction } from "./v5Routing";

export function selectedWorkDate(input: string | null, today: string) {
  if (!input || !/^\d{4}-\d{2}-\d{2}$/.test(input)) return today;
  const date = new Date(input + "T12:00:00Z");
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(input)
    ? input
    : today;
}

export function workLink(userId?: string, day?: string, exchange = false) {
  const search = new URLSearchParams();
  if (userId) search.set("ke-hoach", userId);
  if (day) search.set("ngay", day);
  if (exchange) search.set("giao", "1");
  return "/my-day" + (search.size ? "?" + search.toString() : "");
}

export function journeyLink(userId: string, day: string, exchange = false) {
  const search = new URLSearchParams({ ngay: day });
  if (exchange) search.set("giao", "1");
  return "/my-day/nguoi/" + userId + "/hanh-trinh?" + search.toString();
}

/** Việc người đó còn dở ở toà không nằm trong FULL bắt buộc hôm nay: hiện cả khi toà chưa đến hạn, ngày nghỉ, hoặc người khác vừa FULL xong toà. */
export function openVisit(item: StaffRouteItem): string | undefined {
  if (fullAction(item)) return;
  return item.full_open ? "FULL đang làm dở" : item.quick_due ? "Kiểm nhanh sau thu tiền" : undefined;
}

// Cùng quy tắc với Hôm nay. Một dấu GPS, phiếu xong hoặc kiểm nhanh không thay cho FULL.
export function workVisits(items: readonly StaffRouteItem[], sunday: boolean) {
  return items.flatMap((item) => {
    const full = fullAction(item);
    const open = openVisit(item);
    const done = item.priority_bucket === 4 && !open;
    if (
      !done &&
      !full &&
      !open &&
      (sunday || item.priority_bucket < 0 || item.priority_bucket > 2)
    )
      return [];
    const detail =
      full?.label ??
      open ??
      (done
        ? "Đã kiểm tra FULL"
        : item.priority_bucket === 0
          ? "Đến hạn FULL"
          : item.priority_bucket === 1
            ? "Nên ghé hôm nay"
            : "Sắp đến nhịp");
    return [
      {
        id: item.building_id,
        title: "Kiểm tra " + item.building_name,
        detail,
        done,
        reason: item.reason,
        action: done ? "Đã xử lý" : "Đang làm",
        full: full && { ...full, last: null, name: item.building_name },
      },
    ];
  });
}

export function workProgress(
  rows: readonly WorkRow[],
  visits: readonly { done?: boolean; start?: () => void }[],
  today: string,
  minute: number,
) {
  const active = rows.filter((row) => row.item?.state !== "cancelled");
  const finished =
    active.filter((row) => row.finished).length +
    visits.filter((visit) => visit.done ?? !visit.start).length;
  const total = active.length + visits.length;
  const due = active.filter((row) => isOverdue(row, today, minute)).length;
  return {
    total,
    finished,
    remaining: total - finished,
    due,
    cancelled: rows.length - active.length,
  };
}
