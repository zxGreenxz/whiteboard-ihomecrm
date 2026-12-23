import WorkAIEntry from "@/components/my-day/WorkAIEntry";
import { QueryRegion } from "@/components/errors/QueryRegion";
import { WorkModal } from "@/components/my-day/WorkForm";
import type { Visit } from "@/components/my-day/DayList";
import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { dayAttendanceView } from "@/lib/taskFeedback";
import { Link, useSearchParams } from "react-router-dom";
import { RequirePermission } from "@/components/auth/RequirePermission";
import { PageSkeleton } from "@/components/loading/PageSkeleton";
import {
  ArrowLeft,
  CalendarClock,
  CheckCircle2,
  ChevronRight,
  Crosshair,
  Flame,
  Route,
  Shield,
  Sun,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import RoutePlannerSheet, {
  MissionVisitHistory,
} from "@/components/my-day/RoutePlannerSheet";
import { useStaffViewer } from "@/hooks/staff-day/useStaffViewer";
import SupervisorDay from "./SupervisorDay";
import { useGpsMyStatus } from "@/hooks/gps-checkin/useGpsCheckin";
import DayBoard from "@/components/my-day/DayBoard";
import { useAuth } from "@/hooks/useAuth";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { v5Copy } from "@/lib/v5Copy";
import {
  applySavedRouteOrder,
  isActiveRouteCandidate,
  fullAction,
  normalizePriorityBucket,
} from "@/lib/v5Routing";
import {
  useSetUiPreference,
  useUiPrefBool,
  useUiPreferences,
} from "@/hooks/useUiPreferences";
import {
  useLeaveWorkdays,
  useMyDaySummary,
  useMyMissions,
  useMyOpenInspections,
} from "@/hooks/useMyDay";
import { LeaveRequestForm } from "@/components/staff-day/LeaveRequestForm";

const InspectionRunner = lazy(
  () => import("@/components/inspections/InspectionRunner"),
);

const fmtVnd = (n: number) => Math.round(n).toLocaleString("vi-VN") + "đ";

const SOURCE_LABEL: Record<string, string> = {
  JOB: "hoàn thành việc",
  FULL: "kiểm tra nhà",
  PAYMENT: "thu tiền + check nhà",
  MANUAL_DEVICE_ISSUE: "duyệt tay (sự cố thiết bị)",
};

export function useBuildingCoords(ids: string[]) {
  return useQuery({
    queryKey: ["v5-building-coords", ids.slice().sort().join(",")],
    enabled: ids.length > 0,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("buildings")
        .select("id, name, latitude, longitude")
        .in("id", ids);
      if (error) throw error;
      const map: Record<
        string,
        { name: string; latitude: number | null; longitude: number | null }
      > = {};
      for (const b of data ?? []) map[b.id] = b;
      return map;
    },
  });
}

const Archive = lazy(() => import("@/pages/TaskManagementPage"));

export default function MyDayPage() {
  const [search, setSearch] = useSearchParams();
  const archive = search.get("phieu") === "1";
  const backToDay = () => {
    const next = new URLSearchParams(search);
    next.delete("job");
    next.delete("phieu");
    setSearch(next, { replace: true });
  };
  // Mở thẳng liên kết phiếu không tải bảng công việc nền. Khi đi từ Hôm nay,
  // giữ lại phần đã nhập và ngày đang xem cho đến khi quay về.
  const [opened, setOpened] = useState(!archive);
  useEffect(() => {
    if (!archive) setOpened(true);
  }, [archive]);
  return (
    <>
      {archive && (
        <RequirePermission module="tasks" fallbackPath="/my-day">
          <Suspense fallback={<PageSkeleton label="danh sách phiếu" />}>
            <Archive onBack={backToDay} />
          </Suspense>
        </RequirePermission>
      )}
      {(!archive || opened) && <MyDayContent archive={archive} />}
    </>
  );
}

function MyDayContent({ archive }: { archive: boolean }) {
  const viewer = useStaffViewer();
  if (viewer.isLoading) return <PageSkeleton label="công việc" />;
  if (viewer.isError) return <button className="m-4 rounded-xl border p-3" onClick={viewer.refetch}>Chưa xác định được vai trò. Thử lại</button>;
  if (viewer.canView) return <SupervisorDay archive={archive} owner={viewer.isOwner} />;
  return <ManagerDay archive={archive} />;
}

