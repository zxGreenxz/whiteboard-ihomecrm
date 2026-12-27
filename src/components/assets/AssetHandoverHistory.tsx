// Ba chỗ xem lại biên bản tài sản ngoài hợp đồng: theo phòng, theo món và biên bản mới nhất của công ty.
import { AssetHandoverList } from '@/components/assets/handover/AssetHandoverList';
import { QueryRegion, type RegionQuery } from '@/components/errors/QueryRegion';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Dialog, DIALOG_SCROLL_BODY, DIALOG_STICKY_FOOTER, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { HANDOVER_HISTORY_LIMIT, useAssetHandoverHistory, useRecentAssetHandovers, useRoomAssetHandovers } from '@/hooks/useAssetHandovers';
import type { AssetHandoverRecord } from '@/lib/assetHandover';

interface HistoryProps {
  query: RegionQuery & { data: AssetHandoverRecord[] | undefined };
  label: string;
  emptyText: string;
  showRoom?: boolean;
  /** Câu chỉ cách tìm biên bản cũ hơn khi danh sách bị cắt. */
  olderHint?: string;
}

function History({ query, label, emptyText, showRoom, olderHint }: HistoryProps) {
  const records = query.data ?? [];
  return (
    <QueryRegion label={label} queries={[query]} skeleton="lines" rows={4}>
      <AssetHandoverList records={records} showRoom={showRoom} showCustomer emptyText={emptyText} />
      {records.length >= HANDOVER_HISTORY_LIMIT && (
        <p className="mt-3 border-t pt-3 text-sm text-muted-foreground">Chỉ hiện {HANDOVER_HISTORY_LIMIT} biên bản gần nhất.{olderHint ? ` ${olderHint}` : ''}</p>
      )}
    </QueryRegion>
  );
}

export function RoomAssetHandovers({ roomId }: { roomId: string }) {
  return <History query={useRoomAssetHandovers(roomId)} label="lịch sử bàn giao của phòng" emptyText="Phòng này chưa có biên bản tài sản nào." />;
}

export function RecentAssetHandovers({ buildingId }: { buildingId: string | null }) {
  return (
    <section className="space-y-3">
      <h2 className="text-lg font-semibold">Lịch sử bàn giao tài sản</h2>
      <p className="text-sm text-muted-foreground">Muốn lập hoặc huỷ biên bản, mở hợp đồng của khách và tìm thẻ «Tài sản bàn giao».</p>
      <Card>
        <CardContent className="p-4">
          <History query={useRecentAssetHandovers(buildingId)} label="lịch sử bàn giao tài sản" showRoom
            emptyText={buildingId ? 'Toà này chưa có biên bản tài sản nào.' : 'Chưa có biên bản tài sản nào.'}
            olderHint={buildingId ? 'Biên bản cũ hơn xem ở trang phòng.' : 'Chọn toà nhà để xem thêm biên bản cũ.'} />
        </CardContent>
      </Card>
    </section>
  );
}

export function AssetHandoverHistoryDialog({ asset, onClose }: { asset: { id: string; name: string }; onClose: () => void }) {
  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent className={`max-w-2xl [&>*]:min-w-0 ${DIALOG_SCROLL_BODY}`}>
        <DialogHeader>
          <DialogTitle className="pr-6 leading-snug [overflow-wrap:anywhere]">Lịch sử bàn giao: {asset.name}</DialogTitle>
          <DialogDescription>Các biên bản có ghi món này, mới nhất ở trên.</DialogDescription>
        </DialogHeader>
        <History query={useAssetHandoverHistory(asset.id)} label="lịch sử bàn giao của tài sản" emptyText="Món này chưa có trong biên bản nào." showRoom />
        <DialogFooter className={DIALOG_STICKY_FOOTER}>
          <Button type="button" variant="outline" className="h-11 flex-1 sm:flex-none" onClick={onClose}>Đóng</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
