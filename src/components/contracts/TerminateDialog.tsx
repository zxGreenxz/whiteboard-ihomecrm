import { useTransferCharges } from '@/hooks/useRoomTransferElectric';
import { pendingElectricLines } from '@/lib/roomTransferElectric';
import { useContractRenewalPrices } from '@/hooks/contracts/useContractRenewalPrices';
import { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { CurrencyInput } from "@/components/ui/currency-input";
import { DateInput } from "@/components/ui/date-input";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Loader2, ArrowLeft, ReceiptText, Undo2, Save } from "lucide-react";
import { toast } from "sonner";
import { LoadingState } from "@/components/loading/LoadingState";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";

import {
  terminateForfeitFormSchema,
  terminateMoveOutFormSchema,
} from "@/lib/contractValidation";
import type {
  TerminateForfeitFormData,
  TerminateMoveOutFormData,
} from "@/lib/contractValidation";
import type { ContractWithRelations } from "@/types/contract";
import { useConfirmContractReturn, useFinalizeContractExitCase, useUpdateContractExitKind } from '@/hooks/useContractExitCases';
import type { ContractExitCase, ExitKind, ExitSettlementInput } from '@/lib/contractExitCases';
import { DepositComparison, excessDeposit, useComparedContract } from './DepositComparison';
import { ContractReturnStep } from './ContractReturnStep';
import type { MeterBoundaryInput } from '@/lib/contractMeterBoundaries';
import { useUnpaidInvoices, type ContractDebtRow } from "@/hooks/useContracts";
import { useExcessAmount } from "@/hooks/useInvoices";
import { useAccounts } from "@/hooks/useAccounts";
import { useReceivingCashbooks } from "@/hooks/useReceivingCashbooks";
import { useOrganization } from "@/contexts/OrganizationContext";
import { useAuth } from "@/hooks/useAuth";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { TerminationExtraCharges, type SuggestedChargeRow } from "./TerminationExtraCharges";
import { TerminationRefundItems } from "./TerminationRefundItems";
import type { ExtraChargeItem, RefundItem } from "@/lib/contractValidation";
import {
  DEPOSIT_RETAINED_LABEL, computeTerminationSettlement, depositFloor, resolveDepositRetention, withDepositRetainedLine,
} from "@/lib/terminationSettlement";
import { todayISO } from '@/lib/collect';
import { useContractExitEarlyTerms } from '@/hooks/contracts/useContractExitEarlyTerms';
import {
  brokerFeeLine, contractNumberLabel, isTransferReason, refundFromHandoverDate, withBrokerFeeLine,
  type ContractExitEarlyTerms, type EarlyReason,
} from '@/lib/contractExitEarlyTerms';
import { exitSupportSettlementNote } from '@/lib/contractExitSupport';
import { ExitEarlyTermsPanel } from './ExitEarlyTermsPanel';
import { ExitCommissionForm } from './ExitCommissionForm';
import { useContractAssetHandovers } from '@/hooks/useAssetHandovers';
import { suggestedCharges } from '@/lib/assetHandover';
import { ExitHandoverStatus } from './assets/ExitHandoverStatus';
import { HandoverSaveStep } from './assets/HandoverSaveStep';
import { ReturnAssetsBlock } from './assets/ReturnAssetsBlock';
import { exitCheckOut, useReturnLines } from './assets/useHandoverLines';
import { handoverSteps, useHandoverSave } from './assets/useHandoverSave';
import { BrokerFeeEditDialog } from './BrokerFeeEditDialog';
import { useContractExitSettlementDraft, useDiscardContractExitSettlementDraft, useSaveContractExitSettlementDraft } from '@/hooks/useContractExitSettlementDrafts';
import {
  EXIT_SETTLEMENT_DRAFT_SCHEMA, draftSavedBy, exitSettlementDraftErrorMessage, exitSettlementDraftPayloadSchema,
  type ExitSettlementDraftSections, type ExtraChargesDraft, type RefundItemsDraft,
} from '@/lib/contractExitSettlementDrafts';

interface TerminateDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  contract: ContractWithRelations;
  exitCase?: ContractExitCase;
  /** Mở từ "Mở bản nháp": điền lại form từ nháp đã lưu của hồ sơ (đọc mới lúc mở). */
  resumeDraft?: boolean;
}

const EMPTY_DRAFT: ExitSettlementDraftSections = { extra: null, refund: null, moveOut: null };
const EMPTY_START = { kind: null, sections: EMPTY_DRAFT };

// Số điện cuối chỉ nhập MỘT lần ở bước quyết toán ("Tiền điện (chốt số)"): server ghi số chốt rồi tự
// ghi mốc trả phòng từ số đó (20261008025958). Bước trả phòng không hỏi lại (chủ chốt 08/10/2026).
const MOVE_OUT_BOUNDARY: MeterBoundaryInput = { state: 'MISSING', reason: 'Số cuối nhập ở bước quyết toán (Tiền điện chốt số)' };

// Format number as VND
function formatVND(value: number): string {
  return new Intl.NumberFormat("vi-VN").format(value);
}

