// =============================================================================
// profitReportChecks.ts — BỘ DÒ dùng chung của Báo cáo Lợi Nhuận (desktop + mobile).
//
// Mục đích: trang không được "ẩn/mất" chi phí hay doanh thu mà không ai thấy. Hàm
// thuần (không gọi mạng, không React) — trang truyền dữ liệu đã tải vào, nhận về
// danh sách cảnh báo để hiện chip + phần mở rộng (ProfitReportChecks.tsx).
//
// 1. So mức theo tháng trên phần chi KQKD đã lập. Tách số đã tính lợi nhuận
//    và số đã ghi sổ. Dấu hiệu trùng cần hai phiếu và kỳ gốc, độc lập với lệch giá.
//
//    Khớp dòng ↔ khoản: MIRROR SQL `app_private.landlord_missing_fixed_v1` /
//    `public.fee_type_matches` — hạng mục đã gắn khoá `income_expense_types.
//    fee_category` là nguồn đúng; khớp theo TÊN (feeTypeMatches) chỉ khi công ty
//    CHƯA gắn khoá nào cho khoản đó (tránh "Mua tủ lạnh" nhóm Điện bị coi là đã trả
//    tiền điện). Dòng không có hạng mục ("Không có hạng mục") được dò thêm theo tên
//    phiếu như expenseRankOf — cũng chỉ khi khoản đó chưa gắn khoá.
//
//    Ưu tiên cấu hình đúng kỳ trước cờ ẩn hiện hành. Thang máy chỉ đòi khi toà bật
//    has_elevator. Bỏ qua toà ảo, toà INACTIVE và — với Tiền nhà — các toà trong
//    `skipRentBuildingIds` (toà vận hành cho chủ nhà: iHome không trả tiền nhà).
//
// 2. PHIẾU CHỜ ĐÃ LÂU (F17): phiếu nằm trong tổng tháng nhưng lợi nhuận chưa tính (phiếu thu chờ
//    thu; phiếu chi Chưa chi của kỳ trước 12/2026) mà ngày phiếu cũ hơn N ngày (mặc định 30) so với
//    hôm nay. Từ kỳ 12/2026 phiếu Chưa chi được tính trừ khi bị yêu cầu sửa.
//
// 3. TÓM TẮT GHI CHÚ PHÒNG (F14/F45/F46): đếm từ kết quả useVacantRoomNotes —
//    phòng trống (mọi ghi chú 'vacant', kể cả phòng có dòng thanh lý/bỏ cọc),
//    phòng chưa có hoá đơn / có hoá đơn chưa thu, HĐ kết thúc chưa thanh lý.
//
// Số tiền ở đây là dữ liệu chạy lúc xem; file không chứa số liệu thật nào.
// =============================================================================

import type { AccrualReportRow } from '@/hooks/useAccrualReport';
import type { VacantRoomNote } from '@/hooks/reports/types';
import { pendingReturnLabel, type PendingReturn } from './profitPendingReturns';
import { feeTypeMatches } from '@/lib/feeCategories';
import { assessFee, groupFeeVouchers } from './profitFeeAssessment';
export { classifyFixedFee } from './profitFeeAssessment';

/** 9 khoản chi cố định theo toà — CÙNG khoá/thứ tự với FEE_KINDS (useFeeConfigMatrix),
 *  FIXED_EXPENSE_CATEGORIES và GRID_SERVER_KEYS (test đối chiếu ở profitReportChecks.test.ts). */
export const FIXED_FEE_KINDS = [
  { key: 'tien_nha', label: 'Tiền nhà' },
  { key: 'dien', label: 'Tiền điện' },
  { key: 'nuoc', label: 'Tiền nước' },
  { key: 'internet', label: 'Internet' },
  { key: 'quan_ly', label: 'Quản lý' },
  { key: 've_sinh', label: 'Vệ sinh' },
  { key: 'cong_an', label: 'Công an' },
  { key: 'rac', label: 'Rác' },
  { key: 'thang_may', label: 'Thang máy' },
] as const;

