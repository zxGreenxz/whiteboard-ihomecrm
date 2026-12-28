import { useTransferCharges } from '@/hooks/useRoomTransferElectric';
import { pendingElectricLines } from '@/lib/roomTransferElectric';
import { contractDiscountFields } from '@/types/contract';
import { useContractInvoiceRents } from '@/hooks/invoices/useContractInvoiceRents';
import {QueryRegion} from '@/components/errors/QueryRegion';
import { InlineSkeleton } from '@/components/loading/LoadingState';
import {InvoicePartialError,invoiceFailureMessage,invoiceLabel} from '@/lib/invoiceFeedback';
import {voucherOutcomeUnknown} from '@/lib/voucherFeedback';
import {beforeWrite} from '@/lib/beforeWrite';
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps } from 'react';
import { QuickElectricMeter } from '@/components/meters/MeterForm';
import { useForm, type Path, type Resolver } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useQuery } from '@tanstack/react-query';
import * as z from 'zod';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useCreateInvoice, useExcessAmount } from '@/hooks/useInvoices';
import { onCreditRefund, removeRefundedCredit } from '@/lib/customerCreditRefund';
import { invoiceCreditAfterPromotion, invoiceCreditLimitError, invoiceCreditNotes } from '@/lib/customerCreditRpc';
import type { InvoiceFormData, PreviousDebtSource } from '@/types/invoice';
import { isContractInEffect } from '@/types/contract';
import { useContracts } from '@/hooks/useContracts';
import { useVehicles } from '@/hooks/useVehicles';
import { useBuildings } from '@/hooks/useBuildings';
import { useRooms } from '@/hooks/useRooms';
import { useBuildingServices } from '@/hooks/useBuildingServices';
import { supabase } from '@/integrations/supabase/client';
import { getSessionUser } from "@/lib/authSession";
import { useToast } from '@/hooks/use-toast';
import { computePreviousDebt, getContractDiscountSlot } from '@/lib/invoiceHelpers';
import { useInvoiceRentSupport } from '@/hooks/invoices/useInvoiceRentSupport';
import { useRoomTransferInvoiceRents } from '@/hooks/invoices/useRoomTransferInvoiceRents';
import { transferRentMismatch } from '@/lib/roomTransferInvoiceRent';
import { format, addMonths } from 'date-fns';
import { resolveInvoicePricing } from '@/lib/contractServicePricing';
import { todayISO } from '@/lib/collect';
import { closingDayIn, monthEndOf } from '@/lib/vnDate';
import { pickLatestReading, type MeterReadingOrder } from '@/lib/latestMeterReading';
import { financialReadNumber, financialReadRows } from '@/lib/financialReadValidation';
import { invoiceReloadingMessage, zeroElectricReason } from '@/lib/zeroElectricReason';
import { ZeroElectricConfirmation } from './ZeroElectricConfirmation';
import { buildingServiceFeeNotice } from '@/lib/buildingPriceDefaults';
import {
  buildInvoiceItems,
  firstEntryError,
  invoiceEntrySchema,
  makeEntryValues,
  monthLabel,
  resolveBuildingDefaults,
  type BuildingServiceRow,
  type InvoiceEntryValues,
} from '@/lib/invoiceEntry';
import { InvoiceEntryShell } from './invoice-entry/InvoiceEntryShell';
import { useInvoiceEntry } from './invoice-entry/useInvoiceEntry';
import type { InvoiceEntrySelectors, InvoiceEntryVariant } from './invoice-entry/types';
import { useOrganization } from '@/contexts/OrganizationContext';
import { withOrg } from '@/lib/orgPayload';

interface GenerateInvoiceDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Chọn sẵn `<toà>:<phòng>:<tháng>` cho lần mở đầu tiên; đóng hộp là quên. */
  start?: string | null;
}

const createInvoiceSchema = invoiceEntrySchema.extend({
  contract_id: z.string().min(1, 'Vui lòng chọn hợp đồng'),
});

type CreateInvoiceValues = InvoiceEntryValues & { contract_id: string };

interface NamedRow { id: string; name: string }
interface VehicleRow { parking_fee?: number | string | null; license_plate?: string | null; vehicle_type?: string | null }

const initialValues = (month = format(new Date(), 'yyyy-MM')): CreateInvoiceValues => ({
  ...makeEntryValues({
    issue_date: todayISO(),
    // format() của date-fns đọc theo giờ LOCAL; toISOString() thì đổi sang UTC
    // rồi cắt, nên trước 7h sáng giờ VN sẽ ra ngày hôm trước.
    due_date: format(addMonths(new Date(), 1), 'yyyy-MM-dd'),
    billing_month: month,
  }),
  contract_id: '',
});

const SELECT_TRIGGER: Record<InvoiceEntryVariant, string> = {
  desktop: 'h-8 rounded-md border-[hsl(210_20%_88%)] bg-white px-1.5 text-[13px] font-semibold',
  mobile: 'ien-in',
};

/** Sổ chỉ số đã duyệt của một công tơ lúc hộp đọc: số khởi tạo và các dòng. */
interface MeterBook {
  initial: number | null;
  rows: (MeterReadingOrder & { current_reading: number; settlement_month: string | null; reading_code: string | null })[];
}
/** Dòng chỉ số của kỳ `month`, không tính dòng chuyển phòng (CPH) và thanh lý (TLY). */
const rowsOf = ({ rows }: MeterBook, month: string) => rows.filter(row => row.settlement_month === month && !/^(CPH|TLY)/.test(row.reading_code ?? ''));
/** Số cuối gần nhất của sổ; có `month` thì chỉ tính tới trước các dòng của kỳ đó. */
const newestIn = (book: MeterBook, month?: string) => {
  const own = month === undefined ? [] : rowsOf(book, month);
  const newest = pickLatestReading(book.rows.filter(row => !own.includes(row) && (month === undefined || (row.settlement_month ?? '') <= month)));
  return financialReadNumber(newest ? newest.current_reading : book.initial ?? 0);
};

/** Chỉ số điện hộp này đã gửi cho một kỳ mà hoá đơn hoặc chỉ số của kỳ chưa xong. */
interface SentReading {
  /** Rỗng khi phòng chưa gắn công tơ: không có sổ để ghi, chỉ giữ số của hoá đơn đã tạo. */
  meterId: string;
  /** Lúc đó: số mới nhất của công tơ, số mới nhất trước kỳ này, số đầu trên màn, và số đầu có phải do người dùng tự sửa không. */
  latest?: number; before?: number; previous: number; edited: boolean;
  /** Số cuối và tiền điện gõ tay (nếu có) của lần gửi gần nhất. */
  current: number; electric?: number;
  /** Số cuối chắc chắn đã vào sổ chỉ số; các số gửi sau đó mà còn chưa rõ, cũ trước mới sau. */
  saved?: number; unsure: number[];
}
/** Số còn chưa rõ mà sổ của đúng kỳ đó đã có thì nó đã ghi. Sổ của kỳ không còn dòng nào (bị bỏ duyệt, bị xoá) thì chưa số nào là đã ghi. */
const matchBook = (sent: SentReading, inBook: number[]): SentReading => {
  if (!inBook.length) return sent.saved === undefined ? sent : { ...sent, saved: undefined };
  const saved = sent.unsure.filter(value => inBook.includes(value)).pop();
  return saved === undefined ? sent : { ...sent, saved, unsure: sent.unsure.filter(value => !inBook.includes(value)) };
};
/**
 * Kết quả lần lưu gần nhất, giữ riêng theo hợp đồng và tháng; hợp đồng hoặc tháng khác lập bình thường. `locked`: hoá đơn có thể đã tạo
 * nên chỉ được đối chiếu. `reading` hoặc `locked` còn thì đóng hộp mở lại vẫn thấy. `seen`: đã chọn lại đúng kỳ đó và máy chủ đã có hoá
 * đơn của kỳ, nên thôi nhắc ở kỳ khác.
 */
