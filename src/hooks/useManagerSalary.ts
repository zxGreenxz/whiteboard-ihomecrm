import { financialReadNumber } from '@/lib/financialReadValidation';
import { persistentFinancialWorkflow } from '@/lib/persistentFinancialWorkflow';
import { useRef } from "react";
import { FinancialAlreadyRecordedError, FinancialWorkflowError, workflowErrorMessage, type FinancialWorkflowProgress, type PendingReconciliation } from "@/lib/financialWorkflow";
import { formatPendingTime, payloadFingerprint, type FinancialPendingRecord } from "@/lib/financialPending";
import { readCreatedVoucherReceipt } from "@/lib/createdVoucherReceipt";
import { createdVoucherFeedback } from "@/lib/voucherFeedback";
import { readSalarySourceParts, salaryBridgeRequired } from '@/lib/rentSupportSalary';
import { useQuery, useMutation, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { rpcNullable } from "@/lib/rpcNullable";
import { supabase } from "@/integrations/supabase/client";
import { readsBetweenBatches } from "@/lib/moneyBatch";
import { getSessionUser } from "@/lib/authSession";
import { demTrangDau, fetchAllRows } from "@/lib/supabaseFetchAll";
import { readSalaryConfigs, readSalaryMonths, readSalarySnapshots, readSalaryStaffNames } from "@/lib/managerSalaryReads";
import type { FundManager } from "@/lib/salaryFundReport";
import { invalidateProfitLedgerQueries } from "@/hooks/profit-ledger/useProfitLedgerMutations";
import { isCanonicalFallbackSignal } from "@/lib/canonicalFallback";
import { jsonProp } from "@/lib/jsonValue";
import { nrm } from "@/lib/fixedExpenseCategories";
import { toast } from "sonner";
import {
  type SalManager,
  type SalLedgerRow,
  type SalAdjustment,
  type SalTrendPoint,
  type SalCommissionItem,
  type CommissionVoucherMeta,
  type CommissionVoucherRow,
  classifyCommissionVouchers,
  commissionLockBlock,
  isCommissionType,
  salaryLockVoucherIds,
  salCalc,
  buildBonusAuto,
  mergeV5Bonus,
  contractBonusOf,
  computeStats,
  computeStreak,
  firstName,
  salaryNameIndex,
  initialsOf,
  shiftYm,
  staffCeilingYm,
  bankedMilestoneDays,
} from "@/lib/managerSalary";
// YYYY-MM-01 cho tháng lệch n so với mốc — canonical ở lib/salaryPeriod (10E).
import { shiftPeriodMonth as shiftMonth, vnYmOf } from "@/lib/salaryPeriod";
import { readRentMonthOffset } from "@/lib/rentMonthOffset";
import { withOrgAll } from "@/lib/orgPayload";
import { applySalaryExtras } from "@/lib/salaryOverrides";
import { EMPTY_SALARY_EXTRAS, fetchSalaryExtras, type SalaryExtras } from "@/hooks/useSalaryExtras";
import {
  fetchSalaryProfitInputs, freezeSalaryProfitSettlement, quoteSalaryProfitPayout, salaryFreezeKey, salaryQuoteKey,
} from "@/lib/profitLedger/salaryProfitApi";
import type { SalaryFreezeResult, SalaryProfitStaff, SalaryQuoteResult } from "@/lib/profitLedger/salaryReaders";
import {
  SalaryProfitStopError, investmentByFromProfit, salaryFreezePlanFor, salaryFreezeProblem, salaryProfitFailure,
  salaryQuoteProblem, salaryVoucherTotal, withSalaryProfit, type SalaryProfitQuoteSelection,
} from "@/lib/salaryProfit";

export interface SalPeriod {
  periodMonth: string; // YYYY-MM-01
  label: string; // "Tháng 6"
  year: number;
  lockedAt: string | null;
}

export interface ManagerSalaryData {
  managers: SalManager[];
  period: SalPeriod;
  ownerId: string;
  /** Khoản định kỳ + số ghi đè của kỳ (đã áp vào managers). */
  extras: SalaryExtras;
}

// Nullable optional salary amounts retain the existing zero default; malformed values never do.
const num = (v: unknown) => v == null ? 0 : financialReadNumber(v);
function requireSalaryRows(data: unknown): asserts data is any[] {
  if (!Array.isArray(data)) throw new Error("Chưa tải đủ dữ liệu để tính lương. Tải lại bảng lương trước khi tiếp tục.");
}
function monthRange(periodMonth: string) {
  const start = periodMonth;
  const next = shiftMonth(periodMonth, 1);
  const [ny, nm] = next.split("-").map((x) => parseInt(x, 10));
  const end = new Date(Date.UTC(ny, nm - 1, 0)); // ngày cuối tháng hiện tại
  return { start, end: `${end.getUTCFullYear()}-${String(end.getUTCMonth() + 1).padStart(2, "0")}-${String(end.getUTCDate()).padStart(2, "0")}` };
}
function fmtDM(iso: string): string {
  const [, m, d] = iso.split("-");
  return `${d}/${m}`;
}

/** Máy chủ chưa có RPC (migration chưa áp) — PostgREST PGRST202 / Postgres 42883. */
function isMissingRpc(error: { code?: string | null } | null | undefined): boolean {
  return error?.code === "PGRST202" || error?.code === "42883";
}
const HH_QL_MIGRATION = "20260927155251_hoa_hong_quan_ly_so_ao";

/**
 * Liên kết ô QL + sổ đang giữ tiền + dấu "đã tính vào lương" cho từng phiếu hoa hồng
 * (salary_commission_meta_v1). FAIL-CLOSED: lỗi tải KHÔNG được coi như "không có liên
 * kết" — thiếu nó thì phiếu sổ ảo bị trừ nhầm như đã chi, phiếu đã tính kỳ trước bị
 * cộng lần hai. Server nhận tối đa 2000 id mỗi lượt → chia lô 1000.
 */
async function fetchCommissionMeta(ids: string[], periodMonth: string): Promise<Map<string, CommissionVoucherMeta>> {
  const out = new Map<string, CommissionVoucherMeta>();
  for (let i = 0; i < ids.length; i += 1000) {
    // Dấu "đã tính" khoá theo (phiếu, kỳ): hỏi đúng phần của kỳ đang xem.
    const { data, error } = await supabase.rpc("salary_commission_meta_v1", {
      p_voucher_ids: ids.slice(i, i + 1000),
      p_period_month: periodMonth,
    });
    if (error) throw error;
    requireSalaryRows(data);
    for (const r of (data || []) as CommissionVoucherMeta[]) out.set(r.voucher_id, r);
  }
  return out;
}

/**
 * Phiếu chi hoa hồng có kỳ phân bổ trong tháng, kèm hỗ trợ tiền phòng và liên kết ô QL. Không phụ thuộc danh sách quản lý
 * nên bảng lương hỏi NGAY TỪ ĐẦU, cùng lúc với cấu hình; chỉ bước chia cho từng người mới cần danh sách đó.
 * null = không có loại phiếu hoa hồng nào. Mọi lỗi tải đều NÉM (xem fetchCommissionMeta).
 */
async function readCommissionVouchers(periodMonth: string, start: string, end: string): Promise<{
  vouchers: CommissionVoucherRow[];
  meta: Map<string, CommissionVoucherMeta>;
} | null> {
  const { data: ctRaw, error: typesError } = await (supabase.from("income_expense_types").select("id, name, category") as any);
  if (typesError) throw typesError;
  requireSalaryRows(ctRaw);
  const commTypeIds = ctRaw.filter((t) => isCommissionType(t)).map((t) => t.id);
  if (!commTypeIds.length) return null;
  // PAGED: cộng hoa hồng qua cả tháng, không chặn per-entity → phân trang kẻo cap 1000.
  const ciRaw = await fetchAllRows<any>(
    (from, to) =>
      (supabase
        .from("income_expense_items")
        .select("id, amount, start_date, income_expenses(id, code, name, payer_name, approval_status, approval_version, posting_status, posting_mode, type, deleted_at)", demTrangDau(from)) as any)
        .in("income_expense_type_id", commTypeIds)
        .gte("start_date", start)
        .lte("start_date", end)
        .order("id", { ascending: true })
        .range(from, to),
    { label: "salary.commissionItems", throwOnError: true },
  );
  // FAIL-CLOSED: lỗi tải KHÔNG được biến thành hoa hồng 0 (làm lương sai
  // âm thầm). null = query lỗi → dừng cả query để hiện lỗi cho user.
  if (ciRaw === null) {
    throw new Error("Chưa tải đủ dữ liệu hoa hồng để tính lương. Tải lại bảng lương trước khi tiếp tục.");
  }
  const voucherMap = new Map<string, CommissionVoucherRow>();
  for (const row of ciRaw as any[]) {
    const ie = (row as any).income_expenses;
    if (!ie || ie.type !== "EXPENSE" || ie.deleted_at || ie.approval_status === "CANCELLED") continue;
    const ex = voucherMap.get(ie.id);
    if (ex) { ex.amount += num(row.amount); ex.itemIds?.push(row.id); }
    else voucherMap.set(ie.id, { itemIds:[row.id], id: ie.id, name: ie.name || "Hoa hồng", status: ie.approval_status, amount: num(row.amount), payerName: ie.payer_name || "", version: ie.approval_version == null ? undefined : num(ie.approval_version), code: ie.code ?? null, postingStatus: ie.posting_status ?? null, postingMode: ie.posting_mode ?? null });
  }
  const ids = [...voucherMap.keys()];
  const [support, meta] = await Promise.all([readSalarySourceParts(ids, periodMonth), fetchCommissionMeta(ids, periodMonth)]);
  for (const [id, row] of voucherMap) row.support = support.get(id);
  return { vouchers: [...voucherMap.values()], meta };
}

type SalaryEngine = "legacy" | "v5";

/** Bảng lương đầy đủ của một kỳ. */
export const useManagerSalary = (periodMonth: string, engine: SalaryEngine = "legacy") => {
  return useQuery<ManagerSalaryData>({
    queryKey: ["manager-salary", periodMonth, engine],
    enabled: !!periodMonth && readsBetweenBatches,
    queryFn: () => readManagerSalary(periodMonth, engine, "full"),
  });
};

/**
 * Kỳ trước trong báo cáo cơ cấu quỹ lương: cùng một phép tính với bảng lương đầy đủ nhưng chỉ đọc nguồn của phần quỹ
 * (lương cứng, thưởng việc, phụ cấp). Báo cáo không hiện hoa hồng, đồng hành, tạm ứng, tiền phòng của kỳ trước nên
 * không hỏi, và kiểu trả về không có các ô đó để không ai đọc nhầm số 0.
 */
export const useSalaryFundPeriod = (periodMonth: string, engine: SalaryEngine = "legacy") => {
  return useQuery<FundManager[]>({
    queryKey: ["manager-salary", periodMonth, engine, "fund"],
    enabled: !!periodMonth && readsBetweenBatches,
    queryFn: async () => (await readManagerSalary(periodMonth, engine, "fund")).managers.map((m): FundManager => ({
      id: m.id, name: m.name, status: m.status, workdays: m.workdays, base: m.base, bonusAuto: m.bonusAuto,
      adjustments: m.adjustments, frozen: m.frozen, calc: m.status === "LOCKED" ? m.calc : undefined,
    })),
  });
};

async function readManagerSalary(periodMonth: string, engine: SalaryEngine, scope: "full" | "fund"): Promise<ManagerSalaryData> {
      const wholeSheet = scope === "full";
      const { start, end } = monthRange(periodMonth);
      const [yy, mm] = periodMonth.split("-").map((x) => parseInt(x, 10));
      const period: SalPeriod = { periodMonth, label: `Tháng ${mm}`, year: yy, lockedAt: null };

      // Hoa hồng cần ba lượt hỏi nối nhau mà không lượt nào cần cấu hình: cho chạy trước, nhận ở nhóm nguồn bên dưới.
      // KHÔNG await gì ở đây: ba kỳ mở cùng lúc phải hỏi cấu hình trong cùng một nhịp mới gộp được (managerSalaryReads).
      const commissionRead = wholeSheet ? readCommissionVouchers(periodMonth, start, end) : null;
      // Cấu hình hỏng hoặc trống thì hàm dừng trước khi nhận kết quả này: đừng để lỗi của nó thành lỗi không ai bắt.
      commissionRead?.catch(() => { /* lỗi này được ném lại ở Promise.all bên dưới; đây chỉ để khỏi báo «unhandled rejection» khi cấu hình hỏng trước */ });

      // 1) Cấu hình quản lý hưởng lương (hiệu lực trong tháng)
      // hermes-parity:begin w2c-salary-locked — Hermes chép vùng này (public.salary_locked_month_v1: cấu hình quản lý hiệu lực đầu tháng)
      const cfgRaw = await readSalaryConfigs({ start });
      requireSalaryRows(cfgRaw);
      const configs = ((cfgRaw || []) as any[]).filter(
        (c) => !c.effective_to || c.effective_to >= start
      );
      // hermes-parity:end w2c-salary-locked
      if (configs.length === 0) return { managers: [], period, ownerId: "", extras: EMPTY_SALARY_EXTRAS };

      const staffIds: string[] = configs.map((c) => c.staff_id);
      const ownerId: string = configs[0].user_id;
      // Tháng của hoá đơn phòng mà kỳ lương này trừ vào, theo cấu hình từng quản lý.
      // Mặc định THÁNG T+1: lương tháng T trả vào tháng kế nên trừ tiền phòng của
      // tháng kế (vd lương T5 → tiền phòng hoá đơn T6).
      const rentMonthFor = (offset: unknown) => shiftMonth(periodMonth, readRentMonthOffset(offset)).slice(0, 7); // 'YYYY-MM'
      const roomInvoiceKey = (roomId: string, month: string) => `${roomId}|${month}`;

      // Tiền phòng từ hoá đơn phòng nhân viên ở (giá ưu đãi)
      const roomIds: string[] = wholeSheet ? configs.map((c) => c.room_id).filter(Boolean) : [];
      const roomInvoice = new Map<
        string,
        {
          amount: number;
          label: string;
          invoiceId: string;
          buildingId: string | null;
          contractId: string | null;
          remaining: number;
        }
      >();
      const readRoomInvoices = async () => {
        if (!roomIds.length) return;
        const invRes = await (supabase
            .from("invoices")
            .select("id, room_id, building_id, contract_id, total_amount, remaining_amount, billing_month, created_at, room:rooms!invoices_room_id_fkey(name)") as any)
            .in("room_id", roomIds)
            .in("billing_month", [rentMonthFor(0), rentMonthFor(1)])
            // Lương tính trên hoá đơn THÁNG — bỏ hoá đơn thanh lý (kind
            // SETTLEMENT có thể chung tháng từ 20260709100000, tạo sau → sẽ
            // chiếm chỗ "mới nhất" và làm sai cơ sở lương nếu không lọc).
            .eq("kind", "MONTHLY")
            .is("deleted_at", null)
            // HĐ đã huỷ cũng phải loại: từ 09/2026 nút Xoá gôm về nút Huỷ nên
            // HĐ rác mang status CANCELLED (không còn deleted_at) — thiếu dòng
            // này thì bản huỷ mới nhất chiếm chỗ và lương tính trên HĐ đã huỷ.
            .neq("status", "CANCELLED")
            .order("created_at", { ascending: false });
        if (invRes.error) throw invRes.error;
        requireSalaryRows(invRes.data);
        for (const iv of (invRes.data || []) as any[]) {
          const key = roomInvoiceKey(iv.room_id, iv.billing_month);
          if (roomInvoice.has(key)) continue; // hoá đơn mới nhất của phòng/tháng
          const total = financialReadNumber(iv.total_amount);
          roomInvoice.set(key, {
            amount: total,
            label: `HĐ phòng ${iv.room?.name || ""} · T${parseInt(String(iv.billing_month).slice(5, 7), 10)}`,
            invoiceId: iv.id,
            buildingId: iv.building_id ?? null,
            contractId: iv.contract_id ?? null,
            remaining: financialReadNumber(iv.remaining_amount),
          });
        }
      };

      // 2..N) các nguồn dữ liệu song song. Tên và bảng lương tháng phải phát NGAY sau cấu hình: các kỳ mở cùng lúc
      // vừa nhận cấu hình trong cùng một nhịp nên hai nguồn này gộp được (xem managerSalaryReads).
      const readLedger = () => supabase.rpc("salary_work_ledger", { p_period_month: periodMonth, p_staff_id: undefined });
      const NO_ROWS = { data: [] as unknown, error: null };
      // Bản đầy đủ lấy luôn 6 tháng cho biểu đồ xu hướng.
      const monthsRead = readSalaryMonths({ staffIds, from: wholeSheet ? shiftMonth(periodMonth, -5) : periodMonth, to: periodMonth })
        .then((rows) => {
          requireSalaryRows(rows);
          // hermes-parity:begin w2c-salary-locked — Hermes chép vùng này (public.salary_locked_month_v1: đọc salary_monthly của kỳ)
          const monthlyRows = rows.filter((r) => r.period_month === periodMonth);
          // hermes-parity:end w2c-salary-locked
          return {
            rows,
            monthlyRows,
            anyUnlocked: staffIds.some((id) => !monthlyRows.some((r) => r.staff_id === id && r.status === "LOCKED")),
          };
        });
      const readV5 = () => Promise.all([
        (async () => {
          const { data: v5BulkRes, error: v5BulkErr } = await supabase.rpc(
            "v5_month_money_bulk",
            { p_users: staffIds, p_month: periodMonth },
          );
          // `supabase.rpc` không bao giờ ném: lỗi về dưới dạng `{ error }` trên
          // một promise đã fulfil. Không đọc `error` ở đây thì một lời gọi bị
          // từ chối biến thành số 0 trên màn lương, im lặng.
          if (v5BulkErr) throw v5BulkErr;
          if (!v5BulkRes || typeof v5BulkRes !== "object" || Array.isArray(v5BulkRes)) throw new Error("Chưa tải được số tiền chuyên cần và thưởng chuỗi để tính lương.");
          return v5BulkRes;
        })(),
        wholeSheet ? (supabase.from("salary_streak_state").select("user_id, current_streak, best_streak, milestones_banked") as any)
          .in("user_id", staffIds).eq("period_month", periodMonth) : NO_ROWS,
      ]);
      const [
        profileRows,
        { rows: monthRows, monthlyRows },
        ledgerRes,
        snapRaw,
        profitInputs,
        ieRes,
        extras,
        ,
        v5,
        commission,
      ] = await Promise.all([
        readSalaryStaffNames({ staffIds }),
        monthsRead,
        // Báo cáo quỹ: kỳ đã chốt hết thì dùng bảng kê đóng băng, chỉ kỳ còn người chưa chốt mới cần tính sống.
        wholeSheet ? readLedger() : monthsRead.then(async (months) => (months.anyUnlocked ? await readLedger() : NO_ROWS)),
        // snapshot cho tháng ĐÃ CHỐT (đóng băng bảng kê)
        // hermes-parity:begin w2c-salary-locked — Hermes chép vùng này (public.salary_locked_lines_v1: chỉ người đã chốt lấy bảng kê)
        monthsRead.then(({ monthlyRows }) => readSalarySnapshots({
          monthlyIds: monthlyRows.filter((r) => r.status === "LOCKED").map((r) => r.id),
        })),
        // hermes-parity:end w2c-salary-locked
        // Phần lợi nhuận đầu tư do máy chủ đưa (E12): cổ đông, phân bổ toà đã chốt, mốc "đã trả đủ",
        // tạm ứng cần trừ, phiếu lương đã gắn. Không đọc thẳng bảng cổ đông / lợi nhuận nữa.
        wholeSheet ? fetchSalaryProfitInputs(periodMonth, staffIds) : { staff: [] as SalaryProfitStaff[] },
        wholeSheet ? (supabase
          .from("income_expenses")
          .select("id, salary_staff_id, salary_role, name, total_amount, approval_status, voucher_date") as any)
          .in("salary_staff_id", staffIds)
          .eq("salary_role", "ADVANCE")
          .is("deleted_at", null)
          .gte("voucher_date", start)
          .lte("voucher_date", end) : NO_ROWS,
        // Khoản định kỳ + số ghi đè (super admin / chủ công ty). Server đã lọc mốc chốt kỳ.
        fetchSalaryExtras(configs.map((c) => c.organization_id), periodMonth),
        readRoomInvoices(),
        // Báo cáo quỹ: kỳ đã chốt hết thì không cần số v5 (mergeV5Bonus chỉ áp cho người chưa chốt).
        engine !== "v5" ? null : wholeSheet ? readV5() : monthsRead.then(async (months) => (months.anyUnlocked ? await readV5() : null)),
        commissionRead,
      ]);
      requireSalaryRows(profileRows);
      requireSalaryRows(snapRaw);
      for (const result of [ledgerRes, ieRes]) {
        if (result.error) throw result.error;
        requireSalaryRows(result.data);
      }

      const nameById = new Map<string, string>(
        profileRows.map((p) => [p.id, p.full_name])
      );
      // Bộ đọc E12 đã kiểm: đúng mỗi nhân viên được hỏi một dòng, số tiền đọc chặt.
      const profitByStaff = new Map<string, SalaryProfitStaff>(profitInputs.staff.map((s) => [s.staff_id, s]));

      // HH Sale: phiếu chi hoa hồng (loại "Hoa hồng môi giới"/"HHMG"/category HOA HỒNG)
      // kỳ phân bổ (item.start_date) trong tháng, của quản lý nào thì xác định bằng ô QL
      // (liên kết server) hoặc khớp tên người nhận. Từ 27/09/2026 (phương án A) tính CẢ
      // phiếu đã duyệt: phiếu ở sổ ảo "Hoa hồng QL chờ trả lương" trả qua lương; phiếu ở
      // sổ thật là thu nhập, chỉ trừ khỏi tiền chuyển khi sổ quỹ ĐÃ GHI CHI. Phiếu đã
      // có dấu "đã tính vào lương" của kỳ/người khác thì gạch. Xem classifyCommissionVouchers.
      const aliasToStaff = salaryNameIndex(configs.map((c) => ({ staffId: c.staff_id, alias: c.alias, fullName: nameById.get(c.staff_id) })));
      const commByStaff = new Map<string, { items: SalCommissionItem[]; flagged: SalCommissionItem[] }>();
      if (commission) {
        for (const [staff, entry] of classifyCommissionVouchers(
          commission.vouchers, commission.meta, aliasToStaff, new Set(staffIds), periodMonth,
        )) commByStaff.set(staff, entry);
      }

      const ledgerAll: SalLedgerRow[] = ((ledgerRes.data || []) as any[]).map((r) => ({
        staff_id: r.staff_id,
        item_type: r.item_type,
        source_id: r.source_id,
        occurred_date: r.occurred_date,
        day_label: r.day_label || "",
        content: r.content || "",
        place: r.place || "",
        job_type_name: r.job_type_name,
        is_repair: !!r.is_repair,
        is_contract: !!r.is_contract,
        base_amount: num(r.base_amount),
        weekend_amount: num(r.weekend_amount),
        after_amount: num(r.after_amount),
        cash_amount: r.cash_amount == null ? null : num(r.cash_amount),
        has_photo: r.has_photo,
        bonus_amount: r.bonus_amount == null ? null : num(r.bonus_amount),
        reason: r.reason || "",
        excluded: !!r.excluded,
      }));

      const monthlyByStaff = new Map<string, any>(
        monthlyRows.map((r) => [r.staff_id, r])
      );
      // hermes-parity:begin w2c-salary-locked — Hermes chép vùng này (public.salary_locked_lines_v1: bảng kê đã chốt + thưởng/trừ tay)
      const snapByStaff = new Map<string, SalLedgerRow[]>();
      for (const s of (snapRaw || []) as any[]) {
        const arr = snapByStaff.get(s.staff_id) || [];
        arr.push({
          staff_id: s.staff_id, item_type: s.item_type, source_id: s.source_id,
          occurred_date: s.occurred_date, day_label: s.day_label || "", content: s.content || "",
          place: s.place || "", job_type_name: s.job_type_name, is_repair: !!s.is_repair,
          is_contract: !!s.is_contract,
          base_amount: num(s.base_amount), weekend_amount: num(s.weekend_amount),
          after_amount: num(s.after_amount), cash_amount: s.cash_amount == null ? null : num(s.cash_amount),
          has_photo: s.has_photo, bonus_amount: s.bonus_amount == null ? null : num(s.bonus_amount),
          reason: s.reason || "",
        });
        snapByStaff.set(s.staff_id, arr);
      }

      // adjustments của từng dòng lương tháng
      const adjByMonthly = new Map<string, SalAdjustment[]>();
      for (const row of monthlyRows) {
        requireSalaryRows(row.salary_adjustments);
        for (const a of row.salary_adjustments) {
          const arr = adjByMonthly.get(a.salary_monthly_id) || [];
          arr.push({
            id: a.id,
            icon: a.kind === "DEDUCTION" ? "Minus" : "Plus",
            label: a.label,
            amount: a.kind === "DEDUCTION" ? -num(a.amount) : num(a.amount),
            note: a.note,
            source: a.source,
          });
          adjByMonthly.set(a.salary_monthly_id, arr);
        }
      }
      // hermes-parity:end w2c-salary-locked

      // income_expenses → commission / advance theo staff
      const ieByStaff = new Map<string, any[]>();
      for (const ie of (ieRes.data || []) as any[]) {
        const arr = ieByStaff.get(ie.salary_staff_id) || [];
        arr.push(ie);
        ieByStaff.set(ie.salary_staff_id, arr);
      }

      // trend theo staff
      const trendByStaffMonth = new Map<string, any>();
      for (const r of monthRows) trendByStaffMonth.set(`${r.staff_id}|${r.period_month}`, r);

      // CHẾ ĐỘ v5: số liệu lương tháng CHƯA chốt lấy từ engine v5 (chuyên cần + chuỗi).
      // Gọi v5_month_money_bulk(danh sách staff, tháng) + current_streak; tháng đã
      // chốt KHÔNG override.
      //
      // MỘT lượt cho cả màn, không phải một lượt mỗi người. Bản cũ chạy
      // `Promise.all(staffIds.map(... rpc("v5_month_money") ...))` — N lượt khứ
      // hồi, mỗi lượt tự đọc lại cấu hình lương và lịch ngày-làm.
      //
      // Bản gộp BỎ QUA người mà tài khoản đang đăng nhập không được xem lương
      // (migration 20260915074852), nên `v5ByStaff` có thể thiếu khoá. Thiếu khoá
      // = không có số v5 cho người đó, và `mergeV5Bonus` phía dưới giữ nguyên số
      // legacy — đúng thứ ta muốn, không phải số 0 giả.
      const v5ByStaff = new Map<string, { attend: number; streak: number; ticked: number; nchuan: number; cur: number; best: number; banked: number[] }>();
      if (v5) {
        const [v5Bulk, sssRes] = v5;
        if (sssRes.error) throw sssRes.error;
        requireSalaryRows(sssRes.data);
        const curByStaff = new Map<string, number>(
          ((sssRes.data || []) as any[]).map((r) => [r.user_id, num(r.current_streak)])
        );
        // Chuỗi dài nhất + mốc đã ghi nhận: chỉ để trang "Lương của tôi" hiện "đạt x/y mốc".
        const streakByStaff = new Map<string, { best: number; banked: number[] }>(
          ((sssRes.data || []) as any[]).map((r) => [r.user_id, { best: num(r.best_streak), banked: bankedMilestoneDays(r.milestones_banked) }])
        );
        for (const sid of staffIds) {
          if (!Object.prototype.hasOwnProperty.call(v5Bulk, sid)) continue;
          const mm = jsonProp(v5Bulk, sid);
          v5ByStaff.set(sid, {
            attend: financialReadNumber(jsonProp(mm, "attend_amount")), streak: financialReadNumber(jsonProp(mm, "streak_amount")),
            ticked: financialReadNumber(jsonProp(mm, "ticked_days")), nchuan: financialReadNumber(jsonProp(mm, "n_chuan")),
            cur: curByStaff.get(sid) || 0,
            best: streakByStaff.get(sid)?.best || 0,
            banked: streakByStaff.get(sid)?.banked || [],
          });
        }
      }

      let lockedAt: string | null = null;

      const managers: SalManager[] = configs.map((c, idx) => {
        const staff = c.staff_id;
        const full = nameById.get(staff) || c.alias || "Quản lý";
        const short = firstName(full);
        const mRow = monthlyByStaff.get(staff);
        const locked = mRow?.status === "LOCKED";
        if (locked && mRow?.locked_at && !lockedAt) lockedAt = mRow.locked_at;

        // bảng kê: tháng chốt → snapshot; còn lại → live RPC
        const ledger = locked
          ? snapByStaff.get(staff) || []
          : ledgerAll.filter((r) => r.staff_id === staff);

        let bonusAuto = buildBonusAuto(ledger);
        const adjustments = mRow ? adjByMonthly.get(mRow.id) || [] : [];

        // đầu tư: phân bổ các toà ĐÃ CHỐT lợi nhuận kỳ này (E12); "chưa chốt" khi công ty của
        // người này còn toà chưa chốt và chưa có phần nào.
        const staffProfit = profitByStaff.get(staff) ?? null;
        const investmentBy = investmentByFromProfit(staffProfit);
        const investment = investmentBy.reduce((s, a) => s + a.amount, 0);
        const hasSh = staffProfit?.shareholder_id != null;
        const pending = hasSh && investment === 0 && staffProfit?.profit_draft === true;

        // HH Sale (commByStaff): cả phiếu đã duyệt lẫn chờ duyệt; phiếu đã tính ở kỳ/người
        // khác nằm ở flagged (gạch, không cộng). Tháng ĐÃ CHỐT: dùng số đã đóng băng.
        const commEntry = commByStaff.get(staff) || { items: [] as SalCommissionItem[], flagged: [] as SalCommissionItem[] };
        const commissionItems = commEntry.items;
        const commissionFlagged = locked ? [] : commEntry.flagged;
        const commission = locked ? num(mRow?.commission_total) : commEntry.items.reduce((s, x) => s + x.amount, 0);

        // ứng lương
        const ieRows = ieByStaff.get(staff) || [];
        const advanceItems = ieRows
          .filter((x) => x.salary_role === "ADVANCE" && x.approval_status === "APPROVED")
          .map((x) => ({ date: fmtDM(x.voucher_date), label: x.name || "Ứng lương", amount: num(x.total_amount) }));
        const advance = advanceItems.reduce((s, x) => s + x.amount, 0);

        let base = num(c.base_salary);
        // Tiền phòng: ưu tiên hoá đơn phòng nhân viên ở; chưa có HĐ → số cố định
        // Kỳ đã chốt hoặc đã trả giữ cách trừ lúc đó: đổi cấu hình sau này không được làm khoản cấn nhảy sang hoá đơn khác.
        const rentMonth = rentMonthFor(locked || num(mRow?.paid) > 0 ? mRow.rent_month_offset : c.rent_month_offset);
        const rentInvoice = c.room_id ? roomInvoice.get(roomInvoiceKey(c.room_id, rentMonth)) ?? null : null;
        let roomRent: number;
        let roomRentItems: { date: string; label: string; amount: number }[] = [];
        if (locked) {
          roomRent = num(mRow.room_rent);
          if (roomRent > 0) roomRentItems = [{ date: "", label: "Tiền phòng (đã chốt)", amount: roomRent }];
        } else if (rentInvoice) {
          roomRent = rentInvoice.amount;
          roomRentItems = [{ date: "", label: rentInvoice.label, amount: rentInvoice.amount }];
        } else {
          roomRent = num(c.default_room_rent);
          if (roomRent > 0) roomRentItems = [{ date: "", label: c.room_id ? "Cố định (tháng chưa có hoá đơn)" : "Cố định (cấu hình)", amount: roomRent }];
        }
        const stats0 = computeStats(ledger);
        const stats = { ...stats0, streak: computeStreak(ledger) };

        let incomeGoal = num(c.income_goal) || base + investment;
        // CHẾ ĐỘ v5 (chỉ tháng CHƯA chốt): lương cứng→chuyên cần, ngày công→ticked, và
        // THÊM thưởng chuỗi vào bên cạnh thưởng việc. Giữ nguyên đầu tư/HH Sale/ứng/
        // tiền phòng + toàn bộ UI. Tháng đã chốt dùng số đã đóng băng.
        //
        // Chủ quyết 27/08/2026: v5 KHÔNG thay thưởng việc. Trước đây dòng dưới GÁN ĐÈ
        // bonusAuto = [chuỗi], vứt sạch buildBonusAuto(ledger) ở trên → kỳ 7/2026 mất
        // 1.820.000đ tiền việc mà tab "Bảng kê công việc" vẫn hiện đủ từng dòng.
        // Trần 8,5tr giờ chỉ là trần của HAI QUỸ chuyên cần + chuỗi (v5_month_money tự
        // kẹp), không phải trần tổng lương — nên incomeGoal vẫn 8,5tr và thưởng việc là
        // phần VƯỢT mục tiêu (chủ chốt giữ nguyên mốc so sánh giữa hai người).
        if (engine === "v5" && !locked) {
          const v = v5ByStaff.get(staff);
          if (v) {
            base = v.attend;
            bonusAuto = mergeV5Bonus(bonusAuto, v.streak);
            stats.workdays = v.ticked;
            stats.streak = v.cur;
            incomeGoal = 8_500_000;
          }
        }

        const m0: SalManager = {
          id: staff,
          name: full,
          short,
          alias: c.alias || "",
          role: c.role_title || "Quản lý",
          initials: initialsOf(short),
          tone: idx === 0 ? "primary" : "info",
          workdays: stats.workdays,
          base,
          roomRent,
          incomeGoal,
          bonusAuto,
          adjustments,
          investment,
          investmentBy,
          investmentLocked: !pending,
          commission,
          commissionItems,
          commissionFlagged,
          advance,
          advanceItems,
          roomRentItems,
          rentMonth,
          roomRentInvoice: rentInvoice
            ? {
                invoiceId: rentInvoice.invoiceId,
                roomId: c.room_id,
                buildingId: rentInvoice.buildingId,
                contractId: rentInvoice.contractId,
                amount: rentInvoice.amount,
                remaining: rentInvoice.remaining,
              }
            : null,
          // hermes-parity:begin w2c-salary-locked — Hermes chép vùng này (public.salary_locked_month_v1: "Đã trả" là cột sống)
          paid: locked ? num(mRow.paid) : num(mRow?.paid),
          // hermes-parity:end w2c-salary-locked
          stats,
          trend: [],
          status: locked ? "LOCKED" : "DRAFT",
          salaryMonthlyId: mRow?.id ?? null,
          ledger,
          // hermes-parity:begin w2c-salary-locked — Hermes chép vùng này (public.salary_locked_month_v1: số đã chốt đóng băng)
          frozen: locked
            ? { base: num(mRow.base_salary), investment: num(mRow.investment_profit), commission: num(mRow.commission_total), advance: num(mRow.advances_total) }
            : null,
          // hermes-parity:end w2c-salary-locked
          organizationId: c.organization_id ?? null,
          v5: (() => {
            const v = v5ByStaff.get(staff);
            return v ? { ticked: v.ticked, nchuan: v.nchuan, streakCurrent: v.cur, streakBest: Math.max(v.best, v.cur), banked: v.banked } : null;
          })(),
        };
        // Gắn khoản định kỳ + số ghi đè TRƯỚC salCalc ⇒ thực nhận, chốt kỳ và phiếu chi
        // đều dùng số đã sửa. Kỳ đã chốt: calc vẫn đọc số đóng băng bên dưới.
        // Rồi phần sổ tổng của cổ đông (sau ghi đè, trước salCalc): trừ tạm ứng lợi nhuận và phần
        // đầu tư đã trả theo mốc vào `advance`. Nhân viên thường: chỉ thêm `profit: null`.
        const m = withSalaryProfit(applySalaryExtras(m0, extras.recurring, extras.overrides), staffProfit);

        // calc: chốt → số đã đóng băng; nháp → tính live
        // hermes-parity:begin w2c-salary-locked — Hermes chép vùng này (public.salary_locked_month_v1: gross/thực nhận đã chốt)
        if (locked) {
          m.calc = {
            autoSum: num(mRow.work_bonus),
            adjSum: num(mRow.adjustments_total),
            bonus: num(mRow.work_bonus) + num(mRow.contract_bonus) + num(mRow.adjustments_total),
            gross: num(mRow.gross_total),
            takehome: num(mRow.take_home),
          };
        // hermes-parity:end w2c-salary-locked
        } else {
          m.calc = salCalc(m);
        }

        // trend 6 tháng
        const points: SalTrendPoint[] = [];
        for (let k = 5; k >= 0; k--) {
          const pm = shiftMonth(periodMonth, -k);
          const mlab = pm.split("-")[1].replace(/^0/, "");
          if (k === 0) {
            points.push({ label: pm.split("-")[1], gross: m.calc!.gross, takehome: m.calc!.takehome, current: true });
          } else {
            const row = trendByStaffMonth.get(`${staff}|${pm}`);
            if (row && row.status === "LOCKED") {
              points.push({ label: pm.split("-")[1], gross: num(row.gross_total), takehome: num(row.take_home), paidOn: row.locked_at ? fmtDM(row.locked_at.slice(0, 10)) : undefined });
            }
          }
          void mlab;
        }
        m.trend = points;
        return m;
      });

      period.lockedAt = lockedAt ? new Date(lockedAt).toLocaleString("vi-VN") : null;
      return { managers, period, ownerId, extras };
}

// Resolve: user hiện tại có phải quản lý hưởng lương? (gate self-view)
export const useMyManagerConfig = (options?: { enabled?: boolean }) => {
  return useQuery({
    queryKey: ["my-manager-config"],
    enabled: options?.enabled ?? true,
    staleTime: 5 * 60 * 1000,
    queryFn: async () => {
      const user = await getSessionUser();
      if (!user) return null;
      const { data , error: sourceError6 } = await (supabase
        .from("manager_salary_config")
        .select("staff_id") as any)
        .eq("staff_id", user.id)
        .eq("is_active", true)
        .limit(1)
        .maybeSingle();
      if (sourceError6) throw sourceError6;
      return data ? { staff_id: (data as any).staff_id } : null;
    },
  });
};

// Tháng mà SELF-VIEW của nhân viên hiển thị: lùi tháng theo chốt lương + override
// admin. Override đọc qua RPC SECURITY DEFINER (staff không đọc được salary_bonus_rules);
// trạng thái chốt đọc từ salary_monthly của chính nhân viên (sm_self_select).
// Trả về period_month 'YYYY-MM-01'.
// hermes-parity:begin w2c-salary-locked — Hermes chép vùng này (app_private.hermes_w2c_read_v1: trần tháng nhân viên tự xem)
export const useStaffDisplayMonth = (staffId: string | null | undefined, enabled = true) => {
  return useQuery({
    queryKey: ["salary-staff-month", staffId],
    enabled: !!staffId && enabled,
    queryFn: async () => {
      const cur = vnYmOf(); // giờ VN, không phải giờ máy (audit 2026-07-20)
      let overrides: Record<string, boolean> = {};
      const {data, error} = await supabase.rpc("salary_staff_months");
      if (error) throw error;
      if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Chưa tải được tháng lương được phép xem");
      overrides = data as Record<string, boolean>;
      const { data: rows , error: sourceError8 } = await (supabase
        .from("salary_monthly")
        .select("period_month, status") as any)
        .eq("staff_id", staffId)
        .eq("status", "LOCKED");
      if (sourceError8) throw sourceError8;
      requireSalaryRows(rows);
      const locked = new Set<string>(
        ((rows || []) as any[]).map((r) => String(r.period_month).slice(0, 7)),
      );
      void locked; // giữ query để admin còn thấy trạng thái chốt; ceiling không phụ thuộc nữa
      const ym = staffCeilingYm(cur, overrides);
      return `${ym}-01`;
    },
  });
};
// hermes-parity:end w2c-salary-locked

// --- Mutations ---

// Tổ chức của một nhân viên hưởng lương — ĐỌC ĐÚNG NGUỒN mà writer canonical dùng
// (lock_salary_month_v1: manager_salary_config → fallback organization_memberships).
// Bắt buộc phải có: công thức biên giới tổ chức có nhánh `organization_id IS NULL`,
// nên một dòng lương thiếu nhãn org sẽ hiển thị cho MỌI công ty. Đã xảy ra thật:
// 4 khoản thưởng tay + 2 salary_monthly nhập ngày 27/08/2026 rơi ra NULL và làm đỏ
// gate measure-org-leak. Thà ném lỗi còn hơn ghi một dòng tiền không có biên giới.
async function orgOfStaff(staffId: string): Promise<string> {
  const { data: cfg , error: sourceError9 } = await supabase
    .from("manager_salary_config")
    .select("organization_id")
    .eq("staff_id", staffId)
    .not("organization_id", "is", null)
    .order("is_active", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (sourceError9) throw sourceError9;
  if (cfg?.organization_id) return cfg.organization_id;

  const { data: mem , error: sourceError10 } = await supabase
    .from("organization_memberships")
    .select("organization_id")
    .eq("user_id", staffId)
    .eq("status", "ACTIVE")
    .limit(1)
    .maybeSingle();
  if (sourceError10) throw sourceError10;
  if (mem?.organization_id) return mem.organization_id;

  throw new Error("Không xác định được tổ chức của nhân viên — không thể ghi dòng lương");
}

async function ensureMonthly(ownerId: string, staffId: string, periodMonth: string, progress?: FinancialWorkflowProgress): Promise<string> {
  const { data: existing , error: sourceError11 } = await (supabase
    .from("salary_monthly")
    .select("id") as any)
    .eq("staff_id", staffId)
    .eq("period_month", periodMonth)
    .limit(1)
    .maybeSingle();
  if (sourceError11) throw sourceError11;
  if (existing?.id) return (existing as any).id;
  const organizationId = await orgOfStaff(staffId);
  const { data: created, error } = await supabase
    .from("salary_monthly")
    .insert({
      user_id: ownerId,
      staff_id: staffId,
      period_month: periodMonth,
      status: "DRAFT",
      organization_id: organizationId,
    })
    .select("id")
    .single();
  if (error) throw error;
  if (!created || typeof created.id!=="string" || !created.id) throw new TypeError("Unconfirmed salary month create");
  progress?.completed.push({id:created.id,label:'Đã tạo dòng bảng lương tháng'});
  return created.id;
}

export interface SaveAdjustmentInput {
  ownerId: string;
  staffId: string;
  periodMonth: string;
  id?: string; // sửa
  kind: "BONUS" | "DEDUCTION";
  label: string;
  amount: number; // dương
  note?: string | null;
}

/** Dấu của lần THÊM khoản thưởng/trừ mang mã khoản = mã yêu cầu của dấu (đợt 6). Dấu bản trước không có. */
const ADJUSTMENT_CLIENT_ID = 'clientId';
/** Dấu vân tay nội dung của lần SỬA khoản thưởng/trừ. */
const ADJUSTMENT_PAYLOAD = 'payload';
/** Lệch giờ trình duyệt ↔ máy chủ chấp nhận khi tra khoản "tạo sau giờ kẹt" của dấu bản trước. */
const ADJUSTMENT_CLOCK_SKEW_MS = 60 * 60_000;
const adjustmentFingerprint = (row: { kind: unknown; label: unknown; amount: unknown; note?: unknown }) =>
  payloadFingerprint([row.kind, row.label, Math.abs(financialReadNumber(row.amount)), row.note ?? null]);

/**
 * Đối chiếu một lần lưu thưởng/trừ chưa rõ kết quả (đợt 6). Ghi thẳng bảng `salary_adjustments`, không qua hàm máy chủ:
 *   - sửa (cách A): ghi lại cùng giá trị cho cùng kết quả, chạy lại ngay;
 *   - thêm (cách D): mã khoản do trình duyệt sinh (= mã yêu cầu của dấu); khoá chính chặn khoản thứ hai, phép đối chiếu
 *     tra đúng khoản theo mã. Dấu bản trước không mang mã đó: tra gần đúng (cùng dòng lương, tạo sau giờ kẹt) tới đợt 10.
 */
async function reconcileSalaryAdjustment(input: SaveAdjustmentInput, pending: FinancialPendingRecord): Promise<PendingReconciliation<{ id: string }>> {
  // Sửa ghi thẳng bảng, không mã, không so phiên bản: chỉ gửi lại ngay khi cùng nội dung với lần kẹt (lệnh cũ tới muộn cũng
  // ghi đúng giá trị đó); nội dung khác thì chờ 2 phút để lệnh cũ không ghi đè giá trị mới.
  if (input.id) return pending.meta?.[ADJUSTMENT_PAYLOAD] === adjustmentFingerprint(input) ? { outcome: 'not-written', serverDedupesRequestKey: true } : { outcome: 'not-written' };
  if (pending.meta?.[ADJUSTMENT_CLIENT_ID] === true && pending.requestKey) {
    const { data, error } = await supabase.from("salary_adjustments").select("id,kind,label,amount,note").eq("id", pending.requestKey).maybeSingle();
    if (error) throw error;
    // Chưa có khoản mang mã đó: gửi lại cùng mã ngay (khoá chính chặn khoản thứ hai nếu lệnh cũ rốt cuộc đã tới).
    if (!data) return { outcome: 'not-written', serverDedupesRequestKey: true };
    if (adjustmentFingerprint(data) === adjustmentFingerprint(input)) return { result: { id: data.id } };
    return { outcome: 'already-written', message: `Khoản ${data.kind === 'DEDUCTION' ? 'trừ' : 'thưởng'} "${data.label ?? ''}" đã được lưu ở lần gửi trước (nội dung lúc đó khác nội dung đang lưu). Kiểm tra bảng lương trước khi thêm lại.`, recordIds: [data.id] };
  }
  // Dấu bản trước: tra gần đúng các khoản thêm tay của dòng lương này, tạo sau giờ kẹt, mới nhất trước.
  const { data: monthly, error: monthlyError } = await supabase.from("salary_monthly").select("id")
    .eq("staff_id", input.staffId).eq("period_month", input.periodMonth).limit(1).maybeSingle();
  if (monthlyError) throw monthlyError;
  if (!monthly?.id) return { outcome: 'not-written' };
  const since = new Date(Date.parse(pending.startedAt) - ADJUSTMENT_CLOCK_SKEW_MS).toISOString();
  const until = new Date(Date.parse(pending.activeAt ?? pending.startedAt) + ADJUSTMENT_CLOCK_SKEW_MS).toISOString();
  const { data: rows, error } = await supabase.from("salary_adjustments").select("id,label,created_at")
    .eq("salary_monthly_id", monthly.id).eq("source", "MANUAL").gte("created_at", since).lte("created_at", until)
    .order("created_at", { ascending: false }).limit(5);
  if (error) throw error;
  if (!Array.isArray(rows)) throw new TypeError('Chưa đọc được các khoản thưởng/trừ để đối chiếu.');
  if (!rows.length) return { outcome: 'not-written' };
  return { outcome: 'already-written', message: 'Có thể khoản thưởng/trừ đã được lưu ở lần gửi trước. Kiểm tra bảng lương trước khi thêm lại.', recordIds: rows.map(row => row.id as string) };
}

export const useSaveSalaryAdjustment = () => {
  const qc = useQueryClient();
  const guard = useRef(persistentFinancialWorkflow('salary-adjustment',{scope:'actor'}));
  return useMutation({
    mutationFn: async (input: SaveAdjustmentInput) => {
      // Phiên đọc TRƯỚC khi ghi dấu: hết phiên thì chưa có gì được ghi, không để lại dấu.
      const user = await getSessionUser();
      if (!user) throw {code:"PGRST301",message:"Not authenticated"};
      let resend = false;
      return guard.current.run(`${input.ownerId}-${input.staffId}-${input.periodMonth}-${input.id ?? 'new'}`, 'lưu khoản thưởng/trừ', async (progress) => {
      if (input.id) {
        const { data, error } = await supabase
          .from("salary_adjustments")
          .update({ kind: input.kind, label: input.label, amount: Math.abs(input.amount), note: input.note ?? null })
          .eq("id", input.id).select('id').maybeSingle();
        if (error) throw error;
        // Khớp 0 dòng (đã xoá, hoặc RLS không cho sửa) = chưa ghi gì: từ chối rõ, không giữ dấu.
        if (!data) throw new FinancialWorkflowError('Không tìm thấy khoản thưởng/trừ này hoặc bạn không có quyền sửa. Tải lại bảng lương rồi thử lại.', 'failure', []);
        if (data.id !== input.id) throw new TypeError('Unconfirmed salary adjustment update');
        return data;
      }
      const monthlyId = await ensureMonthly(input.ownerId, input.staffId, input.periodMonth, progress);
      const { data, error } = await supabase.from("salary_adjustments").insert({
        // Mã khoản = mã yêu cầu của dấu: gửi lại sau một lần chưa rõ kết quả không tạo khoản thứ hai (khoá chính).
        id: progress.requestKey,
        user_id: input.ownerId,
        salary_monthly_id: monthlyId,
        kind: input.kind,
        label: input.label,
        amount: Math.abs(input.amount),
        note: input.note ?? null,
        source: "MANUAL",
        // thiếu nhãn org = dòng thưởng tay hiện cho mọi công ty (xem orgOfStaff)
        organization_id: await orgOfStaff(input.staffId),
      }).select('id').single();
      if (resend && String((error as { code?: unknown } | null)?.code ?? '') === '23505') {
        throw new FinancialAlreadyRecordedError('Khoản thưởng/trừ đã được lưu ở lần gửi trước. Kiểm tra bảng lương trước khi thêm lại.', [progress.requestKey]);
      }
      if (error) throw error;
      if (!data?.id) throw new TypeError('Unconfirmed salary adjustment create');
      return data;
    }, async pending => {
      const verdict = await reconcileSalaryAdjustment(input, pending);
      resend = verdict !== null && 'outcome' in verdict && verdict.outcome === 'not-written';
      return verdict;
    }, undefined, { meta: input.id ? { [ADJUSTMENT_PAYLOAD]: adjustmentFingerprint(input) } : { [ADJUSTMENT_CLIENT_ID]: true } });
    },
    onSuccess: (_result, input) => {
      qc.invalidateQueries({ queryKey: ["manager-salary"] });
      toast.success(`Đã lưu khoản ${input.kind === "BONUS" ? "thưởng" : "trừ"} ${input.label}.`);
    },
    meta: {handlesFeedback:true},
  });
};

export const useDeleteSalaryAdjustment = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const { data, error } = await supabase.from("salary_adjustments").delete().eq("id", id).select('id,label');
      if (error) throw error;
      if (!Array.isArray(data) || data.length > 1 || data.some(row => row.id !== id)) throw new TypeError('Unconfirmed salary adjustment delete');
      return {changed:data.length > 0, label:data[0]?.label};
    },
    onError: (error:unknown) => toast.error(workflowErrorMessage(error, "xóa khoản thưởng/trừ")),
    onSuccess: (result) => {
      qc.invalidateQueries({ queryKey: ["manager-salary"] });
      if (result.changed) toast.success(`Đã xóa khoản thưởng/trừ ${result.label ?? ''} khỏi bảng lương.`);
      else toast.info('Không có khoản thưởng/trừ nào được xóa. Tải lại bảng lương để kiểm tra.');
    },
  });
};

