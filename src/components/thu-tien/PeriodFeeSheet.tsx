import { focusFirstError } from "@/lib/formErrors";
import { voucherFailureMessage, voucherOutcomeUnknown, VoucherPartialError } from "@/lib/voucherFeedback";
// =============================================================================
// PeriodFeeSheet V2 — sheet MOBILE "Đóng tiền Tập trung theo Kỳ".
// Mirror đầy đủ desktop V2: 3 trạng thái ô (chưa đóng/Chưa chi/đã đóng), sửa-ảnh
// theo TỪNG phiếu (Chi, Hoàn tác, Huỷ: hộp chung của trang Thu chi, useHopPhieu), chống trùng, Không-áp-dụng, thang máy theo phiếu, ẩn Quản Lý
// theo quyền, tab Lịch sử, form phiếu tổng bảo trì (sổ+ngày+ảnh) NGAY TRÊN MOBILE.
// Ngoại lệ duy nhất: khu "Hợp đồng & quyết toán" chỉ có ở PeriodFeePanel (màn
// rộng) — xem `menuCats` bên dưới.
// =============================================================================

import { useMemo, useRef, useState } from 'react';
import { X, ChevronDown, Check, Camera, ArrowRight, LayoutGrid, Zap, Droplet, Calendar, Plus, Lock, Info, Edit3, Ban, Pencil, History, ListChecks, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { fmtFull, fmtBillingMonth, todayISO } from '@/lib/collect';
import { useIncomeExpenseFormBuildings } from '@/hooks/useIncomeExpenseFormScope';
import { useBuildings } from '@/hooks/useBuildings';
import { useIsAdmin, useIsSuperAdmin } from '@/hooks/useIsAdmin';
import { useIsOrgOwner } from '@/hooks/useIsOrgOwner';
import { useMyPermissions } from '@/hooks/useMyPermissions';
import { canUse } from '@/lib/permissionPages';
import { useUtilityPayState, type MeterRow } from '@/hooks/useUtilityPayState';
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
import { DepositLedgerSection } from './SettlementPanels';
import { BookIcon } from './utilityIcons';
import { AttachmentLightbox } from '@/components/ui/attachment-lightbox';
import { usePersistedState } from '@/hooks/usePersistedState';
import { openedWith } from '@/lib/openedWith';
import { LoadingState } from '@/components/loading/LoadingState';

interface Props {
  show: boolean;
  onClose: () => void;
  billingMonth: string;
  onBillingMonthChange?: (m: string) => void;
  canRecordPayment: boolean;
  /**
   * Sheet LÀ nội dung của page (/thanh-toan) chứ không phải lớp phủ tạm.
   * Khi đó bỏ hẳn scrim: nó không có gì để làm mờ, mà lại là một vùng bấm
   * "thoát trang" full-bleed nằm dưới sheet — chỉ vô hại chừng nào .sheet.full
   * còn phủ kín 100%.
   */
  standalone?: boolean;
}

const formatVN = (n: number) => (n > 0 ? n.toLocaleString('vi-VN') : '');
const parseVN = (s: string) => { const d = s.replace(/\D/g, ''); return d ? parseInt(d, 10) : 0; };
const fmtDate = (d?: string | null) => (d ? d.slice(0, 10).split('-').reverse().join('/') : '');
const N_OPTIONS = [1, 3, 6, 12];

export function PeriodFeeSheet({ show, onClose, billingMonth, onBillingMonthChange, canRecordPayment, standalone }: Props) {
  const period = billingMonth;
  const { data: allBuildings = [] } = useIncomeExpenseFormBuildings();
  const buildings = useMemo(() => allBuildings.filter((b) => !b.is_virtual).map((b) => ({ id: b.id, name: b.name })), [allBuildings]);
  const buildingIds = useMemo(() => buildings.map((b) => b.id), [buildings]);
  // Màn hẹp không có ô chọn toà: Bảng chính mở từ một khoản chưa trả thì toà của khoản đó đứng đầu danh sách.
  // Chỉ đổi thứ tự lúc vẽ, `buildingIds` giữ nguyên để không đọc lại phí lần hai.
  const [firstId] = useState(() => openedWith('flt:thu-tien:fee-bld'));
  const shownBuildings = useMemo(() => [...buildings].sort((a, b) => Number(b.id === firstId) - Number(a.id === firstId)), [buildings, firstId]);
  const { data: rawBuildings = [] } = useBuildings();
  const elevatorIds = useMemo(() => new Set(rawBuildings.filter((b: any) => b.has_elevator).map((b: any) => b.id)), [rawBuildings]);
  const { data: isAdminFlag } = useIsAdmin();
  const { data: isSuperFlag } = useIsSuperAdmin();
  const isAdmin = !!isAdminFlag || !!isSuperFlag;
  // Xem chú thích cùng tên ở PeriodFeePanel: cờ "Đóng thêm" là PHỎNG ĐOÁN trước
  // RPC (super admin ∪ chủ ở bất kỳ org), không phải is_admin(); câu trả lời thật
  // là khoá `can_force` do server trả trong payload cảnh báo trùng.
  const { data: isOrgOwnerFlag } = useIsOrgOwner();
  const canForceFee = !!isSuperFlag || !!isOrgOwnerFlag;
  const { data: perms } = useMyPermissions();
  const canRestricted = isAdmin || canUse(perms, 'income_expenses', 'restricted_view');
  const visibleCats = useMemo(() => FEE_CATEGORIES.filter((c) => !c.restricted || canRestricted), [canRestricted]);
  // Khu "Hợp đồng & quyết toán" chỉ dựng cho màn rộng (bản thiết kế 20/09, chủ đồng
  // ý "chỉ desktop") nên không liệt kê trong menu này. Nhưng lựa chọn loại phí LƯU
  // CHUNG một khoá sessionStorage với PeriodFeePanel (hai bề mặt không đồng bộ tức
  // thời): chọn khu này ở bảng máy tính rồi tải lại trang / thu hẹp cửa sổ là sheet
  // đứng ở family đó — khi ấy hiện lời nhắc (khối CONTRACT_SETTLEMENT dưới thân
  // sheet), không để trống.
  const menuCats = useMemo(() => visibleCats.filter((c) => c.family !== 'CONTRACT_SETTLEMENT'), [visibleCats]);
  const menuGroups = useMemo(() => FEE_GROUPS.filter((g) => menuCats.some((c) => c.group === g)), [menuCats]);
  const gridKeys = useMemo(() => gridKeysFor(canRestricted), [canRestricted]);

  const [categoryLuu, setCategory] = usePersistedState<string>('flt:thu-tien:fee-cat', 'overview');
  // Key cũ trong sessionStorage vẫn dẫn đúng chỗ sau khi gộp ba mục.
  const category = normalizeFeeCategoryKey(categoryLuu);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [enType, setEnType] = useState<'all' | 'electric' | 'water'>('all');
  const [onlyDue, setOnlyDue] = useState(false);
  const [gridTab, setGridTab] = useState<'pay' | 'history'>('pay');
  const [naOpen, setNaOpen] = useState(false);
  const [expectedEdit, setExpectedEdit] = useState<{ bId: string; value: number } | null>(null);
  const [vlistFor, setVlistFor] = useState<string | null>(null);
  const [viewer, setViewer] = useState<{ attachments: string[]; index: number | null }>({ attachments: [], index: null });
  const onView = (atts: string[]) => { if (atts.length) setViewer({ attachments: atts, index: 0 }); };

  const cat = feeCategoryOf(category);
  const catVisible = cat && (!cat.restricted || canRestricted);
  const fam = category === 'overview' || !catVisible ? 'over' : cat!.family;
  const loadFeeDetails = show && fam !== 'CONTRACT_SETTLEMENT';

  // Reader status nuôi badge menu; reader phụ trợ chưa dùng được hoãn riêng.
  const feeStatus = usePeriodFeeStatus(period, gridKeys, buildingIds, { enabled: show && buildingIds.length > 0 });
  const feeAccounts = useFeeAccounts({ enabled: loadFeeDetails });
  const maintenance = usePeriodMaintenance(period, buildingIds, { enabled: show && buildingIds.length > 0 && (fam === 'over' || fam === 'MAINTENANCE_BATCH') });

  const EN = useUtilityPayState(period, buildings, { enabled: loadFeeDetails });
  const gridCat = cat?.family === 'GRID' ? cat : FEE_CATEGORIES.find((c) => c.family === 'GRID')!;
  // canForce: xem chú thích cùng tên ở PeriodFeePanel — `p_force` chỉ dành cho
  // chủ tổ chức / superadmin. Hai bề mặt DÙNG CHUNG state nhập liệu qua kho
  // module trong usePeriodFeeState (V3 §−1.6), không còn 2 Record độc lập.
  const S = usePeriodFeeState(period, gridCat, buildings, feeStatus.statusOf, feeAccounts.accountOf, { canForce: canForceFee, enabled: loadFeeDetails });

  // Chi / Hoàn tác / Huỷ mọi phiếu trên sheet này: hộp chung của trang Thu chi.
  const hop = useHopPhieu();
  const nutBaoTri = useThuChiNut(show && fam === 'MAINTENANCE_BATCH' ? (maintenance.data ?? []).map((r) => r.voucherId) : []);

  const visibleIdsFor = (c: FeeCategory): string[] => {
    if (!c.elevatorGated) return buildingIds;
    return buildingIds.filter((id) => {
      if (elevatorIds.has(id)) return true;
      const st = feeStatus.statusOf(id, c.serverKey);
      return !!st && (st.paidAmount > 0 || st.draftAmount > 0);
    });
  };
  const activeIdsFor = (c: FeeCategory): string[] =>
    visibleIdsFor(c).filter((id) => !feeStatus.statusOf(id, c.serverKey)?.notApplicable);

  const dueCountFor = (c: FeeCategory): number => {
    if (c.family === 'EN') { let n = 0; for (const b of buildingIds) { if (!(feeStatus.statusOf(b, 'dien')?.paidAmount)) n++; if (!(feeStatus.statusOf(b, 'nuoc')?.paidAmount)) n++; } return n; }
    if (c.family === 'GRID') return activeIdsFor(c).filter((id) => !(feeStatus.statusOf(id, c.serverKey)?.paidAmount)).length;
    if (c.family === 'CONTRACT_SETTLEMENT') return -1;
    return 0;
  };

  const overview = useMemo(() => {
    let dueCount = 0, dueSum = 0, draftCount = 0; const nameOf = (id: string) => buildings.find((b) => b.id === id)?.name ?? id;
    const rows = visibleCats.filter((c) => !LEDGER_FAMILIES.has(c.family)).map((c) => {
      let total = 0, paidN = 0, rowDue = 0, rowDraftN = 0; const dueList: string[] = [];
      if (c.family === 'EN') { for (const b of buildingIds) for (const k of ['dien', 'nuoc'] as const) { const st = feeStatus.statusOf(b, k); if (st?.notApplicable) continue; total++; if (st && st.paidAmount > 0) paidN++; else { rowDue += st?.expectedAmount ?? 0; if (!dueList.includes(nameOf(b))) dueList.push(nameOf(b)); } } }
      else if (c.family === 'GRID') { for (const b of activeIdsFor(c)) { const st = feeStatus.statusOf(b, c.serverKey); total++; if (st && st.paidAmount > 0) paidN++; else { if (st && st.draftAmount > 0) { rowDraftN++; rowDue += st.draftAmount; } else rowDue += st?.expectedAmount ?? 0; dueList.push(nameOf(b)); } } }
      // Phiếu bảo trì Chưa chi: đã có phiếu nhưng tiền chưa ra → không tính là đã chi.
      else if (c.family === 'MAINTENANCE_BATCH') {
        const l = maintenance.data ?? [];
        total = l.length;
        paidN = l.filter((x) => !x.pending).length;
        for (const x of l) if (x.pending) { rowDraftN++; rowDue += x.amount; }
      }
      const dueN = total - paidN; dueCount += dueN; dueSum += rowDue; draftCount += rowDraftN;
      return { cat: c, total, paidN, dueN, draftN: rowDraftN, dueList, dueSum: rowDue, pct: total ? Math.round((paidN / total) * 100) : 100, allPaid: dueN === 0 && total > 0 };
    });
    return { rows, dueCount, dueSum, draftCount };
  }, [buildingIds, feeStatus.byKey, maintenance.data, elevatorIds, buildings, visibleCats]);

  const pick = (k: string) => { setCategory(k); setPickerOpen(false); setOnlyDue(false); setGridTab('pay'); setNaOpen(false); setExpectedEdit(null); };
  const headerCat = (fam === 'over' ? undefined : cat) ?? { label: 'Tổng quan kỳ', sub: 'Khoản chưa đóng trong kỳ', icon: 'overview', accent: '#514c42' } as any;

  // ── Batch create (mobile) ──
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
      const result=await createBatch.mutateAsync({ payerName: payer, voucherDate: batchDate, accountId: book ?? '', lines: batchLines, attachments: batchAtts });
      if (result.ketQuaChi) baoLapPhieu(result.ketQuaChi);
      setCreateOpen(false); setBatchLines([]); setPayer(''); resetBatchImages();
    } catch (ex) {
      const message=voucherFailureMessage(ex,'tạo đợt bảo trì');setBatchError(message);toast.error(message);
      if(ex instanceof VoucherPartialError){setBatchReceipts([...ex.completedIds]);setBatchLocked(true);}
      else if(voucherOutcomeUnknown(ex))setBatchLocked(true);
    }
  };

  const mText = (m: 'ml' | 'mg') => (m === 'ml' ? 'Máy lạnh' : 'Máy giặt');

  // ── EN card render (3 trạng thái + dòng chưa khai công tơ — §−1.1/§−1.5) ──
  const renderEnRow = (row: MeterRow) => {
    const k = row.key; const paid = EN.paidThisKy(row.accountId); const amount = EN.amountOf(k); const paying = EN.payingKey === k;
    const chuaChi = EN.pendingThisKy(row.accountId);
    const pending = paid ? undefined : chuaChi;
    const progress = EN.progressOf(k);
    const uploading = !!progress;
    const nhac = amount > 0 ? nhacChuaChi(!!EN.attach[k], !!(EN.bookSel[k] ?? EN.defaultBookId)) : null;
    const justPaid = paid || pending ? undefined : EN.justPaidThisKy(row.accountId);
    const locked = !!paid || !!pending || justPaid != null;
    const Icon = row.type === 'electric' ? Zap : Droplet;
    return (
      <div className="ubc-row" key={k} {...(locked || row.isSynthetic ? {} : EN.pasteProps(k))}>
        <div className="ubc-rowhead">
          <span className={'ubc-ic ' + row.type}><Icon /></span>
          <input className="ubc-code" placeholder={row.type === 'electric' ? 'Mã PE' : 'Mã nước'} value={EN.codeOf(row)} onChange={(e) => EN.setField(row, { code: e.target.value })} onBlur={() => EN.saveMeter(row)} />
          <input className="ubc-holder" placeholder="Tên chủ hộ" value={EN.holderOf(row)} onChange={(e) => EN.setField(row, { holder: e.target.value })} onBlur={() => EN.saveMeter(row)} />
        </div>
        {paid ? (
          <div className="ubc-paid">
            <span className="ubc-paid-pill"><UtilityReceiptThumb attachments={paid.attachments} onView={EN.viewReceipt} size="sm" /><span className="ubc-paid-txt"><MoPhieu voucherId={paid.voucherId} className="ubc-paid-a ptt-mophieu">Đã đóng {paid.amount.toLocaleString('vi-VN')}</MoPhieu><span className="ubc-paid-m">{fmtDate(paid.date)} · {paid.by}</span>{chuaChi && <MoPhieu voucherId={chuaChi.voucherId} className="ubc-paid-m ptt-mophieu">+{chuaChi.amount.toLocaleString('vi-VN')} chưa chi</MoPhieu>}</span></span>
            <span className="ubc-bookchip"><BookIcon size={13} />{paid.book}</span>
            <NutPhieuPhi voucherId={paid.voucherId} trangThai="DA_CHI" hoi={EN.nut} hop={hop} />
          </div>
        ) : pending ? (
          <div className="ubc-paid">
            <span className="ubc-paid-pill draft">
              <UtilityReceiptThumb attachments={pending.attachments} onView={EN.viewReceipt} size="sm" />
              <span className="ubc-paid-txt">
                <MoPhieu voucherId={pending.voucherId} className="ubc-paid-a ptt-mophieu">Chưa chi {pending.amount.toLocaleString('vi-VN')}</MoPhieu>
                <span className="ubc-paid-m">{fmtDate(pending.date)} · {pending.by}</span>
              </span>
            </span>
            <NutPhieuPhi voucherId={pending.voucherId} trangThai="CHUA_CHI" hoi={EN.nut} hop={hop} />
          </div>
        ) : justPaid != null ? (
          <div className="ubc-paid">
            <span className="ubc-paid-pill draft"><span className="ubc-paid-txt">
              <span className="ubc-paid-a">Đã tạo {justPaid.toLocaleString('vi-VN')}</span>
              <span className="ubc-paid-m">đang cập nhật danh sách — đừng bấm lại</span>
            </span></span>
          </div>
        ) : row.isSynthetic ? (
          <div className="ubc-pay">
            <span className="ubc-paid-m">Chưa khai công tơ {row.type === 'electric' ? 'điện' : 'nước'}</span>
            <button type="button" className="ptt-btn ghost sm" disabled={!canRecordPayment || EN.creatingMeter} onClick={() => EN.createMeter(row)}>
              {EN.creatingMeter ? <span className="ub-spin dark" /> : <Plus />}Tạo công tơ
            </button>
          </div>
        ) : (
          <div className="ubc-pay">
            <><input name={`utility_amount_${k}`} aria-invalid={!!EN.amountErrors?.[k]} aria-describedby={EN.amountErrors?.[k]?`${`utility_amount_${k}`}-error`:undefined} style={{borderColor:EN.amountErrors?.[k]?"hsl(var(--destructive))":undefined}} className="ub-amt" type="text" inputMode="numeric" placeholder="Số tiền" value={formatVN(amount)} onFocus={() => EN.setActiveKey(k)} onChange={(e) => EN.setAmount(k, parseVN(e.target.value))} /><span id={`${`utility_amount_${k}`}-error`} role={EN.amountErrors?.[k]?"alert":undefined} className="text-xs text-destructive">{EN.amountErrors?.[k]}</span></>
            <UtilityBookMenu accounts={EN.myBooks} valueId={EN.bookSel[k] ?? null} defaultId={EN.defaultBookId} onPick={(id) => EN.setBook(k, id)} compact disabled={!canRecordPayment} />
            <button type="button" className={'ub-attach' + (EN.attach[k] ? ' has' : '')} disabled={!canRecordPayment || uploading || paying} onClick={() => EN.onAttachClick(k)}>{uploading ? <span className="ub-spin dark" /> : <Camera />}</button>
            <button type="button" className="ub-paybtn" disabled={!canRecordPayment || paying || uploading} onClick={(e) => EN.submitPay(row, row.buildingName,e.currentTarget.closest('tr')??e.currentTarget.parentElement)}>{paying ? <span className="ub-spin" /> : <Check />}</button>
            {progress ? <ReceiptUploadStatus progress={progress} /> : nhac && <span className="ptt-nhac">{nhac}</span>}
          </div>
        )}
      </div>
    );
  };

  /** Sửa + Chi / Hoàn tác / Huỷ của phiếu duy nhất trong ô; nhiều phiếu thì mở danh sách phiếu. */
  const renderVoucherActs = (bId: string, v: PeriodFeeVoucher | null) => (v ? (
    <>
      <button type="button" className={'ptt-edit-btn' + (v.isAuto ? ' auto' : '')} title="Sửa phiếu" onClick={() => S.openEdit(bId, v)}><Edit3 /></button>
      <NutPhieuPhi voucherId={v.id} trangThai={v.trangThai} hoi={S.nut} hop={hop} />
    </>
  ) : (
    <button type="button" className="ptt-edit-btn" title="Các phiếu trong kỳ" onClick={() => setVlistFor(bId)}><ListChecks /></button>
  ));

  // ── GRID card (3 trạng thái) ──
  const renderGridCard = (b: { id: string; name: string }) => {
    const st = S.paidOf(b.id);
    if (st?.notApplicable) return null;
    const paid = !!st && st.paidAmount > 0;
    const hasDraft = !!st && st.draftAmount > 0;
    // Khe "vừa tạo phiếu, reader chưa refetch" — xem PeriodFeePanel/§−1.6.
    const justPaid = !paid && !hasDraft ? S.justPaidOf(b.id) : undefined;
    if (onlyDue && paid) return null;
    const vouchers = S.vouchersOf(b.id);
    // Ô có đúng một phiếu thì bấm ngay trên thẻ; nhiều phiếu thì mở danh sách phiếu.
    const duyNhat = vouchers.length === 1 ? vouchers[0] : null;
    const paidVoucher = vouchers.find((v) => v.trangThai !== 'CHUA_CHI');
    const n = S.nOf(b.id); const amount = S.amountOf(b.id); const progress = S.progressOf(b.id);
    const paying = S.payingKey === b.id; const def = S.defaultAmountOf(b.id);
    const isEditingExp = expectedEdit?.bId === b.id;
    const nhac = amount > 0 ? nhacChuaChi(!!S.attach[b.id], !!(S.bookSel[b.id] ?? S.defaultBookFor(b.id))) : null;
    // Rê chuột vào thẻ + Ctrl+V = đính ảnh (đã chi thì thêm thẳng vào phiếu).
    const pasteVoucher = paid ? paidVoucher?.id ?? null : null;
    const canPaste = paid ? !!pasteVoucher : !hasDraft && !justPaid;
    return (
      <div className="ptt-m-card" key={b.id} {...(canPaste ? S.rowPasteProps(b.id, pasteVoucher) : {})}>
        <div className="ptt-m-cardhead">
          <span className="ud-bldcode">{b.name}</span>
          <input className="ptt-m-code" placeholder={cat!.providerConfig ? 'Mã NCC' : 'Ghi chú'} value={S.codeOf(b.id)} onChange={(e) => S.setField(b.id, { code: e.target.value })} onBlur={() => S.saveConfig(b.id)} />
          {!paid && !hasDraft && !justPaid && (
            <button type="button" className="ptt-nabtn" title="Không áp dụng" disabled={!canRecordPayment} onClick={() => S.setNotApplicable(b.id, true)}><Ban /></button>
          )}
        </div>
        {cat!.multiPeriod && !paid && !hasDraft && !justPaid && (
          <div className="ptt-m-period">
            <Calendar />
            <span className="ptt-period-chips">
              {N_OPTIONS.map((v) => <button key={v} type="button" className={'ptt-period-chip' + (n === v ? ' on' : '')} onClick={() => S.setN(b.id, v)}>{v}</button>)}
              <input className="ptt-period-free" inputMode="numeric" placeholder="…" value={N_OPTIONS.includes(n) ? '' : String(n)} onChange={(e) => S.setN(b.id, parseVN(e.target.value) || 1)} />
            </span>
            <span className="ptt-period-range">{rangeLabel(period, addMonths(period, n - 1))}</span>
          </div>
        )}
        {cat!.multiPeriod && paid && st!.coveredStart && (
          <div className="ptt-cover self"><Calendar />Đã phủ {rangeLabel(st!.coveredStart.slice(0, 7), (st!.coveredEnd ?? st!.coveredStart).slice(0, 7))}</div>
        )}
        {paid ? (
          <div className="ubc-paid">
            <span className="ubc-paid-pill">
              <UtilityReceiptThumb attachments={paidVoucher?.attachments ?? []} onView={onView} size="sm" />
              <span className="ubc-paid-txt">{duyNhat ? <MoPhieu voucherId={duyNhat.id} className="ubc-paid-a ptt-mophieu">Đã đóng {st!.paidAmount.toLocaleString('vi-VN')}</MoPhieu> : <span className="ubc-paid-a">Đã đóng {st!.paidAmount.toLocaleString('vi-VN')}</span>}<span className="ubc-paid-m">{fmtDate(st!.coveredStart)}{hasDraft ? ` · +${formatVN(st!.draftAmount)} chưa chi` : ''}</span></span>
            </span>
            {paidVoucher?.isAuto && <span className="ptt-auto">TỰ ĐỘNG</span>}
            <span className="ptt-m-cardacts">
              <button type="button" className="ptt-quickcam" title="Đính nhanh ảnh" disabled={!canRecordPayment || !paidVoucher || !!progress} onClick={() => paidVoucher && S.onQuickAttachClick(b.id, paidVoucher.id)}>{progress ? <span className="ub-spin dark" /> : <Camera />}</button>
              {renderVoucherActs(b.id, duyNhat)}
            </span>
            {progress && <ReceiptUploadStatus progress={progress} />}
          </div>
        ) : hasDraft ? (
          <div className="ubc-paid">
            <span className="ubc-paid-pill draft"><span className="ubc-paid-txt">{duyNhat ? <MoPhieu voucherId={duyNhat.id} className="ubc-paid-a ptt-mophieu">Chưa chi {st!.draftAmount.toLocaleString('vi-VN')}</MoPhieu> : <span className="ubc-paid-a">Chưa chi {st!.draftAmount.toLocaleString('vi-VN')}</span>}<span className="ubc-paid-m">đã lập phiếu{duyNhat ? ` ${fmtDate(duyNhat.date)}` : ` · ${vouchers.length} phiếu`}</span></span></span>
            {duyNhat?.isAuto && <span className="ptt-auto">TỰ ĐỘNG</span>}
            <span className="ptt-m-cardacts">{renderVoucherActs(b.id, duyNhat)}</span>
          </div>
        ) : justPaid ? (
          <div className="ubc-paid">
            <span className="ubc-paid-pill draft"><span className="ubc-paid-txt">
              <span className="ubc-paid-a">Đã tạo {justPaid.amount.toLocaleString('vi-VN')}</span>
              <span className="ubc-paid-m">đang cập nhật danh sách — đừng bấm lại</span>
            </span></span>
          </div>
        ) : isEditingExp ? (
          <div className="ubc-pay">
            <input autoFocus className="ub-amt" inputMode="numeric" value={formatVN(expectedEdit!.value)}
              onChange={(e) => setExpectedEdit({ bId: b.id, value: parseVN(e.target.value) })}
              onBlur={() => { S.saveExpected(b.id, expectedEdit!.value || null); setExpectedEdit(null); }} />
            <span className="ptt-expedit-hint">dự kiến/kỳ</span>
          </div>
        ) : (
          <>
            <div className="ubc-pay">
              <><input name={`fee_amount_${b.id}`} aria-invalid={!!S.amountErrors?.[b.id]} aria-describedby={S.amountErrors?.[b.id]?`${`fee_amount_${b.id}`}-error`:undefined} style={{borderColor:S.amountErrors?.[b.id]?"hsl(var(--destructive))":undefined}} className="ub-amt" type="text" inputMode="numeric" placeholder={def ? formatVN(def * (cat!.multiPeriod ? n : 1)) : 'Số tiền'} value={formatVN(amount)} onChange={(e) => S.setAmount(b.id, parseVN(e.target.value))} /><span id={`${`fee_amount_${b.id}`}-error`} role={S.amountErrors?.[b.id]?"alert":undefined} className="text-xs text-destructive">{S.amountErrors?.[b.id]}</span></>
              <button type="button" className="ptt-exppencil" title="Số tiền dự kiến" onClick={() => setExpectedEdit({ bId: b.id, value: def ?? 0 })}><Pencil /></button>
              <UtilityBookMenu accounts={S.myBooks} valueId={S.bookSel[b.id] ?? null} defaultId={S.defaultBookFor(b.id)} onPick={(id) => S.setBook(b.id, id)} compact disabled={!canRecordPayment} />
              <button type="button" className={'ub-attach' + (S.attach[b.id] ? ' has' : '')} disabled={!canRecordPayment || !!progress || paying} onClick={() => S.onAttachClick(b.id)}>{progress ? <span className="ub-spin dark" /> : <Camera />}</button>
              <button type="button" className="ub-paybtn" disabled={!canRecordPayment || paying || !!progress} onClick={(e) => S.submitPay(b.id,e.currentTarget.closest('tr')??e.currentTarget.parentElement)}>{paying ? <span className="ub-spin" /> : <Check />}</button>
            </div>
            {cat!.multiPeriod && n > 1 && amount > 0 && <div className="ptt-total">≈ <b>{fmtFull(Math.round(amount / n))}</b>/kỳ × {n} kỳ</div>}
            {progress ? <ReceiptUploadStatus progress={progress} /> : nhac && <span className="ptt-nhac">{nhac}</span>}
          </>
        )}
      </div>
    );
  };

  const gridVisibleIds = fam === 'GRID' ? visibleIdsFor(cat!) : [];
  const gridBlds = shownBuildings.filter((b) => gridVisibleIds.includes(b.id));
  const naRows = gridBlds.filter((b) => S.paidOf(b.id)?.notApplicable);

  const historyDays = (() => {
    if (fam !== 'GRID') return [] as { date: string; sum: number; rows: { v: PeriodFeeVoucher; bld: string }[] }[];
    const map = new Map<string, { date: string; sum: number; rows: { v: PeriodFeeVoucher; bld: string }[] }>();
    for (const b of gridBlds) for (const v of S.vouchersOf(b.id)) {
      let g = map.get(v.date);
      if (!g) { g = { date: v.date, sum: 0, rows: [] }; map.set(v.date, g); }
      g.rows.push({ v, bld: b.name });
      if (v.trangThai !== 'CHUA_CHI') g.sum += v.amount;
    }
    return [...map.values()].sort((a, b) => (a.date < b.date ? 1 : -1));
  })();

  return (
    <>
      <input ref={S.fileRef} type="file" accept="image/*" hidden onChange={S.onFileChange} />
      <input ref={EN.fileRef} type="file" accept="image/*" hidden onChange={EN.onFileChange} />
      <input ref={batchFileRef} type="file" accept="image/*" hidden onChange={onBatchFile} />
      {!standalone && <div className={'sheet-scrim' + (show ? ' show' : '')} onClick={onClose} />}
      <div className={'sheet full ptt-sheet' + (show ? ' show' : '')}>
        {/* Header */}
        <div className="ptt-m-head">
          <button type="button" className="ptt-m-trigger" onClick={() => setPickerOpen(true)}>
            <span className="ptt-m-ic" style={{ background: headerCat.accent + '18', color: headerCat.accent }}><FeeIcon name={headerCat.icon} style={{ width: 18, height: 18 }} /></span>
            <span className="ptt-m-tt"><span className="ptt-m-lbl"><span className="ptt-m-lbltxt">{fam === 'over' ? 'Tổng quan kỳ' : cat!.label}</span><ChevronDown /></span><span className="ptt-m-sub">Kỳ {fmtBillingMonth(period)} · {fam === 'over' ? headerCat.sub : cat!.sub}</span></span>
          </button>
          {/* Ô chọn kỳ NGAY TRONG header sheet: .sheet.full phủ kín .tt-page nên
              header của page phía sau (và ô <input type="month"> của nó) không
              bấm tới được — thiếu ô này là mobile kẹt ở đúng 1 kỳ. */}
          {onBillingMonthChange && (
            <input
              className="ky-input"
              type="month"
              title="Kỳ đang xem"
              value={period}
              onChange={(e) => e.target.value && onBillingMonthChange(e.target.value)}
            />
          )}
          <button type="button" className="rp-x" title="Đóng" onClick={onClose}><X /></button>
        </div>

        <div className="sheet-scroll ptt-m-body">
          {/* OVERVIEW */}
          {fam === 'over' && (
            <div className="ptt-m-ov">
              <div className="ptt-m-ovtop">
                <div className="ptt-m-ovcard red"><div className="ptt-ov-lbl">Chưa đóng</div><div className="ptt-m-ovbig">{overview.dueCount}</div><div className="ptt-ov-sub">khoản{overview.draftCount > 0 ? ` · ${overview.draftCount} phiếu chưa chi` : ''}</div></div>
                <div className="ptt-m-ovcard amber"><div className="ptt-ov-lbl">Dự kiến</div><div className="ptt-m-ovmid">{fmtFull(overview.dueSum)}</div><div className="ptt-ov-sub">còn phải chi</div></div>
              </div>
              {overview.rows.map((r) => (
                <div className="ptt-m-ovrow" key={r.cat.key}>
                  <div className="ptt-m-ovrow-top">
                    <span className="ptt-ov-hm-ic" style={{ background: r.cat.accent + '18', color: r.cat.accent }}><FeeIcon name={r.cat.icon} style={{ width: 15, height: 15 }} /></span>
                    <span className="ptt-m-ovrow-lbl">{r.cat.label}{r.draftN > 0 && <span className="ptt-badge-draft">{r.draftN} chưa chi</span>}</span>
                    <span className="ptt-m-ovrow-prog">{r.paidN}/{r.total}</span>
                    {r.dueN > 0 ? <button type="button" className="ptt-go sm" onClick={() => pick(r.cat.key)}>Đóng<ArrowRight /></button> : r.allPaid ? <span className="ptt-ov-check sm"><Check /></span> : null}
                  </div>
                  {r.dueN > 0 && (
                    <>
                      <div className="ptt-m-ovrow-bar"><span className="ptt-prog-bar grow"><span className="ptt-prog-fill" style={{ width: r.pct + '%' }} /></span><span className="ptt-m-ovrow-due">{fmtFull(r.dueSum)}</span></div>
                      <div className="ptt-ov-chips wrap">{r.dueList.map((n) => <span key={n} className="ptt-chip due">{n}</span>)}</div>
                    </>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* ĐIỆN & NƯỚC */}
          {fam === 'EN' && (
            <>
              <div className="ub-filter">
                <div className="ub-segs">
                  <button type="button" className={'ub-seg' + (enType === 'all' ? ' on' : '')} onClick={() => setEnType('all')}>Tất cả</button>
                  <button type="button" className={'ub-seg' + (enType === 'electric' ? ' on' : '')} onClick={() => setEnType('electric')}><Zap />Điện</button>
                  <button type="button" className={'ub-seg' + (enType === 'water' ? ' on' : '')} onClick={() => setEnType('water')}><Droplet />Nước</button>
                </div>
                <button type="button" className={'ub-due' + (onlyDue ? ' on' : '')} onClick={() => setOnlyDue((v) => !v)}>{onlyDue ? <Check /> : <span className="ub-due-box" />}Chưa đóng</button>
              </div>
              <div className="ubc-list">
                {EN.detailsError ? <div className="c-empty" role="status">
                  Không đọc được dữ liệu điện nước.
                  <button type="button" className="ptt-btn ghost sm" onClick={() => { void EN.refetchDetails(); }}>Thử lại dữ liệu điện nước</button>
                </div> : EN.loadingAccts || EN.loadingPay || EN.detailsLoading
                  ? <LoadingState label="dữ liệu điện nước" variant="list" rows={4} /> : shownBuildings.map((b) => {
                  // Ô đã có phiếu (Đã chi HOẶC Chưa chi) không còn là việc phải đóng.
                  const done = (r: MeterRow) => !!EN.paidThisKy(r.accountId) || !!EN.pendingThisKy(r.accountId);
                  const rows = EN.metersOf(b.id).filter((r) => (enType === 'all' || r.type === enType) && !(onlyDue && done(r)));
                  if (rows.length === 0) return null;
                  const dueN = EN.metersOf(b.id).filter((r) => !done(r)).length;
                  return (
                    <div className="ubc" key={b.id}>
                      <div className="ubc-head"><span className="ubc-bld">{b.name}</span>{dueN === 0 ? <span className="ubc-badge done">Đã xong</span> : <span className="ubc-badge pending">{dueN} khoản chưa đóng</span>}</div>
                      {rows.map(renderEnRow)}
                    </div>
                  );
                })}
              </div>
            </>
          )}

          {/* GRID */}
          {fam === 'GRID' && (
            <div className="ptt-m-grid">
              <div className="ptt-gridstat" style={{ borderLeftColor: cat!.accent }}>
                <span className="ptt-gridstat-ic" style={{ background: cat!.accent + '18', color: cat!.accent }}><FeeIcon name={cat!.icon} style={{ width: 18, height: 18 }} /></span>
                <div className="ptt-gridstat-h"><div className="ptt-gridstat-title">{cat!.label}</div><div className="ptt-gridstat-sub">kỳ {fmtBillingMonth(period)}</div></div>
              </div>
              {cat!.restricted && <div className="ptt-note warn"><Lock /><span>Hạng mục hạn chế — chỉ người có quyền thấy phiếu.</span></div>}
              {cat!.elevatorGated && <div className="ptt-note info"><Info /><span>Hiện {gridVisibleIds.length} tòa có thang máy (gồm tòa có phiếu kỳ này).</span></div>}
              <div className="ptt-m-gridtabs">
                <button type="button" className={'ub-seg' + (gridTab === 'pay' ? ' on' : '')} onClick={() => setGridTab('pay')}>Đóng tiền</button>
                <button type="button" className={'ub-seg' + (gridTab === 'history' ? ' on' : '')} onClick={() => setGridTab('history')}><History />Lịch sử</button>
                {gridTab === 'pay' && <button type="button" className={'ub-due' + (onlyDue ? ' on' : '')} onClick={() => setOnlyDue((v) => !v)}>{onlyDue ? <Check /> : <span className="ub-due-box" />}Chưa đóng</button>}
              </div>

              {gridTab === 'pay' && (
                <div className="ubc-list">
                  {feeAccounts.isError || S.detailsError ? <div className="c-empty" role="status">
                    Không đọc được dữ liệu phí.
                    <button type="button" className="ptt-btn ghost sm" onClick={() => {
                      void feeAccounts.refetch(); void S.refetchDetails();
                    }}>Thử lại dữ liệu phí</button>
                  </div> : feeAccounts.isLoading || S.detailsLoading || feeStatus.isLoading
                    ? <LoadingState label="dữ liệu phí" variant="list" rows={4} /> : <>
                  {gridBlds.map(renderGridCard)}
                  {naRows.length > 0 && (
                    <div className="ptt-nagroup">
                      <button type="button" className="ptt-nagroup-head" onClick={() => setNaOpen((v) => !v)}><Ban /> Không áp dụng ({naRows.length}) <ChevronDown className={naOpen ? 'up' : ''} /></button>
                      {naOpen && naRows.map((b) => (
                        <div className="ptt-narow" key={b.id}>
                          <span className="ud-bldcode">{b.name}</span>
                          <button type="button" className="ptt-btn ghost sm" onClick={() => S.setNotApplicable(b.id, false)}>Bật lại</button>
                        </div>
                      ))}
                    </div>
                  )}
                  </>}
                </div>
              )}

              {gridTab === 'history' && (
                <div className="ptt-m-hist">
                  {historyDays.length === 0 ? <div className="c-empty"><div className="e-ic">🧾</div><p>Kỳ này chưa có phiếu.</p></div> : historyDays.map((d) => (
                    <div className="ptt-m-histday" key={d.date}>
                      <div className="ptt-m-histhead"><span>{fmtDate(d.date)}</span><span className="ptt-m-histsum">{fmtFull(d.sum)}</span></div>
                      {d.rows.map(({ v, bld }) => (
                        <div className="ptt-m-histrow" key={v.id}>
                          <span className="ud-bldcode">{bld}</span>
                          {v.trangThai === 'CHUA_CHI' ? <span className="ptt-badge-draft">Chưa chi</span> : v.isAuto ? <span className="ptt-auto">TỰ ĐỘNG</span> : null}
                          <UtilityReceiptThumb attachments={v.attachments} onView={onView} size="sm" />
                          <MoPhieu voucherId={v.id} className="ptt-m-histamt ud-mono ptt-mophieu">{fmtFull(v.amount)}</MoPhieu>
                        </div>
                      ))}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {fam === 'CONTRACT_SETTLEMENT' && (
            <div className="ptt-note info mx" style={{ marginTop: 12 }}>
              <Info />
              <span>
                <b>Hợp đồng &amp; quyết toán</b> (hoa hồng, hoàn khách thanh lý, thưởng Sale) chỉ
                làm trên màn hình máy tính. Mở trang Thanh toán bằng máy tính để rà soát và chi.
              </span>
            </div>
          )}
          {fam === 'DEPOSIT_LEDGER' && <DepositLedgerSection period={period} />}
          {fam === 'MAINTENANCE_BATCH' && (
            <div className="ptt-m-batch">
              <button type="button" className={'ptt-batch-create wide' + (createOpen ? ' on' : '')} disabled={!canRecordPayment} onClick={() => { setCreateOpen((v) => !v); if (!createOpen && batchLines.length === 0) addLine(); }}><Plus />Tạo phiếu tổng mới</button>

              {createOpen && otherPeriod && (
                <div className="ptt-note info">
                  <span>Ảnh phiếu tổng thuộc bản nháp kỳ {otherPeriod}. </span>
                  {onBillingMonthChange && <button type="button" className="underline" onClick={() => onBillingMonthChange(otherPeriod)}>Quay lại kỳ {otherPeriod}</button>}
                </div>
              )}
              {createOpen && !otherPeriod && (
                <div className="ptt-batch-form m">
                  <label className="ptt-field"><span className="ptt-field-lbl">Nhà cung cấp</span><input className="ptt-field-in" value={payer} placeholder="Tên NCC" onChange={(e) => setPayer(e.target.value)} /></label>
                  <div className="ptt-edit-row">
                    <label className="ptt-field"><span className="ptt-field-lbl">Ngày phiếu</span><input type="date" name="batchDate" aria-invalid={!!batchErrors.batchDate} aria-describedby="batchDate-error" className="ptt-field-in aria-[invalid=true]:border-destructive" value={batchDate} onChange={(e) => setBatchDate(e.target.value)} /></label>
                    <label className="ptt-field"><span className="ptt-field-lbl">Sổ quỹ</span><UtilityBookMenu accounts={S.myBooks} valueId={batchBook} defaultId={S.defaultBookId} onPick={setBatchBook} compact /></label>
                  </div>
                  <div className="ptt-batch-lines">
                    {batchLines.map((ln, i) => (
                      <div className="ptt-batch-line" key={i}>
                        <select name={`batchLines.${i}.buildingId`} aria-invalid={!!batchErrors[`batchLines.${i}.buildingId`]} aria-describedby={`batchLines.${i}.buildingId-error`} className="ptt-batch-bld aria-[invalid=true]:border-destructive" value={ln.buildingId} onChange={(e) => setLine(i, { buildingId: e.target.value })}>
                          {buildings.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                        </select>
                        <select className="ptt-batch-sub" value={ln.subtype} onChange={(e) => setLine(i, { subtype: e.target.value as 'ml' | 'mg' })}><option value="ml">ML</option><option value="mg">MG</option></select>
                        <input name={`batchLines.${i}.amount`} aria-invalid={!!batchErrors[`batchLines.${i}.amount`]} aria-describedby={`batchLines.${i}.amount-error`} className="ptt-batch-amt mono aria-[invalid=true]:border-destructive" inputMode="numeric" placeholder="Tiền" value={formatVN(ln.amount)} onChange={(e) => setLine(i, { amount: parseVN(e.target.value) })} />
                        <button type="button" className="ptt-batch-rm" onClick={() => rmLine(i)}><Trash2 /></button>
                      </div>
                    ))}
                    <button type="button" className="ptt-batch-addline" onClick={addLine}><Plus />Thêm dòng</button>
                  </div>
                  <div className="ptt-batch-attrow">
                    <UtilityReceiptThumb attachments={batchAtts} onView={onView} size="md" />
                    <button type="button" className="ptt-edit-addimg" disabled={!!batchProgress || createBatch.isPending} onClick={pickBatchFile}>
                      {batchProgress ? <span className="ub-spin dark" /> : <Camera />}
                      {batchProgress ? <ReceiptUploadStatus progress={batchProgress} /> : batchAtts.length > 0 ? `${batchAtts.length} ảnh` : 'Ảnh phiếu tổng'}
                    </button>
                    {!batchProgress && nhacChuaChi(batchAtts.length > 0, !!(batchBook ?? S.defaultBookId)) && <span className="ptt-nhac">{nhacChuaChi(batchAtts.length > 0, !!(batchBook ?? S.defaultBookId))}</span>}
                  </div>
                  <div className="ptt-batch-foot">
                    <span className="ptt-batch-totallbl">Tổng</span>
                    <span className="ptt-batch-total">{fmtFull(batchTotal)}</span>
                    <button type="button" className="ptt-btn ghost sm" disabled={createBatch.isPending} onClick={() => { setCreateOpen(false); if (!batchLocked) resetBatchImages(); }}>Hủy</button>
                    <button type="button" className="ptt-btn go sm" disabled={createBatch.isPending || batchLocked || !!batchProgress} onClick={saveBatch}>{createBatch.isPending ? <span className="ub-spin" /> : <Check />}Lưu</button>
                  </div>
                </div>
              )}

              {maintenance.groups.map((bt) => (
                <div className="ptt-m-batchgroup" key={bt.batchId}>
                  <div className="ptt-m-batchhead"><span className="ptt-batch-gic"><FeeIcon name="wrench" style={{ width: 15, height: 15 }} /></span><div className="ptt-batch-gh"><div className="ptt-batch-gtitle">{bt.payerName ?? 'Phiếu tổng'}</div><div className="ptt-batch-gmeta">{bt.lines.length} tòa{bt.pendingTotal > 0 ? ` · chưa chi ${fmtFull(bt.pendingTotal)}` : ''}</div></div><span className="ptt-batch-gtotal">{fmtFull(bt.total)}</span></div>
                  {bt.lines.map((ln) => (
                    <div className="ptt-m-batchrow" key={ln.voucherId}><span className="ud-bldcode">{ln.buildingName}</span><span className={'ptt-mchip ' + ln.subtype}>{mText(ln.subtype)}</span>{ln.pending && <span className="ptt-badge-draft">Chưa chi</span>}<MoPhieu voucherId={ln.voucherId} className="ptt-m-batchamt ud-mono ptt-mophieu">{fmtFull(ln.amount)}</MoPhieu><NutPhieuPhi voucherId={ln.voucherId} trangThai={ln.pending ? 'CHUA_CHI' : 'DA_CHI'} hoi={nutBaoTri} hop={hop} /></div>
                  ))}
                </div>
              ))}
              {maintenance.standalone.length > 0 && (
                <div className="ptt-m-batchgroup">
                  <div className="ptt-batch-sohead"><span className="ptt-batch-sotitle">Phiếu lẻ (chưa gộp)</span></div>
                  {maintenance.standalone.map((r) => (
                    <div className="ptt-m-batchrow" key={r.voucherId}><span className="ud-bldcode">{r.buildingName}</span><span className={'ptt-mchip ' + r.subtype}>{mText(r.subtype)}</span>{r.pending && <span className="ptt-badge-draft">Chưa chi</span>}<MoPhieu voucherId={r.voucherId} className="ptt-m-batchamt ud-mono ptt-mophieu">{fmtFull(r.amount)}</MoPhieu><NutPhieuPhi voucherId={r.voucherId} trangThai={r.pending ? 'CHUA_CHI' : 'DA_CHI'} hoi={nutBaoTri} hop={hop} /></div>
                  ))}
                </div>
              )}
              {maintenance.groups.length === 0 && maintenance.standalone.length === 0 && !createOpen && <div className="c-empty"><div className="e-ic">🔧</div><p>Kỳ này chưa có phiếu bảo trì.</p></div>}
            </div>
          )}

          <div className="rp-foot"><button type="button" className="rp-close" onClick={() => setPickerOpen(true)}><LayoutGrid style={{ width: 16, height: 16 }} />Đổi loại phí</button></div>
        </div>

        {/* Category picker */}
        <div className={'ptt-picker-scrim' + (pickerOpen ? ' show' : '')} onClick={() => setPickerOpen(false)} />
        <div className={'ptt-picker' + (pickerOpen ? ' show' : '')}>
          <div className="ptt-picker-grip" />
          <div className="ptt-picker-head"><span>Chọn loại phí</span><button type="button" className="rp-x" onClick={() => setPickerOpen(false)}><X /></button></div>
          <div className="ptt-picker-list">
            <button type="button" className={'ptt-menu-item ov' + (fam === 'over' ? ' on' : '')} onClick={() => pick('overview')}><span className="ptt-menu-ic ov"><FeeIcon name="overview" style={{ width: 15, height: 15 }} /></span><span className="ptt-menu-lbl grow">Tổng quan kỳ</span>{fam === 'over' && <Check className="ptt-menu-check" />}</button>
            {menuGroups.map((g) => (
              <div key={g}>
                <div className="ptt-menu-group">{g}</div>
                {menuCats.filter((c) => c.group === g).map((c) => {
                  const active = c.key === category; const due = dueCountFor(c);
                  return (
                    <button key={c.key} type="button" className={'ptt-menu-item' + (active ? ' on' : '')} onClick={() => pick(c.key)}>
                      <span className="ptt-menu-ic" style={{ background: active ? '#1b1813' : c.accent + '18', color: active ? '#fff' : c.accent }}><FeeIcon name={c.icon} style={{ width: 15, height: 15 }} /></span>
                      <span className="ptt-menu-lbl grow">{c.label}</span>
                      {due > 0 && c.family !== 'MAINTENANCE_BATCH' && !LEDGER_FAMILIES.has(c.family) && <span className="ptt-badge">{due}</span>}
                      {active && <Check className="ptt-menu-check" />}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Modals dùng chung */}
      {/* 31/08 (P3-02): modal wiring trùng với Panel gom về PeriodFeeSharedModals
          — instance CỦA RIÊNG bề mặt này. */}
      <PeriodFeeSharedModals
        S={S} hop={hop} isAdmin={isAdmin}
        cat={cat} buildings={buildings}
        vlistFor={vlistFor} setVlistFor={setVlistFor}
        onView={onView}
      />
      {hop.hop}
      {/* 2 nguồn ảnh (GRID viewer + EN receiptView) — chọn theo nguồn ĐANG MỞ
          (index != null), tránh dính ảnh cũ của nguồn kia sau khi đóng. */}
      <AttachmentLightbox
        attachments={viewer.index != null ? viewer.attachments : EN.receiptView.attachments}
        index={viewer.index ?? EN.receiptView.index}
        onIndexChange={(i) => {
          if (viewer.index != null) setViewer((v) => ({ ...v, index: i }));
          else EN.setReceiptIndex(i);
        }}
      />
    </>
  );
}

export default PeriodFeeSheet;