interface SaveNotice { label?: string; seen?: boolean; reading?: SentReading; message?: string | null; invoiceId?: string; locked?: boolean }
const saveKeyOf = (contractId: string, month: string) => `${contractId}|${month}`;
const sentReadingNote = ({ meterId, saved, unsure }: SentReading, currentMeter: string | null, locked = false) => {
  const show = (value: number) => value.toLocaleString('vi-VN');
  const replaced = !!currentMeter && currentMeter !== meterId;
  const book = replaced ? 'sổ chỉ số của công tơ trước' : 'sổ chỉ số';
  // Lần ghi sau chỉ đọc sổ của công tơ đang gắn, còn kỳ đang khoá hay đã có hoá đơn thì máy không ghi chỉ số nữa: phải tự xem.
  const next = replaced || locked ? 'mở sổ đó để xem lại' : 'máy kiểm lại trước khi ghi lần sau';
  return (saved === undefined ? '' : `Đã ghi số cuối ${show(saved)} vào ${book}. `)
    + (unsure.length ? `Chưa rõ số cuối ${unsure.map(show).join(' và ')} đã vào ${book} chưa; ${next}. ` : '');
};

/**
 * Hoá đơn tháng "đang hoạt động" (chưa huỷ, chưa xoá) của hợp đồng trong kỳ. HĐ đã huỷ KHÔNG block tạo lại — khớp partial unique index
 * `deleted_at IS NULL AND status <> CANCELLED`. Hoá đơn THANH LÝ (kind SETTLEMENT) được phép chung tháng — không block.
 */
async function readPeriodInvoice(contractId: string, billingMonth: string) {
  const { data, error } = await supabase
    .from('invoices')
    .select('id, invoice_number')
    .eq('contract_id', contractId)
    .eq('billing_month', billingMonth)
    .is('deleted_at', null)
    .neq('status', 'CANCELLED')
    .eq('kind', 'MONTHLY')
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data ?? null;
}

/**
 * Tạo hoá đơn lẻ cho một hợp đồng — dùng bộ nhập liệu chung với "Sửa hoá đơn".
 * Giá trị nạp từ hợp đồng/đơn giá toà là "giá trị gốc" để đánh dấu ô đã đổi và
 * để nút "Về giá trị gốc" quay lại.
 */
