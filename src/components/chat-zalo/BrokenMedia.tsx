import { ImageOff, MicOff, VideoOff } from 'lucide-react';
import { laLinkZalo, laTinCu, linkMediaAnToan } from '@/lib/zaloContent';
import type { ZaloMessage } from './types';
import Ic from './ui/Ic';

const KIND = { image: [ImageOff, 'Ảnh'], video: [VideoOff, 'Video'], voice: [MicOff, 'Tin thoại'] } as const;

interface Props {
  kind: keyof typeof KIND;
  message: ZaloMessage;
  /** Đường dẫn đã ký, để thử mở ở trang riêng. */
  url?: string;
  /** Số của khách, có số mới mở được đúng cuộc chat trong Zalo. */
  phone?: string;
}

/** Ảnh, video, tin thoại không mở được. Tin khách gửi chỉ nằm trên máy chủ Zalo nên tin cũ thường đã mất. */
export default function BrokenMedia({ kind, message, url, phone }: Props) {
  const [icon, name] = KIND[kind];
  const link = linkMediaAnToan(url);
  const gone = laLinkZalo(message.mediaUrl) && laTinCu(message.createdAt);
  return (
    <div className="hop hong">
      <Ic icon={icon} />
      <span className="gi"><b>{name} không mở được</b><small>{gone ? `${name} cũ, có thể Zalo đã xoá` : 'Có thể do mạng, thử mở ở trang riêng'}</small></span>
      {gone && phone
        ? <a className="link" href={`https://zalo.me/${phone}`} target="_blank" rel="noopener noreferrer">Mở Zalo</a>
        : link && <a className="link" href={link} target="_blank" rel="noopener noreferrer">Mở thử</a>}
    </div>
  );
}
