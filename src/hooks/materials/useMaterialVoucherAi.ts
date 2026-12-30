// Khung hợp đồng — phiên B viết phần thân. AI đọc phiếu mua vật tư qua hàm máy chủ `quick-entry` có sẵn.
import type { FlowVoucher, MaterialAiReading, MaterialMatchData } from '@/types/materialFlow';

export interface MaterialVoucherAi {
  /** cached = dùng lại bản đọc đã lưu; off = không có gì để đọc hoặc tài khoản không dùng được AI. */
  status: 'idle' | 'reading' | 'cached' | 'done' | 'failed' | 'off';
  reading: MaterialAiReading | null;
  /** Câu tiếng Việt khi `failed`. AI hỏng không bao giờ chặn nhập tay. */
  error: string | null;
  retry: () => void;
}

/** Đọc một phiếu khi mở: có bản đọc còn đúng thì dùng lại, không thì gọi AI một lần rồi lưu lại trên máy chủ. */
export function useMaterialVoucherAi(
  _voucher: FlowVoucher | null,
  _data: MaterialMatchData | undefined,
  _options?: { enabled?: boolean },
): MaterialVoucherAi {
  throw new Error('CHUA_VIET');
}

export interface MaterialAiBatch {
  running: boolean;
  done: number;
  total: number;
  failed: number;
  /** Đọc lần lượt các phiếu chưa có bản đọc còn đúng, tối đa hai phiếu cùng lúc; dừng hẳn khi hết lượt AI. */
  start: (vouchers: readonly FlowVoucher[], data: MaterialMatchData) => void;
  stop: () => void;
}

export function useMaterialAiBatch(): MaterialAiBatch {
  throw new Error('CHUA_VIET');
}
