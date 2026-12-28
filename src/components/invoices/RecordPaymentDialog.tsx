import { canRoundContract, contractSnapshot, contractTender, depositDue as contractDeposit, totalDue, type ContractDebt } from '@/lib/contractCollection';
import { contractDuplicate } from '@/lib/contractCollectionRpc';
import { ContractAllocation } from './ContractAllocation';
import { RecoveredPicker } from '@/components/PhotoRecovery';
import { useCollectionQuestion } from '@/hooks/useCollectionQuestion';
import { focusFirstError } from '@/lib/formErrors';
import { collectionFailureMessage } from '@/lib/collectionFeedback';
import { PriorCollectionSettledError } from '@/lib/pendingCollection';
import { NotSentError } from '@/lib/beforeWrite';
import { voucherOutcomeUnknown } from '@/lib/voucherFeedback';
import { useEffect, useState, useRef, useMemo } from 'react';
import { useForm, useFieldArray, type Resolver, type FieldErrors } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import * as z from 'zod';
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
import { DateInput } from '@/components/ui/date-input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Alert, AlertDescription } from '@/components/ui/alert';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {
  useRecordPaymentRPC,
  type RecordPaymentRPCData,
} from '@/hooks/useInvoicePayments';
import { useAccounts } from '@/hooks/useAccounts';
import {
  defaultReceivingBookId,
  missingReceivingBookMessage,
  receivingBooksFor,
  useReceivingCashbooks,
} from '@/hooks/useReceivingCashbooks';
import { fetchRecentInvoiceCollections } from '@/hooks/useCollectionTenders';
import { changeAccountOptions, findOwnChangeAccount } from '@/lib/changeAccounts';
import { duplicateCollectionQuestion, findRecentDuplicateCollection } from '@/lib/duplicateCollection';
import { useAuth } from '@/hooks/useAuth';
import { TransferStatus } from '@/components/bank-reconcile/TransferStatus';
import { useReconcile } from '@/lib/bank-reconcile/context';
import { reconcileAfterPayment, savedCollection } from '@/lib/bank-reconcile/collection';
import type { InvoiceWithRelations } from '@/types/invoice';
import { DollarSign, CheckCircle, Upload, X, Image, Loader2, Plus, Minus } from 'lucide-react';
import { restoredReceipt, uploadReceiptToStorage, validateReceiptFile } from '@/lib/receiptUpload';
import { startCollectionTiming } from '@/lib/collectionTiming';
import { Checkbox } from '@/components/ui/checkbox';
import { useClipboardImagePaste } from '@/hooks/useClipboardImagePaste';
import { toast } from 'sonner';
import { deriveInvoiceDepositDue } from '@/lib/paymentRecordRpc';
import { customerTenderLabel, deriveOverpayPolicy, largeOverpayQuestion, planCollect } from '@/lib/collectPlan';
import { todayISO } from '@/lib/collect';
import { InlineSkeleton } from '@/components/loading/LoadingState';

interface RecordPaymentDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  debts?: ContractDebt[];
  debtIssue?: string;
  retryDebts?: () => void;
  invoice: InvoiceWithRelations | null;
}

const paymentLineSchema = z.object({
  amount: z.number().min(1, 'Số tiền phải > 0'),
  payment_method: z.enum(['TM', 'TK', 'TT']),
  account_id: z.string().min(1, 'Vui lòng chọn sổ quỹ nhận'),
});

const paymentSchema = z.object({
  payment_lines: z.array(paymentLineSchema).min(1, 'Phải có ít nhất 1 dòng thanh toán'),
  change_amount: z.number().min(0).default(0),
  payment_date: z.string().min(1, 'Vui lòng chọn ngày thanh toán'),
  change_account_id: z.string().optional(),
  keep_as_credit: z.boolean().default(false),
  notes: z.string().optional(),
});

type PaymentFormData = z.infer<typeof paymentSchema>;

const formatVN = (n: number) => (n > 0 ? n.toLocaleString('vi-VN') : '');
const parseVN = (s: string): number => {
  const digits = s.replace(/\D/g, '');
  return digits ? parseInt(digits, 10) : 0;
};

type PaymentMethod = 'TM' | 'TT' | 'TK';

const METHOD_NAME: Record<PaymentMethod, string> = { TM: 'Tiền mặt', TK: 'Chuyển khoản', TT: 'Thanh toán' };

/** Câu lỗi máy chủ (tiếng Việt), bỏ tiền tố máy-đọc kiểu [PROFIT_LOCKED]. */
const loiDoc = (error: unknown, fallback: string): string => {
  const msg = (error as { message?: unknown } | null)?.message;
  return typeof msg === 'string' && msg.trim() ? msg.replace(/^\[[A-Z_]+\]\s*/, '') : fallback;
};

