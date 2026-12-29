import type { LandlordIhomeProfitRow } from './landlordSettlement';

// =============================================================================
// profitOverviewCoverage.ts — phần ĐỐI CHIẾU của tab Tổng quan (Báo cáo Lợi Nhuận),
// đợt rà 21/10 (F18/F20/F21). Hàm thuần: trang truyền dữ liệu đã tải, nhận về số.
//
// 1. PHỦ CHỐT Tháng × Toà (F20): mỗi ô là ĐÃ CHỐT / CHỐT NHƯNG NGUỒN ĐÃ ĐỔI /
//    CHƯA CHỐT / KHÔNG PHÁT SINH. Toà vận hành chỉ hiện trạng thái quyết toán riêng.
// 2. BĂNG ĐỐI CHIẾU (F18): "Đã chốt N toà·tháng: LN chốt X · LN hiện tại Y · lệch Z"
//    và dòng "Chi phí chung ở toà ảo — không vào chia LN".
// 3. PHÂN RÃ LN ĐÃ CHỐT (F21): lương điều hành · phần cổ đông · góp theo nhà · giữ lại theo
//    cách xử lý (disposition) · chuyển kỳ sau · chưa chọn.
// 4. PHẦN CỦA QUẢN LÝ ĐÃ XOÁ (F21): allocation còn mà quản lý đã xoá — CHỈ HIỆN,
//    không quyết đã trả hay huỷ (việc của chủ).
//
// CƠ SỞ của mọi số "hiện tại" = fa_monthly_pnl_accrual — cũng là nguồn mà
// profit_close_preview_v2 dùng để tính computed_profit lúc chốt: DỒN TÍCH theo kỳ
// phân bổ, chỉ KQKD, trước lương điều hành và trước chia cổ đông. "LN chốt" đem so là
// computed_profit (LN nguồn lúc chốt, CHƯA gồm điều chỉnh tay) để hai vế cùng cơ sở;
// điều chỉnh tay báo riêng. Toà ảo không vào ô nào — chỉ vào dòng chi phí chung.
//
// File không chứa số liệu thật nào.
// =============================================================================

/** Chênh từ 1 đồng trở lên mới coi là "nguồn đã đổi" (số numeric có phần lẻ khi phân bổ). */
export const COVERAGE_TOLERANCE = 1;

/** Một dòng profit_monthly (useProfitMonthly) — chỉ các trường bộ đối chiếu đọc. */
export interface CoverageSnapshotRow {
  building_id: string;
  organization_id?: string | null;
  /** 'YYYY-MM-01' */
  period_month: string;
  status: 'DRAFT' | 'LOCKED';
  computed_profit: number;
  adjusted_profit: number;
  /** Cột profit_monthly.is_stale — reader trải nguyên dòng nên có lúc chạy dù kiểu không khai. */
  is_stale?: unknown;
  revision_number?: number;
  updated_at?: string | null;
  locked_at?: string | null;
}

export const buildingMonth = (row: Pick<CoverageSnapshotRow, 'building_id' | 'period_month'>) =>
  `${row.building_id}:${row.period_month.slice(0, 7)}`;

function moreRecent(row: CoverageSnapshotRow, previous: CoverageSnapshotRow) {
  const revision = (row.revision_number ?? 0) - (previous.revision_number ?? 0);
  if (revision) return revision > 0;
  const time = row.updated_at ?? row.locked_at;
  const priorTime = previous.updated_at ?? previous.locked_at;
  const elapsed = time && priorTime ? Date.parse(time) - Date.parse(priorTime) : 0;
  if (elapsed) return elapsed > 0;
  // Nếu không phân biệt được hai bản thì không khôi phục một kỳ đã mở khoá.
  return row.status === 'DRAFT';
}

/** Chọn trong cùng công ty và phạm vi xem, trước khi lọc trạng thái chốt. */
export function currentProfitSnapshots<T extends CoverageSnapshotRow>(rows: readonly T[]): T[] {
  const current = new Map<string, T>();
  for (const row of rows) {
    const key = buildingMonth(row);
    const previous = current.get(key);
    if (!previous || moreRecent(row, previous)) current.set(key, row);
  }
  return [...current.values()];
}

