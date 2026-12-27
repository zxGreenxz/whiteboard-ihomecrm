import { interveneCommission } from './commissionIntervention';
import {FinancialWorkflowError} from '@/lib/financialWorkflow';
import {financialReadRows} from '@/lib/financialReadValidation';
// Ảnh chứng từ của phiếu và danh sách sổ mình giữ (Finance V2). Chi, Hoàn tác, Huỷ đi cửa chung ở src/hooks/thu-chi
// (25/12/2026). Không có đường lùi ghi thẳng bảng: RPC lỗi thì báo lỗi.

import { useCallback, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { voucherFailureMessage, voucherOutcomeUnknown } from "@/lib/voucherFeedback";
import { useAuth } from "@/hooks/useAuth";
import { isAbortError, UploadTimeoutError, UploadTooLargeError } from '@/lib/uploadDeadline';
import { uploadFileDetailed, deleteFile, sanitizeStorageFileName, uploadToStorageWithDeadline } from "@/lib/storage";
import type { UploadProgress } from "@/lib/storage/resilientUpload";
import { validateAttachmentFile } from "@/components/income-expenses/AttachmentUpload";
import { MAX_ATTACHMENT_BYTES, uploadToken } from "@/lib/evidenceUpload";
import { periodBlockMessage } from "@/lib/cashbookClosing";

// RPC v2 chưa có trong generated types cho tới lần regen sau forward-apply.
type RpcResult = { data: unknown; error: { code?: string; message?: string } | null };
const rpc = (fn: string, args?: Record<string, unknown>): PromiseLike<RpcResult> =>
  (supabase.rpc as unknown as (f: string, a?: Record<string, unknown>) => PromiseLike<RpcResult>)(fn, args);

/**
 * Upload chứng từ theo flow §6.3: intent (server cấp path) → upload storage →
 * finalize (server verify + FINALIZED). Trả evidence_id hoặc null nếu lỗi.
 * Dùng làm onUploadEvidence của IncomeExpensePostingDialog.
 */
export async function uploadFinanceEvidence(
  file: File,
  organizationId?: string | null,
): Promise<string | null> {
  // PHẢI truyền org của phiếu: server-default là membership đầu tiên của user —
  // user đa-org sẽ bị stamp sai tenant ⇒ posting từ chối "not FINALIZED in tenant".
  try {
  const intent = await rpc("create_finance_evidence_upload_intent_v2", {
    p_organization_id: organizationId ?? null,
  });
  if (intent.error) {
    toast.error(voucherFailureMessage(intent.error, `chuẩn bị tải chứng từ “${file.name}”`));
    return null;
  }
  const { evidence_id, bucket_id, object_name } = intent.data as {
    evidence_id: string; bucket_id: string; object_name: string;
  };
  if([evidence_id,bucket_id,object_name].some(value=>typeof value!=='string'||!value))throw new TypeError('Chưa đọc được yêu cầu tải chứng từ.');
  // Có hạn chờ: hàm này là đường lùi chạy trong bước "đang ghi ảnh" của hộp Thu/Chi,
  // lúc hộp KHOÁ không cho đóng — upload kẹt không hạn là khoá hộp tới khi tắt app.
  // Quá hạn thì `up.error` là UploadTimeoutError, đi chung nhánh báo lỗi bên dưới.
  const up = await uploadToStorageWithDeadline(bucket_id, object_name, file, {
    contentType: file.type || "application/octet-stream",
    upsert: false,
  });
  if (up.error) {
    toast.error(up.error instanceof UploadTimeoutError
      ? `Tải chứng từ “${file.name}” quá lâu. Chưa xác nhận tệp đã lưu. Giữ tệp và kiểm tra trạng thái chứng từ trước khi tải tiếp.`
      : voucherFailureMessage(up.error, `tải chứng từ “${file.name}”`));
    return null;
  }
  // storage-js tạo path từ đầu vào. Chỉ fullPath đến từ Key trong phản hồi máy chủ.
  if (up.data?.path !== object_name || up.data.fullPath !== bucket_id + '/' + object_name) {
    throw new TypeError('Chưa xác nhận đúng đường dẫn chứng từ.');
  }
  const fin = await rpc("finalize_finance_evidence_v2", { p_evidence_id: evidence_id });
  if (fin.error) {
    toast.error(voucherFailureMessage(fin.error, `xác nhận chứng từ “${file.name}”`));
    return null;
  }
  const receipt=fin.data as {evidence_id?:unknown;state?:unknown}|null;
  if(receipt?.evidence_id!==evidence_id || receipt.state!=='FINALIZED')throw new TypeError('Chưa xác nhận được chứng từ đã lưu hoàn tất.');
  return evidence_id;
  } catch (error) {
    toast.error(voucherFailureMessage(error, `tải chứng từ “${file.name}”`));
    return null;
  }
}

/**
 * 7ai: dùng LUÔN ảnh đã đính kèm trên phiếu làm chứng từ chi — không bắt tải lại.
 *
 * Ảnh đính kèm (`income_expenses.attachments`) và chứng từ (`finance_evidence_objects`)
 * là hai bản ghi khác nhau; RPC lập bản ghi chứng từ FINALIZED trỏ vào đúng file
 * đã có trong storage. Chỉ nhận file nằm trong attachments của chính phiếu đó.
 *
 * Không ném lỗi: chứng từ tự-nhận là tiện ích, hỏng thì người dùng vẫn tải tay.
 */
export async function adoptVoucherAttachmentsAsEvidence(
  voucherId: string,
): Promise<{ evidenceIds: string[]; skipped: { url: string; reason: string }[] }> {
  const { data, error } = await rpc("adopt_voucher_attachments_as_evidence_v2", {
    p_voucher: voucherId,
  });
  if (error) {
    console.warn("[financeV2] adopt_voucher_attachments_as_evidence_v2:", error.message);
    throw error;
  }
  const payload = data as {
    evidence_ids?: string[];
    skipped?: { url: string; reason: string }[];
  };
  return {
    evidenceIds: financialReadRows<string>(payload?.evidence_ids).map(id=>{if(typeof id!=='string' || !id)throw new TypeError('Chưa đọc được mã chứng từ của phiếu.');return id;}),
    skipped: financialReadRows<{url:string;reason:string}>(payload?.skipped).map(row=>{if(!row || typeof row.url!=='string' || typeof row.reason!=='string')throw new TypeError('Chưa đọc được các chứng từ bị bỏ qua.');return row;}),
  };
}

/** Binding sổ của CHÍNH actor (CUSTODIAN/KNOWER) — nguồn lọc selector §12.6. */
export function useMyCashbookAccessV2(options: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: ["my-cashbook-access-v2"],
    enabled: options.enabled ?? true,
    staleTime: 60_000,
    retry: false,
    queryFn: async () => {
      const { data, error } = await rpc("list_my_cashbook_access_v2");
      if (error) {
        console.warn("[financeV2] list_my_cashbook_access_v2:", error.message);
        throw error;
      }
      return financialReadRows(data as { cashbook_id: string; possession_kind: string }[] | null);
    },
  });
}

