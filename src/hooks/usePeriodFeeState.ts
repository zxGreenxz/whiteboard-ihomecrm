import {validateInputDrafts} from '@/lib/inputDraftValidation';
import {focusFirstError} from '@/lib/formErrors';
import { cauDongPhi, feeFailureMessage } from "@/lib/feeFeedback";
import { voucherFailureMessage, voucherOutcomeUnknown } from '@/lib/voucherFeedback';
// =============================================================================
// usePeriodFeeState V2 — state + hành động dùng chung (desktop panel + mobile sheet)
// cho họ GRID của trang "Đóng tiền Tập trung theo Kỳ". 1 dòng / tòa.
//
// V2 (10/07):
//   - FIX leak: reset toàn bộ state khi đổi hạng mục/kỳ (trước đây tiền gõ ở
//     Internet lây sang Rác, saveConfig ghi nhầm hạng mục).
//   - Sổ chọn sẵn tòa×hạng mục×user (profiles.ui_preferences key 'feeBooks'), chỉ
//     trong các sổ người đang bấm giữ. Có ảnh và sổ ⇒ Đã chi; thiếu ⇒ Chưa chi.
//   - Đa kỳ = TỔNG cả khoảng (đã chốt): toast/hint không nhân n nữa.
//   - Chống đóng trùng: pay lần 1 không force → RPC trả warning → expose
//     dupConfirm để UI hiện hộp xác nhận → confirmPayDup() gọi lại force.
//   - Sửa theo TỪNG PHIẾU (vouchers payload) — hết mất ảnh/ghi chú.
//   - Camera nhanh đính ảnh vào phiếu ngay trên dòng (cùng cửa với trang Thu chi).
//   - Chi, Hoàn tác, Huỷ KHÔNG ở đây: mỗi bề mặt mở hộp chung của trang Thu chi
//     (components/thu-chi: useHopPhieu, NutPhieu); hook này chỉ hỏi sẵn `nut`.
//
// V3 (30/07 — Slice −1 §−1.6): STATE NHẬP LIỆU RA KHO DÙNG CHUNG.
//   /thanh-toan mount ĐỒNG THỜI PeriodFeePanel (cột trái) và PeriodFeeSheet
//   (khung điện thoại) — đó là CHỦ Ý sản phẩm, có spec bảo vệ
//   (.e2e-fleet/specs/thanh-toan-page.spec.ts:20/:27/:32 assert cả hai cùng
//   render; :143 assert panel chỉ bị CSS ẩn ở <1024px). Nhưng trước V3 mỗi bề
//   mặt gọi hook này riêng nên `amounts/bookSel/attach/payingKey` là HAI Record
//   độc lập ⇒ cùng một (toà × hạng mục × kỳ) đóng được HAI lần.
//   Hình dạng lỗi đã xảy ra thật trên production: PC2606046 + PC2606047,
//   'tiền nhà 102LVT', 66.000.000đ ×2, cùng người tạo, cùng voucher_date, cả hai
//   APPROVED+POSTED, cách nhau 460ms.
//   ⚠ ĐÍNH CHÍNH (đo lại 30/07): cặp đó mang `system_source = NULL` ⇒ do đường
//   TẠO PHIẾU CHUNG bên Thu chi, KHÔNG do `pay_period_fee`/lưới phí cố định này
//   (hàm đó đóng dấu 'fixed_fee', và cả DB chỉ có 2 phiếu 'fixed_fee', không
//   trùng nhau). 23 slot phí cố định trùng trên prod = 20 slot NULL + 3 slot
//   'utility.bill', 0 slot 'fixed_fee'. Vậy V3 + khoá slot của pay_period_fee
//   chặn ĐƯỜNG GHI CỦA CHÍNH TRANG NÀY; writer phiếu chung vẫn hở, đừng ghi nhận
//   là "đã bịt lỗ 23 slot".
//   Nay các Record đó nằm ở KHO NGOÀI REACT khoá theo (hạng mục | kỳ):
//     • hai bề mặt đang cùng hạng mục ⇒ đọc/ghi CÙNG một ô nhớ;
//     • hai bề mặt khác hạng mục ⇒ khoá khác nhau nên KHÔNG lây tiền chéo
//       (giữ đúng FIX P0 leak của V2, nay bằng cấu trúc chứ không bằng reset);
//     • một chốt in-flight ĐỒNG BỘ (Set, không qua React state) + cờ `justPaid`
//       chặn cú bấm thứ hai trong khe 460ms giữa lúc RPC trả về và lúc reader
//       refetch xong.
//   KHÔNG hoist theo kiểu unmount một bề mặt theo breakpoint — làm vậy là làm
//   đỏ chính spec ở trên. Cũng KHÔNG đụng `useReceiptPasteTarget` (arbitration
//   cấp module đã đúng, có spec hồi quy riêng).
//   Modal (edit/dup) CỐ TÌNH giữ LOCAL từng bề mặt: mỗi bề mặt render bộ modal
//   của mình, dùng chung state là mở hai hộp thoại xếp lớp.
// =============================================================================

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
import { useThuChiSua } from '@/hooks/thu-chi/useThuChiSua';
import { useUiPreferences, useSetUiPreference } from '@/hooks/useUiPreferences';
import { useReceiptPasteTarget } from '@/hooks/useReceiptPasteTarget';
import {
  usePayPeriodFee,
  useUpdatePeriodFee,
  useUpsertFeeAccount,
  type PeriodFeeStatus,
  type PeriodFeeVoucher,
  type FeeAccount,
} from '@/hooks/usePeriodFees';
import type { FeeCategory } from '@/lib/feeCategories';
import {
  type FeeSlot,
  type JustPaidMark,
  addMonths,
  readSlot, writeSlot, subscribeSlot, retainSlot, releaseSlot, inflightPays,
} from '@/lib/periodFeeSlots';

