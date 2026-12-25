import { depositPassNoticeSchema } from './depositPassNotice';
import { z } from 'zod';

/**
 * Phiếu cọc phải có tiền (Sale phòng đợt 3, 25/11/2026). Phiếu THU chưa gắn hợp đồng có hạng mục cọc vẫn giữ phòng
 * (room_has_holding_deposit) dù tổng 0 đ — audit 24/11 gặp một phiếu cọc 0 đ làm phòng biến khỏi sale ngay. Máy chủ chặn
 * bằng trigger `a1_ie_item_deposit_amount_positive` (migration 20261125165113) với câu dưới; form chặn trước với đúng
 * câu của hộp Cọc trên trang Sale.
 */
export const DEPOSIT_AMOUNT_SERVER_MESSAGE = 'Phiếu cọc phải có số tiền lớn hơn 0; giữ phòng không thu tiền thì dùng Lock tạm.';
export const DEPOSIT_AMOUNT_REQUIRED_MESSAGE = 'Nhập số tiền cọc lớn hơn 0. Giữ phòng không thu tiền thì dùng Lock tạm ở danh sách phòng trống.';
/** Phiếu cọc đã chọn hợp đồng (bổ sung cọc cho khách đang ở) không giữ phòng ⇒ không gợi ý Lock tạm. */
export const DEPOSIT_AMOUNT_CONTRACT_MESSAGE = 'Nhập số tiền cọc lớn hơn 0.';
export function depositAmountRequiredMessage(contractId: string | null | undefined): string {
  return contractId ? DEPOSIT_AMOUNT_CONTRACT_MESSAGE : DEPOSIT_AMOUNT_REQUIRED_MESSAGE;
}
/**
 * Câu dễ hiểu cho 22023 «Phiếu PTxxxx thiếu dòng cọc hợp lệ» / «… chưa có dòng tiền cọc» của #499
 * (attach_deposit_income_v1, đường create_deposit_income_v1 gọi thẳng nên đến trước luật của đợt 3). Mã phiếu trong câu
 * gốc không còn tồn tại vì giao dịch đã huỷ; nguyên nhân là tiền cọc ≤ 0 hoặc dòng cọc lệch hạng mục.
 */
export const DEPOSIT_INCOME_LINE_INVALID_MESSAGE =
  'Dòng tiền cọc chưa hợp lệ: tiền cọc phải lớn hơn 0 và đúng hạng mục Tiền cọc. Kiểm tra dòng Tiền cọc rồi lưu lại; giữ phòng không thu tiền thì dùng Lock tạm ở danh sách phòng trống.';

/**
 * Phiếu THU có hạng mục cọc mà tổng tiền các dòng cọc ≤ 0 ⇒ chỉ số mọi dòng cọc (để báo lỗi ở ô Số tiền của từng dòng).
 * Tiền dòng tính như máy chủ (auto_calc_item_amount: round(số lượng × đơn giá, 2)). Form chặn cả phiếu cọc đã chọn hợp
 * đồng: dòng cọc 0 đ không có nghĩa ở đâu cả (máy chủ chỉ chặn phiếu chưa gắn hợp đồng — phiếu giữ phòng).
 */
export function depositAmountErrorRows(
  voucherType: string | null | undefined,
  items: readonly { income_expense_type_id?: string | null; quantity?: number | null; unit_price?: number | null }[],
  depositTypeIds: ReadonlySet<string>,
): number[] {
  if (voucherType !== 'INCOME') return [];
  const rows: number[] = [];
  let total = 0;
  items.forEach((it, index) => {
    if (!it.income_expense_type_id || !depositTypeIds.has(it.income_expense_type_id)) return;
    rows.push(index);
    const amount = Math.round(Number(it.quantity ?? 0) * Number(it.unit_price ?? 0) * 100) / 100;
    total += Number.isFinite(amount) ? amount : 0;
  });
  return rows.length === 0 || total > 0 ? [] : rows;
}

