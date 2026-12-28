import { Download } from 'lucide-react';
import { linkMediaAnToan } from '@/lib/zaloContent';
import { useSignedMediaUrl } from '@/hooks/chat-zalo/useSignedMediaUrl';
import { fileBadge, fileName, fileSize } from './messageText';
import type { ZaloMessage } from './types';
import Ic from './ui/Ic';

/** Tệp đính kèm: loại tệp, tên, dung lượng. Bấm vào đâu cũng mở tệp ở trang riêng để xem hoặc lưu. */
export default function FileMessage({ m }: { m: ZaloMessage }) {
  const link = linkMediaAnToan(useSignedMediaUrl(m.localUrl || m.mediaUrl));
  const name = fileName(m);
  const badge = fileBadge(name);
  const size = fileSize(m.mediaMeta?.size);
  const body = <>
    <span className="loai" style={{ background: badge.color }} aria-hidden="true">{badge.text}</span>
    <span className="gi"><b>{name}</b>{size && <small>{size}</small>}</span>
  </>;
  return link
    ? <a className="hop tep" href={link} target="_blank" rel="noopener noreferrer" aria-label={`Mở tệp ${name}`}>{body}<span className="nb xanh"><Ic icon={Download} /></span></a>
    : <div className="hop tep">{body}</div>;
}