export function unverifiedProfitNote(rows: readonly CoverageSnapshotRow[]): string | null {
  if (!rows.length) return null;
  const periods = [...new Set(rows.map(r => r.period_month.slice(0, 7)))].sort();
  const labels = periods.map(p => `${p.slice(5)}/${p.slice(0, 4)}`);
  const period = labels.length > 3 ? `${labels[0]} … ${labels.at(-1)}` : labels.join(', ');
  return `Chưa tính ${rows.length} kỳ chốt (${period}) của tòa ngoài danh mục vì chưa xác minh được mô hình vận hành.`;
}

/** Một dòng fa_monthly_pnl_accrual (useFaMonthlyPnl(..., accrual = true)). */
export interface CoverageAccrualRow {
  /** 'YYYY-MM-DD' — ngày đầu tháng. */
  month: string;
  building_id: string;
  building_name: string;
  is_virtual: boolean;
  revenue?: number;
  expense?: number;
  net: number;
}

export interface ScopedBuildingRow {
  id: string;
  name?: string | null;
  organization_id?: string | null;
  is_virtual?: boolean | null;
  deleted_at?: string | null;
}

export interface CoverageBuilding {
  id: string;
  name: string;
}

export type CoverageCell = {
  month: number;
  buildingId: string;
  /** LN nguồn lúc chốt (computed_profit) — chỉ ô đã chốt. */
  lockedSource: number | null;
  /** LN chốt gồm điều chỉnh tay (adjusted_profit) — chỉ ô đã chốt. */
  lockedAdjusted: number | null;
  /** currentNet − lockedSource — chỉ ô đã chốt. */
  delta: number | null;
  /** Ô đã chốt mà cột is_stale đang bật (máy chủ đánh dấu). */
  staleFlag: boolean;
} & (
  | { status: 'LOCKED' | 'LOCKED_CHANGED' | 'OPEN' | 'EMPTY'; currentNet: number }
  | { status: 'SETTLED' | 'UNSETTLED'; currentNet: null }
);

export type CoverageStatus = CoverageCell['status'];

export interface CoverageMonthSummary {
  month: number;
  /** Toà·tháng đã chốt, GỒM cả ô nguồn đã đổi. */
  locked: number;
  changed: number;
  open: number;
  empty: number;
  /** Toà vận hành hiển thị riêng theo tháng trên điện thoại. */
  settledNames: string[];
  unsettledNames: string[];
  /** Σ LN hiện tại của ô chưa chốt. */
  openNet: number;
  /** Σ LN hiện tại của toà ảo trong tháng (chi phí chung). */
  virtualNet: number;
  /** Tháng có dòng toà ảo trả về. */
  hasVirtual: boolean;
}

export const jointBuildingCount = (m: CoverageMonthSummary): number => m.locked + m.open + m.empty;

export interface ProfitCoverage {
  months: number[];
  buildings: CoverageBuilding[];
  /** Khoá coverageCellKey(month, buildingId). */
  cells: Record<string, CoverageCell>;
  byMonth: CoverageMonthSummary[];
  /** Toà·tháng đã chốt (gồm nguồn đã đổi). */
  lockedCount: number;
  changedCount: number;
  openCount: number;
  /** Số toà khác nhau có ≥1 tháng đã chốt trong phạm vi. */
  lockedBuildingCount: number;
  unverifiedNote: string | null;
  /** Σ computed_profit của ô đã chốt. */
  lockedSource: number;
  /** Σ adjusted_profit của ô đã chốt. */
  lockedAdjusted: number;
  /** Σ LN hiện tại của ô đã chốt. */
  lockedCurrent: number;
  /** lockedCurrent − lockedSource. */
  lockedDelta: number;
  /** lockedAdjusted − lockedSource (điều chỉnh tay lúc chốt). */
  adjustmentTotal: number;
  /** Σ LN hiện tại của ô chưa chốt. */
  openNet: number;
  /** Σ LN hiện tại của toà ảo (chi phí chung, không vào chia LN). */
  virtualNet: number;
  hasVirtual: boolean;
}

