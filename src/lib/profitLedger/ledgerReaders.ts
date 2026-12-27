// Bộ đọc các RPC ĐỌC của sổ tổng: E1 (sổ tổng cổ đông), E2 (sổ chi tiết), E3 (cổ đông tự xem),
// E10 (sổ lương điều hành).
// Nguồn hợp đồng: supabase/migrations/20261115083533_so_tong_loi_nhuan_doc.sql (+ d1_doc_interface.md).

import { readProfitLedgerRoute, type ProfitLedgerRoute } from './route';
import {
  bool, count, day, fail, instant, list, money, month, obj, oneOf, optDay, optMoney, optObj, optStr,
  sameMoney, str, uniqueBy, type PayloadRow,
} from './readPrimitives';
import {
  readBalanceStatus, readExcluded, readMarker, readNeedsReview,
  type ExcludedBeforeMarker, type LedgerBalanceStatus, type NeedsReviewSummary, type ProfitLedgerMarker,
} from './sharedReaders';

/* ───────────────────────────── E1 shareholder_profit_ledger_v1 ───────────────────────────── */

export interface ShareholderLedgerRow {
  shareholder_id: string;
  name: string;
  is_active: boolean;
  /** Cổ đông đã xoá nhưng còn số (số dư ≠ 0, phiếu chờ duyệt, hoặc phiếu lương chờ xem lại). */
  is_deleted: boolean;
  has_login: boolean;
  marker: ProfitLedgerMarker | null;
  /** Phân bổ các tháng đã chốt SAU mốc. */
  allocated: number;
  /** Phiếu đã duyệt (kể cả chưa chi tiền). */
  payouts_approved: number;
  /** Phiếu đang chờ duyệt — đã trừ vào số dư. */
  payouts_pending: number;
  /** ΣY_i: phần lợi nhuận đã trả qua phiếu lương. */
  salary_investment: number;
  /** ΣD_i: phần lương đã trừ để bù tạm ứng. */
  salary_advance_offset: number;
  /** = allocated − payouts_approved − payouts_pending − (salary_investment − salary_advance_offset). */
  balance: number;
  status: LedgerBalanceStatus;
  /** = max(−balance, 0): số đang tạm ứng chưa bù. */
  open_advance: number;
  needs_review_count: number;
}

export interface ShareholderLedger {
  organization_id: string;
  route: ProfitLedgerRoute;
  as_of: string;
  shareholders: ShareholderLedgerRow[];
}

function readShareholderRow(row: PayloadRow, path: string): ShareholderLedgerRow {
  const balance = money(row.balance, `${path}.balance`);
  const openAdvance = money(row.open_advance, `${path}.open_advance`);
  if (!sameMoney(openAdvance, Math.max(-balance, 0))) fail(`${path}.open_advance`);
  return {
    shareholder_id: str(row.shareholder_id, `${path}.shareholder_id`),
    name: str(row.name, `${path}.name`),
    is_active: bool(row.is_active, `${path}.is_active`),
    is_deleted: bool(row.is_deleted, `${path}.is_deleted`),
    has_login: bool(row.has_login, `${path}.has_login`),
    marker: readMarker(row.marker, `${path}.marker`),
    allocated: money(row.allocated, `${path}.allocated`),
    payouts_approved: money(row.payouts_approved, `${path}.payouts_approved`),
    payouts_pending: money(row.payouts_pending, `${path}.payouts_pending`),
    salary_investment: money(row.salary_investment, `${path}.salary_investment`),
    salary_advance_offset: money(row.salary_advance_offset, `${path}.salary_advance_offset`),
    balance,
    status: readBalanceStatus(row.status, balance, `${path}.status`),
    open_advance: openAdvance,
    needs_review_count: count(row.needs_review_count, `${path}.needs_review_count`),
  };
}

export function readShareholderLedger(value: unknown, organizationId: string): ShareholderLedger {
  const root = obj(value, 'E1');
  if (root.organization_id !== organizationId) fail('E1.organization_id');
  return {
    organization_id: organizationId,
    route: readProfitLedgerRoute(str(root.route, 'E1.route')),
    as_of: instant(root.as_of, 'E1.as_of'),
    shareholders: uniqueBy(list(root.shareholders, 'E1.shareholders', readShareholderRow), (r) => r.shareholder_id, 'E1.shareholders'),
  };
}