export type FixedFeeKey = (typeof FIXED_FEE_KINDS)[number]['key'];

const FIXED_FEE_KEYS: readonly FixedFeeKey[] = FIXED_FEE_KINDS.map((k) => k.key);
const FIXED_FEE_LABEL: Readonly<Record<FixedFeeKey, string>> = Object.fromEntries(
  FIXED_FEE_KINDS.map((k) => [k.key, k.label]),
) as Record<FixedFeeKey, string>;

export const isFixedFeeKey = (v: unknown): v is FixedFeeKey =>
  typeof v === 'string' && (FIXED_FEE_KEYS as readonly string[]).includes(v);

export { DEFAULT_SHORT_RATIO, DEFAULT_OVER_RATIO } from './profitFeeAssessment';
/** Phiếu chờ có ngày phiếu cũ hơn số ngày này (so với hôm nay) là "chờ lâu". */
export const DEFAULT_STALE_PENDING_DAYS = 30;

// ───────────────────────────── đầu vào ─────────────────────────────

/** Các trường của một dòng `useAccrualMonthReport` mà bộ dò đọc. */
export type ProfitCheckRow = Pick<
  AccrualReportRow,
  | 'voucherId'
  | 'voucherName'
  | 'buildingId'
  | 'buildingName'
  | 'voucherDate'
  | 'typeId'
  | 'typeName'
  | 'category'
  | 'income'
  | 'expense'
  | 'countsInBusinessResult'
  | 'approvalStatus'
  | 'countedInProfit'
  | 'voucherCode'
  | 'organizationId'
  | 'originalAmount'
  | 'originalStart'
  | 'originalEnd'
  | 'utilityAccountId'
  | 'utilityType'
  | 'cashState'
  | 'needsReview'
  | 'evidenceVersion'
>;

/** Toà (từ useBuildings({ includeVirtual: true }) — dùng nguyên object). */
export interface ProfitCheckBuilding {
  id: string;
  organization_id?: string | null;
  name?: string | null;
  is_virtual?: boolean | null;
  has_elevator?: boolean | null;
  /** Khoản "không áp dụng" của toà — NGUỒN DUY NHẤT của cờ không áp dụng. */
  hidden_fixed_expenses?: readonly string[] | null;
  /** 'ACTIVE' | 'INACTIVE' — toà ngừng hoạt động không bị đòi chi cố định. */
  status?: string | null;
}

export type FixedFeeBasis = 'SUGGESTION' | 'PUBLISHED' | 'COMMITMENT' | 'CEILING' | 'UNVERIFIED';

export interface ProfitCheckFeeRate {
  buildingId: string;
  feeCategory: string;
  /** Mức MỖI KỲ (tháng); null/≤0 = chưa khai mức ⇒ chỉ kiểm có/không. */
  defaultAmount: number | null;
  /** get_fee_config_matrix_v1 đọc từ buildings.hidden_fixed_expenses. */
  notApplicable?: boolean;
  basis?: FixedFeeBasis;
  amount?: number | null;
  /** Giá công bố vẫn có thể có hiệu lực song song với cam kết. */
  publishedAmount?: number | null;
  dueDay?: number | null;
  ruleVersion?: string;
  canReadLimits?: boolean;
  ceilingAmount?: number | null;
  ceilingRatioPending?: boolean;
  historyIncomplete?: boolean;
}

/** Hạng mục chi (useIncomeExpenseTypes('expense')) — chỉ cần id + khoá phí. */
export interface ProfitCheckExpenseType {
  id: string;
  fee_category?: string | null;
  spend_mode?: string | null;
}

export interface ProfitReportChecksOptions {
  shortRatio?: number;
  overRatio?: number;
  stalePendingDays?: number;
}

