import type {
  FlowDecideInput, FlowDecideResult, JobAnswerInput, JobAnswerResult, MaterialAiReading, MaterialFlowInbox,
  MaterialFlowSettings, MaterialMatchData, ReceiveVoucherInput, ReceiveVoucherResult, UnreceiveVoucherResult,
} from '@/types/materialFlow';
import { supabase } from '@/integrations/supabase/client';
import { isKnownRejectionCode } from '@/lib/operationOutcome';
import { MaterialFlowConflictError } from '@/lib/materials/flowError';
import {
  parseDecide, parseInbox, parseJobAnswer, parseMatchData, parseReceipt, parseSaved, parseSettings, parseUnreceive,
} from '@/lib/materials/flowSchema';

type RpcReply = { data: unknown; error: unknown };
type MaterialFlowRpcClient = {
  rpc(name: 'material_flow_inbox_v1', args: {
    p_organization_id: string;
    p_voucher_ids: string[] | null;
    p_job_ids: string[] | null;
    p_limit: number;
  }): PromiseLike<RpcReply>;
  rpc(name: 'material_match_data_v1', args: { p_organization_id: string }): PromiseLike<RpcReply>;
  rpc(name: 'material_receive_voucher_v1', args: { p: ReceiveVoucherInput }): PromiseLike<RpcReply>;
  rpc(name: 'material_unreceive_voucher_v1', args: { p_voucher_id: string; p_purchase_id: string }): PromiseLike<RpcReply>;
  rpc(name: 'material_job_answer_v1', args: { p: JobAnswerInput }): PromiseLike<RpcReply>;
  rpc(name: 'material_flow_decide_v1', args: { p: FlowDecideInput }): PromiseLike<RpcReply>;
  rpc(name: 'material_ai_save_v1', args: {
    p_voucher_id: string;
    p_ai_key: string;
    p_ai: MaterialAiReading;
    p_model: string | null;
  }): PromiseLike<RpcReply>;
  rpc(name: 'material_flow_settings_save_v1', args: {
    p_organization_id: string;
    p_start_date: string;
    p_voucher_type_ids: string[];
    p_job_type_ids: string[];
  }): PromiseLike<RpcReply>;
};

const client = supabase as unknown as MaterialFlowRpcClient;
const codeOf = (error: unknown): string => String(Object(error).code ?? '');
const messageOf = (error: unknown): string => String(Object(error).message ?? '');
const isVietnamese = (message: string): boolean => /[À-ỹĐđ]/u.test(message);
const readableServerMessage = (message: string, fallback: string): string => {
  if (!message) return fallback;
  if (isVietnamese(message)) return message;
  if (/duplicate key|unique constraint|already exists/i.test(message)) return 'Dữ liệu kho vật tư đã tồn tại. Tải lại rồi kiểm tra.';
  if (/violates? (a )?check constraint|invalid input|malformed/i.test(message)) {
    return 'Dữ liệu kho vật tư không hợp lệ. Kiểm tra lại rồi thử lần nữa.';
  }
  if (/foreign key|referenced record|does not exist/i.test(message)) {
    return 'Bản ghi liên quan đã thay đổi hoặc không còn tồn tại. Tải lại rồi thử lần nữa.';
  }
  if (/permission|not allowed|forbidden|row-level security/i.test(message)) return 'Bạn không có quyền dùng kho vật tư tại công ty này.';
  return fallback;
};
function throwMapped(error: unknown, writing = false): never {
  const code = codeOf(error);
  const serverMessage = messageOf(error);
  if (isKnownRejectionCode(code)) {
    const message = readableServerMessage(serverMessage, 'Dữ liệu kho vật tư vừa thay đổi. Tải lại rồi thử lại.');
    throw code === '23505' ? new MaterialFlowConflictError(message) : new Error(message);
  }
  if (writing) throw new Error('Chưa rõ kết quả. Bấm lại để kiểm tra, không bị ghi hai lần.');
  throw new Error('Không tải được dữ liệu kho vật tư. Kiểm tra mạng rồi thử lại.');
}
async function invoke<T>(run: () => PromiseLike<RpcReply>, parse: (data: unknown) => T, writing = false): Promise<T> {
  let response: RpcReply;
  try {
    response = await run();
  } catch (error) {
    throwMapped(error, writing);
  }
  if (response.error) throwMapped(response.error, writing);
  try {
    return parse(response.data);
  } catch (error) {
    throwMapped(error, writing);
  }
}

