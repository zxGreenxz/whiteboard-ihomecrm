import { useContractDebts } from '@/hooks/useContractDebts';
import { matchesIncoming } from '@/lib/contractCollection';
import { clearCollection, collectionTarget, type TransferDraft } from '@/lib/bank-reconcile/transfer';
import { importInBackground } from '@/lib/chunkReload';
import { useReconcile } from '@/lib/bank-reconcile/context';
import { lazy, Suspense } from 'react';
import { ReconcileBoundary } from '@/components/bank-reconcile/ReconcileBoundary';
import { useLocation } from 'react-router-dom';
import { QueryRegion, refetchStartedSources } from '@/components/errors/QueryRegion';
import { LoadingState, SkeletonBar } from '@/components/loading/LoadingState';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { ArrowLeft, ArrowLeftRight, HandCoins, History, Plug, Repeat } from 'lucide-react';
import { deferDialog } from '@/lib/deferDialog';
import './thu-tien.css';
import { useThuTienBuildings } from '@/hooks/useThuTienBuildings';
import { useThuTienInvoices } from '@/hooks/useCollectionReport';
import { useMyPermissions } from '@/hooks/useMyPermissions';
import { canUse } from '@/lib/permissionPages';
import {
  collectStatus,
  collectionOffsets,
  fmtFull,
  currentMonthVN,
  paidAsOf,
  paymentsInRange,
  remainingAsOf,
  remainingOf,
  fmtShort,
  todayISO,
} from '@/lib/collect';
import type { InvoiceWithRelations } from '@/types/invoice';

import { BuildingPills } from '@/components/thu-tien/BuildingPills';
import { CollectSummaryBar } from '@/components/thu-tien/CollectSummaryBar';
import { TimeFilter, type TimeFilterValue } from '@/components/thu-tien/TimeFilter';
import { DatePanel, type CollectDateRange } from '@/components/thu-tien/DatePanel';
import { StatusFilter, type StatusFilterValue } from '@/components/thu-tien/StatusFilter';
import { RoomCellGrid } from '@/components/thu-tien/RoomCellGrid';
import { CollectDrawer } from '@/components/thu-tien/CollectDrawer';
import { CollectionReport } from '@/components/thu-tien/CollectionReport';
import { HandoverSheet } from '@/components/thu-tien/HandoverSheet';
import { ManagePanel } from '@/components/thu-tien/ManagePanel';
import { RoomLifecycleSheet } from '@/components/thu-tien/room-lifecycle/RoomLifecycleSheet';
import { useCashHandoverList } from '@/hooks/useCashHandovers';
import { useInvoiceCollectors } from '@/hooks/useInvoiceCollectors';
import { usePersistedState } from '@/hooks/usePersistedState';
import { useOpenedOnce } from '@/lib/openedWith';
import InvoiceRoundingReportButton from '@/components/invoices/InvoiceRoundingReportButton';

// Kỳ mặc định GHIM giờ Việt Nam (audit 31/08 P2-04) — cùng key kỳ với
// /thanh-toan nên hai trang phải cùng một cách tính.
const currentMonth = currentMonthVN;

const IncomingDraft = lazy(() => importInBackground(() => import('@/components/bank-reconcile/IncomingDraft')));
const ChuyenTienDialog = deferDialog(() => import('@/components/cashbooks/ChuyenTienDialog'));

