import { useState, useEffect, useMemo, useRef, lazy, Suspense, startTransition } from "react";
import { useNavigationType } from "react-router-dom";
import {
  Home,
  List,
  Plus,
  ClipboardList,
  ChartNoAxesColumn,
  Eye,
  EyeOff,
  ChevronRight,
  ArrowDownLeft,
  ArrowUpLeft,
  Paperclip,
  Camera,
  ImagePlus,
  Mic,
  Settings,
  Wallet,
  Building2,
} from "lucide-react";
import MainLayout from "@/components/layout/MainLayout";
import { Button } from "@/components/ui/button";
import { usePersonalFinancePermissions } from "@/hooks/personal-finance/usePersonalFinancePermissions";
import { usePersonalFinance } from "@/hooks/personal-finance/usePersonalFinance";
import { useQuickEntryController } from "@/hooks/quick-entry/useQuickEntryController";
import { UnsavedDrafts } from "@/components/quick-entry/UnsavedDrafts";
import {
  QuickEntryInput,
  QuickEntryDraftFeed,
  PersonalPendingRequests,
} from "@/components/quick-entry/EmbeddedQuickEntry";
import {
  localMonth,
  selectBalance,
  selectMonth,
  selectGoals,
} from "@/lib/personalFinance/selectors";
import { MoneyRangeError } from "@/lib/personalFinance/money";
import { useMyShareholder } from "@/hooks/useShareholders";
import { useMyPermissions } from "@/hooks/useMyPermissions";
import { useMyProfitLedger, useMyShareholderPosition } from "@/hooks/profit-ledger/useProfitLedgerQueries";
import { canUse } from "@/lib/permissionPages";
import { advancePendingText, POSITION_LABELS } from "@/lib/profitLedger/positionView";
import { salaryNet, shareholderOrganizationId } from "@/lib/profitLedger/selfView";
import { FinanceEditor } from "@/components/personal-finance/FinanceEditor";
import {
  Budgets,
  Goals,
  Ledger,
  Management,
  MonthPicker,
  Reports,
  FinanceSheet,
} from "@/components/personal-finance/FinanceViews";
import {
  money,
  shiftMonth,
  emptyFilters,
  type Editor,
} from "@/components/personal-finance/presentation";
import "@/components/personal-finance/personal-finance.css";

const CompanyFinance = lazy(() => import("@/components/personal-finance/CompanyFinance"));
const CashbookForm = lazy(() => import("@/components/cashbooks/CashbookForm"));

const COMPOSER_BOX = 'textarea[aria-label="Nội dung khoản chi"]';
const MANUAL_AMOUNT = 'input[name="amount"]';

/** Đổi tab trong khung nhập ⇒ con trỏ vào ô chính của tab, sau khi tab hiện ra. */
const focusInSheet = (selector: string) =>
  requestAnimationFrame(() => document.querySelector<HTMLElement>(`dialog[open] ${selector}:not(:disabled)`)?.focus());

/** Rời app ít nhất chừng này rồi quay lại thì coi như mở lại app ⇒ vào thẳng khung nhập. */
const RESUME_ENTRY_MS = 60_000;

/**
 * App "Ví cá nhân" trên màn hình chính: PWA standalone mà tài liệu mở thẳng vào ví (start_url của
 * personal-wallet.webmanifest). App CRM mở ở "/" rồi bấm menu sang ví thì không tính; trình duyệt thường cũng không.
 */
function walletAppLaunch() {
  try {
    const standalone =
      window.matchMedia?.("(display-mode: standalone)").matches === true ||
      (navigator as Navigator & { standalone?: boolean }).standalone === true;
    if (!standalone) return false;
    const entry = performance.getEntriesByType?.("navigation")[0];
    return (entry ? new URL(entry.name).pathname : location.pathname).startsWith("/finance/personal-wallet");
  } catch {
    return false;
  }
}

/**
 * Dòng "Từ công ty" — CHỈ cho cổ đông có trang Báo cáo Lợi Nhuận (reports_finance.profit_distribution;
 * người chỉ có quyền tạm ứng xem phần lợi nhuận ở trang lương). Đợt 2 đọc sổ tổng (E3):
 *   sổ tổng đã chạy (`ready`) ⇒ số sổ tổng: được chia · đã nhận (+ chờ duyệt) · qua lương · lợi nhuận chưa chi ·
 *     tạm ứng đang có (hai số sau đọc vị thế R2);
 *   sổ tổng tắt ⇒ một dòng báo tắt, không số nào (dòng cũ đọc bảng phân bổ đã gỡ ở Đợt 3 — D3.14);
 *   máy chủ nói không xem được (42501 ⇒ null) ⇒ ẩn dòng, không báo lỗi trang.
 */