export const coverageCellKey = (month: number, buildingId: string): string => `${month}|${buildingId}`;

/** Tên cột cho toà có dòng chốt nhưng không còn trong danh sách toà (đã xoá). */
export const DELETED_BUILDING_NAME = 'Toà đã xoá';

const ISO_YM = /^(\d{4})-(\d{2})/;

/** 'YYYY-MM-..' → { year, month } (null nếu sai dạng). */
export const yearMonthOf = (iso: string | null | undefined): { year: number; month: number } | null => {
  const m = ISO_YM.exec(iso ?? '');
  if (!m) return null;
  const month = Number(m[2]);
  if (month < 1 || month > 12) return null;
  return { year: Number(m[1]), month };
};

/**
 * Các tháng được xét của năm `year`: năm hiện tại chỉ tới tháng hiện tại (tháng tương lai
 * chưa có gì để chốt), năm sau hiện tại ⇒ rỗng. Lọc một tháng ngoài khoảng đó ⇒ rỗng.
 */
export const coverageMonths = (
  year: number,
  monthFilter: number | null,
  today: { year: number; month: number },
): number[] => {
  if (year > today.year) return [];
  const last = year === today.year ? today.month : 12;
  if (monthFilter != null) return monthFilter >= 1 && monthFilter <= last ? [monthFilter] : [];
  return Array.from({ length: last }, (_, i) => i + 1);
};

const compareVi = (a: string, b: string): number => a.localeCompare(b, 'vi', { sensitivity: 'base' });

