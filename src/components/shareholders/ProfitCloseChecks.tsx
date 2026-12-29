import { Link } from "react-router-dom";
import { AlertTriangle, CircleCheck, RefreshCw } from "lucide-react";
import type { ProfitBlockingVoucher } from "@/hooks/useShareholderProfit";
import type { FixedFeeCell } from "@/lib/profitReportChecks";
import type { ProfitReviewIssue } from "@/lib/profitLockPrecheck";

export interface CloseReviewActions {
  onCreateExpense?: (cell: FixedFeeCell) => void;
  onVoucher?: (id: string) => void;
  onInvoice?: (id: string) => void;
  onRoom?: (id: string, name: string) => void;
}

const action = "shrink-0 text-sm font-medium text-primary underline underline-offset-2";
const groupLabel: Record<ProfitReviewIssue["kind"], string> = {
  rent: "Tiền phòng", debt: "Công nợ", return: "Trả phòng", adjustment: "Hoá đơn", meter: "Chỉ số",
  commission: "Hoa hồng", pending: "Phiếu chờ", expense: "Khoản chi", fixed: "Chi cố định",
  difference: "Đối chiếu", share: "Phân bổ", stale: "Chờ lâu",
};

export function blockingMessage(v: ProfitBlockingVoucher) {
  const name = v.type === "EXPENSE" ? "Phiếu chi cần rà" : "Phiếu thu chờ duyệt";
  return name + (v.voucher_id && v.code ? " " + v.code : "") + ". Mở Thu chi để kiểm tra, duyệt hoặc huỷ phiếu.";
}

function ReviewActions({ item, actions }: { item: ProfitReviewIssue; actions?: CloseReviewActions }) {
  if (!actions) return null;
  const { fee, voucherId, roomId, invoiceId } = item;
  return (
    <div className="flex flex-wrap gap-x-3 gap-y-1">
      {fee && actions.onCreateExpense && fee.status === "MISSING" && (
        <button type="button" className={action} onClick={() => actions.onCreateExpense?.(fee)}>Lập phiếu chi</button>
      )}
      {fee && actions.onVoucher && fee.vouchers.map((v, i) => (
        <button type="button" key={v.voucherId} className={action} onClick={() => actions.onVoucher?.(v.voucherId)}>
          Xem phiếu{fee.vouchers.length > 1 ? " " + (i + 1) : ""}{v.pending ? " · chưa chi" : ""}
        </button>
      ))}
      {voucherId && actions.onVoucher && (
        <button type="button" className={action} onClick={() => actions.onVoucher?.(voucherId)}>Xem phiếu</button>
      )}
      {invoiceId && actions.onInvoice && (
        <button type="button" className={action} onClick={() => actions.onInvoice?.(invoiceId)}>Xem hoá đơn</button>
      )}
      {roomId && actions.onRoom && (
        <button type="button" className={action} onClick={() => actions.onRoom?.(roomId, item.roomName ?? "")}>Xem phòng</button>
      )}
      {item.contractId && <Link to={"/contracts/" + encodeURIComponent(item.contractId)} className={action}>Xem hợp đồng</Link>}
      {item.kind === "meter" && <Link to="/meter-readings" className={action}>Ghi chỉ số</Link>}
      {item.kind === "difference" && document.getElementById("ph-verify") && (
        <a href="#ph-verify" className={action}>Đối chiếu báo cáo</a>
      )}
    </div>
  );
}

interface Props {
  buildings: readonly { building_id: string; building_name: string }[];
  blockers: readonly ProfitBlockingVoucher[];
  groupMessage: string;
  issues: readonly ProfitReviewIssue[];
  errors: readonly string[];
  loading: boolean;
  actions?: CloseReviewActions;
  refresh: () => void;
}

