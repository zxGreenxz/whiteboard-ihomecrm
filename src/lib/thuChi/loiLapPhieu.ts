// Lỗi khi LẬP phiếu mà máy chủ đã viết sẵn câu cho người bấm («Tháng 11/2026 đã chốt lợi nhuận…», «Sổ «X» đã chốt tới
// ngày…»). Bộ dịch chung chỉ ra câu chung theo SQLSTATE, nên bọc thành FinancialWorkflowError 'failure': form, chi nhanh,
// phiếu tổng, nhập Excel và ví công ty đều hiện nguyên câu, lỗi gốc nằm ở `cause`.

import { periodBlockMessage } from '@/lib/cashbookClosing';
import { FinancialWorkflowError } from '@/lib/financialWorkflowError';
import { readableServerText } from '@/lib/profitLedger/errors';

/**
 * Máy chủ từ chối vì tháng hoặc sổ đã chốt (55000, hoặc câu mang tiền tố «[PROFIT_LOCKED]», «[CASHBOOK_CLOSED]» của hàng
 * rào cũ) và đã lùi giao dịch, nên là từ chối chắc chắn. Lỗi khác trả nguyên như cũ.
 */
export function loiLapPhieu<E>(error: E): E | FinancialWorkflowError {
  const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown };
  if (typeof message !== 'string') return error;
  const cau = periodBlockMessage(message) ?? (code === '55000' ? readableServerText(message, 600) : null);
  return cau ? new FinancialWorkflowError(cau, 'failure', [], error) : error;
}