const ThuTien = () => {
  const scope = useReconcile();
  const location = useLocation();
  const target = collectionTarget(location.state?.transfer, true);
  const [waiting, setWaiting] = useState<TransferDraft>();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const buildingsQuery = useThuTienBuildings();
  const { data: buildings = [] } = buildingsQuery;
  const { data: perms } = useMyPermissions();
  // Quyền chi tiết trang Thu tiền (fallback legacy: invoices.record_payment)
  const canRecordPayment = canUse(perms, 'thu_tien', 'collect');
  const canTransfer = canUse(perms, 'income_expenses', 'view');
  const canViewReport = canUse(perms, 'thu_tien', 'report');
  // Báo cáo Chu kỳ Thu → Bàn giao (self-view; quản lý xem của mình).
  const canCycleReport = canUse(perms, 'reports_finance', 'collection_cycle');

  // Bộ lọc giữ qua F5 trong cùng tab (sessionStorage); effect auto-chọn toà đầu
  // tiên bên dưới chỉ chạy khi buildingId rỗng nên không đè giá trị khôi phục.
  const [buildingId, setBuildingId] = usePersistedState('flt:thu-tien:buildingId', '');
  const [billingMonth, setBillingMonth] = usePersistedState('flt:thu-tien:month', currentMonth);
  const [timeFilter, setTimeFilter] = usePersistedState<TimeFilterValue>('flt:thu-tien:time', 'today');
  const [dateMode, setDateMode] = usePersistedState<'single' | 'range'>('flt:thu-tien:dateMode', 'single');
  const [dateRange, setDateRange] = usePersistedState<CollectDateRange>('flt:thu-tien:dateRange', () => ({ start: todayISO(), end: todayISO() }));
  const [statusFilter, setStatusFilter] = usePersistedState<StatusFilterValue>('flt:thu-tien:status', 'all');

  // Sheet/dialog/report: giữ DOM + toggle .show để chạy animation translateY.
  // Bảng chính mở trang này từ một món nợ thì hiện luôn hoá đơn đó.
  const openedId = useOpenedOnce('flt:thu-tien:invoice');
  const [drawer, setDrawer] = useState<{ id: string | null; mode: 'view' | 'keypad'; show: boolean; initial?: TransferDraft }>(
    { id: openedId, mode: 'view', show: openedId !== null });
  const [report, setReport] = useState<{ mounted: boolean; show: boolean }>({ mounted: false, show: false });
  const [handover, setHandover] = useState<{ mounted: boolean; show: boolean }>({ mounted: false, show: false });
  const [transferOpen, setTransferOpen] = useState(false);
  // Chu trình phòng (Plan 2 Task 7 Step 4) — panel đọc-only, không vào registry.
  const [lifecycle, setLifecycle] = useState<{ mounted: boolean; show: boolean }>({ mounted: false, show: false });
  const { actionCount: handoverActionCount } = useCashHandoverList();

  useEffect(() => {
    if (buildingsQuery.data && !buildings.some(building => building.id === buildingId)) {
      setBuildingId(buildings[0]?.id ?? '');
    }
  }, [buildings, buildingId, buildingsQuery.data]);

  // 1 query cả kỳ (mọi toà) dùng chung với ManagePanel/CollectionReport;
  // slice theo toà đang chọn ở client → đổi tab toà không refetch.
  const invoicesQuery = useThuTienInvoices(billingMonth);
  const { data: monthInvoices, isLoading } = invoicesQuery;
  const allRooms = useMemo(
    () => buildingId && buildings.some(building => building.id === buildingId)
      ? (monthInvoices ?? []).filter((i) => i.building_id === buildingId) : [],
    [monthInvoices, buildingId, buildings],
  );
  const debts = useContractDebts(allRooms[0]?.organization_id, allRooms.map(i => i.contract_id));
  const readingDebts = debts.loading || debts.refreshing;
  const debtReadFailed = debts.failed || debts.refreshFailed;
  // Ai thu bao nhiêu (creator_name phiếu thu theo payment) cho ô phòng + drawer.
  // Đọc cả kỳ, song song với hoá đơn (không chờ mã hoá đơn); map tra theo id nên
  // thừa entry vô hại, đổi tab toà = 0 refetch. Kỳ không có hoá đơn thì không bắt buộc.
  const collectorsQuery = useInvoiceCollectors(billingMonth);
  const { data: collectorsMap = {} } = collectorsQuery;
  const requiredQueries = [buildingsQuery, invoicesQuery, ...(monthInvoices?.length ? [collectorsQuery] : [])];
  const sourcesVerified = requiredQueries.every(query => !query.isError && query.data !== undefined);
  const collectorNames = useMemo(() => {
    const out: Record<string, string[]> = {};
    for (const [id, entries] of Object.entries(collectorsMap)) {
      out[id] = entries.map((e) => e.creator_name ?? '');
    }
    return out;
  }, [collectorsMap]);

  // hermes-parity:begin thu-tien-collection — Hermes chép vùng này (public.thu_tien_collection_v1)
  const [lo, hi] = useMemo<[string, string]>(() => {
    if (timeFilter === 'today') return [todayISO(), todayISO()];
    if (timeFilter === 'date') {
      const { start, end } = dateRange;
      return start <= end ? [start, end] : [end, start];
    }
    return ['', ''];
  }, [timeFilter, dateRange]);

  const isPaid = (inv: InvoiceWithRelations) => collectStatus(inv) === 'paid';
  // "Đã thu" của ngày/khoảng đang xem: có phiếu thu trong phạm vi (đủ hoặc 1 phần).
  const collectedInScope = (inv: InvoiceWithRelations) => paymentsInRange(inv, lo, hi).has;
  // "Chưa thu" (backlog) của ngày đang xem: hôm nay = còn nợ hiện tại (dồn mọi ngày);
  // ngày quá khứ = còn nợ tính đến hết ngày đó (snapshot từ lịch sử phiếu thu).
  const owesInScope = (inv: InvoiceWithRelations) =>
    timeFilter === 'today' ? !isPaid(inv) : !paidAsOf(inv, hi);
  // Danh sách của 1 ngày = phòng có thu trong ngày ∪ phòng còn phải thu của ngày đó.
  const timeMatch = (inv: InvoiceWithRelations) =>
    timeFilter === 'all' ? true : collectedInScope(inv) || owesInScope(inv);
  const statusMatch = (inv: InvoiceWithRelations) => {
    if (statusFilter === 'all') return true;
    if (timeFilter === 'all') return statusFilter === 'paid' ? isPaid(inv) : !isPaid(inv);
    // Theo ngày: thu 1 phần trong ngày vẫn xếp về "Đã thu" của ngày đó (ô vàng Thu thêm).
    return statusFilter === 'paid'
      ? collectedInScope(inv)
      : owesInScope(inv) && !collectedInScope(inv);
  };

  // Sort theo tên phòng (numeric: 205 < 209 < 302…) — query trả theo ngày
  // tạo hoá đơn nên không sort thì lưới ô phòng lộn xộn.
  const list = useMemo(
    () =>
      allRooms
        .filter((i) => timeMatch(i) && statusMatch(i))
        .sort((a, b) =>
          (a.room?.name ?? '').localeCompare(b.room?.name ?? '', 'vi', { numeric: true }),
        ),
    [allRooms, timeFilter, lo, hi, statusFilter],
  );

  // Thanh tổng theo phạm vi thời gian (không phụ thuộc tab Đã thu/Chưa thu):
  // cả kỳ = lũy kế paid_amount; theo ngày = tiền thu TRONG ngày + backlog của ngày đó.
  const summary = useMemo(() => {
    let collectedSum = 0, remainingSum = 0, paidRooms = 0, dueRooms = 0;
    for (const inv of allRooms) {
      if (timeFilter === 'all') {
        collectedSum += inv.paid_amount ?? 0;
        if (isPaid(inv)) paidRooms += 1;
        else {
          dueRooms += 1;
          remainingSum += Math.max(0, remainingOf(inv));
        }
      } else {
        const { sum, has } = paymentsInRange(inv, lo, hi);
        collectedSum += sum;
        if (has) paidRooms += 1;
        else if (owesInScope(inv)) {
          dueRooms += 1;
          remainingSum +=
            timeFilter === 'today' ? Math.max(0, remainingOf(inv)) : remainingAsOf(inv, hi);
        }
      }
    }
    return { collectedSum, remainingSum, paidRooms, dueRooms };
  }, [allRooms, timeFilter, lo, hi]);
  // hermes-parity:end thu-tien-collection

  const offsets = useMemo(() => collectionOffsets(allRooms, lo, hi), [allRooms, lo, hi]);

  // Các nhóm theo ngày loại trừ nhau. Hiện riêng phần còn lại của nhóm đã thu
  // để không gọi "thu xong" khi phòng mới nộp một phần.
  const partialBalance = useMemo(() => {
    if (timeFilter === 'all') return 0;
    return allRooms.reduce((sum, invoice) => {
      if (!paymentsInRange(invoice, lo, hi).has) return sum;
      return sum + (timeFilter === 'today'
        ? (collectStatus(invoice) === 'paid' ? 0 : Math.max(0, remainingOf(invoice)))
        : remainingAsOf(invoice, hi));
    }, 0);
  }, [allRooms, timeFilter, lo, hi]);

  const timeCounts = useMemo(() => {
    const today = todayISO();
    return {
      all: allRooms.length,
      // Việc của hôm nay = đã thu hôm nay ∪ còn phải thu.
      today: allRooms.filter((i) => paymentsInRange(i, today, today).has || !isPaid(i)).length,
      // Hiện trong DatePanel: "Thu được … · n phòng" → số phòng CÓ thu trong khoảng.
      date: allRooms.filter((i) => paymentsInRange(i, lo || today, hi || today).has).length,
    };
  }, [allRooms, lo, hi]);
  const statusCounts = useMemo(() => {
    const base = allRooms.filter(timeMatch);
    if (timeFilter === 'all') {
      return {
        all: base.length,
        paid: base.filter(isPaid).length,
        unpaid: base.filter((i) => !isPaid(i)).length,
      };
    }
    const paid = base.filter(collectedInScope).length;
    return { all: base.length, paid, unpaid: base.length - paid };
  }, [allRooms, timeFilter, lo, hi]);

  const dateRangeSum = useMemo(
    () => allRooms.reduce((s, i) => s + paymentsInRange(i, lo || todayISO(), hi || todayISO()).sum, 0),
    [allRooms, lo, hi],
  );

  // Chỉ so nợ khi nhận bàn giao. Sau đó cập nhật hóa đơn như mở từ ô phòng.
  useEffect(() => {
    if (!waiting || !monthInvoices || !buildingsQuery.data || invoicesQuery.isFetching ||
      buildingsQuery.isFetching || invoicesQuery.isError || buildingsQuery.isError) return;
    const inv = allRooms.find(i => i.id === waiting.invoiceId && i.organization_id === waiting.org);
    if (inv?.contract_id && readingDebts) return;
    setWaiting(undefined);
    if (!inv || scope?.org !== waiting.org || scope.actor !== waiting.actor) {
      toast.error('Không tìm thấy hóa đơn trong nhà và kỳ đã chọn.');
      return;
    }
    const plan = inv.contract_id ? debts.rows?.filter(row => row.contract_id === inv.contract_id) : undefined;
    const same = (!inv.contract_id || !debtReadFailed) && matchesIncoming(plan, inv.id, remainingOf(inv), waiting.amount) &&
      (inv.paid_amount ?? 0) === waiting.paid;
    if (!same) toast.info('Số còn nợ vừa thay đổi, chưa điền sẵn. Hãy kiểm tra rồi thu.');
    setDrawer({ id: inv.id, mode: 'view', show: true, initial: same ? waiting : undefined });
  }, [waiting, allRooms, scope, monthInvoices, buildingsQuery.data, buildingsQuery.isFetching,
    buildingsQuery.isError, invoicesQuery.isError, invoicesQuery.isFetching, readingDebts, debtReadFailed, debts.rows]);
  const initial = drawer.initial;
  const openInvoice = drawer.id && (!initial || (scope?.org === initial.org && scope.actor === initial.actor))
    ? allRooms.find(i => i.id === drawer.id && (!initial || i.organization_id === initial.org)) ?? null : null;
  const idx = drawer.id ? list.findIndex((i) => i.id === drawer.id) : -1;
  const prev = idx > 0 ? list[idx - 1] : null;
  const next = idx >= 0 && idx < list.length - 1 ? list[idx + 1] : null;

  // ── Open/close helpers (mount → rAF set .show; close → bỏ .show rồi unmount) ──
  // Handler ô phòng bọc useCallback: RoomCell đã memo — arrow mới mỗi render sẽ
  // vô hiệu memo, mở/đóng drawer lại re-render cả lưới 50–300 ô.
  // Lựa chọn trực tiếp có ưu tiên cả khi đang kiểm quyền lẫn khi chờ danh sách.
  const nonce = target?.nonce;
  const cancelTransfer = useCallback(() => {
    if (nonce) clearCollection(nonce);
    setWaiting(undefined);
  }, [nonce]);
  const pickMonth = (month: string) => { cancelTransfer(); setBillingMonth(month); };
  const pickBuilding = (id: string) => { cancelTransfer(); setBuildingId(id); };
  const openRoom = useCallback((inv: InvoiceWithRelations, mode: 'view' | 'keypad') => {
    cancelTransfer();
    setDrawer({ id: inv.id, mode, show: false });
    requestAnimationFrame(() => setDrawer((d) => ({ ...d, show: true })));
  }, [cancelTransfer]);
  const openCellView = useCallback((inv: InvoiceWithRelations) => openRoom(inv, 'view'), [openRoom]);
  const openCellKeypad = useCallback((inv: InvoiceWithRelations) => openRoom(inv, 'keypad'), [openRoom]);
  const closeDrawer = () => {
    setDrawer((d) => ({ ...d, show: false }));
    window.setTimeout(() => setDrawer((d) => ({ ...d, id: null })), 320);
  };
  const openReport = () => {
    if (!canViewReport) return;
    setReport({ mounted: true, show: false });
    requestAnimationFrame(() => setReport({ mounted: true, show: true }));
  };
  const closeReport = () => {
    setReport((r) => ({ ...r, show: false }));
    window.setTimeout(() => setReport({ mounted: false, show: false }), 320);
  };
  // useCallback: được dùng làm dep của effect deep-link bên dưới — arrow mới mỗi
  // render sẽ bắt effect chạy lại liên tục.
  const openHandover = useCallback(() => {
    setHandover({ mounted: true, show: false });
    requestAnimationFrame(() => setHandover({ mounted: true, show: true }));
  }, []);
  const closeHandover = () => {
    setHandover((h) => ({ ...h, show: false }));
    window.setTimeout(() => setHandover({ mounted: false, show: false }), 320);
  };

  // ── Deep-link `/thu-tien?handover=<uuid>` ────────────────────────────────
  // Thông báo "Bàn giao tiền mặt chờ bạn xác nhận" (E5). HandoverSheet chỉ nhận
  // {show, onClose} — không có prop id — nên deep-link mở đúng bảng bàn giao,
  // phiếu cần xác nhận nằm ngay trong danh sách chờ của bảng đó.
  // BẮT BUỘC gọi openHandover(): sheet chạy animation 2 pha (mount → rAF bật
  // .show); setHandover({mounted:true,show:true}) thẳng là mất hiệu ứng trượt.
  const handledHandoverRef = useRef<string | null>(null);
  useEffect(() => {
    const handoverId = searchParams.get('handover');
    if (!handoverId) {
      handledHandoverRef.current = null;
      return;
    }
    // Chưa biết quyền (perms đang tải) thì CHƯA kết luận — giữ param, effect
    // chạy lại khi có dữ liệu, tránh báo "không có quyền" oan.
    if (!perms) return;
    if (handledHandoverRef.current === handoverId) return;
    handledHandoverRef.current = handoverId;

    // Cùng cổng quyền với nút mở bảng bàn giao trên thanh tiêu đề.
    if (canRecordPayment) openHandover();
    else toast.info('Bạn không có quyền mở bảng bàn giao tiền mặt.');

    const next = new URLSearchParams(searchParams);
    next.delete('handover');
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams, perms, canRecordPayment, openHandover]);
  // "Đóng tiền" giờ là page riêng /thanh-toan (không còn overlay tại chỗ).
  const openUtility = () => navigate('/thanh-toan');

  // Cùng khuôn mount → rAF hai pha của report/handover — bỏ pha rAF là mất animation.
  const openLifecycle = () => {
    setLifecycle({ mounted: true, show: false });
    requestAnimationFrame(() => setLifecycle({ mounted: true, show: true }));
  };
  const closeLifecycle = () => {
    setLifecycle((s) => ({ ...s, show: false }));
    window.setTimeout(() => setLifecycle({ mounted: false, show: false }), 320);
  };

  const emptyIcon = timeFilter === 'date' || partialBalance > 0 || statusFilter === 'paid' || allRooms.length === 0 ? '🔍' : '🎉';
  const emptyMessage =
    allRooms.length === 0
      ? 'Không có hoá đơn nào trong kỳ này.'
      : statusFilter === 'paid'
        ? timeFilter === 'today'
          ? 'Chưa thu phòng nào hôm nay.'
          : timeFilter === 'date'
            ? 'Không có phiếu thu còn hiệu lực trong khoảng đã chọn.'
            : 'Chưa thu phòng nào trong kỳ này.'
        : partialBalance > 0
          ? 'Còn phòng thu một phần. Chọn Đã thu để xem số còn lại.'
          : timeFilter === 'date'
            ? 'Không có hóa đơn khớp bộ lọc trong khoảng đã chọn.'
            : 'Đã thu xong toàn bộ tòa này!';

  const buildingOpts = buildings.map((b) => ({ id: b.id, name: b.name }));

  // Lúc chờ dữ liệu (chủ chốt 02/10/2026): khung (dải tổng, bộ lọc, nút) hiện ngay với vạch
  // xám thay số — không in 0 khi chưa đủ nguồn; chỗ ô phòng là thẻ xám. Lỗi vẫn do
  // QueryRegion thay cả vùng bằng thẻ "Chưa tải được … / Tải lại" như cũ.
  const choToaNha = (
    <div className="bld-row" role="status">
      <span className="sr-only">Đang tải danh sách tòa nhà…</span>
      <span className="ld-appear flex gap-2" aria-hidden="true">
        {[0, 1, 2, 3].map((i) => <SkeletonBar key={i} className="h-[34px] w-[72px] shrink-0 rounded-full" />)}
      </span>
    </div>
  );
  const choSoLieu = (
    <>
      <CollectSummaryBar loading collectedSum={0} paidRooms={0} remainingSum={0} dueRooms={0} onOpenReport={openReport} />
      <TimeFilter value={timeFilter} counts={timeCounts} onChange={setTimeFilter} loading />
      <InvoiceRoundingReportButton billingMonth={billingMonth} buildingId={buildingId} className="mb-3 w-full" />
      {timeFilter === 'date' && (
        <DatePanel
          mode={dateMode}
          onModeChange={setDateMode}
          value={dateRange}
          onChange={setDateRange}
          resultText={<SkeletonBar className="inline-block h-3 align-middle" style={{ width: '9rem' }} />}
        />
      )}
      <StatusFilter value={statusFilter} counts={statusCounts} onChange={setStatusFilter} loading />
      <LoadingState
        label="số liệu thu tiền và người thu"
        variant="cards"
        rows={6}
        onRetry={() => refetchStartedSources(requiredQueries)}
      />
    </>
  );

  return (
    <div className="tt-stage">
      {target && !waiting && !drawer.id && scope?.org === target.org && scope.actor === target.actor &&
        <ReconcileBoundary><Suspense fallback={null}><IncomingDraft target={target} open={(month, building, draft) => {
          setBillingMonth(month);
          setBuildingId(building);
          setWaiting(draft);
        }} /></Suspense></ReconcileBoundary>}
      {/* Desktop ≥1024px: cột trái 75% là panel quản lý/báo cáo; CSS ẩn trên mobile.
          Nút "Điện nước" điều hướng sang page /thanh-toan. Dùng chung billingMonth
          qua sessionStorage nên đi qua lại giữ nguyên kỳ đang xem. */}
      {/* Lúc chờ: khối xám nằm trong khung .tt-manage (ẩn dưới 1024px như panel thật) để
          khung điện thoại không bị đẩy — chủ chốt 02/10/2026. */}
      <QueryRegion
        label="danh sách tòa nhà"
        queries={[buildingsQuery]}
        loading={
          <div className="tt-manage">
            <div style={{ padding: '22px 28px 0' }}>
              <LoadingState label="danh sách tòa nhà" variant="cards" rows={3} onRetry={() => { void buildingsQuery.refetch(); }} />
            </div>
          </div>
        }
      >
      <ManagePanel
        buildings={buildingOpts}
        billingMonth={billingMonth}
        onBillingMonthChange={pickMonth}
        phoneBuildingId={buildingId}
        onPickBuilding={pickBuilding}
        onBack={() => navigate(-1)}
        onOpenUtility={openUtility}
        canRecordPayment={canRecordPayment}
      />
      </QueryRegion>
      <div className="tt-phone-col">
        <div className="tt-page">
        <div className="hdr">
          <div className="hdr-bar flex-wrap justify-between">
            <button type="button" className="tt-back" title="Quay lại" onClick={() => navigate(-1)}>
              <ArrowLeft />
            </button>
            {canRecordPayment && (
              <button type="button" className="tt-handover" title="Bàn giao tiền mặt" onClick={openHandover}>
                <HandCoins />
                {handoverActionCount > 0 && <span className="ho-badge">{handoverActionCount}</span>}
              </button>
            )}
            {canTransfer && (
              <button type="button" className="tt-utility" title="Chuyển tiền nội bộ" aria-label="Chuyển tiền nội bộ" onClick={() => setTransferOpen(true)}>
                <ArrowLeftRight />
              </button>
            )}
            {canRecordPayment && (
              <button type="button" className="tt-utility" title="Đóng tiền điện nước" onClick={openUtility}>
                <Plug />
              </button>
            )}
            {canCycleReport && (
              <button
                type="button"
                className="tt-utility"
                title="Chu kỳ Thu → Bàn giao (công nợ tòa của tôi)"
                onClick={() => navigate('/reports/finance/thu-ban-giao')}
              >
                <Repeat />
              </button>
            )}
            <button
              type="button"
              className="tt-utility"
              title="Chu trình phòng — vòng đời hợp đồng trên trục thời gian"
              onClick={openLifecycle}
            >
              <History />
            </button>
            <div className="hdr-period">
              <input
                className="ky-input"
                type="month"
                value={billingMonth}
                onChange={(e) => pickMonth(e.target.value || currentMonth())}
              />
            </div>
          </div>
          <QueryRegion label="danh sách tòa nhà" queries={[buildingsQuery]} loading={choToaNha}><BuildingPills buildings={buildingOpts} value={buildingId} onChange={pickBuilding} /></QueryRegion>
        </div>

        <div className="scroll">
          <div className="scroll-pad">
            <QueryRegion label="số liệu thu tiền và người thu" queries={requiredQueries} loading={choSoLieu}>
            <CollectSummaryBar
              collectedSum={summary.collectedSum}
              paidRooms={summary.paidRooms}
              remainingSum={summary.remainingSum}
              dueRooms={summary.dueRooms}
              byDate={timeFilter !== 'all'}
              onOpenReport={openReport}
            />
            {offsets > 0 && <p className="mb-2 text-xs text-muted-foreground">Trong đó cấn trừ {fmtFull(offsets)}.</p>}
            {partialBalance > 0 && (
              <p className="mb-2 text-xs text-muted-foreground">
                Nhóm đã thu một phần còn <b>{fmtShort(partialBalance)}</b> ngoài mục Chưa thu.
              </p>
            )}
            <TimeFilter value={timeFilter} counts={timeCounts} onChange={setTimeFilter} />
            <InvoiceRoundingReportButton billingMonth={billingMonth} buildingId={buildingId} className="mb-3 w-full" />
            {timeFilter === 'date' && (
              <DatePanel
                mode={dateMode}
                onModeChange={setDateMode}
                value={dateRange}
                onChange={setDateRange}
                resultText={
                  <>
                    Đã ghi nhận <b>{fmtShort(dateRangeSum)}</b> · {timeCounts.date} hoá đơn
                  </>
                }
              />
            )}
            {timeFilter === 'date' && (
              <p className="mb-2 text-xs text-muted-foreground">
                Số theo ngày chỉ tính phiếu thu còn hiệu lực. Khi có nợ chuyển kỳ hoặc phiếu đã đảo,
                hãy đối chiếu các kỳ liên quan trước khi kết luận đã thu đủ.
              </p>
            )}
            <StatusFilter value={statusFilter} counts={statusCounts} onChange={setStatusFilter} />

            {isLoading ? (
              <LoadingState label="hoá đơn" variant="cards" rows={6} />
            ) : (
              <RoomCellGrid
                list={list}
                collectorsByInvoice={collectorNames}
                canRecordPayment={canRecordPayment && sourcesVerified}
                emptyIcon={emptyIcon}
                emptyMessage={emptyMessage}
                onOpen={openCellView}
                onPart={openCellKeypad}
              />
            )}
            </QueryRegion>
          </div>
        </div>

        <CollectDrawer
          invoice={openInvoice}
          contractStatus={debtReadFailed ? 'failed' : readingDebts ? 'loading' : 'ready'}
          retryContractDebts={() => void debts.retry()}
          contractDebts={openInvoice?.contract_id ? debts.rows?.filter(row => row.contract_id === openInvoice.contract_id) : undefined}
          initial={initial}
          show={drawer.show}
          mode={drawer.mode}
          collectors={openInvoice ? collectorsMap[openInvoice.id] ?? [] : []}
          canRecordPayment={canRecordPayment && sourcesVerified}
          canUndo={sourcesVerified && canUse(perms, 'thu_tien', 'undo')}
          prev={prev}
          next={next}
          onClose={closeDrawer}
          onNavigate={(inv) => setDrawer((d) => ({ ...d, initial: undefined, id: inv.id, mode: 'view' }))}
        />

        {report.mounted && (
          <CollectionReport
            show={report.show}
            onClose={closeReport}
            buildings={buildingOpts}
            defaultBuildingId={buildingId}
            billingMonth={billingMonth}
          />
        )}

        {handover.mounted && <HandoverSheet show={handover.show} onClose={closeHandover} />}
        <ChuyenTienDialog open={transferOpen} onOpenChange={setTransferOpen} />

        {lifecycle.mounted && (
          <RoomLifecycleSheet
            show={lifecycle.show}
            onClose={closeLifecycle}
            buildingId={buildingId}
            buildings={buildingOpts}
          />
        )}
        </div>
      </div>
    </div>
  );
};

export default ThuTien;
