import type { DebtByMonth } from './contractCollection';
import { previousDebtSourceTotal } from './previousDebtSourceTotal';
import { invoiceCreditAfterPromotion, invoiceCreditNotes } from './customerCreditRpc';
import { remainingInvoiceDeposit } from './paymentRecordRpc';
// Pure transform cho ExcelInvoiceDialog (Phase 9C) — TRÍCH NGUYÊN VĂN logic
// inline cũ của dialog, không đổi công thức. Characterization test:
// src/lib/__tests__/excelInvoiceRows.test.ts (chốt hành vi trước khi di chuyển).
//
// KHÔNG import supabase ở đây — file này thuần dữ liệu-vào/dữ-liệu-ra để test
// được không cần mock network. Phần fetch nằm ở hooks/invoices/useExcelInvoiceData.
import { format } from "date-fns";
import { calcProratedDays, prorateAmount } from "@/lib/prorateCalculation";
import {
  resolveInvoicePricing,
  type BuildingDefaults,
  type ContractServiceInput,
} from "@/lib/contractServicePricing";
import { PREVIOUS_DEBT_ROUND_THRESHOLD } from "@/lib/invoiceHelpers";
import { getInvoiceTitle } from "@/lib/invoiceUtils";
import type { InvoiceFormData, PreviousDebtSource } from "@/types/invoice";
import { previewInvoiceRentSupport, invoiceRentSupportContextSchema } from './invoiceRentSupport';
import type { SupportCustomerSchedule } from './rentSupport';
import { isCaptureBackedSource, meterSourceReference, type MeterBillingSource } from './meter-capture/types';
import { FinancialWorkflowError } from './financialWorkflowError';
import { monthEndOf } from './vnDate';
import { pickLatestReading, type MeterReadingOrder } from './latestMeterReading';

// ── Kiểu dữ liệu ─────────────────────────────────────────────────────────────
export interface ExcelRowData {
  transferPeriodRent?: number;
  meter_billing?: MeterBillingSource[];
  meter_billing_error?: string;
  support_schedule?: SupportCustomerSchedule;
  support_organization_id?: string;
  support_error?: string;
  submit_error?: string;
  invoice_support_amount?: number;
  promotion_amount?: number;
  support_plan_revision?: number;
  support_billing_month?: string;
  contract_id: string;
  room_id: string;
  room_name: string;
  rent_price: number;
  occupants: number;
  meter_id: string | null;
  prev_reading: number;
  prev_reading_overridden: boolean;
  current_reading: number | "";
  electric_amount: number;
  electric_overridden: boolean;
  water_amount: number;
  water_overridden: boolean;
  pdv_amount: number;
  pdv_overridden: boolean;
  elec_rate: number;
  elec_service_id: string | null;
  water_rate: number;
  water_service_id: string | null;
  water_applicable: boolean;
  pdv_rate: number;
  pdv_service_id: string | null;
  pdv_applicable: boolean;
  pdv_from_contract?: boolean;
  services_raw: ContractServiceInput[];
  discount: number;
  discount_notes: string;
  applied_credit: number;
  credit_balance: number;
  /** Nợ cũ do máy tính (tổng `previous_debt_sources`); không gõ tay. */
  previous_debt: number;
  previous_debt_sources: PreviousDebtSource[];
  /** Người lập đã bỏ nợ cũ khỏi hoá đơn này: nợ cũ về 0 và gửi nguồn rỗng (nguồn máy tính vẫn giữ để xem lại). */
  previous_debt_overridden: boolean;
  /** Khoản thu thêm của kỳ (đồng, ≥ 0): một dòng «Khoản thu thêm» như form lẻ, không chia theo ngày. Quản lý tự gõ mỗi tháng. */
  transferElectric?: ReturnType<typeof import('./roomTransferElectric').pendingElectricLines>;
  extra_amount: number;
  /** Nội dung khoản thu thêm — bắt buộc khi có số tiền. */
  extra_note: string;
  period_start_date: string | null;
  period_end_date: string | null;
  expected_move_out_date?: string | null;
  selected: boolean;
}

export type BuildingPriceDefaults = BuildingDefaults;