export function ProfitCloseChecks({ buildings, blockers, groupMessage, issues, errors, loading, actions, refresh }: Props) {
  const count = blockers.length + (groupMessage ? 1 : 0);
  const items = buildings.map(b => ({ ...b, reviews: issues.filter(i => i.buildingId === b.building_id) }));
  const names = new Map(buildings.map(b => [b.building_id, b.building_name]));
  return (
    <section id="profit-close-checks" tabIndex={-1} aria-label="Kiểm tra trước khi chốt"
      className="min-w-0 space-y-3 rounded-xl border bg-background p-3 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-ring">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong>Kiểm tra trước khi chốt · {buildings.length} nhà</strong>
        <button type="button" className="flex items-center gap-1.5 font-medium text-primary" onClick={refresh} disabled={loading}>
          <RefreshCw aria-hidden className={loading ? "size-4 animate-spin" : "size-4"} /> Kiểm tra lại
        </button>
      </div>
      {count > 0 && (
        <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-destructive">
          <p className="flex items-center gap-2 font-semibold"><AlertTriangle className="size-4" aria-hidden />Phải xử lý trước khi chốt ({count})</p>
          {groupMessage && <p className="mt-2">{groupMessage}</p>}
          {blockers.map((v,i) => (
            <div key={v.voucher_id ?? i} className="mt-2 flex flex-wrap items-baseline justify-between gap-1">
              <span><strong>{names.get(v.building_id)}</strong> · {blockingMessage(v)}</span>
              {v.voucher_id && actions?.onVoucher ? (
                <button type="button" className={action} onClick={() => actions.onVoucher?.(v.voucher_id!)}>Xem phiếu</button>
              ) : actions?.onVoucher ? (
                <Link to="/income-expense" className={action}>Mở Thu chi</Link>
              ) : <span>Nhờ người có quyền kiểm tra phiếu.</span>}
            </div>
          ))}
        </div>
      )}
      {loading && <p role="status">Đang đối chiếu thu chi, hoá đơn và cấu hình…</p>}
      {errors.length > 0 && (
        <div className="rounded-md border border-amber-300 p-3" role="status">
          <strong>Chưa kiểm tra được</strong>
          {errors.map(e => <p key={e}>{e}</p>)}
        </div>
      )}
      {issues.length > 0 && (
        <div>
          <p className="font-semibold text-amber-800 dark:text-amber-300">Cần rà ({issues.length})</p>
          <p className="mb-2 text-muted-foreground">Mở từng nhà để kiểm tra. Khoản còn nợ và dấu hiệu thiếu hoặc trùng cần được đối chiếu trước khi xác nhận.</p>
          <div className="max-h-[45vh] divide-y overflow-y-auto rounded-lg border">
            {items.filter(b => b.reviews.length).map(b => {
              const summary = [...new Set(b.reviews.map(i => groupLabel[i.kind]))].join(", ");
              return (
                <details key={b.building_id} className="px-3 py-2">
                  <summary title={b.reviews.map(i => i.label + " · " + i.detail).join("\n")} className="cursor-pointer">
                    <strong>{b.building_name}</strong> · {b.reviews.length} mục <span className="text-muted-foreground"> · {summary}</span>
                  </summary>
                  <ul className="mt-2 divide-y">
                    {b.reviews.map(item => (
                      <li key={item.kind + item.key} className="flex flex-wrap justify-between gap-x-4 gap-y-1 py-2">
                        <div className="min-w-0 flex-1 basis-60">
                          <strong>{item.roomName && "Phòng " + item.roomName + " · "}{item.label}</strong>
                          <p className="text-muted-foreground">{item.detail}</p>
                        </div>
                        <ReviewActions item={item} actions={blockers.some(v => v.building_id === b.building_id)
                          ? { ...actions, onCreateExpense: undefined } : actions} />
                      </li>
                    ))}
                  </ul>
                </details>
              );
            })}
          </div>
        </div>
      )}
      {!count && !loading && !issues.length && !errors.length && (
        <p className="flex items-center gap-2 text-emerald-700 dark:text-emerald-400">
          <CircleCheck aria-hidden className="size-4" /> Chưa phát hiện vướng mắc trong dữ liệu đã kiểm tra.
        </p>
      )}
    </section>
  );
}