export const buildProfitCoverage = (input: {
  year: number;
  months: readonly number[];
  /** Toà THẬT của công ty đang xem (không gồm toà ảo). */
  buildings: readonly CoverageBuilding[];
  /** profit_monthly đã lọc theo công ty. */
  snapshots: readonly CoverageSnapshotRow[];
  accrual: readonly CoverageAccrualRow[];
  settlements: readonly Pick<LandlordIhomeProfitRow, 'building_id' | 'period_month' | 'status'>[];
  tolerance?: number;
}): ProfitCoverage => {
  const tol = input.tolerance ?? COVERAGE_TOLERANCE;
  const months = [...new Set(input.months)].filter((m) => m >= 1 && m <= 12).sort((a, b) => a - b);
  const monthSet = new Set(months);
  const inScope = (iso: string): number | null => {
    const ym = yearMonthOf(iso);
    return ym && ym.year === input.year && monthSet.has(ym.month) ? ym.month : null;
  };

  const names = new Map<string, string>();
  for (const b of input.buildings) names.set(b.id, b.name);

  // LN hiện tại theo ô (toà thật) + chi phí chung toà ảo theo tháng.
  const net = new Map<string, { net: number; active: boolean }>();
  const virtualByMonth = new Map<number, number>();
  for (const r of input.accrual) {
    const m = inScope(r.month);
    if (m == null) continue;
    if (r.is_virtual) {
      virtualByMonth.set(m, (virtualByMonth.get(m) ?? 0) + r.net);
      continue;
    }
    if (!names.has(r.building_id)) continue;
    const key = coverageCellKey(m, r.building_id);
    const cur = net.get(key) ?? { net: 0, active: false };
    cur.net += r.net;
    cur.active = cur.active || r.net !== 0 || (r.revenue ?? 0) !== 0 || (r.expense ?? 0) !== 0;
    net.set(key, cur);
  }

  // RPC quyết toán bỏ qua tòa đã xoá. Không suy ra đây là kỳ chốt chung.
  const snaps = new Map<string, CoverageSnapshotRow>();
  const unverified: CoverageSnapshotRow[] = [];
  for (const s of currentProfitSnapshots(input.snapshots)) {
    const m = inScope(s.period_month);
    if (m == null) continue;
    if (!names.has(s.building_id)) {
      if (s.status === 'LOCKED') unverified.push(s);
      continue;
    }
    snaps.set(coverageCellKey(m, s.building_id), s);
  }

  // Nguồn quyết toán có thể trả nhiều công ty. Chỉ đánh dấu những ô đã thuộc phạm vi báo cáo.
  const settlements = new Map<string, LandlordIhomeProfitRow['status']>();
  for (const row of input.settlements) {
    const m = inScope(row.period_month);
    if (m != null && names.has(row.building_id)) settlements.set(coverageCellKey(m, row.building_id), row.status);
  }

  const buildings = [...names.entries()]
    .map(([id, name]) => ({ id, name }))
    .sort((a, b) => compareVi(a.name, b.name) || compareVi(a.id, b.id));

  const cells: Record<string, CoverageCell> = {};
  const byMonth: CoverageMonthSummary[] = [];
  const lockedBuildings = new Set<string>();
  let lockedSource = 0;
  let lockedAdjusted = 0;
  let lockedCurrent = 0;
  let openNet = 0;
  let lockedCount = 0;
  let changedCount = 0;
  let openCount = 0;

  for (const m of months) {
    const sum: CoverageMonthSummary = {
      month: m,
      locked: 0,
      changed: 0,
      open: 0,
      empty: 0,
      settledNames: [],
      unsettledNames: [],
      openNet: 0,
      virtualNet: virtualByMonth.get(m) ?? 0,
      hasVirtual: virtualByMonth.has(m),
    };
    for (const b of buildings) {
      const key = coverageCellKey(m, b.id);
      // Nhà vận hành quyết toán riêng, kể cả khi còn bản chốt chung của chính kỳ này.
      const settlement = settlements.get(key);
      if (settlement) {
        const closed = settlement === 'CLOSED';
        if (closed) sum.settledNames.push(b.name);
        else sum.unsettledNames.push(b.name);
        cells[key] = {
          month: m,
          buildingId: b.id,
          status: closed ? 'SETTLED' : 'UNSETTLED',
          lockedSource: null,
          lockedAdjusted: null,
          currentNet: null,
          delta: null,
          staleFlag: false,
        };
        continue;
      }
      const cur = net.get(key);
      const currentNet = cur?.net ?? 0;
      const snap = snaps.get(key);
      let cell: CoverageCell;
      if (snap?.status === 'LOCKED') {
        const delta = currentNet - snap.computed_profit;
        const staleFlag = snap.is_stale === true;
        const changed = staleFlag || Math.abs(delta) >= tol;
        cell = {
          month: m,
          buildingId: b.id,
          status: changed ? 'LOCKED_CHANGED' : 'LOCKED',
          lockedSource: snap.computed_profit,
          lockedAdjusted: snap.adjusted_profit,
          currentNet,
          delta,
          staleFlag,
        };
        sum.locked++;
        lockedCount++;
        if (changed) {
          sum.changed++;
          changedCount++;
        }
        lockedBuildings.add(b.id);
        lockedSource += snap.computed_profit;
        lockedAdjusted += snap.adjusted_profit;
        lockedCurrent += currentNet;
      } else {
        const open = !!cur?.active || !!snap;
        cell = {
          month: m,
          buildingId: b.id,
          status: open ? 'OPEN' : 'EMPTY',
          lockedSource: null,
          lockedAdjusted: null,
          currentNet,
          delta: null,
          staleFlag: false,
        };
        if (open) {
          sum.open++;
          sum.openNet += currentNet;
          openCount++;
          openNet += currentNet;
        } else sum.empty++;
      }
      cells[key] = cell;
    }
    byMonth.push(sum);
  }

  const virtualNet = byMonth.reduce((s, x) => s + x.virtualNet, 0);
  return {
    months,
    buildings,
    cells,
    byMonth,
    lockedCount,
    changedCount,
    openCount,
    lockedBuildingCount: lockedBuildings.size,
    unverifiedNote: unverifiedProfitNote(unverified),
    lockedSource,
    lockedAdjusted,
    lockedCurrent,
    lockedDelta: lockedCurrent - lockedSource,
    adjustmentTotal: lockedAdjusted - lockedSource,
    openNet,
    virtualNet,
    hasVirtual: byMonth.some((x) => x.hasVirtual),
  };
};

