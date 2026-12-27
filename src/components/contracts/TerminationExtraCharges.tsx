import { useTerminationPricing } from "./TerminationPricing";
import { moveOutRent } from '@/lib/contract-lifecycle/renewalRent';
import { useEffect, useMemo, useRef, useState } from "react";
import { Plus, Trash2, Building2, Zap, Sparkles } from "lucide-react";
import { Input } from "@/components/ui/input";
import { CurrencyInput } from "@/components/ui/currency-input";
import { DateInput } from "@/components/ui/date-input";
import { Button } from "@/components/ui/button";
import { InlineSkeleton } from "@/components/loading/LoadingState";
import { useOrganization } from '@/contexts/OrganizationContext';
import { classifyDbError } from '@/lib/contracts/errors';
import { readActiveElectricMeter, readLatestApprovedReading, resolveMeterBilling } from '@/lib/meter-capture/service';
import { isCaptureBackedSource, meterSourceReference, type MeterBillingSource } from '@/lib/meter-capture/types';
import { MeterEvidenceThumb } from '@/components/meter-readings/MeterEvidenceThumb';
import { prorateAmount, calcProratedDays } from "@/lib/prorateCalculation";
import type { ExtraChargeItem } from "@/lib/contractValidation";
import type { ExtraChargesDraft } from "@/lib/contractExitSettlementDrafts";
import type { ContractWithRelations } from "@/types/contract";

/** Đồ hỏng, mất chờ nhập tiền. Điện phòng cũ có mã và số tiền máy chủ tính. */
export interface SuggestedChargeRow { name: string; amount: number; room_transfer_electric_charge_id?: string }

interface TerminationExtraChargesProps {
  contract: ContractWithRelations;
  /** Ngày thanh lý (move-out/forfeit) — mặc định cho ô "đến ngày" của dòng prorate. */
  chargeDate?: string;
  /** Emit mảng khoản thu thêm đã chuẩn hoá mỗi khi có thay đổi. */
  onChange: (items: ExtraChargeItem[]) => void;
  onValidityChange?: (valid: boolean) => void;
  /** Bỏ cọc: không bắt buộc chốt số điện — thiếu nguồn chỉ số thì không thu tiền điện thay vì chặn quyết toán. */
  meterOptional?: boolean;
  /** Món hư, mất chờ nhập tiền. Có nháp thì không tự chèn (dòng đã xoá sẽ sống lại), chỉ hiện nút để thêm. */
  suggestedRows?: SuggestedChargeRow[];
  /** Nháp đã lưu: điền lại các ô người dùng tự nhập lúc mở. */
  initialDraft?: ExtraChargesDraft | null;
  /** Emit trạng thái các ô tự nhập (để lưu nháp) mỗi khi có thay đổi. */
  onDraftChange?: (draft: ExtraChargesDraft) => void;
}

const NO_SUGGESTIONS: SuggestedChargeRow[] = [];
let customRowSeq = 0;
interface CustomRow {
  id: number;
  name: string;
  amount: number;
}

// Nháp quyết toán nhận tối đa 30 dòng, tên 200 ký tự: chừa chỗ cho dòng tự thêm.
const MAX_SUGGESTED_ROWS = 25;
const toCustomRow = ({ name, amount }: SuggestedChargeRow): CustomRow => ({ id: ++customRowSeq, name: name.slice(0, 200), amount });

function formatVND(value: number): string {
  return new Intl.NumberFormat("vi-VN").format(value);
}

function fmtDM(iso?: string): string {
  if (!iso) return "";
  const [y, m, d] = iso.split("-");
  return d && m ? `${d}/${m}` : iso;
}

/**
 * Khu vực "Thu thêm" dùng chung cho cả 2 chế độ thanh lý (rời phòng & bỏ cọc).
 * Bố cục dạng thẻ: cột nhãn — controls — số tiền (canh phải). Dòng đầu cho nhập
 * "ở từ ngày → đến ngày" để tự suy ra số ngày prorate. Component emit-only.
 */
