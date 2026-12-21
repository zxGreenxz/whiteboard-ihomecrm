import { CommissionReasonField } from './CommissionReasonField';
import { isCommissionReasonValid, COMMISSION_REASON_MESSAGE, COMMISSION_EVIDENCE_ADD_REASON } from '@/lib/commissionAudit';
import { focusFirstError } from "@/lib/formErrors";
import { voucherOutcomeUnknown } from "@/lib/voucherFeedback";
import { ledgerAwareVoucherFailure } from "@/lib/profitLedger/voucherFailure";
import { FinancialWorkflowError } from "@/lib/financialWorkflowError";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Upload, X, FileText } from 'lucide-react';
import { toast } from 'sonner';
import {
  DIALOG_SCROLL_BODY,
  DIALOG_STICKY_FOOTER,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { useAuth } from '@/hooks/useAuth';
import { useProfile } from '@/hooks/useProfile';
import { createPostingConfirmationImage } from '@/lib/postingConfirmationImage';
import { CurrencyInput } from '@/components/ui/currency-input';
import { DateSegmentInput } from '@/components/ui/date-segment-input';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { StorageImage } from '@/components/ui/storage-image';
import { useClipboardImagePaste } from '@/hooks/useClipboardImagePaste';
import { cn, formatVND } from '@/lib/utils';
import { todayISO } from '@/lib/collect';
import {
  buildPostingEvidenceItems,
  countUsableEvidence,
  isPdfAttachment,
  pendingPreviewKey,
  type PostingEvidenceItem,
} from '@/lib/postingEvidenceItems';
import {
  buildIncomeExpensePostingSchema,
  type IncomeExpensePostingFormValues,
  type PostFinanceExecutionInput,
  type PostingSubjectKind,
} from '@/lib/incomeExpensePostingValidation';
import { usePostingAttachmentDraft } from '@/hooks/income-expenses/financeV2Mutations';
import { validateAttachmentFile } from '@/components/income-expenses/AttachmentUpload';
import { PARALLEL_UPLOADS } from '@/lib/evidenceUpload';
import { warmUploadConnection, type UploadPhase } from '@/lib/storage/resilientUpload';

/** Chế độ mở dialog (§12.3/§12.4). */
export type IncomeExpensePostingMode = 'POST_APPROVED' | 'APPROVE_AND_POST';

/** Sổ quỹ actor đang là CUSTODIAN — nguồn duy nhất cho ô "Sổ quỹ" (§12.6). */
export interface PostingCashbookOption {
  id: string;
  name: string;
  bankName?: string | null;
}

/** Tóm tắt phiếu/đối tượng để dựng tiêu đề + quy tắc số tiền/chứng từ. */
export interface PostingVoucherSummary {
  subjectKind: PostingSubjectKind;
  subjectId: string;
  isCommission?: boolean;
  /** Chọn cặp nhãn Chi/Thu. */
  type: 'INCOME' | 'EXPENSE';
  /** Tổng đã duyệt — số tiền read-only cho phiếu VOUCHER. */
  approvedTotal: number;
  /** Tên phiếu (hiển thị phụ, tùy chọn). */
  name?: string;
  code?: string;
  /**
   * MULTI_TRANCHE salary: số còn được phép chi (ceiling - đã chi). Chỉ dùng khi
   * subjectKind='SALARY_AUTHORIZATION'.
   */
  remainingAmount?: number;
  /**
   * Manual Thu/Chi bắt buộc >= 1 chứng từ (mặc định true). System writer đã có
   * SYSTEM_REFERENCE thì truyền false.
   */
  requiresEvidence?: boolean;
  /**
   * Sổ quỹ đang ghi trên phiếu — dùng để CHỌN SẴN ô "Sổ quỹ" khi mở hộp thoại.
   * Chỉ là gợi ý: người chi vẫn đổi được, và tiền đi theo sổ tại thời điểm bấm
   * lưu. Nếu sổ này không nằm trong `cashbookOptions` (actor không giữ sổ đó)
   * thì ô để trống — chọn sẵn một sổ không được phép chỉ dẫn tới 42501.
   */
  defaultCashbookId?: string | null;
  /**
   * Phiếu chi theo sổ tổng lợi nhuận: chỉ chi được từ ĐÚNG sổ ghi trên phiếu (máy chủ chặn sổ khác —
   * PROFIT_LEDGER_ACCOUNT_LOCKED). Màn gọi chỉ truyền sổ đó trong `cashbookOptions`; cờ này đổi câu gợi ý.
   */
  cashbookLocked?: boolean;
  /**
   * Ảnh đính kèm của phiếu (`income_expenses.attachments`) — TỪ 27/08/2026 đây
   * CHÍNH LÀ danh sách chứng từ của hộp thoại này.
   *
   * Chứng từ vẫn là bản ghi riêng trong `finance_evidence_objects` (server kiểm
   * FINALIZED theo tenant), nhưng nó trỏ vào đúng file đã đính kèm — một tấm
   * ảnh, một file trong kho. Ảnh đã dùng cho lần ghi sổ trước sẽ hiện mờ kèm lý
   * do, vì luật one-shot bắt mỗi lần ghi sổ phải có chứng từ riêng.
   */
  attachments?: string[] | null;
}

/** Capability server trả cho actor trên phiếu/sổ đang xét. */
export interface PostingCapability {
  isCustodian: boolean;
  canApprove: boolean;
  blockReason?: string | null;
}

export interface IncomeExpensePostingDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: IncomeExpensePostingMode;
  voucher: PostingVoucherSummary;
  capability: PostingCapability;
  /** Chỉ sổ actor đang là CUSTODIAN (§12.6). */
  cashbookOptions: PostingCashbookOption[];
  cashbookError?: boolean;
  onRetryCashbooks?: () => unknown;
  expectedExecutionRevision: number;
  expectedApprovalVersion: number;
  expectedPostingVersion: number;
  /** Idempotency key do server cấp; thiếu thì dialog tự sinh 1 lần mỗi lần mở. */
  idempotencyKey?: string;
  /**
   * Nối luồng upload chứng từ thật (create intent → upload → finalize) và trả
   * evidenceId đã finalize. Không truyền → placeholder chỉ dựng giao diện.
   */
  onUploadEvidence?: (file: File) => Promise<string | null>;
  /** Không gọi API trực tiếp — assemble input rồi trả về caller. */
  onSubmit: (input: PostFinanceExecutionInput) => void | Promise<void>;
  isSubmitting?: boolean;
  /**
   * 7ai: biến ảnh ĐÃ đính kèm trên phiếu thành chứng từ hợp lệ (không tải lại).
   * Gọi 1 lần khi mở hộp thoại nếu phiếu có ảnh và chưa chọn chứng từ nào —
   * nhờ vậy người chi bấm lưu được ngay, chỉ thêm ảnh khi cần bổ sung.
   */
  onAdoptAttachments?: (
    voucherId: string,
  ) => Promise<{ evidenceIds: string[]; skipped: { url: string; reason: string }[] }>;
  /**
   * Có truyền = chế độ ĐÍNH ẢNH LÊN PHIẾU (đường chính từ 27/08/2026): ảnh dán
   * vào hộp thoại là ảnh đính kèm của phiếu và chính nó thành chứng từ. Không
   * truyền thì rơi về `onUploadEvidence`, lúc đó ảnh chỉ nằm ở kho chứng từ và
   * KHÔNG hiện ở dòng thu chi.
   *
   * TỪ 25/09/2026 (E2) hộp thoại KHÔNG gọi hàm này nữa, chỉ dùng nó làm công tắc:
   * ảnh dán chỉ được tải lên kho và gom lại, bấm xác nhận mới ghi lên phiếu
   * (`usePostingAttachmentDraft`); bấm Huỷ bỏ / đóng hộp thì file vừa tải bị xoá
   * và phiếu giữ nguyên.
   */
  onAttachEvidence?: (file: File) => Promise<{
    url: string | null;
    evidenceIds: string[];
    skipped: { url: string; reason: string }[];
    attachedToVoucher: boolean;
  } | null>;
  /**
   * Có truyền = cho gỡ ảnh đang có trên phiếu. TỪ 25/09/2026 (E2) hộp thoại không
   * gọi hàm này nữa: bấm X chỉ ẩn ảnh, việc gỡ thật đi chung lệnh ghi ảnh lúc bấm
   * xác nhận (server chỉ cho người có quyền sửa thu chi gỡ).
   */
  onRemoveAttachment?: (
    url: string,
  ) => Promise<{ evidenceIds: string[]; skipped: { url: string; reason: string }[] } | null>;
}

/**
 * Bước ghi ảnh lên phiếu (annotate + adopt) KHOÁ hộp vì chưa rõ phiếu đã đổi hay
 * chưa — chủ chốt 30/09/2026: chờ tối đa 20 giây. Quá hạn ném lỗi "chưa xác nhận
 * kết quả" (outcome 'unknown'): nhánh catch sẵn có coi ảnh là có thể đã nằm trên
 * phiếu (không xoá khi đóng), báo lỗi và chặn chi tiếp cho tới khi mở lại phiếu.
 * Tiền chưa đi: lệnh ghi sổ chỉ chạy SAU bước này.
 */