// Schema cho hạng mục (item) trong phiếu thu/chi
export const itemSchema = z.object({
  income_expense_type_id: z.string().min(1, 'Vui lòng chọn loại hạng mục'),
  description: z.string().nullable().optional(),
  quantity: z.number().int().min(1, 'Số lượng phải >= 1'),
  unit_price: z.number().min(0, 'Đơn giá phải >= 0'),
  start_date: z.string().min(1, 'Vui lòng chọn ngày bắt đầu'),
  end_date: z.string().min(1, 'Vui lòng chọn ngày kết thúc'),
}).refine(
  (data) => data.start_date <= data.end_date,
  { message: 'Ngày bắt đầu không được sau ngày kết thúc', path: ['end_date'] }
);

// Schema cho form Phiếu thu/chi
const incomeExpenseFormBase = z.object({
  type: z.enum(['INCOME', 'EXPENSE'], {
    error: (issue) => (issue.input === undefined ? 'Vui lòng chọn loại phiếu' : undefined),
  }),
  name: z.string().min(1, 'Vui lòng nhập tên phiếu'),
  building_id: z.string().min(1, 'Chọn toà nhà cho phiếu.'),
  room_id: z.string().nullable().optional(),
  deposit_terms: z.object({
    pass_notice: depositPassNoticeSchema.optional(),
    expected_hold:z.string().uuid().nullable().optional(), expected_revision:z.number().int().optional(),
    hold_until:z.string().nullable().optional(), intended_move_in_on:z.string().nullable().optional(),
    topup_due_on:z.string().nullable().optional(),
  }).optional(),
  tenant_id: z.string().nullable().optional(),
  // Hợp đồng liên quan — bắt buộc cho phiếu cọc nếu HĐ đã tồn tại, optional
  // cho các loại khác. Nếu phòng có HĐ ACTIVE và user tạo cọc thì sẽ tự
  // prefill; với cọc trước HĐ thì để null, trigger DB sẽ tự link khi HĐ
  // được tạo.
  contract_id: z.string().nullable().optional(),
  payer_name: z.string().nullable().optional(),
  // Thông tin chuyển khoản người nhận (chỉ phiếu CHI) — phục vụ QR chi tiền.
  receive_bank_account: z.string().nullable().optional(),
  receive_bank_name: z.string().nullable().optional(),
  account_id: z.string().min(1, 'Chọn sổ quỹ ghi nhận phiếu.'),
  voucher_date: z.string().min(1, 'Chọn ngày trên phiếu.'),
  // null = tự động (DB suy theo hạng mục cọc → cọc không tính KQKD);
  // true/false = override tay. Mặc định null (auto).
  business_result_accounting: z.boolean().nullable().default(null),
  attachments: z.array(z.string()).default([]),
  // Cài đặt lặp lại (mirror Resident "Cài đặt lặp lại")
  // Giữ `.optional()` trơn: thứ tự `.default(x).optional()` cũ không có tác dụng ở
  // zod 3 (thiếu key ra undefined), còn zod 4 sẽ áp default — bỏ default để kết
  // quả parse không đổi; giá trị mặc định của form nằm ở defaultValues.
  repeat_cycle: z
    .enum(['NONE', 'WEEK', 'MONTH', 'QUARTER', 'YEAR'])
    .optional(),
  repeat_infinity: z.boolean().optional(),
  repeat_count: z.coerce.number({ error: (issue) => (issue.input === undefined ? undefined : 'Nhập số lần lặp là số nguyên từ 1 đến 240.') }).int('Nhập số lần lặp là số nguyên từ 1 đến 240.').min(0, 'Nhập số lần lặp là số nguyên từ 1 đến 240.').max(240, 'Nhập số lần lặp là số nguyên từ 1 đến 240.').optional(),
  // Chỉ còn nghĩa với phiếu THU: true (mặc định) = phiếu con tự ghi nhận đã thu và kế thừa sổ, false = phiếu con nằm ở
  // Chờ thu, sổ trống. Phiếu CHI lặp luôn sinh ở Chưa chi (25/12/2026) nên form không còn công tắc này cho phiếu chi.
  repeat_auto_approve: z.boolean().optional(),
  items: z.array(itemSchema).min(1, 'Vui lòng thêm ít nhất 1 hạng mục'),
});

