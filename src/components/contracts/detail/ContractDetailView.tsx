import { canUse } from '@/lib/permissionPages';
import { TransferElectricCard } from './TransferElectricCard';
import { renewalRentNote } from '@/lib/contract-lifecycle/renewalRent';
import { QueryRegion } from '@/components/errors/QueryRegion';
import type { ContractDetailQueries } from './ContractDetailRegions';
import { Button } from '@/components/ui/button';
import { useContract, useUnpaidInvoices } from '@/hooks/useContracts';
import { useContractExitCases } from '@/hooks/useContractExitCases';
import { withExitSettlement } from './settlementBreakdown';
import { contractDisplayStatusOn, isContractInEffect } from '@/types/contract';
import { diffDaysISO, vnTodayISO } from '@/lib/vnDate';
import { useInvoicesLegacy } from '@/hooks/useInvoices';
import { useState } from 'react';
// Data layer tách riêng (Phase 9B) — UI không gọi supabase trực tiếp nữa.
import {
  useContractDepositVouchers,
  useContractPendingTermination,
  useContractTerminationInfo,
  useContractVehicles,
  useContractServices,
  useContractHistory,
} from '@/hooks/contracts/useContractDetailData';

// Import contract action dialogs
import { RenewDialog } from '@/components/contracts/RenewDialog';
import { TransferRoomDialog } from '@/components/contracts/TransferRoomDialog';
import { TerminateDialog } from '@/components/contracts/TerminateDialog';
import { ContractExitCasePanel } from '@/components/contracts/ContractExitCasePanel';
import { ContractCommissionFollowupPanel } from '@/components/contracts/ContractCommissionFollowupPanel';
import RegisterMoveOutDialog from '@/components/contracts/RegisterMoveOutDialog';
import ContractQRDialog from '@/components/contracts/ContractQRDialog';
import { ContractFormDialog } from '@/components/contracts/ContractFormDialog';
import { PrintContractDialog } from '@/components/contracts/PrintContractDialog';
import { DeleteContractDialog } from '@/components/contracts/DeleteContractDialog';
import { CancelMistakenContractDialog } from '@/components/contracts/CancelMistakenContractDialog';
import { useMyPermissions } from '@/hooks/useMyPermissions';
import { usePhoneViewport } from '@/hooks/use-mobile';
import { useBuildingServices } from '@/hooks/useBuildingServices';
import { ContractDetailMobile } from '@/components/contracts/detail/ContractDetailMobile';
import { ContractAssetsCard } from './ContractAssetsCard';
import { ContractDetailLoadingFrame } from './ContractDetailLoadingFrame';
// Types dùng chung với nhánh mobile (trước đây khai cục bộ ở đây).
import type { ContractServiceItem as ContractService, ContractHistoryItem } from '@/components/contracts/detail/types';
// UI desktop: một trang hai cột, không tab (12/09/2026). State/handler vẫn ở
// root này, nối xuống qua props — 5 component tab cũ đã xoá.
import { ContractDetailDesktop } from './desktop/ContractDetailDesktop';

interface ContractDetailViewProps {
  /** ID hợp đồng cần hiển thị (đã đảm bảo có giá trị bởi nơi gọi). */
  id: string;
  /** Quay lại danh sách / đóng modal. */
  onBack: () => void;
  /** Ẩn nút "Quay lại" ở đầu (modal đã có nút X riêng). */
  showBackButton?: boolean;
  /** Mã HĐ nơi mở đã biết (dòng danh sách) — làm tiêu đề khung chờ trước khi dữ liệu về. */
  title?: string | null;
}

/**
 * Nội dung chi tiết hợp đồng — KHÔNG kèm khung (MainLayout / Dialog).
 * Dùng chung cho route /contracts/:id (deep-link) và modal full-screen mở từ
 * danh sách (giữ nguyên bộ lọc đang dò).
 */
