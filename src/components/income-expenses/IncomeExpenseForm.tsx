import { useAttachmentGuard } from '@/hooks/useAttachmentGuard';
import { ConfirmedDepositIncome } from '@/lib/depositIncomeRpc';
import {DepositScheduleFields,emptyDepositSchedule} from '@/components/deposits/DepositScheduleFields';
import {useDepositIncomeHold} from '@/hooks/useDepositIncomeHold';
import { useDepositPassNotice } from '@/hooks/useDepositPassNotice';
import {createVoucherFromForm,pendingCreateElsewhere,voucherFormCreateKey} from '@/hooks/income-expenses/formCreatePending';
import {FinancialPendingError} from '@/lib/financialPending';
import {useOrganization} from '@/contexts/OrganizationContext';
import {VoucherPartialError} from '@/lib/voucherFeedback';
import {QueryRegion} from '@/components/errors/QueryRegion';
import { voucherFailureMessage, voucherOutcomeUnknown } from "@/lib/voucherFeedback";
import { useIncomeExpenseDetail } from "@/hooks/income-expenses/detailRead";
import { hasCompleteVoucherDetail } from "@/lib/incomeExpenseDetailRead";
import { useState, useEffect, useRef, useMemo } from 'react';
import { useForm, type Resolver } from 'react-hook-form';
import { focusFirstError,applyFeedbackToForm } from '@/lib/formErrors';
import {friendlyError} from '@/lib/friendlyError';
import {VOUCHER_ERROR_RULES} from '@/lib/voucherErrorRules';
import { DEPOSIT_ROOM_REQUIRED_MESSAGE, needsDepositRoom, withDepositRoomRule, withFieldErrors, type FieldRuleError } from '@/lib/depositRoomRule';
import { zodResolver } from '@hookform/resolvers/zod';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { CurrencyInput } from '@/components/ui/currency-input';
import { NumberInput } from '@/components/ui/number-input';
import { DateSegmentInput } from '@/components/ui/date-segment-input';
import { MonthInput } from '@/components/ui/month-input';
import { Textarea } from '@/components/ui/textarea';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Switch } from '@/components/ui/switch';
import { Checkbox } from '@/components/ui/checkbox';
import { Button } from '@/components/ui/button';
import { Plus, Trash2, ArrowUp, ArrowDown, AlertTriangle } from 'lucide-react';
import { useVoucherSlotWarning } from '@/hooks/useVoucherSlotWarning';
import { formatDate } from '@/lib/formatDate';
import {
  depositAmountRequiredMessage,
  depositAmountErrorRows,
  incomeExpenseFormSchema,
  incomeExpenseNoAccountFormSchema,
  type IncomeExpenseFormValues,
} from '@/lib/incomeExpenseValidation';
import {
  buildRevisionPatch,
  isStaleVersionError,
  isSystemRevisableVoucher,
  requiresRevisionReason,
  revisionItemsChanged,
  REVISION_REASON_MAX,
  REVISION_REASON_MIN,
  type RevisableItem,
} from '@/lib/incomeExpenseRevision';
import { FinancialWorkflowError } from '@/lib/financialWorkflowError';
import { usePhienBanLucMo } from '@/hooks/thu-chi/usePhienBanLucMo';
import { useThuChiNut } from '@/hooks/thu-chi/useThuChiNut';
import { useThuChiSua } from '@/hooks/thu-chi/useThuChiSua';
import { nhanTrangThai, type NhomSua, type PhieuCoPhienBan } from '@/lib/thuChi/hopDong';
import { boLoiOKhoa, cauKhoaSua, chiOSuaDuoc, doiPhanTien } from '@/lib/thuChi/suaPhieu';
import { BO_CHON_SO, NHAC_KHONG_GIU_SO, NHAC_SO_KHI_LAP_CHI, soDeChi } from '@/lib/thuChi/lapPhieu';
import { addCycle, type RepeatCycle } from '@/lib/recurring';
import {
  dateToMonth,
  monthToStartDate,
  monthToEndDate,
  currentMonth,
} from '@/lib/monthPeriod';
import {
  useCreateIncomeExpense,
  type IncomeExpenseWithRelations,
} from '@/hooks/useIncomeExpenses';
import {
  forfeitKqkdGate,
  forfeitKqkdReasonValid,
  FORFEIT_KQKD_REASON_MIN,
} from '@/lib/financeV2VoucherState';
import { useSetForfeitVoucherKqkd } from '@/hooks/income-expenses/forfeitKqkd';
import { useIsCompanyOwner } from '@/hooks/useIsCompanyOwner';
import {
  useIncomeExpenseFormBuildings,
  useIncomeExpenseFormRooms,
} from '@/hooks/useIncomeExpenseFormScope';
import { useAccounts } from '@/hooks/useAccounts';
import { useMyCashbookAccessV2 } from '@/hooks/income-expenses/financeV2Mutations';
import { useContractsLegacy } from '@/hooks/useContracts';
import { useIncomeExpenseTypes, type IncomeExpenseType } from '@/hooks/useIncomeExpenseTypes';
import IncomeExpenseItemSelector from './IncomeExpenseItemSelector';
import { ShareholderAdvanceVoucherPanel } from './ShareholderAdvanceVoucherPanel';
import type { AdvanceOptions } from '@/lib/profitLedger/positionReaders';
import AttachmentUpload from './AttachmentUpload';
import BankSelect from './BankSelect';
import { matchRecipientBankCode, RECIPIENT_BANKS } from '@/lib/vietqrDeeplink';
import { useAuth } from '@/hooks/useAuth';
import { useIsAdmin } from '@/hooks/useIsAdmin';
import { useIsMobile } from '@/hooks/use-mobile';
import { todayISO } from '@/lib/collect';
import { toast } from 'sonner';
import { isCommissionType } from '@/lib/managerSalary';
import { isCommissionVoucher } from '@/lib/commissionIntervention';
import { useProfitLockedMonthsForForm } from '@/hooks/useProfitPostLock';
import {
  lockedBuildingNameOf,
  lockedMonthsOf,
  postLockFormBlock,
  postLockFormMonths,
  type PostLockFormInput,
  savedVoucherPeriodCounts,
} from '@/lib/profitPostLock';

interface IncomeExpenseFormProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  voucher?: IncomeExpenseWithRelations | null;
  /**
   * "Tạo bản sao" từ phiếu đã HUỶ: mở form ở chế độ TẠO MỚI nhưng prefill
   * toàn bộ thông tin phiếu cũ (kể cả hình ảnh đính kèm — copy URL, không
   * duplicate file). Nhân viên sửa lại chỗ sai rồi Lưu thành phiếu mới.
   * Bỏ qua khi `voucher` (chế độ sửa) đang set.
   */
  copyFrom?: IncomeExpenseWithRelations | null;
  defaultType?: 'INCOME' | 'EXPENSE';
  /**
   * Khi mở dialog ở chế độ "tạo mới" (không có voucher), prefill các field
   * này để rút ngắn thao tác cho user. Vẫn cho phép user sửa lại trước khi
   * lưu — chỉ là giá trị khởi tạo.
   */
  defaultPrefill?: {
    building_id?: string;
    room_id?: string | null;
    name?: string;
    items?: Array<{
      income_expense_type_id: string;
      type_name: string;
      quantity: number;
      unit_price: number;
      description?: string | null;
    }>;
    /**
     * Kỳ áp dụng mặc định cho MỌI item (items prefill + item thêm mới trong
     * form), 'yyyy-MM-dd' ngày đầu/cuối tháng. Không truyền → tháng hiện tại
     * (hành vi cũ). Chỉ dùng ở chế độ tạo mới — vd trang báo cáo tháng 06 tạo
     * phiếu bù thì kỳ item phải là 06 chứ không phải tháng hiện tại.
     */
    period?: { start_date: string; end_date: string };
  };
  /**
   * Callback sau khi tạo mới phiếu thành công (không gọi khi edit).
   * Param `totalAmount` là tổng items đã lưu, để caller cập nhật UI ngoài.
   */
  onSaved?: (totalAmount: number) => void;
}

/** Shape prefill cho caller bên ngoài (trang báo cáo…) khai state đúng kiểu. */
export type IncomeExpensePrefill = NonNullable<IncomeExpenseFormProps['defaultPrefill']>;

interface FormItemRow {
  income_expense_type_id: string;
  type_name: string;
  description: string | null;
  quantity: number;
  unit_price: number;
  start_date: string;
  end_date: string;
  /**
   * Chế độ SỬA: hạng mục gốc CHƯA ghi kỳ. Ô tháng vẫn hiện tháng hiện tại cho
   * đủ form, nhưng lưu thì giữ kỳ trống — trừ khi người dùng tự chọn tháng.
   * (25/09/2026: 37/184 phiếu chờ duyệt trên prod ở dạng này; trước đây mở form
   * rồi Lưu là lặng lẽ gán kỳ = tháng hiện tại.)
   */
  keepNullPeriod?: boolean;
}

const tongHangMuc = (rows: readonly FormItemRow[]): number => rows.reduce((tong, row) => tong + row.quantity * row.unit_price, 0);

/** Hạng mục theo khuôn máy chủ nhận; kỳ trống giữ nguyên là null. */
const toRevisableItems = (rows: FormItemRow[]): RevisableItem[] =>
  rows.map((r) => ({
    income_expense_type_id: r.income_expense_type_id,
    description: r.description,
    quantity: r.quantity,
    unit_price: r.unit_price,
    start_date: r.keepNullPeriod ? null : r.start_date,
    end_date: r.keepNullPeriod ? null : r.end_date,
  }));

// Phiếu thu phải chọn sổ lúc lập; phiếu chi và phiếu có sẵn chưa có sổ thì được để trống.
const KIEM_CO_SO = zodResolver(incomeExpenseFormSchema) as Resolver<IncomeExpenseFormValues>;
const KIEM_TRONG_SO = zodResolver(incomeExpenseNoAccountFormSchema) as Resolver<IncomeExpenseFormValues>;

/** Nhãn tiếng Việt cho contracts.status thô (dùng hiển thị trong dropdown HĐ). */
const CONTRACT_STATUS_VI: Record<string, string> = {
  ACTIVE: 'Đang hiệu lực',
  EXTENDED: 'Đã gia hạn',
  TRANSFERRED: 'Đã nhượng',
  TERMINATED: 'Đã thanh lý',
  EXPIRED: 'Quá hạn',
  DRAFT: 'Nháp',
};

/**
 * VỎ NGOÀI — cắt điện khi dialog đang đóng.
 *
 * /thu-chi (và bản mobile) mount SẴN ba form: tạo mới, sửa, tạo bản sao. Trước
 * bản vá này thân form vẫn chạy đủ hook dù `open === false`, trong đó
 * `useContractsLegacy(undefined)` quét TOÀN BỘ bảng contracts (`select *` +
 * `count: exact`, không range) — ba lần, ngay khi vừa vào trang.
 *
 * Early-return phải nằm ở đây, TRƯỚC mọi hook, chứ không phải giữa thân
 * `IncomeExpenseFormInner`: React đòi số hook gọi ra không đổi giữa các lần
 * render, nên "return sớm giữa chừng" là lỗi. Tách hai component là cách giữ
 * đúng luật đó. Hệ quả kèm theo: đóng dialog là unmount sạch state, khớp với
 * thiết kế sẵn có (mọi effect đổ dữ liệu đều đã `if (!open) return`).
 */
const IncomeExpenseForm = (props: IncomeExpenseFormProps) => {
  if (!props.open) return null;
  return <IncomeExpenseFormInner {...props} />;
};

