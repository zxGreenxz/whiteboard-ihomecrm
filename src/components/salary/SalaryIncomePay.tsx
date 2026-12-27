import { useSalaryFormFeedback } from "./useSalaryFormFeedback";
// Tab "Thu nhập & thanh toán" — gộp Thu nhập theo người + Thanh toán (bản Claude
// Design 26/09/2026). Trái: người nhận · Giữa: khoản theo 3 nhóm nguồn · Phải: khung
// trả lương: chọn sổ quỹ, số tiền, ảnh rồi bấm Chi, tiền ra khỏi sổ ngay (onPay). Phiếu lương cũ
// còn chưa chi thì bấm Chi / Huỷ ngay tại đây, bằng đúng hộp của trang Thu chi.
// Super admin / chủ công ty sửa được số tiền từng khoản thu nhập (onEditAmount →
// salary_line_override_set_v1); số đã sửa đã áp sẵn trong SalManager (useManagerSalary).
import { useMemo, useState, type CSSProperties } from "react";
import { NutPhieu } from "@/components/thu-chi/NutPhieu";
import { useHopPhieu, type HopPhieuNhanh } from "@/components/thu-chi/useHopPhieu";
import { useThuChiNut } from "@/hooks/thu-chi/useThuChiNut";
import type { SalaryPayOne } from "@/hooks/useSalaryPayment";
import { formatSalaryAmountInput, parseSalaryAmount, typedSalaryAmount } from "@/lib/salaryAmountInput";
import { salaryRemainOf, type SalAdjustment, type SalAdvanceItem, type SalManager } from "@/lib/managerSalary";
import { profitDeductionsOf, profitOffsetFor, salaryProfitPayoutBlock } from "@/lib/salaryProfit";
import type { EditableLine } from "./SalaryAmountEditDialog";
import { INCOME_GROUP as GROUP, incomeItemsOf as itemsOf, type IncomeGroupKey as GroupKey, type IncomeItem as Item } from "./salaryIncomeItems";
import type { PendingPayout } from "@/hooks/useSalaryFund";
import { SalaryPayFields } from "./SalaryPayFields";
import { SalaryRentNotice } from "./SalaryRentNotice";
import { salFmt } from "./salaryFormat";
import { chuTrangThai } from "@/lib/thuChi/hopDong";
import { MONO, MUTED, StChip, type ChipTone } from "./salaryFundUi";
import { useSalaryPayForm, type SalaryAccount } from "./useSalaryPayForm";
import { useSalaryPayLockFeedback } from "./useSalaryPayLockFeedback";

interface Props {
  managers: SalManager[];
  period: { label: string; year: number };
  selectedId: string | null;
  onSelect: (id: string) => void;
  /** Phiếu lương chưa chi của kỳ. */
  pending: PendingPayout[];
  /** Sổ quỹ người bấm đang giữ. */
  accounts: SalaryAccount[];
  canPay: boolean;
  canLockOnPay?: boolean;
  onUnlockStaff?: (manager: SalManager) => void;
  /** `choice` (cổ đông, kỳ chưa chốt): phần lợi nhuận đầu tư được chọn trả — luỹ kế của tháng. */
  onPay: (payment: SalaryPayOne) => Promise<unknown>;
  /** Đang trả lương cho ai đó — khoá nút để không trả hai lần. */
  payBusy: boolean;
  /** Bảng lương đang tải lại: số còn phải trả có thể là số cũ, nên khoá nút Chi trong lúc đó. */
  refreshing?: boolean;
  onOpenLedger: (f: { who: string }) => void;
  onAdjust: (m: SalManager, edit?: SalAdjustment | null) => void;
  onRemoveAdjustment: (adjId: string) => void;
  /** Super admin / chủ công ty của tổ chức (server quyết qua salary_can_edit_amounts_v1). */
  canEditAmounts: boolean;
  onEditAmount: (m: SalManager, line: EditableLine) => void;
  /**
   * Gán phiếu hoa hồng chưa chi cho chính người này → chuyển sang sổ ảo
   * "Hoa hồng QL chờ trả lương", tiền trả qua lương (assign_commission_manager_v1).
   * Không truyền = không hiện nút. Server tự kiểm quyền sửa phiếu.
   */
  onAssignCommission?: (m: SalManager, voucherId: string, expectedVersion?: number) => void;
  assignBusy?: boolean;
}

