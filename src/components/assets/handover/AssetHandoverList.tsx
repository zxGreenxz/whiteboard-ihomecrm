import { useState } from 'react';
import { AttachmentLightbox } from '@/components/ui/attachment-lightbox';
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { StorageImage } from '@/components/ui/storage-image';
import { Textarea } from '@/components/ui/textarea';
import { useVoidAssetHandover } from '@/hooks/useAssetHandovers';
import {
  ASSET_HANDOVER_TYPE_LABEL, ASSET_RESULT_LABEL, assetConditionLabel, assetLinesSummary, type AssetHandoverRecord,
} from '@/lib/assetHandover';
import { formatDate } from '@/lib/formatDate';
import { cn } from '@/lib/utils';

interface AssetHandoverListProps {
  records: readonly AssetHandoverRecord[];
  /** Hiện tên phòng và toà: dùng khi danh sách gồm nhiều phòng. */
  showRoom?: boolean;
  /** Hiện tên khách: dùng ở trang phòng và trang Tài sản. */
  showCustomer?: boolean;
  /** Người xem có quyền huỷ biên bản lập sai (contracts.handover). */
  canVoid?: boolean;
  /** Mở sẵn chi tiết biên bản đầu tiên. */
  openFirst?: boolean;
  emptyText?: string;
}

/** Danh sách biên bản tài sản, mới nhất trước. Biên bản đã huỷ vẫn hiện, mờ đi và ghi lý do. */
export function AssetHandoverList({ records, showRoom, showCustomer, canVoid, openFirst, emptyText = 'Chưa có biên bản tài sản nào.' }: AssetHandoverListProps) {
  const [lightbox, setLightbox] = useState<{ photos: string[]; index: number | null }>({ photos: [], index: null });
  const [voiding, setVoiding] = useState<AssetHandoverRecord | null>(null);
  const [reason, setReason] = useState('');
  const voidHandover = useVoidAssetHandover();
  if (!records.length) return <p className="text-sm text-muted-foreground">{emptyText}</p>;
  const closeVoid = () => { setVoiding(null); setReason(''); };

  return (
    <>
      <ul className="divide-y">
        {records.map((record, index) => (
          <li key={record.id} className="py-3 first:pt-0 last:pb-0" data-handover={record.type}>
            <details open={openFirst && index === 0}>
              <summary className="cursor-pointer rounded-sm text-sm max-md:py-2.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <span className={cn('font-medium', record.voided_at && 'text-muted-foreground line-through')}>{ASSET_HANDOVER_TYPE_LABEL[record.type]}</span>
                {' '}<span className="tabular-nums">{formatDate(record.handover_date)}</span>
                {' · '}<span className="text-muted-foreground">{assetLinesSummary(record.lines)}{record.photos.length ? `, ${record.photos.length} ảnh` : ''}</span>
                {showRoom && record.room_name && <> · {record.room_name}{record.building_name ? `, ${record.building_name}` : ''}</>}
                {showCustomer && record.customer_name && <> · {record.customer_name}</>}
                {record.voided_at && <Badge variant="outline" className="ml-2">Đã huỷ</Badge>}
              </summary>
              <div className="mt-2 space-y-2 text-sm">
                {record.voided_at && <p className="text-destructive">Đã huỷ: {record.void_reason}</p>}
                <ul className="space-y-1">
                  {record.lines.map((line, i) => (
                    <li key={i} className="flex flex-wrap items-baseline gap-x-2">
                      <span>{line.name}</span>
                      <span className="tabular-nums text-muted-foreground">{line.quantity} {line.unit}</span>
                      {line.result && line.result !== 'OK'
                        ? <span className="text-destructive">{ASSET_RESULT_LABEL[line.result]} {line.affected_quantity}</span>
                        : <span className="text-muted-foreground">{line.result ? ASSET_RESULT_LABEL.OK : assetConditionLabel(line.condition)}</span>}
                      {line.note && <span className="text-muted-foreground">({line.note})</span>}
                    </li>
                  ))}
                </ul>
                {record.photos.length > 0 && <div className="flex flex-wrap gap-2">
                  {record.photos.map((url, i) => (
                    <button key={url} type="button" aria-label={`Xem ảnh ${i + 1}`} onClick={() => setLightbox({ photos: record.photos, index: i })} className="h-16 w-16 overflow-hidden rounded-md border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                      <StorageImage value={url} alt="" className="h-full w-full object-cover" />
                    </button>
                  ))}
                </div>}
                {record.notes && <p>{record.notes}</p>}
                <div className="flex flex-wrap items-center justify-between gap-2 text-muted-foreground">
                  <span>{record.actor_name ? `Người lập: ${record.actor_name}` : 'Không rõ người lập'}</span>
                  {canVoid && !record.voided_at && <Button type="button" variant="ghost" size="sm" className="text-destructive hover:text-destructive max-md:h-11" onClick={() => setVoiding(record)}>Huỷ biên bản</Button>}
                </div>
              </div>
            </details>
          </li>
        ))}
      </ul>
      <AttachmentLightbox attachments={lightbox.photos} index={lightbox.index} onIndexChange={index => setLightbox(current => ({ ...current, index }))} />
      <AlertDialog open={!!voiding} onOpenChange={open => { if (!open && !voidHandover.isPending) closeVoid(); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Huỷ biên bản tài sản?</AlertDialogTitle>
            <AlertDialogDescription>Biên bản vẫn còn trong lịch sử và ghi rõ đã huỷ. Huỷ rồi không mở lại được, cần thì lập biên bản mới. Kho tài sản của phòng không đổi theo.</AlertDialogDescription>
          </AlertDialogHeader>
          <Textarea aria-label="Lý do huỷ" placeholder="Lý do huỷ" value={reason} maxLength={500} disabled={voidHandover.isPending} onChange={e => setReason(e.target.value)} />
          <AlertDialogFooter>
            <AlertDialogCancel disabled={voidHandover.isPending}>Giữ biên bản</AlertDialogCancel>
            <Button type="button" variant="destructive" disabled={!reason.trim() || voidHandover.isPending} onClick={() => voiding && voidHandover.mutate({ id: voiding.id, reason }, { onSuccess: closeVoid })}>
              {voidHandover.isPending ? 'Đang huỷ...' : 'Huỷ biên bản'}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
