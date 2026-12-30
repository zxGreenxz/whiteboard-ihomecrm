import type { ReactNode } from "react";
import type { CloseHouse } from "@/hooks/useProfitCloseReview";
import { CLOSE_STATES, openTasks, type CloseHouseState } from "@/lib/profitCloseTasks";
import { formatCurrency } from "@/lib/utils";

/** Mỗi nhà chỉ vào một nhóm lọc. Trong chi tiết vẫn còn đủ lý do và số dòng ban đầu. */
const FILTER_OF: Record<CloseHouseState, CloseFilter> = {
  chan: "chan", xem: "xem", cho: "xem", kiem: "thieu", thieu: "thieu", xong: "xong", dong: "dong",
};
export type CloseFilter = "all" | "chan" | "xem" | "thieu" | "xong" | "dong";
const FILTERS: [CloseFilter, string][] = [
  ["all", "Tất cả"], ["chan", "Phải xử lý"], ["xem", "Nên đối chiếu"], ["thieu", "Chưa kiểm đủ"], ["xong", "Chốt được"], ["dong", "Đã chốt"],
];

export function CloseState({ house, stale }: { house: CloseHouse; stale?: boolean }) {
  const label = house.state === "cho" ? "Chờ " + house.mateNames.join(", ") : CLOSE_STATES[house.state];
  return (
    <>
      <span className="pc-state" data-state={house.state}>{label}</span>
      {stale && <span className="pc-state" data-state="lech">Số đã đổi</span>}
    </>
  );
}

function noteOf(house: CloseHouse) {
  if (house.state === "dong") return "Phiếu của tháng này đang khoá";
  const open = openTasks(house.tasks);
  if (open.length) return open[0].title;
  if (house.state === "kiem") return "Đang đối chiếu thu chi, hoá đơn và cấu hình";
  if (house.state === "cho") return "Nhà này đã xong, chờ nhà chung lương điều hành";
  if (house.state === "thieu") return "Có nguồn chưa kiểm được";
  const info = house.tasks.filter(t => t.level === 3 && !t.mark).length;
  return info ? `${info} điều nên biết, không cản chốt` : "Không còn mục nào";
}

interface Props {
  houses: readonly CloseHouse[];
  /** Lợi nhuận sau lương đang hiện của từng nhà. */
  amounts: ReadonlyMap<string, number>;
  staleIds: ReadonlySet<string>;
  focusId: string;
  onPick: (id: string) => void;
  filter: CloseFilter;
  onFilter: (filter: CloseFilter) => void;
  children?: ReactNode;
}

export function CloseHouseFilters({ houses, filter, onFilter }: Pick<Props, "houses" | "filter" | "onFilter">) {
  const count = (key: CloseFilter) => houses.filter(h => key === "all" || FILTER_OF[h.state] === key).length;
  const closed = count("dong");
  return (
    <div className="pc-filters">
      <div className="pc-chips" role="group" aria-label="Lọc nhà theo trạng thái">
        {FILTERS.map(([key, label]) => (
          <button key={key} type="button" className="pc-chip" data-state={key} aria-pressed={filter === key} onClick={() => onFilter(key)}>
            {key !== "all" && <span aria-hidden className="pc-dot" />}{label}<strong>{count(key)}</strong>
          </button>
        ))}
      </div>
      <div className="pc-progress">
        <div aria-hidden className="pc-bar">
          {(["dong", "xong", "thieu", "xem", "chan"] as const).map(key => (
            <span key={key} data-state={key} style={{ width: `${houses.length ? count(key) / houses.length * 100 : 0}%` }} />
          ))}
        </div>
        <span>Đã chốt {closed}/{houses.length} nhà</span>
      </div>
      <small>
        {houses.some(h => h.state === "kiem") ? "Đang kiểm tra…" :
          `${houses.reduce((n, h) => n + h.reviewCount, 0)} dòng đối chiếu trước khi gom theo nhà và loại việc`}
      </small>
    </div>
  );
}

export function CloseHouseList({ houses, amounts, staleIds, focusId, onPick, filter, children }: Omit<Props, "onFilter">) {
  const shown = houses.filter(h => filter === "all" || FILTER_OF[h.state] === filter);
  return (
    <div className="pc-list">
      <div className="pc-panel">
        {shown.map(house => {
          const more = openTasks(house.tasks).length - 1;
          return (
            <button key={house.id} type="button" className="pc-house" aria-pressed={house.id === focusId} onClick={() => onPick(house.id)}>
              <span className="pc-house__top">
                <strong>{house.name}</strong>
                <CloseState house={house} stale={staleIds.has(house.id)} />
                <span className="pc-money">{formatCurrency(amounts.get(house.id) ?? 0)}</span>
              </span>
              <span className="pc-house__note">
                <span>{noteOf(house)}</span>
                {house.state !== "dong" && more > 0 && <b>+{more} mục</b>}
              </span>
            </button>
          );
        })}
        {!shown.length && <p className="pc-empty">Không có nhà nào ở nhóm này.</p>}
        <div className="pc-sum">
          <span>Sau lương, {shown.length} nhà</span>
          <span>{formatCurrency(shown.reduce((sum, h) => sum + (amounts.get(h.id) ?? 0), 0))}</span>
        </div>
      </div>
      {children}
    </div>
  );
}
