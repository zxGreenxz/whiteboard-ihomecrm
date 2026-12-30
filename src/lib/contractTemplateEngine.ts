import { contractDiscountFields } from '@/types/contract';
// Contract template engine — render uploaded .docx templates with the
// 99 contract placeholders. Uses docxtemplater + pizzip for client-side
// .docx generation (no server). The placeholder syntax in templates is
// `{NAME}` (scalar) and `{#NAME}...{/NAME}` (loop), matching the spec
// shipped with CRM contract code reference.

import { format, parseISO, isValid, addDays, addMonths } from "date-fns";

import type { ContractWithRelations } from "@/types/contract";
import {
  formatCurrencyVND,
  numberToVietnameseWords,
} from "@/lib/invoiceTemplateEngine";
import { supabase } from "@/integrations/supabase/client";
import { fillHandoverTable } from './contractHandoverTable';
import { buildCustomerSupportMonths, sumCustomerSupportCommitment, supportCustomerScheduleSchema, type SupportCustomerSchedule } from './rentSupport';

// docxtemplater + pizzip khá nặng và chỉ chạy khi in hợp đồng — dynamic
// import để không vào bundle đầu. Cả 2 là CJS (export =) nên import() trả
// namespace { default } — dùng kiểu namespace thay vì typeof module để khớp.
let docxtemplaterPromise: Promise<{ default: any }> | null = null;
let pizzipPromise: Promise<{ default: any }> | null = null;
const getDocxtemplater = (): Promise<{ default: any }> =>
  (docxtemplaterPromise ??= import("docxtemplater"));
const getPizZip = (): Promise<{ default: any }> =>
  (pizzipPromise ??= import("pizzip"));

const TEMPLATE_BUCKET = "document-templates";

// Plain string placeholder names (no braces). Loops are arrays of objects.
type Scalar = string | number;
export interface ContractTemplateData {
  [key: string]: Scalar | Array<Record<string, Scalar>>;
}

// =============================================
// Helpers
// =============================================

function fmtDate(value?: string | null): string {
  if (!value) return "";
  const d = parseISO(value);
  return isValid(d) ? format(d, "dd/MM/yyyy") : "";
}

function dayOf(value?: string | null): string {
  if (!value) return "";
  const d = parseISO(value);
  return isValid(d) ? String(d.getDate()) : "";
}

function monthOf(value?: string | null): string {
  if (!value) return "";
  const d = parseISO(value);
  return isValid(d) ? String(d.getMonth() + 1) : "";
}

function yearOf(value?: string | null): string {
  if (!value) return "";
  const d = parseISO(value);
  return isValid(d) ? String(d.getFullYear()) : "";
}

function genderLabel(g?: string | null): string {
  if (!g) return "";
  if (g === "MALE") return "Nam";
  if (g === "FEMALE") return "Nữ";
  if (g === "OTHER") return "Khác";
  return g;
}

function paymentCycleMonths(cycle?: string | null): number {
  switch (cycle) {
    case "MONTHLY":
      return 1;
    case "QUARTERLY":
      return 3;
    case "SEMI_ANNUAL":
      return 6;
    case "ANNUAL":
      return 12;
    default:
      return 1;
  }
}

function joinAddress(parts: Array<string | null | undefined>): string {
  return parts.filter((p) => p && p.trim()).join(", ");
}

