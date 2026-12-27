// Các hộp của bảng lương trên máy tính: thưởng / trừ, trả lương hàng loạt, chốt tháng.
import { useState, type ReactNode } from "react";
import type { SalaryPayMany } from "@/hooks/useSalaryPayment";
import type { SalManager, SalAdjustment } from "@/lib/managerSalary";
import { parseSalaryAmount, formatSalaryAmountInput, typedSalaryAmount } from "@/lib/salaryAmountInput";
import { salaryBulkRows, salaryPayRow, salarySkippedText } from "./salaryBulkRows";
import { SAL_ICONS } from "./salaryIcons";
import { SalaryPayFields } from "./SalaryPayFields";
import { SalaryRentNotice } from "./SalaryRentNotice";
import { Modal } from "./salaryCommon";
import { salFmt } from "./salaryFormat";
import { useSalaryFormFeedback } from "./useSalaryFormFeedback";
import { useSalaryPayForm, type SalaryAccount } from "./useSalaryPayForm";

const I = SAL_ICONS;

export interface SalAdjustPayload { id?: string; kind: "BONUS" | "DEDUCTION"; label: string; amount: number; note?: string | null; }

export function AdjustDialog({ m, edit, onClose, onSave }: { m: SalManager; edit?: SalAdjustment | null; onClose: () => void; onSave: (p: SalAdjustPayload) => Promise<unknown> | void }) {
  const feedback = useSalaryFormFeedback("lưu khoản thưởng/trừ");
  const [kind, setKind] = useState<"Thưởng" | "Trừ">(edit ? (edit.amount < 0 ? "Trừ" : "Thưởng") : "Thưởng");
  const [label, setLabel] = useState(edit ? edit.label : "");
  const [amount, setAmount] = useState(edit ? String(Math.abs(edit.amount)) : "");
  const [note, setNote] = useState(edit?.note || "");
  const parsedAmount = parseSalaryAmount(amount);
  const numVal = parsedAmount.value ?? 0;
  const save = () => feedback.run(() => onSave({ id: edit?.id, kind: kind === "Trừ" ? "DEDUCTION" : "BONUS", label: label.trim(), amount: numVal, note: note.trim() || null }), onClose, {label: !label.trim() ? "Nhập tên khoản thưởng/trừ." : undefined, amount: !amount.trim() ? "Nhập số tiền lớn hơn 0 đồng." : parsedAmount.error ?? (numVal <= 0 ? "Nhập số tiền lớn hơn 0 đồng." : undefined)}, {retryable: true});
  return (
    <Modal onClose={() => feedback.close(onClose)}><div ref={feedback.root}>
      <div className="sal-modal-head">
        <span className="mic" style={{ background: "hsl(var(--status-warning-bg))", color: "hsl(var(--status-warning-fg))" }}><I.Gift size={19} /></span>
        <div><h3>{edit ? "Sửa khoản thưởng / trừ" : "Thêm thưởng / trừ"}</h3><p>{m.name}</p></div>
        <button className="x" onClick={() => feedback.close(onClose)}><I.X size={18} /></button>
      </div>
      <div className="sal-modal-body">
        <div className="sal-field"><label>Loại</label>
          <div className="sal-segment">
            <button className="pos" data-active={kind === "Thưởng"} onClick={() => setKind("Thưởng")}><I.Plus size={15} />Thưởng</button>
            <button className="neg" data-active={kind === "Trừ"} onClick={() => setKind("Trừ")}><I.Minus size={15} />Trừ</button>
          </div>
        </div>
        <div className="sal-field"><label>Nội dung</label>
          <input className="sal-input" {...feedback.field("label")} value={label} onChange={(e) => setLabel(e.target.value)} placeholder="VD: Bonus QL, fighting, hỗ trợ xăng…" autoFocus />{feedback.issue("label")}</div>
        <div className="sal-field"><label>Số tiền</label>
          <input className="sal-input mono" {...feedback.field("amount")} value={formatSalaryAmountInput(amount)} onChange={(e) => setAmount(typedSalaryAmount(amount, e))} placeholder="0" inputMode="numeric" />{feedback.issue("amount")}</div>
        <div className="sal-field"><label>Ghi chú</label>
          <textarea className="sal-input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Tuỳ chọn…" /></div>
      </div>
      <div className="sal-modal-foot">
        <button className="sal-btn sal-btn--ghost" onClick={() => feedback.close(onClose)}>Huỷ</button>
        <button className="sal-btn sal-btn--primary" onClick={save} disabled={feedback.saving || feedback.blocked}>Lưu</button>
      </div>
    {feedback.notice}</div></Modal>
  );
}

