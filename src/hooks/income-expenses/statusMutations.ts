import {useRef} from 'react';
import { interveneCommission } from './commissionIntervention';
type LifecycleInterventionInput = string | { id: string; reason?: string };
import {persistentFinancialWorkflow} from '@/lib/persistentFinancialWorkflow';
import {FinancialWorkflowError,workflowErrorMessage,type FinancialWorkflowGuard,type FinancialWorkflowProgress,type PendingSweepHandler} from '@/lib/financialWorkflow';
import {BEFORE_STATE,beforeStateMeta,transitionVerdict,type FinancialPendingMeta,type FinancialPendingRecord,type PendingReconciliation} from '@/lib/financialPending';
import { VoucherPartialError, voucherFailureMessage } from "@/lib/voucherFeedback";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { approveCheckedVoucher } from "@/hooks/income-expenses/revisions";
import { useCuaHuy } from "@/hooks/thu-chi/useThuChiHuy";

type RpcError = { code?: string | null; message?: string | null };
type RpcResult = { data?: unknown; error: RpcError | null };

// GOTCHA: KHÔNG gán tách `supabase.rpc` ra biến (mất `this` → "reading 'rest'").
// Luôn gọi qua member expression để giữ binding.
const callUnregisteredRpc = (
  name: string,
  args: Record<string, unknown>,
): Promise<RpcResult> =>
  (supabase.rpc as unknown as (
    n: string,
    a: Record<string, unknown>,
  ) => Promise<RpcResult>)(name, args);

const isTerminationForfeitRpcUnavailable = (error: RpcError) => {
  if (error.code === "PGRST202") return true;
  if (error.code !== "42883") return false;

  const message = (error.message ?? "").toLowerCase();
  return (
    message.includes("set_termination_forfeit_status_v1") &&
    message.includes("does not exist")
  );
};

const TERMINATION_FORFEIT_SYSTEM_SOURCES = new Set([
  "termination.forfeit_revenue",
  "termination.forfeit_offset",
]);
const TERMINATION_FORFEIT_LEGACY_MARKER = "[CẤN CỌC BỎ CỌC";

/**
 * Phiên bản duyệt hiện tại của phiếu, để gửi kèm làm CAS.
 *
 * Trả `null` khi KHÔNG ĐỌC ĐƯỢC (lỗi mạng, RLS giấu dòng, cột chưa có) —
 * server hiểu null là "không CAS" và giữ nguyên hành vi cũ. Đây là chỗ CỐ Ý
 * không dùng `?? 1`: bịa số 1 sẽ khớp với mọi phiếu chưa ai động tới, rồi sai
 * đúng vào lúc phiếu đã bị thay đổi — tức đúng lúc CAS phải bắt.
 */
const readApprovalVersion = async (id: string): Promise<number | null> => {
  const { data, error } = await supabase
    .from("income_expenses")
    .select("approval_version")
    .eq("id", id)
    .maybeSingle();
  if (error || !data) return null;
  const raw = (data as { approval_version?: unknown }).approval_version;
  return typeof raw === "number" && Number.isFinite(raw) ? raw : null;
};

const isConfidentlyOrdinaryVoucher = async (id: string) => {
  const { data, error } = await supabase
    .from("income_expenses")
    .select("system_source, notes")
    .eq("id", id)
    .maybeSingle();
  if (error) throw error;
  if (!data) return false;

  const row = data as { system_source?: unknown; notes?: unknown };
  if (!("system_source" in row) || !("notes" in row)) return false;
  const rawSystemSource = row.system_source;
  const rawNotes = row.notes;
  if (rawSystemSource !== null && typeof rawSystemSource !== "string") {
    return false;
  }
  if (rawNotes !== null && typeof rawNotes !== "string") return false;
  const systemSource = typeof rawSystemSource === "string" ? rawSystemSource : "";
  const notes = typeof rawNotes === "string" ? rawNotes : "";

  return !(
    TERMINATION_FORFEIT_SYSTEM_SOURCES.has(systemSource) ||
    notes.startsWith(TERMINATION_FORFEIT_LEGACY_MARKER)
  );
};

const TERMINATION_FORFEIT_QUERY_KEYS = [
  ["invoices"],
  ["invoices-legacy"],
  ["invoice"],
  ["invoice-history"],
  ["invoice-vouchers"],
  ["invoice-statistics"],
  ["invoice-totals-by-ids"],
  ["first-invoice-details"],
  ["profit-report-invoices"],
  ["invoice-collectors"],
  ["unpaid-invoices"],
  ["ie-related-invoice"],
  ["room-latest-invoice"],
  ["payments"],
  ["payments-summary"],
  ["invoice-payments-summary"],
  ["dashboard-summary"],
  ["dashboard-alerts"],
  ["recent-activities"],
  ["deposit-dashboard"],
  ["cash-flow-by-day"],
  ["settlement-report"],
  ["financial-analysis"],
  ["reports"],
  ["monthly-building-profit"],
  ["profit-verification"],
] as const;

