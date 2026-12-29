import { useEffect } from 'react';
import { CircleCheck, TriangleAlert } from 'lucide-react';
import { toast } from 'sonner';
import { usePhoneViewport } from '@/hooks/use-mobile';
import { isZaloActionUnconfirmed, zaloActionErrorMessage } from '@/lib/zaloActionFeedback';
import type { ZaloAccount } from './types';
import Ic from './ui/Ic';
import { ChatSheet } from './ui/Layer';

interface Props {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  account: ZaloAccount | null;
  /** Xin mã mới. */
  onRetry: () => void;
  requestError?: unknown;
  pending?: boolean;
  /** Chưa rõ kết quả thì chỉ được đọc lại, không xin mã lần nữa. */
  onRefresh?: () => void;
}

/** Nối nick Zalo cá nhân bằng mã QR. Mã và tình trạng do chương trình giữ phiên Zalo ghi vào tài khoản. */
export default function ConnectZaloDialog({ open, onOpenChange, account, onRetry, requestError, pending, onRefresh }: Props) {
  const phone = usePhoneViewport();
  const status = account?.status;
  const connected = status === 'connected';

  // Nối xong thì tự đóng sau 1,4 giây.
  useEffect(() => {
    if (!open || !connected) return;
    const timer = setTimeout(() => onOpenChange(false), 1400);
    return () => clearTimeout(timer);
  }, [open, connected, onOpenChange]);

  const retry = <button type="button" className="nut day" style={{ marginTop: 14 }} disabled={pending} onClick={onRetry}>Thử lại</button>;
  let body;
  if (requestError != null) {
    body = <>
      <Problem text={zaloActionErrorMessage(requestError, 'khởi tạo kết nối Zalo')} />
      {isZaloActionUnconfirmed(requestError) ? <button type="button" className="nut v2 day" style={{ marginTop: 14 }} onClick={onRefresh}>Đọc lại trạng thái</button> : retry}
    </>;
  } else if (connected) {
    body = (
      <div role="status" style={{ display: 'grid', justifyItems: 'center', gap: 4, padding: '34px 0 38px', textAlign: 'center' }}>
        <span style={{ color: 'var(--xanh2)' }}><CircleCheck size={56} strokeWidth={1.6} aria-hidden="true" /></span>
        <b style={{ marginTop: 6, fontSize: 17 }}>Đã nối {account?.name}</b>
        <span className="phu">Nhận và gửi tin bằng nick này được rồi.</span>
      </div>
    );
  } else if (status === 'error' && !pending) {
    body = <><Problem text="Chưa nối được nick. Xem lại nick Zalo trên điện thoại rồi lấy mã mới." />{retry}</>;
  } else if (account?.qrData && !pending) {
    const { qrData } = account;
    const send = () => void sendQr(qrData);
    body = <>
      <img src={qrData} alt="Mã QR để đăng nhập Zalo" width={212} height={212} style={{ display: 'block', margin: '0 auto', padding: 16, border: '1px solid var(--vien)', borderRadius: 13, background: '#fff' }} />
      <ol style={{ margin: '16px 0 0', paddingLeft: 22, lineHeight: 1.5, listStyle: 'decimal' }}><li>Trong Zalo, vào Cá nhân, bấm hình QR.</li><li style={{ marginTop: 4 }}>Quét mã ở trên, rồi đồng ý đăng nhập.</li></ol>
      {phone ? <>
        <div className="canh vang dai" style={{ margin: '14px 0 12px', fontSize: 14.5 }}><span className="gi"><b>Zalo nằm ngay trên máy này?</b> Gửi mã sang máy khác, rồi lấy máy này quét.</span></div>
        <button type="button" className="nut day" onClick={send}>Gửi mã sang máy khác</button>
        <button type="button" className="nut chu day" style={{ marginTop: 2 }} onClick={onRetry}>Mã hết hạn, đổi mã mới</button>
      </> : (
        <div style={{ display: 'flex', gap: 8, marginTop: 16 }}>
          <button type="button" className="nut v2" style={{ flex: 1 }} title="Mỗi mã chỉ dùng được vài phút" onClick={onRetry}>Đổi mã mới</button>
          <button type="button" className="nut v2" style={{ flex: 1 }} onClick={send}>Gửi mã sang máy khác</button>
        </div>
      )}
    </>;
  } else {
    body = (
      <div role="status">
        <span className="xam" style={{ width: 212, height: 212, margin: '0 auto', borderRadius: 13 }} />
        <p className="phu" style={{ margin: '16px 0 8px', textAlign: 'center' }}>Đang tạo mã QR. Chờ lâu thì nhắn người quản trị Zalo của công ty.</p>
      </div>
    );
  }

  return (
    <ChatSheet open={open} onClose={() => onOpenChange(false)} width={420} title={connected ? 'Đã nối nick Zalo' : account?.zaloUid ? `Nối lại ${account.name}` : 'Thêm nick Zalo'}>
      {body}
    </ChatSheet>
  );
}

const Problem = ({ text }: { text: string }) => (
  <div role="alert" className="canh dai"><Ic icon={TriangleAlert} size="sm" /><span className="gi">{text}</span></div>
);

/** Ảnh mã nằm sẵn trong trang (data URL) nên chỉ đổi thành tệp, không gửi gì lên máy chủ. */
function qrFile(dataUrl: string): File {
  const [head = '', body = ''] = dataUrl.split(',');
  return new File([Uint8Array.from(atob(body), char => char.charCodeAt(0))], 'ma-qr-zalo.png', { type: /^data:([^;]+)/.exec(head)?.[1] ?? 'image/png' });
}

/** Mở bảng chia sẻ của máy; máy không chia sẻ được ảnh thì tải ảnh mã về. */
async function sendQr(dataUrl: string) {
  try {
    const file = qrFile(dataUrl);
    if (navigator.canShare?.({ files: [file] })) {
      await navigator.share({ files: [file] });
      return;
    }
    const url = URL.createObjectURL(file);
    const link = document.createElement('a');
    link.href = url;
    link.download = file.name;
    link.click();
    URL.revokeObjectURL(url);
    toast.success('Đã tải ảnh mã về máy. Gửi ảnh đó sang máy khác rồi quét.');
  } catch (error) {
    // Đóng bảng chia sẻ mà không gửi cũng rơi vào đây, không phải lỗi.
    if (error instanceof DOMException && error.name === 'AbortError') return;
    toast.error('Chưa gửi được ảnh mã. Bạn chụp màn hình rồi gửi giúp nhé.');
  }
}
