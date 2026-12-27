import { REALTIME_SYNC_TABLES, type SyncTable } from "@/lib/realtime/syncTables";
import type { SyncEntry } from "./types";
import { CONTRACT_SYNC_ENTRIES } from "./contracts";
import { FINANCE_SYNC_ENTRIES } from "./finance";
import { OPERATIONS_SYNC_ENTRIES } from "./operations";

export type { SyncEntry } from "./types";

/**
 * Gom descriptor của mọi miền.
 *
 * VÌ SAO CÓ FILE NÀY THAY VÌ HUB TỰ IMPORT BA MẢNG
 *   Tách một mảng 13 phần tử thành ba file tạo ra một cách hỏng MỚI mà bản gộp
 *   không có: quên nối một miền vào hub. Hậu quả trùng khít với lớp lỗi mà cả hệ
 *   realtime này sinh ra để chống — im lặng tuyệt đối, không lỗi, không cảnh báo,
 *   giao diện chỉ ngừng tự cập nhật cho đúng miền bị rơi.
 *
 *   Nên chỗ gom phải kèm phép đối chiếu với danh sách bảng chuẩn
 *   (REALTIME_SYNC_TABLES — cũng là thứ scripts/check-realtime-descriptors.mjs
 *   đối chiếu với publication thật). Ba nguồn phải khớp: bảng được publish, bảng
 *   hub đăng ký, và bảng có descriptor.
 */
// Hub được nạp ngay khi mở app. Dùng chung các nhóm khoá theo đúng thứ tự làm mới.
const voucherChecks = ['vouchers', 'lifecycle', 'profit-commission-checks'] as const;
const movements = ['vouchers', 'movements', 'lifecycle'] as const;
const movementsWithCommission = [...movements, 'commission-basis', 'profit-commission-checks'] as const;

export const CONTRACT_SETTLEMENT_INVALIDATION_RULES: Partial<Record<SyncTable, readonly string[]>> = {
  income_expenses: voucherChecks,
  income_expense_items: voucherChecks,
  income_expense_supplements: ['supplements'],
  invoices: ['lifecycle', 'profit-commission-checks'],
  payments: ['lifecycle'],
  accounts: ['vouchers', 'lifecycle'],
  contracts: movementsWithCommission,
  contract_terminations: movements,
  contract_transfers: movements,
  reservation_deposit_settlements: movements,
  rooms: movementsWithCommission,
  buildings: ['org-of-buildings', ...movementsWithCommission],
  customers: movements,
};

const refundAndCommission = ['termination-refund-facts', 'commission-voucher-facts'] as const;
const refundAndCash = ['termination-refund-facts', 'room-cash-lifecycle'] as const;
const allSettlementFacts = [...refundAndCommission, 'room-cash-lifecycle'] as const;

/**
 * Voucher detail RPCs are also mounted by the settlement modals.
 * `room-cash-lifecycle` (get_room_cash_lifecycle_v1) là nguồn tiền của lane Thu
 * tiền và ngăn kéo Báo cáo LN — collector làm mới các khoá gốc này TRƯỚC
 * subtype 'contract-settlement' để lane chạy lại không đọc cache cũ.
 */
export const SETTLEMENT_FACTS_INVALIDATION_RULES: Partial<Record<SyncTable, readonly string[]>> = {
  income_expenses: allSettlementFacts,
  income_expense_items: allSettlementFacts,
  contracts: allSettlementFacts,
  contract_terminations: refundAndCash,
  contract_transfers: refundAndCash,
  reservation_deposit_settlements: ['termination-refund-facts'],
  invoices: refundAndCash,
  payments: refundAndCash,
  accounts: refundAndCommission,
  rooms: refundAndCommission,
  buildings: refundAndCommission,
  customers: refundAndCommission,
};

export const SYNC_ENTRIES: readonly SyncEntry[] = [
  ...FINANCE_SYNC_ENTRIES,
  ...CONTRACT_SYNC_ENTRIES,
  ...OPERATIONS_SYNC_ENTRIES,
].map((entry) => ({
  ...entry,
  keys: [
    ...entry.keys,
    ...(CONTRACT_SETTLEMENT_INVALIDATION_RULES[entry.table] ?? [])
      .map((subtype) => ['contract-settlement', subtype]),
    ...(SETTLEMENT_FACTS_INVALIDATION_RULES[entry.table] ?? []).map((root) => [root]),
  ],
}));

/** Bảng có trong danh sách chuẩn mà KHÔNG miền nào khai descriptor. */
export function tablesWithoutDescriptor(): SyncTable[] {
  const co = new Set(SYNC_ENTRIES.map((e) => e.table));
  return REALTIME_SYNC_TABLES.filter((t) => !co.has(t));
}

/** Descriptor trỏ tới bảng KHÔNG có trong danh sách chuẩn (hub sẽ không nghe). */
export function descriptorsWithoutTable(): string[] {
  const chuan = new Set<string>(REALTIME_SYNC_TABLES);
  return SYNC_ENTRIES.map((e) => e.table).filter((t) => !chuan.has(t));
}

/** Bảng bị khai descriptor HAI LẦN ở hai miền — invalidate chạy nhân đôi. */
export function duplicatedTables(): string[] {
  const dem = new Map<string, number>();
  for (const e of SYNC_ENTRIES) dem.set(e.table, (dem.get(e.table) ?? 0) + 1);
  return [...dem.entries()].filter(([, n]) => n > 1).map(([t]) => t);
}
