import { lazy, Suspense, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowLeft, Plus, FileSpreadsheet, Zap, Droplet, Flame, ChevronRight, X, Gauge, Camera } from "lucide-react";
import "@/styles/mobileApp.css";
import "@/styles/financeMobile.css";
import "@/styles/estateMobile.css";
import { useMeterReadingPages, useMeterReadingStats } from "@/hooks/useMeterReadings";
import { type MeterReadingFilters } from "@/components/meter-readings/MeterReadingFilters";
import { useBuildings } from "@/hooks/useBuildings";
import {
  changeReadingBuilding, METER_TYPE_OPTIONS, useMeterReadingFilters, useReadingRoomOptions,
} from "@/components/meter-readings/useMeterReadingFilters";
import { vnTodayISO } from "@/lib/vnDate";
import MeterReadingForm from "@/components/meter-readings/MeterReadingForm";
import { useMeterReadingDialog } from "@/components/meter-readings/useMeterReadingDialog";
import MeterReadingImportDialog from "@/components/meter-readings/MeterReadingImportDialog";
import type { BuildingWithRelations } from "@/types/building";
import { InlineSkeleton, LoadingState } from "@/components/loading/LoadingState";

const MeterCaptureDialog = lazy(() => import('@/components/meter-readings/capture/MeterCaptureDialog'));

const compactNum = (n: number | null | undefined) => {
  if (!n) return "0";
  return n >= 1000 ? (n / 1000).toFixed(1).replace(/\.0$/, "") + "k" : String(Math.round(n));
};

function monthLabel(value: string) {
  if (!value) return "Tất cả tháng";
  const [year, month] = value.split("-");
  return `Tháng ${Number(month)}/${year}`;
}

function buildMonths(selected: string) {
  const [year, month] = vnTodayISO().split("-").map(Number);
  const out: { value: string; label: string }[] = [];
  for (let i = 0; i < 12; i++) {
    const value = new Date(Date.UTC(year, month - 1 - i, 1)).toISOString().slice(0, 7);
    out.push({ value, label: monthLabel(value) });
  }
  // Có thể chuyển từ máy tính với kỳ cũ hơn 12 tháng hoặc đã bỏ lọc tháng.
  if (selected && !out.some(m => m.value === selected)) out.push({ value: selected, label: monthLabel(selected) });
  return out;
}

const meterDisplay = {
  ELECTRICITY: { Icon: Zap, label: "Công tơ điện", style: "elec", unit: "kWh" },
  WATER: { Icon: Droplet, label: "Công tơ nước", style: "water", unit: "m³" },
  GAS: { Icon: Flame, label: "Công tơ gas", style: "bg-amber-50 text-amber-700", unit: "m³" },
  OTHER: { Icon: Gauge, label: "Công tơ khác", style: "bg-slate-100 text-slate-600", unit: "" },
};

const TABS: { id: "all" | "APPROVED" | "UNAPPROVED"; label: string }[] = [
  { id: "all", label: "Tất cả" },
  { id: "APPROVED", label: "Đã duyệt" },
  { id: "UNAPPROVED", label: "Chưa duyệt" },
];

/**
 * Ghi chỉ số — màn hình app full-screen mobile (web-app). Dựng theo handoff
 * Claude Design (iHomeCRM Mobile.dc.html · 1f). Nối dữ liệu thật:
 * useMeterReadingPages + useMeterReadingStats + lọc persisted như desktop.
 * Thêm chỉ số / Import dùng lại dialog desktop. Scope .cm-stage/.cm-app.
 */
