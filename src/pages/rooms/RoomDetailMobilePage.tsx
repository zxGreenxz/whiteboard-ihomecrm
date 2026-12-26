import { lazy, Suspense, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import {
  ArrowLeft, Building2, CalendarDays, ChevronRight, DoorOpen, FileText, History as HistoryIcon, Home,
  Map as MapIcon, Package, Pencil, Receipt, Users, type LucideIcon,
} from "lucide-react";
import { QueryRegion, type RegionQuery } from "@/components/errors/QueryRegion";
import { LoadingState } from "@/components/loading/LoadingState";
import { RoomAssetHandovers } from "@/components/assets/AssetHandoverHistory";
import { RoomTurnoverPanel } from "@/components/rooms/RoomTurnoverPanel";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useMyPermissions } from "@/hooks/useMyPermissions";
import type { useRoom } from "@/hooks/useRooms";
import type {
  RoomDetailContract, useRoomDetailContracts, useRoomDetailTenants,
  useRoomDetailAssets, useRoomDetailInvoices,
} from "@/hooks/usePropertyDetailQueries";
import { assetConditionLabel } from "@/lib/assetHandover";
import { canUse } from "@/lib/permissionCheck";
import { resolveRoomPrice } from "@/lib/roomPrice";
import { activityLabel } from '@/lib/roomActivity';
import { formatCurrency } from "@/lib/utils";
import { isContractInEffect } from "@/types/contract";
import { mobileRoomState, roomMobileStatus } from "./roomMobileStatus";
import "@/styles/mobileApp.css";
import "@/styles/estateMobile.css";
import "@/styles/roomDetailMobile.css";

const RoomFormDialog = lazy(() => import("@/components/rooms/RoomFormDialog"));
const RoomReservationPanel = lazy(() => import("@/components/deposits/RoomReservationPanel")
  .then(module => ({ default: module.RoomReservationPanel })));

interface Props {
  onBack: () => void;
  roomQuery: ReturnType<typeof useRoom>;
  contractsQuery: ReturnType<typeof useRoomDetailContracts>;
  tenantsQuery: ReturnType<typeof useRoomDetailTenants>;
  assetsQuery: ReturnType<typeof useRoomDetailAssets>;
  invoicesQuery: ReturnType<typeof useRoomDetailInvoices>;
  tenantNames: ReadonlyMap<string, string | undefined>;
}

const sections = [
  ["overview", "Tổng quan", Home],
  ["tenants", "Khách", Users],
  ["contracts", "Hợp đồng", FileText],
  ["assets", "Tài sản", Package],
  ["invoices", "Hoá đơn", Receipt],
] as const;

const statuses: Record<string, string> = {
  DRAFT: "Nháp", ACTIVE: "Hiệu lực", TRANSFERRED: "Đã nhượng", TERMINATED: "Đã thanh lý",
  EXTENDED: "Đã gia hạn", PENDING_APPROVAL: "Chờ duyệt",
  EXPIRED: "Hết hạn", APPROVED: "Đã duyệt", PAID: "Đã thanh toán", PARTIAL_PAID: "Đã thu một phần",
  OVERDUE: "Quá hạn", CANCELLED: "Đã huỷ",
};

const date = (value: string | null) => value ? value.slice(0, 10).split("-").reverse().join("/") : "—";
const money = (value: number | null) => value == null ? "—" : formatCurrency(value);

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <div className="cd-kv">
    <span className="cd-kv-l">{label}</span>
    <span className="cd-kv-v">{children ?? "—"}</span>
  </div>;
}

function Details({ value, title, icon: Icon, query, children, after }: {
  value: string; title: string; icon: LucideIcon; query: RegionQuery & { data: unknown[] | undefined }; children: ReactNode;
  /** Thẻ có nguồn riêng ở dưới, vẫn hiện khi danh sách chính chưa tải được. */
  after?: ReactNode;
}) {
  const count = query.data?.length;
  return <TabsContent value={value} className="mbody">
    <QueryRegion label={title.toLowerCase()} queries={[query]} skeleton="detail">
      <section className="cd-card">
        <div className="cd-card-h">
          <h2 className="cd-card-t"><Icon size={17} />{title}</h2>
          <span className="cd-count">{count}</span>
        </div>
        {count === 0
          ? <p className="rd-muted">Chưa có {title.toLowerCase()}.</p>
          : <div className="cd-clist">{children}</div>}
      </section>
    </QueryRegion>
    {after}
  </TabsContent>;
}

function ContractPeriod({ contract }: { contract: RoomDetailContract }) {
  return <div className="cd-citem-range">
    <CalendarDays size={14} />{date(contract.start_date)} – {date(contract.end_date)}
  </div>;
}

