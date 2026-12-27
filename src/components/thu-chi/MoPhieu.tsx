// Lối mở thẳng một phiếu ở trang Thu chi, cho màn nào có phiếu do chính nó sinh ra.
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';

export interface MoPhieuProps {
  voucherId: string;
  /** Chữ bấm: mã phiếu, số tiền… */
  children: ReactNode;
  className?: string;
}

export function MoPhieu({ voucherId, children, className }: MoPhieuProps) {
  return <Link to={`/income-expense/voucher/${voucherId}`} title="Mở phiếu ở trang Thu chi" className={className}>{children}</Link>;
}