export interface RawContract {
  organization_id?: string;
  rent_support?: { schedule: SupportCustomerSchedule; revision: number };
  id: string;
  rent_price: number | null;
  room_id: string;
  status?: string;
  discounts?: { months?: number; amount_per_month?: number; version?: number } | null;
  start_date?: string | null;
  expected_move_out_date?: string | null;
  created_at?: string | null;
  room?: { id: string; name: string; building_id: string } | null;
  contract_customers?: Array<{ id: string }> | null;
  contract_services?: ContractServiceInput[] | null;
}

export interface RawOldInvoice {
  id: string;
  invoice_number?: string | null;
  billing_month?: string | null;
  total_amount: number | null;
  paid_amount: number | null;
  contract_id: string;
  status?: string;
  notes?: string | null;
  previous_debt?: number | null;
  previous_debt_sources?: PreviousDebtSource[] | null;
  room?: { id: string; name: string } | null;
  building?: { id: string; name: string } | null;
  invoice_items?: Array<{ id: string; type: string; description: string | null; amount: number; accounting_class: string }>;
}

// ── 1. Đơn giá mặc định theo toà (từ building_services đang BẬT) ─────────────
// Chỉ xét dịch vụ is_active — tránh bug nhiều dịch vụ điện cùng tên ghi đè nhau
// và lấy phải cái đã tắt.
export { resolveBuildingDefaults } from './buildingPriceDefaults';

// ── 2. Gom HĐ theo phòng: 1 phòng 1 HĐ (dữ liệu lỗi >1 HĐ ACTIVE → giữ HĐ
// mới nhất theo start_date desc, tie-break created_at desc) ──────────────────
export function dedupeContractsByRoom(contracts: RawContract[]): {
  contracts: RawContract[];
  dupRoomNames: string[];
} {
  const byRoom = new Map<string, RawContract>();
  const dupRoomNames = new Set<string>();
  const pickNewer = (a: RawContract, b: RawContract) => {
    const sa = a.start_date ?? "";
    const sb = b.start_date ?? "";
    if (sa !== sb) return sa > sb ? a : b;
    return (a.created_at ?? "") >= (b.created_at ?? "") ? a : b;
  };
  for (const c of contracts) {
    const existing = byRoom.get(c.room_id);
    if (!existing) {
      byRoom.set(c.room_id, c);
      continue;
    }
    dupRoomNames.add(c.room?.name ?? existing.room?.name ?? "?");
    byRoom.set(c.room_id, pickNewer(existing, c));
  }
  return {
    contracts: Array.from(byRoom.values()),
    dupRoomNames: Array.from(dupRoomNames).sort((a, b) =>
      a.localeCompare(b, "vi", { numeric: true }),
    ),
  };
}

// ── 3. Chỉ số điện mới nhất theo ngày thực ghi, riêng từng đồng hồ ───────────
type MeterReading = MeterReadingOrder & { meter_id: string | null; current_reading: number | null };

export function buildLastReadingByMeter(
  readings: MeterReading[],
): Map<string, number> {
  const byMeter = new Map<string, MeterReading[]>();
  for (const r of readings) {
    if (!r.meter_id) continue;
    const group = byMeter.get(r.meter_id) ?? [];
    group.push(r);
    byMeter.set(r.meter_id, group);
  }
  return new Map(Array.from(byMeter, ([meterId, group]) => [meterId, Number(pickLatestReading(group)?.current_reading) || 0]));
}

// ── 4. Credit (excess_amounts) per contract — bỏ dòng có source invoice đã xoá
export function buildCreditByContract(
  credits: Array<{
    contract_id: string;
    amount: number | null;
    source_invoice?: { deleted_at: string | null } | null;
  }>,
): Map<string, number> {
  const creditByContract = new Map<string, number>();
  for (const row of credits) {
    if (row.source_invoice?.deleted_at) continue;
    const prev = creditByContract.get(row.contract_id) || 0;
    creditByContract.set(row.contract_id, prev + (Number(row.amount) || 0));
  }
  return creditByContract;
}