export interface ProfitReportChecksInput {
  /** Kỳ đang xem, YYYY-MM hoặc YYYY-MM-01. Chốt luôn kiểm kể cả chưa đến hạn. */
  period?: string;
  closing?: boolean;
  organizationId?: string;
  /** accrual.rows của useAccrualMonthReport (chế độ dồn tích). */
  rows: readonly ProfitCheckRow[];
  buildings: readonly ProfitCheckBuilding[];
  /** useFeeConfigMatrix().data — thiếu thì mọi khoản coi như chưa khai mức. */
  feeRates?: readonly ProfitCheckFeeRate[] | null;
  /** useIncomeExpenseTypes('expense').data — thiếu thì khớp theo tên cho mọi khoản. */
  expenseTypes?: readonly ProfitCheckExpenseType[] | null;
  /** Toà đang lọc trên trang; rỗng/null = mọi toà trong `buildings`. */
  scopeBuildingIds?: readonly string[] | null;
  /** Toà KHÔNG phải trả tiền nhà (toà vận hành cho chủ nhà) ⇒ không báo thiếu Tiền nhà. */
  skipRentBuildingIds?: Iterable<string> | null;
  /** Hôm nay 'YYYY-MM-DD' (truyền vào để hàm thuần, test được). */
  today: string;
  options?: ProfitReportChecksOptions;
}

// ───────────────────────────── đầu ra ─────────────────────────────

export type FixedFeeStatus = 'MISSING' | 'SHORT' | 'OVER' | 'POSSIBLE_DUPLICATE' | 'REVIEW' | 'OK';

export interface FixedFeeVoucher {
  voucherId: string;
  voucherCode: string | null;
  voucherName: string;
  voucherDate: string | null;
  /** Phần chi của phiếu phân bổ vào tháng đang xem. */
  amount: number;
  /** Phiếu còn Chưa chi (chỉ để ghi nhãn). */
  pending: boolean;
  profitAmount: number;
  cashState: 'PAID' | 'UNPAID' | 'INTERNAL' | null;
  needsReview: boolean;
  utilityAccountId: string | null;
  /** Số tiền gốc gộp theo kỳ, trước phân bổ. */
  periods: { start: string; end: string; amount: number }[];
  missingPeriod?: boolean;
  /** Tổng tiền gốc của riêng phiếu trong tháng bắt đầu kỳ áp dụng. */
  ceilingCheck?: { amount: number; excess: number };
  ceilingUnchecked?: boolean;
  duplicate: boolean;
  evidenceVersion?: string;
}

export interface FixedFeeCell {
  buildingId: string;
  buildingName: string;
  key: FixedFeeKey;
  label: string;
  status: FixedFeeStatus;
  /** Lý do độc lập vẫn cần rà dù phiếu chưa tính lợi nhuận đã nằm trong danh sách chặn. */
  reviewReason?: 'SHORT' | 'DISABLED';
  basis: FixedFeeBasis;
  dueDate: string | null;
  deferred: boolean;
  incomplete: boolean;
  ruleVersion?: string;
  note: string;
  /** Không điền sẵn theo giá khi giá cao hơn cam kết đã biết. */
  exceedsCommitment?: boolean;
  /** Gợi ý nhập liệu, tách riêng để không cộng tiền điện nước hoặc khoản chưa đến hạn vào ước thiếu. */
  entrySuggestion?: number;
  /** Mức mỗi kỳ đã khai (> 0); null = chưa khai mức. */
  expected: number | null;
  /** Đã có trong tháng (đã chi + Chưa chi). */
  actual: number;
  profitAmount: number;
  /** Chỉ cộng phần phân bổ của phiếu đã ghi sổ thật. null khi thiếu quyền hoặc căn cứ. */
  paidAmount: number | null;
  /** Phần của `actual` còn Chưa chi. */
  pendingAmount: number;
  /** Chênh với mức áp dụng, không phải số tiền trùng. */
  gap: number;
  /** actual / expected (không chia tổng tháng cho trần của từng phiếu). */
  ratio: number | null;
  /** Một khoản có thể vừa vượt mức, vừa có cặp phiếu cần đối chiếu. */
  duplicateReason?: 'SAME_METER' | 'SAME_PERIOD_AMOUNT';
  vouchers: FixedFeeVoucher[];
}

