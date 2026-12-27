import {validateInputDrafts} from '@/lib/inputDraftValidation';
import {focusFirstError} from '@/lib/formErrors';
import { cauDongPhi, feeFailureMessage } from "@/lib/feeFeedback";
import { voucherFailureMessage } from '@/lib/voucherFeedback';
// =============================================
// useUtilityPayState — state + hành động dùng chung cho màn Đóng tiền Điện nước
// (sheet mobile + panel desktop). Đơn vị là ĐỒNG HỒ (meter): 1 toà có thể nhiều
// đồng hồ điện / nước, mỗi đồng hồ 1 dòng, đóng + theo dõi riêng.
//
// Gói: sửa mã/chủ hộ inline (autosave theo đồng hồ), nhập tiền, chọn sổ quỹ,
// đính ảnh, đóng tiền, thêm/xoá đồng hồ, xem ảnh (lightbox). Có ảnh và sổ mình
// giữ thì đóng là Đã chi; thiếu thì phiếu ở Chưa chi. Chi và Huỷ phiếu dùng hộp
// chung của trang Thu chi (components/thu-chi); hook này chỉ hỏi sẵn `nut`.
//
// 30/07/2026 (Slice −1):
//   • §−1.5 KHÔNG GỬI ĐỒNG HỒ NULL. Dòng "synthetic" (toà chưa khai đồng hồ,
//     `accountId=null`) trước đây bấm check là gửi `p_utility_account_id=null`,
//     nhánh ELSE của `pay_utility_bill` TỰ TẠO một dòng
//     `building_utility_accounts` mới; vì `paidThisKy` khoá theo meter id nên
//     dòng đó KHÔNG BAO GIỜ hiện "đã đóng" ⇒ mời đóng lại. Nay client chặn từ
//     gốc và đổi thành hành động tường minh "Tạo công tơ".
//   • §−1.1/§−1.6 chốt in-flight cấp MODULE: hai bề mặt Điện & Nước cùng sống
//     trên /thanh-toan (bảng desktop trong PeriodFeePanel → UtilityEnContent, và
//     khối EN của PeriodFeeSheet). Hai instance hook = hai `amounts` riêng, nên
//     chống trùng phải nằm ngoài React: một Set khoá theo (kỳ × đồng hồ) chặn cú
//     bấm thứ hai NGAY, và một map "vừa tạo phiếu" bịt khe giữa lúc RPC trả về
//     và lúc reader refetch xong.
//     Ghi chú: state nhập liệu của EN CỐ TÌNH không dùng chung như GRID —
//     `.e2e-fleet/specs/utility-paste-receipt.spec.ts:169` assert dòng desktop
//     KHÔNG sáng đèn ảnh khi dán vào thẻ mobile, mà hai bề mặt EN dùng CÙNG khoá
//     (meter id) nên gộp `attach` là làm đỏ spec đó.
// =============================================

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { toast } from 'sonner';
import { fmtFull } from '@/lib/collect';
import { uploadReceiptToStorage, validateReceiptFile } from '@/lib/receiptUpload';
import { createReceiptProgress, type ReceiptProgress } from '@/lib/receiptProgress';
import { warmUploadConnection } from '@/lib/storage/resilientUpload';
import { soChonSan } from '@/lib/quickEntry/cashbook';
import { useOrganization } from '@/contexts/OrganizationContext';
import { useSoMinhGiu } from '@/hooks/thu-chi/useSoMinhGiu';
import { useThuChiNut } from '@/hooks/thu-chi/useThuChiNut';
import { useReceiptPasteTarget } from '@/hooks/useReceiptPasteTarget';
import {
  useUtilityAccounts,
  useUtilityPayments,
  usePayUtilityBill,
  useSaveUtilityMeter,
  useAddUtilityMeter,
  useDeleteUtilityMeter,
  type UtilType,
  type PaidInfo,
} from '@/hooks/useUtilityBills';

/** 1 dòng đồng hồ để render (đã lưu = có accountId; "synthetic" = dòng mặc định chưa lưu). */
export interface MeterRow {
  key: string;
  accountId: string | null;
  buildingId: string;
  buildingName: string;
  type: UtilType;
  persistedCode: string;
  persistedHolder: string;
  isSynthetic: boolean;
  canDelete: boolean;
}