// ── 5. Nợ cũ per contract từ HĐ APPROVED/PARTIAL_PAID/OVERDUE chưa tất toán,
// 2 pass: (1) HĐ đã bị HĐ khác carry-over thì bỏ; (2) còn lại thành sources ───
export function buildPreviousDebtByContract(
  oldInvoices: RawOldInvoice[],
  deposits?: Map<string, DebtByMonth[]>,
): Map<string, { total: number; sources: PreviousDebtSource[] }> {
  const previousDebtByContract = new Map<string, { total: number; sources: PreviousDebtSource[] }>();
  const carriedInvoiceIdsByContract = new Map<string, Set<string>>();
  for (const inv of oldInvoices) {
    const srcs = Array.isArray(inv.previous_debt_sources) ? inv.previous_debt_sources : [];
    for (const s of srcs) {
      if (s?.type === "invoice" && s?.id) {
        const set = carriedInvoiceIdsByContract.get(inv.contract_id) || new Set<string>();
        set.add(String(s.id));
        carriedInvoiceIdsByContract.set(inv.contract_id, set);
      }
    }
  }
  // Fallback dedup: HĐ có previous_debt > 0 nhưng sources rỗng (legacy/user chỉnh
  // tay) → suy luận tất cả HĐ cùng contract có billing_month nhỏ hơn đã được carry.
  for (const inv of oldInvoices) {
    const prevDebt = Number(inv.previous_debt) || 0;
    const srcs = Array.isArray(inv.previous_debt_sources) ? inv.previous_debt_sources : [];
    if (prevDebt > 0 && srcs.length === 0) {
      const set = carriedInvoiceIdsByContract.get(inv.contract_id) || new Set<string>();
      for (const older of oldInvoices) {
        if (older.contract_id === inv.contract_id && older.id !== inv.id
            && (older.billing_month ?? '') < (inv.billing_month ?? '')) {
          set.add(String(older.id));
        }
      }
      carriedInvoiceIdsByContract.set(inv.contract_id, set);
    }
  }
  for (const inv of oldInvoices) {
    const carried = carriedInvoiceIdsByContract.get(inv.contract_id);
    if (carried?.has(String(inv.id))) continue;
    const remaining = (Number(inv.total_amount) || 0) - (Number(inv.paid_amount) || 0);
    const deposit = remainingInvoiceDeposit(inv, remaining);
    if (deposit > 0) {
      if (deposits && inv.billing_month) {
        const notices = deposits.get(inv.contract_id) ?? [];
        notices.push({ billing_month: inv.billing_month, outstanding: remaining, deposit_remaining: deposit });
        deposits.set(inv.contract_id, notices);
      }
      continue;
    }
    if (remaining < PREVIOUS_DEBT_ROUND_THRESHOLD) continue;
    const label = getInvoiceTitle(inv as unknown as Parameters<typeof getInvoiceTitle>[0]);
    const entry = previousDebtByContract.get(inv.contract_id) || { total: 0, sources: [] };
    entry.sources.push({ type: "invoice", id: inv.id, amount: remaining, label });
    entry.total += remaining;
    previousDebtByContract.set(inv.contract_id, entry);
  }
  return previousDebtByContract;
}

// ── 6. Đếm HĐ (không CANCELLED, không xoá) per contract — slot khuyến mãi ────
export function buildInvoiceCountByContract(
  invoices: Array<{ id: string; contract_id: string }>,
): Map<string, number> {
  const invoiceCountByContract = new Map<string, number>();
  for (const inv of invoices) {
    invoiceCountByContract.set(
      inv.contract_id,
      (invoiceCountByContract.get(inv.contract_id) || 0) + 1,
    );
  }
  return invoiceCountByContract;
}

// ── 7. Ghép contract → RowData (kèm khuyến mãi slot, credit, nợ cũ, pricing) ─
export function moveOutInPeriod(row: Pick<ExcelRowData, 'expected_move_out_date'>, billingMonth?: string): string | null {
  const date = row.expected_move_out_date;
  return date && billingMonth && date < monthEndOf(billingMonth) ? date : null;
}

