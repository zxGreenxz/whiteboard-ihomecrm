// Khung hợp đồng — phiên B viết phần thân. Một chỗ duy nhất gọi các hàm máy chủ của luồng kho vật tư.
import type {
  FlowDecideInput, FlowDecideResult, JobAnswerInput, JobAnswerResult, MaterialAiReading, MaterialFlowInbox,
  MaterialFlowSettings, MaterialMatchData, ReceiveVoucherInput, ReceiveVoucherResult, UnreceiveVoucherResult,
} from '@/types/materialFlow';

export interface InboxRequest {
  /** Hỏi đích danh các phiếu này, kể cả phiếu đã nhập, đã bỏ qua hoặc ngoài loại đang theo dõi. */
  voucherIds?: string[];
  /** Hỏi đích danh các việc này, kèm phiếu chi chưa nhập của cùng phòng. */
  jobIds?: string[];
  /** Số mục tối đa mỗi nhóm; 0 = chỉ lấy số đếm và cài đặt. */
  limit?: number;
}

/** material_flow_inbox_v1 */
export async function fetchMaterialFlowInbox(_organizationId: string, _request?: InboxRequest): Promise<MaterialFlowInbox> {
  throw new Error('CHUA_VIET');
}
/** material_match_data_v1 */
export async function fetchMaterialMatchData(_organizationId: string): Promise<MaterialMatchData> {
  throw new Error('CHUA_VIET');
}
/** material_receive_voucher_v1 */
export async function receiveVoucher(_input: ReceiveVoucherInput): Promise<ReceiveVoucherResult> {
  throw new Error('CHUA_VIET');
}
/** material_unreceive_voucher_v1 */
export async function unreceiveVoucher(_voucherId: string, _purchaseId: string): Promise<UnreceiveVoucherResult> {
  throw new Error('CHUA_VIET');
}
/** material_job_answer_v1 */
export async function answerJobMaterials(_input: JobAnswerInput): Promise<JobAnswerResult> {
  throw new Error('CHUA_VIET');
}
/** material_flow_decide_v1 */
export async function decideMaterialFlow(_input: FlowDecideInput): Promise<FlowDecideResult> {
  throw new Error('CHUA_VIET');
}
/** material_ai_save_v1 */
export async function saveMaterialAi(_args: { voucherId: string; aiKey: string; reading: MaterialAiReading; model: string | null }): Promise<void> {
  throw new Error('CHUA_VIET');
}
/** material_flow_settings_save_v1 */
export async function saveMaterialFlowSettings(_settings: Omit<MaterialFlowSettings, 'is_default'>): Promise<MaterialFlowSettings> {
  throw new Error('CHUA_VIET');
}