/** Sổ actor đang là CUSTODIAN — nguồn cho ô Sổ quỹ của Posting dialog (§12.6). */
export function useCustodianCashbooksV2(enabled: boolean) {
  return useQuery({
    queryKey: ["cashbooks-for-expense-v2"],
    enabled,
    staleTime: 60_000,
    retry: false,
    queryFn: async () => {
      const { data, error } = await rpc("list_cashbooks_for_expense_v2");
      if (error) {
        throw error;
      }
      return financialReadRows(data as { id: string; name: string }[] | null);
    },
  });
}

/** Kho ảnh đính kèm của phiếu thu chi — cũng là kho mà adopt nhận làm chứng từ (7ai). */
const POSTING_ATTACHMENT_BUCKET = "income-expense-attachments";

/** Một ảnh đã nằm trong kho ảnh đính kèm (chưa gắn phiếu) + số đo lần tải. */
export interface PostingUpload {
  url: string;
  /** Cỡ thật trong kho (sau nén). */
  size: number;
  /** Từ lúc bắt đầu nén tới khi máy chủ xác nhận (ms). */
  elapsedMs: number;
  attempts: number;
  /** Đúng tệp đã nằm trong kho (sau nén) — đường lùi tải lại tệp này, không tải ảnh gốc. */
  file: File;
}

