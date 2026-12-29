import { canRoundContract, debtForInvoice, previousMonths, totalDue, type ContractDebt } from '@/lib/contractCollection';
import { contractDuplicate } from '@/lib/contractCollectionRpc';
import { DebtNotice } from '@/components/invoices/DebtNotice';
import { ContractAllocation } from '@/components/invoices/ContractAllocation';
import type { TransferDraft } from '@/lib/bank-reconcile/transfer';
import { useEffect, useRef, useState } from 'react';
import { quickCollectFailureMessage } from '@/lib/quickCollectFeedback';
import { scrollToNotice } from '@/lib/formErrors';
import { voucherOutcomeUnknown } from '@/lib/voucherFeedback';
import type { BulkPaymentResult } from '@/hooks/useBulkRecordPayment';
import { toast } from 'sonner';
import { Check, ChevronRight, Phone, StickyNote, Undo2 } from 'lucide-react';
import {
  collectStatus,
  STATUS_META,
  fmtBillingMonth,
  fmtFull,
  fmtShort,
  todayISO,
  remainingOf,
  repCustomer,
  telUrl,
  latestLivePayment,
} from '@/lib/collect';
import { useQuickCollect } from '@/hooks/useQuickCollect';
import { useInvoiceItemsLite } from '@/hooks/useCollectionReport';
import { deriveInvoiceDepositDue } from '@/lib/paymentRecordRpc';
import { useDeletePayment } from '@/hooks/useDeletePayment';
import { useHopPhieu } from '@/components/thu-chi/useHopPhieu';
import { fetchCollectionVoucherId, fetchRecentInvoiceCollections } from '@/hooks/useCollectionTenders';
import { useUpdateInvoiceNote } from '@/hooks/useUpdateInvoiceNote';
import { useInvoice } from '@/hooks/useInvoices';
import { useMyPermissions } from '@/hooks/useMyPermissions';
import { reconcileAfterPayment } from '@/lib/bank-reconcile/collection';
import { useReconcile } from '@/lib/bank-reconcile/context';
import { canUse } from '@/lib/permissionPages';
import { getInvoiceEditMode } from '@/lib/invoiceUtils';
import { duplicateCollectionQuestion, findRecentDuplicateCollection } from '@/lib/duplicateCollection';
import { customerTenderLabel, largeOverpayQuestion } from '@/lib/collectPlan';
import { useCollectionQuestion } from '@/hooks/useCollectionQuestion';
import { REVISION_REASON_MAX, REVISION_REASON_MIN } from '@/lib/incomeExpenseRevision';
import EditInvoiceDialog from '@/components/invoices/EditInvoiceDialog';
import { Button } from '@/components/ui/button';
import { InlineSkeleton, LoadingState } from '@/components/loading/LoadingState';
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
import { uploadReceiptToStorage } from '@/lib/receiptUpload';
import { startCollectionTiming } from '@/lib/collectionTiming';
import { InvoiceDetailCard } from './InvoiceDetailCard';
import { CustomerCreditRefund } from '@/components/invoices/CustomerCreditRefund';
import { CollectKeypad } from './CollectKeypad';
import { CollectPayForm, type PayFormState, type PayFormSubmit } from './CollectPayForm';
import { NoteEditor } from './NoteEditor';
import type { CollectorEntry } from '@/hooks/useInvoiceCollectors';
import type { InvoiceWithRelations } from '@/types/invoice';

interface Props {
  initial?: TransferDraft;
  contractDebts?: ContractDebt[];
  contractStatus?: 'loading' | 'failed' | 'ready';
  retryContractDebts?: () => void;
  invoice: InvoiceWithRelations | null;
  show: boolean;
  /** keypad = mở từ nút "Thu 1P" (sheet gọn); view = tap ô (sheet đầy đủ). */
  mode: 'view' | 'keypad';
  /** Lịch sử ai thu bao nhiêu của hoá đơn đang mở. */
  collectors?: CollectorEntry[];
  canRecordPayment: boolean;
  /** Quyền hoàn tác phiếu thu (mặc định = canRecordPayment). */
  canUndo?: boolean;
  prev: InvoiceWithRelations | null;
  next: InvoiceWithRelations | null;
  onClose: () => void;
  onNavigate: (inv: InvoiceWithRelations) => void;
}

