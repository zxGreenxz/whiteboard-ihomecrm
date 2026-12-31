// Làm mới màn hình sau một thao tác tiền trên phiếu (chi, hoàn tác, huỷ, trả lương).
//
// Không giữ thêm một danh sách khoá: «bảng nào đổi thì khoá truy vấn nào cũ» đã khai ở src/hooks/realtime, và khi MÁY KHÁC
// thao tác thì chính bản đồ đó làm mới màn này. Dùng chung một bản đồ nên người bấm và người ngồi máy khác thấy cùng một
// thứ; màn mới chỉ khai một chỗ. `KHOA_THEM` là các khoá đọc tiền mà bản đồ chưa có.

import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { SYNC_ENTRIES } from '@/hooks/realtime';
import { flushSettlementInvalidation, isSettlementQueryKey } from '@/hooks/realtime/settlementInvalidation';
import type { SyncTable } from '@/lib/realtime/syncTables';

/** Những bảng một thao tác tiền trên phiếu có thể đổi: phiếu, hoá đơn và lần thu, số dư sổ, bàn giao, quyết toán, giữ chỗ. */
const BANG_DOI: readonly SyncTable[] = [
  'income_expenses', 'invoices', 'payments', 'accounts', 'cash_handovers', 'contract_terminations', 'reservation_deposit_settlements',
];

const KHOA_THEM = [
  ['contract-collection-debts'],
  ['commission-interventions'],
  ['commission-support'],
  ['income-expense-revisions'],
  ['material-flow'],
  ['invoice-history'],
  ['invoice-rounding-report'],
  ['excess-amount'],
  ['collection-cycle'],
  ['refund-log'],
  ['profit-advance-options'],
  ['contract-rent-support'],
  ['rent-support-lifecycle'],
  ['deposit-breakdown'],
  ['deposit-income-hold'],
  // Huỷ một trong hai phiếu bỏ cọc có thể lùi cả hồ sơ và trạng thái phòng.
  ['contract-exit-cases'], ['contract-exit-case'], ['contract-exit-early-terms'], ['contracts'],
  ['contract-meter-boundaries'], ['contract-meter-followups'], ['contract-history'], ['contract-termination-info'],
  ['contract-deposit-vouchers'], ['contract-pending-forfeit'], ['rooms'], ['phong-trong'], ['sale-room-inventory'],
  ['my-available-rooms'], ['compute-previous-debt'],
  ['voucher-slot-warning'],
] as const;

/** Tên gốc của mọi khoá cần làm mới. Nhóm quyết toán hợp đồng đi riêng vì có thứ tự (xem flushSettlementInvalidation). */
const GOC = new Set(
  SYNC_ENTRIES
    .filter(entry => BANG_DOI.includes(entry.table))
    .flatMap(entry => entry.keys)
    .filter(key => !isSettlementQueryKey(key))
    .map(key => String(key[0])),
);
// Một khoá có cả ở realtime và trong danh sách trên chỉ cần đọc lại một lần.
for (const [key] of KHOA_THEM) GOC.delete(key);

/** Đánh dấu cũ mọi truy vấn đọc tiền; màn đang mở tự tải lại, màn đang đóng tải lại khi mở. */
export function lamMoiThuChi(client: QueryClient): void {
  flushSettlementInvalidation(client, BANG_DOI);
  for (const key of KHOA_THEM) void client.invalidateQueries({ queryKey: key });
  void client.invalidateQueries({ predicate: query => GOC.has(String(query.queryKey[0])) });
}

/** Cho luồng nhiều bước tự báo kết quả (`deferFeedback`): làm mới MỘT lần khi cả lượt xong. */
export function useInvalidateMoney(): () => void {
  const client = useQueryClient();
  return () => lamMoiThuChi(client);
}