export interface PostingUploadOptions {
  /** Huỷ thật (gỡ ảnh đang tải, đóng hộp): trả null, không báo lỗi. */
  signal?: AbortSignal;
  onProgress?: (progress: UploadProgress) => void;
}

/**
 * Tải MỘT file lên kho ảnh đính kèm, CHƯA gắn vào phiếu nào. Trả URL công khai
 * (có đuôi file ⇒ có thumbnail) kèm số đo, hoặc null khi file không hợp lệ / tải
 * hỏng (lý do đã được toast) / người dùng huỷ (không toast).
 *
 * Từ 03/10/2026 đi đường chịu mạng chập chờn (`resilient`): có %, mạng đứng thì
 * tự tải lại; ảnh chụp màn hình (bill) nén mạnh hơn (`evidence`); giới hạn 5 MB
 * tính SAU khi nén.
 */
async function uploadPostingAttachmentFile(
  file: File,
  userId: string,
  options: PostingUploadOptions = {},
): Promise<PostingUpload | null> {
  const invalid = validateAttachmentFile(file, { compressFirst: true });
  if (invalid) {
    toast.error(invalid);
    return null;
  }

  // Đuôi ngẫu nhiên: hộp tải song song nhiều ảnh, cùng mili-giây không được trùng khoá.
  const path = `${userId}/${Date.now()}-${uploadToken()}-${sanitizeStorageFileName(file.name)}`;
  const started = Date.now();

  // Bắt lỗi để BÁO, không để nuốt: giữ lại đối tượng lỗi rồi quyết định ở
  // ngoài khối catch (catch trả rỗng là mẫu bị gate error-swallow chặn).
  let url: string | null = null;
  let stored: { size: number; attempts: number; file: File } | null = null;
  let loiTai: unknown = null;
  try {
    const up = await uploadFileDetailed(POSTING_ATTACHMENT_BUCKET, path, file, {
      imagePolicy: 'evidence',
      maxBytes: MAX_ATTACHMENT_BYTES,
      resilient: { signal: options.signal, onProgress: options.onProgress },
    });
    url = up.url;
    stored = { size: up.size, attempts: up.stats?.attempts ?? 1, file: up.file ?? file };
  } catch (e) {
    loiTai = e;
  }
  if (url && stored) {
    const elapsedMs = Date.now() - started;
    // Số đo để soi trên máy thật (không ghi tên tệp).
    console.info(`[tai-anh] ${Math.round(file.size / 1024)} KB → ${Math.round(stored.size / 1024)} KB, ${elapsedMs} ms, ${stored.attempts} lần`);
    return { url, size: stored.size, elapsedMs, attempts: stored.attempts, file: stored.file };
  }
  if (isAbortError(loiTai)) return null; // người dùng gỡ ảnh / đóng hộp
  if (loiTai instanceof UploadTooLargeError) {
    toast.error(`“${file.name}” sau khi nén vẫn lớn hơn 5MB — chụp lại hoặc chọn tệp nhỏ hơn.`);
    return null;
  }
  // Ảnh chỉ mới TẢI LÊN KHO, chưa gắn vào phiếu nào: hết lượt tự tải lại thì lần
  // gửi dở đã được dọn, lần tải lại dùng tên file mới ⇒ tải lại an toàn. Câu chung
  // "không tải lại khi kết quả còn chưa rõ" dành cho giao dịch; áp vào đây thì
  // người chi kẹt, không có ảnh để chi.
  const quaHan = loiTai instanceof UploadTimeoutError ? loiTai
    : loiTai instanceof FinancialWorkflowError && loiTai.cause instanceof UploadTimeoutError ? loiTai.cause
    : null;
  // Nói đúng số giây đã chờ (cả các lần tự tải lại).
  const daCho = quaHan?.ms ? `quá ${Math.round(quaHan.ms / 1000)} giây` : 'quá lâu';
  // Không gọi tên nút: hàm này phục vụ cả hộp Thu/Chi ("Thêm chứng từ") lẫn màn thanh
  // lý hợp đồng ("Tải hoặc Dán Ảnh").
  toast.error(quaHan
    ? `Mạng chậm — ${daCho} chưa tải xong “${file.name}”. Ảnh chưa gắn vào phiếu — tải lại ảnh này.`
    : voucherFailureMessage(loiTai, `tải chứng từ “${file.name}”`));
  return null;
}

