/** Đơn giá mặc định của toà từ building_services (dùng chung Sửa / Tạo lẻ / Excel). */
export interface BuildingServiceRow {
  is_active?: boolean | null;
  service_id: string;
  unit_price_override?: number | string | null;
  service?: { name?: string | null; unit_price?: number | string | null } | null;
}

export function resolveBuildingDefaults(rows: readonly BuildingServiceRow[] | null | undefined) {
  let elec = 3500;
  let water = 100000;
  let pdv = 150000;
  let elecServiceId: string | null = null;
  let waterServiceId: string | null = null;
  let pdvServiceId: string | null = null;
  for (const bs of (rows ?? []).filter((b) => b.is_active)) {
    const name = bs.service?.name?.toLowerCase() ?? '';
    // Bỏ trống dùng giá chung. Giá 0 là một cấu hình hợp lệ.
    const raw = bs.unit_price_override ?? bs.service?.unit_price;
    const price = raw == null || String(raw).trim() === '' || !Number.isFinite(Number(raw))
      ? undefined : Number(raw);
    if (name.includes('điện')) {
      elec = price ?? elec;
      elecServiceId = bs.service_id;
    } else if (name.includes('nước')) {
      water = price ?? water;
      waterServiceId = bs.service_id;
    } else if (name.includes('dịch vụ') || name.includes('phí')) {
      pdv = price ?? pdv;
      pdvServiceId = bs.service_id;
    }
  }
  return { elec, water, pdv, elecServiceId, waterServiceId, pdvServiceId };
}