export const FEE_HISTORY_NOTE = 'Kỳ này có nhà đã chốt khi chưa lưu đủ quy tắc chi phí. Mức đối chiếu của những nhà đó chỉ để tham khảo.';

export interface FixedFeeChecks {
  /** Thông tin chung của kỳ, không đếm vào việc cần rà hoặc yêu cầu xác nhận. */
  historyIncomplete?: boolean;
  /** Mọi ô đã kiểm (kể cả OK), theo toà rồi thứ tự khoản. */
  cells: FixedFeeCell[];
  /** Ô có vấn đề (≠ OK), cùng thứ tự. */
  issues: FixedFeeCell[];
  checkedBuildingCount: number;
  /** Toà có ≥1 khoản MISSING hoặc SHORT. */
  missingBuildingCount: number;
  /** Toà có ≥1 khoản POSSIBLE_DUPLICATE. */
  duplicateBuildingCount: number;
  overBuildingCount: number;
  overCount: number;
  reviewCount: number;
  incompleteCount: number;
  deferredCount: number;
  missingCount: number;
  shortCount: number;
  duplicateCount: number;
  /** MISSING mà toà chưa khai mức cho khoản đó (không ước được số tiền). */
  unpricedMissingCount: number;
  /** Σ gap của MISSING + SHORT có mức ≈ chi phí đang thiếu ⇒ lợi nhuận có thể cao hơn thật. */
  missingAmount: number;
  /** Tổng phần vượt, không dùng để ước lượng số tiền trùng. */
  excessAmount: number;
}

/** Chưa đặt lịch không đồng nghĩa với một ngày hẹn trong tương lai. */
export function feeDeferralLabel(cell: Pick<FixedFeeCell, 'deferred' | 'dueDate'>): string | undefined {
  if (!cell.deferred) return undefined;
  return cell.dueDate ? 'Chưa đến lịch · hạn ' + cell.dueDate.split('-').reverse().join('/') : 'Chưa ghi nhận';
}

/** Dùng chung thứ tự ưu tiên và mức độ của thẻ chi tiết phí trên cả hai giao diện. */
export function fixedFeeReviewNotice(fees: FixedFeeChecks) {
  const scheduled = fees.cells.filter(c => c.deferred && c.dueDate).length;
  const unscheduled = fees.deferredCount - scheduled;
  const deferred = [
    unscheduled && `Chưa ghi nhận · ${unscheduled} khoản`,
    scheduled && `Chưa đến lịch · ${scheduled} khoản`,
  ].filter(Boolean).join(' · ');
  // Cùng thứ tự ưu tiên với bước chốt. Vẫn giữ lý do thiếu nguồn trong chi tiết khoản.
  const toReview = fees.issues.filter(c => c.status === 'REVIEW' && (!c.incomplete || c.profitAmount !== c.actual));
  const review = toReview.length;
  const incomplete = fees.incompleteCount - toReview.filter(c => c.incomplete).length;
  const title = [
    review && `Nên đối chiếu · ${review} khoản`,
    incomplete && `Chưa kiểm đủ · ${incomplete} khoản`,
  ].filter(Boolean).join(' · ');
  return { title: title || deferred || 'Chi tiết phí theo tòa', deferred, needsReview: review > 0 };
}

/** Đếm riêng tòa, phiếu và số chênh của từng lý do, cùng cách đặt tên trên hai màn. */
export function fixedFeeNotice(fees: FixedFeeChecks, section: 'missing' | 'short' | 'over') {
  const status = section === 'missing' ? 'MISSING' : section === 'short' ? 'SHORT' : 'OVER';
  const cells = fees.issues.filter(c => c.status === status);
  const labels = { SUGGESTION: 'gợi ý', PUBLISHED: 'giá công bố', CEILING: 'trần mỗi phiếu',
    COMMITMENT: 'cam kết tháng', UNVERIFIED: 'mức đối chiếu' };
  const basis = cells.length && cells.every(c => c.basis === cells[0].basis) ? labels[cells[0].basis] : 'mức đối chiếu';
  const title = section === 'missing' ? 'Thiếu chi cố định' : (section === 'short' ? 'Thấp hơn ' : 'Vượt ') + basis;
  return {
    cells, title,
    buildings: new Set(cells.map(c => c.buildingId)).size,
    vouchers: new Set(cells.flatMap(c => c.vouchers.map(v => v.voucherId))).size,
    amount: cells.reduce((sum, c) => sum + c.gap, 0),
  };
}