/* ─────────────────────────── E2 shareholder_profit_ledger_entries_v1 ─────────────────────────── */

export const LEDGER_ENTRY_KINDS = [
  'ALLOCATION', 'PAYOUT', 'SALARY', 'SALARY_OFFSET', 'SALARY_REVIEW', 'SHARED_FUND', 'OPENING_ADVANCE',
] as const;
export type LedgerEntryKind = (typeof LEDGER_ENTRY_KINDS)[number];

export interface ShareholderLedgerEntry {
  /** Khoá React duy nhất: `kind:(line_id ?? voucher_id)`. */
  key: string;
  kind: LedgerEntryKind;
  line_id: string | null;
  period_month: string | null;
  building_id: string | null;
  building_name: string | null;
  /** Số có dấu trên sổ, gồm cả phần được chia từ quỹ và tạm ứng đầu kỳ. */
  amount: number;
  /** Chỉ SALARY_REVIEW: phần đầu tư máy gợi ý. */
  suggested: number | null;
  voucher_id: string | null;
  voucher_code: string | null;
  voucher_name?: string | null;
  voucher_date: string | null;
  /** approval_status của phiếu ('APPROVED' | 'UNAPPROVED' …). */
  voucher_status: string | null;
  /** Chỉ PAYOUT: posting_status ('UNPOSTED' | 'POSTED' | null …). */
  posting_status: string | null;
  account_name: string | null;
  maker_user_id: string | null;
  is_mine: boolean;
  is_advance: boolean;
  created_at: string;
  /** Dòng nằm trước mốc: hiện mờ, không vào số dư. */
  excluded_by_marker: boolean;
  running_balance: number;
}

export interface ShareholderLedgerTotals {
  allocated: number;
  payouts_approved: number;
  payouts_pending: number;
  salary_investment: number;
  salary_advance_offset: number;
  balance: number;
  status: LedgerBalanceStatus;
  excluded_before_marker: ExcludedBeforeMarker;
  needs_review: NeedsReviewSummary;
}

export interface LedgerSubjectSummary {
  shareholder_id: string;
  name: string;
  is_active: boolean;
  is_deleted: boolean;
  has_login: boolean;
}

export interface ShareholderLedgerEntries {
  organization_id: string;
  shareholder: LedgerSubjectSummary;
  marker: ProfitLedgerMarker | null;
  totals: ShareholderLedgerTotals;
  entries: ShareholderLedgerEntry[];
  settlement_periods?: { voucher_id: string; month: string }[];
  historical_advances?: HistoricalAdvance[];
}

function readEntry(row: PayloadRow, path: string): ShareholderLedgerEntry {
  const kind = oneOf(row.kind, LEDGER_ENTRY_KINDS, `${path}.kind`);
  const lineId = optStr(row.line_id, `${path}.line_id`);
  const voucherId = optStr(row.voucher_id, `${path}.voucher_id`);
  const identity = lineId ?? voucherId;
  if (!identity) fail(`${path}.line_id`);
  return {
    key: `${kind}:${identity}`,
    kind,
    line_id: lineId,
    period_month: row.period_month === null ? null : month(row.period_month, `${path}.period_month`),
    building_id: optStr(row.building_id, `${path}.building_id`),
    building_name: optStr(row.building_name, `${path}.building_name`),
    amount: money(row.amount, `${path}.amount`),
    suggested: optMoney(row.suggested, `${path}.suggested`),
    voucher_id: voucherId,
    voucher_code: optStr(row.voucher_code, `${path}.voucher_code`),
    voucher_name: optStr(row.voucher_name ?? null, `${path}.voucher_name`),
    voucher_date: optDay(row.voucher_date, `${path}.voucher_date`),
    voucher_status: optStr(row.voucher_status, `${path}.voucher_status`),
    posting_status: optStr(row.posting_status, `${path}.posting_status`),
    account_name: optStr(row.account_name, `${path}.account_name`),
    maker_user_id: optStr(row.maker_user_id, `${path}.maker_user_id`),
    is_mine: bool(row.is_mine, `${path}.is_mine`),
    is_advance: bool(row.is_advance, `${path}.is_advance`),
    created_at: instant(row.created_at, `${path}.created_at`),
    excluded_by_marker: bool(row.excluded_by_marker, `${path}.excluded_by_marker`),
    running_balance: money(row.running_balance, `${path}.running_balance`),
  };
}

