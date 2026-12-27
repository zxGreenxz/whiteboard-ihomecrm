import { useState, useMemo, useEffect, useCallback, useRef, Suspense } from 'react';
import { lazyPhonePage } from '@/lib/lazyWithRetry';
import { useSearchParams } from 'react-router-dom';
import { usePhoneViewport } from '@/hooks/use-mobile';
import { Home, Plus, Search, RefreshCw, LayoutGrid, List } from 'lucide-react';
import MainLayout from '@/components/layout/MainLayout';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import EmptyState from '@/components/ui/EmptyState';
import RoomListFilters from '@/components/rooms/RoomListFilters';
import RoomListTable from '@/components/rooms/RoomListTable';
import { RoomTurnoverQueue } from '@/components/rooms/RoomTurnoverQueue';
import { DeleteRoomDialog } from '@/components/rooms/DeleteRoomDialog';
import RoomFormDialog from '@/components/rooms/RoomFormDialog';

import { useMyPermissions } from '@/hooks/useMyPermissions';
import { canUse } from '@/lib/permissionCheck';
import { activityLabel } from '@/lib/roomActivity';
import { useRooms, useUpdateRoomStatus } from '@/hooks/useRooms';
import { useBuildings } from '@/hooks/useBuildings';
import { useAreas } from '@/hooks/useAreas';
import { useFloors } from '@/hooks/useFloors';
import { useRoomsWithActiveContracts } from '@/hooks/useRoomsWithContracts';
import { getRoomDisplayStatus } from '@/lib/roomStatus';
import type { RoomWithRelations } from '@/types/room';
import type { BuildingWithRelations } from '@/types/building';
import { useQueryClient } from '@tanstack/react-query';
import { compareBuildingThenRoom } from '@/lib/roomSort';
import { usePersistedState } from '@/hooks/usePersistedState';
import { QueryRegion } from '@/components/errors/QueryRegion';
import { InlineSkeleton, RefreshBar } from '@/components/loading/LoadingState';