/**
 * Tách LN chưa chốt thành phần của các THÁNG ĐÃ HẾT và phần của tháng đang chạy (chưa hết
 * tháng, số còn thiếu ngày) — tiêu đề chỉ nên cộng tháng đã hết.
 */
export const splitOpenNetByMonthEnd = (
  coverage: Pick<ProfitCoverage, 'byMonth'>,
  year: number,
  today: { year: number; month: number },
): { ended: number; endedOpen: number; running: number; runningMonth: number | null } => {
  let ended = 0;
  let endedOpen = 0;
  let running = 0;
  let runningMonth: number | null = null;
  for (const m of coverage.byMonth) {
    if (year === today.year && m.month === today.month) {
      running += m.openNet;
      runningMonth = m.month;
    } else {
      ended += m.openNet;
      endedOpen += m.open;
    }
  }
  return { ended, endedOpen, running, runningMonth };
};

// ───────────────────────────── chữ hiển thị (desktop + mobile) ─────────────────────────────

export const COVERAGE_BASIS_NOTE =
  'Cơ sở: dồn tích theo kỳ phân bổ · phiếu đã chi, đã thu; từ 12/2026 gồm cả phiếu chưa chi · chỉ KQKD · trước lương điều hành và trước chia · bỏ toà ảo · công ty đang chọn. Nhà vận hành quyết toán riêng và không tính vào chốt LN chung.';

export const COVERAGE_OPEN_NOTE =
  'Số ước tính chưa trừ lương điều hành, chưa gồm phiếu chờ thu và chưa kiểm tra chi phí cố định còn thiếu.';

/** Số có dấu: +1.000 / −1.000 / 0 (dấu trừ thật, không gạch nối). */
export const signedAmount = (n: number, fmt: (v: number) => string): string =>
  `${n > 0 ? '+' : n < 0 ? '−' : ''}${fmt(Math.abs(n))}`;

export const coverageCellTitle = (cell: CoverageCell, buildingName: string, fmt: (v: number) => string): string => {
  const head = `${buildingName} · T${cell.month}`;
  if (cell.status === 'SETTLED') return `${head} · Đã quyết toán vận hành`;
  if (cell.status === 'UNSETTLED') return `${head} · Chưa quyết toán vận hành`;
  if (cell.status === 'LOCKED') return `${head}: đã chốt · LN chốt ${fmt(cell.lockedSource ?? 0)}`;
  if (cell.status === 'LOCKED_CHANGED') {
    return (
      `${head}: đã chốt nhưng nguồn đã đổi · LN chốt ${fmt(cell.lockedSource ?? 0)} → hiện tại ` +
      `${fmt(cell.currentNet)} (lệch ${signedAmount(cell.delta ?? 0, fmt)})` +
      (cell.staleFlag ? ' · máy chủ đánh dấu cũ' : '')
    );
  }
  if (cell.status === 'OPEN') return `${head}: chưa chốt · LN hiện tại ≈ ${fmt(cell.currentNet)}`;
  return `${head}: không phát sinh`;
};

