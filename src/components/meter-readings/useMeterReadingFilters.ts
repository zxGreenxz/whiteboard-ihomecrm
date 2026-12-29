import { usePersistedState } from "@/hooks/usePersistedState";
import { useRooms } from "@/hooks/useRooms";
import { readingRoomIds, type MeterReadingFilters } from "@/hooks/useMeterReadingsHelpers";
import { roomIdsByName, roomNameFromIds, uniqueRoomNames } from "@/lib/roomSort";
import { vnTodayISO } from "@/lib/vnDate";

export const METER_TYPE_OPTIONS = [
  { value: "ELECTRICITY", label: "Điện" },
  { value: "WATER", label: "Nước" },
  { value: "GAS", label: "Gas" },
] as const;

export function useMeterReadingFilters() {
  return usePersistedState<MeterReadingFilters>("flt:meter-readings:filters", () => ({
    building_id: null,
    room_id: null,
    room_ids: null,
    meter_type: null,
    month: vnTodayISO().slice(0, 7),
    status: null,
  }));
}

export function changeReadingBuilding(buildingId: string | null) {
  return { building_id: buildingId, room_id: null, room_ids: null };
}

/** Khi chưa chọn toà, một tên (ví dụ 101) gồm mọi phòng cùng tên trong phạm vi được xem. */
export function useReadingRoomOptions(filters: MeterReadingFilters) {
  const query = useRooms(filters.building_id ?? undefined);
  const rooms = (query.data ?? []).map(({ id, name }) => ({ id, name: name.trim() }));
  const ids = readingRoomIds(filters);
  return {
    query,
    names: uniqueRoomNames(rooms),
    value: ids ? roomNameFromIds(rooms, ids) : "",
    choose: (name: string) => ({
      room_id: null,
      room_ids: name ? roomIdsByName(rooms, name) : null,
    }),
  };
}
