import { holdUploadScreen } from '@/lib/storage/uploadScreen';
import { discardFailedPhoto, failedPhotoMatches, finishBatch, stagePhotos } from '@/lib/storage/photoResume';
import { RecoveredPicker } from '@/components/PhotoRecovery';
import { useState, useCallback, useRef, useEffect, useId } from 'react';
import { Upload, X, FileText, Loader2, Camera, ImagePlus } from 'lucide-react';
import { cn } from '@/lib/utils';
import { uploadFile, deleteFile } from '@/lib/storage';
import { warmUploadConnection, uploadProgressText } from '@/lib/storage/resilientUpload';
import { isAbortError, UploadTooLargeError } from '@/lib/uploadDeadline';
import {
  MAX_ATTACHMENT_BYTES,
  MAX_IMAGE_SOURCE_BYTES,
  PARALLEL_UPLOADS,
  runLimited,
  uploadToken,
} from '@/lib/evidenceUpload';
import { StorageImage } from '@/components/ui/storage-image';
import { friendlyError } from '@/lib/friendlyError';
import { useClipboardImagePaste } from '@/hooks/useClipboardImagePaste';
import { isPdfAttachment } from '@/lib/postingEvidenceItems';

const DEFAULT_BUCKET = 'income-expense-attachments';
const ACCEPTED_TYPES = ['image/jpeg', 'image/png', 'application/pdf'];
const ACCEPT_STRING = 'image/jpeg,image/png,image/heic,image/heif,application/pdf';

interface AttachmentUploadProps {
  attachments: string[];
  onChange: (urls: string[]) => void;
  disabled?: boolean;
  userId: string;
  bucket?: string;
  onPendingChange?: (pending: boolean) => void;
  onUploadingChange?: (uploading: boolean) => void;
  maxFiles?: number;
  jobPhotos?: boolean;
  onFailuresChange?: (failed: boolean) => void;
  renderPicker?: (buttons: React.ReactNode) => React.ReactNode;
  /**
   * Cho nút X xoá file khỏi kho lưu trữ (mặc định true). Kể cả khi bật, X CHỈ
   * xoá file do chính lần gắn component này tải lên (E1, 25/09/2026); ảnh có
   * sẵn truyền vào qua `attachments` chỉ được gỡ khỏi danh sách. `false` = X
   * không bao giờ xoá file.
   */
  deleteOnRemove?: boolean;
  /** Ảnh chỉ xem, không có nút X: chứng từ của phiếu đã vào sổ quỹ. */
  keep?: readonly string[];
}

/**
 * Validates file type and size.
 * Returns error message string if invalid, null if valid.
 */
export function validateAttachmentFile(
  file: { type: string; size: number },
  options: {
    /**
     * Ảnh sẽ được nén rồi mới kiểm 5 MB (`maxBytes` của lệnh tải) — kho ảnh thu chi
     * từ 03/10/2026. Không bật: giữ luật cũ, 5 MB tính trên tệp gốc.
     */
    compressFirst?: boolean;
  } = {},
): string | null {
  if (file.size === 0) return 'Tệp trống. Hãy chọn tệp có nội dung.';
  if (!ACCEPTED_TYPES.includes(file.type) && !(options.compressFirst && /^image\/(heic|heif)$/i.test(file.type))) {
    return 'Chỉ chấp nhận file JPG, PNG, PDF';
  }
  if (options.compressFirst && file.type.startsWith('image/')) {
    return file.size > MAX_IMAGE_SOURCE_BYTES ? 'Ảnh gốc tối đa 25MB' : null;
  }
  if (file.size > MAX_ATTACHMENT_BYTES) {
    return 'Kích thước file tối đa 5MB';
  }
  return null;
}

