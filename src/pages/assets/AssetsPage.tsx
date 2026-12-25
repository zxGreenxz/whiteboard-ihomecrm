import { memo, useCallback, useMemo, useState } from "react";
import { Plus, Search, ArrowRightLeft, Wrench, Package } from "lucide-react";
import { Link, useSearchParams } from "react-router-dom";
import { useOrganization } from "@/contexts/OrganizationContext";
import { useAssetCatalog } from "@/hooks/useAssetCatalog";
import AssetHistory from "./AssetHistory";
import MainLayout from "@/components/layout/MainLayout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { TableCell, TableHead, TableRow } from "@/components/ui/table";
import { VirtualTable, type MeasureRef } from "@/components/ui/virtual-table";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  useAssets,
  filterAssets,
  summarizeAssets,
  type AssetWithRelations,
} from "@/hooks/useAssets";
import { useBuildings } from "@/hooks/useBuildings";
import { useRooms } from "@/hooks/useRooms";
import { CreateAssetDialog } from "@/components/assets/CreateAssetDialog";
import { EditAssetDialog } from "@/components/assets/EditAssetDialog";
import { AssetHandoverHistoryDialog, RecentAssetHandovers } from "@/components/assets/AssetHandoverHistory";
import { AssetMovementDialog } from "@/components/assets/AssetMovementDialog";
import { AssetMaintenanceDialog } from "@/components/assets/AssetMaintenanceDialog";
import { formatCurrency } from "@/lib/utils";
import { useMyPermissions } from "@/hooks/useMyPermissions";
import { canUse } from "@/lib/permissionPages";
import { usePersistedState } from "@/hooks/usePersistedState";
import { QueryRegion } from '@/components/errors/QueryRegion';
import { InlineSkeleton } from '@/components/loading/LoadingState';

const CONDITION_CONFIG = {
  NEW: { label: "Mới", color: "bg-green-100 text-green-800" },
  GOOD: { label: "Tốt", color: "bg-blue-100 text-blue-800" },
  FAIR: { label: "Khá", color: "bg-yellow-100 text-yellow-800" },
  POOR: { label: "Kém", color: "bg-orange-100 text-orange-800" },
  BROKEN: { label: "Hỏng", color: "bg-red-100 text-red-800" },
};

interface AssetRowProps {
  asset: AssetWithRelations;
  index: number;
  measureRef: MeasureRef | undefined;
  onEdit?: (asset: AssetWithRelations) => void;
  onHistory: (asset: AssetWithRelations) => void;
}

/**
 * Một dòng tài sản — memo: gõ tìm kiếm chỉ dựng lại dòng vào/ra cửa sổ ảo
 * hoá, dòng còn nguyên (cùng object, cùng callback) bỏ qua.
 */
const AssetRow = memo(function AssetRow({ asset, index, measureRef, onEdit, onHistory }: AssetRowProps) {
  const condition = CONDITION_CONFIG[asset.condition as keyof typeof CONDITION_CONFIG];
  return (
    <TableRow ref={measureRef} data-index={index}>
      <TableCell className="font-mono">{asset.code || "-"}</TableCell>
      <TableCell className="font-medium">{asset.name}</TableCell>
      <TableCell>{asset.category?.name || "-"}</TableCell>
      <TableCell>{asset.quantity || 1}</TableCell>
      <TableCell className="font-semibold">
        {formatCurrency((asset.purchase_price || 0) * (asset.quantity || 1))}
      </TableCell>
      <TableCell>
        <Badge className={condition?.color || ""}>{condition?.label || asset.condition}</Badge>
      </TableCell>
      <TableCell>
        {asset.building?.name || "-"}
        {asset.room && ` - ${asset.room.name}`}
      </TableCell>
      <TableCell>{asset.supplier?.name || "-"}</TableCell>
      <TableCell>{asset.purchase_date || "-"}</TableCell>
      <TableCell>
        <div className="flex gap-2">
          {onEdit && <Button size="sm" variant="outline" onClick={() => onEdit(asset)}>
            Sửa
          </Button>}
          <Button size="sm" variant="outline" aria-label={`Lịch sử bàn giao của ${asset.name}`} onClick={() => onHistory(asset)}>
            Lịch sử
          </Button>
        </div>
      </TableCell>
    </TableRow>
  );
});

const tabs = [
  ["list", "Danh sách tài sản", "Tài sản"],
  ["movements", "Lịch sử di chuyển", "Di chuyển"],
  ["maintenance", "Lịch sử sửa chữa", "Sửa chữa"],
  ["handovers", "Lịch sử bàn giao", "Bàn giao"],
] as const;