// English number-to-words for amounts (short scale, capitalised).
// Used only for `{*_TEXT_EN}` placeholders.
const EN_ONES = [
  "",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
  "eleven",
  "twelve",
  "thirteen",
  "fourteen",
  "fifteen",
  "sixteen",
  "seventeen",
  "eighteen",
  "nineteen",
];
const EN_TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
function readUnder1000(n: number): string {
  if (n === 0) return "";
  const out: string[] = [];
  if (n >= 100) {
    out.push(`${EN_ONES[Math.floor(n / 100)]} hundred`);
    n %= 100;
    if (n > 0) out.push("and");
  }
  if (n >= 20) {
    out.push(EN_TENS[Math.floor(n / 10)]);
    if (n % 10 > 0) out.push(EN_ONES[n % 10]);
  } else if (n > 0) {
    out.push(EN_ONES[n]);
  }
  return out.join(" ");
}
function numberToEnglishWords(amount: number): string {
  const n = Math.round(Math.abs(amount));
  if (n === 0) return "Zero VND";
  const billions = Math.floor(n / 1_000_000_000);
  const millions = Math.floor((n % 1_000_000_000) / 1_000_000);
  const thousands = Math.floor((n % 1_000_000) / 1_000);
  const remainder = n % 1_000;
  const parts: string[] = [];
  if (billions) parts.push(`${readUnder1000(billions)} billion`);
  if (millions) parts.push(`${readUnder1000(millions)} million`);
  if (thousands) parts.push(`${readUnder1000(thousands)} thousand`);
  if (remainder) parts.push(readUnder1000(remainder));
  const phrase = parts.join(" ").replace(/\s+/g, " ").trim();
  return `${phrase.charAt(0).toUpperCase()}${phrase.slice(1)} VND`;
}

/** Ký tự điều khiển lẫn vào khi dán từ Excel, Word làm hỏng tệp .docx. */
function printableText(value?: string): string {
  // eslint-disable-next-line no-control-regex
  return (value ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, " ");
}

// =============================================
// Build template data from a contract row
// =============================================

export interface OwnerInfo {
  name?: string | null;
  phone?: string | null;
  birthday?: string | null;
  id_number?: string | null;
  id_issue_place?: string | null;
  id_issue_date?: string | null;
}

export type ContractTemplateSource = Pick<ContractWithRelations,
  'contract_number' | 'signed_date' | 'start_date' | 'end_date' | 'start_billing_date' |
  'rent_price' | 'total_deposit' | 'payment_cycle' | 'discounts' | 'notes' |
  'initial_electricity_reading' | 'initial_water_reading' | 'actual_end_date' |
  'room' | 'contract_customers'> & {
    // Draft snapshots can still use legacy service labels such as ELECTRIC and WATER.
    contract_services?: Array<Omit<TemplateService, 'service'> & {
      service?: (Omit<NonNullable<TemplateService['service']>, 'type' | 'pricing_type'> & { type: string; pricing_type: string | null }) | null;
    }>;
  };
type TemplateService = NonNullable<ContractWithRelations['contract_services']>[number];

export interface BuildContractDataInput {
  contract: ContractTemplateSource;
  /** Customer-only projection from the scoped read API or draft snapshot. */
  rentSupport?: SupportCustomerSchedule;
  /** Owner profile fed in by the page (typically derived from auth + profile). */
  owner?: OwnerInfo;
  /** Vehicles linked to the contract's tenants (optional, defaults to []). */
  vehicles?: Array<{
    name?: string;
    license_plate?: string;
    type?: string;
    color?: string;
    brand?: string;
    model?: string;
    owner_name?: string;
  }>;
  /** Danh sách tài sản bàn giao của hợp đồng (assetLinesForPrint). */
  assets?: Array<{ name?: string; quantity?: number; unit?: string; condition?: string }>;
}

