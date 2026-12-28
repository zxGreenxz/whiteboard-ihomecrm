import type { ContractDebt, DebtByMonth } from '@/lib/contractCollection';
import { readContractDebts } from '@/lib/contractCollectionRpc';
import { financialReadNumber, financialReadRows } from '@/lib/financialReadValidation';
import { classifyDbError } from '@/lib/contracts/errors';
import { InvoicePartialError, invoiceFailureMessage } from '@/lib/invoiceFeedback';
import { voucherOutcomeUnknown } from '@/lib/voucherFeedback';
import { beforeWrite, NotSentError } from '@/lib/beforeWrite';
import { invoiceCreditLimitError } from '@/lib/customerCreditRpc';
import { FinancialWorkflowError } from '@/lib/financialWorkflowError';
// Data layer cho ExcelInvoiceDialog (Phase 9C) — fetch + submit orchestration.
// Transform thuần nằm ở src/lib/excelInvoiceRows.ts (có characterization test).
//
// CHỦ Ý không dùng useQuery cho nguồn dữ liệu lập hoá đơn: dialog load theo
// nút "Tải dữ liệu" và số liệu TIỀN phải tươi tại thời điểm bấm (cache stale
// của React Query có thể cho chỉ số điện/nợ cũ đã lỗi thời). Giữ ngữ nghĩa
// fetch-tươi-mỗi-lần-bấm y như bản inline cũ.
import { supabase } from "@/integrations/supabase/client";
import type { Tables } from "@/integrations/supabase/types";
import { fetchAllRows } from "@/lib/supabaseFetchAll";
import { useRef } from 'react';
import { getSessionUser } from "@/lib/authSession";
import { useCreateInvoice } from "@/hooks/useInvoices";
import { useOrganization } from "@/contexts/OrganizationContext";
import { withOrg } from "@/lib/orgPayload";
import { computePreviousDebt } from "@/lib/invoiceHelpers";
import {
  buildCreditByContract,
  buildInvoiceCountByContract,
  buildLastReadingByMeter,
  buildPreviousDebtByContract,
  buildInvoiceFormData,
  dedupeContractsByRoom,
  type ExcelRowData,
  type RawContract,
  type RawOldInvoice,
  type SubmitContext,
} from "@/lib/excelInvoiceRows";
import type { PreviousDebtSource } from "@/types/invoice";
import { readInvoiceRentSupportPlan, readSavedInvoiceSupportRequest } from '@/lib/invoiceRentSupport';
import { meterInvoiceRequestId, readSavedMeterInvoiceRequest, resolveMeterBilling, type MeterBillingSource } from '@/lib/meter-capture/service';

export interface ExcelInvoiceSource {
  billingSourcesByContract?: Map<string, MeterBillingSource[]>;
  /** HĐ ACTIVE của toà, đã gom 1 phòng 1 HĐ (giữ HĐ mới nhất). */
  contracts: RawContract[];
  /** Tên các phòng có >1 HĐ ACTIVE (dữ liệu lỗi — cần thanh lý HĐ cũ). */
  dupRoomNames: string[];
  meterByRoom: Map<string, string>;
  lastReading: Map<string, number>;
  creditByContract: Map<string, number>;
  invoiceCountByContract: Map<string, number>;
  previousDebtByContract: Map<string, { total: number; sources: PreviousDebtSource[] }>;
  priorRows?: ContractDebt[];
  depositNotices?: Map<string, DebtByMonth[]>;
}