// Chọn chu kỳ nhưng KHÔNG bật "Lặp vô hạn" thì bắt buộc số lần lặp >= 1 —
// tránh tạo phiếu "lặp" nhưng không bao giờ sinh phiếu con (cấu hình chết).
const repeatCountRule = (
  val: z.infer<typeof incomeExpenseFormBase>,
  ctx: z.RefinementCtx,
) => {
  const cycle = val.repeat_cycle ?? 'NONE';
  if (cycle !== 'NONE' && !val.repeat_infinity && (val.repeat_count ?? 0) < 1) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Nhập số lần lặp là số nguyên từ 1 đến 240 hoặc bật "Lặp vô hạn".',
      path: ['repeat_count'],
    });
  }
};

export const incomeExpenseFormSchema = incomeExpenseFormBase.superRefine(repeatCountRule);

/**
 * Được để trống sổ quỹ: mọi phiếu CHI (sổ chọn lúc bấm Chi; bỏ trống thì phiếu lưu ở Chưa chi), và phiếu có sẵn mà chưa
 * có sổ. Bắt chọn sổ ở đây là ép đổi dữ liệu chỉ để sửa một cái tên.
 */
export const incomeExpenseNoAccountFormSchema = incomeExpenseFormBase
  .extend({ account_id: z.string() })
  .superRefine(repeatCountRule);

export type IncomeExpenseFormValues = z.infer<typeof incomeExpenseFormSchema>;

// Schema cho Loại thu chi
export const incomeExpenseTypeFormSchema = z.object({
  name: z.string().min(1, 'Vui lòng nhập tên loại'),
  type: z.enum(['income', 'expense'], {
    error: (issue) => (issue.input === undefined ? 'Vui lòng chọn loại' : undefined),
  }),
  // Nhóm (category) bắt buộc — mỗi hạng mục phải thuộc 1 nhóm để dễ thống kê,
  // phân loại thu chi. Nhận null từ combobox → coerce '' rồi chặn rỗng.
  category: z
    .string({ error: (issue) => (issue.input === undefined ? undefined : 'Vui lòng chọn nhóm Thu/Chi') })
    .nullable()
    .transform((v) => (v ?? '').trim())
    .pipe(z.string().min(1, 'Vui lòng chọn nhóm Thu/Chi')),
  description: z.string().nullable().optional(),
  is_default: z.boolean().optional().default(false),
  // Cờ "hạng mục hạn chế" — chỉ người có quyền income_expenses.restricted_* thấy.
  is_restricted: z.boolean().optional().default(false),
  // Cờ "hạng mục đặc biệt" — cho phép ẩn dòng khỏi báo cáo Phân bổ lợi nhuận.
  hide_in_report: z.boolean().optional().default(false),
  // Danh mục chi chuẩn 03/10/2026 (chỉ superadmin / chủ công ty sửa) — chuỗi thô, đổi
  // sang cột thật ở lib/ieTypeCatalogDraft.ts và chỉ gửi khi người dùng đổi.
  keywords_text: z.string().optional(),
  sort_order_text: z
    .string()
    .optional()
    .refine((v) => !v?.trim() || /^-?\d{1,9}$/.test(v.trim()), 'Thứ tự phải là số nguyên'),
  quick_entry_hidden: z.boolean().optional(),
  archived: z.boolean().optional(),
  merged_into_id: z.string().nullable().optional(),
});

export type IncomeExpenseTypeFormValues = z.infer<typeof incomeExpenseTypeFormSchema>;

// Schema cho Mẫu in thu chi
export const incomeExpenseTemplateFormSchema = z.object({
  name: z.string().min(1, 'Vui lòng nhập tên mẫu'),
  description: z.string().nullable().optional(),
  template_file_url: z.string().nullable().optional(),
  is_default: z.boolean().optional().default(false),
  is_income_template: z.boolean().optional().default(false),
  field_mappings: z.record(z.string(), z.string()).nullable().optional(),
});

export type IncomeExpenseTemplateFormValues = z.infer<typeof incomeExpenseTemplateFormSchema>;

// Schema cho dòng import Excel
export const excelImportRowSchema = z.object({
  type: z.enum(['INCOME', 'EXPENSE']),
  building_name: z.string().min(1, 'Căn hộ không được trống'),
  room_name: z.string().optional(),
  payer_name: z.string().optional(),
  name: z.string().min(1, 'Tên phiếu không được trống'),
  voucher_date: z.string().min(1, 'Ngày không được trống'),
  item_name: z.string().min(1, 'Hạng mục không được trống'),
  amount: z.number().min(0, 'Số tiền phải >= 0'),
});