export interface StalePendingVoucher {
  voucherId: string;
  voucherName: string;
  buildingId: string | null;
  buildingName: string | null;
  voucherDate: string;
  ageDays: number;
  /** Phần thu / chi của phiếu đang nằm trong tổng tháng. */
  income: number;
  expense: number;
}

export interface StalePendingChecks {
  thresholdDays: number;
  /** Cũ nhất trước. */
  vouchers: StalePendingVoucher[];
  count: number;
  income: number;
  expense: number;
}

export interface ProfitReportChecksResult {
  fixedFees: FixedFeeChecks;
  stalePending: StalePendingChecks;
  /** true khi có bất kỳ cảnh báo nào (để trang không hiện "khớp" màu xanh). */
  hasWarnings: boolean;
}

// ───────────────────────────── khớp khoản ─────────────────────────────

export interface FeeKeyContext {
  /** typeId → fee_category của hạng mục (null = hạng mục chưa gắn khoá). */
  feeCategoryByTypeId: ReadonlyMap<string, string | null>;
  /** Khoản mà công ty ĐÃ gắn cho ít nhất một hạng mục ⇒ tắt khớp theo tên. */
  mappedKeys: ReadonlySet<string>;
}

export const buildFeeKeyContext = (
  expenseTypes: readonly ProfitCheckExpenseType[] | null | undefined,
): FeeKeyContext => {
  const feeCategoryByTypeId = new Map<string, string | null>();
  const mappedKeys = new Set<string>();
  for (const t of expenseTypes ?? []) {
    const fc = t.fee_category ?? null;
    feeCategoryByTypeId.set(t.id, fc);
    if (fc) mappedKeys.add(fc);
  }
  return { feeCategoryByTypeId, mappedKeys };
};

/**
 * Khoản chi cố định của một dòng, hoặc null nếu không thuộc khoản nào.
 * Hạng mục đã gắn khoá ⇒ đúng khoá đó (khớp tên bị bỏ qua). Hạng mục chưa gắn khoá
 * (hoặc không có trong danh sách) ⇒ khớp theo tên, nhưng chỉ cho khoản mà công ty
 * chưa gắn khoá. Khớp nhiều khoản ⇒ lấy khoản đứng trước (thứ tự FIXED_FEE_KINDS).
 */
export const resolveFixedFeeKey = (
  row: Pick<ProfitCheckRow, 'typeId' | 'typeName' | 'category' | 'voucherName'>,
  ctx: FeeKeyContext,
): FixedFeeKey | null => {
  const fc = row.typeId != null ? ctx.feeCategoryByTypeId.get(row.typeId) ?? null : null;
  if (fc != null) return isFixedFeeKey(fc) ? fc : null;
  for (const key of FIXED_FEE_KEYS) {
    if (ctx.mappedKeys.has(key)) continue;
    if (feeTypeMatches(key, row.category, row.typeName)) return key;
    // Phiếu không có hạng mục: tên phiếu là nguồn duy nhất (vd "Tiền nhà (tự động lập)").
    if (row.typeId == null && feeTypeMatches(key, null, row.voucherName)) return key;
  }
  return null;
};

// ───────────────────────────── ngày ─────────────────────────────

const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})/;