/** Tải 5 nguồn dữ liệu lập hoá đơn cho 1 toà (thứ tự query giữ như bản cũ). */
export async function fetchExcelInvoiceSource(buildingId: string, period?: { month: string; readingDate: string }): Promise<ExcelInvoiceSource> {
  // 1) Active contracts (lọc theo building qua room → building).
  const { data: contracts, error: e1 } = await supabase
    .from("contracts")
    .select(
      `id, organization_id, rent_price, room_id, status, total_deposit, deposit_paid, deposit_remaining, discounts, start_date, expected_move_out_date, created_at,
       room:rooms!contracts_room_id_fkey (id, name, building_id),
       contract_customers!contract_customers_contract_id_fkey (id),
       contract_services (
         service_id, unit_price,
         service:services!contract_services_service_id_fkey (name, pricing_type, fee_type)
       )`,
    )
    .in("status", ["ACTIVE"])
    .is("deleted_at", null);
  if (e1) throw e1;
  const buildingContractsRaw = (financialReadRows(contracts) as unknown as RawContract[]).filter(
    (c) => c.room?.building_id === buildingId,
  );
  const { contracts: buildingContracts, dupRoomNames } =
    dedupeContractsByRoom(buildingContractsRaw);
  for (const contract of buildingContracts) {
    if (contract.discounts?.version !== 2) continue;
    if (!contract.organization_id) throw new Error('Hợp đồng thiếu tổ chức.');
    const plan = await readInvoiceRentSupportPlan(contract.organization_id, contract.id);
    if (!plan) throw new Error('Chưa có lịch hỗ trợ hợp lệ.');
    contract.rent_support = plan;
  }

  // 2) Đồng hồ điện của toà.
  const { data: meters, error: e2 } = await supabase
    .from("meters")
    .select("id, room_id, meter_type, initial_reading")
    .eq("building_id", buildingId)
    .eq("meter_type", "ELECTRICITY")
    .is("deleted_at", null);
  if (e2) throw e2;
  const meterByRoom = new Map<string, string>();
  const buildingMeters = financialReadRows(meters);
  buildingMeters.forEach((m) => {
    if (m.room_id) meterByRoom.set(m.room_id, m.id);
  });

  // 3) Chỉ số APPROVED mới nhất per meter — số đầu của đồng hồ ghi tay, kể cả khi có kỳ
  //    (resolver chỉ thay số đầu cho đồng hồ có chứng cứ ảnh/QR, xem isCaptureBackedSource).
  const meterIds = buildingMeters.map((m) => m.id);
  let lastReading = new Map<string, number>();
  if (meterIds.length > 0) {
    // Đồng hồ ít ghi có thể chỉ xuất hiện ở trang sau. Phải đọc đủ trước khi dùng số lắp đặt.
    type ApprovedReading = Pick<Tables<"meter_readings">, "id" | "meter_id" | "current_reading" | "reading_date" | "created_at">;
    const readings = await fetchAllRows<ApprovedReading>((from, to) => supabase
      .from("meter_readings")
      .select("id, meter_id, current_reading, reading_date, created_at")
      .in("meter_id", meterIds)
      .eq("status", "APPROVED")
      .is("deleted_at", null)
      .order("reading_date", { ascending: false })
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .range(from, to), { label: "ExcelInvoice.meter_readings" });
    lastReading = buildLastReadingByMeter(financialReadRows(readings));
    // Chỉ dùng số lắp đặt khi chưa có lượt ghi đã duyệt, kể cả khi số đã duyệt bằng 0.
    for (const meter of buildingMeters) {
      if (!lastReading.has(meter.id) && meter.initial_reading != null) {
        lastReading.set(meter.id, financialReadNumber(meter.initial_reading));
      }
    }
  }

  const contractIds = buildingContracts.map((c) => c.id);
  const billingSourcesByContract = period ? new Map<string, MeterBillingSource[]>() : undefined;
  if (period && billingSourcesByContract) {
    for (let offset = 0; offset < buildingContracts.length; offset += 6) {
      await Promise.all(buildingContracts.slice(offset, offset + 6).map(async contract => {
        if (!contract.organization_id) throw new Error('Hợp đồng thiếu tổ chức.');
        let sources: MeterBillingSource[] | undefined;
        try {
          sources = await resolveMeterBilling(contract.organization_id, { contractId: contract.id, month: period.month, readingDate: period.readingDate, purpose: 'MONTHLY' });
        } catch (cause) {
          // Chụp đồng hồ là bổ trợ: thiếu quyền vẫn báo; lỗi khác của resolver (vd HĐ ACTIVE đã quá end_date
          // ⇒ 22023, edge không phản hồi) thì dòng đó nhập tay như trước 23/10, không chặn cả toà.
          // Đồng hồ đăng ký QR vẫn bị trigger DB chặn ghi chỉ số tay.
          if (classifyDbError(cause) === 'permission') throw cause;
        }
        if (sources) billingSourcesByContract.set(contract.id, sources);
      }));
    }
  }

  // 4) Credit (excess_amounts) per contract.
  let creditByContract = new Map<string, number>();
  if (contractIds.length > 0) {
    const { data: credits, error: e4 } = await supabase
      .from("excess_amounts")
      .select("contract_id, amount, source_invoice:invoices!source_invoice_id(deleted_at)")
      .in("contract_id", contractIds);
    if (e4) throw e4;
    creditByContract = buildCreditByContract(financialReadRows(credits) as never);
  }

  // 5b) Đếm HĐ đã có per contract → slot khuyến mãi.
  let invoiceCountByContract = new Map<string, number>();
  if (contractIds.length > 0) {
    const { data: allInvoices, error: e5 } = await supabase
      .from("invoices")
      .select("id, contract_id")
      .in("contract_id", contractIds)
      .is("deleted_at", null)
      .neq("status", "CANCELLED");
    if (e5) throw e5;
    invoiceCountByContract = buildInvoiceCountByContract(financialReadRows(allInvoices) as never);
  }

  // 5) Nợ cũ per contract (carry-over 2 pass — logic trong lib).
  let previousDebtByContract = new Map<string, { total: number; sources: PreviousDebtSource[] }>();
  const priorRows = await readContractDebts(buildingContracts[0]?.organization_id, contractIds);
  const depositNotices = new Map<string, DebtByMonth[]>();
  if (!priorRows && contractIds.length > 0) {
    const { data: oldInvoices, error: e6 } = await supabase
      .from("invoices")
      .select(`
        id, invoice_number, billing_month, total_amount, paid_amount, contract_id, status, notes,
        previous_debt, previous_debt_sources,
        room:rooms!invoices_room_id_fkey (id, name),
        building:buildings!invoices_building_id_fkey (id, name),
        invoice_items (id, type, description, amount, accounting_class)
      `)
      .in("contract_id", contractIds)
      .in("status", ["APPROVED", "PARTIAL_PAID", "OVERDUE"])
      .is("deleted_at", null);
    if (e6) throw e6;
    previousDebtByContract = buildPreviousDebtByContract(
      financialReadRows(oldInvoices) as unknown as RawOldInvoice[],
      depositNotices,
    );
  }

  return {
    billingSourcesByContract,
    contracts: buildingContracts,
    dupRoomNames,
    meterByRoom,
    lastReading,
    creditByContract,
    invoiceCountByContract,
    previousDebtByContract,
    priorRows, depositNotices,
  };
}

