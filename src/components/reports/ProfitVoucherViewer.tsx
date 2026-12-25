// =============================================================================
// ProfitVoucherViewer — mở phiếu từ Báo cáo LN với ĐỦ nút như trang Thu chi (chủ chốt 28/10/2026).
//
// Báo cáo KHÔNG có logic thao tác riêng: hộp «Thông tin thu/chi» và bộ thao tác (useVoucherActions, VoucherActionDialogs) là
// đúng bản trang Thu chi máy tính lẫn điện thoại đang dùng. Sửa luồng nào thì sửa ở đó, báo cáo tự theo.
//
// Phần riêng duy nhất: sau mỗi thao tác có thể đã ghi, làm mới các nguồn số của báo cáo mà hook ghi
// của Thu chi không tự làm mới (chúng chỉ làm mới tiền tố ["income-expenses"]).
// =============================================================================
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import IncomeExpenseDetailDialog from '@/components/income-expenses/IncomeExpenseDetailDialog';
import VoucherActionDialogs from '@/components/income-expenses/VoucherActionDialogs';
import { useIncomeExpenseDetail } from '@/hooks/income-expenses/detailRead';
import { useVoucherActions } from '@/hooks/income-expenses/useVoucherActions';

/**
 * Nguồn số của Báo cáo LN mà hook ghi của Thu chi không tự làm mới: cột LN 6 tháng, thanh kiểm chứng
 * (chi xong mà không làm mới thì thanh báo lệch engine giả), chip "sau chốt", dòng "Của iHome".
 */
const PROFIT_REPORT_EXTRA_KEYS = [
  ['financial-analysis', 'monthly-pnl'],
  ['profit-verification'],
  ['profit-post-lock'],
  ['landlord-settlement', 'ihome'],
] as const;

function invalidateProfitReportExtras(qc: QueryClient): void {
  for (const queryKey of PROFIT_REPORT_EXTRA_KEYS) void qc.invalidateQueries({ queryKey: [...queryKey] });
}

export default function ProfitVoucherViewer({ voucherId, organizationId, onClose }: {
  voucherId: string;
  /** Công ty đang xem báo cáo — mọi dòng thuộc toà của công ty này; chỉ để tải chi tiết phiếu song song. */
  organizationId: string | null;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [detailOpen, setDetailOpen] = useState(true);
  // Cùng khoá đọc với hộp chi tiết (chung cache), để hỏi máy chủ trước các nút của phiếu đang mở.
  const detail = useIncomeExpenseDetail(voucherId, true, organizationId);
  const vouchers = useMemo(() => (detail.data ? [detail.data] : []), [detail.data]);
  const refreshReport = useCallback(() => invalidateProfitReportExtras(qc), [qc]);
  const actions = useVoucherActions({ vouchers, onChanged: refreshReport });
  // Hộp chi tiết mở hộp thao tác RỒI mới đóng, trong cùng một lượt cập nhật; mọi hộp đã đóng mới trả quyền về báo cáo.
  const open = detailOpen || actions.anyOpen;
  useEffect(() => {
    if (!open) onClose();
  }, [open, onClose]);

  return (
    <>
      <IncomeExpenseDetailDialog
        open={detailOpen}
        onOpenChange={(next) => { if (!next) setDetailOpen(false); }}
        voucher={null}
        voucherId={voucherId}
        organizationIdHint={organizationId}
        actions={actions}
      />
      <VoucherActionDialogs actions={actions} />
    </>
  );
}
