// Hộp CHI của trang Thu chi: chọn sổ, ngày, ảnh rồi bấm một lần là tiền vào sổ. Không có bước duyệt.
//
//   một phiếu    → thu_chi_chi_v1. Phiếu thu đang Chờ thu đi cùng hộp này, chỉ khác chữ (Thu, cộng vào sổ);
//   nhiều phiếu  → thu_chi_chi_nhieu_v1: một sổ, một ngày, ảnh dùng chung, tất cả cùng vào sổ hoặc không phiếu nào.
//
// Phiếu chi được không, phải chi từ sổ nào, đã có ảnh chưa đều do máy chủ trả lời (useThuChiNut); hộp chỉ hiện nguyên câu.
// Ảnh đang có trên phiếu được dùng luôn. Ảnh thêm ở đây tải lên kho trước, lệnh Chi mang theo đường dẫn và máy chủ đính vào
// phiếu trong cùng một lần ghi. Đóng hộp khi chưa chi thì ảnh vừa tải bị xoá, phiếu không đổi gì.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { FileText, Loader2, Upload, X } from 'lucide-react';
import { toast } from 'sonner';
import {
  DIALOG_SCROLL_BODY,
  DIALOG_STICKY_FOOTER,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { DateSegmentInput } from '@/components/ui/date-segment-input';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { StorageImage } from '@/components/ui/storage-image';
import { CommissionPayRouteField } from '@/components/income-expenses/CommissionPayRouteField';
import { RevisionComparison } from '@/components/income-expenses/RevisionSummary';
import { VoucherWarnings } from '@/components/income-expenses/VoucherWarnings';
import { useCommissionPayCandidate, usePayrollCommissions } from '@/hooks/income-expenses/commissionPayRoute';
import { useDeferredPostingEvidence } from '@/hooks/income-expenses/deferredPostingEvidence';
import type { IncomeExpenseWithRelations } from '@/hooks/income-expenses/types';
import { useSoMinhGiu } from '@/hooks/thu-chi/useSoMinhGiu';
import { useCuaChi } from '@/hooks/thu-chi/useThuChiChi';
import { useThuChiChiNhieu } from '@/hooks/thu-chi/useThuChiChiNhieu';
import { usePhienBanCacPhieu, usePhienBanLucMo } from '@/hooks/thu-chi/usePhienBanLucMo';
import { useThuChiNut } from '@/hooks/thu-chi/useThuChiNut';
import { useAuth } from '@/hooks/useAuth';
import { useClipboardImagePaste } from '@/hooks/useClipboardImagePaste';
import { useAssignCommissionManager } from '@/hooks/useCommissionManager';
import { useProfile } from '@/hooks/useProfile';
import { todayISO } from '@/lib/collect';
import { COMMISSION_PAYROLL_REASON, COMMISSION_PAY_ROUTE_REQUIRED, type CommissionPayRoute } from '@/lib/commissionPayRoute';
import { FinancialAlreadyRecordedError } from '@/lib/financialWorkflow';
import { focusFirstError } from '@/lib/formErrors';
import { createPostingConfirmationImage } from '@/lib/postingConfirmationImage';
import { buildPostingEvidenceItems, isPdfAttachment, pendingPreviewKey, type PostingEvidenceItem } from '@/lib/postingEvidenceItems';
import { ledgerAwareVoucherFailure } from '@/lib/profitLedger/voucherFailure';
import { warmUploadConnection, type UploadPhase } from '@/lib/storage/resilientUpload';
import { KHONG_GIU_SO_NAO } from '@/lib/thuChi/lapPhieu';
import { soBatBuoc } from '@/lib/thuChi/nutPhieu';
import { cn, formatVND } from '@/lib/utils';

export interface IncomeExpensePostingDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Một phiếu, hoặc nhiều phiếu chi. Nơi gọi đưa bản mới nhất: số tiền và hai phiên bản đi kèm lệnh Chi lấy từ đây. */
  vouchers: readonly IncomeExpenseWithRelations[];
  /** Đã ghi xong (hoặc máy báo phiếu đã xong từ trước): nơi gọi đóng hộp và làm mới số riêng của nó. */
  onDone: () => void;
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

/**
 * Ô ảnh chứng từ dùng chung: hộp Chi ở trang Thu chi, màn trả lương, hộp chốt chi lợi nhuận.
 *
 * MỘT lưới ảnh duy nhất: ảnh chứng từ CHÍNH LÀ ảnh đính kèm của phiếu, nên chi xong ảnh hiện ngay ở dòng thu chi. Ảnh không
 * dùng được cho lần này vẫn hiện nhưng mờ đi và nói rõ lý do, im lặng bỏ qua thì người dùng tưởng hệ thống nuốt mất ảnh.
 * Ảnh vừa thêm chỉ lên phiếu khi bấm nút xác nhận của hộp; đóng hộp thì tệp vừa tải bị xoá.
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
  /** Nhắc rằng ảnh vừa thêm chỉ lên phiếu khi bấm nút xác nhận. */
  pendingChanges: boolean;
  /** Chữ trên nút xác nhận ("Chi", "Trả lương"…) — để câu nhắc nói đúng nút. */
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

  return (
    <div className="space-y-2" {...pasteHandlers}>
      <input
        ref={inputRef}
        type="file"
        accept="image/jpeg,image/png,image/heic,image/heif,application/pdf"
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
          className={cn('min-h-11 sm:min-h-9', invalid && 'border-destructive')}
          onPointerDown={onWarm}
          onClick={() => {
            onWarm?.();
            inputRef.current?.click();
          }}
        >
          <Upload className="h-4 w-4 mr-1" />
          {busy ? 'Đang tải...' : 'Thêm chứng từ'}
        </Button>
        <span className="hidden text-xs text-muted-foreground sm:inline">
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
                'relative h-20 w-20 overflow-hidden rounded-lg border bg-muted/40',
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
                // Vùng chạm rộng hơn dấu X: trên điện thoại phải bấm trúng bằng ngón tay.
                <button
                  type="button"
                  className="absolute right-0 top-0 flex h-11 w-11 items-start justify-end p-0.5"
                  onClick={() => onRemove(item.url)}
                  aria-label="Gỡ chứng từ"
                >
                  <span className="rounded-full bg-red-500 p-0.5 text-white"><X className="h-3 w-3" /></span>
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
                    className="absolute inset-x-1 bottom-4 h-7 rounded bg-background/95 text-xs font-medium text-foreground shadow"
                    onClick={() => onRetryPending(upload.id)}
                    aria-label={`Thử lại ${upload.name}`}
                  >
                    Thử lại
                  </button>
                )}
                {onRemovePending && !pendingLocked && (
                  <button
                    type="button"
                    className="absolute right-0 top-0 flex h-8 w-8 items-start justify-end p-1"
                    onClick={() => onRemovePending(upload.id)}
                    aria-label={`Gỡ ảnh ${upload.name}`}
                  >
                    <span className="rounded-full bg-red-500 p-0.5 text-white"><X className="h-3 w-3" /></span>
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

      {pendingChanges && (
        <p className="text-xs text-muted-foreground">
          Ảnh vừa thêm chỉ lên phiếu khi bấm “{confirmLabel}”. Đóng hộp thì phiếu giữ nguyên và ảnh vừa tải bị xoá.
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

const KHONG_PHIEU: readonly IncomeExpenseWithRelations[] = [];

/** Mã phiếu in trên ảnh xác nhận; nhiều phiếu thì kể vài mã đầu. */
function maTrenAnh(phieu: readonly IncomeExpenseWithRelations[]): string {
  const ma = phieu.map(item => item.code || item.id);
  return ma.length <= 3 ? ma.join(', ') : `${ma.slice(0, 3).join(', ')} và ${ma.length - 3} phiếu khác`;
}

/** Một ô của hộp: nhãn, ô nhập, câu báo lỗi ngay dưới ô. */
function ONhap({ nhan, loi, children }: { nhan: string; loi?: string; children: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <p className="text-sm font-medium">{nhan} <span className="text-destructive">*</span></p>
      {children}
      {loi && <p role="alert" className="text-sm text-destructive">{loi}</p>}
    </div>
  );
}

/** Câu báo đọc hỏng kèm nút thử lại. */
function DocHong({ children, thuLai, nhan = 'Thử lại' }: { children: ReactNode; thuLai: () => void; nhan?: string }) {
  return (
    <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
      <span>{children}</span>
      <Button type="button" variant="outline" size="sm" className="min-h-11 text-foreground sm:min-h-9" onClick={thuLai}>{nhan}</Button>
    </div>
  );
}

interface HopChiProps {
  vouchers: readonly IncomeExpenseWithRelations[];
  onClose: () => void;
  onDone: () => void;
}

function HopChi({ vouchers, onClose, onDone }: HopChiProps) {
  const nhieu = vouchers.length > 1;
  const mot = nhieu ? null : vouchers[0] ?? null;
  const laThu = mot?.type === 'INCOME';
  const organizationId = vouchers[0]?.organization_id ?? null;

  const hoi = useThuChiNut(useMemo(() => vouchers.map(phieu => phieu.id), [vouchers]));
  const { phienBan, chotLai } = usePhienBanLucMo(mot, hoi);
  const cacPhienBan = usePhienBanCacPhieu(nhieu ? vouchers : KHONG_PHIEU, hoi);
  const { so, truyVan } = useSoMinhGiu(organizationId);
  const anh = useDeferredPostingEvidence(true);
  // Hoa hồng của nhân viên hưởng lương phải chọn cách trả: chi một phiếu thì hỏi ngay ở đây, chi nhiều thì tách phiếu đó ra.
  const hoaHong = useCommissionPayCandidate(mot);
  const hoaHongNhieu = usePayrollCommissions(nhieu ? vouchers : KHONG_PHIEU);
  const chuaRoNguoiNhan = nhieu ? hoaHongNhieu : hoaHong;

  const chiMot = useCuaChi({
    viec: laThu ? 'thu tiền' : 'chi phiếu',
    xong: laThu ? 'Đã thu. Sổ quỹ đã cộng tiền.' : 'Đã chi. Sổ quỹ đã trừ tiền.',
  });
  const chiNhieu = useThuChiChiNhieu();
  const ganQuanLy = useAssignCommissionManager();
  const dangGui = chiMot.isPending || chiNhieu.isPending || ganQuanLy.isPending;
  const ban = dangGui || anh.waiting;

  const formRef = useRef<HTMLFormElement>(null);
  const [cachTra, setCachTra] = useState<CommissionPayRoute | null>(null);
  const [soChon, setSoChon] = useState('');
  const [postedOn, setPostedOn] = useState(todayISO);
  const [loiO, setLoiO] = useState<{ payRoute?: string; cashbookId?: string; postedOn?: string; evidenceIds?: string }>({});
  const [loiGui, setLoiGui] = useState<string | null>(null);

  // ── Phiếu nào chi được trong lượt này ─────────────────────────────────────────────────────────────────────────────
  const dong = vouchers.map(phieu => {
    const nut = hoi.data?.[phieu.id];
    const nhanVien = hoaHongNhieu.staffNames.get(phieu.id);
    let lyDo: string | null = null;
    if (hoi.data && !nut) lyDo = 'Bạn không có quyền xem phiếu này.';
    else if (nut && !nut.pay.allowed) lyDo = nut.pay.reason ?? 'Phiếu này chưa chi được.';
    else if (phieu.organization_id !== organizationId) lyDo = 'Phiếu của công ty khác, chi riêng phiếu này.';
    else if (nhanVien) lyDo = `${nhanVien} hưởng lương. Bấm Chi riêng phiếu này để chọn trả qua lương hay chi từ sổ quỹ.`;
    return { phieu, nut, lyDo };
  });
  const lam = dong.flatMap(({ phieu, nut, lyDo }) => (nut && !lyDo ? [{ phieu, nut }] : []));
  // Đang chờ máy chủ trả lời thì cứ bày ô nhập theo cả lượt, chỉ khoá nút: khỏi đợi rồi hộp mới bung ra.
  const trongLuot = hoi.isPending ? vouchers : lam.map(item => item.phieu);
  const tong = (mot ? vouchers : trongLuot).reduce((sum, phieu) => sum + (phieu.total_amount ?? 0), 0);

  // ── Sổ quỹ ────────────────────────────────────────────────────────────────────────────────────────────────────────
  const khoa = soBatBuoc(lam.map(item => item.nut));
  const soTrenPhieu = new Set(trongLuot.map(phieu => phieu.account_id));
  // Chọn sẵn khi không phải đoán: chỉ giữ một sổ, hoặc phiếu đã ghi sẵn đúng một sổ mình giữ.
  const soSan = so.length === 1 ? so[0]?.id : soTrenPhieu.size === 1 ? so.find(item => soTrenPhieu.has(item.id))?.id : undefined;
  const cashbookId = khoa.cashbookId ?? (soChon || soSan || '');
  const tenSoKhoa = khoa.cashbookId
    ? so.find(item => item.id === khoa.cashbookId)?.name ?? trongLuot.find(phieu => phieu.account_id === khoa.cashbookId)?.account_name ?? 'sổ của phiếu'
    : null;
  const viSaoKhoa = !tenSoKhoa ? null
    : nhieu ? `Trong các phiếu này có phiếu chỉ chi được từ sổ «${tenSoKhoa}».`
      : mot?.system_source?.startsWith('profit.') ? 'Phiếu chia lợi nhuận chỉ chi từ sổ đã chọn lúc lập phiếu.'
        : `Lương này đã trừ tiền phòng vào sổ «${tenSoKhoa}» nên chỉ chi từ sổ đó.`;
  const soHong = truyVan.filter(item => item.isError);

  // ── Ảnh ───────────────────────────────────────────────────────────────────────────────────────────────────────────
  const anhTrenPhieu = useMemo(() => buildPostingEvidenceItems({ attachments: mot?.attachments }), [mot?.attachments]);
  const thieuAnh = lam.filter(item => !item.nut.pay.hasImage).length;
  const coAnhMoi = anh.items.length + anh.pendingUploads.length > 0;

  const { data: actor } = useAuth();
  const { data: profile } = useProfile();
  const [dangTaoAnh, setDangTaoAnh] = useState(false);
  const conMo = useRef(true);
  useEffect(() => { conMo.current = true; return () => { conMo.current = false; }; }, []);
  const themAnhXacNhan = async () => {
    const dau = trongLuot[0];
    if (!actor || !dau || dangTaoAnh) return;
    setDangTaoAnh(true);
    try {
      const ten = profile?.id === actor.id ? profile.full_name?.trim() : '';
      const tep = await createPostingConfirmationImage({
        actorId: actor.id, actorName: ten || actor.email || actor.phone || actor.id,
        voucherId: dau.id, voucherCode: maTrenAnh(trongLuot), amount: tong,
      });
      if (conMo.current) await anh.addFiles([tep]);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Không tạo được ảnh xác nhận.');
    } finally {
      if (conMo.current) setDangTaoAnh(false);
    }
  };

  // ── Bấm ───────────────────────────────────────────────────────────────────────────────────────────────────────────
  const quaLuong = !!hoaHong.staff && cachTra === 'PAYROLL';
  const chiTuSo = !hoaHong.staff || cachTra === 'CASHBOOK';
  const nhanNut = quaLuong ? 'Trả qua lương' : nhieu ? `Chi ${trongLuot.length} phiếu` : laThu ? 'Thu' : 'Chi';
  const sanSang = lam.length > 0 && !khoa.lech && !chuaRoNguoiNhan.blockReason && !dangTaoAnh;

  /** Chặn bấm đúp trong khe trước khi trạng thái đang gửi kịp vẽ lại. */
  const dangBam = useRef(false);
  const bam = async () => {
    if (dangBam.current || ban || !sanSang) return;
    const loi: typeof loiO = {};
    if (!chiTuSo && !quaLuong) loi.payRoute = COMMISSION_PAY_ROUTE_REQUIRED;
    if (chiTuSo) {
      if (!cashbookId) loi.cashbookId = 'Chọn sổ quỹ.';
      if (!postedOn) loi.postedOn = laThu ? 'Chọn ngày thu.' : 'Chọn ngày chi.';
      else if (postedOn > todayISO()) loi.postedOn = `Ngày ${laThu ? 'thu' : 'chi'} không được sau hôm nay.`;
      if (thieuAnh > 0 && !coAnhMoi) loi.evidenceIds = 'Thêm ít nhất một ảnh chứng từ.';
    }
    setLoiO(loi);
    setLoiGui(null);
    if (Object.keys(loi).length > 0) { void focusFirstError(loi, { root: formRef.current }); return; }

    dangBam.current = true;
    try {
      if (quaLuong && hoaHong.staff && mot) {
        await ganQuanLy.mutateAsync({ voucherId: mot.id, managerId: hoaHong.staff.staffId, expectedVersion: phienBan.expectedApprovalVersion ?? mot.approval_version, reason: COMMISSION_PAYROLL_REASON });
      } else {
        // Ảnh còn đang tải thì chờ ở đây rồi tự đi tiếp; ảnh hỏng, hoặc vừa gỡ ảnh trong lúc chờ, thì dừng và nói rõ.
        const vuongAnh = coAnhMoi ? await anh.ensureReady(nhanNut) : null;
        if (vuongAnh !== null) { if (vuongAnh) setLoiGui(vuongAnh); return; }
        await anh.sendUrls(async (attachmentUrls): Promise<unknown> => {
          const lanChi = { organizationId, cashbookId, postedOn, evidenceIds: [], attachmentUrls };
          return mot
            ? chiMot.mutateAsync({ ...lanChi, voucherId: mot.id, ...phienBan })
            : chiNhieu.mutateAsync({
              ...lanChi, voucherIds: lam.map(item => item.phieu.id), expectedTotal: tong,
              expectedVersions: cacPhienBan.phienBan.filter(item => lam.some(({ phieu }) => phieu.id === item.voucherId)),
            });
        });
      }
      onDone();
    } catch (error) {
      // Máy đối chiếu thấy lần bấm trước đã ghi: hook đã báo, chỉ còn đóng hộp và làm mới.
      if (error instanceof FinancialAlreadyRecordedError) { onDone(); return; }
      chotLai();
      cacPhienBan.chotLai();
      setLoiGui(ledgerAwareVoucherFailure(error, quaLuong ? 'chuyển hoa hồng sang trả qua lương' : laThu ? 'thu tiền' : 'chi phiếu'));
    } finally {
      dangBam.current = false;
    }
  };

  return (
    // Đang gửi thì không cho đóng: chưa biết tiền đã vào sổ hay chưa.
    <Dialog open onOpenChange={next => { if (!next && !dangGui) onClose(); }}>
      <DialogContent className={cn('grid-cols-1 sm:max-w-[480px]', DIALOG_SCROLL_BODY)}>
        <DialogHeader className="pr-8 text-left">
          <DialogTitle>{nhieu ? `Chi ${vouchers.length} phiếu` : laThu ? 'Thu tiền' : 'Chi phiếu'}</DialogTitle>
          <DialogDescription className="[overflow-wrap:anywhere]">
            {mot ? [mot.code, mot.name].filter(Boolean).join(' · ') : 'Chi một lần từ một sổ quỹ, cùng một ngày, dùng chung ảnh chứng từ.'}
          </DialogDescription>
        </DialogHeader>

        <form ref={formRef} className="space-y-4" onSubmit={event => { event.preventDefault(); void bam(); }}>
          {nhieu && (
            <ul aria-label="Các phiếu trong lượt chi" className="max-h-44 divide-y overflow-y-auto rounded-md border text-sm">
              {dong.map(({ phieu, lyDo }) => (
                <li key={phieu.id} className="space-y-0.5 px-3 py-2">
                  <div className={cn('flex justify-between gap-3', lyDo && 'text-muted-foreground line-through')}>
                    <span className="min-w-0 truncate">{[phieu.code, phieu.name].filter(Boolean).join(' · ')}</span>
                    <span className="shrink-0 tabular-nums">{formatVND(phieu.total_amount)}</span>
                  </div>
                  {lyDo && <p className="text-xs text-amber-700">Không chi trong lượt này. {lyDo}</p>}
                </li>
              ))}
            </ul>
          )}
          <div className="flex items-center justify-between gap-3 rounded-md border bg-muted/40 px-3 py-2.5">
            <span className="text-sm text-muted-foreground">{nhieu ? `Tổng tiền ${trongLuot.length} phiếu` : 'Số tiền'}</span>
            <span className="text-lg font-semibold tabular-nums">{formatVND(tong)}</span>
          </div>

          <VoucherWarnings canhBao={dong.flatMap(({ phieu, nut }) => (nut?.warnings ?? []).map(item => (nhieu ? { ...item, text: `${phieu.code || phieu.name}: ${item.text}` } : item)))} />

          {/* Phiếu từng bị sửa sau khi lập: người chi thấy số tiền, hạng mục đổi từ đâu sang đâu và ai sửa. */}
          {mot && <RevisionComparison voucherId={mot.id} />}

          {hoi.isPending && <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />Đang kiểm tra phiếu…</p>}
          {hoi.isError && !hoi.data && <DocHong thuLai={() => void hoi.refetch()}>Chưa kiểm được phiếu có chi được không.</DocHong>}
          {mot && dong[0]?.lyDo && <p role="alert" className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">{dong[0].lyDo}</p>}
          {khoa.lech && <p role="alert" className="text-sm text-destructive">Các phiếu này phải chi từ hai sổ khác nhau. Chi riêng từng phiếu.</p>}
          {chuaRoNguoiNhan.failed
            ? <DocHong thuLai={chuaRoNguoiNhan.retry}>{chuaRoNguoiNhan.blockReason}</DocHong>
            : chuaRoNguoiNhan.blockReason && <p role="status" className="text-sm text-muted-foreground">{chuaRoNguoiNhan.blockReason}</p>}

          {hoaHong.staff && (
            <fieldset disabled={ban} className="m-0 min-w-0 border-0 p-0">
              <CommissionPayRouteField
                name="payRoute"
                staffName={hoaHong.staff.displayName}
                value={cachTra}
                onChange={value => { setCachTra(value); setLoiO({}); }}
                cashbookBlocked={hoaHong.cashbookBlocked}
                error={loiO.payRoute}
              />
            </fieldset>
          )}

          {chiTuSo && trongLuot.length > 0 && (
            <>
              <ONhap nhan={laThu ? 'Thu vào sổ' : 'Chi từ sổ'} loi={loiO.cashbookId}>
                <SearchableSelect
                  modal
                  name="cashbookId"
                  aria-label={laThu ? 'Thu vào sổ' : 'Chi từ sổ'}
                  aria-invalid={!!loiO.cashbookId}
                  className="min-h-11 sm:min-h-10"
                  value={cashbookId}
                  onValueChange={value => { setSoChon(value); setLoiO(loi => ({ ...loi, cashbookId: undefined })); }}
                  disabled={ban || !!khoa.cashbookId}
                  options={khoa.cashbookId ? [{ value: khoa.cashbookId, label: tenSoKhoa }] : so.map(item => ({ value: item.id, label: item.name }))}
                  placeholder={truyVan.some(item => item.isLoading) ? 'Đang tải sổ quỹ…' : 'Chọn sổ quỹ'}
                  searchPlaceholder="Tìm sổ quỹ..."
                  emptyText={so.length ? 'Không có sổ nào khớp' : laThu ? 'Bạn chưa giữ sổ quỹ nào' : KHONG_GIU_SO_NAO}
                />
                {viSaoKhoa && <p className="text-xs text-amber-700">{viSaoKhoa}</p>}
                {soHong.length > 0 && <DocHong nhan="Tải lại sổ quỹ" thuLai={() => { for (const item of soHong) void item.refetch(); }}>Chưa tải được danh sách sổ quỹ.</DocHong>}
              </ONhap>

              <ONhap nhan={laThu ? 'Ngày thu' : 'Ngày chi'} loi={loiO.postedOn}>
                <DateSegmentInput
                  name="postedOn"
                  className={cn('min-h-11 sm:min-h-10', loiO.postedOn && 'border-destructive')}
                  value={postedOn}
                  onChange={value => { setPostedOn(value); setLoiO(loi => ({ ...loi, postedOn: undefined })); }}
                  disabled={ban}
                />
              </ONhap>

              <ONhap nhan="Ảnh chứng từ" loi={coAnhMoi ? undefined : loiO.evidenceIds}>
                <PostingEvidenceUpload
                  invalid={!coAnhMoi && !!loiO.evidenceIds}
                  items={[...anhTrenPhieu, ...anh.items]}
                  onFiles={anh.addFiles}
                  onRemove={anh.remove}
                  canRemove={item => item.addedNow}
                  busy={false}
                  adopting={false}
                  disabled={ban || dangTaoAnh}
                  fallbackCount={anh.fallbackCount}
                  pendingChanges={false}
                  confirmLabel={nhanNut}
                  localPreviews={anh.localPreviews}
                  onLocalPreviewError={anh.dropPreview}
                  pendingUploads={anh.pendingUploads}
                  onRetryPending={anh.retry}
                  onRemovePending={anh.removePending}
                  uploadStats={anh.uploadStats}
                  onWarm={warmUploadConnection}
                  pendingLocked={dangGui}
                />
                {nhieu && !hoi.isPending && (
                  <p className="text-xs text-muted-foreground">
                    {thieuAnh > 0 ? `${thieuAnh} phiếu chưa có ảnh. ` : 'Các phiếu đều đã có ảnh. '}Ảnh thêm ở đây đính vào cả {lam.length} phiếu.
                  </p>
                )}
                {!laThu && thieuAnh > 0 && !coAnhMoi && (
                  <Button type="button" variant="link" className="h-auto min-h-11 whitespace-normal px-0 text-left sm:min-h-0" disabled={!actor || ban || dangTaoAnh} onClick={() => void themAnhXacNhan()}>
                    {dangTaoAnh ? 'Đang tạo ảnh…' : 'Không có ảnh? Dùng ảnh xác nhận của tôi'}
                  </Button>
                )}
              </ONhap>
            </>
          )}

          <DialogFooter className={DIALOG_STICKY_FOOTER}>
            {/* Nằm trong chân hộp: đặt phía trên thì màn hẹp bị chân hộp dính đáy che mất. */}
            {loiGui && <p role="alert" className="basis-full text-sm text-destructive">{loiGui}</p>}
            <Button type="button" variant="outline" className="min-h-11 flex-1 sm:min-h-10 sm:flex-none" disabled={dangGui} onClick={onClose}>Đóng</Button>
            {/* Ảnh đang tải KHÔNG khoá nút: bấm thì hộp chờ ảnh xong rồi tự đi tiếp. */}
            <Button type="submit" className="min-h-11 flex-1 sm:min-h-10 sm:flex-none" disabled={ban || !sanSang}>
              {anh.waiting ? 'Đang chờ ảnh tải xong…' : dangGui ? 'Đang ghi…' : nhanNut}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Mỗi lần mở là một phiên mới: ô nhập, ảnh và câu lỗi không giữ lại từ phiếu trước. */
export default function IncomeExpensePostingDialog({ open, onOpenChange, vouchers, onDone }: IncomeExpensePostingDialogProps) {
  if (!open || vouchers.length === 0) return null;
  return <HopChi key={vouchers.map(phieu => phieu.id).join()} vouchers={vouchers} onClose={() => onOpenChange(false)} onDone={onDone} />;
}