/** Re-fetch nợ cũ cho 1 contract (nút ↻ trên dòng). */
export async function fetchPreviousDebtForContract(contractId: string) {
  return computePreviousDebt(contractId);
}

export interface SubmitExcelResult {
  ok: number;
  fail: number;
  /** Phòng đã tạo hoá đơn nhưng KHÔNG lưu được chỉ số điện. */
  readingFails: string[];
  rows: Array<{contractId:string;roomName:string;invoiceId?:string;readingSaved:boolean;error?:string;outcomeUnknown?:boolean;supportRecoveryPending?:boolean}>;
  errors: Array<{ contractId: string; message: string }>;
  recovered: Array<{ contractId: string; billingMonth: string; invoiceNumber: string; matchesCurrentIntent: boolean }>;
}

/**
 * Submit hàng loạt: per phòng (1) chốt chỉ số điện nếu có nhập, (2) tạo hoá
 * đơn qua useCreateInvoice (giữ nguyên invalidation). THỨ TỰ + hành vi lỗi giữ
 * y bản cũ: lỗi lưu chỉ số KHÔNG chặn tạo hoá đơn nhưng phải báo; lỗi tạo hoá
 * đơn 1 phòng không dừng các phòng sau (rủi ro atomicity đã ghi RISK-REGISTER,
 * đổi sang RPC transaction là phase riêng — KHÔNG làm ở Phase 9).
 */
