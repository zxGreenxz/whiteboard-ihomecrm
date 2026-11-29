import { StatusPill } from "@/components/staff-day/StaffShell";

export function FullInspectionBadge({ age, interval }: { age: number | null; interval: number }) {
  const lateDays = age === null ? null : age - interval;
  const overdue = lateDays !== null && lateDays > 0;
  const detail = lateDays === null ? "chưa có lần đạt" : overdue ? `trễ ${lateDays} ngày` : "hạn hôm nay";
  return <StatusPill tone={overdue || age === null ? "danger" : "warning"}>Bắt buộc FULL · {detail}</StatusPill>;
}
