// Các truy vấn phụ của trang chi tiết hợp đồng.
// KHÁC HÀNH VI CŨ CÓ CHỦ Ý: lỗi fetch được THROW để UI hiện error state,
// không console.error rồi giả thành []/null nữa (4 chỗ nuốt lỗi cũ).
import { financialReadNumber, financialReadRows } from "@/lib/financialReadValidation";
import { fetchAllRows } from "@/lib/supabaseFetchAll";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { TERMINATION_REFUND_SOURCE } from "@/hooks/useDepositDashboard";
import type {
  ContractServiceItem,
  ContractHistoryItem,
  ContractVehicle,
  ContractDepositVoucher,
} from "@/components/contracts/detail/types";

/** Marker của phiếu "cấn cọc / chuyển cọc thành doanh thu" khi thanh lý. */
export const TERMINATION_OFFSET_SOURCE = "termination.offset";

interface VoucherItem {
  amount: number | null;
  quantity: number;
  unit_price: number;
  accounting_class: string;
}

function itemAmount(item: VoucherItem) {
  return item.amount == null
    ? financialReadNumber(item.unit_price) * financialReadNumber(item.quantity)
    : financialReadNumber(item.amount);
}

function contractVouchers() {
  return supabase.from("income_expenses")
    .select(`id, code, type, deleted_at, total_amount, voucher_date, approval_status, posting_status, system_source,
      account:accounts!income_expenses_account_id_fkey (name),
      income_expense_items (amount, quantity, unit_price, accounting_class)`)
    .order("voucher_date", { ascending: false }).order("id");
}

// Cùng hai nguồn và chiều bút toán với contract_deposit_paid_derived.
// Giữ dòng huỷ/chưa duyệt để tra cứu, không cộng chúng vào cột đã thu.
export function useContractDepositVouchers(contractId: string) {
  return useQuery({
    // Hóa đơn chỉ lấy phiếu thu độc lập có ảnh. Lịch sử còn có phiếu chi và cấn cọc.
    queryKey: ["contract-deposit-vouchers", contractId, "history"],
    enabled: !!contractId,
    queryFn: async (): Promise<ContractDepositVoucher[]> => {
      type Row = NonNullable<Awaited<ReturnType<typeof contractVouchers>>["data"]>[number];
      const [direct, links] = await Promise.all([
        fetchAllRows<Row>((from, to) => contractVouchers().eq("contract_id", contractId)
          .is("deleted_at", null).range(from, to), { label: "contracts.vouchers" }),
        fetchAllRows<{ income_expense_id: string }>((from, to) => supabase.from("contract_deposit_links")
          .select("income_expense_id").eq("contract_id", contractId).order("id").range(from, to),
        { label: "contracts.deposit-links" }),
      ]);
      const vouchers = new Map(financialReadRows(direct).map(row => [row.id, row]));
      const missing = financialReadRows(links).map(link => link.income_expense_id).filter(id => !vouchers.has(id));
      for (let i = 0; i < missing.length; i += 100) {
        const ids = missing.slice(i, i + 100);
        const { data, error } = await contractVouchers().in("id", ids);
        if (error) throw error;
        for (const row of financialReadRows(data)) vouchers.set(row.id, row);
        if (ids.some(id => !vouchers.has(id))) throw new Error("Chưa đọc đủ phiếu cọc liên kết.");
      }
      return [...vouchers.values()].flatMap(row => {
        if (row.deleted_at) return [];
        const items = financialReadRows(row.income_expense_items).filter(item => item.accounting_class === "DEPOSIT");
        if (!items.length) return [];
        const amount = items.reduce((sum, item) => sum + itemAmount(item), 0);
        return [{ ...row, total_amount: financialReadNumber(row.total_amount),
          deposit_amount: row.type === "EXPENSE" ? -amount : amount }];
      }).sort((a, b) => b.voucher_date.localeCompare(a.voucher_date));
    },
  });
}