// Chỉ quản lý vận hành mới tải ngày công và danh sách kiểm tra của chính mình.
function ManagerDay({ archive }: { archive: boolean }) {
  const { data: authUser } = useAuth();
  const summaryQ = useMyDaySummary();
  const missionsQ = useMyMissions();
  const preferencesQuery = useUiPreferences();
  const { data: uiPreferences } = preferencesQuery;
  const gpsStatus = useGpsMyStatus(false).data;
  const gpsActive =
    !!gpsStatus?.eligible &&
    !!gpsStatus.settings?.enabled &&
    !!gpsStatus.settings.applies;

  const [runner, setRunner] = useState<{
    buildingId: string;
    buildingName: string;
    type: "FULL" | "QUICK";
  } | null>(null);
  const [leaveOpen, setLeaveOpen] = useState(false);
  const [routePlannerOpen, setRoutePlannerOpen] = useState(false);
  // Chủ nhật: mở lại tuyến gợi ý nếu muốn làm tự nguyện
  const [showRouteOnRest, setShowRouteOnRest] = useState(false);

  const s = summaryQ.data;
  // Phiên kiểm tra ĐANG DỞ hôm nay — tắt app/mất mạng vẫn còn, bấm là làm tiếp
  const openSessQ = useMyOpenInspections(s?.today.date, authUser?.id);
  const openSessions = useMemo(() => openSessQ.data ?? [], [openSessQ.data]);
  const missions = useMemo(() => missionsQ.data ?? [], [missionsQ.data]);
  const activeMissions = useMemo(
    () => missions.filter(isActiveRouteCandidate),
    [missions],
  );
  const completedToday = useMemo(
    () =>
      missions.filter(
        (m) =>
          m.checked_today || normalizePriorityBucket(m.priority_bucket) === 4,
      ),
    [missions],
  );
  const [attendanceOpen, showAttendance] = useState(false);
  const coordIds = useMemo(() => {
    const ids = new Set<string>();
    for (const m of missions) ids.add(m.building_id);
    for (const p of s?.pending_checks ?? []) ids.add(p.building_id);
    for (const o of openSessions) ids.add(o.building_id);
    return [...ids];
  }, [missions, s?.pending_checks, openSessions]);
  const coordsQ = useBuildingCoords(coordIds);
  const missionCoords = useMemo(
    () =>
      Object.fromEntries(
        missions.map((mission) => [
          mission.building_id,
          {
            name: mission.building_name,
            latitude: mission.latitude,
            longitude: mission.longitude,
          },
        ]),
      ),
    [missions],
  );

  const dayView = dayAttendanceView(s?.today.status, summaryQ.isError);
  const ticked = dayView === "ticked";
  const leaveToday =
    s?.today.status === "leave_approved" || s?.today.status === "pending_leave";
  // Ngày nghỉ = Chủ nhật hoặc ngày lễ của công ty (dùng ngày VN từ summary, khớp "hôm nay" của hệ thống).
  // Ngày lễ: hôm nay không có trong ngày làm của tháng (vn_workdays — cùng lịch với ngày công chuẩn).
  // Chưa tải được lịch thì chỉ xét Chủ nhật, không chặn ngày làm.
  const workdaysQ = useLeaveWorkdays(s?.today.date ?? "", s?.today.date ?? "");
  const isRestDay = useMemo(() => {
    if (!s?.today.date) return false;
    const [y, m, d] = s.today.date.split("-").map(Number);
    if (new Date(y, m - 1, d).getDay() === 0) return true; // 0 = Chủ nhật
    return !!workdaysQ.data && !workdaysQ.data.includes(s.today.date);
  }, [s?.today.date, workdaysQ.data]);

  // Onboarding "Tôi đã hiểu" (US-6.5): bắt buộc trước khi bật tiền — hiện từ chặng shadow_money.
  const v5Acked = useUiPrefBool("v5_onboarding_ack", false);
  const setPref = useSetUiPreference();
  const needAck =
    !v5Acked && (s?.stage === "shadow_money" || s?.stage === "live");

  const openRunner = (
    m: { building_id: string; building_name: string | null },
    type: "FULL" | "QUICK",
  ) => {
    const active = openSessions.find((item) =>
      item.type === "FULL" && !item.paused && item.building_id !== m.building_id);
    if (type === "FULL" && active && !window.confirm(
      "Chuyển tòa sẽ tạm dừng FULL tại " + (active.building_name ?? "tòa trước") +
      ". Ảnh đã nộp được giữ. Khi quay lại cần kiểm tra đủ 10 phút. Tiếp tục?"
    )) return;
    setRunner({
      buildingId: m.building_id,
      buildingName: m.building_name ?? "toà",
      type,
    });
  };
  // Mỗi tòa một dòng. Phiên dở và kiểm tra sau thu được ưu tiên hơn gợi ý tuyến.
  const visits: Visit[] = [];
  const seen = new Set<string>();
  const sessions = new Set<string>();
  const pushVisit = (visit: Visit) => {
    if (visit.kind) {
      const key = visit.id + ":" + visit.kind;
      if (sessions.has(key)) return;
      sessions.add(key);
    }
    if (seen.has(visit.id)) {
      // Phiên đang dở không che thao tác kiểm nhanh sau thu của cùng tòa.
      const first = visits.find((v) => v.id === visit.id);
      if (first && visit.kind && visit.start && visit.kind !== first.kind) {
        const prior = first.history;
        first.history = (
          <>
            {prior}
            <button
              className="mt-2 rounded-lg bg-emerald-50 p-2 text-emerald-800"
              onClick={visit.start}
            >
              {visit.action} · {visit.detail}
            </button>
          </>
        );
      } else if (first && visit.history) {
        first.history = (
          <>
            {first.history}
            {visit.history}
          </>
        );
      }
      return;
    }
    seen.add(visit.id);
    visits.push(visit);
  };
  const showRoute = !isRestDay || showRouteOnRest;
  const ordered = applySavedRouteOrder(
    activeMissions,
    s?.today.date ?? "",
    uiPreferences?.v5_route_plan,
  );
  // Một nghĩa vụ theo tòa, kể cả khi đang có phiên QUICK sau thu tiền. Chủ nhật và ngày lễ không hiện lượt
  // kiểm tra theo tuyến (trừ khi tự bấm «Xem tuyến»); phiên đang dở và kiểm nhanh sau thu tiền vẫn hiện.
  // Không tự mở phiên hay chạy đồng hồ trước khi người dùng bấm bắt đầu.
  for (const m of showRoute ? ordered : []) {
    const full = fullAction(m);
    if (!full) continue;
    const session = openSessions.find(
      (o) => o.building_id === m.building_id && o.type === "FULL",
    );
    const linked = s?.pending_checks.some(
      (p) => p.building_id === m.building_id,
    );
    pushVisit({
      id: m.building_id,
      kind: "FULL",
      full: { ...full, last: m.last_full_date, name: m.building_name },
      title: "Kiểm tra " + m.building_name,
      detail:
        full.label +
        (session
          ? (session.paused ? " · Tạm dừng" : "") + " · " + session.photos_count + " ảnh"
          : linked
            ? " · Sau thu tiền"
            : ""),
      action: session ? "Làm tiếp" : "Bắt đầu FULL",
      start: () => openRunner(m, "FULL"),
      history: (
        <>
          <p className="pt-2">{m.reason}</p>
          <MissionVisitHistory mission={m} />
          <p>
            Nhịp ghé {m.touch_sla_days} ngày · FULL mỗi {m.full_interval_days}{" "}
            ngày
          </p>
        </>
      ),
    });
  }
  for (const o of openSessions)
    if (!visits.some((v) => v.id === o.building_id && v.full))
      pushVisit({
        id: o.building_id,
        kind: o.type,
        title: "Kiểm tra " + (o.building_name ?? "tòa"),
        detail:
          (o.paused ? "FULL tạm dừng" : o.type === "FULL" ? "Kiểm tra dở" : "Kiểm tra nhanh") +
          " · " +
          o.photos_count +
          " ảnh · tới 23:59",
        action: "Làm tiếp",
        start: () => openRunner(o, o.type),
      });
  for (const p of s?.pending_checks ?? [])
    if (
      !visits.some((v) => v.id === p.building_id && v.full && !v.full.tomorrow)
    )
      pushVisit({
        id: p.building_id,
        kind: "QUICK",
        title: "Kiểm tra " + (p.building_name ?? "tòa"),
        detail: "Sau thu tiền · 3–5 phút",
        action: "Kiểm nhanh",
        start: () => openRunner(p, "QUICK"),
      });
  for (const m of [...(showRoute ? ordered : []), ...completedToday]) {
    if (fullAction(m)) continue;
    const bucket = normalizePriorityBucket(m.priority_bucket);
    const done = m.checked_today || bucket === 4;
    pushVisit({
      id: m.building_id,
      title: "Kiểm tra " + m.building_name,
      detail: done
        ? "Đã ghé hôm nay"
        : bucket === 0
          ? "Đến nhịp FULL"
          : bucket === 1
            ? "Nên ghé hôm nay"
            : m.priority_label === "full_upcoming"
              ? "Ưu tiên FULL · hạn ngày mai"
              : "Sắp đến nhịp",
      action: done ? "Đã ghé" : "Bắt đầu",
      start: done ? undefined : () => openRunner(m, "FULL"),
      history: (
        <>
          <p className="pt-2">{m.reason}</p>
          <MissionVisitHistory mission={m} />
          <p>
            Nhịp ghé {m.touch_sla_days} ngày · FULL mỗi {m.full_interval_days}{" "}
            ngày
          </p>
        </>
      ),
    });
  }
  const status = summaryQ.isLoading
    ? "Đang tải công"
    : dayView === "unavailable" || !s
      ? "Kiểm tra công"
      : dayView === "pending"
        ? "Chờ duyệt phép"
        : ticked
          ? "Đã có công"
          : leaveToday
            ? "Nghỉ phép"
            : isRestDay
              ? "Ngày nghỉ"
              : "Chưa có công";
  return (
    <>
      <div hidden={archive} className="min-h-dvh bg-slate-50">
        <div className="mx-auto max-w-[1080px] px-3 pb-20 pt-3 sm:px-4 sm:pt-5">
          <WorkAIEntry />
          {authUser?.id && (
            <DayBoard
              key={authUser.id}
              restDay={isRestDay || !!leaveToday}
              me={authUser.id}
              myName={
                typeof authUser.user_metadata?.full_name === "string"
                  ? authUser.user_metadata.full_name
                  : undefined
              }
              visits={visits}
              onJobChange={() => {
                void summaryQ.refetch();
                void missionsQ.refetch();
              }}
              header={
                <Link
                  to="/"
                  aria-label="Trang chủ"
                  className="grid h-9 w-6 place-items-center"
                >
                  <ArrowLeft size={19} />
                </Link>
              }
              account={
                <button
                  title={s ? "Còn " + s.leave.left + " ngày phép" : "Xin phép"}
                  className="px-1 py-2 text-xs text-slate-600"
                  onClick={() => setLeaveOpen((v) => !v)}
                >
                  Xin phép
                </button>
              }
              attendance={
                <button
                  className={
                    "inline-flex min-h-9 items-center gap-1 rounded-xl border px-2 text-xs font-medium " +
                    (ticked
                      ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                      : "border-slate-200 bg-white text-slate-700")
                  }
                  onClick={() => showAttendance(true)}
                >
                  {ticked ? (
                    <CheckCircle2 size={15} />
                  ) : (
                    <Sun size={15} className="text-amber-600" />
                  )}
                  {status}
                  <ChevronRight size={13} />
                </button>
              }
              route={
                !!s?.today.date &&
                missions.length > 0 && (
                  <button
                    className="inline-flex min-h-9 items-center gap-1 rounded-xl bg-sky-100/70 px-2 text-xs font-medium text-sky-800"
                    onClick={() =>
                      showRoute
                        ? setRoutePlannerOpen(true)
                        : setShowRouteOnRest(true)
                    }
                  >
                    <Route size={16} />
                    {showRoute ? "Xếp tuyến" : "Xem tuyến"}
                  </button>
                )
              }
              notice={
                <>
                  {missions.some(m => m.priority_label === "full_tomorrow") && (
                    <p className="my-2 rounded-lg bg-blue-50 px-3 py-2 text-xs text-blue-800">
                      FULL đã hẹn ngày mai · {missions.filter(m => m.priority_label === "full_tomorrow").map(m => m.building_name).join(", ")}
                    </p>
                  )}
                  <QueryRegion
                    label="Ngày công, công việc và phiên kiểm tra"
                    skeleton="list"
                    rows={4}
                    queries={[
                      summaryQ,
                      missionsQ,
                      preferencesQuery,
                      ...(s?.today.date && authUser?.id ? [openSessQ] : []),
                      ...(coordIds.length ? [coordsQ] : []),
                    ]}
                  >
                    {/* Onboarding "Tôi đã hiểu" — bắt buộc trước khi bật tiền (US-6.5) */}
                    {needAck && (
                      <div className="mb-3 rounded-2xl border border-sky-200 bg-sky-50 p-4 text-sm shadow-sm">
                        <div className="mb-1 font-semibold">
                          Cách tính lương mới (v5) — 1 phút để hiểu
                        </div>
                        <ul className="mb-2 list-inside list-disc text-xs text-slate-600">
                          <li>
                            Mỗi ngày làm ≥1 việc thật (kiểm tra nhà / thu tiền +
                            check / sửa chữa) = 1 ngày công.
                          </li>
                          <li>
                            Đủ ngày công chuẩn của tháng = trọn phần chuyên cần;
                            đi đều liền mạch = thêm thưởng chuỗi (mốc đã đạt là
                            KHOÁ 🔒).
                          </li>
                          <li>
                            Nghỉ phép có duyệt: chuỗi được bắc cầu, đơn giá ngày
                            tự điều chỉnh — bạn không thiệt.
                          </li>
                          <li>
                            Số hiển thị hằng ngày là TẠM TÍNH; tiền chốt khi
                            khoá sổ cuối tháng.
                          </li>
                        </ul>
                        <Button
                          size="sm"
                          onClick={() => {
                            setPref.mutate({
                              key: "v5_onboarding_ack",
                              value: true,
                            });
                          }}
                        >
                          Tôi đã hiểu
                        </Button>
                      </div>
                    )}

                    {/* Xin nghỉ phép: một hoặc nhiều ngày trong một đơn */}
                    {leaveOpen && s && (
                      <LeaveRequestForm
                        today={s.today.date}
                        left={s.leave.left}
                        disabled={summaryQ.isError}
                        onDone={() => setLeaveOpen(false)}
                      />
                    )}
                  </QueryRegion>
                </>
              }
            />
          )}
          {attendanceOpen && (
            <WorkModal
              title="Ngày công & chuyên cần"
              close={() => showAttendance(false)}
            >
              {/* KHỐI A — trạng thái ngày (xanh/xám, KHÔNG đỏ) */}
              <div
                className={`mb-3 rounded-2xl p-4 shadow-sm ${ticked ? "bg-emerald-600 text-white" : "bg-white"}`}
              >
                {summaryQ.isLoading ? (
                  <div className="h-16 animate-pulse rounded-lg bg-slate-100" />
                ) : dayView === "unavailable" ? (
                  <div role="alert">
                    Chưa tải được trạng thái ngày công hôm nay.{" "}
                    <Button
                      variant="outline"
                      onClick={() => void summaryQ.refetch()}
                    >
                      Tải lại trạng thái
                    </Button>
                  </div>
                ) : dayView === "pending" ? (
                  <div role="status">
                    <div className="font-semibold">
                      Đơn nghỉ hôm nay đang chờ duyệt.
                    </div>
                    <p className="text-sm text-slate-500">
                      Ngày công chưa được xác nhận.
                    </p>
                  </div>
                ) : ticked ? (
                  <div className="flex items-center gap-3">
                    <CheckCircle2 className="h-9 w-9" />
                    <div>
                      <div className="font-semibold">
                        {v5Copy.dayTicked(
                          SOURCE_LABEL[s?.today.tick_source ?? ""] ??
                            s?.today.tick_source ??
                            "",
                        )}
                      </div>
                      <div className="text-sm opacity-90">
                        +{fmtVnd(s?.attend.day_rate ?? 0)} TẠM TÍNH · chuỗi{" "}
                        {s?.streak.current ?? 0} ngày 🔥
                      </div>
                      {isRestDay && (
                        <div className="mt-1.5 text-sm font-medium opacity-95">
                          {v5Copy.restDayThanksWorking}
                        </div>
                      )}
                    </div>
                  </div>
                ) : isRestDay && !leaveToday ? (
                  <div className="flex items-center gap-3">
                    <Sun className="h-9 w-9 text-amber-500" />
                    <div>
                      <div className="font-semibold">{v5Copy.restDayTitle}</div>
                      <div className="text-sm text-slate-500">
                        {v5Copy.restDaySubtitle}
                      </div>
                    </div>
                  </div>
                ) : leaveToday ? (
                  <div className="flex items-center gap-3">
                    <Sun className="h-9 w-9 text-amber-500" />
                    <div>
                      <div className="font-semibold">
                        Hôm nay bạn nghỉ phép — nghỉ ngơi nhé 🌿
                      </div>
                      <div className="text-sm text-slate-500">
                        Chuỗi được bắc cầu, không cần làm gì thêm.
                      </div>
                    </div>
                  </div>
                ) : (
                  <div>
                    <div className="flex items-center gap-3">
                      <Sun className="h-9 w-9 text-amber-500" />
                      <div className="font-semibold">
                        Hôm nay chưa có ngày công. Hãy hoàn thành việc hoặc kiểm
                        tra tòa trong danh sách.
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* KHỐI F — tiến trình tiền + chuỗi (TẠM TÍNH) */}
              {s && (
                <div className="mb-3 rounded-2xl bg-white p-4 shadow-sm">
                  <div className="mb-1 flex items-center justify-between text-sm">
                    <span className="flex items-center gap-2 font-semibold">
                      <CalendarClock className="h-4 w-4 text-emerald-600" />{" "}
                      Chuyên cần tháng này
                    </span>
                    <span className="text-xs text-slate-500">
                      {v5Copy.progressAttend(
                        s.attend.ticked_days,
                        s.attend.n_chuan,
                      )}
                    </span>
                  </div>
                  <div className="h-2.5 overflow-hidden rounded-full bg-slate-100">
                    <div
                      className="h-full rounded-full bg-emerald-500 transition-all"
                      style={{
                        width: `${Math.min(100, (s.attend.ticked_days / Math.max(1, s.attend.n_chuan)) * 100)}%`,
                      }}
                    />
                  </div>
                  <div className="mt-1 text-right text-xs text-slate-500">
                    Đã tích {fmtVnd(s.attend.tam_tinh)} /{" "}
                    {fmtVnd(s.attend.budget)} — leo tiếp! 🚀
                  </div>

                  <div className="mt-3 flex items-center justify-between rounded-xl bg-slate-50 px-3 py-2.5">
                    <span className="flex items-center gap-2 text-sm">
                      <Flame className="h-4 w-4 text-orange-500" />
                      Chuỗi <b>{s.streak.current}</b> ngày
                      {s.streak.next && (
                        <span className="text-xs text-slate-500">
                          · còn {s.streak.next.days_to_go} ngày tới mốc +
                          {Math.round(s.streak.next.delta / 1000)}k
                        </span>
                      )}
                    </span>
                    <span
                      className="flex shrink-0 items-center gap-1 whitespace-nowrap text-xs text-slate-500"
                      title="Khiên: miễn phí · tháng-hoàn-hảo · điểm CN"
                    >
                      <Shield className="h-3.5 w-3.5" />
                      {s.streak.sunday_points_left !== undefined
                        ? `${s.streak.shields_free_left} · ${s.streak.shields_perfect_left ?? 0} · CN ${s.streak.sunday_points_left.toLocaleString("vi-VN")}`
                        : `${s.streak.shields_free_left}+${s.streak.shields_reserve_left}`}
                    </span>
                  </div>
                  {s.streak.banked.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {s.streak.banked.map((b) => (
                        <span
                          key={String(b.milestone)}
                          className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-medium text-amber-800"
                        >
                          🔒{" "}
                          {b.milestone === "full_month"
                            ? "Trọn tháng"
                            : b.top
                              ? `Đỉnh ${b.milestone} — đủ tháng`
                              : `Mốc ${b.milestone}`}{" "}
                          +{Math.round(b.delta / 1000)}k
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              )}

              <p className="text-center text-[11px] text-slate-400">
                Số tiền hiển thị là TẠM TÍNH — chốt khi khoá sổ cuối tháng.
              </p>

              {gpsActive && (
                <Link
                  to="/my-day/diem-danh"
                  className="mt-3 flex items-center gap-2 rounded-xl border p-3 text-xs"
                >
                  <Crosshair size={16} />
                  Điểm danh tự động ·{" "}
                  {gpsStatus?.device ? "Đang bật" : "Chưa cài app"}
                  <ChevronRight size={14} />
                </Link>
              )}
              <div className="h-4" />
            </WorkModal>
          )}
        </div>

        <RoutePlannerSheet
          open={routePlannerOpen}
          onOpenChange={setRoutePlannerOpen}
          missions={missions}
          date={s?.today.date ?? ""}
          onStartInspection={(mission) => {
            setRoutePlannerOpen(false);
            openRunner(mission, "FULL");
          }}
        />

        {runner && (
          <Suspense fallback={null}>
            <InspectionRunner
              open={!!runner}
              onOpenChange={(o) => {
                if (!o) {
                  setRunner(null);
                  openSessQ.refetch();
                }
              }}
              buildingId={runner.buildingId}
              buildingName={runner.buildingName}
              buildingCoords={
                coordsQ.data?.[runner.buildingId] ??
                missionCoords[runner.buildingId] ??
                null
              }
              type={runner.type}
              onDone={() => {
                summaryQ.refetch();
                missionsQ.refetch();
                openSessQ.refetch();
              }}
            />
          </Suspense>
        )}
      </div>
    </>
  );
}
