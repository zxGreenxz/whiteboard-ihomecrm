import { useState } from 'react';
import { Sticker } from 'lucide-react';
import { linkMediaAnToan } from '@/lib/zaloContent';
import type { ZaloMessage } from './types';
import Ic from './ui/Ic';

/** Sticker không có bong bóng. Tin cũ không lưu hình thì hiện ô xám thay chỗ. */
export default function StickerMessage({ m }: { m: ZaloMessage }) {
  const [broken, setBroken] = useState(false);
  const own = m.mediaMeta?.url;
  const url = linkMediaAnToan(typeof own === 'string' ? own : m.mediaUrl || m.localUrl);
  return url && !broken
    ? <img className="dan" referrerPolicy="no-referrer" loading="lazy" src={url} alt="Sticker" onError={() => setBroken(true)} />
    : <span className="dan trong-dan" role="img" aria-label="Sticker"><Ic icon={Sticker} size="lg" /></span>;
}