const ContractDetailView = ({ id, onBack, showBackButton = true, title }: ContractDetailViewProps) => {
  const { data: perms } = useMyPermissions();
  // Khởi tạo ĐỒNG BỘ (matchMedia) để render thẳng bản mobile ở frame đầu — không
  // nháy 1 frame bản desktop rồi mới đổi (useIsMobile bị undefined→false).
  const isMobile = usePhoneViewport();

  // Dialog states
  const [extendDialogOpen, setExtendDialogOpen] = useState(false);
  const [transferRoomDialogOpen, setTransferRoomDialogOpen] = useState(false);
  const [terminateDialogOpen, setTerminateDialogOpen] = useState(false);
  const [moveOutDialogOpen, setMoveOutDialogOpen] = useState(false);
  const [qrDialogOpen, setQrDialogOpen] = useState(false);
  const [editDialogOpen, setEditDialogOpen] = useState(false);
  const [printDialogOpen, setPrintDialogOpen] = useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [cancelMistakenDialogOpen, setCancelMistakenDialogOpen] = useState(false);

  // Fetch contract with relations
  const contractQuery = useContract(id || '');
  const { data: contract } = contractQuery;

  // Fetch invoices for this contract
  const invoicesQuery = useInvoicesLegacy({
    contract_id: id
  });
  const {isLoading:invoicesLoading,isFetching:invoicesFetching,isError:invoicesError}=invoicesQuery;

  // Lịch sử gồm cả nháp, huỷ và nợ đã chuyển. Chỉ lấy phần còn thu được từ nguồn quyết toán.
  const outstandingQ = useUnpaidInvoices(id);
  const due = new Map(outstandingQ.data?.map(row => [row.id, row.amount_due]));
  const invoices = invoicesQuery.data?.map(invoice => ({ ...invoice, amount_due: due.get(invoice.id) ?? 0 }));

  // Phiếu thu cọc (IE) đã link contract này — chứng minh deposit_paid khớp phiếu.
  const depositVouchersQ = useContractDepositVouchers(id);
  const depositVouchers = depositVouchersQ.data ?? [];

  // Phiếu thanh lý đang CHỜ XỬ LÝ (cấn cọc chưa ghi nhận / phiếu trả khách chưa chi).
  const pendingTerminationQ = useContractPendingTermination(id);
  const pendingForfeitCount = pendingTerminationQ.data?.forfeit ?? 0;
  const pendingRefundCount = pendingTerminationQ.data?.refund ?? 0;
  const pendingRefundVouchers = pendingTerminationQ.data?.refundVouchers ?? [];

  // Quyết toán thanh lý (audit contract_terminations).
  const terminationInfoQ = useContractTerminationInfo(id, contract?.status);
  const terminated = contract?.status === 'TERMINATED';
  const exitCaseQ = useContractExitCases({ contractId: id, limit: 1 }, terminated);
  const terminationInfo = withExitSettlement(terminationInfoQ.data, exitCaseQ.data?.items[0]);
  const financeLoading = invoicesLoading || invoicesFetching || depositVouchersQ.isLoading || depositVouchersQ.isFetching
    || outstandingQ.isLoading || outstandingQ.isFetching || pendingTerminationQ.isLoading || pendingTerminationQ.isFetching
    || terminationInfoQ.isLoading || terminationInfoQ.isFetching || (terminated && (exitCaseQ.isLoading || exitCaseQ.isFetching));

  // Customers attached to this contract — read from contract.contract_customers
  // (đại diện đứng đầu, sau đó tới các khách còn lại)
  const contractCustomers = (contract?.contract_customers ?? [])
    .slice()
    .sort((a, b) => Number(b.is_representative) - Number(a.is_representative));

  // Phương tiện gắn với các khách trong hợp đồng (gom theo customer_id)
  const customerIds = contractCustomers.map((cc) => cc.customer_id);
  const contractVehiclesQ = useContractVehicles(id, customerIds);
  const contractVehicles = contractVehiclesQ.data ?? [];

  const vehiclesByCustomer = new Map<string, typeof contractVehicles>();
  for (const v of contractVehicles) {
    const arr = vehiclesByCustomer.get(v.customer_id) ?? [];
    arr.push(v);
    vehiclesByCustomer.set(v.customer_id, arr);
  }

  // Dịch vụ + lịch sử HĐ — trước là useEffect + state thủ công nuốt lỗi thành
  // rỗng; nay là useQuery, lỗi hiển thị ra UI thay vì im lặng.
  const servicesQ = useContractServices(id);
  const contractServices: ContractService[] = servicesQ.data ?? [];
  const servicesLoading = servicesQ.isLoading;
  // Bảng giá dịch vụ của TOÀ — nguồn giá thật khi HĐ không khai dịch vụ riêng
  // (238/291 HĐ đang hoạt động rơi vào nhánh này; xem effectiveServices.ts).
  const buildingServicesQ = useBuildingServices(contract?.room?.building?.id ?? '');

  const historyQ = useContractHistory(id);
  const contractHistory: ContractHistoryItem[] = historyQ.data ?? [];
  const historyLoading = historyQ.isLoading;

  const queryStates: ContractDetailQueries = {
    invoices: invoicesQuery, outstanding: outstandingQ, exitCase: terminated ? exitCaseQ : undefined, deposits: depositVouchersQ, pending: pendingTerminationQ,
    termination: contract?.status === 'TERMINATED' ? terminationInfoQ : undefined,
    vehicles: customerIds.length ? contractVehiclesQ : undefined,
    services: servicesQ,
    buildingServices: contract?.room?.building?.id && contractServices.length === 0 ? buildingServicesQ : undefined,
    history: historyQ,
  };

  // Gom lỗi các query phụ để báo 1 chỗ (data chính contract lỗi đã có nhánh riêng).
  const sideLoadErrors = [
    depositVouchersQ.isError && 'phiếu cọc',
    pendingTerminationQ.isError && 'phiếu thanh lý chờ xử lý',
    terminationInfoQ.isError && 'quyết toán thanh lý',
    outstandingQ.isError && 'công nợ hoá đơn',
    terminated && exitCaseQ.isError && 'hồ sơ trả phòng',
    contractVehiclesQ.isError && 'phương tiện',
    servicesQ.isError && 'dịch vụ',
    historyQ.isError && 'lịch sử hợp đồng',
  ].filter(Boolean) as string[];
  const mobileSettlementLoadErrors = [
    invoicesError && 'hoá đơn',
    depositVouchersQ.isError && 'phiếu cọc',
    pendingTerminationQ.isError && 'phiếu thanh lý chờ xử lý',
    terminationInfoQ.isError && 'quyết toán thanh lý',
    outstandingQ.isError && 'công nợ hoá đơn',
    terminated && exitCaseQ.isError && 'hồ sơ trả phòng',
  ].filter(Boolean) as string[];

  // Trang đã đi qua khung chờ (chưa có hợp đồng) thì lúc dữ liệu về KHÔNG chạy lại hiệu
  // ứng vào trang (route-anim: mờ → rõ) — chạy lại là cả trang nhạt đi thêm một nhịp
  // ngay khi vừa hiện, trên điện thoại chậm nhìn như "cả trang bị mờ".
  const [frameShownFor, setFrameShownFor] = useState<string | null>(null);
  if (id && contract === undefined && frameShownFor !== id) setFrameShownFor(id);

  // Error states
  if (!id) {
    return (
      <div className="text-center py-12">
        <p className="text-gray-500">ID hợp đồng không hợp lệ</p>
        <Button onClick={onBack} className="mt-4">
          Quay lại danh sách
        </Button>
      </div>
    );
  }

  // Chưa có hợp đồng (đang tải, mạng tạm dừng, hoặc lỗi đọc): khung trang hiện ngay —
  // nút quay lại + tiêu đề — chỗ dữ liệu là khối xám dạng bảng chi tiết; lỗi thật vẫn
  // là thẻ "Chưa tải được … / Tải lại" của QueryRegion, nằm trong khung (chủ chốt 02/10/2026).
  if (contract === undefined) {
    return (
      <ContractDetailLoadingFrame isMobile={isMobile} title={title} onBack={onBack}>
        <QueryRegion label="thông tin hợp đồng" queries={[contractQuery]} skeleton="detail" rows={8}><></></QueryRegion>
      </ContractDetailLoadingFrame>
    );
  }

  if (!contract) {
    return (
      <div className="text-center py-12">
        <p className="text-gray-500">Không tìm thấy hợp đồng với ID này</p>
        <Button onClick={onBack} className="mt-4">
          Quay lại danh sách
        </Button>
      </div>
    );
  }

  if (contract.deleted_at) {
    const { cancellation } = contract;
    const title = cancellation ? 'Hợp đồng đã huỷ vì lập nhầm'
      : cancellation === null ? 'Hợp đồng đã xoá' : 'Hợp đồng đã xoá hoặc đã huỷ';
    const when = new Date(cancellation?.cancelled_at ?? contract.deleted_at);
    return <div className="m-3 space-y-3">
      <div role="status" className="break-words rounded-md border border-amber-300 bg-amber-50 p-4 text-amber-950">
        <h2 className="font-semibold">{title}</h2>
        {cancellation?.cancelled_by && <p>Người huỷ {cancellation.cancelled_by}</p>}
        <p>{when.toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit',
          day: '2-digit', month: '2-digit', year: 'numeric' })}</p>
      </div>
      <Button onClick={onBack}>Quay lại danh sách</Button>
    </div>;
  }

  // Mốc ngày theo GIỜ VN, cùng nguồn với nhãn danh sách (contractDisplayStatusOn, = SQL
  // contract_display_status_v1): cảnh báo "sắp hết hạn" bật đúng khi nhãn là Sắp hết hạn,
  // không đọc giờ máy (máy UTC lệch một ngày trong 00:00–07:00 giờ VN).
  const todayISO = vnTodayISO();
  const rentNote = renewalRentNote({
    rent_price: contract.rent_price,
    contract_extensions: contractHistory.filter(row => row.type === 'extension').map(row => row.details),
  }, todayISO);
  const rentSummary = rentNote && <p className="rounded-md border bg-muted/40 p-3 text-sm">{rentNote}</p>;
  const daysRemaining = diffDaysISO(contract.end_date, todayISO) ?? 0;
  const totalDays = diffDaysISO(contract.end_date, contract.start_date) ?? 0;
  const daysElapsed = diffDaysISO(todayISO, contract.start_date) ?? 0;
  const progressPercent = Math.min(Math.max((daysElapsed / totalDays) * 100, 0), 100);

  const displayStatus = contractDisplayStatusOn(contract, todayISO);
  const isExpiringSoon = displayStatus === 'EXPIRING';
  const isExpired = displayStatus === 'EXPIRED';
  const isActive = isContractInEffect(contract.status);

  const outstandingAmount = outstandingQ.data?.reduce((sum, row) => sum + row.amount_due, 0) ?? null;

  // Dialog hành động — render chung cho cả mobile & desktop (state ở trên).
  const dialogs = (
    <>
      <RenewDialog open={extendDialogOpen} onOpenChange={setExtendDialogOpen} contract={contract} />
      <TerminateDialog open={terminateDialogOpen} onOpenChange={setTerminateDialogOpen} contract={contract} />
      <RegisterMoveOutDialog open={moveOutDialogOpen} onOpenChange={setMoveOutDialogOpen} contract={contract} />
      <ContractQRDialog
        open={qrDialogOpen}
        onOpenChange={setQrDialogOpen}
        publicCode={contract.public_code}
        contractLabel={contract.contract_number || contract.id.slice(0, 8)}
        buildingName={contract.room?.building?.name}
        roomName={contract.room?.name}
      />
      <ContractFormDialog open={editDialogOpen} onOpenChange={setEditDialogOpen} contract={contract} />
      <PrintContractDialog open={printDialogOpen} onOpenChange={setPrintDialogOpen} contract={contract} />
      <TransferRoomDialog open={transferRoomDialogOpen} onOpenChange={setTransferRoomDialogOpen} contract={contract} />
      <DeleteContractDialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen} contract={contract} />
      <CancelMistakenContractDialog open={cancelMistakenDialogOpen} onOpenChange={setCancelMistakenDialogOpen} contract={contract} onCancelled={onBack} />
    </>
  );

  const electricHistory = <TransferElectricCard key={contract.id} contractId={contract.id}
    buildingId={contract.room?.building_id ?? contract.room?.building?.id ?? ''}
    canCorrect={canUse(perms, 'contracts', 'edit') && canUse(perms, 'contracts', 'transfer')} />;

  // Mobile: trang chi tiết full-screen (scope CSS riêng, NGOÀI MainLayout) — giống
  // design. Import TĨNH (không lazy/Suspense) để không nháy frame trống khi mở;
  // CSS .cdt-* scope riêng nên không ảnh hưởng desktop.
  if (isMobile) {
    return (
      <QueryRegion label="thông tin hợp đồng" queries={[contractQuery]} skeleton="detail" rows={8}>
        <ContractDetailMobile
          contract={contract}
          animateEntry={frameShownFor !== id}
          queryStates={queryStates}
          commissionFollowup={<>{rentSummary}{electricHistory}<ContractCommissionFollowupPanel key={`commission:${contract.id}`} contractId={contract.id} /></>}
          assetsCard={<ContractAssetsCard key={`assets:${contract.id}`} contract={contract} perms={perms} history={contractHistory} mobile />}
          exitCasePanel={contract.status === 'TERMINATED' ? <ContractExitCasePanel key={`exit:${contract.id}`} contract={contract} /> : null}
          services={contractServices}
          invoices={invoices ?? []}
          history={contractHistory}
          depositVouchers={depositVouchers}
          terminationInfo={terminationInfo}
          pendingForfeitCount={pendingForfeitCount}
          pendingRefundCount={pendingRefundCount}
          pendingRefundVouchers={pendingRefundVouchers}
          statusLoading={financeLoading}
          sideLoadErrors={mobileSettlementLoadErrors}
          perms={perms}
          customers={contractCustomers}
          onBack={onBack}
          onEdit={() => setEditDialogOpen(true)}
          onPrint={() => setPrintDialogOpen(true)}
          onShowQR={() => setQrDialogOpen(true)}
          onRenew={() => setExtendDialogOpen(true)}
          onTransferRoom={() => setTransferRoomDialogOpen(true)}
          onMoveOut={() => setMoveOutDialogOpen(true)}
          onTerminate={() => setTerminateDialogOpen(true)}
          onDelete={() => setDeleteDialogOpen(true)}
          onCancelMistaken={() => setCancelMistakenDialogOpen(true)}
        />
        {dialogs}
      </QueryRegion>
    );
  }

  return (
    <QueryRegion label="thông tin hợp đồng" queries={[contractQuery]} skeleton="detail" rows={8}>
      {contract.status === 'TERMINATED' && <ContractExitCasePanel key={`exit:${contract.id}`} contract={contract} />}
      <ContractDetailDesktop
        contract={contract}
        commissionFollowup={<>{rentSummary}{electricHistory}<ContractCommissionFollowupPanel key={`commission:${contract.id}`} contractId={contract.id} /></>}
        assetsCard={<ContractAssetsCard key={`assets:${contract.id}`} contract={contract} perms={perms} history={contractHistory} />}
        queryStates={queryStates}
        perms={perms}
        isActive={isActive}
        isExpiringSoon={isExpiringSoon}
        daysRemaining={daysRemaining}
        totalDays={totalDays}
        daysElapsed={daysElapsed}
        outstandingAmount={outstandingQ.isError ? null : outstandingAmount}
        outstandingPending={!outstandingQ.isError && outstandingQ.data === undefined}
        financeLoading={financeLoading}
        sideLoadErrors={sideLoadErrors}
        customers={contractCustomers}
        vehiclesByCustomer={vehiclesByCustomer}
        services={contractServices}
        servicesLoading={servicesLoading}
        buildingServices={buildingServicesQ.data ?? []}
        buildingServicesLoading={buildingServicesQ.isLoading}
        history={contractHistory}
        historyLoading={historyLoading}
        invoices={invoices}
        invoicesLoading={invoicesLoading}
        depositVouchers={depositVouchers}
        terminationInfo={terminationInfo}
        pendingForfeitCount={pendingForfeitCount}
        pendingRefundCount={pendingRefundCount}
        pendingRefundVouchers={pendingRefundVouchers}
        onBack={onBack}
        onEdit={() => setEditDialogOpen(true)}
        onPrint={() => setPrintDialogOpen(true)}
        onShowQR={() => setQrDialogOpen(true)}
        onRenew={() => setExtendDialogOpen(true)}
        onTransferRoom={() => setTransferRoomDialogOpen(true)}
        onMoveOut={() => setMoveOutDialogOpen(true)}
        onTerminate={() => setTerminateDialogOpen(true)}
        onDelete={() => setDeleteDialogOpen(true)}
        onCancelMistaken={() => setCancelMistakenDialogOpen(true)}
      />
      {dialogs}
    </QueryRegion>
  );
};

export default ContractDetailView;
