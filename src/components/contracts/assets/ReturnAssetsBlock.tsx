import AttachmentUpload from '@/components/income-expenses/AttachmentUpload';
import { Label } from '@/components/ui/label';
import { useAuth } from '@/hooks/useAuth';
import { MAX_ASSET_PHOTOS } from '@/lib/assetHandover';
import { HandoverBlock, HandoverLinesField } from './HandoverBlock';
import { handoverSummary, hasHandoverLines, type HandoverLines } from './useHandoverLines';

interface ReturnAssetsBlockProps {
  list: HandoverLines;
  roomId: string | null;
  photos: string[];
  onPhotosChange: (photos: string[]) => void;
  onPhotosPendingChange: (pending: boolean) => void;
  problem: string | null;
  disabled: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Khối «Kiểm đồ khách trả» ở bước trả phòng của thanh lý mới. */
export function ReturnAssetsBlock({ list, roomId, photos, onPhotosChange, onPhotosPendingChange, problem, disabled, open, onOpenChange }: ReturnAssetsBlockProps) {
  const { data: user } = useAuth();
  // Biên bản phải có ít nhất một món mới lưu được ảnh.
  const hasLines = hasHandoverLines(list);
  return (
    <HandoverBlock title="Kiểm đồ khách trả" problem={problem} open={open} onOpenChange={onOpenChange}
      summary={`Đồ của phòng: ${handoverSummary(list, true)}. ${hasLines ? 'Trả phòng xong sẽ lưu thành biên bản.' : 'Trả phòng lúc này sẽ không kèm biên bản tài sản.'}`}>
      <p className="text-sm text-muted-foreground">Món hư hoặc mất sẽ có sẵn ở phần Thu thêm khi quyết toán, để bạn nhập tiền.</p>
      <HandoverLinesField roomId={roomId} mode="return" list={list} disabled={disabled} />
      {hasLines && user?.id && <div>
        <Label>Ảnh hiện trạng</Label>
        <AttachmentUpload attachments={photos} onChange={onPhotosChange} userId={user.id} maxFiles={MAX_ASSET_PHOTOS} disabled={disabled} onPendingChange={onPhotosPendingChange} />
      </div>}
    </HandoverBlock>
  );
}