const invalidateTerminationForfeitQueries = (
  queryClient: ReturnType<typeof useQueryClient>,
) => {
  for (const queryKey of TERMINATION_FORFEIT_QUERY_KEYS) {
    queryClient.invalidateQueries({ queryKey });
  }
};

/** Cặp phiếu bỏ cọc đổi trạng thái cùng nhau; phiếu thường trả `false` để đi tiếp đường của nó. */
const tryUnapproveForfeitPair = async (id: string) => {
  const { error } = await callUnregisteredRpc(
    "set_termination_forfeit_status_v1",
    { p_voucher_id: id, p_status: "UNAPPROVED" },
  );
  if (!error) return true;
  if (isTerminationForfeitRpcUnavailable(error)) {
    if (await isConfidentlyOrdinaryVoucher(id)) return false;
    throw error;
  }
  if (
    error.code === "55000" &&
    error.message?.includes("not a termination forfeit pair")
  ) {
    return false;
  }
  throw error;
};

// Đợt 5 (25/11/2026): mỗi thao tác một namespace (`voucher-approve`, `voucher-unapprove`, `voucher-restore`,
// `voucher-verify`; huỷ là `thu-chi-huy` ở src/hooks/thu-chi). Trước đó cả nhóm chung một dấu `voucher-lifecycle` theo mã
// phiếu, nên duyệt kẹt chặn cả huỷ, và hàm đối chiếu không biết mình đang đối chiếu việc gì. Dấu cũ ở khoá chung vẫn
// chặn đúng phiếu đó qua hộp cảnh báo (`legacy`).
type VoucherReconcile<T> = (pending:FinancialPendingRecord,progress:FinancialWorkflowProgress)=>Promise<PendingReconciliation<T>>;
const runVoucherLifecycle = async <T,>(workflow:FinancialWorkflowGuard,id:string,operation:string,task:(progress:FinancialWorkflowProgress)=>Promise<T>,reconcile?:VoucherReconcile<T>,meta?:FinancialPendingMeta) => {
  try{return await workflow.run(id,operation,task,reconcile,undefined,meta?{meta}:{});}
  catch(error){
    if(error instanceof FinancialWorkflowError && error.completed.length){
      const prior=error.cause instanceof VoucherPartialError?error.cause:undefined;
      const ids=error.completed.map(step=>step.id);
      throw new VoucherPartialError(prior?`${prior.message} Mã đã nhận: ${ids.join(', ')}.`:workflowErrorMessage(error,operation),ids,undefined,prior?.cause??error.cause);
    }
    throw error;
  }
};
const completedVoucher=(progress:FinancialWorkflowProgress,id:string,label:string)=>{
  if(!progress.completed.some(step=>step.id===id))progress.completed.push({id,label});
};

interface VoucherState {id:string;code:string|null;type:string|null;payment_id:string|null;approval_status:string|null;posting_status:string|null;approval_version:number|null;posting_version:number|null;verified_at:string|null}
/**
 * Trạng thái hiện tại của đúng một phiếu, để đối chiếu một lần chuyển trạng thái chưa rõ kết quả. Không thấy phiếu
 * (quyền, đã xoá) trả `null`; đọc hỏng thì ném lỗi. Gọi TRƯỚC khi ghi dấu (lỗi đọc không để lại dấu) và trong hàm đối chiếu.
 */
