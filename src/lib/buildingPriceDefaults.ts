import { classifyService } from './contractServicePricing';

/** Đơn giá mặc định của toà từ building_services (dùng chung Sửa / Tạo lẻ / Excel). */
export interface BuildingServiceRow {
  id?: string;
  is_active?: boolean | null;
  service_id: string;
  unit_price_override?: number | string | null;
  service?: {
    name?: string | null;
    unit_price?: number | string | null;
    pricing_type?: string | null;
    fee_type?: string | null;
  } | null;
}

function configuredPrice(row: BuildingServiceRow): number | undefined {
  // Bỏ trống dùng giá chung. Giá 0 là một cấu hình hợp lệ.
  for (const raw of [row.unit_price_override, row.service?.unit_price]) {
    if (raw != null && String(raw).trim() !== '' && Number.isFinite(Number(raw))) return Number(raw);
  }
}

export function resolveBuildingDefaults(rows: readonly BuildingServiceRow[] | null | undefined) {
  let elec = 3500;
  let water = 100000;
  let elecServiceId: string | null = null;
  let waterServiceId: string | null = null;
  const serviceFees: BuildingServiceRow[] = [];
  for (const bs of (rows ?? []).filter((b) => b.is_active)) {
    const kind = classifyService(bs.service?.name, bs.service?.pricing_type, bs.service?.fee_type);
    if (kind === 'electric') {
      elec = configuredPrice(bs) ?? elec;
      elecServiceId = bs.service_id;
    } else if (kind === 'water') {
      water = configuredPrice(bs) ?? water;
      waterServiceId = bs.service_id;
    } else if (kind === 'pdv') {
      serviceFees.push(bs);
    }
  }
  serviceFees.sort((a, b) => (a.service?.name ?? '').localeCompare(b.service?.name ?? '', 'vi')
    || (a.id ?? a.service_id).localeCompare(b.id ?? b.service_id));
  const firstFee = serviceFees[0];
  return {
    elec,
    water,
    pdv: firstFee ? configuredPrice(firstFee) ?? 0 : 0,
    elecServiceId,
    waterServiceId,
    pdvServiceId: firstFee?.service_id ?? null,
    multipleServiceFees: serviceFees.length > 1,
  };
}

export function buildingServiceFeeNotice(defaults: ReturnType<typeof resolveBuildingDefaults>): string | null {
  if (!defaults.pdvServiceId) return 'Toà chưa khai phí dịch vụ.';
  if (defaults.multipleServiceFees) return 'Toà bật nhiều mức phí dịch vụ. Máy chọn dịch vụ đầu theo tên, rồi theo mã. Kiểm tra đơn giá trước khi lập.';
  return null;
}
