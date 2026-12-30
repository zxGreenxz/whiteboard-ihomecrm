import { useRef, useState } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { formatCurrency } from "@/lib/utils";
import { feeDeferralLabel, fixedFeeNotice, fixedFeeReviewNotice } from "@/lib/profitReportChecks";
import type {
  FixedFeeCell,
  ProfitReportChecksResult,
  RoomNotesSummary,
  StalePendingVoucher,
} from "@/lib/profitReportChecks";
import { pendingVoucherLabel } from "@/lib/profitVerification";

// =============================================================================
// Chip cảnh báo của Báo cáo Lợi Nhuận — trình bày kết quả `computeProfitReportChecks`
// (+ tuỳ chọn `summarizeRoomNotes`). Không tự tải dữ liệu.
//
//  - variant "hero"  (desktop): trả về các chip `ph-chip` để đặt trong
//    <ProfitHubSlot name="chips">; bấm chip mở bảng chi tiết (Popover).
//  - variant "mobile": một thẻ sáng gồm hàng chip + phần chi tiết xổ ngay bên dưới.
//
// Không bao giờ hiện màu xanh "khớp" khi còn cảnh báo: chip trung tính "Chi cố định
// đủ" chỉ hiện khi KHÔNG còn khoản thiếu/trùng nào.
// =============================================================================

export type ProfitCheckSection = "missing" | "short" | "duplicate" | "over" | "review" | "stale";
type Section = ProfitCheckSection;
type Tone = "red" | "amber" | "yellow" | "neutral";

export type FeeActionsFor = (buildingId: string) => {
  onVoucher?: (voucherId: string) => void;
  onCreateExpense?: (cell: FixedFeeCell) => void;
};

export interface ProfitReportChecksProps {
  roomReview?: boolean;
  /** Kết quả computeProfitReportChecks; null/undefined khi chưa tính (đang tải / tắt). */
  checks: ProfitReportChecksResult | null | undefined;
  /** Tóm tắt ghi chú phòng (summarizeRoomNotes) — truyền khi muốn gộp chip phòng vào đây. */
  roomSummary?: RoomNotesSummary | null;
  variant?: "hero" | "mobile";
  /** Đọc quyền trên chính tòa đang xem. */
  actionsFor?: FeeActionsFor;
}

/** Số tiền gọn cho chip: 339,5tr · 650k · 900đ. */
const fmtShortVnd = (n: number): string => {
  const v = Math.abs(n);
  const sign = n < 0 ? "−" : "";
  if (v >= 1_000_000) {
    return `${sign}${(v / 1_000_000).toLocaleString("vi-VN", { maximumFractionDigits: 1 })}tr`;
  }
  if (v >= 1_000) return `${sign}${Math.round(v / 1_000).toLocaleString("vi-VN")}k`;
  return `${sign}${Math.round(v)}đ`;
};

/** 'YYYY-MM-DD' → 'dd/mm/yyyy' (cắt chuỗi, không lệch múi giờ). */
const fmtDay = (iso: string | null | undefined): string => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? "");
  return m ? `${m[3]}/${m[2]}/${m[1]}` : "—";
};

const pct = (ratio: number | null): string => (ratio == null ? "" : ` (${Math.round(ratio * 100)}%)`);

/** Gom ô theo toà, giữ thứ tự vào. */
const groupByBuilding = (cells: readonly FixedFeeCell[]): { id: string; name: string; cells: FixedFeeCell[] }[] => {
  const groups: { id: string; name: string; cells: FixedFeeCell[] }[] = [];
  const at = new Map<string, number>();
  for (const c of cells) {
    const i = at.get(c.buildingId);
    if (i == null) {
      at.set(c.buildingId, groups.length);
      groups.push({ id: c.buildingId, name: c.buildingName || "—", cells: [c] });
    } else groups[i].cells.push(c);
  }
  return groups;
};

const missingText = (c: FixedFeeCell): string => {
  if (c.status === "MISSING") {
    return c.expected != null ? `chưa có phiếu · mức ${formatCurrency(c.expected)}` : "chưa có phiếu · chưa khai mức";
  }
  return `mới có ${formatCurrency(c.actual)} / mức ${formatCurrency(c.expected)}${pct(c.ratio)}`;
};

const basisLabels = { SUGGESTION: 'Gợi ý', COMMITMENT: 'Cam kết tháng', CEILING: 'Trần mỗi phiếu', PUBLISHED: 'Giá công bố', UNVERIFIED: 'Chưa kiểm đủ giá' };