// Bật/tắt cờ "không tính thưởng" cho MỘT việc. Dòng vẫn hiện trong bảng kê
// nhưng thưởng về 0đ (và không kích hoạt phụ cấp CN/Lễ nữa) — xem migration
// 20260720140000_jobs_exclude_from_salary.
export const useToggleJobExcluded = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ jobId, excluded }: { jobId: string; excluded: boolean }) => {
      const { data, error } = await supabase.from("jobs")
        .update({ exclude_from_salary: excluded })
        .eq("id", jobId).select('id,exclude_from_salary').maybeSingle();
      if (error) throw error;
      if (data?.id !== jobId || data.exclude_from_salary !== excluded) throw new TypeError('Unconfirmed job salary status');
      return excluded;
    },
    onSuccess: (excluded) => {
      qc.invalidateQueries({ queryKey: ["manager-salary"] });
      toast.success(excluded ? "Đã bỏ việc này khỏi thưởng" : "Đã tính thưởng lại cho việc này");
    },
    onError: (error: unknown) => toast.error(workflowErrorMessage(error, "cập nhật cách tính thưởng của công việc")),
  });
};

/**
 * E13 cho từng cổ đông có dòng lương CHƯA chốt, NGAY TRƯỚC mọi nhánh chốt (canonical lẫn lùi legacy):
 * máy chủ đóng băng Y_m + D_m + thực nhận sẽ chốt. Số trả về lệch số đang chốt ⇒ dừng, KHÔNG chốt.
 * Không ghi vào progress.completed: bản đóng băng chưa kèm chốt lương là vô hại (lần chốt sau huỷ
 * và đóng băng lại), nên lỗi ở bước này là từ chối chắc chắn, lần bấm sau dùng khoá mới.
 */
