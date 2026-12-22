import { useAttachmentGuard } from '@/hooks/useAttachmentGuard';
import {validateInputDrafts} from '@/lib/inputDraftValidation';
import {focusFirstError} from '@/lib/formErrors';
import {voucherFailureMessage} from '@/lib/voucherFeedback';
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { CurrencyInput } from "@/components/ui/currency-input";
import { DateInput } from "@/components/ui/date-input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { LoadingState } from "@/components/loading/LoadingState";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { toast } from "sonner";

import {
  useCommissionPrefill,
  useRetryCommissionVoucher,
  usePrepareCommissionVouchers,
  useExistingCommissionVouchers,
  type CreateCommissionVoucherInput,
  type ExistingCommissionVoucher,
} from "@/hooks/useCommissionVoucher";
import { useSaleBonusStatus } from "@/hooks/useSaleBonus";
import { useContractCommissionFollowups } from "@/hooks/useContractCommissionFollowup";
import { useContractRentSupport } from '@/hooks/useContractRentSupport';
import { useContractExitEarlyTerms } from '@/hooks/contracts/useContractExitEarlyTerms';
import { receivingExitTerms, saleAssistedBrokerNotice, SELF_FOUND_COMMISSION_NOTICE } from './contract-form/exitLinkedCommission';
import { RentSupportPayoutForm } from './RentSupportPayoutForm';
import { CommissionAmountReview } from './CommissionAmountReview';
import { CommissionRequestEvidence } from './CommissionRequestEvidence';
import { commissionItemDescription, commissionNeedsReason, commissionReasonValid, defaultCommissionAmount } from '@/lib/commissionCreationPolicy';
import { safeCommissionReason, matchesCommissionReplacement } from '@/lib/contractCommissionFollowup';
import type { CommissionKind, PreparedCommissionRequest, ContractCommissionFollowup, CommissionReplacement } from '@/lib/contractCommissionFollowup';
import { useAccounts } from "@/hooks/useAccounts";
import { useAuth } from "@/hooks/useAuth";
import { useOrganization } from "@/contexts/OrganizationContext";
import BankSelect from "@/components/income-expenses/BankSelect";
import AttachmentUpload from "@/components/income-expenses/AttachmentUpload";
import { QlManagerSelectForBuilding } from "@/components/income-expenses/QlManagerSelect";
import { useCommissionManagerOptions, useOrganizationOfBuilding, type CommissionManagerOption } from '@/hooks/useCommissionManager';
import { CommissionPayRouteField } from '@/components/income-expenses/CommissionPayRouteField';
import { COMMISSION_PAY_ROUTE_REQUIRED, payrollStaffByName } from '@/lib/commissionPayRoute';

interface CommissionVoucherModalProps {
  open: boolean;
  contractId: string | null;
  onOpenChange: (open: boolean) => void;
  onlyKind?: CommissionKind;
  replacementRequestId?: string;
}

const EXIT_CHECK_FAILED = 'Chưa kiểm được hợp đồng có nhận sang phòng từ hồ sơ trả phòng trước hạn không. Máy chủ vẫn chặn khoản không đúng trường hợp.';

function formatVND(n: number): string {
  return new Intl.NumberFormat("vi-VN").format(Math.round(n)) + " đ";
}

function formatDateVN(s: string | null | undefined): string {
  if (!s) return "—";
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return "—";
  return `${String(d.getDate()).padStart(2, "0")}-${String(
    d.getMonth() + 1
  ).padStart(2, "0")}-${d.getFullYear()}`;
}

/** Có phiếu chưa chứng minh khoản tiền đã được thanh toán. */
function ExistingVoucherBanner({
  voucher,
  label,
}: {
  voucher: ExistingCommissionVoucher;
  label: string;
}) {
  return (
    <div className="rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-sm text-emerald-800">
      Đã có phiếu {label} cho HĐ này: <b>{voucher.code ?? "?"}</b> —{" "}
      <b>{formatVND(Number(voucher.total_amount) || 0)}</b>
      {voucher.approval_status === "UNAPPROVED" ? " (chờ duyệt)" : voucher.approval_status === "APPROVED" ? " (đã duyệt)" : ""}.
      {' '}Đã có phiếu không đồng nghĩa đã thanh toán. Đối chiếu tại Thu chi trước khi xử lý tiếp.
    </div>
  );
}

/**
 * Ô "Tên người nhận" kèm ô QL (migration 20260927155251): tích QL thì chọn quản lý
 * hưởng lương thay vì gõ tên. Phiếu tạo xong được gán cho quản lý đó và chuyển sang
 * sổ ảo "Hoa hồng QL chờ trả lương" — không chi từ sổ quỹ, tiền trả qua lương.
 */
function QlRecipientField({
  idPrefix,
  buildingId,
  ql,
  onQl,
  managerId,
  onManager,
  recipient,
  onRecipient,
  error,
}: {
  idPrefix: string;
  buildingId: string | null | undefined;
  ql: boolean;
  onQl: (v: boolean) => void;
  managerId: string;
  onManager: (m: CommissionManagerOption) => void;
  recipient: string;
  onRecipient: (v: string) => void;
  error?: string;
}) {
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2">
        <Label className="text-xs" htmlFor={`${idPrefix}-recipient`}>
          Tên người nhận
        </Label>
        <label className="flex items-center gap-1 text-xs font-medium cursor-pointer select-none">
          <input
            type="checkbox"
            id={`${idPrefix}-ql`}
            checked={ql}
            onChange={(e) => onQl(e.target.checked)}
            aria-label="Người nhận là quản lý (QL)"
          />
          QL
        </label>
      </div>
      {ql ? (
        <QlManagerSelectForBuilding
          id={`${idPrefix}-recipient`}
          name={`${idPrefix}-recipient`}
          error={error}
          buildingId={buildingId}
          value={managerId}
          onPick={onManager}
        />
      ) : (
        <Input
          id={`${idPrefix}-recipient`}
          value={recipient}
          onChange={(e) => onRecipient(e.target.value)}
        />
      )}
    </div>
  );
}

/** Hợp đồng khách nhận của ca trả phòng trước hạn: hoa hồng không đi đường lập chung. */
function ExitReceivingNotice({ children }: { children: ReactNode }) {
  return (
    <div role="status" className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2.5 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-100">
      {children}
    </div>
  );
}

function QlNote() {
  return (
    <p className="col-span-2 md:col-span-3 rounded-md border border-violet-200 bg-violet-50 px-3 py-2 text-xs text-violet-800">
      Hoa hồng của quản lý: phiếu sẽ chuyển sang sổ ảo <b>Hoa hồng QL chờ trả lương</b> —
      duyệt vẫn tính chi phí tòa nhưng <b>không chi tiền từ sổ quỹ</b>; tiền trả qua lương
      của quản lý.
    </p>
  );
}

