import AttachmentUpload from "@/components/income-expenses/AttachmentUpload";
import { useAuth } from "@/hooks/useAuth";

export function ReservationRefundAttachments({ attachments, onChange, disabled, onUploadingChange, onPendingChange, error }: {
  attachments: string[];
  onChange: (urls: string[]) => void;
  disabled: boolean;
  onUploadingChange: (busy: boolean) => void;
  onPendingChange: (pending: boolean) => void;
  /** Câu báo thiếu ảnh. */
  error?: string;
}) {
  const { data: user } = useAuth();
  return <section className="space-y-2" aria-label="Chứng từ hoàn tiền" data-field-name="refundAttachments" tabIndex={-1}
    aria-invalid={!!error} aria-describedby={error ? "refundAttachments-error" : undefined}>
    <p className="text-sm font-medium">Ảnh chuyển khoản / chứng từ hoàn tiền <span className="text-destructive">*</span></p>
    <p className="text-xs text-muted-foreground">Cần ít nhất 1 ảnh · Tối đa 10 tệp. Ảnh sẽ lưu trên phiếu chi và hiển thị trong thông tin bỏ cọc của phiếu thu gốc.</p>
    <AttachmentUpload attachments={attachments} onChange={onChange} userId={user?.id ?? ""}
      disabled={disabled || !user} maxFiles={10} onUploadingChange={onUploadingChange}
      onPendingChange={onPendingChange} deleteOnRemove={false} />
    {error && <p id="refundAttachments-error" role="alert" className="text-sm text-destructive">{error}</p>}
  </section>;
}