export default function RoomDetailMobilePage({
  roomQuery, contractsQuery, tenantsQuery, assetsQuery, invoicesQuery, tenantNames, onBack,
}: Props) {
  const [editing, setEditing] = useState(false);
  const { data: permissions } = useMyPermissions();
  const room = roomQuery.data;
  const canEdit = !!room && canUse(permissions, "rooms", "edit", room.building_id);
  const canViewBuilding = !!room && canUse(permissions, "buildings", "view", room.building_id);
  const contracts = contractsQuery.data ?? [];
  const active = contracts.find(c => isContractInEffect(c.status));
  const status = roomMobileStatus[mobileRoomState(room?.status, active?.end_date)];
  const price = resolveRoomPrice({ roomRentPrice: room?.rent_price, contractRentPrice: active?.rent_price });
  const amenities = Array.isArray(room?.amenities)
    ? room.amenities.filter((a): a is string => typeof a === "string" && !!a.trim()) : [];
  const building = room?.building;
  const showTitle = room && !roomQuery.isError;

  return <div className="cm-stage">
    <div className="cm-app rd">
      <div className="route route-anim">
        <header className="mtop">
          <button className="mback" onClick={onBack} aria-label="Quay lại"><ArrowLeft /></button>
          <div className="mtitle">
            <h1>{showTitle ? `Căn hộ ${room.name}` : "Chi tiết căn hộ"}</h1>
            {showTitle && <p>{[building?.name, room.floor != null && `Tầng ${room.floor}`].filter(Boolean).join(" · ")}</p>}
          </div>
          {showTitle && canEdit && <div className="mtop-act">
            <button className="mtop-btn" aria-label="Sửa căn hộ" onClick={() => setEditing(true)}><Pencil />Sửa</button>
          </div>}
        </header>
        <QueryRegion label="chi tiết căn hộ" queries={[roomQuery]} skeleton="detail">
          {!room ? <p className="stub">Không tìm thấy căn hộ</p> : <>
            <Tabs defaultValue="overview" className="route">
              <TabsList aria-label="Chi tiết căn hộ" className="rd-tabs">
                {sections.map(([value, label, Icon]) => <TabsTrigger key={value} value={value}>
                  <Icon size={18} />{label}
                </TabsTrigger>)}
              </TabsList>
              {/* Giữ biểu mẫu dọn/sửa và giữ chỗ khi người dùng chuyển mục. */}
              <TabsContent value="overview" forceMount className="mbody">
                <QueryRegion label="hợp đồng hiện tại của phòng" queries={[contractsQuery]} skeleton="detail">
                  <section className="cd-card">
                    <div className="cdh">
                      <span className="cdh-av"><DoorOpen size={23} /></span>
                      <div className="cdh-body">
                        <h2 className="cdh-name">{room.name}</h2>
                        <div className="cdh-sub">
                          <span className={`rst ${status.cls}`}>{status.label}</span>
                          {room.code && room.code !== room.name && <span className="rd-muted">{room.code}</span>}
                        </div>
                      </div>
                    </div>
                    <div className="cd-grid rd-price">
                      <Field label={active ? "Giá thuê / tháng" : "Giá niêm yết"}>{money(price.primary)}</Field>
                      <Field label="Tiền cọc căn hộ">{money(room.deposit_amount)}</Field>
                    </div>
                    {price.listed != null && <p className="rd-muted mt-1">Niêm yết {money(price.listed)}</p>}
                    {active && <div className="rd-current">
                      {active.tenant && <Link className="rd-link" to={`/customers/${active.tenant.id}`}>
                        <Users size={17} /><strong>{active.tenant.full_name}</strong><ChevronRight size={16} />
                      </Link>}
                      <Link className="rd-link" to={`/contracts/${active.id}`}>
                        <FileText size={17} /><div>Hợp đồng {active.contract_number || active.id.slice(0, 8)}
                          <ContractPeriod contract={active} />
                        </div><ChevronRight size={16} />
                      </Link>
                    </div>}
                  </section>
                </QueryRegion>

                <section className="cd-card">
                  <div className="cd-card-h">
                    <h2 className="cd-card-t"><Building2 size={17} />Thông tin căn hộ</h2>
                    {canViewBuilding && <Link className="rd-map" to="/building-map" state={{ roomBuildingId: room.building_id }}>
                      <MapIcon size={15} />Sơ đồ
                    </Link>}
                  </div>
                  {building && <div className="rd-building">
                    {canViewBuilding ? <Link to={`/buildings/${building.id}`}>{building.name} <ChevronRight size={15} /></Link> : building.name}
                    {building.code && building.code !== building.name && <span>{building.code}</span>}
                  </div>}
                  <div className="cd-grid">
                    <Field label="Tầng">{room.floor}</Field>
                    <Field label="Diện tích">{room.area != null ? `${room.area} m²` : null}</Field>
                    <Field label="Số người tối đa">{room.max_occupants}</Field>
                    <Field label="Loại căn hộ">{room.room_type}</Field>
                  </div>
                  {amenities.length > 0 && <div className="rd-extras">
                    <h3 className="cd-kv-l">Tiện nghi</h3>
                    {amenities.map((item, index) => <span className="cdh-room" key={index}>{item}</span>)}
                  </div>}
                  {room.description && <div className="rd-extras">
                    <h3 className="cd-kv-l">Ghi chú</h3><p>{room.description}</p>
                  </div>}
                </section>
                <div className="rd-operations">
                  <RoomTurnoverPanel roomId={room.id} canEdit={canEdit} />
                  <Suspense fallback={<LoadingState label="giữ chỗ" rows={2} />}>
                    <RoomReservationPanel roomId={room.id} buildingId={room.building_id} />
                  </Suspense>
                </div>
              </TabsContent>

              <Details value="tenants" title="Khách đang thuê" icon={Users} query={tenantsQuery}>
                {tenantsQuery.data?.map(t => <Link className="cd-citem" key={t.id} to={`/customers/${t.id}`}>
                  <div className="cd-citem-h"><strong>{t.full_name}</strong><ChevronRight size={16} /></div>
                  {t.phone && <div className="cdh-phone">{t.phone}</div>}
                  {t.email && <div className="rd-muted">{t.email}</div>}
                </Link>)}
              </Details>

              <Details value="contracts" title="Hợp đồng" icon={FileText} query={contractsQuery}>
                {contracts.map(c => <Link className="cd-citem" key={c.id} to={`/contracts/${c.id}`}>
                  <div className="cd-citem-h">
                    <strong className="cd-citem-code">{c.contract_number || c.id.slice(0, 8)}</strong>
                    <span className="rd-tag">{statuses[c.status] ?? c.status}</span>
                  </div>
                  {c.tenant && <p className="cd-citem-room">{c.tenant.full_name}</p>}
                  <ContractPeriod contract={c} />
                  <p className="cd-citem-price">{money(c.rent_price)}<span className="cd-citem-per">/ tháng</span></p>
                </Link>)}
              </Details>

              <Details value="assets" title="Tài sản" icon={Package} query={assetsQuery} after={<section className="cd-card">
                <div className="cd-card-h"><h2 className="cd-card-t"><HistoryIcon size={17} />Lịch sử bàn giao</h2></div>
                <RoomAssetHandovers roomId={room.id} />
              </section>}>
                {assetsQuery.data?.map(a => <div key={a.id} className="cd-citem">
                  <div className="cd-citem-h"><strong>{a.name}</strong><span className="rd-tag">× {a.quantity}</span></div>
                  <p className="cd-citem-room">{[a.asset_code, assetConditionLabel(a.condition)].filter(Boolean).join(" · ")}</p>
                  <p className="cd-citem-price">{money(a.value)}</p>
                </div>)}
              </Details>

              <Details value="invoices" title="Hoá đơn gần nhất" icon={Receipt} query={invoicesQuery}>
                {invoicesQuery.data?.map(i => <Link className="cd-citem" key={i.id} to={`/invoices/${i.id}`}>
                  <div className="cd-citem-h">
                    <strong className="cd-citem-code">{i.invoice_number || i.id.slice(0, 8)}</strong>
                    <span className="rd-tag" data-status={i.status}>{statuses[i.status] ?? i.status}</span>
                  </div>
                  {i.contract && tenantNames.get(i.contract.id) && <p className="cd-citem-room">{tenantNames.get(i.contract.id)}</p>}
                  <div className="cd-citem-range"><CalendarDays size={14} />Hạn trả {date(i.due_date)}</div>
                  <p className="cd-citem-price">{money(i.total_amount)}</p>
                </Link>)}
              </Details>
            </Tabs>
            {editing && canEdit && <Suspense fallback={<LoadingState label="sửa căn hộ" rows={3} />}>
              <RoomFormDialog open onOpenChange={setEditing} room={room}
                activityLabel={activityLabel(room.status, !!active, canEdit && contractsQuery.isSuccess)} />
            </Suspense>}
          </>}
        </QueryRegion>
      </div>
    </div>
  </div>;
}