/** Số ngày từ `from` tới `to` ('YYYY-MM-DD', theo lịch, không theo múi giờ). null nếu sai dạng. */
export const daysBetween = (from: string | null | undefined, to: string | null | undefined): number | null => {
  const a = ISO_DAY.exec(from ?? '');
  const b = ISO_DAY.exec(to ?? '');
  if (!a || !b) return null;
  const ta = Date.UTC(Number(a[1]), Number(a[2]) - 1, Number(a[3]));
  const tb = Date.UTC(Number(b[1]), Number(b[2]) - 1, Number(b[3]));
  if (!Number.isFinite(ta) || !Number.isFinite(tb)) return null;
  return Math.round((tb - ta) / 86_400_000);
};

// ───────────────────────────── bộ dò ─────────────────────────────

const compareVi = (a: string, b: string): number => a.localeCompare(b, 'vi', { sensitivity: 'base' });

export const computeFixedFeeChecks = (
  input: Omit<ProfitReportChecksInput, 'today'> & { today?: string },
): FixedFeeChecks => {
  const ctx = buildFeeKeyContext(input.expenseTypes);
  const ceilingTypes = new Set(input.expenseTypes?.filter(t => t.spend_mode === 'TRAN').map(t => t.id));
  const scope = input.scopeBuildingIds?.length ? new Set(input.scopeBuildingIds) : null;
  const skipRent = new Set(input.skipRentBuildingIds ?? []);

  const rateOf = new Map<string, ProfitCheckFeeRate>();
  for (const r of input.feeRates ?? []) rateOf.set(`${r.buildingId}|${r.feeCategory}`, r);

  const targets = input.buildings
    .filter((b) => !b.is_virtual && b.status !== 'INACTIVE' && (!scope || scope.has(b.id)))
    .filter((b) => !input.organizationId || !b.organization_id || b.organization_id === input.organizationId);
  const byId = new Map(targets.map((b) => [b.id, b]));
  const parts = new Map<string, ProfitCheckRow[]>();
  const rowBuildingName = new Map<string, string>();
  for (const row of input.rows) {
    if (!row.buildingId || !(row.expense > 0) || row.countsInBusinessResult === false) continue;
    const building = byId.get(row.buildingId);
    if (!building) continue;
    const org = building.organization_id ?? input.organizationId;
    if (row.organizationId && org && row.organizationId !== org) continue;
    if (row.buildingName) rowBuildingName.set(row.buildingId, row.buildingName);
    const key = resolveFixedFeeKey(row, ctx);
    if (!key) continue;
    const id = row.buildingId + '|' + key;
    const group = parts.get(id) ?? [];
    group.push(row);
    parts.set(id, group);
  }

  const cells: FixedFeeCell[] = [];
  const nameOf = (b: ProfitCheckBuilding) => (b.name ?? rowBuildingName.get(b.id) ?? '').trim();
  targets.sort((a, b) => compareVi(nameOf(a), nameOf(b)) || compareVi(a.id, b.id));
  for (const b of targets) {
    for (const key of FIXED_FEE_KEYS) {
      if (key === 'thang_may' && !b.has_elevator) continue;
      if (key === 'tien_nha' && skipRent.has(b.id)) continue;
      const id = b.id + '|' + key;
      const rate = rateOf.get(id);
      const disabled = rate?.notApplicable ?? !!b.hidden_fixed_expenses?.includes(key);
      const group = parts.get(id) ?? [];
      if (disabled && !group.length) continue;
      cells.push({
        buildingId: b.id,
        buildingName: nameOf(b),
        key,
        label: FIXED_FEE_LABEL[key],
        ...assessFee(key, groupFeeVouchers(key, group,
          rate?.basis === 'CEILING' && rate.canReadLimits !== false ? ceilingTypes : undefined), rate, disabled, input),
      });
    }
  }

  const issues = cells.filter((c) => c.status !== 'OK' && !c.deferred);
  const missing = issues.filter((c) => c.status === 'MISSING' || c.status === 'SHORT');
  const over = issues.filter((c) => c.status === 'OVER');
  const duplicates = issues.filter((c) => !!c.duplicateReason);
  const countBuildings = (group: FixedFeeCell[]) => new Set(group.map(c => c.buildingId)).size;
  return {
    cells,
    issues,
    checkedBuildingCount: targets.length,
    historyIncomplete: input.feeRates?.some(r => byId.has(r.buildingId) && r.historyIncomplete) ?? false,
    missingBuildingCount: countBuildings(missing),
    duplicateBuildingCount: countBuildings(duplicates),
    overBuildingCount: countBuildings(over),
    missingCount: missing.filter(c => c.status === 'MISSING').length,
    shortCount: missing.filter(c => c.status === 'SHORT').length,
    overCount: over.length,
    duplicateCount: duplicates.length,
    reviewCount: issues.filter(c => c.status === 'REVIEW').length,
    incompleteCount: issues.filter(c => c.incomplete).length,
    deferredCount: cells.filter(c => c.deferred).length,
    unpricedMissingCount: missing.filter(c => c.expected == null).length,
    missingAmount: missing.reduce((sum, c) => sum + c.gap, 0),
    excessAmount: over.reduce((sum, c) => sum + c.gap, 0),
  };
};

