import { Link } from 'react-router-dom';
import { roomDetailLink } from '@/lib/roomNavigation';
import { memo } from 'react';
import { TableCell, TableHead, TableRow } from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Pencil, Trash2 } from 'lucide-react';
import { VirtualTable, type MeasureRef } from '@/components/ui/virtual-table';
import type { RoomWithRelations } from '@/types/room';

interface RoomListTableProps {
  rooms: RoomWithRelations[];
  onEdit: (room: RoomWithRelations) => void;
  onDelete: (room: RoomWithRelations) => void;
  activity: (room: RoomWithRelations) => string | null;
  onToggleStatus: (room: RoomWithRelations, isActive: boolean) => void;
}

const formatCurrency = (amount: number) => {
  return new Intl.NumberFormat('vi-VN', {
    style: 'currency',
    currency: 'VND',
  }).format(amount);
};

interface RoomRowProps {
  room: RoomWithRelations;
  index: number;
  measureRef: MeasureRef | undefined;
  onEdit: (room: RoomWithRelations) => void;
  onDelete: (room: RoomWithRelations) => void;
  activityLabel: string | null;
  onToggleStatus: RoomListTableProps['onToggleStatus'];
}

/**
 * Một dòng phòng — memo: gõ tìm kiếm / đổi bộ lọc chỉ dựng lại dòng vào/ra
 * cửa sổ, dòng còn nguyên (cùng object phòng, cùng callback) bỏ qua.
 */
const RoomRow = memo(function RoomRow({
  room,
  index,
  measureRef,
  onEdit,
  onDelete,
  onToggleStatus,
  activityLabel,
}: RoomRowProps) {
  return (
    <TableRow ref={measureRef} data-index={index}>
      <TableCell className="font-medium">
        <Link className="text-primary hover:underline" {...roomDetailLink(room.id, 'list')}>{room.name}</Link>
        {room.code && (
          <span className="text-sm text-muted-foreground ml-2">
            ({room.code})
          </span>
        )}
      </TableCell>
      <TableCell className="text-sm text-muted-foreground">
        {room.building?.name || '-'}
      </TableCell>
      <TableCell className="text-center text-sm">
        {room.floor}
      </TableCell>
      <TableCell className="text-right text-sm">
        {room.area ? `${room.area} m²` : '-'}
      </TableCell>
      <TableCell className="text-right font-medium">
        {formatCurrency(room.rent_price)}
      </TableCell>
      <TableCell className="text-right">
        {formatCurrency(room.deposit_amount)}
      </TableCell>
      <TableCell className="text-center text-sm">
        {room.max_occupants ?? '-'}
      </TableCell>
      <TableCell className="text-center">
        {activityLabel ? <span className="whitespace-nowrap text-xs font-medium">{activityLabel}</span> : (
          <Switch
            aria-label={`Hoạt động phòng ${room.name}`}
            checked={room.status === 'AVAILABLE'}
            onCheckedChange={(checked) => onToggleStatus(room, checked)}
          />
        )}
      </TableCell>
      <TableCell>
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8 text-green-600 hover:text-green-700 hover:bg-green-50"
            onClick={() => onEdit(room)}
            title="Sửa"
          >
            <Pencil className="h-4 w-4" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8 text-red-600 hover:text-red-700 hover:bg-red-50"
            onClick={() => onDelete(room)}
            title="Xoá"
          >
            <Trash2 className="h-4 w-4" />
          </Button>
        </div>
      </TableCell>
    </TableRow>
  );
});

function RoomListTable({
  rooms,
  onEdit,
  onDelete,
  onToggleStatus,
  activity,
}: RoomListTableProps) {
  return (
    <div className="rounded-md border">
      <VirtualTable
        rows={rooms}
        header={
          <TableRow>
            <TableHead>Tên phòng</TableHead>
            <TableHead>Toà nhà</TableHead>
            <TableHead className="text-center">Tầng</TableHead>
            <TableHead className="text-right">Diện tích</TableHead>
            <TableHead className="text-right">Giá thuê</TableHead>
            <TableHead className="text-right">Tiền cọc</TableHead>
            <TableHead className="text-center">Số khách tối đa</TableHead>
            <TableHead className="text-center">Hoạt động</TableHead>
            <TableHead className="w-[100px]">Thao tác</TableHead>
          </TableRow>
        }
        renderRow={(room, index, measureRef) => (
          <RoomRow
            key={room.id}
            room={room}
            index={index}
            measureRef={measureRef}
            onEdit={onEdit}
            onDelete={onDelete}
            activityLabel={activity(room)}
            onToggleStatus={onToggleStatus}
          />
        )}
      />
    </div>
  );
}

export default memo(RoomListTable);