export default function AttachmentUpload({
  attachments,
  onChange,
  disabled = false,
  userId,
  bucket = DEFAULT_BUCKET,
  onPendingChange,
  onUploadingChange,
  maxFiles = Infinity,
  jobPhotos = false,
  onFailuresChange,
  renderPicker,
  deleteOnRemove = true,
  keep,
}: AttachmentUploadProps) {
  const [isUploading, setIsUploading] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);
  const cameraRef = useRef<HTMLInputElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const uploadActive = useRef(false);
  // Danh sách lúc tải XONG: form có thể đổ ảnh cũ của phiếu vào trong lúc ảnh mới còn đang tải.
  const latestAttachments = useRef(attachments);
  useEffect(() => { latestAttachments.current = attachments; }, [attachments]);
  const errorId = useId();
  const [failures, setFailures] = useState<Array<{ file: File; reason: string; retryable: boolean }>>([]);
  useEffect(()=>onFailuresChange?.(failures.length>0),[failures.length,onFailuresChange]);
  // Chờ đủ cả lô. Tệp lỗi phải được thử lại hoặc chủ động bỏ trước khi lưu phiếu.
  const pending = isUploading || failures.length > 0;
  useEffect(() => {
    if (!pending || !onPendingChange) return;
    onPendingChange(true);
    return () => onPendingChange(false);
  }, [pending, onPendingChange]);
  const [summary, setSummary] = useState('');
  const [removeError, setRemoveError] = useState('');
  /** % của cả lượt đang tải (tổng byte đã gửi / tổng byte), null = chưa có số. */
  const [percent, setPercent] = useState<number | null>(null);
  // Huỷ cả lượt khi đóng form, kể cả tệp còn đang xếp hàng.
  const batch = useRef<AbortController | null>(null);
  const [phase, setPhase] = useState('');
  useEffect(() => () => batch.current?.abort(), []);

  /**
   * URL do CHÍNH lần mở form/hộp này tải lên — chỉ những file này X mới được xoá
   * khỏi kho (E1, 25/09/2026).
   *
   * Ảnh có sẵn (form Sửa, form Tạo bản sao, hộp Duyệt) là chứng từ của phiếu đã
   * lưu. Bản sao còn dùng CHUNG URL với phiếu gốc, nên trước đây bấm X để bỏ ảnh
   * khỏi bản sao là xoá mất file chứng từ của phiếu gốc. Không suy từ tên file
   * được: ảnh cũ cũng nằm đúng thư mục `<userId>/…` của người đang thao tác.
   */
  const sessionUploads = useRef<Set<string>>(new Set());
  useEffect(() => {
    const uploads = sessionUploads.current;
    return () => uploads.clear();
  }, []);

  const BUCKET = bucket;
  const evidenceStore = BUCKET === DEFAULT_BUCKET;

  const handleUpload = useCallback(
    async (files: FileList | File[]) => {
      if (disabled || !userId || uploadActive.current) return;

      const fileArray = Array.from(files);
      if (attachments.length + fileArray.length > maxFiles) {
        const reason = `Chỉ đính kèm tối đa ${maxFiles} tệp. Gỡ bớt tệp trước khi tải thêm.`;
        setFailures(previous => [
          ...previous.filter(item => !fileArray.includes(item.file)),
          ...fileArray.map(file => ({ file, reason, retryable: true })),
        ]);
        return;
      }
      uploadActive.current = true;
      setIsUploading(true);
      setPercent(null);
      onUploadingChange?.(true);
      const controller = new AbortController();
      batch.current = controller;
      const { signal } = controller;

      const release = holdUploadScreen();
      let tickets: Awaited<ReturnType<typeof stagePhotos>> = [];
      try {
        const paths = fileArray.map(file => {
          const safeName = file.name.replace(/[^\w.-]+/g, '_');
          return `${userId}/${Date.now()}-${uploadToken()}-${safeName}`;
        });
        tickets = await stagePhotos(fileArray.map((file, i) => validateAttachmentFile(file, { compressFirst: true }) ? undefined : {
          bucket: BUCKET, path: paths[i]!, file, field: 'attachment', limit: MAX_ATTACHMENT_BYTES,
          policy: evidenceStore ? 'evidence' : 'default',
        }));
        const failed: typeof failures = [];
        // Byte đã gửi của từng tệp — gộp lại thành một % cho cả lượt.
        const sent = new Map<number, { loaded: number; total: number }>();
        const report = () => {
          let loaded = 0;
          let total = 0;
          for (const s of sent.values()) {
            loaded += s.loaded;
            total += s.total;
          }
          if (total > 0) setPercent(Math.min(99, Math.round((loaded / total) * 100)));
        };

        const limit = evidenceStore ? PARALLEL_UPLOADS : 1;
        const results = await runLimited(fileArray, limit, async (file, index): Promise<string | null> => {
          if (signal.aborted) return null;
          const error = validateAttachmentFile(file, { compressFirst: true });
          if (error) {
            failed.push({ file, reason: error, retryable: false });
            return null;
          }
          try {
            const path = paths[index]!;
            const publicUrl = await uploadFile(BUCKET, path, file, {
              ...(tickets[index] && { ticket: tickets[index] }),
              imagePolicy: evidenceStore ? 'evidence' : 'default',
              maxBytes: MAX_ATTACHMENT_BYTES,
              resilient: {
                signal,
                onProgress: progress => {
                  sent.set(index, progress);
                  report();
                  if ((limit === 1 || fileArray.length === 1) && file.type.startsWith('image/')) {
                    const prefix = fileArray.length > 1 ? `${index + 1}/${fileArray.length} · ` : '';
                    setPhase(prefix + uploadProgressText(progress));
                  }
                },
              },
            });
            if (signal.aborted) return null;
            sessionUploads.current.add(publicUrl);
            return publicUrl;
          } catch (err: unknown) {
            if (isAbortError(err)) return null; // form đã đóng
            if (err instanceof UploadTooLargeError) {
              failed.push({ file, reason: 'Ảnh sau khi nén vẫn lớn hơn 5MB — chụp lại hoặc chọn tệp nhỏ hơn.', retryable: false });
              return null;
            }
            console.error('[AttachmentUpload] upload failed:', err);
            const feedback = friendlyError(err, `Chưa tải được tệp ${file.name}`, { operation: 'tải chứng từ' });
            failed.push({ file, reason: feedback.description, retryable: true });
            return null;
          }
        });
        if (signal.aborted) return;
        const newUrls = results.filter((url): url is string => typeof url === 'string');

        if (newUrls.length > 0) {
          onChange([...new Set([...latestAttachments.current, ...newUrls])]);
        }
        setFailures(previous => [...previous.filter(item => !fileArray.includes(item.file)), ...failed]);
        setSummary(`Đã tải ${newUrls.length}/${fileArray.length} tệp. ${failed.length ? `${failed.length} tệp chưa tải được.` : 'Các tệp đã được thêm vào biểu mẫu.'}`);
      } catch (error) {
        if (!signal.aborted && !isAbortError(error)) setSummary('Chưa thể tải ảnh. Kiểm tra ảnh đang khôi phục trước khi thử lại.');
      } finally {
        release();
        finishBatch(tickets, fileArray, signal.aborted);
        batch.current = null;
        setPhase('');
        uploadActive.current = false;
        setIsUploading(false);
        setPercent(null);
        onUploadingChange?.(false);
      }
    },
    [attachments, disabled, onChange, userId, BUCKET, evidenceStore, maxFiles, onUploadingChange]
  );

  const handleRemove = useCallback(
    async (url: string) => {
      if (disabled || uploadActive.current) return;
      setRemoveError('');

      // Ảnh có sẵn: chỉ gỡ khỏi danh sách của form, file giữ nguyên trong kho.
      if (deleteOnRemove && sessionUploads.current.has(url)) {
        uploadActive.current = true;
        setPhase('Đang gỡ tệp…');
        setIsUploading(true);
        onUploadingChange?.(true);
        try {
          // Extract path from URL: everything after /object/public/{bucket}/
          const marker = `/object/public/${BUCKET}/`;
          const idx = url.indexOf(marker);
          if (idx !== -1) {
            const path = decodeURIComponent(url.slice(idx + marker.length));
            await deleteFile(BUCKET, path);
          }
        } catch (error) {
          console.error('[AttachmentUpload] delete failed:', error);
          const name = url.split('/').pop()?.split('?')[0] || 'đính kèm';
          setRemoveError(`Chưa xóa được tệp ${name}. Tệp vẫn được giữ trong danh sách; kiểm tra lại trước khi gỡ.`);
          return;
        } finally {
          uploadActive.current = false;
          setIsUploading(false);
          setPhase('');
          onUploadingChange?.(false);
        }
        sessionUploads.current.delete(url);
      }

      onChange(latestAttachments.current.filter((a) => a !== url));
    },
    [disabled, onChange, BUCKET, deleteOnRemove, onUploadingChange]
  );

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      setIsDragOver(false);
      if (e.dataTransfer.files.length > 0) {
        handleUpload(e.dataTransfer.files);
      }
    },
    [handleUpload]
  );

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(true);
  }, []);

  const handleDragLeave = useCallback(() => {
    setIsDragOver(false);
  }, []);

  const handleFileChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      if (e.target.files && e.target.files.length > 0) {
        handleUpload(e.target.files);
      }
      e.currentTarget.value = '';
    },
    [handleUpload]
  );

  const pasteHandlers = useClipboardImagePaste({
    onFiles: (files) => handleUpload(files),
    enabled: !disabled && !isUploading,
    multiple: true,
  });

  const picker = (
    <div className="flex shrink-0 items-center gap-0.5" {...pasteHandlers}>
      <button type="button" title="Đính kèm ảnh" aria-label="Đính kèm ảnh" disabled={disabled || isUploading}
        onClick={() => inputRef.current?.click()} className="grid size-9 place-items-center rounded-lg bg-slate-100 text-emerald-800 hover:bg-emerald-100">
        {isUploading ? <Loader2 className="size-4 animate-spin" /> : <ImagePlus size={17}/>}
      </button>
      <button type="button" title="Chụp ảnh" aria-label="Chụp ảnh" disabled={disabled || isUploading}
        onClick={() => cameraRef.current?.click()} className="grid size-9 place-items-center rounded-lg bg-slate-100 text-emerald-800 hover:bg-emerald-100">
        <Camera size={17}/>
      </button>
      <input ref={cameraRef} type="file" aria-label="Camera công việc" disabled={disabled || isUploading} accept="image/*" capture="environment" onChange={handleFileChange} className="hidden" />
    </div>
  );
  return (
    <div className={jobPhotos?"min-w-0 space-y-2":"space-y-3"}>
      {!disabled && !isUploading && attachments.length < maxFiles && (
        <RecoveredPicker bucket={BUCKET} field="attachment" onBusyChange={busy => {
          uploadActive.current = busy;
          setIsUploading(busy);
          onUploadingChange?.(busy);
        }} onUse={(url, item) => {
          setFailures(current => current.filter(entry => !failedPhotoMatches(entry.file, item)));
          setSummary('Đã gắn ảnh khôi phục.');
          if (!attachments.includes(url)) onChange([...attachments, url]);
        }} />
      )}
      {jobPhotos && (renderPicker ? renderPicker(picker) : <div className="flex items-center gap-2">{picker}<span className="text-xs text-slate-500">Chọn tệp hoặc chụp ảnh</span></div>)}
      {jobPhotos && isUploading && <p role="status" className="text-xs tabular-nums">{phase || 'Đang tải lên…'}</p>}
      {/* Drop zone */}
      {!jobPhotos && !disabled && (
        <div
          role="button"
          aria-disabled={isUploading}
          tabIndex={isUploading ? -1 : 0}
          aria-label="Thêm chứng từ"
          aria-invalid={failures.length > 0}
          aria-describedby={failures.length > 0 ? errorId : undefined}
          onDrop={handleDrop}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onClick={() => { warmUploadConnection(); inputRef.current?.click(); }}
          onPointerDown={warmUploadConnection}
          onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); warmUploadConnection(); inputRef.current?.click(); } }}
          {...pasteHandlers}
          className={cn(
            'flex flex-col items-center justify-center w-full h-28 rounded-lg border-2 border-dashed cursor-pointer transition-colors',
            isDragOver
              ? 'border-primary bg-primary/5'
              : 'border-gray-300 hover:border-gray-400 bg-gray-50',
            isUploading && 'pointer-events-none opacity-60'
            , failures.length > 0 && 'border-destructive'
          )}
        >
          {isUploading ? (
            <div className="flex flex-col items-center gap-1 text-muted-foreground">
              <Loader2 className="h-6 w-6 animate-spin" />
              <span className="text-xs tabular-nums">{phase || (percent === null ? 'Đang tải lên...' : `Đang tải lên... ${percent}%`)}</span>
            </div>
          ) : (
            <div className="flex flex-col items-center gap-1 text-muted-foreground">
              <Upload className="h-6 w-6" />
              <span className="text-xs">Kéo thả, click hoặc Ctrl+V để chọn file</span>
              <span className="text-[10px]">Ảnh tự nén và PDF tối đa 5MB mỗi tệp</span>
            </div>
          )}
        </div>
      )}

      <input
        ref={inputRef}
        type="file"
        disabled={disabled || isUploading}
        aria-label={jobPhotos ? "Chọn ảnh công việc" : undefined}
        accept={ACCEPT_STRING}
        multiple
        onChange={handleFileChange}
        className="hidden"
      />
      {summary && !jobPhotos && <p role="status" className="text-sm">{summary}</p>}
      {removeError && <p role="alert" className="text-sm text-destructive">{removeError}</p>}
      {failures.length > 0 && (
        <div id={errorId} role="alert" className="space-y-2 rounded-md border border-destructive p-3 text-sm text-destructive [overflow-wrap:anywhere]">
          {failures.map(({ file, reason, retryable }, index) => (
            <div key={`${file.name}-${index}`}>
              <p>Chưa tải được tệp {file.name}. {reason}</p>
              <div className="flex gap-3">
                {retryable && <button type="button" disabled={disabled || isUploading} className="underline" aria-label={`Thử lại ${file.name}`} onClick={() => void handleUpload([file])}>Thử lại tệp này</button>}
                <button type="button" disabled={isUploading} className="underline" onClick={() => { discardFailedPhoto(file); setFailures(current => current.filter(item => item.file !== file)); }}>Bỏ khỏi danh sách chờ</button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Thumbnails */}
      {attachments.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {attachments.map((url) => (
            <div
              key={url}
              className="relative w-20 h-20 rounded-lg border overflow-hidden bg-gray-100"
            >
              {isPdfAttachment(url) ? (
                <div className="flex items-center justify-center w-full h-full">
                  <FileText className="h-8 w-8 text-muted-foreground" />
                </div>
              ) : (
                <StorageImage
                  value={url}
                  alt="Đính kèm"
                  className="w-full h-full object-cover"
                />
              )}
              {!disabled && !keep?.includes(url) && (
                <button
                  type="button"
                  onClick={() => handleRemove(url)}
                  disabled={isUploading}
                  aria-label="Gỡ tệp đính kèm"
                  title={deleteOnRemove && sessionUploads.current.has(url) && url.includes(`/object/public/${BUCKET}/`) ? 'Xóa tệp vừa tải khỏi kho và biểu mẫu' : 'Gỡ khỏi biểu mẫu; tệp đã lưu vẫn được giữ'}
                  className="absolute top-0.5 right-0.5 bg-red-600 text-white rounded-full p-1.5 disabled:opacity-50"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