/** Phiếu nằm trong tổng mà lợi nhuận chưa tính, có ngày phiếu cũ hơn `thresholdDays` ngày so với `today`. */
export const findStalePendingVouchers = (
  rows: readonly ProfitCheckRow[],
  today: string,
  thresholdDays: number = DEFAULT_STALE_PENDING_DAYS,
): StalePendingChecks => {
  const byVoucher = new Map<string, StalePendingVoucher>();
  for (const row of rows) {
    if (row.countedInProfit) continue;
    const age = daysBetween(row.voucherDate, today);
    if (age == null || age <= thresholdDays) continue;
    const v = byVoucher.get(row.voucherId);
    if (v) {
      v.income += row.income;
      v.expense += row.expense;
    } else {
      byVoucher.set(row.voucherId, {
        voucherId: row.voucherId,
        voucherName: row.voucherName,
        buildingId: row.buildingId,
        buildingName: row.buildingName,
        voucherDate: (row.voucherDate ?? '').slice(0, 10),
        ageDays: age,
        income: row.income,
        expense: row.expense,
      });
    }
  }
  const vouchers = [...byVoucher.values()]
    .filter((v) => v.income !== 0 || v.expense !== 0)
    .sort((a, b) => a.voucherDate.localeCompare(b.voucherDate) || compareVi(a.voucherName, b.voucherName));
  return {
    thresholdDays,
    vouchers,
    count: vouchers.length,
    income: vouchers.reduce((s, v) => s + v.income, 0),
    expense: vouchers.reduce((s, v) => s + v.expense, 0),
  };
};

export const computeProfitReportChecks = (input: ProfitReportChecksInput): ProfitReportChecksResult => {
  const fixedFees = computeFixedFeeChecks(input);
  const stalePending = findStalePendingVouchers(
    input.rows,
    input.today,
    input.options?.stalePendingDays ?? DEFAULT_STALE_PENDING_DAYS,
  );
  return {
    fixedFees,
    stalePending,
    hasWarnings: fixedFees.issues.length > 0 || stalePending.count > 0,
  };
};

// ───────────────────────────── ghi chú phòng ─────────────────────────────

export interface RoomNotesSummary {
  /** F45: mọi phòng trống cuối tháng (ghi chú 'vacant'), kể cả phòng có dòng thanh lý/bỏ cọc. */
  vacantRooms: number;
  /** F14: phòng còn HĐ mà tháng này CHƯA có hoá đơn tiền phòng. */
  missingInvoiceRooms: number;
  /** F14: phòng có hoá đơn tháng này nhưng chưa thu đồng nào. */
  unpaidInvoiceRooms: number;
  unpaidInvoiceAmount: number;
  /** Trong số phòng chưa thu: hoá đơn đã quá hạn. */
  overdueInvoiceRooms: number;
  /** F46: HĐ kết thúc trong tháng chưa thanh lý (chỉ có khi hook bật includeEndedContracts). */
  endedUnsettled: number;
  /** Σ còn nợ trên hoá đơn tháng của các HĐ đó. */
  endedUnsettledRemaining: number;
}