/** Xoá file vừa tải khi bước sau hỏng — không để lại rác trong kho. Lỗi thì bỏ qua. */
async function cleanupOrphanUpload(bucket: string, publicUrl: string): Promise<void> {
  try {
    const marker = `/object/public/${bucket}/`;
    const idx = publicUrl.indexOf(marker);
    if (idx === -1) return;
    await deleteFile(bucket, decodeURIComponent(publicUrl.slice(idx + marker.length)));
  } catch {
    // Rác một file không đáng để làm hỏng luồng chi tiền.
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Hộp Thu/Chi GOM thay đổi ảnh tới lúc xác nhận (E2, chủ chốt 25/09/2026).
//
// Bấm Huỷ bỏ thì phiếu không được đổi, nên không ghi ảnh lên phiếu ngay lúc dán:
//   dán/thêm  → chỉ tải lên kho, hộp thoại giữ URL trong danh sách chờ;
//   bấm X     → ảnh vừa thêm: xoá file luôn; ảnh cũ của phiếu: chỉ ẩn đi;
//   xác nhận  → MỘT lệnh annotate (thêm + gỡ) → adopt → rồi mới ghi sổ;
//   huỷ/đóng  → xoá đúng các file vừa tải trong lần mở này, phiếu không đổi.
// ─────────────────────────────────────────────────────────────────────────────

/** Thay đổi ảnh đã gom trong hộp Thu/Chi, chờ ghi lên phiếu. */
export interface PostingAttachmentChanges {
  /** Lý do do người thêm hoặc gỡ chứng từ hoa hồng nhập. */
  commissionReason?: string;
  /** Ảnh vừa tải lên kho trong lần mở hộp này. */
  add: string[];
  /** Ảnh đang có trên phiếu mà người dùng bấm X. */
  remove: string[];
}

/**
 * Kết quả ghi ảnh lên phiếu. Kiểu phẳng thay vì union: repo chạy `strict: false`
 * nên `if (res.ok)` không thu hẹp được union.
 */
export interface CommitPostingAttachmentsResult {
  /** Ảnh đã ghi, chỉ bước kiểm chứng từ chưa đọc được. Không xoá ảnh hay ghi sổ. */
  evidenceReadFailed?: boolean;
  ok: boolean;
  /** Toàn bộ chứng từ hợp lệ của phiếu sau khi ghi (rỗng khi `ok=false`). */
  evidenceIds: string[];
  skipped: { url: string; reason: string }[];
  /** Câu báo cho người dùng khi `ok=false`. */
  message: string | null;
  /** Hỏng vì kỳ đã đóng / tháng đã chốt — lỗi THẬT, không có đường lùi. */
  periodBlocked: boolean;
}

/**
 * GHI thay đổi ảnh đã gom lên phiếu — bước đầu của nút xác nhận, TRƯỚC lệnh ghi sổ.
 *
 * Thêm và gỡ đi chung MỘT lệnh `annotate_income_expense_v1` nên phiếu đổi trọn
 * gói hoặc không đổi gì. Sau đó adopt để chính các file trên phiếu thành chứng
 * từ FINALIZED. Thứ tự "ghi ảnh → adopt → ghi sổ" là bắt buộc: lệnh ghi sổ đòi
 * mã chứng từ (không nhận ảnh trong payload), mà adopt chỉ nhận file ĐANG nằm
 * trong `attachments` của phiếu.
 *
 * Không toast: hộp thoại quyết định câu báo và có đi đường lùi hay không.
 */
export async function commitPostingAttachmentChanges(
  voucherId: string,
  changes: PostingAttachmentChanges,
): Promise<CommitPostingAttachmentsResult> {
  let ann: { data?: unknown; error: { message?: string } | null };
  if (changes.commissionReason !== undefined) {
    try {
      const data = await interveneCommission(voucherId, 'ANNOTATE', changes.commissionReason, {
        add_attachments: changes.add, remove_attachments: changes.remove,
        idempotency_key: crypto.randomUUID(),
      });
      ann = { data, error: null };
    } catch (error) {
      if (voucherOutcomeUnknown(error)) throw error;
      return { ok: false, evidenceIds: [], skipped: [], message: voucherFailureMessage(error, 'thay đổi chứng từ hoa hồng'), periodBlocked: false };
    }
  } else {
    ann = await rpc("annotate_income_expense_v1", {
      p_voucher: voucherId, p_add_attachments: changes.add, p_remove_attachments: changes.remove,
    });
  }
  if (ann.error) {
    const blocked = periodBlockMessage(ann.error.message);
    return {
      ok: false,
      evidenceIds: [],
      skipped: [],
      message: blocked || voucherFailureMessage(ann.error, "lưu chứng từ lên phiếu"),
      periodBlocked: !!blocked,
    };
  }
  try {
    const adopted = await adoptVoucherAttachmentsAsEvidence(voucherId);
    return { ok: true, evidenceIds: adopted.evidenceIds, skipped: adopted.skipped, message: null, periodBlocked: false };
  } catch (error) {
    console.error("Evidence read failed after attachments were committed:", error);
    return { ok: true, evidenceIds: [], skipped: [], evidenceReadFailed: true, message: "Ảnh đã lưu trên phiếu nhưng chưa kiểm tra được chứng từ. Chưa ghi nhận thu/chi; hãy mở lại phiếu để kiểm tra.", periodBlocked: false };
  }
}

/**
 * Xoá khỏi kho các file đã tải trong một lần mở hộp Thu/Chi mà KHÔNG được ghi
 * lên phiếu (Huỷ bỏ, đóng hộp, gỡ ảnh vừa thêm, hoặc đã chuyển sang đường lùi).
 * Chỉ được gọi với URL do chính lần mở đó tải lên — ảnh có sẵn của phiếu không
 * bao giờ đi qua đây. Lỗi từng file thì bỏ qua (xem `cleanupOrphanUpload`).
 */
export async function discardPostingAttachmentUploads(urls: string[]): Promise<void> {
  await Promise.all(urls.map((u) => cleanupOrphanUpload(POSTING_ATTACHMENT_BUCKET, u)));
}

/**
 * Bộ ba cho hộp Thu/Chi: `upload` chỉ tải lên kho (thư mục theo tài khoản đang
 * đăng nhập), `commit` ghi thay đổi lên phiếu lúc xác nhận rồi làm mới danh sách
 * thu chi, `discard` xoá file vừa tải khi huỷ.
 */
export function usePostingAttachmentDraft() {
  const { data: authUser } = useAuth();
  const qc = useQueryClient();
  const userId = authUser?.id ?? "";

  const upload = useCallback(
    async (file: File, options?: PostingUploadOptions): Promise<PostingUpload | null> => {
      if (!userId) {
        toast.error("Chưa xác định được tài khoản đăng nhập — thử lại sau giây lát.");
        return null;
      }
      return uploadPostingAttachmentFile(file, userId, options);
    },
    [userId],
  );

  const commit = useCallback(
    async (voucherId: string, changes: PostingAttachmentChanges) => {
      const res = await commitPostingAttachmentChanges(voucherId, changes);
      if (res.ok) {
        // Ảnh đã nằm trên phiếu — dòng thu chi phải thấy ngay, kể cả khi lệnh ghi sổ sau đó lỗi.
        qc.invalidateQueries({ queryKey: ["commission-interventions"] });
        qc.invalidateQueries({ queryKey: ["income-expenses"] });
        qc.invalidateQueries({ queryKey: ["income-expense-batches"] });
        qc.invalidateQueries({ queryKey: ["income-expense"] });
        qc.invalidateQueries({ queryKey: ["voucher-with-batch"] });
      }
      return res;
    },
    [qc],
  );

  return useMemo(
    () => ({ upload, commit, discard: discardPostingAttachmentUploads }),
    [upload, commit],
  );
}
