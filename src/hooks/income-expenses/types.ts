import type {
  IncomeExpenseFormValues,
  ExcelImportRow,
} from "@/lib/incomeExpenseValidation";
import { AMOUNT_SEARCH_TOLERANCE } from "@/lib/roomCodeSearch";
import type { User } from "@supabase/supabase-js";
import type { IncomeExpenseItemAccountingClass } from "./accountingClass";

// Re-export để giữ tương thích cho các nơi import từ hook này.
export { AMOUNT_SEARCH_TOLERANCE };

// --- Types ---

export interface IncomeExpenseFilters {
  building_id?: string | null;
  /** Lọc nhiều toà (BuildingMultiSelect). undefined/[] = tất cả. */
  building_ids?: string[] | null;
  room_id?: string | null;
  /** Lọc nhiều phòng cùng tên (gộp mọi toà). Ưu tiên hơn room_id. */
  room_ids?: string[] | null;
  account_id?: string | null;
  cash_book_id?: string | null;
  type?: "INCOME" | "EXPENSE" | null;
  start_date?: string | null;
  end_date?: string | null;
  // Trạng thái theo cách người dùng gọi (suyTrangThai, src/lib/thuChi/hopDong.ts). "ALL_ACTIVE" = mọi phiếu trừ Đã huỷ,
  // là mặc định. Giá trị của bản web cũ được đổi ở chuanHoaTrangThai (src/lib/thuChi/boLoc.ts).
  approval_status?: "ALL_ACTIVE" | "CHUA_CHI" | "DA_CHI" | "DA_THU" | "DA_HUY" | "CANH_BAO" | null;
  // Lọc theo hạng mục (income_expense_type) trong items của phiếu.
  // income_type_id: chỉ áp dụng cho phiếu thu, expense_type_id: cho phiếu chi.
  // Nếu cả 2 cùng có → union (phiếu thu khớp HOẶC phiếu chi khớp).
  income_type_id?: string | null;
  expense_type_id?: string | null;
  // Lọc theo NHÓM (Loại) của hạng mục = income_expense_types.category. Lấy phiếu
  // có ÍT NHẤT 1 item thuộc hạng mục nằm trong nhóm này. Nếu đi kèm
  // income_type_id/expense_type_id thì GIAO (phiếu vừa khớp hạng mục vừa thuộc nhóm).
  type_category?: string | null;
  // Lọc theo người tạo phiếu = user_id của profile (owner hoặc staff).
  creator_id?: string | null;
  // Lọc theo số tiền (đồng) — match phiếu có total_amount trong [target-5000, target+5000].
  // Dùng khi user gõ số vào ô tìm kiếm.
  amount_target?: number | null;
  // Lọc theo trạng thái "đã kiểm tra": null = tất cả, "VERIFIED" = đã check,
  // "UNVERIFIED" = chưa check.
  verified_status?: "VERIFIED" | "UNVERIFIED" | null;
  // Chỉ lấy phiếu có PHẦN hạch toán KQKD (kqkd_amount > 0, item-level — phiếu
  // trộn thu HĐ gộp cọc vẫn vào với phần doanh thu). Dùng cho báo cáo Lợi nhuận
  // để loại "tiền cọc" (và khoản override không-KQKD). Mặc định null/false =
  // lấy hết (trang Thu chi giữ nguyên là sổ dòng tiền).
  business_result_only?: boolean | null;
  // Lọc theo KỲ ÁP DỤNG (theo tháng) của items: lấy phiếu có ÍT NHẤT 1 item mà
  // kỳ [start_date, end_date] giao với khoảng [period_start_month, period_end_month].
  // Định dạng 'YYYY-MM'. Chỉ xét item CÓ kỳ (bỏ qua item null-period).
  period_start_month?: string | null;
  period_end_month?: string | null;
  // "CASH" = trang Thu chi: chỉ phiếu tiền thật (bỏ phiếu gắn sổ ảo), lọc và xếp theo NGÀY TIỀN VÀO SỔ, tổng chỉ cộng tiền
  // đã vào sổ. undefined/null = mọi phiếu, theo ngày ghi trên phiếu (các trang khác).
  layer?: 'CASH' | null;
  // Lọc theo NHÓM NGUỒN sinh phiếu (voucherSources.ts); 'Nhập tay' = source NULL.
  source_group?: string | null;
}

// Bộ lọc rỗng mặc định của trang Thu chi (desktop + mobile + prefetch dùng
// chung — lệch shape là lệch query key, prefetch thành vô dụng).
export const EMPTY_INCOME_EXPENSE_FILTERS: IncomeExpenseFilters = {
  // Lọc nhiều toà (BuildingMultiSelect) — [] = tất cả toà.
  building_ids: [],
  room_id: null,
  room_ids: null,
  account_id: null,
  cash_book_id: null,
  type: null,
  start_date: null,
  end_date: null,
  approval_status: "ALL_ACTIVE",
  income_type_id: null,
  expense_type_id: null,
  type_category: null,
  creator_id: null,
  amount_target: null,
  verified_status: null,
  period_start_month: null,
  period_end_month: null,
  // Mặc định và nút Reset: mọi phiếu có tiền ra vào.
  layer: "CASH",
  source_group: null,
};

