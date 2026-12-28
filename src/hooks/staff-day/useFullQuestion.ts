// Bấm hoàn thành một việc tại toà đang đến hạn FULL (hoặc hạn là ngày làm kế tiếp) thì hỏi «Kiểm tra FULL luôn hay để sau?».
// Chưa chọn thì chưa hoàn thành được. Chỉ hỏi người có toà đó trong tuyến của chính mình.
import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/hooks/useAuth";
import { useMyMissions, useMyOpenInspections, type Mission, type OpenInspectionSession } from "@/hooks/useMyDay";
import { fullAskReason } from "@/lib/fullInspection";
import type { JobFacts } from "@/lib/jobRules";
import { vnDateOf } from "@/lib/staffDay";

/** Mạng chậm quá chừng này thì cho hoàn thành, không hỏi nữa: câu hỏi chỉ để nhắc, không được giữ việc lại. Tính riêng cho từng toà. */
const WAIT_MS = 4000;

type Read = { dataUpdatedAt: number; errorUpdatedAt: number };
/** Một lượt hỏi: từ lúc mở phiếu, hoặc từ lúc máy chủ báo việc đã sang toà khác (`to`). Số liệu đọc trước `at` coi là cũ.
 *  `free` là toà đã được cho qua: số liệu về sau đó không khoá lại nữa. */
type Visit = { job: string; at: number; to?: string | null; free: string | null; choice: { building: string; now: boolean } | null };
const begin = (job: string, to?: string | null): Visit => ({ job, at: Date.now(), to, free: null, choice: null });

export type FullQuestion = {
  /** Toà của việc theo bản vừa đọc; chưa đọc được thì theo máy chủ vừa báo, rồi tới phiếu trong danh sách. */
  building: string | null;
  /** Dòng tuyến của toà đó, để lấy toạ độ khi việc đã rời toà trên phiếu. */
  stop: Mission | undefined;
  /** Đang đọc toà của việc và hạn FULL. */
  waiting: boolean;
  /** Toà phải hỏi; null là không cần hỏi. */
  ask: { mission: Mission; reason: string } | null;
  /** Đã chọn «luôn» (true), «để sau» (false) hay chưa chọn. */
  now: boolean | null;
  choose: (now: boolean) => void;
  /** Máy chủ báo việc đã sang toà khác: đọc lại hết và hỏi lại từ đầu cho toà đó. */
  moved: (building: string | null) => void;
  /** Chưa được hoàn thành việc: đang đọc, hoặc chưa chọn. */
  locked: boolean;
  /** Đã chọn «luôn» ở đúng toà của việc và toà vẫn chưa FULL hôm nay. */
  start: Mission | null;
  /** Phiên kiểm tra đang mở của người này; undefined là chưa đọc được. */
  sessions: readonly OpenInspectionSession[] | undefined;
};

export function useFullQuestion(
  job: { id: string; building_id?: string | null } | null,
  open: boolean,
  /** Bản đọc mới của việc: chủ có thể vừa đổi toà, hoặc vừa gắn toà cho phiếu chưa có. `on` là có đọc hay không. */
  facts: Read & { data?: JobFacts; on: boolean },
): FullQuestion {
  const { data: user } = useAuth();
  const client = useQueryClient();
  const [visit, setVisit] = useState<Visit | null>(null);
  const jobId = job?.id;
  useEffect(() => setVisit(open && jobId ? begin(jobId) : null), [open, jobId]);
  const current = open && visit?.job === jobId ? visit : null;
  // Chỉ quyết theo lượt đọc xong SAU lúc mở phiếu (được hay hỏng đều tính là xong). Số còn trong bộ nhớ máy có thể cũ: chủ
  // vừa đổi toà của việc, vừa khai ngày nghỉ, hay phiên FULL vừa tạm dừng.
  const settled = (read: Read) => !!current && Math.max(read.dataUpdatedAt, read.errorUpdatedAt) >= current.at;
  const fresh = <T,>(read: Read & { data?: T }) => (current && read.dataUpdatedAt >= current.at ? read.data : undefined);

  // Đọc hỏng hoặc quá giờ thì dùng toà máy chủ vừa báo hoặc toà trên phiếu đang mở; chưa biết loại việc thì vẫn hỏi.
  const place = fresh(facts);
  const building = (place ? place.building_id : current?.to === undefined ? job?.building_id : current.to) ?? null;
  const onSite = place?.job_type?.on_site !== false && place?.job_type?.system_key !== "kiem_tra_nha";
  const check = open && !!building && onSite;

  const today = vnDateOf();
  const route = useMyMissions(check, 0);
  const openSessions = useMyOpenInspections(today, check ? user?.id : undefined, 0);
  // Đang đọc lại hoặc đọc lại hỏng thì coi như chưa biết: bản trước đó có thể thiếu phiên vừa mở ở máy khác.
  const sessions = openSessions.isError || openSessions.isFetching ? undefined : fresh(openSessions);
  // Tuyến mới không đọc được thì tạm dùng tuyến máy đã đọc trong chính hôm nay (nhãn đến hạn đổi theo ngày).
  const rows = check ? fresh(route) ?? (vnDateOf(new Date(route.dataUpdatedAt)) === today ? route.data : undefined) : undefined;
  const stop = rows?.find((m) => m.building_id === building);
  const mission = stop?.checked_today ? undefined : stop;
  const reason = mission ? fullAskReason(mission) : null;

  // Việc vừa có toà hoặc vừa sang toà khác thì đồng hồ chạy lại: phiếu mở đã lâu không có nghĩa là toà mới đã được đợi.
  const clock = current && `${current.at} ${building}`;
  const [expired, setExpired] = useState<string | null>(null);
  useEffect(() => {
    if (!clock) return;
    const timer = setTimeout(() => setExpired(clock), WAIT_MS);
    return () => clearTimeout(timer);
  }, [clock]);

  const read = (!facts.on || settled(facts)) && (!check || settled(route)) && (!reason || !user || settled(openSessions));
  const waiting = open && !!jobId && (!clock || (expired !== clock && !read));
  const running = sessions?.some((s) => s.building_id === building && s.type === "FULL" && !s.paused);
  const ask = !waiting && mission && reason && !running && current?.free !== building ? { mission, reason } : null;

  const passed = !!current && !waiting && !ask && !!building && current.free !== building;
  useEffect(() => {
    if (passed) setVisit((v) => v && { ...v, free: building });
  }, [passed, building]);

  const choice = current?.choice?.building === building ? current?.choice : null;
  const now = ask && choice ? choice.now : null;
  return {
    building,
    stop,
    waiting: waiting && !!current && !!building, // khung hình đầu tiên và việc chưa có toà chỉ khoá nút, chưa hiện chữ
    ask,
    now,
    choose: (value) => setVisit((v) => v && building ? { ...v, choice: { building, now: value } } : v),
    moved: (to) => {
      setVisit((v) => v && begin(v.job, to));
      for (const key of ["job-rule-facts", "v5-my-missions", "v5-open-inspections"]) void client.invalidateQueries({ queryKey: [key] });
    },
    locked: waiting || (!!ask && now === null),
    start: (choice?.now && mission) || null,
    sessions,
  };
}
