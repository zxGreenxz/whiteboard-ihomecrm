// Ô ảnh chứng từ cho màn vừa lập phiếu vừa chi trong một lần bấm (trả lương, chi lợi nhuận). Cùng ô ảnh với hộp Chi của
// trang Thu chi; ảnh chọn ở đây chưa thuộc phiếu nào cho tới khi bấm nút.
import type { ReactNode } from 'react';
import { PostingEvidenceUpload } from '@/components/income-expenses/IncomeExpensePostingDialog';
import type { DeferredPostingEvidence } from '@/hooks/income-expenses/deferredPostingEvidence';
import { warmUploadConnection } from '@/lib/storage/resilientUpload';

export interface AnhChungTuProps {
  evidence: DeferredPostingEvidence;
  /** Đang gửi hoặc chưa cho làm: khoá ô ảnh. */
  disabled: boolean;
  /** Chữ trên nút gửi, để câu nhắc nói đúng nút. */
  confirmLabel: string;
  /** Câu báo thiếu ảnh: chữ, hoặc dòng lỗi form đã vẽ sẵn. */
  error?: ReactNode;
}

export function AnhChungTu({ evidence, disabled, confirmLabel, error }: AnhChungTuProps) {
  return (
    <div className="space-y-2 [&_[data-field-name=evidenceIds]]:min-h-11">
      <p className="text-sm font-medium">Ảnh chứng từ <span className="text-destructive">*</span></p>
      <PostingEvidenceUpload
        invalid={!!error}
        items={evidence.items}
        onFiles={evidence.addFiles}
        onRemove={evidence.remove}
        canRemove={(item) => item.addedNow}
        busy={false}
        adopting={false}
        disabled={disabled || evidence.waiting || evidence.committing}
        fallbackCount={evidence.fallbackCount}
        pendingChanges={false}
        confirmLabel={confirmLabel}
        localPreviews={evidence.localPreviews}
        onLocalPreviewError={evidence.dropPreview}
        pendingUploads={evidence.pendingUploads}
        onRetryPending={evidence.retry}
        onRemovePending={evidence.removePending}
        uploadStats={evidence.uploadStats}
        onWarm={warmUploadConnection}
        pendingLocked={disabled || evidence.committing}
      />
      {typeof error === 'string' && error ? <p role="alert" className="text-sm text-destructive">{error}</p> : error}
    </div>
  );
}
