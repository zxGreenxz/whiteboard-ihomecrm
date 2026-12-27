import type { Tables, Enums, Json } from '@/integrations/supabase/types';
import type { SupportPlanInput } from '@/lib/rentSupport';
import { addDaysISO, vnTodayISO } from '@/lib/vnDate';
// =============================================
// Contract Module Types
// =============================================

// Enums
// Lưu ý: 'EXTENDED' là giá trị NGƯNG DÙNG (deprecated) — không còn gán cho HĐ nữa.
// "Đã gia hạn" giờ suy từ bảng contract_extensions (xem useRenewedContractIds), KHÔNG từ status.
// Giữ trong union để tương thích enum DB; mọi check "còn hiệu lực" chỉ xét 'ACTIVE'.
export type ContractStatus = Enums<'contract_status'>;
export type PaymentCycle = Enums<'payment_cycle'>;
export type ContractStatFilter = 'ALL' | 'EXPIRING' | 'EXPIRED' | 'TERMINATED';
// Trạng thái vòng đời hợp đồng: ALL = tất cả, ACTIVE = đang ở (tất cả trừ thanh lý), TERMINATED = đã thanh lý
export type ContractLifecycleFilter = 'ALL' | 'ACTIVE' | 'TERMINATED';

// Computed display status (includes derived statuses)
export type ContractDisplayStatus =
  | 'ACTIVE'        // Còn hạn (green)
  | 'EXPIRING'      // Sắp hết hạn — within 30 days (orange)
  | 'EXPIRED'       // Quá hạn (red)
  | 'MOVING_OUT'    // Sắp chuyển đi — has expected_move_out_date (orange)
  | 'TERMINATED'    // Đã thanh lý (gray)
  | 'TRANSFERRED'   // Đã nhượng (gray)
  | 'DRAFT';        // Nháp (gray)

// DB owns nullability. Rows in contract_list_v1 may omit detail-only joins.
export type Contract = Pick<Tables<'contracts'>,
  'id' | 'user_id' | 'room_id' | 'tenant_id' | 'contract_number' | 'public_code'
  | 'signed_date' | 'start_date' | 'end_date' | 'actual_end_date' | 'expected_move_out_date'
  | 'rent_price' | 'total_deposit' | 'deposit_paid' | 'deposit_remaining'
  | 'payment_cycle' | 'start_billing_date' | 'end_billing_date' | 'contract_template_id'
  | 'invoice_template_id' | 'contract_file_url' | 'parent_contract_id' | 'initial_electricity_reading'
  | 'initial_water_reading' | 'discounts' | 'notes' | 'status' | 'created_at'
  | 'updated_at' | 'deleted_at'
>;

type Building = Tables<'buildings'>;
type Customer = Tables<'customers'>;
export interface ContractWithRelations extends Contract {
  organization_id?: Tables<'contracts'>['organization_id'];
  room?: (Pick<Tables<'rooms'>, 'id' | 'name' | 'building_id'> & Partial<Pick<Tables<'rooms'>, 'deleted_at'>> & {
    building?: (Pick<Building, 'id' | 'name' | 'type'> &
      Partial<Pick<Building, 'street_address' | 'ward' | 'district' | 'province' | 'organization_id' | 'deleted_at'>>) | null;
  }) | null;
  contract_customers?: ContractCustomer[];
  contract_services?: ContractServiceWithDetails[];
  contract_extensions?: Tables<'contract_extensions'>[];
}

export type ContractCustomer = Pick<Tables<'contract_customers'>,
  'id' | 'contract_id' | 'customer_id' | 'is_representative' | 'notes' | 'created_at' | 'updated_at'
> & {
  customer?: (Pick<Customer, 'id' | 'full_name' | 'phone' | 'email' | 'id_number'> &
    Partial<Pick<Customer, 'id_images' | 'date_of_birth' | 'gender' | 'id_issue_date' | 'id_issue_place' |
      'permanent_address' | 'detailed_address' | 'current_residence'>>) | null;
};

export type ContractServiceWithDetails = Pick<Tables<'contract_services'>,
  'id' | 'contract_id' | 'service_id' | 'unit_price' | 'initial_reading' | 'created_at' | 'updated_at'
> & {
  service?: (Pick<Tables<'services'>, 'id' | 'name' | 'unit' | 'type' | 'pricing_type'>
    & Partial<Pick<Tables<'services'>, 'fee_type'>>) | null;
};

// Preserve the database JSON on the row. Only interpret numeric fields at display boundaries.
export function contractDiscountFields(value: Json | undefined) {
  const data = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  return {
    version: typeof data.version === 'number' ? data.version : undefined,
    months: typeof data.months === 'number' ? data.months : undefined,
    amount_per_month: typeof data.amount_per_month === 'number' ? data.amount_per_month : undefined,
  };
}

// Omit unchanged fields so editing notes cannot erase older JSON or support schedules.
export function contractDiscountUpdate(value: Json | undefined, months?: number, amount?: number) {
  const before = contractDiscountFields(value);
  if (before.version === 2 || months === undefined || amount === undefined ||
      (months === (before.months ?? 0) && amount === (before.amount_per_month ?? 0))) return {};
  return { discounts: months && amount ? { months, amount_per_month: amount } : null };
}

// Stats
export interface ContractStats {
  total: number;
  expiring: number;
  expired: number;
  terminated: number;
}