async function freezeShareholderSalaries(managers: SalManager[], periodMonth: string, progress: FinancialWorkflowProgress): Promise<void> {
  for (const m of managers) {
    const plan = salaryFreezePlanFor(m);
    if (!plan) continue;
    progress.stage = `chốt phần lợi nhuận trong lương của ${m.name}`;
    let result: SalaryFreezeResult;
    try {
      result = await freezeSalaryProfitSettlement({
        staffId: m.id, periodMonth, ...plan, idempotencyKey: salaryFreezeKey(progress.requestKey, m.id),
      });
    } catch (error) {
      throw salaryProfitFailure(error, "salary_freeze", m.name);
    }
    const problem = salaryFreezeProblem(m, plan, result);
    if (problem) throw problem;
  }
}

/** Số lợi nhuận vừa đổi dưới tay ⇒ tải lại bảng lương để người dùng thấy số mới trước khi bấm lại. */
const reloadSalaryOnProfitChange = (qc: QueryClient, error: unknown) => {
  if (error instanceof SalaryProfitStopError && error.reload) qc.invalidateQueries({ queryKey: ["manager-salary"] });
};

// Chốt tháng: upsert salary_monthly LOCKED (đóng băng số) + snapshot bảng kê.
export const useLockSalaryMonth = () => {
  const qc = useQueryClient();
  const guard = useRef(persistentFinancialWorkflow('salary-lock',{scope:'actor'}));
  return useMutation({
    meta: { handlesFeedback: true },
    mutationFn: async ({ ownerId, periodMonth, managers }: { ownerId: string; periodMonth: string; managers: SalManager[] }) => {
      // Hoa hồng còn ở sổ thật chưa chi: dừng TRƯỚC khi đóng băng phần cổ đông hay gửi gì lên máy chủ
      // (lock_salary_month_v2 cũng từ chối; nhánh ghi cũ bên dưới thì không tự kiểm).
      const commissionBlock = commissionLockBlock(managers);
      if (commissionBlock) throw new FinancialWorkflowError(commissionBlock, 'failure', []);
      // Phiên đọc TRƯỚC khi ghi dấu: hết phiên thì chưa có gì được ghi, không để lại dấu.
      const user = await getSessionUser();
      if (!user) throw {code:"PGRST301",message:"Not authenticated"};
      const monthLabel = `${periodMonth.slice(5,7)}/${periodMonth.slice(0,4)}`;
      // Lần gửi lại sau một lần chưa rõ kết quả (cách B): lock_salary_month_v2 khoá công ty TRƯỚC khi tra mã yêu cầu
      // (production 25/11/2026), cùng mã cùng nội dung ⇒ trả kết quả cũ. Gửi lại chỉ đi đường có mã, không rơi sang
      // nhánh ghi cũ.
      let resend = false;
      return guard.current.run(`lock-${ownerId}-${periodMonth}`, `chốt bảng lương tháng ${monthLabel}`, async (progress) => {
      const nowIso = new Date().toISOString();

      // Sổ tổng: đóng băng phần lợi nhuận của cổ đông TRƯỚC cả hai nhánh chốt bên dưới.
      await freezeShareholderSalaries(managers, periodMonth, progress);

      // Canonical lock_salary_month_v1: server ATOMIC + 2 guard (D2b) — chặn khi
      // lợi nhuận tháng chưa chốt (phần đầu tư), và liệt kê phiếu HH thiếu sổ quỹ.
      // Duyệt HH qua writer chuẩn (không raw UPDATE). Flag OFF → fallback legacy.
      const canonicalManagers = managers.map((m) => {
        const c = m.calc || salCalc(m);
        const contractBonus = contractBonusOf(m.bonusAuto);
        return {
          staff_id: m.id,
          base_salary: m.base,
          work_bonus: c.autoSum - contractBonus,
          contract_bonus: contractBonus,
          commission_total: m.commission,
          investment_profit: m.investment,
          adjustments_total: c.adjSum,
          advances_total: m.advance,
          room_rent: m.roomRent,
          gross_total: c.gross,
          take_home: c.takehome,
          paid: m.paid,
          commission_voucher_ids: salaryLockVoucherIds(m),
          support_parts:(m.commissionItems || []).flatMap(x=>x.support?.part ? [{source_id:x.support.part.source_id,item_id:x.support.part.item_id,proof_hash:x.support.part.proof_hash}] : []),
          ledger: m.ledger,
        };
      });
      // v2 (migration 20260927155251) = v1 + ghi dấu "đã tính vào lương kỳ này" cho mọi
      // phiếu hoa hồng gửi kèm (cả đã duyệt), để không phiếu nào vào lương hai lần.
      // Thiếu v2 trên máy chủ KHÔNG được rơi về đường legacy: legacy không ghi dấu.
      const canonical = await supabase.rpc("lock_salary_month_v2", {
        p_period_month: periodMonth,
        p_managers: rpcNullable(canonicalManagers),
        p_idempotency_key: progress.requestKey,
      });
      if (!canonical.error) {
        const count = jsonProp(canonical.data, 'locked_count');
        if (jsonProp(canonical.data, "state") !== "LOCKED" || jsonProp(canonical.data, 'period_month') !== periodMonth || typeof count !== 'number' || !Number.isInteger(count) || count < 0) throw new TypeError("Unconfirmed salary lock");
        return {count};
      }
      if (resend && String(canonical.error.code ?? '') === '23505') {
        throw new FinancialAlreadyRecordedError(`Bảng lương tháng ${monthLabel} đã được chốt ở lần gửi trước (số liệu lúc đó khác số đang chốt). Tải lại bảng lương để kiểm tra trước khi làm tiếp.`);
      }
      if (resend || isMissingRpc(canonical.error)) {
        throw canonical.error;
      }
      if (!isCanonicalFallbackSignal(canonical.error)) {
        throw canonical.error;
      }

      if(await salaryBridgeRequired(managers.map(m=>m.id),periodMonth)) throw canonical.error;
      // Chốt lương → DUYỆT (đã thanh toán) luôn các phiếu hoa hồng CHƯA DUYỆT đang
      // tính vào HH Sale (commissionItems mang voucherId của phiếu nháp).
      const commVoucherIds = Array.from(new Set(
        managers.flatMap(salaryLockVoucherIds)
      ));
      if (commVoucherIds.length) {
        const { data: approvedRows, error: cErr } = await supabase
          .from("income_expenses")
          .update({ approval_status: "APPROVED", approved_at: nowIso, approved_by: user.id })
          .in("id", commVoucherIds)
          .neq("approval_status", "APPROVED")
          .select("id,approval_status");
        if (cErr) throw cErr;
        if (!Array.isArray(approvedRows) || new Set(approvedRows.map(row=>row.id)).size !== approvedRows.length || approvedRows.some(row=>!commVoucherIds.includes(row.id)||row.approval_status!=="APPROVED")) throw new FinancialWorkflowError('Chưa xác nhận được kết quả duyệt phiếu hoa hồng. Đối chiếu các phiếu trước khi chốt lại.','unknown',commVoucherIds.map(id=>({id,label:`Phiếu hoa hồng cần đối chiếu: ${id}`})));
        progress.completed.push(...approvedRows.map(row => ({id:row.id,label: `Đã cập nhật duyệt phiếu hoa hồng ${row.id}`})));
        if(approvedRows.length !== commVoucherIds.length){
          const {data: currentRows,error: readError}=await supabase.from("income_expenses").select("id,approval_status").in("id",commVoucherIds);
          if(readError)throw readError;
          if(!Array.isArray(currentRows)||currentRows.length!==commVoucherIds.length||new Set(currentRows.map(row=>row.id)).size!==commVoucherIds.length||currentRows.some(row=>!commVoucherIds.includes(row.id)||row.approval_status!=="APPROVED")) throw new FinancialWorkflowError('Chưa xác nhận đủ phiếu hoa hồng đã duyệt. Đối chiếu các phiếu trước khi chốt lại.','unknown',commVoucherIds.map(id=>({id,label:`Phiếu hoa hồng cần đối chiếu: ${id}`})));
        }
      }

      for (const m of managers) {
        const c = m.calc || salCalc(m);
        const contractBonus = contractBonusOf(m.bonusAuto);
        const workBonus = c.autoSum - contractBonus;
        const { data: row, error } = await supabase
          .from("salary_monthly")
          .upsert(
            {
              user_id: ownerId,
              staff_id: m.id,
              period_month: periodMonth,
              status: "LOCKED",
              base_salary: m.base,
              work_bonus: workBonus,
              contract_bonus: contractBonus,
              commission_total: m.commission,
              investment_profit: m.investment,
              adjustments_total: c.adjSum,
              advances_total: m.advance,
              room_rent: m.roomRent,
              gross_total: c.gross,
              take_home: c.takehome,
              paid: m.paid,
              locked_at: nowIso,
              locked_by: user.id,
            },
            { onConflict: "staff_id,period_month" }
          )
          .select("id, organization_id")
          .single();
        if (error) throw error;
        const monthlyId = row?.id;
        const monthlyOrg = row?.organization_id;
        if (!monthlyId) throw new TypeError('Unconfirmed salary month write');
        progress.completed.push({id: monthlyId, label: `Đã chốt số lương của ${m.name}`});
        progress.stage = `lưu bảng kê của ${m.name}`;
        const {error: removeError} = await (supabase.from("salary_work_ledger_snapshot").delete() as any).eq("salary_monthly_id", monthlyId);
        if (removeError) throw removeError;
        if (m.ledger.length) {
          const {error: snapshotError} = await supabase.from("salary_work_ledger_snapshot").insert(
            withOrgAll(m.ledger.map((r) => ({
              user_id: ownerId,
              salary_monthly_id: monthlyId,
              staff_id: m.id,
              item_type: r.item_type,
              source_id: r.source_id,
              occurred_date: r.occurred_date,
              day_label: r.day_label,
              content: r.content,
              place: r.place,
              job_type_name: r.job_type_name,
              is_repair: r.is_repair,
              is_contract: r.is_contract,
              base_amount: r.base_amount,
              weekend_amount: r.weekend_amount,
              after_amount: r.after_amount,
              cash_amount: r.cash_amount,
              has_photo: r.has_photo,
              bonus_amount: r.bonus_amount,
              reason: r.reason,
            })), monthlyOrg)
          );
          if (snapshotError) throw snapshotError;
        }
        const {data:savedSnapshot,error:readSnapshotError}=await supabase.from("salary_work_ledger_snapshot")
          .select("item_type,source_id,occurred_date,day_label,content,place,job_type_name,is_repair,is_contract,base_amount,weekend_amount,after_amount,cash_amount,has_photo,bonus_amount,reason")
          .eq("salary_monthly_id",monthlyId);
        if(readSnapshotError)throw readSnapshotError;
        if(!Array.isArray(savedSnapshot)||savedSnapshot.length!==m.ledger.length)throw new TypeError("Chưa xác nhận đủ bảng kê của nhân viên sau khi chốt lương.");
        const snapshotKey=(value:Record<string,unknown>)=>JSON.stringify([
          value.item_type,value.source_id,value.occurred_date,value.day_label,value.content,value.place,value.job_type_name,
          value.is_repair,value.is_contract,financialReadNumber(value.base_amount),financialReadNumber(value.weekend_amount),
          financialReadNumber(value.after_amount),financialReadNumber(value.cash_amount),value.has_photo,financialReadNumber(value.bonus_amount),value.reason,
        ]);
        if(savedSnapshot.map(snapshotKey).sort().join("\n")!==m.ledger.map(snapshotKey).sort().join("\n"))throw new TypeError("Bảng kê đã lưu chưa khớp số liệu dùng để chốt lương.");
      }
      return {count:managers.length};
    }, async () => {
      resend = true;
      return { outcome: 'not-written', serverDedupesRequestKey: true };
    });
    },
    onError: (error: unknown) => reloadSalaryOnProfitChange(qc, error),
    onSuccess: (result, input) => {
      qc.invalidateQueries({ queryKey: ["manager-salary"] });
      invalidateProfitLedgerQueries(qc);
      if (result.count === 0) toast.info(`Không có nhân viên nào được chốt lương trong tháng ${input.periodMonth.slice(5,7)}/${input.periodMonth.slice(0,4)}.`);
      else toast.success(`Đã chốt lương tháng ${input.periodMonth.slice(5,7)}/${input.periodMonth.slice(0,4)} cho ${result.count} nhân viên.`);
    },
  });
};

