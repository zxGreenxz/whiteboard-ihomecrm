// Khung hợp đồng — phiên B viết phần thân. Phần tính thuần: gợi ý vật tư đã dùng cho một công việc, không gọi AI.
import type { FlowJob, FlowVoucher, JobAnswerInput, MaterialMatchData, ReceiptDraft } from '@/types/materialFlow';

export interface JobMaterialSuggestion {
  /** Khoá trên màn hình: `voucher:<mã phiếu>:<khoá dòng>` hoặc `stock:<mã vật tư>`. */
  key: string;
  /** null khi món trong phiếu chi chưa có trong danh mục (sẽ tạo lúc nhập kho). */
  material_id: string | null;
  name: string;
  unit: string;
  quantity: number;
  /** Tồn hiện tại; null với món chưa có trong danh mục. */
  on_hand: number | null;
  /** voucher = phiếu chi chưa nhập kho mua cho phòng này; title = tên việc nhắc tới; history = việc giống trước đây đã dùng. */
  source: 'voucher' | 'title' | 'history';
  voucher_id: string | null;
  voucher_code: string | null;
  /** Tích sẵn khi bằng chứng đủ mạnh. */
  checked: boolean;
  /** Câu ngắn nói vì sao gợi ý. */
  reason: string;
}

export interface JobSuggestions {
  items: JobMaterialSuggestion[];
  /** Bản nháp của từng phiếu chi được gợi ý, đã trỏ phần dùng ngay về việc này. */
  drafts: Record<string, ReceiptDraft>;
  /** Phiếu chi của phòng này còn thiếu thông tin, phải mở phiếu để kiểm trước khi ghi. */
  blocked_voucher_ids: string[];
}

export function suggestJobMaterials(_job: FlowJob, _vouchers: readonly FlowVoucher[], _data: MaterialMatchData): JobSuggestions {
  throw new Error('CHUA_VIET');
}

/** Lựa chọn trên màn hình ⇒ lời gọi máy chủ: phiếu nào nhập kho cùng lúc, và bộ vật tư đầy đủ của việc sau khi ghi. */
export function toJobAnswerInput(_args: {
  job: FlowJob;
  vouchers: readonly FlowVoucher[];
  suggestions: JobSuggestions;
  /** Các dòng đang tích, với số lượng người dùng đã chỉnh. */
  picked: ReadonlyArray<{ key: string; material_id: string | null; quantity: number }>;
  /** Sinh mã cho mỗi phiếu chi nhập kho cùng lúc. */
  requestIdFor: (voucherId: string) => string;
}): JobAnswerInput {
  throw new Error('CHUA_VIET');
}
