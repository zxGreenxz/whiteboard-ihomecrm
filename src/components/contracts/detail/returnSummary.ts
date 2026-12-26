import { diffDaysISO, formatISODateVN } from '@/lib/vnDate';
import type { ContractWithRelations } from '@/types/contract';

/** Hợp đồng đã thanh lý dừng tại ngày trả thực tế, kể cả khi quyết toán sau. */
export function returnSummary(contract: Pick<ContractWithRelations, 'status' | 'start_date' | 'end_date' | 'actual_end_date'>) {
  if (contract.status !== 'TERMINATED') return null;
  const date = contract.actual_end_date;
  const elapsed = diffDaysISO(date, contract.start_date);
  const delta = diffDaysISO(date, contract.end_date);
  if (!date || elapsed === null || elapsed < 0) return { date: 'Chưa rõ ngày trả', duration: '', timing: 'Đã thanh lý' };
  return {
    date: formatISODateVN(date),
    duration: `Đã thuê ${elapsed} ngày`,
    timing: delta === null ? 'Đã trả phòng' : delta === 0 ? 'Trả đúng hạn'
      : delta > 0 ? `Trả trễ ${delta} ngày` : `Trả sớm ${-delta} ngày`,
  };
}