export const useUnlockSalaryMonth = () => {
  const qc = useQueryClient();
  const guard = useRef(persistentFinancialWorkflow('salary-unlock',{scope:'actor'}));
  return useMutation({
    meta: { handlesFeedback: true },
    mutationFn: async ({ periodMonth, staffIds }: { periodMonth: string; staffIds: string[] }) => {
      // Cách C: lần bấm sau đọc trạng thái tháng của đúng các nhân viên đó. Không còn dòng nào khoá ⇒ đã mở (có thể do lần
      // gửi trước), không gửi; còn dòng khoá ⇒ gửi lại ngay cùng mã: unlock_salary_month_v2 khoá công ty TRƯỚC khi tra mã
      // (production 25/11/2026) và chỉ mở dòng đang LOCKED, nên gửi lại không mở hai lần. Gửi lại không rơi sang nhánh cũ.
      let resend = false;
      return guard.current.run(`unlock-${periodMonth}`, `mở khóa bảng lương tháng ${periodMonth.slice(5,7)}/${periodMonth.slice(0,4)}`, async (progress) => {
      // Canonical unlock (atomic + giữ organization_id); fallback legacy. v2 gỡ luôn dấu
      // "đã tính vào lương" của kỳ này để lần chốt sau tính lại được đúng các phiếu đó.
      const canonical = await supabase.rpc("unlock_salary_month_v2", {
        p_period_month: periodMonth,
        p_staff_ids: staffIds,
        p_idempotency_key: progress.requestKey,
      });
      if (!canonical.error) {
        const count = jsonProp(canonical.data, 'unlocked_count');
        if (jsonProp(canonical.data, "state") !== "DRAFT" || jsonProp(canonical.data, 'period_month') !== periodMonth || typeof count !== 'number' || !Number.isInteger(count) || count < 0) throw new TypeError("Unconfirmed salary unlock");
        return {count};
      }
      if (resend && String(canonical.error.code ?? '') === '23505') {
        throw new FinancialAlreadyRecordedError(`Bảng lương tháng ${periodMonth.slice(5,7)}/${periodMonth.slice(0,4)} đã được mở khoá ở lần gửi trước (danh sách nhân viên lúc đó khác). Tải lại bảng lương để kiểm tra.`);
      }
      if (resend || isMissingRpc(canonical.error)) {
        throw canonical.error;
      }
      if (!isCanonicalFallbackSignal(canonical.error)) throw canonical.error;

      if(await salaryBridgeRequired(staffIds,periodMonth)) throw canonical.error;
      const { data: rows, error: rowsError } = await (supabase
        .from("salary_monthly")
        .select("id") as any)
        .eq("period_month", periodMonth)
        .in("staff_id", staffIds);
      if (rowsError) throw rowsError;
      if (!Array.isArray(rows) || rows.some(r => typeof r?.id !== 'string')) throw new TypeError('Invalid salary month list');
      const ids = rows.map((r) => r.id as string);
      if (ids.length) {
        const {error: removeError} = await (supabase.from("salary_work_ledger_snapshot").delete() as any).in("salary_monthly_id", ids);
        if (removeError) throw removeError;
        progress.completed.push(...ids.map(id => ({id,label: `Đã gửi yêu cầu gỡ bảng kê của kỳ lương ${periodMonth}`})));
        const {data:remainingSnapshots,error:verifyRemovalError}=await supabase.from("salary_work_ledger_snapshot").select("salary_monthly_id").in("salary_monthly_id",ids);
        if(verifyRemovalError)throw verifyRemovalError;
        if(!Array.isArray(remainingSnapshots)||remainingSnapshots.length!==0)throw new TypeError("Chưa xác nhận bảng kê đã được gỡ. Chưa mở khóa số lương.");
        progress.stage = "mở khóa số lương";
        const {data:unlocked, error: unlockError} = await supabase.from("salary_monthly").update({ status: "DRAFT", locked_at: null, locked_by: null }).in("id", ids).select('id');
        if (unlockError) throw unlockError;
        if (!Array.isArray(unlocked) || unlocked.length !== ids.length || new Set(unlocked.map(row=>row.id)).size!==ids.length || unlocked.some(row => !ids.includes(row.id))) throw new TypeError('Unconfirmed salary rows unlock');
      }
      return {count:ids.length};
    }, async (): Promise<PendingReconciliation<{ count: number; alreadyUnlocked?: boolean }>> => {
      const { data, error } = await supabase.from("salary_monthly").select("id,status")
        .eq("period_month", periodMonth).in("staff_id", staffIds);
      if (error) throw error;
      if (!Array.isArray(data) || data.some((row: { status?: unknown }) => typeof row?.status !== 'string')) throw new TypeError('Chưa đọc được trạng thái bảng lương để đối chiếu.');
      if (!data.some((row: { status: string }) => row.status === 'LOCKED')) return { result: { count: 0, alreadyUnlocked: true } };
      resend = true;
      return { outcome: 'not-written', serverDedupesRequestKey: true };
    });
    },
    onSuccess: (result: { count: number; alreadyUnlocked?: boolean }, input) => {
      qc.invalidateQueries({ queryKey: ["manager-salary"] });
      invalidateProfitLedgerQueries(qc);
      if (result.alreadyUnlocked) toast.info(`Bảng lương tháng ${input.periodMonth.slice(5,7)}/${input.periodMonth.slice(0,4)} đã ở trạng thái mở khoá (có thể do lần gửi trước). Không gửi lại.`);
      else if (result.count === 0) toast.info(`Không có bảng lương đang khóa cần mở trong tháng ${input.periodMonth.slice(5,7)}/${input.periodMonth.slice(0,4)}.`);
      else toast.success(`Đã mở khóa lương tháng ${input.periodMonth.slice(5,7)}/${input.periodMonth.slice(0,4)} cho ${result.count} nhân viên.`);
    },
  });
};

