import { expect, expectTypeOf, it } from "vitest";
import type { MeterReadingFilters } from "@/components/meter-readings/MeterReadingFilters";
import type { useMeterReadingsList, useMeterReadingStats } from "@/hooks/useMeterReadings";
import { applyMeterReadingFilters, readingRoomIds } from "@/hooks/useMeterReadingsHelpers";

// Luồng từ thao tác chọn tới bảng và thẻ số được kiểm tại MeterReadingsPage.filters.test.tsx.
it("cả hai truy vấn nhận nguyên trạng bộ lọc của trang", () => {
  expectTypeOf<MeterReadingFilters>().toMatchTypeOf<Parameters<typeof useMeterReadingsList>[0]>();
  expectTypeOf<MeterReadingFilters>().toMatchTypeOf<Parameters<typeof useMeterReadingStats>[0]>();
});

const rows = ["r1", "r2", "r3"].map((room_id, index) => ({
  building_id: index === 1 ? "b" : "a", room_id, meter_type: "ELECTRICITY",
  settlement_month: "2026-12", status: "APPROVED" as const,
}));

it("ưu tiên nhiều phòng cùng tên, vẫn giao với tòa nhà", () => {
  const filters = { room_id: "r3", room_ids: ["r1", "r2"] };
  expect(applyMeterReadingFilters(rows, filters)).toEqual(rows.slice(0, 2));
  expect(applyMeterReadingFilters(rows, { ...filters, building_id: "a" })).toEqual([rows[0]]);
});

it("khôi phục phòng từ bộ lọc cũ khi không có danh sách phòng", () => {
  expect(readingRoomIds({ room_id: "r3" })).toEqual(["r3"]);
  expect(applyMeterReadingFilters(rows, { room_id: "r3", room_ids: [] })).toEqual([rows[2]]);
  expect(applyMeterReadingFilters(rows, { room_id: null, room_ids: null })).toEqual(rows);
});
