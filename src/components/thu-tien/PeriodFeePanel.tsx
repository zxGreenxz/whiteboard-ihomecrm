import { focusFirstError } from "@/lib/formErrors";
import { voucherFailureMessage, voucherOutcomeUnknown, VoucherPartialError } from "@/lib/voucherFeedback";
// =============================================================================
// PeriodFeePanel V2 — panel DESKTOP "Đóng tiền Tập trung theo Kỳ" (cột trái).
// Ô chọn LOẠI PHÍ → family: Tổng quan · Điện & Nước (EN) · GRID · Hợp đồng &
// quyết toán · Bảo trì · Cọc đã thu. V2 (10/07): 3 trạng thái ô (chưa đóng / Chưa
// chi / đã đóng), sửa/ảnh theo TỪNG phiếu, chống đóng trùng, cờ Không-áp-dụng,
// thang máy hiện theo phiếu, ẩn Quản Lý theo quyền, tab Lịch sử, form bảo trì đủ
// sổ/ngày/ảnh. Chi, Hoàn tác, Huỷ một phiếu: hộp chung của trang Thu chi (useHopPhieu).
// =============================================================================

import { useMemo, useRef, useState } from 'react';
import {
  ArrowLeft, X, ChevronDown, Check, Camera, ArrowRight, Lock, Info, Plus, Trash2,
  Edit3, Calendar, Ban, Pencil, History, ListChecks,
} from 'lucide-react';
import { toast } from 'sonner';
import { fmtFull, fmtBillingMonth, todayISO } from '@/lib/collect';
import { useIncomeExpenseFormBuildings } from '@/hooks/useIncomeExpenseFormScope';
import { useBuildings } from '@/hooks/useBuildings';
import { DepositLedgerSection } from './SettlementPanels';
import { ContractSettlementSection } from './contract-settlement/ContractSettlementSection';
import { useIsAdmin, useIsSuperAdmin } from '@/hooks/useIsAdmin';
import { useIsOrgOwner } from '@/hooks/useIsOrgOwner';
import { useMyPermissions } from '@/hooks/useMyPermissions';
import { canUse } from '@/lib/permissionPages';
import {
  usePeriodFeeStatus, useFeeAccounts, usePeriodMaintenance,
  type PeriodFeeVoucher,
} from '@/hooks/usePeriodFees';
import { usePeriodFeeState, addMonths, rangeLabel } from '@/hooks/usePeriodFeeState';
import { useCreateMaintenanceBatch, type MaintenanceBatchLine } from '@/hooks/useMaintenanceBatch';
import { baoLapPhieu } from '@/hooks/income-expenses/baoPhieuVuaLap';
import { useThuChiNut } from '@/hooks/thu-chi/useThuChiNut';
import { nhacChuaChi } from '@/lib/periodFeeSlots';
import { MoPhieu } from '@/components/thu-chi/MoPhieu';
import { useHopPhieu } from '@/components/thu-chi/useHopPhieu';
import { useBatchReceipts } from '@/hooks/useBatchReceipts';
import { FEE_CATEGORIES, FEE_GROUPS, feeCategoryOf, normalizeFeeCategoryKey, gridKeysFor, type FeeCategory, LEDGER_FAMILIES } from '@/lib/feeCategories';
import { FeeIcon } from './feeIcons';
import { UtilityBookMenu } from './UtilityBookMenu';
import { NutPhieuPhi } from './NutPhieuPhi';
import { ReceiptUploadStatus } from './ReceiptUploadStatus';
import { UtilityReceiptThumb } from './UtilityReceiptThumb';
import { PeriodFeeSharedModals } from './PeriodFeeSharedModals';
import { UtilityEnContent } from './UtilityEnContent';
import { AttachmentLightbox } from '@/components/ui/attachment-lightbox';
import { BookIcon } from './utilityIcons';
import { usePersistedState } from '@/hooks/usePersistedState';
import { openedWith } from '@/lib/openedWith';
import { LoadingState } from '@/components/loading/LoadingState';

interface Props {
  billingMonth: string;
  onBillingMonthChange: (m: string) => void;
  onClose: () => void;
  canRecordPayment: boolean;
}

const formatVN = (n: number) => (n > 0 ? n.toLocaleString('vi-VN') : '');
const parseVN = (s: string) => { const d = s.replace(/\D/g, ''); return d ? parseInt(d, 10) : 0; };
const fmtDate = (d?: string | null) => (d ? d.slice(0, 10).split('-').reverse().join('/') : '');
const N_OPTIONS = [1, 3, 6, 12];