// 31/08 (audit P3-03): kho slot + toán kỳ tách sang src/lib/periodFeeSlots.ts
// để test được không cần React — re-export giữ nguyên đường import của
// Panel/Sheet. Hành vi KHÔNG đổi.
export { addMonths, rangeLabel } from '@/lib/periodFeeSlots';

/** Mục tiêu mở modal Sửa phiếu (seed từ 1 phiếu CỤ THỂ). */
export interface FeeEditTarget {
  voucherId: string;
  title: string;
  categoryLabel: string;
  buildingName: string;
  /**
   * TỔNG CẢ PHIẾU (`voucherTotal`), không phải phần thuộc hạng mục đang xem:
   * `update_period_fee` ghi lại `p_amount` thành số tiền CỦA PHIẾU, nên seed bằng
   * số một-phần là mời người dùng thu nhỏ phiếu mà tưởng chỉ sửa hạng mục.
   */
  amount: number;
  /** = amount; giữ tường minh để so với `itemAmount` khi phiếu đa hạng mục. */
  voucherTotal: number;
  /** Phần thuộc hạng mục đang xem (Σ item khớp) — chỉ để hiển thị đối chiếu. */
  itemAmount: number;
  periodStart: string;
  periodEnd: string;
  multi: boolean;
  /** Đã chi, hoặc phiếu lập từ trang Thu chi: ở đây chỉ thêm được ảnh và ghi chú. */
  khoaTien: boolean;
  daChi: boolean;
  bookName: string;
  itemCount: number;
  existingAttachments: string[];  // ảnh ĐANG có trên phiếu
  newAttachments: string[];       // ảnh vừa thêm trong modal (chưa lưu)
  notes: string;
  notesOriginal: string;          // để phát hiện có đổi hay không
  isAuto: boolean;
  /**
   * Token CAS seed lúc MỞ modal (audit 31/08 P2-05): hai bề mặt của trang mở
   * được hai modal Sửa cùng một phiếu — bản lưu sau phải bị server 55000 thay
   * vì nuốt im lặng sổ/ảnh của bản lưu trước.
   */
  updatedAt: string | null;
  /** Phiên bản phiếu lúc mở hộp, gửi kèm khi sửa ghi chú của phiếu đã chi. */
  phienBan: { expectedApprovalVersion?: number | null; expectedPostingVersion?: number | null };
}

/** Xác nhận đóng trùng (RPC trả warning). */
export interface DupConfirm {
  buildingId: string;
  buildingName: string;
  amount: number;
  existingAmount: number;
  existingCount: number;
  /**
   * Quyền "Đóng thêm" theo lời SERVER (khoá `can_force` của payload cảnh báo trùng),
   * đã lùi về cờ `canForce` của UI nếu server bản cũ không trả. Giữ lại trong đối
   * tượng này để lần bấm xác nhận dùng ĐÚNG câu trả lời đã mở hộp thoại.
   */
  canForce: boolean;
}

