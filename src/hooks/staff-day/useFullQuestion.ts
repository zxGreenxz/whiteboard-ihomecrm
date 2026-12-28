// Bấm hoàn thành một việc tại toà đang đến hạn FULL (hoặc hạn là ngày làm kế tiếp) thì hỏi «Kiểm tra FULL luôn hay để sau?».
// Chưa chọn thì chưa hoàn thành được. Chỉ hỏi người có toà đó trong tuyến của chính mình.
import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { jobRuleKeys } from "@/hooks/staff-day/useJobRules";
import { useAuth } from "@/hooks/useAuth";
import { useMyMissions, useMyOpenInspections, type Mission, type OpenInspectionSession } from "@/hooks/useMyDay";
import { fullAskReason } from "@/lib/fullInspection";
import type { JobFacts } from "@/lib/jobRules";
import { vnDateOf } from "@/lib/staffDay";

/** Mạng chậm quá chừng này thì cho hoàn thành, không hỏi nữa: câu hỏi chỉ để nhắc, không được giữ việc lại. */
const WAIT_MS = 4000;

/** Một lượt đọc việc: từ lúc mở phiếu, hoặc từ lúc máy chủ báo việc đã sang toà `to`. Bản đọc trước `at` coi là cũ. */
type Visit = { job: string; at: number; to?: string | null };
/**
 * Một lượt hỏi, cho đúng một toà. Việc đổi toà, kể cả đổi rồi quay lại, là lượt mới: tuyến và phiên đang mở đọc riêng theo
 * `id` nên câu trả lời của lượt trước về muộn không lẫn vào được; chưa chọn gì và đồng hồ chạy lại từ đầu.
 * `free`: đã cho qua khi chưa đọc được hạn, số liệu về sau trong cùng lượt không khoá lại. `now`: đã chọn luôn hay để sau.
 */
type Turn = { id: number; building: string | null; free: boolean; now: boolean | null };
let turns = 0;
/** Chỉ sửa đúng lượt `id`: cú bấm của lượt đã qua không chạm lượt mới. */
const change = (id: number | undefined, part: Partial<Turn>) => (turn: Turn | null) =>
  turn && turn.id === id ? { ...turn, ...part } : turn;

