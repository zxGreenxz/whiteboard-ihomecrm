import {QueryRegion} from '@/components/errors/QueryRegion';
import { InlineSkeleton } from '@/components/loading/LoadingState';
import { useEffect, useMemo, useState } from "react";
import { ShieldCheck, AlertTriangle, ChevronDown, Info } from "lucide-react";
import { useProfitInvoicePaid, useProfitVerification } from "@/hooks/useProfitVerification";
import {
  calculateBuildingDiffs,
  calculateEngineTieOut,
  calculateProfitVerificationInvariant,
  pendingVoucherLabel,
  profitVerificationSides,
  resolveProfitVerificationVisualState,
  type ProfitVerificationClientRow,
  type ProfitVerificationVisualState,
  type ProfitVerificationVoucherType,
} from "@/lib/profitVerification";
import { NO_ENGINE_EXCLUSIONS, subtractEngineExclusions, type EngineExclusions } from "@/lib/profitPostLock";

/**
 * B5 (thống nhất tài chính 04/07): thanh KIỂM CHỨNG của trang Phân bổ lợi
 * nhuận — desktop + mobile DÙNG CHUNG. Trả lời trực diện nỗi đau của chủ:
 * "nhìn bảng phân bổ không chắc có đủ/thiếu gì không".
 *
 *  1. Tổng thẻ = Σ dòng hiển thị? (± phần dòng đang ẩn bởi "hạng mục đặc biệt")
 *  2. Finance V2 §2.3: phiếu chưa thu / chưa chi nằm TRONG tổng KQKD. Phiếu nào số chốt
 *     lợi nhuận chưa tính (phiếu thu chờ thu, phiếu chi chưa chi của kỳ trước 12/2026) thì nêu
 *     counter riêng. Khoản ngoài-KQKD vẫn nêu phần bị loại.
 *     Phiếu đã duyệt chưa chọn sổ vẫn nằm trong tổng và được cảnh báo riêng.
 *  3. Khớp engine chia cổ đông (fa_monthly_pnl_accrual): so TỔNG TRỪ PHẦN CHƯA TÍNH LỢI
 *     NHUẬN; lệch ≠ 0 là ĐỎ. "Khớp" chỉ chứng minh trang = engine trên CÙNG tập phiếu, KHÔNG
 *     chứng minh đã đủ phiếu; chưa đối chiếu được engine ⇒ WARNING (không OK).
 *  4. Đối chiếu tiền đã thu của hoá đơn kỳ (thông tin, lệch là bình thường).
 *
 * Mọi con số lấy từ RPC aggregate server-side — không dính cap 1000.
 */

const fmt = (n: number) => Math.round(n).toLocaleString("vi-VN") + " đ";

function denied(error: unknown): boolean {
  const record = (v: unknown) => typeof v === "object" && v !== null ? v : {};
  const source = record(error);
  const cause = record("cause" in source ? source.cause : source);
  return "code" in cause && cause.code === "42501";
}