const AssetsPage = () => {
  const [params] = useSearchParams();
  const { selectedOrganizationId: org } = useOrganization();
  const tab = tabs.find(([key]) => key === params.get("tab"))?.[0] ?? "list";
  const list = tab === "list";
  const { data: perms } = useMyPermissions();
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [editDialogOpen, setEditDialogOpen] = useState(false);
  const [movementDialogOpen, setMovementDialogOpen] = useState(false);
  const [maintenanceDialogOpen, setMaintenanceDialogOpen] = useState(false);
  const [selectedAsset, setSelectedAsset] = useState<AssetWithRelations | null>(null);
  const [historyAsset, setHistoryAsset] = useState<AssetWithRelations | null>(null);
  const [categoryFilter, setCategoryFilter] = usePersistedState<string>("flt:assets:" + org + ":category", "ALL");
  const [conditionFilter, setConditionFilter] = usePersistedState<string>("flt:assets:" + org + ":condition", "ALL");
  const [buildingFilter, setBuildingFilter] = usePersistedState<string>("flt:assets:" + org + ":building", "ALL");
  const [roomFilter, setRoomFilter] = usePersistedState<string>("flt:assets:" + org + ":room", "ALL");
  const [searchQuery, setSearchQuery] = usePersistedState("flt:assets:" + org + ":search", "");

  const buildingsQuery = useBuildings({ enabled: list || tab === "handovers" });
  const roomsQuery = useRooms(buildingFilter !== "ALL" ? buildingFilter : undefined, { enabled: list });
  const buildings = (buildingsQuery.data ?? []).filter(b => !!org && b.organization_id === org);
  const rooms = (roomsQuery.data ?? []).filter(r => !!org && "organization_id" in r && r.organization_id === org);

  const assetsQuery = useAssets({
    category_id: categoryFilter !== "ALL" ? categoryFilter : undefined,
    condition: conditionFilter !== "ALL" ? conditionFilter : undefined,
    building_id: buildingFilter !== "ALL" ? buildingFilter : undefined,
  }, list);
  const { data: assets = [] } = assetsQuery;

  const categoriesQuery = useAssetCatalog("asset_categories", list);
  const { data: categories = [] } = categoriesQuery;

  const handleEdit = useCallback((asset: AssetWithRelations) => {
    setSelectedAsset(asset);
    setEditDialogOpen(true);
  }, []);

  // Lọc + tổng hợp chỉ chạy lại khi dữ liệu hoặc bộ lọc đổi. Trước đây cả hai
  // chạy mỗi render trên toàn bộ danh sách (fetchAllRows, không cap 1000) —
  // kể cả khi chỉ mở/đóng dialog.
  const filteredAssets = useMemo(
    () =>
      filterAssets(assets, {
        roomId: roomFilter !== "ALL" ? roomFilter : undefined,
        search: searchQuery,
      }),
    [assets, roomFilter, searchQuery],
  );

  // Calculate summary stats
  const { totalAssets, totalValue, byCondition } = useMemo(
    () => summarizeAssets(filteredAssets),
    [filteredAssets],
  );

  // Chủ chốt 02/10/2026: khung trang (nút, tab, bộ lọc) hiện ngay; chỉ phần dữ liệu chờ.
  // Trước đây cả trang thành "Đang tải..." (ngoài MainLayout) mỗi lần đổi lọc vì key đổi.
  // Ô lọc có nguồn riêng (toà/căn/loại) khoá + vạch xám tới khi danh sách về.
  const buildingsLoading = buildingsQuery.data === undefined && !buildingsQuery.isError;
  const roomsLoading = roomsQuery.data === undefined && !roomsQuery.isError;
  const categoriesLoading = categoriesQuery.data === undefined && !categoriesQuery.isError;
  const buildingSelect = (
    <SearchableSelect
      value={buildingFilter}
      onValueChange={(val) => { setBuildingFilter(val); setRoomFilter("ALL"); }}
      className="w-full md:w-[180px]"
      disabled={buildingsLoading}
      placeholder={buildingsLoading ? <InlineSkeleton label="danh sách toà nhà" width="6rem" /> : "Toà nhà"}
      options={[
        { value: 'ALL', label: 'Tất cả toà nhà' },
        ...buildings.map((b) => ({ value: b.id, label: b.name })),
      ]}
    />
  );

  return (
    <MainLayout
      title="Quản lý Tài sản"
      subtitle="Theo dõi và quản lý tài sản nội thất"
      icon={Package}
    >
      {/* Action Buttons */}
      <div className="crm-actions flex flex-wrap justify-end gap-2 max-md:grid max-md:grid-cols-2">
        {(list || tab === "movements") && canUse(perms, "assets", "move") && canUse(perms, "assets", "create") && (
          <Button variant="outline" className="h-11" onClick={() => setMovementDialogOpen(true)}>
            <ArrowRightLeft className="w-4 h-4 mr-2" />
            {list ? "Di chuyển" : "Ghi nhận di chuyển"}
          </Button>
        )}
        {(list || tab === "maintenance") && canUse(perms, "assets", "maintain") && canUse(perms, "assets", "create") && (
          <Button variant="outline" className="h-11" onClick={() => setMaintenanceDialogOpen(true)}>
            <Wrench className="w-4 h-4 mr-2" />
            {list ? "Bảo trì" : "Tạo phiếu sửa chữa"}
          </Button>
        )}
        {list && canUse(perms, "assets", "create") && (
          <Button className="h-auto min-h-11 whitespace-normal" onClick={() => setCreateDialogOpen(true)}>
            <Plus className="w-4 h-4 mr-2" />
            Tạo tài sản
          </Button>
        )}
      </div>

      {/* Summary Cards — chưa có số thì khung thẻ hiện, ô số là vạch xám. */}
      {list && <QueryRegion label="tổng quan tài sản" queries={[assetsQuery]} loading={<AssetSummaryCards summary={null} />}>
        <AssetSummaryCards
          summary={{
            total: totalAssets,
            value: formatCurrency(totalValue),
            good: (byCondition.GOOD || 0) + (byCondition.NEW || 0),
            bad: (byCondition.BROKEN || 0) + (byCondition.POOR || 0),
          }}
        />
      </QueryRegion>}

      <nav aria-label="Các mục tài sản" className="grid grid-cols-4 gap-1 rounded-xl bg-muted p-1 md:flex">
        {tabs.map(([key, name, short]) => {
          const next = new URLSearchParams(params);
          if (key === "list") next.delete("tab");
          else next.set("tab", key);
          return <Link key={key} to={{ search: next.toString() }} aria-current={tab === key ? "page" : undefined}
            onClick={e => { if (tab === key) e.preventDefault(); }}
            className="flex min-h-11 min-w-0 items-center justify-center rounded-lg px-1 text-center text-sm font-medium text-muted-foreground hover:text-foreground aria-[current=page]:bg-background aria-[current=page]:text-foreground aria-[current=page]:shadow-sm md:px-4">
            <span className="md:hidden">{short}</span><span className="max-md:hidden">{name}</span>
          </Link>;
        })}
      </nav>

      {list ? <div className="space-y-4">
          {/* Filters */}
          <div className="flex flex-wrap gap-4 max-md:grid max-md:grid-cols-2 max-md:gap-2">
            <div className="relative flex-1 min-w-[200px] max-md:col-span-2">
              <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 text-muted-foreground w-4 h-4" />
              <Input
                placeholder="Tìm kiếm theo tên, mã, loại..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="pl-9"
              />
            </div>
            {buildingSelect}
            <SearchableSelect
              value={roomFilter}
              onValueChange={setRoomFilter}
              className="w-full md:w-[180px]"
              disabled={roomsLoading}
              placeholder={roomsLoading ? <InlineSkeleton label="danh sách căn hộ" width="6rem" /> : "Căn hộ"}
              options={[
                { value: 'ALL', label: 'Tất cả căn hộ' },
                ...rooms.map((r) => ({ value: r.id, label: r.name })),
              ]}
            />
            <SearchableSelect
              value={categoryFilter}
              onValueChange={setCategoryFilter}
              className="w-full md:w-[180px]"
              disabled={categoriesLoading}
              placeholder={categoriesLoading ? <InlineSkeleton label="loại tài sản" width="6rem" /> : "Loại tài sản"}
              options={[
                { value: 'ALL', label: 'Tất cả loại' },
                ...categories.map((cat) => ({ value: cat.id, label: cat.name })),
              ]}
            />
            <SearchableSelect
              value={conditionFilter}
              onValueChange={setConditionFilter}
              className="w-full md:w-[160px]"
              placeholder="Tình trạng"
              options={[
                { value: 'ALL', label: 'Tất cả' },
                ...Object.entries(CONDITION_CONFIG).map(([key, config]) => ({ value: key, label: config.label })),
              ]}
            />
          </div>

          {/* Nguồn của ô lọc chỉ báo lỗi ở đây; bảng chờ riêng danh sách tài sản. */}
          <QueryRegion label="toà nhà, căn hộ và loại tài sản" queries={[categoriesQuery, buildingsQuery, roomsQuery]} skeleton="none"><></></QueryRegion>

          {/* Assets Table — ảo hoá từ 50 dòng (VirtualTable) */}
          <QueryRegion label="danh sách tài sản" queries={[assetsQuery]} skeleton="table" rows={8}>
          <Card>
            <VirtualTable phoneCards
              rows={filteredAssets}
              header={
                <TableRow>
                  <TableHead>Mã TS</TableHead>
                  <TableHead>Tên tài sản</TableHead>
                  <TableHead>Loại</TableHead>
                  <TableHead>Số lượng</TableHead>
                  <TableHead>Giá trị</TableHead>
                  <TableHead>Tình trạng</TableHead>
                  <TableHead>Vị trí</TableHead>
                  <TableHead>Nhà cung cấp</TableHead>
                  <TableHead>Ngày mua</TableHead>
                  <TableHead>Thao tác</TableHead>
                </TableRow>
              }
              emptyRow={
                <TableRow>
                  <TableCell colSpan={10} className="text-center py-8 text-muted-foreground">
                    Không tìm thấy tài sản nào
                  </TableCell>
                </TableRow>
              }
              renderRow={(asset, index, measureRef) => (
                <AssetRow key={asset.id} asset={asset} index={index} measureRef={measureRef} onEdit={canUse(perms, "assets", "edit", asset.building_id) ? handleEdit : undefined} onHistory={setHistoryAsset} />
              )}
            />
          </Card>
          </QueryRegion>
      </div> : tab === "handovers" ? <div className="space-y-4">
          {buildingSelect}
          <QueryRegion label="danh sách toà nhà" queries={[buildingsQuery]} skeleton="none"><></></QueryRegion>
          <RecentAssetHandovers buildingId={buildingFilter !== "ALL" ? buildingFilter : null} />
      </div> : <AssetHistory key={tab} maintenance={tab === "maintenance"} />}

      {/* Dialogs */}
      <CreateAssetDialog open={createDialogOpen} onOpenChange={setCreateDialogOpen} />
      {selectedAsset && (
        <EditAssetDialog open={editDialogOpen} onOpenChange={setEditDialogOpen} asset={selectedAsset} allowDelete={canUse(perms, "assets", "delete", selectedAsset.building_id)} />
      )}
      {historyAsset && <AssetHandoverHistoryDialog asset={historyAsset} onClose={() => setHistoryAsset(null)} />}
      <AssetMovementDialog open={movementDialogOpen} onOpenChange={setMovementDialogOpen} />
      <AssetMaintenanceDialog open={maintenanceDialogOpen} onOpenChange={setMaintenanceDialogOpen} />
    </MainLayout>
  );
};

