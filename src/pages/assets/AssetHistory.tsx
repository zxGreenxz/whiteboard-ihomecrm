import { useOrganization } from "@/contexts/OrganizationContext";
import { useState } from "react";
import { ArrowRight, SlidersHorizontal } from "lucide-react";
import { QueryRegion } from "@/components/errors/QueryRegion";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DateInput } from "@/components/ui/date-input";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { historyMatches, useAssetMaintenance, useAssetMovements, useUpdateAssetMaintenance, type AssetMovementWithRelations, type AssetMaintenanceWithRelations } from "@/hooks/useAssets";
import { useMyPermissions } from "@/hooks/useMyPermissions";
import { canUse } from "@/lib/permissionCheck";
import { formatCurrency } from "@/lib/utils";

const states: Record<string, string> = { PENDING: "Chờ xử lý", IN_PROGRESS: "Đang xử lý", COMPLETED: "Hoàn thành" };
const pageSize = 20;
type Row = AssetMovementWithRelations | AssetMaintenanceWithRelations;
const date = (row: Row) => "movement_date" in row ? row.movement_date : row.maintenance_date;
const room = (place: AssetMovementWithRelations["from_room"], fallback: string | null) =>
  place ? [place.building?.name, place.name].filter(Boolean).join(" · ") : fallback || "Chưa xác định";