export interface SalaryPayoutInput {
  ownerId: string;
  staffId: string;
  staffName: string;
  periodMonth: string;
  amount: number;
  account_id: string;
  voucher_date: string;
  note?: string | null;
  // Hoá đơn tiền phòng để gạch nợ (cấn trừ vào lương) khi trả lương. Nếu có &
  // còn nợ: phiếu chi lương TÁCH 2 dòng (thực nhận + tiền phòng) + tự tạo phiếu
  // thu gạch nợ (payment CT) vào CÙNG sổ quỹ → hoá đơn phòng thành ĐÃ THU, và sổ
  // quỹ net = đúng tiền thực nhận (chi gross − thu tiền phòng).
  rentInvoice?: {
    invoiceId: string;
    roomId: string | null;
    buildingId: string | null;
    contractId: string | null;
    amount: number; // tiền phòng khấu trừ (total_amount hoá đơn)
    /** Nợ còn của hoá đơn lúc tải bảng lương — máy chủ kẹp tiền phòng theo số này. */
    remaining?: number | null;
  } | null;
  /**
   * Phần lợi nhuận của phiếu (LUỸ KẾ của tháng) khi người nhận là cổ đông — dựng bằng
   * salaryProfitQuoteFor. Có ⇒ báo giá E15 với ĐÚNG khoá của salary_payout_v1 ngay trước khi lập
   * phiếu. null/thiếu = nhân viên thường: trả như cũ, không báo giá.
   */
  profitQuote?: SalaryProfitQuoteSelection | null;
}