export const summarizeRoomNotes = (
  notes: ReadonlyMap<string, VacantRoomNote> | null | undefined,
  returns?: { month: string; pending?: ReadonlyMap<string, PendingReturn> },
): RoomNotesSummary => {
  const out: RoomNotesSummary = {
    vacantRooms: 0,
    missingInvoiceRooms: 0,
    unpaidInvoiceRooms: 0,
    unpaidInvoiceAmount: 0,
    overdueInvoiceRooms: 0,
    endedUnsettled: 0,
    endedUnsettledRemaining: 0,
  };
  if (!notes) return out;
  for (const n of notes.values()) {
    if (n.kind === 'vacant') out.vacantRooms++;
    else if (n.kind === 'active') {
      if (n.invoiceState === 'none') out.missingInvoiceRooms++;
      else if (n.invoiceState === 'unpaid') {
        out.unpaidInvoiceRooms++;
        out.unpaidInvoiceAmount += n.invoiceRemaining ?? 0;
        if (n.invoiceOverdue) out.overdueInvoiceRooms++;
      }
    } else if (n.kind === 'ended_unsettled') {
      if (returns && n.contractId && pendingReturnLabel(returns.pending?.get(n.contractId), n.roomId, returns.month)) continue;
      out.endedUnsettled++;
      out.endedUnsettledRemaining += n.finalInvoiceRemaining ?? 0;
    }
  }
  return out;
};

/**
 * Số điền sẵn khi bấm "Lập phiếu" ở một ô chi cố định: thiếu hẳn ⇒ nguyên mức; thiếu số ⇒ PHẦN CÒN THIẾU
 * (điền nguyên mức rồi lưu là cộng trùng phần đã có); chưa khai mức ⇒ 0 (người dùng tự nhập).
 */
export const fixedFeePrefillAmount = (cell: Pick<FixedFeeCell, 'status' | 'expected' | 'gap' | 'exceedsCommitment' | 'entrySuggestion'>): number => {
  if (cell.exceedsCommitment) return 0;
  if (cell.status === 'MISSING') return Math.max(0, cell.entrySuggestion ?? cell.gap);
  return cell.status === 'SHORT' ? Math.max(0, cell.gap) : 0;
};

const vnd = (n: number): string => `${Math.round(n).toLocaleString('vi-VN')} đ`;
const ddmm = (iso: string | null | undefined): string => {
  const m = /^\d{4}-(\d{2})-(\d{2})/.exec(iso ?? '');
  return m ? `${m[2]}/${m[1]}` : '?';
};

/** Chữ ghi chú phòng CÒN HĐ theo hoá đơn kỳ (desktop + mobile dùng chung). */
export const activeRoomNoteText = (note: VacantRoomNote): string =>
  note.invoiceState === 'unpaid'
    ? `Có hoá đơn, chưa thu ${vnd(note.invoiceRemaining ?? note.invoiceTotal ?? 0)}${note.invoiceOverdue ? ' — quá hạn' : ''}`
    : 'Chưa có hoá đơn tháng này';

/** Chữ ghi chú HĐ kết thúc giữa tháng mà chưa thanh lý xong (desktop + mobile dùng chung). */
export const endedUnsettledNoteText = (note: VacantRoomNote, pendingReturn = false): string => {
  const hd = note.contractNumber ? `HĐ ${note.contractNumber}` : 'HĐ';
  const why = note.missingTermination ? 'chưa thanh lý' : 'thanh lý chưa xong, chưa có hoá đơn cuối';
  const owe = (note.finalInvoiceRemaining ?? 0) > 0 ? ` · còn phải thu ${vnd(note.finalInvoiceRemaining ?? 0)}` : '';
  return `${hd} kết thúc ${ddmm(note.endedOn)}${pendingReturn ? '' : ' — ' + why}${owe}`;
};

export const pendingRoomNoteText = (note: VacantRoomNote): string =>
  note.kind === 'active' ? activeRoomNoteText(note) : endedUnsettledNoteText(note, true);