export const readVoucherState = async (id:string):Promise<VoucherState|null> => {
  const {data,error}=await supabase.from('income_expenses').select('id,code,type,payment_id,approval_status,posting_status,approval_version,posting_version,verified_at').eq('id',id).maybeSingle();
  if(error)throw error;
  const row=data as Partial<VoucherState>|null;
  if(!row||row.id!==id)return null;
  const text=(value:unknown)=>typeof value==='string'?value:null;
  const count=(value:unknown)=>typeof value==='number'&&Number.isFinite(value)?value:null;
  return {id,code:text(row.code),type:text(row.type),payment_id:text(row.payment_id),approval_status:text(row.approval_status),posting_status:text(row.posting_status),approval_version:count(row.approval_version),posting_version:count(row.posting_version),verified_at:text(row.verified_at)};
};
/** Chữ ký vòng đời (duyệt, thu/chi, hai phiên bản): đổi bất kỳ ô nào là phiếu đã bị ai đó đụng tới. */
const lifecycleSignature = (row:VoucherState) => [row.approval_status,row.posting_status,row.approval_version,row.posting_version].map(value=>value??'').join('|');
const APPROVAL_LABEL:Record<string,string>={APPROVED:'Đã duyệt',UNAPPROVED:'Chờ duyệt',CANCELLED:'Đã huỷ'};
const POSTING_LABEL:Record<string,string>={POSTED:'đã thu/chi vào sổ',REVERSED:'đã hoàn tác thu/chi',UNPOSTED:'chưa thu/chi'};
const voucherStateLabel = (row:VoucherState) => [APPROVAL_LABEL[row.approval_status??'']??row.approval_status??'không rõ',POSTING_LABEL[row.posting_status??'']].filter(Boolean).join(', ');
const voucherName = (row:VoucherState) => row.code ?? row.id;
/** Câu báo khi phiếu đã đổi sang trạng thái khác (không phải đích) kể từ lần gửi trước. */
const changedSince = (row:VoucherState,operation:string) => `Phiếu ${voucherName(row)} đang ở trạng thái ${voucherStateLabel(row)}, đã đổi kể từ lần gửi trước. Không gửi lại yêu cầu ${operation}; tải lại phiếu để kiểm tra.`;
const reachedTarget = (row:VoucherState,operation:string) => ({outcome:'already-written' as const,message:`Phiếu ${voucherName(row)} đã ở trạng thái ${voucherStateLabel(row)}. Không gửi lại yêu cầu ${operation}.`,recordIds:[voucherName(row)]});
/**
 * Cách C cho một chuyển trạng thái phiếu: đọc lại phiếu, so với chữ ký trước khi bấm (lưu trong dấu). Ở đích ⇒ báo, gỡ
 * dấu, không gửi; như trước khi bấm ⇒ gửi lại (lõi chỉ nhận sau 2 phút); khác hẳn ⇒ báo trạng thái hiện tại, không gửi.
 */
const reconcileVoucherTransition = (id:string,operation:string,reached:(row:VoucherState)=>boolean) => async (pending:FinancialPendingRecord):Promise<PendingReconciliation<never>> => {
  const row=await readVoucherState(id);
  return transitionVerdict<never>({pending,current:row&&lifecycleSignature(row),reached:!!row&&reached(row),
    onReached:()=>reachedTarget(row!,operation),otherMessage:row?changedSince(row,operation):'',recordIds:row?[voucherName(row)]:[]});
};
/** Đọc phiếu trước khi ghi dấu; không thấy phiếu thì dấu không mang chữ ký (lần bấm sau chỉ còn hộp cảnh báo). */
const lifecycleMeta = async (id:string) => { const row=await readVoucherState(id); return row?beforeStateMeta(lifecycleSignature(row)):undefined; };
// Tên thao tác và trạng thái đích của hai chuyển trạng thái mà quét nền khi mở app (đợt 11) cũng đối chiếu: lần bấm và quét
// nền dùng CÙNG hằng này, để hai bên không thể kết luận khác nhau.
const UNAPPROVE_OPERATION='bỏ duyệt phiếu';
const unapproveReached=(row:VoucherState)=>row.approval_status==='UNAPPROVED';
const RESTORE_OPERATION='khôi phục phiếu';
const restoreReached=(row:VoucherState)=>row.approval_status==='APPROVED'||row.approval_status==='UNAPPROVED';
const VERIFY_OPERATION='cập nhật trạng thái đã kiểm';

// Duyệt phiếu thu/chi (UNAPPROVED → APPROVED). Dùng khi đã thực thanh toán
// phiếu nháp (vd phiếu chi hoa hồng tạo cùng hợp đồng).
//
// Luôn kèm phiên bản đang xem (đợt 1 sửa phiếu, 25/09/2026): một RPC
// approve_pending_income_expense_checked_v1 làm đủ thang ba bậc (cặp bỏ cọc →
// canonical → legacy) dưới khoá dòng và so approval_version — phiếu vừa bị sửa
// ⇒ PT409 "tải lại", người duyệt không duyệt nhầm một nội dung chưa xem. Thang
// ba bậc phía client (không kiểm phiên bản) đã gỡ cùng đợt.
export type ApproveVoucherInput = { id: string; expectedApprovalVersion: number };