function HistoryRows({ rows, maintenance }: { rows: Row[]; maintenance: boolean }) {
  const [term, setTerm] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [building, setBuilding] = useState("");
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<AssetMaintenanceWithRelations | null>(null);
  const { data: perms } = useMyPermissions();
  const update = useUpdateAssetMaintenance();
  const { selectedOrganizationId: org } = useOrganization();
  const [nextStatus, setNextStatus] = useState("");
  const buildings = new Map<string, string>();
  for (const row of rows) {
    if ("movement_date" in row) {
      for (const place of [row.from_room, row.to_room]) {
        if (place?.building) buildings.set(place.building.id, place.building.name);
      }
    }
  }
  const matches = rows.filter(r => historyMatches(r, term, from, to, building, status));
  const last = Math.max(0, Math.ceil(matches.length / pageSize) - 1);
  const current = Math.min(page, last);
  const cost = matches.reduce((n, r) => n + ("cost" in r ? r.cost ?? 0 : 0), 0);
  const invalid = !!from && !!to && from > to;
  const canUpdate = (row: AssetMaintenanceWithRelations) =>
    !!org && org === row.organization_id && !!row.status && Object.prototype.hasOwnProperty.call(states, row.status) &&
    canUse(perms, "assets", "maintain", row.asset?.building_id) && canUse(perms, "assets", "edit", row.asset?.building_id);
  const change = (setter: (value: string) => void) => (value: string) => { setter(value); setPage(0); };
  const reset = () => { setTerm(""); setFrom(""); setTo(""); setBuilding(""); setStatus(""); setPage(0); };
  return <div className="space-y-3">
    <h2 className="text-lg font-semibold">{maintenance ? "Lịch sử sửa chữa tài sản" : "Lịch sử di chuyển tài sản"}</h2>
    <div className="grid grid-cols-1 items-end gap-2 sm:grid-cols-2 xl:grid-cols-[minmax(0,1fr)_12rem_11rem_11rem]">
      <label className="min-w-0 text-sm">Tài sản<Input type="search" className="mt-1 h-11 text-base" placeholder="Tìm theo tên, mã tài sản" value={term} onChange={e => change(setTerm)(e.target.value)} /></label>
      <label className="min-w-0 text-sm">{maintenance ? "Trạng thái" : "Tòa nhà"}
        <select className="mt-1 block h-11 w-full min-w-0 rounded-md border bg-background px-2 text-base" value={maintenance ? status : building} onChange={e => change(maintenance ? setStatus : setBuilding)(e.target.value)}>
          <option value="">{maintenance ? "Mọi trạng thái" : "Tất cả tòa nhà"}</option>
          {(maintenance ? Object.entries(states) : Array.from(buildings)).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
      </label>
      <div className="grid grid-cols-2 gap-2 sm:col-span-2 xl:contents">
        <div className="min-w-0 text-sm">Từ ngày<DateInput value={from} onChange={change(setFrom)} aria-label="Từ ngày" className="mt-1" inputClassName="h-11 px-2 pr-8 text-base" /></div>
        <div className="min-w-0 text-sm">Đến ngày<DateInput value={to} onChange={change(setTo)} aria-label="Đến ngày" className="mt-1" inputClassName="h-11 px-2 pr-8 text-base" /></div>
      </div>
    </div>
    <div className="flex flex-wrap items-center justify-between gap-2">
      {invalid ? <p role="alert" className="text-sm text-destructive">Ngày kết thúc phải từ ngày bắt đầu trở đi.</p>
      : <p role="status" className="text-sm font-medium [overflow-wrap:anywhere]">{matches.length} {maintenance ? "phiếu" : "lượt di chuyển"}{maintenance && matches.length > 0 && " · Tổng chi phí đã nhập " + formatCurrency(cost)}</p>}
      <Button variant="ghost" className="h-11" onClick={reset}><SlidersHorizontal className="mr-2 size-4" />Xóa bộ lọc</Button>
    </div>
    {!invalid && <div className="space-y-3 md:space-y-0 md:divide-y md:rounded-xl md:border md:bg-card">
      {!matches.length && <p className="p-6 text-center text-muted-foreground">{!rows.length ? maintenance ? "Chưa có lịch sử sửa chữa tài sản" : "Chưa có lịch sử di chuyển tài sản" : "Không có kết quả phù hợp"}</p>}
      {matches.slice(current * pageSize, (current + 1) * pageSize).map(row =>
        <article key={row.id} className="grid min-w-0 gap-3 bg-card p-4 [overflow-wrap:anywhere] max-md:rounded-xl max-md:border md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
          <div>
            <p className="text-sm text-muted-foreground">{date(row).split("-").reverse().join("/")}{row.asset?.code && " · " + row.asset.code}</p>
            <h3 className="font-semibold">{row.asset?.name || "Tài sản chưa xác định"}</h3>
          </div>
          {"movement_date" in row ? <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span><span className="sr-only">Từ </span>{room(row.from_room, row.from_location || "Kho")}</span>
              <ArrowRight className="size-4 text-muted-foreground" />
              <span><span className="sr-only">Đến </span>{room(row.to_room, row.to_location)}</span>
              <Badge variant="secondary">Số lượng {row.quantity}</Badge>
            </div>
            <p className="text-sm text-muted-foreground">{row.reason || "Chưa ghi lý do"}</p>
          </div> : <div className="space-y-2 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Badge variant={row.status === "COMPLETED" ? "default" : "secondary"}>{states[row.status ?? ""] ?? row.status ?? "Chưa phân loại"}</Badge>
              <strong>{row.cost == null ? "Chưa nhập chi phí" : formatCurrency(row.cost)}</strong>
            </div>
            <p>{row.issue_description}</p>
            <p className="text-muted-foreground">
              Phụ trách · {row.assigned_profile?.full_name?.trim() || (row.assigned_to ? "Đã phân công (chưa hiển thị tên)" : "Chưa phân công")}
            </p>
            {row.notes && <p className="whitespace-pre-line">{row.notes}</p>}
            {canUpdate(row) && <Button className="h-11" variant="outline" onClick={() => {
              setNextStatus(row.status === "PENDING" ? "IN_PROGRESS" : row.status === "IN_PROGRESS" ? "COMPLETED" : "");
              setSelected(row);
            }}>{row.status === "PENDING" ? "Bắt đầu xử lý" : row.status === "IN_PROGRESS" ? "Hoàn thành sửa chữa" : "Đổi trạng thái"}</Button>}
          </div>}
        </article>)}
    </div>}
    {last > 0 && <div className="flex items-center justify-between text-sm">
      <Button variant="outline" className="h-11" disabled={!current} onClick={() => setPage(current - 1)}>Trước</Button>
      <span>Trang {current + 1}/{last + 1}</span>
      <Button variant="outline" className="h-11" disabled={current === last} onClick={() => setPage(current + 1)}>Sau</Button>
    </div>}
    {selected && canUpdate(selected) && <Dialog open onOpenChange={open => { if (!open && !update.isPending) setSelected(null); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>Cập nhật trạng thái sửa chữa</DialogTitle>
          <DialogDescription className="[overflow-wrap:anywhere]">{selected.asset?.name} · Chỉ cập nhật trạng thái phiếu sửa chữa. Không tạo phiếu chi.</DialogDescription></DialogHeader>
        <label className="text-sm">Trạng thái mới
          <select className="mt-1 block h-11 w-full rounded-md border bg-background px-2 text-base" disabled={update.isPending} value={nextStatus} onChange={e => setNextStatus(e.target.value)}>
            <option value="" disabled>Chọn trạng thái</option>
            {Object.entries(states).filter(([key]) => key !== selected.status).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
          </select>
        </label>
        <div className="flex justify-end gap-2">
          <Button variant="outline" disabled={update.isPending} onClick={() => setSelected(null)}>Hủy</Button>
          <Button className="h-11" disabled={!nextStatus || update.isPending} onClick={() => update.mutate({ id: selected.id, previousStatus: selected.status ?? undefined, status: nextStatus },
            { onSuccess: () => setSelected(null) })}>Xác nhận</Button>
        </div>
      </DialogContent>
    </Dialog>}
  </div>;
}

export default function AssetHistory({ maintenance }: { maintenance: boolean }) {
  const moves = useAssetMovements(undefined, !maintenance);
  const repairs = useAssetMaintenance(undefined, maintenance);
  const query = maintenance ? repairs : moves;
  return <QueryRegion label={maintenance ? "lịch sử sửa chữa" : "lịch sử di chuyển"} queries={[query]} skeleton="list">
    <HistoryRows maintenance={maintenance} rows={query.data ?? []} />
  </QueryRegion>;
}
