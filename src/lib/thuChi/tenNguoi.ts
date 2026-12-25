// Người nhận và người tạo của một phiếu, để người bấm Chi biết đang trả cho ai. Danh sách, thẻ điện thoại và các màn chi tiết
// dùng chung hai hàm này. Tên lấy từ hồ sơ đi ở `payee_name` (src/hooks/income-expenses/payeeNames.ts), không lẫn vào
// `payer_name`: ô đó là chữ người lập gõ và còn được lưu ngược lại khi sửa phiếu.
import type { IncomeExpenseWithRelations } from '@/hooks/income-expenses/types';

const chu = (value: string | null | undefined): string | null => value?.trim() || null;

/** Tên ghi trên phiếu; phiếu lương, phiếu hoàn khách để trống ô đó thì lấy tên nhân viên, tên khách. */
export const nguoiNhanPhieu = (v: Pick<IncomeExpenseWithRelations, 'payer_name' | 'payee_name'>): string | null =>
  chu(v.payer_name) ?? chu(v.payee_name);

/** Phiếu do luồng lương, quyết toán, hoá đơn… lập ra thường không ghi tên người tạo. */
export const nguoiTaoPhieu = (v: Pick<IncomeExpenseWithRelations, 'creator_name' | 'system_source' | 'salary_staff_id'>): string | null =>
  chu(v.creator_name) ?? (v.system_source || v.salary_staff_id ? 'Máy lập' : null);