export function buildContractTemplateData({
  contract,
  owner,
  vehicles = [],
  assets = [],
  rentSupport,
}: BuildContractDataInput): ContractTemplateData {
  const room = contract.room;
  const building = room?.building;

  // Pick representative customer (first one flagged, else first in list).
  const repLink =
    contract.contract_customers?.find((cc) => cc.is_representative) ??
    contract.contract_customers?.[0];
  const rep = repLink?.customer as
    | (typeof repLink extends { customer?: infer C } ? C : never)
    | undefined;

  // Useful derived monetary values.
  const rent = contract.rent_price ?? 0;
  const deposit = contract.total_deposit ?? 0;
  const cycleMonths = paymentCycleMonths(contract.payment_cycle);
  const depositMonths =
    rent > 0 ? Math.round((deposit / rent) * 100) / 100 : 0;
  const support = rentSupport ? supportCustomerScheduleSchema.parse({ version: rentSupport.version, start_billing_month: rentSupport.start_billing_month, segments: rentSupport.segments }) : null;
  const supportMonths = support ? buildCustomerSupportMonths(support) : [];
  const uniform = support && new Set(support.segments.map(segment => segment.monthly_amount)).size === 1;
  const promoMonths = support ? supportMonths.length : contractDiscountFields(contract.discounts).months ?? 0;
  const promoPerMonth = support ? uniform ? Number(support.segments[0].monthly_amount) : null : contractDiscountFields(contract.discounts).amount_per_month ?? 0;

  // Cast rep to a richer shape — the joined select returns more than the
  // narrow `{full_name, phone, id_number}` declared on ContractCustomer.
  const r = (rep ?? {}) as Record<string, unknown>;
  const repStr = (k: string): string => {
    const v = r[k];
    return typeof v === "string" ? v : v == null ? "" : String(v);
  };

  // Compute tenants list (not just rep) for the {#TENANTS_TABLE} loop.
  const tenants: Array<Record<string, Scalar>> =
    (contract.contract_customers ?? []).map((cc, idx) => {
      const c = (cc.customer ?? {}) as Record<string, unknown>;
      const get = (k: string) => {
        const v = c[k];
        return typeof v === "string" ? v : v == null ? "" : String(v);
      };
      const birthday = fmtDate(get("date_of_birth") || null);
      const idNumber = get("id_number");
      const issueDate = fmtDate(get("id_issue_date") || null);
      const issuePlace = get("id_issue_place");
      const currentAddress = joinAddress([
        get("detailed_address"),
        get("ward"),
        get("district"),
        get("province"),
      ]);
      const permanentAddress =
        get("permanent_address") ||
        currentAddress;
      return {
        index: idx + 1,
        name: get("full_name"),
        tenantName: get("full_name"),
        phone: get("phone"),
        email: get("email"),
        id_number: idNumber,
        idNumber,
        birthday,
        BIRTHDAY: birthday,
        date_of_birth: birthday,
        gender: genderLabel(get("gender") || null),
        issueDate,
        id_issue_date: issueDate,
        issuePlace,
        id_issue_place: issuePlace,
        address: currentAddress,
        currentAddress,
        current_address: currentAddress,
        permanent_address: permanentAddress,
        permanentAddress,
        fullAddress: permanentAddress,
        is_representative: cc.is_representative ? "x" : "",
      };
    });

  // Service rows for the {#FEES_TABLE} / {#fees} loops.
  const fees: Array<Record<string, Scalar>> =
    (contract.contract_services ?? []).map((cs, idx) => ({
      index: idx + 1,
      name: cs.service?.name ?? "",
      unit: cs.service?.unit ?? "",
      pricing_type: cs.service?.pricing_type ?? "",
      unit_price: formatCurrencyVND(cs.unit_price ?? 0),
      initial_reading: cs.initial_reading ?? 0,
    }));

  // Compute initial electricity / water reading from contract_services if
  // the metered services are present, otherwise fall back to the column.
  const elecReading = contract.contract_services?.find(
    (cs) =>
      cs.service?.type === "ELECTRIC" ||
      /điện|electric/i.test(cs.service?.name ?? ""),
  )?.initial_reading;
  const waterReading = contract.contract_services?.find(
    (cs) =>
      cs.service?.type === "WATER" || /nước|water/i.test(cs.service?.name ?? ""),
  )?.initial_reading;

  // First period end date — derived from start_billing_date + cycle.
  const billingDate = contract.start_billing_date
    ? parseISO(contract.start_billing_date)
    : null;
  const firstPeriodEnd =
    billingDate && isValid(billingDate)
      ? addDays(addMonths(billingDate, cycleMonths), -1)
      : null;

  // 30 days before contract end.
  const endDate = contract.end_date ? parseISO(contract.end_date) : null;
  const before30 = endDate && isValid(endDate) ? addDays(endDate, -30) : null;

  return {
    // ===== Thông tin hợp đồng =====
    CONTRACT_NUMBER: contract.contract_number ?? "",
    SIGN_DATE: fmtDate(contract.signed_date),
    SIGN_DAY: dayOf(contract.signed_date),
    SIGN_MONTH: monthOf(contract.signed_date),
    SIGN_YEAR: yearOf(contract.signed_date),
    BILLING_DATE: fmtDate(contract.start_billing_date),
    START_DATE: fmtDate(contract.start_date),
    END_DATE: fmtDate(contract.end_date),
    CONTRACT_MONTH: (() => {
      const s = contract.start_date ? parseISO(contract.start_date) : null;
      const e = contract.end_date ? parseISO(contract.end_date) : null;
      if (!s || !e || !isValid(s) || !isValid(e)) return "";
      const months =
        (e.getFullYear() - s.getFullYear()) * 12 +
        (e.getMonth() - s.getMonth());
      return String(Math.max(0, months));
    })(),
    CODE: contract.contract_number ?? "",
    NOTE: contract.notes ?? "",
    END_DATE_BEFORE_30_DAYS: before30 ? format(before30, "dd/MM/yyyy") : "",
    END_DAY: dayOf(contract.end_date),
    END_MONTH: monthOf(contract.end_date),
    END_YEAR: yearOf(contract.end_date),

    // ===== Tòa nhà & Phòng =====
    APARTMENT_NAME: building?.name ?? "",
    APARTMENT_ADDRESS: (() => {
      const b = (building ?? {}) as Record<string, unknown>;
      const direct =
        (b.address as string | undefined) ||
        (b.full_address as string | undefined);
      if (direct && String(direct).trim()) return String(direct);
      return joinAddress([
        b.street_address as string | undefined,
        b.ward as string | undefined,
        b.district as string | undefined,
        b.province as string | undefined,
      ]);
    })(),
    LOCATION_NAME:
      ((building as Record<string, unknown> | undefined)?.location_name as string) ??
      "",
    ROOM_NAME: room?.name ?? "",
    ROOM_SIZE: ((room as Record<string, unknown> | undefined)?.area_sqm as number) ?? "",
    MAX_TENANTS: ((room as Record<string, unknown> | undefined)?.max_tenants as number) ?? "",
    FLOOR_NAME: ((room as Record<string, unknown> | undefined)?.floor_name as string) ?? "",

    // ===== Giá thuê & Thanh toán =====
    RENT_PRICE: formatCurrencyVND(rent),
    RENT_PRICE_TEXT: numberToVietnameseWords(rent),
    RENT_PRICE_TEXT_EN: numberToEnglishWords(rent),
    RENT_PRICE_PER_SQUARE: (() => {
      const sqm = (room as Record<string, unknown> | undefined)?.area_sqm as
        | number
        | undefined;
      if (!sqm || sqm <= 0) return "";
      return formatCurrencyVND(rent / sqm);
    })(),
    RENT_PRICE_TWO_MONTHS: formatCurrencyVND(rent * 2),
    RENT_PRICE_THREE_MONTHS: formatCurrencyVND(rent * 3),
    RENT_PRICE_PER_YEAR: formatCurrencyVND(rent * 12),
    RENT_PRICE_TWO_MONTH_TEXT: numberToVietnameseWords(rent * 2),
    RENT_PRICE_THREE_MONTH_TEXT: numberToVietnameseWords(rent * 3),
    RENT_PRICE_PER_YEAR_TEXT: numberToVietnameseWords(rent * 12),
    RENT_PRICE_PER_MONTH_INCREASE_10_PERCENT: formatCurrencyVND(rent * 1.1),
    RENT_PRICE_PER_MONTH_INCREASE_15_PERCENT: formatCurrencyVND(rent * 1.15),
    RENT_PRICE_PER_YEAR_INCREASE_10_PERCENT: formatCurrencyVND(rent * 12 * 1.1),
    RENT_PRICE_PER_YEAR_INCREASE_15_PERCENT: formatCurrencyVND(
      rent * 12 * 1.15,
    ),
    RENT_PRICE_2_YEAR: formatCurrencyVND(rent * 24),
    RENT_PRICE_2_YEAR_INCREASE_10_PERCENT: formatCurrencyVND(rent * 24 * 1.1),
    CONTRACT_PAYMENT_DAY: dayOf(contract.start_billing_date),
    PAYMENT_PERIOD: cycleMonths,
    PAYMENT_PERIOD_AND_DEPOSIT: `${cycleMonths} tháng / cọc ${depositMonths} tháng`,
    FIRST_PERIOD_END_DATE: firstPeriodEnd
      ? format(firstPeriodEnd, "dd/MM/yyyy")
      : "",

    // ===== Tiền cọc & Khuyến mãi =====
    DEPOSIT: formatCurrencyVND(deposit),
    DEPOSIT_TEXT: numberToVietnameseWords(deposit),
    DEPOSIT_TEXT_EN: numberToEnglishWords(deposit),
    DEPOSIT_MONTH: depositMonths || "",
    DEPOSIT_MONTH_TEXT:
      depositMonths > 0 ? numberToVietnameseWords(depositMonths) : "",
    DEPOSIT_DATE: fmtDate(contract.signed_date),
    DEPOSIT_NOTE: contract.notes ?? "",
    PROMOTION_MONTH: promoMonths,
    PROMOTION_PRICE_PER_MONTH: promoPerMonth === null ? 'xem lịch hỗ trợ tiền thuê' : formatCurrencyVND(promoPerMonth),
    RENT_SUPPORT_SCHEDULE: supportMonths.map(month => `${month.billing_month.slice(5)}/${month.billing_month.slice(0, 4)}: ${formatCurrencyVND(Number(month.agreed_amount))}đ`).join('\n'),
    RENT_SUPPORT_TOTAL: support ? `${formatCurrencyVND(Number(sumCustomerSupportCommitment(support)))}đ` : '',

    // ===== Khách thuê (representative) =====
    REPRESENT_CODE: repStr("id"),
    REPRESENT_NAME: repStr("full_name"),
    REPRESENT_GENDER: genderLabel(repStr("gender") || null),
    REPRESENT_BIRTHDAY: fmtDate(repStr("date_of_birth") || null),
    REPRESENT_PHONE_NUMBER: repStr("phone"),
    REPRESENT_EMAIL: repStr("email"),
    REPRESENT_ID_NUMBER: repStr("id_number"),
    REPRESENT_PLACE_OF_ISSUE: repStr("id_issue_place"),
    REPRESENT_ID_NUMBER_DATE: fmtDate(repStr("id_issue_date") || null),
    REPRESENT_ADDRESS:
      repStr("permanent_address") ||
      joinAddress([
        repStr("detailed_address"),
        repStr("ward"),
        repStr("district"),
        repStr("province"),
      ]),
    REPRESENT_CURRENT_ADDRESS:
      repStr("current_residence") ||
      joinAddress([
        repStr("detailed_address"),
        repStr("ward"),
        repStr("district"),
        repStr("province"),
      ]),
    REPRESENT_WORKPLACE: repStr("workplace"),
    REPRESENT_CONTACT_NAME: repStr("contact_person"),
    REPRESENT_CONTACT_PHONE: repStr("contact_person_phone"),
    REPRESENT_COUNTRY: r["is_foreign"] ? "Nước ngoài" : "Việt Nam",
    REPRESENT_PASSPORT_NUMBER: repStr("passport_number"),
    REPRESENT_PASSPORT_DUE_DATE: fmtDate(repStr("passport_due_date") || null),
    REPRESENT_BUSINESS_DOMAIN: repStr("occupation"),
    REPRESENT_ACCOUNT_NUMBER: repStr("bank_account_number"),
    REPRESENT_BANK_NAME: repStr("bank_name"),
    REPRESENT_CONSULTANT_NAME: repStr("advisor"),
    REPRESENT_CONSULTANT_PHONE: repStr("advisor_phone"),

    // ===== Chủ nhà =====
    CHU_HOP_DONG: owner?.name ?? "",
    OWNER_NAME: owner?.name ?? "",
    OWNER_PHONE: owner?.phone ?? "",
    OWNER_BIRTHDAY: fmtDate(owner?.birthday ?? null),
    OWNER_ID_NUMBER: owner?.id_number ?? "",
    OWNER_PLACE_OF_ISSUE: owner?.id_issue_place ?? "",
    OWNER_ID_NUMBER_DATE: fmtDate(owner?.id_issue_date ?? null),

    // ===== Thống kê & Dịch vụ =====
    NUMBER_TENANTS: tenants.length,
    TOTAL_TENANTS: tenants.length,
    NUMBER_VEHICLES: vehicles.length,
    TOTAL_VEHICLES: vehicles.length,
    FINGER_PRINT_CODE: repStr("fingerprint_code"),
    ELECTRIC_NUMBER:
      elecReading != null
        ? elecReading
        : contract.initial_electricity_reading ?? "",
    WATER_NUMBER:
      waterReading != null
        ? waterReading
        : contract.initial_water_reading ?? "",

    // ===== Thanh lý =====
    LIQUID_DATE: fmtDate(contract.actual_end_date),
    LIQUID_DAY: dayOf(contract.actual_end_date),
    LIQUID_MONTH: monthOf(contract.actual_end_date),
    LIQUID_YEAR: yearOf(contract.actual_end_date),

    // ===== Bảng dữ liệu (loops) =====
    TENANTS_TABLE: tenants,
    // Lưu cùng dữ liệu nháp để khi ký vẫn dùng đúng bố cục khách đã xem.
    ASSET_TABLE_LAYOUT: 'article4',
    ASSETS_TABLE: assets.map((a, idx) => ({
      index: idx + 1,
      name: printableText(a.name),
      quantity: a.quantity ?? "",
      unit: printableText(a.unit),
      condition: printableText(a.condition),
    })),
    FEES_TABLE: fees,
    VEHICLES_TABLE: vehicles.map((v, idx) => ({
      index: idx + 1,
      name: v.name ?? "",
      license_plate: v.license_plate ?? "",
      licensePlate: v.license_plate ?? "",
      type: v.type ?? "",
      vehicleType: v.type ?? "",
      color: v.color ?? "",
      brand: v.brand ?? "",
      model: v.model ?? "",
      owner_name: v.owner_name ?? "",
      ownerName: v.owner_name ?? "",
      tenantName: v.owner_name ?? "",
    })),
    fees,
  };
}