function RoomsDesktop() {
  const [searchParams] = useSearchParams();
  const queryClient = useQueryClient();

  // Pre-filter from URL query param
  const preselectedBuildingId = searchParams.get('building_id') || '';
  const searchInput = useRef<HTMLInputElement>(null);

  // State — bộ lọc giữ qua F5 (sessionStorage); ?building_id trên URL vẫn
  // THẮNG giá trị khôi phục nhờ effect sync bên dưới.
  const [searchTerm, setSearchTerm] = usePersistedState('flt:rooms:search', '');
  const [buildingIds, setBuildingIds] = usePersistedState<string[]>(
    'flt:rooms:buildingIds',
    () => (preselectedBuildingId ? [preselectedBuildingId] : [])
  );
  const [floorFilter, setFloorFilter] = usePersistedState('flt:rooms:floor', 'all');
  const [statusFilter, setStatusFilter] = usePersistedState('flt:rooms:status', 'all');
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [editDialogOpen, setEditDialogOpen] = useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [selectedRoom, setSelectedRoom] = useState<RoomWithRelations | null>(null);
  const [viewMode, setViewMode] = useState<'list' | 'grid'>('list');

  // Chỉ đồng bộ khi vào trang hoặc đổi URL. Tải lại cùng tòa vẫn giữ tầng.
  useEffect(() => {
    if (preselectedBuildingId && (buildingIds.length !== 1 || buildingIds[0] !== preselectedBuildingId)) {
      setBuildingIds([preselectedBuildingId]);
      setFloorFilter('all');
    }
  }, [preselectedBuildingId]);

  // Data
  const areasQuery = useAreas();
  const { data: areasData } = areasQuery;
  const areas = useMemo(
    () => (Array.isArray(areasData) ? areasData : []),
    [areasData]
  );

  const buildingsQuery = useBuildings();
  const { data: buildingsData } = buildingsQuery;
  const buildings = useMemo(
    () => (Array.isArray(buildingsData) ? buildingsData : []) as BuildingWithRelations[],
    [buildingsData]
  );

  // Tầng chỉ cascade được khi chọn ĐÚNG 1 toà (floors thuộc toà cụ thể)
  const singleBuildingId = buildingIds.length === 1 ? buildingIds[0] : undefined;
  const floorsQuery = useFloors(singleBuildingId);
  const { data: floorsData } = floorsQuery;
  const floors = useMemo(
    () => (Array.isArray(floorsData) ? floorsData : []),
    [floorsData]
  );

  const roomsQuery = useRooms();
  const { data: roomsData } = roomsQuery;
  const rooms = useMemo(
    () => (Array.isArray(roomsData) ? roomsData : []) as RoomWithRelations[],
    [roomsData]
  );

  // Hợp đồng đang hiệu lực (toàn bộ toà) để suy ra phòng trống / sắp hết hạn
  const contractsQuery = useRoomsWithActiveContracts();
  const { data: roomsWithContracts = [] } = contractsQuery;
  const endDateByRoomId = useMemo(() => {
    const map = new Map<string, string>();
    roomsWithContracts.forEach((r) => {
      if (r.activeContract?.end_date) map.set(r.id, r.activeContract.end_date);
    });
    return map;
  }, [roomsWithContracts]);

  const updateStatus = useUpdateRoomStatus();
  const permissions = useMyPermissions();
  const activity = useCallback((room: RoomWithRelations) => activityLabel(
    room.status, endDateByRoomId.has(room.id),
    contractsQuery.isSuccess && !permissions.isError && canUse(permissions.data, 'rooms', 'edit', room.building_id)
      && !updateStatus.isPending,
  ), [contractsQuery.isSuccess, endDateByRoomId, permissions.data, permissions.isError, updateStatus.isPending]);

  // Client-side filtering + sắp xếp: gom theo toà nhà rồi theo tên phòng
  // (MB* → G* → L* → 1,2,3,4...)
  const filteredRooms = useMemo(() => {
    const result = rooms.filter((room) => {
      // Search filter: name, code (case-insensitive)
      const term = searchTerm.toLowerCase();
      const matchesSearch =
        !searchTerm ||
        room.name.toLowerCase().includes(term) ||
        room.code?.toLowerCase().includes(term);

      // Building filter (nhiều toà; [] = tất cả)
      const matchesBuilding =
        buildingIds.length === 0 || buildingIds.includes(room.building_id);

      // Floor filter — chỉ có hiệu lực khi đang chọn đúng 1 toà
      const matchesFloor =
        floorFilter === 'all' || room.floor === parseInt(floorFilter);

      // Phòng đang thuê vẫn hoạt động, chỉ hợp đồng mới được kết thúc lượt ở.
      let matchesStatus = true;
      if (statusFilter === 'ACTIVE') {
        matchesStatus = room.status === 'AVAILABLE' || room.status === 'OCCUPIED' || endDateByRoomId.has(room.id);
      } else if (statusFilter === 'INACTIVE') {
        matchesStatus = room.status === 'UNAVAILABLE' && !endDateByRoomId.has(room.id);
      } else if (statusFilter === 'RESERVED') {
        matchesStatus = room.status === 'RESERVED';
      }

      return matchesSearch && matchesBuilding && matchesFloor && matchesStatus;
    });

    return result.sort((a, b) =>
      compareBuildingThenRoom(
        a.building?.name ?? '',
        a.name ?? '',
        b.building?.name ?? '',
        b.name ?? '',
      ),
    );
  }, [rooms, searchTerm, buildingIds, floorFilter, statusFilter, endDateByRoomId]);

  // Thống kê theo danh sách đang hiển thị: tổng phòng, phòng trống, sắp hết hạn
  const roomStats = useMemo(() => {
    let available = 0;
    let expiring = 0;
    let reserved = 0;
    for (const room of filteredRooms) {
      const status = getRoomDisplayStatus(room.status, endDateByRoomId.get(room.id));
      if (status === 'AVAILABLE' && room.status === 'AVAILABLE') available += 1;
      else if (status === 'EXPIRING_SOON') expiring += 1;
      else if (status === 'RESERVED') reserved += 1;
    }
    return { total: filteredRooms.length, available, expiring, reserved };
  }, [filteredRooms, endDateByRoomId]);

  // Handlers — useCallback để dòng memo trong RoomListTable không dựng lại
  // chỉ vì trang re-render (gõ tìm kiếm, mở/đóng dialog).
  const handleEdit = useCallback((room: RoomWithRelations) => {
    setSelectedRoom(room);
    setEditDialogOpen(true);
  }, []);

  const handleDelete = useCallback((room: RoomWithRelations) => {
    setSelectedRoom(room);
    setDeleteDialogOpen(true);
  }, []);

  const { mutate: mutateRoomStatus } = updateStatus;
  const handleToggleStatus = useCallback(
    (room: RoomWithRelations, isActive: boolean) => {
      if (activity(room)) return;
      mutateRoomStatus({
        expected: room,
        status: isActive ? 'AVAILABLE' : 'UNAVAILABLE',
      });
    },
    [activity, mutateRoomStatus],
  );

  const handleRefresh = () => {
    queryClient.invalidateQueries({ queryKey: ['rooms'] });
    queryClient.invalidateQueries({ queryKey: ['rooms-with-contracts'] });
  };

  // Đổi toà nhà → reset tầng (tầng thuộc toà cụ thể; khác toà thì tầng cũ vô nghĩa)
  const handleBuildingIdsChange = (ids: string[]) => {
    setBuildingIds(ids);
    setFloorFilter('all');
  };

  const hasFilters = searchTerm || buildingIds.length > 0 || floorFilter !== 'all' || statusFilter !== 'all';

  return (
    <MainLayout title="Căn hộ" subtitle="Danh mục dữ liệu > Căn hộ" icon={Home}>
      {/* Chủ chốt 02/10/2026: hàng đợi, bộ lọc, thanh công cụ hiện ngay; chỉ phần dữ
          liệu chờ. Nguồn của bộ lọc (toà/khu/tầng) báo lỗi riêng; thẻ số chờ phòng +
          hợp đồng (trạng thái trống/sắp hết hạn suy từ hợp đồng); bảng chờ phòng. */}
      <div className="space-y-4">
        <RoomTurnoverQueue buildingIds={buildingIds} />
        {/* Filters */}
        <RoomListFilters
          searchRef={searchInput}
          searchTerm={searchTerm}
          onSearchChange={setSearchTerm}
          buildingIds={buildingIds}
          onBuildingIdsChange={handleBuildingIdsChange}
          floorFilter={floorFilter}
          onFloorChange={setFloorFilter}
          statusFilter={statusFilter}
          onStatusChange={setStatusFilter}
          areas={areas}
          buildings={buildings}
          floors={floors}
          buildingsLoading={buildingsQuery.data === undefined && !buildingsQuery.isError}
          floorsLoading={!!singleBuildingId && floorsQuery.data === undefined && !floorsQuery.isError}
        />
        <QueryRegion
          label="danh sách toà nhà, khu vực và tầng"
          queries={[buildingsQuery, areasQuery, ...(singleBuildingId ? [floorsQuery] : [])]}
          skeleton="none"
        >
          <></>
        </QueryRegion>

        {/* Stat cards */}
        <QueryRegion
          label="thống kê căn hộ"
          queries={[roomsQuery, contractsQuery]}
          loading={<RoomStatCards stats={null} />}
        >
          <RoomStatCards stats={roomStats} />
        </QueryRegion>

        {/* Toolbar */}
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Button onClick={() => setCreateDialogOpen(true)} size="sm">
              <Plus className="h-4 w-4 mr-1" />
              Thêm
            </Button>
          </div>
          <div className="flex items-center gap-1">
            <Button variant="ghost" size="icon" className="h-8 w-8" title="Tìm kiếm" onClick={() => searchInput.current?.focus()}>
              <Search className="h-4 w-4" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8"
              onClick={handleRefresh}
              title="Làm mới"
            >
              <RefreshCw className="h-4 w-4" />
            </Button>
            <Button
              variant={viewMode === 'grid' ? 'secondary' : 'ghost'}
              size="icon"
              className="h-8 w-8"
              onClick={() => setViewMode('grid')}
              title="Dạng lưới"
            >
              <LayoutGrid className="h-4 w-4" />
            </Button>
            <Button
              variant={viewMode === 'list' ? 'secondary' : 'ghost'}
              size="icon"
              className="h-8 w-8"
              onClick={() => setViewMode('list')}
              title="Dạng danh sách"
            >
              <List className="h-4 w-4" />
            </Button>
          </div>
        </div>

        {/* Table / Content — Làm mới giữ bảng, chỉ vạch mảnh mép trên. */}
        <div className="relative bg-white rounded-lg border">
          <QueryRegion label="danh sách căn hộ" queries={[roomsQuery]} skeleton="table" rows={8}>
          <RefreshBar active={roomsQuery.isFetching && roomsData !== undefined} label="Đang cập nhật danh sách căn hộ" />
          {filteredRooms.length === 0 ? (
            hasFilters ? (
              <div className="p-8 text-center text-muted-foreground">
                Không tìm thấy căn hộ nào
              </div>
            ) : (
              <EmptyState
                icon={Home}
                title="Chưa có căn hộ nào"
                description="Hãy thêm căn hộ đầu tiên để bắt đầu quản lý"
                actionLabel="Thêm căn hộ"
                onAction={() => setCreateDialogOpen(true)}
              />
            )
          ) : (
            <RoomListTable
              rooms={filteredRooms}
              onEdit={handleEdit}
              onDelete={handleDelete}
              activity={activity}
              onToggleStatus={handleToggleStatus}
            />
          )}
          </QueryRegion>
        </div>

        {/* Room Form Dialog */}
        <RoomFormDialog
          open={createDialogOpen}
          onOpenChange={setCreateDialogOpen}
          preselectedBuildingId={singleBuildingId}
        />

        {selectedRoom && (
          <>
            <RoomFormDialog
              open={editDialogOpen}
              activityLabel={activity(selectedRoom)}
              onOpenChange={setEditDialogOpen}
              room={selectedRoom}
            />
            <DeleteRoomDialog
              open={deleteDialogOpen}
              onOpenChange={setDeleteDialogOpen}
              room={selectedRoom}
            />
          </>
        )}
      </div>
    </MainLayout>
  );
}