/** Bốn thẻ tổng quan; `null` = chưa có số — khung thẻ hiện, ô số là vạch xám. */
function AssetSummaryCards({ summary }: { summary: { total: number; value: string; good: number; bad: number } | null }) {
  const items = [
    { key: 'total', title: 'Tổng số tài sản', cls: '', value: summary?.total },
    { key: 'value', title: 'Giá trị tổng', cls: 'text-blue-600', value: summary?.value },
    { key: 'good', title: 'Tốt / Mới', cls: 'text-green-600', value: summary?.good },
    { key: 'bad', title: 'Hỏng / Kém', cls: 'text-red-600', value: summary?.bad },
  ] as const;
  return (
    <div className="grid grid-cols-2 md:grid-cols-4 gap-2 md:gap-4">
      {items.map((item) => (
        <Card key={item.key}>
          <CardHeader className="pb-2 max-md:p-3 max-md:pb-1">
            <CardTitle className="text-sm font-medium text-muted-foreground">{item.title}</CardTitle>
          </CardHeader>
          <CardContent className="max-md:p-3 max-md:pt-0">
            <div className={`text-lg md:text-2xl font-bold [overflow-wrap:anywhere] ${item.cls}`}>
              {summary ? item.value : <InlineSkeleton label={item.title.toLowerCase()} width={item.key === 'value' ? '7rem' : '2.5rem'} />}
            </div>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

export default function OrganizationAssetsPage() {
  const { selectedOrganizationId } = useOrganization();
  return <AssetsPage key={selectedOrganizationId} />;
}
