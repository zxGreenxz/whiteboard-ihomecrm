import { useTransferCharges } from '@/hooks/useRoomTransferElectric';
import { pendingElectricLines } from '@/lib/roomTransferElectric';
import { useContractInvoiceRents } from '@/hooks/invoices/useContractInvoiceRents';
import {QueryRegion} from '@/components/errors/QueryRegion';
import { MeterEvidenceThumb } from '@/components/meter-readings/MeterEvidenceThumb';
import { QuickElectricMeter } from '@/components/meters/MeterForm';
import { InlineSkeleton } from '@/components/loading/LoadingState';
import {invoiceFailureMessage} from '@/lib/invoiceFeedback';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { format, addMonths, endOfMonth, startOfMonth, parse, isValid } from 'date-fns';
import { Table as TableIcon, Download, Eraser, Loader2, Pencil, RotateCcw } from 'lucide-react';
import { DiscountNoteTrigger } from './DiscountNoteTrigger';
import { onCreditRefund, removeRefundedCredit } from '@/lib/customerCreditRefund';
import { calcProratedDays, prorateAmount } from '@/lib/prorateCalculation';
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card';
import { formatCurrency } from '@/lib/utils';
import { previousMonths, type ContractDebt, type DebtByMonth } from '@/lib/contractCollection';
import { DebtNotice, DepositNotices } from './DebtNotice';
// Phase 9C: transform thuần (có characterization test) + fetch/submit tách hook.
import {
  buildExcelRows,
  computeExcelRowTotal,
  excelExtraAmount,
  oldElectricAmount,
  excelExtraChargeError,
  moveOutInPeriod,
  reresolveRowPricing,
  requoteExcelRowSupport,
  resolveBuildingDefaults,
  type ExcelRowData,
  type SubmitContext,
} from '@/lib/excelInvoiceRows';
import { roundReading } from '@/lib/invoiceEntry';
import {
  fetchExcelInvoiceSource,
  fetchPreviousDebtForContract,
  useSubmitExcelInvoices,
  type SubmitExcelResult,
} from '@/hooks/invoices/useExcelInvoiceData';

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { CurrencyInput } from '@/components/ui/currency-input';
import { NumberInput } from '@/components/ui/number-input';
import { DateInput } from '@/components/ui/date-input';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useToast } from '@/hooks/use-toast';
import { useBuildings } from '@/hooks/useBuildings';
import { useBuildingServices } from '@/hooks/useBuildingServices';
import { useExcelInvoiceSupportQuotes } from '@/hooks/invoices/useExcelInvoiceSupportQuotes';
import { useRoomTransferInvoiceRents } from '@/hooks/invoices/useRoomTransferInvoiceRents';
import { transferRentMismatch, transferRentPeriodNote } from '@/lib/roomTransferInvoiceRent';
import { formatISODayMonth, vnTodayISO } from '@/lib/vnDate';
import { invoiceReloadingMessage, lowerElectricReadingMessage, zeroElectricReason } from '@/lib/zeroElectricReason';
import { ZeroElectricConfirmation } from './ZeroElectricConfirmation';
import { buildingServiceFeeNotice } from '@/lib/buildingPriceDefaults';

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

interface RowData extends ExcelRowData {
  contractRent: number;
  manualRent?: { month: string; amount: number };
  selectedTouched?: boolean;
}

const fmt = (n: number) =>
  new Intl.NumberFormat('vi-VN').format(Math.round(n || 0));
const BILLING_MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;
// Cùng câu với ô «Nợ cũ kỳ trước» của form lẻ, đổi chỗ nhập sang cột của bảng.
const PREVIOUS_DEBT_HINT = 'Máy tự tính từ hoá đơn cũ chưa tất toán; thiếu tiền kỳ trước thì thêm ở cột Thu thêm.';

function rowZeroElectricReason(row: RowData) {
  if (row.meter_billing_error) return null;
  const sources = row.meter_billing;
  const hasCapturedEnd = sources?.some(source => source.end);
  return zeroElectricReason({
    hasMeter: !!row.meter_id || !!sources?.length,
    previous: row.prev_reading,
    current: row.current_reading,
    amount: row.electric_amount,
    rate: row.elec_rate,
    overridden: row.electric_overridden,
    capturedReadingsEqual: hasCapturedEnd ? sources?.every(source =>
      source.start && source.end && Number(source.start.value) === Number(source.end.value),
    ) : undefined,
  });
}