const card: CSSProperties = { background: "hsl(var(--card))", border: "1px solid hsl(var(--border))", borderRadius: 12, boxShadow: "var(--shadow-sm)" };

export default function SalaryIncomePay(props: Props) {
  const { managers, period, pending, onSelect } = props;
  const m = managers.find((x) => x.id === props.selectedId) || managers[0];
  const [trace, setTrace] = useState<Item | null>(null);
  const hop = useHopPhieu();
  const nut = useThuChiNut(useMemo(() => pending.map((p) => p.voucherId), [pending]));
  if (!m) return null;
  const pendingOf = (id: string) => pending.filter((p) => p.staffId === id);
  const editOf = (i: Item): (() => void) | undefined =>
    props.canEditAmounts && m.status !== "LOCKED" && i.key && i.amount != null
      ? () => props.onEditAmount(m, { key: i.key as string, label: i.label, computed: i.computed ?? i.amount ?? 0, current: i.amount ?? 0, ovr: i.ovr ?? null })
      : undefined;

  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 18, alignItems: "flex-start" }}>
      <div style={{ ...card, flex: "1 1 250px", maxWidth: 320, minWidth: 240 }}>
        <div style={{ padding: "14px 16px", borderBottom: "1px solid hsl(var(--border))", fontSize: 14, fontWeight: 700 }}>Người nhận · {period.label}/{period.year}</div>
        {managers.map((x) => {
          const a = x.id === m.id;
          const unspent = pendingOf(x.id);
          const inReq = unspent.reduce((s, q) => s + q.amount, 0);
          const left = Math.max(0, salaryRemainOf(x) - inReq);
          return (
            <button key={x.id} onClick={() => onSelect(x.id)}
              style={{ display: "flex", alignItems: "center", gap: 11, width: "100%", textAlign: "left", border: 0, borderBottom: "1px solid hsl(var(--border) / .6)", background: a ? "hsl(var(--primary) / .08)" : "hsl(var(--card))", padding: "12px 16px", boxShadow: a ? "inset 3px 0 0 hsl(var(--primary))" : "none", cursor: "pointer" }}>
              <span className="sal-ava" style={{ width: 38, height: 38, fontSize: 14, background: x.tone === "primary" ? "hsl(var(--primary))" : "hsl(var(--status-info))" }}>{x.initials}</span>
              <span style={{ flex: 1, minWidth: 0 }}><b style={{ display: "block", fontSize: 13.5 }}>{x.name}</b><span style={{ fontSize: 11.5, color: MUTED }}>{x.role}</span></span>
              <span style={{ textAlign: "right" }}>
                <span style={{ ...MONO, display: "block", fontWeight: 700, color: "hsl(var(--primary))" }}>{salFmt(left)}</span>
                <span style={{ fontSize: 10.5, color: MUTED }}>{inReq ? `còn phải trả · ${salFmt(inReq)} chưa chi` : "còn phải trả"}</span>
              </span>
            </button>
          );
        })}
      </div>

      <PersonDetail key={`${m.id}:${period.year}:${period.label}`} m={m} {...props} pendingList={pendingOf(m.id)} onTrace={setTrace} editOf={editOf} nut={nut} hop={hop} />

      {trace && <TraceDrawer item={trace} who={m.name} period={`${period.label}/${period.year}`} onClose={() => setTrace(null)}
        onOpenLedger={trace.g === "vh" && !trace.adj && !trace.id.startsWith("rec:") ? () => { setTrace(null); props.onOpenLedger({ who: m.id }); } : undefined}
        onEdit={trace.adj && m.status !== "LOCKED" ? () => { const a = trace.adj; setTrace(null); props.onAdjust(m, a); } : undefined}
        onRemove={trace.adj?.id && m.status !== "LOCKED" ? () => { const id = trace.adj!.id!; setTrace(null); props.onRemoveAdjustment(id); } : undefined}
        onEditAmount={(() => { const f = editOf(trace); return f ? () => { setTrace(null); f(); } : undefined; })()}
        onAssign={trace.assignVoucherId && props.onAssignCommission
          ? () => { const vid = trace.assignVoucherId!; const ver = trace.assignVersion; setTrace(null); props.onAssignCommission!(m, vid, ver); }
          : undefined}
        assignLabel={`Chuyển sang trả qua lương (gán ${m.short})`} assignBusy={!!props.assignBusy} />}
      {hop.hop}
    </div>
  );
}

