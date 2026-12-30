import { useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, ChevronLeft, ChevronRight, Info, X } from "lucide-react";
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { ProfitCheckDetail, type FeeActionsFor } from "@/components/reports/ProfitReportChecks";
import type { ProfitRoomPanel } from "@/components/reports/ProfitRoomReview";
import ProfitCommissionChecks from "@/components/reports/ProfitCommissionChecks";
import { PostLockList } from "@/components/reports/ProfitPostLockNotice";
import { useProfitCommissionChecks, type ProfitCommissionScope } from "@/hooks/useProfitCommissionChecks";
import { POST_LOCK_HOW_TO_ADD, type PostLockVoucher } from "@/lib/profitPostLock";
import type { ProfitReportChecksResult, RoomNotesSummary } from "@/lib/profitReportChecks";
import {
  buildMobileProfitAlerts,
  commissionAlertCounts,
  type CommissionAlertState,
  type MobileAlertDetail,
  type MobileAlertGroup,
  type MobileAlertItem,
  type MobileAlertsInput,
} from "@/lib/profitMobileAlerts";
import { cn } from "@/lib/utils";

// =============================================================================
// Báo cáo Lợi Nhuận điện thoại (tab BC Thu Chi): MỘT dải cảnh báo dưới thẻ tổng thay cho các thẻ chip,
// thẻ hoa hồng, thẻ phát sinh sau chốt xếp chồng (chủ yêu cầu 05/12/2026). Chạm dải mở tấm liệt kê mọi
// mục theo 3 nhóm; chạm một mục có chi tiết thì mở đúng bảng chi tiết sẵn có của bộ dò đó.
// Gom mục / chọn màu: src/lib/profitMobileAlerts.ts.
// =============================================================================

export interface ProfitAlertsMobileProps {
  roomReview?: ProfitRoomPanel;
  monthLabel: string;
  checks: ProfitReportChecksResult | null | undefined;
  roomSummary: RoomNotesSummary | null | undefined;
  postLock: { entries: readonly PostLockVoucher[]; count: number; income: number; expense: number; isError: boolean };
  commissionScope: ProfitCommissionScope;
  pending: { count: number; income: number; expense: number };
  verifyState: MobileAlertsInput["verifyState"];
  /** Mở thanh kiểm chứng cả khi lệch và khi chưa tải được nguồn đối chiếu. */
  onOpenVerify: () => void;
  actionsFor?: FeeActionsFor;
  pageLoading: boolean;
  /** Bộ dò không chạy được vì lỗi tải dữ liệu (vd "chi cố định"). */
  unchecked: MobileAlertsInput["unchecked"];
  fmt: (n: number) => string;
}

const GROUPS: { key: MobileAlertGroup; title: string; dot: string }[] = [
  { key: "skew", title: "Cần kiểm chứng", dot: "bg-[#d6453f]" },
  { key: "todo", title: "Nên đối chiếu", dot: "bg-[#e0911f]" },
  { key: "info", title: "Để biết", dot: "bg-[#b5ae9f]" },
];

const BAR_TONE = {
  red: "border-[#f5c6c0] bg-[#fdecea] text-[#8f2a24]",
  amber: "border-[#f6d6a8] bg-[#fff4e5] text-[#8a4a06]",
  neutral: "border-[#e7e3da] bg-white text-[#514c42]",
} as const;

function useCommissionAlertState(scope: ProfitCommissionScope): CommissionAlertState {
  const query = useProfitCommissionChecks(scope);
  if (scope.enabled === false || !scope.organizationId || scope.buildingIds.length === 0) return { status: "off" };
  if (query.isError) return { status: "error" };
  // Hook tắt (chưa có người dùng) thì không treo "đang kiểm tra" mãi.
  if (query.isPending && query.fetchStatus === "idle") return { status: "off" };
  if (query.isPending || !query.data) return { status: "pending" };
  return commissionAlertCounts(query.data);
}