const GenerateInvoiceDialog = ({ open, onOpenChange, start }: GenerateInvoiceDialogProps) => {
  const [startBuilding = '', startRoom = '', startMonth] = start?.split(':') ?? [];
  const [filterBuildingId, setFilterBuildingId] = useState<string>(startBuilding);
  const [filterRoomId, setFilterRoomId] = useState<string>(startRoom);
  // Phòng được mở sẵn, người dùng chưa đổi. Tháng thiếu hoá đơn có thể là của khách cũ: khách mới vào sau thì không tự chọn.
  const [roomGiven, setRoomGiven] = useState(!!startRoom);
  const [meter, setMeter] = useState<{
    id: string | null;
    book?: MeterBook;
    onCreated?: ComponentProps<typeof QuickElectricMeter>['onCreated'];
  } | null>(null);
  const [meterDialogOpen, setMeterDialogOpen] = useState(false);
  const [baseline, setBaseline] = useState<InvoiceEntryValues>(() => initialValues(startMonth));
  const [debtSources, setDebtSources] = useState<PreviousDebtSource[]>([]);

  const createMutation = useCreateInvoice({silent:true});
  const [saveNotices, setSaveNotices] = useState<Record<string, SaveNotice>>({});
  const [meterError,setMeterError]=useState<string|null>(null);
  const [submitting, setSubmitting] = useState(false);
  const submitInFlight = useRef(false);
  const [electricPrompt, setElectricPrompt] = useState<{
    warning: { id: string; roomName: string; message: string };
  } | null>(null);
  const { toast } = useToast();
  const { selectedOrganizationId } = useOrganization();
  // Chỉ kéo HĐ ACTIVE server-side — dialog lập hoá đơn không cần HĐ đã thanh
  // lý/nháp (filter client giữ lại như chốt chặn phụ).
  // enabled: open — dialog mounted sẵn (đóng) không fetch, đỡ kéo cả bảng HĐ
  // full-PII mỗi lần tải trang /invoices.
  const contractsQuery = useContracts({ statuses: ['ACTIVE'], enabled: open });
  const {data:contractsData}=contractsQuery;
  const allActiveContracts = (contractsData ?? []).filter((c) => isContractInEffect(c.status));
  const contracts = allActiveContracts.filter((c) => {
    if (filterBuildingId && c.room?.building_id !== filterBuildingId) return false;
    if (filterRoomId && c.room_id !== filterRoomId) return false;
    return true;
  });
  const buildingsQuery=useBuildings({enabled:open});
  const {data:buildings=[]}=buildingsQuery;
  const roomsQuery = useRooms(filterBuildingId || undefined, {
    enabled: open,
  });

  const {data:rooms=[]}=roomsQuery;
  const form = useForm<CreateInvoiceValues>({
    resolver: zodResolver(createInvoiceSchema) as Resolver<CreateInvoiceValues>,
    defaultValues: initialValues(startMonth),
  });
  const {
    handleSubmit,
    formState: { errors },
    setValue,
    watch,
    reset,
  } = form;

  /** Nạp giá trị tự động: vừa ghi vào form, vừa ghi vào "giá trị gốc". */
  const seed = useCallback(
    (patch: Partial<InvoiceEntryValues>) => {
      for (const [key, value] of Object.entries(patch)) {
        setValue(key as Path<CreateInvoiceValues>, value as never);
      }
      setBaseline((b) => ({ ...b, ...patch }));
    },
    [setValue],
  );

  const watchedContractId = watch('contract_id');
  const watchedBillingMonth = watch('billing_month') || '';
  const saveKey = saveKeyOf(watchedContractId, watchedBillingMonth);
  const saveNotice = saveNotices[saveKey];
  const reconcileRequired = !!saveNotice?.locked;
  const otherLocked = Object.values(saveNotices).filter(item => item.locked && !item.seen && item !== saveNotice).map(item => item.label);

  const selectedContract = contracts?.find((c) => c.id === watchedContractId);
  const buildingIdOfContract = selectedContract?.room?.building_id || '';
  const transferRents = useRoomTransferInvoiceRents(buildingIdOfContract, watchedBillingMonth, open && !!selectedContract);
  const oldElectric = useTransferCharges(buildingIdOfContract, open && !!selectedContract);
  const oldLines = useMemo(() => pendingElectricLines(oldElectric.data, watchedContractId), [oldElectric.data, watchedContractId]);
  const monthRents = useContractInvoiceRents(buildingIdOfContract, watchedBillingMonth, open && !!selectedContract);
  const rentContext = JSON.stringify([open, watchedContractId, watchedBillingMonth]);
  const editedRent = useRef(false);
  const transferPrice = transferRents.data?.[watchedContractId];
  const rentError = transferRentMismatch(transferPrice, watch('rent_price'));
  const quotedRent = transferRents.data && monthRents.data && !monthRents.isFetching && !monthRents.isError && selectedContract
    ? transferRents.data[selectedContract.id] ?? monthRents.data[selectedContract.id] ?? Number(selectedContract.rent_price ?? 0)
    : undefined;
  useEffect(() => {
    editedRent.current = false;
    seed({ rent_price: 0 });
  }, [rentContext, seed]);
  useEffect(() => {
    if (quotedRent === undefined) return;
    if (editedRent.current) setBaseline(previous => ({ ...previous, rent_price: quotedRent }));
    else seed({ rent_price: quotedRent });
  }, [rentContext, quotedRent, seed]);
  const servicesQuery=useBuildingServices(buildingIdOfContract);
  const {data:bldSvc}=servicesQuery;
  // Chỉ fetch xe của HĐ đã chọn — trước đây khi chưa chọn HĐ fetch TOÀN BỘ xe
  // (count exact) ngay lúc tải trang dù dialog đang đóng.
  const vehiclesQuery = useVehicles(
    watchedContractId ? { contract_id: watchedContractId } : undefined,
    undefined,
    { enabled: open && !!watchedContractId },
  );
  const {data:vehiclesData}=vehiclesQuery;
  const vehicles = vehiclesData?.data ?? [];

  // Lấy đơn giá mặc định từ building_services (giống ExcelInvoiceDialog).
  const defaults = useMemo(
    () => resolveBuildingDefaults(bldSvc as BuildingServiceRow[] | undefined),
    [bldSvc],
  );
  const feeNotice = selectedContract && bldSvc ? buildingServiceFeeNotice(defaults) : null;

  // Đơn giá hiệu lực = ưu tiên dịch vụ HĐ đã đăng ký, fallback đơn giá toà.
  // HĐ có cấu hình dịch vụ riêng → nước/PDV CHỈ áp khi HĐ liệt kê (không thì
  // không tự bỏ vào hoá đơn). Điện lấy đúng loại + đơn giá của HĐ (vd 3K1).
  const pricing = useMemo(
    () =>
      resolveInvoicePricing(selectedContract?.contract_services ?? undefined, defaults),
    [selectedContract, defaults],
  );

  const editedServiceFee = useRef(false);
  // Chỉ thay hợp đồng mới khởi tạo lại các ô nhập.
  useEffect(() => {
    if (!selectedContract) return;
    editedServiceFee.current = false;
    const occ = selectedContract.contract_customers?.length || 1;
    seed({
      occupants: occ,
      discount_amount: 0,
      discount_notes: '',
      applied_credit: 0,
      current_reading: null,
      prev_reading: 0,
      prev_reading_overridden: false,
      electric_amount: 0,
      electric_overridden: false,
      water_amount: 0,
      water_overridden: false,
      pdv_amount: 0,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedContract?.id, seed]);

  const meterRoomId = selectedContract?.room_id;
  const meterId = meter?.id ?? null;
  const meterLoading = !!meterRoomId && !meter && !meterError;
  const written = saveNotice?.reading;
  // Hộp này đã gửi chỉ số của hợp đồng này ở kỳ khác thì số mới nhất đã khác lúc mở hộp: đổi kỳ là đọc lại công tơ.
  const rereadFor = Object.entries(saveNotices).some(([key, item]) => item.reading && key !== saveKey && key.startsWith(saveKeyOf(watchedContractId, ''))) ? saveKey : '';
  useEffect(() => {
    setMeter(null);
    setMeterError(null);
    setMeterDialogOpen(false);
    if (!open || !meterRoomId) return;

    // Đã gửi chỉ số thì số cuối và tiền điện gõ tay đi theo đúng kỳ của nó, kẻo hoá đơn kỳ này mang tiền của kỳ kia. Hợp đồng chưa gửi gì
    // thì đổi kỳ không chạy lại đoạn này, nên thứ người dùng đang gõ còn nguyên.
    const restoreTyped = (sent?: SentReading) => {
      setValue('current_reading', sent?.current ?? null);
      setValue('electric_overridden', sent?.electric !== undefined);
      setValue('electric_amount', sent?.electric ?? 0);
    };
    restoreTyped(written);
    let active = true;
    const loadElectricMeter = async () => {
      try {
        const { data: meters, error } = await supabase
          .from('meters')
          .select('id, initial_reading')
          .eq('room_id', meterRoomId)
          .eq('meter_type', 'ELECTRICITY')
          .is('deleted_at', null)
          .limit(1);
        if (error) throw error;
        if (!active) return;

        const [existing] = financialReadRows(meters);
        const ours = written && written.meterId === (existing?.id ?? '') ? written : undefined;
        // Phòng đã thay công tơ: số của công tơ trước không dùng cho công tơ này.
        if (written && !ours) restoreTyped();
        if (existing === undefined) {
          seed({ prev_reading: ours?.previous ?? 0, prev_reading_overridden: !!ours?.edited });
          setMeter({
            id: null,
            onCreated: created => {
              // Có thể đã đổi hợp đồng hoặc đóng form trong lúc lưu công tơ.
              if (!active) return;
              setMeter({ id: created.id, book: { initial: created.initial_reading, rows: [] } });
              seed({ prev_reading: created.initial_reading });
            },
          });
          return;
        }
        const { data: readings, error: readingsError } = await supabase
          .from('meter_readings')
          .select('id, current_reading, reading_date, created_at, settlement_month, reading_code')
          .eq('meter_id', existing.id)
          .eq('status', 'APPROVED')
          .is('deleted_at', null)
          .order('reading_date', { ascending: false })
          .order('created_at', { ascending: false })
          .order('id', { ascending: false })
          .limit(50);
        if (readingsError) throw readingsError;
        if (!active) return;
        const book: MeterBook = { initial: existing.initial_reading, rows: financialReadRows(readings) };
        const latest = newestIn(book), before = newestIn(book, watchedBillingMonth);
        setMeter({ id: existing.id, book });
        const sent = ours && matchBook(ours, rowsOf(book, watchedBillingMonth).map(row => Number(row.current_reading)));
        if (sent !== ours) setSaveNotices(all => ({ ...all, [saveKey]: { ...all[saveKey], reading: sent } }));
        // Kỳ đã ghi chỉ số thì số đầu là số trước kỳ: lấy số vừa ghi làm số đầu thì tiền điện chỉ còn phần dư ra. Chưa ghi thì lấy số mới
        // nhất, kẻo tính lại phần điện kỳ khác đã tính. Sổ vẫn như lúc gửi, hoặc hoá đơn đã tạo, thì trả lại số đầu lúc gửi, kể cả tự sửa.
        const recorded = sent?.saved !== undefined;
        const start = recorded ? before : latest;
        const kept = sent && (saveNotice?.invoiceId || start === (recorded ? sent.before : sent.latest)) ? sent : undefined;
        seed({ prev_reading: kept ? kept.previous : start, prev_reading_overridden: !!kept?.edited });
      } catch {
        if (active) setMeterError('Chưa tải được công tơ hoặc chỉ số điện. Chọn lại hợp đồng để tải lại trước khi tạo hoá đơn.');
      }
    };
    void loadElectricMeter();
    return () => { active = false; };
    // `written` và tháng không nằm trong danh sách: gửi xong ở đúng kỳ đang mở thì các ô trên màn đã là số vừa gửi. Đổi sang kỳ khác, hoặc
    // đổi về kỳ này, thì `rereadFor` đổi theo.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, selectedOrganizationId, selectedContract?.id, meterRoomId, buildingIdOfContract, seed, rereadFor]);

  // useInvoiceEntry tự tính nước theo số người hiện tại và giữ ô đã sửa tay.
  // Khi bảng giá đến muộn chỉ đổi phí tự điền, kể cả khi người dùng vừa gõ 0.
  const waterRate = pricing.waterApplicable ? pricing.water : 0;
  useEffect(() => {
    setBaseline(previous => ({ ...previous, water_amount: previous.occupants * waterRate }));
  }, [waterRate, selectedContract?.id]);
  const serviceFee = pricing.pdvApplicable ? pricing.pdv : 0;
  const selectedId = selectedContract?.id;
  useEffect(() => {
    if (!selectedId) return;
    if (editedServiceFee.current) setBaseline(previous => ({ ...previous, pdv_amount: serviceFee }));
    else seed({ pdv_amount: serviceFee });
  }, [selectedId, serviceFee, seed]);

  // Auto-fill vehicle parking fees vào custom_items khi đổi HĐ. Máy có thể đang giữ danh sách xe cũ: số xe giữ nguyên mà phí
  // đã đổi thì vẫn phải điền lại, kẻo hoá đơn mang phí cũ. Cùng một HĐ thì chỉ thay dòng gửi xe, giữ khoản người dùng tự thêm.
  const parkingFilled = useRef<{ id: string; rows: InvoiceEntryValues['custom_items'] }>();
  const parkingKey = (vehicles as VehicleRow[]).map((v) => JSON.stringify([v.license_plate || v.vehicle_type, Number(v.parking_fee) || 0])).sort().join();
  useEffect(() => {
    if (!selectedContract) { parkingFilled.current = undefined; return; }
    const next = (vehicles as VehicleRow[])
      .filter((v) => Number(v.parking_fee) > 0)
      .map((v) => ({
        type: 'SERVICE' as const,
        accounting_class: 'REVENUE' as const,
        description: `Phí gửi xe ${v.license_plate || v.vehicle_type}`,
        quantity: 1,
        unit_price: Number(v.parking_fee) || 0,
      }));
    // Cùng HĐ: chỉ thay dòng gửi xe còn nguyên như lúc máy điền; dòng người dùng đã sửa hoặc tự thêm thì giữ.
    const old = parkingFilled.current?.id === selectedContract.id ? parkingFilled.current.rows : null;
    const items = old ? form.getValues('custom_items') ?? [] : [];
    const has = (list: InvoiceEntryValues['custom_items'], x: InvoiceEntryValues['custom_items'][number]) =>
      list.some((y) => x.description === y.description && x.unit_price === y.unit_price && x.quantity === y.quantity);
    const own = items.filter((item) => !item.room_transfer_electric_charge_id && !has(old ?? [], item));
    // Dòng của một xe đã bị người dùng sửa hoặc xoá thì không điền lại, kẻo tính phí xe đó hai lần.
    const rows = next.filter((row) => {
      const before = old?.find((o) => o.description === row.description);
      return !before || has(items, before);
    });
    parkingFilled.current = { id: selectedContract.id, rows: next };
    seed({ custom_items: [...next, ...oldLines] });
    if (own.length || rows.length !== next.length) setValue('custom_items', [...rows, ...own, ...oldLines]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedContract?.id, parkingKey, oldLines]);

  // Auto chọn hợp đồng khi đã có toà + phòng. Nếu có nhiều HĐ ACTIVE cùng
  // phòng → để trống và cảnh báo đỏ user phải tự chọn.
  const matchingContracts = useMemo(() => {
    if (!filterBuildingId || !filterRoomId) return [];
    return allActiveContracts.filter(
      (c) => c.room?.building_id === filterBuildingId && c.room_id === filterRoomId
        && (!roomGiven || (c.start_billing_date || c.start_date) <= monthEndOf(watchedBillingMonth)),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterBuildingId, filterRoomId, roomGiven, watchedBillingMonth, allActiveContracts.length]);
  const multipleContractsWarning = matchingContracts.length > 1;
  const noContractThen = roomGiven && !!contractsData && matchingContracts.length === 0 && !watchedContractId;

  useEffect(() => {
    if (!filterBuildingId || !filterRoomId) return;
    if (matchingContracts.length === 1) {
      const id = matchingContracts[0].id;
      if (watchedContractId !== id) setValue('contract_id', id, { shouldValidate: true });
    } else if (matchingContracts.length > 1 && watchedContractId) {
      // Có >1 HĐ → clear lựa chọn để user chọn thủ công
      if (!matchingContracts.some((c) => c.id === watchedContractId)) {
        setValue('contract_id', '', { shouldValidate: false });
      }
    } else if (roomGiven && watchedContractId) {
      // Đổi về tháng khách này chưa vào thì bỏ chọn, kẻo hoá đơn tháng cũ rơi vào khách mới.
      setValue('contract_id', '');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterBuildingId, filterRoomId, matchingContracts.length]);

  // Pre-check: HĐ + kỳ đã có hoá đơn chưa? Tránh hit unique constraint khi submit.
  const existingQuery = useQuery({
    meta:{errorDisplay:"inline",label:"hoá đơn đã có trong kỳ"},
    queryKey: ['invoice-exists', watchedContractId, watchedBillingMonth],
    enabled: !!watchedContractId && /^\d{4}-\d{2}$/.test(watchedBillingMonth || ''),
    queryFn: () => readPeriodInvoice(watchedContractId, watchedBillingMonth),
  });
  const {data:existingInvoice}=existingQuery;
  useEffect(() => {
    if (existingInvoice && saveNotice?.locked && !saveNotice.seen) setSaveNotices(all => ({ ...all, [saveKey]: { ...all[saveKey], seen: true } }));
  }, [existingInvoice, saveKey, saveNotice]);

  // Nợ cũ — auto-fill khi đổi contract; user chỉnh tay sẽ set overridden, không ghi đè.
  const debtQuery = useQuery({
    meta:{errorDisplay:"inline",label:"nợ cũ của hợp đồng"},
    queryKey: ['compute-previous-debt', selectedOrganizationId, watchedContractId, watchedBillingMonth],
    enabled: !!watchedContractId,
    queryFn: () => computePreviousDebt(watchedContractId, {
      organizationId: selectedOrganizationId, billingMonth: watchedBillingMonth,
    }),
    staleTime: 5_000,
  });
  const {data:previousDebtBreakdown,isFetching:isLoadingDebt,refetch:refetchDebt}=debtQuery;

  useEffect(() => {
    if (!watchedContractId) return;
    if (!previousDebtBreakdown) return;
    if (!previousDebtBreakdown.priorRows && watch('previous_debt_overridden')) return;
    seed({ previous_debt: previousDebtBreakdown.total });
    setDebtSources(previousDebtBreakdown.sources);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [watchedContractId, previousDebtBreakdown]);

  const handleReloadPreviousDebt = async () => {
    const { data } = await refetchDebt();
    if (data) {
      seed({ previous_debt: data.total, previous_debt_overridden: false });
      setDebtSources(data.sources);
    }
  };

  // Credit auto-fill discount + Khuyến mãi HĐ (tháng X/Y).
  const creditQuery=useExcessAmount(watchedContractId);
  const {data:creditBalance=0}=creditQuery;
  const discountQuery = useQuery({
    meta:{errorDisplay:"inline",label:"khuyến mãi của hợp đồng"},
    queryKey: ['contract-discount-slot', watchedContractId, watchedBillingMonth],
    enabled: !!watchedContractId,
    queryFn: () => getContractDiscountSlot(watchedContractId, { billingMonth: watchedBillingMonth }),
    staleTime: 5_000,
  });

  const {data:discountSlot}=discountQuery;
  const promotion = discountSlot?.applicable && contractDiscountFields(selectedContract?.discounts).version !== 2 ? discountSlot.amountPerMonth : 0;
  useEffect(() => onCreditRefund(contractId => {
    if (!open || contractId !== watchedContractId) return;
    const values = form.getValues();
    if (values.applied_credit) {
      const cleared = removeRefundedCredit(values.discount_amount ?? 0, values.discount_notes, values.applied_credit, promotion);
      // Lịch hỗ trợ tự gỡ tiền dư khi số dư về 0. Trừ thêm ở đây sẽ ăn vào phần giảm gõ tay.
      seed(contractDiscountFields(selectedContract?.discounts).version === 2
        ? { discount_notes: cleared.discount_notes } : cleared);
    }
  }), [form, open, seed, selectedContract?.discounts, watchedContractId, promotion]);
  const sources=[contractsQuery,buildingsQuery,roomsQuery,...(watchedContractId?[servicesQuery,vehiclesQuery,existingQuery,debtQuery,creditQuery,discountQuery,transferRents,oldElectric]:[])];
  const sourcesUnavailable=sources.some(query=>query.isError||query.isLoading||query.data===undefined)||monthRents.isError||monthRents.data===undefined||monthRents.isFetching||transferRents.isFetching||oldElectric.isFetching||vehiclesQuery.isFetching||!!rentError||meterLoading||!!meterError;

  useEffect(() => {
    if (!selectedId) return;
    if (contractDiscountFields(selectedContract?.discounts).version === 2) return;
    if (creditQuery.data === undefined || discountSlot === undefined) return;
    // Hợp đồng mới có thể đã có sẵn dữ liệu. Đọc sau khi seed ở trên đã xoá giảm trừ của khách cũ.
    if ((form.getValues('discount_amount') ?? 0) > 0 && !discountSlot?.supportRevision) return;
    const promoAmount = discountSlot?.applicable ? discountSlot.amountPerMonth : 0;
    const promoNote = discountSlot?.applicable ? discountSlot.label : '';
    const creditAmount = creditBalance > 0 ? creditBalance : 0;
    const creditNote =
      creditAmount > 0 ? `Nợ ${creditAmount.toLocaleString('vi-VN')} Tiền Thối` : '';

    const total = promoAmount + creditAmount;
    if (total <= 0 && !discountSlot?.supportRevision) return;

    const notes = [promoNote, creditNote].filter(Boolean).join(' — ');
    seed({ discount_amount: total, discount_notes: notes, applied_credit: creditAmount });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, watchedBillingMonth, creditQuery.data, discountSlot?.applicable, discountSlot?.amountPerMonth, discountSlot?.supportRevision, contractDiscountFields(selectedContract?.discounts).version]);

  const entry = useInvoiceEntry(form, { baseline, pricing, active: !!selectedContract, transferPeriodRent: transferPrice });
  const ctl = { ...entry, set: { ...entry.set, pdv: (amount: number) => {
    editedServiceFee.current = true;
    entry.set.pdv(amount);
  }, rent: (amount: number) => {
    editedRent.current = true;
    entry.set.rent(amount);
  } } };
  const support = useInvoiceRentSupport(form, {
    organizationId: selectedOrganizationId, contractId: watchedContractId, target: saveKey,
    enabled: open && contractDiscountFields(selectedContract?.discounts).version === 2,
    items: buildInvoiceItems(ctl.v, { transferPeriodRent: transferPrice, elecServiceId: pricing.elecServiceId, waterServiceId: pricing.waterServiceId, pdvServiceId: pricing.pdvServiceId,
      rentDescription: `Tiền thuê căn hộ ${selectedContract?.room?.name || ''}`.trim() }),
    credit: creditBalance,
  });

  const handleClose = () => {
    reset(initialValues());
    setBaseline(initialValues());
    setDebtSources([]);
    setFilterBuildingId('');
    setFilterRoomId('');
    setRoomGiven(false);
    setMeter(null);
    setElectricPrompt(null);
    setSaveNotices(all => Object.fromEntries(Object.entries(all).filter(([, item]) => item.locked || item.reading)));
    onOpenChange(false);
  };
  const requestClose = () => { if (!submitInFlight.current) handleClose(); };

  const onSubmit = async (data: CreateInvoiceValues, confirmedZeroElectric = false) => {
    if (submitInFlight.current || meterDialogOpen || (reconcileRequired && !support.hasPending)) return;
    if (sourcesUnavailable && !support.hasPending) {
      if (confirmedZeroElectric && !sources.some(query => query.isError) && !rentError && !meterError) {
        toast({ title: invoiceReloadingMessage });
      }
      return;
    }
    if (selectedContract?.id !== data.contract_id) return;
    const label = `phòng ${selectedContract.room?.name ?? ''}, kỳ ${monthLabel(data.billing_month)}`;
    const report = (next: SaveNotice) => setSaveNotices(all => ({ ...all, [saveKey]: { ...all[saveKey], label, ...next } }));
    const settled = (key = saveKey) => { support.clear(key); setSaveNotices(({ [key]: _done, ...rest }) => rest); };
    // Các số đã gửi cho kỳ này trên công tơ này: của những lần bấm trước, rồi cập nhật theo lần bấm này.
    let sent = written?.meterId === (meterId ?? '') ? written : undefined;
    const sentNow = (saved?: number, unsure: number[] = []): SentReading | undefined => data.current_reading != null ? {
      meterId: meterId ?? '', previous: data.prev_reading || 0, edited: !!data.prev_reading_overridden,
      ...(meter?.book && { latest: newestIn(meter.book), before: newestIn(meter.book, data.billing_month) }),
      current: data.current_reading, electric: data.electric_overridden ? data.electric_amount || 0 : undefined, saved, unsure,
    } : undefined;
    const readingSent = (saved?: number, unsure?: number[]) => { sent = sentNow(saved, unsure); report({ reading: sent }); };
    const alreadyInvoiced = (found: { id: string; invoice_number: string | null }) => {
      // Lần bấm trước không tạo được hoá đơn nào, và hoá đơn đang có của kỳ sẽ chặn nó nếu nó tới trễ: thôi đối chiếu lần đó.
      support.clear();
      report({ locked: false, message: `Kỳ này đã có hoá đơn ${found.invoice_number || found.id} do lượt khác tạo. Lần bấm này chưa ghi thêm gì.` });
    };
    try {
    const roomData = selectedContract.room;
    const buildingId = roomData?.building_id || '';
    const roomId = roomData?.id || '';
    if (!buildingId || !roomId) return;
    const marker = selectedContract.discounts;
    const isSupport = marker && typeof marker === 'object' && !Array.isArray(marker) && marker.version === 2;
    if (isSupport && !support.ready && !support.hasPending) {
      toast({ variant: 'destructive', title: 'Chưa tải được lịch hỗ trợ', description: 'Đợi lịch hỗ trợ của tháng đã chọn trước khi tạo hóa đơn.' });
      return;
    }
    // Hỏi cả khi lần bấm trước chưa gửi được: giữa hai lần bấm số cuối có thể đã bị xoá hoặc sửa.
    if (!confirmedZeroElectric && !reconcileRequired && !sourcesUnavailable && !existingInvoice) {
      const reason = zeroElectricReason({
        hasMeter: !!meterId,
        form: 'single',
        previous: data.prev_reading,
        current: data.current_reading,
        amount: data.electric_amount,
        rate: pricing.elec,
        overridden: data.electric_overridden,
      });
      if (reason && reason.kind !== 'no-meter') {
        setElectricPrompt({ warning: { id: data.contract_id, roomName: roomData?.name || 'Phòng đã chọn', message: reason.message } });
        return;
      }
    }
    submitInFlight.current = true;
    setSubmitting(true);
    if (!reconcileRequired) report({ message: null });
    const discountAmount = data.discount_amount || 0;
    const appliedCredit = invoiceCreditAfterPromotion(discountAmount, data.applied_credit || 0, promotion);
    const items = buildInvoiceItems(data, { transferPeriodRent: transferPrice, elecServiceId: pricing.elecServiceId, waterServiceId: pricing.waterServiceId,
      pdvServiceId: pricing.pdvServiceId, rentDescription: `Tiền thuê căn hộ ${roomData?.name || ''}`.trim() });
    const invoiceFormData: InvoiceFormData = {
      building_id: buildingId, room_id: roomId, contract_id: data.contract_id,
      billing_month: data.billing_month, issue_date: data.issue_date, due_date: data.due_date,
      notes: data.notes || null, discount_amount: discountAmount, discount_notes: invoiceCreditNotes(data.discount_notes?.trim(), appliedCredit) || null,
      applied_credit: appliedCredit, electricity_prev_overridden: !!data.prev_reading_overridden,
      prepaid_amount: 0, previous_debt: previousDebtBreakdown?.priorRows ? 0 : data.previous_debt || 0,
      previous_debt_sources: previousDebtBreakdown?.priorRows || data.previous_debt_overridden ? [] : debtSources, items,
    };
    try {
      const prepared = await support.prepare(invoiceFormData, { readbackOnly: reconcileRequired || sourcesUnavailable || !!existingInvoice });
      if (prepared.saved) {
        toast({ title: 'Đã tìm thấy hóa đơn đã lưu', description: `Hóa đơn ${prepared.saved.invoice_number || prepared.saved.id} — kỳ ${prepared.saved.billing_month}.` });
        settled(prepared.target); handleClose(); return;
      }
      if (existingInvoice) { alreadyInvoiced(existingInvoice); return; }
      if (reconcileRequired || sourcesUnavailable) {
        report({ message: 'Chưa xác minh được lần lưu trước hoặc dữ liệu nguồn. Đối chiếu trước khi lưu tiếp.' });
        return;
      }
      if (prepared.context) invoiceFormData.rent_support_context = prepared.context;
    } catch (error) {
      toast({ variant: 'destructive', title: 'Chưa thể tạo hóa đơn', description: voucherOutcomeUnknown(error)
        ? 'Mất kết nối lúc kiểm tra lần bấm trước. Kiểm tra mạng rồi bấm lại.' : (error as Error).message });
      return;
    }

    const creditError = invoiceCreditLimitError(invoiceFormData);
    if (creditError) {
      report({ message: creditError });
      return;
    }

    // Lập lại cùng kỳ chỉ bỏ qua khi số cuối mới nhất đã khớp. Số đầu do trigger đặt lại.
    const consumption =
      (Number(data.current_reading) || 0) - (Number(data.prev_reading) || 0);
    // [A5] Lý do KHÔNG chốt được chỉ số. Cố ý KHÔNG toast ở đây: hoá đơn mãi
    // tới dòng createMutation.mutate bên dưới mới được tạo, và nó vẫn có thể
    // fail (unique billing_month / RLS). Báo ở đây là nói sai "đã tạo hoá đơn".
    let readingWarn: string | null = null;
    if (meterId && data.current_reading != null && consumption >= 0) {
      // Mới đọc, chưa ghi chỉ số cũng chưa tạo hoá đơn: mất mạng ở đây thì bấm lại được, không khoá để đối chiếu.
      const existing = await beforeWrite('tạo hoá đơn', async () => {
        const { data: rows, error } = await supabase
          .from('meter_readings')
          .select('id, current_reading')
          .eq('meter_id', meterId)
          .eq('settlement_month', data.billing_month)
          // Như lúc mở kỳ: dòng đã bỏ duyệt không phải số của kỳ.
          .eq('status', 'APPROVED')
          .or('reading_code.is.null,and(reading_code.not.like.CPH*,reading_code.not.like.TLY*)')
          .is('deleted_at', null)
          .order('created_at', { ascending: false })
          .order('id', { ascending: false })
          .limit(1);
        if (error) throw error;
        return rows;
      });
      const lastReading = existing?.[0]?.current_reading;
      const writing = lastReading == null || Number(lastReading) !== data.current_reading;
      const user = writing ? await getSessionUser() : null;
      // Hết phiên thì hoá đơn cũng sẽ hỏng: dừng trước khi ghi chỉ số. Câu lỗi này được đổi thành «Đăng nhập lại để tiếp tục».
      if (writing && !user) throw new Error('Not authenticated');
      // `existingInvoice` là lúc mở kỳ (giữ 60 giây) nên có thể đã cũ. Kỳ vừa có hoá đơn của lượt khác thì không ghi thêm chỉ số: đọc SAU
      // CÙNG, sát lệnh ghi, vì lượt khác có thể tạo hoá đơn trong lúc máy còn đang đọc sổ.
      const invoice = await beforeWrite('tạo hoá đơn', () => readPeriodInvoice(data.contract_id, data.billing_month));
      if (invoice) { void existingQuery.refetch(); alreadyInvoiced(invoice); return; }
      // Lần bấm trước chưa rõ mà sổ nay có đúng số đó: nhớ là đã ghi trước khi gửi số mới, kẻo mất số đầu của kỳ.
      const before = sent && lastReading != null ? matchBook(sent, [Number(lastReading)]) : sent;
      if (user) {
        const { error: readingErr } = await supabase
          .from('meter_readings')
          .insert(withOrg({
            user_id: user.id,
            meter_id: meterId,
            reading_date: closingDayIn(data.billing_month, data.issue_date),
            settlement_month: data.billing_month,
            previous_reading: data.prev_reading,
            current_reading: Number(data.current_reading),
            status: 'APPROVED',
            approved_by: user.id,
            approved_at: new Date().toISOString(),
            meter_type: 'ELECTRICITY',
            service_id: pricing.elecServiceId,
            recorded_by: user.id,
          } as any, selectedOrganizationId));
        if (readingErr) {
          if (voucherOutcomeUnknown(readingErr)) readingSent(before?.saved, [...(before?.unsure ?? []).filter(value => value !== data.current_reading), data.current_reading]);
          else if (before) readingSent(before.saved, before.unsure);
          console.error('Ghi chỉ số điện thất bại:', readingErr);
          readingWarn = readingErr.code === '23514' && readingErr.message?.includes('meter_readings_current_gte_previous') &&
            lastReading != null && data.current_reading < Number(lastReading)
            ? `Số cuối ${data.current_reading} nhỏ hơn chỉ số ${lastReading} đã ghi trong kỳ.`
            : invoiceFailureMessage(readingErr, 'lưu chỉ số điện');
        } else readingSent(data.current_reading);
      } else if (written) readingSent(data.current_reading);
    } else if (data.current_reading != null && Number(data.current_reading) > 0) {
      // Có nhập chỉ số nhưng không chốt được. Hai nhánh này trước đây im lặng
      // tuyệt đối — không cả console.warn — nên hoá đơn và sổ chỉ số lệch nhau
      // mà không ai biết.
      readingWarn = !meterId
        ? 'phòng chưa gắn công tơ điện'
        : 'chỉ số mới nhỏ hơn chỉ số cũ';
    }

    const receipt=await createMutation.mutateAsync(invoiceFormData);
    settled();
    if(readingWarn) {
      // Hoá đơn đã có nên máy không ghi chỉ số kỳ này nữa: chỉ nhắc số chắc chắn đã ghi, kể cả ở công tơ trước nếu phòng vừa thay công tơ.
      // Quay lại kỳ này thì các ô phải là số của hoá đơn; đổi kỳ thì vẫn phải đọc lại công tơ.
      const oldBook = written && !sent ? sentReadingNote({ ...written, unsure: [] }, meterId) : '';
      report({ locked: true, invoiceId: receipt.id, reading: sentNow(sent?.saved),
        message: `${oldBook}Đã tạo ${invoiceLabel(receipt)} nhưng chưa ghi xong chỉ số điện. ${readingWarn} Mở hoá đơn và sổ chỉ số để đối chiếu; không tạo lại hoá đơn.` });
      return;
    }
    toast({title:`Đã tạo ${invoiceLabel(receipt)}`,description:'Mở hoá đơn để xem trạng thái và số tiền phải thu.'});
    handleClose();
    } catch(error) {
      // Hai kết quả riêng: chỉ số điện và hoá đơn. Chỉ khi chưa rõ hoá đơn đã tạo chưa mới khoá để đối chiếu. Hoá đơn chưa gửi hay bị từ
      // chối thì bấm lại được dù chỉ số đã ghi: lần bấm sau đọc lại chỉ số của kỳ, khớp thì không ghi nữa.
      const partial = error instanceof InvoicePartialError;
      report({ message: invoiceFailureMessage(error, 'tạo hoá đơn'),
        ...(partial ? { invoiceId: error.invoiceId } : {}), ...(partial || voucherOutcomeUnknown(error) ? { locked: true } : {}) });
    } finally {
      submitInFlight.current = false;
      setSubmitting(false);
    }
  };

  const selectors = (variant: InvoiceEntryVariant): InvoiceEntrySelectors => {
    const trigger = SELECT_TRIGGER[variant];
    return {
      building: (
        <Select
          value={filterBuildingId || '__all__'}
          onValueChange={(value) => {
            const next = value === '__all__' ? '' : value;
            setFilterBuildingId(next);
            setFilterRoomId('');
            setRoomGiven(false);
            setValue('contract_id', '');
          }}
        >
          <SelectTrigger className={trigger} aria-label="Toà nhà">
            <SelectValue placeholder="Tất cả toà nhà" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="__all__">Tất cả toà nhà</SelectItem>
            {(buildings as NamedRow[]).map((b) => (
              <SelectItem key={b.id} value={b.id}>{b.name}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      ),
      room: (
        <Select
          value={filterRoomId || '__all__'}
          onValueChange={(value) => {
            const next = value === '__all__' ? '' : value;
            setFilterRoomId(next);
            setRoomGiven(false);
            setValue('contract_id', '');
          }}
          disabled={!filterBuildingId}
        >
          <SelectTrigger className={trigger} aria-label="Phòng">
            <SelectValue placeholder={filterBuildingId ? 'Tất cả phòng' : 'Chọn toà trước'} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="__all__">Tất cả phòng</SelectItem>
            {(rooms as NamedRow[]).map((r) => (
              <SelectItem key={r.id} value={r.id}>{r.name}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      ),
      contract: (
        <Select
          value={watchedContractId || ''}
          onValueChange={(value) => {
            // Khi mở sẵn phòng, select ẩn của Radix có thể phát chuỗi rỗng
            // trước khi có các lựa chọn. Chỉ bộ lọc và đổi kỳ mới bỏ chọn.
            if (value) setValue('contract_id', value, { shouldValidate: true });
          }}
        >
          <SelectTrigger className={trigger} name="contract_id" data-field-name="contract_id" aria-invalid={!!errors.contract_id} aria-label="Hợp đồng">
            <SelectValue placeholder="Chọn hợp đồng..." />
          </SelectTrigger>
          <SelectContent>
            {contracts.map((contract) => {
              const rep =
                contract.contract_customers?.find((cc) => cc.is_representative) ||
                contract.contract_customers?.[0];
              const customerName = rep?.customer?.full_name ?? '';
              return (
                <SelectItem key={contract.id} value={contract.id}>
                  {contract.contract_number || contract.id.slice(0, 8)}
                  {customerName && ` - ${customerName}`}
                  {contract.room && ` - ${contract.room.name}`}
                </SelectItem>
              );
            })}
          </SelectContent>
        </Select>
      ),
    };
  };

  const selectedRoom = selectedContract?.room;
  const repCustomer =
    selectedContract?.contract_customers?.find((cc) => cc.is_representative) ||
    selectedContract?.contract_customers?.[0];
  const selectedBuilding = buildings.find(b => b.id === buildingIdOfContract);
  const buildingName: string = selectedBuilding?.name || '';

  return <>
    <InvoiceEntryShell
      open={open}
      confirmationOpen={!!electricPrompt || meterDialogOpen}
      onOpenChange={requestClose}
      onSubmit={handleSubmit(data => onSubmit(data))}
      mode="create"
      ctl={ctl}
      header={{
        title: 'Tạo hoá đơn lẻ',
        invoiceNo: 'Hoá đơn mới',
        building: buildingName,
        room: selectedRoom?.name || '',
        rep: repCustomer?.customer?.full_name || '',
        lockNote: 'Chọn hợp đồng để nạp giá phòng, chỉ số điện và đơn giá dịch vụ.',
      }}
      selectors={selectors}
      selectorsNotice={
        errors.contract_id?.message ||
        (multipleContractsWarning
          ? `Phòng này đang có ${matchingContracts.length} hợp đồng còn hiệu lực — vui lòng tự chọn đúng hợp đồng cần lập hoá đơn.`
          : noContractThen
            ? `Phòng này không có hợp đồng còn hiệu lực nào tính tiền trong tháng ${monthLabel(watchedBillingMonth)}. Khách của tháng đó đã trả phòng thì đừng lập cho khách mới.`
            : null)
      }
      duplicate={
        existingInvoice
          ? {
              period: watchedBillingMonth,
              invoiceNo: existingInvoice.invoice_number || existingInvoice.id?.slice(0, 8) || '',
            }
          : null
      }
      pricing={pricing}
      meterId={meterId}
      createMeter={meter?.onCreated && selectedOrganizationId && meterRoomId && selectedRoom?.id === meterRoomId && buildingIdOfContract ? (
        <QuickElectricMeter
          buildingId={buildingIdOfContract}
          buildingName={buildingName}
          buildingOrganizationId={selectedBuilding?.organization_id}
          roomId={meterRoomId}
          roomName={selectedRoom.name}
          disabled={submitting || reconcileRequired || support.hasPending}
          onOpenChange={setMeterDialogOpen}
          onCreated={meter.onCreated}
        />
      ) : null}
      debt={{
        sources: debtSources,
        locked: !!previousDebtBreakdown?.priorRows,
        priorRows: previousDebtBreakdown?.priorRows,
        depositNotices: previousDebtBreakdown?.depositNotices,
        loading: isLoadingDebt,
        canReload: !!watchedContractId,
        onReload: handleReloadPreviousDebt,
      }}
      creditBalance={watchedContractId ? creditBalance : 0}
      defaultDepositAmount={0}
      ready={!!selectedContract}
      validationError={rentError || (support.checking ? null : support.error) || firstEntryError(errors)}
      notice={<>
        {monthRents.isError && <div role="alert" className="space-x-2 text-sm text-destructive">
          <span>Chưa đọc được giá theo tháng, bấm tải lại</span>
          <button type="button" className="underline" disabled={monthRents.isFetching} onClick={() => void monthRents.refetch()}>Tải lại</button>
        </div>}
        <QueryRegion label="dữ liệu lập hoá đơn" queries={sources} skeleton="none">{null}</QueryRegion>
        {rentError && transferPrice !== undefined && <button type="button" className="text-sm underline" onClick={() => { editedRent.current = false; seed({ rent_price: transferPrice }); }}>Dùng mức thuê đã tính</button>}
        {feeNotice && <p className="text-sm text-amber-800">{feeNotice}</p>}
        {support.checking && <InlineSkeleton label="hỗ trợ của tháng và các khoản thu" width="14rem" />}
        {meterError && <p role="alert" className="text-destructive">{meterError}</p>}
        {(written || saveNotice?.message) && <p role="alert" className="text-destructive">
          {written && sentReadingNote(written, meterId, reconcileRequired || !!existingInvoice)}{saveNotice?.message}
        </p>}
        {saveNotice?.invoiceId && <a className="underline" href={`/invoices/${saveNotice.invoiceId}`}>Mở hoá đơn đã lưu</a>}
        {otherLocked.length > 0 && <p className="text-sm text-amber-800">Còn lần lưu cần đối chiếu: {otherLocked.join('; ')}. Chọn đúng hợp đồng và kỳ đó để xem.</p>}
      </>}
      onResetAll={() => { editedRent.current = false; editedServiceFee.current = false; support.resetParts(); reset({ ...baseline, contract_id: watchedContractId }); }}
      onCancel={requestClose}
      footNote={isSupportSummary(contractDiscountFields(selectedContract?.discounts).version === 2, support)}
      submit={{
        label: 'Tạo hoá đơn',
        pendingLabel: 'Đang tạo...',
        pending: submitting || createMutation.isPending || form.formState.isSubmitting,
        disabled: submitting || !selectedContract || ((sourcesUnavailable || reconcileRequired) && !support.hasPending) || (!!existingInvoice && !support.hasPending) || (!support.ready && !support.hasPending),
      }}
    />
    <ZeroElectricConfirmation
      warnings={open && electricPrompt ? [electricPrompt.warning] : []}
      onCancel={() => setElectricPrompt(null)}
      onConfirm={() => {
        setElectricPrompt(null);
        if (electricPrompt) void handleSubmit(d => onSubmit(d, true))();
      }}
    />
  </>;
};

export default GenerateInvoiceDialog;

function isSupportSummary(enabled: boolean, support: { support: number; manual: number; credit: number }) {
  return enabled ? `Hỗ trợ ${support.support.toLocaleString('vi-VN')}đ · Giảm khác ${Math.max(0, support.manual).toLocaleString('vi-VN')}đ · Credit ${support.credit.toLocaleString('vi-VN')}đ` : 'Hoá đơn mới tạo ở trạng thái nháp, chờ duyệt.';
}
