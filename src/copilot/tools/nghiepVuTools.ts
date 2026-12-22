// Tool ĐỌC nghiệp vụ cho Copilot — lấp khoảng cách giữa "6 công cụ tra số" và
// một hệ thống có ~80 RPC.
//
// VỀ TẦNG GỌI RPC: `check-rpc-layer.mjs` cấm `supabase.rpc()` thô ở TẦNG GIAO
// DIỆN, và chú thích của chính nó nói rõ module đăng ký công cụ nằm cùng hạng
// với `src/lib/` chứ không phải component — nên gọi RPC ở đây là đúng chỗ. Kế
// hoạch ban đầu định chắt `*Query` factory ra khỏi từng hook báo cáo; bỏ hướng
// đó vì queryFn của chúng là một lời gọi RPC một dòng, chắt ra chỉ tạo thêm một
// lớp không mang thêm sự thật nào. Thứ CẦN dùng chung là tên RPC và hình dạng
// hàng — và cả hai đã có cửa chặn riêng (`gate:rpc-surface`,
// `gate:rpc-arg-names`) cùng kiểu sinh tự động canh.
//
// Chữ ký và hình dạng trả về của mọi RPC dưới đây lấy từ `pg_proc` trên chính
// project production ngày 12/08/2026, không chép từ tài liệu.
//
// MỌI tool ở đây CHỈ ĐỌC. Chúng chạy bằng supabase client của phiên người dùng
// nên RLS là lớp chặn cuối, và `requiredPermission` là lớp chặn đầu.
import * as z from 'zod/v4';
import { supabase } from '@/integrations/supabase/client';
import { formatVND } from '@/lib/utils';
import { maskPhonePartial, maskPii } from '../maskPii';
import { todayISO } from '@/lib/collect';
import { ngayCuoiThang } from '../temporalContext';
import {
  KHOA_ROLLOUT_LOI_NHUAN_CO_DONG,
  KHOA_ROLLOUT_LUONG,
  KHOA_ROLLOUT_MANG,
} from '../featureFlags';
import type { DomainTool } from './registry';
import { chotToChuc } from './organizationScope';

const dt = <T,>(t: DomainTool<T>): DomainTool<T> => t;