export function buildExcelRows(args: {
  transferRents?: Readonly<Record<string, number>>;
  monthRents?: Readonly<Record<string, number>>;
  billingSourcesByContract?: Map<string, MeterBillingSource[]>;
  billingMonth?: string;
  contracts: RawContract[];
  meterByRoom: Map<string, string>;
  lastReading: Map<string, number>;
  creditByContract: Map<string, number>;
  invoiceCountByContract: Map<string, number>;
  previousDebtByContract: Map<string, { total: number; sources: PreviousDebtSource[] }>;
  defaults: BuildingPriceDefaults;
}): ExcelRowData[] {
  const {
    contracts, meterByRoom, lastReading, creditByContract,
    invoiceCountByContract, previousDebtByContract, defaults,
  } = args;
  return contracts
    .map((c): ExcelRowData => {
      const occupants = c.contract_customers?.length ?? 1;
      const meterId = meterByRoom.get(c.room_id) ?? null;
      const resolved = args.billingSourcesByContract?.get(c.id);
      // Đồng hồ ghi tay giữ số đầu = chỉ số đã duyệt mới nhất và nhập số cuối như cũ.
      const sources = resolved?.some(isCaptureBackedSource) ? resolved : undefined;
      const firstSource = sources?.[0];
      const prev = sources ? Number(firstSource?.start?.value ?? 0) : meterId ? lastReading.get(meterId) ?? 0 : 0;
      const current = sources?.length === 1 && firstSource?.end ? Number(firstSource.end.value) : '' as const;
      const sourceError = (sources?.some(source => source.issues.includes('BILLED_READING_REPLACED'))
        ? 'Chỉ số đã dùng cho hóa đơn hoặc thanh lý đã có bản thay thế. Cần kế toán xử lý điều chỉnh trước khi lập tiếp; chứng từ cũ không tự đổi.'
        : sources?.some(source => source.issues.some(issue => issue !== 'MISSING_END')) ? 'Nguồn chỉ số cần đối chiếu. Kiểm tra tại Ghi chỉ số trước khi tạo hóa đơn.' : undefined)
        || (sources?.some(source => !source.start) ? 'Thiếu chỉ số đầu trong hợp đồng; cần đối soát.' : undefined)
        || (sources?.some(source => source.registerCode.trim() && !source.end) ? 'Đồng hồ đã đăng ký QR/ảnh: chốt số cuối tại Ghi chỉ số, kể cả 0 kWh, rồi tải lại trước khi tạo hóa đơn.' : undefined)
        || (sources && sources.length > 1 && sources.some(source => !source.end) ? 'Chưa chốt đủ đồng hồ của phòng. Bổ sung tại Ghi chỉ số.' : undefined);
      const credit = Math.max(0, creditByContract.get(c.id) || 0);
      const debtEntry = previousDebtByContract.get(c.id);
      const previousDebt = debtEntry?.total ?? 0;
      const previousDebtSources = debtEntry?.sources ?? [];
      const servicesRaw = (c.contract_services ?? []) as ContractServiceInput[];
      const pricing = resolveInvoicePricing(servicesRaw, defaults);
      const transferPeriodRent = args.transferRents?.[c.id];
      const rent = transferPeriodRent ?? args.monthRents?.[c.id] ?? (Number(c.rent_price) || 0);
      const previewRevenue = rent + (pricing.waterApplicable ? occupants * pricing.water : 0) + (pricing.pdvApplicable ? pricing.pdv : 0);

      // Khuyến mãi HĐ (tháng X/Y): slot = số HĐ đã có + 1.
      const promoMonths = Number(c.discounts?.months) || 0;
      const promoPer = Number(c.discounts?.amount_per_month) || 0;
      const used = invoiceCountByContract.get(c.id) || 0;
      const slotIndex = used + 1;
      const promoApplicable = !c.rent_support && promoMonths > 0 && promoPer > 0 && slotIndex <= promoMonths;
      if (c.discounts?.version === 2 && !c.rent_support) throw new Error('Chưa tải được lịch hỗ trợ của hợp đồng.');
      const support = c.rent_support ? previewInvoiceRentSupport(c.rent_support.schedule, args.billingMonth ?? '', Math.max(0, previewRevenue - credit)) : undefined;
      if (support?.state === 'NEEDS_REVIEW') throw new Error(support.notes || 'Chọn tháng hóa đơn để tính hỗ trợ.');
      const promoAmount = support?.amount ?? (promoApplicable ? promoPer : 0);
      const promoNote = support?.notes ?? (promoApplicable
        ? `Khuyến mãi HĐ — tháng ${slotIndex}/${promoMonths} × ${promoPer.toLocaleString("vi-VN")}đ`
        : "");

      const totalDiscount = credit + promoAmount;
      const noteParts = [
        promoNote,
        credit > 0 ? `Nợ ${credit.toLocaleString("vi-VN")} Tiền Thối` : "",
      ].filter(Boolean);
      const combinedNotes = noteParts.join(" — ");

      return {
        ...(c.rent_support ? { support_organization_id: c.organization_id, support_schedule: c.rent_support.schedule, invoice_support_amount: promoAmount, support_plan_revision: c.rent_support.revision, support_billing_month: args.billingMonth } : {}),
        contract_id: c.id,
        room_id: c.room_id,
        room_name: c.room?.name ?? "?",
        rent_price: rent,
        ...(transferPeriodRent !== undefined ? { transferPeriodRent } : {}),
        occupants,
        meter_id: firstSource?.meterId ?? meterId,
        ...(sources ? { meter_billing: sources, meter_billing_error: sourceError } : {}),
        prev_reading: prev,
        prev_reading_overridden: false,
        current_reading: current,
        electric_amount: sources?.reduce((total, source) => total + (source.start && source.end ? Math.max(0, Number(source.end.value) - Number(source.start.value)) * pricing.elec : 0), 0) ?? 0,
        electric_overridden: false,
        water_amount: pricing.waterApplicable ? occupants * pricing.water : 0,
        water_overridden: false,
        pdv_amount: pricing.pdvApplicable ? pricing.pdv : 0,
        pdv_overridden: false,
        elec_rate: pricing.elec,
        elec_service_id: pricing.elecServiceId,
        water_rate: pricing.water,
        water_service_id: pricing.waterServiceId,
        water_applicable: pricing.waterApplicable,
        pdv_rate: pricing.pdv,
        pdv_service_id: pricing.pdvServiceId,
        pdv_applicable: pricing.pdvApplicable,
        pdv_from_contract: pricing.pdvFromContract,
        services_raw: servicesRaw,
        discount: totalDiscount,
        ...(promoApplicable ? { promotion_amount: promoPer } : {}),
        discount_notes: combinedNotes,
        applied_credit: credit,
        credit_balance: credit,
        previous_debt: previousDebt,
        previous_debt_sources: previousDebtSources,
        previous_debt_overridden: false,
        extra_amount: 0,
        extra_note: "",
        period_start_date: null,
        period_end_date: null,
        expected_move_out_date: c.expected_move_out_date ?? null,
        selected: !moveOutInPeriod(c, args.billingMonth),
      };
    })
    .sort((a, b) => a.room_name.localeCompare(b.room_name, "vi", { numeric: true }));
}