function ShareholderNotice() {
  const me = useMyShareholder();
  const permissions = useMyPermissions();
  const canReport = canUse(permissions.data, "reports_finance", "profit_distribution");
  const organizationId = shareholderOrganizationId(me.data);
  const ledger = useMyProfitLedger(organizationId, { enabled: !!me.data && canReport });
  const position = useMyShareholderPosition(organizationId, { enabled: !!me.data && canReport && ledger.data?.ready === true });
  if (me.error)
    return (
      <p role="alert">
        Chưa tải được thông tin cổ đông.{" "}
        <button onClick={() => void me.refetch()}>Thử lại</button>
      </p>
    );
  if (!me.data) return null;
  if (permissions.error)
    return (
      <p role="alert">
        Chưa tải được quyền xem phần lợi nhuận cổ đông.{" "}
        <button onClick={() => void permissions.refetch()}>Thử lại</button>
      </p>
    );
  if (permissions.isLoading) return <p role="status">Đang tải phần lợi nhuận cổ đông…</p>;
  if (!canReport) return null;
  if (!organizationId) return <p role="alert">Chưa xác định được công ty của cổ đông — tải lại trang.</p>;
  if (ledger.data === undefined) {
    if (ledger.error)
      return (
        <p role="alert">
          Chưa tải được phần lợi nhuận cổ đông.{" "}
          <button onClick={() => void ledger.refetch()}>Thử lại</button>
        </p>
      );
    return <p role="status">Đang tải phần lợi nhuận cổ đông…</p>;
  }
  if (ledger.data === null) return null;
  if (!ledger.data.ready)
    return (
      <aside className="pf-card pf-muted" data-testid="shareholder-ledger-off">
        Từ công ty: sổ lợi nhuận đang tắt, chưa có số.
      </aside>
    );
  const l = ledger.data;
  const viaSalary = salaryNet(l);
  // Hai con số của vị thế (R2). Chưa đọc được ⇒ nói rõ, không hiện 0; máy chủ nói không xem được ⇒ bỏ phần này.
  const p = position.data;
  const pendingAdvance = p ? advancePendingText(p, money) : null;
  return (
    <aside className="pf-card pf-muted" data-testid="shareholder-ledger-notice">
      Từ công ty: Được chia {money(l.allocated)} · Đã nhận {money(l.paid)}
      {l.paid_pending > 0 ? ` (+ chờ duyệt ${money(l.paid_pending)})` : ""}
      {viaSalary !== null ? ` · Qua lương ${money(viaSalary)}` : ""}
      {p
        ? ` · ${POSITION_LABELS.unpaid} ${money(p.unpaid_profit)} · ${POSITION_LABELS.advance} ${money(p.advance_outstanding)}${pendingAdvance ? ` (${pendingAdvance})` : ""}`
        : p === undefined && !position.isError
          ? " · đang tải lợi nhuận chưa chi và tạm ứng…"
          : ""}
      {position.isError && (
        <span role="alert">
          {" "}· Chưa tải được lợi nhuận chưa chi và tạm ứng.{" "}
          <button onClick={() => void position.refetch()}>Thử lại</button>
        </span>
      )}
    </aside>
  );
}