/** Hình dạng tối thiểu để phân loại phiếu thanh lý còn treo. */
export interface PendingTerminationVoucher {
  system_source?: string | null;
  notes?: string | null;
  /** Thiếu field ⇒ hiểu là UNAPPROVED (caller cũ chỉ fetch phiếu chưa duyệt). */
  approval_status?: string | null;
  posting_status?: string | null;
  active_posting_id_v2?: string | null;
}

const laPhieuHoanThanhLy = (v: PendingTerminationVoucher) =>
  v.system_source === TERMINATION_REFUND_SOURCE || (v.notes ?? "").startsWith("[HOÀN KHÁCH THANH LÝ]");

/** Hoàn là TIỀN THẬT: chưa duyệt, hoặc đã duyệt mà chưa có bút toán sống ⇒ đều còn dang dở. */
const chuaRaTien = (v: PendingTerminationVoucher) =>
  !(v.approval_status === "APPROVED" && v.posting_status === "POSTED" && v.active_posting_id_v2 != null);

/** Phiếu trả khách thanh lý chưa chi, đủ để mở thẳng đúng phiếu. */
export interface PhieuHoanChuaChi {
  id: string;
  code: string | null;
}

/**
 * Phân loại phiếu thanh lý CHỜ XỬ LÝ theo `system_source` (marker do writer đặt),
 * và VẪN nhận tiền tố `notes` cũ để không mất phiếu legacy.
 *
 * Vì sao đổi (Slice −1 · §−1.7(d)): bản cũ dò DUY NHẤT `notes LIKE '[CẤN CỌC BỎ
 * CỌC%'` / `'[HOÀN KHÁCH THANH LÝ]%'`. Ghi chú là văn bản tự do, writer canonical
 * KHÔNG đặt hai tiền tố đó (`terminate_contract_move_out_impl` đặt
 * `system_source='termination.refund'`, phiếu cấn cọc đặt `'termination.offset'`),
 * nên cảnh báo "Phiếu thanh lý chờ xử lý" bỏ sót phần lớn phiếu. Hợp hai luật
 * (OR) nên tuyệt đối không nhận diện ít hơn bản cũ.
 *
 * Nới 28/08 (audit F4): phiếu HOÀN đã duyệt mà tiền CHƯA ra két thật
 * (`APPROVED` nhưng chưa POSTED + posting sống) cũng là "chờ xử lý" — trên prod
 * có 3 phiếu 9.515.634đ ở đúng trạng thái này mà không màn nào nhắc. Riêng
 * phiếu CẤN CỌC là bút toán nội bộ sổ ảo, `NOT_APPLICABLE` là trạng thái XONG
 * của nó, nên nhánh forfeit vẫn chỉ đếm phiếu chưa duyệt.
 */
export function classifyPendingTerminationVouchers(
  rows: PendingTerminationVoucher[],
): { forfeit: number; refund: number } {
  let forfeit = 0;
  let refund = 0;
  for (const v of rows) {
    const src = v.system_source ?? "";
    const notes = v.notes ?? "";
    const approval = v.approval_status ?? "UNAPPROVED";
    if (laPhieuHoanThanhLy(v)) {
      if (chuaRaTien(v)) refund += 1;
    } else if (src === TERMINATION_OFFSET_SOURCE || notes.startsWith("[CẤN CỌC BỎ CỌC")) {
      if (approval === "UNAPPROVED") forfeit += 1;
    }
  }
  return { forfeit, refund };
}