/**
 * E15 ngay trước MỌI nhánh lập phiếu lương (canonical lẫn lùi legacy), cùng người gọi, khoá trả
 * lương = `progress.requestKey` (đúng p_idempotency_key gửi salary_payout_v1), khoá báo giá MỚI mỗi
 * lần. Lỗi / báo trước "cần xem lại" ⇒ dừng, CHƯA lập phiếu. Báo giá mồ côi vô hại (lần sau huỷ).
 */
async function quoteShareholderPayout(input: SalaryPayoutInput, selection: SalaryProfitQuoteSelection, progress: FinancialWorkflowProgress): Promise<void> {
  progress.stage = `ghi trước phần lợi nhuận trong phiếu lương của ${input.staffName}`;
  let quote: SalaryQuoteResult;
  try {
    quote = await quoteSalaryProfitPayout({
      staffId: input.staffId,
      periodMonth: input.periodMonth,
      investmentSelected: selection.investmentSelected,
      offsetSelected: selection.offsetSelected,
      expectedVoucherAmount: salaryVoucherTotal(input.amount, input.rentInvoice),
      payoutKey: progress.requestKey,
      idempotencyKey: salaryQuoteKey(progress.requestKey),
    });
  } catch (error) {
    throw salaryProfitFailure(error, "salary_quote", input.staffName);
  }
  const problem = salaryQuoteProblem(quote, input.staffName);
  if (problem) throw problem;
}