export const useApproveVoucher = () => {
  const workflow=useRef(persistentFinancialWorkflow('voucher-approve',{scope:'actor',legacy:'voucher-lifecycle'})).current;
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (input: ApproveVoucherInput) => {
      // Cách A: approve_pending_income_expense_checked_v1 (production 25/11/2026) khoá công ty + khoá phiếu FOR UPDATE
      // rồi mới xét trạng thái, phiếu đã duyệt thì trả `already`; cặp bỏ cọc đi set_termination_forfeit_status_v1 (khoá
      // hai chân, chỉ đổi chân còn khác trạng thái). Gửi lại luôn an toàn, nên dấu cũ luôn được gửi lại ngay.
      let resent=false;
      const result=await runVoucherLifecycle(workflow,input.id,'duyệt phiếu',async progress=>{
        const result=await approveCheckedVoucher({voucherId:input.id,expectedApprovalVersion:input.expectedApprovalVersion});
        if(result.id!==input.id || result.approved!==true || (result.mode!==undefined && !['VOUCHER','FORFEIT_PAIR'].includes(result.mode)))throw new TypeError('Chưa xác nhận được kết quả duyệt của đúng phiếu.');
        completedVoucher(progress,input.id,`Đã duyệt phiếu ${input.id}`);
        return result;
      },async()=>{resent=true;return {outcome:'not-written',serverDedupesRequestKey:true};});
      // Gửi lại sau một lần chưa rõ: cặp bỏ cọc không cho biết lần nào đã duyệt, nên không báo như vừa duyệt xong.
      return resent?{...result,resent:true}:result;
    },
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ["commission-interventions"] });
      queryClient.invalidateQueries({ queryKey: ["income-expenses"] });
      queryClient.invalidateQueries({ queryKey: ["income-expense-batches"] });
      queryClient.invalidateQueries({ queryKey: ["income-expense"] });
      queryClient.invalidateQueries({ queryKey: ["accounts-with-balance"] });
      queryClient.invalidateQueries({ queryKey: ["voucher-with-batch"] });
      queryClient.invalidateQueries({ queryKey: ["income-expense-revisions"] });
      if (result.mode === "FORFEIT_PAIR") {
        invalidateTerminationForfeitQueries(queryClient);
      }
      if (result.already) toast.info("Phiếu đã được duyệt trước đó. Không có thay đổi mới.");
      else if ('resent' in result && result.resent) toast.success("Phiếu đã ở trạng thái Đã duyệt (đã gửi lại yêu cầu trước chưa rõ kết quả; máy chủ không duyệt hai lần). Hãy xem trạng thái thu/chi trên phiếu.");
      else toast.success("Đã duyệt phiếu. Hãy xem trạng thái thu/chi trên phiếu.");
    },
    onError: (error) => {
      console.error("Error approving voucher:", error);
      toast.error(error instanceof FinancialWorkflowError?workflowErrorMessage(error,"duyệt phiếu") : voucherFailureMessage(error,"duyệt phiếu"));
    },
  });
};

// Huỷ duyệt phiếu thu/chi (APPROVED → UNAPPROVED, về lại Nháp). Chỉ super admin
// (hoặc người tạo) — RPC unapprove_voucher tự kiểm quyền (user_id = auth.uid()
// OR is_super_admin()). Dùng khi cần sửa lại phiếu đã ghi nhận.
export const useUnapproveVoucher = () => {
  const workflow=useRef(persistentFinancialWorkflow('voucher-unapprove',{scope:'actor',legacy:'voucher-lifecycle'})).current;
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (input: LifecycleInterventionInput) => {
      const id = typeof input === 'string' ? input : input.id;
      // Cách C: unapprove_voucher (production 25/11/2026) khoá phiếu nhưng KHÔNG xét trạng thái hiện tại (chạy lại lên
      // phiên bản thêm lần nữa), nên đối chiếu bằng trạng thái phiếu và chỉ gửi lại sau 2 phút.
      const meta=await lifecycleMeta(id);
      return runVoucherLifecycle(workflow,id,UNAPPROVE_OPERATION,async progress=>{
      if (typeof input !== 'string' && input.reason !== undefined) {
        const expected = await readApprovalVersion(id);
        await interveneCommission(id, 'UNAPPROVE', input.reason, { expected_approval_version: expected });
        await readStatusReceipt(id,'UNAPPROVED'); completedVoucher(progress,id,`Đã bỏ duyệt phiếu ${id}`); return false;
      }
      if (await tryUnapproveForfeitPair(id)) {
        await readStatusReceipt(id,'UNAPPROVED');completedVoucher(progress,id,`Đã bỏ duyệt phiếu ${id}`);return true;
      }

      // CAS (H3.2): server khoá dòng rồi so approval_version. Trang gọi hook
      // chỉ đưa được `id`, nên phiên bản phải đọc ở đây. Đọc-rồi-CAS vẫn đóng
      // đúng khoảng hở cần đóng — mọi thay đổi xen vào giữa lần đọc này và
      // lệnh ghi đều làm phép so lệch và bị từ chối.
      //
      // Đọc hỏng ⇒ KHÔNG gửi tham số ⇒ server dùng DEFAULT NULL ⇒ bỏ qua CAS.
      // CỐ Ý không bịa `?? 1`: một số bịa biến phép SO thành lời KHẲNG ĐỊNH
      // sai, và nó sai đúng vào lúc phiếu đã bị người khác động vào — tức đúng
      // lúc CAS phải bắt.
      //
      // `?? undefined` chứ không phải `null`: từ 16/09/2026 types.ts sinh lại
      // từ catalog thật khai `p_expected_approval_version?: number` (tham số
      // CÓ DEFAULT). Bỏ hẳn khoá khỏi payload và gửi null đều dẫn tới cùng một
      // chỗ trong thân hàm — nhánh `IS NOT NULL` không chạy — nên hành vi
      // không đổi, chỉ khác ở việc tsc kiểm được kiểu thay vì phải ép.
      const expectedApprovalVersion = await readApprovalVersion(id);

      const { error } = await supabase.rpc("unapprove_voucher", {
        voucher_id: id,
        p_expected_approval_version: expectedApprovalVersion ?? undefined,
      });
      if (error) {
        // Phiếu canonical bị đóng băng vòng đời (Phương án A): không quay về
        // Nháp được — hướng dẫn Huỷ + Tạo bản sao thay vì lỗi kỹ thuật khó hiểu.

        throw error;
      }
      await readStatusReceipt(id,'UNAPPROVED');completedVoucher(progress,id,`Đã bỏ duyệt phiếu ${id}`);
      return false;
    },reconcileVoucherTransition(id,UNAPPROVE_OPERATION,unapproveReached),meta);
    },
    onSuccess: (isTerminationForfeit) => {
      queryClient.invalidateQueries({ queryKey: ["commission-interventions"] });
      queryClient.invalidateQueries({ queryKey: ["income-expenses"] });
      queryClient.invalidateQueries({ queryKey: ["income-expense-batches"] });
      queryClient.invalidateQueries({ queryKey: ["voucher-with-batch"] });
      queryClient.invalidateQueries({ queryKey: ["income-expense"] });
      queryClient.invalidateQueries({ queryKey: ["accounts-with-balance"] });
      if (isTerminationForfeit) {
        invalidateTerminationForfeitQueries(queryClient);
      }
      toast.success("Đã chuyển phiếu về Chờ duyệt");
    },
    onError: (error) => {
      console.error("Error unapproving voucher:", error);
      toast.error(error instanceof FinancialWorkflowError?workflowErrorMessage(error,"bỏ duyệt phiếu") : voucherFailureMessage(error,"bỏ duyệt phiếu"));
    },
  });
};