export function useSubmitExcelInvoices() {
  const createInvoice = useCreateInvoice({silent:true});
  const { selectedOrganizationId } = useOrganization();
  const intents = useRef(new Map<string, { fingerprint: string; requestId: string; organizationId: string; billingMonth: string; meterLinked: boolean; completed: boolean; readingSaved: boolean; recoveryOnly: boolean; invoiceId?: string }>());

  const submit = async (rows: ExcelRowData[], ctx: SubmitContext): Promise<SubmitExcelResult> => {
    let ok = 0;
    let fail = 0;
    const readingFails: string[] = [];
    const results:SubmitExcelResult["rows"]=[];
    const errors: SubmitExcelResult['errors'] = [];
    const recovered: SubmitExcelResult['recovered'] = [];

    for (const row of rows) {
      let readingSaved=false;
      // Lệnh lưu chỉ số của lượt này đã đi và máy chủ không từ chối: đã lưu, hoặc chưa rõ.
      let readingSent=false;
      try {
        // Resolve the existing intent before any new payload, meter or invoice write.
        const old = intents.current.get(row.contract_id);
        if (old && !old.completed) {
          readingSaved = old.readingSaved;
          const readOld = () => old.meterLinked
            ? readSavedMeterInvoiceRequest(old.organizationId, old.requestId)
            : readSavedInvoiceSupportRequest(old.organizationId, row.contract_id, old.requestId);
          // Lần trước biết chắc là chưa ghi gì: mạng vẫn rớt ở bước đọc này thì vẫn là chưa gửi, dòng không bị khoá.
          const saved = old.recoveryOnly ? await readOld() : await beforeWrite('tạo hoá đơn', readOld);
          if (saved) {
            old.completed = true;
            old.invoiceId = saved.id;
            let matchesCurrentIntent = false;
            try {
              const currentPayload = buildInvoiceFormData(row, ctx, '00000000-0000-4000-8000-000000000001');
              matchesCurrentIntent = old.fingerprint === JSON.stringify([selectedOrganizationId, currentPayload]);
            } catch {
              // A stale month/quote cannot establish that the current edits were saved.
            }
            if (old.meterLinked) readingSaved = true;
            recovered.push({ contractId: row.contract_id, billingMonth: typeof saved.billing_month === 'string' ? saved.billing_month : old.billingMonth, invoiceNumber: typeof saved.invoice_number === 'string' ? saved.invoice_number : saved.id, matchesCurrentIntent });
            results.push({contractId:row.contract_id,roomName:row.room_name,invoiceId:saved.id,readingSaved});
            continue;
          }
          if (old.recoveryOnly) throw new Error('Chưa xác minh được lần lưu trước. Đối chiếu hóa đơn và chỉ số điện trước khi tạo tiếp.');
        }
        const payload = buildInvoiceFormData(row, ctx, '00000000-0000-4000-8000-000000000001');
        const creditError = invoiceCreditLimitError(payload);
        if (creditError) throw new FinancialWorkflowError(creditError, 'failure', []);
        const fingerprint = JSON.stringify([selectedOrganizationId, payload]);
        const linkedSources = payload.items.some(item => item.meter_source);
        if (payload.rent_support_context || linkedSources) {
          if (!selectedOrganizationId) throw new Error('Chưa chọn tổ chức.');
          if (old?.completed && old.fingerprint === fingerprint) {
            results.push({contractId:row.contract_id,roomName:row.room_name,invoiceId:old.invoiceId,readingSaved:old.readingSaved});
            ok++; continue;
          }
          const intent = old?.fingerprint === fingerprint ? old : { fingerprint,
            requestId: linkedSources && !payload.rent_support_context ? await meterInvoiceRequestId(selectedOrganizationId, payload) : globalThis.crypto.randomUUID(),
            organizationId: selectedOrganizationId, billingMonth: ctx.billingMonth, meterLinked: linkedSources, completed: false, readingSaved: false, recoveryOnly: false };
          intents.current.set(row.contract_id, intent);
          if (payload.rent_support_context) payload.rent_support_context.request_id = intent.requestId;
          if (linkedSources) payload.meter_capture_request_id = intent.requestId;
        }
        // 1) Chốt chỉ số điện để CHỈ SỐ ĐẦU tháng sau nối tiếp đúng.
        const consumption =
          (Number(row.current_reading) || 0) - (Number(row.prev_reading) || 0);
        if (!linkedSources && row.meter_id && row.current_reading !== "" && consumption >= 0) {
          const user = await getSessionUser();
          if (user) {
            const { error: readingErr } = await supabase.from("meter_readings").insert(withOrg({
              user_id: user.id,
              meter_id: row.meter_id,
              reading_date: ctx.toDate,
              settlement_month: ctx.billingMonth,
              previous_reading: row.prev_reading,
              current_reading: Number(row.current_reading),
              status: "APPROVED",
              approved_by: user.id,
              approved_at: new Date().toISOString(),
              meter_type: "ELECTRICITY",
              service_id: row.elec_service_id,
              recorded_by: user.id,
            } as never, selectedOrganizationId));
            if (readingErr) {
              // Đồng hồ chốt bằng QR/ảnh (trigger 55000): số tay không được lưu, tạo hoá đơn sẽ làm số đầu
              // kỳ sau lệch và tính trùng ⇒ dừng dòng này. Lỗi khác giữ cách cũ bên dưới.
              if (readingErr.code === '55000') throw readingErr;
              // KHÔNG chặn tạo hoá đơn, nhưng phải báo để không "mất" chỉ số âm thầm.
              console.error("Persist meter reading failed for", row.room_name, readingErr);
              readingFails.push(row.room_name);
              readingSent=voucherOutcomeUnknown(readingErr);
            } else { readingSaved=true;readingSent=true; }
          } else { readingFails.push(row.room_name); }
        }

        // 2) Tạo hoá đơn (items + form data build ở lib — có test).
        const receipt=await createInvoice.mutateAsync(payload);
        const id=(receipt as {id?:string}|null)?.id;
        if(!id) throw new TypeError("Missing invoice creation receipt");
        if (linkedSources) readingSaved = true;
        results.push({contractId:row.contract_id,roomName:row.room_name,invoiceId:id,readingSaved});
        const intent = intents.current.get(row.contract_id);
        if (intent) { intent.completed = true; intent.invoiceId = id; intent.readingSaved = readingSaved; }
        ok++;
      } catch (cause) {
        // «Chưa gửi lệnh» chỉ nói về bước tạo hoá đơn. Chỉ số đã đi trước rồi thì dòng này vẫn phải đối chiếu: lô Excel không đọc lại
        // chỉ số trước khi ghi, bấm lại là ghi lần hai.
        const err = readingSent && cause instanceof NotSentError ? cause.cause : cause;
        console.error("Create invoice failed for", row.room_name, err);
        fail++;
        const intent = intents.current.get(row.contract_id);
        if (intent && !intent.completed) {
          intent.readingSaved = readingSaved;
          intent.recoveryOnly ||= (!intent.meterLinked && readingSaved) || err instanceof InvoicePartialError || voucherOutcomeUnknown(err);
        }
        const message = `${readingSaved?"Đã lưu chỉ số điện nhưng chưa tạo xong hoá đơn. ":""}${invoiceFailureMessage(err,"tạo hoá đơn")}`;
        results.push({contractId:row.contract_id,roomName:row.room_name,invoiceId:err instanceof InvoicePartialError?err.invoiceId:undefined,readingSaved,error:message,outcomeUnknown:voucherOutcomeUnknown(err),supportRecoveryPending:!!intent && !intent.completed && intent.recoveryOnly});
        errors.push({ contractId: row.contract_id, message });
      }
    }
    return { ok, fail, readingFails, rows:results, errors, recovered };
  };

  return { submit, isPending: createInvoice.isPending };
}