// ── 8. Re-resolve đơn giá khi building_services load sau (tôn trọng override) ─
export function reresolveRowPricing(
  r: ExcelRowData,
  defaults: BuildingPriceDefaults,
): ExcelRowData {
  const p = resolveInvoicePricing(r.services_raw, defaults);
  return {
    ...r,
    elec_rate: p.elec,
    ...(r.meter_billing?.some(source => source.end) && !r.electric_overridden ? { electric_amount: r.meter_billing.reduce((total, source) => total + (source.start && source.end ? Math.max(0, Number(source.end.value) - Number(source.start.value)) * p.elec : 0), 0) } : {}),
    elec_service_id: p.elecServiceId,
    water_rate: p.water,
    water_service_id: p.waterServiceId,
    water_applicable: p.waterApplicable,
    pdv_rate: p.pdv,
    pdv_service_id: p.pdvServiceId,
    pdv_applicable: p.pdvApplicable,
    pdv_from_contract: p.pdvFromContract,
    water_amount: r.water_overridden
      ? r.water_amount
      : p.waterApplicable
        ? r.occupants * p.water
        : 0,
    pdv_amount: r.pdv_overridden ? r.pdv_amount : p.pdvApplicable ? p.pdv : 0,
  };
}

// ── 9. Tổng tiền preview 1 dòng (prorate nếu có period) ──────────────────────
/** Số thu thêm được cộng vào tổng/dòng hoá đơn; số không hợp lệ không cộng (đã báo ở excelExtraChargeError). */
export function oldElectricAmount(r: Pick<ExcelRowData, "transferElectric">): number {
  return r.transferElectric?.reduce((sum, item) => sum + item.unit_price, 0) ?? 0;
}