export default function PersonalWalletPage() {
  const query = usePersonalFinance();
  const permissionQuery = usePersonalFinancePermissions();
  const permissions = {
    create: permissionQuery.data?.create === true,
    edit: permissionQuery.data?.edit === true,
    delete: permissionQuery.data?.delete === true,
  };
  const controller = useQuickEntryController("personal", { entrySource: "personal_wallet" });
  const [tab, setTab] = useState("home");
  const [month, setMonth] = useState(localMonth);
  const [hidden, setHidden] = useState(false);
  const [walletApp] = useState(walletAppLaunch);
  // Lượt mở/tải lại/quay lui (POP) hoặc chuyển về sau đăng nhập (REPLACE); bấm link sang ví (PUSH) thì giữ tổng quan.
  const navigationType = useNavigationType();
  const [autoEntry] = useState(() => walletApp && navigationType !== "PUSH");
  const [sheet, setSheet] = useState<"entry" | "wallet" | "category" | null>(
    () => (autoEntry && permissions.create ? "entry" : null),
  );
  const [autoEntryDone, setAutoEntryDone] = useState(!autoEntry || sheet === "entry");
  // Vào thẳng khung nhập thì chưa dựng tổng quan để không tranh CPU lúc gõ: dựng nền khi rảnh, hoặc ngay khi đóng khung.
  const [dashboardShown, setDashboardShown] = useState(!autoEntry);
  const hiddenAt = useRef(0);
  const [entryFocus, setEntryFocus] = useState(true);
  const [launchAction, setLaunchAction] = useState<{
    id: number;
    action: "attachment" | "camera" | "gallery" | "voice";
  }>();
  const [manualCompanyId, setManualCompanyId] = useState<string | null>(null);
  const [entryMode, setEntryMode] = useState("quick");
  const keepManualDraft = useRef<() => boolean>(null);
  const [previousMessages, setPreviousMessages] = useState<ReadonlySet<string>>(() => new Set());
  const pendingCount = Object.values(controller.feed?.cards ?? {}).filter(c => c.status.kind !== "saved").length;
  const [editor, setEditor] = useState<Editor | null>(null);
  const [filters, setFilters] = useState(emptyFilters);
  const [budgetTab, setBudgetTab] = useState("budget");
  const [walletScope, setWalletScope] = useState<"personal" | "company">("personal");
  const [cashbookFormOpen, setCashbookFormOpen] = useState(false);
  useEffect(() => {
    if (
      sheet !== "entry" ||
      entryMode !== "manual" ||
      controller.mode !== "company" ||
      !controller.feed
    )
      return;
    const card = manualCompanyId
      ? controller.feed.cards[manualCompanyId]
      : null;
    if (!card || card.status.kind === "saved")
      setManualCompanyId(controller.feed.addManual("company"));
  }, [sheet, entryMode, controller.mode, controller.feed, manualCompanyId]);
  // Quyền ghi về sau lượt dựng đầu (chưa có trong bộ đệm) thì vẫn mở khung một lần.
  useEffect(() => {
    if (autoEntryDone || permissionQuery.isPending) return;
    setAutoEntryDone(true);
    if (permissions.create) setSheet((current) => current ?? "entry");
  }, [autoEntryDone, permissionQuery.isPending, permissions.create]);
  const s = query.data;
  useEffect(() => {
    if (dashboardShown) return;
    if (sheet !== "entry") {
      setDashboardShown(true);
      return;
    }
    if (!s) return;
    const show = () => startTransition(() => setDashboardShown(true));
    if (typeof window.requestIdleCallback === "function") {
      const id = window.requestIdleCallback(show, { timeout: 2000 });
      return () => window.cancelIdleCallback(id);
    }
    const timer = window.setTimeout(show, 1000);
    return () => window.clearTimeout(timer);
  }, [dashboardShown, sheet, s]);
  const { m, balance, moneyError } = useMemo<{
    m: ReturnType<typeof selectMonth> | null;
    balance: number;
    moneyError: string | null;
  }>(() => {
    if (!s) return { m: null, balance: 0, moneyError: null };
    try {
      const balance = selectBalance(s);
      const m = selectMonth(s, month);
      // Preflight every aggregate used by the mounted tabs, including older report months.
      selectGoals(s);
      for (let i = 1; i < 6; i++) selectMonth(s, shiftMonth(month, -i));
      return { m, balance, moneyError: null };
    } catch (error) {
      if (!(error instanceof MoneyRangeError)) throw error;
      return { m: null, balance: 0, moneyError: error.message };
    }
  }, [s, month]);
  const props = s ? { snapshot: s, permissions, edit: setEditor } : null;
  const openEntry = (focus: boolean) => {
    setEntryFocus(focus);
    setSheet("entry");
  };
  const closeSheet = () => {
    setSheet(null);
    setDashboardShown(true);
  };
  const keepEntryDrafts = () => {
    if (keepManualDraft.current?.() === false) return false;
    const manual = manualCompanyId && controller.feed.cards[manualCompanyId];
    if (manual && manual.status.kind === "draft" && manual.state?.touched.length === 0)
      controller.feed.discardCard(manual.id);
    setManualCompanyId(null);
    setPreviousMessages(new Set(controller.feed.messages?.map(message => message.id)));
    return true;
  };
  // Điện thoại thường giữ app chạy nền: quay lại app Ví sau một lúc cũng là "bật lên" ⇒ mở khung nhập nếu đang rảnh tay.
  useEffect(() => {
    if (!walletApp) return;
    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        hiddenAt.current = Date.now();
        return;
      }
      const away = hiddenAt.current ? Date.now() - hiddenAt.current : 0;
      hiddenAt.current = 0;
      if (away < RESUME_ENTRY_MS || !permissions.create || sheet !== null || editor || cashbookFormOpen) return;
      // Hộp thoại khác đang mở (vd. chi tiết phiếu công ty của Radix giữ focus/pointer) ⇒ không đè lên.
      if (document.querySelector('dialog[open], [role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]')) return;
      setEntryFocus(true);
      setSheet("entry");
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [walletApp, permissions.create, sheet, editor, cashbookFormOpen]);
  const scopePicker = (
    <div className="pf-pills pf-entry-tabs" role="group" aria-label="Nhóm ví">
      {(["personal", "company"] as const).map(scope => <button key={scope} type="button" className={walletScope === scope ? "active" : ""} aria-pressed={walletScope === scope} onClick={() => setWalletScope(scope)}>{scope === "personal" ? "Cá nhân" : "Công ty"}</button>)}
    </div>
  );
  const companyPanel = (view: "overview" | "ledger" | "reports" | "settings") => (
    <Suspense fallback={<p role="status">Đang tải ví công ty…</p>}>
      <CompanyFinance view={view} month={month} onMonth={setMonth} hidden={hidden} search={view === "ledger" ? filters.search : ""}
        onManage={() => { setWalletScope("company"); setSheet("wallet"); }}
        onEntry={() => { controller.setMode("company"); setEntryMode("quick"); openEntry(true); }}
        onCreateCashbook={() => { setSheet(null); setCashbookFormOpen(true); }} />
    </Suspense>
  );
  const manualDestination = (
    <div className="pf-manual-destination">
      <span className="pf-destination-caption">Gửi thu chi vào</span>
      <div
        className="pf-launcher-destination"
        role="group"
        aria-label="Ghi vào"
      >
        {controller.modes?.map((mode) => (
          <button
            type="button"
            key={mode}
            aria-pressed={controller.mode === mode}
            onClick={() => controller.setMode(mode)}
          >
            {mode === "personal" ? (
              <Wallet size={18} />
            ) : (
              <Building2 size={18} />
            )}{" "}
            {mode === "personal" ? "Cá nhân" : "Công ty"}
          </button>
        ))}
      </div>
    </div>
  );
  return (
    <MainLayout hideMobileHeader>
      <div className="pf-app" data-testid="personal-finance-app">
        {query.isLoading ? (
          <div className="pf-card pf-loading" role="status">
            Đang tải ví cá nhân…
          </div>
        ) : query.error && !s ? (
          <div className="pf-card" role="alert">
            Không tải được ví cá nhân.
            <Button onClick={() => void query.refetch()}>Thử lại</Button>
          </div>
        ) : moneyError ? (
          <div className="pf-card" role="alert">
            {moneyError}
            <Button onClick={() => void query.refetch()}>Tải lại</Button>
          </div>
        ) : s && m && props ? (
          <>
            {query.error && (
              <div
                role="alert"
                className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900"
              >
                <span>
                  Chưa cập nhật được ví. Đang hiển thị số liệu lần tải trước.
                </span>
                <Button
                  variant="outline"
                  disabled={query.isFetching}
                  aria-busy={query.isFetching}
                  onClick={() => void query.refetch()}
                >
                  {query.isFetching ? "Đang tải lại…" : "Tải lại"}
                </Button>
              </div>
            )}
            {dashboardShown && (<>
            {(tab === "home" || tab === "reports") && scopePicker}
            {tab === "home" && walletScope === "company" && companyPanel("overview")}
            {tab === "home" && walletScope === "personal" && (
              <div className="pf-dashboard">
                <section className="pf-balance">
                  <div className="pf-between">
                    <span>Tổng số dư các ví</span>
                    <div className="pf-balance-tools">
                      <MonthPicker month={month} onChange={setMonth} />
                      <button
                        aria-label={hidden ? "Hiện số tiền" : "Ẩn số tiền"}
                        onClick={() => setHidden(!hidden)}
                      >
                        {hidden ? <EyeOff size={20} /> : <Eye size={20} />}
                      </button>
                    </div>
                  </div>
                  <strong data-testid="total-balance">
                    {hidden ? "••••••" : money(balance)}
                  </strong>
                  <small>Số dư hiện tại · {s.wallets.length} ví cá nhân</small>
                  <div className="pf-balance-stats">
                    <div>
                      <span>
                        <ArrowDownLeft size={13} className="inline-block" /> Thu
                        trong tháng
                      </span>
                      <b data-testid="month-income">
                        {hidden ? "••••" : money(m.income)}
                      </b>
                    </div>
                    <div>
                      <span>
                        <ArrowUpLeft size={13} className="inline-block" /> Chi
                        trong tháng
                      </span>
                      <b data-testid="month-expense">
                        {hidden ? "••••" : money(m.expense)}
                      </b>
                    </div>
                  </div>
                </section>
                {permissions.create && (
                  <section className="pf-quick pf-launcher">
                    <div className="pf-launcher-input">
                      <button
                        className="pf-prompt"
                        onClick={() => {
                          setEntryMode("quick");
                          openEntry(true);
                        }}
                      >
                        Hôm nay bạn chi gì?
                      </button>
                      <div className="pf-launcher-actions">
                        {[
                          [Paperclip, "Ảnh kèm nội dung", "attachment"],
                          [Camera, "Chụp bill", "camera"],
                          [ImagePlus, "Chọn ảnh", "gallery"],
                          [Mic, "Ghi âm", "voice"],
                        ].map(([Icon, label, action]) => {
                          const ActionIcon = Icon as typeof Paperclip;
                          return (
                            <button
                              key={String(label)}
                              aria-label={String(label)}
                              onClick={() => {
                                setEntryMode("quick");
                                openEntry(false);
                                setLaunchAction({
                                  id: Date.now(),
                                  action: action as
                                    | "attachment"
                                    | "camera"
                                    | "gallery"
                                    | "voice",
                                });
                              }}
                            >
                              <ActionIcon size={20} />
                            </button>
                          );
                        })}
                      </div>
                    </div>
                    <div
                      className="pf-launcher-destination"
                      role="group"
                      aria-label="Ghi vào"
                    >
                      {controller.modes?.map((mode) => (
                        <button
                          key={mode}
                          aria-pressed={controller.mode === mode}
                          onClick={() => controller.setMode(mode)}
                        >
                          {mode === "personal" ? (
                            <Wallet size={18} />
                          ) : (
                            <Building2 size={18} />
                          )}{" "}
                          {mode === "personal" ? "Cá nhân" : "Công ty"}
                        </button>
                      ))}
                    </div>
                  </section>
                )}
              </div>
            )}
            {tab === "home" && walletScope === "personal" && (
              <>
                <div className="pf-wallet-strip">
                  {s.wallets
                    .filter((w) => !w.hidden)
                    .map((w) => (
                      <button
                        key={w.id}
                        onClick={() => {
                          setFilters({ ...emptyFilters, wallet: w.id });
                          setTab("transactions");
                        }}
                      >
                        <small>
                          {w.icon} {w.name}
                        </small>
                        <b>{hidden ? "••••" : money(w.balance)}</b>
                      </button>
                    ))}
                  <button onClick={() => setSheet("wallet")}>
                    <Settings size={20} />
                    <small>Quản lý ví</small>
                  </button>
                </div>
                <div className="pf-dashboard pf-summary-grid">
                  <section className="pf-card pf-recent-card">
                    <div className="pf-between">
                      <h2>Giao dịch gần đây</h2>
                      <button
                        className="pf-link"
                        onClick={() => setTab("transactions")}
                      >
                        Xem tất cả <ChevronRight size={18} />
                      </button>
                    </div>
                    <Ledger
                      {...props}
                      month={month}
                      filters={emptyFilters}
                      onFilters={setFilters}
                      manage={() => setSheet("wallet")}
                      categories={() => setSheet("category")}
                      recent
                      entry={() => {
                        setEntryMode("quick");
                        openEntry(true);
                      }}
                    />
                  </section>
                  <section className="pf-card pf-budget-card">
                    <div className="pf-between">
                      <h2>Trong tầm tay</h2>
                      <button
                        className="pf-link"
                        onClick={() => setTab("budget")}
                      >
                        Ngân sách <ChevronRight size={18} />
                      </button>
                    </div>
                    <Budgets {...props} month={month} compact />
                  </section>
                </div>
                <ShareholderNotice />
              </>
            )}
            {tab === "transactions" && (
              <>
                <div className="pf-top">
                  <input
                    aria-label="Tìm giao dịch"
                    placeholder="Tìm giao dịch..."
                    value={filters.search}
                    onChange={(e) =>
                      setFilters({ ...filters, search: e.target.value })
                    }
                  />
                  <MonthPicker month={month} onChange={setMonth} />
                </div>
                <Ledger
                  {...props}
                  month={month}
                  filters={filters}
                  onFilters={setFilters}
                  manage={() => setSheet("wallet")}
                  categories={() => setSheet("category")}
                  company={companyPanel("ledger")}
                />
              </>
            )}
            {tab === "budget" && (
              <>
                <div className="pf-pills pf-entry-tabs pf-plan-tabs">
                  <button
                    className={budgetTab === "budget" ? "active" : ""}
                    onClick={() => setBudgetTab("budget")}
                  >
                    Ngân sách
                  </button>
                  <button
                    className={budgetTab === "goal" ? "active" : ""}
                    onClick={() => setBudgetTab("goal")}
                  >
                    Mục tiêu tiết kiệm
                  </button>
                </div>
                {budgetTab === "budget" ? (
                  <Budgets
                    {...props}
                    month={month}
                    onMonth={setMonth}
                    categories={() => setSheet("category")}
                  />
                ) : (
                  <Goals {...props} />
                )}
              </>
            )}
            {tab === "reports" && (
              <>
                {walletScope === "company" ? companyPanel("reports") : <Reports
                  snapshot={s}
                  month={month}
                  onMonth={setMonth}
                  onDrill={(category, type) => {
                    setFilters({ ...emptyFilters, category, type });
                    setTab("transactions");
                  }}
                />}
              </>
            )}
            </>)}
            <PersonalPendingRequests
              mayRetry={(action) =>
                permissions[
                  action.endsWith(".delete")
                    ? "delete"
                    : action.endsWith(".update")
                      ? "edit"
                      : "create"
                ]
              }
            />
            <FinanceSheet
              open={sheet === "wallet" || sheet === "category"}
              title={sheet === "wallet" ? "Quản lý ví" : "Quản lý danh mục"}
              onClose={() => setSheet(null)}
            >
              {sheet === "wallet" && scopePicker}
              {sheet === "wallet" && walletScope === "company" ? companyPanel("settings") : (sheet === "wallet" || sheet === "category") && (
                <Management
                  {...props}
                  kind={sheet}
                  onWallet={(id) => {
                    setFilters({ ...emptyFilters, wallet: id });
                    setSheet(null);
                    setTab("transactions");
                  }}
                />
              )}
            </FinanceSheet>
            {editor && (
              <FinanceEditor
                key={`${editor.entity}-${editor.record?.id ?? "new"}-${editor.remove ?? false}`}
                editor={editor}
                snapshot={s}
                permissions={permissions}
                onClose={() => setEditor(null)}
              />
            )}
            {cashbookFormOpen && <Suspense fallback={<p role="status">Đang tải cài đặt sổ quỹ…</p>}><CashbookForm open account={null} onOpenChange={open => { setCashbookFormOpen(open); if (!open) { setWalletScope("company"); setSheet("wallet"); } }} /></Suspense>}
          </>
        ) : (
          <p role="status">Đăng nhập để xem ví cá nhân.</p>
        )}
        {/* Không chờ tải ví: ô nhập gõ được ngay, dữ liệu về sau mới gửi. */}
        <FinanceSheet
          open={sheet === "entry"}
          title="Ghi thu chi"
          onClose={() => { if (keepEntryDrafts()) closeSheet(); }}
          initialFocus={
            !entryFocus
              ? undefined
              : entryMode === "quick"
                ? COMPOSER_BOX
                : entryMode === "manual" && controller.mode === "personal"
                  ? MANUAL_AMOUNT
                  : undefined
          }
        >
          <div className="pf-pills pf-entry-tabs">
            <button
              className={entryMode === "quick" ? "active" : ""}
              onClick={() => {
                setEntryMode("quick");
                focusInSheet(COMPOSER_BOX);
              }}
            >
              Ghi nhanh
            </button>
            <button
              className={entryMode === "manual" ? "active" : ""}
              onClick={() => {
                setEntryMode("manual");
                if (controller.mode === "personal") focusInSheet(MANUAL_AMOUNT);
                if (
                  controller.mode === "company" &&
                  (!manualCompanyId ||
                    !controller.feed.cards[manualCompanyId] ||
                    controller.feed.cards[manualCompanyId].status.kind ===
                      "saved")
                )
                  setManualCompanyId(controller.feed.addManual("company"));
              }}
            >
              Nhập tay
            </button>
            <button type="button" className={entryMode === "review" ? "active" : ""} aria-pressed={entryMode === "review"}
              onClick={() => {
                if (keepEntryDrafts()) setEntryMode("review");
              }}>
              Xem lại phiếu chưa lưu ({pendingCount})
            </button>
          </div>
          {controller.feed?.storageError && <p role="alert">{controller.feed.storageError}</p>}
          {sheet === "entry" && entryMode === "review" && <UnsavedDrafts key={`${controller.userId}:${controller.refs.orgId}`} controller={controller} />}
          <div hidden={entryMode !== "quick"}>
            <p className="pf-muted pf-entry-hint">
              Nhập nội dung, thêm ảnh hoặc ghi âm.
            </p>
            <QuickEntryInput
              controller={controller}
              appearance="personal"
              launchAction={launchAction}
            />
            {sheet === "entry" && entryMode === "quick" && <QuickEntryDraftFeed controller={controller} inDialog previousMessages={previousMessages} />}
          </div>
          <div hidden={entryMode !== "manual"}>
            <div hidden={controller.mode !== "company"}>
              <p className="pf-muted">Sổ thu chi công ty</p>
              {manualCompanyId && (
                <QuickEntryDraftFeed
                  controller={controller}
                  onlyCardId={manualCompanyId}
                  inDialog
                />
              )}
              {manualDestination}
            </div>
            <div hidden={controller.mode !== "personal"}>
              {sheet === "entry" &&
                (s && !moneyError ? (
                  <FinanceEditor
                    key={`${controller.userId}:${controller.refs?.orgId ?? ""}`}
                    editor={{ entity: "transaction" }}
                    snapshot={s}
                    permissions={permissions}
                    embedded
                    footerAddon={manualDestination}
                    keepDraftRef={keepManualDraft}
                    onKeepDraft={(values, id) => !!controller.feed.addManual("personal", values, id)}
                    onDiscardDraft={controller.feed.discardCard}
                    onClose={closeSheet}
                  />
                ) : (
                  <p className="pf-muted" role="status">
                    {moneyError ??
                      (query.error && !s
                        ? "Không tải được ví cá nhân. Đóng hộp để thử lại."
                        : "Đang tải ví cá nhân…")}
                  </p>
                ))}
            </div>
          </div>
        </FinanceSheet>
        <nav className="pf-nav" aria-label="Điều hướng ví cá nhân">
          {[
            { id: "home", label: "Tổng quan", Icon: Home },
            { id: "transactions", label: "Giao dịch", Icon: List },
            { id: "entry", label: "Ghi thu chi", Icon: Plus },
            { id: "budget", label: "Ngân sách", Icon: ClipboardList },
            { id: "reports", label: "Báo cáo", Icon: ChartNoAxesColumn },
          ].map(({ id, label, Icon }) =>
            id === "entry" && !permissions.create ? null : (
              <button
                key={id}
                className={`${tab === id ? "active" : ""} ${id === "entry" ? "pf-add" : ""}`}
                aria-label={label}
                aria-current={tab === id ? "page" : undefined}
                disabled={!s || !!moneyError}
                onClick={() =>
                  id === "entry" ? openEntry(true) : setTab(id)
                }
              >
                <Icon size={id === "entry" ? 26 : 20} />
                {id !== "entry" && <span>{label}</span>}
              </button>
            ),
          )}
        </nav>
      </div>
    </MainLayout>
  );
}