export function CommissionVoucherModal({
  open,
  contractId,
  onOpenChange,
  onlyKind,
  replacementRequestId,
}: CommissionVoucherModalProps) {
  const { selectedOrganizationId } = useOrganization();
  const {
    data: prefill,
    isError: prefillFailed,
    error: prefillError,
    refetch: refetchPrefill,
  } = useCommissionPrefill(open ? contractId : null);
  const { data: accounts = [] } = useAccounts();
  const { data: authUser } = useAuth();
  const createVoucher = useRetryCommissionVoucher();
  const prepareVouchers = usePrepareCommissionVouchers();

  // Chống chi lần 2: phiếu HH sống đã có của HĐ này (mỗi HĐ tối đa 1 phiếu/loại)
  const vouchersQuery = useExistingCommissionVouchers(
    open ? contractId : null
  );
  const existingVouchers = vouchersQuery.data ?? [];
  const existingBroker = existingVouchers.find(
    (v) => v.commission_kind === "broker"
  );
  const existingSale = existingVouchers.find(
    (v) => v.commission_kind === "sale"
  );

  // Thưởng Sale có thể đã được chi TỪ PHIẾU CỌC, lúc hợp đồng còn chưa tồn tại.
  // Phiếu đó `contract_id` rỗng nên `useExistingCommissionVouchers` KHÔNG thấy —
  // tin nó thì màn hình này mời người dùng thưởng lần hai cho cùng thương vụ.
  // `sale_bonus_status_v1` dò cả đường phiếu cọc → hợp đồng.
  const saleQuery = useSaleBonusStatus(open ? contractId : null);
  const saleBonus = saleQuery.data;
  const salePaidElsewhere = !!saleBonus?.alreadyPaid && !existingSale;
  const followups = useContractCommissionFollowups({ contractId: contractId ?? undefined, enabled: open && !!contractId });
  // Lớp chặn thứ hai (máy chủ chặn trước): hợp đồng khách nhận của ca tự tìm không có hoa hồng môi giới hay thưởng
  // sale; ca nhờ sale lập hoa hồng môi giới từ hồ sơ trả phòng sau quyết toán, thưởng sale vẫn lập ở đây.
  const exitTermsQuery = useContractExitEarlyTerms(contractId ? { contractId } : null, open && !!contractId);
  const receivingTerms = receivingExitTerms(exitTermsQuery.data, contractId);
  const exitReason = receivingTerms?.early_reason;
  const exitCheckFailed = exitTermsQuery.isError && (exitTermsQuery.error as { code?: string } | null)?.code !== '42501';
  const [submitError,setSubmitError]=useState<string|null>(null);
  const [receipts,setReceipts]=useState<{id:string;code:string|null}[]>([]);
  const modalRef=useRef<HTMLDivElement>(null);
  const [managerErrors,setManagerErrors]=useState<Record<string,string>>({});
  const [createdKinds, setCreatedKinds] = useState<string[]>([]);
  const [localReplacement, setLocalReplacement] = useState<CommissionReplacement | null>(null);
  const replacement = localReplacement ?? (replacementRequestId && onlyKind ? { kind: onlyKind, requestId: replacementRequestId } : null);
  const activeKind = replacement?.kind ?? onlyKind;
  const [replacementLoaded, setReplacementLoaded] = useState<string | null>(null);
  const [observedRows, setObservedRows] = useState<ContractCommissionFollowup[]>();
  const [savedRequests, setSavedRequests] = useState<Partial<Record<CommissionKind, PreparedCommissionRequest>>>({});
  useEffect(() => { setObservedRows(undefined); }, [followups.data?.rows]);
  const rows = observedRows ?? followups.data?.rows;
  const brokerFollowup = rows?.find(row => row.kind === 'broker');
  const saleFollowup = rows?.find(row => row.kind === 'sale');
  const hasSavedIntent = (row: ContractCommissionFollowup | undefined) => !!row?.request_id && (!!row.can_retry || row.state === 'PROCESSING');
  const brokerSaved = !!savedRequests.broker || hasSavedIntent(brokerFollowup) && !matchesCommissionReplacement(brokerFollowup, replacement);
  const saleSaved = !!savedRequests.sale || hasSavedIntent(saleFollowup) && !matchesCommissionReplacement(saleFollowup, replacement);
  const resolved = (row: typeof brokerFollowup) => row?.state === 'VOUCHER_CREATED' || row?.state === 'NOT_APPLICABLE' || row?.state === 'SETTLED_BY_SUPPORT';
  const brokerDone = !!existingBroker || resolved(brokerFollowup) || createdKinds.includes('broker');
  const saleDone = !!existingSale || salePaidElsewhere || saleBonus?.settledBySupport || resolved(saleFollowup) || createdKinds.includes('sale');
  const brokerEditable = activeKind !== 'sale' && !exitReason && !brokerDone && !brokerSaved;
  const saleEditable = activeKind !== 'broker' && exitReason !== 'SELF_FOUND' && !saleDone && !saleSaved;
  /** Không còn loại nào lập được ở hộp này cho hợp đồng khách nhận. */
  const exitNoKindLeft = exitReason === 'SELF_FOUND' || (exitReason === 'SALE_ASSISTED' && activeKind === 'broker');
  /** Ca nhờ sale chỉ còn thưởng sale ở hộp này. */
  const effectiveKind = activeKind ?? (exitReason === 'SALE_ASSISTED' ? 'sale' : undefined);
  const checkingVouchers = vouchersQuery.isLoading || saleQuery.isLoading || followups.isLoading || exitTermsQuery.isLoading;
  const checkFailed = vouchersQuery.isError || saleQuery.isError || followups.isError;
  const canCreate = effectiveKind === 'broker' ? !!brokerFollowup?.can_manage : effectiveKind === 'sale' ? !!saleFollowup?.can_manage
    : !!brokerFollowup?.can_manage && !!saleFollowup?.can_manage;
  const supportRead = useContractRentSupport({ contractIds: contractId ? [contractId] : [], enabled: open && !!contractId && canCreate });
  const supportPlan = supportRead.data?.rows.find(row => row.contract_id === contractId);
  const supportUnavailable = open && canCreate && (supportRead.isLoading || supportRead.isError || !supportPlan);
  const statusSources = useRef({ vouchersQuery, saleQuery, followups });
  statusSources.current = { vouchersQuery, saleQuery, followups };
  useEffect(() => {
    if (open && contractId) {
      const sources = statusSources.current;
      void Promise.all([sources.vouchersQuery.refetch(), sources.saleQuery.refetch(), sources.followups.refetch()]);
    }
  }, [open, contractId, selectedOrganizationId]);

  // ---- Form state (no react-hook-form — lightweight modal) ----
  const [accountId, setAccountId] = useState<string>("");
  const [voucherDate, setVoucherDate] = useState<string>("");

  // Mục 2 — Đơn vị MG
  const [brokerAmount, setBrokerAmount] = useState<number>(0);
  const [brokerReason, setBrokerReason] = useState('');
  const [showReasonErrors, setShowReasonErrors] = useState(false);
  const [brokerName, setBrokerName] = useState<string>("");
  const [brokerAccountNumber, setBrokerAccountNumber] = useState<string>("");
  const [brokerBank, setBrokerBank] = useState<string>("");
  const [brokerRecipient, setBrokerRecipient] = useState<string>("");
  const [brokerAttachments, setBrokerAttachments] = useState<string[]>([]);
  const [brokerQl, setBrokerQl] = useState(false);
  const [brokerManagerId, setBrokerManagerId] = useState<string>("");
  const [brokerCashFor, setBrokerCashFor] = useState<string>("");

  // Mục 3 — Sale (optional). Sổ quỹ riêng: mặc định theo sổ quỹ chung (mục 1),
  // đổi được độc lập để chi thưởng nóng từ quỹ khác quỹ chi hoa hồng MG.
  const [saleAmount, setSaleAmount] = useState<number | "">("");
  const [saleReason, setSaleReason] = useState('');
  const [saleName, setSaleName] = useState<string>("");
  const [saleAccountNumber, setSaleAccountNumber] = useState<string>("");
  const [saleBank, setSaleBank] = useState<string>("");
  const [saleRecipient, setSaleRecipient] = useState<string>("");
  const [saleAccountId, setSaleAccountId] = useState<string>("");
  const [saleAttachments, setSaleAttachments] = useState<string[]>([]);
  const [saleQl, setSaleQl] = useState(false);
  const [saleManagerId, setSaleManagerId] = useState<string>("");
  const [saleCashFor, setSaleCashFor] = useState<string>("");

  /**
   * Gõ tên một nhân viên hưởng lương mà không tích QL ⇒ hỏi trả qua lương hay chi từ sổ quỹ (chủ chốt 22/12/2026):
   * bảng lương khớp theo tên nên khoản này vẫn vào lương người đó. `…CashFor` = đã chọn "Chi từ sổ quỹ" cho ĐÚNG
   * người đó; đổi tên sang người khác thì hỏi lại. Chưa tải được danh sách thì không chặn lập phiếu — hộp Duyệt hỏi.
   */
  const { data: payrollOrg } = useOrganizationOfBuilding(open ? prefill?.building_id : null);
  const { data: payrollOptions } = useCommissionManagerOptions(open ? payrollOrg : null);
  const brokerStaff = brokerQl ? null : payrollStaffByName(payrollOptions, brokerName, brokerRecipient);
  const saleStaff = saleQl ? null : payrollStaffByName(payrollOptions, saleName, saleRecipient);

  /**
   * Sổ quỹ mặc định = sổ CÙNG TÊN với toà nhà, chọn ngay trên danh sách dropdown
   * đang hiển thị.
   *
   * Trước 15/09/2026 việc này là một round-trip `accounts` chạy tuần tự sau
   * contracts bên trong prefill. Hai cái giá: prefill chậm gấp đôi (mà nó chạy
   * đúng lúc vừa tạo HĐ xong, giữa cơn bão refetch), và sổ nó chọn có thể KHÔNG
   * nằm trong dropdown này — dropdown lọc sổ DEMO còn truy vấn kia thì không —
   * nên ô sổ quỹ hiện trống mà không ai hiểu vì sao.
   */
  const defaultAccountId = useMemo(() => {
    const ten = prefill?.building_name?.trim().toLowerCase();
    if (!ten) return "";
    const khop = accounts.filter((a) => a.name?.trim().toLowerCase() === ten);
    return (khop.find((a) => a.is_default) ?? khop[0])?.id ?? "";
  }, [accounts, prefill?.building_name]);

  /**
   * Mồi form ĐÚNG MỘT LẦN cho mỗi hợp đồng.
   *
   * Bản cũ phụ thuộc identity của `prefill`, nên mỗi lần react-query trả về một
   * object mới — kể cả cùng dữ liệu y hệt — là toàn bộ ô người dùng đang gõ bị
   * đặt về rỗng. Đó chính là "form tự xoá" của bug 15/09/2026. Người dùng gõ tên
   * môi giới, hub realtime đánh thức prefill 1–2,5 giây sau, và cái họ vừa gõ
   * biến mất; số tiền còn "nhảy về" lúc rời ô vì CurrencyInput bỏ qua đồng bộ
   * khi đang focus.
   *
   * Neo theo `contract_id` thay vì theo object: refetch bao nhiêu lần cũng không
   * đụng tới thứ người dùng đã nhập. Đóng modal thì quên, để lần mở sau mồi lại.
   */
  const seededForContractId = useRef<string | null>(null);
  const seededAccountForContractId = useRef<string | null>(null);

  useEffect(() => {
    if (!open) {
      seededForContractId.current = null;
      seededAccountForContractId.current = null;
      return;
    }
    if (!prefill) return;
    if (seededForContractId.current === prefill.contract_id) return;
    seededForContractId.current = prefill.contract_id;
    setCreatedKinds([]);

    setVoucherDate(prefill.signed_date);

    if (prefill.matched_tier) {
      const amount =
        Math.round((prefill.rent_price * prefill.matched_tier.rate_percent) / 100) || 0;
      setBrokerAmount(amount);
    } else {
      setBrokerAmount(0);
    }

    setBrokerName("");
    setBrokerReason(''); setSaleReason(''); setShowReasonErrors(false);
    setBrokerAccountNumber("");
    setBrokerBank("");
    setBrokerRecipient("");
    setBrokerAttachments([]);
    setBrokerQl(false);
    setBrokerManagerId("");
    setBrokerCashFor("");
    setSaleAmount("");
    setSaleName("");
    setSaleAccountNumber("");
    setSaleBank("");
    setSaleRecipient("");
    setSaleAttachments([]);
    setSaleQl(false);
    setSaleManagerId("");
    setSaleCashFor("");
  }, [open, prefill]);

  /**
   * Sổ quỹ mồi riêng một nhịp: danh sách sổ là truy vấn KHÁC prefill nên có thể
   * về sau. Gộp chung effect trên thì lần seed duy nhất rơi vào lúc danh sách
   * còn rỗng và ô sổ quỹ ở lại trống mãi. Vẫn chỉ mồi một lần cho mỗi hợp đồng,
   * nên sổ người dùng tự chọn không bị đặt lại.
   */
  useEffect(() => {
    if (!open || !prefill || !defaultAccountId) return;
    if (seededAccountForContractId.current === prefill.contract_id) return;
    seededAccountForContractId.current = prefill.contract_id;
    setAccountId((cur) => (cur === "" ? defaultAccountId : cur));
    setSaleAccountId((cur) => (cur === "" ? defaultAccountId : cur));
  }, [open, prefill, defaultAccountId]);

  const tierLabel = useMemo(() => {
    if (!prefill?.matched_tier) return null;
    const t = prefill.matched_tier;
    const exact =
      prefill.months >= Number(t.min_months) &&
      prefill.months <= Number(t.max_months);
    return exact
      ? `${t.rate_percent}% tiền phòng (mốc ${t.min_months}-${t.max_months} tháng)`
      : `${t.rate_percent}% tiền phòng (vượt mốc, áp dụng mốc cao nhất ${t.min_months}-${t.max_months} tháng)`;
  }, [prefill]);

  const commissionPercent = prefill?.matched_tier?.rate_percent ?? null;

  const defaultBrokerAmount = prefill ? defaultCommissionAmount(prefill.rent_price, prefill.matched_tier?.rate_percent) : null;

  const { attachmentsBlocked, trackAttachment } = useAttachmentGuard();
  const [submitting, setSubmitting] = useState(false);
  const activeSubmission = useRef<symbol>();
  useEffect(() => {
    activeSubmission.current = undefined;
    setSubmitting(false);
    setSavedRequests({});
    setLocalReplacement(null); setReplacementLoaded(null);
    setObservedRows(undefined);
    setSubmitError(null); setReceipts([]); setManagerErrors({});
    return () => { activeSubmission.current = undefined; };
  }, [open, contractId, selectedOrganizationId]);

  // A replacement is an explicit new request with fresh contract/config facts.
  // Never turn a transport failure into an automatic retry or erase its old request.
  const replacementSources = useRef({ refetchPrefill, followups });
  replacementSources.current = { refetchPrefill, followups };
  useEffect(() => {
    if (!open || !replacement || !contractId) return;
    let current = true;
    const request = replacement;
    setReplacementLoaded(null); setSubmitError(null);
    void Promise.all([replacementSources.current.refetchPrefill(), replacementSources.current.followups.refetch()]).then(([facts, fresh]) => {
      if (!current) return;
      const row = fresh.data?.rows.find(item => item.kind === request.kind);
      if (facts.isError || !facts.data || facts.data.contract_id !== contractId || fresh.isError || !row?.can_manage || !matchesCommissionReplacement(row, request))
        throw new Error('Yêu cầu cũ hoặc cấu hình đã thay đổi. Đóng form và đối chiếu lại trước khi lập yêu cầu mới.');
      setObservedRows(fresh.data?.rows);
      setBrokerAmount(defaultCommissionAmount(facts.data.rent_price, facts.data.matched_tier?.rate_percent) ?? 0);
      setSaleAmount(''); setBrokerReason(''); setSaleReason(''); setShowReasonErrors(false);
      setVoucherDate(facts.data.signed_date);
      setReplacementLoaded(request.requestId);
    }).catch(cause => { if (current) setSubmitError(voucherFailureMessage(cause, 'đối chiếu yêu cầu cần lập lại')); });
    return () => { current = false; };
  }, [open, contractId, replacement?.kind, replacement?.requestId]);

  const startReplacement = (row: ContractCommissionFollowup) => {
    if (!row.request_id || !row.can_manage || !['FAILED', 'UNKNOWN'].includes(row.state) || submitting) return;
    setSavedRequests(current => { const next = { ...current }; delete next[row.kind]; return next; });
    setLocalReplacement({ kind: row.kind, requestId: row.request_id });
  };

  const handleSubmit = async () => {
    if (!validateInputDrafts(modalRef.current)) return;
    if (!prefill) return;
    if (attachmentsBlocked || submitting || activeSubmission.current) return;
    if (checkingVouchers || checkFailed || !canCreate || supportUnavailable || supportPlan?.kind === 'V2') return;
    if (replacement && replacementLoaded !== replacement.requestId) return;

    const saleAmt = typeof saleAmount === "number" ? saleAmount : 0;
    // Loại đã có phiếu sống → skip (RPC + unique index vẫn chặn nếu lách)
    let willCreateBroker = brokerEditable && brokerAmount > 0;
    let willCreateSale = saleEditable && saleAmt > 0;

    if (!willCreateBroker && !willCreateSale) {
      if (existingBroker || existingSale || salePaidElsewhere) {
        toast.info(
          "HĐ này đã có phiếu hoa hồng. Kiểm tra tại Thu chi trước khi xử lý tiếp."
        );
      } else {
        toast.info("Chưa chọn số tiền để tạo phiếu.");
      }
      onOpenChange(false);
      return;
    }

    if ((willCreateBroker && brokerQl && !brokerManagerId) || (willCreateSale && saleQl && !saleManagerId)) {
      const errors:Record<string,string>={};
      if(willCreateBroker&&brokerQl&&!brokerManagerId)errors['hh-broker-recipient']='Chọn quản lý nhận hoa hồng.';
      if(willCreateSale&&saleQl&&!saleManagerId)errors['hh-sale-recipient']='Chọn quản lý nhận hoa hồng.';
      setManagerErrors(errors);void focusFirstError(errors,{root:modalRef.current});
      return;
    }

    const routeErrors: Record<string, string> = {};
    if (willCreateBroker && brokerStaff && brokerCashFor !== brokerStaff.staffId) routeErrors['hh-broker-route'] = COMMISSION_PAY_ROUTE_REQUIRED;
    if (willCreateSale && saleStaff && saleCashFor !== saleStaff.staffId) routeErrors['hh-sale-route'] = COMMISSION_PAY_ROUTE_REQUIRED;
    if (Object.keys(routeErrors).length) {
      setManagerErrors(routeErrors); void focusFirstError(routeErrors, { root: modalRef.current });
      return;
    }

    const reasonErrors: Record<string, string> = {};
    if (willCreateBroker && (replacement?.kind === 'broker' || commissionNeedsReason(brokerAmount, defaultBrokerAmount)) && !commissionReasonValid(brokerReason))
      reasonErrors['commission-reason-broker'] = 'Nhập lý do điều chỉnh hoa hồng từ 8 đến 2000 ký tự.';
    if (willCreateSale && !commissionReasonValid(saleReason))
      reasonErrors['commission-reason-sale'] = 'Nhập lý do thưởng Sale từ 8 đến 2000 ký tự.';
    if (Object.keys(reasonErrors).length) {
      setShowReasonErrors(true); void focusFirstError(reasonErrors, { root: modalRef.current }); return;
    }

    setSubmitting(true);
    const submission = Symbol('commission submission');
    activeSubmission.current = submission;
    let created = 0;
    setSubmitError(null);
    try {
      const [liveVouchers, liveSale, liveFollowups] = await Promise.all([
        vouchersQuery.refetch(), saleQuery.refetch(), followups.refetch(),
      ]);
      if (liveVouchers.isError || liveSale.isError || liveFollowups.isError || !liveFollowups.data || !liveVouchers.data) {
        throw new Error('Chưa đối chiếu được trạng thái hiện tại. Hãy tải lại trước khi tạo phiếu.');
      }
      if (activeSubmission.current !== submission) return;
      const liveRows = liveFollowups.data.rows;
      setObservedRows(liveRows);
      const liveBroker = liveRows.find(row => row.kind === 'broker');
      const liveSaleRow = liveRows.find(row => row.kind === 'sale');
      if ((willCreateBroker && !liveBroker) || (willCreateSale && !liveSaleRow))
        throw new Error('Chưa đọc đủ trạng thái hoa hồng của hợp đồng. Hãy đối chiếu lại trước khi tạo.');
      if (replacement && !matchesCommissionReplacement(replacement.kind === 'broker' ? liveBroker : liveSaleRow, replacement))
        throw new Error('Yêu cầu cần lập lại đã thay đổi. Đối chiếu yêu cầu mới nhất trước khi tiếp tục.');
      if ((willCreateBroker && hasSavedIntent(liveBroker) && !matchesCommissionReplacement(liveBroker, replacement)) || (willCreateSale && hasSavedIntent(liveSaleRow) && !matchesCommissionReplacement(liveSaleRow, replacement))) {
        throw new Error('Yêu cầu đã được lưu ở lần xử lý khác. Dữ liệu đang nhập chưa được gửi; hãy dùng Tạo lại cho yêu cầu đã lưu.');
      }
      willCreateBroker = willCreateBroker && !!liveBroker?.can_manage && !resolved(liveBroker)
        && !liveVouchers.data.some(v => v.commission_kind === 'broker');
      willCreateSale = willCreateSale && !!liveSaleRow?.can_manage && !resolved(liveSaleRow)
        && !liveSale.data?.alreadyPaid && !liveVouchers.data.some(v => v.commission_kind === 'sale');
      if (!willCreateBroker && !willCreateSale) {
        toast.info('Trạng thái đã thay đổi hoặc đã có phiếu. Hãy đối chiếu lại trên hợp đồng.');
        if (activeSubmission.current === submission) onOpenChange(false);
        return;
      }
      const common = { contract_id: prefill.contract_id, contract_number: prefill.contract_number,
        building_id: prefill.building_id, room_id: prefill.room_id, tenant_id: prefill.tenant_id, voucher_date: voucherDate };
      const selected: CreateCommissionVoucherInput[] = [];
      if (willCreateBroker) selected.push({ ...common, kind: 'broker', account_id: accountId || null, amount: brokerAmount,
        payer_name: brokerName || null, recipient_name: brokerRecipient || null, recipient_bank: brokerBank || null,
        recipient_account_number: brokerAccountNumber || null, attachments: brokerAttachments, manager_id: brokerQl ? brokerManagerId : null,
        commission_reason: replacement?.kind === 'broker' || commissionNeedsReason(brokerAmount, defaultBrokerAmount) ? brokerReason.trim() : null,
        item_description: commissionItemDescription({ amount: brokerAmount, rentPrice: prefill.rent_price, months: prefill.months, ratePercent: prefill.matched_tier?.rate_percent }) });
      if (willCreateSale) selected.push({ ...common, kind: 'sale', account_id: saleAccountId || null, amount: saleAmt,
        payer_name: saleName || null, recipient_name: saleRecipient || null, recipient_bank: saleBank || null,
        recipient_account_number: saleAccountNumber || null, attachments: saleAttachments, manager_id: saleQl ? saleManagerId : null,
        commission_reason: saleReason.trim(),
        item_description: `Thưởng nóng Sale ${formatVND(saleAmt)}; HĐ ${prefill.months} tháng` });
      // Prepare only newly entered kinds. From this point the accepted intent
      // is immutable and hidden form values cannot affect execute/retry.
      const prepared = await prepareVouchers.mutateAsync(selected);
      if (activeSubmission.current !== submission) return;
      setSavedRequests(current => ({ ...current, ...Object.fromEntries(prepared.map(request => [request.kind, request])) }));
      if (selected.some(input => !prepared.some(request => request.kind === input.kind && request.contract_id === input.contract_id)))
        throw new Error('Chưa xác nhận đầy đủ yêu cầu tạo phiếu; chưa gửi tạo phiếu chi.');
      // Sequential execution preserves the canonical voucher-code trigger order.
      for (const input of selected) {
        const request = prepared.find(request => request.kind === input.kind)!;
        const v = await createVoucher.mutateAsync(request);
        if (!v?.id) throw new TypeError('Chưa xác nhận mã phiếu vừa tạo.');
        if(activeSubmission.current===submission)setReceipts(current=>current.some(item=>item.id===v.id)?current:[...current,{id:v.id!,code:v.code}]);
        if (v.status === 'ALREADY_EXISTS') toast.info(`Đã có phiếu${v.code ? ` ${v.code}` : ''}.`); else created++;
        if (activeSubmission.current === submission) setCreatedKinds(kinds => [...kinds, input.kind]);
      }

      if (created) toast.success(
        `Đã tạo ${created} phiếu hoa hồng / thưởng Sale cho HĐ ${
          prefill.contract_number ?? ""
        }`
      );
      if (activeSubmission.current === submission) onOpenChange(false);
    } catch (error) {
      const refreshed = await followups.refetch();
      if (activeSubmission.current === submission && !refreshed.isError && refreshed.data) setObservedRows(refreshed.data.rows);
      if(activeSubmission.current===submission){
        const message=`${created?`Đã tạo ${created} phiếu. `:''}${voucherFailureMessage(error,'tạo phiếu hoa hồng/thưởng Sale')} Giữ các phiếu đã tạo; đối chiếu rồi dùng Tạo lại cho đúng yêu cầu đã lưu.`;
        setSubmitError(message);toast.error(message);
      }
    } finally {
      if (activeSubmission.current === submission) {
        activeSubmission.current = undefined;
        setSubmitting(false);
      }
    }
  };

  const handleRetry = async (row: ContractCommissionFollowup) => {
    if (!contractId || !row.request_id || submitting || activeSubmission.current) return;
    setSubmitError(null);
    const submission = Symbol('saved commission retry');
    activeSubmission.current = submission;
    setSubmitting(true);
    try {
      const fresh = await followups.refetch();
      if (activeSubmission.current !== submission) return;
      if (fresh.isError || !fresh.data) throw new Error('Chưa đối chiếu được yêu cầu đã lưu. Hãy thử tải lại.');
      setObservedRows(fresh.data.rows);
      const live = fresh.data.rows.find(item => item.kind === row.kind);
      if (!live?.can_retry || !live.can_manage || live.request_id !== row.request_id || !['FAILED', 'UNKNOWN'].includes(live.state))
        throw new Error('Trạng thái yêu cầu đã thay đổi. Hãy đối chiếu lại trước khi Tạo lại.');
      const result = await createVoucher.mutateAsync({ contract_id: contractId, kind: row.kind, request_id: row.request_id });
      if (activeSubmission.current === submission) setCreatedKinds(kinds => [...kinds, row.kind]);
      if (result.status === 'ALREADY_EXISTS') toast.info('Đã có phiếu; đối chiếu tại Thu chi.');
      else toast.success(result.status === 'SETTLED_BY_SUPPORT' ? 'Đã xử lý bằng hỗ trợ tiền thuê; không tạo phiếu chi 0.' : 'Đã tạo phiếu theo yêu cầu đã lưu.');
    } catch (error) {
      if(activeSubmission.current===submission){
        const message=voucherFailureMessage(error,'tạo lại phiếu theo yêu cầu đã lưu');
        setSubmitError(message);toast.error(message);
      }
    } finally {
      const fresh = await followups.refetch();
      if (activeSubmission.current === submission) {
        if (!fresh.isError && fresh.data) setObservedRows(fresh.data.rows);
        activeSubmission.current = undefined;
        setSubmitting(false);
      }
    }
  };

  const isPending = submitting || createVoucher.isPending || prepareVouchers.isPending;
  const savedNotice = (kind: CommissionKind, row: ContractCommissionFollowup | undefined) => (
    <div className="rounded-md border bg-muted/40 p-3 space-y-2 text-sm">
      <p>Yêu cầu đã được lưu. Tạo lại dùng đúng nội dung đã lưu, gồm lựa chọn quản lý trả qua lương nếu có.</p>
      {row?.attempted_amount != null && <p>Số tiền đã ghi nhận: {formatVND(row.attempted_amount)}</p>}
      <CommissionRequestEvidence row={row} />
      {row?.last_reason && <p>{safeCommissionReason(row.last_reason)}</p>}
      {row?.can_manage && row.request_id && ['FAILED', 'UNKNOWN'].includes(row.state) && <Button type="button" variant="outline" disabled={isPending} onClick={() => startReplacement(row)}>Lập lại yêu cầu {kind === 'broker' ? 'hoa hồng môi giới' : 'thưởng Sale'}</Button>}
      {row?.can_retry && row.request_id && ['FAILED', 'UNKNOWN'].includes(row.state)
        ? <Button type="button" variant="outline" disabled={isPending} onClick={() => void handleRetry(row)}>
          Tạo lại {kind === 'broker' ? 'hoa hồng môi giới' : 'thưởng Sale'}
        </Button>
        : <><p>Đang đối chiếu yêu cầu đã lưu; kiểm tra trạng thái trước khi xử lý tiếp.</p>
          <Button type="button" variant="outline" disabled={isPending} onClick={async () => {
            const fresh = await followups.refetch();
            if (!fresh.isError && fresh.data) setObservedRows(fresh.data.rows);
          }}>Đối chiếu lại yêu cầu</Button></>}
    </div>
  );

  if (open && canCreate && prefill && !checkingVouchers && !checkFailed && !exitNoKindLeft && (supportUnavailable || supportPlan?.kind === 'V2')) return (
    <Dialog open={open} onOpenChange={onOpenChange}><DialogContent className="max-w-3xl max-h-[90vh] overflow-auto p-0">
      <DialogHeader className="px-6 pt-6"><DialogTitle>Tạo phiếu hoa hồng và hỗ trợ tiền thuê</DialogTitle>
        <DialogDescription>Đối chiếu toàn bộ cam kết, nguồn chi và thực nhận trước khi lưu yêu cầu.</DialogDescription></DialogHeader>
      {receivingTerms?.early_reason === 'SALE_ASSISTED' && <div className="px-6"><ExitReceivingNotice>{saleAssistedBrokerNotice(receivingTerms)}</ExitReceivingNotice></div>}
      {exitCheckFailed && <p role="status" className="px-6 text-xs text-muted-foreground">{EXIT_CHECK_FAILED}</p>}
      {supportUnavailable ? <div className="px-6 text-sm space-y-2">{supportRead.isLoading
        // Chờ đọc lịch hỗ trợ: khối xám (chủ chốt 02/10/2026); quá 8 giây tự có "Mạng đang chậm" + Thử lại.
        ? <LoadingState label="lịch hỗ trợ" rows={3} onRetry={() => void supportRead.refetch()} />
        : <><p role="alert">Chưa đọc được lịch hỗ trợ; tải lại trước khi lập phiếu.</p>
          <Button variant="outline" onClick={() => void supportRead.refetch()}>Tải lại lịch hỗ trợ</Button></>}</div>
        : replacement && replacementLoaded !== replacement.requestId ? <div className="p-6 text-sm" role="status">{submitError || 'Đang đối chiếu yêu cầu cũ và cấu hình hiện tại…'}</div>
        : supportPlan && selectedOrganizationId && contractId && <RentSupportPayoutForm key={`${selectedOrganizationId}:${contractId}:${replacement?.requestId ?? ''}`} organizationId={selectedOrganizationId} contractId={contractId}
          plan={supportPlan} prefill={prefill} rows={rows ?? []} refetchRows={followups.refetch} onlyKind={effectiveKind} userId={authUser?.id} replacement={replacement} onReplaceRequest={startReplacement} />}
      <DialogFooter className="px-6 pb-6"><Button variant="outline" onClick={() => onOpenChange(false)}>Để xử lý sau</Button></DialogFooter>
    </DialogContent></Dialog>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent ref={modalRef} className="max-w-3xl max-h-[90vh] p-0">
        {submitError&&<p role="alert" className="px-6 pt-3 text-sm text-destructive">{submitError}</p>}
        {receipts.map(receipt=><a key={receipt.id} className="px-6 text-sm underline" href={`/income-expense/voucher/${receipt.id}`}>Mở phiếu {receipt.code||receipt.id}</a>)}
        <DialogHeader className="px-6 pt-6 pb-2">
          <DialogTitle className="text-green-700 uppercase">
            Tạo phiếu chi hoa hồng
          </DialogTitle>
          <DialogDescription>
            Hợp đồng đã được tạo. Vui lòng xác nhận thông tin chi hoa hồng cho
            đơn vị môi giới và (nếu có) thưởng nóng Sale.
          </DialogDescription>
        </DialogHeader>

        <ScrollArea className="max-h-[calc(90vh-180px)] px-6 pb-2">
          {prefillFailed ? (
            /* Lỗi phải NHÌN THẤY được và phải có đường ra. Bản cũ nuốt lỗi rồi
               hiện mãi dòng "Đang tải..." — người dùng không biết chuyện gì, chờ
               bao lâu cũng vậy, và nút Tạo phiếu disable vĩnh viễn. */
            <div className="py-8 text-center text-sm space-y-3">
              <p className="text-destructive">
                Không tải được thông tin hợp đồng.
              </p>
              <p className="text-muted-foreground">
                Tải lại thông tin hợp đồng trước khi lập phiếu; dữ liệu đang nhập vẫn được giữ.
              </p>
              <Button type="button" variant="outline" onClick={() => void refetchPrefill()}>
                Tải lại
              </Button>
            </div>
          ) : !prefill ? (
            // Chờ thông tin hợp đồng: khối xám dạng bảng chi tiết (chủ chốt 02/10/2026).
            <LoadingState label="thông tin hợp đồng" variant="detail" rows={5} className="py-4" />
          ) : exitNoKindLeft && receivingTerms && !checkingVouchers ? <div className="py-4 space-y-3">
            <ExitReceivingNotice>{exitReason === 'SELF_FOUND' ? SELF_FOUND_COMMISSION_NOTICE : saleAssistedBrokerNotice(receivingTerms)}</ExitReceivingNotice>
            {existingBroker && <ExistingVoucherBanner voucher={existingBroker} label="hoa hồng môi giới" />}
            {existingSale && <ExistingVoucherBanner voucher={existingSale} label="thưởng nóng Sale" />}
          </div> : checkingVouchers || checkFailed || !canCreate ? <div className="p-6 text-sm space-y-2">
            {checkingVouchers ? <LoadingState label="phiếu hiện có để đối chiếu" rows={3} /> : checkFailed ? <>
              <p role="alert">Chưa đối chiếu được phiếu hiện có. Hãy tải lại trước khi tạo để tránh trùng phiếu.</p>
              <Button variant="outline" onClick={() => { void vouchersQuery.refetch(); void saleQuery.refetch(); void followups.refetch(); }}>Đối chiếu lại</Button>
            </> : <p>Bạn chưa có quyền xử lý hoa hồng của hợp đồng này.</p>}
          </div> : (
            <div className="space-y-6 pb-2">
              {checkingVouchers ? <LoadingState label="phiếu hiện có để đối chiếu" rows={2} />
                : checkFailed ? <div role="alert" className="text-sm text-destructive space-y-2">
                  <p>Chưa đối chiếu được phiếu hiện có. Hãy tải lại trước khi tạo để tránh trùng phiếu.</p>
                  <Button variant="outline" onClick={() => { void vouchersQuery.refetch(); void saleQuery.refetch(); void followups.refetch(); }}>Đối chiếu lại</Button>
                </div> : !canCreate ? <p role="alert" className="text-sm text-muted-foreground">Bạn chưa có quyền xử lý hoa hồng của hợp đồng này.</p> : null}
              {exitCheckFailed && <p role="status" className="text-xs text-muted-foreground">{EXIT_CHECK_FAILED}</p>}
              {/* Metadata HĐ (owner decision 2026-07-23): Phòng/Tòa, thời hạn
                  HĐ, giá phòng, % hoa hồng — read-only, không đổi logic tạo. */}
              {replacement && <div className="rounded border border-amber-200 p-3 text-sm space-y-2"><p>Đang lập yêu cầu mới thay cho lần chưa hoàn tất. Nhập lý do lập lại; lịch sử yêu cầu cũ được giữ nguyên.</p>
                <CommissionRequestEvidence row={replacement.kind === 'broker' ? brokerFollowup : saleFollowup} />
              </div>}
              <div className="rounded-md border bg-muted/40 px-3 py-2.5 text-sm grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1">
                <div className="flex justify-between gap-3">
                  <span className="text-muted-foreground">Phòng / Tòa</span>
                  <span className="font-medium text-right">
                    {prefill.room_name ?? "—"} / {prefill.building_name || "—"}
                  </span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-muted-foreground">
                    Ngày bắt đầu – kết thúc HĐ
                  </span>
                  <span className="font-medium text-right">
                    {formatDateVN(prefill.start_date)} –{" "}
                    {formatDateVN(prefill.end_date)}
                  </span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-muted-foreground">Giá phòng</span>
                  <span className="font-medium text-right">
                    {formatVND(prefill.rent_price)}
                  </span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-muted-foreground">
                    Tỷ lệ cấu hình hoa hồng
                  </span>
                  <span className="font-medium text-right">
                    {commissionPercent != null
                      ? `${(
                          Math.round(commissionPercent * 100) / 100
                        ).toLocaleString("vi-VN")}%`
                      : "—"}
                  </span>
                </div>
              </div>

              {/* Mục 1: Thông tin chung */}
              <div className="space-y-3">
                <h3 className="font-medium">1. THÔNG TIN CHUNG</h3>
                <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
                  <div className="space-y-1">
                    <Label className="text-xs">Tòa nhà</Label>
                    <Input value={prefill.building_name} disabled />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Phòng</Label>
                    <Input value={prefill.room_name ?? ""} disabled />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Mã hợp đồng</Label>
                    <Input value={prefill.contract_number ?? ""} disabled />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Khách hàng</Label>
                    <Input value={prefill.tenant_name ?? ""} disabled />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Số tháng HĐ</Label>
                    <Input
                      value={`${prefill.months} tháng${
                        tierLabel ? ` — ${tierLabel}` : " — không khớp mốc"
                      }`}
                      disabled
                    />
                  </div>
                  {(brokerEditable || saleEditable) && <div className="space-y-1">
                    <Label className="text-xs">Ngày phiếu (khoản nhập mới)</Label>
                    <DateInput
                      value={voucherDate}
                      onChange={setVoucherDate}
                    />
                  </div>}
                  {brokerEditable && <div className="space-y-1 md:col-span-2">
                    <Label className="text-xs">Sổ quỹ (chi hoa hồng MG)</Label>
                    <Select
                      value={accountId}
                      onValueChange={(v) => setAccountId(v)}
                    >
                      <SelectTrigger>
                        <SelectValue placeholder="Chọn sổ quỹ..." />
                      </SelectTrigger>
                      <SelectContent>
                        {accounts.map((a) => (
                          <SelectItem key={a.id} value={a.id}>
                            {a.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {defaultAccountId && (
                      <p className="text-xs text-muted-foreground">
                        Mặc định: sổ quỹ cùng tên với tòa nhà.
                      </p>
                    )}
                  </div>}
                </div>
              </div>

              <Separator />

              {/* Mục 2: Đơn vị MG */}
              {activeKind !== 'sale' && <div className="space-y-3">
                <h3 className="font-medium">2. ĐƠN VỊ MÔI GIỚI</h3>
                {existingBroker ? (
                  <ExistingVoucherBanner
                    voucher={existingBroker}
                    label="hoa hồng môi giới"
                  />
                ) : receivingTerms?.early_reason === 'SALE_ASSISTED' ? <ExitReceivingNotice>{saleAssistedBrokerNotice(receivingTerms)}</ExitReceivingNotice>
                : brokerDone ? <p className="text-sm text-muted-foreground">{brokerFollowup?.state === 'NOT_APPLICABLE' ? 'Đã ghi nhận không phát sinh hoa hồng môi giới. Có thể mở lại tại phần theo dõi trên hợp đồng.' : 'Đã có phiếu hoa hồng môi giới; đối chiếu tại Thu chi.'}</p> : brokerSaved ? savedNotice('broker', brokerFollowup) : (
                <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
                  <div className="space-y-1">
                    <Label className="text-xs">Số tiền hoa hồng *</Label>
                    <CurrencyInput
                      aria-label="Số tiền hoa hồng"
                      value={brokerAmount}
                      onChange={(v) => setBrokerAmount(v || 0)}
                    />
                    {brokerAmount > 0 && (
                      <p className="text-xs text-muted-foreground">
                        ≈ {formatVND(brokerAmount)}
                      </p>
                    )}
                  </div>
                  <CommissionAmountReview kind="broker" amount={brokerAmount} defaultAmount={defaultBrokerAmount}
                    reason={brokerReason} onReason={setBrokerReason} showError={showReasonErrors} requireReason={replacement?.kind === 'broker'} />
                  <div className="space-y-1">
                    <Label className="text-xs">Tên đơn vị MG</Label>
                    <Input
                      value={brokerName}
                      onChange={(e) => setBrokerName(e.target.value)}
                      placeholder="Tên công ty / cá nhân môi giới"
                    />
                  </div>
                  <QlRecipientField
                    idPrefix="hh-broker"
                    error={managerErrors["hh-broker-recipient"]}
                    buildingId={prefill.building_id}
                    ql={brokerQl}
                    onQl={(v) => {
                      setBrokerQl(v);
                      if (!v) setBrokerManagerId("");
                    }}
                    managerId={brokerManagerId}
                    onManager={(m) => {
                      setBrokerManagerId(m.staffId);setManagerErrors(current=>({...current,"hh-broker-recipient":""}));
                      setBrokerRecipient(m.displayName);
                      setBrokerName((cur) => cur || m.alias || m.displayName);
                    }}
                    recipient={brokerRecipient}
                    onRecipient={setBrokerRecipient}
                  />
                  {brokerStaff && (
                    <CommissionPayRouteField
                      name="hh-broker-route"
                      className="col-span-2 md:col-span-3"
                      staffName={brokerStaff.displayName}
                      value={brokerCashFor === brokerStaff.staffId ? "CASHBOOK" : null}
                      error={managerErrors["hh-broker-route"]}
                      onChange={(route) => {
                        setManagerErrors((current) => ({ ...current, "hh-broker-route": "" }));
                        if (route === "CASHBOOK") { setBrokerCashFor(brokerStaff.staffId); return; }
                        setBrokerCashFor("");
                        setBrokerQl(true);
                        setBrokerManagerId(brokerStaff.staffId);
                        setBrokerRecipient(brokerStaff.displayName);
                      }}
                    />
                  )}
                  {brokerQl && <QlNote />}
                  <div className="space-y-1">
                    <Label className="text-xs">Số tài khoản</Label>
                    <Input
                      value={brokerAccountNumber}
                      onChange={(e) => setBrokerAccountNumber(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1 md:col-span-2">
                    <Label className="text-xs">Ngân hàng</Label>
                    <BankSelect
                      value={brokerBank}
                      onChange={setBrokerBank}
                      className="h-10"
                    />
                  </div>
                  {authUser?.id && (
                    <div className="space-y-1 col-span-2 md:col-span-3">
                      <Label className="text-xs">
                        Ảnh chứng từ hoa hồng MG
                      </Label>
                      <AttachmentUpload
                        onPendingChange={trackAttachment}
                        attachments={brokerAttachments}
                        onChange={setBrokerAttachments}
                        userId={authUser.id}
                      />
                    </div>
                  )}
                </div>
                )}
              </div>}

              <Separator />

              {/* Mục 3: Sale optional */}
              {activeKind !== 'broker' && <div className="space-y-3">
                <h3 className="font-medium">
                  3. THƯỞNG NÓNG SALE{" "}
                  <span className="text-xs text-muted-foreground font-normal">
                    (tuỳ chọn — chỉ tạo phiếu khi có số tiền)
                  </span>
                </h3>
                {existingSale ? (
                  <ExistingVoucherBanner
                    voucher={existingSale}
                    label="thưởng nóng Sale"
                  />
                ) : salePaidElsewhere ? (
                  /* Đã thưởng từ PHIẾU CỌC — tô xám, nói rõ bao nhiêu và khi nào. */
                  <div className="rounded-md border bg-muted/50 p-3 text-sm space-y-1">
                    <div className="font-medium text-muted-foreground">
                      Hợp đồng này đã có phiếu thưởng Sale từ phiếu cọc
                    </div>
                    <p className="text-muted-foreground">{saleBonus?.code ? `Phiếu ${saleBonus.code}. ` : ''}Đã có phiếu không đồng nghĩa đã thanh toán.</p>
                    {saleBonus?.status === "UNAPPROVED" && (
                      <p className="text-xs text-amber-600 dark:text-amber-400">
                        Phiếu đó đang chờ duyệt.
                      </p>
                    )}
                  </div>
                ) : saleDone ? <p className="text-sm text-muted-foreground">{saleFollowup?.state === 'NOT_APPLICABLE' ? 'Đã ghi nhận không phát sinh thưởng Sale. Có thể mở lại tại phần theo dõi trên hợp đồng.' : 'Đã có phiếu thưởng Sale; đối chiếu tại Thu chi.'}</p> : saleSaved ? savedNotice('sale', saleFollowup) : (
                <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
                  <div className="space-y-1">
                    <Label className="text-xs">Số tiền thưởng</Label>
                    <CurrencyInput
                      value={typeof saleAmount === "number" ? saleAmount : null}
                      onChange={(v) => setSaleAmount(v === 0 ? "" : v)}
                      placeholder="Để trống nếu không có"
                    />
                    {typeof saleAmount === "number" && saleAmount > 0 && (
                      <p className="text-xs text-muted-foreground">
                        ≈ {formatVND(saleAmount)}
                      </p>
                    )}
                  </div>
                  <CommissionAmountReview kind="sale" amount={typeof saleAmount === 'number' ? saleAmount : 0} defaultAmount={null}
                    reason={saleReason} onReason={setSaleReason} showError={showReasonErrors} requireReason={replacement?.kind === 'sale'} />
                  <div className="space-y-1">
                    <Label className="text-xs">Tên Sale</Label>
                    <Input
                      value={saleName}
                      onChange={(e) => setSaleName(e.target.value)}
                    />
                  </div>
                  <QlRecipientField
                    idPrefix="hh-sale"
                    error={managerErrors["hh-sale-recipient"]}
                    buildingId={prefill.building_id}
                    ql={saleQl}
                    onQl={(v) => {
                      setSaleQl(v);
                      if (!v) setSaleManagerId("");
                    }}
                    managerId={saleManagerId}
                    onManager={(m) => {
                      setSaleManagerId(m.staffId);setManagerErrors(current=>({...current,"hh-sale-recipient":""}));
                      setSaleRecipient(m.displayName);
                      setSaleName((cur) => cur || m.alias || m.displayName);
                    }}
                    recipient={saleRecipient}
                    onRecipient={setSaleRecipient}
                  />
                  {saleStaff && (
                    <CommissionPayRouteField
                      name="hh-sale-route"
                      className="col-span-2 md:col-span-3"
                      staffName={saleStaff.displayName}
                      value={saleCashFor === saleStaff.staffId ? "CASHBOOK" : null}
                      error={managerErrors["hh-sale-route"]}
                      onChange={(route) => {
                        setManagerErrors((current) => ({ ...current, "hh-sale-route": "" }));
                        if (route === "CASHBOOK") { setSaleCashFor(saleStaff.staffId); return; }
                        setSaleCashFor("");
                        setSaleQl(true);
                        setSaleManagerId(saleStaff.staffId);
                        setSaleRecipient(saleStaff.displayName);
                      }}
                    />
                  )}
                  {saleQl && <QlNote />}
                  <div className="space-y-1">
                    <Label className="text-xs">Số tài khoản</Label>
                    <Input
                      value={saleAccountNumber}
                      onChange={(e) => setSaleAccountNumber(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1 md:col-span-2">
                    <Label className="text-xs">Ngân hàng</Label>
                    <BankSelect
                      value={saleBank}
                      onChange={setSaleBank}
                      className="h-10"
                    />
                  </div>
                  <div className="space-y-1 col-span-2 md:col-span-2">
                    <Label className="text-xs">Sổ quỹ chi thưởng nóng</Label>
                    <Select
                      value={saleAccountId}
                      onValueChange={(v) => setSaleAccountId(v)}
                    >
                      <SelectTrigger>
                        <SelectValue placeholder="Chọn sổ quỹ..." />
                      </SelectTrigger>
                      <SelectContent>
                        {accounts.map((a) => (
                          <SelectItem key={a.id} value={a.id}>
                            {a.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <p className="text-xs text-muted-foreground">
                      Riêng cho thưởng nóng — mặc định theo sổ quỹ cùng tên tòa nhà.
                    </p>
                  </div>
                  {authUser?.id && (
                    <div className="space-y-1 col-span-2 md:col-span-3">
                      <Label className="text-xs">
                        Ảnh chứng từ thưởng nóng
                      </Label>
                      <AttachmentUpload
                        onPendingChange={trackAttachment}
                        attachments={saleAttachments}
                        onChange={setSaleAttachments}
                        userId={authUser.id}
                      />
                    </div>
                  )}
                </div>
                )}
              </div>}
            </div>
          )}
        </ScrollArea>

        <DialogFooter className="px-6 pb-6 pt-2 gap-2">
          {/* Đường ra LUÔN mở. Phiếu hoa hồng là bước tuỳ chọn sau khi hợp đồng
              đã tạo xong; khoá nút này lại là nhốt người dùng trong một hộp thoại
              vì một truy vấn phụ hỏng. Bấm giữa lúc đang tạo phiếu cũng không mất
              gì: mutation vẫn chạy tới nơi và tự báo kết quả bằng toast. */}
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
          >
            Để xử lý sau
          </Button>
          <Button
            type="button"
            className="bg-green-600 hover:bg-green-700"
            onClick={handleSubmit}
            disabled={
              attachmentsBlocked || isPending || !prefill || checkingVouchers || checkFailed || !canCreate || supportUnavailable || (replacement != null && replacementLoaded !== replacement.requestId) || (!brokerEditable && !saleEditable)
            }
          >
            {isPending
              ? "Đang tạo..."
              : brokerDone && saleDone
              ? "Đã xử lý cả hai khoản"
              : "Tạo phiếu chi"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