export function TerminateDialog({
  open,
  onOpenChange,
  contract: original,
  exitCase,
  resumeDraft = false,
}: TerminateDialogProps) {
  const comparison = useComparedContract(original);
  const { contract } = comparison;
  // Bước 4: đã trả phòng, chỉ còn biên bản tài sản chưa lưu.
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [kind, setKind] = useState<ExitKind | null>(null);
  const [actualDate, setActualDate] = useState('');
  const [changeReason, setChangeReason] = useState('');
  const [returnNote, setReturnNote] = useState('');
  // Thanh lý mới, "Trả phòng trước hạn": một trong ba trường hợp (bắt buộc), nhờ sale kèm tên sale.
  const [earlyReason, setEarlyReason] = useState<EarlyReason | null>(null);
  const [saleName, setSaleName] = useState('');
  const [presetChange, setPresetChange] = useState<EarlyReason | null>(null);
  const commissionNext = useRef(false);
  const requestKeys = useRef(new Map<string, string>());
  const confirmReturn = useConfirmContractReturn();
  const finalizeExit = useFinalizeContractExitCase();
  const updateKind = useUpdateContractExitKind();
  const kindKeys = useRef(new Map<string, string>());
  // Trường hợp trả phòng trước hạn của hồ sơ đã ghi (bảng contract_exit_early_terms). Chưa đọc xong thì khoá nút như
  // khi chờ công nợ: quyết toán thiếu dòng phí môi giới sẽ bị máy chủ từ chối.
  const earlyQuery = useContractExitEarlyTerms(exitCase ? { exitCaseId: exitCase.id } : null, open && !!exitCase);
  const earlyTerms: ContractExitEarlyTerms | null = earlyQuery.data?.[0] ?? null;
  const earlyUnavailable = !!exitCase && step !== 3 && (earlyQuery.isPending || earlyQuery.isError);

  // Kiểm đồ khách trả: thanh lý mới ghi ngay sau khi trả phòng xong; hồ sơ đã có thì đọc biên bản trả phòng của hồ sơ.
  const returned = useReturnLines(contract.id, contract.room_id, open && !exitCase);
  const resetReturned = returned.reset;
  const [returnPhotos, setReturnPhotos] = useState<string[]>([]);
  const [photosPending, setPhotosPending] = useState(false);
  const [photosAwaited, setPhotosAwaited] = useState(false);
  const [returnOpen, setReturnOpen] = useState(true);
  const returnRef = useRef<HTMLDivElement>(null);
  const returnProblem = returned.problem ?? (photosAwaited && photosPending ? 'Đợi ảnh tải xong, hoặc bỏ ảnh lỗi, rồi bấm lại.' : null);
  const handover = useHandoverSave(contract.id);
  const resetHandover = handover.reset;
  const handoverLeft = useRef(false);
  // Danh sách đồ đã hiện ra trước khi rời bước 1. Chưa hiện mà tải xong ở bước 2 thì không được ghi thành «Đủ» sau lưng người bấm.
  const linesSeen = useRef(false);
  const contractHandovers = useContractAssetHandovers(contract.id, open && !!exitCase);
  const checkedLines = exitCase ? exitCheckOut(contractHandovers.data, exitCase)?.lines : returned.lines;
  const priorElectric = useTransferCharges(contract.room?.building_id ?? contract.room?.building?.id ?? '', open && step === 2, contract.id);
  const suggestedRows = useMemo(() => [
    ...pendingElectricLines(priorElectric.data, contract.id, kind === 'FORFEIT').map(item => ({
      name: item.description, amount: item.unit_price, room_transfer_electric_charge_id: item.room_transfer_electric_charge_id,
    })),
    ...suggestedCharges(checkedLines ?? []),
  ], [checkedLines, priorElectric.data, contract.id, kind]);

  // Query unpaid invoices — dùng cho cả move-out (tính công nợ) lẫn forfeit
  // (liệt kê các hoá đơn sẽ bị huỷ khi bỏ cọc).
  const invoiceQuery = useUnpaidInvoices(
    step === 2 ? contract.id : undefined
  );
  // Tiền nợ khách (credit) còn dư của contract — pre-fill vào "Tiền phòng thừa"
  // ở move-out, hiển thị info ở forfeit.
  const creditQuery = useExcessAmount(
    step === 2 ? contract.id : undefined
  );
  const prices = useContractRenewalPrices(open && step === 2 ? contract.id : undefined);
  const pricedContract = useMemo(() => ({ ...contract, contract_extensions: prices.data }), [contract, prices.data]);
  const financeUnavailable = step === 2 && (
    priorElectric.isPending || priorElectric.isError || priorElectric.data === undefined ||
    prices.isPending || prices.isError || prices.data === undefined ||
    invoiceQuery.isPending || invoiceQuery.isError || creditQuery.isPending || creditQuery.isError ||
    invoiceQuery.data === undefined || creditQuery.data === undefined
  );
  const unpaidInvoices = invoiceQuery.data;
  const creditBalance = creditQuery.data;

  // Nháp bước quyết toán — chỉ hồ sơ Chờ quyết toán (đã có exitCase). `working` giữ số đang điền của các ô tự nhập
  // (các mục con emit lên); `initialDraft` là số để mục con khởi tạo khi gắn lại (mở nháp; quay lại bước 1 rồi tiếp tục —
  // chỉ khi cùng nhóm loại: bỏ cọc và rời phòng tính khoản thu thêm khác nhau nên đổi nhóm là mở form mới).
  // `baseVersion`: version nháp mà form đang dựa vào, chốt ở lần đọc mới đầu tiên sau khi mở (null = lúc mở chưa có nháp).
  // Lưu luôn so với nó, nên ai khác lưu trong lúc mình điền thì máy chủ trả PT409 và hộp thoại hỏi ghi đè.
  const draftQuery = useContractExitSettlementDraft(exitCase?.id, open && !!exitCase);
  const saveDraft = useSaveContractExitSettlementDraft();
  const discardDraft = useDiscardContractExitSettlementDraft();
  const draft = draftQuery.data;
  const working = useRef<ExitSettlementDraftSections>(EMPTY_DRAFT);
  const [initialDraft, setInitialDraft] = useState<{ kind: ExitKind | null; sections: ExitSettlementDraftSections }>(EMPTY_START);
  const [hydrated, setHydrated] = useState(false);
  const [baseVersion, setBaseVersion] = useState<number | null | undefined>(undefined);
  const [draftConflict, setDraftConflict] = useState(false);
  const [discardTarget, setDiscardTarget] = useState<number | null>(null);
  const [discarded, setDiscarded] = useState(false);
  const updateWorking = useCallback((patch: Partial<ExitSettlementDraftSections>) => {
    working.current = { ...working.current, ...patch };
  }, []);

  // Reset state when dialog opens/closes
  useEffect(() => {
    if (open) {
      setStep(1);
      setKind(exitCase?.current_kind ?? null);
      setActualDate(exitCase?.actual_move_out_on ?? todayISO());
      setChangeReason('');
      setReturnNote(exitCase?.return_note ?? '');
      setEarlyReason(null);
      setSaleName('');
      setPresetChange(null);
      commissionNext.current = false;
      requestKeys.current.clear();
      working.current = EMPTY_DRAFT;
      setInitialDraft(EMPTY_START);
      setHydrated(false);
      setBaseVersion(undefined);
      setDraftConflict(false);
      setDiscardTarget(null);
      setDiscarded(false);
      resetReturned();
      setReturnPhotos([]);
      setPhotosPending(false);
      setPhotosAwaited(false);
      setReturnOpen(true);
      resetHandover();
      handoverLeft.current = false;
    }
  }, [open, contract.id, exitCase?.id, resetReturned, resetHandover]);

  // Mở bản nháp: chờ lần đọc mới xong (và liên kết nhượng đã rõ — bước 2 gắn lại theo liên kết sẽ mất số vừa điền) rồi
  // điền lại loại thanh lý, lý do đổi loại và các mục tiền; đổi loại mà thiếu lý do thì dừng ở bước 1 để nhập lý do.
  // Form và version gốc chốt từ CÙNG một lần đọc. Đọc lỗi thì không dùng bản cũ trong cache: form trống, gốc = "chưa có
  // nháp" (null) — lưu là tạo mới, nên nếu thật ra đã có nháp thì máy chủ trả PT409 và hộp thoại hỏi trước khi ghi đè.
  useEffect(() => {
    if (!open || hydrated) return;
    if (exitCase && resumeDraft) {
      if (!draftQuery.isFetchedAfterMount || draftQuery.isFetching || earlyQuery.isPending) return;
      const read = draftQuery.isSuccess ? draftQuery.data : undefined;
      const payload = read?.payload;
      setBaseVersion(read ? read.version : null);
      if (payload) {
        const sections = { extra: payload.extra, refund: payload.refund, moveOut: payload.moveOut };
        working.current = sections;
        setInitialDraft({ kind: payload.kind, sections });
        setKind(payload.kind);
        setChangeReason(payload.changeReason);
        setStep(payload.kind !== exitCase.current_kind && !payload.changeReason.trim() ? 1 : 2);
      }
    }
    setHydrated(true);
  }, [open, hydrated, exitCase, resumeDraft, draftQuery.isFetchedAfterMount, draftQuery.isFetching, draftQuery.isSuccess, draftQuery.data, earlyQuery.isPending]);
  // Mở form mới: gốc là bản nháp thấy ở lần đọc thành công đầu tiên (khung trên báo "Bấm Lưu nháp sẽ thay bản đó").
  useEffect(() => {
    if (open && exitCase && !resumeDraft && baseVersion === undefined && draftQuery.isSuccess && draftQuery.isFetchedAfterMount && !draftQuery.isFetching) {
      setBaseVersion(draftQuery.data?.version ?? null);
    }
  }, [open, exitCase, resumeDraft, baseVersion, draftQuery.isSuccess, draftQuery.isFetchedAfterMount, draftQuery.isFetching, draftQuery.data]);

  const handleBack = () => {
    // Chỉ hồ sơ Chờ quyết toán giữ số khi quay lại (ngày trả phòng đã chốt). Thanh lý mới cho đổi ngày ở bước 1 nên bước 2
    // dựng lại theo ngày mới như trước — giữ số cũ sẽ gửi tiền tính theo ngày cũ.
    if (exitCase) setInitialDraft({ kind, sections: working.current });
    else { working.current = EMPTY_DRAFT; setInitialDraft(EMPTY_START); }
    setStep(1);
  };
  const keepsDraft = !!initialDraft.kind && !!kind && (initialDraft.kind === 'FORFEIT') === (kind === 'FORFEIT');
  const stepDraft = keepsDraft ? initialDraft.sections : EMPTY_DRAFT;
  const continueToSettlement = () => {
    if (!returnAssetsReady()) return;
    linesSeen.current = returned.lines !== null;
    if (!keepsDraft) working.current = EMPTY_DRAFT;
    setStep(2);
  };

  const draftBusy = saveDraft.isPending || discardDraft.isPending;
  const isPending = comparison.saving || confirmReturn.isPending || finalizeExit.isPending || draftBusy || handover.phase === 'saving';
  const waitingDraft = !!exitCase && open && resumeDraft && !hydrated;
  const draftVersionUnknown = !!exitCase && (baseVersion === undefined || draftQuery.isError);
  const saveDraftNow = async (overwrite?: { version: number | null }) => {
    if (!exitCase || !kind || baseVersion === undefined) return;
    // Nháp bỏ cọc chỉ có khoản thu thêm; các mục của rời phòng (cọc hoàn, hoàn lại khách…) không áp cho bỏ cọc.
    const sections = kind === 'FORFEIT' ? { ...EMPTY_DRAFT, extra: working.current.extra } : working.current;
    const payload = exitSettlementDraftPayloadSchema.safeParse({ schema: EXIT_SETTLEMENT_DRAFT_SCHEMA, kind, changeReason, ...sections });
    if (!payload.success) { toast.error(exitSettlementDraftErrorMessage(payload.error)); return; }
    try {
      const saved = await saveDraft.mutateAsync({ caseId: exitCase.id, expectedVersion: overwrite ? overwrite.version : baseVersion, payload: payload.data });
      setBaseVersion(saved.version);
      setDraftConflict(false);
      toast.success('Đã lưu nháp quyết toán. Hồ sơ vẫn ở Chờ quyết toán, bấm "Mở bản nháp" để làm tiếp.');
      onOpenChange(false);
    } catch (error) {
      // Người khác vừa lưu/bỏ nháp: đọc bản mới nhất rồi hỏi ghi đè. Ghi đè vẫn lệch (vd hồ sơ vừa quyết toán) ⇒ báo lỗi.
      if ((error as { code?: string } | null)?.code === 'PT409' && !overwrite) { await draftQuery.refetch(); setDraftConflict(true); return; }
      setDraftConflict(false);
      toast.error(exitSettlementDraftErrorMessage(error));
    }
  };
  // Bỏ đúng bản nháp đang hiện ở khung trên lúc bấm. Hộp thoại không đóng: số đang điền vẫn còn, muốn thì lưu nháp mới.
  const discardDraftNow = async () => {
    if (!exitCase || discardTarget === null) return;
    try {
      await discardDraft.mutateAsync({ caseId: exitCase.id, expectedVersion: discardTarget });
      setBaseVersion(null);
      setDiscarded(true);
      toast.success('Đã bỏ bản nháp quyết toán. Số đang điền vẫn giữ trên màn hình.');
    } catch (error) { toast.error(exitSettlementDraftErrorMessage(error, 'discard')); }
    finally { setDiscardTarget(null); }
  };
  const requestKey = (intent: unknown) => {
    const value = JSON.stringify(intent);
    let key = requestKeys.current.get(value);
    if (!key) { key = crypto.randomUUID(); requestKeys.current.set(value, key); }
    return key;
  };
  const earlyChoice = () => kind === 'EARLY_RETURN' && earlyReason
    ? { earlyTerms: { earlyReason, saleName: earlyReason === 'SALE_ASSISTED' ? saleName.trim() : null } } : {};
  // Danh sách trống hoặc chưa tải được không chặn trả phòng; chỉ dừng khi có dòng sai hoặc ảnh còn đang tải lên.
  const returnAssetsReady = () => {
    if (!returned.problem && !photosPending) return true;
    setPhotosAwaited(photosPending);
    setReturnOpen(true);
    returnRef.current?.scrollIntoView?.({ block: 'start' });
    return false;
  };
  // Trả phòng đã xong: lưu biên bản hỏng thì ở lại bước 4 để lưu lại, không báo trả phòng hỏng.
  const recordReturnedAssets = async (): Promise<boolean> => {
    const steps = !contract.room_id ? [] : handoverSteps([{ type: 'CHECK_OUT', roomId: contract.room_id, title: 'Đồ khách trả', date: actualDate, lines: returned.lines, photos: returnPhotos }]);
    if (!steps.length) return true;
    setStep(4);
    return handover.save(steps);
  };
  const deferSettlement = async () => {
    if (!kind || !actualDate || exitCase || !returnNote.trim()) return;
    if (kind === 'EARLY_RETURN' && !earlyReason) return;
    if (!returnAssetsReady()) return;
    const intent = { contractId: contract.id, expectedContractUpdatedAt: contract.updated_at,
      actualMoveOutOn: actualDate, initialKind: kind, returnNote: returnNote.trim(), settlementMode: 'DEFERRED' as const,
      meterBoundary: MOVE_OUT_BOUNDARY, ...earlyChoice() };
    try {
      await confirmReturn.mutateAsync({ ...intent, idempotencyKey: requestKey(intent) });
      if (await recordReturnedAssets()) onOpenChange(false);
    } catch { /* The mutation displays the error and preserves this form for retry. */ }
  };
  const settle = async (settlement: ExitSettlementInput) => {
    if (!kind) throw new Error('Chọn loại thanh lý trước khi quyết toán');
    if (financeUnavailable) throw new Error('Chưa tải được công nợ và số dư khách hàng để quyết toán');
    if (exitCase) {
      if (earlyUnavailable) throw new Error('Chưa tải được trường hợp trả phòng trước hạn, vui lòng thử lại');
      const intent = { caseId: exitCase.id, expectedVersion: exitCase.version,
        currentKind: kind, reason: changeReason.trim() || undefined, settlement };
      await finalizeExit.mutateAsync({ ...intent, idempotencyKey: requestKey(intent) });
      // Ca nhờ sale có phí: mở ngay phiếu hoa hồng điền sẵn (người nhận, số tiền đúng phí) thay vì đóng hộp.
      commissionNext.current = earlyTerms?.early_reason === 'SALE_ASSISTED' && earlyTerms.broker_fee > 0;
    } else {
      if (!returnNote.trim()) throw new Error('Vui lòng ghi nội dung thanh lý để đối chiếu');
      if (kind === 'EARLY_RETURN' && (!earlyReason || isTransferReason(earlyReason))) {
        throw new Error('Khách sang nhượng phòng: chỉ ghi trả phòng, quyết toán sau khi có hợp đồng khách mới');
      }
      const intent = { contractId: contract.id, expectedContractUpdatedAt: contract.updated_at,
        actualMoveOutOn: actualDate, initialKind: kind, returnNote: returnNote.trim(), settlementMode: 'IMMEDIATE' as const, settlement,
        meterBoundary: MOVE_OUT_BOUNDARY, ...earlyChoice() };
      await confirmReturn.mutateAsync({ ...intent, idempotencyKey: requestKey(intent) });
      handoverLeft.current = linesSeen.current && !(await recordReturnedAssets());
    }
  };

  const afterSettle = () => {
    if (commissionNext.current) { commissionNext.current = false; setStep(3); return; }
    if (handoverLeft.current) return;
    onOpenChange(false);
  };

  // Hồ sơ đã ghi: lý do chưa cho sang bước quyết toán (luật ở máy chủ; ở đây chỉ báo sớm và chỉ đường).
  const continueBlocked = (() => {
    if (!exitCase || earlyUnavailable) return null;
    if (kind === 'EARLY_RETURN') {
      if (!earlyTerms) return 'Chọn trường hợp trả phòng trước hạn ở trên trước khi quyết toán.';
      if (isTransferReason(earlyTerms.early_reason) && !earlyTerms.new_contract_id) return <div className="space-y-2">
        {earlyTerms.reopened_at
          ? <p>Chưa có hợp đồng của khách nhận phòng. Phòng đã mở bán lại nên hợp đồng mới không tự nối với hồ sơ này;
            đổi sang trường hợp 3 để quyết toán.</p>
          : earlyTerms.hold_until && !earlyTerms.hold_open
            ? <p>Đã hết hạn giữ phòng. Nếu khách nhận vẫn sang nhượng, chọn Giữ tiếp ở Sale Phòng trước khi ký hợp đồng mới.</p>
          : <p>Chưa có hợp đồng của khách nhận phòng. Tạo hợp đồng cho khách mới (hợp đồng sẽ tự nối với hồ sơ này) rồi mới quyết toán.
            Khách nhận đã huỷ thì đổi sang trường hợp 3.</p>}
        <Button type="button" size="sm" variant="outline" disabled={isPending}
          onClick={() => setPresetChange('LANDLORD_AGREEMENT')}>Đổi sang trường hợp 3</Button>
      </div>;
      return null;
    }
    if (earlyTerms && isTransferReason(earlyTerms.early_reason)) {
      return 'Hồ sơ sang nhượng phòng chỉ quyết toán theo "Trả phòng trước hạn". Khách nhận đã huỷ thì chọn lại "Trả phòng trước hạn" và đổi sang trường hợp 3 trước.';
    }
    return null;
  })();
  const showEarlyPanel = !!exitCase && (kind === 'EARLY_RETURN' || !!earlyTerms);
  // Hồ sơ ghi loại khác (ví dụ Hết hạn) mà quyết toán thành Trả phòng trước hạn: máy chủ chỉ cho chọn trường hợp khi
  // hồ sơ đã mang loại này, nên ghi loại trước (kèm lý do đổi loại) rồi mới chọn trường hợp.
  const needsKindRecord = !!exitCase && kind === 'EARLY_RETURN' && exitCase.current_kind !== 'EARLY_RETURN' && !earlyTerms;
  const recordEarlyKind = async () => {
    if (!exitCase || !changeReason.trim()) return;
    const intent = JSON.stringify({ case: exitCase.id, version: exitCase.version, reason: changeReason.trim() });
    let key = kindKeys.current.get(intent);
    if (!key) { key = crypto.randomUUID(); kindKeys.current.set(intent, key); }
    try {
      await updateKind.mutateAsync({ caseId: exitCase.id, expectedVersion: exitCase.version, idempotencyKey: key,
        kind: 'EARLY_RETURN', reason: changeReason.trim() });
    } catch { /* Hook đã báo lỗi; giữ hộp để thử lại. */ }
  };

  // Get representative customer name
  const representativeCustomer = contract.contract_customers?.find(
    (cc) => cc.is_representative
  );
  const customerName =
    representativeCustomer?.customer?.full_name || "—";

  // Room/building info
  const roomName = contract.room?.name || "—";
  const buildingName = contract.room?.building?.name || "";
  const locationDisplay = buildingName
    ? `${buildingName} - ${roomName}`
    : roomName;

  return (
    <Dialog open={open} onOpenChange={value => { if (!isPending) onOpenChange(value); }}>
      <DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {step === 4 ? "Biên bản trả phòng" : step === 3 ? "Phiếu hoa hồng môi giới"
              : step === 1
              ? (exitCase ? "Quyết toán hồ sơ đã trả phòng" : "Thanh lý hợp đồng")
              : kind === "FORFEIT"
                ? "Quyết toán — Khách bỏ cọc"
                : "Quyết toán — Khách rời phòng"}
          </DialogTitle>
          <DialogDescription className="sr-only">Ghi nhận ngày trả phòng và loại thanh lý; chọn quyết toán ngay hoặc xử lý hồ sơ sau.</DialogDescription>
        </DialogHeader>

        {!exitCase && kind === "FORFEIT" && contract.created_at && Date.now() - Date.parse(contract.created_at) < 86_400_000 &&
          <p className="rounded-md bg-amber-50 p-3 text-sm text-amber-950">Lập nhầm? Dùng nút Huỷ hợp đồng lập nhầm.</p>}
        {exitCase && step !== 3 && !waitingDraft && (draftQuery.isError
          ? <div role="alert" className="flex flex-wrap items-center justify-between gap-2 text-sm text-destructive">
              <span>Không tải được bản nháp của hồ sơ nên chưa lưu nháp được. Số đang điền vẫn giữ trên màn hình.</span>
              <Button type="button" variant="outline" size="sm" disabled={draftQuery.isFetching} onClick={() => void draftQuery.refetch()}>{draftQuery.isFetching ? 'Đang tải…' : 'Tải lại'}</Button>
            </div>
          : draft ? <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-sky-200 bg-sky-50 px-3 py-2 text-sm text-sky-900" data-testid="exit-draft-banner">
              <span>{baseVersion !== undefined && draft.version !== baseVersion
                ? `Có bản nháp lưu lúc ${draftSavedBy(draft)} chưa có trong form này. Bấm Lưu nháp sẽ hỏi trước khi thay bản đó; muốn mở bản đó thì đóng rồi mở lại.`
                : !draft.payload ? `Bản nháp lưu lúc ${draftSavedBy(draft)} không đọc được. Lưu nháp lần này sẽ thay bản đó.`
                  : resumeDraft ? `Đang mở bản nháp lưu lúc ${draftSavedBy(draft)}.`
                    : `Hồ sơ đã có bản nháp lưu lúc ${draftSavedBy(draft)}. Bấm Lưu nháp sẽ thay bản đó.`}</span>
              <Button type="button" variant="link" size="sm" className="h-auto p-0 text-sky-900" disabled={isPending} onClick={() => setDiscardTarget(draft.version)}>Bỏ nháp</Button>
            </div>
          : resumeDraft && draft === null && !discarded && <p role="status" className="text-sm">Bản nháp không còn (đã bị bỏ hoặc hồ sơ đã quyết toán). Đang mở form mới.</p>)}
        {waitingDraft && <LoadingState label="bản nháp quyết toán" rows={4} />}

        {/* Chờ đọc: vạch/khối xám thay chữ "Đang …" (chủ chốt 02/10/2026); nút vẫn khoá như cũ
            (earlyUnavailable / financeUnavailable). Câu báo lỗi giữ nguyên. */}
        {earlyUnavailable && (earlyQuery.isError
          ? <p role="alert" className="text-sm text-destructive">Không tải được trường hợp trả phòng trước hạn. Đóng và mở lại hồ sơ để thử lại.</p>
          : <LoadingState label="trường hợp trả phòng" variant="inline" />)}
        {financeUnavailable && prices.isError && <p role="alert" className="text-sm text-destructive">
          Chưa đọc được giá gia hạn để tính tiền ngày ở. <button type="button" className="underline" onClick={() => void prices.refetch()}>Tải lại</button>
        </p>}
        {financeUnavailable && priorElectric.isError && <p role="alert" className="text-sm text-destructive">
          Chưa đọc được điện phòng cũ. <button type="button" className="underline" onClick={() => void priorElectric.refetch()}>Tải lại</button>
        </p>}
        {financeUnavailable && !prices.isError && !priorElectric.isError && (invoiceQuery.isError || creditQuery.isError
          ? <p role="alert" className="text-sm text-destructive">Không tải được công nợ và số dư khách hàng. Vui lòng tải lại trước khi quyết toán.</p>
          : <LoadingState label="công nợ và số dư khách hàng" rows={5} />)}

        {open && (step === 1 || step === 2) && !waitingDraft && !earlyUnavailable &&
          <DepositComparison {...comparison} returned={!!exitCase} disabled={isPending} supportAmount={earlyTerms?.support_amount} />}

        {step === 1 && !waitingDraft && (
          <ContractReturnStep actualDate={actualDate} onDateChange={setActualDate}
            kind={kind} onKindChange={setKind} exitCase={exitCase}
            changeReason={changeReason} onReasonChange={setChangeReason}
            returnNote={returnNote} onReturnNoteChange={setReturnNote}
            pending={isPending || earlyUnavailable} physicalReady={!!exitCase || !!contract.room_id}
            early={exitCase ? undefined : { reason: earlyReason, onReasonChange: setEarlyReason, saleName, onSaleNameChange: setSaleName }}
            continueBlocked={continueBlocked}
            onDefer={() => void deferSettlement()} onContinue={continueToSettlement}>
            {needsKindRecord && <div className="space-y-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900" data-testid="exit-record-early-kind">
              <p>Hồ sơ đang ghi loại thanh lý khác. Ghi loại &quot;Trả phòng trước hạn&quot; (dùng lý do đổi loại ở trên) rồi chọn trường hợp.</p>
              <Button type="button" size="sm" variant="outline" disabled={isPending || updateKind.isPending || !changeReason.trim()}
                onClick={() => void recordEarlyKind()}>Ghi loại Trả phòng trước hạn</Button>
            </div>}
            {showEarlyPanel && exitCase && !needsKindRecord && <ExitEarlyTermsPanel exitCaseId={exitCase.id} terms={earlyTerms}
              loading={earlyQuery.isPending} error={earlyQuery.isError} onRetry={() => void earlyQuery.refetch()}
              disabled={isPending} presetChange={presetChange} onPresetConsumed={() => setPresetChange(null)} />}
            {exitCase ? <ExitHandoverStatus contractId={contract.id} exitCase={exitCase} canRecord />
              : <div ref={returnRef}><ReturnAssetsBlock list={returned} roomId={contract.room_id} photos={returnPhotos} onPhotosChange={setReturnPhotos}
                onPhotosPendingChange={setPhotosPending} problem={returnProblem} disabled={isPending} open={returnOpen}
                // Gập khối lúc ảnh đang tải lên là huỷ lượt tải.
                onOpenChange={value => { if (!photosPending) setReturnOpen(value); }} /></div>}
          </ContractReturnStep>
        )}

        {step === 2 && !waitingDraft && !financeUnavailable && kind === "FORFEIT" && (
          <StepForfeit
            contract={pricedContract}
            creditBalance={creditBalance!}
            unpaidInvoices={unpaidInvoices!}
            onBack={handleBack}
            onClose={afterSettle}
            isPending={isPending || earlyUnavailable}
            actualDate={actualDate}
            onSettle={settle}
            suggestedRows={suggestedRows}
            initialDraft={stepDraft}
            onDraftChange={updateWorking}
            onSaveDraft={exitCase ? () => void saveDraftNow() : undefined}
            draftSaveDisabled={draftVersionUnknown}
            draftSaving={saveDraft.isPending}
          />
        )}

        {step === 2 && !waitingDraft && !financeUnavailable && kind && kind !== "FORFEIT" && (
          <StepMoveOut
            key={earlyTerms?.exit_case_id ?? 'ordinary'}
            contract={pricedContract}
            customerName={customerName}
            locationDisplay={locationDisplay}
            unpaidInvoices={unpaidInvoices!}
            creditBalance={creditBalance!}
            onBack={handleBack}
            onClose={afterSettle}
            isPending={isPending || earlyUnavailable}
            actualDate={actualDate}
            onSettle={settle}
            earlyTerms={earlyTerms}
            suggestedRows={suggestedRows}
            initialDraft={stepDraft}
            onDraftChange={updateWorking}
            onSaveDraft={exitCase ? () => void saveDraftNow() : undefined}
            draftSaveDisabled={draftVersionUnknown}
            draftSaving={saveDraft.isPending}
          />
        )}

        {step === 3 && exitCase && <ExitCommissionForm exitCaseId={exitCase.id} onDone={() => onOpenChange(false)}
          laterLabel="Để sau (hồ sơ sẽ nhắc)" />}

        {step === 4 && <HandoverSaveStep done="Đã trả phòng" save={handover} onClose={() => onOpenChange(false)} />}

        <AlertDialog open={draftConflict} onOpenChange={value => { if (!value) setDraftConflict(false); }}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Bản nháp vừa thay đổi</AlertDialogTitle>
              <AlertDialogDescription>
                {draft ? `Hồ sơ đang có bản nháp lưu lúc ${draftSavedBy(draft)}, khác với nội dung bạn đang điền.` : 'Bản nháp đã bị bỏ, hoặc hồ sơ vừa được quyết toán, trong lúc bạn đang điền.'}{' '}
                Ghi đè bằng nội dung bạn đang điền?
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Xem lại</AlertDialogCancel>
              <AlertDialogAction disabled={isPending} onClick={() => void saveDraftNow({ version: draft?.version ?? null })}>Ghi đè nháp</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
        <AlertDialog open={discardTarget !== null} onOpenChange={value => { if (!value) setDiscardTarget(null); }}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Bỏ bản nháp quyết toán?</AlertDialogTitle>
              <AlertDialogDescription>Nội dung đã lưu trong nháp sẽ mất. Hồ sơ vẫn ở Chờ quyết toán.</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Giữ nháp</AlertDialogCancel>
              <AlertDialogAction disabled={isPending} onClick={() => void discardDraftNow()}>Bỏ nháp</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </DialogContent>
    </Dialog>
  );
}

