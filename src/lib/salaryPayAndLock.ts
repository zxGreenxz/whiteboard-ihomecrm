import { FinancialWorkflowError, isConfirmedFinancialRejection, workflowErrorMessage } from './financialWorkflow';
import { salaryRemainOf, type SalManager } from './managerSalary';
import { formatVND } from './utils';
import { salaryMonthLabel, SalaryProfitStopError } from './salaryProfit';

const violations = new Map([
  ['SALARY_SOURCE_MISSING', 'Thiếu phiếu hoa hồng hỗ trợ tiền phòng. Tải lại bảng lương và kiểm tra phiếu trước khi chốt.'],
  ['SALARY_SOURCE_CHANGED', 'Hoa hồng hỗ trợ tiền phòng vừa thay đổi. Tải lại bảng lương rồi chốt lại.'],
  ['SALARY_SOURCE_LOCKED', 'Hoa hồng hỗ trợ tiền phòng đã tính vào kỳ lương khác. Đối chiếu kỳ đã chốt trước khi tiếp tục.'],
  ['SALARY_PERIOD_LOCKED', 'Kỳ lương đã chốt với phần hoa hồng khác. Tải lại bảng lương và đối chiếu trước khi mở khoá.'],
  ['SALARY_TOTAL_CHANGED', 'Tổng lương vừa thay đổi. Tải lại bảng lương và kiểm tra số thực nhận trước khi chốt.'],
  ['SALARY_SNAPSHOT_MISSING', 'Thiếu bản lương đã chốt. Tải lại bảng lương và kiểm tra trạng thái trước khi trả.'],
]);

function profitRequired(month: string | null) {
  return `Chưa chốt lợi nhuận tháng ${month ?? 'này'} nên lương chưa có phần lợi nhuận. Chốt lợi nhuận rồi bấm lại.`;
}

function rejectionMessage(error: unknown, managers: readonly SalManager[]) {
  if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string') {
    const { message } = error;
    const month = /^Phải CHỐT LỢI NHUẬN tháng (\d{2}\/\d{4}) trước khi chốt lương/.exec(message);
    if (month) return profitRequired(month[1]);
    const explanation = violations.get(message);
    if (explanation) return explanation;
    // Chỉ giữ nguyên các câu nghiệp vụ của lệnh chốt có tên người hoặc mã phiếu.
    if ('code' in error && (error.code === '55000' || error.code === '22023')
      && /^(Hoa hồng (của|chưa chi từ sổ quỹ)|Phiếu |Các phiếu hoa hồng sau CHƯA CHỌN SỔ QUỸ)/.test(message)) {
      // rent_support_salary_lock_before_v2 chèn v_vid, không phải số phiếu.
      return message.replace(/^Phiếu (?:hoa hồng )?([\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})\b/i, (_, id: string) => {
        const code = managers.flatMap(m => m.commissionItems ?? []).find(item => item.voucherId === id)?.code;
        return code ? `Phiếu hoa hồng ${code}` : 'Một phiếu hoa hồng';
      });
    }
  }
  return workflowErrorMessage(error, 'chốt lương');
}

export function salaryLockFailure(error: unknown, managers: readonly SalManager[]): unknown {
  if (error instanceof FinancialWorkflowError || !isConfirmedFinancialRejection(error)) return error;
  return new FinancialWorkflowError(rejectionMessage(error, managers), 'failure', [], error);
}

export class SalaryLockRejectedBeforePay extends FinancialWorkflowError {
  constructor(error: unknown, managers: readonly SalManager[] = []) {
    super(rejectionMessage(error, managers), 'failure', [], error);
  }
}

export function checkSalaryProfitBeforeLock(managers: readonly SalManager[], periodMonth: string) {
  const blocked = managers.filter(m => m.status !== 'LOCKED' && m.profit && !m.profit.settledByMarker && !m.investmentLocked);
  if (blocked.length) {
    const names = blocked.map(m => m.name).join(', ');
    const reason = `Chưa thể chốt lương cho ${names}. ${profitRequired(salaryMonthLabel(periodMonth))}`;
    throw new SalaryLockRejectedBeforePay(new FinancialWorkflowError(reason, 'failure', []));
  }
}

export function salaryUnlockFailure(error: unknown): unknown {
  if (!error || typeof error !== 'object' || !('message' in error)) return error;
  if (error.message === 'SALARY_PAYMENT_LOCKED') {
    return new FinancialWorkflowError('Lương đã trả có hoa hồng hỗ trợ tiền phòng. Cần đối chiếu phiếu trước khi mở khoá.', 'failure', [], error);
  }
  if (error.message === 'SALARY_REVIEW_REQUIRED') {
    return new FinancialWorkflowError('Còn hoa hồng hỗ trợ tiền phòng cần chủ kiểm tra. Hoàn tất đối chiếu rồi mở khoá.', 'failure', [], error);
  }
  return error;
}

export interface SalaryLockBeforePayment {
  readStaff: (staffId: string) => Promise<SalManager | undefined>;
  lockStaff: (manager: SalManager) => Promise<unknown>;
}

export async function lockSalaryBeforePayment(
  staffId: string,
  amount: number,
  { readStaff, lockStaff }: SalaryLockBeforePayment,
  periodMonth: string,
): Promise<SalManager> {
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new FinancialWorkflowError('Nhập số tiền nguyên lớn hơn 0 đồng.', 'failure', []);
  }
  let current: SalManager | undefined;
  try {
    current = await readStaff(staffId);
  } catch (error) {
    throw new FinancialWorkflowError('Chưa tải được bảng lương mới. Chưa chốt và chưa chi. Bấm lại.', 'failure', [], error);
  }
  if (!current) throw new FinancialWorkflowError('Không tìm thấy dòng lương để chốt. Tải lại bảng lương trước khi trả.', 'failure', []);

  let locked = current;
  if (current.status !== 'LOCKED') {
    checkSalaryProfitBeforeLock([current], periodMonth);
    try {
      await lockStaff(current);
    } catch (error) {
      // Đóng băng chưa chi tiền, nhưng lỗi mạng ở bước này không cho phép bỏ qua chốt.
      if (error instanceof SalaryProfitStopError && error.cause && !isConfirmedFinancialRejection(error.cause)) throw error;
      if (isConfirmedFinancialRejection(error)) throw new SalaryLockRejectedBeforePay(error, [current]);
      throw error;
    }
    try {
      const verified = await readStaff(staffId);
      if (verified?.status !== 'LOCKED') throw new Error('Chưa thấy dòng lương đã chốt');
      locked = verified;
    } catch (error) {
      throw new FinancialWorkflowError('Chưa đối chiếu được số lương sau khi chốt. Tải lại bảng lương trước khi trả.', 'unknown', [], error);
    }
  }

  const remaining = Math.round(salaryRemainOf(locked));
  if (amount > remaining) {
    throw new FinancialWorkflowError(`Đã chốt lương. Số còn phải trả là ${formatVND(remaining)}. Kiểm tra lại số tiền chi.`, 'failure', []);
  }
  return locked;
}