// Huỷ phiếu thu/chi: tên cũ của cửa Huỷ chung (`thu_chi_huy_v1`, src/hooks/thu-chi/useThuChiHuy). Bậc thang bảy RPC ở đây đã
// gỡ 25/12/2026: hoàn tác bút toán, cặp bỏ cọc, phiếu do hệ thống lập, gỡ khoản thu của hoá đơn và nhật ký đều do máy chủ
// làm trong MỘT giao dịch, nên không còn trạng thái «đã hoàn tác mà chưa huỷ».
export const useCancelIncomeExpense = () =>
  useCuaHuy((input: { id: string; reason?: string | null }) => ({ voucherId: input.id, reason: input.reason ?? '' }));

// Writer acknowledgement and the exact target's authoritative status are separate evidence.
const readStatusReceipt = async (id:string,expectedApproval?:'UNAPPROVED') => {
  try {
    const {data,error}=await supabase.from('income_expenses').select('id,code,approval_status,posting_status,verified_at').eq('id',id).maybeSingle();
    if(error || !data || data.id!==id)throw new TypeError('Chưa đọc được trạng thái của đúng phiếu sau thao tác.');
    if(expectedApproval && data.approval_status!==expectedApproval)throw new TypeError('Chưa xác nhận được trạng thái yêu cầu của phiếu.');
    if(data.approval_status!==undefined && !['UNAPPROVED','APPROVED','CANCELLED'].includes(String(data.approval_status)))throw new TypeError('Trạng thái duyệt phiếu chưa xác định.');
    // posting_status NULL hợp lệ ở phiếu cũ: CHECK income_expenses_posting_status_v2_check cho phép NULL,
    // backfill v2/7ag cố ý bỏ qua flow-owned/bỏ cọc/CANCELLED; phiếu mới được trigger chuẩn hoá nên không NULL.
    if(data.posting_status!==undefined && data.posting_status!==null && !['UNPOSTED','POSTED','REVERSED','NOT_APPLICABLE'].includes(String(data.posting_status)))throw new TypeError('Trạng thái thu/chi phiếu chưa xác định.');
    return data;
  } catch(error) {
    throw Object.assign(new TypeError('Đã gửi yêu cầu nhưng chưa xác nhận được trạng thái phiếu. Đối chiếu trước khi thao tác tiếp.'),{cause:error});
  }
};