export function excelExtraAmount(r: Pick<ExcelRowData, "extra_amount">): number {
  const amount = r.extra_amount ?? 0;
  return Number.isSafeInteger(amount) && amount > 0 ? amount : 0;
}

export function computeExcelRowTotal(r: ExcelRowData): number {
  const days = calcProratedDays(r.period_start_date, r.period_end_date);
  const rent = r.transferPeriodRent ?? (days > 0 ? prorateAmount(r.rent_price, days) : r.rent_price);
  const water = days > 0 ? prorateAmount(r.water_amount, days) : r.water_amount;
  const pdv = days > 0 ? prorateAmount(r.pdv_amount, days) : r.pdv_amount;
  // Thu thêm không chia theo ngày (cùng luật dòng «Khoản thu thêm» của form lẻ).
  return rent + r.electric_amount + water + pdv + excelExtraAmount(r) + oldElectricAmount(r) - r.discount + (r.previous_debt || 0);
}

// ── 9b. Chốt chặn đầu vào trước khi tạo hoá đơn ──────────────────────────────
/** Lỗi của cột Thu thêm (hiện ngay tại dòng; chặn tạo dòng đó). */
export function excelExtraChargeError(r: Pick<ExcelRowData, "extra_amount" | "extra_note">): string | undefined {
  const amount = r.extra_amount ?? 0;
  if (!Number.isSafeInteger(amount) || amount < 0) return "Số tiền thu thêm phải là số nguyên đồng, không âm.";
  if (amount > 0 && !(r.extra_note ?? "").trim()) return "Nhập nội dung thu thêm (VD: phí gửi xe).";
  return undefined;
}

export { previousDebtSourceTotal };

/**
 * Nợ cũ gửi đi phải khớp nguồn gửi đi (sai số dưới 0,01), không thì máy chủ ghi hoá đơn với cơ cấu bất thường
 * (PREVIOUS_DEBT_SOURCES_DO_NOT_RECONCILE) và trigger thu tiền từ chối mọi lần thu (55000 INVOICE_COMPONENT_MISMATCH).
 */
export function previousDebtReconcileError(r: Pick<ExcelRowData, "previous_debt" | "previous_debt_sources" | "previous_debt_overridden">): string | undefined {
  const debt = Number(r.previous_debt) || 0;
  const total = previousDebtSourceTotal(r.previous_debt_overridden ? [] : (r.previous_debt_sources ?? []));
  if (total === null) return "Nguồn nợ cũ của phòng không hợp lệ nên hoá đơn tạo ra sẽ không thu được tiền. Bấm ↻ ở ô Nợ cũ để tải lại nợ cũ máy tính.";
  if (Math.abs(total - debt) >= 0.01) {
    const money = (n: number) => `${n.toLocaleString("vi-VN")}đ`;
    return `Nợ cũ ${money(debt)} không khớp các khoản nợ máy tính (${money(total)}) nên hoá đơn tạo ra sẽ không thu được tiền. Bấm ↻ ở ô Nợ cũ để lấy lại số máy tính; thiếu tiền kỳ trước thì thêm ở cột Thu thêm.`;
  }
  return undefined;
}

/** Replace only the support portion when month/revenue changes; preserve edits. */
export function requoteExcelRowSupport(row: ExcelRowData, billingMonth: string): ExcelRowData {
  if (!row.support_schedule) return row;
  const manual = row.discount - (row.invoice_support_amount ?? 0) - row.applied_credit;
  if (manual < 0) return { ...row, support_error: 'Giảm trừ phải đủ phần hỗ trợ và credit đã chọn.' };
  const revenue = computeExcelRowTotal(row) + row.discount - row.previous_debt;
  const preview = previewInvoiceRentSupport(row.support_schedule, billingMonth, Math.max(0, revenue - manual - row.applied_credit));
  if (preview.state !== 'READY') return { ...row, support_error: preview.notes || 'Chọn tháng để kiểm tra hỗ trợ.' };
  return { ...row, invoice_support_amount: preview.amount, support_billing_month: billingMonth,
    discount: preview.amount + manual + row.applied_credit, support_error: undefined };
}

// ── 10. Build items + form data khi submit (GIỮ NGUYÊN thứ tự/threshold cũ) ──
export interface SubmitContext {
  buildingId: string;
  billingMonth: string;
  issueDate: string;
  dueDate: string;
  periodStart: Date;
  fromDate: string; // đầu kỳ yyyy-MM-dd
  toDate: string;   // cuối kỳ yyyy-MM-dd
}