const RecordPaymentDialog = ({ open, onOpenChange, invoice, debts, debtIssue, retryDebts }: RecordPaymentDialogProps) => {
  const recordMutation = useRecordPaymentRPC();
  const { data: accounts = [] } = useAccounts();
  const { data: currentUser } = useAuth();
  const reconcile = useReconcile();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [receiptImage, setReceiptImage] = useState<File | null>(null);
  const [receiptPreview, setReceiptPreview] = useState<string | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const isProcessing = recordMutation.isPending || isUploading;
  useEffect(() => () => {
    if (receiptPreview) URL.revokeObjectURL?.(receiptPreview);
  }, [receiptPreview]);
  const [changeUserEdited, setChangeUserEdited] = useState(false);
  const [creditUserEdited, setCreditUserEdited] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const [reconcileRequired,setReconcileRequired] = useState(false);
  useEffect(()=>{setReconcileRequired(false);setSubmitError(null);},[invoice?.id]);
  const collectionAttemptRef = useRef<{
    fingerprint: string;
    request: RecordPaymentRPCData | null;
    // started = đã gọi RPC ghi tiền ít nhất 1 lần cho attempt này.
    started: boolean;
    // Ảnh chứng từ đã tải lên cho attempt này: dựng lại yêu cầu thì dùng lại, không tải lần hai.
    receiptImageUrl?: string | null;
  } | null>(null);
  // Thu trùng (đợt 1 sửa phiếu): hoá đơn vừa có khoản thu cùng tổng tiền trong 30
  // phút ⇒ hỏi lại. `duplicateAckRef` = nội dung người dùng đã bấm "Vẫn thu tiếp".
  const [duplicateAsk, setDuplicateAsk, asking] = useCollectionQuestion<{ question: string; fingerprint: string; tender?: string }>();
  const amountAckRef = useRef<string | null>(null);
  const submittingRef = useRef(false);
  const duplicateAckRef = useRef<string | null>(null);

  const {
    handleSubmit,
    formState: { errors },
    setValue,
    setError,
    getValues,
    watch,
    reset,
    register,
    control,
  } = useForm<PaymentFormData>({
    resolver: zodResolver(paymentSchema) as Resolver<PaymentFormData>,
    shouldFocusError: false,
    defaultValues: {
      payment_lines: [{ amount: 0, payment_method: 'TM', account_id: '' }],
      change_amount: 0,
      payment_date: todayISO(),
      keep_as_credit: false,
    },
  });

  const { fields, append, remove } = useFieldArray({ control, name: 'payment_lines' });

  const watchedLines = watch('payment_lines');
  const watchedChangeAmount = watch('change_amount');
  const watchedChangeAccountId = watch('change_account_id');
  const watchedKeepAsCredit = watch('keep_as_credit');

  // Chỉ dùng sổ quỹ cùng tổ chức với hóa đơn — tránh chọn nhầm sổ tenant khác.
  const organizationAccounts = useMemo(
    () =>
      accounts.filter(
        (account) =>
          !invoice?.organization_id ||
          account.organization_id === invoice.organization_id,
      ),
    [accounts, invoice?.organization_id],
  );
  const virtualAccounts = useMemo(
    () => organizationAccounts.filter((account) => account.is_virtual === true),
    [organizationAccounts],
  );
  const accountVirtuality = useMemo(
    () => new Map(organizationAccounts.map((account) => [account.id, account.is_virtual])),
    [organizationAccounts],
  );

  const totalPaid = (watchedLines ?? []).reduce(
    (s, l) => s + (Number(l?.amount) || 0),
    0,
  );

  const outstandingAmount = debts ? totalDue(debts) : invoice
    ? Math.max((invoice.total_amount || 0) - (invoice.paid_amount || 0), 0)
    : 0;

  // Sổ nhận tiền theo hình thức do MÁY CHỦ quyết (đợt 1 sửa phiếu, 25/09/2026):
  // TM = sổ tiền mặt riêng của người đang thu; TK/TT = danh sách sổ của toà (mặc
  // định đứng đầu) giao với sổ người thu giữ/biết. Hình thức chưa có sổ ⇒ chặn
  // thu kèm câu hướng dẫn, không rơi về sổ "Chung" / sổ trùng tên toà như trước.
  const receivingOrgId = invoice?.organization_id ?? null;
  const receiving = useReceivingCashbooks(open ? receivingOrgId : null, invoice?.building_id ?? null);
  const receivingData = receiving.data;
  const receivingError = receiving.isError
    ? loiDoc(receiving.error, 'Không tải được danh sách sổ nhận tiền.')
    : !receivingOrgId
      ? 'Chưa xác định được công ty của hoá đơn — tải lại trang rồi thử lại.'
      : null;
  const receivingLoading = !receivingError && !receivingData;
  const buildingName = invoice?.building?.name ?? null;
  const booksFor = (method: PaymentMethod) => receivingBooksFor(receivingData, method);
  // Toà có sổ TT/TK chưa? Quyết định có khoá TK thành "+" và hình thức mặc định
  // của dòng mới.
  const hasBuildingTT = booksFor('TT').length > 0;
  const hasBuildingTK = booksFor('TK').length > 0;

  // Sổ quỹ "Làm tròn tiền thiếu" — dùng cho audit khi residual < 10K
  // được làm tròn. Chỉ là ledger metadata, không trừ số dư.
  const roundingAccountId = useMemo(() => {
    if (!virtualAccounts.length) return '';
    return virtualAccounts.find(
      (a) => typeof a.name === 'string' && a.name.trim() === 'Làm tròn tiền thiếu',
    )?.id ?? '';
  }, [virtualAccounts]);

  /** Sổ chọn sẵn cho một hình thức: sổ đầu danh sách (mặc định); '' nếu chưa có sổ. */
  const accountIdForMethod = (method: PaymentMethod): string =>
    defaultReceivingBookId(receivingData, method) ?? '';

  // Lần đọc lại chỉ được thay số mặc định. Giữ cả số gõ tay lẫn cách chia tiền.
  const defaultPayment = useRef<{ id: string; amount: number } | null>(null);
  const invoiceId = invoice?.id;
  useEffect(() => {
    const before = defaultPayment.current;
    defaultPayment.current = open && invoiceId ? { id: invoiceId, amount: outstandingAmount } : null;
    if (!open || !invoiceId || outstandingAmount <= 0 || reconcileRequired) return;
    const lines = getValues('payment_lines');
    if (before?.id !== invoiceId ||
      (before.amount !== outstandingAmount && lines.length === 1 && lines[0].amount === before.amount)) {
      setValue('payment_lines.0.amount', outstandingAmount);
    }
  }, [open, invoiceId, outstandingAmount, reconcileRequired, getValues, setValue]);

  // Mỗi dòng luôn trỏ vào một sổ TRONG danh sách của hình thức của nó: danh sách
  // nạp xong (hoặc đổi) thì dòng mang sổ không hợp lệ kéo về sổ mặc định; hình
  // thức chưa có sổ thì để trống (form báo câu hướng dẫn và chặn thu). `data` của
  // React Query giữ nguyên danh tính khi nội dung không đổi nên effect không lặp.
  useEffect(() => {
    if (!open || !receivingData) return;
    (getValues('payment_lines') ?? []).forEach((line, idx) => {
      const list = receivingBooksFor(receivingData, line.payment_method);
      if (list.some((b) => b.id === line.account_id)) return;
      setValue(`payment_lines.${idx}.account_id` as const, list[0]?.id ?? '');
    });
  }, [open, receivingData, getValues, setValue]);

  const tmTotal = (watchedLines ?? [])
    .filter((l) => l?.payment_method === 'TM')
    .reduce((s, l) => s + (Number(l?.amount) || 0), 0);

  const overpayPolicy = deriveOverpayPolicy({
    total: totalPaid,
    amountTm: tmTotal,
    remaining: outstandingAmount,
    hasContract: !!invoice?.contract_id,
  });

  // Có phiếu thanh toán cũ (đã lưu) nào dùng TM hoặc TT chưa?
  const priorHasTmTt = useMemo(
    () =>
      (invoice?.payments ?? []).some(
        (p) => p.payment_method === 'TM' || p.payment_method === 'TT',
      ),
    [invoice?.payments],
  );

  // Khoá TK trên dropdown khi state hiện tại đã có TM/TT (phiếu cũ
  // hoặc dòng hiện tại khác `idx`). Khi bị khoá, dropdown chỉ hiển
  // thị TM/TT + 1 nút "+" ở vị trí thứ 3 (xem JSX dưới). Người dùng
  // bấm "+" để mở khoá TK cho riêng dòng đó (state `unlockedTkFieldIds`)
  // — sau đó mở lại dropdown sẽ thấy TK như option bình thường.
  // QUAN TRỌNG: chỉ áp dụng cơ chế khoá-thành-"+" khi toà có sổ nhận cho CẢ
  // TT và TK. Hình thức chưa có sổ vẫn hiện trong dropdown: chọn vào thì form
  // báo câu hướng dẫn và chặn thu (không ẩn đi để người thu khỏi ghi nhầm
  // sang hình thức còn lại).
  const shouldLockTkForRow = (idx: number): boolean => {
    if (!hasBuildingTT || !hasBuildingTK) return false;
    if (priorHasTmTt) return true;
    return (watchedLines ?? []).some(
      (l, i) =>
        i !== idx && (l?.payment_method === 'TM' || l?.payment_method === 'TT'),
    );
  };

  // Mỗi field react-hook-form có `id` ổn định qua reorder/remove. Track
  // các field đã được người dùng bấm "+" để mở khoá TK.
  const [unlockedTkFieldIds, setUnlockedTkFieldIds] = useState<Set<string>>(
    () => new Set(),
  );
  const unlockTkForField = (fieldId: string) => {
    setUnlockedTkFieldIds((prev) => {
      if (prev.has(fieldId)) return prev;
      const next = new Set(prev);
      next.add(fieldId);
      return next;
    });
  };
  // TK xuất hiện trong 2 trạng thái:
  //   - Đang chọn TK: luôn hiện (tránh mất option khi state cũ)
  //   - Còn lại: hiện như bình thường; chỉ khi toà có sổ cho cả TT lẫn TK
  //     thì mới áp dụng cơ chế khoá-thành-"+"
  const isTkVisibleForRow = (
    idx: number,
    fieldId: string,
    currentMethod: PaymentMethod | undefined,
  ): boolean => {
    if (currentMethod === 'TK') return true;
    if (!shouldLockTkForRow(idx)) return true;
    return unlockedTkFieldIds.has(fieldId);
  };
  // Có nên hiển thị nút "+" để mở khoá TK ở vị trí option thứ 3 không?
  // Chỉ khi TK đang bị khoá (cần unlock).
  const showTkPlusForRow = (
    idx: number,
    fieldId: string,
    currentMethod: PaymentMethod | undefined,
  ): boolean => {
    if (currentMethod === 'TK') return false;
    if (!shouldLockTkForRow(idx)) return false;
    return !unlockedTkFieldIds.has(fieldId);
  };

  // Method mặc định khi thêm dòng mới: ưu tiên alternate (TM ↔ TT),
  // nhưng phải có sổ nhận cho method đó. Nếu không có sổ nào khả dụng
  // thì fallback TM.
  const defaultMethodForNewRow = (
    lines: Array<{ payment_method?: PaymentMethod } | undefined>,
  ): PaymentMethod => {
    const first = lines[0]?.payment_method;
    if (first === 'TT' || first === 'TK') return 'TM';
    // Dòng đầu là TM (hoặc chưa có) → ưu tiên TT nếu có default,
    // sau đó TK, cuối cùng TM (thêm dòng TM thứ 2).
    if (hasBuildingTT) return 'TT';
    if (hasBuildingTK) return 'TK';
    return 'TM';
  };

  // Click "+ Thêm dòng thanh toán" để thêm dòng mới. Method mặc định
  // là alternate (TM ↔ TT) — KHÔNG auto chọn TK. Muốn TK, người dùng
  // mở dropdown dòng mới, bấm dấu "+" ở vị trí thứ 3 để hiện TK.
  const handleAppendPaymentRow = () => {
    const method = defaultMethodForNewRow(watchedLines);
    append({
      amount: 0,
      payment_method: method,
      account_id: accountIdForMethod(method),
    });
  };

  // Auto-compute phần dư cho mọi phương thức. TT/TK không đủ TM để hoàn sẽ được
  // giữ thành credit bắt buộc; TM vẫn giữ mặc định hoàn như trước.
  const paymentMethodsKey = (watchedLines ?? []).map(line => line.payment_method).join(',');
  useEffect(() => {
    setChangeUserEdited(false);
    setValue('change_amount', overpayPolicy.overpay);
  }, [totalPaid, tmTotal, invoice?.id, watchedKeepAsCredit, paymentMethodsKey, overpayPolicy.overpay, setValue]);

  useEffect(() => {
    if (changeUserEdited) return;
    setValue('change_amount', overpayPolicy.overpay);
  }, [overpayPolicy.overpay, changeUserEdited, setValue]);

  useEffect(() => {
    if (overpayPolicy.overpay === 0) {
      setValue('keep_as_credit', false);
      setCreditUserEdited(false);
      return;
    }
    if (overpayPolicy.mustKeepAsCredit) {
      setValue('keep_as_credit', true);
      return;
    }
    if (!creditUserEdited) setValue('keep_as_credit', false);
  }, [overpayPolicy.overpay, overpayPolicy.mustKeepAsCredit, creditUserEdited, setValue]);

  // Pre-select sổ ghi nhận thối theo user: Hiển→Hiển Thối, Hiệp→Hiệp Thối
  // (user khác: sổ "Thối" đầu tiên — giữ hành vi cũ).
  useEffect(() => {
    if (!watchedChangeAmount || watchedChangeAccountId || !virtualAccounts.length) return;
    const target = findOwnChangeAccount(virtualAccounts, currentUser?.id);
    if (target) setValue('change_account_id', target.id);
  }, [watchedChangeAmount, watchedChangeAccountId, virtualAccounts, currentUser?.id, setValue]);

  const handleClose = () => {
    reset();
    setReceiptImage(null);
    setReceiptPreview(null);
    setChangeUserEdited(false);
    setCreditUserEdited(false);
    setUnlockedTkFieldIds(new Set());
    collectionAttemptRef.current = null;
    duplicateAckRef.current = null;
    amountAckRef.current = null;
    setDuplicateAsk(null);
    onOpenChange(false);
  };

  const acceptReceiptFile = (file: File) => {
    const invalid = validateReceiptFile(file);
    if (invalid) {
      alert(invalid);
      return;
    }
    setReceiptImage(file);
    setReceiptPreview(URL.createObjectURL(file));
  };

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.currentTarget.value = '';
    if (file && !isProcessing) acceptReceiptFile(file);
  };

  const receiptPasteHandlers = useClipboardImagePaste({
    onFiles: (files) => acceptReceiptFile(files[0]),
    enabled: !receiptPreview && !isProcessing,
  });

  const handleRemoveImage = () => {
    setReceiptImage(null);
    setReceiptPreview(null);
  };

  const rejectField=(name:`payment_lines.${number}.account_id`|'change_account_id',message:string)=>{
    setError(name,{type:'manual',message});void focusFirstError({[name]:message},{root:formRef.current});
  };
  const onSubmit = async (data: PaymentFormData) => {
    if (isUploading || recordMutation.isPending || debtIssue || reconcileRequired || submittingRef.current) return;
    if (!invoice) return;
    const timing = startCollectionTiming('invoice');

    try {
      submittingRef.current = true;
      setIsUploading(true);
      const totalAcrossLines = data.payment_lines.reduce(
        (s, l) => s + (Number(l.amount) || 0),
        0,
      );
      const overpay = Math.max(totalAcrossLines - outstandingAmount, 0);
      const submittedChange = data.change_amount || 0;
      const submitPolicy = deriveOverpayPolicy({
        total: totalAcrossLines,
        amountTm: tmTotal,
        remaining: outstandingAmount,
        hasContract: !!invoice.contract_id,
      });
      const keepAsCredit = overpay > 0
        && (submitPolicy.mustKeepAsCredit || !!data.keep_as_credit);
      const checked = planCollect({ lines: data.payment_lines.map(l => ({ method: l.payment_method, amount: l.amount })),
        remaining: outstandingAmount, hasContract: !!invoice.contract_id, keepAsCredit,
        changeAmount: keepAsCredit ? undefined : submittedChange });
      if (checked.ok === false) {
        toast.error(checked.error);
        return;
      }
      const actualChange = keepAsCredit ? 0 : submittedChange;
      if (keepAsCredit && !invoice.contract_id) {
        setSubmitError('Hoá đơn chưa gắn hợp đồng nên chưa thể giữ tiền dư cho kỳ sau. Kiểm tra hợp đồng của hoá đơn.');
        return;
      }
      if (actualChange > 0 && !data.change_account_id) {
        rejectField('change_account_id','Chọn sổ ghi nhận tiền thối.');
        return;
      }
      // Sổ nhận phải nằm trong danh sách máy chủ cho phép của đúng hình thức
      // (máy chủ cũng chặn — đây chỉ để báo sớm, đúng câu).
      if (receivingError) {
        toast.error(receivingError);
        return;
      }
      if (!receivingData) {
        toast.error('Đang tải danh sách sổ nhận tiền — thử lại sau giây lát.');
        return;
      }
      for (const [lineIndex,line] of data.payment_lines.entries()) {
        const list = receivingBooksFor(receivingData, line.payment_method);
        if (!list.length) {
          rejectField(`payment_lines.${lineIndex}.account_id`,missingReceivingBookMessage(line.payment_method, buildingName));
          return;
        }
        if (!list.some((b) => b.id === line.account_id)) {
          rejectField(`payment_lines.${lineIndex}.account_id`,`Chọn lại sổ nhận ${METHOD_NAME[line.payment_method]} trong danh sách sổ của toà.`);
          return;
        }
      }
      if (
        actualChange > 0
        && !keepAsCredit
        && accountVirtuality.get(data.change_account_id ?? '') !== true
      ) {
        rejectField('change_account_id','Chọn sổ ghi nhận tiền thối hợp lệ trong danh sách.');
        return;
      }

      const depositDue = debts ? contractDeposit(debts) : deriveInvoiceDepositDue(invoice);
      const appliedAmount = Math.min(totalAcrossLines - actualChange, outstandingAmount);
      const residualAfter = outstandingAmount - appliedAmount;
      const revenueDue = Math.max((invoice.total_amount || 0) - depositDue, 0);
      const depositAfter = Math.max(
        Math.min(
          depositDue,
          (invoice.paid_amount || 0) + appliedAmount - revenueDue,
        ),
        0,
      );
      const roundingWouldSkipDeposit =
        residualAfter > 0 &&
        residualAfter < ROUNDING_THRESHOLD &&
        (debts ? contractDeposit(debts) > 0 : depositDue - depositAfter >= 0.01);
      const applyRounding =
        residualAfter > 0 &&
        residualAfter < ROUNDING_THRESHOLD &&
        totalAcrossLines > 0 &&
        !roundingWouldSkipDeposit && (!debts || canRoundContract(debts, appliedAmount));
      if (applyRounding && !roundingAccountId) {
        toast.error('Thiếu sổ quỹ "Làm tròn tiền thiếu"');
        return;
      }
      if (applyRounding && accountVirtuality.get(roundingAccountId) !== true) {
        toast.error('Sổ quỹ "Làm tròn tiền thiếu" phải là sổ ảo');
        return;
      }

      const fileFingerprint = receiptImage
        ? `${receiptImage.name}:${receiptImage.size}:${receiptImage.type}:${receiptImage.lastModified}`
        : null;
      const fingerprint = JSON.stringify({
        invoice_id: invoice.id,
        plan: debts && contractSnapshot(debts),
        payment_lines: data.payment_lines,
        payment_date: data.payment_date,
        keep_as_credit: keepAsCredit,
        actual_change_amount: actualChange,
        change_account_id: data.change_account_id ?? null,
        rounding_account_id: roundingAccountId || null,
        notes: data.notes?.trim() || null,
        file: fileFingerprint,
      });

      if (reconcileRequired) return;
      setSubmitError(null);
      const previousAttempt = collectionAttemptRef.current;
      // Fail-closed: nếu attempt trước đã gọi RPC (server có thể đã commit dù
      // client báo lỗi) mà lần này số tiền/nội dung đã khác → chặn, buộc tải
      // lại hóa đơn rồi thao tác theo số còn lại mới, tránh thu trùng.
      if (previousAttempt && previousAttempt.started && previousAttempt.fingerprint !== fingerprint) {
        toast.error('Lần thu trước có thể đã được ghi. Vui lòng đóng và tải lại hóa đơn rồi thao tác theo số còn lại mới.');
        return;
      }
      // Thu trùng: hoá đơn vừa có khoản thu CÒN HIỆU LỰC cùng tổng tiền trong 30
      // phút ⇒ hỏi lại (nêu giờ + người thu). Bỏ qua khi đang gọi lại ĐÚNG lần thu
      // đã gửi (cùng idempotency key, máy chủ trả kết quả cũ chứ không ghi thêm)
      // hoặc người dùng đã xác nhận "vẫn thu" cho đúng nội dung này.
      const retryingSameAttempt = !!previousAttempt?.started && previousAttempt.fingerprint === fingerprint;
      if (!retryingSameAttempt && amountAckRef.current !== fingerprint) {
        const question = largeOverpayQuestion(totalAcrossLines, outstandingAmount, keepAsCredit);
        if (question) {
          setDuplicateAsk({ question, fingerprint, tender: customerTenderLabel(totalAcrossLines) });
          return;
        }
      }
      if (!retryingSameAttempt && duplicateAckRef.current !== fingerprint) {
        let question: string | null = null;
        try {
          const recent = await fetchRecentInvoiceCollections([invoice.id]);
          const dup = findRecentDuplicateCollection(recent, totalAcrossLines, Date.now());
          if (dup) question = duplicateCollectionQuestion(dup);
          if (debts) question = (await contractDuplicate(invoice.id, data.payment_date, totalAcrossLines)) ?? question;
        } catch (error) {
          setSubmitError('Chưa kiểm tra được các khoản thu gần đây. Chưa gửi lệnh thu tiền; dữ liệu đã nhập vẫn được giữ. Bấm ghi nhận để kiểm tra lại.');
          return;
        }
        if (question) {
          setDuplicateAsk({ question, fingerprint });
          return;
        }
      }
      if (!previousAttempt || previousAttempt.fingerprint !== fingerprint) {
        collectionAttemptRef.current = {
          fingerprint,
          request: null,
          started: false,
        };
      }
      const attempt = collectionAttemptRef.current!;
      if (!attempt.request) {
        const receiptImageUrl = attempt.receiptImageUrl ??= receiptImage ? await uploadReceiptToStorage(receiptImage, invoice.id) : null;
        if (receiptImage) timing.receiptReady();
        const lastLineIndex = data.payment_lines.length - 1;
        attempt.request = {
          invoice_id: invoice.id,
          collection_date: data.payment_date,
          tenders: data.payment_lines.map((line, index) => ({
            ...(index === 0 ? contractTender(debts, duplicateAckRef.current === fingerprint) : {}),
            payment_method: line.payment_method,
            gross_amount: line.amount,
            account_id: line.account_id,
            account_is_virtual: accountVirtuality.get(line.account_id) ?? null,
            change_account_id:
              actualChange > 0 && line.payment_method === 'TM'
                ? (data.change_account_id ?? null)
                : null,
            change_account_is_virtual:
              actualChange > 0 && line.payment_method === 'TM'
                ? accountVirtuality.get(data.change_account_id ?? '') ?? null
                : null,
            rounding_account_id:
              applyRounding && index === lastLineIndex ? roundingAccountId : null,
            rounding_account_is_virtual:
              applyRounding && index === lastLineIndex
                ? accountVirtuality.get(roundingAccountId) ?? null
                : null,
          })),
          overpay_action: keepAsCredit ? 'CREDIT' : actualChange > 0 ? 'REFUND' : 'REJECT',
          actual_change_amount: actualChange > 0 && actualChange !== overpay ? actualChange : undefined,
          allow_rounding: applyRounding,
          notes: data.notes?.trim() || null,
          receipt_image_url: receiptImageUrl,
          expected_paid_amount: invoice.paid_amount || 0,
          invoice_total_amount: invoice.total_amount || 0,
          deposit_due: depositDue,
          has_contract: !!invoice.contract_id,
          idempotency_key: `collect-${crypto.randomUUID()}`,
        };
      }

      const request = attempt.request!;
      // Đánh dấu started TRƯỚC RPC đầu tiên: timeout vẫn có thể là server đã
      // commit, nên mọi lần retry phải tái dùng đúng request + idempotency_key.
      attempt.started = true;
      const result = await recordMutation.mutateAsync(request);
      collectionAttemptRef.current = null;
      handleClose();
      timing.feedbackShown();
      reconcileAfterPayment(() => reconcile?.afterSave(receivingOrgId, savedCollection(result, invoice.id, invoice.invoice_number || 'Hóa đơn',
        request.tenders.some(t => t.payment_method === 'TK' || t.payment_method === 'TT'))));
    } catch (error) {
      console.error('Payment error:', error);
      const attempt = collectionAttemptRef.current;
      const started = !!attempt?.started;
      const notSent = error instanceof NotSentError;
      // Mất mạng trước khi gửi: lượt này chưa thu gì nên sửa số tiền rồi bấm lại được, không phải tải lại hoá đơn.
      if (attempt && notSent) { attempt.started = false; attempt.request = null; }
      // Lời đồng ý «vẫn thu» chỉ cho đúng lượt gửi đó. Chưa gửi được (kể cả tải ảnh hỏng) thì lần sau dò lại: trong lúc đó người khác
      // có thể vừa thu hoá đơn này. Yêu cầu dựng lại ở trên cũng để không mang theo lời đồng ý cũ.
      if (!started || notSent) duplicateAckRef.current = null;
      setSubmitError(started ? collectionFailureMessage(error) : 'Chưa gửi lệnh thu tiền. Kiểm tra kết nối và chứng từ đã chọn; dữ liệu đã nhập vẫn được giữ.');
      // Lần thu trước còn hiệu lực (đối chiếu kết luận đã ghi): khoá hộp như khi chưa rõ kết quả để không thu thêm.
      if (started && (voucherOutcomeUnknown(error) || (error instanceof PriorCollectionSettledError && !error.reversed))) setReconcileRequired(true);
    } finally {
      submittingRef.current = false;
      setIsUploading(false);
    }
  };

  if (!invoice) return null;

  const formatCurrency = (amount: number) => {
    return new Intl.NumberFormat('vi-VN', {
      style: 'currency',
      currency: 'VND',
    }).format(amount);
  };

  const overpayAmount = Math.max(totalPaid - outstandingAmount, 0);
  const previewActualChange = watchedKeepAsCredit ? 0 : (watchedChangeAmount || 0);
  const previewPlan = planCollect({ lines: (watchedLines ?? []).map(l => ({ method: l.payment_method, amount: l.amount })),
    remaining: outstandingAmount, hasContract: !!invoice.contract_id, keepAsCredit: watchedKeepAsCredit,
    changeAmount: watchedKeepAsCredit ? undefined : previewActualChange });
  const previewError = previewPlan.ok === false && totalPaid > 0 ? previewPlan.error : null;
  const previewAppliedAmount = Math.max(0, Math.min(totalPaid - previewActualChange, outstandingAmount));
  const newPaidAmount = (debts ? 0 : invoice.paid_amount || 0) + previewAppliedAmount;
  const newOutstanding = outstandingAmount - previewAppliedAmount;
  // Áp dụng làm tròn tự động: residual > 0 và < 10K → coi như đã thanh toán
  // đủ; phần thiếu được ghi nhận vào sổ "Làm tròn tiền thiếu" (metadata).
  const ROUNDING_THRESHOLD = 10000;
  const previewDepositDue = deriveInvoiceDepositDue(invoice);
  const previewRevenueDue = Math.max((invoice.total_amount || 0) - previewDepositDue, 0);
  const previewDepositAfter = Math.max(
    Math.min(
      previewDepositDue,
      (invoice.paid_amount || 0) + previewAppliedAmount - previewRevenueDue,
    ),
    0,
  );
  const roundingBlockedByDeposit =
    newOutstanding > 0 &&
    newOutstanding < ROUNDING_THRESHOLD &&
    (debts ? contractDeposit(debts) > 0 : previewDepositDue - previewDepositAfter >= 0.01);
  const willRound =
    newOutstanding > 0 &&
    newOutstanding < ROUNDING_THRESHOLD &&
    totalPaid > 0 &&
    !roundingBlockedByDeposit && (!debts || canRoundContract(debts, previewAppliedAmount));
  const roundingAmount = willRound ? newOutstanding : 0;
  const willBePaid = !previewError && (newOutstanding <= 0 || willRound);
  const willBePartialPaid = newPaidAmount > 0 && newOutstanding > 0 && !willRound;

  // Câu chặn theo hình thức: không đọc được danh sách sổ, hoặc hình thức chưa có
  // sổ nhận nào (toà chưa cài / người thu chưa có sổ tiền mặt riêng).
  const lineBookBlock = (method: PaymentMethod): string | null => {
    if (receivingError) return receivingError;
    if (receivingLoading) return null;
    return booksFor(method).length ? null : missingReceivingBookMessage(method, buildingName);
  };
  // Nút ghi nhận chỉ bật khi MỌI dòng đã trỏ vào một sổ trong danh sách cho phép.
  const receivingBlocksSubmit =
    receivingLoading
    || !!receivingError
    || (watchedLines ?? []).some((line) => {
      const list = booksFor((line?.payment_method ?? 'TM') as PaymentMethod);
      return !list.length || !list.some((b) => b.id === line?.account_id);
    });

  const day = watch('payment_date');
  const transferStatus = (idx: number) => {
    const line = watchedLines?.[idx];
    if (!open || reconcileRequired || !line || !booksFor(line.payment_method).some(b => b.id === line.account_id)) return null;
    return <TransferStatus org={receivingOrgId} invoiceId={invoice.id} paid={invoice.paid_amount ?? 0}
      lineKey={fields[idx]?.id ?? String(idx)} method={line.payment_method} amount={line.amount}
      accountId={line.account_id} day={day} image={receiptPreview}
      competing={watchedLines.some((other, i) => i !== idx && other.payment_method !== 'TM'
        && other.account_id === line.account_id && other.amount === line.amount)} />;
  };

  /** Ô "Sổ quỹ nhận" của một dòng: TM hiện sổ riêng (không chọn), TK/TT chọn trong danh sách. */
  const renderBookField = (idx: number) => {
    const method = (watchedLines?.[idx]?.payment_method ?? 'TM') as PaymentMethod;
    const list = booksFor(method);
    const block = lineBookBlock(method);
    return (
      <div className="space-y-2 min-w-0">
        <Label>{method === 'TM' ? 'Sổ tiền mặt riêng *' : 'Sổ quỹ nhận *'}</Label>
        {receivingLoading ? (
          <div className="flex h-10 items-center"><InlineSkeleton label="sổ nhận tiền" width="12rem" /></div>
        ) : block ? (
          <p className="text-sm text-red-600" role="alert">{block}</p>
        ) : method === 'TM' ? (
          <div
            className="flex h-10 items-center rounded-md border bg-muted/40 px-3 text-sm"
            title="Tiền mặt luôn vào sổ tiền mặt riêng của người thu"
          >
            {list[0]?.name}
          </div>
        ) : (
          <Select
            value={watchedLines?.[idx]?.account_id ?? ''}
            onValueChange={(v) =>
              setValue(`payment_lines.${idx}.account_id` as const, v, { shouldValidate: true })
            }
            disabled={list.length <= 1}
          >
            <SelectTrigger name={`payment_lines.${idx}.account_id`} aria-invalid={!!errors.payment_lines?.[idx]?.account_id} aria-label={`Sổ nhận ${METHOD_NAME[method]}`}>
              <SelectValue placeholder="Chọn sổ quỹ nhận tiền" />
            </SelectTrigger>
            <SelectContent>
              {list.map((book) => (
                <SelectItem key={book.id} value={book.id}>
                  {book.name}
                  {book.isDefault ? ' (mặc định)' : ''}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        {!receivingLoading && !block && errors.payment_lines?.[idx]?.account_id && (
          <p className="text-sm text-red-500">{errors.payment_lines[idx]?.account_id?.message}</p>
        )}
      </div>
    );
  };

  // Hiển thị toast khi zod validation fail — trước đây handleSubmit nuốt lỗi
  // âm thầm, người dùng bấm "Ghi nhận thanh toán" mà không thấy gì xảy ra
  // (lúc được lúc không tuỳ account_id đã auto-fill kịp hay chưa).
  const onInvalid = (formErrors: FieldErrors<PaymentFormData>) => {
    void focusFirstError(formErrors,{root:formRef.current});
    const lines: string[] = [];
    const pl = formErrors.payment_lines;
    if (Array.isArray(pl)) {
      pl.forEach((lineErr, idx) => {
        if (!lineErr) return;
        if (lineErr.amount?.message)
          lines.push(`• Dòng ${idx + 1} — Số tiền: ${lineErr.amount.message}`);
        if (lineErr.account_id?.message)
          lines.push(`• Dòng ${idx + 1} — Sổ quỹ nhận: ${lineErr.account_id.message}`);
        if (lineErr.payment_method?.message)
          lines.push(`• Dòng ${idx + 1} — Phương thức: ${lineErr.payment_method.message}`);
      });
    }
    if (formErrors.payment_date?.message)
      lines.push(`• Ngày thanh toán: ${formErrors.payment_date.message}`);
    if (formErrors.change_amount?.message)
      lines.push(`• Tiền thối: ${formErrors.change_amount.message}`);
    if (formErrors.change_account_id?.message)
      lines.push(`• Sổ ghi nhận thối: ${formErrors.change_account_id.message}`);
    toast.error('Không thể ghi nhận thanh toán', {
      description: lines.length > 0 ? lines.join('\n') : 'Vui lòng kiểm tra lại thông tin.',
    });
  };

  return (
    <Dialog open={open} onOpenChange={next => { if (!next && !isProcessing) handleClose(); }}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <DollarSign className="h-5 w-5 text-green-600" />
            Ghi nhận thanh toán
          </DialogTitle>
          <DialogDescription>
            Hóa đơn: {invoice.invoice_number}
          </DialogDescription>
        </DialogHeader>

        <form ref={formRef} onSubmit={handleSubmit(onSubmit, onInvalid)} className="group/record space-y-4">
          {debtIssue && !reconcileRequired && <p role="status" className="text-sm text-amber-800">
            {debtIssue}
            {retryDebts && <button type="button" className="ml-2 underline" onClick={retryDebts}>Thử lại</button>}
          </p>}
          {/* Invoice Info */}
          <div className="bg-gray-50 p-4 rounded-md space-y-2 text-sm">
            <div className="flex justify-between">
              <span className="text-gray-600">Khách hàng:</span>
              <span className="font-medium">{invoice.tenant?.full_name}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-gray-600">Kỳ thanh toán:</span>
              <span className="font-medium">
                {invoice.billing_month && (
                  <>Tháng {invoice.billing_month.split('-')[1]}/{invoice.billing_month.split('-')[0]}</>
                )}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-gray-600">Tổng tiền:</span>
              <span className="font-medium">{formatCurrency(invoice.total_amount || 0)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-gray-600">Đã thanh toán:</span>
              <span className="font-medium text-green-600">{formatCurrency(invoice.paid_amount || 0)}</span>
            </div>
            <div className="flex justify-between border-t pt-2">
              <span className="text-gray-900 font-medium">{debts ? 'Cả hợp đồng còn lại' : 'Còn lại:'}</span>
              <span className="font-bold text-orange-600">{formatCurrency(outstandingAmount)}</span>
            </div>
          </div>
          {debts && <ContractAllocation rows={debts} amount={previewAppliedAmount} rounding={roundingAmount} />}

          {fields.length === 1 ? (
            <>
              {/* Số tiền thanh toán + Tiền thối + nút "+" — 1 dòng */}
              <div className="flex gap-4 items-start">
                <div className="flex-1 space-y-2">
                  <Label htmlFor="amount">Tiền khách đưa *</Label>
                  <Input
                    id="amount"
                    name="payment_lines.0.amount" aria-invalid={!!errors.payment_lines?.[0]?.amount}
                    type="text"
                    inputMode="numeric"
                    value={formatVN(watchedLines?.[0]?.amount || 0)}
                    onChange={(e) =>
                      setValue('payment_lines.0.amount', parseVN(e.target.value), {
                        shouldValidate: true,
                      })
                    }
                    placeholder="0"
                  />
                  {errors.payment_lines?.[0]?.amount && (
                    <p className="text-sm text-red-500">
                      {errors.payment_lines[0]?.amount?.message}
                    </p>
                  )}
                </div>
                <div className="flex-1 space-y-2">
                  <Label htmlFor="change_amount">Tiền thối</Label>
                  <Input
                    id="change_amount" name="change_amount" aria-invalid={!!errors.change_amount}
                    aria-label="Tiền thối thực tế"
                    disabled={watchedKeepAsCredit}
                    type="text"
                    inputMode="numeric"
                    value={formatVN(watchedChangeAmount || 0)}
                    onChange={(e) => {
                      setChangeUserEdited(true);
                      setValue('change_amount', parseVN(e.target.value), {
                        shouldValidate: true,
                      });
                    }}
                    placeholder="0"
                  />
                  <label className="flex items-center gap-2 text-xs text-muted-foreground cursor-pointer">
                    <Checkbox
                      checked={watchedKeepAsCredit}
                      disabled={!overpayPolicy.canKeepAsCredit || overpayPolicy.mustKeepAsCredit}
                      onCheckedChange={(checked) => {
                        if (overpayPolicy.mustKeepAsCredit) return;
                        setCreditUserEdited(true);
                        setValue('keep_as_credit', checked === true, { shouldValidate: true });
                      }}
                    />
                    {overpayPolicy.mustKeepAsCredit
                      ? 'Nợ khách — bắt buộc trừ kỳ sau'
                      : 'Nợ khách (trừ kỳ sau)'}
                  </label>
                </div>
                <div className="pt-7">
                  <Button
                    type="button"
                    size="icon"
                    variant="outline"
                    title="Thêm dòng thanh toán"
                    onClick={handleAppendPaymentRow}
                  >
                    <Plus className="h-4 w-4" />
                  </Button>
                </div>
              </div>

              {/* Phương thức thanh toán + sổ nhận cùng dòng: TM hiện sổ tiền mặt
                  riêng, TK/TT chọn trong danh sách sổ của toà. */}
              <div className="flex gap-4 items-start">
                <div className="w-28 shrink-0 space-y-2">
                  <Label>Phương thức *</Label>
                  <Select
                    value={watchedLines?.[0]?.payment_method ?? 'TM'}
                    onValueChange={(value) => {
                      const method = value as PaymentMethod;
                      setValue('payment_lines.0.payment_method', method, {
                        shouldValidate: true,
                      });
                      // Sổ đi theo hình thức: luôn đặt lại (kể cả rỗng) để không
                      // mang sổ của hình thức cũ sang.
                      setValue('payment_lines.0.account_id', accountIdForMethod(method), {
                        shouldValidate: true,
                      });
                    }}
                  >
                    <SelectTrigger>
                      <SelectValue>
                        {watchedLines?.[0]?.payment_method ?? 'TM'}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="TM">TM</SelectItem>
                      <SelectItem value="TT">TT</SelectItem>
                      {isTkVisibleForRow(
                        0,
                        fields[0]?.id ?? '',
                        watchedLines?.[0]?.payment_method as PaymentMethod | undefined,
                      ) && <SelectItem value="TK">TK</SelectItem>}
                      {showTkPlusForRow(
                        0,
                        fields[0]?.id ?? '',
                        watchedLines?.[0]?.payment_method as PaymentMethod | undefined,
                      ) && (
                        <div
                          role="button"
                          tabIndex={0}
                          title="Bấm để hiện phương thức TK"
                          className="relative flex w-full cursor-pointer select-none items-center justify-center rounded-sm py-1.5 px-2 text-sm outline-none hover:bg-accent hover:text-accent-foreground"
                          onPointerDown={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            unlockTkForField(fields[0]?.id ?? '');
                          }}
                        >
                          <Plus className="h-4 w-4" />
                        </div>
                      )}
                    </SelectContent>
                  </Select>
                </div>
                <div className="flex-1 min-w-0">{renderBookField(0)}</div>
              </div>
              {transferStatus(0)}

              {/* Ngày thanh toán */}
              <div className="space-y-2">
                <Label htmlFor="payment_date">Ngày thanh toán *</Label>
                <DateInput
                  id="payment_date" name="payment_date" aria-invalid={!!errors.payment_date}
                  value={watch('payment_date') || ''}
                  onChange={(v) => setValue('payment_date', v, { shouldValidate: true, shouldDirty: true })}
                />
                {errors.payment_date && (
                  <p className="text-sm text-red-500">{errors.payment_date.message}</p>
                )}
              </div>

            </>
          ) : (
            <>
              {/* Multi-line mode: stack từng dòng (Số tiền · PT · Sổ quỹ · −) */}
              {fields.map((field, idx) => (
                <div
                  key={field.id}
                  className="border border-zinc-200 rounded-lg p-3 space-y-3 bg-zinc-50/50"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-medium text-zinc-700">
                      Thanh toán #{idx + 1}
                    </span>
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      className="h-7 w-7"
                      title="Xoá dòng"
                      onClick={() => remove(idx)}
                    >
                      <Minus className="h-4 w-4" />
                    </Button>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-2">
                      <Label>Tiền khách đưa *</Label>
                      <Input
                        type="text"
                        inputMode="numeric"
                        name={`payment_lines.${idx}.amount`} aria-invalid={!!errors.payment_lines?.[idx]?.amount}
                        value={formatVN(watchedLines?.[idx]?.amount || 0)}
                        onChange={(e) =>
                          setValue(
                            `payment_lines.${idx}.amount` as const,
                            parseVN(e.target.value),
                            { shouldValidate: true },
                          )
                        }
                        placeholder="0"
                      />
                      {errors.payment_lines?.[idx]?.amount && (
                        <p className="text-sm text-red-500">
                          {errors.payment_lines[idx]?.amount?.message}
                        </p>
                      )}
                    </div>
                    <div className="space-y-2">
                      <Label>Phương thức *</Label>
                      <Select
                        value={watchedLines?.[idx]?.payment_method ?? 'TM'}
                        onValueChange={(v) => {
                          const method = v as PaymentMethod;
                          setValue(
                            `payment_lines.${idx}.payment_method` as const,
                            method,
                            { shouldValidate: true },
                          );
                          // Sổ đi theo hình thức: luôn đặt lại (kể cả rỗng).
                          setValue(
                            `payment_lines.${idx}.account_id` as const,
                            accountIdForMethod(method),
                            { shouldValidate: true },
                          );
                        }}
                      >
                        <SelectTrigger>
                          <SelectValue>
                            {watchedLines?.[idx]?.payment_method ?? 'TM'}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="TM">TM</SelectItem>
                          <SelectItem value="TT">TT</SelectItem>
                          {isTkVisibleForRow(
                            idx,
                            field.id,
                            watchedLines?.[idx]?.payment_method as
                              | PaymentMethod
                              | undefined,
                          ) && <SelectItem value="TK">TK</SelectItem>}
                          {showTkPlusForRow(
                            idx,
                            field.id,
                            watchedLines?.[idx]?.payment_method as
                              | PaymentMethod
                              | undefined,
                          ) && (
                            <div
                              role="button"
                              tabIndex={0}
                              title="Bấm để hiện phương thức TK"
                              className="relative flex w-full cursor-pointer select-none items-center justify-center rounded-sm py-1.5 px-2 text-sm outline-none hover:bg-accent hover:text-accent-foreground"
                              onPointerDown={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                unlockTkForField(field.id);
                              }}
                            >
                              <Plus className="h-4 w-4" />
                            </div>
                          )}
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                  {/* Sổ nhận của dòng: TM = sổ tiền mặt riêng, TK/TT = chọn trong
                      danh sách sổ của toà. */}
                  {renderBookField(idx)}
                  {transferStatus(idx)}
                </div>
              ))}

              <Button
                type="button"
                variant="outline"
                size="sm"
                className="w-full"
                onClick={handleAppendPaymentRow}
              >
                <Plus className="h-4 w-4 mr-2" />
                Thêm dòng thanh toán
              </Button>

              {/* Ngày thanh toán */}
              <div className="space-y-2">
                <Label htmlFor="payment_date">Ngày thanh toán *</Label>
                <DateInput
                  id="payment_date" name="payment_date" aria-invalid={!!errors.payment_date}
                  value={watch('payment_date') || ''}
                  onChange={(v) => setValue('payment_date', v, { shouldValidate: true, shouldDirty: true })}
                />
                {errors.payment_date && (
                  <p className="text-sm text-red-500">{errors.payment_date.message}</p>
                )}
              </div>

              {/* Tiền thối — DƯỚI cùng cụm payment lines */}
              <div className="space-y-2">
                <Label htmlFor="change_amount_multi">Tiền thối</Label>
                <Input
                  id="change_amount_multi"
                  aria-label="Tiền thối thực tế"
                  disabled={watchedKeepAsCredit}
                  type="text"
                  inputMode="numeric"
                  value={formatVN(watchedChangeAmount || 0)}
                  onChange={(e) => {
                    setChangeUserEdited(true);
                    setValue('change_amount', parseVN(e.target.value), {
                      shouldValidate: true,
                    });
                  }}
                  placeholder="0"
                />
                <label className="flex items-center gap-2 text-xs text-muted-foreground cursor-pointer">
                  <Checkbox
                    checked={watchedKeepAsCredit}
                    disabled={!overpayPolicy.canKeepAsCredit || overpayPolicy.mustKeepAsCredit}
                    onCheckedChange={(checked) => {
                      if (overpayPolicy.mustKeepAsCredit) return;
                      setCreditUserEdited(true);
                      setValue('keep_as_credit', checked === true, { shouldValidate: true });
                    }}
                  />
                  {overpayPolicy.mustKeepAsCredit
                    ? 'Nợ khách — bắt buộc trừ kỳ sau'
                    : 'Nợ khách (trừ kỳ sau)'}
                </label>
                <p className="text-xs text-muted-foreground">
                  Tổng đã nhập: {formatVN(totalPaid)} đ — Còn phải thu:{' '}
                  {formatVN(outstandingAmount)} đ
                </p>
              </div>
            </>
          )}

          {/* Sổ ghi nhận tiền thối — bắt buộc nếu Tiền thối > 0 và KHÔNG giữ làm credit */}
          {(watchedChangeAmount ?? 0) > 0 && !watchedKeepAsCredit && (
            <div className="space-y-2">
              <Label>Sổ ghi nhận tiền thối *</Label>
              <Select
                value={watchedChangeAccountId ?? ''}
                onValueChange={(v) => setValue('change_account_id', v, { shouldValidate: true })}
              >
                <SelectTrigger name="change_account_id" aria-invalid={!!errors.change_account_id}>
                  <SelectValue placeholder="Chọn sổ ghi nhận tiền thối" />
                </SelectTrigger>
                <SelectContent>
                  {changeAccountOptions(virtualAccounts, currentUser?.id).map((a) => (
                    <SelectItem key={a.id} value={a.id}>
                      {a.name}
                      {a.bank_name ? ` — ${a.bank_name}` : ''}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                Dùng khi hoàn phần dư bằng TM. Số tiền thối được ghi vào sổ này để audit — không trừ số dư sổ.
              </p>
              {errors.change_account_id && (
                <p className="text-sm text-red-500">{errors.change_account_id.message}</p>
              )}
            </div>
          )}

          {/* Info khi tick "Nợ khách" */}
          {(watchedChangeAmount ?? 0) > 0 && watchedKeepAsCredit && (
            <Alert className="bg-blue-50 border-blue-200">
              <AlertDescription className="text-blue-800 text-sm">
                Sẽ giữ {formatVN(watchedChangeAmount ?? 0)}đ làm tiền nợ khách của hợp đồng,
                trừ vào HĐ kỳ sau. Phiếu thu được tạo đầy đủ theo số tiền khách trả, không
                tạo phiếu chi thối.
              </AlertDescription>
            </Alert>
          )}

          {/* Receipt Image Upload */}
          <div className="space-y-2">
            <Label>Ảnh chứng từ thanh toán</Label>
            <p className="text-xs text-gray-500">
              Upload ảnh chuyển khoản, biên lai hoặc ảnh nhận tiền mặt (tùy chọn)
            </p>

            {!receiptPreview && !isProcessing && <RecoveredPicker onBusyChange={setIsUploading} bucket="payment-receipts" field={'invoice:' + invoice.id} policy="evidence"
              onUse={(url, item) => acceptReceiptFile(restoredReceipt(url, item))} />}
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              disabled={isProcessing}
              onChange={handleFileSelect}
            />
            {!receiptPreview ? (
              <button
                type="button"
                aria-label="Chọn ảnh chứng từ thanh toán"
                disabled={isProcessing}
                className="w-full border-2 border-dashed border-gray-300 rounded-lg p-6 text-center cursor-pointer hover:border-primary hover:bg-gray-50 transition-colors disabled:opacity-60"
                onClick={() => fileInputRef.current?.click()}
                onDragOver={event => event.preventDefault()}
                onDrop={event => {
                  event.preventDefault();
                  const file = event.dataTransfer.files[0];
                  if (file && !isProcessing) acceptReceiptFile(file);
                }}
                {...receiptPasteHandlers}
              >
                <Upload className="h-8 w-8 mx-auto text-gray-400 mb-2" />
                <span className="block text-sm text-gray-600">
                  Click để chọn ảnh, kéo thả hoặc Ctrl+V để dán
                </span>
                <span className="block text-xs text-gray-400 mt-1">
                  Ảnh tối đa 5MB sau khi nén
                </span>
              </button>
            ) : (
              <div className="relative border rounded-lg overflow-hidden">
                <img
                  src={receiptPreview}
                  alt="Ảnh chứng từ thanh toán"
                  className="w-full max-h-48 object-contain bg-gray-100"
                />
                <div className="absolute top-2 right-2 flex gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    className="h-8 w-8 p-0"
                    aria-label="Đổi ảnh chứng từ"
                    disabled={isProcessing}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <Image className="h-4 w-4" />
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="destructive"
                    className="h-8 w-8 p-0"
                    aria-label="Gỡ ảnh chứng từ"
                    disabled={isProcessing}
                    onClick={handleRemoveImage}
                  >
                    <X className="h-4 w-4" />
                  </Button>
                </div>
                <div className="p-2 bg-gray-50 border-t">
                  <p className="text-xs text-gray-600 truncate">
                    {receiptImage?.name}
                  </p>
                </div>
              </div>
            )}
          </div>

          {/* Payment Preview */}
          {totalPaid > 0 && (
            <div className="bg-blue-50 border-2 border-blue-200 p-4 rounded-md space-y-3">
              <h4 className="font-bold text-blue-900">Sau khi thanh toán:</h4>

              <div className="space-y-2 text-sm">
                <div className="flex justify-between">
                  <span className="text-gray-700">{debts ? 'Trừ vào nợ lần này' : 'Đã thanh toán:'}</span>
                  <span className="font-medium text-green-600">{formatCurrency(newPaidAmount)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-gray-700">Còn lại:</span>
                  <span className={`font-medium ${newOutstanding > 0 ? 'text-orange-600' : 'text-gray-500'}`}>
                    {formatCurrency(willRound ? 0 : Math.max(0, newOutstanding))}
                  </span>
                </div>
                {(previewActualChange > 0 || overpayAmount > 0) && (
                  <div className="flex justify-between">
                    <span className="text-gray-700">{watchedKeepAsCredit ? 'Giữ nợ khách:' : 'Tiền thực thối:'}</span>
                    <span className="font-medium text-blue-600">{formatCurrency(watchedKeepAsCredit ? overpayAmount : previewActualChange)}</span>
                  </div>
                )}
                {willRound && !previewError && (
                  <div className="flex justify-between text-amber-700"><span>Khoản bỏ qua:</span><b>{formatCurrency(roundingAmount)}</b></div>
                )}
                <div className="flex justify-between border-t pt-2">
                  <span className="text-gray-700">Trạng thái mới:</span>
                  <span className="font-bold text-blue-900">
                    {willBePaid && (
                      <span className="flex items-center gap-1 text-green-600">
                        <CheckCircle className="h-4 w-4" />
                        Đã thanh toán
                      </span>
                    )}
                    {willBePartialPaid && 'Trả 1 phần'}
                  </span>
                </div>
              </div>

              {willBePaid && (
                <Alert className="bg-green-50 border-green-200">
                  <CheckCircle className="h-4 w-4 text-green-600" />
                  <AlertDescription className="text-green-800 text-sm">
                    {willRound
                      ? `Còn thiếu ${formatCurrency(roundingAmount)} (< 10.000 ₫) — hệ thống tự làm tròn, ghi nhận vào sổ "Làm tròn tiền thiếu" và đánh dấu hoá đơn Đã thanh toán đủ.`
                      : overpayAmount > 0
                        ? watchedKeepAsCredit
                          ? `Hóa đơn sẽ được thanh toán đủ và giữ ${formatCurrency(overpayAmount)} làm credit trừ kỳ sau.`
                          : `Hóa đơn sẽ được thanh toán đủ và thối lại ${formatCurrency(previewActualChange)} qua sổ đã chọn.`
                        : 'Hóa đơn sẽ được đánh dấu là đã thanh toán đầy đủ'}
                  </AlertDescription>
                </Alert>
              )}

              {roundingBlockedByDeposit && (
                <Alert className="bg-amber-50 border-amber-200">
                  <AlertDescription className="text-amber-800 text-sm">
                    Còn thiếu {formatCurrency(newOutstanding)} thuộc phần tiền cọc nên hệ thống không làm tròn; hóa đơn sẽ giữ trạng thái trả một phần.
                  </AlertDescription>
                </Alert>
              )}
            </div>
          )}

          {previewError && <Alert variant="destructive"><AlertDescription>{previewError}</AlertDescription></Alert>}

          {/* Notes */}
          <div className="space-y-2">
            <Label htmlFor="notes">Ghi chú</Label>
            <Textarea
              id="notes"
              {...register('notes')}
              placeholder="Ghi chú về khoản thanh toán..."
              rows={3}
            />
          </div>

          {submitError && <p role="alert" className="text-sm text-destructive">{submitError}</p>}
          <DialogFooter className="max-sm:group-has-[[data-bank-status]]/record:sticky bottom-0 z-10 max-sm:group-has-[[data-bank-status]]/record:flex-row max-sm:group-has-[[data-bank-status]]/record:gap-2 bg-background max-sm:group-has-[[data-bank-status]]/record:py-2 max-sm:group-has-[[data-bank-status]]/record:[&>button]:min-h-11">
            <Button
              type="button"
              variant="outline"
              onClick={handleClose}
              disabled={isProcessing}
            >
              Hủy
            </Button>
            <Button
              type="submit"
              disabled={isProcessing || reconcileRequired || !!debtIssue || receivingBlocksSubmit}
            >
              {isProcessing ? (
                <>
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                  Đang xử lý...
                </>
              ) : (
                'Ghi nhận thanh toán'
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>

      {/* Thu trùng: hoá đơn vừa được thu cùng số tiền trong 30 phút. */}
      <AlertDialog
        open={asking}
        onOpenChange={(v) => {
          if (!v) setDuplicateAsk(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{duplicateAsk?.tender ? 'Kiểm tra số tiền khách đưa' : 'Có thể đang thu trùng'}</AlertDialogTitle>
            <AlertDialogDescription>{duplicateAsk?.question}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{duplicateAsk?.tender ? 'Sửa lại' : 'Không thu'}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (!asking || !duplicateAsk) return;
                if (duplicateAsk.tender) amountAckRef.current = duplicateAsk.fingerprint;
                else duplicateAckRef.current = duplicateAsk.fingerprint;
                setDuplicateAsk(null);
                void handleSubmit(onSubmit, onInvalid)();
              }}
            >
              {duplicateAsk?.tender ? `Đúng, khách đưa ${duplicateAsk.tender}` : 'Vẫn thu tiếp'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Dialog>
  );
};

export default RecordPaymentDialog;