/** Các dòng đối chiếu (F18 băng LN chốt ↔ hiện tại, F20 LN chưa chốt, F18 toà ảo). */
export const coverageSummaryLines = (
  c: ProfitCoverage,
  ctx: { year: number; today: { year: number; month: number }; singleMonth: boolean },
  fmt: (v: number) => string,
): { reconcile: string; reconcileSub: string; open: string | null; settlement: string | null; virtual: string | null } => {
  const joint = c.byMonth.reduce((n, m) => n + jointBuildingCount(m), 0);
  const settled = c.byMonth.reduce((n, m) => n + m.settledNames.length, 0);
  const unsettled = c.byMonth.reduce((n, m) => n + m.unsettledNames.length, 0);
  const settlement = settled + unsettled > 0
    ? `Vận hành cho chủ nhà (${ctx.singleMonth ? 'toà' : 'toà·tháng'}) · Đã quyết toán ${settled} · Chưa quyết toán ${unsettled}`
    : null;
  const reconcile =
    c.lockedCount > 0
      ? `Đã chốt ${
          ctx.singleMonth ? `${c.lockedCount}/${joint} toà` : `${c.lockedCount} toà·tháng (${c.lockedBuildingCount} toà)`
        }: LN chốt ${fmt(c.lockedSource)} · LN hiện tại ${fmt(c.lockedCurrent)} · lệch ${signedAmount(c.lockedDelta, fmt)}`
      : c.unverifiedNote
        ? 'Chưa xác minh được kỳ nào đã chốt chung trong phạm vi đang xem.'
        : joint === 0 && settlement
          ? 'Tất cả các toà trong kỳ đều quyết toán riêng.'
          : 'Chưa có toà nào đã chốt trong phạm vi đang xem.';
  const subParts: string[] = [];
  if (c.unverifiedNote) subParts.push(c.unverifiedNote);
  if (c.lockedCount > 0) subParts.push('LN chốt = LN nguồn lúc chốt, chưa gồm điều chỉnh tay');
  if (c.adjustmentTotal !== 0) subParts.push(`điều chỉnh tay khi chốt ${signedAmount(c.adjustmentTotal, fmt)}`);
  if (c.changedCount > 0) subParts.push(`${c.changedCount} toà·tháng nguồn đã đổi sau khi chốt`);
  const split = splitOpenNetByMonthEnd(c, ctx.year, ctx.today);
  const open =
    `LN chưa chốt (ước tính, trước chia): ${fmt(split.ended)} · ${split.endedOpen} toà·tháng` +
    (split.runningMonth != null && split.running !== 0
      ? ` · T${split.runningMonth} đang chạy ≈ ${fmt(split.running)} (chưa hết tháng, không cộng)`
      : '');
  const virtual = c.hasVirtual
    ? `Chi phí chung ở toà ảo — không vào chia LN: ${signedAmount(c.virtualNet, fmt)} (LN ròng toà ảo, cùng cơ sở)`
    : null;
  return { reconcile, reconcileSub: subParts.join(' · '), open: joint ? open : null, settlement, virtual };
};

// ───────────────────────────── phân rã LN đã chốt (F21) ─────────────────────────────

/** Một dòng profit_monthly — các trường phân rã đọc. */
export interface LockedSplitRow {
  building_id?: string;
  period_month?: string;
  status: 'DRAFT' | 'LOCKED';
  adjusted_profit: number;
  management_salary: number;
  shareholder_allocated_amount?: number;
  house_pool_amount?: number;
  unallocated_profit?: number;
  unallocated_disposition?: string | null;
}

export interface LockedProfitSplit {
  lockedCount: number;
  /** Σ adjusted_profit (LN đã chốt, gồm điều chỉnh tay). */
  adjusted: number;
  managementSalary: number;
  /** Phần cổ đông theo snapshot lúc chốt (gồm cả cổ đông đã xoá sau đó). */
  shareholderAllocated: number;
  housePool: number;
  /** unallocated, disposition RETAINED_EARNINGS. */
  retained: number;
  /** unallocated, disposition LEGACY_RETAINED_UNALLOCATED (chốt trước V3). */
  legacyRetained: number;
  heldForLandlord: number;
  /** unallocated, disposition CARRY_FORWARD. */
  carryForward: number;
  /** unallocated chưa có disposition hợp lệ. */
  undecided: number;
  /** adjusted − (lương + cổ đông + mọi phần chưa phân bổ): phải ≈ 0; khác 0 ⇒ snapshot lệch. */
  unexplained: number;
}