function FeeEvidence({ cell: c, onVoucher }: { cell: FixedFeeCell; onVoucher?: (id: string) => void }) {
  // Chỉ đặt số thứ tự nội bộ trên từng khoản, không lộ mã khách hàng của nhà cung cấp.
  const meters = [...new Set(c.vouchers.map(v => v.utilityAccountId).filter(Boolean))];
  return (
    <div className="mt-1.5 space-y-1 text-xs">
      <p>{basisLabels[c.basis]}{c.expected != null && <> {formatCurrency(c.expected)}{pct(c.ratio)}</>}
        {c.dueDate && <> · Hạn {fmtDay(c.dueDate)}</>}
        {c.status === "OVER" && <> · {c.basis === 'CEILING' ? 'Tổng phần vượt trần' : 'Vượt'} {formatCurrency(c.gap)}</>}
        {c.status === "SHORT" && !c.deferred && <> · Thấp hơn {formatCurrency(c.gap)}</>}
      </p>
      <dl className="grid grid-cols-3 gap-1 break-words rounded-md bg-muted/60 p-2 tabular-nums">
        <div><dt>Đã lập</dt><dd>{formatCurrency(c.actual)}</dd></div>
        <div><dt>Tính chi phí</dt><dd>{formatCurrency(c.profitAmount)}</dd></div>
        <div><dt>Đã chi</dt><dd>{c.paidAmount == null ? 'Chưa xác minh' : formatCurrency(c.paidAmount)}</dd></div>
      </dl>
      {c.note && <p className="text-muted-foreground">{c.note}</p>}
      {c.vouchers.length > 0 && (
        <ul className="space-y-1 border-l-2 pl-2">
          {c.vouchers.map(v => (
            <li key={v.voucherId} className="break-words">
              <div>{v.voucherCode ? v.voucherCode + ' · ' : ''}{v.voucherName || 'Phiếu không tên'} · {fmtDay(v.voucherDate)} · {formatCurrency(v.amount)}
                {v.needsReview ? ' · cần sửa' : v.cashState === 'UNPAID' ? ' · chưa chi' : v.cashState === 'PAID' ? ' · đã chi' : v.cashState === 'INTERNAL' ? ' · nội bộ' : ' · chưa xác minh sổ'}</div>
              {v.utilityAccountId && <span>Công tơ {meters.indexOf(v.utilityAccountId) + 1} · </span>}
              {v.duplicate && <strong className="text-amber-800">Nghi trùng · kiểm chứng từ</strong>}
              {v.ceilingCheck && <p>Tiền gốc {formatCurrency(v.ceilingCheck.amount)}
                {v.ceilingCheck.excess > 0 ? ' · Vượt ' + formatCurrency(v.ceilingCheck.excess) : ' · Trong trần'}</p>}
              {v.ceilingUnchecked && <p>Chưa kiểm đủ trần theo kỳ gốc.</p>}
              {v.periods.map(p => <p key={p.start + p.end} className="text-muted-foreground">
                Kỳ gốc {fmtDay(p.start)} – {fmtDay(p.end)} · {formatCurrency(p.amount)}
              </p>)}
              {onVoucher && <button type="button" onClick={() => onVoucher(v.voucherId)}
                className="py-1 font-semibold text-teal-800 underline">Xem phiếu{v.voucherCode ? ' ' + v.voucherCode : ''}</button>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function SectionTitle({ title, hint }: { title: string; hint: string }) {
  return (
    <div className="px-4 pt-3 pb-2 border-b">
      <div className="text-sm font-semibold">{title}</div>
      <div className="text-xs text-muted-foreground mt-0.5">{hint}</div>
    </div>
  );
}

function MissingDetail({
  checks,
  section,
  actionsFor,
}: {
  checks: ProfitReportChecksResult;
  section: 'missing' | 'short';
  actionsFor?: FeeActionsFor;
}) {
  const f = checks.fixedFees;
  const { title, amount, cells } = fixedFeeNotice(f, section);
  const hint =
    section === 'short' ? `Đã có phiếu. Thấp hơn mức đối chiếu ${formatCurrency(amount)}. Kiểm tra chứng từ trước khi lập thêm.` :
    amount > 0
      ? `Ước thiếu theo mức đối chiếu ${formatCurrency(amount)}` +
        (f.unpricedMissingCount > 0 ? ` (chưa kể ${f.unpricedMissingCount} khoản chưa khai mức).` : ".") +
        " Số ước thiếu không gồm điện nước và khoản chỉ có trần hoặc cam kết."
      : "Kiểm tra hợp đồng, kỳ và phiếu đang chờ trước khi lập thêm.";
  return (
    <div>
      <SectionTitle title={section === 'short' ? title : 'Chi cố định còn thiếu trong tháng'} hint={hint} />
      <ul className="divide-y">
        {groupByBuilding(cells).map((g) => {
          const { onVoucher, onCreateExpense } = actionsFor?.(g.id) ?? {};
          return (
          <li key={g.id} className="px-4 py-2.5">
            <div className="text-sm font-medium">{g.name}</div>
            <ul className="mt-1 space-y-1">
              {g.cells.map((c) => (
                <li key={c.key} className="flex items-start gap-2 text-xs">
                  <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500" />
                  <div className="flex-1 min-w-0">
                    <span className="font-medium">{c.label}</span>
                    <span className="text-muted-foreground"> · {missingText(c)}</span>
                    <FeeEvidence cell={c} onVoucher={onVoucher} />
                    {onCreateExpense && (section === 'missing' || (!c.incomplete && !c.exceedsCommitment)) &&
                      !c.vouchers.some(v => v.needsReview) && (
                      <button type="button" className="mt-1 rounded border px-2 py-1 text-xs font-medium hover:bg-muted"
                        onClick={() => onCreateExpense(c)}>
                        {section === 'short' ? 'Lập phiếu phần còn thiếu' : 'Lập phiếu'}
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </li>
          );
        })}
      </ul>
    </div>
  );
}

function ReviewDetail({ checks, section, actionsFor }: { checks: ProfitReportChecksResult; section: 'over' | 'duplicate' | 'review'; actionsFor?: FeeActionsFor }) {
  const fees = checks.fixedFees;
  const [title, hint, cells] = section === 'over'
    ? [fixedFeeNotice(fees, 'over').title, 'Mở kỳ gốc và chứng từ. Số vượt chưa chứng minh có chi trùng.', fees.issues.filter(c => c.status === 'OVER')] as const
    : section === 'duplicate'
      ? ['Nghi trùng chứng từ', 'So các mã phiếu, công tơ và kỳ gốc. Kiểm tra có chia nhiều lần trả không.', fees.issues.filter(c => !!c.duplicateReason)] as const
      : ['Đối chiếu từng khoản', 'Số tiền là phần phân bổ trong tháng. Gợi ý điện nước chỉ để tham khảo. Số công tơ bên dưới chỉ phân biệt trong từng khoản.', fees.cells] as const;
  return (
    <div>
      <SectionTitle title={title} hint={hint} />
      {groupByBuilding(cells).map(g => <div key={g.id} className="border-b px-4 py-2.5">
        <p className="text-sm font-semibold">{g.name}</p>
        {g.cells.map(c => (
          <details key={c.key} open={section !== 'review'} className="py-1">
            <summary className="cursor-pointer text-xs font-medium">
              {c.label} · {c.vouchers.length} phiếu · {formatCurrency(c.actual)}
              {c.deferred ? ' · ' + feeDeferralLabel(c) : c.incomplete ? ' · chưa kiểm đủ' : c.duplicateReason ? ' · nghi trùng' : ''}
            </summary>
            <FeeEvidence cell={c} onVoucher={actionsFor?.(c.buildingId).onVoucher} />
            {section === 'review' && c.deferred && c.status === 'MISSING' && !c.vouchers.length &&
              actionsFor?.(c.buildingId).onCreateExpense && (
              <button type="button" className="mt-1 rounded border px-2 py-1 text-xs font-medium hover:bg-muted"
                onClick={() => actionsFor(c.buildingId).onCreateExpense?.(c)}>
                Lập phiếu
              </button>
            )}
          </details>
        ))}
      </div>)}
    </div>
  );
}

function StaleDetail({ checks }: { checks: ProfitReportChecksResult }) {
  const s = checks.stalePending;
  return (
    <div>
      <SectionTitle
        title={`Phiếu ${pendingVoucherLabel(s)} quá ${s.thresholdDays} ngày`}
        hint="Tổng tháng đang cộng các phiếu này nhưng số chốt lợi nhuận chưa tính — xử lý hoặc huỷ trước khi chốt."
      />
      <ul className="divide-y">
        {s.vouchers.map((v: StalePendingVoucher) => (
          <li key={v.voucherId} className="px-4 py-2 text-xs">
            <div className="text-sm font-medium">{v.voucherName || "Phiếu không tên"}</div>
            <div className="text-muted-foreground">
              {v.buildingName || "—"} · ngày phiếu {fmtDay(v.voucherDate)} · đã {v.ageDays} ngày
            </div>
            <div>
              {v.expense > 0 && <span>Chi {formatCurrency(v.expense)}</span>}
              {v.expense > 0 && v.income > 0 && " · "}
              {v.income > 0 && <span>Thu {formatCurrency(v.income)}</span>}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

interface ChipDef {
  key: string;
  tone: Tone;
  text: string;
  section?: Section;
}

const buildChips = (
  checks: ProfitReportChecksResult | null | undefined,
  room: RoomNotesSummary | null | undefined,
): ChipDef[] => {
  const chips: ChipDef[] = [];
  if (checks) {
    const f = checks.fixedFees;
    for (const key of ['missing', 'short', 'over'] as const) {
      const n = fixedFeeNotice(f, key);
      if (!n.cells.length) continue;
      chips.push({ key, section: key, tone: 'amber',
        text: `${n.title}: ${n.buildings} toà` + (n.amount > 0 ? ` · ≈${fmtShortVnd(n.amount)}` : '') +
          (n.vouchers ? ` · ${n.vouchers} phiếu` : '') });
    }
    if (f.duplicateBuildingCount > 0) {
      chips.push({ key: "duplicate", tone: "amber", section: "duplicate",
        text: `Nghi trùng: ${f.duplicateBuildingCount} toà · ${f.duplicateCount} khoản` });
    }
    if (f.cells.length) {
      const notice = fixedFeeReviewNotice(f);
      chips.push({ key: "review", tone: notice.needsReview ? 'amber' : 'neutral', section: "review", text: notice.title });
    }
    const s = checks.stalePending;
    if (s.count > 0) {
      chips.push({
        key: "stale",
        tone: "yellow",
        section: "stale",
        text: `${s.count} phiếu ${pendingVoucherLabel(s)} quá ${s.thresholdDays} ngày · ${fmtShortVnd(s.income + s.expense)}`,
      });
    }
  }
  if (room) {
    if (room.missingInvoiceRooms > 0) {
      chips.push({ key: "no-invoice", tone: "red", text: `${room.missingInvoiceRooms} phòng chưa có hoá đơn` });
    }
    if (room.unpaidInvoiceRooms > 0) {
      chips.push({
        key: "unpaid",
        tone: "amber",
        text:
          `${room.unpaidInvoiceRooms} hoá đơn chưa thu · ${fmtShortVnd(room.unpaidInvoiceAmount)}` +
          (room.overdueInvoiceRooms > 0 ? ` (${room.overdueInvoiceRooms} quá hạn)` : ""),
      });
    }
    if (room.endedUnsettled > 0) {
      chips.push({ key: "ended", tone: "red", text: `${room.endedUnsettled} HĐ kết thúc chưa thanh lý` });
    }
    if (room.vacantRooms > 0) {
      chips.push({ key: "vacant", tone: "amber", text: `${room.vacantRooms} phòng trống` });
    }
  }
  // Chỉ khi KHÔNG còn khoản thiếu/trùng nào — màu trung tính, không phải xanh "khớp".
  if (checks && !checks.fixedFees.historyIncomplete && checks.fixedFees.checkedBuildingCount > 0 &&
      checks.fixedFees.issues.length === 0 && !checks.fixedFees.deferredCount) {
    chips.push({ key: "fixed-ok", tone: "neutral", text: `Chi cố định đủ · ${checks.fixedFees.checkedBuildingCount} toà` });
  }
  return chips;
};

const HERO_TONE: Record<Tone, string> = {
  red: "ph-chip ph-chip--red",
  amber: "ph-chip ph-chip--amber",
  yellow: "ph-chip ph-chip--yellow",
  neutral: "ph-chip",
};

const MOBILE_TONE: Record<Tone, string> = {
  red: "bg-[#fdecea] border-[#f5c6c0] text-[#a33731]",
  amber: "bg-[#fff4e5] border-[#f6d6a8] text-[#a35a0c]",
  yellow: "bg-[#fdf8e1] border-[#efe0a2] text-[#7d5d0c]",
  neutral: "bg-[#faf8f4] border-[#e7e3da] text-[#514c42]",
};

const MOBILE_DOT: Record<Tone, string> = {
  red: "bg-[#d6453f]",
  amber: "bg-[#e0911f]",
  yellow: "bg-[#c9a227]",
  neutral: "bg-[#b5ae9f]",
};

/** Bảng chi tiết của một nhóm cảnh báo (dùng cả ở tấm cảnh báo điện thoại của Báo cáo LN). */
export function ProfitCheckDetail({
  section,
  checks,
  actionsFor,
  launch,
}: {
  section: ProfitCheckSection;
  checks: ProfitReportChecksResult;
  actionsFor?: FeeActionsFor;
  launch?: (action: () => void) => void;
}) {
  const scoped: FeeActionsFor | undefined = launch && actionsFor ? buildingId => {
    const { onVoucher, onCreateExpense } = actionsFor(buildingId);
    return {
      onVoucher: onVoucher && (id => launch(() => onVoucher(id))),
      onCreateExpense: onCreateExpense && (cell => launch(() => onCreateExpense(cell))),
    };
  } : actionsFor;
  if (section === "missing" || section === "short") return <MissingDetail section={section} checks={checks} actionsFor={scoped} />;
  if (section !== "stale") return <ReviewDetail section={section} checks={checks} actionsFor={scoped} />;
  return <StaleDetail checks={checks} />;
}

export default function ProfitReportChecks({
  checks,
  roomSummary,
  roomReview,
  variant = "hero",
  actionsFor,
}: ProfitReportChecksProps) {
  const [open, setOpen] = useState<Section | null>(null);
  const afterClose = useRef<(() => void) | null>(null);
  const chips = buildChips(checks, roomReview ? null : roomSummary);
  if (chips.length === 0) return null;

  if (variant === "hero") {
    return (
      <>
        {chips.map((c) =>
          c.section && checks ? (
            <Popover key={c.key} open={open === c.section} onOpenChange={v => setOpen(v ? c.section! : null)}>
              <PopoverTrigger asChild>
                <button type="button" className={HERO_TONE[c.tone]} title="Bấm để xem chi tiết">
                  {c.tone !== "neutral" && <span className="ph-chip__dot" />}
                  {c.text}
                </button>
              </PopoverTrigger>
              <PopoverContent align="start" className="w-[min(92vw,460px)] max-h-[70vh] overflow-y-auto p-0"
                onCloseAutoFocus={e => {
                  const action = afterClose.current;
                  if (!action) return;
                  afterClose.current = null;
                  e.preventDefault();
                  action();
                }}>
                <ProfitCheckDetail section={c.section} checks={checks} actionsFor={actionsFor}
                  launch={action => { afterClose.current = action; setOpen(null); }} />
              </PopoverContent>
            </Popover>
          ) : (
            <span key={c.key} className={HERO_TONE[c.tone]}>
              {c.tone !== "neutral" && <span className="ph-chip__dot" />}
              {c.text}
            </span>
          ),
        )}
      </>
    );
  }

  const shown = open && checks && chips.some((c) => c.section === open) ? open : null;
  return (
    <div className="rounded-[13px] border border-[#e7e3da] bg-white px-[11px] py-[9px] shadow-[0_1px_2px_rgba(27,24,19,.05)]">
      <div className="flex flex-wrap gap-1.5">
        {chips.map((c) => {
          const cls = `inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11.5px] font-bold ${MOBILE_TONE[c.tone]}`;
          const dot = c.tone !== "neutral" ? <span className={`h-[7px] w-[7px] rounded-full ${MOBILE_DOT[c.tone]}`} /> : null;
          const section = c.section;
          return section ? (
            <button
              key={c.key}
              type="button"
              className={cls}
              aria-expanded={shown === section}
              onClick={() => setOpen((cur) => (cur === section ? null : section))}
            >
              {dot}
              {c.text}
            </button>
          ) : (
            <span key={c.key} className={cls}>
              {dot}
              {c.text}
            </span>
          );
        })}
      </div>
      {shown && checks && (
        <div className="mt-2 -mx-[11px] border-t">
          <ProfitCheckDetail section={shown} checks={checks} actionsFor={actionsFor} />
        </div>
      )}
    </div>
  );
}