function requireSalaryVoucherState(receipt:{approval_status:string|null;posting_status:string|null}):void {
  if (!['UNAPPROVED','APPROVED','CANCELLED'].includes(receipt.approval_status ?? '') || !['UNPOSTED','POSTED','REVERSED','NOT_APPLICABLE'].includes(receipt.posting_status ?? '')) throw new TypeError("Unconfirmed salary voucher state");
}

/**
 * Dấu vân tay của lần lập phiếu chi lương (đợt 6). salary_payout_v1 (production 25/11/2026) băm nhân viên, kỳ, thực nhận,
 * công ty, hoá đơn và tiền phòng khấu trừ; KHÔNG băm sổ quỹ, ngày chi và ghi chú. Cùng mã gửi lại với ba trường đó đã đổi
 * thì máy chủ trả phiếu cũ mang giá trị cũ, nên lượt đối chiếu không được đổi chúng.
 */
const salaryPayoutPrint = (input: SalaryPayoutInput) => ({
  hashed: payloadFingerprint([input.staffId, input.periodMonth, input.amount, input.rentInvoice?.invoiceId ?? null, input.rentInvoice ? num(input.rentInvoice.amount) : null]),
  rest: payloadFingerprint([input.account_id, input.voucher_date, input.note ?? null]),
});

