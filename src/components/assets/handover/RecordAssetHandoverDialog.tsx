import { useEffect, useState } from 'react';
import AttachmentUpload from '@/components/income-expenses/AttachmentUpload';
import { Button } from '@/components/ui/button';
import { DateInput } from '@/components/ui/date-input';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useAuth } from '@/hooks/useAuth';
import { useContractAssetHandovers, useRecordAssetHandover, useSuggestedAssetLines } from '@/hooks/useAssetHandovers';
import { assetLinesError, currentHandover, MAX_ASSET_PHOTOS, returnLines, withoutBlankLines, type AssetHandoverRecord, type AssetHandoverType, type AssetLine } from '@/lib/assetHandover';
import { vnTodayISO } from '@/lib/vnDate';
import { recordWriteMessage } from '@/lib/recordWriteOutcome';
import { AssetLinesEditor } from './AssetLinesEditor';

interface RecordAssetHandoverDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  contractId: string;
  roomId: string;
  type: AssetHandoverType;
  /** Tên phòng và khách cho dòng phụ đề. */
  subtitle?: string;
  /** Ngày điền sẵn (mặc định hôm nay). Danh sách theo hợp đồng luôn mang ngày bắt đầu hợp đồng. */
  defaultDate?: string;
  onSaved?: (record: AssetHandoverRecord) => void;
}

const TITLE: Record<AssetHandoverType, string> = { AGREED: 'Khai tài sản theo hợp đồng', CHECK_IN: 'Biên bản nhận phòng', CHECK_OUT: 'Biên bản trả phòng' };

/**
 * Lập một biên bản tài sản cho hợp đồng đã có. Danh sách điền sẵn: đã có biên bản nhận hoặc danh sách theo hợp đồng thì lấy
 * bản đó, chưa có thì lấy đồ đang ghi trong kho của phòng.
 */
export function RecordAssetHandoverDialog({ open, onOpenChange, contractId, roomId, type, subtitle, defaultDate, onSaved }: RecordAssetHandoverDialogProps) {
  const { data: user } = useAuth();
  const handovers = useContractAssetHandovers(contractId, open, { fresh: true });
  const suggested = useSuggestedAssetLines(roomId, open, { fresh: true });
  const record = useRecordAssetHandover();
  const [lines, setLines] = useState<AssetLine[] | null>(null);
  const [notesFromRoom, setNotesFromRoom] = useState<string[]>([]);
  const [date, setDate] = useState('');
  const [photos, setPhotos] = useState<string[]>([]);
  const [notes, setNotes] = useState('');
  const [requestId, setRequestId] = useState('');
  // Ảnh lỗi vẫn chặn lưu cho đến khi thử lại hoặc gỡ, nhưng đã ngừng tải.
  const [photosPending, setPhotosPending] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) { setLines(null); return; }
    setDate(defaultDate ?? vnTodayISO()); setPhotos([]); setNotes(''); setError(null); setRequestId(crypto.randomUUID());
  }, [open, defaultDate, contractId, roomId, type]);

  // Đã điền rồi thì lượt tải lại nền có hỏng cũng không cất form đi: ảnh đang tải lên sẽ bị bỏ dở.
  const failed = lines === null && (handovers.isError || suggested.isError);
  // Điền sẵn đúng một lần mỗi lần mở; tải lại nền không được đè phần đang gõ. Mở lại hộp thì bộ nhớ đệm trả bản cũ trước, nên
  // phải đợi lượt tải mới xong: biên bản không sửa được, thiếu món vừa thêm vào kho là sai luôn.
  const settling = handovers.isFetching || suggested.isFetching || handovers.isPaused || suggested.isPaused || failed;
  useEffect(() => {
    if (!open || lines !== null || settling || !handovers.data || !suggested.data) return;
    const current = currentHandover(handovers.data, roomId);
    const base = current ? current.lines.map(({ result: _result, affected_quantity: _affected, ...line }) => line) : suggested.data.lines;
    setNotesFromRoom(current ? [] : suggested.data.notes);
    setLines(type === 'CHECK_OUT' ? returnLines(base) : base);
  }, [open, lines, settling, handovers.data, suggested.data, roomId, type]);

  // Sửa nội dung sau một lần gửi hỏng là một biên bản khác: đổi mã, nếu không máy chủ sẽ từ chối vì trùng mã khác nội dung.
  const edit = <T,>(set: (value: T) => void) => (value: T) => { set(value); setError(null); if (record.isError) { record.reset(); setRequestId(crypto.randomUUID()); } };
  const submit = async () => {
    const filled = withoutBlankLines(lines ?? []);
    const problem = filled.length === 0 ? 'Thêm ít nhất một món rồi lưu.' : assetLinesError(filled) ?? (date ? null : 'Chọn ngày lập biên bản.');
    if (problem) { setError(problem); return; }
    setError(null);
    try {
      const saved = await record.mutateAsync({ contractId, roomId, type, date, lines: filled, photos, notes, requestId });
      onSaved?.(saved); onOpenChange(false);
    } catch (cause) { setError(recordWriteMessage(cause, 'lưu biên bản tài sản')); }
  };

  return (
    <Dialog open={open} onOpenChange={value => { if (!record.isPending && !photosPending && !uploading) onOpenChange(value); }}>
      <DialogContent className="max-h-[92dvh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{TITLE[type]}</DialogTitle>
          <DialogDescription>{subtitle ? `${subtitle}. ` : ''}Lưu rồi thì không sửa được, sai thì lập biên bản mới.</DialogDescription>
        </DialogHeader>
        {failed ? <div role="alert" className="rounded-md border border-destructive p-3 text-sm">
          Chưa tải được tài sản của phòng.
          <Button type="button" variant="outline" size="sm" className="ml-2" onClick={() => { void handovers.refetch(); void suggested.refetch(); }}>Tải lại</Button>
        </div> : lines === null ? <p className="text-sm text-muted-foreground">Đang tải tài sản của phòng...</p> : <fieldset disabled={record.isPending} className="min-w-0 space-y-4">
          {notesFromRoom.length > 0 && <p className="text-sm text-muted-foreground">{notesFromRoom.join('. ')}.</p>}
          <AssetLinesEditor key={`${contractId}-${roomId}`} lines={lines} mode={type === 'CHECK_OUT' ? 'return' : 'handover'} onChange={edit(setLines)} emptyText="Phòng chưa có tài sản nào trong kho. Thêm từng món ở dưới." />
          {type !== 'AGREED' && <div className="max-w-52"><Label htmlFor="asset-handover-date">Ngày {type === 'CHECK_OUT' ? 'trả' : 'nhận'} phòng</Label>
            <DateInput id="asset-handover-date" value={date} onChange={edit(setDate)} /></div>}
          <div><Label>Ảnh hiện trạng</Label>
            {user?.id && <AttachmentUpload attachments={photos} onChange={edit(setPhotos)} userId={user.id} maxFiles={MAX_ASSET_PHOTOS}
              disabled={record.isPending} onPendingChange={setPhotosPending} onUploadingChange={setUploading} />}</div>
          <div><Label htmlFor="asset-handover-notes">Ghi chú</Label>
            <Textarea id="asset-handover-notes" value={notes} maxLength={2000} onChange={e => edit(setNotes)(e.target.value)} /></div>
        </fieldset>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={record.isPending || photosPending || uploading} onClick={() => onOpenChange(false)}>Đóng</Button>
          <Button type="button" disabled={record.isPending || photosPending || uploading || lines === null || failed} onClick={() => void submit()}>{record.isPending ? 'Đang lưu...' : uploading ? 'Đang tải ảnh...' : 'Lưu biên bản'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