// B1 (audit 03/07): phiếu thanh lý đang CHỜ XỬ LÝ của HĐ này:
//  - forfeit: cặp "cấn cọc bỏ cọc" chưa ghi nhận (quên → cọc không vào doanh thu)
//  - refund: phiếu chi "Trả khách thanh lý" Chưa chi — người giữ sổ mở phiếu,
//    bấm Chi, chọn sổ và thêm ảnh thì tiền hoàn mới được ghi nhận.
export function useContractPendingTermination(contractId: string) {
  return useQuery({
    queryKey: ["contract-pending-forfeit", contractId],
    enabled: !!contractId,
    queryFn: async (): Promise<{ forfeit: number; refund: number; refundVouchers: PhieuHoanChuaChi[] }> => {
      // Một query lấy tập phiếu CHƯA XONG của HĐ rồi phân loại phía client
      // (một HĐ chỉ có vài phiếu — không cần phân trang). Trước đây là 2 query
      // `head:true count` với 2 pattern LIKE trên `notes`.
      //
      // Nới 28/08 (audit F4): fetch cả APPROVED — phiếu hoàn đã duyệt mà chưa
      // POSTED + posting sống vẫn là "chờ xử lý" (tiền chưa ra két thật);
      // classifyPendingTerminationVouchers lo phần phân loại theo trạng thái.
      const { data, error } = await supabase
        .from("income_expenses")
        .select("id, code, system_source, notes, approval_status, posting_status, active_posting_id_v2")
        .eq("contract_id", contractId)
        .in("approval_status", ["UNAPPROVED", "APPROVED"])
        .is("deleted_at", null);
      if (error) throw error;
      const rows = financialReadRows(data);
      return {
        ...classifyPendingTerminationVouchers(rows),
        refundVouchers: rows.filter((v) => laPhieuHoanThanhLy(v) && chuaRaTien(v)).map(({ id, code }) => ({ id, code })),
      };
    },
  });
}

export interface ContractTerminationInfo {
  termination_type: string | null;
  actual_move_out_date: string | null;
  outstanding_debt: number | null;
  early_termination_fee: number | null;
  total_deposit: number | null;
  total_deductions: number | null;
  /**
   * Cột GENERATED = net quyết toán theo HỒ SƠ (lịch sử), KHÔNG phải số phải trả
   * khách. Ca HĐ `69cdb5dc`: 2.428.500 = 3.500.000 cọc *chưa bao giờ thu* −
   * 1.071.500 cấn cọc *chưa bao giờ vào sổ*.
   */
  refund_amount: number | null;
  /** Σ phiếu chi hoàn cọc ĐÃ DUYỆT + ĐÃ VÀO SỔ của HĐ này (đồng). */
  posted_refund: number;
  posted_other_refund?: number;
  expected_other_refund?: number;
  rent_refund_amount?: number;
  posted_refund_count: number;
  /** Mã phiếu để người dùng tra thẳng ở trang Thu chi. */
  posted_refund_codes: string[];
}

