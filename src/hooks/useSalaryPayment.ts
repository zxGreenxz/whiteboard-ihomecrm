// Trả lương từ màn Lương: một người hoặc lần lượt nhiều người. Mỗi người là một lệnh trả lương của useThuChiTraLuong (lập
// phiếu lương và chi ngay trong cùng giao dịch); ở đây chỉ ghép dòng lương đang hiện với những gì người bấm chọn.
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useInvalidateMoney } from '@/hooks/thu-chi/lamMoi';
import { useThuChiTraLuong } from '@/hooks/thu-chi/useThuChiTraLuong';
import { FinancialWorkflowError, workflowErrorMessage, type CompletedFinancialStep } from '@/lib/financialWorkflow';
import type { SalManager } from '@/lib/managerSalary';
import { startMoneyBatch } from '@/lib/moneyBatch';
import { salaryProfitQuoteFor, type SalaryPayoutChoice } from '@/lib/salaryProfit';
import { formatVND } from '@/lib/utils';
import { lockSalaryBeforePayment, type SalaryLockBeforePayment } from '@/lib/salaryPayAndLock';

/** Tiền ra từ đâu, ngày nào, ảnh nào: giống nhau cho mọi người trong một lần bấm. */
export interface SalaryPayPlace {
  cashbookId: string;
  /** 'YYYY-MM-DD'. */
  paidOn: string;
  attachmentUrls: string[];
  note: string;
}
export interface SalaryPayRow { staffId: string; staffName: string; amount: number }
export interface SalaryPayOne extends SalaryPayRow, SalaryPayPlace {
  /** Cổ đông, kỳ chưa chốt: phần lợi nhuận đầu tư được chọn trả. Không đưa thì trả hết phần chưa trả. */
  choice?: SalaryPayoutChoice;
  /** Người quản lý đã chọn trả dù lệnh chốt bị từ chối. */
  withoutLock?: boolean;
}
export interface SalaryPayMany extends SalaryPayPlace { rows: SalaryPayRow[] }

export function useSalaryPayment({ periodMonth, managers, lockBeforePay }: {
  periodMonth: string;
  managers: readonly SalManager[];
  lockBeforePay?: SalaryLockBeforePayment;
}) {
  const queryClient = useQueryClient();
  const lamMoi = useInvalidateMoney();
  const { mutateAsync, isPending } = useThuChiTraLuong({ deferFeedback: true });

  const pay = async (row: SalaryPayRow, place: SalaryPayPlace, choice?: SalaryPayoutChoice, withoutLock?: boolean) => {
    const shown = managers.find(x => x.id === row.staffId);
    // Không thấy dòng lương thì dừng: hoá đơn tiền phòng và phần lợi nhuận của người nhận nằm ở dòng đó.
    if (!shown) throw new FinancialWorkflowError('Không thấy dòng lương của người nhận. Tải lại bảng lương rồi trả lại.', 'failure', []);
    const m = lockBeforePay && !withoutLock && shown.status !== 'LOCKED'
      ? await lockSalaryBeforePayment(row.staffId, row.amount, lockBeforePay, periodMonth)
      : shown;
    const rent = m.roomRentInvoice;
    return mutateAsync({
      staffId: row.staffId, staffName: row.staffName, periodMonth, takeHome: row.amount, expectedPaid: m.paid,
      cashbookId: place.cashbookId, paidOn: place.paidOn, note: place.note.trim() || null, evidenceIds: [], attachmentUrls: place.attachmentUrls,
      rentInvoiceId: rent?.invoiceId ?? null, rentAmount: rent?.amount ?? null, rentRemaining: rent?.remaining ?? null,
      profitQuote: salaryProfitQuoteFor(m, choice),
    });
  };

  /** Trả một người. Xong khi bảng lương đã có số mới, để không ai bấm trả tiếp trên số còn nhận cũ. */
  const payOne = async ({ staffId, staffName, amount, choice, withoutLock, ...place }: SalaryPayOne) => {
    const reads = startMoneyBatch(queryClient);
    try {
      const result = await pay({ staffId, staffName, amount }, place, choice, withoutLock);
      toast.success(`Đã trả lương cho ${staffName}: ${formatVND(amount)}.`, {
        description: result.rentOffset ? `Đã trừ thêm ${formatVND(result.rentOffset)} tiền phòng vào lương.` : undefined,
      });
      return result;
    } finally {
      lamMoi();
      await reads.end();
    }
  };

  /** Trả lần lượt từng người; người này lỗi thì vẫn trả tiếp người sau và nói rõ ai chưa trả được. */
  const payMany = async ({ rows, ...place }: SalaryPayMany) => {
    const done: CompletedFinancialStep[] = [];
    const failures: string[] = [];
    let paid = 0;
    let unknown = false;
    const reads = startMoneyBatch(queryClient);
    try {
      for (const row of rows) {
        try {
          const result = await pay(row, place);
          paid += 1;
          done.push({ id: result.voucherId, label: `Đã trả lương cho ${row.staffName}` });
        } catch (error) {
          failures.push(`${row.staffName}: ${workflowErrorMessage(error, 'trả lương')}`);
          if (error instanceof FinancialWorkflowError && error.outcome !== 'failure') {
            unknown = true;
            done.push(...error.completed);
          }
        }
        reads.progress();
      }
    } finally {
      lamMoi();
      await reads.end();
    }
    if (failures.length) {
      throw new FinancialWorkflowError(`Đã trả lương cho ${paid}/${rows.length} người. ${failures.join(' ')}`, done.length ? 'partial' : unknown ? 'unknown' : 'failure', done);
    }
    toast.success(`Đã trả lương cho ${rows.length} người, tổng ${formatVND(rows.reduce((sum, row) => sum + row.amount, 0))}.`);
  };

  return { payOne, payMany, paying: isPending };
}
