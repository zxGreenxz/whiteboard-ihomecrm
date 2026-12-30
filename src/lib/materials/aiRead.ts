// Khung hợp đồng — phiên B viết phần thân. Câu lệnh và khuôn trả lời để AI đọc phiếu mua vật tư.
import type { ChatMessage } from '@/lib/quickEntry/prompt';
import type { FlowVoucher, MaterialAiReading, MaterialMatchData } from '@/types/materialFlow';

export type MaterialReadSubject = Pick<FlowVoucher,
  'name' | 'notes' | 'total_amount' | 'voucher_date' | 'attachments' | 'type_names' | 'building_name' | 'building_code' | 'building_is_virtual' | 'room_name'>;

/** Dấu nội dung phiếu: đổi tên, ghi chú, số tiền, loại chi hay ảnh thì đổi dấu. */
export function materialAiKey(_voucher: MaterialReadSubject): string {
  throw new Error('CHUA_VIET');
}

/** `codes`: mã rút gọn m1, m2… gửi cho AI ⇒ mã vật tư thật. */
export function buildMaterialReadMessages(_args: {
  voucher: MaterialReadSubject;
  data: MaterialMatchData;
  imageDataUrl: string | null;
}): { messages: ChatMessage[]; codes: Map<string, string> } {
  throw new Error('CHUA_VIET');
}

/** Kiểm khuôn trả lời của AI; sai khuôn thì `ok: false` để thử mô hình kế. */
export function parseMaterialReading(_content: string, _codes: ReadonlyMap<string, string>):
  { ok: true; value: MaterialAiReading } | { ok: false } {
  throw new Error('CHUA_VIET');
}