export interface ProfitVerificationBarProps {
  ym: string; // 'YYYY-MM'
  buildingIds?: string[];
  monthLabel: string;
  accrualMode: boolean;
  pnlOnly: boolean;
  /** Số ở 3 thẻ (nguồn tổng). */
  totalIncome: number;
  totalExpense: number;
  /** Σ các dòng ĐANG hiển thị trong 2 cột (sau khi ẩn hạng mục đặc biệt). */
  shownIncomeSum: number;
  shownExpenseSum: number;
  /** Phần bị ẩn bởi toggle "Ẩn hạng mục đặc biệt", tách đúng chiều Thu/Chi. */
  hiddenCount: number;
  hiddenIncomeSum: number;
  hiddenExpenseSum: number;
  /** Chế độ tiền mặt chạm trần danh sách: {shown, total} → không so Σ dòng được. */
  capWarning?: { shown: number; total: number } | null;
  /** §2.3: phần của tổng mà lợi nhuận tháng chưa tính (client tính từ đúng nguồn dữ
   *  liệu của tổng — accrual rows / list). Tie-out trừ phần này ra trước khi so engine. */
  pendingCount?: number;
  pendingIncome?: number;
  pendingExpense?: number;
  /** F48: bộ lọc loại phiếu của trang (mặc định 'all'). Khác 'all' ⇒ chỉ so chiều
   *  đang xem (Σ dòng, engine, thống kê ngoài-KQKD/đã huỷ). */
  voucherType?: ProfitVerificationVoucherType;
  /** F35: các dòng báo cáo dồn tích (accrual?.rows) để chỉ đúng toà lệch engine.
   *  Chỉ dòng đã tính lợi nhuận được gộp theo building_id. Không truyền ⇒ không chỉ được toà. */
  accrualRows?: readonly ProfitVerificationClientRow[];
  /** F12: cảnh báo từ bên ngoài (vd bộ dò thiếu chi cố định) — có ≥1 dòng thì
   *  trạng thái tối thiểu là WARNING. */
  extraWarnings?: readonly string[];
  /** Trang còn đang tải số (tổng / dòng) — đang tải thì thanh ở trạng thái LOADING, không so số
   *  0 của trang với engine rồi báo LỆCH oan. */
  pageLoading?: boolean;
  /** Hai truy vấn đối chiếu chỉ nhận phạm vi nhà, không nhận mã phòng. */
  roomFiltered?: boolean;
  /** Chưa đọc đủ nguồn báo cáo hoặc khoản phát sinh sau chốt. */
  comparisonUnavailable?: boolean;
  /** Thiếu nguồn kiểm chi. Vẫn kiểm tiền độc lập để thấy chênh lệch nếu có. */
  feeReviewIssue?: string;
  /** false khi trang chưa chốt phạm vi toà hoặc chưa có số chính: chưa hỏi server (hỏi với phạm vi tạm là một lượt thừa). */
  ready?: boolean;
  /** F06 (22/10/2026): khoản PHÁT SINH SAU CHỐT của tháng đã chốt — trang không cộng nhưng
   *  engine (fa_*) vẫn tính ⇒ trừ đúng phần này phía engine trước khi so, kẻo báo LỆCH giả.
   *  Trang tự đẩy cảnh báo của nó vào `extraWarnings`. */
  engineExclusions?: EngineExclusions;
  /** Báo trạng thái CÓ LỆCH (cờ đỏ) lên parent — mobile dùng để ẩn thanh, chỉ hiện
   *  chấm đỏ ở ô Lợi nhuận khi lệch. Truyền setState (identity ổn định). */
  onIssueChange?: (hasIssue: boolean) => void;
  /** Trạng thái ĐẦY ĐỦ (gồm LOADING/WARNING) — desktop dựng chip kiểm chứng trên
   *  dải hero xanh. Truyền callback identity ổn định (useCallback/setState). */
  onStateChange?: (state: ProfitVerificationVisualState) => void;
}