export function CollectDrawer({
  initial,
  contractDebts: latestDebts,
  contractStatus,
  retryContractDebts,
  invoice,
  show,
  mode,
  collectors = [],
  canRecordPayment,
  canUndo = canRecordPayment,
  prev,
  next,
  onClose,
  onNavigate,
}: Props) {
  // Sổ quỹ + sổ nhận tiền chỉ tải khi sheet thực sự mở (drawer luôn mounted để
  // chạy animation); sổ nhận đọc theo toà của hoá đơn đang mở.
  const { collect, receiving, receivingBlockFor, changeAccountNameFor, isCollecting, reloadReceiving } =
    useQuickCollect({ invoice });
  // Huỷ lần thu: đúng hộp Huỷ của trang Thu chi, mở trên phiếu thu của lần đó.
  const { huy: moHopHuy, hop: hopPhieu } = useHopPhieu();
  const [dangTimPhieu, setDangTimPhieu] = useState(false);
  // Khoản thu kiểu cũ (trước 28/07) không có lần thu: hoàn tác ngay tại đây, phải gõ lý do thật (≥ 8 ký tự).
  const deletePayment = useDeletePayment();
  const [undoOpen, setUndoOpen] = useState(false);
  const [undoReason, setUndoReason] = useState('');
  const [undoReasonError, setUndoReasonError] = useState('');
  const undoReasonRef = useRef<HTMLTextAreaElement>(null);
  // Thu trùng: hỏi lại khi hoá đơn vừa có khoản thu CÙNG số tiền trong 30 phút.
  const [dupAsk, setDupAsk, asking] = useCollectionQuestion<{ question: string; tender?: string; run: () => Promise<void> }>();
  const amountAckRef = useRef<string | null>(null);
  const [checkingDup, setCheckingDup] = useState(false);
  const updateNote = useUpdateInvoiceNote();
  const { data: permissions } = useMyPermissions();
  const reconcile = useReconcile();
  const canEditInvoice = canUse(permissions, 'invoices', 'edit');
  const [editNoteOpen, setEditNoteOpen] = useState(false);
  const { data: fullInvoice, isLoading: loadingInvoice, isError: invoiceError } = useInvoice(editNoteOpen ? invoice?.id : undefined);

  const undoTarget = invoice ? latestLivePayment(invoice) : null;

  const compact = mode === 'keypad';
  // Chi tiết hoá đơn nạp lazy — list /thu-tien không còn kéo invoice_items.
  const { data: lazyItems = [], isLoading: loadingItems, isError: itemsError } = useInvoiceItemsLite(
    invoice ? invoice.id : undefined,
  );
  // entered = null → mặc định "điền sẵn đúng số còn phải thu"; chuỗi = số (nghìn) tự nhập.
  const [entered, setEntered] = useState<string | null>(null);
  const [keepAsCredit, setKeepAsCredit] = useState(false);
  const [changeAmount, setChangeAmount] = useState<number | null>(null);
  const [noteDraft, setNoteDraft] = useState('');
  const [uploading, setUploading] = useState(false);
  // Trạng thái form thu (báo lên từ CollectPayForm) — nút xanh dưới cùng submit.
  const [payState, setPayState] = useState<PayFormState | null>(null);
  const [failure, setFailure] = useState('');
  const [receiptError, setReceiptError] = useState('');
  const [validationAttempt, setValidationAttempt] = useState(0);
  const blockedInvoices = useRef(new Map<string,string>());
  const uploadedFiles = useRef(new WeakMap<File,string>());
  const checkingRef = useRef(false);
  const writingRef = useRef(false);
  const [writing, setWriting] = useState(false);
  // Khi danh sách phòng đổi, lần đọc mới có thể chưa có dữ liệu. Chỉ giữ
  // số mặc định của đúng tờ đang mở, tuyệt đối không lấy nợ của phòng khác.
  const reading = !!invoice?.contract_id && (contractStatus === 'loading' || contractStatus === 'failed');
  const lastReady = useRef<{ id: string; debts?: ContractDebt[] } | null>(null);
  useEffect(() => {
    if (!invoice || lastReady.current?.id !== invoice.id) lastReady.current = null;
    if (invoice && !reading) lastReady.current = { id: invoice.id, debts: latestDebts };
  }, [invoice, reading, latestDebts]);
  const previous = invoice && lastReady.current?.id === invoice.id ? lastReady.current : null;
  const contractDebts = reading ? previous?.debts : latestDebts;
  const remaining = !invoice ? 0 : contractDebts ? totalDue(contractDebts) : remainingOf(invoice);

  useEffect(() => {
    amountAckRef.current = null;
    setDupAsk(null);
  }, [show, invoice?.id, mode, remaining, entered, keepAsCredit, payState?.total, payState?.keepAsCredit, setDupAsk]);

  useEffect(() => {
    setEntered(null);
    setKeepAsCredit(false);
    setChangeAmount(null);
    setPayState(null);
    setNoteDraft(invoice?.notes ?? '');
    setEditNoteOpen(false);
    setUndoOpen(false);
    setUndoReason('');
    setUndoReasonError('');
    setFailure(blockedInvoices.current.get(invoice?.id ?? '') ?? '');
    setReceiptError('');
  }, [invoice?.id, mode]);

  // Giữ DOM khi đóng (chạy animation translateY); chỉ bỏ render khi đã unmount.
  if (!invoice) {
    return (
      <>
        <div className="sheet-scrim" />
        <div className="sheet" />
      </>
    );
  }

  // Tên sổ thối org-scoped theo HĐ đang mở (invoice đã chắc chắn non-null tại đây).
  const changeAccountName = changeAccountNameFor(invoice);
  const contractIssue = !invoice.contract_id ? null : contractStatus === 'loading' ? 'Đang kiểm tra các tháng còn nợ…'
    : contractStatus === 'failed' ? 'Chưa tải được công nợ của hợp đồng. Tải lại trước khi thu.'
    : contractDebts?.length === 0 && collectStatus(invoice) !== 'paid' ? 'Hợp đồng đã hết nợ.' : null;
  const st = collectStatus(invoice);
  const meta = STATUS_META[st];
  const rep = repCustomer(invoice);
  const code = invoice.room?.name ?? '?';
  const fullCode = invoice.building?.name ? `${invoice.building.name} - ${code}` : code;
  const badgeStyle = {
    background: `var(--c-${st}-bg)`,
    color: `var(--c-${st})`,
    border: `1px solid var(--c-${st}-line)`,
  };

  // Thu nhanh từ bàn phím (TM). Đúng/thiếu → đường 1-chạm (cap, tự làm tròn);
  // dư → đường nhiều dòng để cho phép thối lại / giữ nợ khách.
  const pristine = entered === null;
  const enteredVal = pristine
    ? Math.max(0, Math.round(remaining))
    : (parseInt(entered, 10) || 0) * 1000;
  const applied = compact ? Math.min(remaining, enteredVal - (changeAmount ?? 0))
    : (payState?.total ?? remaining) - (payState?.payload?.changeAmount ?? 0);
  const allowRounding = !loadingItems && !itemsError && (contractDebts
    ? canRoundContract(contractDebts, applied)
    : deriveInvoiceDepositDue({ ...invoice, invoice_items: lazyItems }) === 0);
  const residual = remaining - applied;
  const prior = previousMonths(contractDebts ?? [], invoice.billing_month);
  const current = debtForInvoice(contractDebts, invoice.id, invoice.status, remainingOf(invoice));
  const allocation = contractIssue ? <div role="status" className="pf-hint px-4">
      {contractIssue}
      {contractStatus === 'failed' && retryContractDebts &&
        <button type="button" className="ml-2 font-semibold underline" onClick={retryContractDebts}>Thử lại</button>}
    </div>
    : contractDebts?.length ? <div className="px-4">
      <DebtNotice rows={prior} current={current} throughMonth={invoice.billing_month} />
      {canRecordPayment && st !== 'paid' &&
        <ContractAllocation rows={contractDebts} amount={applied}
          rounding={allowRounding && residual > 0 && residual < 10000 ? residual : 0} />}
    </div> : null;
  const blocked = !!contractIssue || blockedInvoices.current.has(invoice.id);
  const showForm = !contractIssue || (reading && !!previous);
  const busy = writing || checkingDup || isCollecting || uploading || deletePayment.isPending || asking;
  const closeWhenIdle = () => { if (!busy && !writingRef.current && !checkingRef.current) onClose(); };
  const reportFailure = (error:unknown) => {
    const message = quickCollectFailureMessage(error);
    setFailure(message);
    if (voucherOutcomeUnknown(error)) blockedInvoices.current.set(invoice.id,message);
  };
  const readOutcome = (result:BulkPaymentResult):boolean => {
    if (!result || !Array.isArray(result.ok) || !Array.isArray(result.failures)) {reportFailure(new TypeError('Invalid collection result'));return false;}
    if (result.failures.length) {
      const message=result.failures.map(item => item.message).join(' ');
      setFailure(message);
      if (result.failures.some(item => item.outcomeUnknown)) blockedInvoices.current.set(invoice.id,message);
      return false;
    }
    if (!result.ok.includes(invoice.id)) {reportFailure(new TypeError('Unconfirmed invoice collection'));return false;}
    toast.success(result.transfers?.some(row => row.recovered)
      ? 'Đã xác nhận lần thu trước. Không tạo khoản thu mới.'
      : contractDebts ? 'Đã ghi nhận khoản thu cho hợp đồng.'
      : `Đã ghi nhận khoản thu cho hóa đơn ${invoice.invoice_number || fullCode}.`);
    reconcileAfterPayment(() => reconcile?.afterSave(invoice.organization_id, result.transfers));
    return true;
  };
  /**
   * Thu trùng (đợt 1 sửa phiếu): trước khi ghi, hoá đơn vừa có khoản thu CÒN HIỆU
   * LỰC cùng tổng tiền trong 30 phút ⇒ hỏi lại, nêu giờ thu + người thu. Không đọc
   * được lịch sử thu thì dừng và yêu cầu tải lại để tránh ghi nhận trùng.
   */
  const guardDuplicate = async (grossAmount: number, run: (timing: ReturnType<typeof startCollectionTiming>, confirmed?: boolean) => Promise<void>, day = todayISO()) => {
    if (checkingRef.current || writingRef.current || blocked) return;
    const timing = startCollectionTiming('drawer');
    checkingRef.current = true;
    setFailure('');
    setCheckingDup(true);
    let question: string | null = null;
    try {
      const recent = await fetchRecentInvoiceCollections([invoice.id]);
      const dup = findRecentDuplicateCollection(recent, grossAmount, Date.now());
      if (dup) question = duplicateCollectionQuestion(dup);
      if (contractDebts) question = (await contractDuplicate(invoice.id, day, grossAmount)) ?? question;
    } catch (e) {
      console.error('Recent invoice collection check failed', e);
      setFailure('Chưa kiểm tra được các khoản thu gần đây. Tải lại hóa đơn để tránh ghi nhận trùng.');
      return;
    } finally {
      checkingRef.current = false;
      setCheckingDup(false);
    }
    if (question) {
      setDupAsk({ question, run: () => run(startCollectionTiming('drawer'), true) });
      return;
    }
    await run(timing);
  };

  const collectKeypad = async (timing: ReturnType<typeof startCollectionTiming>, duplicateConfirmed = false) => {
    if (writingRef.current || blocked) return;
    writingRef.current = true; setWriting(true);
    try {
      const res =
        enteredVal > remaining || (changeAmount ?? 0) > 0
          ? await collect({
              invoice,
              contractDebts, duplicateConfirmed,
              allowRounding,
              lines: [{ method: 'TM' as const, amount: enteredVal }],
              keepAsCredit: keepAsCredit && !!invoice.contract_id,
              changeAmount: keepAsCredit ? undefined : changeAmount ?? undefined,
              notes: noteDraft,
            })
          : await collect({ invoice, contractDebts, duplicateConfirmed, amount: enteredVal, notes: noteDraft, allowRounding });
      if (readOutcome(res)) {
        onClose();
        timing.feedbackShown();
      }
    } catch (e) {
      reportFailure(e);
    } finally {writingRef.current=false;setWriting(false);}
  };
  const guardAmount = async (gross: number, credit: boolean, run: Parameters<typeof guardDuplicate>[1], day = todayISO()) => {
    if (busy || checkingRef.current || writingRef.current || blocked) return;
    const question = largeOverpayQuestion(gross, remaining, credit);
    const fingerprint = JSON.stringify([invoice.id, gross, remaining, credit]);
    if (question && amountAckRef.current !== fingerprint) {
      setDupAsk({ question, tender: customerTenderLabel(gross), run: () => {
        amountAckRef.current = fingerprint;
        return guardDuplicate(gross, run, day);
      } });
      return;
    }
    await guardDuplicate(gross, run, day);
  };

  const submitKeypad = async () => {
    if (enteredVal <= 0) return;
    // Bàn phím là tiền mặt: thiếu sổ tiền mặt riêng thì chặn trước khi hỏi gì thêm.
    const blocked = receivingBlockFor('TM');
    if (blocked) {
      toast.error(blocked);
      return;
    }
    await guardAmount(enteredVal, keepAsCredit && !!invoice.contract_id, collectKeypad);
  };

  const saveNote = () => {
    if (!canEditInvoice || getInvoiceEditMode(invoice) !== 'draft') return;
    if ((invoice.notes ?? '') === noteDraft) return;
    updateNote.mutate({ invoice_id: invoice.id, notes: noteDraft }, { onError: () => toast.error('Chưa lưu được ghi chú. Tải lại hóa đơn và thử lại.') });
  };

  // Lần thu kiểu mới: mở hộp Huỷ của phiếu thu. Khoản thu kiểu cũ: mở ô lý do ngay dưới, ghi đủ 8 ký tự rồi mới xác nhận.
  const undoReasonLength = undoReason.trim().length;
  const undoReasonOk = undoReasonLength >= REVISION_REASON_MIN && undoReasonLength <= REVISION_REASON_MAX;
  const openUndo = async () => {
    if (!undoTarget) return;
    if (undoTarget.collection_id) {
      setDangTimPhieu(true);
      try {
        const voucherId = await fetchCollectionVoucherId(undoTarget.collection_id);
        if (!voucherId) throw new Error('Lần thu này không có phiếu thu.');
        moHopHuy({ id: voucherId, organizationId: invoice.organization_id });
      } catch {
        toast.error('Chưa mở được phiếu thu của lần thu này. Kiểm tra mạng rồi thử lại.');
      } finally {
        setDangTimPhieu(false);
      }
      return;
    }
    setUndoReason('');
    setUndoReasonError('');
    setUndoOpen(true);
  };
  const doUndo = () => {
    if (!undoTarget || deletePayment.isPending) return;
    if (!undoReasonOk) {
      setUndoReasonError(`Nhập lý do hoàn tác, ít nhất ${REVISION_REASON_MIN} ký tự và không quá ${REVISION_REASON_MAX} ký tự.`);
      undoReasonRef.current?.focus();
      undoReasonRef.current?.scrollIntoView?.({block:'center'});
      return;
    }
    setUndoReasonError('');
    deletePayment.mutate(
      {
        payment_id: undoTarget.id,
        reason: undoReason.trim(),
      },
      {
        onSuccess: () => {
          setUndoOpen(false);
          setUndoReason('');
    setUndoReasonError('');
        },
      },
    );
  };

  const doCall = () => {
    if (rep.phone) window.location.href = telUrl(rep.phone);
  };

  // Chứng từ đã chọn phải tải thành công trước khi ghi nhận khoản thu.
  const submitPayForm = (payload: PayFormSubmit) => {
    const gross = payload.lines.reduce((s, l) => s + (Number(l.amount) || 0), 0);
    return guardAmount(gross, !!payload.keepAsCredit, (timing, confirmed) => runPayForm(payload, timing, confirmed), payload.paymentDate);
  };

  const runPayForm = async ({ lines, keepAsCredit, changeAmount, paymentDate, receiptFile }: PayFormSubmit, timing: ReturnType<typeof startCollectionTiming>, duplicateConfirmed = false) => {
    if (writingRef.current || blocked) return;
    writingRef.current=true;setWriting(true);setReceiptError('');
    try {
      let url: string | null = receiptFile ? uploadedFiles.current.get(receiptFile) ?? null : null;
      if (receiptFile && !url) {
        setUploading(true);
        try {
          url = await uploadReceiptToStorage(receiptFile);
          if (!url) throw new TypeError('Missing receipt upload result');
          uploadedFiles.current.set(receiptFile,url);
          timing.receiptReady();
        } catch (error) {
          console.error('Collection receipt upload failed',error);
          setReceiptError(`Chưa tải được chứng từ ${receiptFile.name}. Khoản thu chưa được gửi. Giữ ảnh và thử tải lại.`);
          return;
        } finally {
          setUploading(false);
        }
      }
      const result = await collect({
        invoice,
        contractDebts, duplicateConfirmed,
        allowRounding,
        lines,
        keepAsCredit,
        changeAmount,
        notes: noteDraft,
        receiptImageUrl: url,
        paymentDate,
        // Sổ nhận người thu chọn ở từng dòng (mỗi hình thức tối đa 1 dòng);
        // collect chỉ nhận sổ nằm trong danh sách máy chủ cho phép.
        accountOverrides: Object.fromEntries(
          lines
            .filter((line) => line.accountId)
            .map((line) => [line.method, line.accountId as string]),
        ),
      });
      if (readOutcome(result)) timing.feedbackShown();
      // Thu xong → invoice cập nhật (remaining 0) → form tự ẩn, hiện "Đã thu đủ".
    } catch (e) {
      reportFailure(e);
    } finally {writingRef.current=false;setWriting(false);}
  };

  // Sổ nhận tiền (máy chủ): đang nạp / lỗi thì chưa cho thu, nói rõ vì sao. Đang nạp:
  // khối xám thay chỗ bàn phím/form thu (chủ chốt 02/10/2026) — vẫn chưa cho thu.
  const receivingStatus = receiving.error
    ? <div role="alert" className="pf-hint err">{receiving.error}<Button variant="outline" onClick={() => void reloadReceiving?.()}>Tải lại sổ nhận tiền</Button></div>
    : receiving.loading
      ? <LoadingState label="sổ nhận tiền" rows={4} className="px-[18px] pt-3" />
      : null;
  // Bàn phím chỉ thu tiền mặt ⇒ thiếu sổ tiền mặt riêng thì thay bằng câu hướng dẫn.
  const keypadBlock = receivingStatus ? null : receivingBlockFor('TM');
  const itemsStatus = itemsError
    ? <p role="status" className="pf-hint">Không tải được chi tiết hóa đơn. Vui lòng đóng và mở lại.</p>
    : <LoadingState label="chi tiết hóa đơn" rows={4} className="px-[18px] pt-3" />;

  const keypad = loadingItems || itemsError ? itemsStatus : receivingStatus ? receivingStatus : keypadBlock ? (
    <p role="alert" className="pf-hint err">{keypadBlock}</p>
  ) : (
    <CollectKeypad
      remaining={remaining}
      entered={entered}
      onEntered={value => { setEntered(value); setChangeAmount(null); }}
      changeAmount={changeAmount}
      onChangeAmount={setChangeAmount}
      keepAsCredit={keepAsCredit}
      onKeepAsCreditChange={value => { setKeepAsCredit(value); setChangeAmount(null); }}
      canCredit={!!invoice.contract_id}
      allowRounding={allowRounding}
      changeAccountName={changeAccountName}
      confirming={isCollecting || checkingDup || writing}
      locked={blocked}
      onConfirm={submitKeypad}
    />
  );

  const dupDialog = (
    <AlertDialog open={asking} onOpenChange={(v) => { if (!v) setDupAsk(null); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{dupAsk?.tender ? 'Kiểm tra số tiền khách đưa' : 'Có thể đang thu trùng'}</AlertDialogTitle>
          <AlertDialogDescription>{dupAsk?.question}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{dupAsk?.tender ? 'Sửa lại' : 'Không thu'}</AlertDialogCancel>
          <AlertDialogAction
            onClick={() => {
              if (!asking) return;
              const run = dupAsk?.run;
              setDupAsk(null);
              if (run) void run();
            }}
          >
            {dupAsk?.tender ? `Đúng, khách đưa ${dupAsk.tender}` : 'Vẫn thu tiếp'}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );

  // ── Sheet gọn (Thu 1P): chỉ bàn phím + ghi chú ──
  if (compact) {
    return (
      <>
        <div className={'sheet-scrim' + (show ? ' show' : '')} onClick={closeWhenIdle} />
        <div className={'sheet compact' + (show ? ' show' : '')}>
          <div className="sheet-grab" />
          <div className="sheet-scroll">
            {failure && <p key={failure} ref={scrollToNotice} role="alert" className="pf-hint err">{failure}</p>}
            <div className="qp-head">
              <div className="qp-room">{code}</div>
              <div className="qp-rem">
                Còn phải thu <b>{fmtFull(remaining)}</b>
              </div>
            </div>
            <CustomerCreditRefund contractId={invoice.contract_id} buildingId={invoice.building_id} />
            {allocation}
            {showForm && keypad}
            <div className="is-note">
              <div className="ib-lbl">Ghi chú</div>
              <NoteEditor value={noteDraft} onChange={setNoteDraft} />
            </div>
          </div>
        </div>
        {dupDialog}
      </>
    );
  }

  // ── Sheet đầy đủ (tap ô) ──
  return (
    <>
      <div className={'sheet-scrim' + (show ? ' show' : '')} onClick={closeWhenIdle} />
      <div className={'sheet' + (show ? ' show' : '')}>
        <div className="sheet-grab" />
        <div className="sheet-scroll">
          {failure && <p key={failure} ref={scrollToNotice} role="alert" className="pf-hint err">{failure}</p>}
          {receiptError && <p role="alert" className="pf-hint err">{receiptError}</p>}
          <div className="is-head">
            <div>
              <div className="is-room">{fullCode}</div>
              <div className="is-sub">Kỳ {fmtBillingMonth(invoice.billing_month)}</div>
            </div>
            <span className="is-statbadge" style={badgeStyle}>
              <i className="bd" style={{ background: `var(--c-${st})` }} />
              {meta.label}
            </span>
          </div>

          <InvoiceDetailCard invoice={invoice} collectors={collectors} items={lazyItems} />
          {allocation}
          <CustomerCreditRefund contractId={invoice.contract_id} buildingId={invoice.building_id} />

          {getInvoiceEditMode(invoice) === 'adjustment' && <div className="is-note">
            <div className="ib-lbl">Ghi chú hóa đơn</div>
            <p>{invoice.notes || 'Chưa có ghi chú'}</p>
            {canEditInvoice && <Button type="button" variant="link" disabled={loadingInvoice} onClick={() => setEditNoteOpen(true)}>Điều chỉnh ghi chú hóa đơn</Button>}
            {loadingInvoice && <InlineSkeleton label="hóa đơn đầy đủ" width="10rem" />}
            {invoiceError && <p role="alert">Chưa tải được hóa đơn. Đóng và mở lại để thử lại.</p>}
          </div>}

          {canRecordPayment && st !== 'paid' && (
            <>
              <div className="is-note">
                <div className="ib-lbl">{getInvoiceEditMode(invoice) === 'draft' && canEditInvoice ? 'Ghi chú hóa đơn nháp' : 'Ghi chú khoản thu'}</div>
                <NoteEditor value={noteDraft} onChange={setNoteDraft} onBlur={saveNote} />
                {getInvoiceEditMode(invoice) !== 'draft' && <p className="text-xs text-muted-foreground">Ghi chú này được lưu cùng khoản thu khi bấm Thu.</p>}
              </div>
              {!showForm ? null : loadingItems || itemsError ? itemsStatus : receivingStatus ?? <CollectPayForm
                key={invoice.id}
                contractTotal={contractDebts ? remaining : undefined}
                initial={initial}
                probe={show && !blocked ? { org: invoice.organization_id, invoiceId: invoice.id, paid: invoice.paid_amount ?? 0 } : undefined}
                remaining={remaining}
                books={receiving.books}
                missingBookMessage={(m) => receivingBlockFor(m) ?? ''}
                changeAccountName={changeAccountName}
                canCredit={!!invoice.contract_id}
                allowRounding={allowRounding}
                onChange={setPayState}
                validationAttempt={validationAttempt}
                receiptError={receiptError}
                disabled={busy || blockedInvoices.current.has(invoice.id)}
              />}
            </>
          )}

          {/* Ghi chú chỉ-đọc khi đã thu đủ / không có quyền thu */}
          {getInvoiceEditMode(invoice) !== 'adjustment' && (!canRecordPayment || st === 'paid') && noteDraft && (
            <div className="is-note">
              <div className="ib-lbl">Ghi chú</div>
              <div className="note-display">
                <StickyNote />
                {noteDraft}
              </div>
            </div>
          )}

          {canUndo && (invoice.paid_amount ?? 0) > 0 && (
            <div className="is-sub-actions">
              {undoOpen && !undoTarget?.collection_id ? (
                <div className="ho-cancelbox" style={{ flexBasis: '100%' }}>
                  <textarea
                    ref={undoReasonRef}
                    className={"note-input" + (undoReasonError ? " border-red-500" : "")}
                    aria-invalid={!!undoReasonError}
                    aria-describedby={undoReasonError ? "collect-undo-reason-error" : undefined}
                    rows={2}
                    aria-label="Lý do hoàn tác"
                    maxLength={REVISION_REASON_MAX}
                    placeholder={`Lý do hoàn tác (bắt buộc, ít nhất ${REVISION_REASON_MIN} ký tự)…`}
                    value={undoReason}
                    onChange={(e) => setUndoReason(e.target.value)}
                    disabled={deletePayment.isPending}
                  />
                  {undoReasonError && <p id="collect-undo-reason-error" role="alert" className="pf-hint err">{undoReasonError}</p>}
                  <div className="ho-acts">
                    <button
                      type="button"
                      className="ho-btn danger"
                      disabled={deletePayment.isPending}
                      onClick={doUndo}
                    >
                      {deletePayment.isPending ? 'Đang hoàn tác…' : 'Xác nhận hoàn tác'}
                    </button>
                    <button
                      type="button"
                      className="ho-btn ghost"
                      disabled={deletePayment.isPending}
                      onClick={() => { setUndoOpen(false); setUndoReason(''); }}
                    >
                      Đóng
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  className="is-sub-btn undo"
                  disabled={deletePayment.isPending || dangTimPhieu}
                  onClick={() => void openUndo()}
                >
                  <Undo2 />
                  {undoTarget?.collection_id ? 'Huỷ lần thu gần nhất' : 'Hoàn tác'}
                </button>
              )}
            </div>
          )}
        </div>

        <div className="is-actions">
          <button
            type="button"
            className="is-nav prev"
            disabled={!prev || busy}
            onClick={() => !busy && prev && onNavigate(prev)}
          >
            <ChevronRight />
          </button>
          {st === 'paid' ? (
            <button type="button" className="btn-collect done">
              <Check />
              Đã thu đủ
            </button>
          ) : (
            <button
              type="button"
              className="btn-collect"
              disabled={!canRecordPayment || isCollecting || uploading || checkingDup || writing || blocked || loadingItems || itemsError || !!receivingStatus}
              onClick={() => { if (payState?.payload) void submitPayForm(payState.payload); else setValidationAttempt(value => value + 1); }}
            >
              {uploading ? 'Đang tải chứng từ…' : isCollecting || writing ? 'Đang ghi…' : checkingDup ? 'Đang kiểm…' : `Thu ${fmtShort(payState?.total ?? remaining)}`}
              {payState && payState.overpay > 0 && (
                <small>
                  {payState.keepAsCredit ? 'nợ khách ' : 'thối '}
                  {fmtShort(payState.overpay)}
                </small>
              )}
            </button>
          )}
          <button type="button" className="is-icon call" disabled={!rep.phone} onClick={doCall}>
            <Phone />
          </button>
          <button
            type="button"
            className="is-nav"
            disabled={!next || busy}
            onClick={() => !busy && next && onNavigate(next)}
          >
            <ChevronRight />
          </button>
        </div>
      </div>
      {editNoteOpen && fullInvoice && <EditInvoiceDialog open onOpenChange={setEditNoteOpen} invoice={fullInvoice} />}
      {dupDialog}
      {hopPhieu}
    </>
  );
}

export default CollectDrawer;
