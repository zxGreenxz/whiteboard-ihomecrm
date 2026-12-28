import type { CustomerStay, ZaloCrmSummary } from '@/hooks/chat-zalo/useZaloCrmProfile';
import { diffDaysISO, formatISODateVN, vnTodayISO } from '@/lib/vnDate';

type Contract = NonNullable<ZaloCrmSummary['contract']>;

export const STAY_TEXT: Record<CustomerStay, string> = {
  here: 'Đang ở', soon: 'Sắp vào ở', left: 'Đã trả phòng', none: 'Chưa thuê phòng',
};

const ENDED: Record<string, string> = {
  DRAFT: 'Bản nháp', TRANSFERRED: 'Đã nhượng', TERMINATED: 'Đã thanh lý', EXPIRED: 'Đã hết hạn',
};

export interface ContractStay {
  /** Chữ trong viên trạng thái. */
  label: string;
  /** Đang ở hoặc sắp vào ở; hợp đồng đã xong thì viên trạng thái màu xám. */
  live: boolean;
  /** Chữ giữa ngày bắt đầu và ngày kết thúc, ví dụ «Còn 184 ngày». */
  middle?: string;
  /** Đã qua ngày kết thúc mà chưa thanh lý. */
  late?: boolean;
  /** Ngày nhận phòng, chỉ có khi chưa tới ngày đó. */
  moveIn?: string;
  /** Phần thời hạn đã đi qua, từ 0 tới 100. */
  percent: number;
}

/** Hợp đồng đang ở đâu so với hôm nay, tính theo ngày ở Việt Nam. */
export function contractStay({ status, start_date, end_date }: Contract, today = vnTodayISO()): ContractStay {
  if (status !== 'ACTIVE' && status !== 'EXTENDED') {
    return { label: (status && ENDED[status]) || 'Chưa rõ trạng thái', live: false, percent: status === 'DRAFT' ? 0 : 100 };
  }
  const wait = diffDaysISO(start_date, today) ?? 0;
  if (wait > 0) return { label: STAY_TEXT.soon, live: true, middle: `${wait} ngày nữa`, moveIn: formatISODateVN(start_date), percent: 0 };
  const left = diffDaysISO(end_date, today);
  if (left === null) return { label: STAY_TEXT.here, live: true, percent: 0 };
  const term = diffDaysISO(end_date, start_date) ?? 0;
  return {
    label: STAY_TEXT.here, live: true, late: left < 0,
    middle: left > 0 ? `Còn ${left} ngày` : left ? `Quá hạn ${-left} ngày` : 'Hết hạn hôm nay',
    percent: term > 0 ? Math.min(100, Math.round((term - left) / term * 100)) : 100,
  };
}