export function PeriodFeePanel({ billingMonth, onBillingMonthChange, onClose, canRecordPayment }: Props) {
  const period = billingMonth;
  const buildingSource = useIncomeExpenseFormBuildings({ failOnError: true });
  const { data: allBuildings = [], isLoading: loadingBld } = buildingSource;
  const buildings = useMemo(() => allBuildings.filter((b) => !b.is_virtual).map((b) => ({ id: b.id, name: b.name })), [allBuildings]);
  const buildingIds = useMemo(() => buildings.map((b) => b.id), [buildings]);

  const { data: rawBuildings = [] } = useBuildings();
  const elevatorIds = useMemo(() => new Set(rawBuildings.filter((b: any) => b.has_elevator).map((b: any) => b.id)), [rawBuildings]);

  const { data: isAdminFlag } = useIsAdmin();
  const { data: isSuperFlag } = useIsSuperAdmin();
  const isAdmin = !!isAdminFlag || !!isSuperFlag;
  // Cổng "Đóng thêm" của server là `is_super_admin() OR is_org_owner_v1(org,uid)`.
  // `isAdmin` KHÔNG mirror được nó: public.is_admin() nay chỉ còn
  // `SELECT public.is_super_admin()` (xem useIsOrgOwner).
  const { data: isOrgOwnerFlag } = useIsOrgOwner();
  const canForceFee = !!isSuperFlag || !!isOrgOwnerFlag;
  const { data: perms } = useMyPermissions();
  // Quản Lý (hạn chế): ẩn hẳn với người thiếu quyền xem (đã chốt).
  const canRestricted = isAdmin || canUse(perms, 'income_expenses', 'restricted_view');
  const visibleCats = useMemo(() => FEE_CATEGORIES.filter((c) => !c.restricted || canRestricted), [canRestricted]);
  const gridKeys = useMemo(() => gridKeysFor(canRestricted), [canRestricted]);

  const [categoryLuu, setCategory] = usePersistedState<string>('flt:thu-tien:fee-cat', 'overview');
  // Key cũ trong sessionStorage vẫn dẫn đúng chỗ sau khi gộp ba mục.
  const category = normalizeFeeCategoryKey(categoryLuu);
  const [menuOpen, setMenuOpen] = useState(false);
  // Bảng chính mở trang này từ một khoản chưa trả thì đặt sẵn đúng toà của khoản đó.
  const [bldFilter, setBldFilter] = useState(() => openedWith('flt:thu-tien:fee-bld') ?? 'all');
  const [onlyDue, setOnlyDue] = useState(false);
  const [gridTab, setGridTab] = useState<'pay' | 'history'>('pay');
  const [naOpen, setNaOpen] = useState(false);
  const [expectedEdit, setExpectedEdit] = useState<{ bId: string; value: number } | null>(null);
  const [vlistFor, setVlistFor] = useState<string | null>(null);   // buildingId đang mở danh sách phiếu
  const [viewer, setViewer] = useState<{ attachments: string[]; index: number | null }>({ attachments: [], index: null });
  const onView = (atts: string[]) => { if (atts.length) setViewer({ attachments: atts, index: 0 }); };

  const cat = feeCategoryOf(category);
  const catVisible = cat && (!cat.restricted || canRestricted);
  const isOverview = category === 'overview' || !catVisible;
  const isEN = catVisible && cat!.family === 'EN';
  const isGrid = catVisible && cat!.family === 'GRID';
  // 21/09/2026: ba mục hoa_hong / chi_thanh_ly / thuong_sale gộp thành khu
  // "Hợp đồng & quyết toán". Khu đó tự đọc dữ liệu và tự nối hành động qua
  // adapter riêng — Panel chỉ mở chỗ cho nó.
  const isHopDong = catVisible && cat!.family === 'CONTRACT_SETTLEMENT';
  const isBatch = catVisible && cat!.family === 'MAINTENANCE_BATCH';
  const isDepL  = catVisible && cat!.family === 'DEPOSIT_LEDGER';

  // ── Data ──
  // Status vẫn tải để menu có badge đúng. Cấu hình/sổ/tùy chọn phí chỉ cần
  // khi dùng các mục phí cũ; khu hợp đồng có reader và sổ quỹ riêng.
  const feeStatus = usePeriodFeeStatus(period, gridKeys, buildingIds, { enabled: buildingIds.length > 0 });
  const feeAccounts = useFeeAccounts({ enabled: !isHopDong });
  const maintenance = usePeriodMaintenance(period, buildingIds, { enabled: buildingIds.length > 0 && (isOverview || isBatch) });

  const gridCat = isGrid ? cat! : FEE_CATEGORIES.find((c) => c.family === 'GRID')!;
  // canForce: `p_force` (đóng THÊM cho kỳ đã có phiếu) là đặc quyền chủ tổ chức /
  // superadmin. Cờ này CHỈ là phỏng đoán TRƯỚC khi gọi RPC (super admin ∪ chủ ở
  // BẤT KỲ org — is_org_owner_self_v1 không nhận org), dùng để không mời người
  // chắc chắn bị từ chối bấm. Câu trả lời THẬT do server nói trong payload cảnh
  // báo trùng (`can_force`, cùng vị ngữ với cổng chặn và siết theo ĐÚNG org của
  // toà); usePeriodFeeState ưu tiên khoá đó và chỉ lùi về cờ này khi server bản
  // cũ không trả. Trước Slice −1 nó truyền `isAdmin`, mà is_admin() =
  // is_super_admin() nên CHỦ TỔ CHỨC THẬT không phải super admin bị khoá khỏi
  // chính đặc quyền của mình.
  const S = usePeriodFeeState(period, gridCat, buildings, feeStatus.statusOf, feeAccounts.accountOf, { canForce: canForceFee, enabled: !isHopDong });

  // Chi / Hoàn tác / Huỷ mọi phiếu trên bảng này: hộp chung của trang Thu chi.
  const hop = useHopPhieu();
  const nutBaoTri = useThuChiNut(isBatch ? (maintenance.data ?? []).map((r) => r.voucherId) : []);

  // ── Helper: tòa hiển thị cho 1 hạng mục (thang máy = cờ ∪ tòa có phiếu kỳ này) ──
  const visibleIdsFor = (c: FeeCategory): string[] => {
    if (!c.elevatorGated) return buildingIds;
    return buildingIds.filter((id) => {
      if (elevatorIds.has(id)) return true;
      const st = feeStatus.statusOf(id, c.serverKey);
      return !!st && (st.paidAmount > 0 || st.draftAmount > 0);
    });
  };
  /** Tòa CÒN TÍNH (bỏ Không-áp-dụng). */
  const activeIdsFor = (c: FeeCategory): string[] =>
    visibleIdsFor(c).filter((id) => !feeStatus.statusOf(id, c.serverKey)?.notApplicable);

  const dueCountFor = (c: FeeCategory): number => {
    if (c.family === 'EN') {
      let n = 0;
      for (const b of buildingIds) { if (!(feeStatus.statusOf(b, 'dien')?.paidAmount)) n++; if (!(feeStatus.statusOf(b, 'nuoc')?.paidAmount)) n++; }
      return n;
    }
    if (c.family === 'GRID') return activeIdsFor(c).filter((id) => !(feeStatus.statusOf(id, c.serverKey)?.paidAmount)).length;
    // Khu Hợp đồng & quyết toán tự đếm việc còn tồn bên trong nó. Trả -1 làm
    // dấu "không đếm được ở đây" để chỗ vẽ badge biết mà ẩn nhãn xanh "đủ" —
    // gắn "đủ" cho hạng mục còn hàng chục phiếu chưa xử lý là nói dối.
    if (c.family === 'CONTRACT_SETTLEMENT') return -1;
    return 0;
  };

  // ── Tổng quan ──
  const overview = useMemo(() => {
    let dueCount = 0, slots = 0, dueSum = 0, paidSum = 0, paidCount = 0, draftCount = 0;
    const dueBld = new Set<string>();
    const nameOf = (id: string) => buildings.find((b) => b.id === id)?.name ?? id;
    // Ba family "sổ theo dõi" nằm ngoài Tổng quan: Tổng quan cam kết khớp Báo
    // cáo Lợi Nhuận, còn cọc/hoàn cọc/thưởng không thuộc lãi lỗ.
    const rows = visibleCats.filter((c) => !LEDGER_FAMILIES.has(c.family)).map((c) => {
      let total = 0, paidN = 0, rowDueSum = 0, rowPaidSum = 0, rowDraftN = 0; const dueList: string[] = [];
      if (c.family === 'EN') {
        for (const b of buildingIds) {
          for (const kind of ['dien', 'nuoc'] as const) {
            const st = feeStatus.statusOf(b, kind);
            if (st?.notApplicable) continue;
            total++;
            if (st && st.paidAmount > 0) { paidN++; rowPaidSum += st.paidAmount; }
            else { rowDueSum += st?.expectedAmount ?? 0; if (!dueList.includes(nameOf(b))) dueList.push(nameOf(b)); dueBld.add(b); }
          }
        }
      } else if (c.family === 'GRID') {
        for (const b of activeIdsFor(c)) {
          const st = feeStatus.statusOf(b, c.serverKey);
          total++;
          if (st && st.paidAmount > 0) { paidN++; rowPaidSum += st.paidAmount; }
          else {
            if (st && st.draftAmount > 0) { rowDraftN++; rowDueSum += st.draftAmount; }
            else rowDueSum += st?.expectedAmount ?? 0;
            dueList.push(nameOf(b)); dueBld.add(b);
          }
        }
      } else if (c.family === 'MAINTENANCE_BATCH') {
        // Phiếu Chưa chi đã có phiếu nhưng tiền chưa ra: không cộng vào phần đã chi.
        const lines = maintenance.data ?? [];
        total = lines.length;
        paidN = lines.filter((l) => !l.pending).length;
        for (const l of lines) {
          if (l.pending) { rowDraftN++; rowDueSum += l.amount; }
          else rowPaidSum += l.amount;
        }
      }
      const dueN = total - paidN;
      dueCount += dueN; slots += total; dueSum += rowDueSum; paidSum += rowPaidSum; paidCount += paidN; draftCount += rowDraftN;
      return {
        cat: c, total, paidN, dueN, draftN: rowDraftN, dueList, dueSum: rowDueSum,
        pct: total ? Math.round((paidN / total) * 100) : 100,
        allPaid: dueN === 0 && total > 0, empty: total === 0,
      };
    });
    return { rows, dueCount, slots, dueSum, paidSum, paidCount, draftCount, dueBldCount: dueBld.size };
  }, [buildingIds, feeStatus.byKey, maintenance.data, elevatorIds, buildings, visibleCats]);

  const pickCategory = (k: string) => { setCategory(k); setMenuOpen(false); setBldFilter('all'); setOnlyDue(false); setGridTab('pay'); setNaOpen(false); setExpectedEdit(null); };
  const headerCat = (isOverview ? undefined : cat) ?? { label: 'Tổng quan kỳ', sub: 'Khoản chưa đóng trong kỳ', icon: 'overview', accent: '#514c42' } as any;

  // ── GRID (tính thẳng mỗi render — rẻ, tránh memo dep theo array identity) ──
  const gridVisible = isGrid ? visibleIdsFor(cat!) : [];
  const gridBuildings = (() => {
    if (!isGrid) return [] as { id: string; name: string }[];
    let list = buildings.filter((b) => gridVisible.includes(b.id));
    if (bldFilter !== 'all') list = list.filter((b) => b.id === bldFilter);
    return list;
  })();
  const naRows = gridBuildings.filter((b) => S.paidOf(b.id)?.notApplicable);
  const gridRows = gridBuildings.filter((b) => !S.paidOf(b.id)?.notApplicable);

  const gridStat = useMemo(() => {
    if (!isGrid) return { sum: 0, draft: 0, total: 0, paidN: 0, dueList: [] as string[] };
    const ids = activeIdsFor(cat!);
    let sum = 0, draft = 0, paidN = 0; const dueList: string[] = [];
    for (const id of ids) {
      const st = feeStatus.statusOf(id, cat!.serverKey);
      if (st && st.paidAmount > 0) { sum += st.paidAmount; paidN++; }
      else dueList.push(buildings.find((b) => b.id === id)?.name ?? id);
      if (st) draft += st.draftAmount;
    }
    return { sum, draft, total: ids.length, paidN, dueList };
  }, [isGrid, cat, feeStatus.byKey, buildings, elevatorIds]);

  // Lịch sử: flatten phiếu của mọi tòa hiển thị, group theo ngày (plain compute —
  // vài chục phiếu/kỳ, memo theo array identity chỉ tốn công vô ích).
  const historyDays = (() => {
    if (!isGrid) return [] as { date: string; sum: number; rows: { v: PeriodFeeVoucher; bld: string }[] }[];
    const map = new Map<string, { date: string; sum: number; rows: { v: PeriodFeeVoucher; bld: string }[] }>();
    for (const b of gridBuildings) {
      for (const v of S.vouchersOf(b.id)) {
        let g = map.get(v.date);
        if (!g) { g = { date: v.date, sum: 0, rows: [] }; map.set(v.date, g); }
        g.rows.push({ v, bld: b.name });
        if (v.trangThai !== 'CHUA_CHI') g.sum += v.amount;
      }
    }
    return [...map.values()].sort((a, b) => (a.date < b.date ? 1 : -1));
  })();

  // ── Batch create (v2: sổ + ngày + ảnh + form mobile dùng chung state hook riêng surface) ──
  const [createOpen, setCreateOpen] = useState(false);
  const [payer, setPayer] = useState('');
  const [batchBook, setBatchBook] = useState<string | null>(null);
  const [batchDate, setBatchDate] = useState(() => todayISO());
  const { batchAtts, resetBatchImages, otherPeriod, batchFileRef, batchProgress, pickBatchFile, onBatchFile } = useBatchReceipts(period);
  const batchRoot=useRef<HTMLDivElement>(null);
  const [batchErrors,setBatchErrors]=useState<Record<string,string>>({});
  const [batchError,setBatchError]=useState<string|null>(null);
  const [batchLocked,setBatchLocked]=useState(false);
  const [batchReceipts,setBatchReceipts]=useState<string[]>([]);
  const [batchLines, setBatchLines] = useState<MaintenanceBatchLine[]>([]);
  const createBatch = useCreateMaintenanceBatch(period);
  const addLine = () => setBatchLines((l) => [...l, { buildingId: buildings[0]?.id ?? '', subtype: 'ml', amount: 0 }]);
  const setLine = (i: number, patch: Partial<MaintenanceBatchLine>) => setBatchLines((l) => l.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const rmLine = (i: number) => setBatchLines((l) => l.filter((_, j) => j !== i));
  const batchTotal = batchLines.reduce((s, l) => s + (l.amount || 0), 0);
  const saveBatch = async () => {
    const book = batchBook ?? S.defaultBookId;
    if (batchLocked || batchProgress || otherPeriod) return;
    const errors:Record<string,string>={};
    if (!batchDate) errors.batchDate='Chọn ngày phiếu';
    if (!batchLines.length) errors.batchLines='Thêm ít nhất một dòng bảo trì';
    batchLines.forEach((line,i)=>{
      if(!line.buildingId) errors[`batchLines.${i}.buildingId`]='Chọn tòa nhà cho dòng này';
      if(!Number.isFinite(line.amount)||line.amount<=0)errors[`batchLines.${i}.amount`]='Nhập số tiền lớn hơn 0 cho dòng này';
    });
    setBatchErrors(errors);setBatchError(null);
    if(Object.keys(errors).length){void focusFirstError(errors,{root:batchRoot.current,order:['batchDate','batchLines']});return;}

    try {
      const result=await createBatch.mutateAsync({
        payerName: payer, voucherDate: batchDate, accountId: book ?? '',
        lines: batchLines,
        attachments: batchAtts,
      });
      if (result.ketQuaChi) baoLapPhieu(result.ketQuaChi);
      setCreateOpen(false); setBatchLines([]); setPayer(''); resetBatchImages();
    } catch (ex) {
      const message=voucherFailureMessage(ex,'tạo đợt bảo trì');setBatchError(message);toast.error(message);
      if(ex instanceof VoucherPartialError){setBatchReceipts([...ex.completedIds]);setBatchLocked(true);}
      else if(voucherOutcomeUnknown(ex))setBatchLocked(true);
    }
  };

  const mText = (m: 'ml' | 'mg') => (m === 'ml' ? 'Máy lạnh' : 'Máy giặt');

  /** Sửa + Chi / Hoàn tác / Huỷ của phiếu duy nhất trong ô; nhiều phiếu thì mở danh sách phiếu. */
  const renderVoucherActs = (bId: string, vouchers: PeriodFeeVoucher[], v: PeriodFeeVoucher | null) => (v ? (
    <>
      <button type="button" className={'ptt-edit-btn' + (v.isAuto ? ' auto' : '')} title="Sửa phiếu" onClick={() => S.openEdit(bId, v)}><Edit3 /></button>
      <NutPhieuPhi voucherId={v.id} trangThai={v.trangThai} hoi={S.nut} hop={hop} />
    </>
  ) : (
    <button type="button" className="ptt-edit-btn" title={`${vouchers.length} phiếu trong kỳ`} onClick={() => setVlistFor(bId)}><ListChecks /></button>
  ));

  // ── Render 1 dòng GRID ──
  const renderGridRow = (b: { id: string; name: string }) => {
    const st = S.paidOf(b.id);
    const paid = !!st && st.paidAmount > 0;
    const hasDraft = !!st && st.draftAmount > 0;
    // Vừa bấm đóng xong, reader chưa refetch kịp → ô phải nói "đã tạo" và KHÔNG
    // còn nút đóng. Đây là khe đã sinh 2 phiếu 66tr cách nhau 460ms (§−1.6).
    const justPaid = !paid && !hasDraft ? S.justPaidOf(b.id) : undefined;
    if (onlyDue && paid) return null;
    const vouchers = S.vouchersOf(b.id);
    // Ô có đúng một phiếu thì bấm ngay trên dòng; nhiều phiếu thì mở danh sách phiếu.
    const duyNhat = vouchers.length === 1 ? vouchers[0] : null;
    const paidVoucher = vouchers.find((v) => v.trangThai !== 'CHUA_CHI');
    const book = S.bookSel[b.id] ?? S.defaultBookFor(b.id);
    const n = S.nOf(b.id);
    const amount = S.amountOf(b.id);
    const progress = S.progressOf(b.id);
    const paying = S.payingKey === b.id;
    const def = S.defaultAmountOf(b.id);
    const slim = !cat!.providerConfig;
    const isEditingExp = expectedEdit?.bId === b.id;

    // Rê chuột vào dòng + Ctrl+V = đính ảnh: chưa có phiếu → ảnh chờ đóng;
    // đã chi → thêm thẳng vào phiếu (như nút camera nhanh). Phiếu Chưa chi thì
    // đính ảnh trong hộp Chi, nên dòng không nhận dán.
    const pasteVoucher = paid ? paidVoucher?.id ?? null : null;
    const canPaste = paid ? !!pasteVoucher : !hasDraft && !justPaid;
    return (
      <tr key={b.id} {...(canPaste ? S.rowPasteProps(b.id, pasteVoucher) : {})}>
        <td className="ud-td-bld"><span className="ud-bldcode">{b.name}</span></td>
        {slim ? (
          <td><input className="ud-holder" placeholder="Ghi chú" value={S.codeOf(b.id)} onChange={(e) => S.setField(b.id, { code: e.target.value })} onBlur={() => S.saveConfig(b.id)} /></td>
        ) : (
          <>
            <td><input className="ud-code" placeholder="Mã NCC" value={S.codeOf(b.id)} onChange={(e) => S.setField(b.id, { code: e.target.value })} onBlur={() => S.saveConfig(b.id)} /></td>
            <td><input className="ud-holder" placeholder="Đơn vị" value={S.holderOf(b.id)} onChange={(e) => S.setField(b.id, { holder: e.target.value })} onBlur={() => S.saveConfig(b.id)} /></td>
          </>
        )}
        <td>
          {paid ? (
            <span className={'ud-bookchip' + (st!.accountIsEmpty ? ' empty' : '')}><BookIcon size={14} />{st!.accountName || 'chưa có sổ'}</span>
          ) : hasDraft ? (
            <span className="ud-bookchip empty"><BookIcon size={14} />{duyNhat?.accountName || 'chưa có sổ'}</span>
          ) : (
            <UtilityBookMenu accounts={S.myBooks} valueId={S.bookSel[b.id] ?? null} defaultId={S.defaultBookFor(b.id)} onPick={(id) => S.setBook(b.id, id)} disabled={!canRecordPayment} />
          )}
        </td>
        {cat!.multiPeriod && (
          <td>
            {paid ? (
              <span className="ptt-cover"><Calendar />{st!.coveredStart ? rangeLabel(st!.coveredStart.slice(0, 7), (st!.coveredEnd ?? st!.coveredStart).slice(0, 7)) : fmtBillingMonth(period)}</span>
            ) : (
              <span className="ptt-period">
                <span className="ptt-period-chips">
                  {N_OPTIONS.map((v) => <button key={v} type="button" className={'ptt-period-chip' + (n === v ? ' on' : '')} onClick={() => S.setN(b.id, v)}>{v}</button>)}
                  <input className="ptt-period-free" inputMode="numeric" placeholder="…" value={N_OPTIONS.includes(n) ? '' : String(n)} onChange={(e) => S.setN(b.id, parseVN(e.target.value) || 1)} title="Số kỳ tùy ý (1–36)" />
                </span>
                <span className="ptt-period-range">{rangeLabel(period, addMonths(period, n - 1))}</span>
              </span>
            )}
          </td>
        )}
        <td className="num">
          {paid ? (
            <div className="ud-paidamt">
              {duyNhat ? <MoPhieu voucherId={duyNhat.id} className="ud-paidamt-a ptt-mophieu">{fmtFull(st!.paidAmount)}</MoPhieu> : <span className="ud-paidamt-a">{fmtFull(st!.paidAmount)}</span>}
              <span className="ud-paidamt-m">{fmtDate(st!.coveredStart)}{hasDraft ? ` · +${fmtFull(st!.draftAmount)} chưa chi` : ''}</span>
            </div>
          ) : hasDraft ? (
            <div className="ud-paidamt">
              {duyNhat ? <MoPhieu voucherId={duyNhat.id} className="ud-paidamt-a draft ptt-mophieu">{fmtFull(st!.draftAmount)}</MoPhieu> : <span className="ud-paidamt-a draft">{fmtFull(st!.draftAmount)}</span>}
              <span className="ud-paidamt-m">đã lập phiếu{duyNhat ? ` ${fmtDate(duyNhat.date)}` : ` · ${vouchers.length} phiếu`}</span>
            </div>
          ) : justPaid ? (
            <div className="ud-paidamt">
              <span className="ud-paidamt-a draft">{fmtFull(justPaid.amount)}</span>
              <span className="ud-paidamt-m">đã tạo phiếu — đang cập nhật danh sách</span>
            </div>
          ) : isEditingExp ? (
            <span className="ptt-expedit">
              <input autoFocus className="ud-amt" inputMode="numeric" value={formatVN(expectedEdit!.value)}
                onChange={(e) => setExpectedEdit({ bId: b.id, value: parseVN(e.target.value) })}
                onKeyDown={(e) => { if (e.key === 'Enter') { S.saveExpected(b.id, expectedEdit!.value || null); setExpectedEdit(null); } if (e.key === 'Escape') setExpectedEdit(null); }}
                onBlur={() => { S.saveExpected(b.id, expectedEdit!.value || null); setExpectedEdit(null); }} />
              <span className="ptt-expedit-hint">dự kiến/kỳ</span>
            </span>
          ) : (
            <span className="ptt-amtwrap">
              <><input name={`fee_amount_${b.id}`} aria-invalid={!!S.amountErrors?.[b.id]} aria-describedby={S.amountErrors?.[b.id]?`${`fee_amount_${b.id}`}-error`:undefined} style={{borderColor:S.amountErrors?.[b.id]?"hsl(var(--destructive))":undefined}} className="ud-amt" type="text" inputMode="numeric"
                placeholder={def ? formatVN(def * (cat!.multiPeriod ? n : 1)) : 'Số tiền'}
                value={formatVN(amount)} onChange={(e) => S.setAmount(b.id, parseVN(e.target.value))} /><span id={`${`fee_amount_${b.id}`}-error`} role={S.amountErrors?.[b.id]?"alert":undefined} className="text-xs text-destructive">{S.amountErrors?.[b.id]}</span></>
              <button type="button" className="ptt-exppencil" title={def ? `Sửa dự kiến (${formatVN(def)}/kỳ)` : 'Đặt số tiền dự kiến'} onClick={() => setExpectedEdit({ bId: b.id, value: def ?? 0 })}><Pencil /></button>
              {cat!.multiPeriod && n > 1 && amount > 0 && <span className="ptt-total">≈ <b>{fmtFull(Math.round(amount / n))}</b>/kỳ</span>}
              {progress ? <ReceiptUploadStatus progress={progress} /> : amount > 0 && nhacChuaChi(!!S.attach[b.id], !!book) && <span className="ptt-nhac">{nhacChuaChi(!!S.attach[b.id], !!book)}</span>}
            </span>
          )}
          {paid && progress && <ReceiptUploadStatus progress={progress} />}
        </td>
        <td className="act">
          {paid ? (
            <span className="ud-acts">
              {paidVoucher?.isAuto && <span className="ptt-auto">TỰ ĐỘNG</span>}
              <UtilityReceiptThumb attachments={paidVoucher?.attachments ?? []} onView={onView} size="md" />
              <button type="button" className="ptt-quickcam" title="Đính nhanh ảnh phiếu"
                disabled={!canRecordPayment || !paidVoucher || !!progress}
                onClick={() => paidVoucher && S.onQuickAttachClick(b.id, paidVoucher.id)}>
                {progress ? <span className="ub-spin dark" /> : <Camera />}
              </button>
              {renderVoucherActs(b.id, vouchers, duyNhat)}
            </span>
          ) : hasDraft ? (
            <span className="ud-acts">
              {duyNhat?.isAuto && <span className="ptt-auto">TỰ ĐỘNG</span>}
              <span className="ptt-badge-draft">Chưa chi</span>
              {renderVoucherActs(b.id, vouchers, duyNhat)}
            </span>
          ) : justPaid ? (
            <span className="ud-acts">
              <span className="ptt-badge-draft" title="Phiếu vừa tạo — danh sách đang tải lại">ĐÃ TẠO</span>
            </span>
          ) : (
            <span className="ud-acts">
              <button type="button" className={'ud-attach' + (S.attach[b.id] ? ' has' : '')} title="Đính kèm ảnh phiếu" disabled={!canRecordPayment || !!progress || paying} onClick={() => S.onAttachClick(b.id)}>{progress ? <span className="ub-spin dark" /> : <Camera />}</button>
              <button type="button" className="ud-pay" title="Đóng tiền" disabled={!canRecordPayment || paying || !!progress} onClick={(e) => S.submitPay(b.id,e.currentTarget.closest('tr')??e.currentTarget.parentElement)}>{paying ? <span className="ub-spin" /> : <Check />}</button>
              <button type="button" className="ptt-nabtn" title="Tòa không áp dụng hạng mục này" disabled={!canRecordPayment} onClick={() => S.setNotApplicable(b.id, true)}><Ban /></button>
            </span>
          )}
        </td>
      </tr>
    );
  };

  return (
    <div className="tt-udesk ptt-panel">
      <input ref={S.fileRef} type="file" accept="image/*" hidden onChange={S.onFileChange} />
      <input ref={batchFileRef} type="file" accept="image/*" hidden onChange={onBatchFile} />

      {/* ===== Header ===== */}
      <div className="ptt-head">
        <button type="button" className="ud-back" title="Về Thu tiền" onClick={onClose}><ArrowLeft /></button>
        <span className="ptt-appic" style={{ background: headerCat.accent + '18', color: headerCat.accent }}>
          <FeeIcon name={headerCat.icon} style={{ width: 20, height: 20 }} />
        </span>
        <div className="ptt-titlewrap">
          <button type="button" className="ptt-trigger" onClick={() => setMenuOpen((v) => !v)}>
            <span className="ptt-title">{isOverview ? 'Tổng quan kỳ' : cat!.label}<ChevronDown /></span>
            <span className="ptt-sub">Kỳ {fmtBillingMonth(period)} · {isOverview ? headerCat.sub : cat!.sub}</span>
          </button>
          {menuOpen && (
            <div className="ptt-menu">
              <button type="button" className={'ptt-menu-item ov' + (isOverview ? ' on' : '')} onClick={() => pickCategory('overview')}>
                <span className="ptt-menu-ic ov"><FeeIcon name="overview" style={{ width: 15, height: 15 }} /></span>
                <span className="ptt-menu-txt"><span className="ptt-menu-lbl">Tổng quan kỳ</span><span className="ptt-menu-hint">Khoản chưa đóng trong kỳ</span></span>
                {overview.dueCount > 0 && <span className="ptt-badge">{overview.dueCount}</span>}
                {isOverview && <Check className="ptt-menu-check" />}
              </button>
              {FEE_GROUPS.map((g) => (
                <div key={g}>
                  <div className="ptt-menu-group">{g}</div>
                  {visibleCats.filter((c) => c.group === g).map((c) => {
                    const active = c.key === category;
                    const due = dueCountFor(c);
                    return (
                      <button key={c.key} type="button" className={'ptt-menu-item' + (active ? ' on' : '')} onClick={() => pickCategory(c.key)}>
                        <span className="ptt-menu-ic" style={{ background: active ? '#1b1813' : c.accent + '18', color: active ? '#fff' : c.accent }}><FeeIcon name={c.icon} style={{ width: 15, height: 15 }} /></span>
                        <span className="ptt-menu-lbl grow">{c.label}{c.restricted && <span className="ptt-tag-restricted">hạn chế</span>}</span>
                        {due > 0 && c.family !== 'MAINTENANCE_BATCH' && !LEDGER_FAMILIES.has(c.family) && <span className="ptt-badge">{due}</span>}
                        {due === 0 && c.family !== 'MAINTENANCE_BATCH' && c.family !== 'CONTRACT_SETTLEMENT' && !LEDGER_FAMILIES.has(c.family) && <span className="ptt-badge done">đủ</span>}
                        {active && <Check className="ptt-menu-check" />}
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
          )}
        </div>
        <input className="ud-ky" type="month" value={period} onChange={(e) => e.target.value && onBillingMonthChange(e.target.value)} />
        <button type="button" className="ud-x" title="Tắt — quay lại Thu tiền" onClick={onClose}><X /></button>
      </div>
      {menuOpen && <div className="ptt-menu-scrim" onClick={() => setMenuOpen(false)} />}

      {/* ===== OVERVIEW ===== */}
      {isOverview && (
        <div className="ptt-scroll">
          <div className="ptt-ov-stats">
            <div className="ptt-ov-card red">
              <div className="ptt-ov-lbl">Chưa đóng kỳ này</div>
              <div className="ptt-ov-big">{overview.dueCount} khoản</div>
              <div className="ptt-ov-sub">trên {overview.slots} khoản · {overview.dueBldCount} tòa{overview.draftCount > 0 ? ` · ${overview.draftCount} phiếu chưa chi` : ''}</div>
            </div>
            <div className="ptt-ov-card amber">
              <div className="ptt-ov-lbl">Dự kiến còn phải chi</div>
              <div className="ptt-ov-big">{fmtFull(overview.dueSum)}</div>
              <div className="ptt-ov-sub">theo dự kiến từng hạng mục và phiếu chưa chi</div>
            </div>
            <div className="ptt-ov-card green">
              <div className="ptt-ov-lbl">Đã chi trong kỳ</div>
              <div className="ptt-ov-big">{fmtFull(overview.paidSum)}</div>
              <div className="ptt-ov-sub">{overview.paidCount} khoản đã chi</div>
            </div>
          </div>

          <div className="ptt-ov-tablecard">
            <div className="ptt-ov-tablehead">
              <span className="ptt-ov-th-title">Chưa đóng theo hạng mục</span>
            </div>
            <table className="ptt-ov-table">
              <thead><tr><th>Hạng mục</th><th className="ctr">Tiến độ</th><th>Tòa chưa đóng</th><th className="num">Dự kiến còn lại</th><th className="ctr">Thao tác</th></tr></thead>
              <tbody>
                {overview.rows.map((r) => (
                  <tr key={r.cat.key}>
                    <td>
                      <span className="ptt-ov-hm">
                        <span className="ptt-ov-hm-ic" style={{ background: r.cat.accent + '18', color: r.cat.accent }}><FeeIcon name={r.cat.icon} style={{ width: 15, height: 15 }} /></span>
                        <span className="ptt-ov-hm-lbl">{r.cat.label}</span>
                        {r.cat.restricted && <span className="ptt-tag-restricted">hạn chế</span>}
                        {r.draftN > 0 && <span className="ptt-badge-draft">{r.draftN} chưa chi</span>}
                      </span>
                    </td>
                    <td className="ctr"><span className="ptt-prog"><span className="ptt-prog-bar"><span className="ptt-prog-fill" style={{ width: r.pct + '%' }} /></span><span className="ptt-prog-t">{r.paidN}/{r.total}</span></span></td>
                    <td>
                      {r.allPaid ? <span className="ptt-ov-done">Đã đóng đủ</span> : r.empty ? <span className="ptt-ov-none">—</span> : (
                        <span className="ptt-ov-chips">{r.dueList.map((n) => <span key={n} className="ptt-chip due">{n}</span>)}</span>
                      )}
                    </td>
                    <td className="num"><span className={'ptt-ov-duesum' + (r.dueN === 0 ? ' muted' : '')}>{r.dueN === 0 ? '—' : fmtFull(r.dueSum)}</span></td>
                    <td className="ctr">
                      {r.dueN > 0 ? (
                        <button type="button" className="ptt-go" onClick={() => pickCategory(r.cat.key)}>Đóng<ArrowRight /></button>
                      ) : r.empty ? <span className="ptt-ov-none">—</span> : (
                        <span className="ptt-ov-check"><Check /></span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ===== ĐIỆN & NƯỚC ===== */}
      {isEN && (
        <UtilityEnContent billingMonth={period} buildings={buildings} canRecordPayment={canRecordPayment} loadingBuildings={loadingBld} />
      )}

      {/* ===== GRID ===== */}
      {isGrid && (
        <div className="ptt-scroll">
          <div className="ptt-gridstat" style={{ borderLeftColor: cat!.accent }}>
            <span className="ptt-gridstat-ic" style={{ background: cat!.accent + '18', color: cat!.accent }}><FeeIcon name={cat!.icon} style={{ width: 18, height: 18 }} /></span>
            <div className="ptt-gridstat-h">
              <div className="ptt-gridstat-title">{cat!.label} · kỳ {fmtBillingMonth(period)}</div>
              <div className="ptt-gridstat-sub">{gridStat.paidN}/{gridStat.total} tòa đã chi{gridStat.draft > 0 ? ` · chưa chi ${fmtFull(gridStat.draft)}` : ''}</div>
            </div>
            <div className="ptt-gridstat-amt"><div className="ptt-gridstat-num">{fmtFull(gridStat.sum)}</div><div className="ptt-gridstat-lbl">đã chi kỳ này</div></div>
            {gridStat.dueList.length > 0 && (
              <div className="ptt-gridstat-due"><span className="ptt-gridstat-duelbl">{gridStat.dueList.length} tòa chưa đóng</span><span className="ptt-ov-chips">{gridStat.dueList.map((n) => <span key={n} className="ptt-chip due">{n}</span>)}</span></div>
            )}
          </div>

          {cat!.restricted && (
            <div className="ptt-note warn mx"><Lock /><span>Hạng mục <b>hạn chế</b> — chỉ người có quyền xem/đóng thấy phiếu này.</span></div>
          )}
          {cat!.elevatorGated && (
            <div className="ptt-note info mx"><Info /><span>Hiển thị <b>{gridVisible.length} tòa có thang máy</b> (gồm tòa có phiếu thang máy trong kỳ).</span></div>
          )}

          <div className="ud-tabs ptt-gridtabs">
            <button type="button" className={'ud-tab' + (gridTab === 'pay' ? ' on' : '')} onClick={() => setGridTab('pay')}>Đóng tiền <span className="ud-tab-n">{gridRows.length}</span></button>
            <button type="button" className={'ud-tab' + (gridTab === 'history' ? ' on' : '')} onClick={() => setGridTab('history')}><History /> Lịch sử <span className="ud-tab-n">{historyDays.reduce((s, d) => s + d.rows.length, 0)}</span></button>
          </div>

          {gridTab === 'pay' && (
            <>
              <div className="ud-toolbar">
                <label className="ud-dd"><span>Tòa nhà</span>
                  <select value={bldFilter} onChange={(e) => setBldFilter(e.target.value)}>
                    <option value="all">Tất cả tòa</option>
                    {buildings.filter((b) => gridVisible.includes(b.id)).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                  </select>
                </label>
                <button type="button" className={'ud-due' + (onlyDue ? ' on' : '')} onClick={() => setOnlyDue((v) => !v)}>{onlyDue ? <Check /> : <span className="ud-due-box" />}Chỉ tòa chưa đóng</button>
                {cat!.multiPeriod && <span className="ptt-multibadge"><Calendar />Trả trước nhiều kỳ — nhập TỔNG cả khoảng, chi phí tự chia đều</span>}
              </div>

              <div className="ud-body">
                {feeAccounts.isError || S.detailsError ? <div className="ud-empty" role="status">
                  Không đọc được dữ liệu phí.
                  <button type="button" className="ptt-btn ghost sm" onClick={() => {
                    void feeAccounts.refetch(); void S.refetchDetails();
                  }}>Thử lại dữ liệu phí</button>
                </div> : loadingBld || feeStatus.isLoading || feeAccounts.isLoading || S.detailsLoading
                  ? <LoadingState label="dữ liệu phí" variant="table" rows={6} /> : gridRows.length === 0 && naRows.length === 0 ? <div className="ud-empty">🏢 Không có tòa nào cho hạng mục này.</div> : (
                  <div className="ud-tablewrap">
                    <table className="ud-table">
                      <thead><tr>
                        <th>Tòa</th>
                        {cat!.providerConfig ? <><th>Mã NCC</th><th>Đơn vị</th></> : <th>Ghi chú</th>}
                        <th>Sổ quỹ ghi chi</th>
                        {cat!.multiPeriod && <th>Kỳ áp dụng</th>}
                        <th className="num">Số tiền</th><th className="act">Thao tác</th>
                      </tr></thead>
                      <tbody>{gridRows.map(renderGridRow)}</tbody>
                    </table>
                    {naRows.length > 0 && (
                      <div className="ptt-nagroup">
                        <button type="button" className="ptt-nagroup-head" onClick={() => setNaOpen((v) => !v)}>
                          <Ban /> Không áp dụng ({naRows.length}) <ChevronDown className={naOpen ? 'up' : ''} />
                        </button>
                        {naOpen && naRows.map((b) => (
                          <div className="ptt-narow" key={b.id}>
                            <span className="ud-bldcode">{b.name}</span>
                            <span className="ptt-narow-hint">không áp dụng {cat!.label.toLowerCase()}</span>
                            <button type="button" className="ptt-btn ghost sm" onClick={() => S.setNotApplicable(b.id, false)}>Bật lại</button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </>
          )}

          {gridTab === 'history' && (
            <div className="ud-body">
              {historyDays.length === 0 ? <div className="ud-empty">🧾 Kỳ này chưa có phiếu {cat!.label.toLowerCase()}.</div> : (
                <div className="ud-report">
                  {historyDays.map((d) => (
                    <div className="ud-rday" key={d.date}>
                      <div className="ud-rday-head">
                        <span className="ud-rday-d">{fmtDate(d.date)}</span>
                        <span className="ud-rday-c">{d.rows.length} phiếu</span>
                        <span className="ud-rday-lbl">Đã chi trong ngày</span>
                        <span className="ud-rday-s">{fmtFull(d.sum)}</span>
                      </div>
                      <table className="ud-rtable">
                        <thead><tr><th>Tòa</th><th>Trạng thái</th><th>Người tạo</th><th>Sổ quỹ</th><th className="ctr">Chứng từ</th><th className="num">Số tiền</th></tr></thead>
                        <tbody>
                          {d.rows.map(({ v, bld }) => (
                            <tr key={v.id}>
                              <td className="ud-mono">{bld}</td>
                              <td>{v.trangThai === 'CHUA_CHI' ? <span className="ptt-badge-draft">Chưa chi</span> : v.isAuto ? <span className="ptt-auto">TỰ ĐỘNG</span> : <span className="ptt-comm-paid sm">Đã chi</span>}</td>
                              <td>{v.creatorName || '—'}</td>
                              <td><span className="ud-bookchip"><BookIcon size={14} />{v.accountName ?? '—'}</span></td>
                              <td className="ctr"><UtilityReceiptThumb attachments={v.attachments} onView={onView} size="md" /></td>
                              <td className="num ud-mono"><MoPhieu voucherId={v.id} className="ptt-mophieu">{fmtFull(v.amount)}</MoPhieu></td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* ===== HỢP ĐỒNG & QUYẾT TOÁN =====
          Gộp ba mục cũ (hoa hồng · chi thanh lý · thưởng Sale). Khu này tự đọc
          dữ liệu và tự nối hành động qua adapter riêng — KHÔNG sửa Thu chi. */}
      {isHopDong && <ContractSettlementSection buildingIds={buildingIds} period={period}
        buildingsLoading={loadingBld} buildingsError={buildingSource.isError} onRetryBuildings={() => buildingSource.refetch()} />}

      {/* ===== SỔ THEO DÕI: cọc đã thu ===== */}
      {isDepL && <DepositLedgerSection period={period} />}

      {/* ===== MAINTENANCE BATCH ===== */}
      {isBatch && (
        <div className="ptt-scroll">
          <div className="ptt-batch-top">
            <div className="ptt-batch-th"><div className="ptt-batch-title">Phiếu tổng đã có trong kỳ</div><div className="ptt-batch-sub">Lấy đúng phiếu tổng / phiếu lẻ đã tạo bên Thu chi — không nhập lại</div></div>
            <button type="button" className={'ptt-batch-create' + (createOpen ? ' on' : '')} disabled={!canRecordPayment} onClick={() => { setCreateOpen((v) => !v); if (!createOpen && batchLines.length === 0) addLine(); }}><Plus />Tạo phiếu tổng</button>
          </div>

          {createOpen && otherPeriod && (
            <div className="ptt-note info">
              <span>Ảnh phiếu tổng thuộc bản nháp kỳ {otherPeriod}. </span>
              <button type="button" className="underline" onClick={() => onBillingMonthChange(otherPeriod)}>Quay lại kỳ {otherPeriod}</button>
            </div>
          )}
          {createOpen && !otherPeriod && (
            <div ref={batchRoot} className="ptt-batch-form">
              {batchError && <p role="alert" className="text-sm text-destructive">{batchError}</p>}
              {batchReceipts.map(id=><a className="block text-sm underline" key={id} href={`/income-expense/voucher/${id}`}>Mở phiếu {id}</a>)}
              {Object.entries(batchErrors).map(([field,message])=><p id={`${field}-error`} key={field} role="alert" className="text-sm text-destructive">{message}</p>)}
              <div className="ptt-batch-formhead"><span className="ptt-batch-formic"><FeeIcon name="wrench" style={{ width: 16, height: 16 }} /></span><span>Phiếu tổng mới — 1 nhà cung cấp, nhiều tòa</span></div>
              <div className="ptt-batch-formrow">
                <label className="ptt-field grow"><span className="ptt-field-lbl">Nhà cung cấp</span><input className="ptt-field-in" value={payer} placeholder="Tên NCC" onChange={(e) => setPayer(e.target.value)} /></label>
                <label className="ptt-field"><span className="ptt-field-lbl">Ngày phiếu</span><input type="date" name="batchDate" aria-invalid={!!batchErrors.batchDate} aria-describedby="batchDate-error" className="ptt-field-in aria-[invalid=true]:border-destructive" value={batchDate} onChange={(e) => setBatchDate(e.target.value)} /></label>
                <label className="ptt-field"><span className="ptt-field-lbl">Sổ quỹ ghi chi</span><UtilityBookMenu accounts={S.myBooks} valueId={batchBook} defaultId={S.defaultBookId} onPick={setBatchBook} /></label>
              </div>
              <div className="ptt-batch-lines">
                {batchLines.map((ln, i) => (
                  <div className="ptt-batch-line" key={i}>
                    <select name={`batchLines.${i}.buildingId`} aria-invalid={!!batchErrors[`batchLines.${i}.buildingId`]} aria-describedby={`batchLines.${i}.buildingId-error`} className="ptt-batch-bld aria-[invalid=true]:border-destructive" value={ln.buildingId} onChange={(e) => setLine(i, { buildingId: e.target.value })}>
                      {buildings.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                    </select>
                    <select className="ptt-batch-sub" value={ln.subtype} onChange={(e) => setLine(i, { subtype: e.target.value as 'ml' | 'mg' })}><option value="ml">Máy lạnh</option><option value="mg">Máy giặt</option></select>
                    <input name={`batchLines.${i}.amount`} aria-invalid={!!batchErrors[`batchLines.${i}.amount`]} aria-describedby={`batchLines.${i}.amount-error`} className="ptt-batch-amt mono aria-[invalid=true]:border-destructive" inputMode="numeric" placeholder="Số tiền" value={formatVN(ln.amount)} onChange={(e) => setLine(i, { amount: parseVN(e.target.value) })} />
                    <button type="button" className="ptt-batch-rm" onClick={() => rmLine(i)}><Trash2 /></button>
                  </div>
                ))}
                <button type="button" className="ptt-batch-addline" onClick={addLine}><Plus />Thêm dòng (tòa × loại máy)</button>
              </div>
              <div className="ptt-batch-attrow">
                <UtilityReceiptThumb attachments={batchAtts} onView={onView} size="md" />
                <button type="button" className="ptt-edit-addimg" disabled={!!batchProgress || createBatch.isPending} onClick={pickBatchFile}>
                  {batchProgress ? <span className="ub-spin dark" /> : <Camera />}
                  {batchProgress ? <ReceiptUploadStatus progress={batchProgress} /> : batchAtts.length > 0 ? `Đã có ${batchAtts.length} ảnh phiếu tổng` : 'Đính ảnh phiếu tổng NCC'}
                </button>
                {!batchProgress && nhacChuaChi(batchAtts.length > 0, !!(batchBook ?? S.defaultBookId)) && <span className="ptt-nhac">{nhacChuaChi(batchAtts.length > 0, !!(batchBook ?? S.defaultBookId))}</span>}
              </div>
              <div className="ptt-batch-foot">
                <span className="ptt-batch-totallbl">Tổng phiếu</span>
                <span className="ptt-batch-total">{fmtFull(batchTotal)}</span>
                <button type="button" className="ptt-btn ghost" disabled={createBatch.isPending} onClick={() => { setCreateOpen(false); if (!batchLocked) resetBatchImages(); }}>Hủy</button>
                <button type="button" className="ptt-btn go" disabled={createBatch.isPending || batchLocked || !!batchProgress} onClick={saveBatch}>{createBatch.isPending ? <span className="ub-spin" /> : <Check />}Lưu phiếu tổng · {batchLines.length} tòa</button>
              </div>
            </div>
          )}

          <div className="ud-body">
            {maintenance.isLoading ? <LoadingState label="phiếu tổng" variant="list" rows={3} /> : (
              <div className="ptt-batch-list">
                {maintenance.groups.map((bt) => (
                  <div className="ptt-batch-group" key={bt.batchId}>
                    <div className="ptt-batch-ghead">
                      <span className="ptt-batch-gic"><FeeIcon name="wrench" style={{ width: 16, height: 16 }} /></span>
                      <div className="ptt-batch-gh"><div className="ptt-batch-gtitle">{bt.payerName ?? 'Phiếu tổng'}</div><div className="ptt-batch-gmeta">Phiếu tổng · {bt.lines.length} tòa</div></div>
                      {bt.hasReceipt && <span className="ptt-batch-gtag">Có ảnh phiếu</span>}
                      {/* Tiền chưa chi hiện RIÊNG, không gộp vào tổng đã chi. */}
                      {bt.pendingTotal > 0 && <span className="ptt-badge-draft">Chưa chi {fmtFull(bt.pendingTotal)}</span>}
                      <span className="ptt-batch-gtotal">{fmtFull(bt.total)}</span>
                    </div>
                    <table className="ud-table">
                      <thead><tr><th>Tòa (phiếu con)</th><th>Loại máy</th><th>Sổ quỹ</th><th className="num">Số tiền</th><th className="act">Thao tác</th></tr></thead>
                      <tbody>
                        {bt.lines.map((ln) => (
                          <tr key={ln.voucherId}>
                            <td className="ud-td-bld"><span className="ud-bldcode">{ln.buildingName}</span></td>
                            <td>
                              <span className={'ptt-mchip ' + ln.subtype}>{mText(ln.subtype)}</span>
                              {ln.pending && <span className="ptt-badge-draft">Chưa chi</span>}
                            </td>
                            <td><span className="ud-bookchip"><BookIcon size={14} />{ln.accountName ?? '—'}</span></td>
                            <td className="num ud-mono"><MoPhieu voucherId={ln.voucherId} className="ptt-mophieu">{fmtFull(ln.amount)}</MoPhieu></td>
                            <td className="act"><NutPhieuPhi voucherId={ln.voucherId} trangThai={ln.pending ? 'CHUA_CHI' : 'DA_CHI'} hoi={nutBaoTri} hop={hop} /></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ))}

                {maintenance.standalone.length > 0 && (
                  <div className="ptt-batch-standalone">
                    <div className="ptt-batch-sohead"><span className="ptt-batch-sotitle">Phiếu lẻ (chưa gộp phiếu tổng)</span><span className="ptt-batch-sohint">tạo tay bên Thu chi</span></div>
                    {maintenance.standalone.map((r) => (
                      <div className="ptt-batch-sorow" key={r.voucherId}>
                        <span className="ud-bldcode">{r.buildingName}</span>
                        <span className={'ptt-mchip ' + r.subtype}>{mText(r.subtype)}</span>
                        {r.pending && <span className="ptt-badge-draft">Chưa chi</span>}
                        <span className="ptt-batch-someta">{fmtDate(r.voucherDate)} · {r.accountName ?? '—'}</span>
                        <MoPhieu voucherId={r.voucherId} className="ptt-batch-soamt ud-mono ptt-mophieu">{fmtFull(r.amount)}</MoPhieu>
                        <NutPhieuPhi voucherId={r.voucherId} trangThai={r.pending ? 'CHUA_CHI' : 'DA_CHI'} hoi={nutBaoTri} hop={hop} />
                      </div>
                    ))}
                  </div>
                )}

                {maintenance.groups.length === 0 && maintenance.standalone.length === 0 && (
                  <div className="ud-empty">🔧 Kỳ này chưa có phiếu bảo trì nào. Bấm "Tạo phiếu tổng" để thêm.</div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ===== Modals ===== */}
      {/* 31/08 (P3-02): modal wiring trùng với Sheet gom về PeriodFeeSharedModals
          — instance CỦA RIÊNG bề mặt này (modal local là chủ ý, xem comment hook). */}
      <PeriodFeeSharedModals
        S={S} hop={hop} isAdmin={isAdmin}
        cat={cat} buildings={buildings}
        vlistFor={vlistFor} setVlistFor={setVlistFor}
        onView={onView}
      />
      {hop.hop}
      <AttachmentLightbox attachments={viewer.attachments} index={viewer.index} onIndexChange={(i) => setViewer((v) => ({ ...v, index: i }))} />
    </div>
  );
}

export default PeriodFeePanel;