export interface IncomeExpenseItem {
  id: string;
  income_expense_id: string;
  income_expense_type_id: string;
  type_name: string;
  // Nhóm hạng mục (income_expense_types.category) — dùng để sắp xếp ưu tiên
  // khoản chi trong báo cáo Phân bổ lợi nhuận. Có thể null.
  category: string | null;
  accounting_class?: string | null;
  // Hạng mục CỌC (income_expense_types.is_deposit) — báo cáo KQKD loại dòng này.
  is_deposit: boolean;
  description: string | null;
  quantity: number;
  unit_price: number;
  amount: number;
  start_date: string | null;
  end_date: string | null;
}


export interface IncomeExpenseWithRelations {
  detail_read?: { complete: boolean; expected_item_count: number };
  /** Display-only additions; never merge into raw notes/attachments sent to money writers. */
  supplements?: import('@/lib/incomeExpenseSupplement').IncomeExpenseSupplement[];
  id: string;
  user_id: string;
  /**
   * Người LẬP phiếu theo cột `income_expenses.maker_user_id`. Phiếu chi theo sổ tổng lợi nhuận ghi `user_id` là chủ
   * công ty (không phải người bấm lập) nên "phiếu của tôi" ở các phiếu đó phải so cột này. Chỉ danh sách Thu chi
   * (đọc thẳng bảng) mang trường này; đường đọc chi tiết qua RPC không trả ⇒ vắng = không biết, KHÔNG phải "không ai".
   */
  maker_user_id?: string | null;
  /** Finance V2 (§12.1): org để resolve route + 4 trục trạng thái + version CAS. */
  organization_id: string | null;
  posting_mode: "CASHBOOK" | "NON_CASH" | null;
  posting_status: "UNPOSTED" | "POSTED" | "REVERSED" | "NOT_APPLICABLE" | null;
  review_state: "PENDING" | "CHANGES_REQUESTED" | "DISPUTED" | "RESOLVED" | null;
  approval_version: number;
  posting_version: number;
  code: string;
  type: "INCOME" | "EXPENSE";
  name: string;
  building_id: string | null;
  building_name: string;
  room_id: string | null;
  room_name: string | null;  tenant_id: string | null;
  tenant_name: string | null;
  voucher_date: string;
  /** Ngày tiền vào sổ quỹ; chưa vào sổ thì bằng ngày phiếu. Chỉ danh sách của trang Thu chi mang trường này. */
  ngay_tien?: string | null;
  total_amount: number;
  approval_status: "UNAPPROVED" | "APPROVED" | "CANCELLED";
  /** Huỷ kiểu nào: phiếu đã chi rồi mới huỷ (`CANCELLED_AFTER_POSTING`) thì không khôi phục được. */
  cancellation_kind?: string | null;
  approved_by: string | null;
  approved_at: string | null;
  notes: string | null;
  payer_name: string | null;
  /** Tên nhân viên hoặc khách nhận tiền, tra từ hồ sơ khi phiếu máy lập để trống `payer_name`. Chỉ để hiện, không lưu lên phiếu. */
  payee_name?: string | null;
  account_id: string | null;
  account_name: string | null;
  // B4: sổ ảo? (embed accounts.is_virtual) + nguồn sinh phiếu (system_source).
  account_is_virtual: boolean | null;
  system_source: string | null;
  /** Phiếu hoa hồng môi giới / thưởng nóng Sale (DB suy từ hạng mục). Dùng để
   *  hiện ghi chú HĐ tính lúc xem (CommissionVoucherNote). */
  commission_kind: "broker" | "sale" | null;
  shareholder_id: string | null;
  /** Phiếu lương của nhân viên này. */
  salary_staff_id?: string | null;
  /** Phiếu chuyển tiền của phiên bàn giao này. */
  handover_transfer_id?: string | null;
  contract_id: string | null;
  // Hoá đơn liên quan — phiếu thu sinh từ thanh toán hoá đơn (deep-link 2 chiều).
  invoice_id: string | null;
  attachments: string[];
  // NULL = tự động (suy theo hạng mục cọc); TRUE/FALSE = override tay.
  business_result_accounting: boolean | null;
  // Cờ hiệu lực do DB tính: có tính vào báo cáo Lợi nhuận hay không.
  counts_in_business_result: boolean;
  // Phần tiền tính vào KQKD (DB maintain, item-level): override TRUE=total,
  // FALSE=0, NULL=total − Σ item cọc. Phiếu TRỘN (thu HĐ gộp cọc) có
  // 0 < kqkd_amount < total_amount.
  kqkd_amount: number;
  receive_bank_name: string | null;
  receive_bank_account: string | null;
  creator_name: string | null;
  repeat_cycle: 'NONE' | 'WEEK' | 'MONTH' | 'QUARTER' | 'YEAR' | null;
  repeat_infinity: boolean;
  repeat_count: number;
  repeat_remaining: number;
  repeat_next_date: string | null;
  repeat_parent_id: string | null;
  verified_at: string | null;
  verified_by: string | null;
  verified_by_name: string | null;
  verified_note: string | null;
  items: IncomeExpenseItem[];
  created_at: string;
  updated_at: string;
}