export function TerminationExtraCharges({
  contract,
  chargeDate,
  onChange,
  onValidityChange,
  meterOptional = false,
  suggestedRows = NO_SUGGESTIONS,
  initialDraft,
  onDraftChange,
}: TerminationExtraChargesProps) {
  const { pricing, blocked, feedback } = useTerminationPricing(contract);
  const occupants = contract.contract_customers?.length || 1;
  const rent = moveOutRent(contract, chargeDate);
  // Cơ sở prorate tháng: tiền phòng + nước (×số người nếu HĐ áp) + PDV (nếu áp).
  const proratedBase = useMemo(
    () =>
      rent +
      (pricing.waterApplicable ? occupants * pricing.water : 0) +
      (pricing.pdvApplicable ? pricing.pdv : 0),
    [rent, occupants, pricing],
  );

  const { selectedOrganizationId: orgId } = useOrganization();
  const [meterSources, setMeterSources] = useState<MeterBillingSource[]>([]);
  const [meterLookup, setMeterLookup] = useState<'loading' | 'ready' | 'error'>('loading');
  const [meterError, setMeterError] = useState('');
  const [reload, setReload] = useState(0);
  const [currentReading, setCurrentReading] = useState<number | null>(null);
  // undefined: dùng số đầu tự lấy; null: người dùng xoá ô. Chỉ đồng hồ ghi tay sửa được, như trước 23/10.
  const [startOverride, setStartOverride] = useState<number | null | undefined>(undefined);
  const initialReading = contract.initial_electricity_reading;
  const roomId = contract.room_id;
  // Số điện gõ tay trong nháp chỉ điền lại sau khi tải xong nguồn chỉ số và đúng đồng hồ đó; tới lúc ấy vẫn giữ trong nháp.
  const [pendingMeter, setPendingMeter] = useState(initialDraft?.meter ?? null);
  const pendingMeterRef = useRef(pendingMeter);
  useEffect(() => {
    let cancelled = false;
    setMeterSources([]); setCurrentReading(null); setStartOverride(undefined); setMeterError(''); setMeterLookup('loading');
    onValidityChange?.(false);
    if (!orgId || !chargeDate) {
      setMeterLookup('error'); setMeterError('Cần chọn tổ chức và ngày thanh lý để đối chiếu chỉ số.');
      return;
    }
    resolveMeterBilling(orgId, { contractId: contract.id, month: chargeDate.slice(0, 7), readingDate: chargeDate, purpose: 'MOVE_OUT' })
      // Chụp đồng hồ là bổ trợ: resolver lỗi (vd HĐ quá hạn chưa ghi ngày trả ⇒ 22023) thì quay về đồng hồ
      // ACTIVE của phòng như trước 23/10 — không có thì như resolver trả rỗng; thiếu quyền vẫn giữ lỗi.
      .catch(async (cause: unknown): Promise<MeterBillingSource[]> => {
        if (!roomId || classifyDbError(cause) === 'permission') throw cause;
        const meter = await readActiveElectricMeter(roomId);
        return meter ? [{ ...meter, meterType: 'ELECTRICITY', serviceId: null, decimalPlaces: 2, registerCode: '', start: null, end: null, issues: ['MISSING_START', 'MISSING_END'] }] : [];
      })
      .then(async sources => {
        // Đồng hồ ghi tay: số đầu như trước 23/10 — chỉ số đã duyệt đến ngày trả, chưa có thì số đầu theo
        // hợp đồng — và sửa được. Không biết số đầu thì để trống cho nhập, không tính từ 0.
        const only = sources.length === 1 ? sources[0] : undefined;
        const manual = only && !isCaptureBackedSource(only) ? only : null;
        const latest = manual ? await readLatestApprovedReading(manual.meterId, chargeDate, contract.id) : null;
        const fromLatest = latest && latest.value > 0 ? latest : null;
        const start = fromLatest ? fromLatest.value : initialReading != null ? Number(initialReading) : null;
        if (cancelled) return;
        const next: MeterBillingSource[] = manual ? [{ ...manual, start: { readingId: null, value: start != null && Number.isFinite(start) ? String(start) : '',
          version: 'legacy', captureId: null, readingDate: fromLatest?.readingDate ?? '', kind: 'legacy' }, end: null, issues: ['MISSING_END'] }] : sources;
        setMeterSources(next);
        const saved = pendingMeterRef.current;
        if (saved) {
          const single = next.length === 1 ? next[0] : undefined;
          if (single && !single.end && single.meterId === saved.meterId) {
            setCurrentReading(saved.currentReading);
            if (saved.startOverride !== undefined) setStartOverride(saved.startOverride);
          }
          pendingMeterRef.current = null; setPendingMeter(null);
        }
        setMeterLookup('ready');
      })
      .catch(cause => { if (!cancelled) { setMeterLookup('error'); setMeterError(cause instanceof Error ? cause.message : 'Không tải được nguồn chỉ số. Tải lại trước khi quyết toán.'); } });
    return () => { cancelled = true; };
  }, [orgId, contract.id, chargeDate, reload, onValidityChange, initialReading, roomId]);

  // ── State các dòng mặc định + dòng tuỳ ý ────────────────────────────────
  const [fromDate, setFromDate] = useState<string>(() => initialDraft?.fromDate ?? "");
  const [toDate, setToDate] = useState<string>(() => initialDraft ? initialDraft.toDate : chargeDate || "");
  const [proratedAmount, setProratedAmount] = useState(() => initialDraft?.proratedAmount ?? 0);
  const [proratedTouched, setProratedTouched] = useState(() => initialDraft?.proratedTouched ?? false);
  const [cleaningAmount, setCleaningAmount] = useState(() => initialDraft?.cleaningAmount ?? 200000);
  // Khoản chờ do máy chủ quản lý. Tách khỏi phần nháp người dùng nhập để mở lại không trùng và luôn lấy số đã sửa.
  const oldElectric = useMemo(() => Array.from(new Map(suggestedRows.filter(r => !!r.room_transfer_electric_charge_id)
    .map(r => [r.room_transfer_electric_charge_id, r])).values()), [suggestedRows]);
  const optionalRows = suggestedRows.filter(r => !r.room_transfer_electric_charge_id);
  const [customRows, setCustomRows] = useState<CustomRow[]>(() =>
    (initialDraft?.customRows ?? optionalRows.slice(0, MAX_SUGGESTED_ROWS)).map(toCustomRow));
  // Món đã đưa vào bảng (kể cả sau đó sửa tên hay xoá) thì không mời thêm lần nữa.
  const [offered, setOffered] = useState<string[]>(() => customRows.map((row) => row.name));
  const notOffered = optionalRows.filter((row) => !offered.includes(row.name.slice(0, 200)))
    .slice(0, Math.max(0, MAX_SUGGESTED_ROWS - customRows.length));

  const days = calcProratedDays(fromDate, toDate);

  // Auto thành tiền dòng 1 theo số ngày ở thêm (cho tới khi user gõ tay).
  const autoProrated = days > 0 ? prorateAmount(proratedBase, days) : 0;
  useEffect(() => {
    if (!proratedTouched) setProratedAmount(autoProrated);
  }, [autoProrated, proratedTouched]);

  const onlySource = meterSources.length === 1 ? meterSources[0] : undefined;
  const manualSource = onlySource?.start && !onlySource.end
    && !onlySource.registerCode.trim()
    && onlySource.issues.every(issue => issue === 'MISSING_END') ? onlySource : null;
  const legacyStart = manualSource?.start?.kind === 'legacy';
  const autoStart = manualSource?.start?.value ? Number(manualSource.start.value) : null;
  const previousReading = legacyStart && startOverride !== undefined ? startOverride : autoStart;
  const manualConsumption = currentReading != null && previousReading != null ? currentReading - previousReading : 0;
  const manualInvalid = !!manualSource && currentReading != null
    && (previousReading == null || !Number.isFinite(previousReading) || previousReading < 0 || !Number.isFinite(currentReading) || manualConsumption < 0);
  const unresolvedSources = meterSources.some(source => source !== manualSource && (!source.start || !source.end || source.issues.length > 0 || Number(source.end.value) < Number(source.start.value)));
  // Bỏ cọc không bắt buộc số điện; nhưng chỉ số đã dùng cho hoá đơn mà có bản thay thế là sai lệch chứng từ cần kế toán
  // xử lý — vẫn chặn như mọi nhánh.
  const replacedReading = meterSources.some(source => source.issues.includes('BILLED_READING_REPLACED'));
  const electricValid = meterOptional
    ? meterLookup !== 'loading' && !manualInvalid && !replacedReading
    : meterLookup === 'ready' && !unresolvedSources && !manualInvalid;
  const valid = electricValid && !blocked && (proratedTouched || proratedAmount === autoProrated);
  useEffect(() => { onValidityChange?.(valid); }, [valid, onValidityChange]);
  const electricItems = useMemo<ExtraChargeItem[]>(() => {
    if (meterLookup !== 'ready' || !chargeDate) return [];
    return meterSources.flatMap(source => {
      if (source.start && source.end?.readingId && !source.issues.length) {
        const previous = Number(source.start.value), current = Number(source.end.value);
        if (current < previous) return [];
        return [{ kind: 'ELECTRIC' as const, description: `Tiền điện ${source.meterName} (${formatVND(previous)} → ${formatVND(current)})`,
          amount: Math.round((current - previous) * (pricing.elec || 0)), previous_reading: previous, current_reading: current,
          unit_price: pricing.elec || 0, meter_id: source.meterId,
          meter_source: meterSourceReference(source, { contractId: contract.id, month: chargeDate.slice(0, 7), readingDate: chargeDate, purpose: 'MOVE_OUT', sortOrder: 0 }) }];
      }
      if (source === manualSource && !manualInvalid && currentReading != null && previousReading != null && manualConsumption > 0) {
        return [{ kind: 'ELECTRIC' as const, description: `Tiền điện ${source.meterName} (${formatVND(previousReading)} → ${formatVND(currentReading)})`,
          amount: Math.round(manualConsumption * (pricing.elec || 0)), previous_reading: previousReading, current_reading: currentReading,
          unit_price: pricing.elec || 0, meter_id: source.meterId }];
      }
      return [];
    });
  }, [meterLookup, meterSources, chargeDate, pricing.elec, contract.id, manualSource, manualInvalid, currentReading, previousReading, manualConsumption]);
  const electricAmount = electricItems.reduce((sum, item) => sum + item.amount, 0);

  // ── Emit mảng ExtraChargeItem chuẩn hoá lên cha ─────────────────────────
  useEffect(() => {
    const items: ExtraChargeItem[] = [];
    if (proratedAmount > 0) {
      const range =
        fromDate && toDate ? ` (${fmtDM(fromDate)}–${fmtDM(toDate)}, ${days} ngày)` : "";
      items.push({
        kind: "PRORATED",
        description: `Tiền phòng + Nước + PDV${range}`,
        amount: proratedAmount,
        days,
        unit_price: proratedBase,
      });
    }
    for (const item of electricItems) items.push({ ...item, ...(item.meter_source ? { meter_source: { ...item.meter_source, sortOrder: items.length } } : {}) });
    if (cleaningAmount > 0) {
      items.push({
        kind: "CLEANING",
        description: "Tiền vệ sinh",
        amount: cleaningAmount,
      });
    }
    for (const r of oldElectric) {
      items.push({kind: 'CUSTOM', description: r.name, amount: r.amount, room_transfer_electric_charge_id: r.room_transfer_electric_charge_id});
    }
    for (const r of customRows) {
      if (r.name.trim() && r.amount > 0) {
        items.push({
          kind: "CUSTOM",
          description: r.name.trim(),
          amount: r.amount,
        });
      }
    }
    onChange(items);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    proratedAmount,
    days,
    fromDate,
    toDate,
    proratedBase,
    electricAmount,
    electricItems,
    cleaningAmount,
    oldElectric,
    customRows,
  ]);

  const manualMeterId = manualSource?.meterId;
  useEffect(() => {
    if (!onDraftChange) return;
    const meter = pendingMeter ?? (manualMeterId && (currentReading != null || startOverride !== undefined)
      ? { meterId: manualMeterId, currentReading, ...(startOverride !== undefined ? { startOverride } : {}) } : null);
    onDraftChange({ fromDate, toDate, proratedAmount, proratedTouched, cleaningAmount,
      customRows: customRows.map(({ name, amount }) => ({ name, amount })), meter });
  }, [onDraftChange, fromDate, toDate, proratedAmount, proratedTouched, cleaningAmount, customRows, pendingMeter, manualMeterId, currentReading, startOverride]);

  const total =
    proratedAmount +
    electricAmount +
    cleaningAmount +
    oldElectric.reduce((sum, item) => sum + item.amount, 0) +
    customRows.reduce(
      (s, r) => s + (r.name.trim() && r.amount > 0 ? r.amount : 0),
      0,
    );

  const addCustomRow = () =>
    setCustomRows((rows) => [...rows, { id: ++customRowSeq, name: "", amount: 0 }]);
  const addSuggestedRows = () => {
    setCustomRows((rows) => [...rows, ...notOffered.map(toCustomRow)]);
    setOffered((names) => [...names, ...notOffered.map((row) => row.name.slice(0, 200))]);
  };
  const updateCustomRow = (id: number, patch: Partial<CustomRow>) =>
    setCustomRows((rows) => rows.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  const removeCustomRow = (id: number) =>
    setCustomRows((rows) => rows.filter((r) => r.id !== id));

  const onDateChange = (which: "from" | "to") => (iso: string) => {
    // Ngày không đổi (ô ngày phát lại đúng giá trị đang có) thì giữ số thu đã gõ tay; chỉ đổi ngày thật mới tính lại.
    if (iso === (which === "from" ? fromDate : toDate)) return;
    if (which === "from") setFromDate(iso);
    else setToDate(iso);
    setProratedTouched(false);
  };

  return (
    <div className="space-y-2.5">
      <div className="flex items-baseline justify-between">
        <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">
          Thu thêm
        </h3>
        <span className="text-xs text-muted-foreground normal-case">
          Các khoản khách phải trả thêm
        </span>
      </div>

      {feedback}
      <div className="rounded-xl border bg-card divide-y divide-border/70 overflow-hidden">
        {/* Dòng 1: Tiền phòng + Nước + PDV (theo khoảng ngày ở thêm) */}
        <div className="px-3.5 py-3 space-y-2">
          <div className="flex items-center gap-2">
            <Building2 className="h-4 w-4 text-muted-foreground shrink-0" />
            <span className="text-sm font-medium">Tiền phòng + Nước + PDV</span>
            <div className="ml-auto w-36">
              <CurrencyInput
                className="h-9 text-sm text-right"
                value={proratedAmount}
                onChange={(v) => {
                  setProratedAmount(v);
                  setProratedTouched(true);
                }}
              />
            </div>
            <div className="w-9 shrink-0" />
          </div>
          <div className="flex items-center gap-2 flex-wrap pl-6">
            <span className="text-xs text-muted-foreground">Ở từ</span>
            <DateInput
              value={fromDate}
              onChange={onDateChange("from")}
              className="w-[140px] [&_input]:h-9 [&_input]:text-sm"
            />
            <span className="text-muted-foreground text-xs">đến</span>
            <DateInput
              value={toDate}
              onChange={onDateChange("to")}
              className="w-[140px] [&_input]:h-9 [&_input]:text-sm"
            />
            {days > 0 && (
              <span className="inline-flex items-center rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">
                {days} ngày
              </span>
            )}
          </div>
        </div>

        {/* Each physical meter retains its own reading source and internal evidence. */}
        <div className="space-y-3 px-3.5 py-3">
          <div className="flex gap-2 items-center"><Zap className="h-4 w-4" /><span className="text-sm font-medium">Tiền điện (chốt số)</span></div>
          {meterOptional && <p className="text-xs text-muted-foreground">Bỏ cọc: không bắt buộc nhập số điện — để trống thì không thu tiền điện.</p>}
          {meterLookup === 'loading' && <InlineSkeleton label="nguồn chỉ số đúng hợp đồng và ngày thanh lý" width="16rem" />}
          {meterLookup === 'error' && <p role="alert" className="text-xs text-destructive">{meterError}{meterOptional ? ' Vẫn quyết toán được, không thu tiền điện.' : ''} <button type="button" className="underline" onClick={() => setReload(value => value + 1)}>Tải lại nguồn chỉ số</button></p>}
          {meterLookup === 'ready' && meterSources.length === 0 && <p className="text-xs text-muted-foreground">Phòng chưa có đồng hồ điện đang dùng. Đăng ký đồng hồ tại Ghi chỉ số nếu cần chốt điện.</p>}
          {meterSources.map(source => <div key={source.meterId} className="space-y-2 border-t pt-2">
            <p className="text-sm">{source.meterName} · {source.registerCode || 'kWh'}</p>
            <div className="flex flex-wrap items-center gap-2">
              <Input title={`Số điện đầu ${source.meterName}`} type="number" inputMode="decimal" min={0} step="0.01" className="h-9 w-28" placeholder="Thiếu số đầu"
                value={source === manualSource && legacyStart ? previousReading ?? '' : source.start?.value ?? ''}
                readOnly={!(source === manualSource && legacyStart)} disabled={meterLookup !== 'ready'}
                onChange={event => setStartOverride(event.target.value === '' ? null : Number(event.target.value))} />
              <MeterEvidenceThumb captureId={source.start?.captureId} label={`Ảnh số đầu ${source.meterName}`} />
              <span>→</span>
              <Input title={`Số điện cuối ${source.meterName}`} type="number" inputMode="decimal" min={0} step="0.01" className="h-9 w-28" placeholder="Số cuối"
                value={source === manualSource ? currentReading ?? '' : source.end?.value ?? ''}
                readOnly={source !== manualSource} disabled={meterLookup !== 'ready'}
                onChange={event => setCurrentReading(event.target.value === '' ? null : Number(event.target.value))} />
              <MeterEvidenceThumb captureId={source.end?.captureId} label={`Ảnh số cuối ${source.meterName}`} />
              <span className="text-sm font-semibold">{formatVND(electricItems.find(item => item.meter_id === source.meterId)?.amount ?? 0)} đ</span>
            </div>
            {source.end && source.start && !source.issues.length ? <p className="text-xs text-muted-foreground">Liên kết chỉ số đã chốt và chứng cứ khi quyết toán, kể cả 0 kWh.</p>
              : source === manualSource ? <p className={`text-xs ${manualInvalid ? 'text-destructive' : 'text-muted-foreground'}`} role={manualInvalid ? 'alert' : undefined}>{manualInvalid ? (previousReading == null ? 'Nhập số đầu trước khi tính tiền điện.' : previousReading < 0 ? 'Số đầu không được âm.' : 'Số cuối không được nhỏ hơn số đầu.')
                : currentReading != null && manualConsumption === 0 ? (legacyStart ? 'Không phát sinh tiền điện nên số này không được ghi; sau khi quyết toán, bổ sung ở mục Chỉ số lúc trả phòng.' : 'Số nhập tay 0 kWh chưa được lưu làm chứng cứ. Chốt bằng ảnh tại Ghi chỉ số để lưu mốc này.')
                : legacyStart ? (autoStart == null ? 'Chưa có chỉ số đã duyệt: nhập số đầu và số cuối.' : 'Số đầu là chỉ số đã duyệt mới nhất của đồng hồ, sửa được nếu sai. Số cuối ghi luôn làm chỉ số lúc trả phòng.')
                : 'Chưa có ảnh đã chốt: có thể nhập số cuối thủ công. Số đầu lấy đúng kỳ/hợp đồng.'}</p>
              : meterOptional && !source.issues.includes('BILLED_READING_REPLACED') ? <p className="text-xs text-muted-foreground">Chưa có số đã chốt hợp lệ cho đồng hồ này — bỏ cọc không thu tiền điện của đồng hồ này. Muốn thu, chốt số tại Ghi chỉ số rồi tải lại.</p>
              : <p role="alert" className="text-xs text-destructive">{source.issues.includes('BILLED_READING_REPLACED')
                ? 'Chỉ số đã dùng cho hóa đơn hoặc thanh lý đã có bản thay thế. Cần kế toán xử lý điều chỉnh trước khi thanh lý; chứng từ cũ không tự đổi.'
                : <>Thiếu nguồn hợp lệ cho đồng hồ này. {source.registerCode.trim() && !source.end ? 'Đồng hồ đã đăng ký đọc bằng QR/ảnh: cần chốt số cuối tại Ghi chỉ số, kể cả khi không dùng thêm điện, rồi tải lại trước khi thanh lý.' : 'Chốt đủ chỉ số tại Ghi chỉ số rồi tải lại.'}</>}</p>}
          </div>)}
          {meterLookup === 'ready' && <Button type="button" variant="outline" size="sm" onClick={() => setReload(value => value + 1)}>Tải lại chỉ số đã chốt</Button>}
        </div>

        {/* Dòng 3: Tiền vệ sinh */}
        <div className="flex items-center gap-2 px-3.5 py-3">
          <Sparkles className="h-4 w-4 text-muted-foreground shrink-0" />
          <span className="text-sm font-medium">Tiền vệ sinh</span>
          <span className="text-xs text-muted-foreground hidden sm:inline">
            (mặc định 200.000đ)
          </span>
          <div className="ml-auto w-36">
            <CurrencyInput
              className="h-9 text-sm text-right"
              value={cleaningAmount}
              onChange={setCleaningAmount}
            />
          </div>
          <div className="w-9 shrink-0" />
        </div>

        {oldElectric.map(item => <div key={item.room_transfer_electric_charge_id} className="flex flex-wrap justify-between gap-2 px-3.5 py-3 text-sm">
          <span>{item.name}</span><strong>{formatVND(item.amount)} đ</strong>
        </div>)}
        {/* Dòng tuỳ ý */}
        {customRows.map((r) => (
          <div key={r.id} className="flex flex-wrap items-center gap-2 px-3.5 py-3">
            <Input
              className="h-9 min-w-0 flex-1 basis-full text-sm sm:basis-0"
              placeholder="Tên khoản thu thêm…"
              value={r.name}
              onChange={(e) => updateCustomRow(r.id, { name: e.target.value })}
            />
            <div className="ml-auto w-36 shrink-0">
              <CurrencyInput
                className="h-9 text-sm text-right"
                value={r.amount}
                onChange={(v) => updateCustomRow(r.id, { amount: v })}
              />
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-9 w-9 shrink-0 text-muted-foreground hover:text-red-600"
              onClick={() => removeCustomRow(r.id)}
            >
              <Trash2 className="h-4 w-4" />
            </Button>
            {r.name.trim() && !(r.amount > 0) && <p className="basis-full text-xs text-muted-foreground">Chưa nhập số tiền thì không tính.</p>}
          </div>
        ))}

        {notOffered.length > 0 && <div className="px-3.5 py-3">
          <Button type="button" variant="outline" size="sm" className="h-auto min-h-9 whitespace-normal text-left" onClick={addSuggestedRows}>
            Thêm {notOffered.length} món hư, mất theo biên bản trả phòng
          </Button>
        </div>}

        {/* Footer: thêm khoản + tổng */}
        <div className="flex items-center justify-between gap-2 bg-muted/40 px-3.5 py-2.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8 border-dashed"
            onClick={addCustomRow}
          >
            <Plus className="h-4 w-4 mr-1" />
            Thêm khoản
          </Button>
          <div className="text-sm">
            <span className="text-muted-foreground">Tổng thu thêm: </span>
            <span className="font-semibold text-base text-red-600 tabular-nums">
              {formatVND(total)} đ
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