// Khôi phục phiếu thu/chi đã huỷ (CANCELLED → APPROVED). CHỈ super admin —
// RPC restore_income_expense tự kiểm quyền (is_super_admin). Với phiếu THU theo
// hoá đơn đã mất payment khi huỷ, RPC tạo lại payment (chặn trùng) để hoá đơn
// trở lại đã thu. Thao tác được ghi vào nhật ký (income_expense_audit_log).
export const useRestoreIncomeExpense = () => {
  const workflow=useRef(persistentFinancialWorkflow('voucher-restore',{scope:'actor',legacy:'voucher-lifecycle'})).current;
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (input: LifecycleInterventionInput) => {
      const id = typeof input === 'string' ? input : input.id;
      // Cách C: restore_income_expense (production 25/11/2026) KHÔNG khoá dòng (đọc rồi mới cập nhật, tạo lại khoản thanh
      // toán khi thiếu), nên chỉ gửi lại khi lần trước chắc chắn đã kết thúc và phiếu vẫn còn Đã huỷ như lúc bấm.
      const meta=await lifecycleMeta(id);
      return runVoucherLifecycle(workflow,id,RESTORE_OPERATION,async progress=>{
      if (typeof input !== 'string' && input.reason !== undefined) {
        await interveneCommission(id, 'RESTORE', input.reason, {});
      } else {
        const { error } = await supabase.rpc("restore_income_expense", { p_id: id });
        // Phiếu canonical đã huỷ là terminal (Phương án A) → dùng Tạo bản sao.
        if (error) throw error;
      }
      const receipt=await readStatusReceipt(id);
      if(!['UNAPPROVED','APPROVED'].includes(String(receipt.approval_status)))throw new TypeError('Chưa xác nhận trạng thái khôi phục phiếu.');
      completedVoucher(progress,id,`Đã khôi phục phiếu ${id}`);return receipt;
    },reconcileVoucherTransition(id,RESTORE_OPERATION,restoreReached),meta);
    },
    onSuccess: (data, input) => {
      const id = typeof input === 'string' ? input : input.id;
      queryClient.invalidateQueries({ queryKey: ["commission-interventions"] });
      queryClient.invalidateQueries({ queryKey: ["income-expenses"] });
      queryClient.invalidateQueries({ queryKey: ["income-expense-batches"] });
      queryClient.invalidateQueries({ queryKey: ["voucher-with-batch"] });
      queryClient.invalidateQueries({ queryKey: ["income-expense"] });
      queryClient.invalidateQueries({ queryKey: ["accounts-with-balance"] });
      queryClient.invalidateQueries({ queryKey: ["invoices"] });
      queryClient.invalidateQueries({ queryKey: ["invoice"] });
      queryClient.invalidateQueries({ queryKey: ["payments"] });
      queryClient.invalidateQueries({ queryKey: ["invoice-statistics"] });
      queryClient.invalidateQueries({ queryKey: ["ie-history", id] });
      if (!data) toast.warning("Đã thực hiện khôi phục nhưng chưa đọc được trạng thái phiếu. Tải lại danh sách để kiểm tra trước khi thao tác tiếp.");
      else if (data.posting_status === "POSTED") toast.success(`Đã khôi phục phiếu ${data.code}. Phiếu đã ghi nhận thu/chi vào sổ quỹ.`);
      else if (data.approval_status === "UNAPPROVED") toast.success(`Đã khôi phục phiếu ${data.code}. Phiếu đang chờ duyệt.`);
      else toast.success(`Đã khôi phục phiếu ${data.code}. Hãy xem trạng thái thu/chi trong danh sách.`);
    },
    onError: (error) => {
      console.error("Error restoring income expense:", error);
      if(error instanceof FinancialWorkflowError && error.outcome!=="failure")toast.warning(workflowErrorMessage(error,"khôi phục phiếu"));
      else toast.error(voucherFailureMessage(error,"khôi phục phiếu"));
    },
  });
};

/** Khoá trong `meta` của dấu «đã kiểm» bản đặt giá trị (đợt 10c): giá trị đã gửi. Dấu bản trước (bật/tắt) không có. */
const VERIFY_TARGET = 'target_verified';
const verifySignature=(row:VoucherState)=>row.verified_at??'chua-kiem';
/**
 * Đối chiếu một dấu «Đã kiểm», dùng chung cho lần bấm và quét nền khi mở app (đợt 11). `requested`: giá trị lần bấm này
 * muốn đặt; quét nền không có lần bấm nên truyền `undefined`.
 * - Dấu của bản đặt giá trị (`meta.target_verified`): máy chủ khoá rồi mới so ⇒ gửi lại CÙNG giá trị ngay không đổi hai
 *   lần, không đảo ngược (`serverDedupesRequestKey`; quét nền vì thế KHÔNG gỡ dấu này — «chưa ghi» chỉ an toàn nhờ chính lần
 *   gửi lại). Lần bấm mang giá trị KHÁC: chỉ gửi khi lệnh cũ chắc chắn đã xong (lõi chờ 2 phút với `not-written` không khai
 *   trùng). Không đọc gì.
 * - Dấu BẢN TRƯỚC (ghi khi còn bật/tắt, chỉ có chữ ký trạng thái lúc bấm): đọc trạng thái phiếu (cách C của đợt 5) — đã đổi
 *   so với lúc bấm ⇒ lần trước đã ghi; như lúc bấm ⇒ chưa ghi (lõi chỉ nhận sau 2 phút); dấu không mang chữ ký ⇒ chưa kết luận.
 */