const COMMIT_ATTACHMENTS_TIMEOUT_MS = 20_000;

/**
 * @param chuaGhiSo câu nói lệnh của hộp chưa được gửi, theo chế độ + loại phiếu
 *   ("Chưa gửi lệnh chi tiền", "Chưa gửi lệnh duyệt và thu"…).
 */
function withCommitDeadline<T>(commit: Promise<T>, chuaGhiSo: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new FinancialWorkflowError(
      // "Các hộp": hộp Duyệt vẫn mở dưới hộp này; mở lại chính hộp này vẫn chặn gửi
      // (reconcileRequired) vì ảnh chụp phiếu đã cũ — phải mở lại phiếu.
      `Mạng chậm — quá ${COMMIT_ATTACHMENTS_TIMEOUT_MS / 1000} giây chưa xác nhận đã ghi ảnh lên phiếu. ${chuaGhiSo}. Đóng các hộp đang mở, mở lại phiếu để xem ảnh đã lên phiếu chưa rồi làm lại.`,
      'unknown',
      [],
    )), COMMIT_ATTACHMENTS_TIMEOUT_MS);
  });
  return Promise.race([commit, deadline]).finally(() => clearTimeout(timer));
}

/** Sinh idempotency key khi server không cấp (chống double-post lúc retry UI). */
function genIdempotencyKey(): string {
  if (
    typeof crypto !== 'undefined' &&
    typeof crypto.randomUUID === 'function'
  ) {
    return crypto.randomUUID();
  }
  return `post-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function todayIso(): string {
  return todayISO();
}

/**
 * Ảnh đã chọn nhưng CHƯA nằm trong kho: đang tải, hoặc tải hỏng chờ "Thử lại".
 * Ô ảnh hiện NGAY lúc chọn (chủ chốt 03/10/2026), không đợi tải xong mới thấy.
 */
export interface PendingEvidenceUpload {
  id: string;
  name: string;
  loaded: number;
  total: number;
  /** Lần tải thứ mấy (đường tải tự tải lại khi mạng đứng). */
  attempt: number;
  phase: UploadPhase | 'queued' | 'failed';
}

/** Số đo một ảnh vừa tải xong — hiện dưới ô ảnh để thấy tải nhanh hay chậm. */
export interface EvidenceUploadStat {
  size: number;
  elapsedMs: number;
}

const PENDING_PREVIEW = pendingPreviewKey;

/** Ngắn để vừa MỘT dòng trong ô 80 px kể cả phông Safari (rộng hơn Chrome). */
function formatUploadStat(stat: EvidenceUploadStat): string {
  const kb = Math.max(1, Math.round(stat.size / 1024));
  const giay = (stat.elapsedMs / 1000).toLocaleString('vi-VN', { maximumFractionDigits: 1, minimumFractionDigits: 1 });
  return `${kb} KB · ${giay}s`;
}

function pendingLabel(upload: PendingEvidenceUpload): string {
  switch (upload.phase) {
    case 'failed':
      return 'Tải hỏng';
    case 'queued':
      return 'Chờ tải…';
    case 'waiting':
      return 'Đang lưu…';
    case 'retrying':
      return `Thử lại (${upload.attempt})`;
    case 'offline':
      return 'Chờ có mạng…';
    default:
      return `${pendingPercent(upload)}%`;
  }
}

function pendingPercent(upload: PendingEvidenceUpload): number {
  return upload.total > 0 ? Math.min(99, Math.round((upload.loaded / upload.total) * 100)) : 0;
}

/** Giới hạn số lệnh tải chạy cùng lúc trong một hộp. */
interface UploadSlots {
  active: number;
  queue: Array<() => void>;
}

function acquireSlot(slots: UploadSlots): Promise<void> {
  if (slots.active < PARALLEL_UPLOADS) {
    slots.active += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    slots.queue.push(() => {
      slots.active += 1;
      resolve();
    });
  });
}

function releaseSlot(slots: UploadSlots): void {
  slots.active = Math.max(0, slots.active - 1);
  slots.queue.shift()?.();
}

/**
 * Ô "Hình ảnh/chứng từ" — MỘT lưới ảnh duy nhất của phiếu.
 *
 * Trước 27/08/2026 chỗ này vẽ hai khối tách nhau: khối thumbnail "ảnh đính kèm
 * sẵn" (chỉ để xem) và một danh sách CHỮ "Chứng từ 1, Chứng từ 2" cho ảnh vừa
 * dán — vì ảnh vừa dán chỉ trả về `evidenceId` (uuid), component không có URL
 * nào để vẽ. Chủ báo đúng hai triệu chứng của kiến trúc đó: dán ảnh xong không
 * thấy ảnh thu nhỏ, và chi xong ảnh không hiện ở dòng thu chi.
 *
 * Giờ ảnh chứng từ CHÍNH LÀ ảnh đính kèm của phiếu, nên chỉ còn một danh sách.
 * Ảnh không dùng được cho lần ghi sổ này (vd đã dùng cho lần chi trước) vẫn hiện
 * nhưng mờ đi và nói rõ lý do — im lặng bỏ qua là cách chắc chắn làm người dùng
 * tưởng hệ thống nuốt mất ảnh.
 *
 * Từ 25/09/2026 (E2) ảnh vừa thêm / ảnh cũ vừa gỡ CHƯA ghi lên phiếu: chúng chỉ
 * được ghi khi bấm nút xác nhận, nên ô này nói rõ điều đó thay vì "đã đính".
 *
 * Từ 19/11/2026 hộp chốt chi lợi nhuận / lương điều hành của chủ dùng lại đúng ô này cho khối
 * "Duyệt và Chi" (ảnh chọn trước khi phiếu được lập — useDeferredPostingEvidence).
 */
export function PostingEvidenceUpload({
  items,
  onFiles,
  onRemove,
  canRemove,
  busy,
  adopting,
  disabled,
  fallbackCount,
  pendingChanges,
  confirmLabel,
  invalid,
  localPreviews,
  onLocalPreviewError,
  pendingUploads = [],
  onRetryPending,
  onRemovePending,
  uploadStats,
  onWarm,
  pendingLocked = disabled,
}: {
  items: PostingEvidenceItem[];
  onFiles: (files: FileList | File[] | null) => Promise<void>;
  /** Không truyền → không cho gỡ (vd hộp thoại mở cho subject không phải phiếu). */
  onRemove?: (url: string) => Promise<void>;
  /** Ảnh nào hiện nút X; không truyền = mọi ảnh (khi có `onRemove`). */
  canRemove?: (item: PostingEvidenceItem) => boolean;
  busy: boolean;
  adopting: boolean;
  disabled?: boolean;
  /** Số chứng từ chỉ nằm ở kho chứng từ, không đính được lên phiếu (đường lùi). */
  fallbackCount: number;
  /** Còn ảnh vừa thêm / vừa gỡ chưa ghi lên phiếu. */
  pendingChanges: boolean;
  /** Chữ trên nút xác nhận ("Chi", "Duyệt và Thu"…) — để câu nhắc nói đúng nút. */
  confirmLabel: string;
  invalid?: boolean;
  /** URL tạm `blob:` của ảnh vừa chọn, theo URL kho — ô ảnh vẽ ngay từ máy. */
  localPreviews?: Record<string, string>;
  /** Ảnh trên máy không vẽ được ⇒ bỏ URL tạm, ô ảnh quay về đọc từ kho. */
  onLocalPreviewError?: (url: string) => void;
  /** Ảnh đã chọn, chưa vào kho (đang tải / hỏng chờ thử lại). */
  pendingUploads?: PendingEvidenceUpload[];
  onRetryPending?: (id: string) => void;
  onRemovePending?: (id: string) => void;
  /** Số đo ảnh vừa tải, theo URL kho. */
  uploadStats?: Record<string, EvidenceUploadStat>;
  /** Chuẩn bị đường tải ngay khi người dùng chạm nút (trước khi kịp chọn ảnh). */
  onWarm?: () => void;
  /**
   * Khoá nút gỡ / Thử lại của ảnh CHƯA vào kho. Mặc định theo `disabled`; lúc chỉ đang
   * chờ ảnh (chưa ghi gì lên phiếu) vẫn cho gỡ ảnh hỏng hay tải lại.
   */
  pendingLocked?: boolean;
}) {
  const inputRef = useRef<HTMLInputElement>(null);

  const handleFiles = useCallback(
    async (files: FileList | File[] | null) => {
      await onFiles(files);
      if (inputRef.current) inputRef.current.value = '';
    },
    [onFiles],
  );

  // Ctrl+V dán ảnh ngay trong ô chứng từ (đối xứng AttachmentUpload lúc tạo phiếu).
  const pasteHandlers = useClipboardImagePaste({
    onFiles: handleFiles,
    enabled: !disabled && !busy,
    multiple: true,
  });

  const usable = countUsableEvidence(items);

  return (
    <div className="space-y-2" {...pasteHandlers}>
      <input
        ref={inputRef}
        type="file"
        accept="image/jpeg,image/png,application/pdf"
        multiple
        className="hidden"
        onChange={(e) => handleFiles(e.target.files)}
        disabled={disabled || busy}
      />
      <div className="flex items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled || busy}
          data-field-name="evidenceIds"
          aria-invalid={invalid}
          className={invalid ? "border-destructive" : undefined}
          onPointerDown={onWarm}
          onClick={() => {
            onWarm?.();
            inputRef.current?.click();
          }}
        >
          <Upload className="h-4 w-4 mr-1" />
          {busy ? 'Đang tải...' : 'Thêm chứng từ'}
        </Button>
        <span className="text-xs text-muted-foreground">
          hoặc đưa chuột vào đây rồi bấm Ctrl+V để dán ảnh
        </span>
      </div>

      {adopting && (
        <p className="text-xs text-muted-foreground">Đang kiểm ảnh của phiếu…</p>
      )}

      {(items.length > 0 || pendingUploads.length > 0) && (
        <div className="flex flex-wrap gap-2">
          {items.map((item) => (
            <div
              key={item.url}
              // Ô ảnh có thể vẽ từ URL tạm trên máy — URL kho nằm ở đây để tra.
              data-evidence-url={item.url}
              className={cn(
                'relative group h-20 w-20 overflow-hidden rounded-lg border bg-muted/40',
                !item.usable && 'opacity-40 grayscale',
              )}
              title={
                item.usable
                  ? item.addedNow
                    ? `Ảnh vừa thêm — sẽ đính lên phiếu khi bấm “${confirmLabel}”`
                    : 'Ảnh đính kèm của phiếu, dùng làm chứng từ'
                  : item.reasonText
              }
            >
              {isPdfAttachment(item.url) ? (
                <div className="flex h-full w-full items-center justify-center">
                  <FileText className="h-8 w-8 text-muted-foreground" />
                </div>
              ) : localPreviews?.[item.url] ? (
                <img
                  src={localPreviews[item.url]}
                  alt="Chứng từ"
                  className="h-full w-full object-cover"
                  onError={() => onLocalPreviewError?.(item.url)}
                />
              ) : (
                <StorageImage
                  value={item.url}
                  alt="Chứng từ"
                  className="h-full w-full object-cover"
                />
              )}
              {onRemove && !disabled && (canRemove ? canRemove(item) : true) && (
                <button
                  type="button"
                  className="absolute right-0.5 top-0.5 rounded-full bg-red-500 p-0.5 text-white opacity-0 transition-opacity group-hover:opacity-100"
                  onClick={() => onRemove(item.url)}
                  aria-label="Gỡ chứng từ"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
              {item.addedNow && uploadStats?.[item.url] && (
                <span
                  className="pointer-events-none absolute inset-x-0 bottom-0 truncate whitespace-nowrap bg-black/55 px-1 text-center text-[10px] leading-4 text-white tabular-nums"
                  title="Cỡ ảnh sau khi nén · thời gian tải"
                >
                  {formatUploadStat(uploadStats[item.url])}
                </span>
              )}
            </div>
          ))}
          {pendingUploads.map((upload) => {
            const preview = localPreviews?.[PENDING_PREVIEW(upload.id)];
            const failed = upload.phase === 'failed';
            const percent = pendingPercent(upload);
            return (
              <div
                key={upload.id}
                data-evidence-pending={upload.id}
                data-phase={upload.phase}
                className={cn(
                  'relative h-20 w-20 overflow-hidden rounded-lg border bg-muted/40',
                  failed && 'border-destructive',
                )}
                title={upload.name}
              >
                {preview ? (
                  <img
                    src={preview}
                    alt="Chứng từ đang tải"
                    className={cn('h-full w-full object-cover', failed && 'opacity-50')}
                    onError={() => onLocalPreviewError?.(PENDING_PREVIEW(upload.id))}
                  />
                ) : (
                  <div className="flex h-full w-full items-center justify-center">
                    <FileText className="h-8 w-8 text-muted-foreground" />
                  </div>
                )}
                {!failed && (
                  <div
                    role="progressbar"
                    aria-label={`Đang tải ${upload.name}`}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={percent}
                    className="absolute inset-x-0 top-0 h-1 bg-black/20"
                  >
                    <div className="h-full bg-primary transition-[width]" style={{ width: `${percent}%` }} />
                  </div>
                )}
                <span
                  className={cn(
                    'pointer-events-none absolute inset-x-0 bottom-0 truncate whitespace-nowrap px-1 text-center text-[10px] font-medium leading-4 text-white tabular-nums',
                    failed ? 'bg-destructive' : 'bg-black/60',
                  )}
                >
                  {pendingLabel(upload)}
                </span>
                {failed && onRetryPending && !pendingLocked && (
                  <button
                    type="button"
                    className="absolute inset-0 m-auto h-7 w-16 rounded bg-background/95 text-xs font-medium text-foreground shadow"
                    onClick={() => onRetryPending(upload.id)}
                    aria-label={`Thử lại ${upload.name}`}
                  >
                    Thử lại
                  </button>
                )}
                {onRemovePending && !pendingLocked && (
                  <button
                    type="button"
                    className="absolute right-0.5 top-1.5 rounded-full bg-red-500 p-0.5 text-white"
                    onClick={() => onRemovePending(upload.id)}
                    aria-label={`Gỡ ảnh ${upload.name}`}
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {items.some((i) => !i.usable) && (
        <p className="text-xs text-amber-700">
          {items.filter((i) => !i.usable).length} ảnh mờ:{' '}
          {items.find((i) => !i.usable)?.reasonText}. Hãy thêm ảnh mới cho lần này.
        </p>
      )}

      {items.length > 0 && (
        <p className="text-xs text-muted-foreground">
          {usable > 0
            ? `${usable} ảnh tính là chứng từ cho lần ghi sổ này — cũng chính là ảnh đính kèm của phiếu.`
            : 'Chưa có ảnh nào tính là chứng từ cho lần ghi sổ này.'}
        </p>
      )}

      {pendingChanges && (
        <p className="text-xs text-muted-foreground">
          Ảnh vừa thêm/gỡ chỉ ghi lên phiếu khi bấm “{confirmLabel}”. Bấm Huỷ bỏ thì
          phiếu giữ nguyên và ảnh vừa tải bị xoá.
        </p>
      )}

      {fallbackCount > 0 && (
        <p className="text-xs text-amber-700">
          {fallbackCount} chứng từ chỉ lưu ở kho chứng từ (không đính được lên
          phiếu) — sẽ không hiện ở dòng thu chi.
        </p>
      )}
    </div>
  );
}

/**
 * Posting dialog dùng chung (plan §12.3) cho page Thu Chi và Approval inbox.
 *
 * Chỉ ba trường người dùng nhập: Ngày Thu/Chi, Sổ quỹ, Hình ảnh/chứng từ. Số
 * tiền read-only = tổng đã duyệt, ngoại trừ MULTI_TRANCHE salary cho nhập tối đa
 * remaining. KHÔNG gọi API ghi sổ — assemble `PostFinanceExecutionInput` rồi
 * `onSubmit`. Riêng ảnh đi qua `usePostingAttachmentDraft` (tải lên kho, ghi lên
 * phiếu lúc xác nhận, xoá khi huỷ — E2). Tuyệt đối không có chữ "Nháp".
 */
export default function IncomeExpensePostingDialog({
  open,
  onOpenChange,
  mode,
  voucher,
  capability,
  cashbookOptions,
  cashbookError = false,
  onRetryCashbooks,
  expectedExecutionRevision,
  expectedApprovalVersion,
  expectedPostingVersion,
  idempotencyKey,
  onUploadEvidence,
  onSubmit,
  isSubmitting = false,
  onAdoptAttachments,
  onAttachEvidence,
  onRemoveAttachment,
}: IncomeExpensePostingDialogProps) {
  const isExpense = voucher.type === 'EXPENSE';
  const allowAmount = voucher.subjectKind === 'SALARY_AUTHORIZATION';
  const requireEvidence = voucher.requiresEvidence ?? true;

  // Tiêu đề: "Chi"/"Thu" theo loại phiếu; mode Duyệt-và-Chi/Thu thêm tiền tố.
  const baseWord = isExpense ? 'Chi' : 'Thu';
  const title = mode === 'APPROVE_AND_POST' ? `Duyệt và ${baseWord}` : baseWord;
  const dateLabel = isExpense ? 'Ngày Chi' : 'Ngày Thu';

  // Capability gate: POST cần CUSTODIAN; APPROVE_AND_POST cần cả hai (§12.4).
  const capabilityOk =
    mode === 'APPROVE_AND_POST'
      ? capability.canApprove && capability.isCustodian
      : capability.isCustodian;
  // Trong lúc chờ ảnh, quyền hoặc lịch sử duyệt của phiếu có thể thay đổi.
  const readySubject = useRef<string | null>(null);
  useLayoutEffect(() => {
    readySubject.current = open && capabilityOk && !cashbookError ? voucher.subjectId : null;
    return () => { readySubject.current = null; };
  }, [open, capabilityOk, cashbookError, voucher.subjectId]);

  const schema = useMemo(
    () =>
      buildIncomeExpensePostingSchema({
        requireEvidence,
        allowAmount,
        remainingAmount: voucher.remainingAmount,
      }),
    [requireEvidence, allowAmount, voucher.remainingAmount],
  );

  /**
   * Sổ chọn sẵn: ưu tiên sổ đang ghi trên phiếu (nếu actor thật sự giữ sổ đó),
   * sau đó mới tới quy tắc cũ "chỉ có đúng 1 sổ thì chọn luôn".
   * KHÔNG chọn sẵn sổ nằm ngoài quyền giữ sổ — server sẽ từ chối 42501.
   */
  const defaultCashbookId = voucher.defaultCashbookId ?? null;
  const cashbookOnVoucherAllowed =
    !!defaultCashbookId && cashbookOptions.some((c) => c.id === defaultCashbookId);
  const resolvedCashbookId = useMemo(() => {
    if (cashbookOnVoucherAllowed) return defaultCashbookId as string;
    if (cashbookOptions.length === 1) return cashbookOptions[0].id;
    return '';
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cashbookOnVoucherAllowed, defaultCashbookId, cashbookOptions]);

  const formRef = useRef<HTMLFormElement>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [commissionReason, setCommissionReason] = useState('');
  const [adoptError, setAdoptError] = useState(false);
  const [reconcileRequired, setReconcileRequired] = useState(false);
  const form = useForm<IncomeExpensePostingFormValues>({
    shouldFocusError: false,
    resolver: zodResolver(schema),
    defaultValues: {
      postedOn: todayIso(),
      cashbookId: resolvedCashbookId,
      evidenceIds: [],
      amount: allowAmount ? voucher.remainingAmount : undefined,
    },
  });

  // Idempotency key: dùng key server cấp; thiếu thì sinh 1 lần mỗi lần MỞ để
  // retry cùng phiên không tạo posting mới.
  const generatedKey = useMemo(
    () => idempotencyKey ?? genIdempotencyKey(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [idempotencyKey, open, voucher.subjectId, mode],
  );

  // Reset form khi mở lại (đổi phiếu/mode).
  useEffect(() => {
    if (!open) return;
    form.reset({
      postedOn: todayIso(),
      cashbookId: resolvedCashbookId,
      evidenceIds: [],
      amount: allowAmount ? voucher.remainingAmount : undefined,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, voucher.subjectId, mode]);

  /**
   * Danh sách sổ nạp BẤT ĐỒNG BỘ (query chỉ bật khi dialog mở) nên lúc reset ở
   * trên `cashbookOptions` thường còn rỗng ⇒ mọi giá trị chọn sẵn đều rơi mất.
   * Khi danh sách về, điền lại — nhưng CHỈ khi ô còn trống, để không bao giờ
   * đè lên sổ người dùng vừa tự chọn.
   */
  useEffect(() => {
    if (!open || !resolvedCashbookId) return;
    if (form.getValues('cashbookId')) return;
    form.setValue('cashbookId', resolvedCashbookId, { shouldValidate: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, resolvedCashbookId]);

  /**
   * ẢNH/CHỨNG TỪ GOM TỚI LÚC XÁC NHẬN (E2, chủ chốt 25/09/2026).
   *
   * Trước đây dán ảnh là ghi lên phiếu ngay, bấm X là gỡ khỏi phiếu ngay — bấm
   * Huỷ bỏ thì phiếu đã đổi. Giờ trong lúc hộp mở, phiếu KHÔNG bị đụng tới:
   *   - ảnh dán/chọn chỉ được tải lên kho (`stagedUrls`), hiện xem trước;
   *   - X trên ảnh vừa thêm xoá luôn file đó; X trên ảnh cũ chỉ ẩn nó (`removedUrls`);
   *   - bấm xác nhận: một lệnh ghi ảnh (thêm + gỡ) → adopt → rồi mới ghi sổ;
   *   - Huỷ bỏ / đóng hộp / unmount: xoá đúng các file tải lên trong lần mở này.
   */
  const isVoucher = voucher.subjectKind === 'VOUCHER';
  /** Ảnh mới gom lại rồi đính lên phiếu lúc xác nhận (đường chính, thay cho đính khi dán). */
  const stageUploads = isVoucher && !!onAttachEvidence;
  const { data: actor } = useAuth();
  const { data: profile } = useProfile();
  const [creatingConfirmation, setCreatingConfirmation] = useState(false);
  // Ô tick theo đúng ảnh của lần chọn này, từ mã tải tạm tới URL trong kho.
  const [confirmationKey, setConfirmationKey] = useState<string | null>(null);
  /** Cho gỡ ảnh đang có trên phiếu (gỡ thật lúc xác nhận). */
  const canRemoveExisting = isVoucher && !!onRemoveAttachment;
  const {
    upload: uploadDraft,
    commit: commitDraft,
    discard: discardDraft,
  } = usePostingAttachmentDraft();

  /**
   * 7ai: ảnh đã đính kèm trên phiếu ĐƯỢC DÙNG LUÔN làm chứng từ. Chạy 1 lần mỗi
   * lần mở, chỉ khi phiếu có ảnh và chưa có chứng từ nào được chọn — người chi
   * mở lên là bấm lưu được ngay, muốn bổ sung thì thêm ảnh mới.
   */
  const attachments = useMemo(
    () => voucher.attachments ?? [],
    [voucher.attachments],
  );
  const [adoptedIds, setAdoptedIds] = useState<string[]>([]);
  const [adoptSkipped, setAdoptSkipped] = useState<
    { url: string; reason: string }[]
  >([]);
  const [adopting, setAdopting] = useState(false);
  /** Ảnh vừa tải lên kho trong lần mở này, CHƯA nằm trên phiếu. Huỷ/đóng hộp ⇒ xoá file. */
  const [stagedUrls, setStagedUrls] = useState<string[]>([]);
  /** Ảnh đang có trên phiếu mà người dùng bấm X — CHƯA gỡ khỏi phiếu. */
  const [removedUrls, setRemovedUrls] = useState<string[]>([]);
  /**
   * Thay đổi ảnh ĐÃ ghi lên phiếu ở một lần xác nhận trước trong lần mở này (ghi
   * ảnh xong nhưng lệnh ghi sổ lỗi). `voucher.attachments` là ảnh chụp lúc mở nên
   * không tự cập nhật — giữ ở đây để danh sách hiển thị đúng phiếu hiện tại.
   */
  const [appliedAdds, setAppliedAdds] = useState<string[]>([]);
  const [appliedRemovals, setAppliedRemovals] = useState<string[]>([]);
  /** Chứng từ đi ĐƯỜNG LÙI: có trong kho chứng từ nhưng không đính được lên phiếu. */
  const [fallbackIds, setFallbackIds] = useState<string[]>([]);
  /** Đường cũ (không gom ảnh — subject không phải phiếu): tải lần lượt, khoá nút thêm. */
  const [legacyUploading, setLegacyUploading] = useState(false);
  /**
   * Ảnh đã chọn mà chưa vào kho (03/10/2026): ô ảnh hiện ngay kèm %, tải tối đa
   * PARALLEL_UPLOADS tấm cùng lúc, hỏng thì giữ tệp để "Thử lại" — không bắt chọn
   * lại ảnh. Ref là bản mới nhất cho việc bất đồng bộ (bấm xác nhận khi đang tải).
   */
  const [pendingUploads, setPendingUploadsState] = useState<PendingEvidenceUpload[]>([]);
  const pendingUploadsRef = useRef<PendingEvidenceUpload[]>([]);
  const setPendingUploads = useCallback(
    (update: (prev: PendingEvidenceUpload[]) => PendingEvidenceUpload[]) => {
      const next = update(pendingUploadsRef.current);
      pendingUploadsRef.current = next;
      setPendingUploadsState(next);
    },
    [],
  );
  /** Tệp gốc của ảnh chưa vào kho — giữ để tải lại khi hỏng. */
  const pendingFilesRef = useRef(new Map<string, File>());
  /** Lệnh tải đang chạy: huỷ thật được, và nút xác nhận chờ được tới khi xong. */
  const inFlightRef = useRef(new Map<string, { controller: AbortController; done: Promise<void> }>());
  /**
   * Đánh thức vòng "chờ ảnh tải xong" mỗi khi danh sách lệnh đang chạy đổi (gỡ ảnh,
   * đóng hộp): không phụ thuộc lệnh tải đã huỷ kịp dừng hay chưa.
   */
  const inFlightWaitersRef = useRef(new Set<() => void>());
  const notifyInFlightChange = useCallback(() => {
    const waiters = [...inFlightWaitersRef.current];
    inFlightWaitersRef.current.clear();
    for (const wake of waiters) wake();
  }, []);
  const slotsRef = useRef<UploadSlots>({ active: 0, queue: [] });
  const pendingSeqRef = useRef(0);
  const [uploadStats, setUploadStats] = useState<Record<string, EvidenceUploadStat>>({});
  /** Đã bấm xác nhận trong lúc ảnh còn đang tải — chờ ảnh xong rồi tự đi tiếp. */
  const [waitingUploads, setWaitingUploads] = useState(false);
  /**
   * Trong lúc chờ ảnh mà người dùng gỡ một ảnh đang tải: KHÔNG tự chi tiếp bằng phần
   * ảnh còn lại — lệnh tiền phải theo đúng bộ ảnh lúc bấm (re-review PR #117).
   */
  const waitingRef = useRef(false);
  const removedWhileWaitingRef = useRef(false);
  /** Đang ghi ảnh lên phiếu (bước đầu của xác nhận) — khoá Huỷ bỏ/đóng hộp. */
  const [committing, setCommitting] = useState(false);

  /**
   * Việc bất đồng bộ + dọn dẹp cần giá trị MỚI NHẤT, closure của render cũ không
   * có. `sessionRef` tăng mỗi lần mở/đóng: kết quả về muộn của lần mở cũ tự dọn
   * thay vì chen vào lần mở mới.
   */
  const sessionRef = useRef(0);
  const stagedRef = useRef<string[]>([]);
  /** File gốc của ảnh đang chờ — cần khi phải đi đường lùi (tải lại vào kho chứng từ). */
  const stagedFilesRef = useRef(new Map<string, File>());
  const committingRef = useRef(false);

  const setStaged = useCallback((next: string[]) => {
    stagedRef.current = next;
    setStagedUrls(next);
  }, []);

  /**
   * Ô ảnh của file tải lên trong lần mở này vẽ thẳng từ file trên máy (URL tạm
   * `blob:`), không phải ký URL rồi tải ngược cả ảnh từ kho về mới thấy (chủ chốt
   * 30/09/2026). Chỉ để xem — thứ ghi lên phiếu vẫn là URL kho. Hết lần mở thì thu
   * hồi hết. Trình duyệt không có `createObjectURL` hoặc không vẽ được file ⇒ ô ảnh
   * đọc từ kho như cũ.
   */
  const [localPreviews, setLocalPreviews] = useState<Record<string, string>>({});
  const localPreviewsRef = useRef(new Map<string, string>());
  const addLocalPreview = useCallback((url: string, file: File) => {
    if (!file.type.startsWith('image/') || typeof URL.createObjectURL !== 'function') return;
    let blobUrl: string;
    try {
      blobUrl = URL.createObjectURL(file);
    } catch {
      // Chỉ là ảnh xem trước: không tạo được URL tạm thì ô ảnh đọc từ kho như cũ — không
      // được làm hỏng việc đưa ảnh vừa tải vào danh sách chờ.
      return;
    }
    localPreviewsRef.current.set(url, blobUrl);
    setLocalPreviews(Object.fromEntries(localPreviewsRef.current));
  }, []);
  /** Ảnh tải xong: ô xem trước của ảnh đang tải chuyển sang URL kho, không vẽ lại. */
  const movePreview = useCallback((from: string, to: string) => {
    const previews = localPreviewsRef.current;
    const blobUrl = previews.get(from);
    if (!blobUrl) return;
    previews.delete(from);
    previews.set(to, blobUrl);
    setLocalPreviews(Object.fromEntries(previews));
  }, []);
  /** Không truyền `urls` ⇒ thu hồi tất cả. */
  const dropLocalPreviews = useCallback((urls?: string[]) => {
    const previews = localPreviewsRef.current;
    for (const url of urls ?? [...previews.keys()]) {
      const blobUrl = previews.get(url);
      if (!blobUrl) continue;
      previews.delete(url);
      URL.revokeObjectURL(blobUrl);
    }
    setLocalPreviews(Object.fromEntries(previews));
  }, []);

  /**
   * Xoá khỏi kho mọi file tải lên trong lần mở này mà chưa ghi lên phiếu. Đang
   * ghi ảnh dở dang thì KHÔNG xoá ở đây — file có thể vừa nằm trên phiếu; bước
   * ghi tự dọn nếu nó hỏng (xem `applyAttachmentChanges`).
   */
  const discardStaged = useCallback(() => {
    const urls = stagedRef.current;
    stagedRef.current = [];
    stagedFilesRef.current.clear();
    if (committingRef.current || urls.length === 0) return;
    void discardDraft(urls);
  }, [discardDraft]);

  /** Huỷ THẬT mọi lệnh tải đang chạy và bỏ các ô ảnh chưa vào kho. */
  const abortPendingUploads = useCallback(() => {
    for (const { controller } of inFlightRef.current.values()) controller.abort();
    inFlightRef.current.clear();
    pendingFilesRef.current.clear();
    setPendingUploads(() => []);
    notifyInFlightChange();
  }, [setPendingUploads, notifyInFlightChange]);

  // Một lần mở = một phiếu + một chế độ. Hết lần mở (đóng hộp, đổi phiếu, unmount)
  // mà chưa xác nhận ⇒ file vừa tải thành rác: xoá. Phiếu không bị đụng tới.
  useEffect(() => {
    if (!open) return;
    sessionRef.current += 1;
    setCommissionReason('');
    // Mở hộp là sắp chọn ảnh: chuẩn bị phiên + kết nối ngay từ bây giờ.
    warmUploadConnection();
    return () => {
      sessionRef.current += 1;
      abortPendingUploads();
      discardStaged();
      dropLocalPreviews();
      setUploadStats({});
      setStagedUrls([]);
      setRemovedUrls([]);
      setAppliedAdds([]);
      setAppliedRemovals([]);
      setConfirmationKey(null);
      setCreatingConfirmation(false);
    };
  }, [open, voucher.subjectId, mode, discardStaged, dropLocalPreviews, abortPendingUploads]);

  useEffect(() => {
    if (!open) {
      setAdoptedIds([]);
      setAdoptSkipped([]);
      setStagedUrls([]);
      setRemovedUrls([]);
      setAppliedAdds([]);
      setAppliedRemovals([]);
      setFallbackIds([]);
      setLegacyUploading(false);
      setWaitingUploads(false);
      setCommitting(false);
      return;
    }
    if (attachments.length === 0 || !onAdoptAttachments) return;
    if ((form.getValues('evidenceIds') ?? []).length > 0) return;

    let cancelled = false;
    setAdopting(true);
    setAdoptError(false);
    onAdoptAttachments(voucher.subjectId)
      .then((res) => {
        if (cancelled) return;
        setAdoptedIds(res.evidenceIds);
        setAdoptSkipped(res.skipped ?? []);
      })
      .catch(() => { if (!cancelled) setAdoptError(true); })
      .finally(() => {
        if (!cancelled) setAdopting(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, voucher.subjectId, mode, attachments.length]);

  /** Danh sách đang hiện = ảnh của phiếu (trừ ảnh đã/đang gỡ) + ảnh vừa thêm chờ ghi. */
  const evidenceItems = useMemo(
    () =>
      buildPostingEvidenceItems({
        attachments: [...attachments, ...appliedAdds].filter(
          (u) => !removedUrls.includes(u) && !appliedRemovals.includes(u),
        ),
        sessionUploaded: stagedUrls,
        skipped: adoptSkipped,
      }),
    [attachments, appliedAdds, removedUrls, appliedRemovals, stagedUrls, adoptSkipped],
  );

  /**
   * Ảnh đang tải / tải hỏng cũng là thay đổi chờ ghi: bấm xác nhận sẽ chờ ảnh đang tải,
   * còn ảnh hỏng thì dừng và nói rõ (xem `submit`).
   */
  const hasPendingAttachmentChanges =
    stagedUrls.length > 0 || removedUrls.length > 0 || pendingUploads.length > 0;
  /** Phiếu hoa hồng chỉ hỏi lý do khi gỡ ảnh cũ; chỉ thêm ảnh dùng câu cố định (xem `COMMISSION_EVIDENCE_ADD_REASON`). */
  const commissionReasonRequired = !!voucher.isCommission && removedUrls.length > 0;

  /**
   * `evidenceIds` của form LUÔN được suy ra, không bao giờ sửa tay. Không còn thay
   * đổi ảnh chờ ghi: đúng mã chứng từ server đã nhận (adopt) + chứng từ đi đường
   * lùi. Còn thay đổi chờ ghi: mã thật chỉ có sau khi xác nhận ghi ảnh lên phiếu,
   * nên tạm đếm theo danh sách đang hiện (ảnh dùng được + ảnh vừa thêm) — chỉ để
   * kiểm "ít nhất một chứng từ"; lúc gửi luôn dùng mã thật (xem `submit`).
   */
  const plannedEvidence = useMemo(
    () =>
      hasPendingAttachmentChanges
        ? [
            ...evidenceItems.filter((i) => i.usable).map((i) => `cho-ghi:${i.url}`),
            // Ảnh đang tải và ảnh tải hỏng tính tạm: bấm xác nhận khi đó ra đúng câu báo
            // ("đang chờ ảnh" / "còn ảnh chưa tải được"), không phải "thiếu chứng từ".
            ...pendingUploads.map((u) => `dang-tai:${u.id}`),
            ...fallbackIds,
          ]
        : [...adoptedIds, ...fallbackIds],
    [hasPendingAttachmentChanges, evidenceItems, pendingUploads, adoptedIds, fallbackIds],
  );

  useEffect(() => {
    const next = plannedEvidence;
    const current = form.getValues('evidenceIds') ?? [];
    if (current.length === next.length && current.every((v, i) => v === next[i])) return;
    form.setValue('evidenceIds', next, { shouldValidate: next.length > 0 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plannedEvidence]);

  /**
   * Tải (hoặc tải lại) một ảnh đã chọn. Chỉ tải lên kho — phiếu chưa đổi gì cho
   * tới khi bấm xác nhận. Xong thì ảnh chuyển sang danh sách chờ ghi (`stagedUrls`).
   */
  const startUpload = useCallback(
    (id: string) => {
      const file = pendingFilesRef.current.get(id);
      if (!file) return;
      const session = sessionRef.current;
      const controller = new AbortController();
      const patch = (next: Partial<PendingEvidenceUpload>) =>
        setPendingUploads((prev) => prev.map((u) => (u.id === id ? { ...u, ...next } : u)));
      patch({ phase: 'queued', loaded: 0, attempt: 1 });
      const live = () => sessionRef.current === session && !controller.signal.aborted;
      const done = (async () => {
        await acquireSlot(slotsRef.current);
        try {
          if (!live()) return;
          patch({ phase: 'sending' });
          const res = await uploadDraft(file, {
            signal: controller.signal,
            onProgress: (p) => {
              if (live()) patch({ phase: p.phase, loaded: p.loaded, total: p.total, attempt: p.attempt });
            },
          });
          if (!live()) {
            // Hộp đã đóng / ảnh đã bị gỡ trong lúc tải: file này không thuộc lần mở nào.
            if (res) void discardDraft([res.url]);
            return;
          }
          if (!res) {
            patch({ phase: 'failed' }); // lý do đã được toast; tệp còn giữ để thử lại
            return;
          }
          pendingFilesRef.current.delete(id);
          setPendingUploads((prev) => prev.filter((u) => u.id !== id));
          // Giữ bản ĐÃ NÉN: đường lùi (kho chứng từ riêng) tải lại tệp này lúc hộp đang
          // khoá — tải ảnh gốc (tới 25 MB) ở đó là khoá hộp hàng phút.
          stagedFilesRef.current.set(res.url, res.file);
          setStaged([...stagedRef.current, res.url]);
          setConfirmationKey(key => key === id ? res.url : key);
          movePreview(PENDING_PREVIEW(id), res.url);
          setUploadStats((prev) => ({ ...prev, [res.url]: { size: res.size, elapsedMs: res.elapsedMs } }));
        } finally {
          releaseSlot(slotsRef.current);
          if (inFlightRef.current.get(id)?.controller === controller) inFlightRef.current.delete(id);
          notifyInFlightChange();
        }
      })();
      inFlightRef.current.set(id, { controller, done });
    },
    [uploadDraft, discardDraft, setStaged, setPendingUploads, movePreview, notifyInFlightChange],
  );

  const handlePendingRemove = useCallback(
    (id: string) => {
      if (waitingRef.current) removedWhileWaitingRef.current = true;
      inFlightRef.current.get(id)?.controller.abort();
      inFlightRef.current.delete(id);
      pendingFilesRef.current.delete(id);
      dropLocalPreviews([PENDING_PREVIEW(id)]);
      setPendingUploads((prev) => prev.filter((u) => u.id !== id));
      notifyInFlightChange();
    },
    [dropLocalPreviews, setPendingUploads, notifyInFlightChange],
  );

  const stageEvidenceFile = useCallback((file: File) => {
    const invalid = validateAttachmentFile(file, { compressFirst: true });
    if (invalid) {
      toast.error(`“${file.name}”: ${invalid}`);
      return null;
    }
    pendingSeqRef.current += 1;
    const id = `u${pendingSeqRef.current}`;
    pendingFilesRef.current.set(id, file);
    addLocalPreview(PENDING_PREVIEW(id), file);
    setPendingUploads(prev => [...prev, { id, name: file.name, loaded: 0, total: file.size, attempt: 1, phase: 'queued' }]);
    startUpload(id);
    return id;
  }, [addLocalPreview, setPendingUploads, startUpload]);

  const handleEvidenceFiles = useCallback(
    async (files: FileList | File[] | null) => {
      const list = files ? Array.from(files as ArrayLike<File>) : [];
      if (list.length === 0) return;
      warmUploadConnection();
      if (stageUploads) {
        for (const file of list) stageEvidenceFile(file);
        return;
      }
      if (!onUploadEvidence) return;
      const session = sessionRef.current;
      setLegacyUploading(true);
      try {
        for (const file of list) {
          const id = await onUploadEvidence(file);
          if (sessionRef.current !== session) return;
          if (id) setFallbackIds((prev) => [...prev, id]);
        }
      } finally {
        if (sessionRef.current === session) setLegacyUploading(false);
      }
    },
    [stageUploads, onUploadEvidence, stageEvidenceFile],
  );

  const handleEvidenceRemove = useCallback(
    async (url: string) => {
      if (stagedRef.current.includes(url)) {
        // Ảnh vừa thêm trong lần mở này, chưa từng nằm trên phiếu: xoá file luôn.
        setStaged(stagedRef.current.filter((u) => u !== url));
        stagedFilesRef.current.delete(url);
        dropLocalPreviews([url]);
        await discardDraft([url]);
        return;
      }
      if (!canRemoveExisting) return;
      // Ảnh đang có trên phiếu: chỉ ẩn đi, KHÔNG xoá file — gỡ thật lúc xác nhận.
      setRemovedUrls((prev) => (prev.includes(url) ? prev : [...prev, url]));
    },
    [canRemoveExisting, discardDraft, setStaged, dropLocalPreviews],
  );

  const canRemoveItem = useCallback(
    (item: PostingEvidenceItem) => item.addedNow || canRemoveExisting,
    [canRemoveExisting],
  );

  const confirmationSelected = confirmationKey !== null && (
    pendingUploads.some(upload => upload.id === confirmationKey) || stagedUrls.includes(confirmationKey)
  );
  const showConfirmation = stageUploads && mode === 'APPROVE_AND_POST' && voucher.type === 'EXPENSE'
    && (confirmationSelected || (pendingUploads.length === 0 && countUsableEvidence(evidenceItems) === 0 && fallbackIds.length === 0));

  const toggleConfirmation = async (checked: boolean) => {
    if (!checked && confirmationKey) {
      if (stagedRef.current.includes(confirmationKey)) await handleEvidenceRemove(confirmationKey);
      else handlePendingRemove(confirmationKey);
      return;
    }
    if (!checked || !actor || creatingConfirmation || confirmationSelected) return;
    const session = sessionRef.current;
    setCreatingConfirmation(true);
    try {
      const profileName = profile?.id === actor.id ? profile.full_name?.trim() : '';
      const file = await createPostingConfirmationImage({
        actorId: actor.id, actorName: profileName || actor.email || actor.phone || actor.id,
        voucherId: voucher.subjectId, voucherCode: voucher.code, amount: voucher.approvedTotal,
      });
      if (sessionRef.current === session) setConfirmationKey(stageEvidenceFile(file));
    } catch (error) {
      if (sessionRef.current === session) toast.error(error instanceof Error ? error.message : 'Không tạo được ảnh xác nhận.');
    } finally {
      if (sessionRef.current === session) setCreatingConfirmation(false);
    }
  };

  /**
   * ĐƯỜNG LÙI (giữ tinh thần 27/08/2026): server không cho đính ảnh lên phiếu (vd
   * thủ quỹ giữ sổ khác sổ ghi trên phiếu, không phải người lập) — thà ảnh không
   * hiện ở dòng thu chi còn hơn chặn người ta chi tiền. Ảnh vừa thêm đi kho chứng
   * từ riêng; bản trong kho ảnh đính kèm bị xoá cho khỏi rác.
   */
  const fallbackToEvidenceStore = async (
    urls: string[],
    reason: string,
    session: number,
  ): Promise<string[] | null> => {
    if (!onUploadEvidence) {
      toast.error(reason);
      return null;
    }
    const ids: string[] = [];
    const moved: string[] = [];
    for (const url of urls) {
      const file = stagedFilesRef.current.get(url);
      const id = file ? await onUploadEvidence(file) : null;
      if (!id) break; // uploadFinanceEvidence đã báo lý do
      ids.push(id);
      moved.push(url);
    }
    if (sessionRef.current !== session) {
      void discardDraft(urls);
      return null;
    }
    if (moved.length > 0) {
      setStaged(stagedRef.current.filter((u) => !moved.includes(u)));
      for (const u of moved) stagedFilesRef.current.delete(u);
      dropLocalPreviews(moved);
      void discardDraft(moved);
      setFallbackIds((prev) => [...prev, ...ids]);
    }
    if (moved.length < urls.length) return null;
    toast.warning(
      'Ảnh đã lưu làm chứng từ, nhưng chưa đính được lên phiếu (thiếu quyền sửa) — nó sẽ không hiện ở dòng thu chi.',
    );
    return [...adoptedIds, ...fallbackIds, ...ids];
  };

  /**
   * Bước đầu của nút xác nhận: ghi thay đổi ảnh đã gom lên phiếu rồi lấy mã
   * chứng từ thật cho lệnh ghi sổ. Trả null khi phải dừng (lỗi đã được báo).
   *
   * Phải ghi ảnh TRƯỚC lệnh ghi sổ: lệnh đó đòi mã chứng từ, mà chứng từ chỉ lập
   * được từ file đang nằm trên phiếu. Hệ quả chấp nhận: ghi ảnh xong mà ghi sổ lỗi
   * thì ảnh đã ở trên phiếu (người dùng đã bấm xác nhận) — chúng chuyển sang
   * `applied*` và không bị xoá khi đóng hộp.
   */
  const applyAttachmentChanges = async (): Promise<string[] | null> => {
    const add = [...stagedRef.current];
    const remove = [...removedUrls];
    const session = sessionRef.current;
    committingRef.current = true;
    setCommitting(true);
    try {
      // Lệnh duyệt/ghi sổ của hộp này chỉ gửi SAU bước này ⇒ quá hạn ở đây thì chắc chắn
      // hộp CHƯA GỬI lệnh đó. Không khẳng định trạng thái phiếu trên máy chủ: người khác
      // có thể vừa duyệt song song.
      const lenh = mode === 'APPROVE_AND_POST'
        ? `duyệt và ${isExpense ? 'chi' : 'thu'}`
        : isExpense ? 'chi tiền' : 'ghi nhận thu';
      const res = await withCommitDeadline(
        commitDraft(voucher.subjectId, { add, remove, ...(voucher.isCommission && (add.length || remove.length) ? { commissionReason: remove.length ? commissionReason.trim() : COMMISSION_EVIDENCE_ADD_REASON } : {}) }),
        `Chưa gửi lệnh ${lenh}`,
      );
      if (sessionRef.current !== session) {
        // Hộp bị đóng giữa chừng: ghi được thì file đã thuộc phiếu — giữ; không
        // ghi được thì chúng là rác.
        if (!res.ok) void discardDraft(add);
        return null;
      }
      if (res.ok) {
        // Từ đây ảnh vừa thêm đã nằm trên phiếu — KHÔNG còn là rác.
        setStaged(stagedRef.current.filter((u) => !add.includes(u)));
        for (const u of add) stagedFilesRef.current.delete(u);
        setRemovedUrls((prev) => prev.filter((u) => !remove.includes(u)));
        setAppliedAdds((prev) => [...prev, ...add]);
        setAppliedRemovals((prev) => [...prev, ...remove]);
        setAdoptedIds(res.evidenceIds);
        setAdoptSkipped(res.skipped);
        if (res.evidenceReadFailed) { setSubmitError(res.message); setAdoptError(true); return null; }
        return [...res.evidenceIds, ...fallbackIds];
      }
      const loi = res.message ?? 'Không ghi được ảnh lên phiếu';
      if (res.periodBlocked) {
        toast.error(loi);
        return null;
      }
      if (remove.length > 0) {
        // Thêm và gỡ đi chung một lệnh nên phiếu CHƯA đổi gì. Hay gặp nhất: người
        // chi không có quyền sửa thu chi nên không được gỡ ảnh — trả ảnh về chỗ cũ.
        setRemovedUrls([]);
        toast.error(
          `${loi} — ảnh định gỡ đã được trả lại; bấm “${title}” lần nữa để tiếp tục mà không gỡ ảnh.`,
        );
        return null;
      }
      if (voucher.isCommission) { setSubmitError(loi); return null; }
      return await fallbackToEvidenceStore(add, loi, session);
    } catch (error) {
      if (voucherOutcomeUnknown(error)) {
        setStaged(stagedRef.current.filter(u => !add.includes(u)));
        setAppliedAdds(prev => [...prev, ...add]);
      }
      throw error;
    } finally {
      committingRef.current = false;
      if (sessionRef.current === session) setCommitting(false);
    }
  };

  /**
   * Chặn bấm đúp trong khe trước khi trạng thái "đang xử lý" kịp vẽ lại. Ghi theo
   * lần mở hộp: đóng hộp giữa chừng rồi mở lại thì lần mới bấm được ngay.
   */
  const submitLockRef = useRef<number | null>(null);

  const submit = form.handleSubmit(async (values) => {
    const session = sessionRef.current;
    if (commissionReasonRequired && !isCommissionReasonValid(commissionReason)) { setSubmitError(COMMISSION_REASON_MESSAGE); return; }
    if (reconcileRequired || cashbookError || submitLockRef.current === session) return;
    submitLockRef.current = session;
    setSubmitError(null);
    try {
    // Bấm xác nhận khi ảnh còn đang tải (03/10/2026): không bắt người dùng canh ảnh
    // xong mới bấm — chờ ở đây rồi tự đi tiếp. Lệnh ghi ảnh/ghi sổ chỉ gửi SAU đó.
    if (inFlightRef.current.size > 0) {
      setWaitingUploads(true);
      waitingRef.current = true;
      removedWhileWaitingRef.current = false;
      try {
        while (inFlightRef.current.size > 0 && sessionRef.current === session) {
          const changed = new Promise<void>((wake) => inFlightWaitersRef.current.add(wake));
          await Promise.race([
            Promise.allSettled([...inFlightRef.current.values()].map((u) => u.done)),
            changed,
          ]);
        }
      } finally {
        waitingRef.current = false;
        if (sessionRef.current === session) setWaitingUploads(false);
      }
      if (sessionRef.current !== session) return; // hộp đã đóng trong lúc chờ
      if (removedWhileWaitingRef.current) {
        // Bộ ảnh đã khác lúc bấm: không tự chi bằng phần còn lại.
        removedWhileWaitingRef.current = false;
        setSubmitError(`Bạn vừa gỡ ảnh trong lúc chờ tải — kiểm tra lại ảnh chứng từ rồi bấm “${title}” lần nữa.`);
        return;
      }
    }
    if (readySubject.current !== voucher.subjectId || sessionRef.current !== session) return;
    const failedUploads = pendingUploadsRef.current.filter((u) => u.phase === 'failed').length;
    if (failedUploads > 0) {
      setSubmitError(
        `Còn ${failedUploads} ảnh chưa tải được. Bấm “Thử lại” trên ảnh đó, hoặc gỡ ảnh rồi bấm “${title}”.`,
      );
      return;
    }
    // `values.evidenceIds` có thể chứa mã tạm (`dang-tai:`/`cho-ghi:`) chỉ để qua bước
    // kiểm "ít nhất một chứng từ" — KHÔNG BAO GIỜ gửi đi; mã gửi đi luôn lấy dưới đây.
    let evidenceIds: string[];
    if (stagedRef.current.length > 0 || removedUrls.length > 0) {
      const applied = await applyAttachmentChanges();
      if (!applied) return; // hộp giữ nguyên để thử lại hoặc Huỷ bỏ
      evidenceIds = applied;
      if (requireEvidence && evidenceIds.length === 0) {
        form.setError('evidenceIds', {
          type: 'manual',
          message: 'Chưa có ảnh nào tính là chứng từ cho lần ghi sổ này — hãy thêm ảnh mới.',
        });
        void focusFirstError({ evidenceIds: "Thiếu chứng từ" }, { root: formRef.current });
        return;
      }
    } else {
      // Không đổi ảnh: đúng mã chứng từ đã có lúc bấm. Bỏ mã tạm — nếu chỉ còn mã tạm
      // thì dừng ở bước kiểm thiếu chứng từ bên dưới, không gửi gì chưa xác nhận.
      evidenceIds = values.evidenceIds.filter(
        (id) => !id.startsWith('dang-tai:') && !id.startsWith('cho-ghi:'),
      );
    }
    if (requireEvidence && evidenceIds.length === 0) {
      form.setError('evidenceIds', {
        type: 'manual',
        message: 'Thêm ít nhất một ảnh hoặc tệp chứng từ cho lần thu/chi này.',
      });
      void focusFirstError({ evidenceIds: "Thiếu chứng từ" }, { root: formRef.current });
      return;
    }
    // Tiền đi theo sổ/ngày/số tiền TẠI LÚC BẤM, và trong lúc chờ ảnh / ghi ảnh các ô đó bị
    // khoá. Lớp chặn thứ hai: màn hình mà khác giá trị lúc bấm thì dừng, không gửi lệnh
    // tiền theo giá trị người dùng không còn nhìn thấy.
    const current = form.getValues();
    if (
      current.cashbookId !== values.cashbookId ||
      current.postedOn !== values.postedOn ||
      (allowAmount && current.amount !== values.amount)
    ) {
      setSubmitError(`Ngày, sổ quỹ hoặc số tiền vừa đổi trong lúc chờ — kiểm tra lại rồi bấm “${title}” lần nữa.`);
      return;
    }
    const input: PostFinanceExecutionInput = {
      subjectKind: voucher.subjectKind,
      subjectId: voucher.subjectId,
      cashbookId: values.cashbookId,
      postedOn: values.postedOn,
      evidenceIds,
      amount: allowAmount ? values.amount : undefined,
      expectedExecutionRevision,
      expectedApprovalVersion,
      expectedPostingVersion,
      idempotencyKey: generatedKey,
    };
    if (readySubject.current !== voucher.subjectId || sessionRef.current !== session) return;
    await onSubmit(input);
    } catch (error) {
      // Lỗi chốt sổ tổng (mã PROFIT_LEDGER_…, phần lớn là 55000 ⇒ HTTP 500) ra câu riêng; lỗi khác như cũ.
      setSubmitError(ledgerAwareVoucherFailure(error, "ghi nhận thu/chi"));
      if (voucherOutcomeUnknown(error)) setReconcileRequired(true);
    } finally {
      if (submitLockRef.current === session) submitLockRef.current = null;
    }
  }, errors => { void focusFirstError(errors, { root: formRef.current }); });

  /** Đang ghi ảnh lên phiếu thì không cho đóng: không biết phiếu đã đổi hay chưa. */
  const handleOpenChange = useCallback(
    (next: boolean) => {
      if (!next && committingRef.current) return;
      onOpenChange(next);
    },
    [onOpenChange],
  );

  const remaining = voucher.remainingAmount;

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className={cn("grid-cols-1 sm:max-w-[480px]", DIALOG_SCROLL_BODY)}>
        <DialogHeader className="pr-8">
          <DialogTitle>{title}</DialogTitle>
          {voucher.name && (
            <DialogDescription className="[overflow-wrap:anywhere]">
              {voucher.name}
            </DialogDescription>
          )}
        </DialogHeader>

        <Form {...form}>
          <form ref={formRef} onSubmit={submit} className="space-y-4">
            {/* Ngày, sổ quỹ, số tiền KHOÁ khi đã bấm xác nhận (đang chờ ảnh / đang ghi ảnh):
                lệnh tiền đi theo giá trị lúc bấm, sửa ở đây lúc đó là sửa không có tác dụng. */}
            <fieldset
              disabled={waitingUploads || committing || isSubmitting}
              className="m-0 min-w-0 space-y-4 border-0 p-0"
            >
            {/* Ngày Thu/Chi */}
            <FormField
              control={form.control}
              name="postedOn"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{dateLabel} *</FormLabel>
                  <FormControl>
                    <DateSegmentInput
                      value={field.value || ''}
                      onChange={field.onChange}
                      onBlur={field.onBlur}
                      name={field.name}
                      disabled={waitingUploads || committing || isSubmitting}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            {/* Sổ quỹ — chỉ sổ actor đang là CUSTODIAN */}
            <FormField
              control={form.control}
              name="cashbookId"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Sổ quỹ *</FormLabel>
                  <FormControl>
                    <SearchableSelect
                      value={field.value || undefined}
                      onValueChange={field.onChange}
                      placeholder="Chọn sổ quỹ"
                      searchPlaceholder="Tìm sổ quỹ..."
                      options={cashbookOptions.map((c) => ({
                        value: c.id,
                        label: c.bankName ? `${c.name} (${c.bankName})` : c.name,
                      }))}
                    />
                  </FormControl>
                  {voucher.cashbookLocked ? (
                    <p className="text-xs text-amber-700" data-testid="posting-cashbook-locked">
                      {cashbookOnVoucherAllowed
                        ? `Phiếu chi theo sổ tổng chỉ ${baseWord.toLowerCase()} được từ sổ quỹ đã chọn lúc lập.`
                        : `Phiếu chi theo sổ tổng chỉ ${baseWord.toLowerCase()} được từ sổ quỹ đã chọn lúc lập — bạn không giữ sổ đó, nhờ người giữ sổ ${baseWord.toLowerCase()}.`}
                    </p>
                  ) : defaultCashbookId && !cashbookOnVoucherAllowed && (
                    <p className="text-xs text-amber-700">
                      Sổ quỹ ghi trên phiếu không nằm trong các sổ bạn đang giữ —
                      hãy chọn đúng sổ bạn thực {baseWord.toLowerCase()}.
                    </p>
                  )}
                  {cashbookOnVoucherAllowed && !voucher.cashbookLocked && (
                    <p className="text-xs text-muted-foreground">
                      Đang chọn sẵn sổ ghi trên phiếu. Đổi sổ khác cũng được —
                      tiền đi theo sổ tại thời điểm bấm “{title}”.
                    </p>
                  )}
                  <FormMessage />
                </FormItem>
              )}
            />

            {cashbookError && <div role="alert" className="text-sm text-destructive">Chưa tải được danh sách sổ quỹ được phép sử dụng. <Button type="button" variant="outline" onClick={() => onRetryCashbooks?.()}>Tải lại sổ quỹ</Button></div>}
            {/* Số tiền: read-only = tổng đã duyệt, ngoại trừ MULTI_TRANCHE salary */}
            {allowAmount ? (
              <FormField
                control={form.control}
                name="amount"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Số tiền đợt chi *</FormLabel>
                    <FormControl>
                      <CurrencyInput
                        value={field.value ?? null}
                        onChange={field.onChange}
                        onBlur={field.onBlur}
                        placeholder="Nhập số tiền đợt này"
                        disabled={waitingUploads || committing || isSubmitting}
                      />
                    </FormControl>
                    {remaining != null && (
                      <p className="text-xs text-muted-foreground">
                        Tối đa còn lại: <b>{formatVND(remaining)}</b>
                      </p>
                    )}
                    <FormMessage />
                  </FormItem>
                )}
              />
            ) : (
              <FormItem>
                <FormLabel>Số tiền</FormLabel>
                <div className="flex h-10 items-center rounded-md border bg-muted/40 px-3 text-sm font-semibold tabular-nums">
                  {formatVND(voucher.approvedTotal)}
                </div>
                <p className="text-xs text-muted-foreground">
                  Số tiền cố định bằng tổng đã duyệt.
                </p>
              </FormItem>
            )}
            </fieldset>

            {/* Hình ảnh / chứng từ */}
            <FormField
              control={form.control}
              name="evidenceIds"
              render={() => (
                <FormItem>
                  <FormLabel>
                    Hình ảnh/chứng từ {requireEvidence ? '*' : '(tuỳ chọn)'}
                  </FormLabel>
                  <FormControl>
                    <PostingEvidenceUpload
                      invalid={!!form.formState.errors.evidenceIds}
                      items={evidenceItems}
                      onFiles={handleEvidenceFiles}
                      onRemove={
                        stageUploads || canRemoveExisting ? handleEvidenceRemove : undefined
                      }
                      canRemove={canRemoveItem}
                      busy={legacyUploading}
                      adopting={adopting}
                      disabled={creatingConfirmation || committing || waitingUploads || isSubmitting}
                      fallbackCount={fallbackIds.length}
                      pendingChanges={hasPendingAttachmentChanges}
                      confirmLabel={title}
                      localPreviews={localPreviews}
                      onLocalPreviewError={(url) => dropLocalPreviews([url])}
                      pendingUploads={pendingUploads}
                      onRetryPending={startUpload}
                      onRemovePending={handlePendingRemove}
                      uploadStats={uploadStats}
                      onWarm={warmUploadConnection}
                      pendingLocked={committing || isSubmitting}
                    />
                  </FormControl>
                  {showConfirmation && (
                    <label className="flex items-start gap-2 text-sm">
                      <Checkbox
                        className="mt-0.5"
                        checked={creatingConfirmation || confirmationSelected}
                        disabled={!actor || !capabilityOk || adopting || cashbookError || reconcileRequired || creatingConfirmation || committing || waitingUploads || isSubmitting}
                        onCheckedChange={value => void toggleConfirmation(value === true)}
                      />
                      Dùng ảnh xác nhận của tôi
                    </label>
                  )}
                  <FormMessage />
                </FormItem>
              )}
            />

            {commissionReasonRequired && <CommissionReasonField id="posting-commission-reason" label="Lý do thay đổi chứng từ hoa hồng" value={commissionReason} onChange={setCommissionReason} />}
            {adoptError && <p role="alert" className="text-sm text-destructive">Chưa kiểm tra được chứng từ đã đính kèm. Đóng và mở lại phiếu để tải lại, hoặc thêm chứng từ mới.</p>}
            {submitError && <p role="alert" className="text-sm text-destructive">{submitError}</p>}
            {!capabilityOk && (
              <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-700">
                {capability.blockReason ?? (mode === 'APPROVE_AND_POST'
                  ? 'Cần đồng thời quyền Duyệt và là Người giữ sổ quỹ để Duyệt và ' +
                    baseWord.toLowerCase() +
                    '.'
                  : 'Chỉ Người giữ sổ quỹ mới ghi ' +
                    baseWord.toLowerCase() +
                    ' được.')}
              </p>
            )}

            <DialogFooter className={DIALOG_STICKY_FOOTER}>
              <Button
                type="button"
                variant="outline"
                className="flex-1 sm:flex-none"
                disabled={committing}
                onClick={() => handleOpenChange(false)}
              >
                Huỷ bỏ
              </Button>
              {/* Ảnh đang tải KHÔNG khoá nút: bấm thì hộp chờ ảnh xong rồi tự đi tiếp. */}
              <Button
                type="submit"
                className="flex-1 sm:flex-none"
                disabled={cashbookError || reconcileRequired || isSubmitting || committing || waitingUploads || legacyUploading || creatingConfirmation || !capabilityOk}
              >
                {waitingUploads
                  ? 'Đang chờ ảnh tải xong...'
                  : isSubmitting || committing
                    ? 'Đang xử lý...'
                    : title}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