// Filters
export interface ContractFilters {
  statFilter?: ContractStatFilter;
  search?: string;
  building_id?: string;
  room_id?: string;
  rental_type?: string;  // building type
  month?: string;        // 'YYYY-MM'
}

// Form data
export interface ContractFormData {
  rent_support?: SupportPlanInput;
  room_id: string;
  signed_date: string;
  start_date: string;
  end_date: string;
  rent_price: number;
  total_deposit: number;
  deposit_paid?: number;
  payment_cycle: PaymentCycle;
  start_billing_date?: string;
  end_billing_date?: string;
  contract_template_id?: string | null;
  invoice_template_id?: string | null;
  notes?: string;
  discount_months?: number;
  discount_amount_per_month?: number;
  customers: { customer_id: string; is_representative: boolean; notes?: string | null }[];
  services: { service_id: string; unit_price: number; initial_reading?: number }[];
}

// Trạng thái hợp đồng "đang hiệu lực" (đang ở / còn tính tiền / còn thao tác được).
// CHỈ là 'ACTIVE'. HĐ gia hạn vẫn giữ 'ACTIVE' (không chuyển EXTENDED nữa) — "đã gia
// hạn" là dấu hiệu RIÊNG suy từ contract_extensions, không liên quan tới "còn hiệu lực".
export const ACTIVE_CONTRACT_STATUSES: ContractStatus[] = ['ACTIVE'];

/** True nếu hợp đồng đang hiệu lực (chỉ 'ACTIVE'). */
export function isContractInEffect(status?: string | null): boolean {
  return status === 'ACTIVE';
}

// hermes-parity:begin contract-search — Hermes chép vùng này, xem infra/hermes-broker/web-parity.json
// Nhãn hiển thị — CÙNG công thức với public.contract_display_status_v1 (SQL). Danh sách/thống kê
// đọc nhãn do SQL tính; màn chi tiết và ghi chú phiếu tính tại chỗ bằng đúng hàm dưới — khoá bằng
// contractListV1Migration.test.ts (JS = SQL mọi giờ trong ngày).
// Mốc ngày: JS luôn dùng Asia/Ho_Chi_Minh (vnTodayISO của lib/vnDate); SQL dùng org_today_v1 =
// organization_timezones của công ty, mặc định Asia/Ho_Chi_Minh. Hiện mọi công ty đều theo mặc
// định; công ty nào đặt múi giờ khác thì nhãn tính tại chỗ (chi tiết) có thể lệch nhãn SQL quanh
// nửa đêm cho tới khi chi tiết cũng đọc nhãn từ SQL.
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Nhãn theo một ngày mốc cho trước (YYYY-MM-DD) — dùng khi "hôm nay" do server cấp. */
export function contractDisplayStatusOn(
  contract: Pick<Contract, 'status' | 'end_date' | 'expected_move_out_date'>,
  todayISO: string,
): ContractDisplayStatus {
  if (contract.status === 'TERMINATED') return 'TERMINATED';
  if (contract.status === 'TRANSFERRED') return 'TRANSFERRED';
  if (contract.status === 'DRAFT') return 'DRAFT';
  if (contract.expected_move_out_date) return 'MOVING_OUT';
  // Thiếu/hỏng ngày (end_date hoặc mốc) ⇒ 'ACTIVE', như SQL so với NULL rơi xuống ELSE.
  const end = typeof contract.end_date === 'string' ? contract.end_date.slice(0, 10) : '';
  const in30 = ISO_DATE.test(todayISO) ? addDaysISO(todayISO, 30) : null;
  if (!ISO_DATE.test(end) || in30 === null) return 'ACTIVE';
  if (end < todayISO) return 'EXPIRED';
  if (end <= in30) return 'EXPIRING';
  return 'ACTIVE';
}

// Hàng danh sách đọc từ contract_list_v1 đã mang nhãn SQL ⇒ dùng lại nguyên nhãn đó.
export function getContractDisplayStatus(contract: Contract & { display_status?: ContractDisplayStatus }): ContractDisplayStatus {
  if (contract.display_status) return contract.display_status;
  return contractDisplayStatusOn(contract, vnTodayISO());
}

// Helper: status badge config
export const CONTRACT_STATUS_CONFIG: Record<ContractDisplayStatus, { label: string; color: string }> = {
  ACTIVE: { label: 'Còn hạn', color: 'bg-green-100 text-green-800' },
  EXPIRING: { label: 'Sắp hết hạn', color: 'bg-orange-100 text-orange-800' },
  EXPIRED: { label: 'Quá hạn', color: 'bg-red-100 text-red-800' },
  MOVING_OUT: { label: 'Sắp chuyển đi', color: 'bg-orange-100 text-orange-800' },
  TERMINATED: { label: 'Đã thanh lý', color: 'bg-gray-100 text-gray-800' },
  TRANSFERRED: { label: 'Đã nhượng', color: 'bg-gray-100 text-gray-600' },
  DRAFT: { label: 'Nháp', color: 'bg-gray-100 text-gray-500' },
};
// hermes-parity:end contract-search

// Payment cycle labels
export const PAYMENT_CYCLE_LABELS: Record<PaymentCycle, string> = {
  MONTHLY: '1 tháng',
  QUARTERLY: '3 tháng',
  SEMI_ANNUAL: '6 tháng',
  ANNUAL: '12 tháng',
};
