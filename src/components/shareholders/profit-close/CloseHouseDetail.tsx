import { useState, type ReactNode } from "react";
import { ChevronLeft } from "lucide-react";
import type { CloseHouse } from "@/hooks/useProfitCloseReview";
import { CLOSE_LEVELS, openTasks, type CloseTask, type CloseTaskLevel } from "@/lib/profitCloseTasks";
import { formatCurrency } from "@/lib/utils";
import { CloseState } from "./CloseHouseList";
import { CloseTaskCard, type CloseReviewActions } from "./CloseTaskCard";

export interface CloseHouseNumbers {
  revenue: number | null;
  expense: number | null;
  salary: number;
  adjustment: number;
  after: number;
  /** Phần trăm và số tiền chia cổ đông, đã gồm phần góp theo nhà. */
  percent: number;
  shared: number;
  kept: number;
}

const money = (n: number | null) => n === null ? "Chưa lưu" : formatCurrency(n);

export function CloseHouseDetail({ house, numbers, stale, postLock, adjustment, adjustmentOpen, onAdjustment, actions, busy, onMark, onBack, footer }: {
  house: CloseHouse;
  numbers: CloseHouseNumbers;
  stale: boolean;
  /** Câu báo khoản phát sinh sau lúc chốt. */
  postLock?: string | null;
  /** Hai ô điều chỉnh. Không có khi nhà này không sửa được số. */
  adjustment?: ReactNode;
  adjustmentOpen: boolean;
  onAdjustment: () => void;
  actions?: CloseReviewActions;
  busy: boolean;
  onMark: (tasks: CloseTask[], kept: boolean) => void;
  onBack: () => void;
  footer: ReactNode;
}) {
  // undefined: chưa ai chọn, tự mở mục đầu tiên còn phải làm. Xác nhận xong thì tự sang mục kế.
  const [picked, setPicked] = useState<string | null>();
  const { tasks, locked } = house;
  const open = openTasks(tasks);
  const current = picked === null || tasks.some(t => t.key === picked) ? picked : open[0]?.key;
  const must = tasks.filter(t => t.level < 3).length;
  const over = tasks.reduce((sum, t) => sum + (t.mark ? 0 : t.over), 0);
  const under = tasks.reduce((sum, t) => sum + (t.mark ? 0 : t.under), 0);
  const blocked = tasks.some(t => t.key.startsWith("block:"));
  const mark = (items: CloseTask[], kept: boolean) => {
    onMark(items, kept);
    if (!kept) return;
    setPicked(undefined);
    // Mục vừa xác nhận tự gập lại, nút vừa bấm biến mất.
    document.getElementById("profit-close-house")?.focus({ preventScroll: true });
  };

  const levels = ([1, 2, 3] as CloseTaskLevel[]).map(level => {
    const items = tasks.filter(t => t.level === level);
    if (!items.length) return null;
    const rest = items.filter(t => !t.mark);
    return (
      <section key={level} className="pc-level" data-level={level} aria-label={CLOSE_LEVELS[level].name}>
        <div className="pc-level__head">
          <h3>{CLOSE_LEVELS[level].name}</h3>
          <b>{level === 1 ? `${items.reduce((n, t) => n + Math.max(1, t.rows.length), 0)} mục`
            : level === 3 ? rest.length ? `${rest.length} mục` : "Đã xem" : rest.length ? `Còn ${rest.length}` : "Xong"}</b>
          <span>{CLOSE_LEVELS[level].hint}</span>
          {level === 3 && rest.length > 1 && (
            <button type="button" className="pc-btn pc-btn--small" disabled={busy} onClick={() => mark(rest, true)}>Đã xem hết</button>
          )}
        </div>
        {items.map(task => (
          <CloseTaskCard key={`${task.key}:${task.stamp}:${task.mark?.at ?? ''}`} task={task} open={current === task.key} actions={actions} blocked={blocked} busy={busy}
            onToggle={() => setPicked(current === task.key ? null : task.key)}
            onMark={(kept, note) => mark([kept && note ? { ...task, keep: `${task.keep} · ${note}` } : task], kept)} />
        ))}
      </section>
    );
  });

  return (
    <section className="pc-detail" id="profit-close-house" tabIndex={-1} aria-label={"Chốt lợi nhuận " + house.name}>
      <div className="pc-detail__head">
        <div className="pc-detail__name">
          <button type="button" className="pc-back" aria-label="Về danh sách nhà" onClick={onBack}><ChevronLeft aria-hidden /></button>
          <h2>{house.name}</h2>
          <CloseState house={house} stale={stale} />
          {house.mateNames.length > 0 && <span className="pc-mate">Chốt cùng {house.mateNames.join(", ")}</span>}
          {!locked && must > 0 && (
            <div className="pc-done">
              <span>Đã xong {must - open.length}/{must} mục cần đối chiếu</span>
              <span aria-hidden className="pc-bar"><span data-state="xong" style={{ width: `${(must - open.length) / must * 100}%` }} /></span>
            </div>
          )}
        </div>
        <dl className="pc-numbers">
          <div><dt>Doanh thu</dt><dd>{money(numbers.revenue)}</dd></div>
          <div><dt>Trừ chi phí</dt><dd>{money(numbers.expense)}</dd></div>
          <div><dt>Trừ lương điều hành</dt><dd>{money(numbers.salary)}</dd></div>
          <div>
            <dt>Điều chỉnh</dt>
            <dd>
              {numbers.adjustment > 0 && "+"}{money(numbers.adjustment)}
              {adjustment && <button type="button" className="pc-link" aria-expanded={adjustmentOpen} onClick={onAdjustment}>{adjustmentOpen ? "Thu gọn" : "Sửa"}</button>}
            </dd>
          </div>
          <div className="pc-numbers__after"><dt>Lợi nhuận sau lương</dt><dd data-negative={numbers.after < 0}>{money(numbers.after)}</dd></div>
        </dl>
        {adjustment && adjustmentOpen && <div className="pc-adjust">{adjustment}</div>}
        <div className="pc-lines">
          {numbers.percent > 0
            ? <p>Chia cổ đông {numbers.percent.toLocaleString("vi-VN", { maximumFractionDigits: 4 })}%: <strong>{money(numbers.shared)}</strong>. Giữ lại ở Quỹ lợi nhuận: <strong>{money(numbers.kept)}</strong>.</p>
            : <p>Chưa có cổ đông, cả <strong>{money(numbers.kept)}</strong> vào Quỹ lợi nhuận.</p>}
          {!locked && over > 0 && <p className="pc-warn">Số này có thể đang cao hơn thật khoảng <strong>{formatCurrency(over)}</strong> vì thiếu phiếu chi.</p>}
          {!locked && under > 0 && <p className="pc-warn">Các khoản vượt mức đối chiếu tổng cộng <strong>{formatCurrency(under)}</strong>. Cần xem chứng từ để xác định lý do.</p>}
          {postLock && <p className="pc-warn">{postLock}</p>}
        </div>
      </div>

      <div className="pc-tasks">
        {house.reviewCount > 0 && (
          <p className="pc-note">{house.reviewCount} dòng đối chiếu · Mở từng nhóm để xem chứng từ và lý do.</p>
        )}
        {house.incompleteFees.length > 0 && (
          <p className="pc-limit">Chưa kiểm đủ căn cứ cho {house.incompleteFees.join(", ")}. Xem phần còn thiếu ở từng khoản.</p>
        )}
        {locked ? (
          <>
            <div className="pc-locked">
              <strong>{stale ? "Đã chốt, nhưng số liệu nguồn đã đổi sau đó" : "Đã chốt, phiếu tháng này của nhà đang khoá"}</strong>
              <p>{stale
                ? "Chốt lại để ghi theo số mới. Cần sửa phiếu thì mở khoá trước."
                : "Khoản ghi sau lúc chốt không cộng vào tháng này. Muốn cộng hoặc sửa số: mở khoá, ghi lý do, sửa phiếu rồi chốt lại."}
                {" "}Mở khoá sẽ xoá phần đã chia cho cổ đông.</p>
            </div>
            {tasks.length > 0 && (
              <details open={stale} className="pc-again">
                <summary>Các mục cần xem nếu chốt lại ({tasks.length})</summary>
                {levels}
              </details>
            )}
          </>
        ) : tasks.length ? levels : house.state === "kiem" ? (
          <p role="status" className="pc-clean">Đang đối chiếu thu chi, hoá đơn và cấu hình của nhà này…</p>
        ) : house.state === "thieu" ? (
          <p className="pc-limit">Còn phần chưa xác minh. Xem thông báo và đối chiếu thủ công trước khi xác nhận.</p>
        ) : (
          <div className="pc-clean">
            <strong>Máy không thấy mục nào cần xem</strong>
            <p>Đã dò phiếu chờ, chi cố định, chi định kỳ, tiền thuê, hoa hồng, thanh lý, công nợ và chỉ số công tơ.</p>
          </div>
        )}
      </div>
      {footer}
    </section>
  );
}