const reconcileVoucherVerify=(id:string,requested:boolean|undefined)=>async (pending:FinancialPendingRecord):Promise<PendingReconciliation<never>>=>{
  const target=pending.meta?.[VERIFY_TARGET];
  if(typeof target==='boolean'){
    if(requested!==undefined&&target!==requested)return {outcome:'not-written'};
    return {outcome:'not-written',serverDedupesRequestKey:true};
  }
  const row=await readVoucherState(id);
  const before=pending.meta?.[BEFORE_STATE];
  const flipped=!!row&&typeof before==='string'&&verifySignature(row)!==before;
  return transitionVerdict<never>({pending,current:row&&verifySignature(row),reached:flipped,
    onReached:()=>({outcome:'already-written',message:`Phiếu ${voucherName(row!)} đã ở trạng thái ${row!.verified_at?'Đã kiểm':'Chưa kiểm'} (lần gửi trước đã đổi, hoặc người khác vừa đổi). Không gửi lại để khỏi đảo ngược.`,recordIds:[voucherName(row!)]}),
    otherMessage:'',recordIds:row?[voucherName(row)]:[]});
};

// Đánh dấu "đã kiểm" / bỏ kiểm phiếu thu/chi: gửi GIÁ TRỊ MUỐN ĐẶT (đợt 10c), không bật/tắt. Note rỗng → lưu NULL.
export const useVerifyIncomeExpense = () => {
  const workflow=useRef(persistentFinancialWorkflow('voucher-verify',{scope:'actor',legacy:'voucher-lifecycle'})).current;
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: { id: string; note: string | null; verified: boolean }) => {
      // Cách A (đợt 10c): verify_income_expense_v1 nhận p_verified (migration 20261126202634, md5 prosrc 5c6cc367…) — khoá
      // phiếu FOR UPDATE, kiểm quyền xem như cũ rồi mới so: đã đúng giá trị ⇒ {changed:false}, không ghi, không nhật ký;
      // khác ⇒ đặt đúng giá trị (phiếu đường cũ đi nguyên thân verify_income_expense dưới cùng khoá). Gửi lại cùng giá
      // trị luôn an toàn nên dấu của bản này được gửi lại NGAY; dấu mang giá trị KHÁC lần bấm này thì chờ 2 phút cho lệnh
      // cũ chắc chắn đã xong (kẻo lệnh cũ tới sau ghi đè giá trị mới). Dấu BẢN TRƯỚC (ghi khi còn bật/tắt, chỉ có chữ ký
      // trạng thái lúc bấm): giữ cách đọc trạng thái của đợt 5 — đã đổi so với lúc bấm thì báo, không gửi; như lúc bấm thì
      // chỉ gửi lại sau 2 phút, và lần gửi đó cũng là lệnh ĐẶT giá trị, không bao giờ là bật/tắt.
      // Thiếu giá trị đặt thì `p_verified` rơi khỏi JSON và máy chủ chạy kiểu bật/tắt: từ chối ngay, trước khi ghi dấu.
      if(typeof input.verified!=='boolean')throw new FinancialWorkflowError('Thiếu trạng thái «Đã kiểm» cần đặt. Chưa gửi gì lên máy chủ.','failure',[]);
      const before=await readVoucherState(input.id);
      let resent=false;
      const result=await runVoucherLifecycle(workflow,input.id,VERIFY_OPERATION,async progress=>{
        const {data,error}=await supabase.rpc("verify_income_expense_v1",{
          p_id: input.id,
          p_note: input.note ?? undefined,
          p_verified: input.verified,
        });
        if(error){
          // Web lên trước migration: máy chủ chưa nhận p_verified. Từ chối rõ (chưa ghi gì, gỡ dấu); không rơi về
          // verify_income_expense bật/tắt như bản trước.
          if(error.code==='PGRST202' || (error.code==='42883' && (error.message??'').includes('verify_income_expense_v1')))throw new FinancialWorkflowError('Máy chủ chưa cập nhật chức năng «Đã kiểm» theo trạng thái chọn. Phiếu chưa thay đổi; thử lại sau ít phút.','failure',[],error);
          throw error;
        }
        const receipt=data as unknown as {id?:unknown;changed?:unknown;verified?:unknown}|null;
        if(receipt?.id!==input.id || typeof receipt.changed!=='boolean' || receipt.verified!==input.verified)throw new TypeError('Chưa xác nhận được trạng thái đã kiểm của đúng phiếu.');
        const status=await readStatusReceipt(input.id);
        if(status.verified_at!==null && (typeof status.verified_at!=='string' || !Number.isFinite(Date.parse(status.verified_at))))throw new TypeError('Chưa xác nhận được trạng thái đã kiểm.');
        // Phép đọc lại phải thấy đúng giá trị vừa đặt; lệch (người khác vừa đổi) thì chưa kết luận, lần bấm sau gửi lại.
        if((status.verified_at!==null)!==input.verified)throw new TypeError('Chưa xác nhận được trạng thái đã kiểm của đúng phiếu.');
        completedVoucher(progress,input.id,`Đã cập nhật trạng thái đã kiểm phiếu ${input.id}`);
        return {...status,changed:receipt.changed};
      },async pending=>{
        const verdict=await reconcileVoucherVerify(input.id,input.verified)(pending);
        // Gửi lại cùng giá trị ngay: câu báo nói rõ là lần gửi lại (máy chủ không đổi hai lần).
        if(verdict&&'outcome' in verdict&&verdict.outcome==='not-written'&&verdict.serverDedupesRequestKey)resent=true;
        return verdict;
      },before?beforeStateMeta(verifySignature(before),{[VERIFY_TARGET]:input.verified}):{[VERIFY_TARGET]:input.verified});
      return resent?{...result,resent:true}:result;
    },
    onSuccess: (data, input) => {
      queryClient.invalidateQueries({ queryKey: ["commission-interventions"] });
      queryClient.invalidateQueries({ queryKey: ["income-expenses"] });
      queryClient.invalidateQueries({ queryKey: ["voucher-with-batch"] });
      queryClient.invalidateQueries({ queryKey: ["income-expense"] });
      queryClient.invalidateQueries({ queryKey: ["income-expense-batches"] });
      if (!data || !("verified_at" in data)) toast.warning("Đã thực hiện cập nhật nhưng chưa đọc được trạng thái đã kiểm. Tải lại phiếu để kiểm tra trước khi thao tác tiếp.");
      else if ("changed" in data && data.changed === false) {
        const state = data.verified_at ? "Đã kiểm" : "Chưa kiểm";
        // Phiếu đã đúng trạng thái thì máy chủ không ghi gì, kể cả ghi chú vừa nhập. Lần GỬI LẠI thì ghi chú có thể đã
        // được lưu bởi chính lần bấm trước (lệnh đó đã ghi nhưng mất phản hồi): không khẳng định là mất.
        const resent = "resent" in data && data.resent;
        const noteHint = input?.verified && input.note
          ? (resent ? " Ghi chú có thể đã được lưu ở lần bấm trước; mở phiếu để xem." : " Ghi chú vừa nhập không được lưu.")
          : "";
        toast.info(resent
          ? `Phiếu ${data.code} đã ở đúng trạng thái ${state} (do lần bấm trước, hoặc đã đúng từ trước). Không có thay đổi mới.${noteHint}`
          : `Phiếu ${data.code} đã ở đúng trạng thái ${state} từ trước. Không có thay đổi mới.${noteHint}`);
      }
      else toast.success(data.verified_at ? `Đã đánh dấu phiếu ${data.code} là đã kiểm.` : `Đã bỏ đánh dấu đã kiểm của phiếu ${data.code}.`);
    },
    onError: (error) => {
      console.error("Error verifying income expense:", error);
      if(error instanceof FinancialWorkflowError && error.outcome!=="failure")toast.warning(`${workflowErrorMessage(error,"cập nhật trạng thái đã kiểm")} Lệnh «Đã kiểm» chỉ đặt đúng trạng thái đã chọn: gửi lại không đảo ngược.`);
      else toast.error(voucherFailureMessage(error,"cập nhật trạng thái đã kiểm"));
    },
  });
};