/** Bốn thẻ số; chưa có số (`null`) thì ô số là vạch xám — khung thẻ hiện ngay, không in 0. */
function RoomStatCards({ stats }: { stats: { total: number; available: number; reserved: number; expiring: number } | null }) {
  const num = (n: number | undefined, label: string) =>
    stats ? n : <InlineSkeleton label={label} width="2.5rem" />;
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      <Card>
        <CardContent className="pt-6">
          <div className="text-2xl font-bold">{num(stats?.total, 'tổng phòng')}</div>
          <p className="text-xs text-muted-foreground">Tổng phòng</p>
        </CardContent>
      </Card>
      <Card className="border-l-4 border-l-red-500">
        <CardContent className="pt-6">
          <div className="text-2xl font-bold text-red-700">{num(stats?.available, 'tổng phòng trống')}</div>
          <p className="text-xs text-muted-foreground">Tổng phòng trống</p>
        </CardContent>
      </Card>
      <Card className="border-l-4 border-l-orange-500">
        <CardContent className="pt-6">
          <div className="text-2xl font-bold text-orange-700">{num(stats?.reserved, 'số phòng đã đặt cọc')}</div>
          <p className="text-xs text-muted-foreground">Đã đặt cọc</p>
        </CardContent>
      </Card>
      <Card className="border-l-4 border-l-purple-500">
        <CardContent className="pt-6">
          <div className="text-2xl font-bold text-purple-700">{num(stats?.expiring, 'số phòng sắp hết hạn')}</div>
          <p className="text-xs text-muted-foreground">Sắp hết hạn</p>
        </CardContent>
      </Card>
    </div>
  );
}

const RoomsMobilePage = lazyPhonePage(() => import('./RoomsMobilePage'));

export default function RoomsPage() {
  const isPhone = usePhoneViewport();
  if (isPhone)
    return (
      <Suspense fallback={null}>
        <RoomsMobilePage />
      </Suspense>
    );
  return <RoomsDesktop />;
}