// --- Mutation Input Types ---

export interface CreateIncomeExpenseInput extends Omit<IncomeExpenseFormValues, "account_id"> {
  /** Trống (null hoặc chuỗi rỗng): phiếu chi chưa chọn sổ, lưu ở Chưa chi. */
  account_id: string | null;
  /**
   * Khoá chống trùng do NGƯỜI GỌI giữ cố định (vd trang Báo chi nhanh: `qe-<id thẻ>`), để gửi lại
   * y nguyên sau khi rớt mạng không sinh phiếu đôi. Vắng ⇒ sinh ngẫu nhiên mỗi lần như cũ.
   * Chỉ đi đường create_income_expense_v1; đường compat không có chống trùng.
   */
  idempotency_key?: string;
  /**
   * Mã phiếu do trình duyệt sinh cho đường compat: ie_compat_insert_v2 nhận `p_row.id` (production 24/11/2026). Gửi
   * lại cùng mã thì khoá chính chặn phiếu thứ hai, và phép đối chiếu tra đúng phiếu theo mã. Vắng ⇒ máy chủ tự sinh.
   */
  voucher_id?: string;
  /** Lần gửi lại của một lần lập chưa rõ kết quả: 23505 (mã đã dùng) nghĩa là lần trước đã lập. */
  resend?: boolean;
  /** Phiên và hạng mục đã đọc TRƯỚC khi ghi dấu chờ đối chiếu (xem prepareIncomeExpenseCreate). */
  prepared?: PreparedIncomeExpenseCreate;
}

export interface PreparedIncomeExpenseCreate {
  user: User;
  /** Nạp sẵn khi phải phân loại cọc hoặc khi phiếu đi thẳng qua đường compat. */
  accountingClassFor?: (typeId: string) => IncomeExpenseItemAccountingClass;
}

export interface ImportIncomeExpenseRow extends ExcelImportRow {
  /** Actual Excel row position, including header and rejected rows. */
  source_row?: number;
  room_id?: string;
  building_id: string;
  income_expense_type_id: string;
}

// Tạo phiếu CHI trả LƯƠNG ĐIỀU HÀNH (giống chia lợi nhuận cổ đông):
// - EXPENSE trên sổ quỹ nguồn, gắn profit_manager_id
// - business_result_accounting=false (lương đã trừ ở tầng phân bổ → không trừ kép KQKD)
// - tòa = tòa ảo "Chung"; 1 item type "Lương điều hành" → trigger set total_amount
export interface CreateManagerSalaryPayoutInput {
  organizationId: string;
  manager_id: string;
  manager_name?: string;
  amount: number;
  account_id: string;
  voucher_date: string;
  note?: string | null;
}

// Một dòng nhật ký thao tác trên phiếu thu/chi.
export interface IncomeExpenseAuditLog {
  id: string;
  action: string; // 'CANCELLED' | 'RESTORED'
  actor_id: string | null;
  actor_name: string | null;
  old_status: string | null;
  new_status: string | null;
  note: string | null;
  created_at: string;
}

// =============================================
// PHIẾU THU/CHI TỔNG (BATCH)
// =============================================

export interface IncomeExpenseBatchSummary {
  id: string;
  /** Full membership before list filters; absent metadata cannot authorize quick posting. */
  organization_id?: string | null;
  voucher_ids?: string[];
  user_id: string;
  name: string;
  type: "INCOME" | "EXPENSE";
  payer_name: string | null;
  attachments: string[];
  notes: string | null;
  created_at: string;
  // Aggregated từ phiếu con (đều giống nhau giữa các phiếu trong batch):
  voucher_date: string | null;
  ngay_tien?: string | null;
  account_id: string | null;
  account_name: string | null;
  business_result_accounting: boolean | null;
  creator_name: string | null;
  // Tổng hợp:
  vouchers: IncomeExpenseWithRelations[];
  voucher_count: number;
  total_amount: number;
  building_names: string[];
  has_approved: boolean;
  all_cancelled: boolean;
}