// =============================================
// Render docx with docxtemplater
// =============================================

/**
 * Extract storage object path from a Supabase Storage URL.
 *  ".../object/public/document-templates/<user>/<file>" → "<user>/<file>"
 *  ".../object/sign/document-templates/<user>/<file>"  → "<user>/<file>"
 *  Returns null if the URL doesn't match.
 */
function extractStoragePath(url: string): string | null {
  const m = url.match(
    new RegExp(`/object/(?:public|sign|authenticated)/${TEMPLATE_BUCKET}/(.+?)(?:\\?|$)`),
  );
  return m ? decodeURIComponent(m[1]) : null;
}

/**
 * Fetch a .docx template from Supabase Storage (the bucket is private, so
 * we go through the SDK with the user session instead of a raw fetch on
 * the public URL).
 */
export async function fetchTemplateBuffer(templateUrl: string): Promise<ArrayBuffer> {
  const path = extractStoragePath(templateUrl);
  if (path) {
    const { data, error } = await supabase.storage
      .from(TEMPLATE_BUCKET)
      .download(path);
    if (error || !data) {
      throw new Error(`Không thể tải mẫu: ${error?.message ?? "unknown"}`);
    }
    return await data.arrayBuffer();
  }
  // Fall back to direct fetch (e.g. signed URL handed in directly).
  const res = await fetch(templateUrl);
  if (!res.ok) throw new Error(`Không thể tải mẫu (${res.status})`);
  return await res.arrayBuffer();
}