export function buildInvoiceItems(
  row: ExcelRowData,
  ctx: SubmitContext,
): InvoiceFormData["items"] {
  const consumption =
    (Number(row.current_reading) || 0) - (Number(row.prev_reading) || 0);
  const itemDays = calcProratedDays(row.period_start_date, row.period_end_date);
  const useProrate = itemDays > 0;
  const itemFromDate = useProrate ? row.period_start_date! : ctx.fromDate;
  const itemToDate = useProrate ? row.period_end_date! : ctx.toDate;
  const prorateLabel = useProrate ? ` (${itemDays}/30 ngày)` : "";

  const rentAmount = row.transferPeriodRent ?? (useProrate ? prorateAmount(row.rent_price, itemDays) : row.rent_price);
  const waterAmount = useProrate ? prorateAmount(row.water_amount, itemDays) : row.water_amount;
  const pdvAmount = useProrate ? prorateAmount(row.pdv_amount, itemDays) : row.pdv_amount;

  const items: InvoiceFormData["items"] = [];
  let order = 0;
  items.push({
    type: "RENT",
    description:
      `Tiền thuê phòng ${row.room_name} (${format(ctx.periodStart, "MM/yyyy")})` + (row.transferPeriodRent === undefined ? prorateLabel : ''),
    unit_price: rentAmount,
    quantity: 1,
    coefficient: 1,
    from_date: useProrate && row.transferPeriodRent === undefined ? itemFromDate : undefined,
    to_date: useProrate && row.transferPeriodRent === undefined ? itemToDate : undefined,
    sort_order: order++,
  });
  if (row.meter_billing?.some(source => source.end)) {
    if (row.meter_billing_error || row.meter_billing.some(source => !source.start || !source.end)) throw new Error(row.meter_billing_error || 'Chưa chốt đủ đồng hồ điện của phòng.');
    for (const source of row.meter_billing) {
      const sortOrder = order++;
      const ref = meterSourceReference(source, { contractId: row.contract_id, month: ctx.billingMonth, readingDate: ctx.toDate, purpose: 'MONTHLY', sortOrder });
      if (row.meter_billing.length === 1 && (Number(row.current_reading) !== Number(ref.currentReading) || row.prev_reading !== Number(ref.previousReading))) throw new Error('Chỉ số đã thay đổi so với ảnh; xác nhận lại tại Ghi chỉ số.');
      const quantity = Number(ref.currentReading) - Number(ref.previousReading);
      if (quantity < 0) throw new Error('Chỉ số điện cuối thấp hơn số đầu.');
      if (row.electric_overridden) throw new Error('Tiền điện có chứng cứ phải tính theo chỉ số đã chốt.');
      items.push({ service_id: source.serviceId ?? row.elec_service_id, type: 'SERVICE', description: `Tiền điện ${source.meterName} (${ref.previousReading} → ${ref.currentReading})`,
        unit_price: row.elec_rate, quantity, coefficient: 1, previous_reading: Number(ref.previousReading), current_reading: Number(ref.currentReading),
        from_date: ctx.fromDate, to_date: ctx.toDate, sort_order: sortOrder, meter_source: ref });
    }
  } else if (row.electric_amount > 0) {
    const cons = Math.max(consumption, 0);
    items.push({
      service_id: row.elec_service_id,
      type: "SERVICE",
      description: `Tiền điện (${row.prev_reading} → ${row.current_reading || row.prev_reading})`,
      unit_price: cons > 0 ? row.electric_amount / cons : row.electric_amount,
      quantity: cons > 0 ? cons : 1,
      coefficient: 1,
      previous_reading: row.prev_reading,
      current_reading: Number(row.current_reading) || row.prev_reading,
      from_date: ctx.fromDate,
      to_date: ctx.toDate,
      sort_order: order++,
    });
  }
  if (waterAmount > 0) {
    items.push({
      service_id: row.water_service_id,
      type: "SERVICE",
      description: `Tiền nước (${row.occupants} người)` + prorateLabel,
      unit_price: waterAmount,
      quantity: 1,
      coefficient: 1,
      from_date: useProrate ? itemFromDate : undefined,
      to_date: useProrate ? itemToDate : undefined,
      sort_order: order++,
    });
  }
  if (pdvAmount > 0) {
    items.push({
      service_id: row.pdv_service_id,
      type: "SERVICE",
      description: "Phí dịch vụ" + prorateLabel,
      unit_price: pdvAmount,
      quantity: 1,
      coefficient: 1,
      from_date: useProrate ? itemFromDate : undefined,
      to_date: useProrate ? itemToDate : undefined,
      sort_order: order++,
    });
  }
  // Thu thêm = đúng dạng dòng «Khoản thu thêm» của form lẻ (useInvoiceEntry: OTHER + REVENUE, SL 1, đơn giá = số tiền),
  // không chia theo ngày, không gắn kỳ.
  const extraAmount = excelExtraAmount(row);
  if (extraAmount > 0) {
    items.push({
      service_id: null,
      type: "OTHER",
      accounting_class: "REVENUE",
      description: (row.extra_note ?? "").trim(),
      unit_price: extraAmount,
      quantity: 1,
      coefficient: 1,
      sort_order: order++,
    });
  }
  for (const item of row.transferElectric ?? []) items.push({ ...item, sort_order: items.length });
  return items;
}