function SaveDraftButton({ onSaveDraft, disabled, saving }: { onSaveDraft?: () => void; disabled: boolean; saving: boolean }) {
  if (!onSaveDraft) return null;
  return (
    <Button type="button" variant="outline" disabled={disabled} onClick={onSaveDraft}>
      {saving ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Save className="h-4 w-4 mr-1" />}
      Lưu nháp
    </Button>
  );
}

interface DraftStepProps {
  suggestedRows: SuggestedChargeRow[];
  initialDraft: ExitSettlementDraftSections;
  onDraftChange: (patch: Partial<ExitSettlementDraftSections>) => void;
  onSaveDraft?: () => void;
  draftSaveDisabled: boolean;
  draftSaving: boolean;
}

// =============================================
// Step 2a: Forfeit deposit form
// =============================================

function StepForfeit({
  contract,
  creditBalance,
  unpaidInvoices,
  onBack,
  onClose,
  isPending,
  actualDate,
  onSettle,
  suggestedRows,
  initialDraft,
  onDraftChange,
  onSaveDraft,
  draftSaveDisabled,
  draftSaving,
}: {
  contract: ContractWithRelations;
  creditBalance: number;
  unpaidInvoices: ContractDebtRow[];
  onBack: () => void;
  onClose: () => void;
  isPending: boolean;
  actualDate: string;
  onSettle: (settlement: ExitSettlementInput) => Promise<void>;
} & DraftStepProps) {
  const form = useForm<TerminateForfeitFormData>({
    resolver: zodResolver(terminateForfeitFormSchema),
    defaultValues: {
      forfeit_date: actualDate,
    },
  });

  const [extraCharges, setExtraCharges] = useState<ExtraChargeItem[]>([]);
  const [chargesValid, setChargesValid] = useState(false);
  const extraTotal = extraCharges.reduce((s, it) => s + (it.amount || 0), 0);
  const onExtraDraft = useCallback((extra: ExtraChargesDraft) => onDraftChange({ extra }), [onDraftChange]);

  // B4 (audit 03/07): số cọc THỰC sẽ chuyển thành doanh thu = LEAST(cọc theo HĐ,
  // cọc đã thu) — khớp công thức server; hiển thị rõ trước khi chốt.
  const forfeitAmount = Math.min(
    Number(contract.total_deposit || 0),
    Number(contract.deposit_paid ?? contract.total_deposit ?? 0)
  );
  const depositExcess = excessDeposit(contract);
  const depositShort =
    Number(contract.deposit_paid ?? contract.total_deposit ?? 0) <
    Number(contract.total_deposit || 0);

  // B4: xác nhận hệ quả trước khi chạy — thao tác không thể hoàn tác.
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [pendingData, setPendingData] =
    useState<TerminateForfeitFormData | null>(null);

  const onSubmit = (data: TerminateForfeitFormData) => {
    if (!chargesValid || depositExcess || isPending) return;
    setPendingData(data);
    setConfirmOpen(true);
  };

  const doTerminate = async () => {
    if (!pendingData || !chargesValid || depositExcess || isPending) return;
    setConfirmOpen(false);
    try {
      await onSettle({ extraCharges });
      onClose();
    } catch { /* Mutation reports the error; keep settlement inputs. */ }
  };

  const forfeitInfo = creditBalance > 0;

  // Tổng "còn nợ" của các hoá đơn sẽ bị huỷ.
  const totalRemaining = useMemo(
    () =>
      unpaidInvoices.reduce((sum, inv) => sum + inv.amount_due, 0),
    [unpaidInvoices]
  );

  return (
    <Form {...form}>
      <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
        <FormField
          control={form.control}
          name="forfeit_date"
          render={({ field }) => (
            <FormItem>
              <FormLabel>
                Ngày trả phòng đã xác nhận
              </FormLabel>
              <FormControl>
                <DateInput
                  value={field.value || ""}
                  onChange={field.onChange}
                  onBlur={field.onBlur}
                  name={field.name}
                  disabled
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        {/* Các hoá đơn còn nợ sẽ bị huỷ khi bỏ cọc */}
        <div className="space-y-2">
          <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">
            Hoá đơn sẽ bị huỷ
          </h3>
          {unpaidInvoices.length === 0 ? (
            <p className="text-sm text-muted-foreground italic">
              Không có hoá đơn còn nợ
            </p>
          ) : (
            <div className="border rounded-md overflow-hidden">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="text-xs">Mã HĐ</TableHead>
                    <TableHead className="text-xs">Kỳ</TableHead>
                    <TableHead className="text-xs text-right">Tổng tiền</TableHead>
                    <TableHead className="text-xs text-right">Đã TT</TableHead>
                    <TableHead className="text-xs text-right">Còn nợ</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {unpaidInvoices.map((inv) => {
                    const total = Number(inv.total_amount) || 0;
                    const paid = Number(inv.paid_amount) || 0;
                    const remaining = inv.amount_due;
                    return (
                      <TableRow key={inv.id}>
                        <TableCell className="text-xs">
                          {inv.invoice_number || inv.id?.slice(0, 8)}
                        </TableCell>
                        <TableCell className="text-xs">
                          {inv.billing_month || "—"}
                        </TableCell>
                        <TableCell className="text-xs text-right">
                          {formatVND(total)}
                        </TableCell>
                        <TableCell className="text-xs text-right">
                          {formatVND(paid)}
                        </TableCell>
                        <TableCell className="text-xs text-right font-medium text-red-600">
                          {formatVND(remaining)}
                          {remaining < total - paid && (
                            <div className="text-xs font-normal text-muted-foreground">Đã loại nợ trùng kỳ</div>
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
          {totalRemaining > 0 && (
            <p className="text-xs text-muted-foreground text-right">
              Tổng còn nợ sẽ huỷ:{" "}
              <span className="font-medium text-red-600">
                {formatVND(totalRemaining)} đ
              </span>
            </p>
          )}
        </div>

        {forfeitInfo && (
          <div className="rounded-md border border-orange-200 bg-orange-50 p-3 text-sm text-orange-800">
            Hợp đồng đang có {formatVND(creditBalance)} đ tiền nợ khách (credit).
            Đối chiếu khoản nợ khách này trên sổ công nợ sau khi bỏ cọc.
          </div>
        )}

        {/* B4: hiện rõ CON SỐ cọc sẽ chuyển doanh thu trước khi chốt */}
        <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 flex items-center justify-between gap-2">
          <span>Tiền cọc chuyển thành doanh thu:</span>
          <strong className="tabular-nums whitespace-nowrap">
            {formatVND(forfeitAmount)} đ
          </strong>
        </div>
        {depositExcess && <p role="alert" className="text-sm text-destructive">Cọc thu dôi. Huỷ phiếu trùng hoặc sửa mức cọc trước khi xác nhận bỏ cọc.</p>}
        {depositShort && (
          <p className="text-xs text-amber-700 -mt-2">
            Cọc theo HĐ {formatVND(Number(contract.total_deposit || 0))}đ nhưng
            mới thu {formatVND(forfeitAmount)}đ — chỉ giữ được phần đã thu.
          </p>
        )}

        <div className="rounded-md border border-blue-200 bg-blue-50 p-3 text-sm text-blue-800">
          Khi thanh lý bỏ cọc:{" "}
          <strong>tất cả hoá đơn còn nợ ở trên sẽ bị huỷ</strong> (phần đã thu —
          nếu có — được giữ lại làm doanh thu, chỉ huỷ phần nợ). Tiền cọc được
          ghi nhận thành <strong>phí phạt</strong>: hệ thống tạo{" "}
          <strong>phiếu thu "Doanh thu bỏ cọc" và ghi nhận ngay</strong> (rút từ
          sổ CỌC, không đụng sổ quỹ tiền thật) — cọc vào doanh thu (KQKD) và hoá
          đơn thanh lý tất toán ngay, <strong>không cần làm thêm bước nào</strong>.
        </div>

        {/* Thu thêm — tạo hoá đơn thu tiền khách RIÊNG với hoá đơn bù cọc */}
        <div className="border-t pt-4">
          {/* Bỏ cọc không bắt buộc chốt số điện (chủ chốt 30/10/2026): không nhập vẫn quyết toán, không thu tiền điện. */}
          <TerminationExtraCharges
            contract={contract}
            chargeDate={form.watch("forfeit_date")}
            onChange={setExtraCharges}
            onValidityChange={setChargesValid}
            meterOptional
            suggestedRows={suggestedRows}
            initialDraft={initialDraft.extra}
            onDraftChange={onExtraDraft}
          />
          {extraTotal > 0 && (
            <div className="mt-3 flex items-start gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-800">
              <ReceiptText className="h-4 w-4 mt-0.5 shrink-0" />
              <p>
                Sẽ tạo <strong>hoá đơn thu tiền khách riêng</strong> tổng{" "}
                <strong>{formatVND(extraTotal)} đ</strong>, tách biệt với hoá đơn
                thanh lý bù cọc vào doanh thu.
              </p>
            </div>
          )}
        </div>

        <DialogFooter className="gap-2">
          <Button type="button" variant="ghost" onClick={onBack}>
            <ArrowLeft className="h-4 w-4 mr-1" />
            Quay lại
          </Button>
          <Button type="button" variant="outline" onClick={onClose}>
            Hủy
          </Button>
          <SaveDraftButton onSaveDraft={onSaveDraft} disabled={isPending || draftSaveDisabled} saving={draftSaving} />
          <Button
            type="submit"
            variant="destructive"
            disabled={isPending || !chargesValid || depositExcess}
          >
            {isPending && !draftSaving && (
              <Loader2 className="h-4 w-4 mr-2 animate-spin" />
            )}
            Lập hoá đơn & thanh lý
          </Button>
        </DialogFooter>
      </form>

      {/* B4: xác nhận hệ quả — không thể hoàn tác */}
      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Xác nhận thanh lý — khách bỏ cọc</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-1.5 text-sm">
                <div className="flex justify-between">
                  <span>Cọc chuyển thành doanh thu</span>
                  <b className="tabular-nums">{formatVND(forfeitAmount)} đ</b>
                </div>
                <div className="flex justify-between">
                  <span>Hoá đơn còn nợ sẽ bị huỷ</span>
                  <b className="tabular-nums">
                    {unpaidInvoices.length} hoá đơn ({formatVND(totalRemaining)} đ)
                  </b>
                </div>
                {extraTotal > 0 && (
                  <div className="flex justify-between">
                    <span>Thu thêm (hoá đơn công nợ riêng)</span>
                    <b className="tabular-nums">{formatVND(extraTotal)} đ</b>
                  </div>
                )}
                <p className="pt-2 text-muted-foreground">
                  Bấm nhầm thì nhờ chủ lùi lại, khi tháng chưa chốt và phòng chưa có khách mới. Phiếu "Doanh thu bỏ
                  cọc" được <b>ghi nhận</b> ngay — không phải làm thêm bước nào.
                </p>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Xem lại</AlertDialogCancel>
            <AlertDialogAction onClick={doTerminate} disabled={isPending || !chargesValid || depositExcess}>
              Xác nhận thanh lý
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Form>
  );
}

// =============================================
// Step 2b: Move-out form with 4 sections
// =============================================

function StepMoveOut({
  contract,
  customerName,
  locationDisplay,
  unpaidInvoices,
  creditBalance,
  onBack,
  onClose,
  isPending,
  actualDate,
  onSettle,
  earlyTerms,
  suggestedRows,
  initialDraft,
  onDraftChange,
  onSaveDraft,
  draftSaveDisabled,
  draftSaving,
}: {
  contract: ContractWithRelations;
  customerName: string;
  locationDisplay: string;
  unpaidInvoices: ContractDebtRow[];
  creditBalance: number;
  onBack: () => void;
  onClose: () => void;
  isPending: boolean;
  actualDate: string;
  onSettle: (settlement: ExitSettlementInput) => Promise<void>;
  earlyTerms: ContractExitEarlyTerms | null;
} & DraftStepProps) {
  // A1 (audit 03/07): mặc định hoàn cọc theo cọc THỰC THU (deposit_paid), không
  // phải cọc theo HĐ — server cũng kẹp LEAST(refund, deposit_paid) để không thể
  // hoàn quá số khách đã đóng.
  const totalDeposit = Number(contract.total_deposit || 0);
  const depositPaid = Number(contract.deposit_paid ?? contract.total_deposit ?? 0);
  // Nhờ sale / tự tìm: cọc đem ra quyết toán khoá ở mức cọc đã thu (phí môi giới cấn từ đó), không có dòng "Cọc giữ lại
  // theo thoả thuận" (máy chủ từ chối). Nhờ sale có phí: đúng một dòng BROKER_FEE lấy từ hồ sơ, khoá; sửa qua "Sửa phí" kèm lý do.
  const transferCase = isTransferReason(earlyTerms?.early_reason);
  const brokerFee = earlyTerms ? brokerFeeLine(earlyTerms) : null;
  const [feeEditing, setFeeEditing] = useState(false);
  // Khách cũ hỗ trợ khách nhận (đợt 3): số đó đã chuyển sang cọc hợp đồng mới bằng cặp phiếu nội bộ, nên cọc đã thu ở
  // đây là phần còn lại; ghi một dòng vào ghi chú quyết toán để hoá đơn thanh lý / biên bản nói rõ.
  const supportAmount = earlyTerms?.support_amount ?? 0;
  const supportNote = earlyTerms ? exitSupportSettlementNote(earlyTerms) : null;

  const suggestedRefund = transferCase ? depositPaid : depositFloor(depositPaid, totalDeposit);
  const savedRefund = initialDraft.moveOut;
  // undefined chỉ dành cho nháp cũ có số khác gợi ý. Không suy đoán đây là số nhập tay.
  const [refundTouched, setRefundTouched] = useState<boolean | undefined>(() => {
    if (transferCase || !savedRefund) return false;
    if (savedRefund.depositRefundTouched !== undefined) return savedRefund.depositRefundTouched;
    return savedRefund.depositRefund === suggestedRefund ? false : undefined;
  });
  const reviewRefund = !transferCase && refundTouched === undefined;
  const form = useForm<TerminateMoveOutFormData>({
    resolver: zodResolver(terminateMoveOutFormSchema),
    defaultValues: {
      move_out_date: actualDate,
      deposit_refund: refundTouched === false ? suggestedRefund : savedRefund?.depositRefund ?? suggestedRefund,
      excess_rent: initialDraft.moveOut?.excessRent ?? 0,
      notes: initialDraft.moveOut?.notes ?? "",
    },
  });

  useEffect(() => {
    if (transferCase || refundTouched === false) form.setValue('deposit_refund', suggestedRefund);
  }, [suggestedRefund, transferCase, refundTouched, form]);

  // Chỉ số hoàn được nhập hoặc xác nhận rõ mới sinh dòng giữ lại.
  const depositRefund = form.watch("deposit_refund");
  const refundReady = !reviewRefund && Number.isFinite(depositRefund) &&
    (!transferCase && refundTouched === true || depositRefund === suggestedRefund);
  const retentionFor = useCallback((requested: number) => transferCase
    ? { floor: depositPaid, depositSent: Number(requested) || 0, retained: 0 }
    : resolveDepositRetention({ depositPaid, totalDeposit, requested: Number(requested) || 0 }), [transferCase, depositPaid, totalDeposit]);
  const retention = retentionFor(refundReady ? depositRefund : suggestedRefund);

  const [editableCharges, setExtraCharges] = useState<ExtraChargeItem[]>([]);
  const [chargesValid, setChargesValid] = useState(false);
  const [refundValid, setRefundValid] = useState(true);
  const settlementValid = chargesValid && refundValid;
  const chargesFor = useCallback((retained: number) => withBrokerFeeLine(withDepositRetainedLine(editableCharges, retained), brokerFee),
    [editableCharges, brokerFee]);
  const extraCharges = useMemo(() => chargesFor(retention.retained), [chargesFor, retention.retained]);
  const extraTotal = extraCharges.reduce((s, it) => s + (it.amount || 0), 0);

  // Khoản MÌNH trả lại khách (tiền phòng ngày không ở…) — thêm 22/08/2026.
  // Trước đó không có ô nào nhập được: hoàn cọc kẹp ở cọc thực thu, credit kẹp ở
  // lot đang có, còn "Thu thêm" chỉ nhận số dương.
  const [refundItems, setRefundItems] = useState<RefundItem[]>([]);
  const refundTotal = refundItems.reduce((s, it) => s + (it.amount || 0), 0);
  const onExtraDraft = useCallback((extra: ExtraChargesDraft) => onDraftChange({ extra }), [onDraftChange]);
  const onRefundDraft = useCallback((refund: RefundItemsDraft) => onDraftChange({ refund }), [onDraftChange]);

  // A5 (audit 03/07): khi quyết toán âm (khách còn phải trả), cho chọn
  // "đã trả ngay" (ghi thu) hay "ghi nợ" (giữ công nợ thật chờ thu).
  const [shortfallMode, setShortfallMode] = useState<"PAID" | "DEBT">(() => initialDraft.moveOut?.shortfallMode ?? "PAID");

  // Nháp chỉ giữ lựa chọn chủ động. Khi người khác mở, mặc định tiền mặt phải theo người đang thu.
  const [receiptAccountId, setReceiptAccountId] = useState<string>(() => initialDraft.moveOut?.receiptAccountId ?? "");
  const { selectedOrganizationId } = useOrganization();
  const { data: collector } = useAuth();
  const accountsQuery = useAccounts();
  const realAccounts = (accountsQuery.data ?? []).filter((a) =>
    !a.is_virtual && !a.stopped_at && (!a.organization_id || a.organization_id === selectedOrganizationId));
  // Không mang sổ trong nháp sang người không thấy sổ đó.
  // Chỉ kiểm một lần khi danh sách sổ tải xong (lúc đó ô đang giữ đúng sổ của nháp); về sau không tự đổi lựa chọn.
  const receiptListed = !receiptAccountId || realAccounts.some((a) => a.id === receiptAccountId);
  const receiptChecked = useRef(false);
  useEffect(() => {
    if (receiptChecked.current || !accountsQuery.isSuccess) return;
    receiptChecked.current = true;
    if (!receiptListed) setReceiptAccountId("");
  }, [accountsQuery.isSuccess, receiptListed]);

  // B4: xác nhận hệ quả trước khi chạy.
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [pendingReceipt, setPendingReceipt] = useState<string | null>(null);
  const [pendingData, setPendingData] =
    useState<TerminateMoveOutFormData | null>(null);

  // [A2] KHÔNG auto-fill credit vào "Tiền phòng thừa" nữa.
  //
  // Trước đây ô này tự điền = credit của khách, nên MỌI hợp đồng có credit đều
  // gửi excess_rent > 0 lên server mà người dùng không hề gõ. Server lại từ chối
  // vì tính năng áp credit (customer.credit.apply.v1) đang ở chế độ SHADOW —
  // đo được: 30 hợp đồng ACTIVE / 6.695.284đ credit KHÔNG thanh lý được theo
  // luồng mặc định, và khi lỗi xảy ra hệ thống không để lại dấu vết nào.
  //
  // Để mặc định 0 thì thanh lý chạy bình thường, khoản dư giữ nguyên trên sổ
  // credit và xử lý riêng. Người dùng vẫn gõ tay được nếu tính năng được bật.

  // Watch values for real-time settlement calculation
  const excessRent = form.watch("excess_rent") || 0;
  const notesValue = form.watch("notes") || "";
  // Khi số hoàn lỗi, nháp dùng mức trước lần sửa ô này. Không lấy chữ số đầu của “1,5tr”.
  const lastValidRefund = useRef({ depositRefund, depositRefundTouched: refundTouched });
  useEffect(() => {
    const refund = Number.isFinite(depositRefund)
      ? { depositRefund, depositRefundTouched: refundTouched }
      : lastValidRefund.current;
    onDraftChange({ moveOut: { ...refund, excessRent: Number(excessRent) || 0,
      notes: notesValue, shortfallMode, receiptAccountId } });
  }, [onDraftChange, depositRefund, refundTouched, excessRent, notesValue, shortfallMode, receiptAccountId]);

  // Calculate outstanding debt from unpaid invoices
  const outstandingDebt = useMemo(() => {
    return unpaidInvoices.reduce((sum, inv) => sum + inv.amount_due, 0);
  }, [unpaidInvoices]);

  // Phép quyết toán nằm ở lib/terminationSettlement — MỘT nguồn sự thật, có
  // property test, và soi gương đúng phần toán trong
  // public.terminate_contract_move_out_impl. Màn xác nhận nói con số nào thì
  // server phải ghi đúng con số đó, vì thao tác này không hoàn tác được.
  const totalDeductions = outstandingDebt + extraTotal;
  const settlement = useMemo(
    () =>
      computeTerminationSettlement({
        depositPaid,
        depositRefundRequested: retention.depositSent,
        excessRent,
        outstandingDebt,
        extraChargesTotal: extraTotal,
        customerRefundTotal: refundTotal,
      }),
    [depositPaid, retention.depositSent, excessRent, outstandingDebt, extraTotal, refundTotal],
  );
  const otherExtraTotal = extraTotal - retention.retained;
  const settlementAmount = settlement.net;
  const needsReceipt = settlementAmount < 0 && shortfallMode === "PAID";
  const receiving = useReceivingCashbooks(needsReceipt ? selectedOrganizationId : null, null, collector?.id);
  const personal = receiving.data?.personalCashBook;
  const selectedReceipt = realAccounts.find((a) => a.id === (receiptAccountId || personal?.id));
  const receiptBook = needsReceipt && selectedReceipt
    ? selectedReceipt.id === personal?.id ? personal : selectedReceipt
    : null;
  const missingReceipt = needsReceipt && !receiptBook;
  const receiptChanged = pendingReceipt !== (receiptBook?.id ?? null);

  const onSubmit = (data: TerminateMoveOutFormData) => {
    if (!settlementValid || !refundReady || missingReceipt || data.deposit_refund !== depositRefund) return;
    setPendingReceipt(receiptBook?.id ?? null);
    setPendingData(data);
    setConfirmOpen(true);
  };

  const doTerminate = async () => {
    if (!pendingData || !settlementValid || !refundReady || missingReceipt || receiptChanged || pendingData.deposit_refund !== depositRefund) return;
    setConfirmOpen(false);
    const sent = retentionFor(pendingData.deposit_refund);
    try {
      await onSettle({
        depositRefund: sent.depositSent,
        excessRent: pendingData.excess_rent,
        outstandingDebt,
        // Không có số hỗ trợ thì gửi ghi chú đúng như trước (khoá lặp so cả ghi chú).
        notes: supportNote ? [pendingData.notes?.trim(), supportNote].filter(Boolean).join("\n") : pendingData.notes,
        extraCharges: chargesFor(sent.retained),
        refundItems,
        shortfallMode,
        receiptAccountId: pendingReceipt,
      });
      onClose();
    } catch { /* Mutation reports the error; keep settlement inputs. */ }
  };

  const formatDate = (dateStr: string | null) =>
    dateStr ? new Date(dateStr).toLocaleDateString("vi-VN", { day: "2-digit", month: "2-digit", year: "numeric" }) : "—";

  return (
    <Form {...form}>
      <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-6">
        {/* Section 1: Thông tin hợp đồng (readonly) */}
        <div className="space-y-3">
          <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">
            Thông tin hợp đồng
          </h3>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-xs text-muted-foreground">Mã HĐ</label>
              <Input
                value={contract.contract_number || "—"}
                readOnly
                disabled
                className="bg-muted h-8 text-sm"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs text-muted-foreground">
                Khách hàng
              </label>
              <Input
                value={customerName}
                readOnly
                disabled
                className="bg-muted h-8 text-sm"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs text-muted-foreground">Phòng</label>
              <Input
                value={locationDisplay}
                readOnly
                disabled
                className="bg-muted h-8 text-sm"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs text-muted-foreground">Ngày BĐ</label>
              <Input
                value={formatDate(contract.start_date)}
                readOnly
                disabled
                className="bg-muted h-8 text-sm"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs text-muted-foreground">Ngày KT</label>
              <Input
                value={formatDate(contract.end_date)}
                readOnly
                disabled
                className="bg-muted h-8 text-sm"
              />
            </div>
            <FormField
              control={form.control}
              name="move_out_date"
              render={({ field }) => (
                <FormItem className="space-y-1">
                  <FormLabel className="text-xs text-muted-foreground">
                    Ngày trả phòng đã xác nhận
                  </FormLabel>
                  <FormControl>
                    <DateInput
                      value={field.value || ""}
                      onChange={field.onChange}
                      onBlur={field.onBlur}
                      name={field.name}
                      className="h-8 text-sm"
                      disabled
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
          </div>
        </div>

        {/* Section 2: Công nợ khách hàng */}
        <div className="space-y-3">
          <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">
            Công nợ khách hàng
          </h3>
          {unpaidInvoices.length === 0 ? (
            <p className="text-sm text-muted-foreground italic">
              Không có hoá đơn chưa thanh toán
            </p>
          ) : (
            <div className="border rounded-md overflow-hidden">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="text-xs">Mã HĐ</TableHead>
                    <TableHead className="text-xs">Kỳ</TableHead>
                    <TableHead className="text-xs text-right">
                      Tổng tiền
                    </TableHead>
                    <TableHead className="text-xs text-right">
                      Đã TT
                    </TableHead>
                    <TableHead className="text-xs text-right">
                      Còn lại
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {unpaidInvoices.map((inv) => {
                    const total = Number(inv.total_amount) || 0;
                    const paid = Number(inv.paid_amount) || 0;
                    const remaining = inv.amount_due;
                    return (
                      <TableRow key={inv.id}>
                        <TableCell className="text-xs">
                          {inv.invoice_number || inv.id?.slice(0, 8)}
                        </TableCell>
                        <TableCell className="text-xs">
                          {inv.billing_month || "—"}
                        </TableCell>
                        <TableCell className="text-xs text-right">
                          {formatVND(total)}
                        </TableCell>
                        <TableCell className="text-xs text-right">
                          {formatVND(paid)}
                        </TableCell>
                        <TableCell className="text-xs text-right font-medium text-red-600">
                          {formatVND(remaining)}
                          {remaining < total - paid && (
                            <div className="text-xs font-normal text-muted-foreground">Đã loại nợ trùng kỳ</div>
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </div>

        {/* Section 3: Hoàn cọc và tiền thừa */}
        <div className="space-y-3">
          <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">
            Hoàn cọc và tiền thừa
          </h3>
          <div className="grid grid-cols-2 gap-3">
            <FormField
              control={form.control}
              name="deposit_refund"
              render={({ field }) => (
                <FormItem>
                  <FormLabel className="text-xs">Tiền cọc hoàn trả</FormLabel>
                  <FormControl>
                    <CurrencyInput
                      disabled={transferCase}
                      className="h-9 text-sm text-right"
                      value={field.value}
                      onFocus={() => {
                        if (Number.isFinite(depositRefund)) {
                          lastValidRefund.current = { depositRefund, depositRefundTouched: refundTouched };
                        }
                      }}
                      onChange={value => {
                        if (Number.isFinite(value)) setRefundTouched(true);
                        field.onChange(value);
                      }}
                      onBlur={field.onBlur}
                      name={field.name}
                    />
                  </FormControl>
                  <p className="text-[11px] text-muted-foreground">
                    Cọc theo HĐ: {formatVND(totalDeposit)}đ · Đã thu:{" "}
                    {formatVND(depositPaid)}đ
                  </p>
                  {reviewRefund && <div role="alert" className="space-y-2 rounded border border-amber-400 p-2 text-xs text-amber-900">
                    <p>Nháp cũ ghi hoàn {formatVND(depositRefund)}đ. Mức gợi ý hiện tại là {formatVND(suggestedRefund)}đ.
                      Xác nhận lại số hoàn, vì phần cọc giữ lại sẽ tính vào doanh thu.</p>
                    <Button type="button" size="sm" variant="outline" className="h-auto whitespace-normal"
                      onClick={() => setRefundTouched(false)}>Dùng mức gợi ý</Button>
                    <Button type="button" size="sm" variant="outline" className="h-auto whitespace-normal"
                      onClick={() => setRefundTouched(true)}>Giữ số của nháp</Button>
                  </div>}
                  {supportAmount > 0 && earlyTerms && <p className="text-[11px] text-sky-800 dark:text-sky-200" data-testid="exit-support-line">
                    Đã cấn sang {contractNumberLabel(earlyTerms.new_contract_number)}: {formatVND(supportAmount)}đ (khách cũ hỗ trợ khách nhận
                    phòng{earlyTerms.support_out_code ? `, phiếu ${earlyTerms.support_out_code}` : ''}). Cọc đã thu ở trên là phần còn lại sau khi cấn.
                  </p>}
                  {depositPaid > totalDeposit && <p className="text-xs text-muted-foreground">
                    Sổ cọc ghi nhận cao hơn mức thỏa thuận {formatVND(depositPaid - totalDeposit)}đ.
                    Đối chiếu phiếu thu rồi nhập số cọc thực giữ cần hoàn hoặc cấn.
                  </p>}
                  {Number(field.value || 0) > depositPaid && (
                    <p className="text-[11px] text-amber-700">
                      Vượt cọc đã thu — hệ thống chỉ hoàn tối đa{" "}
                      {formatVND(depositPaid)}đ.
                    </p>
                  )}
                  {retention.retained > 0 && (
                    <p className="rounded border border-amber-300 bg-amber-50 p-2 text-[11px] text-amber-900" data-testid="deposit-retained-line">
                      <b>{DEPOSIT_RETAINED_LABEL}: {formatVND(retention.retained)}đ</b> — phần cọc không hoàn cho khách,
                      tự thêm thành dòng thu trên hoá đơn thanh lý và ghi doanh thu. Cọc đem ra quyết toán:{" "}
                      {formatVND(retention.depositSent)}đ.
                    </p>
                  )}
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="excess_rent"
              render={({ field }) => (
                <FormItem>
                  {/* B2 (audit 03/07): nhãn nói đúng bản chất (credit khách trả dư);
                      chỉ phần NHẬP ở đây được áp vào quyết toán & tiêu khỏi credit. */}
                  <FormLabel className="text-xs">
                    Tiền thừa của khách (credit) áp vào quyết toán
                  </FormLabel>
                  <FormControl>
                    <CurrencyInput
                      className="h-9 text-sm text-right"
                      value={field.value}
                      onChange={field.onChange}
                      onBlur={field.onBlur}
                      name={field.name}
                    />
                  </FormControl>
                  {/* Dòng chữ cũ nói tính năng "chưa được kích hoạt" đã SAI từ
                      28/07/2026: migration 20260728150000 đặt
                      customer.credit.apply.v1 sang mode=ON và route CANONICAL cho
                      cả hai org. Nó đang bảo người dùng rằng một ô chạy được là
                      vô dụng. */}
                  {creditBalance > 0 ? (
                    <p className="text-[11px] text-blue-700">
                      Khách đang có <b>{formatVND(creditBalance)}đ</b> credit (tiền
                      trả dư). Nhập tối đa bằng số đó để cấn vào quyết toán; phần
                      không nhập vẫn treo trên hợp đồng sau khi thanh lý.
                    </p>
                  ) : (
                    <p className="text-[11px] text-muted-foreground">
                      Hợp đồng này không có tiền trả dư — để trống. Muốn trả lại
                      tiền phòng những ngày khách không ở thì dùng mục{" "}
                      <b>Hoàn lại khách</b> bên dưới.
                    </p>
                  )}
                  <FormMessage />
                </FormItem>
              )}
            />
          </div>
        </div>

        {/* Section 3b: Thu thêm — vào HOÁ ĐƠN THANH LÝ RIÊNG (kind SETTLEMENT,
            đúng kỳ tháng trả phòng), KHÔNG đụng hoá đơn tiền phòng của tháng. */}
        <div className="border-t pt-4">
          {earlyTerms?.early_reason === 'SALE_ASSISTED' && <div className="mb-3 space-y-2 rounded border p-3 text-sm" data-testid="broker-fee-line">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p>{brokerFee ? brokerFee.description : 'Phí môi giới'}: <strong>{formatVND(earlyTerms.broker_fee)} đ</strong>
                {earlyTerms.sale_name && <span className="text-muted-foreground"> · sale {earlyTerms.sale_name}</span>}</p>
              {earlyTerms.exit_state === 'PENDING' && !earlyTerms.fee_applied_at && <Button type="button" size="sm" variant="outline"
                disabled={isPending} onClick={() => setFeeEditing(true)}>Sửa phí</Button>}
            </div>
            <p className="text-xs text-muted-foreground">{earlyTerms.broker_fee > 0
              ? 'Dòng thu thêm tự có và khoá, cấn từ cọc như các khoản thu khác. Phiếu hoa hồng cho sale lập ngay sau khi quyết toán.'
              : 'Phí môi giới đang là 0 đồng: không có dòng phí, không phát sinh phiếu hoa hồng môi giới.'}</p>
            {feeEditing && <BrokerFeeEditDialog terms={earlyTerms} open={feeEditing} onOpenChange={setFeeEditing} />}
          </div>}
          <TerminationExtraCharges
            contract={contract}
            chargeDate={form.watch("move_out_date")}
            onChange={setExtraCharges}
            onValidityChange={setChargesValid}
            suggestedRows={suggestedRows}
            initialDraft={initialDraft.extra}
            onDraftChange={onExtraDraft}
          />
          {extraTotal > 0 && (
            <div className="mt-3 flex items-start gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-800">
              <ReceiptText className="h-4 w-4 mt-0.5 shrink-0" />
              <p>
                Các khoản này vào <strong>hoá đơn thanh lý riêng</strong> (kỳ tháng
                trả phòng) và được khấu trừ vào cọc — <strong>không</strong> sửa hoá
                đơn tiền phòng hằng tháng.
              </p>
            </div>
          )}
        </div>

        {/* Section 3c: Hoàn lại khách — vế ngược của "Thu thêm". Chỉ có ở nhánh
            rời phòng; nhánh bỏ cọc không có mục này (bút toán bỏ cọc bị
            guard_termination_forfeit_voucher_v1 khoá cứng). */}
        <div className="border-t pt-4">
          <TerminationRefundItems
            contract={contract}
            moveOutDate={form.watch("move_out_date")}
            defaultFromDate={refundFromHandoverDate(earlyTerms) ? earlyTerms?.actual_move_out_on : undefined}
            onChange={setRefundItems}
            onValidityChange={setRefundValid}
            initialDraft={initialDraft.refund}
            onDraftChange={onRefundDraft}
          />
          {refundTotal > 0 && (
            <div className="mt-3 flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-900">
              <Undo2 className="h-4 w-4 mt-0.5 shrink-0" />
              <p>
                {settlement.owedApplied > 0 ? (
                  <>
                    <strong>{formatVND(settlement.owedApplied)} đ</strong> được{" "}
                    <strong>cấn thẳng vào công nợ</strong> (không ra tiền mặt)
                    {settlement.refundOwed > 0 ? (
                      <>
                        , còn <strong>{formatVND(settlement.refundOwed)} đ</strong>{" "}
                        chi trả khách trên phiếu hoàn.
                      </>
                    ) : (
                      "."
                    )}
                  </>
                ) : (
                  <>
                    <strong>{formatVND(refundTotal)} đ</strong> cộng vào phiếu chi
                    hoàn khách. Khoản này <strong>giảm lợi nhuận</strong> — khác
                    hoàn cọc (tiền giữ hộ, ngoài KQKD).
                  </>
                )}
              </p>
            </div>
          )}
        </div>

        {/* Section 4: Tổng hợp (auto-calculated realtime) */}
        <div className="space-y-3">
          <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">
            Tổng hợp
          </h3>
          <div className="rounded-xl border bg-muted/30 p-4 text-sm">
            <div className="space-y-1.5">
              <div className="flex justify-between">
                <span className="text-muted-foreground">Tổng công nợ</span>
                <span className="font-medium tabular-nums text-red-600">
                  {formatVND(outstandingDebt)} đ
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Cọc đem ra quyết toán</span>
                <span className="font-medium tabular-nums text-emerald-600">
                  {formatVND(settlement.deposit)} đ
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Tiền phòng thừa</span>
                <span className="font-medium tabular-nums text-emerald-600">
                  {formatVND(excessRent)} đ
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Hoàn lại khách</span>
                <span className="font-medium tabular-nums text-emerald-600">
                  {formatVND(refundTotal)} đ
                </span>
              </div>
              {refundItems
                .filter((it) => (it.amount || 0) > 0)
                .map((it, i) => (
                  <div
                    key={i}
                    className="flex justify-between text-xs text-muted-foreground pl-4"
                  >
                    <span>· {it.description || it.kind}</span>
                    <span className="tabular-nums">
                      {formatVND(it.amount || 0)} đ
                    </span>
                  </div>
                ))}
              <div className="flex justify-between">
                <span className="text-muted-foreground">Tổng thu thêm</span>
                <span className="font-medium tabular-nums text-red-600">
                  {formatVND(extraTotal)} đ
                </span>
              </div>
              {/* A3 (chủ ý nghiệp vụ giữ mặc định vệ sinh 200k — chỉ liệt kê rõ
                  từng khoản để người duyệt nhìn thấy ngay, không gộp mờ). */}
              {extraCharges
                .filter((it) => (it.amount || 0) > 0)
                .map((it, i) => (
                  <div
                    key={i}
                    className="flex justify-between text-xs text-muted-foreground pl-4"
                  >
                    <span>· {it.description || it.kind}</span>
                    <span className="tabular-nums">
                      {formatVND(it.amount || 0)} đ
                    </span>
                  </div>
                ))}
              <div className="flex justify-between border-t border-dashed pt-1.5">
                <span className="text-muted-foreground">
                  Tổng khấu trừ <span className="text-xs">(công nợ + thu thêm)</span>
                </span>
                <span className="font-medium tabular-nums text-red-600">
                  −{formatVND(totalDeductions)} đ
                </span>
              </div>
            </div>

            <div
              className={`mt-3 flex items-center justify-between rounded-lg border px-3.5 py-3 ${
                settlementAmount >= 0
                  ? "border-emerald-200 bg-emerald-50"
                  : "border-red-200 bg-red-50"
              }`}
            >
              <div className="flex flex-col">
                <span className="font-semibold">
                  {settlementAmount >= 0
                    ? "Chủ nhà trả lại khách"
                    : "Khách còn phải trả"}
                </span>
                <span className="text-xs text-muted-foreground">
                  Số tiền quyết toán
                </span>
              </div>
              {/* A5: bỏ dấu "−" gây nhiễu cho số tiền khách NỢ — hướng đã nói ở nhãn */}
              <span
                className={`text-xl font-bold tabular-nums ${
                  settlementAmount >= 0 ? "text-emerald-700" : "text-red-700"
                }`}
              >
                {formatVND(Math.abs(settlementAmount))} đ
              </span>
            </div>

            {/* A5 (audit 03/07): quyết toán âm — hỏi rõ tiền phần thiếu đã thu chưa,
                tránh ghi doanh thu ảo khi khách chưa trả. */}
            {settlementAmount < 0 && (
              <RadioGroup
                value={shortfallMode}
                onValueChange={(v) => setShortfallMode(v as "PAID" | "DEBT")}
                className="mt-3 gap-2"
              >
                <label className="flex items-start gap-2 rounded-md border p-2.5 text-sm cursor-pointer has-[[data-state=checked]]:border-emerald-400 has-[[data-state=checked]]:bg-emerald-50">
                  <RadioGroupItem value="PAID" className="mt-0.5" />
                  <span className="flex-1">
                    <b>Khách đã trả đủ {formatVND(Math.abs(settlementAmount))}đ</b>{" "}
                    khi rời phòng — ghi nhận thu ngay.
                    {shortfallMode === "PAID" && (
                      <span className="mt-2 block" onClick={(e) => e.preventDefault()}>
                        <span className="text-xs text-muted-foreground block mb-1">
                          Sổ nhận tiền (tiền thật vào két nào)
                        </span>
                        <Select value={receiptBook?.id ?? ""} onValueChange={setReceiptAccountId}>
                          <SelectTrigger aria-label="Sổ nhận tiền" className="h-8 text-sm bg-white">
                            <SelectValue placeholder="Chọn sổ nhận tiền">{receiptBook?.name}</SelectValue>
                          </SelectTrigger>
                          <SelectContent>
                            {realAccounts.map((a) => (
                              <SelectItem key={a.id} value={a.id}>
                                {a.name}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        {missingReceipt && (
                          <span className="mt-1 block text-xs text-amber-800" role="status">
                            {accountsQuery.isPending || receiving.isLoading ? "Đang tìm sổ nhận tiền…"
                              : realAccounts.length > 0 ? "Chọn sổ nhận tiền trước khi thanh lý."
                              : accountsQuery.isError ? "Chưa tải được danh sách sổ. Đóng hộp này rồi mở lại, hoặc chọn «Ghi nợ»."
                              : "Chưa có sổ nhận tiền nào để chọn. Chọn «Ghi nợ», hoặc nhờ chủ công ty cài sổ nhận tiền."}
                          </span>
                        )}
                      </span>
                    )}
                  </span>
                </label>
                <label className="flex items-start gap-2 rounded-md border p-2.5 text-sm cursor-pointer has-[[data-state=checked]]:border-amber-400 has-[[data-state=checked]]:bg-amber-50">
                  <RadioGroupItem value="DEBT" className="mt-0.5" />
                  <span>
                    <b>Ghi nợ</b> — hoá đơn giữ công nợ{" "}
                    {formatVND(Math.abs(settlementAmount))}đ chờ thu sau; không
                    ghi doanh thu khi chưa thu được tiền.
                  </span>
                </label>
              </RadioGroup>
            )}
          </div>
        </div>

        {/* Notes */}
        <FormField
          control={form.control}
          name="notes"
          render={({ field }) => (
            <FormItem>
              <FormLabel className="text-xs">Ghi chú</FormLabel>
              <FormControl>
                <Textarea
                  placeholder="Ghi chú thanh lý..."
                  rows={2}
                  className="text-sm"
                  {...field}
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        <DialogFooter className="gap-2">
          <Button type="button" variant="ghost" onClick={onBack}>
            <ArrowLeft className="h-4 w-4 mr-1" />
            Quay lại
          </Button>
          <Button type="button" variant="outline" onClick={onClose}>
            Hủy
          </Button>
          <SaveDraftButton onSaveDraft={onSaveDraft} disabled={isPending || draftSaveDisabled} saving={draftSaving} />
          <Button
            type="submit"
            variant="destructive"
            disabled={isPending || !settlementValid || !refundReady || missingReceipt}
          >
            {isPending && !draftSaving && (
              <Loader2 className="h-4 w-4 mr-2 animate-spin" />
            )}
            Lập hoá đơn & Thanh lý
          </Button>
        </DialogFooter>
      </form>

      {/* B4: xác nhận hệ quả — không thể hoàn tác */}
      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Xác nhận thanh lý — khách rời phòng</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-1.5 text-sm">
                {supportAmount > 0 && (
                  <div className="flex justify-between">
                    <span>Đã cấn sang cọc hợp đồng khách nhận (khách cũ hỗ trợ)</span>
                    <b className="tabular-nums">{formatVND(supportAmount)} đ</b>
                  </div>
                )}
                <div className="flex justify-between">
                  <span>Cọc hoàn/cấn (kẹp theo đã thu)</span>
                  <b className="tabular-nums">
                    {formatVND(settlement.deposit)} đ
                  </b>
                </div>
                {retention.retained > 0 && (
                  <div className="flex justify-between gap-2 text-left text-amber-900" data-testid="confirm-deposit-retained">
                    <span>{DEPOSIT_RETAINED_LABEL} (doanh thu)</span>
                    <b className="tabular-nums whitespace-nowrap">{formatVND(retention.retained)} đ</b>
                  </div>
                )}
                <div className="flex justify-between">
                  <span>Công nợ được quyết toán</span>
                  <b className="tabular-nums">{formatVND(outstandingDebt)} đ</b>
                </div>
                {otherExtraTotal > 0 && (
                  <div className="flex justify-between">
                    <span>Thu thêm</span>
                    <b className="tabular-nums">{formatVND(otherExtraTotal)} đ</b>
                  </div>
                )}
                {excessRent > 0 && (
                  <div className="flex justify-between">
                    <span>Tiền thừa (credit) áp vào quyết toán</span>
                    <b className="tabular-nums">{formatVND(excessRent)} đ</b>
                  </div>
                )}
                {refundTotal > 0 && (
                  <>
                    <div className="flex justify-between">
                      <span>Hoàn lại khách</span>
                      <b className="tabular-nums">{formatVND(refundTotal)} đ</b>
                    </div>
                    {settlement.owedApplied > 0 && (
                      <div className="flex justify-between pl-4 text-xs text-muted-foreground">
                        <span>· cấn vào công nợ (không ra tiền mặt)</span>
                        <span className="tabular-nums">
                          {formatVND(settlement.owedApplied)} đ
                        </span>
                      </div>
                    )}
                    {settlement.refundOwed > 0 && (
                      <div className="flex justify-between pl-4 text-xs text-muted-foreground">
                        <span>· chi trả khách (giảm lợi nhuận)</span>
                        <span className="tabular-nums">
                          {formatVND(settlement.refundOwed)} đ
                        </span>
                      </div>
                    )}
                  </>
                )}
                {/* [A2] Sau khi bỏ auto-fill, excessRent mặc định = 0 nên màn
                    hình xác nhận cuối cùng sẽ KHÔNG nhắc gì tới credit của
                    khách. Với thao tác không hoàn tác được, phải nói rõ khoản
                    đó không nằm trong quyết toán này. */}
                {creditBalance > excessRent && (
                  <div className="rounded-md border border-amber-300 bg-amber-50 p-2 text-[11px] text-amber-900">
                    Khách còn{" "}
                    <b>{formatVND(creditBalance - excessRent)} đ</b> tiền trả dư
                    (credit) KHÔNG nằm trong quyết toán này. Sau khi thanh lý,
                    khoản đó vẫn treo trên hợp đồng và phải hoàn hoặc cấn trừ
                    thủ công.
                  </div>
                )}
                <div className="flex justify-between border-t pt-1.5">
                  <span>
                    {settlementAmount >= 0
                      ? "Trả lại khách"
                      : shortfallMode === "PAID"
                        ? "Khách trả thêm (ghi thu ngay)"
                        : "Khách còn nợ (ghi nợ chờ thu)"}
                  </span>
                  <b className="tabular-nums">
                    {formatVND(Math.abs(settlementAmount))} đ
                  </b>
                </div>
                {needsReceipt && (
                  <div className="flex justify-between gap-2">
                    <span>Sổ nhận tiền</span>
                    <b className="text-right">{receiptChanged ? "Sổ đã đổi. Quay lại chọn lại sổ." : receiptBook?.name}</b>
                  </div>
                )}
                <p className="pt-2 text-muted-foreground">
                  Thao tác này <b>không thể hoàn tác</b>: hợp đồng chuyển "Đã
                  thanh lý", phòng được giải phóng, phiếu thu/chi được tạo.
                </p>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Xem lại</AlertDialogCancel>
            <AlertDialogAction onClick={doTerminate} disabled={isPending || !settlementValid || !refundReady || missingReceipt || receiptChanged}>
              Xác nhận thanh lý
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Form>
  );
}