export type ExcelImportRow = z.infer<typeof excelImportRowSchema>;

// Validation: tổng tiền = tổng các hạng mục
export const validateTotalAmount = (
  items: Array<{ quantity: number; unit_price: number }>
): number => {
  return items.reduce((sum, item) => sum + item.quantity * item.unit_price, 0);
};

// Phiếu sau khi tạo là chốt — không cho sửa nội dung. Chỉ có thể Huỷ.
// (Giữ hàm để các component cũ vẫn import được nếu cần.)
export const canEditVoucher = (_status: string): boolean => {
  return false;
};

// =============================================
// Phiếu Thu/Chi Tổng (Batch)
// =============================================

// Mỗi hạng mục trong phiếu tổng = 1 phiếu lẻ sẽ được sinh ra,
// nên hạng mục có riêng building/room (khác với schema phiếu lẻ thường).
export const batchItemSchema = z
  .object({
    building_id: z.string().min(1, 'Vui lòng chọn tòa nhà'),
    room_id: z.string().nullable().optional(),
    income_expense_type_id: z.string().min(1, 'Vui lòng chọn loại hạng mục'),
    type_name: z.string().optional(),
    // "Tên phiếu lẻ" riêng của dòng — xem batchChildVoucherName.
    voucher_name: z.string().nullable().optional(),
    description: z.string().nullable().optional(),
    quantity: z.number().int().min(1).default(1),
    unit_price: z.number().min(0, 'Số tiền phải >= 0'),
    start_date: z.string().min(1, 'Vui lòng chọn ngày bắt đầu'),
    end_date: z.string().min(1, 'Vui lòng chọn ngày kết thúc'),
  })
  .refine((data) => data.start_date <= data.end_date, {
    message: 'Ngày bắt đầu không được sau ngày kết thúc',
    path: ['end_date'],
  });

export const incomeExpenseBatchFormSchema = z.object({
  type: z.enum(['INCOME', 'EXPENSE'], {
    error: (issue) => (issue.input === undefined ? 'Vui lòng chọn loại phiếu' : undefined),
  }),
  shared_name: z.string().min(1, 'Vui lòng nhập tên phiếu chung'),
  account_id: z.string().min(1, 'Vui lòng chọn sổ quỹ'),
  voucher_date: z.string().min(1, 'Chọn ngày trên phiếu.'),
  payer_name: z.string().nullable().optional(),
  // null = tự động (theo hạng mục cọc); true/false = override tay.
  business_result_accounting: z.boolean().nullable().default(null),
  attachments: z.array(z.string()).default([]),
  notes: z.string().nullable().optional(),
  items: z.array(batchItemSchema).min(1, 'Vui lòng thêm ít nhất 1 hạng mục'),
});

export type IncomeExpenseBatchFormValues = z.infer<typeof incomeExpenseBatchFormSchema>;

/** Phiếu tổng CHI: sổ được để trống, các phiếu lẻ lưu ở Chưa chi. */
export const incomeExpenseBatchNoAccountFormSchema = incomeExpenseBatchFormSchema.extend({ account_id: z.string() });

/**
 * Tên phiếu lẻ sinh ra từ một dòng của phiếu tổng.
 * Dòng có "Tên phiếu lẻ" ⇒ "<tên phiếu lẻ> - <tên phiếu tổng>" (vd "VSML 101 (3/7) - Chốt ML đợt 1"),
 * để mỗi phiếu lẻ mang đúng nội dung của nó. Để trống ⇒ giữ cách cũ "<tên phiếu tổng> - <loại hạng mục>".
 */
export const batchChildVoucherName = (
  sharedName: string,
  item: { voucher_name?: string | null; type_name?: string | null },
): string => {
  const tenLe = item.voucher_name?.trim();
  if (tenLe) {
    const tenTong = sharedName.trim();
    return tenTong ? `${tenLe} - ${tenTong}` : tenLe;
  }
  return `${sharedName} - ${item.type_name ?? ''}`.trim();
};
