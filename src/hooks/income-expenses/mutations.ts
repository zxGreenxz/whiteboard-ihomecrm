import {recordDepositIncome} from '@/lib/depositIncomeRpc';
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { getSessionUser } from "@/lib/authSession";
import { withAuthBootstrapTimeout } from "@/lib/authBootstrap";
import { rpcNullable } from "@/lib/rpcNullable";
import { toast } from "sonner";
import { createdVoucherFeedback, voucherFailureMessage } from "@/lib/voucherFeedback";
import { loiLapPhieu } from "@/lib/thuChi/loiLapPhieu";
import { lamMoiThuChi } from "@/hooks/thu-chi/lamMoi";
import { SYSTEM_ONLY_MANUAL_BLOCKED_FEEDBACK, isSystemOnlyManualBlocked } from "@/lib/friendlyError";
import { addCycle, type RepeatCycle } from "@/lib/recurring";
import { isIeCreateFallbackSignal } from "@/lib/canonicalFallback";
import { FinancialAlreadyRecordedError, FinancialWorkflowError } from "@/lib/financialWorkflowError";
import type {
  CreateIncomeExpenseInput,
  PreparedIncomeExpenseCreate,
} from "./types";
import { loadIncomeExpenseAccountingClassResolver } from "./accountingClass";
import { withDetailReadDeadline } from "./detailRead";
import { baoPhieuChiVuaLap } from "./baoPhieuVuaLap";
import { requestMaterialReceipt } from "@/lib/materials/receiptRequest";

// --- Mutation Hooks ---

// Compat gateway V2 (Stage-7b drain): các RPC chưa có trong generated types
// cho tới lần regen sau forward-apply — gọi qua cast (mẫu financeV2Mutations.ts).
type CompatRpcResult = {
  data: unknown;
  error: { code?: string; message?: string; details?: string | null; hint?: string | null } | null;
};
const compatRpc = (
  fn: string,
  args?: Record<string, unknown>,
): PromiseLike<CompatRpcResult> =>
  (supabase.rpc as unknown as (
    f: string,
    a?: Record<string, unknown>,
  ) => PromiseLike<CompatRpcResult>)(fn, args);

/**
 * Phiếu đủ điều kiện đi đường canonical create_income_expense_v1?
 * Writer chỉ nhận: non-recurring, item có đủ start/end date, attachments là
 * URL https tuyệt đối. Ngoài phạm vi đó → đi thẳng ie_compat_insert_v2 (không
 * thử canonical để khỏi ăn lỗi validation writer thành lỗi user).
 */
/**
 * ĐÚNG hai thông báo quyền-sổ mà create_income_expense_v1 raise (42501) và
 * compat V2 xử lý được (v1 chưa biết KNOWER). Mọi 42501 khác của v1 — hạng mục
 * không thuộc tổ chức, phòng/hợp đồng lệch toà, mất quyền tạo trên toà, hết tư
 * cách thành viên — là lỗi thật, phải hiện cho người dùng thấy.
 */
const V1_CASHBOOK_FALLBACK_MESSAGE =
  /(Không có quyền sử dụng sổ quỹ này|Quyền sử dụng sổ quỹ đã bị thu hồi)/;