function PersonDetail({ m, period, accounts, canPay, canLockOnPay, onUnlockStaff, onPay, payBusy, refreshing = false, onAdjust, pendingList, onTrace, editOf, nut, hop }: Props & {
  m: SalManager; pendingList: PendingPayout[]; onTrace: (i: Item) => void;
  editOf: (i: Item) => (() => void) | undefined;
  nut: ReturnType<typeof useThuChiNut>; hop: HopPhieuNhanh;
}) {
  const feedback = useSalaryFormFeedback("trả lương");
  const { lockRejected, pay } = useSalaryPayLockFeedback(onPay);
  const form = useSalaryPayForm({ accounts, period });
  const items = useMemo(() => itemsOf(m), [m]);
  const [off, setOff] = useState<Record<string, boolean>>({});
  // Chưa gõ thì ô tiền đi theo số còn phải trả của các khoản đang chọn; trả làm nhiều đợt thì gõ số nhỏ hơn.
  const [typed, setTyped] = useState<string | null>(null);
  const hasPending = pendingList.length > 0;
  const pendingSum = pendingList.reduce((s, q) => s + q.amount, 0);
  // Kỳ đã chốt: trả đúng số đóng băng — khoản HH/ứng/đầu tư live có thể trôi sau khi
  // chốt (phiếu HH duyệt ở nơi khác, ứng huỷ…), nên không cho chọn từng khoản.
  const fz = m.status === "LOCKED" ? m.frozen ?? null : null;
  const lockedPay = m.status === "LOCKED";
  const lockBeforePay = !!canLockOnPay && !lockedPay;
  // Cổ đông: bảng chốt trước mốc "đã trả đủ" / chưa gồm phần trừ đã trừ ⇒ chặn trả, phải chốt lại.
  const profitBlock = salaryProfitPayoutBlock(m);
  const blocked = hasPending || !canPay || payBusy || !!profitBlock;
  // Khoản âm, hoa hồng đã chi từ sổ thật và đầu tư đã trả theo mốc luôn đi kèm (bỏ chọn hai cái
  // sau không đổi tiền chuyển, chỉ làm lệch thu nhập); bỏ chọn cũ không áp cho khoản đã thành âm.
  const forced = (i: Item) => (i.amount ?? 0) < 0 || (i.paidElsewhere ?? 0) > 0 || !!i.markerPaid;
  const chosen = items.filter((i) => i.payable && (lockedPay || forced(i) || !off[i.id]));
  const bySrc = (g: GroupKey) => chosen.filter((i) => i.g === g).reduce((s, i) => s + (i.amount ?? 0), 0);
  const vS = fz && m.calc ? m.calc.gross - fz.investment - fz.commission : bySrc("vh");
  const sS = fz ? fz.commission : bySrc("sale");
  const dS = fz ? fz.investment : bySrc("dh");
  const totalOb = vS + sS + dS;
  // Sổ tổng (chỉ cổ đông; nhân viên thường đều bằng 0): "ứng" của bảng đã gồm phần trừ tạm ứng lợi
  // nhuận và phần đã trả theo mốc. Kỳ chưa chốt: trừ tạm ứng chỉ trong phần đầu tư đang chọn trả.
  const { offset: profitOffset, marker: markerPaid } = profitDeductionsOf(m);
  const investmentSelected = chosen.filter((i) => i.g === "dh" && !i.markerPaid).reduce((s, i) => s + (i.amount ?? 0), 0);
  const offsetApplied = lockedPay ? profitOffset : profitOffsetFor(m, investmentSelected);
  const advance = fz ? fz.advance : m.advance - profitOffset + offsetApplied;
  const salaryAdvance = advance - offsetApplied - markerPaid;
  // Số đầu tư bảng lương tính khác số máy chủ (vừa có ghi đè / chốt lợi nhuận) ⇒ chốt và trả sẽ bị từ chối.
  const serverInvestment = m.profit?.investmentMonth ?? null;
  const investmentDrift = !lockedPay && m.investmentLocked && serverInvestment !== null && Math.abs(m.investment - serverInvestment) >= 0.005
    ? serverInvestment : null;
  // Hoa hồng sổ thật đã ghi chi. Kỳ chốt: suy từ số đóng băng (gross − ứng − phòng −
  // thực nhận) để các dòng luôn cộng khớp, kể cả kỳ chốt trước khi có tách này (= 0).
  const paidOut = lockedPay && m.calc
    ? Math.max(0, m.calc.gross - advance - m.roomRent - m.calc.takehome)
    : chosen.reduce((s, i) => s + (i.paidElsewhere ?? 0), 0);
  // Hoa hồng còn ở sổ thật chưa chi: không nằm trong tiền chuyển (tiền vẫn có thể ra từ sổ đó).
  const unpaid = items.filter((i) => (i.unpaidFromBook ?? 0) > 0);
  const unpaidSum = unpaid.reduce((s, i) => s + (i.unpaidFromBook ?? 0), 0);
  // Chọn đủ mọi khoản ⇒ cùng số với cột người nhận: salaryRemainOf (thực nhận − đã trả − hoa hồng chưa chi) − phiếu lương chưa chi.
  const cash = lockedPay && m.calc
    ? Math.max(0, m.calc.takehome - m.paid - pendingSum)
    : Math.max(0, totalOb - advance - m.roomRent - paidOut - m.paid - pendingSum);
  const owed = Math.round(cash);
  const amountText = typed ?? String(owed);
  const amount = parseSalaryAmount(amountText);
  const amountIssue = owed <= 0 ? "Không còn tiền phải trả."
    : !amountText.trim() || amount.value === 0 ? "Nhập số tiền lớn hơn 0 đồng."
      : amount.error ?? ((amount.value ?? 0) > owed ? `Chỉ còn phải trả ${salFmt(owed)}.` : undefined);
  const submit = (withoutLock?: boolean) => feedback.run(
    () => form.send(place => pay({ ...place, staffId: m.id, staffName: m.name, amount: amount.value ?? 0,
      choice: m.profit && !lockedPay ? { investmentSelected } : undefined, ...(withoutLock ? { withoutLock } : {}) })),
    () => setTyped(null), { amount: amountIssue, ...form.invalid }, { retryable: true },
  );
  const payDisabled = blocked || refreshing || owed <= 0 || feedback.saving || feedback.blocked;

  const Row = ({ k, v, dot, strong, fg }: { k: string; v: string; dot?: string; strong?: boolean; fg?: string }) => (
    <div style={{ display: "flex", justifyContent: "space-between", gap: 10, fontSize: 12.5, color: fg ?? (strong ? "hsl(var(--foreground))" : "hsl(var(--status-neutral-fg))"), fontWeight: strong ? 700 : 500, borderTop: strong ? "1px solid hsl(var(--border))" : "none", paddingTop: strong ? 7 : 0 }}>
      <span style={{ display: "flex", alignItems: "center", gap: 7 }}><span style={{ width: 8, height: 8, borderRadius: 2, background: dot ?? "transparent" }} />{k}</span>
      <span style={{ ...MONO, whiteSpace: "nowrap" }}>{v}</span>
    </div>
  );

  const advanceLine = (a: SalAdvanceItem) => {
    if (a.kind === "PROFIT_ADVANCE") return {
      label: a.label, chip: "Tạm ứng LN", tone: "warning" as ChipTone, amount: lockedPay ? a.amount : offsetApplied,
      sub: lockedPay || offsetApplied >= a.amount
        ? "Đang tạm ứng lợi nhuận — trừ trong phần lợi nhuận đầu tư tháng này, phần còn lại chuyển tháng sau"
        : `Chỉ trừ trong phần lợi nhuận đầu tư đang chọn trả (cả tháng: ${salFmt(a.amount)})`,
    };
    if (a.kind === "PROFIT_MARKER") return {
      label: a.label, chip: "Đã trả theo mốc", tone: "neutral" as ChipTone, amount: a.amount,
      sub: "Phần đầu tư tháng này đã trả trước mốc \"đã trả đủ\" — tính vào thu nhập, không chuyển lại",
    };
    return { label: a.label, sub: `Ứng ngày ${a.date} · đã chi, trừ vào lương kỳ`, chip: "Đã ứng", tone: "neutral" as ChipTone, amount: a.amount };
  };
  const ded = [
    ...m.advanceItems.map(advanceLine),
    ...m.roomRentItems.map((r) => ({ label: "Tiền phòng", sub: r.label, chip: "Trừ lương", tone: "danger" as ChipTone, amount: r.amount })),
  ];

  return <>
    <div style={{ flex: "10 1 460px", minWidth: 0, display: "flex", flexDirection: "column", gap: 14 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
        <span className="sal-ava" style={{ width: 46, height: 46, borderRadius: 13, fontSize: 16, background: m.tone === "primary" ? "hsl(var(--primary))" : "hsl(var(--status-info))" }}>{m.initials}</span>
        <div style={{ flex: 1, minWidth: 0 }}><div style={{ fontSize: 18, fontWeight: 800, letterSpacing: "-.02em" }}>{m.name}</div><div style={{ fontSize: 12.5, color: MUTED }}>{m.role}</div></div>
        {m.status !== "LOCKED" && <button className="sal-btn sal-btn--outline sal-btn--sm" onClick={() => onAdjust(m)}>+ Thưởng / trừ</button>}
        {lockedPay && <StChip tone="success">{m.paid > 0 ? "Đã chốt" : "Đã chốt, chưa trả"}</StChip>}
        {lockedPay && onUnlockStaff && <button className="sal-btn sal-btn--outline sal-btn--sm" onClick={() => onUnlockStaff(m)}>Mở khoá người này</button>}
      </div>
      {pendingList.map((q) => (
        <div key={q.voucherId} style={{ ...card, boxShadow: "none", borderColor: "hsl(var(--status-info) / .45)", padding: "12px 16px", display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
          <StChip tone="info">{chuTrangThai("CHUA_CHI")}</StChip>
          <span style={{ flex: 1, minWidth: 200 }}><b style={{ fontSize: 13 }}>Phiếu lương · {salFmt(q.amount)}</b><br />
            <span style={{ fontSize: 11.5, color: MUTED }}>Lập {q.voucherDate ? q.voucherDate.split("-").reverse().join("/") : "—"} · Chi hoặc huỷ phiếu này rồi mới trả tiếp.</span></span>
          <NutPhieu voucherId={q.voucherId} organizationId={q.organizationId} hoi={nut} hop={hop} className="flex flex-wrap items-center gap-2"
            chiClassName="sal-btn sal-btn--primary sal-btn--sm" huyClassName="sal-btn sal-btn--outline sal-btn--sm" lyDoClassName="basis-full text-xs text-muted-foreground" />
        </div>
      ))}
      {(["vh", "sale", "dh"] as GroupKey[]).map((g) => {
        const list = items.filter((i) => i.g === g);
        if (!list.length) return null;
        return (
          <div key={g} style={{ ...card, boxShadow: "none", borderLeft: `4px solid ${GROUP[g].color}` }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "12px 16px", borderBottom: "1px solid hsl(var(--border) / .6)", flexWrap: "wrap" }}>
              <b style={{ flex: 1, fontSize: 13.5, color: GROUP[g].color }}>{GROUP[g].title}</b><span style={{ fontSize: 11.5, color: MUTED }}>{GROUP[g].src}</span>
            </div>
            {list.map((i) => {
              const ok = i.payable && !blocked && !lockedPay && !forced(i); // khoản trừ / HH đã chi từ sổ luôn đi kèm
              return (
                <div key={i.id} style={{ display: "flex", alignItems: "center", gap: 12, padding: "10px 16px", borderBottom: "1px solid hsl(var(--border) / .45)", opacity: i.payable ? 1 : .7, flexWrap: "wrap" }}>
                  <input type="checkbox" aria-label={"Đưa vào thanh toán: " + i.label} checked={i.payable && (lockedPay || forced(i) || !off[i.id])} disabled={!ok}
                    onChange={() => { setTyped(null); setOff((s) => ({ ...s, [i.id]: !s[i.id] })); }} style={{ accentColor: "hsl(var(--primary))", width: 16, height: 16, margin: 0 }} />
                  <button onClick={() => onTrace(i)} style={{ flex: 1, minWidth: 180, border: 0, background: "transparent", padding: 0, textAlign: "left", cursor: "pointer" }}>
                    <b style={{ display: "block", fontSize: 12.5, fontWeight: 600 }}>{i.label}</b><span style={{ fontSize: 11, color: MUTED }}>{i.why}</span>
                  </button>
                  <StChip tone={i.chip.tone}>{i.chip.t}</StChip>
                  <span style={{ ...MONO, minWidth: 100, textAlign: "right", fontWeight: 600, textDecoration: i.strike ? "line-through" : "none", color: i.amount == null ? "hsl(var(--status-warning-fg))" : (i.amount < 0 ? "hsl(var(--status-danger-fg))" : undefined) }}>{i.amount == null ? "Chưa đủ cơ sở" : salFmt(i.amount)}</span>
                  {(() => {
                    const edit = editOf(i);
                    return edit ? (
                      <button className="sal-btn sal-btn--ghost sal-btn--icon sal-btn--sm" aria-label={"Sửa số tiền: " + i.label} title="Sửa số tiền" onClick={edit}>✎</button>
                    ) : null;
                  })()}
                </div>
              );
            })}
          </div>
        );
      })}
      {ded.map((d, k) => (
        <div key={k} style={{ ...card, boxShadow: "none", borderLeft: `4px solid ${GROUP.ded.color}`, display: "flex", alignItems: "center", gap: 12, padding: "12px 16px", flexWrap: "wrap" }}>
          <span style={{ flex: 1, minWidth: 180 }}><b style={{ display: "block", fontSize: 12.5, fontWeight: 600 }}>{d.label}</b><span style={{ fontSize: 11, color: MUTED }}>{d.sub}</span></span>
          <StChip tone={d.tone}>{d.chip}</StChip>
          <span style={{ ...MONO, minWidth: 100, textAlign: "right", fontWeight: 600, color: "hsl(var(--status-danger-fg))" }}>−{salFmt(d.amount)}</span>
        </div>
      ))}
    </div>

    <div ref={feedback.root} style={{ ...card, boxShadow: "var(--shadow-md)", position: "sticky", top: 16, flex: "1 1 300px", maxWidth: 380, minWidth: 280 }}>
      <div style={{ padding: "14px 16px", borderBottom: "1px solid hsl(var(--border))" }}><b style={{ fontSize: 14 }}>Trả lương cho {m.short}</b><div style={{ fontSize: 11.5, color: MUTED }}>Kỳ {period.label}/{period.year}</div></div>
      <div style={{ padding: "14px 16px", display: "flex", flexDirection: "column", gap: 12 }}>
        <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
          <Row k="Quỹ lương vận hành" v={salFmt(vS)} dot={GROUP.vh.color} />
          <Row k="Chi phí tòa · khoản Sale nguồn" v={salFmt(sS)} dot={GROUP.sale.color} />
          <Row k="Phân bổ lợi nhuận" v={salFmt(dS)} dot={GROUP.dh.color} />
          <Row k={lockedPay ? "Tổng thu nhập đã chốt" : "Tổng thu nhập được chọn"} v={salFmt(totalOb)} strong />
          {salaryAdvance > 0 && <Row k="Đã ứng (trừ lúc ứng)" v={"−" + salFmt(salaryAdvance)} fg="hsl(var(--status-danger-fg))" />}
          {offsetApplied > 0 && <Row k="Trừ tạm ứng lợi nhuận" v={"−" + salFmt(offsetApplied)} fg="hsl(var(--status-danger-fg))" />}
          {markerPaid > 0 && <Row k="Lợi nhuận đã trả theo mốc (không chuyển lại)" v={"−" + salFmt(markerPaid)} fg="hsl(var(--status-danger-fg))" />}
          {paidOut > 0 && <Row k="Hoa hồng chi từ sổ thật (không chuyển lại)" v={"−" + salFmt(paidOut)} fg="hsl(var(--status-danger-fg))" />}
          {m.paid > 0 && <Row k="Đã trả trước đó" v={"−" + salFmt(m.paid)} fg="hsl(var(--status-danger-fg))" />}
          {pendingSum > 0 && <Row k="Đã lập phiếu, chưa chi" v={"−" + salFmt(pendingSum)} fg="hsl(var(--status-info-fg))" />}
        </div>
        {unpaidSum > 0 && (
          <div role="note" data-testid="salary-unpaid-commission" style={{ fontSize: 12, borderRadius: 8, padding: "10px 12px", background: "hsl(var(--status-warning-bg))", color: "hsl(var(--status-warning-fg))" }}>
            <b>Còn {salFmt(unpaidSum)} hoa hồng chưa chi</b> ({unpaid.length} phiếu) — chưa nằm trong số phải trả. Bấm tên khoản để chuyển sang trả qua lương, hoặc Chi phiếu đó ở trang Thu chi.
          </div>
        )}
        <SalaryRentNotice manager={m} />
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", borderTop: "2px solid hsl(var(--border))", paddingTop: 10 }}>
          <span style={{ fontSize: 12, fontWeight: 700, textTransform: "uppercase", letterSpacing: ".04em", color: "hsl(var(--primary))" }}>Còn phải trả</span>
          <span style={{ ...MONO, fontWeight: 800, fontSize: 18, color: "hsl(var(--primary))" }}>{salFmt(owed)}</span>
        </div>
        <div className="sal-field"><label htmlFor={`pay-amount-${m.id}`}>Số tiền chi lần này</label>
          <input id={`pay-amount-${m.id}`} className="sal-input mono" inputMode="numeric" {...feedback.field("amount")} value={formatSalaryAmountInput(amountText)}
            onChange={(e) => setTyped(typedSalaryAmount(amountText, e))} disabled={blocked || feedback.saving} />{feedback.issue("amount")}</div>
        <SalaryPayFields form={form} feedback={feedback} disabled={blocked} />
        {profitBlock && <div role="alert" style={{ fontSize: 12, borderRadius: 8, padding: "10px 12px", background: "hsl(var(--status-danger-bg))", color: "hsl(var(--status-danger-fg))" }}>{profitBlock}</div>}
        {investmentDrift !== null && <div role="note" style={{ fontSize: 12, borderRadius: 8, padding: "10px 12px", background: "hsl(var(--status-warning-bg))", color: "hsl(var(--status-warning-fg))" }}>Phần lợi nhuận đầu tư trên bảng ({salFmt(m.investment)}) khác số đã chốt hiện tại ({salFmt(investmentDrift)}) — bấm Tính lại trước khi trả hoặc chốt lương.</div>}
        {(m.profit?.needsReviewCount ?? 0) > 0 && <div role="note" style={{ fontSize: 12, borderRadius: 8, padding: "10px 12px", background: "hsl(var(--status-warning-bg))", color: "hsl(var(--status-warning-fg))" }}>Còn {m.profit?.needsReviewCount} phiếu lương cần chủ xem lại phần lợi nhuận — chi lợi nhuận cho {m.short} tạm khoá tới khi chủ xác nhận. Lương vẫn trả được.</div>}
        <button className="sal-btn sal-btn--primary" style={{ justifyContent: "center" }}
          disabled={payDisabled} onClick={() => void submit()}>
          {!canPay ? "Không có quyền trả lương" : profitBlock ? "Chưa trả được — cần chốt lại" : hasPending ? "Còn phiếu chưa chi" : owed <= 0 ? "Không còn tiền phải trả" : payBusy || feedback.saving ? "Đang chi…" : lockBeforePay ? "Trả và chốt" : "Chi"}
        </button>{feedback.notice}
        {lockBeforePay && lockRejected && <button className="sal-btn sal-btn--outline" disabled={payDisabled} onClick={() => void submit(true)}>Trả, chưa chốt</button>}
        {lockedPay && <span style={{ fontSize: 11.5, color: "hsl(var(--status-warning-fg))" }}>Kỳ đã chốt — trả theo số đã chốt, không chọn từng khoản.</span>}
        <span style={{ fontSize: 11.5, color: MUTED }}>
          {lockBeforePay
            ? "Trả và chốt giữ số lương của người này trước khi chi. Các đợt sau dùng số đã chốt."
            : "Bấm Chi là tiền ra khỏi sổ quỹ ngay. Trả làm nhiều đợt thì sửa số tiền rồi Chi từng lần."}
          {" "}Bấm tên khoản để xem căn cứ.
        </span>
      </div>
    </div>
  </>;
}

function TraceDrawer({ item, who, period, onClose, onOpenLedger, onEdit, onRemove, onEditAmount, onAssign, assignLabel, assignBusy }: {
  item: Item; who: string; period: string; onClose: () => void; onOpenLedger?: () => void; onEdit?: () => void; onRemove?: () => void;
  onEditAmount?: () => void; onAssign?: () => void; assignLabel?: string; assignBusy?: boolean;
}) {
  const G = GROUP[item.g];
  return <>
    <div onClick={onClose} style={{ position: "fixed", inset: 0, zIndex: 60, background: "rgba(14,20,30,.42)" }} />
    <div role="dialog" aria-label={item.label} style={{ position: "fixed", zIndex: 61, top: 0, right: 0, bottom: 0, width: "min(420px,100vw)", background: "hsl(var(--card))", boxShadow: "var(--shadow-xl)", display: "flex", flexDirection: "column" }}>
      <div style={{ display: "flex", alignItems: "flex-start", gap: 12, padding: "18px 20px 14px", borderBottom: "1px solid hsl(var(--border))" }}>
        <div style={{ flex: 1 }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: G.color, textTransform: "uppercase", letterSpacing: ".05em" }}>{G.title}</div>
          <h3 style={{ margin: "2px 0 0", fontSize: 16, fontWeight: 700 }}>{item.label}</h3>
          <p style={{ margin: "2px 0 0", fontSize: 12.5, color: MUTED }}>{who} · {period}</p>
        </div>
        <button onClick={onClose} aria-label="Đóng" className="sal-btn sal-btn--ghost sal-btn--icon sal-btn--sm">✕</button>
      </div>
      <div style={{ padding: "16px 20px", overflow: "auto", display: "flex", flexDirection: "column", gap: 14 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
          <StChip tone={item.chip.tone}>{item.chip.t}</StChip>
          <span style={{ ...MONO, fontWeight: 800, fontSize: 20 }}>{item.amount == null ? "Chưa đủ cơ sở" : salFmt(item.amount)}</span>
        </div>
        <div style={{ fontSize: 11, fontWeight: 700, textTransform: "uppercase", letterSpacing: ".05em", color: MUTED }}>Truy ngược căn cứ</div>
        <div style={{ display: "flex", flexDirection: "column" }}>
          {item.trace.map(([k, v], i) => (
            <div key={i} style={{ display: "flex", gap: 12 }}>
              <span style={{ display: "flex", flexDirection: "column", alignItems: "center" }}><span style={{ width: 10, height: 10, borderRadius: "50%", background: G.color, marginTop: 4 }} /><span style={{ flex: 1, width: 2, background: "hsl(var(--border))" }} /></span>
              <span style={{ paddingBottom: 14, minWidth: 0 }}><span style={{ display: "block", fontSize: 11.5, color: MUTED }}>{k}</span><b style={{ fontSize: 13, fontWeight: 600 }}>{v}</b></span>
            </div>
          ))}
        </div>
        {onOpenLedger && <button className="sal-btn sal-btn--outline" onClick={onOpenLedger}>Xem bảng kê công việc</button>}
        {onAssign && (
          <>
            <button className="sal-btn sal-btn--primary" disabled={assignBusy} onClick={onAssign}>{assignBusy ? "Đang chuyển…" : assignLabel}</button>
            <span style={{ fontSize: 11.5, color: MUTED }}>Khoản này sẽ trả chung trong lương, không chi riêng từ sổ quỹ nữa. Chi phí của tòa không đổi.</span>
          </>
        )}
        {onEditAmount && <button className="sal-btn sal-btn--outline" onClick={onEditAmount}>{item.ovr ? "Sửa lại số tiền / bỏ sửa tay" : "Sửa số tiền"}</button>}
        {(onEdit || onRemove) && (
          <div style={{ display: "flex", gap: 8 }}>
            {onEdit && <button className="sal-btn sal-btn--outline" onClick={onEdit}>Sửa khoản</button>}
            {onRemove && <button className="sal-btn sal-btn--ghost" style={{ color: "hsl(var(--status-danger-fg))" }} onClick={onRemove}>Xoá khoản</button>}
          </div>
        )}
      </div>
    </div>
  </>;
}