export interface InboxRequest {
  /** Hỏi đích danh các phiếu này, kể cả phiếu đã nhập, đã bỏ qua hoặc ngoài loại đang theo dõi. */
  voucherIds?: string[];
  /** Hỏi đích danh các việc này, kèm phiếu chi chưa nhập của cùng phòng. */
  jobIds?: string[];
  /** Số mục tối đa mỗi nhóm; 0 = chỉ lấy số đếm và cài đặt. */
  limit?: number;
}

/** material_flow_inbox_v1 */
export async function fetchMaterialFlowInbox(organizationId: string, request?: InboxRequest): Promise<MaterialFlowInbox> {
  const voucherIds = request?.voucherIds?.length ? [...request.voucherIds] : null;
  const jobIds = request?.jobIds?.length ? [...request.jobIds] : null;
  const limit = Math.max(0, Math.min(200, Math.trunc(request?.limit ?? 60)));
  const args = { p_organization_id: organizationId, p_voucher_ids: voucherIds, p_job_ids: jobIds, p_limit: limit };
  return invoke(() => client.rpc('material_flow_inbox_v1', args), parseInbox);
}
/** material_match_data_v1 */
export async function fetchMaterialMatchData(organizationId: string): Promise<MaterialMatchData> {
  return invoke(() => client.rpc('material_match_data_v1', { p_organization_id: organizationId }), parseMatchData);
}
/** material_receive_voucher_v1 */
export async function receiveVoucher(input: ReceiveVoucherInput): Promise<ReceiveVoucherResult> {
  return invoke(() => client.rpc('material_receive_voucher_v1', { p: input }), parseReceipt, true);
}
/** material_unreceive_voucher_v1 */
export async function unreceiveVoucher(voucherId: string, purchaseId: string): Promise<UnreceiveVoucherResult> {
  return invoke(() => client.rpc('material_unreceive_voucher_v1', { p_voucher_id: voucherId, p_purchase_id: purchaseId }), parseUnreceive, true);
}
/** material_job_answer_v1 */
export async function answerJobMaterials(input: JobAnswerInput): Promise<JobAnswerResult> {
  return invoke(() => client.rpc('material_job_answer_v1', { p: input }), parseJobAnswer, true);
}
/** material_flow_decide_v1 */
export async function decideMaterialFlow(input: FlowDecideInput): Promise<FlowDecideResult> {
  return invoke(() => client.rpc('material_flow_decide_v1', { p: input }), parseDecide, true);
}
/** material_ai_save_v1 */
export async function saveMaterialAi(args: { voucherId: string; aiKey: string; reading: MaterialAiReading; model: string | null }): Promise<void> {
  const rpcArgs = {
    p_voucher_id: args.voucherId, p_ai_key: args.aiKey, p_ai: args.reading, p_model: args.model,
  };
  await invoke(() => client.rpc('material_ai_save_v1', rpcArgs), data => parseSaved(data), true);
}
/** material_flow_settings_save_v1 */
export async function saveMaterialFlowSettings(settings: Omit<MaterialFlowSettings, 'is_default'>): Promise<MaterialFlowSettings> {
  const args = {
    p_organization_id: settings.organization_id,
    p_start_date: settings.start_date,
    p_voucher_type_ids: [...settings.voucher_type_ids],
    p_job_type_ids: [...settings.job_type_ids],
  };
  return invoke(() => client.rpc('material_flow_settings_save_v1', args), parseSettings, true);
}