function readSubjectSummary(value: unknown, path: string): LedgerSubjectSummary {
  const row = obj(value, path);
  return {
    shareholder_id: str(row.shareholder_id, `${path}.shareholder_id`),
    name: str(row.name, `${path}.name`),
    is_active: bool(row.is_active, `${path}.is_active`),
    is_deleted: bool(row.is_deleted, `${path}.is_deleted`),
    has_login: bool(row.has_login, `${path}.has_login`),
  };
}

export function readShareholderLedgerEntries(value: unknown, organizationId: string, shareholderId: string): ShareholderLedgerEntries {
  const root = obj(value, 'E2');
  if (root.organization_id !== organizationId) fail('E2.organization_id');
  const shareholder = readSubjectSummary(root.shareholder, 'E2.shareholder');
  if (shareholder.shareholder_id !== shareholderId) fail('E2.shareholder.shareholder_id');
  const t = obj(root.totals, 'E2.totals');
  const balance = money(t.balance, 'E2.totals.balance');
  const totals: ShareholderLedgerTotals = {
    allocated: money(t.allocated, 'E2.totals.allocated'),
    payouts_approved: money(t.payouts_approved, 'E2.totals.payouts_approved'),
    payouts_pending: money(t.payouts_pending, 'E2.totals.payouts_pending'),
    salary_investment: money(t.salary_investment, 'E2.totals.salary_investment'),
    salary_advance_offset: money(t.salary_advance_offset, 'E2.totals.salary_advance_offset'),
    balance,
    status: readBalanceStatus(t.status, balance, 'E2.totals.status'),
    excluded_before_marker: readExcluded(t.excluded_before_marker, 'E2.totals.excluded_before_marker'),
    needs_review: readNeedsReview(t.needs_review, 'E2.totals.needs_review'),
  };
  const entries = uniqueBy(list(root.entries, 'E2.entries', readEntry), (e) => e.key, 'E2.entries');
  // Bất biến của máy chủ (đã kiểm ở doc_shareholder_v1): số dư chạy của dòng cuối = số dư sổ.
  const last = entries.length ? entries[entries.length - 1]!.running_balance : 0;
  if (!sameMoney(last, balance)) fail('E2.entries.running_balance');
  return { organization_id: organizationId, shareholder, marker: readMarker(root.marker, 'E2.marker'), totals, entries,
    settlement_periods: root.settlement_periods === undefined ? [] : list(root.settlement_periods, 'E2.settlement_periods', (r,p) => ({
      voucher_id: str(r.voucher_id, p+'.voucher_id'), month: month(r.month,p+'.month'),
    })),
    historical_advances: readHistoricalAdvances(root.historical_advances, 'E2.historical_advances') };
}

/* ───────────────────────────── E3 shareholder_profit_my_ledger_v1 ───────────────────────────── */

export interface MyLedgerMonthBuilding {
  building_id: string | null;
  building_name: string | null;
  amount: number;
}

export interface MyLedgerMonth {
  period_month: string;
  amount: number;
  excluded_by_marker: boolean;
  buildings: MyLedgerMonthBuilding[];
}

export interface MyLedgerPayout {
  voucher_id: string;
  voucher_code: string | null;
  voucher_name?: string | null;
  voucher_date: string | null;
  /** Số DƯƠNG. */
  amount: number;
  /** approval_status của phiếu. */
  status: string | null;
  posting_status: string | null;
  is_advance: boolean;
  is_mine: boolean;
  /** Phiếu do chính mình lập còn chờ duyệt — tự huỷ được. */
  is_mine_pending: boolean;
  excluded_by_marker: boolean;
}

export interface MyLedgerSalary {
  period_month: string;
  investment: number;
  advance_offset: number;
  excluded_by_marker: boolean;
}

export interface HistoricalAdvance {
  id: string;
  code: string;
  period_month: string;
  amount: number;
  external_profit: number | null;
  sources?: { code: string; date: string; amount: number; live: boolean }[];
  evidence: string;
}