export default function ExcelInvoiceDialog({ open, onOpenChange }: Props) {
  const { toast } = useToast();
  const buildingsQuery = useBuildings({ enabled: open });
  const { data: buildings } = buildingsQuery;
  const submitExcel = useSubmitExcelInvoices();

  const [buildingId, setBuildingId] = useState('');
  const selectedBuilding = buildings?.find(building => building.id === buildingId);
  const [billingMonth, setBillingMonth] = useState(format(new Date(), 'yyyy-MM'));
  const [issueDate, setIssueDate] = useState(format(new Date(), 'yyyy-MM-dd'));
  const [dueDate, setDueDate] = useState(format(addMonths(new Date(), 1), 'yyyy-MM-dd'));
  const [draftRows, setRows] = useState<RowData[]>([]);
  useEffect(() => onCreditRefund(contractId => {
    if (!open) return;
    setRows(rows => rows.map(row => {
      if (row.contract_id !== contractId) return row;
      const cleared = removeRefundedCredit(row.discount, row.discount_notes, row.applied_credit, row.promotion_amount);
      return { ...row, discount: cleared.discount_amount, discount_notes: cleared.discount_notes, applied_credit: 0, credit_balance: 0 };
    }));
  }), [open]);
  const [loaded, setLoaded] = useState(false);
  const [pendingLoad, setPendingLoad] = useState<'loading' | {
    revision: number;
    src: Awaited<ReturnType<typeof fetchExcelInvoiceSource>>;
    priorServices: typeof bldSvc;
    freshDefaults: ReturnType<typeof resolveBuildingDefaults>;
  } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const submitInFlight = useRef(false);
  const [showZeroElectric, setShowZeroElectric] = useState(false);
  const [electricPrompt, setElectricPrompt] = useState<{
    warnings: Array<{ id: string; roomName: string; message: string }>;
    withoutMeters: string[];
  } | null>(null);
  const [submitResult,setSubmitResult]=useState<Awaited<ReturnType<typeof submitExcel.submit>>|null>(null);
  const [submitError,setSubmitError]=useState<string|null>(null);
  // `${kỳ}:${hợp đồng}` → việc còn phải xử lý (lỗi, hoặc chưa lưu được chỉ số); để trống ⇒ hoá đơn đã tạo xong.
  const lockedContractsRef=useRef(new Map<string,string|undefined>());
  const [recoveryResult, setRecoveryResult] = useState<{ billingMonth: string; rows: SubmitExcelResult['recovered'] } | null>(null);
  const [priorRows, setPriorRows] = useState<ContractDebt[]>();
  const [depositNotices, setDepositNotices] = useState<Map<string, DebtByMonth[]>>();
  const [prorateRowIdx, setProrateRowIdx] = useState<number | null>(null);
  const loadRevision = useRef(0);
  const rowSelectionMonth = useRef(billingMonth);
  // Biên nhận đi cùng các dòng nó mô tả: đổi toà/kỳ hay đóng dialog (mount sẵn ở trang) đều xoá.
  const invalidateRows = () => { loadRevision.current++; setPendingLoad(null); setRows([]); setLoaded(false); setSubmitResult(null); setSubmitError(null); setShowZeroElectric(false); setElectricPrompt(null); };
  // Phòng đã khoá ở kỳ `month` không tự chọn lại và mang theo lỗi của lần tạo trước.
  const lockRows = useCallback((list: RowData[], month: string) => list.map(row => {
    const key = `${month}:${row.contract_id}`;
    return lockedContractsRef.current.has(key) ? { ...row, selected: false, selectedTouched: true, submit_error: lockedContractsRef.current.get(key) } : row;
  }), []);
  const isLocked = (row: RowData) => lockedContractsRef.current.has(`${billingMonth}:${row.contract_id}`);

  const servicesQuery = useBuildingServices(buildingId);
  const { data: bldSvc } = servicesQuery;
  const sourceQueries=buildingId?[buildingsQuery,servicesQuery]:[buildingsQuery];
  const sourcesBlocked=sourceQueries.some(q=>q.isError||q.isLoading||q.data===undefined);

  // Đơn giá mặc định theo toà — logic trong lib (resolveBuildingDefaults),
  // chỉ xét dịch vụ đang BẬT, fallback hardcode khi toà chưa cấu hình.
  const defaults = useMemo(() => resolveBuildingDefaults(bldSvc), [bldSvc]);
  const feeNotice = buildingServiceFeeNotice(defaults);
  const periodStart = BILLING_MONTH_PATTERN.test(billingMonth) ? startOfMonth(parse(billingMonth + '-01', 'yyyy-MM-dd', new Date())) : null;
  const submitContext: SubmitContext | null = periodStart && isValid(periodStart) ? { buildingId, billingMonth, issueDate, dueDate, periodStart,
    fromDate: format(periodStart, 'yyyy-MM-dd'), toDate: format(endOfMonth(periodStart), 'yyyy-MM-dd') } : null;
  const readRents = open && (loaded || (!!pendingLoad && pendingLoad !== 'loading'));
  const transferRents = useRoomTransferInvoiceRents(buildingId, billingMonth, readRents);
  const oldElectric = useTransferCharges(buildingId, readRents);
  const monthRents = useContractInvoiceRents(buildingId, billingMonth, readRents);
  const rentUnavailable = oldElectric.isFetching || oldElectric.isError || !oldElectric.data || monthRents.isFetching || monthRents.isError || monthRents.data === undefined || transferRents.data === undefined || transferRents.isError || transferRents.isFetching;
  const rows = useMemo(() => pendingLoad ? [] : draftRows.map(row => {
    const expected = transferRents.data?.[row.contract_id];
    const rent = row.manualRent?.month === billingMonth ? row.manualRent.amount : expected ?? monthRents.data?.[row.contract_id] ?? row.contractRent;
    const transferElectric = pendingElectricLines(oldElectric.data, row.contract_id);
    if (!transferElectric.length && !row.transferElectric && rent === row.rent_price && row.transferPeriodRent === expected) return row;
    const quoted = { ...row, rent_price: rent, transferPeriodRent: expected, transferElectric };
    return { ...quoted, ...requoteExcelRowSupport(quoted, billingMonth) };
  }), [draftRows, transferRents.data, monthRents.data, oldElectric.data, billingMonth, pendingLoad]);
  const invalidSelectedRent = rows.some(row => row.selected && transferRentMismatch(transferRents.data?.[row.contract_id], row.rent_price));
  const supportQuotes = useExcelInvoiceSupportQuotes(rows, submitContext);

  const reportLoadError = useCallback((err: unknown) => {
    console.error(err);
    toast({
      variant: 'destructive',
      title: 'Lỗi tải dữ liệu',
      description: invoiceFailureMessage(err,'tải phòng và dữ liệu lập hoá đơn'),
    });
  }, [toast]);

  // Load rooms + active contracts + meters + last reading for the building.
  // Fetch nằm ở hook (fetchExcelInvoiceSource), transform ở lib (buildExcelRows).
  const handleLoad = async () => {
    if (!buildingId || sourcesBlocked || !submitContext) return;
    const revision = ++loadRevision.current;
    setPendingLoad('loading');
    try {
      // Hộp được giữ khi đóng. Mỗi lần tải phải lấy giá mới, kể cả khi bộ nhớ vẫn có giá cũ.
      const fresh = await servicesQuery.refetch();
      if (revision !== loadRevision.current) return;
      if (fresh.isError || fresh.error || !fresh.data) {
        setPendingLoad(null);
        toast({ variant: 'destructive', title: 'Chưa tải được giá dịch vụ của toà', description: 'Tải lại trước khi lập hoá đơn.' });
        return;
      }
      const src = await fetchExcelInvoiceSource(buildingId, { month: billingMonth, readingDate: submitContext.toDate });
      if (revision !== loadRevision.current) return;
      setPriorRows(src.priorRows);
      setDepositNotices(src.depositNotices);
      if (src.dupRoomNames.length > 0) {
        toast({
          variant: 'destructive',
          title: 'Phòng có nhiều hợp đồng hiệu lực',
          description: `Phòng ${src.dupRoomNames.join(', ')} đang có 2 hợp đồng hiệu lực — đã chọn HĐ mới nhất để lập hoá đơn. Vui lòng thanh lý hợp đồng cũ.`,
        });
      }
      // Khi bảng đã mở, truy vấn vẫn hoạt động nên đổi dữ liệu nguồn không tự tải lại giá.
      if (loaded) {
        await Promise.all([transferRents.refetch(), monthRents.refetch(), oldElectric.refetch()]);
        if (revision !== loadRevision.current) return;
      }
      setPendingLoad({ revision, src, priorServices: bldSvc, freshDefaults: resolveBuildingDefaults(fresh.data) });
    } catch (err) {
      if (revision !== loadRevision.current) return;
      setPendingLoad(null);
      reportLoadError(err);
    }
  };

  // Lần đầu mở nguồn, giá thuê và điện tự tải khi có dữ liệu phòng. Chờ đúng giá
  // rồi mới dựng dòng để không báo hỗ trợ hoặc cho tạo từ giá hợp đồng mới.
  useEffect(() => {
    if (!pendingLoad || pendingLoad === 'loading' || pendingLoad.revision !== loadRevision.current || rentUnavailable) return;
    const { src } = pendingLoad;
    try {
      // Nếu giá trên màn hình chưa đổi trong lúc chờ phòng, dùng kết quả vừa đọc từ máy chủ.
      const rowDefaults = bldSvc === pendingLoad.priorServices ? pendingLoad.freshDefaults : defaults;
      const rooms = buildExcelRows({ ...src, defaults: rowDefaults, billingMonth, transferRents: transferRents.data, monthRents: monthRents.data });
      const contractRents = new Map(src.contracts.map(contract => [contract.id, Number(contract.rent_price) || 0]));
      rowSelectionMonth.current = billingMonth;
      setRows(lockRows(rooms.map(row => ({ ...row, contractRent: contractRents.get(row.contract_id) ?? row.rent_price })), billingMonth));
      setSubmitError(null);
      setShowZeroElectric(false);
      setLoaded(true);
    } catch (err) {
      reportLoadError(err);
    }
    setPendingLoad(null);
  }, [pendingLoad, bldSvc, defaults, billingMonth, rentUnavailable, transferRents.data, monthRents.data, lockRows, reportLoadError]);

  // Re-resolve đơn giá khi building_services load sau handleLoad. Re-resolve
  // theo từng dòng (HĐ có dịch vụ riêng giữ nguyên giá HĐ; HĐ legacy nhận giá
  // toà mới). Tôn trọng override tay của user.
  useEffect(() => {
    if (!loaded) return;
    setRows((prev) => prev.map((r) => {
      const repriced = reresolveRowPricing(r, defaults);
      return { ...r, ...(submitContext ? requoteExcelRowSupport(repriced, billingMonth) : repriced) };
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [defaults.elec, defaults.water, defaults.pdv, defaults.elecServiceId, defaults.waterServiceId, defaults.pdvServiceId]);

  const updateRow = (idx: number, patch: Partial<RowData>) => {
    setRows((prev) => {
      // Tích tay từ một bảng đang bỏ chọn hết là chọn lô riêng. Đổi kỳ
      // không được tự thêm lại phòng khác khi trạng thái sắp trả đổi.
      const startsManualBatch = patch.selected === true && patch.selectedTouched && !prev.some(r => r.selected);
      const next = startsManualBatch ? prev.map(r => ({ ...r, selectedTouched: true })) : [...prev];
      // Giá và hỗ trợ hiển thị đã được tính lại theo kỳ, bản nháp có thể còn giá kỳ cũ.
      const row = { ...rows[idx], ...patch };
      if (patch.rent_price !== undefined) row.manualRent = { month: billingMonth, amount: patch.rent_price };
      // Tiền điện nhập tay chỉ áp dụng cho cặp chỉ số hiện tại.
      if (
        ('current_reading' in patch && row.current_reading !== rows[idx].current_reading) ||
        ('prev_reading' in patch && row.prev_reading !== rows[idx].prev_reading)
      ) {
        const consumption = Math.max(
          0,
          (Number(row.current_reading) || 0) - (Number(row.prev_reading) || 0)
        );
        row.electric_amount = consumption * row.elec_rate;
        row.electric_overridden = false;
      }
      // Auto-recompute water unless user overrode it. HĐ không đăng ký nước →
      // giữ 0.
      if ('occupants' in patch && !row.water_overridden) {
        row.water_amount = row.water_applicable
          ? (Number(row.occupants) || 0) * row.water_rate
          : 0;
      }
      next[idx] = submitContext ? { ...row, ...requoteExcelRowSupport(row, billingMonth) } : row;
      return next;
    });
  };

  // Không tải lại cả bảng khi tạo đồng hồ. Kết quả về muộn không được ghi sang lô khác.
  const tableRevision = loadRevision.current;
  const attachMeter = (target: RowData, meter: { id: string; initial_reading: number }) => {
    if (tableRevision !== loadRevision.current || submitInFlight.current || isLocked(target)) return;
    setRows(previous => previous.map(row =>
      row.contract_id === target.contract_id && row.room_id === target.room_id && !row.meter_id && !row.meter_billing?.length
        ? { ...row, meter_id: meter.id, prev_reading: meter.initial_reading, prev_reading_overridden: false }
        : row,
    ));
  };

  // Lấy lại nợ cũ máy tính cho 1 hợp đồng (nút ↻), kể cả khi đã bỏ nợ cũ khỏi hoá đơn này.
  // Ghi theo HỢP ĐỒNG, không theo vị trí dòng: đổi toà/tải lại giữa chừng thì kết quả về muộn không rơi vào dòng khác.
  const reloadPreviousDebt = async (row: RowData) => {
    if (priorRows) return;
    const revision = loadRevision.current;
    try {
      const { total, sources } = await fetchPreviousDebtForContract(row.contract_id);
      setRows((prev) => prev.map((current) => current.contract_id === row.contract_id ? {
        ...current,
        previous_debt: total,
        previous_debt_sources: sources,
        previous_debt_overridden: false,
      } : current));
    } catch(error){ if (revision === loadRevision.current) setSubmitError(invoiceFailureMessage(error,`tải lại nợ cũ của phòng ${row.room_name}`)); }
  };
  // Thao tác tay duy nhất với nợ cũ: bỏ khỏi hoá đơn này (về 0, gửi nguồn rỗng). ↻ lấy lại số máy tính.
  const clearPreviousDebt = (idx: number) => updateRow(idx, { previous_debt: 0, previous_debt_overridden: true });

  const computeRowTotal = computeExcelRowTotal;

  const totals = useMemo(() => {
    const sel = rows.filter((r) => r.selected);
    return {
      count: sel.length,
      total: sel.reduce((s, r) => s + computeRowTotal(r), 0),
      previousDebtSum: sel.reduce((s, r) => s + (r.previous_debt || 0), 0),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows]);

  const canSelectInBulk = (row: RowData) => !isLocked(row) && !moveOutInPeriod(row, submitContext?.billingMonth);
  const selectableRows = rows.filter(canSelectInBulk);
  const allSelected = selectableRows.length > 0 && selectableRows.every((r) => r.selected);
  const toggleAll = () =>
    setRows((prev) => prev.map((row) => {
      if (isLocked(row)) return row;
      // Giữ phòng đang bị loại ngoài lô khi bỏ chọn chung rồi lùi kỳ.
      // Phòng sắp trả được tích tay vẫn giữ lựa chọn riêng.
      if (allSelected && !row.selected) return { ...row, selectedTouched: true };
      if (!canSelectInBulk(row)) return row;
      // Dòng chọn chung chỉ tính lại nếu tình trạng sắp trả đổi theo kỳ.
      return { ...row, selected: !allSelected, selectedTouched: false };
    }));
  const today = vnTodayISO();

  const handleClose = () => {
    invalidateRows();
    setRecoveryResult(null);
    onOpenChange(false);
  };
  // Đang tạo thì không cho đóng: kết quả về sau khi đóng sẽ hiện lại lúc mở, lô xong trọn còn đóng mất lần mở mới.
  const requestClose = () => { if (!submitting) handleClose(); };

  const handleSubmit = async (confirmedZeroElectric = false) => {
    if (submitInFlight.current || !submitContext) return;
    if (sourcesBlocked || rentUnavailable || !supportQuotes.ready) {
      if (confirmedZeroElectric && !sourceQueries.some(query => query.isError) && !transferRents.isError && !monthRents.isError && !supportQuotes.states.some(state => state.error)) {
        toast({ title: invoiceReloadingMessage });
      }
      return;
    }
    if (invalidSelectedRent) return;
    const selected = rows.filter((r) => r.selected);
    if (selected.some(row => row.support_error)) {
      toast({ variant: 'destructive', title: 'Cần kiểm tra hỗ trợ', description: 'Sửa các dòng báo lỗi trước khi tạo hóa đơn.' }); return;
    }
    const extraErrors = selected.filter(row => excelExtraChargeError(row));
    if (extraErrors.length > 0) {
      toast({ variant: 'destructive', title: 'Cần sửa cột Thu thêm', description: `Phòng ${extraErrors.map(row => row.room_name).join(', ')}: nhập nội dung thu thêm hoặc sửa số tiền trước khi tạo hoá đơn.` }); return;
    }
    if (selected.length === 0) {
      toast({ variant: 'destructive', title: 'Chưa chọn phòng nào' });
      return;
    }
    if(selected.some(isLocked)) {
      setSubmitError('Một số phòng đã tạo hoá đơn, đã lưu chỉ số hoặc chưa rõ kết quả ở kỳ này. Bấm "Tải dữ liệu" để tải lại và xem lý do từng phòng trước khi thao tác tiếp.');
      return;
    }
    if (!confirmedZeroElectric) {
      const warnings: NonNullable<typeof electricPrompt>['warnings'] = [];
      const withoutMeters: string[] = [];
      for (const row of selected) {
        const reason = rowZeroElectricReason(row);
        if (!reason) continue;
        if (reason.kind === 'no-meter') withoutMeters.push(row.room_name);
        else warnings.push({ id: row.contract_id, roomName: row.room_name, message: reason.message });
      }
      if (warnings.length) {
        setShowZeroElectric(true);
        setElectricPrompt({ warnings, withoutMeters });
        return;
      }
    }
    submitInFlight.current = true;
    setSubmitting(true);
    setSubmitError(null);
    // Chốt chỉ số điện + tạo hoá đơn từng phòng — orchestration ở hook, items
    // build ở lib (test chốt hành vi). Thứ tự + xử lý lỗi giữ y bản cũ.
    try {
      const result=await submitExcel.submit(selected,submitContext);
      setSubmitResult(result);
      result.rows.filter(row=>!row.supportRecoveryPending && !result.recovered.some(recovered=>recovered.contractId===row.contractId&&!recovered.matchesCurrentIntent) && (row.invoiceId||row.readingSaved||row.outcomeUnknown)).forEach(row=>lockedContractsRef.current.set(`${billingMonth}:${row.contractId}`,row.error??(result.readingFails.includes(row.roomName)?'Đã tạo hoá đơn nhưng chưa lưu được chỉ số điện. Kiểm tra tại Ghi chỉ số.':undefined)));
      // Áp lại khoá sau mỗi lô: dòng khoá từ lô trước giữ lý do, không bị lỗi của lô này xoá mất.
      setRows(previous=>lockRows(previous.map(row=>({...row,submit_error:result.errors.find(error=>error.contractId===row.contract_id)?.message})),billingMonth));
      setRecoveryResult(result.recovered.length ? { billingMonth: submitContext.billingMonth, rows: result.recovered } : null);
      toast({
        variant: result.readingFails.length ? 'destructive' : 'default',
        title: result.recovered.length ? 'Đã tìm thấy kết quả lần tạo trước' : result.fail>0||result.readingFails.length>0?'Đã xử lý một phần':'Đã tạo hoá đơn',
        description: [
          `Kỳ ${submitContext.billingMonth}: ${result.ok} hóa đơn đã tạo hoặc xác nhận${result.fail > 0 ? ` — Lỗi: ${result.fail}` : ''}.`,
          ...result.recovered.map(row => `${row.invoiceNumber} — kỳ ${row.billingMonth}.${row.matchesCurrentIntent ? ' Đã xác minh ý định trước.' : ' Nội dung đang nhập chưa được lưu cho dòng này.'}`),
          ...(result.readingFails.length ? [`Chưa lưu được chỉ số điện cho phòng: ${result.readingFails.join(', ')}. Vui lòng kiểm tra lại.`] : []),
        ].join(' '),
      });
      if(result.fail===0 && result.readingFails.length===0 && result.recovered.length===0) handleClose();
    } catch(error) {
      setSubmitError('Chưa hoàn tất tạo hoá đơn. Kiểm tra danh sách hoá đơn và chỉ số điện trước khi thao tác tiếp.');
    } finally {
      submitInFlight.current = false;
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={requestClose}>
      <DialogContent hideClose={submitting} className="max-w-[1400px] max-h-[90vh] overflow-hidden flex flex-col">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <TableIcon className="h-5 w-5 text-indigo-600" />
            Tạo nhanh hoá đơn — Mode Excel
          </DialogTitle>
          <DialogDescription>
            Chọn toà & kỳ → Tải dữ liệu → Nhập chỉ số cuối → Bấm "Tạo hoá đơn"
          </DialogDescription>
        </DialogHeader>

        {monthRents.isError && <div role="alert" className="space-x-2 text-sm text-destructive">
          <span>Chưa đọc được giá theo tháng, bấm tải lại</span>
          <button type="button" className="underline" disabled={monthRents.isFetching} onClick={() => void monthRents.refetch()}>Tải lại</button>
        </div>}
        <QueryRegion label="danh mục lập hoá đơn" queries={sourceQueries} skeleton="none"><span /></QueryRegion>
        {readRents && submitContext && <QueryRegion label="tiền thuê của kỳ chuyển phòng" queries={[transferRents]} skeleton="inline">{null}</QueryRegion>}
        {readRents && submitContext && <QueryRegion label="điện phòng cũ" queries={[oldElectric]} skeleton="inline">{null}</QueryRegion>}
        <div className="grid grid-cols-5 gap-3 py-2">
          <div className="space-y-1 col-span-2">
            <Label>Toà nhà *</Label>
            <Select value={buildingId} disabled={submitting} onValueChange={(value) => { setBuildingId(value); invalidateRows(); }}>
              <SelectTrigger>
                <SelectValue placeholder="Chọn toà..." />
              </SelectTrigger>
              <SelectContent>
                {(buildings ?? []).map((b: any) => (
                  <SelectItem key={b.id} value={b.id}>
                    {b.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label>Kỳ thanh toán *</Label>
            <Input
              type="month"
              value={billingMonth}
              disabled={submitting}
              aria-invalid={!submitContext}
              onChange={(e) => {
                const month = e.target.value;
                loadRevision.current++;
                setPendingLoad(null);
                setBillingMonth(month);
                // Reload period-bound meter sources. Rooms without meters keep their
                // manual discounts and the existing recovery flow for an unknown write.
                // Lỗi lần tạo của kỳ cũ bỏ đi; dòng khoá ở kỳ mới nhận lại lý do của kỳ đó.
                if (draftRows.some(row => row.meter_id || row.meter_billing?.length)) invalidateRows();
                else if (loaded && BILLING_MONTH_PATTERN.test(month)) {
                  const previousMonth = rowSelectionMonth.current;
                  rowSelectionMonth.current = month;
                  setRows(previous => lockRows(previous.map(row => {
                    const wasLocked = lockedContractsRef.current.has(`${previousMonth}:${row.contract_id}`);
                    const moveOut = !!moveOutInPeriod(row, month);
                    const changed = moveOut !== !!moveOutInPeriod(row, previousMonth);
                    return {
                      ...row,
                      ...requoteExcelRowSupport(row, month),
                      selected: changed && !row.selectedTouched && !wasLocked ? !moveOut : row.selected,
                      submit_error: undefined,
                    };
                  }), month));
                }
              }}
            />
            {!submitContext && <p role="alert" className="text-xs text-red-700">Kỳ thanh toán không hợp lệ. Vui lòng chọn tháng.</p>}
          </div>
          <div className="space-y-1">
            <Label>Ngày phát hành</Label>
            <DateInput value={issueDate} onChange={setIssueDate} />
          </div>
          <div className="space-y-1">
            <Label>Hạn thanh toán</Label>
            <DateInput value={dueDate} onChange={setDueDate} />
          </div>
        </div>

        <div className="flex items-center gap-2 pb-2">
          <Button onClick={handleLoad} disabled={!buildingId || sourcesBlocked || !submitContext || submitting}>
            <Download className="h-4 w-4 mr-2" />
            Tải dữ liệu
          </Button>
          {loaded && (
            <span className="text-sm text-muted-foreground">
              Đã tải {rows.length} phòng — đơn giá toà (mặc định): điện{' '}
              {fmt(defaults.elec)}đ/kWh, nước {fmt(defaults.water)}đ/người, PDV{' '}
              {fmt(defaults.pdv)}đ/phòng. HĐ có đăng ký dịch vụ riêng sẽ dùng giá HĐ.
            </span>
          )}
        </div>
        {loaded && feeNotice && <p className="text-sm text-amber-800">{feeNotice}</p>}

        {recoveryResult && <div role="status" className="max-h-32 overflow-y-auto rounded-md border border-amber-300 bg-amber-50 p-3 text-sm">
          <p className="font-medium">Đã xác minh kết quả lần tạo trước</p>
          {recoveryResult.rows.map(row => <p key={row.contractId}>
            {row.invoiceNumber} — kỳ {row.billingMonth}. {row.matchesCurrentIntent
              ? 'Ý định trước đã được lưu.'
              : row.billingMonth !== recoveryResult.billingMonth
                ? `Kỳ ${recoveryResult.billingMonth} chưa được tạo cho dòng này. Nội dung đang nhập chưa được lưu.`
                : 'Nội dung đang nhập chưa được lưu cho dòng này.'}
          </p>)}
        </div>}

        <div className="flex-1 overflow-auto border rounded-md">
          <table className="min-w-full text-sm">
            <thead className="bg-slate-100 sticky top-0 z-10">
              <tr className="text-xs uppercase">
                <th className="p-2 border w-8">
                  <Checkbox aria-label="Chọn tất cả phòng có thể tích chung" disabled={!!pendingLoad} checked={allSelected} onCheckedChange={toggleAll} />
                </th>
                <th className="p-2 border text-left">Phòng</th>
                <th className="p-2 border text-right">Giá Phòng</th>
                <th className="p-2 border text-right w-[70px]">Số người</th>
                <th className="p-2 border text-right w-[90px] min-w-[90px]">Chỉ số đầu</th>
                <th className="p-2 border text-right w-[100px] min-w-[100px]">Chỉ số cuối</th>
                <th className="p-2 border text-right min-w-28">Tiền điện</th>
                <th className="p-2 border text-right">Nước</th>
                <th className="p-2 border text-right">Phí Dịch Vụ</th>
                <th className="p-2 border text-right w-[150px]" title="Khoản thu thêm của kỳ (VD: phí gửi xe, tiền thiếu kỳ trước). Có số tiền thì phải nhập nội dung; không chia theo ngày.">Thu thêm</th>
                <th className="p-2 border text-right">Giảm trừ</th>
                <th className="p-2 border text-right bg-red-50/60" title={PREVIOUS_DEBT_HINT}>Nợ cũ</th>
                <th className="p-2 border text-right bg-amber-50">Tổng</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 && (
                <tr>
                  <td colSpan={13} className="text-center p-8 text-muted-foreground">
                    {pendingLoad ? 'Đang chờ dữ liệu lập hoá đơn.' : loaded ? 'Toà này không có hợp đồng đang hiệu lực.' : 'Chưa tải dữ liệu.'}
                  </td>
                </tr>
              )}
              {rows.map((r, i) => {
                const transferPrice = transferRents.data?.[r.contract_id];
                const rentError = transferRentMismatch(transferPrice, r.rent_price);
                const total = computeRowTotal(r);
                const rowDays = calcProratedDays(r.period_start_date, r.period_end_date);
                const extraError = excelExtraChargeError(r);
                const moveOut = moveOutInPeriod(r, submitContext?.billingMonth);
                const moveOutLabel = formatISODayMonth(moveOut);
                const overdueMoveOut = moveOut && moveOut < today;
                const partialPeriod = moveOut && submitContext && moveOut.startsWith(billingMonth) && moveOut > submitContext.fromDate;
                const lowerReading = r.meter_id && !r.meter_billing?.some(source => source.end) && !r.meter_billing_error
                  ? lowerElectricReadingMessage(r.prev_reading, r.current_reading)
                  : null;
                const electricReason = showZeroElectric && r.selected ? rowZeroElectricReason(r) : null;
                const electricWarning = lowerReading ?? (electricReason?.kind !== 'no-meter' ? electricReason?.message : undefined);
                return (
                  <tr key={r.contract_id} className={electricWarning ? 'bg-red-50' : !r.selected && !moveOut ? 'opacity-50' : ''}>
                    <td className="p-1 border text-center">
                      <Checkbox
                        aria-label={`Chọn phòng ${r.room_name}`}
                        checked={r.selected}
                        disabled={isLocked(r)}
                        onCheckedChange={(v) => updateRow(i, { selected: !!v, selectedTouched: true })}
                      />
                    </td>
                    <td className="p-1 border font-medium">
                      {r.room_name}
                      {moveOut && <div className="w-36 space-y-0.5 text-xs">
                        <p className={overdueMoveOut ? 'text-destructive' : 'text-amber-800'}>{overdueMoveOut ? `Đã quá ngày báo trả ${moveOutLabel}, kiểm lại hợp đồng` : `Sắp trả ${moveOutLabel}`}</p>
                        {partialPeriod && <p className="font-normal text-muted-foreground">Muốn thu tới ngày này: tích phòng, bấm bút chì ở cột Tổng, nhập {formatISODayMonth(submitContext.fromDate)} tới {moveOutLabel}.</p>}
                      </div>}
                      {electricWarning && <p role="alert" className="min-w-28 text-xs text-red-800">{electricWarning}</p>}
                      {r.meter_billing_error && <p role="alert" className="text-xs text-destructive">{r.meter_billing_error}</p>}
                      {isLocked(r) && !r.submit_error && <p className="whitespace-nowrap text-xs font-normal text-muted-foreground">Đã tạo hoá đơn</p>}
                    </td>
                    <td className="p-1 border">
                      <CurrencyInput
                        className="h-7 text-right"
                        suffix={false}
                        value={r.rent_price}
                        onChange={(v) => updateRow(i, { rent_price: v })}
                      />
                      {rentError && <div className="text-xs text-destructive" role="alert">{rentError}
                        <button type="button" className="underline" onClick={() => updateRow(i, { rent_price: transferPrice })}>Dùng mức đã tính</button>
                      </div>}
                      {transferPrice !== undefined && !rentError && <span className="text-xs text-muted-foreground">Đã chia theo ngày chuyển phòng</span>}
                    </td>
                    <td className="p-1 border">
                      <NumberInput
                        className="h-7 text-right"
                        value={r.occupants}
                        onChange={(v) => updateRow(i, { occupants: v })}
                      />
                    </td>
                    <td className="p-1 border">
                      {r.meter_billing?.some(source => source.end) ? <div className="space-y-2">{r.meter_billing.map(source => <div key={source.meterId} className="flex items-center justify-end gap-2">
                        <span className="text-xs">{r.meter_billing!.length > 1 && <span className="block text-muted-foreground">{source.meterName}</span>}{source.start ? Number(source.start.value).toLocaleString('vi-VN') : 'Chưa có'}</span>
                        <MeterEvidenceThumb captureId={source.start?.captureId} label={`Số đầu ${source.meterName}`} />
                      </div>)}</div> : r.meter_id ? (
                        r.prev_reading_overridden ? (
                          <div className="relative">
                            <NumberInput
                              className="h-7 text-right pr-6"
                              allowDecimal
                              value={r.prev_reading}
                              onChange={(v) => updateRow(i, { prev_reading: roundReading(v ?? 0) })}
                            />
                            <Pencil className="absolute right-1.5 top-1/2 -translate-y-1/2 h-3 w-3 text-amber-600 pointer-events-none" />
                          </div>
                        ) : (
                          <div className="flex items-center justify-end gap-1 pr-1">
                            <span className="text-slate-600 text-right tabular-nums">
                              {r.prev_reading.toLocaleString('vi-VN', { maximumFractionDigits: 20 })}
                            </span>
                            <button
                              type="button"
                              title="Sửa tay chỉ số đầu"
                              className="text-slate-400 hover:text-amber-600 p-0.5 rounded"
                              onClick={() => updateRow(i, { prev_reading_overridden: true })}
                            >
                              <Pencil className="h-3 w-3" />
                            </button>
                          </div>
                        )
                      ) : (
                        <QuickElectricMeter
                          buildingId={buildingId}
                          buildingName={selectedBuilding?.name}
                          buildingOrganizationId={selectedBuilding?.organization_id}
                          roomId={r.room_id}
                          roomName={r.room_name}
                          disabled={submitting || isLocked(r) || sourcesBlocked}
                          onCreated={meter => attachMeter(r, meter)}
                        />
                      )}
                    </td>
                    <td className="p-1 border">
                      {r.meter_billing?.some(source => source.end) ? <div className="space-y-2">{r.meter_billing.map(source => <div key={source.meterId} className="flex items-center justify-end gap-2">
                        <span className="text-xs">{r.meter_billing!.length > 1 && <span className="block text-muted-foreground">{source.meterName}</span>}{source.end ? Number(source.end.value).toLocaleString('vi-VN') : 'Chưa chốt'}</span>
                        <MeterEvidenceThumb captureId={source.end?.captureId} label={`Số cuối ${source.meterName}`} />
                      </div>)}</div> : <NumberInput
                        aria-label={`Chỉ số cuối phòng ${r.room_name}`}
                        className="h-7 text-right"
                        disabled={!r.meter_id}
                        allowDecimal
                        value={r.current_reading === '' ? null : r.current_reading}
                        onChange={(v) =>
                          updateRow(i, {
                            current_reading: roundReading(v),
                          })
                        }
                      />}
                    </td>
                    <td className="p-1 border">
                      <CurrencyInput
                        className="h-7 text-right"
                        suffix={false}
                        value={Math.round(r.electric_amount)}
                        disabled={r.meter_billing?.some(source => !!source.end)}
                        onChange={(v) =>
                          updateRow(i, {
                            electric_amount: v,
                            electric_overridden: true,
                          })
                        }
                      />
                    </td>
                    <td className="p-1 border">
                      <CurrencyInput
                        className="h-7 text-right"
                        suffix={false}
                        value={Math.round(r.water_amount)}
                        onChange={(v) =>
                          updateRow(i, {
                            water_amount: v,
                            water_overridden: true,
                          })
                        }
                      />
                    </td>
                    <td className="p-1 border">
                      <CurrencyInput
                        className="h-7 text-right"
                        suffix={false}
                        value={r.pdv_amount}
                        aria-label={`Phí dịch vụ phòng ${r.room_name}`}
                        onChange={(v) => updateRow(i, { pdv_amount: v, pdv_overridden: true })}
                      />
                      {r.pdv_from_contract && !r.pdv_overridden && r.pdv_rate !== defaults.pdv
                        && <p className="text-xs text-muted-foreground">Giá riêng của hợp đồng</p>}
                    </td>
                    <td className="p-1 border align-top">
                      <CurrencyInput
                        className="h-7 text-right"
                        suffix={false}
                        aria-label={`Thu thêm phòng ${r.room_name}`}
                        value={r.extra_amount}
                        onChange={(v) => updateRow(i, { extra_amount: v })}
                      />
                      {/* Ô nội dung chỉ hiện khi có số tiền: dòng không thu thêm giữ gọn; Tab từ ô số đi thẳng vào đây. */}
                      {r.transferElectric?.map(line => <p className="mt-1 whitespace-normal text-xs" key={line.room_transfer_electric_charge_id}>
                        {line.description} · {fmt(line.unit_price)}đ
                      </p>)}
                      {r.extra_amount !== 0 && (
                        <Input
                          className="mt-1 h-6 px-1.5 text-xs"
                          aria-label={`Nội dung thu thêm phòng ${r.room_name}`}
                          aria-invalid={!!extraError}
                          placeholder="VD: phí gửi xe"
                          value={r.extra_note}
                          onChange={(e) => updateRow(i, { extra_note: e.target.value })}
                        />
                      )}
                      {/* Số không hợp lệ đã có câu báo của chính ô tiền. */}
                      {extraError && Number.isFinite(r.extra_amount) && <div role="alert" className="text-xs text-red-700">{extraError}</div>}
                    </td>
                    <td className="p-1 border">
                      <div className="relative">
                        <CurrencyInput
                          className="h-7 text-right pr-3"
                          suffix={false}
                          value={r.discount}
                          onChange={(v) => updateRow(i, { discount: v })}
                        />
                        <DiscountNoteTrigger
                          value={r.discount_notes}
                          onChange={(v) => updateRow(i, { discount_notes: v })}
                          disabled={r.discount <= 0}
                        />
                      </div>
                      {r.support_plan_revision && <div className="text-[10px] leading-tight text-slate-600">Hỗ trợ {fmt(r.invoice_support_amount ?? 0)}đ · Giảm khác {fmt(Math.max(0, r.discount - (r.invoice_support_amount ?? 0) - r.applied_credit))}đ · Credit {fmt(r.applied_credit)}đ</div>}
                      {r.support_error && <div role="alert" className="text-xs text-red-700">{r.support_error}</div>}
                      {r.submit_error && <div role="alert" className="text-xs text-red-700">{r.submit_error}</div>}
                      {supportQuotes.states[i]?.error && !r.support_error && <div role="alert" className="text-xs text-red-700">{supportQuotes.states[i].error}</div>}
                      {r.support_plan_revision && r.selected && !supportQuotes.states[i]?.ready && !supportQuotes.states[i]?.error && <InlineSkeleton label="hỗ trợ của phòng" width="6rem" className="mt-0.5" />}
                    </td>
                    <td className="p-1 border bg-red-50/30">
                      {/* Nợ cũ do máy tính, không gõ tay: gõ số tự do (khác tổng nguồn) làm hoá đơn không thu được. */}
                      <DepositNotices rows={depositNotices?.get(r.contract_id)?.filter(row => row.billing_month < billingMonth)} />
                      {priorRows ? (
                        <div className="min-w-44 whitespace-normal">
                          <DebtNotice rows={previousMonths(priorRows.filter(row => row.contract_id === r.contract_id), billingMonth)} current={total} />
                          {!priorRows.some(row => row.contract_id === r.contract_id && row.billing_month < billingMonth) && '0 đ'}
                        </div>
                      ) : (
                      <HoverCard openDelay={0} closeDelay={100}>
                        <HoverCardTrigger asChild>
                          <div className="flex items-center justify-end gap-1">
                            <span
                              aria-label={`Nợ cũ phòng ${r.room_name}`}
                              title={PREVIOUS_DEBT_HINT}
                              className={`px-1 text-right tabular-nums ${r.previous_debt > 0 ? 'text-red-600 font-medium' : 'text-slate-600'}`}
                            >
                              {fmt(r.previous_debt)}
                            </span>
                            {!r.previous_debt_overridden && r.previous_debt > 0 && (
                              <button
                                type="button"
                                title="Bỏ nợ cũ khỏi hoá đơn này"
                                aria-label={`Bỏ nợ cũ khỏi hoá đơn phòng ${r.room_name}`}
                                className="text-slate-400 hover:text-red-600 p-0.5 rounded"
                                onClick={() => clearPreviousDebt(i)}
                              >
                                <Eraser className="h-3 w-3" />
                              </button>
                            )}
                            <button
                              type="button"
                              title="Tải lại nợ cũ tự động"
                              aria-label={`Lấy lại nợ cũ máy tính phòng ${r.room_name}`}
                              className="text-slate-400 hover:text-amber-600 p-0.5 rounded"
                              onClick={() => reloadPreviousDebt(r)}
                            >
                              <RotateCcw className="h-3 w-3" />
                            </button>
                          </div>
                        </HoverCardTrigger>
                        <HoverCardContent className="w-80 text-xs" align="end">
                          <div className="font-semibold text-sm mb-2 text-red-700">
                            Nợ cũ phòng {r.room_name}: {formatCurrency(r.previous_debt || 0)}
                          </div>
                          {r.previous_debt_sources.length === 0 ? (
                            <p className="text-muted-foreground">
                              Không có nợ cũ (HĐ &lt; 10K được làm tròn bỏ qua).
                            </p>
                          ) : (
                            <ul className="space-y-1">
                              {r.previous_debt_sources.map((s, j) => (
                                <li key={j} className="flex justify-between gap-2 border-b border-dashed pb-1 last:border-0">
                                  <span className="truncate">
                                    {s.type === 'deposit' ? '🏠 ' : '📄 '}
                                    {s.label}
                                  </span>
                                  <span className="tabular-nums font-medium">{formatCurrency(s.amount)}</span>
                                </li>
                              ))}
                            </ul>
                          )}
                          {r.previous_debt_overridden && (
                            <p className="text-[10px] text-amber-700 mt-2">
                              ⚠ Đã bỏ nợ cũ khỏi hoá đơn này — bấm ↻ để lấy lại số máy tính.
                            </p>
                          )}
                          <p className="text-[10px] text-muted-foreground mt-2">{PREVIOUS_DEBT_HINT}</p>
                        </HoverCardContent>
                      </HoverCard>
                      )}
                      {r.previous_debt_overridden && <p className="text-right text-[10px] leading-tight text-amber-700">Đã bỏ khỏi hoá đơn này</p>}
                    </td>
                    <td className="p-1 border text-right font-semibold bg-amber-50">
                      <div className="flex items-center justify-end gap-1">
                        <div className="flex flex-col items-end leading-tight">
                          <span className="tabular-nums">{fmt(total)}</span>
                          {rowDays > 0 && (
                            <span className="text-[10px] font-normal text-emerald-700">
                              {rowDays}/30 ngày
                            </span>
                          )}
                        </div>
                        <button
                          type="button"
                          title={transferPrice !== undefined ? transferRentPeriodNote : 'Prorate theo ngày bắt đầu/kết thúc'}
                          className={`p-0.5 rounded hover:bg-amber-100 ${
                            rowDays > 0
                              ? 'text-emerald-600'
                              : 'text-slate-400 hover:text-amber-700'
                          }`}
                          onClick={() => setProrateRowIdx(i)}
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
            {rows.length > 0 && (
              <tfoot className="sticky bottom-0 bg-slate-100">
                <tr className="font-semibold">
                  <td colSpan={11} className="p-2 border text-right">
                    Tổng {totals.count} phòng đã chọn:
                  </td>
                  <td className="p-2 border text-right text-red-700 bg-red-50/40">
                    {fmt(totals.previousDebtSum)}đ
                  </td>
                  <td className="p-2 border text-right text-indigo-700 text-base">
                    {fmt(totals.total)}đ
                  </td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>

        {submitError && <p role="alert" className="text-sm text-destructive">{submitError}</p>}
        {/* Giới hạn chiều cao: danh sách dài không được ép vùng bảng (flex-1) còn 0 px; cảnh báo chỉ số nằm ngoài để luôn thấy. */}
        {submitResult && <div role="status" className="max-h-32 overflow-y-auto rounded-md border p-2 text-sm space-y-1">
          {submitResult.rows.map(row=><p key={row.contractId}>{row.roomName}: {row.invoiceId?<a className="text-primary underline" href={`/invoices/${row.invoiceId}`} target="_blank" rel="noreferrer">Đã tạo hoá đơn — xem biên nhận</a>:row.error}{row.readingSaved?' Chỉ số điện đã lưu.':''}</p>)}
        </div>}
        {submitResult && submitResult.readingFails.length>0 && <p role="alert" className="text-sm text-destructive">Chưa lưu được chỉ số điện: {submitResult.readingFails.join(', ')}. Kiểm tra hoá đơn từng phòng ở trên; không tạo lại những hoá đơn đã có biên nhận.</p>}
        <DialogFooter className="pt-2">
          <Button variant="outline" onClick={requestClose} disabled={submitting}>
            Huỷ
          </Button>
          <Button
            onClick={() => void handleSubmit()}
            disabled={submitting || totals.count === 0 || sourcesBlocked || rentUnavailable || invalidSelectedRent || !supportQuotes.ready}
            className="bg-indigo-600 hover:bg-indigo-700"
          >
            {submitting ? (
              <>
                <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                Đang tạo...
              </>
            ) : (
              <>Tạo {totals.count} hoá đơn</>
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
      <ZeroElectricConfirmation
        warnings={electricPrompt?.warnings ?? []}
        withoutMeters={electricPrompt?.withoutMeters}
        onCancel={() => setElectricPrompt(null)}
        onConfirm={() => {
          setElectricPrompt(null);
          void handleSubmit(true);
        }}
      />
      <ProrateRowDialog
        row={prorateRowIdx != null ? rows[prorateRowIdx] : null}
        onClose={() => setProrateRowIdx(null)}
        onApply={(startDate, endDate) => {
          if (prorateRowIdx == null) return;
          updateRow(prorateRowIdx, {
            period_start_date: startDate,
            period_end_date: endDate,
          });
          setProrateRowIdx(null);
        }}
        onClear={() => {
          if (prorateRowIdx == null) return;
          updateRow(prorateRowIdx, {
            period_start_date: null,
            period_end_date: null,
          });
          setProrateRowIdx(null);
        }}
      />
    </Dialog>
  );
}

interface ProrateRowDialogProps {
  row: RowData | null;
  onClose: () => void;
  onApply: (startDate: string, endDate: string) => void;
  onClear: () => void;
}

function ProrateRowDialog({ row, onClose, onApply, onClear }: ProrateRowDialogProps) {
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');

  useEffect(() => {
    if (row) {
      setStart(row.period_start_date || '');
      setEnd(row.period_end_date || '');
    }
  }, [row]);

  const days = calcProratedDays(start, end);
  const open = row != null;
  const previewRent = row?.transferPeriodRent ?? (row && days > 0 ? prorateAmount(row.rent_price, days) : row?.rent_price ?? 0);
  const previewWater = row && days > 0 ? prorateAmount(row.water_amount, days) : row?.water_amount ?? 0;
  const previewPDV = row && days > 0 ? prorateAmount(row.pdv_amount, days) : row?.pdv_amount ?? 0;
  const previewExtra = row ? excelExtraAmount(row) + oldElectricAmount(row) : 0;
  const previewTotal =
    previewRent + (row?.electric_amount ?? 0) + previewWater + previewPDV + previewExtra - (row?.discount ?? 0);

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            Prorate phòng {row?.room_name || ''}
          </DialogTitle>
          <DialogDescription>
            {row?.transferPeriodRent !== undefined ? transferRentPeriodNote : <>Điền ngày bắt đầu và kết thúc thực tế → tiền phòng + nước + PDV sẽ chia tỉ lệ <code>/30 × số ngày</code>.</>}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label className="text-xs">Ngày bắt đầu</Label>
              <DateInput value={start} onChange={setStart} />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Ngày kết thúc</Label>
              <DateInput value={end} onChange={setEnd} />
            </div>
          </div>

          {days > 0 ? (
            <div className="border rounded-md p-3 bg-emerald-50 text-sm space-y-1">
              <div className="font-medium text-emerald-800">
                {days}/30 ngày — đã prorate
              </div>
              <div className="grid grid-cols-2 gap-x-3 gap-y-0.5 text-xs text-slate-700">
                <div>Tiền phòng:</div>
                <div className="text-right tabular-nums">{fmt(previewRent)}đ</div>
                <div>Tiền điện:</div>
                <div className="text-right tabular-nums">{fmt(row?.electric_amount ?? 0)}đ <span className="text-slate-400">(không prorate)</span></div>
                <div>Nước:</div>
                <div className="text-right tabular-nums">{fmt(previewWater)}đ</div>
                <div>PDV:</div>
                <div className="text-right tabular-nums">{fmt(previewPDV)}đ</div>
                {previewExtra > 0 && <>
                  <div>Thu thêm:</div>
                  <div className="text-right tabular-nums">{fmt(previewExtra)}đ <span className="text-slate-400">(không prorate)</span></div>
                </>}
                <div>Giảm trừ:</div>
                <div className="text-right tabular-nums">−{fmt(row?.discount ?? 0)}đ</div>
                <div className="font-semibold pt-1 border-t mt-1">Tổng:</div>
                <div className="text-right tabular-nums font-semibold pt-1 border-t mt-1">{fmt(previewTotal)}đ</div>
              </div>
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">
              Bỏ trống cả 2 ngày để không prorate (giữ giá full tháng).
            </p>
          )}
        </div>
        <DialogFooter className="gap-2">
          {(row?.period_start_date || row?.period_end_date) && (
            <Button type="button" variant="outline" onClick={onClear}>
              Xoá prorate
            </Button>
          )}
          <Button type="button" variant="outline" onClick={onClose}>
            Huỷ
          </Button>
          <Button
            type="button"
            disabled={!start || !end || days <= 0}
            onClick={() => onApply(start, end)}
          >
            Áp dụng
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