// Quyết toán thanh lý (audit contract_terminations) — trả lời "khách này
// thanh lý gồm những gì": cọc, khấu trừ, hoàn khách.
//
// Slice −1 · §−1.7/§−1.3: hồ sơ (`contract_terminations`) và TIỀN THẬT (phiếu
// chi đã vào sổ) là HAI nguồn khác nhau và trên prod chúng LỆCH NHAU theo cả hai
// chiều. Hook trả về cả hai để thẻ "Quyết toán thanh lý" không trình bày số hồ sơ
// như thể là số đã trả khách.
export function useContractTerminationInfo(contractId: string, status?: string) {
  return useQuery({
    queryKey: ["contract-termination-info", contractId, status],
    enabled: !!contractId && status === "TERMINATED",
    queryFn: async (): Promise<ContractTerminationInfo | null> => {
      const [term, vouchers] = await Promise.all([
        supabase
          .from("contract_terminations")
          .select(
            "termination_type, actual_move_out_date, outstanding_debt, early_termination_fee, total_deposit, total_deductions, refund_amount, rent_refund_amount",
          )
          .eq("contract_id", contractId)
          .eq("status", "COMPLETED")
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle(),
        // Phiếu hoàn ĐÃ RA KHỎI KÉT: APPROVED + POSTED + còn bút toán hiệu lực.
        // Một HĐ chỉ có vài phiếu nên không cần phân trang.
        supabase
          .from("income_expenses")
          .select("id, code, total_amount, income_expense_items (amount, quantity, unit_price, accounting_class)")
          .eq("contract_id", contractId)
          .eq("type", "EXPENSE")
          .eq("system_source", TERMINATION_REFUND_SOURCE)
          .eq("approval_status", "APPROVED")
          .eq("posting_status", "POSTED")
          .not("active_posting_id_v2", "is", null)
          .is("deleted_at", null)
          .order("voucher_date", { ascending: true }),
      ]);
      if (term.error) throw term.error;
      // FAIL-CLOSED: không đọc được phiếu thì báo lỗi, KHÔNG hiện "chưa có phiếu
      // hoàn" (một tuyên bố sai về tiền).
      if (vouchers.error) throw vouchers.error;
      const rows = financialReadRows(vouchers.data);
      let deposit = 0;
      let other = 0;
      for (const row of rows) {
        const total = financialReadNumber(row.total_amount);
        let checked = 0;
        for (const item of financialReadRows(row.income_expense_items)) {
          const amount = itemAmount(item);
          if (item.accounting_class === "DEPOSIT") deposit += amount;
          else other += amount;
          checked += amount;
        }
        if (Math.abs(checked - total) >= 0.005) throw new Error("Chưa đối chiếu đủ các khoản trên phiếu hoàn.");
      }
      if (!term.data) return null;
      for (const field of ["outstanding_debt", "early_termination_fee", "total_deposit", "total_deductions", "refund_amount", "rent_refund_amount"] as const) {
        if (term.data[field] != null) financialReadNumber(term.data[field]);
      }
      return {
        ...(term.data as Omit<
          ContractTerminationInfo,
          "posted_refund" | "posted_refund_count" | "posted_refund_codes"
        >),
        posted_refund: deposit,
        posted_other_refund: other,
        posted_refund_count: rows.length,
        posted_refund_codes: rows.map((v) => v.code).filter((c): c is string => !!c),
      };
    },
  });
}

// Phương tiện gắn với các khách trong hợp đồng (gom theo customer_id ở UI)
export function useContractVehicles(contractId: string, customerIds: string[]) {
  return useQuery({
    queryKey: ["contract-vehicles", contractId, customerIds.join(",")],
    enabled: customerIds.length > 0,
    queryFn: async (): Promise<ContractVehicle[]> => {
      const { data, error } = await supabase
        .from("vehicles")
        .select("id, customer_id, vehicle_type, vehicle_name, brand, model, license_plate, color, parking_fee")
        .in("customer_id", customerIds)
        .is("deleted_at", null);
      if (error) throw error;
      return financialReadRows(data) as ContractVehicle[];
    },
  });
}

export function useContractServices(contractId: string) {
  return useQuery({
    queryKey: ["contract-services", contractId],
    enabled: !!contractId,
    queryFn: async (): Promise<ContractServiceItem[]> => {
      const { data, error } = await supabase
        .from("contract_services")
        .select(`
          id, service_id, unit_price, initial_reading,
          service:services(id, name, type, unit)
        `)
        .eq("contract_id", contractId);
      if (error) throw error;
      const rows = financialReadRows(data);
      for (const row of rows) {
        financialReadNumber(row.unit_price);
        if (row.initial_reading != null) financialReadNumber(row.initial_reading);
      }
      return rows as unknown as ContractServiceItem[];
    },
  });
}