const IncomeExpenseFormInner = ({
  open,
  onOpenChange,
  voucher: initialVoucher,
  copyFrom: initialCopyFrom,
  defaultType,
  defaultPrefill,
  onSaved,
}: IncomeExpenseFormProps) => {
  const isEditing = !!initialVoucher;
  // Nguồn dữ liệu đổ vào form: phiếu đang SỬA, hoặc phiếu gốc khi TẠO BẢN SAO.
  // isEditing vẫn chỉ theo `voucher` → copy mode submit qua đường TẠO MỚI.
  const sourceId = initialVoucher?.id ?? initialCopyFrom?.id;
  const detail = useIncomeExpenseDetail(
    sourceId,
    open,
    (initialVoucher ?? initialCopyFrom)?.organization_id,
  );
  const voucher = initialVoucher ? detail.data ?? initialVoucher : null;
  const copyFrom = initialCopyFrom ? detail.data ?? initialCopyFrom : null;
  const populateSource = sourceId ? detail.data : null;
  const initializedSource = useRef<string | null>(null);
  const baselineVersion = useRef<{approval:number;updatedAt:string} | null>(null);
  const detailConflict = !!baselineVersion.current && !!detail.data && (baselineVersion.current.approval !== detail.data.approval_version || baselineVersion.current.updatedAt !== detail.data.updated_at);

  const {selectedOrganizationId}=useOrganization();
  const createMutation = useCreateIncomeExpense(selectedOrganizationId);
  // Mọi lần lưu một phiếu có sẵn đi một cửa (thu_chi_sua_v1), có lưu vết. Phiếu đã vào sổ mà đổi số tiền, sổ quỹ, ngày thì
  // sổ quỹ đổi theo trong cùng lần lưu. Kiểm phiên bản lúc MỞ form để không đè lên người khác.
  const suaMutation = useThuChiSua();
  const [revisionReason, setRevisionReason] = useState('');
  const { attachmentsBlocked, trackAttachment } = useAttachmentGuard();
  const [reasonError, setReasonError] = useState(false);
  const [staleVersion, setStaleVersion] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  // Phạm vi (loại:toà:phòng) của lần lập phiếu gần nhất chưa rõ kết quả trong phiên form này.
  const stuckCreateKey = useRef<string | null>(null);
  const submitInFlight = useRef(false);
  // Ảnh chụp form ngay sau khi đổ phiếu vào: chỉ gửi những ô khác ảnh này.
  const [editBaseline, setEditBaseline] = useState<{
    values: IncomeExpenseFormValues;
    rows: FormItemRow[];
    phieu: PhieuCoPhienBan & { id: string };
  } | null>(null);
  // Đã đổ phiếu nguồn (sửa hoặc tạo bản sao) vào form. Trước đó mà thêm ảnh thì lúc đổ sẽ đè mất.
  const [daDoNguon, setDaDoNguon] = useState(false);
  // Khung do hệ thống dựng. Riêng kỳ và KQKD của hoa hồng có quyền hạch toán riêng.
  const isSystemVoucher = !!voucher && isSystemRevisableVoucher(voucher);
  // Phiếu có sẵn mà chưa có sổ: giữ được sổ trống, sổ chọn lúc bấm Chi (phiếu thu: lúc thu).
  const accountOptional = !!voucher && !voucher.account_id;
  const { data: authUser } = useAuth();
  const { data: isAdmin = false } = useIsAdmin();
  // Chủ công ty KHÁC chủ tổ chức: xem đầu useIsCompanyOwner (vai "Chủ công ty"
  // có system_key NULL nên is_org_owner_self_v1 bỏ sót chính chủ doanh nghiệp).
  const { data: isCompanyOwner = false } = useIsCompanyOwner();

  // ── Cặp bút toán bỏ cọc: một cửa RẤT hẹp ───────────────────────────────
  // Trigger guard_termination_forfeit_voucher_v1 chặn MỌI ghi lên hai chân của
  // cặp nếu transaction không giữ năng lực "writer thanh lý" — nó không nhìn
  // user, nên super admin bấm Lưu ở đường thường cũng nhận đúng câu
  // "Bút toán bỏ cọc chỉ được tạo hoặc sửa bởi writer thanh lý". Vì thế:
  //   · KHOÁ hẳn đường sửa thường cho cả hai chân (đỡ mời người dùng làm việc
  //     chắc chắn hỏng),
  //   · và mở đúng MỘT ô — cờ KQKD trên chân doanh thu — đi qua RPC riêng
  //     set_forfeit_voucher_kqkd_v1, chỉ cho chủ công ty / super admin.
  const { isForfeitLeg, forfeitKqkdMode, canEditNormally } = forfeitKqkdGate(
    voucher,
    { isAdmin, isCompanyOwner },
  );

  // ── Phiếu đã vào sổ (Đã chi, Đã thu) ────────────────────────────────────
  // Ô nào sửa được, vì sao khoá, ngày và sổ đang nằm trong sổ quỹ đều là câu trả lời của máy chủ, chốt lúc mở. Câu trả lời
  // phải cùng phiên bản với bản phiếu vừa đọc; lệch (câu cũ còn trong bộ nhớ) thì hỏi lại một lần rồi mới đổ biểu mẫu.
  const hoaHongMoiGioi = voucher?.type === 'EXPENSE' && voucher.system_source === 'contract.commission' &&
    voucher.commission_kind === 'broker' && !!voucher.contract_id && voucher.posting_mode === 'CASHBOOK';
  // Phiếu đã duyệt nhưng chưa chi hoặc vừa hoàn tác cũng phải hỏi máy chủ và gửi cả hai phiên bản.
  const chiSuaHachToan = isAdmin && hoaHongMoiGioi && voucher.approval_status === 'APPROVED' &&
    (voucher.posting_status === 'UNPOSTED' || voucher.posting_status === 'REVERSED');
  const suaPhieuDaDuyet = !!voucher && !isForfeitLeg && voucher.approval_status === 'APPROVED' && (voucher.posting_status === 'POSTED' || chiSuaHachToan);
  const hoiNut = useThuChiNut(suaPhieuDaDuyet ? [voucher.id] : []);
  const { nutLucMo, phienBan, chotLai } = usePhienBanLucMo(suaPhieuDaDuyet ? editBaseline?.phieu ?? voucher : null, hoiNut);
  const quyenSuaDaDuyet = nutLucMo?.edit;
  const choNut = suaPhieuDaDuyet && !editBaseline && !(nutLucMo && (!quyenSuaDaDuyet
    || (nutLucMo.approvalVersion === voucher.approval_version && nutLucMo.postingVersion === voucher.posting_version)));
  const detailLoading = !!sourceId && (!detail.isSuccess || !detail.isFetchedAfterMount || detail.isFetching || !hasCompleteVoucherDetail(detail.data));
  const detailBlocked = detailLoading || choNut;
  const hoiLaiNut = () => { void hoiNut.refetch().then(chotLai); };
  const daHoiLaiNut = useRef(false);
  const nutLechPhieu = choNut && !detailLoading && !!nutLucMo && !hoiNut.isFetching;
  useEffect(() => {
    if (!nutLechPhieu || daHoiLaiNut.current) return;
    daHoiLaiNut.current = true;
    hoiLaiNut();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nutLechPhieu]);
  // Có người lưu phiếu này sau lúc biểu mẫu mở: máy chủ vừa từ chối, bản phiếu vừa tải về đã khác, hoặc đã hỏi lại mà vẫn lệch.
  const nguoiKhacVuaSua = staleVersion || detailConflict || (nutLechPhieu && daHoiLaiNut.current && !hoiNut.isError);
  const forfeitKqkdMutation = useSetForfeitVoucherKqkd();
  // Lý do sửa — chỉ dùng cho cửa đổi KQKD của phiếu bỏ cọc. Không đưa vào zod
  // schema của phiếu vì nó không phải một trường của phiếu, nó là bằng chứng
  // cho MỘT thao tác.
  const [forfeitReason, setForfeitReason] = useState('');
  // Ô QL (migration 20260927155251): phiếu chi hoa hồng TẠO MỚI cho quản lý → sau khi
  // tạo, gán quản lý và chuyển sang sổ ảo "Hoa hồng QL chờ trả lương" (trả qua lương).
  // Không phải trường của phiếu nên ở ngoài zod schema, như forfeitReason.
  const isMobile = useIsMobile();

  // Cascade dropdown state
  const [selectedBuildingId, setSelectedBuildingId] = useState<string | undefined>(undefined);
  const [selectedRoomId, setSelectedRoomId] = useState<string | undefined>(undefined);
  // Dropdown HĐ mặc định CHỈ hiện HĐ đang hiệu lực (ACTIVE); bật cờ này để hiện
  // thêm HĐ đã thanh lý/nhượng/hết hạn khi cần gắn phiếu vào HĐ cũ.
  const [showInactiveContracts, setShowInactiveContracts] = useState(false);

  // Item selector dialog
  const [isItemSelectorOpen, setIsItemSelectorOpen] = useState(false);

  // Chế độ "Tạm Ứng" (tạm ứng lợi nhuận cổ đông, 18/11/2026): CHỈ phiếu CHI TẠO MỚI (không sửa, không tạo bản
  // sao). Người dùng chọn mục "Tạm Ứng" ở ô chọn hạng mục — mục đó chỉ hiện khi máy chủ nói người này lập được
  // (đang giữ sổ quỹ + có cổ đông được cấp quyền tạm ứng). Khác null ⇒ thân form thường được ẩn (giữ nguyên nội
  // dung đang nhập), thay bằng ShareholderAdvanceVoucherPanel và lưu bằng lệnh tạm ứng riêng.
  const advanceCreateMode = !initialVoucher && !initialCopyFrom;
  const [shareholderAdvance, setShareholderAdvance] = useState<AdvanceOptions | null>(null);
  // Đang gửi lệnh lập phiếu tạm ứng: khoá tab "Phiếu thu" và nút đóng hộp — rời chế độ giữa chừng thì lưu xong
  // sẽ đóng nhầm form thường.
  const [advanceSaving, setAdvanceSaving] = useState(false);
  // Hộp đóng (lưu xong / huỷ bỏ) ⇒ lần mở sau bắt đầu lại ở form phiếu thường, không giữ chế độ Tạm Ứng cũ.
  useEffect(() => {
    if (open) return;
    setShareholderAdvance(null);
    setAdvanceSaving(false);
  }, [open]);

  // Item rows with type_name for display (not part of Zod schema)
  const [itemRows, setItemRows] = useState<FormItemRow[]>([]);

  // Cascade data hooks — RPC riêng cho form thu chi: mặc định chỉ toà quản lý,
  // có quyền income_expenses.all_buildings → mọi toà của chủ (managed xếp đầu).
  // Tòa "Chung" (ảo) cho chi/thu chung công ty cũng nằm trong kết quả.
  const buildingsQuery = useIncomeExpenseFormBuildings();
  const buildings=buildingsQuery.data??[];
  const roomsQuery = useIncomeExpenseFormRooms(selectedBuildingId);
  const rooms=roomsQuery.data??[];

  // Tách toà quản lý (xếp lên đầu) vs toà mở rộng (qua quyền all_buildings).
  // Chỉ chia nhóm khi có cả hai → tránh hiện nhãn nhóm thừa cho user thường.
  const managedBuildings = buildings.filter((b) => b.managed);
  const otherBuildings = buildings.filter((b) => !b.managed);
  const showBuildingGroups = managedBuildings.length > 0 && otherBuildings.length > 0;
  const accountsQuery = useAccounts({ keep: voucher?.account_id });
  const accounts=accountsQuery.data??[];
  const { data: myAccess, isError: cashbookAccessError, refetch: retryCashbooks } = useMyCashbookAccessV2();
  // Danh sách HĐ trên phòng đã chọn — để link phiếu cọc đúng HĐ.
  // `enabled` là bắt buộc, không phải tối ưu vặt: chưa chọn phòng thì filter
  // rỗng, và query rỗng của hook này là `select *` TOÀN BỘ contracts kèm
  // `count: exact`, không range.
  const roomContractsQuery = useContractsLegacy(
    selectedRoomId ? { room_id: selectedRoomId } : undefined,
    { enabled: open && !!selectedRoomId },
  );
  const roomContracts=roomContractsQuery.data??[];
  // Lookup is_deposit cho từng type_id → biết phiếu có cọc hay không.
  const incomeTypesQuery = useIncomeExpenseTypes('income');
  const incomeTypes=incomeTypesQuery.data??[];
  const expenseTypesQuery = useIncomeExpenseTypes('expense');
  const expenseTypes=expenseTypesQuery.data??[];

  const requiredSources=[buildingsQuery,accountsQuery,incomeTypesQuery,expenseTypesQuery,...(selectedBuildingId?[roomsQuery]:[]),...(selectedRoomId?[roomContractsQuery]:[])];
  const sourceUnavailable=requiredSources.some(query=>query.isError||query.isPending||query.data===undefined);

  // Tập type_id thuộc hạng mục "cọc" (is_deposit) — gồm cả thu (Tiền cọc) lẫn
  // chi (Hoàn cọc thanh lý) → dùng để tự suy mặc định cờ "Hạch toán KQKD".
  const depositTypeIds = new Set(
    [...incomeTypes, ...expenseTypes]
      .filter((t) => t.is_deposit)
      .map((t) => t.id),
  );
  // Hạng mục tiền nội bộ (Chuyển tiền nội bộ, Chia lợi nhuận cổ đông — danh mục chi chuẩn 03/10/2026):
  // máy chủ ép dòng mới thành INTERNAL ⇒ không tính KQKD, nên mặc định hiển thị phải nói đúng như vậy.
  const internalTypeIds = new Set(
    [...incomeTypes, ...expenseTypes]
      .filter((t) => t.internal_transfer)
      .map((t) => t.id),
  );

  // Kỳ áp dụng mặc định cho item (prefill + thêm mới): ưu tiên kỳ caller truyền
  // qua defaultPrefill.period (vd tháng đang xem của báo cáo), fallback tháng
  // hiện tại. Guard !voucher → chế độ SỬA giữ nguyên hành vi cũ (tháng hiện tại).
  const prefillPeriodStart =
    (!voucher && defaultPrefill?.period?.start_date) || monthToStartDate(currentMonth());
  const prefillPeriodEnd =
    (!voucher && defaultPrefill?.period?.end_date) || monthToEndDate(currentMonth());

  const formRef = useRef<HTMLFormElement>(null);
  // Phiếu có hạng mục cọc phải chọn phòng — xem depositRoomRule.ts.
  const kiemPhieu: Resolver<IncomeExpenseFormValues> = withFieldErrors(
    withDepositRoomRule(
      (values, context, options) => (accountOptional || values.type === 'EXPENSE' ? KIEM_TRONG_SO : KIEM_CO_SO)(values, context, options),
      (values) =>
        needsDepositRoom(values.items.map((it) => it.income_expense_type_id), values.room_id, depositTypeIds)
          ? ['room_id']
          : [],
    ),
    (values) => depositAmountErrors(values),
  );
  const form = useForm<IncomeExpenseFormValues>({
    shouldFocusError: false,
    resolver: (values, context, options) => (suaPhieuDaDuyet ? boLoiOKhoa(kiemPhieu, (nhom) => nhom === 'items' ? !moKyHangMuc : !moO(nhom)) : kiemPhieu)(values, context, options),
    defaultValues: {
      type: defaultType ?? 'INCOME',
      name: '',
      building_id: '',
      room_id: null,
      tenant_id: null,
      contract_id: null,
      payer_name: '',
      receive_bank_account: '',
      receive_bank_name: '',
      account_id: '',
      voucher_date: todayISO(),
      business_result_accounting: null,
      repeat_cycle: 'NONE',
      repeat_infinity: false,
      repeat_count: 0,
      repeat_auto_approve: true,
      attachments: [],
      items: [],
    },
  });

  const voucherType = form.watch('type');
  const advanceActive = advanceCreateMode && !!shareholderAdvance && voucherType === 'EXPENSE';
  // Toà của phiếu tạm ứng là toà ảo của công ty (máy chủ tự gắn). Form chỉ hiện tên khi biết chắc (đúng một toà ảo
  // trong danh sách người này thấy); không thì thân Tạm Ứng hiện tên chuẩn.
  const virtualBuildings = buildings.filter((b) => b.is_virtual);
  const advanceBuildingName = virtualBuildings.length === 1 ? virtualBuildings[0].name : null;

  // ── Cảnh báo trùng ô ────────────────────────────────────────────────
  // Ô = (toà, loại phiếu, kỳ chồng lấn). Bấm đôi đã bị chặn từ trước (RPC bắt
  // buộc idempotency key + REVOKE INSERT thẳng bảng); phần CÒN HỞ là HAI NGƯỜI
  // cùng trả một tháng cách nhau nhiều ngày — ca thật 405PVB: PC2607077
  // 52.500.000đ do "NG TÂM" tạo 02/07, rồi PC2607063 cùng số tiền do "NATHAN"
  // tạo 11/07. Không khoá nào bắt được, chỉ có cách cho người ta THẤY.
  // Chỉ CẢNH BÁO, không chặn: 20/24 ô trùng trên prod có số tiền KHÁC nhau và
  // đều hợp lệ.
  // Lấy khoảng kỳ RỘNG NHẤT trong các dòng hạng mục để phiếu nhiều kỳ vẫn soi
  // được; chưa khai kỳ thì hook tự tắt (không có gì để so).
  const slotPeriod = useMemo(() => {
    const starts = itemRows.map((r) => r.start_date).filter(Boolean).sort();
    const ends = itemRows.map((r) => r.end_date).filter(Boolean).sort();
    if (!starts.length || !ends.length) return { start: null, end: null };
    return { start: starts[0], end: ends[ends.length - 1] };
  }, [itemRows]);

  const slotWarningReady = !!selectedBuildingId && itemRows.some(row => !!row.income_expense_type_id)
    && !!slotPeriod.start && !!slotPeriod.end;
  const slotWarning = useVoucherSlotWarning({
    buildingId: selectedBuildingId,
    typeIds: itemRows.map((r) => r.income_expense_type_id),
    start: slotPeriod.start,
    end: slotPeriod.end,
    type: voucherType === 'INCOME' ? 'INCOME' : 'EXPENSE',
    excludeId: voucher?.id ?? null,
  });
  const slotHits = slotWarning.data ?? [];
  // §12.6 (V2): chọn sổ theo VAI TRÒ — Phiếu chi: chỉ sổ mình GIỮ (soDeChi);
  // Phiếu thu: sổ GIỮ + sổ BIẾT (KNOWER). RPC lỗi → fail-open giữ list cũ;
  // user chưa có binding nào → legacy list (ngoài ma trận, server vẫn chặn §9.2).
  const laPhieuChi = voucherType === 'EXPENSE';
  // Sửa phiếu chi chưa có sổ: lưu không chi, sổ để dành chọn ở hộp Chi.
  const soChonLucChi = laPhieuChi && accountOptional;
  const soTrenPhieu = voucher?.account_id ?? null;
  const selectableAccounts = useMemo(() => {
    if (voucherType === 'EXPENSE') return soDeChi(accounts, myAccess, soTrenPhieu);
    // Sổ ảo không nhận tiền nên không đưa ra; phiếu cũ đang ghi sổ ảo thì giữ đúng sổ đó.
    const soThat = accounts.filter((a) => !a.is_virtual || a.id === soTrenPhieu);
    if (!Array.isArray(myAccess)) return soThat;
    const wanted = new Set(myAccess.filter((b) => b.possession_kind === 'CUSTODIAN' || b.possession_kind === 'KNOWER').map((b) => b.cashbook_id));
    if (wanted.size === 0) return soThat;
    return soThat.filter((a) => wanted.has(a.id) || a.id === soTrenPhieu);
  }, [accounts, myAccess, voucherType, soTrenPhieu]);
  // Lập phiếu chi mà sổ đang chọn không nằm trong danh sách (đổi từ Phiếu thu sang, bản sao phiếu của người khác): bỏ
  // chọn, không gửi ngầm một sổ người lập không thấy trên màn.
  const soDangChon = form.watch('account_id');
  const soLa = !voucher && laPhieuChi && !!soDangChon && !!accountsQuery.data && Array.isArray(myAccess)
    && !selectableAccounts.some((a) => a.id === soDangChon);
  useEffect(() => {
    if (soLa) form.setValue('account_id', '');
  }, [soLa, form]);

  // When voucher type changes, reset items (income types differ from expense types)
  useEffect(() => {
    // Only reset items when type changes in create mode (not during initial load)
    if (!voucher && open && form.formState.isDirty) {
      setItemRows([]);
      form.setValue('items', [], { shouldValidate: false });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [voucherType]);

  // Populate form when editing/copying or reset when adding
  useEffect(() => {
    if (!open) return;
    if (sourceId) {
      if (detailBlocked || !populateSource || initializedSource.current === sourceId) return;
      initializedSource.current = sourceId;
      baselineVersion.current = {approval:populateSource.approval_version,updatedAt:populateSource.updated_at};
    }

    if (populateSource) {
      // Chế độ SỬA (voucher) hoặc TẠO BẢN SAO (copyFrom): đổ toàn bộ dữ liệu
      // phiếu nguồn vào form — bản sao giữ nguyên cả attachments (copy URL).
      const src = populateSource;
      setSelectedBuildingId(src.building_id ?? undefined);
      setSelectedRoomId(src.room_id ?? undefined);

      // Kỳ áp dụng mặc định (chỉ dùng khi item cũ chưa có start/end) = tháng hiện tại.
      // KHÔNG ghi đè giá trị có sẵn của item — chỉ fallback khi null.
      const defPeriodStart = monthToStartDate(currentMonth());
      const defPeriodEnd = monthToEndDate(currentMonth());

      form.reset({
        type: src.type,
        name: src.name,
        building_id: src.building_id ?? undefined,
        room_id: src.room_id ?? null,
        tenant_id: src.tenant_id ?? null,
        // Sale phòng đợt 3: BẢN SAO phiếu thu cọc không mang hợp đồng của phiếu gốc — người lập chọn lại «bổ sung cho
        // hợp đồng đang thuê» hay «giữ chỗ cho lượt thuê kế tiếp» (điểm chủ chốt 4, 24/11/2026). Sửa phiếu giữ nguyên.
        contract_id: !voucher && src.type === 'INCOME' && src.items.some((item) => item.is_deposit) ? null : src.contract_id ?? null,
        payer_name: src.payer_name ?? '',
        receive_bank_account: src.receive_bank_account ?? '',
        // Bank cũ là text gõ tay ("VIETTINBANK") → chuẩn hoá về shortName
        // trong danh sách dropdown; không nhận diện được thì giữ nguyên.
        receive_bank_name: (() => {
          const legacy = src.receive_bank_name ?? '';
          const code = matchRecipientBankCode(legacy);
          return code
            ? RECIPIENT_BANKS.find((b) => b.code === code)!.shortName
            : legacy;
        })(),
        account_id: (suaPhieuDaDuyet ? quyenSuaDaDuyet?.cashbookId : null) ?? src.account_id ?? '',
        // Phiếu đã vào sổ: ô ngày là ngày tiền ra vào sổ, có thể khác ngày ghi trên phiếu.
        voucher_date: (suaPhieuDaDuyet ? quyenSuaDaDuyet?.postedOn : null) ?? src.voucher_date,
        business_result_accounting: src.business_result_accounting ?? null,
        repeat_cycle: (src.repeat_cycle as any) ?? 'NONE',
        repeat_infinity: src.repeat_infinity ?? false,
        repeat_count: src.repeat_count ?? 0,
        repeat_auto_approve: (src as any).repeat_auto_approve ?? true,
        attachments: src.attachments ?? [],
        items: src.items.map((item) => ({
          income_expense_type_id: item.income_expense_type_id,
          description: item.description,
          quantity: item.quantity,
          unit_price: item.unit_price,
          start_date: item.start_date ?? defPeriodStart,
          end_date: item.end_date ?? defPeriodEnd,
        })),
      });

      const rows: FormItemRow[] = src.items.map((item) => ({
        income_expense_type_id: item.income_expense_type_id,
        type_name: item.type_name,
        description: item.description,
        quantity: item.quantity,
        unit_price: item.unit_price,
        start_date: item.start_date ?? defPeriodStart,
        end_date: item.end_date ?? defPeriodEnd,
        // Chỉ chế độ SỬA giữ kỳ trống; bản sao là phiếu MỚI, cần kỳ đầy đủ.
        keepNullPeriod: !!voucher && !item.start_date && !item.end_date,
      }));
      setItemRows(rows);
      setEditBaseline(voucher ? { values: form.getValues(), rows, phieu: src } : null);
      setDaDoNguon(true);
    } else {
      const prefillBuilding = defaultPrefill?.building_id;
      const prefillRoom = defaultPrefill?.room_id ?? null;
      setSelectedBuildingId(prefillBuilding ?? undefined);
      setSelectedRoomId(prefillRoom ?? undefined);

      const today = todayISO();
      // Kỳ áp dụng mặc định cho hạng mục: theo defaultPrefill.period nếu có,
      // fallback tháng hiện tại (prefillPeriodStart/End khai ở trên).
      const prefillItemsForm = (defaultPrefill?.items ?? []).map((it) => ({
        income_expense_type_id: it.income_expense_type_id,
        description: it.description ?? null,
        quantity: it.quantity,
        unit_price: it.unit_price,
        start_date: prefillPeriodStart,
        end_date: prefillPeriodEnd,
      }));
      const prefillItemsRows = (defaultPrefill?.items ?? []).map((it) => ({
        income_expense_type_id: it.income_expense_type_id,
        type_name: it.type_name,
        description: it.description ?? null,
        quantity: it.quantity,
        unit_price: it.unit_price,
        start_date: prefillPeriodStart,
        end_date: prefillPeriodEnd,
      }));

      form.reset({
        type: defaultType ?? 'INCOME',
        name: defaultPrefill?.name ?? '',
        building_id: prefillBuilding ?? '',
        room_id: prefillRoom,
        tenant_id: null,
        contract_id: null,
        payer_name: '',
        receive_bank_account: '',
        receive_bank_name: '',
        account_id: '',
        voucher_date: today,
        business_result_accounting: null,
        repeat_cycle: 'NONE',
        repeat_infinity: false,
        repeat_count: 0,
        repeat_auto_approve: true,
        attachments: [],
        items: prefillItemsForm,
      });
      setItemRows(prefillItemsRows);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [populateSource, sourceId, detailBlocked, open, defaultType, defaultPrefill, form]);

  // Cascade: when building changes → clear room, tenant, contract
  const handleBuildingChange = (buildingId: string) => {
    setSelectedBuildingId(buildingId);
    setSelectedRoomId(undefined);
    setShowInactiveContracts(false);
    form.setValue('building_id', buildingId);
    form.setValue('room_id', null);
    form.setValue('tenant_id', null);
    form.setValue('contract_id', null);
    autoLinkedContractIdRef.current = null;
  };

  // Cascade: when room changes → clear tenant + contract
  const handleRoomChange = (roomId: string) => {
    const value = roomId === '__none__' ? null : roomId;
    setSelectedRoomId(value ?? undefined);
    setShowInactiveContracts(false);
    form.setValue('room_id', value, { shouldValidate: form.formState.isSubmitted });
    form.setValue('tenant_id', null);
    form.setValue('contract_id', null);
    autoLinkedContractIdRef.current = null;
  };

  // Hoa hồng phải lập từ Hợp đồng để có căn cứ tính và lịch sử điều chỉnh.
  const commissionTypeIds = new Set(
    expenseTypes.filter((t) => isCommissionType(t)).map((t) => t.id),
  );
  const manualCommissionCreate =
    !isEditing &&
    voucherType === 'EXPENSE' &&
    itemRows.some((r) => commissionTypeIds.has(r.income_expense_type_id));

  // Phiếu có phải "phiếu cọc" hay không (có ít nhất 1 item is_deposit)?
  const hasDepositItem = itemRows.some((r) =>
    depositTypeIds.has(r.income_expense_type_id),
  );
  const isDepositIncome=!isEditing && voucherType==='INCOME' && hasDepositItem;
  const selectedContractId=form.watch('contract_id');
  const holdQuery=useDepositIncomeHold(selectedRoomId, open && isDepositIncome && !selectedContractId);
  const [schedule,setSchedule]=useState(emptyDepositSchedule);
  const [depositTargetChoice,setDepositTargetChoice]=useState<string|null>(null);
  const needsDepositChoice = roomContracts.some(c => c.status === 'ACTIVE' || c.status === 'EXTENDED') && depositTargetChoice !== '__none__';
  const pass = useDepositPassNotice(needsDepositChoice || selectedContractId ? null : holdQuery.occupancy, schedule.moveIn);
  const [showPassError, setShowPassError] = useState(false);
  const scheduleSource=useRef<string|null>(null);
  const scheduleRevision=useRef<number|undefined>(undefined);
  useEffect(()=>{
    scheduleSource.current=null;
    scheduleRevision.current=undefined;
    setSchedule(emptyDepositSchedule);
    setDepositTargetChoice(null);
    setShowPassError(false);
  },[selectedRoomId,open,isDepositIncome]);
  useEffect(()=>{
    if(!open||!isDepositIncome||!holdQuery.data||scheduleSource.current===holdQuery.data.id)return;
    const hold=holdQuery.data;
    scheduleSource.current=hold.id;
    scheduleRevision.current=hold.revision;
    setSchedule({holdUntil:hold.hold_until??'',moveIn:hold.intended_move_in_on??'',topup:hold.topup_due_on??''});
    if(!form.getValues('payer_name') && hold.payer)form.setValue('payer_name',hold.payer);
  },[holdQuery.data,form,open,isDepositIncome,selectedRoomId]);
  const hasInternalItem = itemRows.some((r) =>
    internalTypeIds.has(r.income_expense_type_id),
  );

  // HĐ do effect dưới TỰ gắn (phân biệt với user tự chọn trong dropdown) —
  // chỉ giá trị auto mới được phép tự gỡ lại khi phiếu chuyển thành phiếu cọc.
  const autoLinkedContractIdRef = useRef<string | null>(null);

  // Auto-prefill contract_id khi:
  //  • Đang tạo mới (chưa có voucher)
  //  • Đã pick room
  //  • Có đúng 1 HĐ ACTIVE trên phòng đó
  // Tránh ghi đè khi user đang edit phiếu cũ hoặc đã chọn HĐ rồi.
  // Với phiếu thu cọc, người lập xác nhận hợp đồng hiện tại hoặc lượt thuê kế tiếp.
  useEffect(() => {
    if (voucher || copyFrom) return; // edit/copy mode → giữ value cũ/đã copy
    const activeContracts = roomContracts.filter(
      (c: any) => c.status === 'ACTIVE',
    );
    if (activeContracts.length !== 1) return;
    const active = activeContracts[0] as any;

    const currentValue = form.getValues('contract_id');

    if (hasDepositItem && voucherType==='INCOME') {
      // Gỡ lại giá trị đã auto-gắn trước khi user thêm item cọc; giá trị do
      // user tự chọn thì tôn trọng, không đụng.
      if (currentValue && currentValue === autoLinkedContractIdRef.current) {
        form.setValue('contract_id', null);
        autoLinkedContractIdRef.current = null;
      }
      return;
    }
    if (!currentValue) {
      form.setValue('contract_id', active.id);
      autoLinkedContractIdRef.current = active.id;
    }
  }, [roomContracts, voucher, form, hasDepositItem, voucherType, copyFrom]);
  // Giá trị "tự động" của cờ KQKD (khi business_result_accounting = null).
  const autoBusinessResult = !hasDepositItem && !hasInternalItem;

  const handleAccountChange = (accountId: string) => {
    form.setValue('account_id', accountId === BO_CHON_SO.value ? '' : accountId);
  };

  // Item selector callback
  const handleItemsSelected = (types: IncomeExpenseType[]) => {
    const existingIds = new Set(itemRows.map((r) => r.income_expense_type_id));
    // Kỳ áp dụng mặc định khi thêm hạng mục: theo defaultPrefill.period (tạo
    // mới từ trang báo cáo), fallback tháng hiện tại.
    const newRows: FormItemRow[] = [];

    for (const t of types) {
      if (!existingIds.has(t.id)) {
        newRows.push({
          income_expense_type_id: t.id,
          type_name: t.name,
          description: null,
          quantity: 1,
          unit_price: 0,
          start_date: prefillPeriodStart,
          end_date: prefillPeriodEnd,
        });
      }
    }

    // Remove items that were unchecked
    const selectedIds = new Set(types.map((t) => t.id));
    const kept = itemRows.filter((r) => selectedIds.has(r.income_expense_type_id));

    const merged = [...kept, ...newRows];
    setItemRows(merged);
    syncItemsToForm(merged);
  };

  const syncItemsToForm = (rows: FormItemRow[]) => {
    form.setValue(
      'items',
      rows.map((r) => ({
        income_expense_type_id: r.income_expense_type_id,
        description: r.description,
        quantity: r.quantity,
        unit_price: r.unit_price,
        start_date: r.start_date,
        end_date: r.end_date,
      })),
      { shouldValidate: form.formState.isSubmitted }
    );
    // Lỗi "cọc phải chọn phòng" phụ thuộc hạng mục: bỏ dòng cọc thì lỗi ở ô Phòng phải tự tắt.
    if (form.formState.isSubmitted) void form.trigger('room_id');
  };

  const handleItemDescriptionChange = (index: number, value: string) => {
    const updated = [...itemRows];
    updated[index] = { ...updated[index], description: value || null };
    setItemRows(updated);
    syncItemsToForm(updated);
  };

  const handleItemQuantityChange = (index: number, value: number) => {
    const updated = [...itemRows];
    updated[index] = { ...updated[index], quantity: value };
    setItemRows(updated);
    syncItemsToForm(updated);
  };

  const handleItemPriceChange = (index: number, value: number) => {
    const updated = [...itemRows];
    updated[index] = { ...updated[index], unit_price: value };
    setItemRows(updated);
    syncItemsToForm(updated);
  };

  // Người dùng tự chọn tháng ⇒ kỳ hết là "trống giữ nguyên", lưu cả hai đầu.
  const handleItemStartDateChange = (index: number, value: string) => {
    const updated = [...itemRows];
    updated[index] = { ...updated[index], start_date: value, keepNullPeriod: false };
    setItemRows(updated);
    syncItemsToForm(updated);
  };

  const handleItemEndDateChange = (index: number, value: string) => {
    const updated = [...itemRows];
    updated[index] = { ...updated[index], end_date: value, keepNullPeriod: false };
    setItemRows(updated);
    syncItemsToForm(updated);
  };

  const handleRemoveItem = (index: number) => {
    const updated = itemRows.filter((_, i) => i !== index);
    setItemRows(updated);
    syncItemsToForm(updated);
  };

  const onSubmit = async (data: IncomeExpenseFormValues) => {
    if (attachmentsBlocked || submitInFlight.current || detailBlocked || detailConflict || cashbookAccessError || sourceUnavailable) return;
    // F06: tháng đã chốt LN (khối lỗi đỏ đã hiện, nút Lưu đã mờ) — chặn cả Enter.
    if (postLockBlock.kind === 'BLOCKED') return;
    setSubmitError(null);
    if (!isEditing && manualCommissionCreate) { setSubmitError("Lập hoa hồng từ Hợp đồng để lưu cấu hình tính tiền và lý do nếu có điều chỉnh."); return; }
    if ((revisionNeedsReason && !revisionReasonOk) || (forfeitKqkdMode && forfeitKqkdChanged && !forfeitReasonOk)) {
      setReasonError(true);
      void focusFirstError({ [forfeitKqkdMode ? 'forfeitReason' : 'revisionReason']: 'Nhập lý do có ít nhất 8 ký tự.' }, { root: formRef.current });
      return;
    }
    submitInFlight.current = true;
    try {
      // Cửa hẹp phiếu bỏ cọc: KHÔNG đụng updateMutation. Đường thường sẽ chết ở
      // trigger writer thanh lý, và nó cũng sẽ ghi cả những cột ta cố ý không
      // cho sửa. Ở đây gửi đúng một cờ + lý do.
      if (forfeitKqkdMode && voucher) {
        if (!forfeitKqkdChanged) {
          onOpenChange(false);
          return;
        }
        await forfeitKqkdMutation.mutateAsync({
          voucherId: voucher.id,
          kqkd: forfeitKqkdNext,
          reason: forfeitReason.trim(),
        });
        onOpenChange(false);
        return;
      }
      if (isEditing && voucher) {
        if (!editBaseline) return;
        const doi = buildRevisionPatch(editBaseline.values, data);
        const patch = suaPhieuDaDuyet ? chiOSuaDuoc(doi) : doi;
        if (suaPhieuDaDuyet && suaHachToanHoaHong && 'business_result_accounting' in doi) {
          patch.business_result_accounting = doi.business_result_accounting;
        }
        const nextItems = toRevisableItems(itemRows);
        const items = revisionItemsChanged(toRevisableItems(editBaseline.rows), nextItems)
          ? nextItems
          : null;
        // Không đổi gì thì không gọi máy chủ (khỏi sinh "lần sửa" rỗng).
        if (Object.keys(patch).length === 0 && !items) {
          onOpenChange(false);
          return;
        }
        await suaMutation.mutateAsync({
          voucherId: voucher.id,
          patch,
          items,
          reason: revisionReason.trim() || null,
          ...(suaPhieuDaDuyet ? phienBan : { expectedApprovalVersion: baselineVersion.current!.approval }),
        });
      } else {
        // Có đối chiếu sau một lần chưa rõ kết quả: gửi lại cùng mã (đường chính) hoặc tra đúng phiếu theo mã do
        // trình duyệt sinh (đường compat). Xem hooks/income-expenses/formCreatePending.ts.
        if(isDepositIncome){
          if(!data.contract_id){
            if(holdQuery.destinationChanged){setSubmitError('Lượt giữ chỗ đã đổi. Mở lại phiếu để chọn đúng lượt thu.');return;}
            if(!selectedRoomId || holdQuery.isLoading || holdQuery.isError){setSubmitError('Chưa tải được đợt giữ chỗ của phòng.');return;}
            if(needsDepositChoice){
              setSubmitError('Chọn bổ sung cho hợp đồng đang thuê hoặc giữ chỗ cho lượt thuê kế tiếp.');return;
            }
            if(pass.error){setShowPassError(true);return;}
            data.deposit_terms={expected_hold:scheduleSource.current,...(scheduleRevision.current?{expected_revision:scheduleRevision.current}:{}),
              ...(pass.notice ? {pass_notice:pass.notice} : {}),
              hold_until:schedule.holdUntil||null,intended_move_in_on:schedule.moveIn||null,topup_due_on:schedule.topup||null};
          } else data.deposit_terms={};
        }
        const createCtx={userId:authUser?.id??"",organizationId:selectedOrganizationId??"",create:createMutation.mutateAsync};
        // Đổi loại/toà/phòng sau một lần chưa rõ kết quả là sang phạm vi dấu khác, không được đối chiếu: chặn.
        const elsewhere=pendingCreateElsewhere(createCtx,stuckCreateKey.current,data);
        if (elsewhere) { setSubmitError(elsewhere); return; }
        try { await createVoucherFromForm(data,createCtx); }
        catch (error) { if (voucherOutcomeUnknown(error)) stuckCreateKey.current=voucherFormCreateKey(data); throw error; }
        stuckCreateKey.current=null;
        // Báo cho caller (vd ContractFormDialog) biết phiếu vừa tạo có tổng
        // bao nhiêu để cập nhật field "Đã đặt cọc" ngay tại form HĐ.
        const total = data.items.reduce(
          (sum, it) => sum + (it.quantity ?? 0) * (it.unit_price ?? 0),
          0,
        );
        onSaved?.(total);
      }
      onOpenChange(false);
    } catch (error) {
      if (error instanceof ConfirmedDepositIncome) {
        toast.success(error.message);
        onOpenChange(false);
        return;
      }
      // Lỗi đã được hook báo (toast). Riêng lệch phiên bản: phiếu vừa bị người
      // khác sửa/chi — khoá nút Lưu, bảo người dùng mở lại phiếu.
      if (isEditing && isStaleVersionError(error)) setStaleVersion(true);
      if (isDepositIncome && !data.contract_id && isStaleVersionError(error)) void holdQuery.refetch();
      // Chưa rõ kết quả (rớt mạng): KHÔNG khoá nút Lưu. Tạo mới đi qua đối chiếu của createVoucherFromForm, sửa phiếu đi qua
      // useThuChiSua; cả hai gửi lại đúng mã nên máy chủ không ghi hai lần. Cờ KQKD phiếu bỏ cọc gửi lại cũng an toàn (đợt 8).
      const chuaRo = voucherOutcomeUnknown(error) && !(error instanceof FinancialPendingError);
      setSubmitError(chuaRo && !isEditing
        ? "Chưa xác nhận được kết quả tạo phiếu. Giữ nguyên loại phiếu, toà và phòng rồi bấm Lưu lại để gửi lại: hệ thống nhận ra lần gửi trước nên không lập phiếu thứ hai."
        : chuaRo && !forfeitKqkdMode
        ? "Chưa xác nhận được kết quả lưu. Bấm Lưu lại: hệ thống nhận ra lần gửi trước nên không ghi hai lần."
        : voucherFailureMessage(error, isEditing ? "lưu thay đổi phiếu" : "tạo phiếu"));
      // Lỗi gốc của máy chủ mới dò ra được ô nào sai.
      const loiGoc = error instanceof FinancialWorkflowError && error.outcome === 'failure' && error.cause ? error.cause : error;
      await applyFeedbackToForm(form,friendlyError(loiGoc,"Chưa lưu được phiếu",{operation:"lưu phiếu",financial:true,rules:VOUCHER_ERROR_RULES}),{root:formRef.current});
    } finally {
      submitInFlight.current = false;
    }
  };

  const isPending =
    (!isEditing && form.formState.isSubmitting) ||
    createMutation.isPending ||
    suaMutation.isPending ||
    forfeitKqkdMutation.isPending;
  // Tạo mới: sửa được. Phiếu chưa vào sổ: phiếu tay, hoa hồng, trả khách thanh
  // lý (forfeitKqkdGate/canReviseVoucher). Phiếu đã vào sổ: máy chủ trả lời.
  const canEdit = canEditNormally || (suaPhieuDaDuyet && !!quyenSuaDaDuyet?.allowed && (!chiSuaHachToan || !!quyenSuaDaDuyet.brokerAccounting));
  const suaHachToanHoaHong = canEdit && isAdmin && hoaHongMoiGioi &&
    (suaPhieuDaDuyet ? !!quyenSuaDaDuyet?.brokerAccounting : voucher.posting_status === 'UNPOSTED');
  /** Ô thuộc nhóm này có sửa được không; phiếu đã vào sổ thì từng nhóm khoá riêng. */
  const moO = (nhom: NhomSua): boolean => canEdit && !(suaPhieuDaDuyet && quyenSuaDaDuyet?.locked[nhom]);
  // Sale phòng đợt 3: phiếu THU có hạng mục cọc thì tổng dòng cọc > 0 (câu của hộp Cọc trang Sale), báo ở ô Số tiền CÙNG
  // LƯỢT với lỗi zod, trước bước lưu. Máy chủ chặn bằng trigger a1_ie_item_deposit_amount_positive (và #499).
  const depositAmountErrors = (values: IncomeExpenseFormValues): FieldRuleError[] =>
    forfeitKqkdMode ? [] : depositAmountErrorRows(values.type, values.items ?? [], depositTypeIds)
      .map((index) => ({ path: `items.${index}.unit_price`, type: 'deposit_amount', message: depositAmountRequiredMessage(values.contract_id) }));
  const isViewing = !!voucher && !canEdit && !forfeitKqkdMode;
  const isRevising = !!voucher && canEdit;
  // Khung phiếu (Thu/Chi, toà, phòng, HĐ, lặp, thêm/bớt hạng mục):
  // phiếu hệ thống khoá khung. Quyền sửa kỳ không mở quyền thêm hoặc xoá dòng.
  // Phiếu đã vào sổ: toà, phòng, hạng mục theo từng nhóm ở `moO`; phần khung còn lại khoá hẳn.
  const canEditFrame = canEdit && !isSystemVoucher && !suaPhieuDaDuyet;
  const moToaPhong = suaPhieuDaDuyet ? moO('place') : canEditFrame;
  const moKyHangMuc = suaHachToanHoaHong || (suaPhieuDaDuyet ? moO('items') : canEditFrame);
  const themBotHangMuc = suaPhieuDaDuyet ? moO('items') && moO('amount') : canEditFrame;

  // Giá trị cờ KQKD đang hiển thị vs giá trị gốc của phiếu. `null` nghĩa là
  // "tự động", nên phải so ở mức HIỆU LỰC chứ không so thẳng null với boolean.
  const forfeitKqkdWatched = form.watch('business_result_accounting');
  const forfeitKqkdNext =
    forfeitKqkdWatched === null || forfeitKqkdWatched === undefined
      ? autoBusinessResult
      : !!forfeitKqkdWatched;
  const forfeitKqkdOriginal =
    voucher?.business_result_accounting ?? autoBusinessResult;
  const forfeitKqkdChanged =
    forfeitKqkdMode && forfeitKqkdNext !== forfeitKqkdOriginal;
  const forfeitReasonOk = forfeitKqkdReasonValid(forfeitReason);

  // Lý do sửa: bắt buộc khi đổi trục tiền (cùng luật máy chủ). So với ảnh chụp
  // lúc mở form, không so với giá trị đang gõ dở ở lần trước.
  const watchedBuildingId = form.watch('building_id');
  const watchedAccountId = form.watch('account_id');
  const watchedRevisionValues = form.watch();
  const totalAmount = tongHangMuc(itemRows);
  const canLyDoMoiLanSua = suaHachToanHoaHong || (suaPhieuDaDuyet ? !!quyenSuaDaDuyet?.needReason : isCommissionVoucher(voucher));
  const commissionRevisionChanged = canLyDoMoiLanSua && !!editBaseline && (
    Object.keys(buildRevisionPatch(editBaseline.values, watchedRevisionValues)).length > 0 ||
    revisionItemsChanged(toRevisableItems(editBaseline.rows), toRevisableItems(itemRows))
  );
  const doiTienDaVaoSo = isRevising && suaPhieuDaDuyet && !!editBaseline && doiPhanTien(
    { tong: tongHangMuc(editBaseline.rows), so: editBaseline.values.account_id, ngay: editBaseline.values.voucher_date },
    { tong: totalAmount, so: watchedAccountId, ngay: watchedRevisionValues.voucher_date },
  );
  // Đổi phần nằm trong sổ quỹ thì máy chủ đòi ảnh; nói ngay ở ô ảnh, không đợi bấm Lưu.
  const thieuAnhKhiDoiTien = doiTienDaVaoSo && !nutLucMo?.pay.hasImage && !watchedRevisionValues.attachments?.length;
  const revisionNeedsReason =
    isRevising &&
    !!editBaseline &&
    (commissionRevisionChanged || (suaPhieuDaDuyet ? doiTienDaVaoSo : requiresRevisionReason(
      {
        type: editBaseline.values.type,
        building_id: editBaseline.values.building_id,
        account_id: editBaseline.values.account_id || null,
        business_result_accounting: editBaseline.values.business_result_accounting ?? null,
        items: toRevisableItems(editBaseline.rows),
      },
      {
        type: voucherType,
        building_id: watchedBuildingId,
        account_id: watchedAccountId || null,
        business_result_accounting: forfeitKqkdWatched ?? null,
        items: toRevisableItems(itemRows),
      },
    )));
  const revisionReasonOk = revisionReason.trim().length >= REVISION_REASON_MIN;

  // Rà 21/10 F06 (chủ chốt 22/10/2026): tháng đã chốt LN của toà khoá cả phiếu có KỲ trong tháng
  // đó ⇒ báo đỏ ngay trong form, không cho Lưu. Máy chủ vẫn là hàng rào thật (lỗi máy chủ ra đúng
  // câu này qua periodBlockMessage). Thu tiền hoá đơn tháng đã chốt không bị chặn.
  const watchedVoucherDate = form.watch('voucher_date');
  // Kỳ cũ và mới đều phải mở, kể cả khi tắt KQKD. Ngày chi của bút toán có thể khác ngày phiếu.
  const doiHachToanHoaHong = suaHachToanHoaHong && !!editBaseline && (
    (editBaseline.values.business_result_accounting ?? null) !== (forfeitKqkdWatched ?? null) ||
    itemRows.some((r, i) => r.start_date !== editBaseline.rows[i]?.start_date || r.end_date !== editBaseline.rows[i]?.end_date ||
      r.keepNullPeriod !== editBaseline.rows[i]?.keepNullPeriod)
  );
  const postLockCurrent: PostLockFormInput = {
    voucherDate: suaPhieuDaDuyet && doiHachToanHoaHong && voucher ? voucher.voucher_date : watchedVoucherDate,
    hasInvoice: !!voucher?.invoice_id,
    businessResultAccounting: doiHachToanHoaHong ? true : forfeitKqkdWatched ?? null,
    items: itemRows.map((r) => ({
      startDate: r.keepNullPeriod ? null : r.start_date,
      endDate: r.keepNullPeriod ? null : r.end_date,
      countsInPnl: !depositTypeIds.has(r.income_expense_type_id) && !internalTypeIds.has(r.income_expense_type_id),
    })),
  };
  const postLockOriginal: PostLockFormInput | null = voucher
    ? {
        voucherDate: voucher.voucher_date,
        hasInvoice: !!voucher.invoice_id,
        businessResultAccounting: doiHachToanHoaHong ? true : voucher.business_result_accounting ?? null,
        items: (voucher.items ?? []).map((it) => ({
          startDate: it.start_date,
          endDate: it.end_date,
          countsInPnl: it.accounting_class != null ? it.accounting_class === 'PNL' : !it.is_deposit,
        })),
      }
    : null;
  // Phiếu đã vào sổ: máy chủ đã xét tháng chốt khi trả lời ô nào khoá.
  const postLockSaves = (canEdit && !suaPhieuDaDuyet) || forfeitKqkdMode || doiHachToanHoaHong;
  const postLockQuery = useProfitLockedMonthsForForm({
    buildingIds: [watchedBuildingId, voucher?.building_id],
    months: postLockFormMonths(postLockCurrent, postLockOriginal),
    enabled: postLockSaves,
  });
  const postLockNameOf = (id: string | null | undefined) =>
    buildings.find((b) => b.id === id)?.name ?? lockedBuildingNameOf(postLockQuery.data, id);
  const postLockBlock = postLockSaves
    ? postLockFormBlock({
        current: {
          input: postLockCurrent,
          lockedMonths: lockedMonthsOf(postLockQuery.data, watchedBuildingId),
          buildingName: postLockNameOf(watchedBuildingId),
        },
        original: voucher
          ? {
              input: postLockOriginal!,
              lockedMonths: lockedMonthsOf(postLockQuery.data, voucher.building_id),
              buildingName: postLockNameOf(voucher.building_id),
              periodCounts: doiHachToanHoaHong || savedVoucherPeriodCounts(voucher),
            }
          : null,
        isEdit: !!voucher,
      })
    : ({ kind: 'NONE' } as const);

  if (sourceId && detail.isFetchedAfterMount && (!detail.isSuccess || !detail.data)) {
    return <Dialog open={open} onOpenChange={onOpenChange}><DialogContent aria-describedby={undefined}><DialogTitle>Chi tiết phiếu</DialogTitle><p role="alert">Không tải được đầy đủ chi tiết phiếu hoặc bạn không còn quyền xem.</p><Button onClick={() => detail.refetch()}>Thử lại</Button></DialogContent></Dialog>;
  }
  return (
    <>
      <Dialog open={open} onOpenChange={(next) => { if (!next && advanceActive && advanceSaving) return; onOpenChange(next); }}>
        <DialogContent
          aria-describedby={undefined}
          className={
            isMobile
              ? "max-w-full w-full h-[100dvh] !top-0 !left-0 !translate-x-0 !translate-y-0 rounded-none p-4 overflow-y-auto"
              : "sm:max-w-[800px] max-h-[90vh] overflow-y-auto"
          }
        >
          <DialogHeader>
            <DialogTitle>
              {forfeitKqkdMode
                ? 'HẠCH TOÁN KQKD — PHIẾU BỎ CỌC'
                : isRevising
                ? `SỬA PHIẾU ${nhanTrangThai(voucher ?? {}).toLocaleUpperCase('vi-VN')}`
                : isViewing
                ? 'CHI TIẾT PHIẾU'
                : 'THÊM PHIẾU THU/CHI'}
            </DialogTitle>
          </DialogHeader>

          {forfeitKqkdMode && (
            <div className="text-sm text-amber-700 bg-amber-50 border border-amber-200 rounded px-3 py-2 space-y-1">
              <p>
                Đây là <b>bút toán bỏ cọc</b> — một chân của cặp phiếu do luồng
                thanh lý sinh ra. Số tiền, sổ quỹ, hạng mục và hợp đồng{' '}
                <b>không sửa được</b>: sửa lệch một chân là cặp phiếu kẹt vĩnh
                viễn, không huỷ được nữa.
              </p>
              <p>
                Thứ duy nhất đổi được ở đây là <b>hạch toán kết quả kinh doanh</b>.
                Nó <b>không</b> làm đổi tồn quỹ hay dòng tiền — cặp phiếu này chạy
                trên sổ nội bộ, không có bút toán tiền. Thứ đổi là{' '}
                <b>báo cáo lợi nhuận</b> của toà trong tháng phát sinh, kéo theo
                số đem chia cho cổ đông.
              </p>
            </div>
          )}
          {isForfeitLeg && !forfeitKqkdMode && (
            <p className="text-sm text-muted-foreground">
              Đây là <b>bút toán bỏ cọc</b> do luồng thanh lý sinh ra — chỉ xem.
              Muốn đổi cách hạch toán khoản này vào lợi nhuận, cần{' '}
              <b>chủ công ty</b> hoặc <b>super admin</b>.
            </p>
          )}

          {isRevising && suaPhieuDaDuyet && !chiSuaHachToan && (
            <div className="space-y-1 text-sm text-muted-foreground" data-testid="ie-form-da-vao-so">
              <p>Đổi số tiền, sổ quỹ hoặc ngày thì sổ quỹ đổi theo ngay khi Lưu. Mỗi lần sửa đều được lưu lại.</p>
              {cauKhoaSua(quyenSuaDaDuyet?.locked ?? {}).map((cau) => (
                <p key={cau} className="text-xs text-amber-700 [overflow-wrap:anywhere]">{cau}</p>
              ))}
            </div>
          )}
          {isRevising && !suaPhieuDaDuyet && (
            <p className="text-sm text-muted-foreground">
              Phiếu đang <b>{nhanTrangThai(voucher ?? {})}</b>. Sửa xong ấn <b>Lưu</b>, phiếu vẫn ở
              trạng thái đó{voucher?.type === 'EXPENSE' && <>; khi trả tiền thì bấm <b>Chi</b> trên dòng phiếu</>}.
              Mỗi lần sửa đều được lưu lại (ai sửa, lúc nào, trước → sau). Đổi số tiền, hạng mục,
              Thu/Chi, toà, sổ quỹ hoặc KQKD phải ghi lý do.
            </p>
          )}
          {suaHachToanHoaHong && (
            <p className="text-sm text-muted-foreground">
              Bạn có thể đổi kỳ phân bổ và chọn có tính hoa hồng vào lợi nhuận hay không. Cả kỳ cũ và kỳ mới phải còn mở.
              Mỗi lần sửa cần lý do ít nhất 8 ký tự và được lưu vào lịch sử. Hợp đồng và loại hạng mục giữ nguyên.
            </p>
          )}
          {isRevising && isSystemVoucher && !suaPhieuDaDuyet && !suaHachToanHoaHong && (
            <p className="text-sm text-amber-700 bg-amber-50 border border-amber-200 rounded px-3 py-2">
              Phiếu do hệ thống lập (hoa hồng / trả khách thanh lý): chỉ sửa được{' '}
              <b>số tiền của các hạng mục đang có</b>, sổ quỹ, ngày, người nhận,
              tên phiếu và ảnh.
            </p>
          )}
          {isViewing && !isForfeitLeg && !choNut && (
            <p className="text-sm text-muted-foreground">
              {voucher?.approval_status === 'UNAPPROVED' ? (
                <>
                  Phiếu này do hệ thống lập từ luồng khác (thu tiền hoá đơn, chia
                  lợi nhuận…) — sửa ở luồng gốc, không sửa ở đây.
                </>
              ) : voucher?.approval_status === 'CANCELLED' ? (
                <>Phiếu đã huỷ — chỉ xem.</>
              ) : quyenSuaDaDuyet?.reason ? (
                <>{quyenSuaDaDuyet.reason}</>
              ) : (
                <>
                  Phiếu đã được ghi nhận, chỉ xem. Ghi sai thì đóng hộp này rồi bấm{' '}
                  <b>{voucher?.type === 'EXPENSE' ? 'Hoàn tác' : 'Huỷ phiếu'}</b> trên dòng phiếu
                  {voucher?.type === 'EXPENSE' && ' để đưa về Chưa chi và sửa'}.
                </>
              )}
            </p>
          )}

          <Form {...form}>
            <form ref={formRef} onSubmit={form.handleSubmit(onSubmit, (errors) => {
              if (errors.room_id?.type === 'deposit_room') toast.error(DEPOSIT_ROOM_REQUIRED_MESSAGE);
              void focusFirstError(errors, { root: formRef.current });
            })} className={advanceActive ? "hidden" : "space-y-4"}>
              <QueryRegion label="danh mục lập phiếu" queries={requiredSources} skeleton="none"><></></QueryRegion>
              {submitError && !staleVersion && !isDepositIncome && <p role="alert" className="text-sm text-destructive">{submitError}</p>}
              {postLockBlock.kind === 'BLOCKED' && (
                <p role="alert" className="text-sm text-destructive" data-testid="ie-form-profit-locked">{postLockBlock.message}</p>
              )}
              {cashbookAccessError && <div role="alert" className="text-sm text-destructive">Chưa kiểm tra được quyền sử dụng sổ quỹ. <Button type="button" variant="outline" onClick={() => retryCashbooks()}>Tải lại sổ quỹ</Button></div>}
              {/* Step 1: Voucher type tab toggle */}
              <Tabs
                value={form.watch('type')}
                onValueChange={(value) => {
                  const next = value as 'INCOME' | 'EXPENSE';
                  // SỬA phiếu: hạng mục thu và hạng mục chi là hai danh mục khác
                  // nhau — đổi chiều thì phải chọn lại (máy chủ cũng bắt).
                  if (isRevising && next !== form.getValues('type')) {
                    setItemRows([]);
                    form.setValue('items', [], { shouldValidate: false });
                  }
                  form.setValue('type', next);
                }}
              >
                <TabsList className="grid w-full grid-cols-2">
                  <TabsTrigger
                    value="INCOME"
                    disabled={!canEditFrame}
                    className="data-[state=active]:bg-primary data-[state=active]:text-primary-foreground"
                  >
                    <ArrowUp className="h-4 w-4 mr-1" />
                    Phiếu thu
                  </TabsTrigger>
                  <TabsTrigger
                    value="EXPENSE"
                    disabled={!canEditFrame}
                    className="data-[state=active]:bg-primary data-[state=active]:text-primary-foreground"
                  >
                    <ArrowDown className="h-4 w-4 mr-1" />
                    Phiếu chi
                  </TabsTrigger>
                </TabsList>
              </Tabs>
              {isRevising && editBaseline && voucherType !== editBaseline.values.type && (
                <p className="text-xs text-amber-700" data-testid="revise-type-change-note">
                  Đổi sang {voucherType === 'INCOME' ? 'phiếu thu' : 'phiếu chi'}: lưu xong phiếu được cấp
                  mã mới ({voucherType === 'INCOME' ? 'PT…' : 'PC…'}), mã cũ {voucher?.code} bỏ. Hạng mục thu
                  và chi khác nhau nên phải chọn lại hạng mục.
                </p>
              )}

              {/* Step 2: Thông tin chung - Grid layout */}
              {/* Row 1: Tòa nhà, Phòng, Sổ quỹ */}
              <div className="grid grid-cols-3 gap-3">
                <FormField
                  control={form.control}
                  name="building_id"
                  render={({ field }) => (
                    <FormItem data-field-name={field.name}>
                      <FormLabel>Tòa nhà *</FormLabel>
                      <FormControl>
                        <SearchableSelect
                          value={field.value || undefined}
                          onValueChange={handleBuildingChange}
                          disabled={!moToaPhong}
                          placeholder="Chọn tòa nhà"
                          searchPlaceholder="Tìm tòa nhà..."
                          options={
                            showBuildingGroups
                              ? [
                                  ...managedBuildings.map((b) => ({
                                    value: b.id,
                                    label: b.name ?? '',
                                    group: 'Toà quản lý',
                                  })),
                                  ...otherBuildings.map((b) => ({
                                    value: b.id,
                                    label: b.name ?? '',
                                    group: 'Toà khác',
                                  })),
                                ]
                              : buildings.map((b) => ({
                                  value: b.id,
                                  label: b.name ?? '',
                                }))
                          }
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name="room_id"
                  render={({ field }) => (
                    <FormItem data-field-name={field.name}>
                      <FormLabel>{hasDepositItem ? 'Phòng *' : 'Phòng'}</FormLabel>
                      <FormControl>
                        <SearchableSelect
                          value={field.value ?? '__none__'}
                          onValueChange={handleRoomChange}
                          disabled={!moToaPhong || !selectedBuildingId}
                          placeholder="Chọn phòng"
                          searchPlaceholder="Tìm phòng..."
                          options={[
                            { value: '__none__', label: '-- Không chọn --' },
                            ...rooms.map((r) => ({
                              value: r.id,
                              label: r.name ?? '',
                            })),
                          ]}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name="account_id"
                  render={({ field }) => (
                    <FormItem data-field-name={field.name}>
                      <FormLabel>
                        {soChonLucChi ? 'Sổ quỹ (chọn lúc bấm Chi)' : laPhieuChi ? 'Sổ quỹ' : accountOptional ? 'Sổ quỹ (chọn lúc thu)' : 'Sổ quỹ *'}
                      </FormLabel>
                      <FormControl>
                        <SearchableSelect
                          value={field.value || undefined}
                          onValueChange={handleAccountChange}
                          disabled={!moO('cashbook') || soChonLucChi}
                          placeholder={soChonLucChi ? 'Chưa chọn' : 'Chọn sổ quỹ'}
                          searchPlaceholder="Tìm sổ quỹ..."
                          options={[
                            ...(laPhieuChi && !voucher ? [BO_CHON_SO] : []),
                            ...selectableAccounts.map((a) => ({
                              value: a.id,
                              label: `${a.name}${a.bank_name ? ` (${a.bank_name})` : ''}`,
                            })),
                          ]}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>
              {laPhieuChi && !voucher && (
                <p className="text-xs text-muted-foreground" data-testid="ie-form-nhac-so">
                  {selectableAccounts.length ? NHAC_SO_KHI_LAP_CHI : NHAC_KHONG_GIU_SO}
                </p>
              )}

              {/* Row 1.5: Hợp đồng — chỉ hiển thị khi có room đã chọn + có HĐ
                  trên phòng đó. Phiếu cọc nên gắn HĐ để hệ thống tự đồng bộ
                  contracts.deposit_paid. Cọc trước khi có HĐ thì để trống —
                  trigger DB sẽ tự link khi HĐ được tạo cho cùng phòng. */}
              {selectedRoomId && roomContracts.length > 0 && (
                <FormField
                  control={form.control}
                  name="contract_id"
                  render={({ field }) => {
                    // Mặc định CHỈ hiện HĐ đang hiệu lực (ACTIVE). HĐ đã thanh lý/
                    // nhượng/hết hạn chỉ hiện khi tick "Hiện HĐ đã thanh lý". Luôn
                    // giữ HĐ đang chọn trong danh sách (vd phiếu cũ gắn HĐ thanh lý)
                    // để Select hiển thị đúng giá trị.
                    const inactiveContracts = roomContracts.filter(
                      (c: any) => c.status !== 'ACTIVE' && c.status !== 'EXTENDED',
                    );
                    const visibleContracts = roomContracts.filter(
                      (c: any) =>
                        c.status === 'ACTIVE' || c.status === 'EXTENDED' ||
                        showInactiveContracts ||
                        c.id === field.value,
                    );
                    return (
                    <FormItem data-field-name={field.name}>
                      <div className="flex items-center justify-between gap-2">
                        <FormLabel>
                          Hợp đồng {hasDepositItem ? '(cọc)' : '(tuỳ chọn)'}
                        </FormLabel>
                        {inactiveContracts.length > 0 && (
                          <label className="flex items-center gap-1.5 text-xs font-normal text-muted-foreground cursor-pointer select-none">
                            <Checkbox
                              checked={showInactiveContracts}
                              onCheckedChange={(v) =>
                                setShowInactiveContracts(v === true)
                              }
                            />
                            Hiện HĐ đã thanh lý
                          </label>
                        )}
                      </div>
                      <Select
                        onValueChange={(v) => {
                          // User tự tay chọn → không còn là giá trị auto-gắn,
                          // effect auto-link không được phép gỡ nữa.
                          autoLinkedContractIdRef.current = null;
                          setDepositTargetChoice(v);
                          setShowPassError(false);
                          field.onChange(v === '__none__' ? null : v);
                        }}
                        value={field.value ?? (isDepositIncome && !depositTargetChoice ? '' : '__none__')}
                        disabled={!canEditFrame}
                      >
                        <FormControl>
                          <SelectTrigger>
                            <SelectValue placeholder="Chọn hợp đồng" />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          <SelectItem value="__none__">
                            {isDepositIncome ? 'Giữ chỗ cho lượt thuê kế tiếp' : '-- Không gắn HĐ --'}
                          </SelectItem>
                          {visibleContracts.map((c: any) => {
                            const isActive = c.status === 'ACTIVE';
                            const statusVi =
                              CONTRACT_STATUS_VI[c.status] ?? c.status;
                            return (
                              <SelectItem
                                key={c.id}
                                value={c.id}
                                className={isActive ? undefined : 'opacity-60'}
                              >
                                {c.contract_number}
                                {c.tenant?.full_name
                                  ? ` · ${c.tenant.full_name}`
                                  : ''}
                                {statusVi ? ` · ${statusVi}` : ''}
                              </SelectItem>
                            );
                          })}
                        </SelectContent>
                      </Select>
                      <FormMessage />
                    </FormItem>
                    );
                  }}
                />
              )}

              {isDepositIncome && !selectedContractId && selectedRoomId && (
                <DepositScheduleFields pass={pass} destinationChanged={holdQuery.destinationChanged} targetHold={holdQuery.data} key={holdQuery.data?.id??selectedRoomId} voucherDate={form.watch('voucher_date')}
                  value={schedule} onChange={setSchedule} disabled={!canEdit || holdQuery.isLoading || isPending}/>
              )}
              {/* Row 2: Người gửi (INCOME) / Tên người nhận (EXPENSE) + Ngày — luôn cùng 1 dòng */}
              <div className="grid grid-cols-2 gap-3">
                <FormField
                  control={form.control}
                  name="payer_name"
                  render={({ field }) => (
                    <FormItem data-field-name={field.name}>
                      <div className="flex items-center justify-between gap-2">
                        <FormLabel>
                          {voucherType === 'EXPENSE' ? 'Tên người nhận' : 'Người gửi'}
                        </FormLabel>
                      </div>
                        <FormControl>
                          <Input
                            placeholder={
                              voucherType === 'EXPENSE'
                                ? 'Nhập tên người nhận'
                                : 'Nhập tên người gửi'
                            }
                            {...field}
                            value={field.value ?? ''}
                            disabled={!moO('content')}
                          />
                        </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name="voucher_date"
                  render={({ field }) => (
                    <FormItem data-field-name={field.name}>
                      <FormLabel>
                        {voucherType === 'EXPENSE' ? 'Ngày thực chi' : 'Ngày thực thu'} *
                      </FormLabel>
                      <FormControl>
                        <DateSegmentInput
                          value={field.value || ''}
                          onChange={field.onChange}
                          onBlur={field.onBlur}
                          name={field.name}
                          disabled={!moO('date')}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>

              {/* Row 2b: (chỉ EXPENSE) STK + ngân hàng người nhận — phục vụ QR chi tiền */}
              {voucherType === 'EXPENSE' && (
                <div className="grid grid-cols-2 gap-3">
                  <FormField
                    control={form.control}
                    name="receive_bank_account"
                    render={({ field }) => (
                      <FormItem data-field-name={field.name}>
                        <FormLabel>Số TK người nhận</FormLabel>
                        <FormControl>
                          <Input
                            placeholder="Số tài khoản"
                            inputMode="numeric"
                            {...field}
                            value={field.value ?? ''}
                            disabled={!moO('content')}
                          />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <FormField
                    control={form.control}
                    name="receive_bank_name"
                    render={({ field }) => (
                      <FormItem data-field-name={field.name}>
                        <FormLabel>Ngân hàng người nhận</FormLabel>
                        <FormControl>
                          <BankSelect
                            value={field.value}
                            onChange={field.onChange}
                            disabled={!moO('content')}
                          />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                </div>
              )}

              {/* Row 3: Tên phiếu (textarea lớn — gộp tên + ghi chú) */}
              <FormField
                control={form.control}
                name="name"
                render={({ field }) => (
                  <FormItem data-field-name={field.name}>
                    <FormLabel>
                      {voucherType === 'EXPENSE' ? 'Tên phiếu chi' : 'Tên phiếu thu'} *
                    </FormLabel>
                    <FormControl>
                      <Textarea
                        rows={4}
                        placeholder={
                          voucherType === 'EXPENSE'
                            ? 'VD: Chi tiền điện tháng 7 — ghi chú thêm...'
                            : 'VD: Thu tiền phòng tháng 7 — ghi chú thêm...'
                        }
                        {...field}
                        disabled={!moO('content')}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              {/* Step 3: Items */}
              <div className="space-y-3">
                {/* Business result accounting toggle (hybrid: auto theo hạng mục + override) */}
                <FormField
                  control={form.control}
                  name="business_result_accounting"
                  render={({ field }) => {
                    const isAuto = field.value === null || field.value === undefined;
                    const effective = isAuto ? autoBusinessResult : !!field.value;
                    return (
                      <FormItem className="flex items-center justify-between rounded-lg border p-3">
                        <div className="space-y-0.5">
                          <FormLabel className="text-sm font-medium">
                            Hạch toán kết quả kinh doanh?
                          </FormLabel>
                          <p className="text-xs text-muted-foreground">
                            {isAuto
                              ? hasDepositItem
                                ? 'Tự động: có hạng mục cọc → không tính vào lợi nhuận'
                                : hasInternalItem
                                  ? 'Tự động: tiền nội bộ → không tính vào lợi nhuận'
                                  : 'Tự động: tính vào lợi nhuận'
                              : effective
                                ? 'Tính vào lợi nhuận'
                                : 'Không tính vào lợi nhuận'}
                          </p>
                        </div>
                        <FormControl>
                          <Switch
                            checked={effective}
                            onCheckedChange={(v) => field.onChange(v)}
                            disabled={!forfeitKqkdMode && !canEditFrame && !suaHachToanHoaHong}
                            data-testid="kqkd-switch"
                          />
                        </FormControl>
                      </FormItem>
                    );
                  }}
                />

                {/* Lý do — bắt buộc, và server cũng bắt (≥ 8 ký tự). Chỉ hiện khi
                    người dùng THẬT SỰ đã gạt công tắc, để không bày một ô trống
                    bắt điền cho người chỉ vào xem. */}
                {forfeitKqkdChanged && (
                  <div className="space-y-1 rounded-lg border border-amber-200 bg-amber-50/60 p-3">
                    <label
                      htmlFor="forfeit-kqkd-reason"
                      className="text-sm font-medium"
                    >
                      Lý do đổi hạch toán <span className="text-destructive">*</span>
                    </label>
                    <Textarea
                      id="forfeit-kqkd-reason"
                      name="forfeitReason"
                      aria-invalid={reasonError && !forfeitReasonOk}
                      data-testid="forfeit-kqkd-reason"
                      value={forfeitReason}
                      onChange={(e) => setForfeitReason(e.target.value)}
                      placeholder="Vì sao khoản bỏ cọc này không tính (hoặc có tính) vào lợi nhuận?"
                      rows={2}
                    />
                    <p className="text-xs text-muted-foreground">
                      {reasonError && !forfeitReasonOk && <span role="alert" className="text-destructive">Nhập lý do có ít nhất 8 ký tự. </span>}
                      {forfeitReasonOk
                        ? 'Lý do sẽ được ghi vào nhật ký phiếu cùng người sửa và thời điểm.'
                        : `Cần ít nhất ${FORFEIT_KQKD_REASON_MIN} ký tự — đây là bằng chứng đối soát về sau.`}
                    </p>
                  </div>
                )}

                {/* Cảnh báo trùng ô — CHỈ thông báo, không chặn nút Lưu. Đặt ngay
                    trên bảng hạng mục để đọc được trước khi gõ số tiền. */}
                {slotWarningReady && <QueryRegion label="các phiếu cùng hạng mục trong kỳ" queries={[slotWarning]} loading={null}>
                {slotHits.length > 0 && (
                  <div className="rounded-md border border-amber-500/50 bg-amber-500/5 p-3 text-sm"
                       data-testid="voucher-slot-warning">
                    <div className="flex items-center gap-2 font-medium text-amber-700 dark:text-amber-400">
                      <AlertTriangle className="h-4 w-4 shrink-0" />
                      Toà này đã có {slotHits.length} phiếu cùng hạng mục cho kỳ đang chọn
                    </div>
                    <ul className="mt-2 space-y-1">
                      {slotHits.slice(0, 5).map((h) => (
                        <li key={h.voucherId} className="text-muted-foreground">
                          <span className="font-medium text-foreground">{h.code}</span>
                          {' · '}
                          <span className="tabular-nums">
                            {Math.round(h.matchedAmount).toLocaleString('vi-VN')}đ
                          </span>
                          {h.matchedAmount !== h.totalAmount && (
                            <> {'(cả phiếu '}
                              <span className="tabular-nums">
                                {Math.round(h.totalAmount).toLocaleString('vi-VN')}đ
                              </span>)
                            </>
                          )}
                          {' · '}{h.typeNames}
                          {' · '}{h.creatorName}
                          {h.voucherDate ? ` · ${formatDate(h.voucherDate)}` : ''}
                          {h.approvalStatus === 'UNAPPROVED' && (
                            <span className="ml-1 text-amber-700 dark:text-amber-400">
                              ({laPhieuChi ? 'chưa chi' : 'chờ thu'})
                            </span>
                          )}
                        </li>
                      ))}
                      {slotHits.length > 5 && (
                        <li className="text-muted-foreground">…và {slotHits.length - 5} phiếu nữa</li>
                      )}
                    </ul>
                    <p className="mt-2 text-xs text-muted-foreground">
                      Kiểm tra xem khoản này đã được trả chưa. Nếu đây là khoản khác thì cứ tạo
                      bình thường — hệ thống không chặn.
                    </p>
                  </div>
                )}
                </QueryRegion>}

                <div className="flex items-center justify-between">
                  <FormLabel>Hạng mục</FormLabel>
                  {themBotHangMuc && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      data-field-name="items"
                      aria-invalid={!!form.formState.errors.items}
                      className={form.formState.errors.items ? "border-destructive" : undefined}
                      onClick={() => setIsItemSelectorOpen(true)}
                    >
                      <Plus className="h-4 w-4 mr-1" />
                      Thêm hạng mục
                    </Button>
                  )}
                </div>

                {/* Items validation error */}
                {form.formState.errors.items?.message && (
                  <p className="text-sm text-destructive">
                    {form.formState.errors.items.message}
                  </p>
                )}

                {itemRows.length === 0 ? (
                  <p className="text-sm text-muted-foreground py-2 text-center border rounded-lg">
                    Chưa có hạng mục nào. Ấn "Thêm hạng mục" để bắt đầu.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {/* Header row — chỉ desktop. Mobile: 3 cột 120px cố định (~400px) đẩy cả
                        hộp thoại tràn ngang (ô Sổ quỹ, nút Lưu bị cắt) ⇒ mỗi hạng mục thành thẻ
                        3 dòng, nhãn đi kèm từng ô. */}
                    {!isMobile && (
                      <div className="grid grid-cols-[1fr_120px_120px_120px_36px] gap-2 text-xs text-muted-foreground font-medium px-1">
                        <span>Hạng mục</span>
                        <span>Số tiền</span>
                        <span>Từ tháng</span>
                        <span>Đến tháng</span>
                        <span></span>
                      </div>
                    )}
                    {itemRows.map((item, index) => (
                      <div
                        key={`${item.income_expense_type_id}-${index}`}
                        className={
                          isMobile
                            ? "grid grid-cols-2 gap-2 items-end rounded-lg border p-2"
                            : "grid grid-cols-[1fr_120px_120px_120px_36px] gap-2 items-center rounded-lg border p-2"
                        }
                      >
                        <p className={isMobile ? "text-sm font-medium truncate col-start-1 col-span-2 row-start-1 self-center pr-10" : "text-sm font-medium truncate"}>
                          {item.type_name}
                        </p>
                        <div data-field-name={`items.${index}.unit_price`} className={isMobile ? "col-span-2" : undefined}>
                        {isMobile && <span className="mb-1 block text-[11px] text-muted-foreground">Số tiền</span>}
                        <CurrencyInput
                          name={`items.${index}.unit_price`}
                          aria-invalid={!!form.formState.errors.items?.[index]?.unit_price}
                          aria-describedby={`ie-item-${index}-unit_price-error`}
                          value={item.unit_price}
                          onChange={(v) => handleItemPriceChange(index, v)}
                          disabled={!moO('amount')}
                          className={form.formState.errors.items?.[index]?.unit_price ? "h-8 border-destructive" : "h-8"}
                          placeholder="Số tiền"
                        />
                          {form.formState.errors.items?.[index]?.unit_price && <p id={`ie-item-${index}-unit_price-error`} role="alert" className="text-xs text-destructive">{form.formState.errors.items[index]?.unit_price?.message}</p>}
                        </div>
                        <div data-field-name={`items.${index}.start_date`}>
                        {isMobile && <span className="mb-1 block text-[11px] text-muted-foreground">Từ tháng</span>}
                        <MonthInput
                          name={`items.${index}.start_date`}
                          aria-invalid={!!form.formState.errors.items?.[index]?.start_date}
                          aria-describedby={`ie-item-${index}-start_date-error`}
                          value={dateToMonth(item.start_date)}
                          onChange={(m) =>
                            handleItemStartDateChange(index, monthToStartDate(m))
                          }
                          disabled={!moKyHangMuc}
                          className={form.formState.errors.items?.[index]?.start_date ? "h-8 border-destructive" : "h-8"}
                        />
                          {form.formState.errors.items?.[index]?.start_date && <p id={`ie-item-${index}-start_date-error`} role="alert" className="text-xs text-destructive">{form.formState.errors.items[index]?.start_date?.message}</p>}
                        </div>
                        <div data-field-name={`items.${index}.end_date`}>
                        {isMobile && <span className="mb-1 block text-[11px] text-muted-foreground">Đến tháng</span>}
                        <MonthInput
                          name={`items.${index}.end_date`}
                          aria-invalid={!!form.formState.errors.items?.[index]?.end_date}
                          aria-describedby={`ie-item-${index}-end_date-error`}
                          value={dateToMonth(item.end_date)}
                          onChange={(m) =>
                            handleItemEndDateChange(index, monthToEndDate(m))
                          }
                          disabled={!moKyHangMuc}
                          className={form.formState.errors.items?.[index]?.end_date ? "h-8 border-destructive" : "h-8"}
                        />
                          {form.formState.errors.items?.[index]?.end_date && <p id={`ie-item-${index}-end_date-error`} role="alert" className="text-xs text-destructive">{form.formState.errors.items[index]?.end_date?.message}</p>}
                        </div>
                        {themBotHangMuc && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className={isMobile ? "shrink-0 h-8 w-8 text-destructive hover:text-destructive col-start-2 row-start-1 self-center justify-self-end" : "shrink-0 h-8 w-8 text-destructive hover:text-destructive"}
                            aria-label={`Xoá hạng mục ${index + 1}`}
                            onClick={() => handleRemoveItem(index)}
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        )}
                        {item.keepNullPeriod && (
                          <p className="col-span-full text-[11px] text-muted-foreground">
                            Phiếu gốc chưa ghi kỳ — lưu vẫn để trống, trừ khi bạn chọn tháng.
                          </p>
                        )}
                      </div>
                    ))}

                    {/* Total */}
                    <div className="flex justify-end pt-2 border-t">
                      <p className="text-sm font-semibold">
                        Tổng cộng:{' '}
                        <span className={voucherType === 'INCOME' ? 'text-green-600' : 'text-red-600'}>
                          {totalAmount.toLocaleString('vi-VN')} đ
                        </span>
                      </p>
                    </div>
                  </div>
                )}
              </div>

              {/* Cài đặt lặp lại — mirror Resident */}
              <div className="rounded-lg border border-zinc-200 p-3 space-y-3">
                <div className="flex items-center justify-between">
                  <FormLabel className="text-sm font-semibold">
                    Cài đặt lặp lại
                  </FormLabel>
                </div>
                <div className="grid grid-cols-3 gap-3">
                  <FormField
                    control={form.control}
                    name="repeat_cycle"
                    render={({ field }) => (
                      <FormItem data-field-name={field.name}>
                        <FormLabel>Chu kỳ</FormLabel>
                        <Select
                          onValueChange={(v) => {
                            field.onChange(v);
                            // Tránh bẫy "cấu hình chết": chọn chu kỳ thì gợi ý
                            // số lần lặp = 1; chọn "Không lặp lại" thì reset.
                            if (v === 'NONE') {
                              form.setValue('repeat_count', 0);
                              form.setValue('repeat_infinity', false);
                            } else if (
                              !form.getValues('repeat_infinity') &&
                              (form.getValues('repeat_count') ?? 0) < 1
                            ) {
                              form.setValue('repeat_count', 1, {
                                shouldValidate: true,
                              });
                            }
                          }}
                          value={field.value ?? 'NONE'}
                          disabled={!canEditFrame}
                        >
                          <FormControl>
                            <SelectTrigger>
                              <SelectValue />
                            </SelectTrigger>
                          </FormControl>
                          <SelectContent>
                            <SelectItem value="NONE">Không lặp lại</SelectItem>
                            <SelectItem value="WEEK">Hàng tuần</SelectItem>
                            <SelectItem value="MONTH">Hàng tháng</SelectItem>
                            <SelectItem value="QUARTER">Hàng quý</SelectItem>
                            <SelectItem value="YEAR">Hàng năm</SelectItem>
                          </SelectContent>
                        </Select>
                        <FormMessage />
                      </FormItem>
                    )}
                  />

                  <FormField
                    control={form.control}
                    name="repeat_count"
                    render={({ field }) => {
                      const cycle = form.watch('repeat_cycle');
                      const inf = form.watch('repeat_infinity');
                      const disabled = !canEditFrame || cycle === 'NONE' || inf;
                      return (
                        <FormItem data-field-name={field.name}>
                          <FormLabel>Số lần lặp</FormLabel>
                          <FormControl>
                            <NumberInput
                              value={field.value}
                              onChange={field.onChange}
                              onBlur={field.onBlur}
                              name={field.name}
                              min={0}
                              max={240}
                              disabled={disabled}
                            />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      );
                    }}
                  />

                  <FormField
                    control={form.control}
                    name="repeat_infinity"
                    render={({ field }) => {
                      const cycle = form.watch('repeat_cycle');
                      const disabled = !canEditFrame || cycle === 'NONE';
                      return (
                        <FormItem className="flex items-end justify-between rounded-md border p-2">
                          <FormLabel className="text-xs">Lặp vô hạn</FormLabel>
                          <FormControl>
                            <Switch
                              checked={!!field.value}
                              onCheckedChange={field.onChange}
                              disabled={disabled}
                            />
                          </FormControl>
                        </FormItem>
                      );
                    }}
                  />
                </div>
                {!laPhieuChi && (
                  <FormField
                    control={form.control}
                    name="repeat_auto_approve"
                    render={({ field }) => {
                      const cycle = form.watch('repeat_cycle');
                      const disabled = !canEditFrame || cycle === 'NONE';
                      return (
                        <FormItem className="flex items-center justify-between rounded-md border p-2">
                          <div className="pr-3">
                            <FormLabel className="text-xs">Tới kỳ tự ghi nhận đã thu</FormLabel>
                            <p className="text-[11px] text-muted-foreground mt-0.5">
                              Tắt = phiếu máy lập nằm ở <b>Chờ thu, sổ quỹ trống</b>.
                            </p>
                          </div>
                          <FormControl>
                            <Switch
                              checked={field.value !== false}
                              onCheckedChange={field.onChange}
                              disabled={disabled}
                            />
                          </FormControl>
                        </FormItem>
                      );
                    }}
                  />
                )}
                {(() => {
                  const cycle = form.watch('repeat_cycle');
                  const vDate = form.watch('voucher_date');
                  if (cycle && cycle !== 'NONE' && vDate) {
                    return (
                      <p className="text-xs text-muted-foreground">
                        Phiếu kế tiếp dự kiến:{' '}
                        <b>{addCycle(vDate, cycle as RepeatCycle, 1)}</b>
                      </p>
                    );
                  }
                  return null;
                })()}
                <p className="text-xs text-muted-foreground">
                  {laPhieuChi
                    ? <>Tới kỳ máy lập sẵn phiếu <b>Chưa chi</b>, bấm <b>Chi</b> khi trả.</>
                    : <>Tới kỳ máy lập sẵn phiếu thu.</>}{' '}
                  Phiếu này là kỳ đầu; "Số lần lặp" là số phiếu lập thêm. Muốn có ngay thì bấm{' '}
                  <b>Sinh phiếu lặp lại</b> trên thanh công cụ.
                </p>
              </div>

              {/* Đính kèm */}
              <FormField
                control={form.control}
                name="attachments"
                render={({ field }) => (
                  <FormItem data-field-name={field.name}>
                    <FormLabel>{laPhieuChi ? 'Ảnh chứng từ' : 'Đính kèm'}</FormLabel>
                    <FormControl>
                      <AttachmentUpload
                        onPendingChange={trackAttachment}
                        attachments={field.value ?? []}
                        onChange={field.onChange}
                        // Chưa đổ xong phiếu vào form thì ảnh chọn sớm sẽ bị danh sách ảnh cũ đè mất.
                        disabled={!moO('images') || (!!sourceId && !daDoNguon)}
                        keep={suaPhieuDaDuyet ? editBaseline?.values.attachments : undefined}
                        userId={authUser?.id ?? ''}
                      />
                    </FormControl>
                    {thieuAnhKhiDoiTien && (
                      <p role="status" data-testid="ie-form-thieu-anh" className="text-sm text-destructive">
                        Đổi số tiền, sổ quỹ hoặc ngày thì phiếu phải có ảnh. Thêm ít nhất một ảnh rồi lưu.
                      </p>
                    )}
                    <FormMessage />
                  </FormItem>
                )}
              />

              {/* Lý do sửa — chỉ hiện khi đổi trục tiền; máy chủ bắt cùng ngưỡng. */}
              {!isEditing && manualCommissionCreate && <p role="alert" className="text-sm text-destructive">Lập hoa hồng từ Hợp đồng để lưu cấu hình tính tiền và lý do nếu có điều chỉnh.</p>}
              {revisionNeedsReason && (
                <div className="space-y-1 rounded-lg border border-amber-200 bg-amber-50/60 p-3">
                  <label htmlFor="revision-reason" className="text-sm font-medium">
                    Lý do sửa <span className="text-destructive">*</span>
                  </label>
                  <Textarea
                    id="revision-reason"
                    name="revisionReason"
                    aria-invalid={reasonError && !revisionReasonOk}
                    data-testid="revision-reason"
                    value={revisionReason}
                    onChange={(e) => setRevisionReason(e.target.value)}
                    maxLength={REVISION_REASON_MAX}
                    placeholder={suaPhieuDaDuyet ? 'Vì sao sửa phiếu này?' : 'Vì sao đổi số tiền / hạng mục / sổ quỹ…?'}
                    rows={2}
                  />
                  <p className="text-xs text-muted-foreground">
                    {reasonError && !revisionReasonOk && <span role="alert" className="text-destructive">Nhập lý do có ít nhất 8 ký tự. </span>}
                    {revisionReasonOk
                      ? 'Lý do được lưu cùng lần sửa.'
                      : suaPhieuDaDuyet
                      ? `Ít nhất ${REVISION_REASON_MIN} ký tự.`
                      : `Đổi số tiền, hạng mục, Thu/Chi, toà, sổ quỹ hoặc KQKD cần lý do (ít nhất ${REVISION_REASON_MIN} ký tự).`}
                  </p>
                </div>
              )}

              {!nguoiKhacVuaSua && detailBlocked && (editBaseline && detail.isFetching
                ? <p role="status" className="text-sm text-muted-foreground">Đang tải lại phiếu…</p>
                : <div role="alert" className="text-sm text-destructive">Chưa tải đủ chi tiết phiếu. <button type="button" onClick={() => { void detail.refetch(); if (choNut) hoiLaiNut(); }}>Thử lại</button></div>)}
              {isDepositIncome && (submitError || (showPassError && pass.error)) && (
                <p role="alert" className="rounded border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">{submitError || pass.error}</p>
              )}
              {nguoiKhacVuaSua && (
                <p
                  role="alert"
                  className="text-sm text-destructive bg-destructive/5 border border-destructive/30 rounded px-3 py-2"
                >
                  Phiếu vừa có thay đổi ở nơi khác. Đóng rồi mở lại để xem bản mới trước khi sửa tiếp.
                </p>
              )}

              {/* Action buttons */}
              <div
                className={
                  isMobile
                    ? "sticky bottom-0 -mx-4 -mb-4 px-4 py-3 bg-white border-t border-zinc-200 flex gap-2 items-center"
                    : "flex justify-end gap-3 pt-4"
                }
                style={
                  isMobile
                    ? { paddingBottom: "calc(12px + env(safe-area-inset-bottom, 0px))" }
                    : undefined
                }
              >
                <Button
                  type="button"
                  variant="outline"
                  className={isMobile ? "flex-1" : ""}
                  onClick={() => onOpenChange(false)}
                >
                  {isViewing ? 'Đóng' : 'Huỷ bỏ'}
                </Button>
                {(canEdit || forfeitKqkdMode) && (
                  <Button
                    type="submit"
                    // Cửa bỏ cọc: chưa gạt công tắc thì không có gì để lưu; gạt
                    // rồi thì phải có lý do — cùng ngưỡng với server để người
                    // dùng không bấm rồi mới ăn 22023.
                    disabled={
                      attachmentsBlocked || cashbookAccessError || sourceUnavailable || isPending ||
                      staleVersion || detailBlocked || detailConflict ||
                      postLockBlock.kind === 'BLOCKED' ||
                      (forfeitKqkdMode && !forfeitKqkdChanged)
                    }
                    className={isMobile ? "flex-1" : ""}
                    data-testid="ie-form-save"
                  >
                    {isPending ? 'Đang lưu...' : 'Lưu'}
                  </Button>
                )}
              </div>
            </form>
          </Form>

          {/* Chế độ "Tạm Ứng": thân form thường ở trên đang ẩn; thân riêng này lưu bằng lệnh tạm ứng cổ đông,
              KHÔNG đi đường tạo phiếu thường. Bấm "Phiếu thu" hoặc bỏ hạng mục Tạm Ứng ⇒ quay về form thường. */}
          {advanceActive && shareholderAdvance && (
            <div className="space-y-4" data-testid="ie-form-advance-mode">
              <Tabs
                value="EXPENSE"
                onValueChange={(value) => {
                  if (value !== 'INCOME' || advanceSaving) return;
                  setShareholderAdvance(null);
                  form.setValue('type', 'INCOME');
                }}
              >
                <TabsList className="grid w-full grid-cols-2">
                  <TabsTrigger
                    value="INCOME"
                    disabled={advanceSaving}
                    title={advanceSaving ? 'Đang lưu phiếu tạm ứng — chờ xong rồi mới đổi loại phiếu.' : undefined}
                    className="data-[state=active]:bg-primary data-[state=active]:text-primary-foreground"
                  >
                    <ArrowUp className="h-4 w-4 mr-1" />
                    Phiếu thu
                  </TabsTrigger>
                  <TabsTrigger value="EXPENSE" className="data-[state=active]:bg-primary data-[state=active]:text-primary-foreground">
                    <ArrowDown className="h-4 w-4 mr-1" />
                    Phiếu chi
                  </TabsTrigger>
                </TabsList>
              </Tabs>
              <ShareholderAdvanceVoucherPanel
                organizationId={selectedOrganizationId ?? null}
                options={shareholderAdvance}
                buildingName={advanceBuildingName}
                isMobile={isMobile}
                onExit={() => { if (!advanceSaving) setShareholderAdvance(null); }}
                onClose={() => onOpenChange(false)}
                onSaved={onSaved}
                onSavingChange={setAdvanceSaving}
              />
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Item selector dialog */}
      <IncomeExpenseItemSelector
        open={isItemSelectorOpen}
        onOpenChange={setIsItemSelectorOpen}
        voucherType={voucherType}
        onSelect={handleItemsSelected}
        selectedTypeIds={itemRows.map((r) => r.income_expense_type_id)}
        shareholderAdvance={advanceCreateMode
          ? { organizationId: selectedOrganizationId ?? null, onPick: setShareholderAdvance }
          : undefined}
      />
    </>
  );
};

export default IncomeExpenseForm;