/**
 * Payload tạo hoá đơn của một dòng, KÈM chốt chặn đầu vào: thiếu nội dung thu thêm, hoặc nợ cũ không khớp nguồn
 * theo công thức máy chủ ⇒ ném lỗi tiếng Việt (FinancialWorkflowError để biên nhận dòng hiện đúng câu) thay vì tạo
 * hoá đơn không thu được.
 */
export function buildInvoiceFormData(
  row: ExcelRowData,
  ctx: SubmitContext,
  requestId?: string,
): InvoiceFormData {
  const inputError = excelExtraChargeError(row) ?? previousDebtReconcileError(row);
  if (inputError) throw new FinancialWorkflowError(inputError, "failure", []);
  return buildInvoiceFormDataForQuote(row, ctx, requestId);
}

/**
 * Như buildInvoiceFormData nhưng chưa qua chốt chặn đầu vào — CHỈ để báo giá hỗ trợ khi người dùng đang gõ (ví dụ
 * đã gõ số thu thêm, chưa gõ nội dung). Không dùng để ghi.
 */
export function buildInvoiceFormDataForQuote(
  row: ExcelRowData,
  ctx: SubmitContext,
  requestId?: string,
): InvoiceFormData {
  const appliedCredit = invoiceCreditAfterPromotion(row.discount, row.applied_credit, row.promotion_amount);
  if (row.support_plan_revision && row.support_billing_month !== ctx.billingMonth) throw new Error('Tháng hóa đơn đã đổi; tải lại lịch hỗ trợ.');
  if (row.support_error) throw new Error(row.support_error);
  if (row.meter_billing_error) throw new Error(row.meter_billing_error);
  const supportContext = row.support_plan_revision ? invoiceRentSupportContextSchema.parse({
    version: 1, expected_plan_revision: row.support_plan_revision,
    manual_discount_amount: String(row.discount - (row.invoice_support_amount ?? 0) - appliedCredit), request_id: requestId ?? globalThis.crypto.randomUUID(),
  }) : undefined;
  return {
    ...(supportContext ? { rent_support_context: supportContext } : {}),
    building_id: ctx.buildingId,
    room_id: row.room_id,
    contract_id: row.contract_id,
    billing_month: ctx.billingMonth,
    issue_date: ctx.issueDate,
    due_date: ctx.dueDate,
    discount_amount: row.discount,
    discount_notes: invoiceCreditNotes(row.discount_notes?.trim(), appliedCredit) || null,
    applied_credit: appliedCredit,
    electricity_prev_overridden: row.prev_reading_overridden,
    prepaid_amount: 0,
    previous_debt: row.previous_debt || 0,
    // Người lập bỏ nợ cũ khỏi hoá đơn này (về 0) → gửi nguồn rỗng để DB trigger KHÔNG cascade-paid hoá đơn cũ.
    previous_debt_sources: row.previous_debt_overridden ? [] : (row.previous_debt_sources ?? []),
    notes: null,
    items: buildInvoiceItems(row, ctx),
  };
}