export default function ProfitAlertsMobile(props: ProfitAlertsMobileProps) {
  const { monthLabel, checks, roomSummary, postLock, commissionScope, pending, verifyState, onOpenVerify, actionsFor, pageLoading, unchecked, fmt } = props;
  const commission = useCommissionAlertState(commissionScope);
  // Thuần và rẻ (vài chục phép so) — tính lại mỗi lần vẽ.
  const alerts = buildMobileProfitAlerts({
    checks, room: roomSummary, commission, pending, verifyState, pageLoading: pageLoading || !!props.roomReview?.loading, unchecked, fmt,
    roomItems: props.roomReview?.groups.map(({ key, tone, title, hint }) => ({
      key, title, sub: hint, group: tone === "warn" ? "todo" : "info", detail: key, counted: true, value: null,
    })),
    postLock: { count: postLock.count, income: postLock.income, expense: postLock.expense, isError: postLock.isError },
  });
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<MobileAlertDetail>(null);
  const room = props.roomReview?.groups.find(group => group.key === view);

  // Việc mở hộp khác (form phiếu chi, thanh kiểm chứng) chạy SAU khi tấm đóng hẳn (onCloseAutoFocus) — tránh hai
  // hộp Radix chồng nhau lúc tấm còn chạy hiệu ứng đóng và tấm trả focus về dải đè lên form vừa mở.
  const afterClose = useRef<(() => void) | null>(null);
  const close = (then?: () => void) => { afterClose.current = then ?? null; setOpen(false); setView(null); };
  const pick = (it: MobileAlertItem) => {
    if (it.detail === "verify") { close(onOpenVerify); return; }
    setView(it.detail);
  };

  const { bar } = alerts;
  if (bar.kind === "none") return null;
  if (bar.kind === "checking") {
    return (
      <div role="status" data-testid="profit-alert-bar"
        className="flex min-h-11 shrink-0 items-center gap-2 rounded-[13px] border border-[#e7e3da] bg-white px-3 text-[13px] font-semibold text-[#6b6559]">
        <Info className="h-[18px] w-[18px] shrink-0" aria-hidden />
        {bar.text}
      </div>
    );
  }

  const tone = bar.kind === "ok" ? "neutral" : bar.tone;
  const Icon = bar.kind === "ok" ? CheckCircle2 : bar.tone === "neutral" ? Info : AlertTriangle;
  const groups = GROUPS.map((g) => ({ ...g, items: alerts.items.filter((it) => it.group === g.key) })).filter((g) => g.items.length > 0);

  return (
    <Sheet open={open} onOpenChange={(v) => (v ? setOpen(true) : close())}>
      {/* SheetTrigger: Radix tự gắn aria-expanded/aria-haspopup và trả focus về dải khi tấm đóng. */}
      <SheetTrigger asChild>
        <button type="button" data-testid="profit-alert-bar"
          className={cn("flex min-h-11 w-full shrink-0 items-center gap-2 rounded-[13px] border py-1.5 pl-3 pr-2 text-left text-[13px] active:opacity-80",
            bar.kind === "ok" ? "font-semibold" : "font-bold", BAR_TONE[tone])}>
          <Icon className="h-[18px] w-[18px] shrink-0" aria-hidden />
          <span className="min-w-0 truncate">{bar.kind === "ok" ? bar.text : bar.lead}</span>
          {bar.kind === "alerts" && bar.rest && <span className="min-w-0 truncate font-medium text-[#514c42]">· {bar.rest}</span>}
          <span className="ml-auto inline-flex shrink-0 items-center text-[12.5px]">
            Xem<ChevronRight className="h-4 w-4" aria-hidden />
          </span>
        </button>
      </SheetTrigger>
      <SheetContent side="bottom" data-testid="profit-alert-sheet"
        onCloseAutoFocus={(e) => {
          const then = afterClose.current;
          if (!then) return;
          afterClose.current = null;
          e.preventDefault();
          then();
        }}
        className="flex max-h-[88dvh] flex-col gap-0 rounded-t-3xl p-0 pb-[env(safe-area-inset-bottom)] [&>button.absolute]:hidden">
        <div aria-hidden className="grid flex-none place-items-center pt-2"><span className="h-1.5 w-10 rounded-full bg-muted-foreground/25" /></div>
        <SheetHeader className="flex-none flex-row items-center gap-2 space-y-0 px-4 pb-2 pt-2 text-left">
          {view && (
            <button type="button" aria-label="Về danh sách cảnh báo" onClick={() => setView(null)}
              className="grid h-11 w-11 shrink-0 place-items-center rounded-xl border border-[#e7e3da] bg-[#faf8f4] text-[#514c42]">
              <ChevronLeft className="h-5 w-5" />
            </button>
          )}
          <div className="min-w-0 flex-1">
            <SheetTitle className="text-[17px] font-bold">Cảnh báo tháng {monthLabel}</SheetTitle>
            <SheetDescription className="text-[12px]">
              {view ? "Chạm ‹ để về danh sách" : `${alerts.items.length} mục · chạm một mục để xem chi tiết`}
            </SheetDescription>
          </div>
          <SheetClose aria-label="Đóng"
            className="grid h-11 w-11 shrink-0 place-items-center rounded-xl border border-[#e7e3da] bg-[#faf8f4] text-[#514c42]">
            <X className="h-5 w-5" />
          </SheetClose>
        </SheetHeader>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-5">
          {view === null && groups.map((g) => (
            <section key={g.key} aria-label={g.title}>
              <h3 className="mx-0.5 mb-1.5 mt-3.5 flex items-center gap-1.5 text-[10.5px] font-extrabold uppercase tracking-[0.06em] text-[#514c42]">
                <span className={cn("h-[7px] w-[7px] rounded-full", g.dot)} aria-hidden />
                {g.title}
                <span className="ml-auto font-mono text-[11px] normal-case tracking-normal text-[#6b6559]">{g.items.length}</span>
              </h3>
              <ul className="divide-y divide-[#efece4] overflow-hidden rounded-[13px] border border-[#e7e3da]">
                {g.items.map((it) => <li key={it.key}><AlertRow item={it} tone={g.key} onPick={it.detail ? () => pick(it) : undefined} /></li>)}
              </ul>
            </section>
          ))}
          {view === null && alerts.footnotes.map((t) => (
            <p key={t} className="mt-3 text-[11.5px] text-[#6b6559]">{t}</p>
          ))}

          {(view === "missing" || view === "short" || view === "duplicate" || view === "over" || view === "review" || view === "stale") && checks && (
            <div className="-mx-4 mt-1 border-t">
              <ProfitCheckDetail section={view} checks={checks} actionsFor={actionsFor} launch={close} />
            </div>
          )}
          {view?.startsWith("room-") && (
            room ? <div className="mt-2">
              <h3 className="pb-2 text-sm font-semibold">{room.title}</h3>
              {room.render(close)}
            </div> : <p role="status">Dữ liệu vừa thay đổi. Quay lại danh sách để xem kết quả mới.</p>
          )}
          {view === "postLock" && (
            <div className="-mx-4 mt-1 border-t">
              <div className="border-b px-4 pb-2 pt-3">
                <div className="text-sm font-semibold">Phát sinh sau chốt — chưa cộng vào tháng đã chốt ({postLock.count} khoản)</div>
                <div className="mt-0.5 text-xs text-muted-foreground">
                  Các khoản dưới đây lập hoặc ghi nhận SAU lúc chốt nên không nằm trong số đã chốt và không cộng vào tổng,
                  danh sách thu/chi của tháng. {POST_LOCK_HOW_TO_ADD}.
                </div>
              </div>
              <PostLockList entries={postLock.entries} />
            </div>
          )}
          {view === "commission" && (
            <div className="mt-2">
              <ProfitCommissionChecks {...commissionScope} defaultOpen />
            </div>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}

function AlertRow({ item, tone, onPick }: { item: MobileAlertItem; tone: MobileAlertGroup; onPick?: () => void }) {
  const body = (
    <>
      <span className="min-w-0 flex-1">
        <span className="block break-words text-[13.5px] font-bold text-[#1b1813]">{item.title}</span>
        <span className="block whitespace-normal break-words text-[11.5px] text-[#6b6559]">{item.sub}</span>
      </span>
      {item.value && (
        <span className={cn("max-w-[40%] shrink-0 whitespace-normal break-words text-right font-mono text-[12.5px] font-bold", tone === "skew" ? "text-[#8f2a24]" : "text-[#1b1813]")}>
          {item.value}
        </span>
      )}
      {onPick && <ChevronRight className="h-4 w-4 shrink-0 text-[#6b6559]" aria-hidden />}
    </>
  );
  const cls = "flex min-h-[52px] w-full items-center gap-2.5 bg-white py-1.5 pl-3 pr-2 text-left";
  return onPick
    ? <button type="button" className={cn(cls, "active:bg-[#faf8f4]")} onClick={onPick} data-testid={`profit-alert-${item.key}`}>{body}</button>
    : <div className={cls} data-testid={`profit-alert-${item.key}`}>{body}</div>;
}