export default function MeterReadingsMobilePage() {
  const navigate = useNavigate();
  const [filters, setFilters] = useMeterReadingFilters();
  const months = useMemo(() => buildMonths(filters.month), [filters.month]);
  const room = useReadingRoomOptions(filters);

  const [fabOpen, setFabOpen] = useState(false);
  const { start, isFormOpen, setIsFormOpen } = useMeterReadingDialog(filters);
  const [isImportOpen, setIsImportOpen] = useState(false);
  const [isCaptureOpen, setIsCaptureOpen] = useState(false);
  const [hasCaptureOpened, setHasCaptureOpened] = useState(false);

  const buildingsQuery = useBuildings();
  const buildingsData = buildingsQuery.data ?? [];
  const buildings = buildingsData as BuildingWithRelations[];

  const readingsQuery = useMeterReadingPages(filters);
  const { data: listResult, isLoading } = readingsQuery;
  const readings = listResult?.data ?? [];
  const totalCount = listResult?.totalCount ?? 0;

  const statsQuery = useMeterReadingStats(filters);
  const stats = statsQuery.data;
  const approved = stats?.approved_count ?? 0;
  const unapproved = stats?.unapproved_count ?? 0;
  const consumption = filters.meter_type === "GAS"
    ? { value: stats?.gas_consumption, label: "m³ gas" }
    : filters.meter_type === "WATER"
      ? { value: stats?.water_consumption, label: "m³ nước" }
      : { value: stats?.electricity_consumption, label: "kWh điện" };

  const patch = (p: Partial<MeterReadingFilters>) => {
    setFilters({ ...filters, ...p });
  };

  return (
    <div className="cm-stage">
      <div className="cm-app">
        <div className="route route-anim">
          <div className="mtop">
            <button className="mback" onClick={() => navigate("/")} aria-label="Về trang chủ">
              <ArrowLeft />
            </button>
            <div className="mtitle">
              <h1>Ghi chỉ số</h1>
              {/* Đang chờ: vạch xám thay số (chủ chốt 02/10/2026); lỗi giữ câu cũ. */}
              <p>
                {monthLabel(filters.month)} ·{' '}
                {readingsQuery.isError && !readingsQuery.isFetchNextPageError
                  ? 'đang kiểm tra chỉ số'
                  : listResult
                    ? `${totalCount} chỉ số`
                    : <><InlineSkeleton label="số chỉ số" width="2rem" /> chỉ số</>}
              </p>
            </div>
            <div className="mtop-act">
              <button className="mtop-btn ghost" onClick={() => setIsImportOpen(true)} aria-label="Nhập từ Excel">
                <FileSpreadsheet />
              </button>
            </div>
          </div>

          <div className="mbody">
            <button className="loadmore" onClick={() => { setHasCaptureOpened(true); setIsCaptureOpen(true); }}><Camera className="inline h-4 w-4 mr-2" />Chụp đồng hồ / quản lý tem QR</button>
            <div className="cm-filterbar">
              <select className="cm-select" aria-label="Tháng" value={filters.month} onChange={(e) => patch({ month: e.target.value })}>
                <option value="">Tất cả tháng</option>
                {months.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </select>
              {buildingsQuery.isError && <div role="alert" className="text-sm text-red-700">Không tải được danh sách tòa nhà. <button type="button" onClick={() => void buildingsQuery.refetch()}>Tải lại tòa nhà</button></div>}
              <select
                className="cm-select"
                aria-label="Toà nhà"
                disabled={buildingsQuery.isError || !buildingsQuery.data}
                value={filters.building_id ?? ""}
                onChange={(e) => patch(changeReadingBuilding(e.target.value || null))}
              >
                <option value="">Tất cả toà</option>
                {buildings.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name || b.code}
                  </option>
                ))}
              </select>
            </div>

            <div className="cm-filterbar">
              <select
                className="cm-select"
                aria-label="Phòng"
                disabled={!room.query.data}
                value={room.value ?? "__missing__"}
                onChange={(e) => patch(room.choose(e.target.value))}
              >
                {room.value == null && <option disabled value="__missing__">{room.query.isLoading ? "Đang tải phòng…" : "Phòng không còn trong danh sách"}</option>}
                <option value="">Tất cả phòng</option>
                {room.names.map(name => <option key={name} value={name}>{name}</option>)}
              </select>
              <select
                className="cm-select"
                aria-label="Loại công tơ"
                value={filters.meter_type ?? ""}
                onChange={(e) => patch({ meter_type: METER_TYPE_OPTIONS.find(opt => opt.value === e.target.value)?.value ?? null })}
              >
                <option value="">Tất cả loại</option>
                {METER_TYPE_OPTIONS.map(opt => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
              </select>
            </div>
            {room.query.isError && <div role="alert" className="text-sm text-red-700">Không tải được danh sách phòng. <button type="button" onClick={() => void room.query.refetch()}>Tải lại phòng</button></div>}

            {statsQuery.isError ? <div role="alert" className="stub"><p>Không tải được thống kê chỉ số. <button type="button" onClick={() => void statsQuery.refetch()}>Tải lại thống kê</button></p></div>
            // Chưa có thống kê: khung thẻ số hiện ngay, ô số là vạch xám (chủ chốt 02/10/2026).
            : <div className="bm-stats">
              <div className="bm-stat" style={{ "--bmc": "#15803d" } as React.CSSProperties}>
                <div className="n">{stats ? approved : <InlineSkeleton label="số chỉ số đã duyệt" width="1.75rem" />}</div>
                <div className="l">Đã duyệt</div>
              </div>
              <div className="bm-stat" style={{ "--bmc": "#b45309" } as React.CSSProperties}>
                <div className="n">{stats ? unapproved : <InlineSkeleton label="số chỉ số chưa duyệt" width="1.75rem" />}</div>
                <div className="l">Chưa duyệt</div>
              </div>
              <div className="bm-stat" style={{ "--bmc": "#2563eb" } as React.CSSProperties}>
                <div className="n">{consumption.value != null ? compactNum(consumption.value) : <InlineSkeleton label={`số ${consumption.label}`} width="2.5rem" />}</div>
                <div className="l">{consumption.label}</div>
              </div>
            </div>}

            <div className="lfilter">
              {TABS.map((t) => (
                <button
                  key={t.id}
                  className={"lchip" + ((filters.status ?? "all") === t.id ? " on" : "")}
                  aria-pressed={(filters.status ?? "all") === t.id}
                  onClick={() => patch({ status: t.id === "all" ? null : t.id })}
                >
                  {t.label}
                </button>
              ))}
            </div>

            {readingsQuery.isError && !readingsQuery.isFetchNextPageError ? (
              <div role="alert" className="stub"><p>Không tải được danh sách chỉ số. <button type="button" onClick={() => void readingsQuery.refetch()}>Tải lại chỉ số</button></p></div>
            ) : isLoading || !listResult ? (
              <LoadingState label="chỉ số" variant="list" rows={5} onRetry={() => void readingsQuery.refetch()} />
            ) : readings.length === 0 ? (
              <div className="stub"><p>Chưa có chỉ số nào cho bộ lọc này. Thêm chỉ số qua nút (+).</p></div>
            ) : (
              <div className="rowlist">
                {readings.map((m) => {
                  const { Icon, label, style, unit } = meterDisplay[m.meter_type] ?? meterDisplay.OTHER;
                  const ok = m.status === "APPROVED";
                  return (
                    <div className="mtr" key={m.id}>
                      <span className={"mtr-ic " + style} role="img" aria-label={label}>
                        <Icon />
                      </span>
                      <div className="mtr-body">
                        <div className="mtr-l1">
                          <span className="mtr-room">{m.room_name}</span>
                          <span className={"mtr-badge " + (ok ? "ok" : "no")}>{ok ? "Đã duyệt" : "Chưa duyệt"}</span>
                        </div>
                        <div className="mtr-sub">{[m.reading_code, m.building_name, m.meter_name].filter(Boolean).join(" · ")}</div>
                        <div className="mtr-reads">
                          {m.previous_reading?.toLocaleString("vi-VN")}
                          <ChevronRight />
                          <b>{m.current_reading?.toLocaleString("vi-VN")}</b>
                        </div>
                      </div>
                      <div className="mtr-r">
                        <div className="mtr-cons">
                          {compactNum(m.consumption)}
                          <small>{unit}</small>
                        </div>
                      </div>
                    </div>
                  );
                })}
                {readingsQuery.isFetchNextPageError && (
                  <p role="alert" className="text-center text-sm text-red-700">Không tải được trang tiếp theo. Bấm Xem thêm để thử lại.</p>
                )}
                {readingsQuery.hasNextPage && (
                  <button className="loadmore" disabled={readingsQuery.isFetching}
                    onClick={() => void readingsQuery.fetchNextPage({ cancelRefetch: false })}>
                    {readingsQuery.isFetchingNextPage ? "Đang tải…" : `Xem thêm (${totalCount - readings.length})`}
                  </button>
                )}
              </div>
            )}
          </div>

          <button className={"fab" + (fabOpen ? " open" : "")} onClick={() => setFabOpen((o) => !o)} aria-label="Thêm chỉ số">
            <Plus />
          </button>

          {fabOpen && (
            <div className="sheet-ov" onClick={() => setFabOpen(false)}>
              <div className="sheet" onClick={(e) => e.stopPropagation()}>
                <div className="sheet-grab" />
                <div className="cmenu-hd">
                  <span className="cmenu-hd-t">Ghi chỉ số</span>
                  <button className="sheet-x" style={{ marginLeft: "auto" }} onClick={() => setFabOpen(false)} aria-label="Đóng">
                    <X size={18} />
                  </button>
                </div>
                <div className="cmenu">
                  <button
                    className="cmenu-opt"
                    onClick={() => {
                      setFabOpen(false);
                      setIsFormOpen(true);
                    }}
                  >
                    <span className="cmenu-ic" style={{ background: "#e7eefc", color: "#2563eb" }}><Gauge size={19} /></span>
                    <span className="cmenu-tx">
                      <span className="cmenu-t">Thêm chỉ số</span>
                      <span className="cmenu-s">Nhập chỉ số điện / nước một phòng</span>
                    </span>
                  </button>
                  <button
                    className="cmenu-opt"
                    onClick={() => {
                      setFabOpen(false);
                      setIsImportOpen(true);
                    }}
                  >
                    <span className="cmenu-ic" style={{ background: "#e8f3ec", color: "#1f7a52" }}><FileSpreadsheet size={19} /></span>
                    <span className="cmenu-tx">
                      <span className="cmenu-t">Nhập từ Excel</span>
                      <span className="cmenu-s">Import cả toà nhà theo mẫu</span>
                    </span>
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Thêm chỉ số / Import — dùng lại dialog desktop */}
      {hasCaptureOpened && <Suspense fallback={null}><MeterCaptureDialog open={isCaptureOpen} onOpenChange={setIsCaptureOpen} month={filters.month} /></Suspense>}
      <MeterReadingForm open={isFormOpen} onOpenChange={setIsFormOpen} reading={null} start={start} />
      <MeterReadingImportDialog open={isImportOpen} onOpenChange={setIsImportOpen} />
    </div>
  );
}
