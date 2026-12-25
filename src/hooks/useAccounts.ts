import {useRef} from 'react';
import {persistentFinancialWorkflow} from '@/lib/persistentFinancialWorkflow';
import {beforeStateMeta,formatPendingTime,payloadFingerprint,transitionVerdict} from '@/lib/financialPending';
import {FinancialAlreadyRecordedError} from '@/lib/financialWorkflow';
import {financialReadNumber} from '@/lib/financialReadValidation';
import { notifyActionError } from "@/lib/actionFeedback";
import { jsonProp } from "@/lib/jsonValue";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { readsBetweenBatches } from "@/lib/moneyBatch";
import { getSessionUser } from "@/lib/authSession";
import { rpcNullable } from "@/lib/rpcNullable";
import { toast } from "sonner";

// --- Types ---

export interface Account {
  id: string;
  organization_id?: string;
  user_id: string;
  code: string;
  name: string;
  bank_name: string | null;
  account_number: string | null;
  bank_account_holder: string | null;
  branch: string | null;
  description: string | null;
  is_default: boolean;
  // Tòa nhà mặc định để tự chọn sổ quỹ này trong dialog Tạo phiếu nhanh.
  quick_default_building_id: string | null;
  initial_amount: number;
  initial_date: string;        // YYYY-MM-DD
  lock_date: string | null;    // YYYY-MM-DD
  /** Sổ ảo/kỹ thuật (CỌC giữ hộ, Cấn trừ nội bộ, Làm tròn, Thối...) — chỉ chứa
   *  bút toán, không có két tiền thật. Thống kê TIỀN THẬT phải lọc false. */
  is_virtual?: boolean;
  /** Có giá trị = đã ngưng dùng: chỉ còn để xem, máy chủ không cho ghi tiền vào nữa. */
  stopped_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface AccountWithBalance extends Account {
  /** Tồn quỹ. `null` = KHÔNG ĐỌC ĐƯỢC, không phải 0 đ — xem `balance_visible`. */
  current_amount: number | null;
  /**
   * Server có cho người đang đăng nhập xem tồn quỹ của sổ này không
   * (`list_cashbook_visibility_v2.balance_visible`, bám đúng predicate RLS của
   * `income_expense_posting_lines`). Không đọc được quyền thì query báo lỗi.
   */
  balance_visible: boolean;
  can_manage?: boolean;
  can_delete?: boolean;
  owner_name?: string | null;  // full_name của user phụ trách (JS-merged từ profiles)
}

export interface AccountFormValues {
  name: string;
  description?: string | null;
  initial_amount: number;
  initial_date: string;
  is_default?: boolean;
  /** Tòa nhà mặc định khi tạo phiếu nhanh (null = không gán). */
  quick_default_building_id?: string | null;
  /** ID của user phụ trách (= accounts.user_id). Chỉ admin mới được đổi.
   *  Khi undefined → giữ nguyên (update) hoặc auto = auth.uid() (create). */
  user_id?: string;
}

// --- Query: select-list (dùng trong filter & form thu chi) ---
// opts.enabled: cho caller hoãn fetch tới khi thực sự cần (vd CollectDrawer
// chỉ tải sổ quỹ khi mở sheet thu tiền). Mặc định true — 20+ call site cũ giữ nguyên.
// Chủ/super-admin THẤY cả sổ sandbox demo qua RLS (code DEMO%) — lọc khỏi
// dropdown + trang Sổ quỹ của tenant thật; tài khoản demo đăng nhập vẫn thấy
// sổ của mình (không áp filter).
const isDemoSession = async (): Promise<boolean> => {
  const u = await getSessionUser();
  return !!u?.email?.startsWith("demo.");
};

// Sổ đã ngưng dùng không nằm trong danh sách chọn. `history`: lấy cả sổ đã ngưng, cho ô lọc và chỗ tra tên sổ cũ.
// `keep`: phiếu đang sửa còn ghi sổ đã ngưng thì giữ đúng sổ đó để ô chọn không trống.
export const useAccounts = (opts?: { enabled?: boolean; history?: boolean; keep?: string | null }) => {
  return useQuery({
    queryKey: ["accounts"],
    enabled: (opts?.enabled ?? true) && readsBetweenBatches,
    queryFn: async () => {
      let query = (supabase
        .from("accounts" as any)
        .select("*") as any)
        .is("deleted_at", null)
        .order("name", { ascending: true });
      if (!(await isDemoSession())) {
        query = query.not("code", "ilike", "DEMO%");
      }
      const { data, error } = await query;

      if (error) {
        throw error;
      }

      if (!Array.isArray(data)) throw new Error('Chưa xác nhận được danh sách sổ quỹ. Tải lại trước khi ghi nhận khoản cọc.');
      return data as Account[];
    },
    select: (books) => (opts?.history ? books : books.filter((b) => !b.stopped_at || b.id === opts?.keep)),
  });
};

/** Chỉ cần nhãn cho thông báo chốt sổ trỏ tới một sổ ngoài trang đang xem. */
export function useCashbookClosingLabel(id: string | null) {
  return useQuery({
    queryKey: ["accounts", "closing-label", id],
    enabled: !!id,
    queryFn: async () => {
      if (!id) throw new Error("Chưa chọn sổ cần chốt.");
      let query = supabase.from("accounts").select("name,bank_name").eq("id", id).is("deleted_at", null);
      if (!(await isDemoSession())) query = query.not("code", "ilike", "DEMO%");
      const { data, error } = await query.maybeSingle();
      if (error) throw error;
      return data;
    },
  });
}

/**
 * Sổ nào người đang đăng nhập được xem TỒN QUỸ.
 *
 * Lỗi kiểm tra quyền được truyền ra query; không hiển thị số dư như đã xác minh.
 */
const readBalanceVisibility = async () => {
  // hermes-parity:begin cashbook-list — Hermes chép vùng này, xem infra/hermes-broker/web-parity.json
  const { data, error } = await supabase.rpc("list_cashbook_visibility_v2");
  if (error) {
    throw error;
  }
  if (!Array.isArray(data) || data.some(row => !row || typeof row !== "object" || typeof row.cashbook_id !== "string" || typeof row.balance_visible !== "boolean")) throw new Error("Chưa kiểm tra được quyền xem số dư sổ quỹ");
  return new Map(data.map((r) => [r.cashbook_id, r]));
  // hermes-parity:end cashbook-list
};

// --- Query: list with balance (cho trang Cashbooks) ---
export const useAccountsWithBalance = (params?: {
  searchQuery?: string;
  page?: number;
  pageSize?: number;
}) => {
  const page = params?.page ?? 1;
  const pageSize = params?.pageSize ?? 10;
  const searchQuery = params?.searchQuery?.trim() ?? "";

  return useQuery({
    meta: {feedback:"inline"},
    queryKey: ["accounts-with-balance", page, pageSize, searchQuery],
    queryFn: async (): Promise<{
      data: AccountWithBalance[];
      totalCount: number;
    }> => {
      // hermes-parity:begin cashbook-list
      let query = supabase
        .from("accounts_with_balance" as any)
        .select("*", { count: "exact" })
        .eq("is_virtual", false); // sổ ảo chỉ chứa bút toán, không có két tiền
      if (!(await isDemoSession())) {
        query = (query as any).not("code", "ilike", "DEMO%");
      }

      if (searchQuery) {
        // search trên name + code
        query = query.or(
          `name.ilike.%${searchQuery}%,code.ilike.%${searchQuery}%`
        );
      }
      // hermes-parity:end cashbook-list

      const from = (page - 1) * pageSize;
      const to = from + pageSize - 1;

      const { data, error, count } = await query
        .order("created_at", { ascending: false })
        .range(from, to);

      if (error) {
        throw error;
      }

      if (!Array.isArray(data) || typeof count !== 'number' || !Number.isSafeInteger(count) || count<0) throw new Error('Invalid cashbook list response');
      const rows = data as any[];
      if (!rows.length) return { data: [], totalCount: count };

      // JS-merge owner profile (full_name) cho cột "Phụ trách".
      // hermes-parity:begin cashbook-list
      const userIds = Array.from(
        new Set(rows.map((r) => r.user_id).filter(Boolean))
      ) as string[];
      // Quyền xem số dư và quyền thao tác lấy cùng một lần, song song với tên.
      const [visibleById, { data: profiles, error: profilesError }] = await Promise.all([
        readBalanceVisibility(),
        userIds.length
          ? supabase.from("profiles").select("id, full_name").in("id", userIds)
          : { data: [], error: null },
      ]);
      if (profilesError) throw profilesError;
      if (!Array.isArray(profiles)) throw new TypeError('Chưa đọc được người phụ trách sổ quỹ.');
      const owners: ReadonlyArray<{ id: string; full_name: string | null }> = profiles;
      const ownerById = new Map(owners.map((p) => [p.id, p] as const));
      // hermes-parity:end cashbook-list

      // H3.4 — `accounts_with_balance` là view security_invoker, nên cột
      // current_amount của nó được tính DƯỚI QUYỀN NGƯỜI ĐỌC:
      //   current_amount = initial_amount + COALESCE(SUM(posting_lines…), 0)
      // RLS `finance_v2_posting_lines_select_custodian` chỉ mở posting lines
      // cho CUSTODIAN của chính sổ đó. Ai không phải CUSTODIAN đọc ra 0 dòng
      // ⇒ SUM = NULL ⇒ COALESCE = 0 ⇒ tồn quỹ hiện ra ĐÚNG BẰNG số dư đầu kỳ.
      // Đó là một con số SAI trông như số thật — cộng được vào tổng, in được
      // ra báo cáo. Hỏi server sổ nào thật sự đọc được rồi để TRỐNG phần còn
      // lại; `null` không cộng nhầm vào đâu được, `0` thì có.
      // hermes-parity:begin cashbook-list
      const mapped: AccountWithBalance[] = rows.map((r) => {
        const permissions = visibleById.get(r.id);
        const visible = permissions?.balance_visible === true;
        if (r.initial_amount == null || !Number.isFinite(Number(r.initial_amount)) || (visible && (r.current_amount == null || !Number.isFinite(Number(r.current_amount))))) throw new Error("Invalid cashbook balance values");
        return {
          ...r,
          initial_amount: financialReadNumber(r.initial_amount),
          current_amount: visible ? financialReadNumber(r.current_amount) : null,
          balance_visible: visible,
          can_manage: permissions?.can_manage === true,
          can_delete: permissions?.can_delete === true,
          owner_name: ownerById.get(r.user_id)?.full_name ?? null,
        };
      });
      // hermes-parity:end cashbook-list

      return { data: mapped, totalCount: count };
    },
  });
};

// --- Mutations ---

export const useCreateAccount = (options?: {silent?: boolean}) => {
  const qc = useQueryClient();
  const workflow=useRef(persistentFinancialWorkflow('cashbook-create',{scope:'actor'}));
  return useMutation({
    meta:{handlesFeedback:!!options?.silent},
    mutationFn: async (values: AccountFormValues) => {
      // Phiên đọc TRƯỚC khi ghi dấu: hết phiên thì chưa có gì được ghi, không để lại dấu (bản trước ném Error thường
      // bên trong vùng giữ dấu nên lần hết phiên để lại một dấu chưa rõ kết quả).
      const user = await getSessionUser();
      if (!user) throw { code: 'PGRST301', message: 'Not authenticated' };
      // Cách B (đợt 6): create_cashbook_v1 (production 25/11/2026) khoá công ty TRƯỚC khi tra mã; băm tên, số dư đầu, ngày
      // đầu kỳ, người phụ trách và công ty, KHÔNG băm mô tả, sổ mặc định và toà mặc định. Gửi lại cùng mã: cùng phần băm ⇒
      // trả sổ cũ; khác phần băm ⇒ 23505 (mã đã dùng = lần trước đã tạo).
      const print = {
        hashed: payloadFingerprint([values.name, values.initial_amount, values.initial_date, values.user_id || user.id]),
        rest: payloadFingerprint([values.description ?? null, values.is_default ?? false, values.quick_default_building_id ?? null]),
      };
      let resend = false;
      return workflow.current.run('new','tạo sổ quỹ',async progress => {
      // Canonical create_cashbook_v1 (parity: description/is_default/owner giữ
      // nguyên). KHÔNG còn fallback ghi thẳng bảng: Đợt 0 đã REVOKE
      // INSERT/UPDATE/DELETE trên `accounts` khỏi authenticated
      // (20260730102000_money_tables_revoke_dml.sql) vì đó là đường cho phép
      // client tự xoá lock_date và sửa initial_amount — tức tự đổi số dư sổ
      // quỹ mà không sinh một phiếu hay posting nào.
      const canonical = await supabase.rpc("create_cashbook_v1", {
        p_name: values.name,
        p_initial_amount: values.initial_amount,
        p_initial_date: values.initial_date,
        p_bank_name: rpcNullable<string>(null),
        p_account_number: rpcNullable<string>(null),
        p_quick_default_building_id: rpcNullable(values.quick_default_building_id ?? null),
        p_idempotency_key: progress.requestKey,
        p_description: values.description ?? undefined,
        p_is_default: values.is_default ?? false,
        p_owner_user_id: values.user_id || undefined,
      });
      if (!canonical.error) {
        const id = jsonProp(canonical.data, "cashbook_id");
        if (typeof id !== "string" || !id) throw new TypeError("Unconfirmed created cashbook");
        return {id};
      }
      if (resend && String(canonical.error.code ?? '') === '23505') {
        throw new FinancialAlreadyRecordedError('Sổ quỹ đã được tạo ở lần gửi trước (tên, số dư đầu, ngày đầu kỳ hoặc người phụ trách lúc đó khác). Mở danh sách sổ quỹ để kiểm tra trước khi tạo thêm.');
      }
      throw canonical.error;
    }, async () => {
      resend = true;
      return { outcome: 'not-written', serverDedupesRequestKey: true };
    }, undefined, {
      meta: print,
      priorMismatch: pending => pending.meta?.hashed === print.hashed && pending.meta?.rest !== print.rest
        ? `Lần tạo sổ quỹ ${values.name} trước (gửi lúc ${formatPendingTime(pending.startedAt)}) chưa rõ kết quả. Máy chủ trả lại đúng sổ của lần đó mà không xét mô tả, sổ mặc định và toà mặc định, nên giữ nguyên ba ô này như lần trước rồi bấm lại để đối chiếu; sửa sau trong màn sửa sổ.`
        : null,
    });
    },
    onError: (error:unknown) => { if (!options?.silent) notifyActionError(error, "Chưa tạo sổ quỹ."); },
    onSuccess: (_result, input) => {
      qc.invalidateQueries({ queryKey: ["accounts"] });
      qc.invalidateQueries({ queryKey: ["accounts-with-balance"] });
      if (!options?.silent) toast.success(`Đã tạo sổ quỹ ${input.name}.`);
    },
  });
};

export const useUpdateAccount = (options?: {silent?: boolean}) => {
  const qc = useQueryClient();
  return useMutation({
    meta:{handlesFeedback:!!options?.silent},
    // Đợt 8 (cách A, sát tiền vì đổi số dư đầu): update_cashbook_metadata_v1 (production 26/11/2026) chỉ nhận sổ chưa lưu
    // trữ, khoá công ty rồi ĐẶT giá trị tuyệt đối (tên, mô tả, số dư đầu, ngày đầu, toà mặc định, sổ mặc định, người phụ
    // trách); sổ đã chốt thì trigger chỉ cấm khi giá trị khác cũ. Chạy lại cùng nội dung cho cùng kết quả, không cộng dồn
    // ⇒ không giữ dấu «chờ đối chiếu»; chưa rõ thì báo và cho lưu lại.
    mutationFn: async (input: { id: string; values: AccountFormValues }) => {
      const { repeatableWrite } = await import('@/lib/recordWriteOutcome');
      await repeatableWrite('lưu thay đổi sổ quỹ', async () => {
        // Canonical update_cashbook_metadata_v1 — RPC lo phần "chỉ đổi user_id /
        // is_default khi form thực sự gửi". Không còn fallback ghi thẳng bảng
        // (xem ghi chú ở useCreateAccount).
        const canonical = await supabase.rpc("update_cashbook_metadata_v1", {
          p_cashbook_id: input.id,
          p_name: input.values.name,
          p_description: rpcNullable(input.values.description ?? null),
          p_initial_amount: input.values.initial_amount,
          p_initial_date: input.values.initial_date,
          p_quick_default_building_id: rpcNullable(input.values.quick_default_building_id ?? null),
          p_is_default: rpcNullable(input.values.is_default !== undefined ? input.values.is_default : null),
          p_owner_user_id: rpcNullable(input.values.user_id || null),
        });
        if (canonical.error) throw canonical.error;
        if (jsonProp(canonical.data, 'cashbook_id') !== input.id) throw new TypeError('Unconfirmed cashbook update');
      });
      // Dấu bản trước ở `cashbook-lifecycle` của đúng sổ này là của sửa sổ HOẶC của lưu trữ trước khi tách (đợt 5). Lần
      // sửa vừa xong chứng tỏ sổ chưa lưu trữ (hàm sửa từ chối sổ đã lưu trữ), tức lần lưu trữ cũ chưa ghi; lưu trữ tự
      // khoá sổ và đọc trạng thái nên gỡ dấu không làm lưu trữ sai. Sửa bị từ chối thì không tới đây: dấu giữ nguyên.
      try { const { forgetLegacyPending } = await import('@/lib/legacyPendingExit'); await forgetLegacyPending({ namespace: 'cashbook-lifecycle', businessKey: input.id }, { organizationId: 'actor-scope' }); }
      catch { /* Dấu bản trước không còn chặn sửa sổ; gỡ hỏng thì lần sửa sau gỡ lại. */ }
    },
    onError: (error:unknown) => { if (!options?.silent) notifyActionError(error, "Chưa lưu thay đổi sổ quỹ."); },
    onSuccess: (_result, input) => {
      qc.invalidateQueries({ queryKey: ["accounts"] });
      qc.invalidateQueries({ queryKey: ["accounts-with-balance"] });
      if (!options?.silent) toast.success(`Đã lưu thay đổi sổ quỹ ${input.values.name}.`);
    },
  });
};

/** Sổ đã lưu trữ chưa (`deleted_at`). Không đọc thấy sổ (quyền) trả `null`; đọc hỏng ném lỗi. */
async function readCashbookArchived(id: string): Promise<boolean | null> {
  const { data, error } = await supabase.from("accounts").select("id, deleted_at").eq("id", id).maybeSingle();
  if (error) throw error;
  const row = data as { id?: unknown; deleted_at?: unknown } | null;
  return row && row.id === id ? !!row.deleted_at : null;
}

export const useDeleteAccount = () => {
  const qc = useQueryClient();
  // Đợt 5: lưu trữ tách khỏi dấu chung `cashbook-lifecycle` của sửa sổ. Dấu bản trước ở đó (sửa sổ chưa rõ trước đợt 8,
  // hoặc lưu trữ trước đợt 5) vẫn chặn lưu trữ đúng sổ đó qua hộp cảnh báo; lưu trữ kẹt thì không còn chặn sửa sổ. Đợt 8:
  // sửa sổ không ghi dấu mới ở đó nữa, và một lần sửa thành công gỡ dấu bản trước của đúng sổ.
  const workflow=useRef(persistentFinancialWorkflow('cashbook-archive',{scope:'actor',legacy:'cashbook-lifecycle'}));
  return useMutation({
    mutationFn: async (id: string) => {
      // Cách C: archive_cashbook_v1 (production 25/11/2026) khoá sổ FOR UPDATE (chỉ sổ chưa lưu trữ) rồi mới xét; gửi lại
      // khi sổ đã lưu trữ chỉ ra lỗi «không tìm thấy». Đọc trạng thái sổ trước khi ghi dấu; lần bấm sau so lại.
      const before = await readCashbookArchived(id);
      return workflow.current.run(id,'xóa sổ quỹ',async () => {
      // Canonical archive_cashbook_v1 (từ chối nếu còn phiếu). Không còn
      // fallback ghi thẳng bảng (xem ghi chú ở useCreateAccount).
      const canonical = await supabase.rpc("archive_cashbook_v1", { p_cashbook_id: id });
      if (!canonical.error) {
        if (jsonProp(canonical.data, 'cashbook_id') !== id || jsonProp(canonical.data, 'archived') !== true) throw new TypeError('Unconfirmed cashbook archive');
        return;
      }
      throw canonical.error;
      }, async pending => {
        const archived = await readCashbookArchived(id);
        return transitionVerdict({
          pending, current: archived === null ? null : archived ? 'archived' : 'active', reached: archived === true, serverLocksFirst: true,
          onReached: () => ({ outcome: 'already-written', message: 'Sổ quỹ đã ở trạng thái lưu trữ (đã xoá khỏi danh sách). Không gửi lại yêu cầu xoá.', recordIds: [id] }),
          otherMessage: 'Sổ quỹ đã đổi trạng thái kể từ lần gửi trước. Không gửi lại; tải lại danh sách sổ quỹ để kiểm tra.', recordIds: [id],
        });
      }, undefined, before === null ? {} : { meta: beforeStateMeta(before ? 'archived' : 'active') });
    },
    onError: (error:unknown) => notifyActionError(error, "Chưa xóa sổ quỹ."),
    onSuccess: (_result, input) => {
      qc.invalidateQueries({ queryKey: ["accounts"] });
      qc.invalidateQueries({ queryKey: ["accounts-with-balance"] });
      toast.success("Đã xóa sổ quỹ.");
    },
  });
};

// ĐỢT 6 — ĐÃ XOÁ useLockAccount / useUnlockAccount.
//
// Khoá sổ không còn là một nút bấm một mình: nó là kết quả của nghi thức chốt &
// bàn giao hai bên (propose_cashbook_closing_v1 → confirm_cashbook_closing_v1,
// xem src/hooks/useCashbookClosing.ts), và ngày khoá hiệu lực đọc từ
// app_private.cashbook_closures chứ không từ accounts.lock_date.
//
// API mở khóa cũ vẫn bị thu quyền. Mở lại có lý do và lịch sử dùng riêng
// useReopenCashbook (useCashbookReopening.ts), chỉ chủ đúng tổ chức được phép.