export const splitLockedProfit = (
  rows: readonly LockedSplitRow[],
  shares: readonly LandlordIhomeProfitRow[] = [],
): LockedProfitSplit => {
  const byMonth = new Map(shares.map(row => [`${row.building_id}:${row.period_month.slice(0, 7)}`, row]));
  const out: LockedProfitSplit = {
    lockedCount: 0,
    adjusted: 0,
    managementSalary: 0,
    shareholderAllocated: 0,
    housePool: 0,
    retained: 0,
    legacyRetained: 0,
    heldForLandlord: 0,
    carryForward: 0,
    undecided: 0,
    unexplained: 0,
  };
  for (const r of rows) {
    if (r.status !== 'LOCKED') continue;
    out.lockedCount++;
    out.adjusted += r.adjusted_profit;
    out.managementSalary += r.management_salary;
    out.shareholderAllocated += r.shareholder_allocated_amount ?? 0;
    out.housePool += r.house_pool_amount ?? 0;
    const u = r.unallocated_profit ?? 0;
    if (u === 0) continue;
    if (r.unallocated_disposition === 'RETAINED_EARNINGS' || r.unallocated_disposition === 'LEGACY_RETAINED_UNALLOCATED') {
      const share = byMonth.get(`${r.building_id}:${r.period_month?.slice(0, 7)}`);
      // Trừ khoản công ty đã phân bổ trước. Phần giữ hộ không thể vượt phần còn trong số đã khoá.
      const used = r.management_salary + (r.shareholder_allocated_amount ?? 0) + (r.house_pool_amount ?? 0);
      const companyLeft = share ? Math.max(0, share.manager_share - used) : 0;
      const held = share ? Math.max(0, Math.min(share.landlord_share, u - companyLeft)) : 0;
      out.heldForLandlord += held;
      if (r.unallocated_disposition === 'RETAINED_EARNINGS') out.retained += u - held;
      else out.legacyRetained += u - held;
    } else if (r.unallocated_disposition === 'CARRY_FORWARD') out.carryForward += u;
    else out.undecided += u;
  }
  out.unexplained =
    out.adjusted -
    (out.managementSalary + out.shareholderAllocated + out.housePool + out.retained + out.legacyRetained + out.heldForLandlord + out.carryForward + out.undecided);
  return out;
};

/** Diễn giải LN đã chốt thành các phần (tooltip KPI). Cơ sở: snapshot profit_monthly LOCKED, luỹ kế. */
export const lockedSplitTitle = (s: LockedProfitSplit, fmt: (v: number) => string): string =>
  `LN đã chốt ${fmt(s.adjusted)} = lương điều hành ${fmt(s.managementSalary)}` +
  ` + phần cổ đông lúc chốt ${fmt(s.shareholderAllocated)}` +
  (s.housePool ? ` + góp theo nhà ${fmt(s.housePool)}` : '') +
  ` + lợi nhuận giữ lại ${fmt(s.retained + s.legacyRetained)}` +
  (s.heldForLandlord ? ` + giữ hộ chủ nhà ${fmt(s.heldForLandlord)}` : '') +
  ` + chuyển kỳ sau ${fmt(s.carryForward)}` +
  (s.undecided !== 0 ? ` + chưa chọn cách xử lý ${fmt(s.undecided)}` : '') +
  (Math.abs(s.unexplained) >= COVERAGE_TOLERANCE ? ` · còn lệch ${signedAmount(s.unexplained, fmt)} chưa giải thích` : '');

/** Dòng phụ của KPI lợi nhuận giữ lại. */
export const retainedKpiSub = (s: LockedProfitSplit, fmt: (v: number) => string): string => {
  const parts: string[] = [];
  if (s.heldForLandlord) parts.push(`Giữ hộ chủ nhà ${fmt(s.heldForLandlord)}`);
  if (s.legacyRetained !== 0) parts.push(`gồm ${fmt(s.legacyRetained)} chốt kiểu cũ`);
  if (s.carryForward !== 0) parts.push(`chuyển kỳ sau ${fmt(s.carryForward)}`);
  if (s.undecided !== 0) parts.push(`chưa chọn ${fmt(s.undecided)}`);
  return parts.length > 0 ? parts.join(' · ') : 'phần còn lại sau lương điều hành và phân bổ cho cổ đông';
};

// Ghi chú cũ "chi lợi nhuận qua app đang tắt" đã bỏ (Đợt 2): trang lợi nhuận báo theo trạng thái sổ
// tổng (ProfitLedgerRouteBanner). Quản lý đã xoá còn số: đọc thẳng từ sổ lương điều hành (E10).

export const RETIRED_MANAGER_NOTE =
  'Quản lý đã xoá — app không chi được phần này. Đã trả ngoài app hay huỷ là việc chủ quyết; màn chỉ hiện số.';