/**
 * Fetch a .docx template, replace placeholders, return a Blob.
 */
export async function renderContractDocx(
  templateUrl: string,
  data: ContractTemplateData,
): Promise<Blob> {
  const buffer = await fetchTemplateBuffer(templateUrl);
  return renderContractDocxBuffer(buffer, data);
}

// Phụ lục tự chèn cho mẫu công ty chưa có mã tương ứng.
const escapeXml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// Độ rộng tính theo 1/50 phần trăm bề ngang chữ của mẫu, tổng 5000.
const LEGACY_ASSET_COLUMNS = [
  { key: 'index', title: 'STT', width: 400, align: 'center' },
  { key: 'name', title: 'Tài sản', width: 1800, align: 'left' },
  { key: 'quantity', title: 'Số lượng', width: 700, align: 'center' },
  { key: 'unit', title: 'Đơn vị', width: 600, align: 'center' },
  { key: 'condition', title: 'Tình trạng', width: 1500, align: 'left' },
];
const ASSET_COLUMNS = LEGACY_ASSET_COLUMNS.filter(column => column.key !== 'unit')
  .map(column => column.key === 'condition' ? { ...column, width: 2100 } : column);

/** «Danh mục tài sản bàn giao» ở trang mới. Ô bảng tự đặt giãn dòng, thụt lề và canh lề để không ăn theo kiểu chữ thân mẫu. */
function assetAppendix(assets: Array<Record<string, Scalar>>, columns: typeof ASSET_COLUMNS): string {
  const row = (cells: Record<string, Scalar>, header = false) => `<w:tr><w:trPr><w:cantSplit/>${header ? '<w:tblHeader/>' : ''}</w:trPr>${columns.map(column =>
    `<w:tc><w:tcPr><w:tcW w:w="${column.width}" w:type="pct"/><w:vAlign w:val="center"/></w:tcPr><w:p><w:pPr><w:spacing w:before="40" w:after="40" w:line="240" w:lineRule="auto"/><w:ind w:left="0" w:right="0" w:firstLine="0"/><w:jc w:val="${header ? 'center' : column.align}"/></w:pPr><w:r><w:rPr>${header ? '<w:b/>' : ''}<w:sz w:val="22"/></w:rPr><w:t xml:space="preserve">${escapeXml(String(cells[column.key] ?? ''))}</w:t></w:r></w:p></w:tc>`).join('')}</w:tr>`;
  const borders = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(side => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="auto"/>`).join('');
  return '<w:p><w:pPr><w:keepNext/><w:pageBreakBefore/><w:spacing w:before="0" w:after="160"/><w:ind w:left="0" w:right="0" w:firstLine="0"/><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:b/><w:sz w:val="26"/></w:rPr><w:t>Danh mục tài sản bàn giao</w:t></w:r></w:p>'
    + `<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/><w:tblBorders>${borders}</w:tblBorders><w:tblLayout w:type="fixed"/><w:tblCellMar><w:left w:w="108" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr>`
    + `<w:tblGrid>${columns.map(column => `<w:gridCol w:w="${column.width * 1.8}"/>`).join('')}</w:tblGrid>`
    + row(Object.fromEntries(columns.map(column => [column.key, column.title])), true) + assets.map(asset => row(asset)).join('')
    // Word cần một đoạn văn sau bảng cuối; để thấp nhất cho khỏi đẻ thêm trang trắng.
    + '</w:tbl><w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="20" w:lineRule="exact"/></w:pPr></w:p>';
}

/** Render exact template bytes; draft exports store these bytes alongside the output. */
export async function renderContractDocxBuffer(buffer: ArrayBuffer, data: ContractTemplateData): Promise<Blob> {
  const [{ default: Docxtemplater }, { default: PizZip }] =
    await Promise.all([
      getDocxtemplater(),
      getPizZip(),
    ]);

  const zip = new PizZip(buffer);
  // Word may split a placeholder across multiple w:t runs. Inspect joined
  // text per part before rendering, never only the raw XML substring.
  const templateTexts = Object.keys(zip.files).filter(path => /^word\/.*\.xml$/.test(path)).map(path => {
    const xml = zip.file(path)?.asText() ?? '';
    return [...xml.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)].map(match => match[1]).join('');
  });
  const hasScheduleCode = templateTexts.some(text => text.includes('{RENT_SUPPORT_SCHEDULE}'));
  // docxtemplater còn nhận vòng lặp dạng {-w:tr ASSETS_TABLE}.
  const hasAssetsLoop = templateTexts.some(text => /\{(?:#|-\S+\s)ASSETS_TABLE\}/.test(text));
  const doc = new Docxtemplater(zip, {
    paragraphLoop: true,
    linebreaks: true,
    // Empty / unknown placeholders → empty string instead of throwing.
    nullGetter: () => "",
  });

  doc.render(data);

  let appendix = '';
  if (data.RENT_SUPPORT_SCHEDULE && !hasScheduleCode) {
    const paragraph = (text: string, bold = false) => `<w:p><w:pPr><w:spacing w:after="80"/><w:keepLines/></w:pPr><w:r><w:rPr>${bold ? '<w:b/>' : ''}<w:sz w:val="22"/></w:rPr><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:p>`;
    appendix += paragraph('Lịch hỗ trợ tiền thuê', true) + String(data.RENT_SUPPORT_SCHEDULE).split('\n').map(text => paragraph(text)).join('') + paragraph(`Tổng hỗ trợ: ${String(data.RENT_SUPPORT_TOTAL)}`, true);
  }
  const assets = !hasAssetsLoop && Array.isArray(data.ASSETS_TABLE) ? data.ASSETS_TABLE : [];
  if (appendix || assets.length) {
    const output = doc.getZip();
    // Word trên web lưu thân tài liệu ở word/document2.xml.
    const documentPath: string = doc.textTarget ?? 'word/document.xml';
    let xml: string = output.file(documentPath)?.asText() ?? '';
    if (!xml) throw new Error('Tài liệu: Mẫu không có nội dung DOCX hợp lệ.');
    if (assets.length) {
      // Dữ liệu đã đóng băng trước khi đổi mẫu phải tái tạo được bản cũ.
      if (data.ASSET_TABLE_LAYOUT === 'article4') {
        const document: Document = Docxtemplater.DocUtils.str2xml(xml);
        if (fillHandoverTable(document, assets)) xml = Docxtemplater.DocUtils.xml2str(document);
        else appendix += assetAppendix(assets, ASSET_COLUMNS);
      } else appendix += assetAppendix(assets, LEGACY_ASSET_COLUMNS);
    }
    if (appendix) xml = appendBeforeSection(xml, appendix);
    output.file(documentPath, xml);
  }

  return doc.getZip().generate({
    type: "blob",
    mimeType:
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    compression: "DEFLATE",
  });
}

function appendBeforeSection(xml: string, appendix: string): string {
  // Insert before the final body-level section properties, preserving the
  // stored template and every existing paragraph/section's formatting.
  // Section history can itself contain sectPr. Track parents rather than
  // choosing the last textual match, which would insert inside that history.
  const parents: string[] = [];
  let section = -1;
  let bodyEnd = -1;
  const tags = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<\/?([A-Za-z_][\w:.-]*)\b(?:"[^"]*"|'[^']*'|[^'">])*>/g;
  for (const match of xml.matchAll(tags)) {
    const name = match[1];
    if (!name) continue; // Comments, CDATA and processing instructions.
    if (match[0].startsWith('</')) {
      if (name === 'w:body') bodyEnd = match.index;
      parents.pop();
    } else {
      if (name === 'w:sectPr' && parents[parents.length - 1] === 'w:body') section = match.index;
      if (!match[0].endsWith('/>')) parents.push(name);
    }
  }
  const at = section >= 0 ? section : bodyEnd;
  if (at < 0) throw new Error('Tài liệu: Mẫu không có nội dung DOCX hợp lệ.');
  return xml.slice(0, at) + appendix + xml.slice(at);
}

/**
 * Trigger a download of a .docx Blob in the browser.
 */
export function downloadDocxBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName.endsWith(".docx") ? fileName : `${fileName}.docx`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
