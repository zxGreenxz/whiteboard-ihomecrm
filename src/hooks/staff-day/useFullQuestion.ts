// Bấm hoàn thành một việc tại toà đang đến hạn FULL (hoặc hạn là ngày làm kế tiếp) thì hỏi «Kiểm tra FULL luôn hay để sau?».
// Chưa chọn thì chưa hoàn thành được. Chỉ hỏi người có toà đó trong tuyến của chính mình.
import { useEffect, useState } from "react";
import { useAuth } from "@/hooks/useAuth";
import { useMyMissions, useMyOpenInspections, type Mission, type OpenInspectionSession } from "@/hooks/useMyDay";
import { fullAskReason, routeReadOn } from "@/lib/fullInspection";
import type { JobFacts } from "@/lib/jobRules";
import { vnDateOf } from "@/lib/staffDay";

/** Mạng chậm quá chừng này thì cho hoàn thành, không hỏi nữa: câu hỏi chỉ để nhắc, không được giữ việc lại. */
const WAIT_MS = 4000;

type Read = { dataUpdatedAt: number; errorUpdatedAt: number };
/** Một lần mở phiếu hoàn thành. `free` là toà đã được cho qua: số liệu về sau đó không khoá lại nữa. */
type Visit = { job: string; at: number; late: boolean; free: string | null; choice: { building: string; now: boolean } | null };

export type FullQuestion = {
  /** Đang đọc toà của việc và hạn FULL. */
  waiting: boolean;
  /** Toà phải hỏi; null là không cần hỏi. */
  ask: { mission: Mission; reason: string } | null;
  /** Đã chọn «luôn» (true), «để sau» (false) hay chưa chọn. */
  now: boolean | null;
  choose: (now: boolean) => void;
  /** Chưa được hoàn thành việc: đang đọc, hoặc chưa chọn. */
  locked: boolean;
  /** Đã chọn «luôn» và toà vẫn chưa FULL hôm nay. */
  start: Mission | null;
  sessions: readonly OpenInspectionSession[];
};

export function useFullQuestion(
  job: { id: string; building_id?: string | null } | null,
  open: boolean,
  /** Bản đọc mới của việc: chủ có thể vừa đổi toà. `on` là có đọc hay không. */
  facts: Read & { data?: JobFacts; on: boolean },
): FullQuestion {
  const { data: user } = useAuth();
  const [visit, setVisit] = useState<Visit | null>(null);
  const jobId = job?.id;
  useEffect(() => {
    if (!open || !jobId) return setVisit(null);
    setVisit({ job: jobId, at: Date.now(), late: false, free: null, choice: null });
    const timer = setTimeout(() => setVisit((v) => v && { ...v, late: true }), WAIT_MS);
    return () => clearTimeout(timer);
  }, [open, jobId]);
  const current = open && visit?.job === jobId ? visit : null;
  const settled = (read: Read) => !!current && Math.max(read.dataUpdatedAt, read.errorUpdatedAt) >= current.at;

  // Đọc hỏng hoặc quá giờ thì dùng toà trên phiếu đang mở; chưa biết loại việc thì vẫn hỏi.
  const place = current && facts.dataUpdatedAt >= current.at ? facts.data : undefined;
  const building = (place ? place.building_id : job?.building_id) ?? null;
  const onSite = place?.job_type?.on_site !== false && place?.job_type?.system_key !== "kiem_tra_nha";
  const needRoute = open && !!building && onSite;

  const today = vnDateOf();
  const route = useMyMissions(needRoute);
  // Tuyến đọc từ hôm qua còn nằm trong bộ nhớ máy thì chưa dùng: nhãn đến hạn đổi theo ngày.
  const rows = route.data && (routeReadOn(route.data, today) || (current && route.dataUpdatedAt >= current.at)) ? route.data : undefined;
  const mission = needRoute ? rows?.find((m) => m.building_id === building && !m.checked_today) : undefined;
  const reason = mission ? fullAskReason(mission) : null;
  const sessions = useMyOpenInspections(today, reason ? user?.id : undefined);

  const read = (!facts.on || settled(facts)) && (!needRoute || !!rows || settled(route)) && (!reason || !user || !sessions.isPending);
  const waiting = open && !!jobId && (!current || (!current.late && !read));
  const running = sessions.data?.some((s) => s.building_id === building && s.type === "FULL" && !s.paused);
  const ask = !waiting && mission && reason && !running && current?.free !== building ? { mission, reason } : null;

  const passed = !!current && !waiting && !ask && !!building && current.free !== building;
  useEffect(() => {
    if (passed) setVisit((v) => v && { ...v, free: building });
  }, [passed, building]);

  const choice = current?.choice;
  const now = ask && choice?.building === building ? choice.now : null;
  return {
    waiting: waiting && !!current, // khung hình đầu tiên chỉ khoá nút, chưa hiện chữ
    ask,
    now,
    choose: (value) => setVisit((v) => v && building ? { ...v, choice: { building, now: value } } : v),
    locked: waiting || (!!ask && now === null),
    start: (choice?.now && route.data?.find((m) => m.building_id === choice.building && !m.checked_today)) || null,
    sessions: sessions.data ?? [],
  };
}