export const useSalaryPayout = (options?: {silent?: boolean}) => {
  const qc = useQueryClient();
  const guard = useRef(persistentFinancialWorkflow('salary-payout',{scope:'actor'}));
  return useMutation({
    meta: { handlesFeedback: true },
    mutationFn: async (input: SalaryPayoutInput) => {
      // Phiên đọc TRƯỚC khi ghi dấu: hết phiên thì chưa có gì được ghi, không để lại dấu.
      const user = await getSessionUser();
      if (!user) throw {code:"PGRST301",message:"Not authenticated"};
      const meta = (user.user_metadata ?? {}) as Record<string, any>;
      const creatorName: string = meta.full_name || meta.name || user.email || "Người dùng";
      const print = salaryPayoutPrint(input);
      // Cách B: gửi lại cùng mã yêu cầu. salary_payout_v1 khoá công ty TRƯỚC khi tra mã (production 25/11/2026): lệnh cũ
      // còn chạy thì lệnh gửi lại chờ rồi nhận phiếu cũ. Lượt gửi lại chỉ đi đường có mã, không rơi sang nhánh ghi cũ.
      let resend = false;
      // Tên thao tác lưu vào dấu và nhật ký hộp cảnh báo: không chứa tên nhân viên.
      return guard.current.run(`${input.staffId}-${input.periodMonth}`, 'lập phiếu chi lương', async (progress) => {

      // Sổ tổng: cổ đông ⇒ báo giá phần lợi nhuận của phiếu TRƯỚC cả hai nhánh lập phiếu bên dưới.
      if (input.profitQuote) {
        try { await quoteShareholderPayout(input, input.profitQuote, progress); }
        catch (error) {
          // Lần gửi lại: báo giá hỏng (kể cả bị từ chối) chưa nói được gì về lần gửi trước, có thể đã lập phiếu. Giữ dấu và
          // đúng mã yêu cầu, không để lỗi "chưa lập phiếu" của báo giá gỡ dấu rồi lần bấm sau lập phiếu thứ hai.
          if (resend) throw new FinancialWorkflowError('Chưa gửi lại được phần lợi nhuận trong phiếu lương; lần gửi trước có thể đã lập phiếu. Bấm lại để đối chiếu (gửi lại đúng yêu cầu cũ, không lập phiếu thứ hai).', 'unknown', [], error);
          throw error;
        }
      }

      // Canonical salary_payout_v1 (t5_12): ATOMIC toàn chuỗi — phiếu chi (tách
      // 2 dòng khi gạch nợ) + payment CT + phiếu thu đối ứng + stamp payout_voucher,
      // đi qua ENGINE DUYỆT (state PENDING_APPROVAL — người duyệt ký mới thành chi
      // thật; trigger a70 tự gạch paid khi duyệt). Server tự clamp tiền phòng theo
      // nợ còn lại. Flag OFF → "chưa bật" → fallback legacy cascade bên dưới.
      const canonical = await supabase.rpc("salary_payout_v1", {
        p_staff_id: input.staffId,
        p_period_month: input.periodMonth,
        p_take_home: input.amount,
        p_account_id: input.account_id,
        p_voucher_date: input.voucher_date,
        p_note: rpcNullable(input.note ?? null),
        p_idempotency_key: progress.requestKey,
        p_rent_invoice_id: input.rentInvoice?.invoiceId ?? undefined,
        p_rent_amount: input.rentInvoice ? num(input.rentInvoice.amount) : undefined,
      });
      if (!canonical.error) {
        const id = jsonProp(canonical.data, "salary_voucher_id");
        if (typeof id !== "string" || !id) throw new TypeError("Unconfirmed salary payout");
        const receipt = await readCreatedVoucherReceipt({id});
        const code = receipt.code ? ` ${receipt.code}` : '';
        // Máy chủ đã trả mã phiếu nên phiếu đã lập. Đọc lại hỏng (readCreatedVoucherReceipt nuốt lỗi đọc, trả trạng thái
        // rỗng) ở lần gửi đầu không còn khoá: dấu giữ lại KHÔNG kèm mã, lần bấm sau gửi lại đúng mã này, máy chủ trả lại đúng
        // phiếu đó rồi đọc lại. Không gỡ dấu ở đây: máy chủ không chặn phiếu lương thứ hai cho cùng kỳ, gỡ dấu thì lần bấm
        // sau sẽ là lượt mới.
        if (!resend && receipt.approval_status === null && receipt.posting_status === null) {
          throw new FinancialWorkflowError(`Đã lập phiếu chi lương${code} (mã ${id}) nhưng chưa đọc lại được trạng thái phiếu. Bấm lại để đối chiếu: hệ thống gửi lại đúng yêu cầu cũ, máy chủ trả lại đúng phiếu này, không lập phiếu thứ hai.`, 'unknown', []);
        }
        // Gửi lại mà máy chủ trả phiếu cũ: máy chủ không so sổ quỹ và ngày chi, nên kiểm lại. Dấu bản trước không mang dấu vân
        // tay để chặn đổi hai trường đó từ trước.
        if (resend && receipt.approval_status !== null) {
          const { data: saved, error: savedError } = await supabase.from("income_expenses").select("account_id,voucher_date").eq("id", id).maybeSingle();
          if (!savedError && saved && (saved.account_id !== input.account_id || String(saved.voucher_date ?? '').slice(0, 10) !== input.voucher_date)) {
            throw new FinancialAlreadyRecordedError(`Phiếu chi lương${code} đã được lập ở lần gửi trước với sổ quỹ hoặc ngày chi khác lần này. Mở phiếu để kiểm tra trước khi lập thêm.`, [id]);
          }
        }
        // Từ đây phiếu mang mã: trạng thái đọc được mà sai (hoặc đọc lại vẫn hỏng ở lần gửi lại) ⇒ ghi dở dang, dấu giữ mã
        // phiếu và lần bấm sau không lập phiếu khác (hàng rào biên nhận).
        progress.completed.push({id,label: 'Đã tạo phiếu chi lương'});
        requireSalaryVoucherState(receipt);
        return receipt;
      }
      // Gửi lại mà máy chủ báo mã đã dùng với nội dung khác: 23505 ở nhánh thường (canonical_write_operations), PT409
      // SALARY_REQUEST_CHANGED ở nhánh có phần hỗ trợ tiền phòng (rent_support_salary_payments). Cả hai chỉ có khi lần
      // trước đã ghi xong trong cùng giao dịch.
      if (resend && (String(canonical.error.code ?? '') === '23505' || (String(canonical.error.code ?? '') === 'PT409' && /SALARY_REQUEST_CHANGED/.test(String(canonical.error.message ?? ''))))) {
        throw new FinancialAlreadyRecordedError('Phiếu chi lương của nhân viên này trong kỳ đã được lập ở lần gửi trước (nội dung lúc đó khác nội dung đang gửi). Mở danh sách phiếu chi lương để kiểm tra trước khi lập thêm.');
      }
      // Gửi lại không bao giờ rơi sang nhánh ghi cũ: nhánh đó không có mã yêu cầu nên sẽ lập phiếu thứ hai.
      if (resend || !isCanonicalFallbackSignal(canonical.error)) {
        throw canonical.error;
      }

      if(await salaryBridgeRequired([input.staffId],input.periodMonth)) throw canonical.error;
      // --- Tiền phòng gạch nợ: đọc lại hoá đơn (remaining tươi) để chốt số thu ---
      let rentCollect = 0;
      let rentInv: any = null;
      if (input.rentInvoice?.invoiceId) {
        const { data: invFresh, error: invoiceError } = await (supabase
          .from("invoices")
          .select(
            "id, user_id, organization_id, invoice_number, building_id, room_id, contract_id, total_amount, remaining_amount, room:rooms!invoices_room_id_fkey(name), building:buildings!invoices_building_id_fkey(name)",
          )
          .eq("id", input.rentInvoice.invoiceId)
          .is("deleted_at", null)
          // Không gạch nợ lên hoá đơn đã huỷ (nút Xoá đã gôm về Huỷ 09/2026).
          .neq("status", "CANCELLED")
          .single() as any);
        if (invoiceError) throw invoiceError;
        if (!invFresh || invFresh.id !== input.rentInvoice.invoiceId) throw new TypeError("Chưa đọc được đúng hóa đơn tiền phòng để đối chiếu");
        const remaining = financialReadNumber(invFresh.remaining_amount);
        rentCollect = Math.min(num(input.rentInvoice.amount), remaining);
        if (rentCollect > 0) rentInv = invFresh;
        else rentCollect = 0;
      }

      // toà chung hệ thống (toà ảo — hiện là "Kho Văn Phòng Chung")
      const { data: chung, error: buildingError } = await (supabase
        .from("buildings").select("id, organization_id") as any)
        .eq("user_id", input.ownerId)
        .eq("is_virtual", true).is("deleted_at", null)
        .order("created_at", { ascending: true }).limit(1).maybeSingle();
      if (buildingError) throw buildingError;
      const organizationId = (chung as { organization_id?: string } | null)
        ?.organization_id;
      if (!chung?.id || !organizationId) {
        throw new Error("Không xác định được tổ chức cho phiếu chi lương");
      }

      // hạng mục "Lương quản lý"
      const salaryTypeName = "Lương quản lý";
      const findSalaryType = async (): Promise<string | null> => {
        const { data: typeRows, error: typeLookupError } = await (supabase
          .from("income_expense_types")
          .select("id, name") as any)
          .eq("organization_id", organizationId)
          .eq("type", "expense");
        if (typeLookupError) throw typeLookupError;
        if(!Array.isArray(typeRows)||typeRows.some(row=>typeof row?.id!=='string'||!row.id||typeof row.name!=='string'))throw new TypeError('Unconfirmed salary category list');
        return (
          (typeRows as Array<{ id: string; name: string }>).find(
            (row) => nrm(row.name) === nrm(salaryTypeName),
          )?.id ?? null
        );
      };

      let typeId = await findSalaryType();
      if (!typeId) {
        const { data: created, error } = await supabase
          .from("income_expense_types")
          .insert({
            user_id: input.ownerId,
            organization_id: organizationId,
            name: salaryTypeName,
            type: "expense",
            category: "Lương",
            is_default: false,
            is_deposit: false,
          })
          .select("id").single();
        if (error?.code === "23505") {
          typeId = await findSalaryType();
        } else if (error) {
          throw error;
        } else {
          typeId = (created as { id: string }).id;
        }
      }
      if (!typeId) {
        throw new Error("Không thể xác định hạng mục Lương quản lý trong tổ chức");
      }

      const name = input.note?.trim() || `Lương: ${input.staffName}`;
      const { data: voucher, error: vErr } = await supabase
        .from("income_expenses")
        .insert({
          user_id: user.id,
          creator_name: creatorName,
          type: "EXPENSE",
          name,
          building_id: chung.id,
          organization_id: organizationId,
          account_id: input.account_id,
          salary_staff_id: input.staffId,
          business_result_accounting: false,
          attachments: [],
          repeat_cycle: "NONE",
          repeat_infinity: false,
          repeat_count: 0,
          repeat_remaining: 0,
          voucher_date: input.voucher_date,
        })
        .select("id").single();
      if (vErr) throw vErr;
      if (!voucher?.id) throw new TypeError("Unconfirmed salary voucher");
      progress.completed.push({id:voucher.id,label:`Đã tạo phiếu chi lương cho ${input.staffName}`});
      progress.stage = "lưu các khoản trong phiếu lương";

      // Phiếu chi lương: nếu gạch nợ tiền phòng → TÁCH 2 dòng (thực nhận + tiền
      // phòng) ⇒ tổng phiếu chi = gross (thực nhận + tiền phòng). Ngược lại 1 dòng.
      const salItems: any[] = [
        {
          income_expense_id: (voucher as any).id,
          income_expense_type_id: typeId,
          organization_id: organizationId,
          accounting_class: "PNL",
          description: rentCollect > 0 ? `Tiền thực nhận — ${name}` : (input.note ?? null),
          quantity: 1,
          unit_price: input.amount,
          start_date: input.voucher_date,
          end_date: input.voucher_date,
        },
      ];
      if (rentCollect > 0) {
        salItems.push({
          income_expense_id: (voucher as any).id,
          income_expense_type_id: typeId,
          organization_id: organizationId,
          accounting_class: "PNL",
          description: `Tiền phòng (khấu trừ) · HĐ ${rentInv.invoice_number ?? ""}`.trim(),
          quantity: 1,
          unit_price: rentCollect,
          start_date: input.voucher_date,
          end_date: input.voucher_date,
        });
      }
      const { error: itErr } = await supabase
        .from("income_expense_items")
        .insert(withOrgAll(salItems, organizationId));
      if (itErr) throw itErr;

      // --- Phiếu THU gạch nợ tiền phòng (cấn trừ vào lương) vào CÙNG sổ quỹ ---
      // Mirror useBulkRecordPayment: 1 payment (method CT) đánh dấu hoá đơn ĐÃ THU
      // (trigger recompute) + 1 phiếu thu INCOME vào sổ quỹ. user_id = chủ hoá đơn
      // để khớp RLS (giống thu tiền thường).
      if (rentCollect > 0 && rentInv) {
        const invOwner = (rentInv as any).user_id as string;
        const rentOrganizationId = (rentInv as any).organization_id as
          | string
          | null;
        if (!rentOrganizationId) {
          throw new Error("Không xác định được tổ chức của hóa đơn tiền phòng");
        }

        // loại thu doanh thu (không phải cọc)
        const { data: incTypes, error: incomeTypesError } = await (supabase
          .from("income_expense_types")
          .select("id, is_default, name, is_deposit") as any)
          .eq("organization_id", rentOrganizationId)
          .eq("type", "income").limit(100);
        if (incomeTypesError) throw incomeTypesError;
        const revenueTypes = ((incTypes || []) as any[]).filter((x) => !x.is_deposit);
        const incomeTypeId =
          revenueTypes.find((x) => x.is_default)?.id ||
          revenueTypes.find((x) => nrm(x.name) === nrm("Thu tiền hóa đơn"))?.id ||
          [...revenueTypes].sort((a, b) => (a.name ?? "").localeCompare(b.name ?? ""))[0]?.id;
        if (!incomeTypeId) throw new Error('Chưa có loại thu (không phải cọc) trong "Loại thu/chi".');

        const roomNm = (rentInv as any).room?.name ?? "";
        const bldNm = (rentInv as any).building?.name ?? "";

        const { data: payRow, error: payErr } = await supabase
          .from("payments")
          .insert({
            user_id: invOwner,
            organization_id: rentOrganizationId,
            invoice_id: (rentInv as any).id,
            amount: rentCollect,
            payment_method: "CT",
            payment_date: input.voucher_date,
            notes: `Khấu trừ vào lương ${input.staffName}`,
          } as any)
          .select("id").single();
        if (payErr) throw payErr;
        progress.completed.push({id:payRow.id,label:"Đã ghi nhận khoản khấu trừ tiền phòng"});
        progress.stage = "lập phiếu thu khấu trừ tiền phòng";

        const { data: rentVoucher, error: rvErr } = await supabase
          .from("income_expenses")
          .insert({
            user_id: invOwner,
            organization_id: rentOrganizationId,
            type: "INCOME",
            name: `Thu tiền phòng HĐ ${roomNm}${bldNm ? "/" + bldNm : ""} (khấu trừ lương ${input.staffName})`,
            building_id: (rentInv as any).building_id,
            room_id: (rentInv as any).room_id,
            contract_id: (rentInv as any).contract_id,
            account_id: input.account_id,
            invoice_id: (rentInv as any).id,
            payment_id: (payRow as any).id,
            voucher_date: input.voucher_date,
            payer_name: `${input.staffName} (khấu trừ lương)`,
            notes: `Cấn trừ tiền phòng vào lương ${input.staffName}`,
            approval_status: "APPROVED",
            creator_name: creatorName,
          } as any)
          .select("id").single();
        if (rvErr) throw rvErr;
        progress.completed.push({id:rentVoucher.id,label:"Đã tạo phiếu thu tiền phòng"});
        progress.stage = "lưu dòng phiếu thu tiền phòng";

        const { error: rItErr } = await supabase.from("income_expense_items").insert({
          income_expense_id: (rentVoucher as any).id,
          income_expense_type_id: incomeTypeId,
          organization_id: rentOrganizationId,
          accounting_class: "PNL",
          description: `Thu tiền phòng HĐ ${roomNm}`.trim(),
          quantity: 1,
          unit_price: rentCollect,
          start_date: input.voucher_date,
          end_date: input.voucher_date,
        });
        if (rItErr) throw rItErr;
      }

      // ghi nhận đã trả vào salary_monthly (paid = tiền thực nhận, KHÔNG gồm tiền phòng)
      const monthlyId = await ensureMonthly(input.ownerId, input.staffId, input.periodMonth, progress);
      progress.stage = "cập nhật số đã trả trong bảng lương";
      const { data: cur, error: paidReadError } = await (supabase.from("salary_monthly").select("paid").eq("id", monthlyId) as any).single();
      if (paidReadError) throw paidReadError;
      if (!cur) throw new TypeError("Unconfirmed salary paid amount");
      const newPaid = financialReadNumber(cur.paid) + input.amount;
      const {data: paidRow,error: paidUpdateError} = await supabase.from("salary_monthly").update({ paid: newPaid, payout_voucher_id: voucher.id }).eq("id", monthlyId).select("id,paid,payout_voucher_id").maybeSingle();
      if (paidUpdateError) throw paidUpdateError;
      if(!paidRow||paidRow.id!==monthlyId||financialReadNumber(paidRow.paid)!==newPaid||paidRow.payout_voucher_id!==voucher.id) throw new TypeError("Unconfirmed salary paid update");
      const receipt = await readCreatedVoucherReceipt(voucher);
      requireSalaryVoucherState(receipt);
      return receipt;
    }, async pending => {
      // Dấu mang mã phiếu: lần trước đã nhận phiếu mà trạng thái sai hoặc đọc lại vẫn hỏng (hoặc nhánh ghi cũ dở dang): giữ
      // dấu, không gửi, không lập phiếu khác; sau 2 phút người dùng tự xem phiếu đó và gỡ qua hộp cảnh báo.
      if (pending.completedIds.length) return null;
      resend = true;
      return { outcome: 'not-written', serverDedupesRequestKey: true };
    }, undefined, {
      meta: print,
      priorMismatch: pending => pending.meta?.hashed === print.hashed && pending.meta?.rest !== print.rest
        ? `Lần lập phiếu chi lương trước cho nhân viên này (gửi lúc ${formatPendingTime(pending.startedAt)}) chưa rõ kết quả. Máy chủ trả lại đúng phiếu của lần đó mà không xét sổ quỹ, ngày chi và ghi chú, nên chọn lại đúng như lần trước rồi bấm lại để đối chiếu; cần đổi thì kiểm tra danh sách phiếu chi lương trước.`
        : null,
    });
    },
    onError: (error: unknown) => reloadSalaryOnProfitChange(qc, error),
    onSuccess: (result, input) => {
      qc.invalidateQueries({ queryKey: ["manager-salary"] });
      qc.invalidateQueries({ queryKey: ["salary-pending-payouts"] });
      qc.invalidateQueries({ queryKey: ["income-expenses"] });
      qc.invalidateQueries({ queryKey: ["accounts-with-balance"] });
      qc.invalidateQueries({ queryKey: ["invoices"] });
      qc.invalidateQueries({ queryKey: ["invoice-statistics"] });
      qc.invalidateQueries({ queryKey: ["payments"] });
      // Phiếu lương của cổ đông gắn phần lợi nhuận vào sổ tổng (trigger F3) ⇒ số dư đổi.
      invalidateProfitLedgerQueries(qc);
      if (!options?.silent) { const feedback = createdVoucherFeedback(result); toast[feedback.kind](`${feedback.message} Người nhận: ${input.staffName}.`); }
    },
  });
};