function readHistoricalAdvances(value: unknown, path: string): HistoricalAdvance[] {
  if (value === undefined) return [];
  return uniqueBy(list(value, path, (row, p) => ({
    id: str(row.id,p+'.id'), code: str(row.code,p+'.code'), period_month: month(row.period_month,p+'.period_month'),
    amount: money(row.amount,p+'.amount'), external_profit: optMoney(row.external_profit,p+'.external_profit'),
    sources: row.sources === undefined ? [] : list(row.sources, p+'.sources', (s,k) => ({
      code: str(s.code,k+'.code'), date: day(s.date,k+'.date'), amount: money(s.amount,k+'.amount'), live: bool(s.live,k+'.live'),
    })),
    evidence: str(row.evidence,p+'.evidence'),
  })), r=>r.period_month,path);
}

export interface MyPercentRow {
  building_id: string;
  building_name: string | null;
  percent: number;
}

export interface MyBuildingTotal {
  period_month: string;
  building_id: string;
  building_name: string | null;
  /** null: tháng chốt trước khi có số nguồn (bản chốt cũ) — KHÔNG phải 0. */
  revenue: number | null;
  expense: number | null;
  profit: number;
}

export interface MyProfitLedger {
  organization_id: string;
  route: ProfitLedgerRoute;
  /** true từ SHADOW trở đi: màn tự xem đọc sổ tổng; false (LEGACY): màn tự xem chỉ hiện câu báo sổ tổng tắt (thân cũ gỡ ở D3.14). */
  ready: boolean;
  shareholder: { id: string; name: string };
  balance: number;
  status: LedgerBalanceStatus;
  allocated: number;
  /** = payouts_approved. */
  paid: number;
  /** = payouts_pending. */
  paid_pending: number;
  /** ΣY_i. */
  paid_via_salary: number;
  /** ΣD_i. */
  advance_recovered: number;
  marker: { settled_through_month: string } | null;
  months: MyLedgerMonth[];
  payouts: MyLedgerPayout[];
  historical_advances?: HistoricalAdvance[];
  salary: MyLedgerSalary[];
  /** CHỈ có khi người xem có shareholder_profit.view_percent (khoá vắng ⇒ undefined). */
  percent_rows?: MyPercentRow[];
  /** CHỈ có khi người xem có shareholder_profit.view_building_totals. */
  building_totals?: MyBuildingTotal[];
}

function readMyMonth(row: PayloadRow, path: string): MyLedgerMonth {
  return {
    period_month: month(row.period_month, `${path}.period_month`),
    amount: money(row.amount, `${path}.amount`),
    excluded_by_marker: bool(row.excluded_by_marker, `${path}.excluded_by_marker`),
    buildings: list(row.buildings, `${path}.buildings`, (b, p) => ({
      building_id: optStr(b.building_id, `${p}.building_id`),
      building_name: optStr(b.building_name, `${p}.building_name`),
      amount: money(b.amount, `${p}.amount`),
    })),
  };
}

function readMyPayout(row: PayloadRow, path: string): MyLedgerPayout {
  return {
    voucher_id: str(row.voucher_id, `${path}.voucher_id`),
    voucher_name: optStr(row.voucher_name ?? null, `${path}.voucher_name`),
    voucher_code: optStr(row.voucher_code, `${path}.voucher_code`),
    voucher_date: optDay(row.voucher_date, `${path}.voucher_date`),
    amount: money(row.amount, `${path}.amount`),
    status: optStr(row.status, `${path}.status`),
    posting_status: optStr(row.posting_status, `${path}.posting_status`),
    is_advance: bool(row.is_advance, `${path}.is_advance`),
    is_mine: bool(row.is_mine, `${path}.is_mine`),
    is_mine_pending: bool(row.is_mine_pending, `${path}.is_mine_pending`),
    excluded_by_marker: bool(row.excluded_by_marker, `${path}.excluded_by_marker`),
  };
}

