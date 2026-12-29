import { SearchableSelect } from "@/components/ui/searchable-select";
import { Input } from "@/components/ui/input";
import { useBuildings } from "@/hooks/useBuildings";
import type { MeterReadingFilters } from "@/hooks/useMeterReadingsHelpers";
import { changeReadingBuilding, METER_TYPE_OPTIONS, useReadingRoomOptions } from "./useMeterReadingFilters";

export type { MeterReadingFilters };

interface MeterReadingFiltersProps {
  filters: MeterReadingFilters;
  onChange: (filters: MeterReadingFilters) => void;
}

const STATUS_OPTIONS: { value: "APPROVED" | "UNAPPROVED"; label: string }[] = [
  { value: "APPROVED", label: "Đã duyệt" },
  { value: "UNAPPROVED", label: "Chưa duyệt" },
];

export function MeterReadingFiltersBar({
  filters,
  onChange,
}: MeterReadingFiltersProps) {
  const buildings = useBuildings();
  const room = useReadingRoomOptions(filters);

  const update = (patch: Partial<MeterReadingFilters>) => {
    onChange({ ...filters, ...patch });
  };

  return (
    <div className="flex flex-wrap items-center gap-3">
      <SearchableSelect
        aria-label="Tòa nhà"
        disabled={!buildings.data}
        value={filters.building_id ?? "ALL"}
        onValueChange={(v) => update(changeReadingBuilding(v === "ALL" ? null : v))}
        className="w-[200px]"
        placeholder="Chọn tòa nhà"
        options={[
          { value: "ALL", label: "Tất cả tòa nhà" },
          ...(buildings.data ?? []).map((b) => ({ value: b.id, label: b.name })),
        ]}
      />

      <SearchableSelect
        aria-label="Phòng"
        disabled={!room.query.data}
        value={room.value === "" ? "ALL" : room.value}
        onValueChange={(name) => update(room.choose(name === "ALL" ? "" : name))}
        className="w-[200px]"
        placeholder={room.query.isLoading ? "Đang tải phòng…" : "Phòng đã chọn không còn trong danh sách"}
        options={[
          { value: "ALL", label: "Tất cả phòng" },
          ...room.names.map((n) => ({ value: n, label: n })),
        ]}
      />

      {/* Loại công tơ */}
      <SearchableSelect
        aria-label="Loại công tơ"
        value={filters.meter_type ?? "ALL"}
        onValueChange={(v) =>
          update({ meter_type: METER_TYPE_OPTIONS.find(opt => opt.value === v)?.value ?? null })
        }
        className="w-[160px]"
        placeholder="Loại công tơ"
        options={[
          { value: "ALL", label: "Tất cả loại" },
          ...METER_TYPE_OPTIONS.map((opt) => ({
            value: opt.value,
            label: opt.label,
          })),
        ]}
      />

      {/* Tháng chốt */}
      <Input
        type="month"
        aria-label="Tháng chốt"
        className="w-[180px]"
        value={filters.month}
        onChange={(e) => update({ month: e.target.value })}
      />

      {/* Trạng thái duyệt */}
      <SearchableSelect
        aria-label="Trạng thái"
        value={filters.status ?? "ALL"}
        onValueChange={(v) =>
          update({
            status: v === "ALL" ? null : (v as "APPROVED" | "UNAPPROVED"),
          })
        }
        className="w-[180px]"
        placeholder="Trạng thái"
        options={[
          { value: "ALL", label: "Tất cả trạng thái" },
          ...STATUS_OPTIONS.map((opt) => ({
            value: opt.value,
            label: opt.label,
          })),
        ]}
      />
      {buildings.isError && <div role="alert" className="text-sm text-destructive">Không tải được danh sách tòa nhà. <button type="button" className="underline" onClick={() => void buildings.refetch()}>Tải lại tòa nhà</button></div>}
      {room.query.isError && <div role="alert" className="text-sm text-destructive">Không tải được danh sách phòng. <button type="button" className="underline" onClick={() => void room.query.refetch()}>Tải lại phòng</button></div>}
    </div>
  );
}