// ── Chốt chống trùng dùng chung giữa MỌI instance (module-level) ─────────────
/** `${kỳ}::${khoá dòng}` đang có RPC bay — chặn re-entry trước cả re-render. */
const utilityInflight = new Set<string>();
/** Cả hai bề mặt phải chờ tệp của đúng kỳ và đồng hồ, kể cả trước khi React vẽ lại. */
const utilityUploading = new Map<string, ReceiptProgress>();
/** `${kỳ}::${meter id}` → số tiền vừa gửi, sống đến khi reader thấy phiếu. */
const utilityJustPaid = new Map<string, number>();
let utilityVersion = 0;
const utilitySubs = new Set<() => void>();
const bumpUtility = () => { utilityVersion += 1; utilitySubs.forEach((fn) => fn()); };
const subscribeUtility = (fn: () => void) => { utilitySubs.add(fn); return () => { utilitySubs.delete(fn); }; };
const getUtilityVersion = () => utilityVersion;

export function useUtilityPayState(
  billingMonth: string,
  buildings: { id: string; name: string }[],
  opts?: { enabled?: boolean },
) {
  const meterRead = useUtilityAccounts(opts);
  const { byBuilding, isLoading: loadingAccts } = meterRead;
  const payments = useUtilityPayments(billingMonth, opts);
  const { rows: phieuTrongKy, paidThisKy, pendingThisKy, noMeterThisKy, byDay, isLoading: loadingPay } = payments;
  // Đăng ký nhận thay đổi của kho chống trùng (bề mặt kia đóng thì bên này cũng
  // đổi trạng thái ngay, không chờ refetch).
  useSyncExternalStore(subscribeUtility, getUtilityVersion, getUtilityVersion);
  const enabled = opts?.enabled ?? true;
  const { selectedOrganizationId } = useOrganization();
  const { so: myBooks, truyVan: bookReads } = useSoMinhGiu(selectedOrganizationId, enabled);
  const defaultBookId = soChonSan(myBooks);
  /** Nút Chi / Hoàn tác / Huỷ của mọi phiếu trong kỳ, hỏi máy chủ một lượt. */
  const nut = useThuChiNut(enabled ? phieuTrongKy.map((r) => r.voucher_id) : []);
  const payMut = usePayUtilityBill();
  const saveMeterMut = useSaveUtilityMeter();
  const addMeterMut = useAddUtilityMeter();
  const deleteMeterMut = useDeleteUtilityMeter();

  const [draft, setDraft] = useState<Record<string, { code: string; holder: string }>>({});
  const [amountErrors,setAmountErrors]=useState<Record<string,string>>({});
  const [amounts, setAmounts] = useState<Record<string, number>>({});
  const [bookSel, setBookSel] = useState<Record<string, string>>({});
  const activeMonth = useRef<string | null>(billingMonth);
  useEffect(() => {
    activeMonth.current = billingMonth;
    return () => { activeMonth.current = null; };
  }, [billingMonth]);
  const receipts = useRef(new Map<string, Record<string, string>>());
  const attach = receipts.current.get(billingMonth) ?? {};
  const uploadingRef = useRef<string | null>(null);
  const uploading = (key: string) => utilityUploading.has(`${billingMonth}::${key}`);
  const progressOf = (key: string) => utilityUploading.get(`${billingMonth}::${key}`);
  const [payingKey, setPayingKey] = useState<string | null>(null);
  const [receiptView, setReceiptView] = useState<{ attachments: string[]; index: number | null }>({
    attachments: [], index: null,
  });

  const fileRef = useRef<HTMLInputElement>(null);
  const attachKeyRef = useRef<string | null>(null);

  const buildingName = (id: string) => buildings.find((b) => b.id === id)?.name ?? '';

  // ── Danh sách đồng hồ để render cho 1 toà (đã lưu + dòng mặc định nếu chưa có) ──
  const metersOf = (buildingId: string): MeterRow[] => {
    const list = byBuilding[buildingId] ?? [];
    const rows: MeterRow[] = [];
    (['electric', 'water'] as UtilType[]).forEach((type) => {
      const ms = list.filter((m) => m.type === type);
      if (ms.length === 0) {
        rows.push({
          key: `syn:${buildingId}:${type}`, accountId: null, buildingId,
          buildingName: buildingName(buildingId), type, persistedCode: '', persistedHolder: '',
          isSynthetic: true, canDelete: false,
        });
      } else {
        ms.forEach((m) =>
          rows.push({
            key: m.id, accountId: m.id, buildingId, buildingName: buildingName(buildingId),
            type, persistedCode: m.code, persistedHolder: m.holder, isSynthetic: false,
            // Đồng hồ đã có phiếu Chưa chi cũng không được xoá (server chặn,
            // nhưng đừng hiện nút mời bấm).
            canDelete: ms.length > 1 && !paidThisKy(m.id) && !pendingThisKy(m.id),
          }),
        );
      }
    });
    return rows;
  };

  const codeOf = (row: MeterRow) => draft[row.key]?.code ?? row.persistedCode;
  const holderOf = (row: MeterRow) => draft[row.key]?.holder ?? row.persistedHolder;
  const amountOf = (key: string) => amounts[`${billingMonth}::${key}`] ?? 0;

  const setField = (row: MeterRow, patch: Partial<{ code: string; holder: string }>) =>
    setDraft((d) => ({ ...d, [row.key]: { code: codeOf(row), holder: holderOf(row), ...patch } }));
  const setAmount = (key: string, v: number) => setAmounts((a) => ({ ...a, [`${billingMonth}::${key}`]: v }));
  const setBook = (key: string, id: string) => setBookSel((s) => ({ ...s, [key]: id }));

  const saveMeter = (row: MeterRow) => {
    const code = codeOf(row).trim();
    const holder = holderOf(row).trim();
    if (row.accountId) {
      if (code === (row.persistedCode ?? '') && holder === (row.persistedHolder ?? '')) return;
      saveMeterMut.mutate({ id: row.accountId, buildingId: row.buildingId, type: row.type, code, holder }, {onError: error=>toast.error(feeFailureMessage(error,"lưu thông tin đồng hồ"))});
    } else {
      if (!code && !holder) return; // dòng synthetic trống → chưa tạo
      saveMeterMut.mutate({ id: null, buildingId: row.buildingId, type: row.type, code, holder }, {onError: error=>toast.error(feeFailureMessage(error,"lưu thông tin đồng hồ"))});
    }
  };

  const addMeter = (buildingId: string, type: UtilType) => {
    addMeterMut.mutate({ buildingId, type }, {
      onError: (e) => toast.error(feeFailureMessage(e, "lưu đồng hồ điện/nước")),
    });
  };

  const typeText = (t: UtilType) => (t === 'electric' ? 'điện' : 'nước');

  /**
   * Khai công tơ cho dòng tổng hợp (synthetic) — thay cho nhánh "server tự tạo
   * công tơ trong im lặng" (§−1.5). Có gõ mã/chủ hộ thì tạo kèm luôn.
   */
  const createMeter = async (row: MeterRow) => {
    if (!row.isSynthetic) return;
    try {
      await saveMeterMut.mutateAsync({
        id: null, buildingId: row.buildingId, type: row.type,
        code: codeOf(row).trim(), holder: holderOf(row).trim(),
      });
      toast.success(`Đã tạo công tơ ${typeText(row.type)} — ${row.buildingName}. Giờ mới đóng tiền được.`);
    } catch (e) {
      toast.error(feeFailureMessage(e, "lưu đồng hồ điện/nước"));
    }
  };
  const deleteMeter = async (accountId: string) => {
    try {
      await deleteMeterMut.mutateAsync(accountId);
      toast.success('Đã xoá đồng hồ');
    } catch (e) {
      toast.error(feeFailureMessage(e, "xóa đồng hồ điện/nước"));
    }
  };

  /** Upload 1 file cho khoản `k` — dùng chung cho chọn file lẫn Ctrl+V. */
  const attachFile = useCallback(async (k: string, file: File) => {
    const lock = `${billingMonth}::${k}`;
    if (uploadingRef.current || utilityUploading.has(lock)) {
      toast.info('Đang tải ảnh, vui lòng chờ ảnh tải xong.');
      return;
    }
    if (utilityInflight.has(lock) || utilityJustPaid.has(lock) || paidThisKy(k) || pendingThisKy(k)) {
      toast.error('Phiếu đang gửi hoặc đã tạo. Hãy bổ sung ảnh trong chi tiết phiếu.');
      return;
    }
    const err = validateReceiptFile(file);
    if (err) { toast.error(err); return; }
    uploadingRef.current = k;
    warmUploadConnection();
    const progress = createReceiptProgress();
    utilityUploading.set(lock, progress);
    bumpUtility();
    try {
      const url = await uploadReceiptToStorage(file, undefined, progress.report);
      progress.confirmed();
      if (activeMonth.current === null) {
        toast.error('Đã rời màn hình điện nước. Ảnh tải xong nhưng chưa gắn vào phiếu. Hãy chọn lại ảnh khi lập phiếu.');
        return;
      }
      receipts.current.set(billingMonth, { ...receipts.current.get(billingMonth), [k]: url });
      toast.success('Đã đính kèm ảnh phiếu', { description: `Đã tải ảnh 100% vào bản nháp kỳ ${billingMonth}. Bấm Đóng tiền để lưu phiếu.` });
    } catch (ex) {
      toast.error(`Chưa tải được ảnh ${file.name}. Giữ ảnh và kiểm tra kết nối trước khi tải lại.`);
    } finally {
      uploadingRef.current = null;
      utilityUploading.delete(lock);
      bumpUtility();
    }
  }, [billingMonth, paidThisKy, pendingThisKy]);
  const onFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    const k = attachKeyRef.current;
    if (!file || !k) return;
    await attachFile(k, file);
  };

  // Ctrl+V ảnh chứng từ: đích là dòng đang RÊ CHUỘT, hoặc dòng vừa bấm ô Số
  // tiền. Đích nằm ở biến module (xem useReceiptPasteTarget) vì panel desktop
  // và sheet mobile cùng mount hook này → 2 instance tranh event 'paste'.
  const { setActiveKey, pasteProps } = useReceiptPasteTarget((k, file) => {
    void attachFile(k, file);
  }, `${selectedOrganizationId}|${billingMonth}`);

  const onAttachClick = (key: string) => {
    if (uploadingRef.current || uploading(key) || utilityInflight.has(`${billingMonth}::${key}`)) return;
    attachKeyRef.current = key;
    warmUploadConnection();
    setActiveKey(key);
    fileRef.current?.click();
  };

  /** Ô vừa gửi phiếu xong nhưng reader chưa refetch kịp — trả số tiền vừa gửi. */
  const justPaidThisKy = (accountId: string | null | undefined): number | undefined =>
    !accountId || paidThisKy(accountId) || pendingThisKy(accountId) ? undefined : utilityJustPaid.get(`${billingMonth}::${accountId}`);
  // Danh sách đã thấy phiếu thì bỏ dấu "vừa tạo": huỷ phiếu đó xong đồng hồ phải
  // đóng lại được ngay, không bị dấu cũ chặn.
  useEffect(() => {
    let daBo = false;
    for (const r of phieuTrongKy) daBo = utilityJustPaid.delete(`${billingMonth}::${r.account_id}`) || daBo;
    if (daBo) bumpUtility();
  }, [phieuTrongKy, billingMonth]);

  const submitPay = async (row: MeterRow, name: string, root?:HTMLElement|null) => {
    if(root && !validateInputDrafts(root))return;
    // §−1.5: KHÔNG BAO GIỜ gửi p_utility_account_id = null. Server (WS-B) cũng
    // từ chối, nhưng chặn ở đây mới nói được câu tiếng Việt tử tế.
    if (!row.accountId) {
      toast.error(
        `${row.buildingName} chưa khai công tơ ${typeText(row.type)}. Bấm "Tạo công tơ" trên dòng này rồi mới đóng tiền được.`,
        { duration: 8_000 },
      );
      return;
    }
    const amount = amountOf(row.key);
    if (!Number.isFinite(amount) || amount <= 0) {const message='Nhập số tiền cần đóng lớn hơn 0.';setAmountErrors(errors=>({...errors,[row.key]:message}));void focusFirstError({[`utility_amount_${row.key}`]:message},{root});return;}
    setAmountErrors(errors=>{const next={...errors};delete next[row.key];return next;});
    // Lần trước chưa rõ kết quả không chặn ở đây nữa: usePayUtilityBill tự đối chiếu (gửi lại; máy chủ khoá công tơ ×
    // tháng rồi báo "ĐÃ CÓ phiếu chi …" kèm mã nếu lần trước đã ghi).
    const lock = `${billingMonth}::${row.key}`;
    if (utilityUploading.has(lock)) {
      toast.info('Đang tải ảnh chứng từ. Chờ tải xong rồi đóng tiền.');
      return;
    }
    if (utilityInflight.has(lock)) {
      toast.error('Đang gửi phiếu cho đồng hồ này — chờ kết quả rồi hãy bấm lại.');
      return;
    }
    if (justPaidThisKy(row.accountId) != null) {
      toast.error(`Vừa tạo phiếu ${typeText(row.type)} cho đồng hồ này ở kỳ ${billingMonth} — chờ danh sách cập nhật.`);
      return;
    }
    utilityInflight.add(lock);
    const receiptUrl = receipts.current.get(billingMonth)?.[row.key];
    setPayingKey(row.key);
    try {
      const receipt = await payMut.mutateAsync({
        buildingId: row.buildingId, type: row.type, billingMonth, amount,
        code: codeOf(row).trim(), holder: holderOf(row).trim(),
        accountId: bookSel[row.key] ?? defaultBookId,
        utilityAccountId: row.accountId,
        attachments: receiptUrl ? [receiptUrl] : undefined,
      });
      utilityJustPaid.set(`${billingMonth}::${row.accountId}`, amount);
      setAmounts((a) => { const n = { ...a }; delete n[lock]; return n; });
      const inMonth = { ...receipts.current.get(billingMonth) };
      delete inMonth[row.key];
      receipts.current.set(billingMonth, inMonth);
      const bao = cauDongPhi(receipt, `Tiền ${typeText(row.type)} · ${name} · ${fmtFull(amount)}`);
      toast[bao.kind](bao.message, { description: bao.description });
    } catch (ex) {
      toast.error(voucherFailureMessage(ex, "tạo phiếu điện/nước"));
    } finally {
      utilityInflight.delete(lock);
      setPayingKey(null);
      bumpUtility();
    }
  };

  return {
    detailsLoading: bookReads.some((q) => q.isLoading),
    detailsError: meterRead.isError || payments.isError || bookReads.some((q) => q.isError),
    refetchDetails: () => Promise.all([meterRead.refetch(), payments.refetch(), ...bookReads.map((q) => q.refetch())]),
    // data
    metersOf, paidThisKy, pendingThisKy, noMeterThisKy, justPaidThisKy, byDay, loadingPay, loadingAccts,
    myBooks, defaultBookId, nut,
    // per-row getters/setters
    codeOf, holderOf, amountOf, setField, setAmount, amountErrors,
    bookSel, setBook, attach, uploading, progressOf, saveMeter,
    payingKey, submitPay,
    // meters
    addMeter, adding: addMeterMut.isPending, deleteMeter, deleting: deleteMeterMut.isPending,
    createMeter, creatingMeter: saveMeterMut.isPending,
    // attach input (pasteProps: spread vào dòng để rê chuột + Ctrl+V dán ảnh)
    fileRef, onFileChange, onAttachClick, setActiveKey, pasteProps,
    // xem ảnh phiếu chi (lightbox)
    receiptView,
    viewReceipt: (attachments: string[], index = 0) => {
      if (attachments && attachments.length) setReceiptView({ attachments, index });
    },
    setReceiptIndex: (index: number | null) => setReceiptView((v) => ({ ...v, index })),
  };
}

export type { PaidInfo };