export function readMyProfitLedger(value: unknown, organizationId: string): MyProfitLedger {
  const root = obj(value, 'E3');
  if (root.organization_id !== organizationId) fail('E3.organization_id');
  const route = readProfitLedgerRoute(str(root.route, 'E3.route'));
  const shareholder = obj(root.shareholder, 'E3.shareholder');
  const balance = money(root.balance, 'E3.balance');
  const markerRow = optObj(root.marker, 'E3.marker');
  const result: MyProfitLedger = {
    organization_id: organizationId,
    route,
    // Route lạ đã quy về LEGACY ⇒ không hiện sổ tổng như số chính thức dù máy chủ nói ready.
    ready: bool(root.ready, 'E3.ready') && route !== 'LEGACY',
    shareholder: { id: str(shareholder.id, 'E3.shareholder.id'), name: str(shareholder.name, 'E3.shareholder.name') },
    balance,
    status: readBalanceStatus(root.status, balance, 'E3.status'),
    allocated: money(root.allocated, 'E3.allocated'),
    paid: money(root.paid, 'E3.paid'),
    paid_pending: money(root.paid_pending, 'E3.paid_pending'),
    paid_via_salary: money(root.paid_via_salary, 'E3.paid_via_salary'),
    advance_recovered: money(root.advance_recovered, 'E3.advance_recovered'),
    marker: markerRow ? { settled_through_month: month(markerRow.settled_through_month, 'E3.marker.settled_through_month') } : null,
    months: list(root.months, 'E3.months', readMyMonth),
    payouts: list(root.payouts, 'E3.payouts', readMyPayout),
    historical_advances: readHistoricalAdvances(root.historical_advances, 'E3.historical_advances'),
    salary: list(root.salary, 'E3.salary', (row, path) => ({
      period_month: month(row.period_month, `${path}.period_month`),
      investment: money(row.investment, `${path}.investment`),
      advance_offset: money(row.advance_offset, `${path}.advance_offset`),
      excluded_by_marker: bool(row.excluded_by_marker, `${path}.excluded_by_marker`),
    })),
  };
  // Hai mảng nhạy cảm: chỉ đọc khi KHOÁ có mặt (máy chủ bỏ hẳn khoá khi thiếu quyền). Không chép
  // khoá lạ nào khác của payload vào kết quả.
  if ('percent_rows' in root) {
    result.percent_rows = list(root.percent_rows, 'E3.percent_rows', (row, path) => ({
      building_id: str(row.building_id, `${path}.building_id`),
      building_name: optStr(row.building_name, `${path}.building_name`),
      percent: money(row.percent, `${path}.percent`),
    }));
  }
  if ('building_totals' in root) {
    result.building_totals = list(root.building_totals, 'E3.building_totals', (row, path) => ({
      period_month: month(row.period_month, `${path}.period_month`),
      building_id: str(row.building_id, `${path}.building_id`),
      building_name: optStr(row.building_name, `${path}.building_name`),
      revenue: optMoney(row.revenue, `${path}.revenue`),
      expense: optMoney(row.expense, `${path}.expense`),
      profit: money(row.profit, `${path}.profit`),
    }));
  }
  return result;
}

/* ───────────────────────────── E10 profit_manager_ledger_v1 ───────────────────────────── */

export interface ManagerLedgerRow {
  manager_id: string;
  name: string;
  is_active: boolean;
  is_deleted: boolean;
  has_login: boolean;
  marker: ProfitLedgerMarker | null;
  allocated: number;
  payouts_approved: number;
  payouts_pending: number;
  /** Còn lại = allocated − payouts_approved − payouts_pending. */
  balance: number;
  status: LedgerBalanceStatus;
}

export interface ManagerLedger {
  organization_id: string;
  route: ProfitLedgerRoute;
  as_of: string;
  managers: ManagerLedgerRow[];
}

export function readManagerLedger(value: unknown, organizationId: string): ManagerLedger {
  const root = obj(value, 'E10');
  if (root.organization_id !== organizationId) fail('E10.organization_id');
  const managers = list(root.managers, 'E10.managers', (row, path): ManagerLedgerRow => {
    const balance = money(row.balance, `${path}.balance`);
    return {
      manager_id: str(row.manager_id, `${path}.manager_id`),
      name: str(row.name, `${path}.name`),
      is_active: bool(row.is_active, `${path}.is_active`),
      is_deleted: bool(row.is_deleted, `${path}.is_deleted`),
      has_login: bool(row.has_login, `${path}.has_login`),
      marker: readMarker(row.marker, `${path}.marker`),
      allocated: money(row.allocated, `${path}.allocated`),
      payouts_approved: money(row.payouts_approved, `${path}.payouts_approved`),
      payouts_pending: money(row.payouts_pending, `${path}.payouts_pending`),
      balance,
      status: readBalanceStatus(row.status, balance, `${path}.status`),
    };
  });
  return {
    organization_id: organizationId,
    route: readProfitLedgerRoute(str(root.route, 'E10.route')),
    as_of: instant(root.as_of, 'E10.as_of'),
    managers: uniqueBy(managers, (r) => r.manager_id, 'E10.managers'),
  };
}