// Lịch sử HĐ = extensions + transfers + terminations, sort mới→cũ (GIỮ NGUYÊN
// thứ tự của bản cũ: sort theo created_at desc sau khi gộp 3 nguồn).
export function useContractHistory(contractId: string) {
  return useQuery({
    queryKey: ["contract-history", contractId],
    enabled: !!contractId,
    queryFn: async (): Promise<ContractHistoryItem[]> => {
      const [ext, tra, ter] = await Promise.all([
        supabase.from("contract_extensions").select("*")
          .eq("contract_id", contractId).order("created_at", { ascending: false }),
        supabase.from("contract_transfers").select("*")
          .eq("contract_id", contractId).order("created_at", { ascending: false }),
        supabase.from("contract_terminations").select("*")
          .eq("contract_id", contractId).order("created_at", { ascending: false }),
      ]);
      if (ext.error) throw ext.error;
      if (tra.error) throw tra.error;
      if (ter.error) throw ter.error;

      // Nhãn phòng + tên khách cho các dòng CHUYỂN/NHƯỢNG.
      //
      // `contract_transfers` chỉ giữ old_room_id / new_room_id / old_tenant_id /
      // new_tenant_id. Không tra tên thì màn chi tiết chỉ nói được "Chuyển phòng"
      // trống trơn — người xem vẫn phải đi tìm phòng nào sang phòng nào.
      //
      // VÌ SAO NHÉT VÀO `details` CHỨ KHÔNG ĐỔI KIỂU TRẢ VỀ: hook này trả
      // `ContractHistoryItem[]` và bản MOBILE cũng dùng đúng mảng đó. Đổi sang
      // trả object là ép sửa cả mobile. `details` vốn là Record<string, any>
      // nên thêm khoá không đổi kiểu, không đổi query key, mobile không thấy gì khác.
      const extensions = financialReadRows(ext.data);
      const transfers = financialReadRows(tra.data);
      const terminations = financialReadRows(ter.data);
      if (transfers.length > 0) {
        const roomIds = [
          ...new Set(
            transfers
              .flatMap((t) => [t.old_room_id, t.new_room_id])
              .filter((v): v is string => !!v),
          ),
        ];
        const tenantIds = [
          ...new Set(
            transfers
              .flatMap((t) => [t.old_tenant_id, t.new_tenant_id])
              .filter((v): v is string => !!v),
          ),
        ];

        const [rooms, tenants] = await Promise.all([
          roomIds.length
            ? supabase
                .from("rooms")
                .select("id, name, building:buildings(name)")
                .in("id", roomIds)
            : Promise.resolve({ data: [], error: null }),
          tenantIds.length
            ? supabase
                .from("customers")
                .select("id, full_name")
                .in("id", tenantIds)
            : Promise.resolve({ data: [], error: null }),
        ]);
        if (rooms.error) throw rooms.error;
        if (tenants.error) throw tenants.error;
        const tenPhong = new Map<string, string>();
        const tenNgan = new Map<string, string>();
        for (const r of financialReadRows<{id:string;name:string;building:{name:string}|null}>(rooms.data) as Array<{
          id: string;
          name: string;
          building?: { name?: string | null } | null;
        }>) {
          tenNgan.set(r.id, r.name);
          tenPhong.set(r.id, r.building?.name ? `${r.name} — ${r.building.name}` : r.name);
        }
        const tenKhach = new Map<string, string>();
        for (const c of financialReadRows<{id:string;full_name:string|null}>(tenants.data) as Array<{ id: string; full_name: string | null }>) {
          if (c.full_name) tenKhach.set(c.id, c.full_name);
        }

        for (const t of transfers) {
          const row = t as Record<string, unknown>;
          if (t.old_room_id) row.old_room_label = tenPhong.get(t.old_room_id) ?? null;
          if (t.old_room_id) row.old_room_name = tenNgan.get(t.old_room_id) ?? null;
          if (t.new_room_id) row.new_room_label = tenPhong.get(t.new_room_id) ?? null;
          if (t.old_tenant_id) row.old_tenant_name = tenKhach.get(t.old_tenant_id) ?? null;
          if (t.new_tenant_id) row.new_tenant_name = tenKhach.get(t.new_tenant_id) ?? null;
        }
      }

      const history: ContractHistoryItem[] = [
        ...extensions.map((e) => ({
          id: e.id, type: "extension" as const, created_at: e.created_at,
          status: e.status, details: e as Record<string, unknown>,
        })),
        ...transfers.map((t) => ({
          id: t.id, type: "transfer" as const, created_at: t.created_at,
          status: t.status, details: t as Record<string, unknown>,
        })),
        ...terminations.map((t) => ({
          id: t.id, type: "termination" as const, created_at: t.created_at,
          status: t.status, details: t as Record<string, unknown>,
        })),
      ];
      history.sort(
        (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
      );
      return history;
    },
  });
}