export function ProfitVerificationBar(props: ProfitVerificationBarProps) {
  const {
    ym, buildingIds, monthLabel,
    accrualMode, pnlOnly,
    totalIncome, totalExpense, shownIncomeSum, shownExpenseSum,
    hiddenCount, hiddenIncomeSum, hiddenExpenseSum, capWarning,
    pendingCount = 0, pendingIncome = 0, pendingExpense = 0,
    voucherType = "all", accrualRows, extraWarnings, pageLoading = false, ready = true,
    engineExclusions = NO_ENGINE_EXCLUSIONS, roomFiltered = false, comparisonUnavailable = false, feeReviewIssue,
  } = props;
  const [open, setOpen] = useState(false);
  const sides = profitVerificationSides(voucherType);
  const warnings = (extraWarnings ?? []).filter((w) => w.trim() !== "");

  const comparable = ready && !roomFiltered && !comparisonUnavailable;
  const verificationQuery = useProfitVerification({
    ym, buildingIds, pnlOnly, accrualMode, voucherType, enabled: comparable,
  });
  // Chưa chốt phạm vi = còn đang chờ, không phải "chưa tải được".
  const regionQuery = ready ? verificationQuery : { ...verificationQuery, isLoading: true };
  // Tiền đã thu của hoá đơn kỳ chỉ hiện trong phần chi tiết ⇒ mở mới tải.
  const invoicePaidQuery = useProfitInvoicePaid({ ym, buildingIds, enabled: open && comparable });
  const invoicePaid = invoicePaidQuery.data;
  const unavailable = comparisonUnavailable || (comparable && (verificationQuery.isError || verificationQuery.fetchStatus === "paused"));
  const v = comparable && !unavailable && !verificationQuery.isPlaceholderData ? verificationQuery.data : undefined;
  // Engine trừ khoản phát sinh sau chốt (trang không cộng vào tháng đã chốt).
  const engine = useMemo(
    () => (v?.fa ? subtractEngineExclusions(v.fa, engineExclusions) : null),
    [v?.fa, engineExclusions],
  );

  // 1) Hai bất biến độc lập; không cho chênh Thu bù trừ chênh Chi.
  const invariant = calculateProfitVerificationInvariant({
    totalIncome,
    totalExpense,
    shownIncomeSum,
    shownExpenseSum,
    hiddenIncomeSum,
    hiddenExpenseSum,
    voucherType,
  });
  const hiddenSum = hiddenIncomeSum + hiddenExpenseSum;

  // 3) Tie-out engine chia cổ đông (chỉ chạy accrual + pnlOnly): so phần đã tính lợi
  // nhuận của tổng (tổng − phần đang chờ). faOk=null
  // = CHƯA đối chiếu được (không phải khớp) ⇒ WARNING.
  const tieOut = calculateEngineTieOut({
    totalIncome, totalExpense, pendingIncome, pendingExpense,
    fa: engine, voucherType,
  });
  const faDiffIncome = tieOut.incomeDiff;
  const faDiffExpense = tieOut.expenseDiff;
  const faOk = tieOut.matches;

  // F34: ngoài-KQKD đếm theo NGÀY PHIẾU + chỉ phiếu đã duyệt (RPC thống kê) — KHÁC
  // cơ sở của tổng khi ở chế độ dồn tích. Số âm được giữ nguyên để lộ bất thường.
  const showNonKqkd =
    pnlOnly &&
    ((sides.income && Math.round(v?.nonKqkdIncome ?? 0) !== 0) ||
      (sides.expense && Math.round(v?.nonKqkdExpense ?? 0) !== 0));
  const nonKqkdNegative = (v?.nonKqkdIncome ?? 0) < 0 || (v?.nonKqkdExpense ?? 0) < 0;
  // F36: phiếu đã huỷ trong kỳ (theo ngày phiếu) — không còn "biến mất không dấu vết".
  const showCancelled =
    !!v?.cancelled &&
    ((sides.income && Math.round(v.cancelled.income) !== 0) ||
      (sides.expense && Math.round(v.cancelled.expense) !== 0));
  const anyExcluded = showNonKqkd;

  // F35: toà thật sự lệch engine (khoá building_id, phía client chỉ dòng đã tính lợi nhuận).
  const buildingDiffs = useMemo(
    () =>
      engine && accrualRows
        ? calculateBuildingDiffs({
            clientRows: accrualRows,
            engine: engine.byBuilding,
            voucherType,
          })
        : null,
    [engine, accrualRows, voucherType],
  );

  const comparisonState = resolveProfitVerificationVisualState({
    loading: pageLoading || !ready || (comparable && (verificationQuery.isLoading || !v)),
    unavailable,
    roomFiltered,
    capWarning: !!capWarning,
    incomeMatches: invariant.incomeMatches,
    expenseMatches: invariant.expenseMatches,
    faMatches: faOk,
    extraWarnings: warnings.length,
  });
  const visualState = feeReviewIssue && (comparisonState === "OK" || comparisonState === "WARNING")
    ? "UNAVAILABLE" : comparisonState;

  // Di động báo nguồn kiểm phí bị thiếu riêng. Chỉ gắn cờ đỏ cho đối chiếu số tổng.
  const hasIssue = comparisonState === "ERROR" || comparisonState === "UNAVAILABLE";
  const { onIssueChange, onStateChange } = props;
  useEffect(() => {
    onIssueChange?.(hasIssue);
  }, [hasIssue, onIssueChange]);
  useEffect(() => {
    onStateChange?.(visualState);
  }, [visualState, onStateChange]);

  return (
    <div className="rounded-lg border bg-white text-[13px] leading-relaxed">
      {/* Hàng 1: chế độ + trạng thái khớp */}
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="w-full flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-left"
      >
        <span className="inline-flex items-center gap-1 font-semibold text-slate-700">
          {visualState === "OK" ? (
            <ShieldCheck className="h-4 w-4 text-emerald-600" />
          ) : (
            <AlertTriangle
              className={`h-4 w-4 ${
                visualState === "ERROR"
                  ? "text-red-600"
                  : "text-amber-600"
              }`}
            />
          )}
          Kiểm chứng T{monthLabel}
        </span>

        <span className="text-muted-foreground">
          Chế độ: <b className="text-slate-700">{accrualMode ? "DỒN TÍCH (theo kỳ áp dụng)" : "TIỀN MẶT (theo ngày phiếu)"}</b>
          {" · "}
          {pnlOnly ? "chỉ khoản KQKD" : "gồm cả khoản ngoài KQKD"}
        </span>

        {visualState === "UNAVAILABLE" ? (
          <span className="font-medium text-amber-700">
            Chưa kiểm đủ · {comparisonUnavailable ? "Thiếu dữ liệu báo cáo hoặc phát sinh sau chốt"
              : !unavailable && feeReviewIssue ? feeReviewIssue
              : denied(verificationQuery.error) ? "Thiếu quyền xem số liệu đối chiếu" : "Chưa tải được số liệu đối chiếu"}
          </span>
        ) : visualState === "LOADING" ? (
          <InlineSkeleton label="số liệu đối chiếu" width="12rem" />
        ) : visualState === "PARTIAL" ? (
          <span className="text-amber-700">Đang xem một phần · Chọn tất cả phòng để so với số chia cổ đông của toàn nhà.</span>
        ) : capWarning ? (
          <span className="text-amber-700">
            ⚠ Danh sách chạm trần {capWarning.shown}/{capWarning.total} dòng — tổng ở thẻ vẫn đủ (server tính)
          </span>
        ) : (
          <>
            {invariant.incomeCompared ? (
              <span className={invariant.incomeMatches ? "text-emerald-700" : "font-medium text-red-600"}>
                Thu {invariant.incomeMatches ? "= Σ dòng ✓" : `≠ Σ dòng (lệch ${fmt(Math.abs(invariant.incomeDiff))})`}
              </span>
            ) : (
              <span className="text-muted-foreground">Thu: không so (đang lọc chỉ khoản chi)</span>
            )}
            {invariant.expenseCompared ? (
              <span className={invariant.expenseMatches ? "text-emerald-700" : "font-medium text-red-600"}>
                Chi {invariant.expenseMatches ? "= Σ dòng ✓" : `≠ Σ dòng (lệch ${fmt(Math.abs(invariant.expenseDiff))})`}
              </span>
            ) : (
              <span className="text-muted-foreground">Chi: không so (đang lọc chỉ khoản thu)</span>
            )}
          </>
        )}

        {/* 3) Engine chia cổ đông — "Khớp" chỉ trên phần đã tính lợi nhuận, cùng tập phiếu. */}
        {visualState !== "UNAVAILABLE" && visualState !== "LOADING" && visualState !== "PARTIAL" && (
          v?.fa ? (
            faOk ? (
              <span className="text-emerald-700">Khớp engine (phần đã tính lợi nhuận) · Chênh dưới 2 đ ✓</span>
            ) : (
              <span className="text-red-600 font-medium">
                LỆCH engine chia cổ đông (phần đã tính lợi nhuận):{" "}
                {[
                  sides.income ? `thu ${fmt(faDiffIncome)}` : null,
                  sides.expense ? `chi ${fmt(faDiffExpense)}` : null,
                ].filter(Boolean).join(" / ")}
              </span>
            )
          ) : (
            <span
              className="text-amber-700"
              title="Engine chia cổ đông chỉ đối chiếu ở chế độ Dồn tích + chỉ khoản KQKD"
            >
              Chưa đối chiếu engine
              {!(accrualMode && pnlOnly) && " (chỉ có ở Dồn tích + chỉ KQKD)"}
            </span>
          )
        )}

        <ChevronDown className={`h-4 w-4 ml-auto shrink-0 text-muted-foreground transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {feeReviewIssue && (unavailable || visualState === "ERROR") && (
        <p className="px-3 pb-2 text-amber-700">Chưa kiểm đủ · {feeReviewIssue}</p>
      )}
      {/* Lúc chờ: vạch xám ngay trên thanh (ô kết quả) là đủ, vùng dưới không vẽ thêm. */}
      {(roomFiltered || comparisonUnavailable) ? open && (
        <p className="px-3 pb-3 text-muted-foreground">
          {comparisonUnavailable ? "Tải lại phần dữ liệu còn thiếu để kiểm tra." :
            "Thống kê thu chi và tiền đã thu của hoá đơn lấy theo toà. Khi lọc một phòng, báo cáo không lấy số toàn toà để so."}
        </p>
      ) : <QueryRegion label="số liệu đối chiếu lợi nhuận" queries={[regionQuery]} skeleton="none">

      {/* Hàng 2a (§2.3): phiếu chưa thu / chưa chi nằm TRONG tổng — counter riêng. */}
      {pendingCount > 0 && (
        <div className="px-3 pb-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-sky-700">
          <span className="font-medium">Trong tổng có:</span>
          <span>
            <b className="tabular-nums">{pendingCount}</b> phiếu{" "}
            {pendingVoucherLabel({ income: pendingIncome, expense: pendingExpense })}
            {" "}(thu {fmt(pendingIncome)} · chi {fmt(pendingExpense)}) —{" "}
            {accrualMode ? "số chốt lợi nhuận chưa tính" : "tiền chưa qua sổ quỹ"}
          </span>
        </div>
      )}

      {/* Cảnh báo từ ngoài thanh (vd bộ dò thiếu chi cố định) — đẩy trạng thái lên WARNING. */}
      {warnings.length > 0 && (
        <div className="px-3 pb-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-amber-700">
          <span className="font-medium">Cần xem lại:</span>
          {warnings.map((w) => (
            <span key={w}>{w}</span>
          ))}
        </div>
      )}

      {/* F06: khoản phát sinh sau chốt — engine vẫn tính, trang không cộng vào tháng đã chốt. */}
      {engineExclusions.count > 0 && (
        <div className="px-3 pb-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-amber-700">
          <span className="font-medium">Đối chiếu engine đã trừ:</span>
          <span>
            <b className="tabular-nums">{engineExclusions.count}</b> khoản phát sinh sau chốt
            {" "}(thu {fmt(engineExclusions.income)} · chi {fmt(engineExclusions.expense)}) — engine vẫn tính,
            tháng đã chốt không cộng
          </span>
        </div>
      )}

      {/* Hàng 2b: đã loại gì khỏi P&L (luôn hiện khi có). F34: nêu rõ cơ sở — theo
          ngày phiếu, chỉ phiếu đã ghi nhận; ở dồn tích thì KHÁC cơ sở của tổng nên chỉ
          để tham khảo (ẩn dòng sẽ giấu mất khoản cọc/ngoài-KQKD lớn). */}
      {anyExcluded && (
        <div className="px-3 pb-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-muted-foreground">
          <span className="font-medium text-slate-600">Không nằm trong tổng:</span>
          <span title="Item tiền cọc, phiếu đánh dấu không hạch toán, bút toán nội bộ (cấn cọc…)">
            ngoài-KQKD (theo ngày phiếu, đã ghi nhận):{" "}
            {[
              sides.income ? `thu ${fmt(v!.nonKqkdIncome)}` : null,
              sides.expense ? `chi ${fmt(v!.nonKqkdExpense)}` : null,
            ].filter(Boolean).join(" · ")}
          </span>
          {accrualMode && (
            <span className="text-[12px]">
              (tham khảo — tổng ở trên tính theo kỳ áp dụng nên không cộng/trừ trực tiếp được)
            </span>
          )}
          {nonKqkdNegative && (
            <span className="text-[12px] text-amber-700">
              Số âm: phần KQKD lớn hơn tổng mọi khoản — cần kiểm tra dữ liệu phiếu.
            </span>
          )}
        </div>
      )}

      {/* F36: phiếu đã huỷ — không để biến mất khỏi trang không dấu vết. */}
      {showCancelled && v?.cancelled && (
        <div className="px-3 pb-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground">
          <span className="font-medium text-slate-600">
            Đã huỷ trong kỳ (theo ngày phiếu, phần tính KQKD):
          </span>
          <span>
            {[
              sides.income ? `thu ${fmt(v.cancelled.income)}` : null,
              sides.expense ? `chi ${fmt(v.cancelled.expense)}` : null,
            ].filter(Boolean).join(" · ")}
            {" "}— không nằm trong tổng
          </span>
        </div>
      )}

      {(v?.noBookCount ?? 0) > 0 && (
        <div className="px-3 pb-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-amber-700">
          <span className="font-medium">Cần xử lý:</span>
          <span>
            <b className="tabular-nums">{v!.noBookCount}</b> phiếu chưa chọn sổ
            {" "}(thu {fmt(v!.noBookIncome)} · chi {fmt(v!.noBookExpense)}) — vẫn đã nằm trong tổng báo cáo
          </span>
        </div>
      )}

      {hiddenCount > 0 && (
        <div className="px-3 pb-2 text-muted-foreground">
          Đang ẩn <b className="tabular-nums">{hiddenCount}</b> dòng hạng mục đặc biệt
          {" "}(thu {fmt(hiddenIncomeSum)} · chi {fmt(hiddenExpenseSum)}; tổng {fmt(hiddenSum)}) — tổng thẻ vẫn gồm.
        </div>
      )}

      {/* Chi tiết mở rộng */}
      {open && (
        <div className="px-3 pb-3 pt-1 border-t space-y-1.5 text-muted-foreground">
          <div>
            Thẻ: thu <b className="tabular-nums text-emerald-700">{fmt(totalIncome)}</b> · chi{" "}
            <b className="tabular-nums text-orange-700">{fmt(totalExpense)}</b>
            {" — "}Σ dòng hiển thị: thu <b className="tabular-nums">{fmt(shownIncomeSum)}</b> · chi{" "}
            <b className="tabular-nums">{fmt(shownExpenseSum)}</b>
          </div>
          <QueryRegion label="tiền đã thu của hoá đơn kỳ" queries={[invoicePaidQuery]}
            loading={<InlineSkeleton label="tiền đã thu của hoá đơn kỳ" width="16rem" />}>
          {invoicePaid !== undefined && (
            <div className="inline-flex items-start gap-1.5">
              <Info className="h-3.5 w-3.5 mt-0.5 shrink-0" />
              <span>
                Tiền đã thu THỰC của hoá đơn kỳ {monthLabel}: <b className="tabular-nums">{fmt(invoicePaid)}</b>
                {" "}(chênh với doanh thu ghi nhận: <b className="tabular-nums">{fmt(totalIncome - invoicePaid)}</b> —
                lệch do thu trước/sau kỳ, khoản ngoài hoá đơn, cọc… là bình thường)
              </span>
            </div>
          )}
          </QueryRegion>
          {v?.fa && !faOk && (
            <div className="text-red-600">
              Lệch theo toà (trang − engine, phần đã tính lợi nhuận):{" "}
              {buildingDiffs === null
                ? "trang chưa cung cấp số theo toà nên chưa chỉ được toà lệch"
                : buildingDiffs.length === 0
                  ? "không toà nào lệch từng toà (lệch nằm ở phần không gắn toà hoặc do làm tròn)"
                  : buildingDiffs
                      .slice(0, 8)
                      .map((b) =>
                        `${b.name} (${[
                          sides.income ? `thu ${fmt(b.incomeDiff)}` : null,
                          sides.expense ? `chi ${fmt(b.expenseDiff)}` : null,
                        ].filter(Boolean).join(" / ")})`,
                      )
                      .join(", ")}
              {buildingDiffs && buildingDiffs.length > 8 && ` … và ${buildingDiffs.length - 8} toà khác`}
              {" "}— mở Thu chi để đối chiếu từng phiếu.
            </div>
          )}
          <div className="text-[12px]">
            Thanh này so từng chiều thu và chi, báo lệch từ 2 đ. Khi chốt, hệ thống so riêng từng toà từ 0,01 đ.
            Số khớp vẫn có thể thiếu phiếu nếu cả hai nguồn đều chưa ghi nhận.
          </div>
          <div className="text-[12px]">
            Số đối chiếu được tính trên toàn bộ phiếu khớp bộ lọc.
            {!accrualMode && " Chế độ tiền mặt: tổng thẻ theo ngày phiếu trong tháng."}
          </div>
        </div>
      )}
      </QueryRegion>}
    </div>
  );
}

export default ProfitVerificationBar;
