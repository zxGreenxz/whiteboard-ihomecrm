import { Check, ChevronDown, CircleAlert, Info } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import type { FixedFeeCell } from "@/lib/profitReportChecks";
import type { CloseMark, CloseTaskAction, MarkedTask } from "@/lib/profitCloseTasks";

export interface CloseReviewActions {
  onCreateExpense?: (cell: FixedFeeCell) => void;
  onVoucher?: (id: string) => void;
  onInvoice?: (id: string) => void;
  onRoom?: (id: string, name: string) => void;
  /** Có khi người xem mở được tab Cổ đông & tỷ lệ. */
  sharesHref?: string;
}

const at = (iso: string) => {
  const part = Object.fromEntries(new Intl.DateTimeFormat("en-GB",
    { timeZone: "Asia/Ho_Chi_Minh", hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit" })
    .formatToParts(new Date(iso)).map(p => [p.type, p.value]));
  return `${part.hour}:${part.minute} ngày ${part.day}/${part.month}`;
};
const who = (mark: CloseMark) => `${mark.by ?? "Người dùng"} xác nhận lúc ${at(mark.at)}`;

/** Nút chỉ hiện khi người xem làm được việc đó. Màn chốt đứng riêng (không có báo cáo) không mở được chứng từ. */
function openerOf(actions: CloseReviewActions | undefined) {
  return (a: CloseTaskAction): { onClick: () => void } | { to: string } | { href: string } | null => {
    if (!actions) return null;
    switch (a.do) {
      case "voucher": return actions.onVoucher ? { onClick: () => actions.onVoucher?.(a.id) } : null;
      case "invoice": return actions.onInvoice ? { onClick: () => actions.onInvoice?.(a.id) } : null;
      case "room": return actions.onRoom ? { onClick: () => actions.onRoom?.(a.id, a.name) } : null;
      case "expense": return actions.onCreateExpense ? { onClick: () => actions.onCreateExpense?.(a.fee) } : null;
      case "contract": return { to: "/contracts/" + encodeURIComponent(a.id) };
      case "open": return a.to === "/income-expense" && !actions.onVoucher ? null : { to: a.to };
      case "shares": return actions.sharesHref ? { to: actions.sharesHref } : null;
      case "verify": return document.getElementById("ph-verify") ? { href: "#ph-verify" } : null;
    }
  };
}

function ActionButton({ action, className, open }: {
  action: CloseTaskAction; className: string; open: ReturnType<ReturnType<typeof openerOf>>;
}) {
  if (!open) return null;
  if ("onClick" in open) return <button type="button" className={className} onClick={open.onClick}>{action.label}</button>;
  if ("href" in open) return <a className={className} href={open.href}>{action.label}</a>;
  return <Link className={className} to={open.to}>{action.label}</Link>;
}

export function CloseTaskCard({ task, open, onToggle, actions, blocked, busy, onMark }: {
  task: MarkedTask;
  open: boolean;
  onToggle: () => void;
  actions?: CloseReviewActions;
  /** Nhà còn phiếu phải xử lý: khoản thiếu có thể chính là phiếu đó, nên chưa cho lập thêm. */
  blocked: boolean;
  busy: boolean;
  onMark: (kept: boolean, note?: string) => void;
}) {
  const [note, setNote] = useState("");
  const maxLength = 300 - (task.keep?.length ?? 0) - " · ".length;
  const resolve = openerOf(actions);
  const usable = task.actions.filter(a => !(blocked && a.do === "expense")).map(a => ({ a, go: resolve(a) })).filter(x => x.go);
  const waits = blocked && task.actions.some(a => a.do === "expense");
  const rowAction = task.rows.some(r => r.actions.some(a => resolve(a)));
  const bodyId = `pc-task-${task.key.replace(/[^\w-]/g, "-")}`;
  const Icon = task.mark ? Check : task.level === 3 ? Info : CircleAlert;
  return (
    <article className="pc-task" data-level={task.level} data-done={!!task.mark} data-open={open}>
      <h4>
        <button type="button" className="pc-task__head" aria-expanded={open} aria-controls={bodyId} onClick={onToggle}>
          <span className="pc-task__icon" aria-hidden><Icon /></span>
          <span className="pc-task__title">
            <span>{task.title}</span>
            <small>{task.mark ? `${task.mark.answer ?? "Giữ nguyên"} · ${who(task.mark)}` : task.outdated
              ? "Đã xác nhận nhưng số liệu vừa đổi, cần xem lại" : task.effect}</small>
          </span>
          <ChevronDown aria-hidden className="pc-task__turn" />
        </button>
      </h4>
      {open && (
        <div id={bodyId} className="pc-task__body">
          <div className="pc-task__cols">
            <div className="pc-facts">
              <div><b>Máy thấy</b><p>{task.see}</p></div>
              <div><b>Ảnh hưởng</b><p>{task.why}</p></div>
              {task.outdated && <p className="pc-warn">{who(task.outdated)}: “{task.outdated.answer ?? "Giữ nguyên"}”. Sau đó số liệu đã đổi.</p>}
            </div>
            <div className="pc-steps">
              <b>Cách xử lý</b>
              <ol>{task.steps.map(step => <li key={step}>{step}</li>)}</ol>
            </div>
          </div>
          {task.rows.length > 0 && (
            <ul className="pc-rows">
              {task.rows.map(row => (
                <li key={row.key}>
                  <strong>{row.name}</strong>
                  {row.detail && <span>{row.detail}</span>}
                  <span className="pc-rows__acts">
                    {row.actions.map(a => <ActionButton key={a.do} action={a} open={resolve(a)} className="pc-link" />)}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {waits && <p className="pc-note">Xử lý xong phiếu ở mục Phải xử lý trước rồi mới lập thêm, vì khoản này có thể nằm trong phiếu đó.</p>}
          {!usable.length && !rowAction && !waits && task.level < 3 && task.key !== "group" && (
            <p className="pc-note">{!actions ? "Màn này không mở được chứng từ. Xem ở Thu chi, Hoá đơn hoặc Hợp đồng, hay nhờ người có quyền kiểm tra." : task.level === 1 ? "Nhờ người có quyền xem phiếu xử lý giúp." : "Bạn chưa có quyền mở chứng từ của mục này. Nhờ người có quyền kiểm tra."}</p>
          )}
          {task.keep && !task.mark && (
            <label className="pc-note">
              Ghi chú khi xác nhận (tuỳ chọn)
              <input type="text" className="mt-1 w-full rounded-md border bg-white px-3 py-2 text-sm text-slate-800"
                aria-label={`Ghi chú cho ${task.title}`} value={note} maxLength={maxLength} disabled={busy}
                placeholder="Lý do giữ nguyên hoặc chứng từ đã kiểm tra" onChange={e => setNote(e.currentTarget.value)} />
              <span>Người có quyền chốt nhà này xem được ghi chú.</span>
            </label>
          )}
          <div className="pc-actions">
            {usable.map(({ a, go }, i) => (
              <ActionButton key={a.label} action={a} open={go} className={i === 0 && !task.mark ? "pc-btn pc-btn--main" : "pc-btn"} />
            ))}
            {task.keep && (
              <button type="button" className="pc-btn" disabled={busy} onClick={() => onMark(!task.mark, note.trim())}>
                {task.mark ? "Mở lại mục này" : task.keep}
              </button>
            )}
          </div>
        </div>
      )}
    </article>
  );
}
