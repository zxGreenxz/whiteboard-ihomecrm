import { TriangleAlert } from 'lucide-react';
import clsx from 'clsx';
import { canhBaoKetNoi } from '@/lib/zaloContent';
import type { ZaloAccount } from './types';
import Ic from './ui/Ic';

const pad = (n: number) => String(n).padStart(2, '0');

/** «14:12», hoặc «14:12 ngày 27/12» khi không phải hôm nay. */
function since(iso: string) {
  const at = new Date(iso);
  const clock = `${pad(at.getHours())}:${pad(at.getMinutes())}`;
  return at.toDateString() === new Date().toDateString() ? clock : `${clock} ngày ${pad(at.getDate())}/${pad(at.getMonth() + 1)}`;
}

interface Props {
  /** undefined = chưa đọc được nhịp tim worker */
  status: { online: boolean; heartbeatAt: string | null } | undefined;
  accounts: readonly ZaloAccount[];
  /** Băng liền mép ở đầu khung chat; bỏ trống là băng bo góc ở danh sách. */
  inline?: boolean;
  onOpenNicks: () => void;
  onReconnect: (accountId: string) => void;
}

/**
 * Băng cảnh báo mất kết nối. 05/09–10/10/2026 worker Zalo dừng mà web vẫn hiện chấm xanh «Đang kết nối», không ai biết
 * tin mới không còn về CRM. Băng này đọc nhịp tim thật.
 */
export default function ZaloWorkerBanner({ status, accounts, inline, onOpenNicks, onReconnect }: Props) {
  const warning = canhBaoKetNoi(status, accounts);
  if (!warning) return null;
  if (warning.loai === 'worker') {
    return (
      <div className={clsx('canh mat-noi', inline && 'lien')} role="alert">
        <Ic icon={TriangleAlert} />
        {/* Tin gửi lúc này nằm trong hàng đợi và tự đi khi nick nối lại (worker/lib/queue-session.js), nên đừng để ai gửi thêm lần nữa. */}
        <span className="gi"><b>Zalo mất kết nối{warning.tu ? ` từ ${since(warning.tu)}` : ''}.</b> Tin mới chưa về, tin bạn gửi sẽ chờ tới khi nối lại.</span>
        <button type="button" className="link" onClick={onOpenNicks}>Xem nick</button>
      </div>
    );
  }
  return (
    <div className={clsx('canh vang', inline && 'lien')} role="alert" title={warning.loi || undefined}>
      <Ic icon={TriangleAlert} />
      <span className="gi"><b>{warning.ten || 'Một nick'} cần quét mã lại.</b> Tin mới của nick này chưa về.</span>
      <button type="button" className="link" onClick={() => onReconnect(warning.accountId)}>Quét lại</button>
    </div>
  );
}
