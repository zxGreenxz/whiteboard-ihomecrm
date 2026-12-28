// Mảnh dùng chung của hồ sơ, bảng gắn hồ sơ, lịch sử đã lưu và khung chat: dòng tên và giá trị, lúc chờ, lúc tải hỏng.
import type { CSSProperties, ReactNode } from 'react';
import { TriangleAlert } from 'lucide-react';
import { useSlowFlag } from '@/components/loading/LoadingState';
import { friendlyError } from '@/lib/friendlyError';
import Ic from './ui/Ic';
import { MONO } from './zaloTheme';

/** Một dòng tên và giá trị trong khối trắng. Giá trị dài thì xuống dòng, tên luôn hiện đủ. */
export function InfoLine({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="dong">
      <span style={{ flex: 'none', color: 'var(--nhat)' }}>{label}</span>
      <b style={{ flex: 1, minWidth: 0, fontWeight: 600, textAlign: 'right', overflowWrap: 'anywhere' }}>{children}</b>
    </div>
  );
}

/** Khối xám giữ chỗ lúc chờ, hiện sau 0,3 giây cho đỡ chớp. Quá 8 giây mới báo mạng chậm kèm nút thử lại. */
export function Waiting({ label, onRetry, children }: { label: string; onRetry: () => void; children: ReactNode }) {
  const slow = useSlowFlag(true);
  return (
    <div role="status" aria-label={`Đang tải ${label}`}>
      <div className="ld-appear" aria-hidden="true">{children}</div>
      {slow && <p className="phu" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>Mạng đang chậm, vẫn đang tải.<button type="button" className="link" onClick={onRetry}>Thử lại</button></p>}
    </div>
  );
}

/** Khối xám hình bong bóng tin, dùng lúc chờ tin nhắn. */
export const TalkSkeleton = () => (
  <div style={{ display: 'grid', gap: 12, padding: '18px 16px' }}>
    {[58, 42, 66, 36, 50].map((width, index) => (
      <span key={width} className="xam" style={{ width: `${width}%`, height: 44, borderRadius: 18, marginLeft: index % 2 ? 'auto' : undefined }} />
    ))}
  </div>
);

interface ReadErrorProps {
  /** Thứ không tải được, ví dụ «hồ sơ khách». */
  what: string;
  error: unknown;
  /** Vẫn còn nội dung của lần tải trước ngay bên dưới. */
  stale?: boolean;
  onRetry: () => void;
  style?: CSSProperties;
}

/** Chưa tải được thì nói rõ và cho thử lại, không để trông như «chưa có gì». */
export function ReadError({ what, error, stale, onRetry, style }: ReadErrorProps) {
  const { recovery, title, description } = friendlyError(error, '', { operation: `xem ${what}` });
  const reason = recovery === 'sign-in' ? `${title}. ${description}` : recovery === 'contact-admin' && /quyền/i.test(description) ? description : '';
  return (
    <div role="alert" className={stale ? 'canh vang' : 'canh'} style={style}>
      <Ic icon={TriangleAlert} size="sm" />
      <span className="gi"><b>{stale ? `Chưa cập nhật được ${what}, đang hiện bản cũ.` : `Chưa tải được ${what}.`}</b>{reason && ` ${reason}`}</span>
      <button type="button" className="link" onClick={onRetry}>Thử lại</button>
    </div>
  );
}

export const mono = (extra?: CSSProperties): CSSProperties => ({ fontFamily: MONO, ...extra });