// ── KHO STATE DÙNG CHUNG (module-level) ─────────────────────────────────────
// Khoá = `${hạng mục}|${kỳ}`. Cùng khuôn với `useReceiptPasteTarget`: hai
// instance hook trên cùng một màn hình phải nói chuyện với nhau qua biến module,
// vì React state không đi xuyên hai cây con.
// 31/08 (audit P3-03): toàn bộ kho nằm ở src/lib/periodFeeSlots.ts (có unit
// test); ở đây chỉ còn tiêu thụ. JustPaidMark re-export giữ đường import cũ.
export type { JustPaidMark } from '@/lib/periodFeeSlots';

export function usePeriodFeeState(
  period: string,
  category: FeeCategory,
  buildings: { id: string; name: string }[],
  statusOf: (buildingId: string, categoryKey: string) => PeriodFeeStatus | undefined,
  accountOf: (buildingId: string, feeCategory: string) => FeeAccount | undefined,
  opts?: {
    /** Hoãn các reader phụ trợ khi parent đang hiển thị khu phí khác. */
    enabled?: boolean;
    /**
     * Được phép gửi `p_force=true` (đóng THÊM cho kỳ đã có phiếu). Chỉ chủ tổ
     * chức / superadmin — server cũng siết đúng lối này, cờ đây chỉ để không
     * mời người khác bấm một nút chắc chắn bị từ chối.
     */
    canForce?: boolean;
  },
) {
  const enabled = opts?.enabled ?? true;
  const { selectedOrganizationId } = useOrganization();
  const { so: myBooks, truyVan: bookReads } = useSoMinhGiu(selectedOrganizationId, enabled);
  const preferenceRead = useUiPreferences({ enabled });
  const uiPrefs = preferenceRead.data;
  const setPref = useSetUiPreference();
  const payMut = usePayPeriodFee();
  const updateMut = useUpdatePeriodFee();
  const suaMut = useThuChiSua();
  const upsertCfg = useUpsertFeeAccount();

  const key = category.serverKey;
  const canForce = !!opts?.canForce;

  // ── State NHẬP LIỆU: kho dùng chung, khoá theo (hạng mục | kỳ) ──
  const scope = `${key}|${period}`;
  const slot = useSyncExternalStore(
    useCallback((cb: () => void) => subscribeSlot(scope, cb), [scope]),
    useCallback(() => readSlot(scope), [scope]),
    useCallback(() => readSlot(scope), [scope]),
  );
  useEffect(() => {
    retainSlot(scope);
    return () => releaseSlot(scope);
  }, [scope]);
  const { amounts, bookSel, attach, periodN, draft, payingKey } = slot;
  const [editError,setEditError]=useState<string|null>(null);
  const [blockedEdits,setBlockedEdits]=useState<Set<string>>(()=>new Set());
  const [amountErrors,setAmountErrors]=useState<Record<string,string>>({});
  const patch = (p: (s: FeeSlot) => Partial<FeeSlot>) =>
    writeSlot(scope, (s) => ({ ...s, ...p(s) }));

  // Ảnh trong hộp Sửa thuộc riêng hộp đó. Ảnh trên dòng thuộc ô chung của hai bề mặt.
  const uploadingRef = useRef<string | null>(null);
  const [editUpload, setEditUpload] = useState<ReceiptProgress | null>(null);
  const progressOf = (bId: string) => slot.uploads?.[bId];
  const [editTarget, setEditTarget] = useState<FeeEditTarget | null>(null);
  const activeEdit = useRef<FeeEditTarget | null>(null);
  useEffect(() => {
    activeEdit.current = editTarget;
    return () => { activeEdit.current = null; };
  }, [editTarget]);
  const [dupConfirm, setDupConfirm] = useState<DupConfirm | null>(null);

  // Đổi hạng mục / kỳ → đóng modal đang treo. Input KHÔNG cần reset ở đây nữa:
  // đổi scope là đổi ô nhớ, và ô cũ bị xoá khi không còn bề mặt nào dùng.
  useEffect(() => {
    setEditTarget(null); setDupConfirm(null);
    attachKeyRef.current = null; attachModeRef.current = 'pay';
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [category.serverKey, period]);

  const fileRef = useRef<HTMLInputElement>(null);
  const attachKeyRef = useRef<string | null>(null);
  // 'pay' = đính cho ô sắp đóng; 'edit' = thêm vào modal Sửa; 'quick:<voucherId>' =
  // camera nhanh trên dòng.
  const attachModeRef = useRef<string>('pay');

  const buildingName = (id: string) => buildings.find((b) => b.id === id)?.name ?? '';

  // ── Sổ chọn sẵn tòa×hạng mục×user (ui_preferences.feeBooks) ──
  const feeBooks = (uiPrefs?.feeBooks ?? {}) as Record<string, string>;
  const validBook = (id?: string | null) => (id && myBooks.some((b) => b.id === id) ? id : null);
  const defaultBookId = soChonSan(myBooks);
  /**
   * pref (tòa×hạng mục) → pref (hạng mục, dùng gần nhất) → sổ cài sẵn của toà
   * (`building_fee_accounts.default_account_id`) → `soChonSan`. Chỉ lấy sổ người
   * đang bấm GIỮ: sổ của người khác thì có chọn cũng không chi được.
   */
  const defaultBookFor = (bId: string): string | null =>
    validBook(feeBooks[`${bId}:${key}`])
      ?? validBook(feeBooks[`cat:${key}`])
      ?? validBook(cfgOf(bId)?.defaultAccountId)
      ?? defaultBookId;
  const rememberBook = (bId: string, accountId: string) => {
    const next = { ...feeBooks, [`${bId}:${key}`]: accountId, [`cat:${key}`]: accountId };
    setPref.mutate({ key: 'feeBooks', value: next });
  };

  // ── Per-row getters ──
  const cfgOf = (bId: string) => accountOf(bId, key);
  const codeOf = (bId: string) => draft[bId]?.code ?? cfgOf(bId)?.providerCode ?? '';
  const holderOf = (bId: string) => draft[bId]?.holder ?? cfgOf(bId)?.accountHolder ?? '';
  const amountOf = (bId: string) => amounts[bId] ?? 0;
  const defaultAmountOf = (bId: string) => cfgOf(bId)?.defaultAmount ?? null;
  const nOf = (bId: string) => (category.multiPeriod ? (periodN[bId] ?? 1) : 1);
  const paidOf = (bId: string) => statusOf(bId, key);
  const vouchersOf = (bId: string): PeriodFeeVoucher[] => paidOf(bId)?.vouchers ?? [];
  /** Nút Chi / Hoàn tác / Huỷ của mọi phiếu trong hạng mục đang mở, hỏi máy chủ một lượt. */
  const nut = useThuChiNut(enabled ? buildings.flatMap((b) => vouchersOf(b.id).map((v) => v.id)) : []);

  const setField = (bId: string, p: Partial<{ code: string; holder: string }>) =>
    patch((s) => ({ draft: { ...s.draft, [bId]: { code: codeOf(bId), holder: holderOf(bId), ...p } } }));
  const setAmount = (bId: string, v: number) =>
    patch((s) => ({ amounts: { ...s.amounts, [bId]: v } }));
  const setBook = (bId: string, id: string) =>
    patch((s) => ({ bookSel: { ...s.bookSel, [bId]: id } }));
  const setN = (bId: string, n: number) =>
    patch((s) => ({ periodN: { ...s.periodN, [bId]: Math.max(1, Math.min(36, Math.round(n) || 1)) } }));

  const saveConfig = (bId: string) => {
    const code = codeOf(bId).trim();
    const holder = holderOf(bId).trim();
    const cfg = cfgOf(bId);
    if (code === (cfg?.providerCode ?? '') && holder === (cfg?.accountHolder ?? '')) return;
    if (!code && !holder && !cfg) return;
    upsertCfg.mutate({ buildingId: bId, feeCategory: key, providerCode: code || null, accountHolder: holder || null }, {onError:error=>toast.error(feeFailureMessage(error,"lưu thông tin phí"))});
  };

  /** Sửa số tiền DỰ KIẾN (inline). */
  const saveExpected = (bId: string, amount: number | null) =>
    upsertCfg.mutate(
      { buildingId: bId, feeCategory: key, defaultAmount: amount },
      { onSuccess: () => toast.success('Đã lưu số tiền dự kiến'), onError:error=>toast.error(feeFailureMessage(error,'lưu số tiền dự kiến')) },
    );

  /** Cờ "Không áp dụng" cho tòa×hạng mục. */
  const setNotApplicable = (bId: string, na: boolean) =>
    upsertCfg.mutate(
      { buildingId: bId, feeCategory: key, notApplicable: na },
      { onSuccess: () => toast.success(na ? `Đã đánh dấu KHÔNG áp dụng — ${buildingName(bId)}` : `Đã bật lại hạng mục — ${buildingName(bId)}`), onError:error=>toast.error(feeFailureMessage(error,"đổi áp dụng phí; trạng thái vẫn giữ theo lần lưu trước")) },
    );

  // ── Đính ảnh (1 input file dùng chung 3 mode) ──
  const onAttachClick = (bId: string) => {
    if (uploadingRef.current || progressOf(bId)) return;
    warmUploadConnection();
    attachKeyRef.current = bId; attachModeRef.current = 'pay';
    fileRef.current?.click();
  };
  const onEditAttachClick = () => {
    if (uploadingRef.current) return;
    warmUploadConnection();
    attachModeRef.current = 'edit';
    fileRef.current?.click();
  };
  const onQuickAttachClick = (bId: string, voucherId: string) => {
    if (uploadingRef.current || progressOf(bId)) return;
    warmUploadConnection();
    attachKeyRef.current = bId; attachModeRef.current = `quick:${voucherId}`;
    fileRef.current?.click();
  };
  /** Upload + gắn 1 ảnh theo chế độ — dùng chung cho chọn file lẫn Ctrl+V. */
  const runReceiptUpload = async (file: File, mode: string, bId: string | null) => {
    const err = validateReceiptFile(file);
    if (err) { toast.error(err); return; }
    const editing = mode === 'edit';
    const busyKey = editing ? '__edit__' : bId;
    if (!busyKey || uploadingRef.current || (editing && !editTarget)) return;
    if (!editing && (readSlot(scope).uploads?.[busyKey] || inflightPays.has(`${scope}::${busyKey}`))) {
      toast.info('Đang tải ảnh hoặc gửi phiếu cho tòa này. Vui lòng chờ.');
      return;
    }
    uploadingRef.current = busyKey;
    warmUploadConnection();
    const progress = createReceiptProgress();
    if (editing) setEditUpload(progress);
    else patch(s => ({ uploads: { ...s.uploads, [busyKey]: progress } }));
    try {
      const url = await uploadReceiptToStorage(file, undefined, progress.report);
      progress.confirmed();
      if (editing) {
        if (activeEdit.current !== editTarget) {
          toast.error('Đã đóng hộp sửa phiếu. Ảnh chưa được gắn, hãy chọn lại.');
          return;
        }
        setEditTarget(t => t && t === editTarget ? { ...t, newAttachments: [...t.newAttachments, url] } : t);
        toast.success('Đã tải ảnh 100%. Lưu thay đổi để gắn ảnh vào phiếu.');
      } else if (mode.startsWith('quick:')) {
        // Cùng cửa thêm ảnh với trang Thu chi: máy chủ nối thêm nên không đè ảnh người khác vừa đính,
        // phiếu đã chi vẫn thêm được. Cửa đó tự báo kết quả.
        try { await suaMut.mutateAsync({ voucherId: mode.slice('quick:'.length), attachmentUrls: [url] }); }
        catch { /* useThuChiSua đã báo lỗi, không báo hai lần */ }
      } else {
        if (readSlot(scope).uploads?.[busyKey] !== progress) {
          toast.error('Đã rời kỳ phí. Ảnh chưa gắn vào phiếu, hãy chọn lại.');
          return;
        }
        patch((s) => ({ attach: { ...s.attach, [busyKey]: url } }));
        toast.success('Đã tải ảnh 100%. Bấm Đóng tiền để lưu phiếu.');
      }
    } catch (ex) { toast.error(`Chưa đính được ảnh ${file.name}. Kiểm tra ảnh hiện có trên phiếu trước khi tải lại.`); }
    finally {
      uploadingRef.current = null;
      if (editing) setEditUpload(null);
      else if (readSlot(scope).uploads?.[busyKey] === progress) {
        patch(s => {
          const uploads = { ...s.uploads };
          delete uploads[busyKey];
          return { uploads };
        });
      }
    }
  };

  const onFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    await runReceiptUpload(file, attachModeRef.current, attachKeyRef.current);
  };

  // Ctrl+V ảnh chứng từ trên dòng đang RÊ CHUỘT. Key mã hoá luôn chế độ:
  //   'pay:<bId>'               → ảnh cho phiếu sắp đóng
  //   'quick:<bId>:<voucherId>' → đính thẳng vào phiếu đã có (append server-side)
  const { pasteProps } = useReceiptPasteTarget((target, file) => {
    if (uploadingRef.current) return;
    const [mode, bId, voucherId] = target.split(':');
    void runReceiptUpload(file, mode === 'quick' ? `quick:${voucherId}` : 'pay', bId);
  }, `${selectedOrganizationId}|${scope}`);
  /** Spread vào dòng/thẻ 1 tòa — rê chuột tới đâu, Ctrl+V đính ảnh vào đó. */
  const rowPasteProps = (bId: string, voucherId?: string | null) =>
    pasteProps(voucherId ? `quick:${bId}:${voucherId}` : `pay:${bId}`);

  // ── Đóng tiền (TỔNG cả khoảng; chống trùng 2 bước) ──
  //
  // Ô "vừa tạo phiếu": RPC đã trả về nhưng reader (get_period_fee_status) chưa
  // refetch xong. Khe đó dài cỡ vài trăm ms — đúng khe đã sinh PC2606046/47 cách
  // nhau 460ms. Trong khe này ô phải hiện "đã tạo" và KHÔNG cho bấm nữa. Không
  // dùng hẹn giờ: cờ tự tan ngay khi reader thấy phiếu.
  const justPaidOf = (bId: string): JustPaidMark | undefined =>
    vouchersOf(bId).length > 0 ? undefined : slot.justPaid[bId];
  // Tan hẳn chứ không chỉ ẩn: huỷ phiếu đó xong thì ô phải đóng lại được ngay, còn
  // cờ cũ là ô kẹt ở "đã tạo phiếu" cho tới khi đổi kỳ.
  const daThayPhieu = Object.keys(slot.justPaid).filter((bId) => vouchersOf(bId).length > 0).join(',');
  useEffect(() => {
    if (!daThayPhieu) return;
    const xong = new Set(daThayPhieu.split(','));
    writeSlot(scope, (s) => ({ ...s, justPaid: Object.fromEntries(Object.entries(s.justPaid).filter(([bId]) => !xong.has(bId))) }));
  }, [daThayPhieu, scope]);

  const doPay = async (bId: string, force: boolean) => {
    // Chốt đồng bộ: chặn cú bấm thứ hai (bề mặt kia, hoặc double-click) NGAY,
    // không chờ re-render như `disabled` của nút.
    // Lần trước chưa rõ kết quả không chặn ở đây nữa: usePayPeriodFee tự đối chiếu (gửi lại KHÔNG ép; máy chủ khoá
    // slot rồi đếm phiếu nên không ra phiếu thứ hai) và báo "đã có phiếu" khi lần trước đã ghi.
    const lock = `${scope}::${bId}`;
    const current = readSlot(scope);
    if (current.uploads?.[bId]) {
      toast.info('Chờ ảnh tải xong rồi đóng tiền.');
      return;
    }
    if (inflightPays.has(lock)) {
      toast.error('Đang gửi phiếu cho ô này — chờ kết quả rồi hãy bấm lại.');
      return;
    }
    if (!force && justPaidOf(bId)) {
      toast.error(`Vừa tạo phiếu cho ${buildingName(bId)} ở kỳ này — chờ danh sách cập nhật, đừng bấm lại.`);
      return;
    }
    const amount = amountOf(bId);
    const n = nOf(bId);
    if(!Number.isFinite(amount)||amount<=0||!Number.isInteger(n)||n<1){toast.error('Kiểm tra số tiền và số kỳ cần đóng trước khi tạo phiếu.');return;}
    const periodEnd = addMonths(period, n - 1);
    const accountId = bookSel[bId] ?? defaultBookFor(bId) ?? null;
    inflightPays.add(lock);
    patch(() => ({ payingKey: bId }));
    try {
      const res = await payMut.mutateAsync({
        buildingId: bId, categoryKey: key, amount,
        periodStart: period, periodEnd,
        providerCode: codeOf(bId).trim(), accountHolder: holderOf(bId).trim(),
        accountId,
        attachments: current.attach[bId] ? [current.attach[bId]] : undefined,
        force,
      });
      if ('warning' in res) {
        // Kỳ đã có phiếu. `p_force` là đặc quyền của chủ/superadmin — người khác
        // KHÔNG được mời bấm "Đóng thêm" (server cũng từ chối), chỉ được báo rõ.
        //
        // AI TRẢ LỜI "có được đóng thêm không?" — SERVER, không phải UI. `can_force`
        // là chính vị ngữ của cổng chặn (`is_super_admin() OR is_org_owner_v1(org
        // của TOÀ, uid)`), nên nó không lệch được với hàng rào. Cờ `canForce` của
        // UI chỉ còn là dự phòng cho thân hàm CŨ (chưa có khoá này): `??` chứ không
        // `||`/`!!`, vì `can_force === false` là câu trả lời DỨT KHOÁT của server và
        // phải thắng cờ lạc quan của client.
        const mayForce = res.can_force ?? canForce;
        if (!mayForce) {
          toast.error(
            `${buildingName(bId)} đã có ${res.existing_count ?? 1} phiếu ${category.label.toLowerCase()} ` +
            `trong kỳ (tổng ${fmtFull(res.existing_amount ?? 0)}). Xem tab Lịch sử; muốn đóng THÊM phải nhờ chủ tổ chức.`,
            { duration: 10_000 },
          );
          return;
        }
        setDupConfirm({
          buildingId: bId, buildingName: buildingName(bId), amount,
          existingAmount: res.existing_amount ?? 0,
          existingCount: res.existing_count ?? 1,
          canForce: mayForce,
        });
        return;
      }
      patch((s) => {
        const nextAmounts = { ...s.amounts }; delete nextAmounts[bId];
        const nextAttach = { ...s.attach }; delete nextAttach[bId];
        return {
          amounts: nextAmounts,
          attach: nextAttach,
          justPaid: { ...s.justPaid, [bId]: { amount, force } },
        };
      });
      if (accountId) rememberBook(bId, accountId);
      const bao = cauDongPhi(res, `${category.label} · ${buildingName(bId)} · ${fmtFull(amount)}`);
      toast[bao.kind](bao.message, { description: bao.description });
    } catch (ex) {
      toast.error(voucherFailureMessage(ex, "tạo phiếu phí định kỳ"));
    }
    finally {
      inflightPays.delete(lock);
      patch((s) => (s.payingKey === bId ? { payingKey: null } : {}));
    }
  };
  const submitPay = async (bId: string, root?:HTMLElement|null) => {
    if(root && !validateInputDrafts(root))return;
    const amount = amountOf(bId);
    if (!Number.isFinite(amount) || amount <= 0) {const message='Nhập số tiền cần đóng lớn hơn 0.';setAmountErrors(errors=>({...errors,[bId]:message}));void focusFirstError({[`fee_amount_${bId}`]:message},{root});return;}
    setAmountErrors(errors=>{const next={...errors};delete next[bId];return next;});
    await doPay(bId, false);
  };
  const confirmPayDup = async () => {
    if (!dupConfirm) return;
    const bId = dupConfirm.buildingId;
    setDupConfirm(null);
    // Hàng rào thứ hai: dialog chỉ mở cho chủ, nhưng nếu quyền bị rút giữa lúc
    // hộp thoại đang mở thì cũng không được gửi force. Dùng câu trả lời của SERVER
    // đã mở hộp thoại này (dupConfirm.canForce), không dùng lại cờ đoán của UI —
    // cờ UI là is_admin()/is_super_admin() nên chính nó là chỗ khoá chủ ra ngoài.
    if (!dupConfirm.canForce) {
      toast.error('Chỉ chủ tổ chức / superadmin được đóng thêm cho kỳ đã có phiếu.');
      return;
    }
    await doPay(bId, true);
  };

  // ── Sửa phiếu (seed từ voucher CỤ THỂ) ──
  const openEdit = (bId: string, voucher?: PeriodFeeVoucher) => {
    const vs = vouchersOf(bId);
    const v = voucher ?? vs[0];
    if (!v) return;
    setEditTarget({
      voucherId: v.id,
      title: `${category.label} · ${buildingName(bId)}`,
      categoryLabel: category.label,
      buildingName: buildingName(bId),
      amount: v.voucherTotal,
      voucherTotal: v.voucherTotal,
      itemAmount: v.amount,
      periodStart: (v.start ?? period + '-01').slice(0, 7),
      periodEnd: (v.end ?? v.start ?? period + '-01').slice(0, 7),
      multi: category.multiPeriod,
      khoaTien: v.khoaTien,
      daChi: v.trangThai !== 'CHUA_CHI',
      bookName: v.accountName ?? '',
      itemCount: v.itemCount,
      existingAttachments: v.attachments,
      newAttachments: [],
      notes: v.notes ?? '',
      notesOriginal: v.notes ?? '',
      isAuto: v.isAuto,
      updatedAt: v.updatedAt ?? null,
      phienBan: { expectedApprovalVersion: nut.data?.[v.id]?.approvalVersion, expectedPostingVersion: nut.data?.[v.id]?.postingVersion },
    });
  };
  const submitEdit = async (args: {
    isAdmin: boolean;
    amount?: number;
    periodStart?: string;
    periodEnd?: string;
    notes?: string;
  }) => {
    if (!editTarget || uploadingRef.current === '__edit__' || blockedEdits.has(editTarget.voucherId)) return;
    setEditError(null);
    const t = editTarget;
    const notes = args.isAdmin && args.notes != null && args.notes !== t.notesOriginal ? args.notes : null;
    const suaPhieu = args.isAdmin && !t.khoaTien;
    const suaTien = suaPhieu && t.itemCount <= 1;
    try {
      if (suaPhieu) {
        await updateMut.mutateAsync({
          voucherId: t.voucherId,
          attachments: t.newAttachments.length ? [...t.existingAttachments, ...t.newAttachments] : null,
          amount: suaTien ? args.amount ?? null : null,
          periodStart: suaTien ? args.periodStart ?? null : null,
          periodEnd: suaTien ? args.periodEnd ?? null : null,
          notes,
          expectedUpdatedAt: t.updatedAt,
        });
        toast.success('Đã lưu thay đổi phiếu');
      } else if (t.newAttachments.length || notes !== null) {
        // Phiếu khoá số tiền (hoặc người chỉ được thêm ảnh): cùng cửa Sửa với trang Thu chi. Cửa đó tự báo kết quả.
        await suaMut.mutateAsync({
          voucherId: t.voucherId,
          attachmentUrls: t.newAttachments,
          ...(notes === null ? {} : { patch: { notes }, ...t.phienBan }),
        });
      }
      setEditTarget(null);
    } catch (ex) {
      const message = suaPhieu ? feeFailureMessage(ex, "sửa phiếu phí") : voucherFailureMessage(ex, "lưu chứng từ và ghi chú");
      setEditError(message);
      if (suaPhieu) toast.error(message);
      if (suaPhieu && voucherOutcomeUnknown(ex)) setBlockedEdits(ids => new Set([...ids, t.voucherId]));
    }
  };

  return {
    amountErrors,editError,editBlocked:!!editTarget&&blockedEdits.has(editTarget.voucherId),
    detailsLoading: bookReads.some((q) => q.isLoading) || preferenceRead.isLoading,
    detailsError: bookReads.some((q) => q.isError) || preferenceRead.isError,
    refetchDetails: () => Promise.all([...bookReads.map((q) => q.refetch()), preferenceRead.refetch()]),
    myBooks, defaultBookFor, defaultBookId, nut,
    codeOf, holderOf, amountOf, defaultAmountOf, nOf, paidOf, vouchersOf, justPaidOf,
    setField, setAmount, setBook, setN, saveConfig, saveExpected, setNotApplicable,
    bookSel, attach, progressOf, editUpload, payingKey, canForce,
    fileRef, onFileChange, onAttachClick, onEditAttachClick, onQuickAttachClick,
    rowPasteProps,
    submitPay,
    dupConfirm, confirmPayDup, closeDupConfirm: () => setDupConfirm(null),
    editTarget, openEdit, submitEdit, closeEdit: () => setEditTarget(null),
    saving: updateMut.isPending || suaMut.isPending,
  };
}