export type FullQuestion = {
  /** Số của lượt hỏi đang có hiệu lực; việc đổi toà thì sang số khác. Ảnh chụp trong lượt trước không dùng cho lượt sau. */
  turn: number | undefined;
  /** Toà của việc theo bản vừa đọc hoặc bản sẽ gửi; chưa có thì theo máy chủ vừa báo, rồi tới phiếu trong danh sách. */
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
  /** Máy chủ báo việc đã sang toà khác: đọc lại việc và hỏi lại từ đầu cho toà đó. */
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
  /**
   * Bản đọc mới của việc: chủ có thể vừa đổi toà, hoặc vừa gắn toà cho phiếu chưa có. `on` là có đọc hay không. `sent`: bấm
   * xong sẽ gửi theo chính bản này (việc có bước), nên bản cũ còn trong máy cũng phải hỏi theo toà của nó.
   */
  facts: { data?: JobFacts; dataUpdatedAt: number; errorUpdatedAt: number; on: boolean; sent: boolean },
): FullQuestion {
  const { data: user } = useAuth();
  const client = useQueryClient();
  const today = vnDateOf();
  const jobId = job?.id;
  const [visit, setVisit] = useState<Visit | null>(null);
  useEffect(() => setVisit(open && jobId ? { job: jobId, at: Date.now() } : null), [open, jobId]);
  const current = open && visit?.job === jobId ? visit : null;

  // Đọc hỏng hoặc chưa về thì dùng toà máy chủ vừa báo hoặc toà trên phiếu đang mở; chưa biết loại việc thì vẫn hỏi.
  const place = current && (facts.sent || facts.dataUpdatedAt >= current.at) ? facts.data : undefined;
  const building = (place ? place.building_id : current?.to === undefined ? job?.building_id : current.to) ?? null;

  const [latest, setTurn] = useState<Turn | null>(null);
  useEffect(() => setTurn(current ? { id: ++turns, building, free: false, now: null } : null), [current, building]);
  const turn = current && latest?.building === building ? latest : null;

  const onSite = place?.job_type?.on_site !== false && place?.job_type?.system_key !== "kiem_tra_nha";
  const check = !!turn && !!building && onSite;
  const route = useMyMissions(check, turn?.id);
  const openSessions = useMyOpenInspections(today, check ? user?.id : undefined, turn?.id);
  // Đang đọc lại hoặc đọc lại hỏng thì coi như chưa biết: bản trước đó có thể thiếu phiên vừa mở ở máy khác.
  const sessions = openSessions.isError || openSessions.isFetching ? undefined : openSessions.data;
  // Tuyến của lượt này không đọc được thì tạm dùng tuyến màn Hôm nay đã đọc trong chính hôm nay (nhãn đến hạn đổi theo ngày).
  const saved = useMyMissions(false);
  const rows = check ? route.data ?? (vnDateOf(new Date(saved.dataUpdatedAt)) === today ? saved.data : undefined) : undefined;
  const stop = rows?.find((m) => m.building_id === building);
  const mission = stop?.checked_today ? undefined : stop;
  const reason = mission ? fullAskReason(mission) : null;

  // Đọc được hay hỏng đều tính là xong lượt đọc.
  const placed = !facts.on || (!!current && Math.max(facts.dataUpdatedAt, facts.errorUpdatedAt) >= current.at);
  const read = placed && (!check || !route.isPending) && (!reason || !user || !openSessions.isPending);
  // Đã chọn hoặc đã cho qua thì hết lượt không đợi nữa. Còn lại chỉ đợi lần đọc đầu của lượt, tối đa WAIT_MS: từ đó về sau đọc lại
  // không khoá nút, ảnh đang tải không bị bỏ oan. Việc vừa đổi từ làm từ xa sang làm tại toà thì mới bắt đầu cần hạn, nên đợi lại từ đầu.
  const wait = turn && `${turn.id}:${check}`;
  const [settled, setSettled] = useState<string | null>(null);
  useEffect(() => {
    if (!wait) return;
    if (read) return setSettled(wait);
    const timer = setTimeout(() => setSettled(wait), WAIT_MS);
    return () => clearTimeout(timer);
  }, [wait, read]);
  const waiting = open && !!jobId && !(turn && (turn.free || turn.now !== null || read || settled === wait));
  // Đang đọc lại thì theo bản gần nhất, khỏi chớp câu hỏi với người đang FULL chính toà này.
  const running = openSessions.data?.some((s) => s.building_id === building && s.type === "FULL" && !s.paused);
  const ask = turn && !turn.free && !waiting && mission && reason && !running ? { mission, reason } : null;

  // Chỉ nhớ «đã cho qua» khi chưa đọc được hạn (lỗi hoặc hết giờ). Đọc được rồi thì luôn tính theo bản mới nhất: phiên FULL ở đây
  // vừa tạm dừng, hay hạn vừa đổi, là phải hỏi lại.
  const passed = turn && !turn.free && !waiting && check && !route.data && !reason ? turn.id : undefined;
  useEffect(() => {
    if (passed) setTurn(change(passed, { free: true }));
  }, [passed]);

  const now = (ask && turn?.now) ?? null;
  return {
    turn: turn?.id,
    building,
    stop,
    waiting: waiting && !!current && !!building, // khung hình đầu tiên và việc chưa có toà chỉ khoá nút, chưa hiện chữ
    ask,
    now,
    choose: (value) => setTurn(change(turn?.id, { now: value })),
    moved: (to) => {
      if (!jobId) return;
      // Lượt đọc việc còn đang trên đường là bản trước khi chuyển: bỏ nó rồi đọc lại, nếu không app dùng chung câu trả lời đó.
      const key = { queryKey: jobRuleKeys.facts(jobId) };
      void client.cancelQueries(key);
      void client.invalidateQueries(key);
      setVisit({ job: jobId, at: Date.now(), to });
    },
    locked: waiting || (!!ask && now === null),
    start: (turn?.now && mission) || null,
    sessions,
  };
}