export function BulkPayoutDialog({ managers, waiting, refreshing = false, notice, accounts, period, onClose, onPay, canLockOnPay }: {
  managers: SalManager[];
  /** Người đang có phiếu lương chưa chi: bỏ qua, để không trả hai lần. */
  waiting: ReadonlySet<string>;
  /** Bảng lương đang tải lại: số còn nhận có thể là số cũ, chưa cho trả. */
  refreshing?: boolean;
  /** Câu báo đang xem số cũ vì lượt tải lại hỏng, kèm nút Tải lại. */
  notice?: ReactNode;
  accounts: SalaryAccount[]; period: { label: string; year: number };
  onClose: () => void; onPay: (payment: SalaryPayMany) => Promise<unknown>;
  canLockOnPay?: boolean;
}) {
  const feedback = useSalaryFormFeedback("trả lương");
  const form = useSalaryPayForm({ accounts, period });
  const { rows, skipped, total } = salaryBulkRows(managers, waiting);
  return (
    <Modal onClose={() => feedback.close(onClose)} wide><div ref={feedback.root}>
      <div className="sal-modal-head">
        <span className="mic" style={{ background: "hsl(var(--primary) / .12)", color: "hsl(var(--primary))" }}><I.Wallet size={19} /></span>
        <div><h3>Trả lương hàng loạt</h3><p>{rows.length} quản lý · {period.label}/{period.year}</p></div>
        <button className="x" onClick={() => feedback.close(onClose)}><I.X size={18} /></button>
      </div>
      <div className="sal-modal-body">
        {rows.length === 0
          ? <p style={{ color: "hsl(var(--muted-foreground))" }}>{skipped ? "Không còn ai để trả." : "Tất cả đã được trả đủ."}</p>
          : rows.map(({ m, amount }) => (
            <div key={m.id} style={{ padding: "10px 0", borderBottom: "1px solid hsl(var(--border) / .6)" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                <span className="sal-ava" style={{ width: 32, height: 32, fontSize: 13, background: `hsl(var(--${m.tone === "primary" ? "primary" : "status-info"}))` }}>{m.initials}</span>
                <span style={{ flex: 1, fontWeight: 600, fontSize: 13.5 }}>{m.name}</span>
                <span className="sal-num" style={{ fontWeight: 700 }}>{salFmt(amount)}</span>
              </div>
              <SalaryRentNotice manager={m} compact />
            </div>
          ))}
        {skipped > 0 && <p style={{ fontSize: 12.5, color: "hsl(var(--status-warning-fg))" }}>{salarySkippedText(skipped)}</p>}
        {rows.length > 0 && <SalaryPayFields form={form} feedback={feedback} />}
        {notice}
      </div>
      <div className="sal-modal-foot" style={{ alignItems: "center" }}>
        <div style={{ marginRight: "auto", fontSize: 13 }}>Tổng chi <b className="sal-num" style={{ color: "hsl(var(--primary))", fontSize: 16 }}>{salFmt(total)}</b></div>
        <button className="sal-btn sal-btn--ghost" onClick={() => feedback.close(onClose)}>Đóng</button>
        <button className="sal-btn sal-btn--primary" disabled={!rows.length || refreshing || feedback.saving || feedback.blocked}
          onClick={() => void feedback.run(() => form.send((place) => onPay({ ...place, rows: rows.map(salaryPayRow) })), onClose, form.invalid, { retryable: true })}>
          <I.Check size={16} />{feedback.saving ? "Đang chi…" : canLockOnPay && rows.some(({ m }) => m.status === "DRAFT") ? "Trả và chốt" : "Chi"}
        </button>
      </div>
    {feedback.notice}</div></Modal>
  );
}

export function LockDialog({ locked, period, staff, onClose, onConfirm }: {
  locked: boolean; period: { label: string; year: number }; staff?: Pick<SalManager, "name" | "paid">;
  onClose: () => void; onConfirm: () => Promise<unknown> | void;
}) {
  const feedback = useSalaryFormFeedback("chốt hoặc mở khóa bảng lương");
  return (
    <Modal onClose={() => feedback.close(onClose)}><div ref={feedback.root}>
      <div className="sal-modal-head">
        <span className="mic" style={locked ? { background: "hsl(var(--status-warning-bg))", color: "hsl(var(--status-warning-fg))" } : { background: "hsl(var(--status-success-bg))", color: "hsl(var(--status-success-fg))" }}>
          {locked ? <I.Unlock size={19} /> : <I.Lock size={19} />}</span>
        <div><h3>{staff ? `Mở khoá lương của ${staff.name}?` : locked ? "Mở khoá tháng?" : "Chốt tháng?"}</h3><p>{period.label}/{period.year}</p></div>
        <button className="x" onClick={() => feedback.close(onClose)}><I.X size={18} /></button>
      </div>
      <div className="sal-modal-body">
        <p style={{ fontSize: 13.5, lineHeight: 1.55, color: "hsl(var(--muted-foreground))" }}>
          {staff
            ? `Đã trả ${salFmt(staff.paid)}. Mở khoá thì số lương có thể đổi, tiền đã trả vẫn giữ nguyên.`
            : locked
            ? "Mở khoá cho phép sửa lại số liệu. Mọi thay đổi việc/HĐ cũ sẽ lại ảnh hưởng tháng này. Nếu đã có phiếu trả lương, hãy kiểm tra lại."
            : "Hệ thống tính lần cuối và đóng băng toàn bộ bảng lương + bảng kê chi tiết. Sau khi chốt, sửa hay đóng việc cũ sẽ không còn ảnh hưởng tháng này."}
        </p>
      </div>
      <div className="sal-modal-foot">
        <button className="sal-btn sal-btn--ghost" onClick={() => feedback.close(onClose)}>Huỷ</button>
        <button className={"sal-btn " + (locked ? "sal-btn--outline" : "sal-btn--primary")} disabled={feedback.saving || feedback.blocked} onClick={() => void feedback.run(onConfirm, onClose, {}, {retryable: true})}>
          {locked ? <><I.Unlock size={16} />Mở khoá</> : <><I.Lock size={16} />Chốt tháng</>}
        </button>
      </div>
    {feedback.notice}</div></Modal>
  );
}