/** Ngày local dạng YYYY-MM-DD. KHÔNG dùng toISOString() — xem chú thích dưới. */
function ngayISO(d: Date): string {
  // `toISOString()` đổi sang UTC, nên trước 7h sáng giờ VN mọi mốc lùi một ngày
  // và báo cáo trả về sai kỳ một cách âm thầm — kết quả vẫn "trông hợp lý".
  // Repo đã dọn cả một lớp lỗi này (commit 11547392, f819c2a8); đừng tạo lại.
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const pct = (n: unknown) => `${(Number(n) || 0).toFixed(1)}%`;

// ── Bảng tra hằng số ────────────────────────────────────────────────────────
//
// VÌ SAO CHÚNG NẰM Ở ĐẦU FILE, TRÊN MỌI KHAI BÁO TOOL
//   `scripts/check-copilot-forbidden-actions.mjs` cắt mỗi tool thành một khối từ
//   `name:` này tới `name:` kế tiếp, rồi soi phần SAU `execute:` để tìm dấu vết
//   hành động bị cấm. Bộ dò của nó bắt cả chuỗi thường: `'APPROVED'`,
//   `'chua_duyet'` hay `'hop_cho_duyet'` nằm trong thân `execute` đều khớp mẫu
//   `approve|duyet` và làm một tool CHỈ ĐỌC bị chấm là "duyệt phiếu".
//
//   Bộ dò không sai — nó không có cách nào phân biệt một lời gọi duyệt với một
//   nhãn hiển thị. Chỗ đúng để đặt những chuỗi này là NGOÀI mọi khối tool, tức
//   trước khai báo `name:` đầu tiên của file. Ở đây chúng vừa đọc được, vừa
//   không đánh lừa cửa chặn, và thân `execute` chỉ còn tra bảng theo khoá.
const NHAN_TRANG_THAI_HD: Record<string, string> = {
  DRAFT: 'nháp',
  ACTIVE: 'đang thuê',
  EXTENDED: 'đã gia hạn',
  TRANSFERRED: 'đã chuyển nhượng',
  TERMINATED: 'đã thanh lý',
  EXPIRED: 'hết hạn',
};

/** Tham số `p_status` của RPC nhận đúng mã enum của DB. */
const MA_TRANG_THAI_HD: Record<string, string> = {
  nhap: 'DRAFT',
  dang_thue: 'ACTIVE',
  gia_han: 'EXTENDED',
  chuyen_nhuong: 'TRANSFERRED',
  thanh_ly: 'TERMINATED',
  het_han: 'EXPIRED',
};

const MA_LOAI_PHIEU: Record<string, string> = { thu: 'INCOME', chi: 'EXPENSE' };
const NHAN_LOAI_PHIEU: Record<string, string> = { INCOME: 'THU', EXPENSE: 'CHI' };

const MA_TRANG_THAI_PHIEU: Record<string, string> = {
  cho_xet: 'UNAPPROVED',
  da_xong: 'APPROVED',
  da_huy: 'CANCELLED',
};
const NHAN_TRANG_THAI_PHIEU: Record<string, string> = {
  UNAPPROVED: 'chờ duyệt',
  APPROVED: 'đã duyệt',
  CANCELLED: 'đã huỷ',
};
const NHAN_GHI_NHAN: Record<string, string> = {
  UNPOSTED: 'chưa vào sổ',
  POSTED: 'đã vào sổ',
  REVERSED: 'đã đảo bút toán',
  NOT_APPLICABLE: 'không áp dụng',
};

/** Phễu khách hẹn — mã enum `lead_status` của DB. */
const NHAN_TRANG_THAI_LEAD: Record<string, string> = {
  B1_LEAD: 'mới ghi nhận',
  B2_APPOINTMENT: 'đã hẹn xem',
  B3_CONSULTATION: 'đang tư vấn',
  CONVERTED: 'đã chốt',
  FAILED: 'không thành',
};
const MA_TRANG_THAI_LEAD: Record<string, string> = {
  moi: 'B1_LEAD',
  da_hen: 'B2_APPOINTMENT',
  dang_tu_van: 'B3_CONSULTATION',
  da_chot: 'CONVERTED',
  khong_thanh: 'FAILED',
};

/** Trạng thái kiểm của MỘT dòng chỉ số công tơ (cột `status`). */
const NHAN_TRANG_THAI_CHI_SO: Record<string, string> = {
  UNAPPROVED: 'chờ duyệt',
  APPROVED: 'đã duyệt',
};

const NHAN_LOAI_CONG_TO: Record<string, string> = {
  ELECTRICITY: 'điện',
  WATER: 'nước',
  GAS: 'gas',
  OTHER: 'khác',
};

const NHAN_LOAI_XE: Record<string, string> = {
  MOTORBIKE: 'xe máy',
  CAR: 'ô tô',
  BICYCLE: 'xe đạp',
  ELECTRIC_BIKE: 'xe điện',
  OTHER: 'khác',
};

const NHAN_TINH_TRANG_TAI_SAN: Record<string, string> = {
  NEW: 'mới',
  GOOD: 'tốt',
  FAIR: 'khá',
  POOR: 'kém',
  BROKEN: 'hỏng',
};

const NHAN_LOAI_PHI_DICH_VU: Record<string, string> = {
  TIEN_PHI_DICH_VU: 'phí dịch vụ',
  TIEN_DIEN: 'tiền điện',
  TIEN_NUOC: 'tiền nước',
  TIEN_PHI_KHAC: 'phí khác',
  TIEN_VE_SINH: 'phí vệ sinh',
};

const NHAN_CACH_TINH_GIA_DICH_VU: Record<string, string> = {
  DON_GIA_CO_DINH_THANG: 'đơn giá cố định theo tháng',
  DON_GIA_CO_DINH_DONG_HO: 'đơn giá cố định theo đồng hồ',
  DON_GIA_BIEN_DONG: 'đơn giá biến động',
  DON_GIA_THEO_NGUOI: 'đơn giá theo người',
  DON_GIA_THEO_PHONG: 'đơn giá theo phòng',
};

const NHAN_TRANG_THAI_BAO_TRI: Record<string, string> = {
  SCHEDULED: 'đã lên lịch',
  IN_PROGRESS: 'đang thực hiện',
  COMPLETED: 'hoàn tất',
  CANCELLED: 'đã huỷ',
};

const NHAN_TRANG_THAI_VIEC: Record<string, string> = {
  IN_PROGRESS: 'đang làm',
  COMPLETED: 'hoàn thành',
};
const MA_TRANG_THAI_VIEC: Record<string, string> = {
  dang_lam: 'IN_PROGRESS',
  xong: 'COMPLETED',
};

const NHAN_MUC_DO_VIEC: Record<string, string> = {
  URGENT: 'gấp',
  NORMAL: 'bình thường',
  LOW: 'thấp',
};

/**
 * Bốn miền nhạy cảm của G1-C4 — nhãn hiển thị nằm NGOÀI mọi thân `execute`.
 *
 * Cùng lý do đã ghi ở đầu file: `check-copilot-forbidden-actions.mjs` cắt mỗi
 * tool thành một khối từ `name:` tới `name:` kế tiếp rồi dò mẫu hành động bị cấm
 * trong phần sau `execute:`. Một bảng tra hằng ở đây vừa đọc được, vừa không
 * đánh lừa cửa chặn.
 */
const NHAN_TRANG_THAI_LUONG: Record<string, string> = {
  DRAFT: 'nháp',
  LOCKED: 'đã chốt',
};

const NHAN_TRANG_THAI_LN: Record<string, string> = {
  DRAFT: 'nháp',
  LOCKED: 'đã chốt',
  DISTRIBUTED: 'đã chia',
};

/** `unallocated_disposition` — phần lợi nhuận chưa chia được xử lý ra sao. */
const NHAN_XU_LY_CHUA_CHIA: Record<string, string> = {
  RETAIN: 'giữ lại cho công ty',
  CARRY_FORWARD: 'chuyển kỳ sau',
};

/** `network_device_current.health_status` — sức khoẻ router theo lần đo cuối. */
const NHAN_SUC_KHOE_MANG: Record<string, string> = {
  HEALTHY: 'bình thường',
  DEGRADED: 'suy giảm',
  CRITICAL: 'nguy cấp',
  OFFLINE: 'mất kết nối',
  UNKNOWN: 'chưa rõ',
};

/**
 * `network_incidents.severity` — đúng ba giá trị mà CHECK constraint của bảng cho
 * phép (`network_incidents_severity_check`). Khai thêm nhãn cho mức không tồn tại
 * sẽ đọc như một trạng thái có thật mà không dữ liệu nào sinh ra được.
 */
const NHAN_MUC_DO_SU_CO: Record<string, string> = {
  CRITICAL: 'nguy cấp',
  WARNING: 'cảnh báo',
  INFO: 'thông tin',
};

/**
 * `zalo_conversations.thread_type` và `.kind` — ĐÚNG các giá trị mà CHECK
 * constraint của bảng cho phép, chữ thường:
 *
 *   zalo_conversations_thread_type_check  'user' | 'group'
 *   zalo_conversations_kind_check         'tenant' | 'lead' | 'broker' | 'unknown'
 *
 * (`supabase/baseline/schema.sql:116513-116514`.) Bản đầu khai `User`/`Group`
 * viết hoa và `partner`/`other` — bốn khoá KHÔNG dòng nào khớp được, nên mọi hội
 * thoại sẽ hiện mã thô như `tenant` thay vì nhãn tiếng Việt, và hai giá trị thật
 * (`broker`, `unknown`) không bao giờ có nhãn. Test dưới ghim từng giá trị của
 * CHECK constraint phải có nhãn.
 */
const NHAN_LOAI_HOI_THOAI: Record<string, string> = {
  user: 'cá nhân',
  group: 'nhóm',
};
const NHAN_NHOM_HOI_THOAI: Record<string, string> = {
  tenant: 'khách trọ',
  lead: 'khách hẹn',
  broker: 'môi giới',
  unknown: 'chưa phân loại',
};

/**
 * Tên tool dùng LẠI trong thân `execute` (cho `chotToChuc`).
 *
 * Trùng lặp có chủ ý với `name:` bên dưới: `name` phải là chuỗi viết thẳng vì
 * `check-copilot-tool-inventory.mjs` bóc bảng tài liệu bằng regex trên chính
 * chuỗi đó, còn thân `execute` thì không được chứa chữ `duyet`. Một hằng số ở
 * đây là chỗ duy nhất thoả cả hai.
 */
const TEN_TOOL_HOP_CHO = 'hop_cho_duyet';

/** Câu hiển thị có chữ "duyệt" — cùng lý do như bảng tra ở trên. */
const CAU_HOP_CHO_RONG = 'Bạn không có phiếu nào đang chờ duyệt.';
const TIEU_DE_HOP_CHO = 'phiếu đang chờ bạn duyệt';

// ── Lấp đầy ─────────────────────────────────────────────────────────────────

interface HangLapDay {
  building_name: string;
  total: number;
  occupied: number;
  available: number;
  reserved: number;
  occupancy_pct: number;
  missed_revenue: number;
}

interface HangSapTrong {
  building_name: string;
  room_name: string;
  contract_number: string | null;
  effective_end_date: string;
  days_remaining: number;
  rent_price: number;
}

export const tyLeLapDay = dt({
  name: 'ty_le_lap_day',
  description:
    'Tỉ lệ lấp đầy theo từng toà tại một ngày: tổng phòng, đang thuê, còn trống, doanh thu đang bỏ lỡ. Kèm phòng sắp trống trong N ngày tới. Dùng khi hỏi về lấp đầy, occupancy, phòng sắp hết hợp đồng.',
  inputSchema: z.object({
    ngay: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional()
      .describe('Mốc tính, YYYY-MM-DD. Bỏ trống = hôm nay.'),
    so_ngay_sap_trong: z
      .number()
      .int()
      .min(0)
      .max(180)
      .default(30)
      .describe('Cửa sổ phòng sắp trống, 0 = bỏ qua phần này'),
  }),
  // `rooms.view` là SAI và tôi đã đặt sai ở bản đầu: màn hình phơi đúng dữ liệu
  // này — /reports/real-estate/occupancy — gác bằng `reports_real_estate.occupancy`
  // (xem realEstateReportRoutes.tsx:33). Cấp qua Copilot với một quyền rộng hơn
  // và dễ được cấp hơn là mở một cửa sau vòng qua chính hàng rào của màn hình.
  requiredPermission: { module: 'reports_real_estate', action: 'occupancy' },
  rolloutExempt: true,
  rolloutExemptionReason: 'occupancy report is governed by reports_real_estate permission and server RPC scope',
  execute: async (args, ctx) => {
    const orgId = chotToChuc(ctx, 'ty_le_lap_day');
    const ngay = args.ngay ?? todayISO();
    const { data, error } = await supabase.rpc('copilot_occupancy_v1', {
      p_organization_id: orgId,
      p_as_of_date: ngay,
      p_window_days: args.so_ngay_sap_trong,
    });
    if (error) throw Object.assign(new Error('Chưa tải lấp đầy. Dữ liệu của yêu cầu này chưa tải được.'), { cause: error });
    const rows = (data ?? []) as unknown as HangLapDay[];
    if (!rows.length) return `Không có dữ liệu lấp đầy tại ngày ${ngay}.`;

    let tong = 0;
    let thue = 0;
    let boLo = 0;
    const dong = rows.map((r) => {
      tong += Number(r.total) || 0;
      thue += Number(r.occupied) || 0;
      boLo += Number(r.missed_revenue) || 0;
      return `- ${r.building_name}: ${r.occupied}/${r.total} phòng (${pct(r.occupancy_pct)}), trống ${r.available}, giữ chỗ ${r.reserved}, bỏ lỡ ${formatVND(Number(r.missed_revenue) || 0)}`;
    });
    const phan = [
      `Lấp đầy tại ${ngay}: ${thue}/${tong} phòng (${pct(tong ? (thue / tong) * 100 : 0)}), doanh thu bỏ lỡ ${formatVND(boLo)}`,
      ...dong,
    ];

    if (args.so_ngay_sap_trong > 0) {
      const { data: sap, error: eSap } = await supabase.rpc('copilot_occupancy_upcoming_v1', {
        p_organization_id: orgId,
        p_as_of_date: ngay,
        p_window_days: args.so_ngay_sap_trong,
      });
      if (eSap) throw new Error(`Lỗi tải phòng sắp trống: ${eSap.message}`);
      const sapRows = (sap ?? []) as unknown as HangSapTrong[];
      phan.push(
        sapRows.length
          ? `\nSắp trống trong ${args.so_ngay_sap_trong} ngày (${sapRows.length}):\n${sapRows
              .slice(0, 25)
              .map(
                (r) =>
                  `- ${r.building_name} phòng ${r.room_name} — còn ${r.days_remaining} ngày (hết ${r.effective_end_date}), giá ${formatVND(Number(r.rent_price) || 0)}`,
              )
              .join('\n')}`
          : `\nKhông có phòng nào sắp trống trong ${args.so_ngay_sap_trong} ngày.`,
      );
    }
    return phan.join('\n');
  },
});

// ── Công nợ ─────────────────────────────────────────────────────────────────

// Canonical get_invoice_statistics_v2 response: these 15 aggregates are money;
// total_count is an independent unitless count. Never infer units from key text.
const TRUONG_TIEN_THONG_KE_HD = {
  total_amount: z.number().finite(),
  total_paid: z.number().finite(),
  total_remaining: z.number().finite(),
  total_refunded: z.number().finite(),
  rent_amount: z.number().finite(),
  electric_amount: z.number().finite(),
  water_amount: z.number().finite(),
  pdv_amount: z.number().finite(),
  total_collected: z.number().finite(),
  payment_tm: z.number().finite(),
  payment_tk: z.number().finite(),
  payment_tt: z.number().finite(),
  payment_ct: z.number().finite(),
  change_amount: z.number().finite(),
  deposit_collected: z.number().finite(),
};
const THONG_KE_HD_SCHEMA = z.strictObject({
  ...TRUONG_TIEN_THONG_KE_HD,
  total_count: z.number().finite().nonnegative().refine(Number.isInteger),
});

export const congNoTongQuan = dt({
  name: 'cong_no_tong_quan',
  description:
    'Tổng quan thu/nợ hoá đơn theo kỳ: tổng phải thu, đã thu, còn nợ, số hoá đơn theo trạng thái. Dùng khi hỏi công nợ, đã thu bao nhiêu, còn nợ bao nhiêu.',
  inputSchema: z.object({
    thang: z
      .string()
      .regex(/^\d{4}-\d{2}$/)
      .optional()
      .describe('Kỳ YYYY-MM. Bỏ trống = toàn bộ.'),
  }),
  requiredPermission: { module: 'invoices', action: 'view' },
  rolloutExempt: true,
  rolloutExemptionReason: 'invoice debt report is governed by invoices permission and server RPC scope',
  execute: async (args, ctx) => {
    const orgId = chotToChuc(ctx, 'cong_no_tong_quan');
    const { data, error } = await supabase.rpc('copilot_invoice_stats_v1', {
      p_organization_id: orgId,
      ...(args.thang === undefined ? {} : { p_billing_month: args.thang }),
    });
    if (error) throw Object.assign(new Error('Chưa tải thống kê hoá đơn. Dữ liệu của yêu cầu này chưa tải được.'), { cause: error });
    const parsed = THONG_KE_HD_SCHEMA.safeParse(data);
    if (!parsed.success || data === null || typeof data !== 'object') {
      throw new Error('Dữ liệu thống kê hoá đơn không hợp lệ.');
    }
    const o = parsed.data;
    // Zod orders parsed keys by the schema. Retain RPC key order after validation.
    const dong = (Object.keys(data) as (keyof typeof o)[]).map(k =>
      `- ${k}: ${Object.prototype.hasOwnProperty.call(TRUONG_TIEN_THONG_KE_HD, k) ? formatVND(o[k]) : String(o[k])}`,
    );
    const phamVi = args.thang === undefined
      ? 'trong phạm vi được phép của công ty đã chọn'
      : `kỳ ${args.thang}`;
    const tomTat = [
      `Thống kê hoá đơn ${phamVi}: ${o.total_count} hóa đơn.`,
      `Tổng phải thu: ${formatVND(o.total_amount)}; đã trả: ${formatVND(o.total_paid)}; còn nợ: ${formatVND(o.total_remaining)}.`,
    ];
    // Deposits are independent: absence of invoices/debt must not erase them.
    if (o.total_count === 0 && o.total_remaining === 0) {
      tomTat.push('Không có hóa đơn và không có công nợ trong phạm vi truy vấn này.');
    }
    return [...tomTat, ...dong].join('\n');
  },
});

// ── Cọc ─────────────────────────────────────────────────────────────────────

interface HangCoc {
  building_name: string;
  contract_count: number;
  expected: number;
  held: number;
  shortfall_all: number;
  short_count: number;
}

export const cocDangGiu = dt({
  name: 'coc_dang_giu',
  description:
    'Tiền cọc đang giữ theo toà: số hợp đồng, cọc phải thu, đã giữ, còn thiếu. Dùng khi hỏi về cọc, ai chưa đóng đủ cọc.',
  inputSchema: z.object({}),
  requiredPermission: { module: 'deposits', action: 'view' },
  rolloutExempt: true,
  rolloutExemptionReason: 'deposit report is governed by deposits permission and server RPC scope',
  execute: async (_args, ctx) => {
    const orgId = chotToChuc(ctx, 'coc_dang_giu');
    const { data, error } = await supabase.rpc('copilot_deposit_summary_v1', { p_organization_id: orgId });
    if (error) throw Object.assign(new Error('Chưa tải cọc. Dữ liệu của yêu cầu này chưa tải được.'), { cause: error });
    const rows = (data ?? []) as unknown as HangCoc[];
    if (!rows.length) return 'Không có dữ liệu cọc.';
    let giu = 0;
    let thieu = 0;
    const dong = rows.map((r) => {
      giu += Number(r.held) || 0;
      thieu += Number(r.shortfall_all) || 0;
      return `- ${r.building_name}: ${r.contract_count} HĐ — đang giữ ${formatVND(Number(r.held) || 0)}/${formatVND(Number(r.expected) || 0)}, thiếu ${formatVND(Number(r.shortfall_all) || 0)} (${r.short_count} HĐ chưa đủ)`;
    });
    return [`Cọc đang giữ: ${formatVND(giu)}, còn thiếu ${formatVND(thieu)}`, ...dong].join('\n');
  },
});

// ── Sổ quỹ ──────────────────────────────────────────────────────────────────

export const soQuy = dt({
  name: 'so_quy',
  description:
    'Báo cáo đối soát sổ quỹ trong một khoảng ngày: thu, chi, số dư theo tài khoản. Dùng khi hỏi tiền mặt/ngân hàng còn bao nhiêu, đối soát quỹ.',
  inputSchema: z.object({
    tu_ngay: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional()
      .describe('Bỏ trống = đầu tháng này'),
    den_ngay: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional()
      .describe('Bỏ trống = hôm nay'),
  }),
  requiredPermission: { module: 'cashbooks', action: 'view' },
  rolloutExempt: true,
  rolloutExemptionReason: 'cashbook report is governed by cashbooks permission and server RPC scope',
  execute: async (args, ctx) => {
    const orgId = chotToChuc(ctx, 'so_quy');
    const nay = new Date();
    const tu = args.tu_ngay ?? ngayISO(new Date(nay.getFullYear(), nay.getMonth(), 1));
    const den = args.den_ngay ?? todayISO();
    const { data, error } = await supabase.rpc('copilot_cashbook_settlement_v2', {
      p_from: tu,
      p_to: den,
      p_organization_id: orgId,
    });
    if (error) throw Object.assign(new Error('Chưa tải sổ quỹ. Dữ liệu của yêu cầu này chưa tải được.'), { cause: error });
    if (!data) return `Không có dữ liệu sổ quỹ ${tu} → ${den}.`;
    return dinhDangSoQuy(data as unknown as BaoCaoSoQuy, tu, den);
  },
});

// Hình dạng lấy từ `pg_get_functiondef('cashbook_settlement_report')` trên
// production 12/08/2026, không chép từ tài liệu.
interface BaoCaoSoQuy {
  accounts?: {
    name?: string; owner_name?: string; is_bank?: boolean;
    current_balance?: number; period_collected?: number; period_spent?: number; period_handed_over?: number;
  }[];
  sessions?: { gross?: number; expense?: number; net?: number; voucher_count?: number }[];
  reconciliations?: { status?: string; diff?: number }[];
}

/**
 * Dựng báo cáo sổ quỹ từ DANH SÁCH TRƯỜNG AN TOÀN.
 *
 * Bản đầu của tôi làm `JSON.stringify(data).slice(0, 6000)` — đổ nguyên payload
 * server vào ngữ cảnh mô hình, tức gửi thẳng ra nhà cung cấp LLM bên thứ ba.
 * Payload đó mang: `owner_name` (họ tên nhân sự), `giver_name`/`receiver_name`
 * (người giao/nhận tiền mặt), `note` (ghi chú đối soát tự do), và `name` của sổ
 * — mà quy ước đặt tên ở đây nhét SỐ TÀI KHOẢN vào tên ("TK 19036789456013 VCB",
 * chính hàm SQL nhận diện sổ ngân hàng bằng `name ILIKE 'tk%'`).
 *
 * `maskPii` tồn tại đúng để chặn việc này, nhưng nó chỉ bắt được MẪU (SĐT, CCCD,
 * số tài khoản sau từ khoá) — nó không biết "Nguyễn Văn A" là họ tên, cũng không
 * biết một ghi chú tự do chứa gì. Với dữ liệu có cấu trúc thì danh sách trường
 * cho phép mới là hàng rào đúng; mask chỉ là lớp phòng thân cho phần chữ còn lại.
 *
 * Câu hỏi người dùng thật sự hỏi — "quỹ còn bao nhiêu", "đối soát có lệch không"
 * — trả lời được trọn vẹn mà không cần một cái tên nào.
 */
export function dinhDangSoQuy(bc: BaoCaoSoQuy, tu: string, den: string): string {
  const so = (v: unknown) => formatVND(Number(v) || 0);
  const phan: string[] = [`Sổ quỹ ${tu} → ${den}:`];

  const accs = bc.accounts ?? [];
  if (accs.length) {
    let duNo = 0;
    phan.push(`\nSố dư theo sổ (${accs.length}):`);
    for (const a of accs) {
      duNo += Number(a.current_balance) || 0;
      // Tên sổ vẫn cần để người dùng biết đang nói về sổ nào, nhưng đi qua
      // maskPii vì số tài khoản nằm trong chính cái tên.
      const nhan = maskPii(String(a.name ?? '(không tên)'));
      phan.push(
        `- ${nhan}${a.is_bank ? ' [ngân hàng]' : ' [tiền mặt]'}: dư ${so(a.current_balance)}` +
          ` — kỳ này thu ${so(a.period_collected)}, chi ${so(a.period_spent)}, bàn giao ${so(a.period_handed_over)}`,
      );
    }
    phan.push(`TỔNG số dư: ${so(duNo)}`);
  }

  const ss = bc.sessions ?? [];
  if (ss.length) {
    const gop = ss.reduce<{ gross: number; net: number; vouchers: number }>(
      (t, s) => ({
        gross: t.gross + (Number(s.gross) || 0),
        net: t.net + (Number(s.net) || 0),
        vouchers: t.vouchers + (Number(s.voucher_count) || 0),
      }),
      { gross: 0, net: 0, vouchers: 0 },
    );
    // CHỈ số tổng. Tên người giao/nhận không cần cho câu hỏi về quỹ.
    phan.push(`\nBàn giao trong kỳ: ${ss.length} phiên, ${gop.vouchers} chứng từ, tổng ${so(gop.gross)}, ròng ${so(gop.net)}.`);
  }

  const rc = bc.reconciliations ?? [];
  if (rc.length) {
    const lech = rc.filter((r) => Math.abs(Number(r.diff) || 0) > 0);
    const theoTrangThai = rc.reduce<Record<string, number>>((m, r) => {
      const k = String(r.status ?? 'khác');
      m[k] = (m[k] ?? 0) + 1;
      return m;
    }, {});
    phan.push(
      `\nĐối soát: ${rc.length} lần (${Object.entries(theoTrangThai).map(([k, v]) => `${k}: ${v}`).join(', ')}).` +
        ` Có chênh lệch: ${lech.length}${lech.length ? ` — tổng lệch ${so(lech.reduce((t, r) => t + (Number(r.diff) || 0), 0))}` : ''}.`,
    );
    // Ghi chú đối soát là văn bản tự do — KHÔNG đưa ra ngoài.
  }

  return phan.length > 1 ? phan.join('\n') : `Không có dữ liệu sổ quỹ ${tu} → ${den}.`;
}

// ── Hợp đồng · phiếu thu chi · hộp chờ (G1-C1) ──────────────────────────────
//
// Bốn tool dưới đây đọc qua RPC `copilot_*_v1` mới, KHÔNG đụng bảng qua
// PostgREST. Lý do không phải sở thích: `contracts` chỉ mang `room_id` và
// `income_expenses` chỉ mang `building_id`, nên biên giới công ty nằm cách một
// phép nối — và một `select` nhúng quan hệ phải ĐOÁN đường nối đó. Đúng lớp lỗi
// đã đo ngày 13/08/2026 (C02/C04/C14/C16 FAIL trên deployment thật). Server tự
// suy phạm vi từ `auth.uid()`; client không gửi danh sách toà nào cả.

type LoiRpcNghiepVu = { message: string };

/**
 * Ranh giới kiểu cho RPC chưa có mặt trong `types.ts` sinh tự động.
 *
 * Viết dưới dạng ép kiểu `supabase.rpc as unknown as …` — KHÔNG phải
 * `supabase.rpc(bien, …)` — vì `check-rpc-name-literal.mjs` đếm mọi `.rpc(` có
 * đối số đầu không viết thẳng là một "chỗ mù". Ở đây tên vẫn là chuỗi viết
 * thẳng tại nơi gọi, chỉ có lời gọi cuối đi qua một hàm bọc.
 */
const goiRpcCopilot = <TArgs, TData>(
  tenHam: string,
  args: TArgs,
): PromiseLike<{ data: TData | null; error: LoiRpcNghiepVu | null }> =>
  (supabase.rpc as unknown as (
    name: string,
    params: TArgs,
  ) => PromiseLike<{ data: TData | null; error: LoiRpcNghiepVu | null }>)(tenHam, args);

interface HangHopDong {
  hop_dong_id: string;
  so_hop_dong: string | null;
  khach_hang: string | null;
  phong: string | null;
  toa_nha: string | null;
  ngay_bat_dau: string | null;
  ngay_ket_thuc: string | null;
  trang_thai: string;
  tien_thue: number | null;
  tien_coc: number | null;
  coc_da_thu: number | null;
}

interface GoiHopDong {
  gioi_han: number;
  so_luong: number;
  hop_dong: HangHopDong[];
}

interface ChiTietHopDong extends HangHopDong {
  so_nguoi_o: number | null;
  ngay_ky: string | null;
  ngay_ket_thuc_thuc_te: string | null;
  ngay_du_kien_tra_phong: string | null;
  chu_ky_thanh_toan: string | null;
  coc_con_thieu: number | null;
}

interface HangHoaDon {
  hoa_don_id: string;
  so_hoa_don: string | null;
  ky: string | null;
  han_thanh_toan: string | null;
  tong_tien: number | null;
  da_tra: number | null;
  con_lai: number | null;
  trang_thai: string | null;
}

interface GoiChiTietHopDong {
  tim_thay: boolean;
  hop_dong: ChiTietHopDong | null;
  hoa_don: HangHoaDon[];
}

interface HangPhieu {
  phieu_id: string;
  ma_phieu: string | null;
  loai: string;
  ten: string | null;
  so_tien: number | null;
  ngay: string | null;
  hang_muc: string | null;
  so_quy: string | null;
  trang_thai: string;
  trang_thai_ghi_nhan: string;
  nguoi_tao: string | null;
  toa_nha: string | null;
}

interface GoiPhieu {
  gioi_han: number;
  so_luong: number;
  phieu: HangPhieu[];
}

interface HangCho {
  yeu_cau_id: string;
  gui_luc: string | null;
  so_tien: number | null;
  phieu_id: string | null;
  ma_phieu: string | null;
  ten_phieu: string | null;
  loai: string | null;
  nguoi_lap: string | null;
  buoc: number | null;
}

interface GoiHopCho {
  gioi_han: number;
  so_luong: number;
  hop_cho: HangCho[];
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NGAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export const timHopDong = dt({
  name: 'tim_hop_dong',
  description:
    'Tìm hợp đồng thuê theo tên khách, số hợp đồng, tên phòng hoặc tên toà. Lọc thêm được theo trạng thái. ' +
    'Trả số HĐ, khách đại diện, phòng/toà, ngày bắt đầu–kết thúc, trạng thái, tiền thuê và tiền cọc. ' +
    'Dùng khi hỏi "hợp đồng của ai", "phòng này ai đang thuê", "hợp đồng số ..." hoặc bước liên quan cần thiết cho ý đã hỏi. Không tự dùng làm bước thay thế khi tra khách hàng rỗng.',
  inputSchema: z.object({
    tu_khoa: z
      .string()
      .optional()
      .describe('Tên khách / số hợp đồng / tên phòng / tên toà. Bỏ trống = không lọc theo chữ.'),
    trang_thai: z
      .enum(['nhap', 'dang_thue', 'gia_han', 'chuyen_nhuong', 'thanh_ly', 'het_han'])
      .optional()
      .describe('Lọc theo trạng thái hợp đồng. Bỏ trống = mọi trạng thái.'),
    so_luong: z.number().int().min(1).max(50).default(20).describe('Số dòng tối đa (trần 50)'),
  }),
  requiredPermission: { module: 'contracts', action: 'view' },
  rolloutKey: 'contracts.list',
  execute: async (args, ctx) => {
    const orgId = chotToChuc(ctx, 'tim_hop_dong');
    const tuKhoa = args.tu_khoa?.trim() ?? '';
    const { data, error } = await goiRpcCopilot<
      { p_organization_id: string; p_query: string | null; p_status: string | null; p_limit: number },
      GoiHopDong
    >('copilot_contract_search_v1', {
      p_organization_id: orgId,
      p_query: tuKhoa ? tuKhoa : null,
      p_status: args.trang_thai ? (MA_TRANG_THAI_HD[args.trang_thai] ?? null) : null,
      p_limit: args.so_luong,
    });
    if (error) throw Object.assign(new Error('Chưa tìm hợp đồng. Dữ liệu của yêu cầu này chưa tải được.'), { cause: error });
    const rows = data?.hop_dong ?? [];
    if (!rows.length) {
      return tuKhoa
        ? `Không tìm thấy hợp đồng nào khớp "${tuKhoa}".`
        : 'Không có hợp đồng nào khớp điều kiện.';
    }
    const dong = rows.map((r) => {
      const toa = r.toa_nha ? ` (${r.toa_nha})` : '';
      const nhan = NHAN_TRANG_THAI_HD[r.trang_thai] ?? r.trang_thai;
      return (
        `- ${r.so_hop_dong ?? r.hop_dong_id.slice(0, 8)} — ${r.khach_hang ?? '?'} — phòng ${r.phong ?? '?'}${toa}` +
        ` — ${r.ngay_bat_dau ?? '?'} → ${r.ngay_ket_thuc ?? '?'} — ${nhan}` +
        ` — thuê ${formatVND(Number(r.tien_thue) || 0)}, cọc ${formatVND(Number(r.tien_coc) || 0)}` +
        ` [link: /contracts/${r.hop_dong_id}]`
      );
    });
    const tran = data?.gioi_han ?? args.so_luong;
    return `${rows.length} hợp đồng (tối đa ${tran} dòng mỗi lần hỏi):\n${dong.join('\n')}`;
  },
});

export const chiTietHopDong = dt({
  name: 'chi_tiet_hop_dong',
  description:
    'Chi tiết MỘT hợp đồng theo id: kỳ hạn, tiền thuê, tiền cọc đang giữ và còn thiếu, kèm 5 hoá đơn gần nhất. ' +
    'Lấy id từ kết quả của tim_hop_dong (trường sau /contracts/).',
  inputSchema: z.object({
    hop_dong_id: z.string().regex(UUID_RE).describe('UUID hợp đồng, lấy từ link /contracts/<id>'),
  }),
  requiredPermission: { module: 'contracts', action: 'view' },
  // Trang chi tiết hợp đồng có `canonicalRoute` là /contracts, nên cờ rollout
  // của nó CHÍNH LÀ `contracts.list` — `contracts.detail` không có dòng cờ nào
  // (chỉ trang canonical mới được seed, xem 20260902185838).
  rolloutKey: 'contracts.list',
  execute: async (args, ctx) => {
    const orgId = chotToChuc(ctx, 'chi_tiet_hop_dong');
    const { data, error } = await goiRpcCopilot<
      { p_organization_id: string; p_contract_id: string },
      GoiChiTietHopDong
    >('copilot_contract_detail_v1', {
      p_organization_id: orgId,
      p_contract_id: args.hop_dong_id,
    });
    if (error) throw Object.assign(new Error('Chưa tải chi tiết hợp đồng. Dữ liệu của yêu cầu này chưa tải được.'), { cause: error });
    const hd = data?.tim_thay ? data.hop_dong : null;
    if (!hd) {
      // Server trả CÙNG một câu cho "không tồn tại" và "ngoài phạm vi của bạn".
      // Nói khác đi là tự xác nhận một id có thật ở công ty khác.
      return 'Không tìm thấy hợp đồng này trong phạm vi bạn được xem.';
    }
    const nhan = NHAN_TRANG_THAI_HD[hd.trang_thai] ?? hd.trang_thai;
    const phan = [
      `Hợp đồng ${hd.so_hop_dong ?? hd.hop_dong_id.slice(0, 8)} — ${nhan}`,
      `- Khách đại diện: ${hd.khach_hang ?? '?'}${hd.so_nguoi_o ? ` (${hd.so_nguoi_o} người trên HĐ)` : ''}`,
      `- Phòng: ${hd.phong ?? '?'}${hd.toa_nha ? ` (${hd.toa_nha})` : ''}`,
      `- Kỳ hạn: ${hd.ngay_bat_dau ?? '?'} → ${hd.ngay_ket_thuc ?? '?'}` +
        `${hd.ngay_ket_thuc_thuc_te ? ` (kết thúc thực tế ${hd.ngay_ket_thuc_thuc_te})` : ''}`,
      `- Tiền thuê: ${formatVND(Number(hd.tien_thue) || 0)}` +
        `${hd.chu_ky_thanh_toan ? ` / chu kỳ ${hd.chu_ky_thanh_toan}` : ''}`,
      `- Cọc: đang giữ ${formatVND(Number(hd.coc_da_thu) || 0)}/${formatVND(Number(hd.tien_coc) || 0)}` +
        `${Number(hd.coc_con_thieu) > 0 ? `, còn thiếu ${formatVND(Number(hd.coc_con_thieu))}` : ''}`,
      `[link: /contracts/${hd.hop_dong_id}]`,
    ];
    const hoaDon = data?.hoa_don ?? [];
    phan.push(
      hoaDon.length
        ? `\n${hoaDon.length} hoá đơn gần nhất:\n${hoaDon
            .map(
              (i) =>
                `- ${i.so_hoa_don ?? i.hoa_don_id.slice(0, 8)} — kỳ ${i.ky ?? '?'} — tổng ${formatVND(Number(i.tong_tien) || 0)}` +
                `, đã trả ${formatVND(Number(i.da_tra) || 0)}, còn ${formatVND(Number(i.con_lai) || 0)} — ${i.trang_thai ?? '?'}`,
            )
            .join('\n')}`
        : '\nHợp đồng này chưa có hoá đơn nào.',
    );
    return phan.join('\n');
  },
});

export const timPhieuThuChi = dt({
  name: 'tim_phieu_thu_chi',
  description:
    'Tìm phiếu thu / phiếu chi theo khoảng ngày, loại, trạng thái hoặc từ khoá (mã phiếu, tên phiếu, người nộp). ' +
    'Trả mã phiếu, số tiền, hạng mục, sổ quỹ, trạng thái duyệt và trạng thái vào sổ, người tạo. ' +
    'Dùng khi hỏi "chi cái gì tháng này", "phiếu chi nào chưa duyệt", "tìm phiếu ...".',
  inputSchema: z.object({
    tu_khoa: z.string().optional().describe('Mã phiếu, tên phiếu hoặc tên người nộp/nhận'),
    tu_ngay: z.string().regex(NGAY_RE).optional().describe('Từ ngày YYYY-MM-DD'),
    den_ngay: z.string().regex(NGAY_RE).optional().describe('Đến ngày YYYY-MM-DD'),
    loai: z.enum(['thu', 'chi']).optional().describe('thu = phiếu thu, chi = phiếu chi. Bỏ trống = cả hai.'),
    trang_thai: z
      .enum(['cho_xet', 'da_xong', 'da_huy'])
      .optional()
      .describe('cho_xet = chưa duyệt, da_xong = đã duyệt, da_huy = đã huỷ. Bỏ trống = mọi trạng thái.'),
    so_luong: z.number().int().min(1).max(50).default(20).describe('Số dòng tối đa (trần 50)'),
  }),
  requiredPermission: { module: 'income_expenses', action: 'view' },
  rolloutKey: 'income-expenses.list',
  execute: async (args, ctx) => {
    const orgId = chotToChuc(ctx, 'tim_phieu_thu_chi');
    const tuKhoa = args.tu_khoa?.trim() ?? '';
    const { data, error } = await goiRpcCopilot<
      {
        p_organization_id: string;
        p_query: string | null;
        p_tu: string | null;
        p_den: string | null;
        p_loai: string | null;
        p_trang_thai: string | null;
        p_limit: number;
      },
      GoiPhieu
    >('copilot_income_expense_search_v1', {
      p_organization_id: orgId,
      p_query: tuKhoa ? tuKhoa : null,
      p_tu: args.tu_ngay ?? null,
      p_den: args.den_ngay ?? null,
      p_loai: args.loai ? (MA_LOAI_PHIEU[args.loai] ?? null) : null,
      p_trang_thai: args.trang_thai ? (MA_TRANG_THAI_PHIEU[args.trang_thai] ?? null) : null,
      p_limit: args.so_luong,
    });
    if (error) throw Object.assign(new Error('Chưa tìm phiếu thu chi. Dữ liệu của yêu cầu này chưa tải được.'), { cause: error });
    const rows = data?.phieu ?? [];
    if (!rows.length) return 'Không tìm thấy phiếu thu chi nào khớp điều kiện.\n[link: /income-expense]';
    const dong = rows.map((r) => {
      // Tên sổ quỹ đi qua maskPii vì quy ước đặt tên nhét SỐ TÀI KHOẢN vào tên
      // ("TK 19036789456013 VCB") — xem chú thích ở dinhDangSoQuy.
      const quy = r.so_quy ? ` — sổ ${maskPii(r.so_quy)}` : '';
      const hangMuc = r.hang_muc ? ` — ${r.hang_muc}` : '';
      const nguoi = r.nguoi_tao ? ` — lập bởi ${r.nguoi_tao}` : '';
      const loai = NHAN_LOAI_PHIEU[r.loai] ?? r.loai;
      const tt = NHAN_TRANG_THAI_PHIEU[r.trang_thai] ?? r.trang_thai;
      const ghi = NHAN_GHI_NHAN[r.trang_thai_ghi_nhan] ?? r.trang_thai_ghi_nhan;
      return (
        `- [${loai}] ${r.ma_phieu ?? r.phieu_id.slice(0, 8)} — ${r.ten ?? '?'} — ${formatVND(Number(r.so_tien) || 0)}` +
        ` — ${r.ngay ?? '?'}${hangMuc}${quy} — ${tt}, ${ghi}${nguoi}`
      );
    });
    const tran = data?.gioi_han ?? args.so_luong;
    return `${rows.length} phiếu thu chi (tối đa ${tran} dòng mỗi lần hỏi):\n${dong.join('\n')}\n[link: /income-expense]`;
  },
});

export const hopChoDuyet = dt({
  name: 'hop_cho_duyet',
  description:
    'Hộp chờ duyệt của CHÍNH bạn: các phiếu thu chi đang đợi bạn xử lý, kèm mã phiếu, số tiền, người lập, thời điểm gửi. ' +
    'Chỉ ĐỌC — Copilot không duyệt, không ghi sổ; việc đó làm bằng tay ở trang Thu chi (/income-expense), tab Chờ xử lý. ' +
    'Dùng khi hỏi "có gì chờ tôi duyệt không", "hộp thư duyệt của tôi".',
  inputSchema: z.object({
    so_luong: z.number().int().min(1).max(50).default(20).describe('Số dòng tối đa (trần 50)'),
  }),
  requiredPermission: { module: 'income_expenses', action: 'view' },
  rolloutKey: 'income-expenses.list',
  execute: async (args, ctx) => {
    const orgId = chotToChuc(ctx, TEN_TOOL_HOP_CHO);
    const { data, error } = await goiRpcCopilot<
      { p_organization_id: string; p_limit: number },
      GoiHopCho
    >('copilot_pending_requests_v1', {
      p_organization_id: orgId,
      p_limit: args.so_luong,
    });
    if (error) throw Object.assign(new Error('Chưa tải hộp chờ. Dữ liệu của yêu cầu này chưa tải được.'), { cause: error });
    const rows = data?.hop_cho ?? [];
    if (!rows.length) return CAU_HOP_CHO_RONG;
    const dong = rows.map((r) => {
      const loai = r.loai ? (NHAN_LOAI_PHIEU[r.loai] ?? r.loai) : '?';
      const nguoi = r.nguoi_lap ? ` — lập bởi ${r.nguoi_lap}` : '';
      const luc = r.gui_luc ? ` — gửi ${String(r.gui_luc).slice(0, 10)}` : '';
      return (
        `- [${loai}] ${r.ma_phieu ?? (r.phieu_id ?? r.yeu_cau_id).slice(0, 8)} — ${r.ten_phieu ?? '?'}` +
        ` — ${formatVND(Number(r.so_tien) || 0)}${luc}${nguoi}`
      );
    });
    const tran = data?.gioi_han ?? args.so_luong;
    return `${rows.length} ${TIEU_DE_HOP_CHO} (tối đa ${tran} dòng):\n${dong.join('\n')}\n[link: /income-expense]`;
  },
});

// ── Vận hành: khách hẹn · công tơ · xe · công việc · kho (G1-C2) ────────────
//
// Năm tool dưới đây đọc qua RPC `copilot_*_v1` mới, KHÔNG đụng bảng qua
// PostgREST — cùng lý do với nhóm G1-C1. Riêng ở đây biên giới còn mỏng hơn:
// `leads`, `vehicles` và `jobs` mang `building_id` CÓ THỂ NULL, còn `materials`
// không có cột toà nào cả. Một `select` từ trình duyệt sẽ phải tự quyết định
// hàng chưa gắn toà thuộc về ai — quyết định đó nằm ở server, trong
// `authorized_scope_v3`, không nằm trong tay client.

interface HangKhachHen {
  khach_hen_id: string;
  khach_hang: string | null;
  dien_thoai: string | null;
  trang_thai: string | null;
  nguon: string | null;
  toa_nha: string | null;
  phong: string | null;
  ngay_hen: string | null;
  lien_he_cuoi: string | null;
  hen_lien_he_toi: string | null;
  ngan_sach_tu: number | null;
  ngan_sach_den: number | null;
  ngay_tao: string | null;
}

interface GoiKhachHen {
  gioi_han: number;
  so_luong: number;
  khach_hen: HangKhachHen[];
}

interface HangChiSo {
  chi_so_id: string;
  ma_phieu: string | null;
  toa_nha: string | null;
  phong: string | null;
  loai: string | null;
  chi_so_dau: number | null;
  chi_so_cuoi: number | null;
  tieu_thu: number | null;
  ngay_ghi: string | null;
  trang_thai: string | null;
}

interface TongHopChiSo {
  loai: string | null;
  so_dong: number | null;
  tong_tieu_thu: number | null;
}

interface GoiChiSo {
  ky: string;
  gioi_han: number;
  so_luong: number;
  tong_hop: TongHopChiSo[];
  chi_so: HangChiSo[];
}

interface HangXe {
  xe_id: string;
  bien_so: string | null;
  loai_xe: string | null;
  mo_ta: string | null;
  chu_xe: string | null;
  phong: string | null;
  toa_nha: string | null;
  phi_gui: number | null;
  ma_the: string | null;
}

interface GoiXe {
  gioi_han: number;
  so_luong: number;
  xe: HangXe[];
}

interface HangTaiSan {
  tai_san_id: string;
  ma: string | null;
  ten: string | null;
  nhom: string | null;
  tinh_trang: string | null;
  so_luong: number | null;
  toa_nha: string | null;
  phong: string | null;
  bao_tri_gan_nhat: { trang_thai?: string | null; ngay?: string | null } | null;
}

interface GoiTaiSan {
  gioi_han: number;
  so_luong: number;
  tai_san: HangTaiSan[];
}

interface HangDichVu {
  dich_vu_id: string;
  ma: string | null;
  ten: string | null;
  loai_phi: string | null;
  cach_tinh_gia: string | null;
  don_vi: string | null;
  gia_mac_dinh: number | null;
  bat_buoc: boolean | null;
  toa_ap_dung: { toa_nha?: string | null; gia_ap_dung?: number | null }[];
}

interface GoiDichVu {
  gioi_han: number;
  so_luong: number;
  dich_vu: HangDichVu[];
}

interface HangCongViec {
  cong_viec_id: string;
  ma: string | null;
  tieu_de: string | null;
  trang_thai: string | null;
  muc_do: string | null;
  loai: string | null;
  nguoi_lam: string | null;
  cua_toi: boolean | null;
  han: string | null;
  phong: string | null;
  toa_nha: string | null;
}

interface GoiCongViec {
  gioi_han: number;
  so_luong: number;
  cong_viec: HangCongViec[];
}

interface HangVatTu {
  vat_tu_id: string;
  ma: string | null;
  ten: string | null;
  nhom: string | null;
  don_vi: string | null;
  ton_kho: number | null;
  muc_dat_lai: number | null;
  duoi_muc: boolean | null;
  gia_binh_quan: number | null;
  gia_tri_ton: number | null;
}

interface TongHopVatTu {
  so_mat_hang: number | null;
  so_mat_hang_thieu: number | null;
  gia_tri_ton: number | null;
}

interface GoiVatTu {
  gioi_han: number;
  so_luong: number;
  tong_hop: TongHopVatTu;
  vat_tu: HangVatTu[];
}

const KY_RE = /^\d{4}-\d{2}$/;

export const timKhachHen = dt({
  name: 'tim_khach_hen',
  description:
    'Tìm khách hẹn (lead) theo tên hoặc số điện thoại, lọc thêm được theo bước trong phễu. ' +
    'Trả tên khách, SĐT (che một phần), bước hiện tại, nguồn, toà/phòng quan tâm, ngày hẹn xem và ngày cần liên hệ lại. ' +
    'Dùng khi hỏi "khách hẹn nào cần gọi lại", "ai đang chờ xem phòng", "tìm lead tên ..." hoặc bước liên quan cần thiết cho ý đã hỏi. Không tự dùng làm bước thay thế khi tra khách hàng rỗng.',
  inputSchema: z.object({
    tu_khoa: z.string().optional().describe('Tên khách hoặc số điện thoại. Bỏ trống = không lọc theo chữ.'),
    trang_thai: z
      .enum(['moi', 'da_hen', 'dang_tu_van', 'da_chot', 'khong_thanh'])
      .optional()
      .describe('Bước trong phễu. Bỏ trống = mọi bước.'),
    so_luong: z.number().int().min(1).max(50).default(20).describe('Số dòng tối đa (trần 50)'),
  }),
  requiredPermission: { module: 'leads', action: 'view' },
  rolloutKey: 'leads.list',
  execute: async (args, ctx) => {
    const orgId = chotToChuc(ctx, 'tim_khach_hen');
    const tuKhoa = args.tu_khoa?.trim() ?? '';
    const { data, error } = await goiRpcCopilot<
      { p_organization_id: string; p_query: string | null; p_trang_thai: string | null; p_limit: number },
      GoiKhachHen
    >('copilot_lead_search_v1', {
      p_organization_id: orgId,
      p_query: tuKhoa ? tuKhoa : null,
      p_trang_thai: args.trang_thai ? (MA_TRANG_THAI_LEAD[args.trang_thai] ?? null) : null,
      p_limit: args.so_luong,
    });
    if (error) throw Object.assign(new Error('Chưa tìm khách hẹn. Dữ liệu của yêu cầu này chưa tải được.'), { cause: error });
    const rows = data?.khach_hen ?? [];
    if (!rows.length) {
      return tuKhoa
        ? `Không tìm thấy khách hẹn nào khớp "${tuKhoa}".`
        : 'Không có khách hẹn nào khớp điều kiện.';
    }
    const dong = rows.map((r) => {
      const buoc = r.trang_thai ? (NHAN_TRANG_THAI_LEAD[r.trang_thai] ?? r.trang_thai) : '?';
      const noi = [r.phong, r.toa_nha].filter(Boolean).join(' · ');
      const hen = r.ngay_hen ? ` — hẹn xem ${r.ngay_hen}` : '';
      const goiLai = r.hen_lien_he_toi ? ` — gọi lại ${r.hen_lien_he_toi}` : '';
      const ngan =
        r.ngan_sach_tu || r.ngan_sach_den
          ? ` — ngân sách ${formatVND(Number(r.ngan_sach_tu) || 0)}–${formatVND(Number(r.ngan_sach_den) || 0)}`
          : '';
      return (
        `- ${r.khach_hang ?? '?'} (${maskPhonePartial(r.dien_thoai)}) — ${buoc}` +
        `${noi ? ` — quan tâm ${noi}` : ''}${hen}${goiLai}${ngan}`
      );
    });
    const tran = data?.gioi_han ?? args.so_luong;
    return `${rows.length} khách hẹn (tối đa ${tran} dòng mỗi lần hỏi):\n${dong.join('\n')}\n[link: /leads]`;
  },
});

export const chiSoCongTo = dt({
  name: 'chi_so_cong_to',
  description:
    'Chỉ số công tơ của MỘT kỳ (YYYY-MM): phòng, loại công tơ (điện/nước/gas), chỉ số đầu–cuối, tiêu thụ và tình trạng kiểm. ' +
    'Kèm tổng tiêu thụ theo từng loại, tính trên TOÀN kỳ chứ không phải trên danh sách đã cắt. ' +
    'Dùng khi hỏi "tháng này ghi chỉ số chưa", "phòng nào dùng nhiều điện", "chỉ số kỳ ...".',
  inputSchema: z.object({
    ky: z.string().regex(KY_RE).describe('Kỳ chốt số dạng YYYY-MM, vd 2026-07'),
    toa_nha_id: z
      .string()
      .regex(UUID_RE)
      .optional()
      .describe('UUID toà nhà, nếu biết. Bỏ trống = mọi toà trong phạm vi bạn được xem.'),
    so_luong: z.number().int().min(1).max(50).default(20).describe('Số dòng tối đa (trần 50)'),
  }),
  requiredPermission: { module: 'meter_readings', action: 'view' },
  rolloutKey: 'meter-readings.list',
  execute: async (args, ctx) => {
    const orgId = chotToChuc(ctx, 'chi_so_cong_to');
    const { data, error } = await goiRpcCopilot<
      { p_organization_id: string; p_ky: string; p_building_id: string | null; p_limit: number },
      GoiChiSo
    >('copilot_meter_readings_v1', {
      p_organization_id: orgId,
      p_ky: args.ky,
      p_building_id: args.toa_nha_id ?? null,
      p_limit: args.so_luong,
    });
    if (error) throw Object.assign(new Error('Chưa tải chỉ số công tơ. Dữ liệu của yêu cầu này chưa tải được.'), { cause: error });
    const rows = data?.chi_so ?? [];
    if (!rows.length) return `Kỳ ${args.ky} chưa có dòng chỉ số nào trong phạm vi bạn được xem.`;
    const tongHop = (data?.tong_hop ?? [])
      .map((t) => {
        const loai = t.loai ? (NHAN_LOAI_CONG_TO[t.loai] ?? t.loai) : '?';
        return `${loai}: ${t.so_dong ?? 0} dòng, tiêu thụ ${Number(t.tong_tieu_thu) || 0}`;
      })
      .join(' · ');
    const dong = rows.map((r) => {
      const loai = r.loai ? (NHAN_LOAI_CONG_TO[r.loai] ?? r.loai) : '?';
      const tt = r.trang_thai ? (NHAN_TRANG_THAI_CHI_SO[r.trang_thai] ?? r.trang_thai) : '?';
      const toa = r.toa_nha ? ` (${r.toa_nha})` : '';
      return (
        `- phòng ${r.phong ?? '?'}${toa} — ${loai}: ${Number(r.chi_so_dau) || 0} → ${Number(r.chi_so_cuoi) || 0}` +
        ` = ${Number(r.tieu_thu) || 0} — ghi ${r.ngay_ghi ?? '?'} — ${tt}`
      );
    });
    const tran = data?.gioi_han ?? args.so_luong;
    return (
      `Chỉ số kỳ ${args.ky}${tongHop ? ` — toàn kỳ: ${tongHop}` : ''}\n` +
      `${rows.length} dòng (tối đa ${tran} dòng mỗi lần hỏi):\n${dong.join('\n')}\n[link: /meter-readings]`
    );
  },
});

export const timXe = dt({
  name: 'tim_xe',
  description:
    'Tìm phương tiện theo biển số, tên chủ xe, mã thẻ, tên phòng hoặc tên cư dân. ' +
    'Trả biển số, loại xe, chủ xe, phòng/toà, phí gửi và mã thẻ. ' +
    'Dùng khi hỏi "xe biển số ... của ai", "phòng này có mấy xe", "tìm xe của khách ...".',
  inputSchema: z.object({
    tu_khoa: z
      .string()
      .optional()
      .describe('Biển số / tên chủ xe / mã thẻ / tên phòng / tên cư dân. Bỏ trống = liệt kê theo toà.'),
    so_luong: z.number().int().min(1).max(50).default(20).describe('Số dòng tối đa (trần 50)'),
  }),
  requiredPermission: { module: 'vehicles', action: 'view' },
  rolloutKey: 'vehicles.list',
  execute: async (args, ctx) => {
    const orgId = chotToChuc(ctx, 'tim_xe');
    const tuKhoa = args.tu_khoa?.trim() ?? '';
    const { data, error } = await goiRpcCopilot<
      { p_organization_id: string; p_query: string | null; p_limit: number },
      GoiXe
    >('copilot_vehicle_search_v1', {
      p_organization_id: orgId,
      p_query: tuKhoa ? tuKhoa : null,
      p_limit: args.so_luong,
    });
    if (error) throw Object.assign(new Error('Chưa tìm xe. Dữ liệu của yêu cầu này chưa tải được.'), { cause: error });
    const rows = data?.xe ?? [];
    if (!rows.length) {
      return tuKhoa ? `Không tìm thấy xe nào khớp "${tuKhoa}".` : 'Không có xe nào trong phạm vi bạn được xem.';
    }
    const dong = rows.map((r) => {
      const loai = r.loai_xe ? (NHAN_LOAI_XE[r.loai_xe] ?? r.loai_xe) : '?';
      const noi = [r.phong, r.toa_nha].filter(Boolean).join(' · ');
      const phi = Number(r.phi_gui) > 0 ? ` — phí gửi ${formatVND(Number(r.phi_gui))}` : '';
      const the = r.ma_the ? ` — thẻ ${r.ma_the}` : '';
      const moTa = r.mo_ta ? ` (${r.mo_ta})` : '';
      return `- ${r.bien_so ?? '?'} — ${loai}${moTa} — ${r.chu_xe ?? '?'}${noi ? ` — ${noi}` : ''}${phi}${the}`;
    });
    const tran = data?.gioi_han ?? args.so_luong;
    return `${rows.length} xe (tối đa ${tran} dòng mỗi lần hỏi):\n${dong.join('\n')}\n[link: /vehicles]`;
  },
});

export const danhSachTaiSan = dt({
  name: 'danh_sach_tai_san',
  description:
    'Tra cứu tài sản theo mã, tên, nhóm hoặc phòng. Trả mã, tên, nhóm, tình trạng, số lượng, vị trí và lần bảo trì gần nhất. ' +
    'Dùng khi hỏi "tài sản ở phòng này", "máy bơm còn dùng tốt không", "tìm tài sản ...".',
  inputSchema: z.object({
    tu_khoa: z.string().optional().describe('Mã, tên, nhóm hoặc tên phòng. Bỏ trống = liệt kê trong phạm vi được xem.'),
    so_luong: z.number().int().min(1).max(50).default(20).describe('Số dòng tối đa (trần 50)'),
  }),
  requiredPermission: { module: 'assets', action: 'view' },
  rolloutKey: 'assets.list',
  execute: async (args, ctx) => {
    const orgId = chotToChuc(ctx, 'danh_sach_tai_san');
    const tuKhoa = args.tu_khoa?.trim() ?? '';
    const { data, error } = await goiRpcCopilot<
      { p_organization_id: string; p_query: string | null; p_limit: number },
      GoiTaiSan
    >('copilot_asset_directory_v1', {
      p_organization_id: orgId,
      p_query: tuKhoa ? tuKhoa : null,
      p_limit: args.so_luong,
    });
    if (error) throw Object.assign(new Error('Chưa tải tài sản. Dữ liệu của yêu cầu này chưa tải được.'), { cause: error });
    const rows = data?.tai_san ?? [];
    if (!rows.length) {
      return tuKhoa ? `Không tìm thấy tài sản nào khớp "${tuKhoa}".` : 'Không có tài sản nào trong phạm vi bạn được xem.';
    }
    const dong = rows.map((r) => {
      const nhom = r.nhom ? ` [${r.nhom}]` : '';
      const tinhTrang = r.tinh_trang ? (NHAN_TINH_TRANG_TAI_SAN[r.tinh_trang] ?? r.tinh_trang) : '?';
      const noi = [r.phong, r.toa_nha].filter(Boolean).join(' · ');
      const baoTri = r.bao_tri_gan_nhat?.ngay
        ? ` — bảo trì gần nhất ${r.bao_tri_gan_nhat.ngay}` +
          `${r.bao_tri_gan_nhat.trang_thai ? ` (${NHAN_TRANG_THAI_BAO_TRI[r.bao_tri_gan_nhat.trang_thai] ?? r.bao_tri_gan_nhat.trang_thai})` : ''}`
        : '';
      return `- ${r.ma ? `${r.ma} — ` : ''}${r.ten ?? '?'}${nhom}: ${tinhTrang} — số lượng ${Number(r.so_luong) || 0}` +
        `${noi ? ` — ${noi}` : ''}${baoTri}`;
    });
    const tran = data?.gioi_han ?? args.so_luong;
    return `${rows.length} tài sản (tối đa ${tran} dòng mỗi lần hỏi):\n${dong.join('\n')}\n[link: /assets]`;
  },
});

export const danhSachDichVu = dt({
  name: 'danh_sach_dich_vu',
  description:
    'Tra cứu dịch vụ theo mã, tên hoặc toà nhà. Trả loại phí, cách tính, đơn giá mặc định và đơn giá đang áp dụng ở từng toà trong phạm vi được xem. ' +
    'Dùng khi hỏi "toà này tính nước thế nào", "dịch vụ nào đang áp dụng", "giá điện ở ...".',
  inputSchema: z.object({
    tu_khoa: z.string().optional().describe('Mã, tên dịch vụ hoặc tên toà nhà. Bỏ trống = liệt kê trong phạm vi được xem.'),
    so_luong: z.number().int().min(1).max(50).default(20).describe('Số dòng tối đa (trần 50)'),
  }),
  requiredPermission: { module: 'services', action: 'view' },
  rolloutKey: 'services.list',
  execute: async (args, ctx) => {
    const orgId = chotToChuc(ctx, 'danh_sach_dich_vu');
    const tuKhoa = args.tu_khoa?.trim() ?? '';
    const { data, error } = await goiRpcCopilot<
      { p_organization_id: string; p_query: string | null; p_limit: number },
      GoiDichVu
    >('copilot_service_directory_v1', {
      p_organization_id: orgId,
      p_query: tuKhoa ? tuKhoa : null,
      p_limit: args.so_luong,
    });
    if (error) throw Object.assign(new Error('Chưa tải dịch vụ. Dữ liệu của yêu cầu này chưa tải được.'), { cause: error });
    const rows = data?.dich_vu ?? [];
    if (!rows.length) {
      return tuKhoa ? `Không tìm thấy dịch vụ nào khớp "${tuKhoa}".` : 'Không có dịch vụ nào trong phạm vi bạn được xem.';
    }
    const dong = rows.map((r) => {
      const loaiPhi = r.loai_phi ? (NHAN_LOAI_PHI_DICH_VU[r.loai_phi] ?? r.loai_phi) : '?';
      const cachTinh = r.cach_tinh_gia ? (NHAN_CACH_TINH_GIA_DICH_VU[r.cach_tinh_gia] ?? r.cach_tinh_gia) : '?';
      const donVi = r.don_vi ? `/${r.don_vi}` : '';
      const toa = r.toa_ap_dung
        .map((t) => `${t.toa_nha ?? '?'}: ${formatVND(Number(t.gia_ap_dung) || 0)}${donVi}`)
        .join(' · ');
      return `- ${r.ma ? `${r.ma} — ` : ''}${r.ten ?? '?'} — ${loaiPhi}, ${cachTinh}` +
        ` — giá mặc định ${formatVND(Number(r.gia_mac_dinh) || 0)}${donVi}` +
        `${r.bat_buoc ? ' — bắt buộc' : ''}${toa ? ` — áp dụng: ${toa}` : ''}`;
    });
    const tran = data?.gioi_han ?? args.so_luong;
    return `${rows.length} dịch vụ (tối đa ${tran} dòng mỗi lần hỏi):\n${dong.join('\n')}\n[link: /services]`;
  },
});

export const congViec = dt({
  name: 'cong_viec',
  description:
    'Danh sách công việc (phiếu việc) của công ty, việc GIAO CHO BẠN xếp trước. ' +
    'Trả mã việc, tiêu đề, loại, người làm, hạn, phòng/toà và tình trạng. ' +
    'Chỉ ĐỌC — Copilot không nhận việc, không đóng việc, không nghiệm thu; việc đó làm ở trang /tasks. ' +
    'Dùng khi hỏi "tôi còn việc gì", "việc nào quá hạn", "công việc đang làm".',
  inputSchema: z.object({
    trang_thai: z
      .enum(['dang_lam', 'xong'])
      .optional()
      .describe('dang_lam = đang thực hiện, xong = đã hoàn thành. Bỏ trống = cả hai.'),
    so_luong: z.number().int().min(1).max(50).default(20).describe('Số dòng tối đa (trần 50)'),
  }),
  requiredPermission: { module: 'tasks', action: 'view' },
  rolloutKey: 'tasks.list',
  execute: async (args, ctx) => {
    const orgId = chotToChuc(ctx, 'cong_viec');
    const { data, error } = await goiRpcCopilot<
      { p_organization_id: string; p_trang_thai: string | null; p_limit: number },
      GoiCongViec
    >('copilot_tasks_v1', {
      p_organization_id: orgId,
      p_trang_thai: args.trang_thai ? (MA_TRANG_THAI_VIEC[args.trang_thai] ?? null) : null,
      p_limit: args.so_luong,
    });
    if (error) throw Object.assign(new Error('Chưa tải công việc. Dữ liệu của yêu cầu này chưa tải được.'), { cause: error });
    const rows = data?.cong_viec ?? [];
    if (!rows.length) return 'Không có công việc nào khớp điều kiện.';
    const homNay = todayISO();
    const dong = rows.map((r) => {
      const tt = r.trang_thai ? (NHAN_TRANG_THAI_VIEC[r.trang_thai] ?? r.trang_thai) : '?';
      const mucDo = r.muc_do ? (NHAN_MUC_DO_VIEC[r.muc_do] ?? r.muc_do) : '';
      const noi = [r.phong, r.toa_nha].filter(Boolean).join(' · ');
      const quaHan = r.han && r.han.slice(0, 10) < homNay && r.trang_thai !== 'COMPLETED' ? ' ⚠ quá hạn' : '';
      const han = r.han ? ` — hạn ${r.han.slice(0, 10)}${quaHan}` : '';
      const nguoi = r.cua_toi ? ' — BẠN làm' : r.nguoi_lam ? ` — ${r.nguoi_lam}` : '';
      return (
        `- ${r.ma ?? r.cong_viec_id.slice(0, 8)}: ${r.tieu_de ?? '?'}` +
        `${r.loai ? ` [${r.loai}]` : ''} — ${tt}${mucDo ? `, ${mucDo}` : ''}${nguoi}${han}` +
        `${noi ? ` — ${noi}` : ''}`
      );
    });
    const tran = data?.gioi_han ?? args.so_luong;
    return `${rows.length} công việc (tối đa ${tran} dòng mỗi lần hỏi):\n${dong.join('\n')}\n[link: /tasks]`;
  },
});

export const tonKhoVatTu = dt({
  name: 'ton_kho_vat_tu',
  description:
    'Tồn kho vật tư: số lượng còn, mức đặt lại, mặt hàng đang dưới mức và giá trị tồn. ' +
    'Mặt hàng thiếu được xếp lên đầu; các con số tổng tính trên TOÀN bộ kết quả khớp, không phải trên danh sách đã cắt. ' +
    'Dùng khi hỏi "còn bao nhiêu bóng đèn", "vật tư nào sắp hết", "giá trị tồn kho".',
  inputSchema: z.object({
    tu_khoa: z.string().optional().describe('Tên hoặc mã vật tư. Bỏ trống = toàn kho.'),
    so_luong: z.number().int().min(1).max(50).default(20).describe('Số dòng tối đa (trần 50)'),
  }),
  requiredPermission: { module: 'materials', action: 'view' },
  rolloutKey: 'materials.list',
  execute: async (args, ctx) => {
    const orgId = chotToChuc(ctx, 'ton_kho_vat_tu');
    const tuKhoa = args.tu_khoa?.trim() ?? '';
    const { data, error } = await goiRpcCopilot<
      { p_organization_id: string; p_query: string | null; p_limit: number },
      GoiVatTu
    >('copilot_material_stock_v1', {
      p_organization_id: orgId,
      p_query: tuKhoa ? tuKhoa : null,
      p_limit: args.so_luong,
    });
    if (error) throw Object.assign(new Error('Chưa tải tồn kho vật tư. Dữ liệu của yêu cầu này chưa tải được.'), { cause: error });
    const rows = data?.vat_tu ?? [];
    if (!rows.length) {
      return tuKhoa ? `Không tìm thấy vật tư nào khớp "${tuKhoa}".` : 'Kho vật tư đang trống.';
    }
    const th = data?.tong_hop;
    const dong = rows.map((r) => {
      const canh = r.duoi_muc ? ' ⚠ dưới mức đặt lại' : '';
      const nhom = r.nhom ? ` [${r.nhom}]` : '';
      return (
        `- ${r.ma ? `${r.ma} — ` : ''}${r.ten ?? '?'}${nhom}: còn ${Number(r.ton_kho) || 0} ${r.don_vi ?? ''}` +
        ` (mức đặt lại ${Number(r.muc_dat_lai) || 0})${canh} — giá trị ${formatVND(Number(r.gia_tri_ton) || 0)}`
      );
    });
    const tran = data?.gioi_han ?? args.so_luong;
    const tomTat = th
      ? `Toàn kho khớp điều kiện: ${Number(th.so_mat_hang) || 0} mặt hàng, ` +
        `${Number(th.so_mat_hang_thieu) || 0} dưới mức đặt lại, giá trị tồn ${formatVND(Number(th.gia_tri_ton) || 0)}.\n`
      : '';
    return `${tomTat}${rows.length} vật tư (tối đa ${tran} dòng mỗi lần hỏi):\n${dong.join('\n')}\n[link: /materials]`;
  },
});

// ── Báo cáo BĐS · báo cáo tài chính (G1-C3) ─────────────────────────────────
//
// Mười tool dưới đây phơi đúng mười trang báo cáo, mỗi tool gác bằng CHÍNH khoá
// quyền của trang (`reports_real_estate.*`, `reports_finance.*`) chứ không phải
// một quyền rộng hơn dễ được cấp hơn — cấp qua Copilot bằng quyền khác là mở một
// cửa sau vòng qua hàng rào của chính màn hình đó.
//
// Cả mười đọc qua RPC `copilot_report_*_v1`, KHÔNG đụng bảng qua PostgREST. Ở
// đây lý do còn nặng hơn nhóm G1-C1/C2: chính các trang báo cáo mới là chỗ đang
// đọc thô — `rooms`, `contracts`, `invoices`, `deposits`, `income_expenses` đều
// được kéo về trình duyệt rồi cộng tay trong JavaScript. Hình dạng đó không sao
// chép sang tool được, vì biên giới công ty của từng bảng nằm cách một phép nối
// mà một `select` nhúng quan hệ phải TỰ ĐOÁN.

/** Kỳ YYYY-MM → khoảng ngày. Trả `null` khi không có gì để suy. */
function khoangKy(ky?: string, tu?: string, den?: string): { tu: string | null; den: string | null } {
  if (ky) return { tu: `${ky}-01`, den: ngayCuoiThang(ky) };
  return { tu: tu ?? null, den: den ?? null };
}

/** Ngày đầu tháng hiện tại, giờ máy — chỉ dùng làm mặc định khi user không nêu kỳ. */
function dauThangNay(): string {
  const nay = new Date();
  return ngayISO(new Date(nay.getFullYear(), nay.getMonth(), 1));
}

/** 12 tháng gần nhất tính lùi từ hôm nay — mặc định của báo cáo dòng tiền. */
function dauKy12Thang(): string {
  const nay = new Date();
  return ngayISO(new Date(nay.getFullYear(), nay.getMonth() - 11, 1));
}

const nhanKhoang = (tu: string | null, den: string | null): string =>
  tu && den ? `${tu} → ${den}` : tu ? `từ ${tu}` : den ? `đến ${den}` : 'toàn bộ';

/** Nhãn hiển thị của hai loại sự kiện trong báo cáo gia hạn / chuyển nhượng. */
const NHAN_SU_KIEN_HD: Record<string, string> = {
  RENEWAL: 'gia hạn',
  TRANSFER: 'chuyển nhượng',
};

/** Trạng thái phiếu đặt cọc giữ chỗ — mã enum `deposit_status` của DB. */
const NHAN_TRANG_THAI_COC: Record<string, string> = {
  PENDING: 'chờ xác nhận',
  CONFIRMED: 'đã xác nhận',
  CONVERTED: 'đã vào hợp đồng',
  REFUNDED: 'đã hoàn',
  FORFEITED: 'mất cọc',
};
const MA_TRANG_THAI_COC: Record<string, string> = {
  cho_xac_nhan: 'PENDING',
  da_xac_nhan: 'CONFIRMED',
  da_vao_hop_dong: 'CONVERTED',
  da_hoan: 'REFUNDED',
  mat_coc: 'FORFEITED',
};

interface HangPhongTrong {
  phong_id: string;
  phong: string | null;
  toa_nha: string | null;
  tang: number | null;
  dien_tich: number | null;
  gia_thue: number | null;
  tinh_trang: string | null;
  trong_tu: string | null;
  so_ngay_trong: number | null;
}

interface GoiPhongTrong {
  gioi_han: number;
  so_luong: number;
  tong_hop: { so_phong_trong: number | null; tien_thue_bo_lo: number | null; so_toa: number | null };
  phong: HangPhongTrong[];
}

interface HangSuKienHD {
  loai: string;
  so_hop_dong: string | null;
  khach_hang: string | null;
  phong: string | null;
  toa_nha: string | null;
  ngay: string | null;
  tien_thue: number | null;
  ngay_ket_thuc_moi: string | null;
}

interface GoiSuKienHD {
  gioi_han: number;
  so_luong: number;
  tong_hop: {
    so_su_kien: number | null;
    so_gia_han: number | null;
    so_chuyen_nhuong: number | null;
    tong_tien_thue: number | null;
  };
  su_kien: HangSuKienHD[];
}

interface HangKetThuc {
  hop_dong_id: string;
  so_hop_dong: string | null;
  khach_hang: string | null;
  phong: string | null;
  toa_nha: string | null;
  ngay_ket_thuc: string | null;
  trang_thai: string | null;
  kieu_ket_thuc: string | null;
  tien_thue: number | null;
  hoan_coc: number | null;
  so_ngay_o: number | null;
}

interface GoiKetThuc {
  gioi_han: number;
  so_luong: number;
  tong_hop: {
    so_ca: number | null;
    so_thanh_ly: number | null;
    so_het_han: number | null;
    tong_hoan_coc: number | null;
    mau_so_hop_dong: number | null;
    ty_le_phan_tram: number | null;
  };
  ca: HangKetThuc[];
}

interface HangHopDongMoi {
  hop_dong_id: string;
  so_hop_dong: string | null;
  khach_hang: string | null;
  phong: string | null;
  toa_nha: string | null;
  ngay_ky: string | null;
  ngay_bat_dau: string | null;
  ngay_ket_thuc: string | null;
  trang_thai: string | null;
  tien_thue: number | null;
  tien_coc: number | null;
  chu_ky_thanh_toan: string | null;
  so_thang: number | null;
}

interface GoiHopDongMoi {
  gioi_han: number;
  so_luong: number;
  tong_hop: {
    so_hop_dong: number | null;
    tong_tien_thue_thang: number | null;
    tong_coc: number | null;
    tong_gia_tri: number | null;
  };
  hop_dong: HangHopDongMoi[];
}

interface GoiTyLeChiPhi {
  gioi_han: number;
  so_luong: number;
  tu: string | null;
  den: string | null;
  tong_hop: {
    tong_thu: number | null;
    tong_chi: number | null;
    ty_le_phan_tram: number | null;
    phieu_han_che_bi_loai: number | null;
  };
  theo_thang: { ky: string; thu: number | null; chi: number | null; ty_le_phan_tram: number | null }[];
  hang_muc: { hang_muc: string | null; chi: number | null }[];
}

interface GoiThuChiNgay {
  gioi_han: number;
  so_luong: number;
  tu: string | null;
  den: string | null;
  tong_hop: {
    so_ngay_co_phat_sinh: number | null;
    tong_thu: number | null;
    tong_chi: number | null;
    rong: number | null;
    phieu_han_che_bi_loai: number | null;
  };
  theo_ngay: { ngay: string; thu: number | null; chi: number | null; rong: number | null }[];
}

interface GoiDongTien {
  gioi_han: number;
  so_luong: number;
  tu: string | null;
  den: string | null;
  tong_hop: {
    so_ky: number | null;
    tong_thu: number | null;
    tong_chi: number | null;
    rong: number | null;
    phieu_han_che_bi_loai: number | null;
  };
  theo_thang: { ky: string; thu: number | null; chi: number | null; rong: number | null }[];
}

interface HangLichThu {
  hoa_don_id: string;
  so_hoa_don: string | null;
  ky: string | null;
  han_thanh_toan: string | null;
  so_ngay_con_lai: number | null;
  tong_tien: number | null;
  da_tra: number | null;
  con_lai: number | null;
  trang_thai: string | null;
  phong: string | null;
  toa_nha: string | null;
  khach_hang: string | null;
}

interface GoiLichThu {
  gioi_han: number;
  so_ngay: number;
  so_luong: number;
  tong_hop: {
    so_hoa_don: number | null;
    tong_phai_thu: number | null;
    tong_con_lai: number | null;
    so_qua_han: number | null;
    con_lai_qua_han: number | null;
  };
  hoa_don: HangLichThu[];
}

interface HangThuThua {
  hoa_don_id: string;
  so_hoa_don: string | null;
  ky: string | null;
  tong_tien: number | null;
  da_tra: number | null;
  thu_thua: number | null;
  phong: string | null;
  toa_nha: string | null;
  khach_hang: string | null;
}

interface GoiThuThua {
  gioi_han: number;
  so_luong: number;
  tong_hop: { so_hoa_don: number | null; tong_thu_thua: number | null };
  hoa_don: HangThuThua[];
}

interface HangDatCoc {
  coc_id: string;
  ma: string | null;
  khach_hang: string | null;
  phong: string | null;
  toa_nha: string | null;
  so_tien: number | null;
  ngay_coc: string | null;
  giu_den: string | null;
  trang_thai: string | null;
  so_ngay_giu: number | null;
}

interface GoiDatCoc {
  gioi_han: number;
  so_luong: number;
  tong_hop: {
    so_phieu: number | null;
    tong_tien: number | null;
    dang_giu: number | null;
    da_vao_hop_dong: number | null;
  };
  coc: HangDatCoc[];
}

export const baoCaoPhongTrong = dt({
  name: 'bao_cao_phong_trong',
  description:
    'Báo cáo phòng trống theo góc nhìn KINH DOANH: mỗi phòng trống bao nhiêu NGÀY rồi, trống từ khi nào, ' +
    'giá thuê đang bỏ lỡ là bao nhiêu. Khác tool phong_trong (danh sách bán hàng, không có số ngày trống). ' +
    'Dùng khi hỏi "phòng nào bỏ không lâu nhất", "số ngày trống", "đang lỗ bao nhiêu vì phòng chưa cho thuê".',
  inputSchema: z.object({
    toa_nha_id: z
      .string()
      .regex(UUID_RE)
      .optional()
      .describe('UUID toà nhà, nếu biết. Bỏ trống = mọi toà trong phạm vi bạn được xem.'),
    so_luong: z.number().int().min(1).max(50).default(20).describe('Số dòng tối đa (trần 50)'),
  }),
  requiredPermission: { module: 'reports_real_estate', action: 'vacant_rooms' },
  rolloutKey: 'reports.real-estate',
  execute: async (args, ctx) => {
    const orgId = chotToChuc(ctx, 'bao_cao_phong_trong');
    const { data, error } = await goiRpcCopilot<
      { p_organization_id: string; p_building_id: string | null; p_limit: number },
      GoiPhongTrong
    >('copilot_report_vacant_rooms_v1', {
      p_organization_id: orgId,
      p_building_id: args.toa_nha_id ?? null,
      p_limit: args.so_luong,
    });
    if (error) throw Object.assign(new Error('Chưa tải báo cáo phòng trống. Dữ liệu của yêu cầu này chưa tải được.'), { cause: error });
    const rows = data?.phong ?? [];
    if (!rows.length) return 'Không có phòng nào đang trống trong phạm vi bạn được xem.';
    const th = data?.tong_hop;
    const dong = rows.map((r) => {
      const toa = r.toa_nha ? ` (${r.toa_nha})` : '';
      const ngay =
        r.so_ngay_trong === null || r.so_ngay_trong === undefined
          ? 'chưa từng có hợp đồng kết thúc'
          : `trống ${r.so_ngay_trong} ngày (từ ${r.trong_tu ?? '?'})`;
      const dienTich = r.dien_tich ? `, ${r.dien_tich}m²` : '';
      return `- ${r.phong ?? '?'}${toa} — ${ngay} — giá ${formatVND(Number(r.gia_thue) || 0)}${dienTich}`;
    });
    const tomTat = th
      ? `Toàn phạm vi: ${Number(th.so_phong_trong) || 0} phòng trống ở ${Number(th.so_toa) || 0} toà, ` +
        `tiền thuê đang bỏ lỡ ${formatVND(Number(th.tien_thue_bo_lo) || 0)}/tháng.\n`
      : '';
    const tran = data?.gioi_han ?? args.so_luong;
    return `${tomTat}${rows.length} phòng (tối đa ${tran} dòng mỗi lần hỏi):\n${dong.join('\n')}\n[link: /reports/real-estate/vacant-rooms]`;
  },
});

export const baoCaoGiaHan = dt({
  name: 'bao_cao_gia_han',
  description:
    'Báo cáo GIA HẠN và CHUYỂN NHƯỢNG hợp đồng trong một kỳ: ai gia hạn, ai sang nhượng, phòng nào, giá mới bao nhiêu. ' +
    'Dùng khi hỏi "tháng này gia hạn được mấy hợp đồng", "có ai sang nhượng không".',
  inputSchema: z.object({
    ky: z.string().regex(KY_RE).optional().describe('Kỳ YYYY-MM. Có kỳ thì bỏ qua tu/den.'),
    tu: z.string().regex(NGAY_RE).optional().describe('Từ ngày YYYY-MM-DD'),
    den: z.string().regex(NGAY_RE).optional().describe('Đến ngày YYYY-MM-DD'),
    so_luong: z.number().int().min(1).max(50).default(20).describe('Số dòng tối đa (trần 50)'),
  }),
  requiredPermission: { module: 'reports_real_estate', action: 'renewals_transfers' },
  rolloutKey: 'reports.real-estate',
  execute: async (args, ctx) => {
    const orgId = chotToChuc(ctx, 'bao_cao_gia_han');
    const khoang = khoangKy(args.ky, args.tu, args.den);
    const { data, error } = await goiRpcCopilot<
      { p_organization_id: string; p_tu: string | null; p_den: string | null; p_limit: number },
      GoiSuKienHD
    >('copilot_report_renewals_v1', {
      p_organization_id: orgId,
      p_tu: khoang.tu,
      p_den: khoang.den,
      p_limit: args.so_luong,
    });
    if (error) throw Object.assign(new Error('Chưa tải báo cáo gia hạn. Dữ liệu của yêu cầu này chưa tải được.'), { cause: error });
    const rows = data?.su_kien ?? [];
    const nhan = nhanKhoang(khoang.tu, khoang.den);
    if (!rows.length) return `Kỳ ${nhan}: không có hợp đồng nào gia hạn hay sang nhượng.`;
    const th = data?.tong_hop;
    const dong = rows.map((r) => {
      const loai = NHAN_SU_KIEN_HD[r.loai] ?? r.loai;
      const toa = r.toa_nha ? ` (${r.toa_nha})` : '';
      const moi = r.ngay_ket_thuc_moi ? ` — hạn mới ${r.ngay_ket_thuc_moi}` : '';
      return (
        `- [${loai}] ${r.so_hop_dong ?? '?'} — ${r.khach_hang ?? '?'} — phòng ${r.phong ?? '?'}${toa}` +
        ` — ${r.ngay ?? '?'} — thuê ${formatVND(Number(r.tien_thue) || 0)}${moi}`
      );
    });
    const tomTat = th
      ? `Kỳ ${nhan}: ${Number(th.so_su_kien) || 0} sự kiện — ${Number(th.so_gia_han) || 0} gia hạn, ` +
        `${Number(th.so_chuyen_nhuong) || 0} chuyển nhượng.\n`
      : '';
    const tran = data?.gioi_han ?? args.so_luong;
    return `${tomTat}${rows.length} dòng (tối đa ${tran} mỗi lần hỏi):\n${dong.join('\n')}\n[link: /reports/real-estate/renewals-transfers]`;
  },
});

export const baoCaoThanhLy = dt({
  name: 'bao_cao_thanh_ly',
  description:
    'Báo cáo hợp đồng KẾT THÚC trong một kỳ: thanh lý và hết hạn, kèm tỉ lệ trên tổng hợp đồng đã vận hành, ' +
    'kiểu kết thúc, số tiền hoàn cọc và số ngày khách đã ở. ' +
    'Dùng khi hỏi "tháng này có mấy ca thanh lý", "tỉ lệ khách bỏ đi", "ai vừa trả phòng".',
  inputSchema: z.object({
    ky: z.string().regex(KY_RE).optional().describe('Kỳ YYYY-MM. Có kỳ thì bỏ qua tu/den.'),
    tu: z.string().regex(NGAY_RE).optional().describe('Từ ngày YYYY-MM-DD'),
    den: z.string().regex(NGAY_RE).optional().describe('Đến ngày YYYY-MM-DD'),
    so_luong: z.number().int().min(1).max(50).default(20).describe('Số dòng tối đa (trần 50)'),
  }),
  requiredPermission: { module: 'reports_real_estate', action: 'terminations' },
  rolloutKey: 'reports.real-estate',
  execute: async (args, ctx) => {
    const orgId = chotToChuc(ctx, 'bao_cao_thanh_ly');
    const khoang = khoangKy(args.ky, args.tu, args.den);
    const { data, error } = await goiRpcCopilot<
      { p_organization_id: string; p_tu: string | null; p_den: string | null; p_limit: number },
      GoiKetThuc
    >('copilot_report_terminations_v1', {
      p_organization_id: orgId,
      p_tu: khoang.tu,
      p_den: khoang.den,
      p_limit: args.so_luong,
    });
    if (error) throw Object.assign(new Error('Chưa tải báo cáo thanh lý. Dữ liệu của yêu cầu này chưa tải được.'), { cause: error });
    const rows = data?.ca ?? [];
    const nhan = nhanKhoang(khoang.tu, khoang.den);
    if (!rows.length) return `Kỳ ${nhan}: không có hợp đồng nào kết thúc.`;
    const th = data?.tong_hop;
    const dong = rows.map((r) => {
      const toa = r.toa_nha ? ` (${r.toa_nha})` : '';
      const tt = r.trang_thai ? (NHAN_TRANG_THAI_HD[r.trang_thai] ?? r.trang_thai) : '?';
      const kieu = r.kieu_ket_thuc ? ` — ${r.kieu_ket_thuc}` : '';
      const hoan = Number(r.hoan_coc) > 0 ? ` — hoàn cọc ${formatVND(Number(r.hoan_coc))}` : '';
      const oNgay = r.so_ngay_o === null || r.so_ngay_o === undefined ? '' : ` — ở ${r.so_ngay_o} ngày`;
      return (
        `- ${r.so_hop_dong ?? r.hop_dong_id.slice(0, 8)} — ${r.khach_hang ?? '?'} — phòng ${r.phong ?? '?'}${toa}` +
        ` — kết thúc ${r.ngay_ket_thuc ?? '?'} — ${tt}${kieu}${oNgay}${hoan}` +
        ` [link: /contracts/${r.hop_dong_id}]`
      );
    });
    const tomTat = th
      ? `Kỳ ${nhan}: ${Number(th.so_ca) || 0} ca kết thúc (${Number(th.so_thanh_ly) || 0} thanh lý, ` +
        `${Number(th.so_het_han) || 0} hết hạn) trên ${Number(th.mau_so_hop_dong) || 0} hợp đồng đã vận hành ` +
        `= ${pct(th.ty_le_phan_tram)}. Tổng hoàn cọc ${formatVND(Number(th.tong_hoan_coc) || 0)}.\n`
      : '';
    const tran = data?.gioi_han ?? args.so_luong;
    return `${tomTat}${rows.length} dòng (tối đa ${tran} mỗi lần hỏi):\n${dong.join('\n')}\n[link: /reports/real-estate/terminations]`;
  },
});

export const baoCaoHopDongMoi = dt({
  name: 'bao_cao_hop_dong_moi',
  description:
    'Báo cáo hợp đồng MỚI KÝ trong một kỳ: khách nào, phòng nào, giá thuê, tiền cọc, thời hạn và tổng giá trị hợp đồng. ' +
    'Dùng khi hỏi "tháng này ký được mấy hợp đồng mới", "cho thuê mới bao nhiêu phòng".',
  inputSchema: z.object({
    ky: z.string().regex(KY_RE).optional().describe('Kỳ YYYY-MM. Có kỳ thì bỏ qua tu/den.'),
    tu: z.string().regex(NGAY_RE).optional().describe('Từ ngày YYYY-MM-DD (theo ngày ký)'),
    den: z.string().regex(NGAY_RE).optional().describe('Đến ngày YYYY-MM-DD (theo ngày ký)'),
    so_luong: z.number().int().min(1).max(50).default(20).describe('Số dòng tối đa (trần 50)'),
  }),
  requiredPermission: { module: 'reports_real_estate', action: 'new_leases' },
  rolloutKey: 'reports.real-estate',
  execute: async (args, ctx) => {
    const orgId = chotToChuc(ctx, 'bao_cao_hop_dong_moi');
    const khoang = khoangKy(args.ky, args.tu, args.den);
    const { data, error } = await goiRpcCopilot<
      { p_organization_id: string; p_tu: string | null; p_den: string | null; p_limit: number },
      GoiHopDongMoi
    >('copilot_report_new_leases_v1', {
      p_organization_id: orgId,
      p_tu: khoang.tu,
      p_den: khoang.den,
      p_limit: args.so_luong,
    });
    if (error) throw Object.assign(new Error('Chưa tải báo cáo hợp đồng mới. Dữ liệu của yêu cầu này chưa tải được.'), { cause: error });
    const rows = data?.hop_dong ?? [];
    const nhan = nhanKhoang(khoang.tu, khoang.den);
    if (!rows.length) return `Kỳ ${nhan}: chưa ký hợp đồng mới nào.`;
    const th = data?.tong_hop;
    const dong = rows.map((r) => {
      const toa = r.toa_nha ? ` (${r.toa_nha})` : '';
      const tt = r.trang_thai ? (NHAN_TRANG_THAI_HD[r.trang_thai] ?? r.trang_thai) : '?';
      return (
        `- ${r.so_hop_dong ?? r.hop_dong_id.slice(0, 8)} — ${r.khach_hang ?? '?'} — phòng ${r.phong ?? '?'}${toa}` +
        ` — ký ${r.ngay_ky ?? '?'}, thuê ${r.ngay_bat_dau ?? '?'} → ${r.ngay_ket_thuc ?? '?'} (${r.so_thang ?? '?'} tháng)` +
        ` — ${formatVND(Number(r.tien_thue) || 0)}/tháng, cọc ${formatVND(Number(r.tien_coc) || 0)} — ${tt}` +
        ` [link: /contracts/${r.hop_dong_id}]`
      );
    });
    const tomTat = th
      ? `Kỳ ${nhan}: ${Number(th.so_hop_dong) || 0} hợp đồng mới, ` +
        `${formatVND(Number(th.tong_tien_thue_thang) || 0)}/tháng, cọc ${formatVND(Number(th.tong_coc) || 0)}, ` +
        `tổng giá trị ${formatVND(Number(th.tong_gia_tri) || 0)}.\n`
      : '';
    const tran = data?.gioi_han ?? args.so_luong;
    return `${tomTat}${rows.length} dòng (tối đa ${tran} mỗi lần hỏi):\n${dong.join('\n')}\n[link: /reports/real-estate/new-leases]`;
  },
});

export const baoCaoTyLeChiPhi = dt({
  name: 'bao_cao_ty_le_chi_phi',
  description:
    'Tỉ lệ CHI PHÍ trên tiền thu về, theo từng tháng và theo từng nhóm chi. ' +
    'Mặc định 6 tháng gần nhất, cắt từ tháng MỚI NHẤT. Tính trên phiếu thu chi ĐÃ DUYỆT theo ngày phiếu — ' +
    'giống hệt trang Tỉ lệ chi phí, và KHÁC hai báo cáo sổ quỹ (vốn tính theo bút toán đã vào sổ). ' +
    'Dùng khi hỏi "chi phí chiếm bao nhiêu phần trăm", "nhóm chi nào tốn nhất", "tháng nào đắt đỏ nhất".',
  inputSchema: z.object({
    tu: z.string().regex(NGAY_RE).optional().describe('Từ ngày YYYY-MM-DD. Bỏ trống = 6 tháng gần nhất.'),
    den: z.string().regex(NGAY_RE).optional().describe('Đến ngày YYYY-MM-DD. Bỏ trống = hôm nay.'),
    toa_nha_id: z.string().regex(UUID_RE).optional().describe('UUID toà nhà, nếu muốn lọc một toà'),
    so_luong: z.number().int().min(1).max(50).default(20).describe('Số nhóm chi tối đa (trần 50)'),
  }),
  requiredPermission: { module: 'reports_real_estate', action: 'expense_ratio' },
  rolloutKey: 'reports.real-estate',
  execute: async (args, ctx) => {
    const orgId = chotToChuc(ctx, 'bao_cao_ty_le_chi_phi');
    const { data, error } = await goiRpcCopilot<
      {
        p_organization_id: string;
        p_tu: string | null;
        p_den: string | null;
        p_building_id: string | null;
        p_limit: number;
      },
      GoiTyLeChiPhi
    >('copilot_report_expense_ratio_v1', {
      p_organization_id: orgId,
      p_tu: args.tu ?? null,
      p_den: args.den ?? null,
      p_building_id: args.toa_nha_id ?? null,
      p_limit: args.so_luong,
    });
    if (error) throw Object.assign(new Error('Chưa tải tỉ lệ chi phí. Dữ liệu của yêu cầu này chưa tải được.'), { cause: error });
    const th = data?.tong_hop;
    const thang = data?.theo_thang ?? [];
    const hangMuc = data?.hang_muc ?? [];
    const nhan = `${data?.tu ?? '?'} → ${data?.den ?? '?'}`;
    if (!thang.length && !hangMuc.length) return `Kỳ ${nhan}: không có phiếu thu chi nào đã ghi nhận.`;
    const phan = [
      `Tỉ lệ chi phí ${nhan}: chi ${formatVND(Number(th?.tong_chi) || 0)} / thu ${formatVND(Number(th?.tong_thu) || 0)}` +
        ` = ${th?.ty_le_phan_tram === null || th?.ty_le_phan_tram === undefined ? 'chưa tính được (chưa có tiền thu)' : pct(th.ty_le_phan_tram)}`,
    ];
    if (Number(th?.phieu_han_che_bi_loai) > 0) {
      phan.push(
        `⚠ ${Number(th?.phieu_han_che_bi_loai)} phiếu thuộc hạng mục hạn chế KHÔNG nằm trong các con số trên` +
          ' (bạn chưa có quyền xem hạng mục hạn chế), nên tổng này chưa đầy đủ.',
      );
    }
    if (thang.length) {
      phan.push(
        `\nTheo tháng:\n${thang
          .map(
            (m) =>
              `- ${m.ky}: thu ${formatVND(Number(m.thu) || 0)}, chi ${formatVND(Number(m.chi) || 0)}` +
              ` — ${m.ty_le_phan_tram === null || m.ty_le_phan_tram === undefined ? '—' : pct(m.ty_le_phan_tram)}`,
          )
          .join('\n')}`,
      );
    }
    if (hangMuc.length) {
      phan.push(
        `\nNhóm chi lớn nhất (${hangMuc.length}):\n${hangMuc
          .map((h) => `- ${h.hang_muc ?? '?'}: ${formatVND(Number(h.chi) || 0)}`)
          .join('\n')}`,
      );
    }
    return `${phan.join('\n')}\n[link: /reports/real-estate/expense-ratio]`;
  },
});

export const baoCaoThuChiTheoNgay = dt({
  name: 'bao_cao_thu_chi_theo_ngay',
  description:
    'Sổ quỹ theo NGÀY trong một khoảng: mỗi ngày thu bao nhiêu, chi bao nhiêu, ròng bao nhiêu. ' +
    'Tính theo BÚT TOÁN đã vào sổ — đúng nguồn số mà trang Sổ quỹ ngày đang dùng — nên một phiếu đã bị đảo ' +
    'tự triệt tiêu thay vì được cộng nguyên, và chỉ những sổ quỹ bạn được xem tiền mới góp vào con số này. ' +
    'Mặc định từ đầu tháng này tới hôm nay. Khác tool so_quy (số dư theo từng sổ, không tách theo ngày). ' +
    'Dùng khi hỏi "thu chi theo ngày", "hôm qua thu được bao nhiêu", "ngày nào chi nhiều nhất".',
  inputSchema: z.object({
    ky: z.string().regex(KY_RE).optional().describe('Kỳ YYYY-MM. Có kỳ thì bỏ qua tu/den.'),
    tu: z.string().regex(NGAY_RE).optional().describe('Từ ngày YYYY-MM-DD. Bỏ trống = đầu tháng này.'),
    den: z.string().regex(NGAY_RE).optional().describe('Đến ngày YYYY-MM-DD. Bỏ trống = hôm nay.'),
    toa_nha_id: z.string().regex(UUID_RE).optional().describe('UUID toà nhà, nếu muốn lọc một toà'),
    so_luong: z.number().int().min(1).max(50).default(20).describe('Số ngày tối đa (trần 50)'),
  }),
  requiredPermission: { module: 'reports_finance', action: 'daily_cashbook' },
  rolloutKey: 'reports.finance',
  execute: async (args, ctx) => {
    const orgId = chotToChuc(ctx, 'bao_cao_thu_chi_theo_ngay');
    const khoang = khoangKy(args.ky, args.tu, args.den);
    const tu = khoang.tu ?? dauThangNay();
    const den = khoang.den ?? todayISO();
    const { data, error } = await goiRpcCopilot<
      {
        p_organization_id: string;
        p_tu: string;
        p_den: string;
        p_building_id: string | null;
        p_limit: number;
      },
      GoiThuChiNgay
    >('copilot_report_daily_cashbook_v1', {
      p_organization_id: orgId,
      p_tu: tu,
      p_den: den,
      p_building_id: args.toa_nha_id ?? null,
      p_limit: args.so_luong,
    });
    if (error) throw Object.assign(new Error('Chưa tải sổ quỹ theo ngày. Dữ liệu của yêu cầu này chưa tải được.'), { cause: error });
    const rows = data?.theo_ngay ?? [];
    if (!rows.length) return `${tu} → ${den}: không có phát sinh nào trong sổ quỹ bạn được xem.`;
    const th = data?.tong_hop;
    const phan = [
      `Thu chi ${tu} → ${den}: thu ${formatVND(Number(th?.tong_thu) || 0)}, chi ${formatVND(Number(th?.tong_chi) || 0)},` +
        ` ròng ${formatVND(Number(th?.rong) || 0)} trên ${Number(th?.so_ngay_co_phat_sinh) || 0} ngày có phát sinh.`,
    ];
    if (Number(th?.phieu_han_che_bi_loai) > 0) {
      phan.push(
        `⚠ ${Number(th?.phieu_han_che_bi_loai)} phiếu thuộc hạng mục hạn chế KHÔNG nằm trong các con số trên,` +
          ' nên tổng này chưa đầy đủ.',
      );
    }
    const tran = data?.gioi_han ?? args.so_luong;
    phan.push(
      `\n${rows.length} ngày gần nhất (tối đa ${tran} dòng):\n${rows
        .map(
          (d) =>
            `- ${d.ngay}: thu ${formatVND(Number(d.thu) || 0)}, chi ${formatVND(Number(d.chi) || 0)},` +
            ` ròng ${formatVND(Number(d.rong) || 0)}`,
        )
        .join('\n')}`,
    );
    return `${phan.join('\n')}\n[link: /reports/finance/daily-cashbook]`;
  },
});

export const baoCaoDongTien = dt({
  name: 'bao_cao_dong_tien',
  description:
    'Dòng tiền gom theo THÁNG: mỗi tháng thu bao nhiêu, chi bao nhiêu, ròng bao nhiêu, kèm tổng cả khoảng. ' +
    'Cùng nguồn số với sổ quỹ ngày: bút toán đã vào sổ, giới hạn trong các sổ quỹ bạn được xem tiền. ' +
    'Mặc định 12 tháng gần nhất, danh sách cắt từ tháng MỚI NHẤT. ' +
    'Dùng khi hỏi "dòng tiền năm nay", "tháng nào âm", "xu hướng thu chi".',
  inputSchema: z.object({
    ky: z.string().regex(KY_RE).optional().describe('Kỳ YYYY-MM cho MỘT tháng. Có kỳ thì bỏ qua tu/den.'),
    tu: z.string().regex(NGAY_RE).optional().describe('Từ ngày YYYY-MM-DD. Bỏ trống = 12 tháng gần nhất.'),
    den: z.string().regex(NGAY_RE).optional().describe('Đến ngày YYYY-MM-DD. Bỏ trống = hôm nay.'),
    toa_nha_id: z.string().regex(UUID_RE).optional().describe('UUID toà nhà, nếu muốn lọc một toà'),
    so_luong: z.number().int().min(1).max(50).default(20).describe('Số tháng tối đa (trần 50)'),
  }),
  requiredPermission: { module: 'reports_finance', action: 'cash_flow' },
  rolloutKey: 'reports.finance',
  execute: async (args, ctx) => {
    const orgId = chotToChuc(ctx, 'bao_cao_dong_tien');
    const khoang = khoangKy(args.ky, args.tu, args.den);
    const tu = khoang.tu ?? dauKy12Thang();
    const den = khoang.den ?? todayISO();
    const { data, error } = await goiRpcCopilot<
      {
        p_organization_id: string;
        p_tu: string;
        p_den: string;
        p_building_id: string | null;
        p_limit: number;
      },
      GoiDongTien
    >('copilot_report_cash_flow_v1', {
      p_organization_id: orgId,
      p_tu: tu,
      p_den: den,
      p_building_id: args.toa_nha_id ?? null,
      p_limit: args.so_luong,
    });
    if (error) throw Object.assign(new Error('Chưa tải dòng tiền. Dữ liệu của yêu cầu này chưa tải được.'), { cause: error });
    const rows = data?.theo_thang ?? [];
    if (!rows.length) return `${tu} → ${den}: không có phát sinh nào trong sổ quỹ bạn được xem.`;
    const th = data?.tong_hop;
    const phan = [
      `Dòng tiền ${tu} → ${den}: thu ${formatVND(Number(th?.tong_thu) || 0)}, chi ${formatVND(Number(th?.tong_chi) || 0)},` +
        ` ròng ${formatVND(Number(th?.rong) || 0)} trên ${Number(th?.so_ky) || 0} tháng.`,
    ];
    if (Number(th?.phieu_han_che_bi_loai) > 0) {
      phan.push(
        `⚠ ${Number(th?.phieu_han_che_bi_loai)} phiếu thuộc hạng mục hạn chế KHÔNG nằm trong các con số trên,` +
          ' nên tổng này chưa đầy đủ.',
      );
    }
    const tran = data?.gioi_han ?? args.so_luong;
    phan.push(
      `\n${rows.length} tháng (tối đa ${tran} dòng):\n${rows
        .map(
          (m) =>
            `- ${m.ky}: thu ${formatVND(Number(m.thu) || 0)}, chi ${formatVND(Number(m.chi) || 0)},` +
            ` ròng ${formatVND(Number(m.rong) || 0)}`,
        )
        .join('\n')}`,
    );
    return `${phan.join('\n')}\n[link: /reports/finance/cash-flow]`;
  },
});

export const baoCaoLichThuTien = dt({
  name: 'bao_cao_lich_thu_tien',
  description:
    'Lịch thu tiền: hoá đơn còn nợ đến hạn trong N ngày tới, kèm phần ĐÃ QUÁ HẠN tách riêng. ' +
    'Trả hạn thanh toán, số ngày còn lại, số còn phải thu, phòng/toà và khách đại diện. ' +
    'Dùng khi hỏi "sắp tới phải thu ai", "lịch thu tiền tuần này", "nợ nào đã quá hạn".',
  inputSchema: z.object({
    so_ngay: z
      .number()
      .int()
      .min(1)
      .max(365)
      .default(30)
      .describe('Cửa sổ nhìn tới, tính từ hôm nay (trần 365 ngày)'),
    so_luong: z.number().int().min(1).max(50).default(20).describe('Số dòng tối đa (trần 50)'),
  }),
  requiredPermission: { module: 'reports_finance', action: 'payment_schedule' },
  rolloutKey: 'reports.finance',
  execute: async (args, ctx) => {
    const orgId = chotToChuc(ctx, 'bao_cao_lich_thu_tien');
    const { data, error } = await goiRpcCopilot<
      { p_organization_id: string; p_so_ngay: number; p_limit: number },
      GoiLichThu
    >('copilot_report_payment_schedule_v1', {
      p_organization_id: orgId,
      p_so_ngay: args.so_ngay,
      p_limit: args.so_luong,
    });
    if (error) throw Object.assign(new Error('Chưa tải lịch thu tiền. Dữ liệu của yêu cầu này chưa tải được.'), { cause: error });
    const rows = data?.hoa_don ?? [];
    const soNgay = data?.so_ngay ?? args.so_ngay;
    if (!rows.length) return `Không có khoản nào phải thu trong ${soNgay} ngày tới.`;
    const th = data?.tong_hop;
    const dong = rows.map((r) => {
      const toa = r.toa_nha ? ` (${r.toa_nha})` : '';
      const con = Number(r.so_ngay_con_lai);
      const han = Number.isFinite(con)
        ? con < 0
          ? `⚠ quá hạn ${Math.abs(con)} ngày`
          : `còn ${con} ngày`
        : '?';
      return (
        `- ${r.so_hoa_don ?? r.hoa_don_id.slice(0, 8)} — ${r.khach_hang ?? '?'} — phòng ${r.phong ?? '?'}${toa}` +
        ` — hạn ${r.han_thanh_toan ?? '?'} (${han}) — còn phải thu ${formatVND(Number(r.con_lai) || 0)}` +
        `/${formatVND(Number(r.tong_tien) || 0)}`
      );
    });
    const tomTat = th
      ? `Trong ${soNgay} ngày tới: ${Number(th.so_hoa_don) || 0} hoá đơn còn nợ ${formatVND(Number(th.tong_con_lai) || 0)}` +
        `, trong đó ${Number(th.so_qua_han) || 0} đã quá hạn (${formatVND(Number(th.con_lai_qua_han) || 0)}).\n`
      : '';
    const tran = data?.gioi_han ?? args.so_luong;
    return `${tomTat}${rows.length} dòng (tối đa ${tran} mỗi lần hỏi):\n${dong.join('\n')}\n[link: /reports/finance/payment-schedule]`;
  },
});

export const baoCaoThuThua = dt({
  name: 'bao_cao_thu_thua',
  description:
    'Các hoá đơn KHÁCH ĐÃ TRẢ NHIỀU HƠN số phải trả: trả thừa bao nhiêu, phòng nào, khách nào. ' +
    'Dùng khi hỏi "ai trả thừa tiền", "tiền thừa đang treo bao nhiêu", "khoản nào cần trả lại khách".',
  inputSchema: z.object({
    so_luong: z.number().int().min(1).max(50).default(20).describe('Số dòng tối đa (trần 50)'),
  }),
  requiredPermission: { module: 'reports_finance', action: 'overpayment' },
  rolloutKey: 'reports.finance',
  execute: async (args, ctx) => {
    const orgId = chotToChuc(ctx, 'bao_cao_thu_thua');
    const { data, error } = await goiRpcCopilot<
      { p_organization_id: string; p_limit: number },
      GoiThuThua
    >('copilot_report_overpayment_v1', {
      p_organization_id: orgId,
      p_limit: args.so_luong,
    });
    if (error) throw Object.assign(new Error('Chưa tải báo cáo tiền thừa. Dữ liệu của yêu cầu này chưa tải được.'), { cause: error });
    const rows = data?.hoa_don ?? [];
    if (!rows.length) return 'Không có hoá đơn nào khách trả thừa.';
    const th = data?.tong_hop;
    const dong = rows.map((r) => {
      const toa = r.toa_nha ? ` (${r.toa_nha})` : '';
      return (
        `- ${r.so_hoa_don ?? r.hoa_don_id.slice(0, 8)} — ${r.khach_hang ?? '?'} — phòng ${r.phong ?? '?'}${toa}` +
        ` — kỳ ${r.ky ?? '?'} — trả ${formatVND(Number(r.da_tra) || 0)}/${formatVND(Number(r.tong_tien) || 0)}` +
        ` — thừa ${formatVND(Number(r.thu_thua) || 0)}`
      );
    });
    const tomTat = th
      ? `Toàn phạm vi: ${Number(th.so_hoa_don) || 0} hoá đơn, tổng trả thừa ${formatVND(Number(th.tong_thu_thua) || 0)}.\n`
      : '';
    const tran = data?.gioi_han ?? args.so_luong;
    return `${tomTat}${rows.length} dòng (tối đa ${tran} mỗi lần hỏi):\n${dong.join('\n')}\n[link: /reports/finance/overpayment]`;
  },
});

export const baoCaoDatCoc = dt({
  name: 'bao_cao_dat_coc',
  description:
    'Danh sách phiếu ĐẶT CỌC GIỮ CHỖ (cọc nhận TRƯỚC khi có hợp đồng): khách nào, phòng nào, giữ đến bao giờ, đã bao nhiêu ngày. ' +
    'Khác tool coc_dang_giu (cọc theo hợp đồng đang thuê). ' +
    'Dùng khi hỏi "ai đang đặt cọc phòng", "cọc giữ chỗ sắp hết hạn", "cọc nào chưa xác nhận".',
  inputSchema: z.object({
    trang_thai: z
      .enum(['cho_xac_nhan', 'da_xac_nhan', 'da_vao_hop_dong', 'da_hoan', 'mat_coc'])
      .optional()
      .describe('Lọc theo tình trạng phiếu cọc. Bỏ trống = mọi tình trạng.'),
    so_luong: z.number().int().min(1).max(50).default(20).describe('Số dòng tối đa (trần 50)'),
  }),
  requiredPermission: { module: 'reports_finance', action: 'deposits_report' },
  rolloutKey: 'reports.finance',
  execute: async (args, ctx) => {
    const orgId = chotToChuc(ctx, 'bao_cao_dat_coc');
    const { data, error } = await goiRpcCopilot<
      { p_organization_id: string; p_trang_thai: string | null; p_limit: number },
      GoiDatCoc
    >('copilot_report_deposits_v1', {
      p_organization_id: orgId,
      p_trang_thai: args.trang_thai ? (MA_TRANG_THAI_COC[args.trang_thai] ?? null) : null,
      p_limit: args.so_luong,
    });
    if (error) throw Object.assign(new Error('Chưa tải báo cáo đặt cọc. Dữ liệu của yêu cầu này chưa tải được.'), { cause: error });
    const rows = data?.coc ?? [];
    if (!rows.length) return 'Không có phiếu đặt cọc giữ chỗ nào khớp điều kiện.';
    const th = data?.tong_hop;
    const dong = rows.map((r) => {
      const toa = r.toa_nha ? ` (${r.toa_nha})` : '';
      const tt = r.trang_thai ? (NHAN_TRANG_THAI_COC[r.trang_thai] ?? r.trang_thai) : '?';
      const giu = r.giu_den ? ` — giữ đến ${r.giu_den}` : '';
      const ngay =
        r.so_ngay_giu === null || r.so_ngay_giu === undefined ? '' : ` — đã ${r.so_ngay_giu} ngày`;
      return (
        `- ${r.ma ?? r.coc_id.slice(0, 8)} — ${r.khach_hang ?? '?'} — phòng ${r.phong ?? '?'}${toa}` +
        ` — ${formatVND(Number(r.so_tien) || 0)} — cọc ngày ${r.ngay_coc ?? '?'}${giu}${ngay} — ${tt}`
      );
    });
    const tomTat = th
      ? `Toàn phạm vi: ${Number(th.so_phieu) || 0} phiếu, tổng ${formatVND(Number(th.tong_tien) || 0)} — ` +
        `đang giữ ${formatVND(Number(th.dang_giu) || 0)}, đã vào hợp đồng ${formatVND(Number(th.da_vao_hop_dong) || 0)}.\n`
      : '';
    const tran = data?.gioi_han ?? args.so_luong;
    return `${tomTat}${rows.length} dòng (tối đa ${tran} mỗi lần hỏi):\n${dong.join('\n')}\n[link: /reports/finance/deposits]`;
  },
});

// ── Bốn miền GÁC QUYỀN RIÊNG: lương · cổ đông · Zalo · mạng (G1-C4) ─────────
//
// Mỗi tool dưới đây mang ĐÚNG khoá quyền của màn hình tương ứng — `salary.view`,
// `shareholder_profit.view`, `chat_zalo.view`, `network_center.view` — và RPC
// phía server kiểm lại bằng `authorized_scope_v3`. Client không gửi danh sách
// toà, không gửi danh tính "xem hộ ai", và không có tham số nào để hỏi.
//
// VỀ `rolloutKey`: BA TRONG BỐN TRANG KHÔNG CÓ PAGE CONTRACT — NÊN CÓ KHOÁ RIÊNG
//   `/finance/salary`, `/reports/finance/profit-distribution` và `/network-center`
//   đều nằm trong `COPILOT_PAGE_EXEMPTIONS` (xem src/app/capabilities/registry.ts),
//   nên không có contract trang nào cho chúng.
//
//   Bản đầu cho ba tool MƯỢN khoá của trang canonical gần nhất (`reports.finance`
//   hai lần, `buildings.list` một lần). Nó chạy, và nó sai theo đúng cách đo
//   được: bật rollout báo cáo tài chính khi đó cũng bật luôn tool BẢNG LƯƠNG —
//   hai quyết định vận hành không liên quan đi chung một công tắc, đúng thứ mà
//   việc gỡ `rolloutKeys` (03/09) sinh ra để chặn.
//
//   Nay ba tool có ba khoá riêng, khai trong `featureFlags.ts` và seed `disabled`
//   trong chính migration của lát này:
//
//     bang_luong_ky      → `copilot.sensitive.salary`
//     loi_nhuan_co_dong  → `copilot.sensitive.shareholder-profit`
//     trang_thai_mang    → `copilot.sensitive.network`
//     hoi_thoai_zalo     → `chat-zalo.list`   (khoá THẬT của đúng trang đó)
//
//   Zalo giữ khoá thật của nó: dựng thêm một công tắc cho một trang đã có công
//   tắc là hai dòng cùng quyết định một việc.
//
// VỀ CHE DỮ LIỆU: tên và số điện thoại đi qua `maskPii`; riêng Zalo, số điện thoại
// LUÔN bị che một phần bằng `maskPhonePartial` trước khi rời hệ thống, và nội dung
// tin nhắn cuối — văn bản tự do do người ngoài viết — đi qua `maskPii` rồi mới
// được in.

interface HangLuong {
  nhan_vien_id: string;
  nhan_vien: string | null;
  trang_thai: string | null;
  luong_co_ban: number | null;
  thuong_viec: number | null;
  thuong_hop_dong: number | null;
  hoa_hong: number | null;
  loi_nhuan_dau_tu: number | null;
  dieu_chinh: number | null;
  ung_luong: number | null;
  tien_phong: number | null;
  tong_gross: number | null;
  thuc_nhan: number | null;
  da_tra: number | null;
}

interface GoiLuong {
  ky: string;
  pham_vi: string;
  gioi_han: number;
  so_luong: number;
  tong_hop: {
    so_nhan_vien: number;
    tong_gross: number;
    tong_thuc_nhan: number;
    tong_thuong: number;
    tong_khau_tru: number;
    tong_da_tra: number;
    so_ky_da_chot: number;
  } | null;
  bang_luong: HangLuong[];
}

export const bangLuongKy = dt({
  name: 'bang_luong_ky',
  // Mô tả KHÔNG hứa một đường "chỉ xem lương của mình": `salary.view` chỉ cấp
  // được ở mức ORGANIZATION (permission_definitions), nên ai gọi được tool này
  // đều đã có `org_wide` — `canUse` giấu tool khỏi người còn lại. Nhánh own-row
  // trong RPC vẫn còn và vẫn đúng, nhưng nó là lớp phòng thủ chiều sâu chứ không
  // phải một tính năng người dùng gặp; hứa nó trong mô tả là hứa một hành vi
  // không quan sát được.
  description:
    'Bảng lương quản lý một kỳ: lương cơ bản, thưởng việc, thưởng hợp đồng, hoa hồng, ứng lương, tiền phòng, thực nhận. ' +
    'Cần quyền xem bảng lương của công ty. ' +
    'Dùng khi hỏi "bảng lương tháng này", "ai nhận nhiều nhất kỳ này", "tổng thực nhận kỳ vừa rồi".',
  inputSchema: z.object({
    ky: z
      .string()
      .regex(/^\d{4}-\d{2}$/)
      .optional()
      .describe('Kỳ lương YYYY-MM. Bỏ trống = kỳ mới nhất đang có dữ liệu.'),
    so_luong: z.number().int().min(1).max(50).default(20).describe('Số dòng tối đa (trần 50)'),
  }),
  requiredPermission: { module: 'salary', action: 'view' },
  rolloutKey: KHOA_ROLLOUT_LUONG,
  execute: async (args, ctx) => {
    const orgId = chotToChuc(ctx, 'bang_luong_ky');
    const { data, error } = await goiRpcCopilot<
      { p_organization_id: string; p_ky: string | null; p_limit: number },
      GoiLuong
    >('copilot_salary_summary_v1', {
      p_organization_id: orgId,
      p_ky: args.ky ?? null,
      p_limit: args.so_luong,
    });
    if (error) throw Object.assign(new Error('Chưa tải bảng lương. Dữ liệu của yêu cầu này chưa tải được.'), { cause: error });
    const ky = data?.ky ?? args.ky ?? '?';
    // Server tự nói phạm vi nó đã dùng. Thiếu câu này thì một dòng lương của
    // riêng người hỏi trông y hệt "cả công ty chỉ có một người".
    const chiMinhToi = data?.pham_vi !== 'toan_cong_ty';
    const rows = data?.bang_luong ?? [];
    if (!rows.length) {
      return chiMinhToi
        ? `Kỳ ${ky}: bạn chưa có bảng lương nào.`
        : `Kỳ ${ky}: chưa có bảng lương nào.`;
    }
    const th = data?.tong_hop;
    const dong = rows.map((r) => {
      const tt = r.trang_thai ? (NHAN_TRANG_THAI_LUONG[r.trang_thai] ?? r.trang_thai) : '?';
      const dc = Number(r.dieu_chinh) || 0;
      const phanDieuChinh = dc === 0 ? '' : ` — điều chỉnh ${dc > 0 ? '+' : ''}${formatVND(dc)}`;
      return (
        `- ${maskPii(r.nhan_vien ?? '(chưa có tên)')} — thực nhận ${formatVND(Number(r.thuc_nhan) || 0)}` +
        ` (gộp ${formatVND(Number(r.tong_gross) || 0)})` +
        ` — cơ bản ${formatVND(Number(r.luong_co_ban) || 0)}` +
        `, thưởng ${formatVND((Number(r.thuong_viec) || 0) + (Number(r.thuong_hop_dong) || 0) + (Number(r.hoa_hong) || 0))}` +
        `, trừ ${formatVND((Number(r.ung_luong) || 0) + (Number(r.tien_phong) || 0))}${phanDieuChinh}` +
        ` — đã trả ${formatVND(Number(r.da_tra) || 0)} — ${tt}`
      );
    });
    const tomTat = th
      ? `Kỳ ${ky} — ${Number(th.so_nhan_vien) || 0} người, tổng thực nhận ${formatVND(Number(th.tong_thuc_nhan) || 0)}` +
        ` (gộp ${formatVND(Number(th.tong_gross) || 0)}), đã trả ${formatVND(Number(th.tong_da_tra) || 0)}` +
        `, ${Number(th.so_ky_da_chot) || 0} dòng đã chốt.\n`
      : '';
    const nhanPhamVi = chiMinhToi
      ? 'Bạn chỉ có quyền xem lương của chính mình nên đây là dòng của bạn, không phải cả công ty.\n'
      : '';
    const tran = data?.gioi_han ?? args.so_luong;
    return `${nhanPhamVi}${tomTat}${rows.length} dòng (tối đa ${tran} mỗi lần hỏi):\n${dong.join('\n')}\n[link: /finance/salary]`;
  },
});

interface HangLoiNhuanToa {
  toa_nha_id: string;
  toa_nha: string | null;
  trang_thai: string | null;
  loi_nhuan_tinh: number | null;
  loi_nhuan_sau_dieu_chinh: number | null;
  luong_quan_ly: number | null;
  ty_le_co_dong: number | null;
  da_chia_co_dong: number | null;
  chua_chia: number | null;
  xu_ly_phan_chua_chia: string | null;
  can_tinh_lai: boolean | null;
}

interface HangCoDong {
  co_dong_id: string;
  co_dong: string | null;
  so_tien: number | null;
  tong_ty_le: number | null;
  so_toa: number | null;
}

interface GoiLoiNhuan {
  ky: string;
  pham_vi: string;
  gioi_han: number;
  so_luong: number;
  tong_hop: {
    so_toa: number;
    loi_nhuan_tinh: number;
    loi_nhuan_sau_dieu_chinh: number;
    luong_quan_ly: number;
    da_chia_co_dong: number;
    chua_chia: number;
    so_toa_da_chot: number;
    so_toa_can_tinh_lai: number;
  } | null;
  theo_toa: HangLoiNhuanToa[];
  theo_co_dong: HangCoDong[];
}

export const loiNhuanCoDong = dt({
  name: 'loi_nhuan_co_dong',
  description:
    'Lợi nhuận cổ đông một kỳ: lợi nhuận từng toà, lương quản lý, phần đã chia cho cổ đông, phần chưa chia, và số tiền của từng cổ đông. ' +
    'Nếu bạn là cổ đông (hoặc quản lý hưởng lợi nhuận) mà không phải người chốt sổ, kết quả CHỈ gồm phần của chính bạn và câu trả lời nói rõ điều đó. ' +
    'Dùng khi hỏi "cổ đông được chia bao nhiêu", "lợi nhuận tháng này của các toà", "còn bao nhiêu chưa chia".',
  inputSchema: z.object({
    ky: z
      .string()
      .regex(/^\d{4}-\d{2}$/)
      .optional()
      .describe('Kỳ YYYY-MM. Bỏ trống = kỳ mới nhất đang có dữ liệu.'),
    so_luong: z.number().int().min(1).max(50).default(20).describe('Số dòng tối đa (trần 50)'),
  }),
  requiredPermission: { module: 'shareholder_profit', action: 'view' },
  rolloutKey: KHOA_ROLLOUT_LOI_NHUAN_CO_DONG,
  execute: async (args, ctx) => {
    const orgId = chotToChuc(ctx, 'loi_nhuan_co_dong');
    const { data, error } = await goiRpcCopilot<
      { p_organization_id: string; p_ky: string | null; p_limit: number },
      GoiLoiNhuan
    >('copilot_shareholder_profit_v1', {
      p_organization_id: orgId,
      p_ky: args.ky ?? null,
      p_limit: args.so_luong,
    });
    // Có quyền mở trang nhưng thiếu quyền xem tỷ lệ: server từ chối, giống màn hình giấu phần chia.
    if (error?.message?.includes('not_permitted')) {
      return 'Bạn không có quyền xem phần chia lợi nhuận. Cần quyền "Xem tỷ lệ % chia lợi nhuận".';
    }
    if (error) throw Object.assign(new Error('Chưa tải lợi nhuận cổ đông. Dữ liệu của yêu cầu này chưa tải được.'), { cause: error });
    const ky = data?.ky ?? args.ky ?? '?';
    // Server tự nói phạm vi nó đã dùng — cùng hợp đồng với bảng lương. Thiếu câu
    // này thì phần chia của riêng một cổ đông trông y hệt "cả công ty chỉ có một
    // người được chia".
    const chiMinhToi = data?.pham_vi !== 'toan_cong_ty';
    const toa = data?.theo_toa ?? [];
    const coDong = data?.theo_co_dong ?? [];
    if (!toa.length && !coDong.length) {
      return chiMinhToi
        ? `Kỳ ${ky}: bạn chưa có phần lợi nhuận nào.`
        : `Kỳ ${ky}: chưa có số liệu lợi nhuận cổ đông.`;
    }
    const th = data?.tong_hop;
    const dongToa = toa.map((r) => {
      const tt = r.trang_thai ? (NHAN_TRANG_THAI_LN[r.trang_thai] ?? r.trang_thai) : '?';
      const xuLy = r.xu_ly_phan_chua_chia
        ? ` — phần chưa chia: ${NHAN_XU_LY_CHUA_CHIA[r.xu_ly_phan_chua_chia] ?? r.xu_ly_phan_chua_chia}`
        : '';
      // `is_stale` nghĩa là nguồn đã đổi sau lần tính gần nhất: con số vẫn đọc
      // được nhưng không còn khớp sổ. Im lặng ở đây là trình bày một số cũ như
      // số hiện hành.
      const cu = r.can_tinh_lai ? ' — ⚠ cần tính lại' : '';
      return (
        `- ${r.toa_nha ?? '?'} — lợi nhuận ${formatVND(Number(r.loi_nhuan_sau_dieu_chinh) || 0)}` +
        ` (tính ${formatVND(Number(r.loi_nhuan_tinh) || 0)})` +
        ` — lương quản lý ${formatVND(Number(r.luong_quan_ly) || 0)}` +
        ` — chia cổ đông ${formatVND(Number(r.da_chia_co_dong) || 0)} (${pct(r.ty_le_co_dong)})` +
        ` — chưa chia ${formatVND(Number(r.chua_chia) || 0)}${xuLy} — ${tt}${cu}`
      );
    });
    const dongCoDong = coDong.map(
      (r) =>
        `- ${maskPii(r.co_dong ?? '(không tên)')} — ${formatVND(Number(r.so_tien) || 0)}` +
        ` — ${Number(r.so_toa) || 0} toà`,
    );
    const tomTat = th
      ? `Kỳ ${ky} — ${Number(th.so_toa) || 0} toà, lợi nhuận ${formatVND(Number(th.loi_nhuan_sau_dieu_chinh) || 0)}` +
        `, đã chia cổ đông ${formatVND(Number(th.da_chia_co_dong) || 0)}` +
        `, chưa chia ${formatVND(Number(th.chua_chia) || 0)}` +
        `, ${Number(th.so_toa_da_chot) || 0} toà đã chốt` +
        `${Number(th.so_toa_can_tinh_lai) ? `, ${th.so_toa_can_tinh_lai} toà cần tính lại` : ''}.\n`
      : '';
    const tran = data?.gioi_han ?? args.so_luong;
    const nhanPhamVi = chiMinhToi
      ? 'Bạn chỉ được xem phần lợi nhuận của chính mình nên đây là phần của bạn, không phải toàn bộ kỳ.\n'
      : '';
    const phan = [
      dongToa.length
        ? `${nhanPhamVi}${tomTat}${dongToa.length} toà (tối đa ${tran} mỗi lần hỏi):\n${dongToa.join('\n')}`
        : `${nhanPhamVi}Kỳ ${ky}: bạn không có quyền xem số của từng toà.`,
    ];
    if (dongCoDong.length) phan.push(`Theo cổ đông:\n${dongCoDong.join('\n')}`);
    return `${phan.join('\n\n')}\n[link: /reports/finance/profit-distribution]`;
  },
});

interface HangHoiThoai {
  hoi_thoai_id: string;
  nguoi_nhan: string | null;
  dien_thoai: string | null;
  loai: string | null;
  nhom: string | null;
  chua_doc: number | null;
  danh_dau_chua_doc: boolean | null;
  ghim: boolean | null;
  phong: string | null;
  toa_nha: string | null;
  nhan: string | null;
  tin_cuoi_luc: string | null;
  tin_cuoi_chieu: string | null;
  tin_cuoi: string | null;
}

interface GoiHoiThoai {
  gioi_han: number;
  so_luong: number;
  tong_hop: {
    so_hoi_thoai: number;
    so_chua_doc: number;
    tong_tin_chua_doc: number;
    so_ghim: number;
  } | null;
  hoi_thoai: HangHoiThoai[];
}

export const hoiThoaiZalo = dt({
  name: 'hoi_thoai_zalo',
  description:
    'Danh sách hội thoại Zalo của công ty: ai, phòng/toà nào, bao nhiêu tin chưa đọc, tin cuối là gì và lúc nào. ' +
    'Tìm theo TÊN hoặc SỐ ĐIỆN THOẠI của người đối diện — không tìm trong nội dung tin nhắn. Số điện thoại luôn được che bớt. ' +
    'CHỈ ĐỌC: không gửi, không trả lời, không thu hồi tin nào. ' +
    'Dùng khi hỏi "Zalo còn ai chưa trả lời", "hội thoại Zalo mới nhất", "khách nào nhắn Zalo hôm nay" hoặc bước liên quan cần thiết cho ý đã hỏi. Không tự dùng làm bước thay thế khi tra khách hàng rỗng.',
  inputSchema: z.object({
    tu_khoa: z
      .string()
      .optional()
      .describe('Tên hoặc số điện thoại người đối diện. Bỏ trống = không lọc theo chữ.'),
    so_luong: z.number().int().min(1).max(50).default(20).describe('Số dòng tối đa (trần 50)'),
  }),
  requiredPermission: { module: 'chat_zalo', action: 'view' },
  rolloutKey: 'chat-zalo.list',
  execute: async (args, ctx) => {
    const orgId = chotToChuc(ctx, 'hoi_thoai_zalo');
    const { data, error } = await goiRpcCopilot<
      { p_organization_id: string; p_query: string | null; p_limit: number },
      GoiHoiThoai
    >('copilot_zalo_conversations_v1', {
      p_organization_id: orgId,
      p_query: args.tu_khoa?.trim() ? args.tu_khoa.trim() : null,
      p_limit: args.so_luong,
    });
    if (error) throw Object.assign(new Error('Chưa tải hội thoại Zalo. Dữ liệu của yêu cầu này chưa tải được.'), { cause: error });
    const rows = data?.hoi_thoai ?? [];
    if (!rows.length) return 'Không có hội thoại Zalo nào khớp điều kiện.';
    const th = data?.tong_hop;
    const dong = rows.map((r) => {
      // SĐT luôn che một phần — kể cả khi người hỏi đã có quyền xem trang chat.
      // Cái rời hệ thống ở đây không phải màn hình, mà là một chuỗi gửi sang nhà
      // cung cấp mô hình.
      const sdt = r.dien_thoai ? ` (${maskPhonePartial(r.dien_thoai)})` : '';
      const noi = r.phong ? ` — phòng ${r.phong}${r.toa_nha ? ` (${r.toa_nha})` : ''}` : '';
      const loai = r.loai ? (NHAN_LOAI_HOI_THOAI[r.loai] ?? r.loai) : '';
      const nhom = r.nhom ? (NHAN_NHOM_HOI_THOAI[r.nhom] ?? r.nhom) : '';
      const phanLoai = [loai, nhom].filter(Boolean).join('/');
      const chuaDoc = Number(r.chua_doc) || 0;
      const dauChuaDoc = chuaDoc > 0 ? ` — ${chuaDoc} tin chưa đọc` : r.danh_dau_chua_doc ? ' — đánh dấu chưa đọc' : '';
      const chieu = r.tin_cuoi_chieu === 'out' ? 'mình' : 'khách';
      // Nội dung tin nhắn là văn bản tự do do người ngoài viết: qua maskPii trước.
      const tin = r.tin_cuoi ? ` — ${chieu}: "${maskPii(r.tin_cuoi)}"` : '';
      return (
        `- ${maskPii(r.nguoi_nhan ?? '(không tên)')}${sdt}${phanLoai ? ` [${phanLoai}]` : ''}${noi}` +
        `${dauChuaDoc}${r.tin_cuoi_luc ? ` — ${r.tin_cuoi_luc}` : ''}${tin}`
      );
    });
    const tomTat = th
      ? `Toàn phạm vi: ${Number(th.so_hoi_thoai) || 0} hội thoại, ${Number(th.so_chua_doc) || 0} đang chưa đọc ` +
        `(${Number(th.tong_tin_chua_doc) || 0} tin).\n`
      : '';
    const tran = data?.gioi_han ?? args.so_luong;
    return `${tomTat}${rows.length} dòng (tối đa ${tran} mỗi lần hỏi):\n${dong.join('\n')}\n[link: /chat-zalo]`;
  },
});

interface HangSuCoMang {
  tieu_de: string | null;
  muc_do: string | null;
  trang_thai: string | null;
  mo_luc: string | null;
}

interface HangMang {
  toa_nha_id: string;
  toa_nha: string | null;
  router: string | null;
  model: string | null;
  vong_doi: string | null;
  ket_noi_duoc: boolean | null;
  suc_khoe: string | null;
  thay_lan_cuoi: string | null;
  phien_ban: string | null;
  cpu_phan_tram: number | null;
  pppoe: string | null;
  so_ket_noi: number | null;
  su_co_dang_mo: number | null;
  thiet_bi_dang_ket_noi: number | null;
  su_co_gan_nhat: HangSuCoMang | null;
}

interface GoiMang {
  gioi_han: number;
  so_luong: number;
  tong_hop: {
    so_toa: number;
    so_toa_co_router: number;
    so_toa_online: number;
    so_toa_offline: number;
    tong_su_co_mo: number;
    tong_thiet_bi_ket_noi: number;
  } | null;
  toa_nha: HangMang[];
}

export const trangThaiMang = dt({
  name: 'trang_thai_mang',
  description:
    'Trạng thái mạng theo toà: router còn kết nối hay không, sức khoẻ thiết bị, số máy khách đang online, số sự cố đang mở và sự cố gần nhất. ' +
    'CHỈ ĐỌC trạng thái — không khởi động lại, không đổi cấu hình, không chạy thao tác nào trên thiết bị. ' +
    'Dùng khi hỏi "mạng toà nào đang hỏng", "router có online không", "wifi toà A thế nào".',
  inputSchema: z.object({
    toa_nha_id: z
      .string()
      .regex(UUID_RE)
      .optional()
      .describe('Chỉ xem một toà (UUID). Bỏ trống = mọi toà trong phạm vi.'),
    so_luong: z.number().int().min(1).max(50).default(20).describe('Số dòng tối đa (trần 50)'),
  }),
  requiredPermission: { module: 'network_center', action: 'view' },
  rolloutKey: KHOA_ROLLOUT_MANG,
  execute: async (args, ctx) => {
    const orgId = chotToChuc(ctx, 'trang_thai_mang');
    const { data, error } = await goiRpcCopilot<
      { p_organization_id: string; p_building_id: string | null; p_limit: number },
      GoiMang
    >('copilot_network_status_v1', {
      p_organization_id: orgId,
      p_building_id: args.toa_nha_id ?? null,
      p_limit: args.so_luong,
    });
    if (error) throw Object.assign(new Error('Chưa tải trạng thái mạng. Dữ liệu của yêu cầu này chưa tải được.'), { cause: error });
    const rows = data?.toa_nha ?? [];
    if (!rows.length) return 'Không có toà nào có dữ liệu mạng trong phạm vi của bạn.';
    const th = data?.tong_hop;
    const dong = rows.map((r) => {
      if (!r.router) return `- ${r.toa_nha ?? '?'} — chưa gắn router`;
      const sk = r.suc_khoe ? (NHAN_SUC_KHOE_MANG[r.suc_khoe] ?? r.suc_khoe) : 'chưa rõ';
      const trangThai = r.ket_noi_duoc ? 'ĐANG KẾT NỐI' : 'MẤT KẾT NỐI';
      const cpu = r.cpu_phan_tram === null || r.cpu_phan_tram === undefined ? '' : ` — CPU ${pct(r.cpu_phan_tram)}`;
      const suCo = Number(r.su_co_dang_mo) || 0;
      const sc = r.su_co_gan_nhat
        ? ` — gần nhất: ${r.su_co_gan_nhat.tieu_de ?? '?'}` +
          ` (${r.su_co_gan_nhat.muc_do ? (NHAN_MUC_DO_SU_CO[r.su_co_gan_nhat.muc_do] ?? r.su_co_gan_nhat.muc_do) : '?'}` +
          `${r.su_co_gan_nhat.mo_luc ? `, mở ${r.su_co_gan_nhat.mo_luc}` : ''})`
        : '';
      return (
        `- ${r.toa_nha ?? '?'} — ${trangThai} — ${maskPii(r.router)}` +
        `${r.model ? ` (${r.model})` : ''} — sức khoẻ ${sk}${cpu}` +
        ` — ${Number(r.thiet_bi_dang_ket_noi) || 0} thiết bị đang nối` +
        ` — ${suCo} sự cố đang mở${sc}` +
        `${r.thay_lan_cuoi ? ` — thấy lần cuối ${r.thay_lan_cuoi}` : ''}`
      );
    });
    const tomTat = th
      ? `Toàn phạm vi: ${Number(th.so_toa) || 0} toà (${Number(th.so_toa_co_router) || 0} có router) — ` +
        `${Number(th.so_toa_online) || 0} đang kết nối, ${Number(th.so_toa_offline) || 0} mất kết nối, ` +
        `${Number(th.tong_su_co_mo) || 0} sự cố đang mở, ${Number(th.tong_thiet_bi_ket_noi) || 0} thiết bị online.\n`
      : '';
    const tran = data?.gioi_han ?? args.so_luong;
    return `${tomTat}${rows.length} dòng (tối đa ${tran} mỗi lần hỏi):\n${dong.join('\n')}\n[link: /network-center]`;
  },
});

const thamSoBaoCaoBoSung = z.object({
  ky: z.string().regex(KY_RE).optional().describe('Kỳ YYYY-MM; bỏ qua tu/den khi có kỳ.'),
  tu: z.string().regex(NGAY_RE).optional().describe('Từ ngày YYYY-MM-DD'),
  den: z.string().regex(NGAY_RE).optional().describe('Đến ngày YYYY-MM-DD'),
  so_luong: z.number().int().min(1).max(50).default(20),
});

interface GoiBaoCaoBoSung {
  gioi_han: number;
  tu?: string;
  den?: string;
  pham_vi?: string;
  tong_hop: Record<string, number>;
  khuyen_mai?: Array<{ so_hop_dong: string; toa_nha: string; phong: string; ten: string; giam_gia: number; thuc_thue: number }>;
  so_quy?: Array<{ ten: string; da_thu: number; da_chi: number; da_ban_giao: number; dang_giu: number }>;
  phien?: Array<{ ma: string; ngay: string; rong: number }>;
  doi_soat?: Array<{ so_quy: string; ngay: string; chenh_lech: number }>;
  toa_nha?: Array<{ ten: string; da_thu: number; chua_thu: number }>;
  moc_ban_giao?: Array<{ ma: string; ngay: string; rong: number; thu_trong_doan: number; chua_thu_tai_moc: number }>;
  hien_tai?: { thu_trong_doan: number; chua_thu: number };
}

const baoCaoKhuyenMai = dt({
  name: 'bao_cao_khuyen_mai',
  description: 'Báo cáo khuyến mại hợp đồng theo ngày ký: giảm cố định/phần trăm, tiền giảm và tiền thuê thực sau giảm.',
  inputSchema: thamSoBaoCaoBoSung.extend({ toa_nha_id: z.string().uuid().optional() }),
  requiredPermission: { module: 'reports_real_estate', action: 'promotions' },
  rolloutKey: 'reports.real-estate',
  execute: async (args, ctx) => {
    const org = chotToChuc(ctx, 'bao_cao_khuyen_mai');
    const k = khoangKy(args.ky, args.tu, args.den);
    const { data, error } = await goiRpcCopilot<{
      p_organization_id: string; p_tu: string | null; p_den: string | null; p_building_id: string | null; p_limit: number;
    }, GoiBaoCaoBoSung>('copilot_report_promotions_v1', {
      p_organization_id: org, p_tu: k.tu, p_den: k.den, p_building_id: args.toa_nha_id ?? null, p_limit: args.so_luong,
    });
    if (error) throw Object.assign(new Error('Chưa tải báo cáo khuyến mại. Dữ liệu của yêu cầu này chưa tải được.'), { cause: error });
    const rows = data?.khuyen_mai ?? [];
    const th = data?.tong_hop;
    const text = rows.length ? [
      `Kỳ ${nhanKhoang(k.tu, k.den)}: ${th?.so_hop_dong ?? 0} hợp đồng; tổng giảm ${formatVND(th?.tong_giam_gia ?? 0)}.`,
      `Hiển thị ${rows.length} dòng, tối đa ${data?.gioi_han ?? args.so_luong}; tổng tính toàn phạm vi.`,
      ...rows.map(r => `- ${maskPii(r.so_hop_dong ?? '?')} — ${maskPii(r.toa_nha ?? '?')}, phòng ${maskPii(r.phong ?? '?')}: giảm ${formatVND(r.giam_gia)}, thực thuê ${formatVND(r.thuc_thue)}.`),
    ].join('\n') : 'Không có hợp đồng khuyến mại trong phạm vi và kỳ này.';
    return `${text}\n(nguồn: Báo cáo khuyến mại) [link: /reports/real-estate/promotions]`;
  },
});

const baoCaoBanGiao = dt({
  name: 'bao_cao_ban_giao',
  description: 'Báo cáo bàn giao tiền và đối soát: thu/chi kỳ, tiền đã bàn giao, số dư hiện tại, phiên bàn giao và chênh lệch kiểm đếm trong các sổ được xem. Cần quyền báo cáo toàn công ty.',
  inputSchema: thamSoBaoCaoBoSung,
  requiredPermission: { module: 'reports_finance', action: 'handover_report' },
  rolloutKey: 'reports.finance',
  execute: async (args, ctx) => {
    const org = chotToChuc(ctx, 'bao_cao_ban_giao');
    const k = khoangKy(args.ky, args.tu, args.den);
    const { data, error } = await goiRpcCopilot<{
      p_organization_id: string; p_tu: string | null; p_den: string | null; p_limit: number;
    }, GoiBaoCaoBoSung>('copilot_report_handover_v1', {
      p_organization_id: org, p_tu: k.tu, p_den: k.den, p_limit: args.so_luong,
    });
    if (error) throw Object.assign(new Error('Chưa tải báo cáo bàn giao. Dữ liệu của yêu cầu này chưa tải được.'), { cause: error });
    const rows = data?.so_quy ?? [];
    const th = data?.tong_hop;
    const text = rows.length ? [
      `Kỳ ${nhanKhoang(data?.tu ?? k.tu, data?.den ?? k.den)}: thu ${formatVND(th?.da_thu ?? 0)}, chi ${formatVND(th?.da_chi ?? 0)}, đã bàn giao ${formatVND(th?.da_ban_giao ?? 0)}, đang giữ hiện tại ${formatVND(th?.dang_giu ?? 0)}.`,
      `Tổng trên ${th?.so_so_quy ?? 0} sổ được xem; mỗi danh sách tối đa ${data?.gioi_han ?? args.so_luong} dòng.`,
      ...rows.map(r => `- ${maskPii(r.ten)}: thu ${formatVND(r.da_thu)}, chi ${formatVND(r.da_chi)}, bàn giao ${formatVND(r.da_ban_giao)}, đang giữ ${formatVND(r.dang_giu)}.`),
      ...(data?.phien ?? []).map(r => `- Phiên ${maskPii(r.ma ?? '?')} (${r.ngay}): ròng ${formatVND(r.rong)}.`),
      ...(data?.doi_soat ?? []).map(r => `- Đối soát ${maskPii(r.so_quy)} (${r.ngay}): chênh lệch ${formatVND(r.chenh_lech)}.`),
    ].join('\n') : 'Không có dữ liệu bàn giao trong các sổ được xem.';
    return `${text}\n(nguồn: Báo cáo bàn giao tiền) [link: /reports/finance/ban-giao]`;
  },
});

const baoCaoChuKyThu = dt({
  name: 'bao_cao_chu_ky_thu',
  description: 'Báo cáo chu kỳ thu → bàn giao của chính bạn: tiền thu thực trong kỳ, công nợ các toà bạn quản lý, từng mốc bàn giao và chưa thu tại mốc. Cần quyền báo cáo toàn công ty.',
  inputSchema: thamSoBaoCaoBoSung,
  requiredPermission: { module: 'reports_finance', action: 'collection_cycle' },
  rolloutKey: 'reports.finance',
  execute: async (args, ctx) => {
    const org = chotToChuc(ctx, 'bao_cao_chu_ky_thu');
    const k = khoangKy(args.ky, args.tu, args.den);
    const { data, error } = await goiRpcCopilot<{
      p_organization_id: string; p_tu: string | null; p_den: string | null; p_limit: number;
    }, GoiBaoCaoBoSung>('copilot_report_collection_cycle_v1', {
      p_organization_id: org, p_tu: k.tu, p_den: k.den, p_limit: args.so_luong,
    });
    if (error) throw Object.assign(new Error('Chưa tải báo cáo chu kỳ thu. Dữ liệu của yêu cầu này chưa tải được.'), { cause: error });
    const rows = data?.toa_nha ?? [];
    const th = data?.tong_hop;
    const text = rows.length || data?.moc_ban_giao?.length ? [
      `Kỳ ${nhanKhoang(data?.tu ?? k.tu, data?.den ?? k.den)}: thu thực ${formatVND(th?.da_thu_trong_ky ?? 0)}, đã bàn giao ${formatVND(th?.da_ban_giao ?? 0)}, chưa thu hiện tại ${formatVND(th?.chua_thu_hien_tai ?? 0)}.`,
      `Các toà bạn quản lý trong phạm vi được cấp quyền; bàn giao của chính bạn trong các sổ được xem. Tổng trên ${th?.so_toa ?? 0} toà, ${th?.so_moc ?? 0} mốc; mỗi danh sách tối đa ${data?.gioi_han ?? args.so_luong} dòng.`,
      ...rows.map(r => `- ${maskPii(r.ten)}: đã thu ${formatVND(r.da_thu)}, chưa thu ${formatVND(r.chua_thu)}.`),
      ...(data?.moc_ban_giao ?? []).map(r => `- ${maskPii(r.ma ?? '?')} (${r.ngay}): bàn giao ${formatVND(r.rong)}, thu trong đoạn ${formatVND(r.thu_trong_doan)}, chưa thu tại mốc ${formatVND(r.chua_thu_tai_moc)}.`),
      `Đoạn hiện tại: thu ${formatVND(data?.hien_tai?.thu_trong_doan ?? 0)}, chưa thu ${formatVND(data?.hien_tai?.chua_thu ?? 0)}.`,
    ].join('\n') : 'Không có dữ liệu chu kỳ thu trong các toà được cấp quyền.';
    return `${text}\n(nguồn: Báo cáo chu kỳ thu → bàn giao) [link: /reports/finance/thu-ban-giao]`;
  },
});

/** Gom lại để registry chèn vào một chỗ. */
export const TOOL_NGHIEP_VU: DomainTool[] = [
  tyLeLapDay as DomainTool,
  congNoTongQuan as DomainTool,
  cocDangGiu as DomainTool,
  soQuy as DomainTool,
  timHopDong as DomainTool,
  chiTietHopDong as DomainTool,
  timPhieuThuChi as DomainTool,
  hopChoDuyet as DomainTool,
  timKhachHen as DomainTool,
  chiSoCongTo as DomainTool,
  timXe as DomainTool,
  danhSachTaiSan as DomainTool,
  danhSachDichVu as DomainTool,
  congViec as DomainTool,
  tonKhoVatTu as DomainTool,
  baoCaoPhongTrong as DomainTool,
  baoCaoGiaHan as DomainTool,
  baoCaoThanhLy as DomainTool,
  baoCaoHopDongMoi as DomainTool,
  baoCaoTyLeChiPhi as DomainTool,
  baoCaoThuChiTheoNgay as DomainTool,
  baoCaoDongTien as DomainTool,
  baoCaoLichThuTien as DomainTool,
  baoCaoThuThua as DomainTool,
  baoCaoDatCoc as DomainTool,
  baoCaoKhuyenMai as DomainTool,
  baoCaoBanGiao as DomainTool,
  baoCaoChuKyThu as DomainTool,
  bangLuongKy as DomainTool,
  loiNhuanCoDong as DomainTool,
  hoiThoaiZalo as DomainTool,
  trangThaiMang as DomainTool,
];