export const isCanonicalCreateEligible = (input: CreateIncomeExpenseInput): boolean => {
  if ((input.repeat_cycle ?? "NONE") !== "NONE") return false;
  if (input.repeat_infinity) return false;
  if ((input.repeat_count ?? 0) !== 0) return false;
  if (!input.items.length) return false;
  if (input.items.some((it) => !it.start_date || !it.end_date)) return false;
  if ((input.attachments ?? []).some((url) => !/^https:\/\//.test(url))) return false;
  return true;
};

function needsDepositClassification(input: CreateIncomeExpenseInput, organizationId?: string | null): boolean {
  return Boolean(organizationId && input.type === 'INCOME' && input.room_id && input.deposit_terms === undefined);
}

/** Hoàn tất các phép đọc bắt buộc trước khi ghi dấu chờ và gửi lệnh lập phiếu. */
export async function prepareIncomeExpenseCreate(input: CreateIncomeExpenseInput, organizationId?: string | null): Promise<PreparedIncomeExpenseCreate> {
  const user = await withAuthBootstrapTimeout(getSessionUser()).catch(error => {
    throw new FinancialWorkflowError('Lượt này chưa gửi lệnh lập phiếu. Chưa đọc được phiên đăng nhập, vui lòng bấm Lưu lại.', 'failure', [], error);
  });
  if (!user) throw { code: "PGRST301", message: "Phiên đăng nhập đã hết. Đăng nhập lại rồi lưu phiếu." };
  if (isCanonicalCreateEligible(input) && !needsDepositClassification(input, organizationId)) return { user };
  const ids = input.items.map(item => item.income_expense_type_id);
  const controller = new AbortController();
  try {
    const accountingClassFor = await withDetailReadDeadline(loadIncomeExpenseAccountingClassResolver(ids, controller.signal));
    ids.forEach(id => accountingClassFor(id));
    return { user, accountingClassFor };
  } catch (error) {
    throw new FinancialWorkflowError('Lượt này chưa gửi lệnh lập phiếu. Chưa đọc đủ hạng mục thu/chi. Giữ ảnh đã chọn, kiểm tra hạng mục rồi bấm Lưu lại.', 'failure', [], error);
  } finally {
    controller.abort();
  }
}

const errorCode = (error: unknown) => String((error as { code?: unknown } | null)?.code ?? "");

// Tạo phiếu thu/chi mới (phiếu + items)
export const useCreateIncomeExpense = (selectedOrganizationId?:string|null) => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (input: CreateIncomeExpenseInput) => {
      const prepared = input.prepared ?? await prepareIncomeExpenseCreate(input, selectedOrganizationId);
      const { user } = prepared;

      let deposit=input.deposit_terms!==undefined;
      if(needsDepositClassification(input, selectedOrganizationId)){
        const classify=prepared.accountingClassFor??await loadIncomeExpenseAccountingClassResolver(input.items.map(item=>item.income_expense_type_id));
        deposit=input.items.some(item=>classify(item.income_expense_type_id)==='DEPOSIT');
      }
      if(input.type==='INCOME' && deposit){
        if(!selectedOrganizationId)throw new Error('Chọn tổ chức để nhận tiền cọc.');
        const cycle=input.repeat_cycle??'NONE';
        return recordDepositIncome(selectedOrganizationId,input.idempotency_key??crypto.randomUUID(),{
          ...(input.voucher_id?{id:input.voucher_id}:{}),type:input.type,name:input.name,
          room_id:input.room_id??null,building_id:input.building_id,contract_id:input.contract_id??null,
          payer_name:input.payer_name??null,tenant_id:input.tenant_id??null,account_id:input.account_id||null,
          receive_bank_account:input.receive_bank_account??null,receive_bank_name:input.receive_bank_name??null,
          business_result_accounting:input.business_result_accounting??null,attachments:input.attachments??[],
          voucher_date:input.voucher_date,repeat_cycle:cycle,repeat_count:input.repeat_count??0,
          repeat_infinity:!!input.repeat_infinity,repeat_auto_approve:input.repeat_auto_approve!==false,
          repeat_remaining:input.repeat_infinity?0:input.repeat_count??0,
          repeat_next_date:cycle==='NONE'?null:addCycle(input.voucher_date,cycle,1),
        },input.items.map(i=>({income_expense_type_id:i.income_expense_type_id,quantity:i.quantity,unit_price:i.unit_price,
          description:i.description??null,start_date:i.start_date??null,end_date:i.end_date??null})),{channel:'finance',...input.deposit_terms});
      }
      // Canonical trước (phiếu thường, non-recurring): writer server-side tự
      // authorize + claim + audit hash-chain. KHÔNG còn raw-INSERT fallback
      // (Stage-7 drain): tín hiệu hợp lệ (chưa deploy / chưa bật / lớp phiếu
      // không hỗ trợ 0A000) → ie_compat_insert_v2 (server ép birth UNAPPROVED);
      // lỗi khác (kể cả 42501 quyền thật) → throw.
      if (isCanonicalCreateEligible(input)) {
        const canonical = await supabase.rpc("create_income_expense_v1", {
          p_type: input.type,
          p_name: input.name,
          p_building_id: input.building_id,
          p_room_id: rpcNullable(input.room_id ?? null),
          p_tenant_id: rpcNullable(input.tenant_id ?? null),
          p_contract_id: rpcNullable(input.contract_id ?? null),
          p_payer_name: rpcNullable(input.payer_name ?? null),
          p_receive_bank_account: rpcNullable(input.receive_bank_account || null),
          p_receive_bank_name: rpcNullable(input.receive_bank_name || null),
          p_account_id: rpcNullable(input.account_id || null),
          p_attachments: input.attachments ?? [],
          p_business_result_accounting: rpcNullable(input.business_result_accounting ?? null),
          p_notes: rpcNullable<string>(null),
          p_voucher_date: input.voucher_date,
          p_items: input.items.map((item) => ({
            income_expense_type_id: item.income_expense_type_id,
            description: item.description ?? null,
            quantity: item.quantity,
            unit_price: item.unit_price,
            start_date: item.start_date,
            end_date: item.end_date,
          })),
          p_idempotency_key: input.idempotency_key ?? `ie-create-${crypto.randomUUID()}`,
        });
        if (!canonical.error) {
          if (!(canonical.data as {id?:string} | null)?.id) throw new TypeError("Missing voucher creation confirmation");
          return canonical.data;
        }
        // Fallback hợp lệ: (a) tín hiệu route/lớp phiếu chuẩn, HOẶC (b) ĐÚNG hai
        // lỗi quyền-sổ của v1 — writer v1 chỉ biết CUSTODIAN/OPERATOR (legacy
        // accounts.user_id + account_shared_users), chưa biết KNOWER (V2).
        // Compat RPC re-check §9.2 server-side (CUSTODIAN thu+chi, KNOWER chỉ thu)
        // nên đây KHÔNG phải bypass quyền.
        //
        // GOTCHA án lệ 27/07/2026: điều kiện cũ là `code === '42501' ||
        // /sổ quỹ|Quyền/i.test(msg)` — nuốt MỌI lỗi 42501 của v1, kể cả lỗi DỮ
        // LIỆU. Hạng mục tạo tay bị thiếu organization_id làm v1 raise 42501
        // "Loại hạng mục 1 không thuộc tổ chức hoặc sai chiều thu/chi"; FE nuốt
        // im rồi rơi sang compat (ép UNAPPROVED, KHÔNG chạy thang ngưỡng) nên
        // phiếu chi 250k < ngưỡng 300k vẫn nằm chờ mà không báo gì.
        // canonicalFallback.ts đã ghi rõ: 42501 là từ chối THẬT, phải nổi lên.
        // Gửi lại cùng khoá mà máy chủ báo "khoá đã dùng với nội dung khác": lần trước ĐÃ lập phiếu (claim chỉ còn khi
        // giao dịch của nó đã commit). Không lập thêm; người dùng mở danh sách để xem phiếu đó.
        if (input.resend && errorCode(canonical.error) === "23505") {
          throw new FinancialAlreadyRecordedError("Lần gửi trước đã lập phiếu này (nội dung lúc đó khác nội dung đang lưu). Mở danh sách phiếu để kiểm tra trước khi lập lại.");
        }
        const msg = canonical.error.message ?? "";
        const v1CashbookPermission =
          canonical.error.code === "42501" && V1_CASHBOOK_FALLBACK_MESSAGE.test(msg);
        if (!isIeCreateFallbackSignal(canonical.error) && !v1CashbookPermission) {
          throw input.type === "EXPENSE" ? loiLapPhieu(canonical.error) : canonical.error;
        }
      }

      // Đường compat V2 (thay raw-INSERT cũ): server strip field server-owned,
      // ép approval_status=UNAPPROVED/review_state=PENDING, stamp maker.
      const meta = (user.user_metadata ?? {}) as Record<string, any>;
      const creatorName: string =
        meta.full_name || meta.name || user.email || "Người dùng";
      // KHÔNG đọc buildings.organization_id ở client: RLS `buildings_select_rbac`
      // chỉ mở cho ai có scope `buildings.view` trên toà đó, còn màn Thu/Chi cố ý
      // cho chọn MỌI toà khi có `income_expenses.all_buildings` (ie_form_buildings).
      // Người chỉ có all_buildings sẽ đọc buildings ra 0 dòng → trước đây văng
      // "Tòa nhà chưa được gắn tổ chức" dù server cho phép tạo. ie_compat_insert_v2
      // là SECURITY DEFINER và tự suy organization_id (accounts → buildings →
      // membership), đồng thời STRIP organization_id do client gửi.
      const accountingClassFor = prepared.accountingClassFor ??
        await loadIncomeExpenseAccountingClassResolver(
          input.items.map((item) => item.income_expense_type_id),
        );

      const compatArgs = {
        p_row: {
          // Mã phiếu do trình duyệt sinh (chỉ khi người gọi đưa): ie_compat_insert_v2 giữ `id` cho người gọi thường.
          ...(input.voucher_id ? { id: input.voucher_id } : {}),
          user_id: user.id,
          creator_name: creatorName,
          type: input.type,
          name: input.name,
          building_id: input.building_id,
          room_id: input.room_id ?? null,
          tenant_id: input.tenant_id ?? null,
          contract_id: input.contract_id ?? null,
          payer_name: input.payer_name ?? null,
          receive_bank_account: input.receive_bank_account || null,
          receive_bank_name: input.receive_bank_name || null,
          account_id: input.account_id || null,
          attachments: input.attachments ?? [],
          // null = tự động (DB suy theo hạng mục cọc); false/true = override tay.
          business_result_accounting: input.business_result_accounting ?? null,
          repeat_cycle: input.repeat_cycle ?? "NONE",
          repeat_infinity: !!input.repeat_infinity,
          repeat_count: input.repeat_count ?? 0,
          repeat_auto_approve: input.repeat_auto_approve !== false,
          repeat_remaining: input.repeat_infinity
            ? 0
            : Number(input.repeat_count ?? 0),
          // Phiếu gốc = kỳ #1; ngày sinh tiếp theo là kỳ kế (tránh trùng kỳ đầu).
          repeat_next_date:
            input.repeat_cycle && input.repeat_cycle !== "NONE"
              ? addCycle(input.voucher_date, input.repeat_cycle as RepeatCycle, 1)
              : null,
          voucher_date: input.voucher_date,
        },
        p_items: input.items.map((item) => ({
          income_expense_type_id: item.income_expense_type_id,
          accounting_class: accountingClassFor(item.income_expense_type_id),
          description: item.description ?? null,
          quantity: item.quantity,
          unit_price: item.unit_price,
          start_date: item.start_date ?? null,
          end_date: item.end_date ?? null,
        })),
      };
      // Đợt 10a: người gọi có khoá chống trùng (form phiếu, Báo chi nhanh) ⇒ đường compat cũng nhận chính khoá đó qua
      // ie_compat_insert_keyed_v1 (bọc ie_compat_insert_v2, thân giữ nguyên): gửi lại cùng khoá cùng nội dung trả lại phiếu
      // đã lập; khác nội dung, hoặc đường chính đã lập phiếu với cùng khoá, thì 23505 kèm mã phiếu. Không có khoá ⇒ như cũ.
      const dedupe = input.idempotency_key;
      const compat = dedupe
        ? await compatRpc("ie_compat_insert_keyed_v1", { ...compatArgs, p_request_key: dedupe })
        : await compatRpc("ie_compat_insert_v2", compatArgs);

      // Nhãn đường compat: lỗi chưa rõ kết quả ở đây mà người gọi gửi lại KHÔNG cùng khoá có thể ra phiếu đôi. Chỉ gắn
      // nhãn, không đổi hành vi.
      const viaCompat = <E extends object>(e: E): E => Object.assign(e, { ieCreatePath: "compat" as const });
      if (compat.error) {
        // Khoá đã được dùng: lần gửi trước đã lập phiếu (máy chủ chỉ giữ khoá khi phiếu đã ghi cùng giao dịch).
        const hint = compat.error.hint ?? "";
        if (dedupe && errorCode(compat.error) === "23505" && (hint === "ie_request_key_used_by_canonical" || hint === "ie_request_key_payload_mismatch")) {
          // DETAIL của máy chủ = mã phiếu đã có (uuid); chỉ nhận một mã gọn, không nhận câu chữ.
          const id = /^[0-9a-z-]{1,64}$/i.test(compat.error.details ?? "") ? [compat.error.details as string] : [];
          throw new FinancialAlreadyRecordedError(hint === "ie_request_key_used_by_canonical"
            ? "Phiếu đã được lập ở lần gửi trước. Mở danh sách phiếu để kiểm tra trước khi lập lại."
            : "Lần gửi trước đã lập phiếu này (nội dung lúc đó khác nội dung đang lưu). Mở danh sách phiếu để kiểm tra trước khi lập lại.", id);
        }
        // Gửi lại đúng mã phiếu mà máy chủ báo trùng khoá: phiếu mang mã đó đã có (lần trước đã lập).
        if (input.resend && input.voucher_id && errorCode(compat.error) === "23505") {
          throw new FinancialAlreadyRecordedError("Có thể phiếu đã được lập ở lần gửi trước. Kiểm tra danh sách phiếu trước khi lập lại.", [input.voucher_id]);
        }
        throw viaCompat(input.type === "EXPENSE" ? loiLapPhieu(compat.error) : compat.error);
      }

      if (!(compat.data as {id?:string} | null)?.id) throw viaCompat(new TypeError("Missing voucher creation confirmation"));
      return compat.data;
    },
    onSuccess: (data, input) => {
      if (input?.deposit_terms?.pass_notice) {
        for (const key of ['contracts', 'contract-history', 'my-available-rooms'])
          void queryClient.invalidateQueries({queryKey:[key]});
      }
      // Lưu phiếu có thể là tiền đã vào sổ luôn: làm mới mọi màn đọc tiền, không chỉ danh sách phiếu.
      lamMoiThuChi(queryClient);
      for (const key of ['deposit-income-hold','room-reservations','orphan-deposit-vouchers','reservation-deposits','reservation-hold-deadlines','rooms','sale-room-inventory','phong-trong']) {
        void queryClient.invalidateQueries({queryKey:[key]});
      }
      if (input?.type === "EXPENSE") {
        const voucherId = data && typeof data === "object" && "id" in data && typeof data.id === "string" ? data.id : null;
        if (voucherId) requestMaterialReceipt({ voucherIds: [voucherId] });
        void baoPhieuChiVuaLap(data, { accountId: input.account_id || null, soAnh: input.attachments?.length ?? 0, ngay: input.voucher_date });
        return;
      }
      const feedback = createdVoucherFeedback(data && typeof data === "object" ? { type: input?.type, ...data } : data);
      toast[feedback.kind](feedback.message);
    },
    onError: (error) => {
      console.error("Error creating income expense:", error);
      // Hạng mục CHI hệ thống (hoa hồng, thưởng sale, cọc, thanh lý) bị máy chủ chặn lập tay.
      if (isSystemOnlyManualBlocked(error)) {
        toast.error(SYSTEM_ONLY_MANUAL_BLOCKED_FEEDBACK.title, { description: SYSTEM_ONLY_MANUAL_BLOCKED_FEEDBACK.description });
        return;
      }
      toast.error(voucherFailureMessage(error, "tạo phiếu"));
    },
  });
};