const VOUCHER_SWEEP_KEYS=['commission-interventions','income-expenses','income-expense-batches','voucher-with-batch','income-expense','accounts-with-balance','invoices','invoice','payments','invoice-statistics'] as const;
/**
 * Quét nền khi mở app (đợt 11, `src/lib/pendingSweep.ts`): ba chuyển trạng thái phiếu có hàm đối chiếu CHỈ ĐỌC dựng được từ
 * dấu (khoá nghiệp vụ = mã phiếu, phạm vi `actor`). Đúng hàm lần bấm dùng. Duyệt và huỷ (gửi lại ngay cùng mã) không đăng ký.
 */
export const VOUCHER_PENDING_SWEEP:Readonly<Record<string,PendingSweepHandler>>={
  'voucher-unapprove':{scope:'actor',invalidate:VOUCHER_SWEEP_KEYS,reconcile:pending=>reconcileVoucherTransition(pending.businessKey,UNAPPROVE_OPERATION,unapproveReached)(pending)},
  'voucher-restore':{scope:'actor',invalidate:VOUCHER_SWEEP_KEYS,reconcile:pending=>reconcileVoucherTransition(pending.businessKey,RESTORE_OPERATION,restoreReached)(pending)},
  'voucher-verify':{scope:'actor',invalidate:VOUCHER_SWEEP_KEYS,reconcile:pending=>reconcileVoucherVerify(pending.businessKey,undefined)(pending)},
};
