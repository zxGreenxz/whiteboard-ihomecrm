import { useEffect, useState } from 'react';
import { lightPhotoUrls } from '@/lib/storage/r2Config';

interface Props {
  src: string;
  alt?: string;
  lazy?: boolean;
  /** Lấy tiếp ảnh gốc, về đủ mới thay vào. Không có cờ này thì dừng ở bản nhẹ. */
  sharp?: boolean;
  /** Ảnh đã hiện, hoặc không đường nào lấy được. */
  onSettled?: () => void;
}

/** Ảnh phòng để xem: bản nhẹ hiện trước, kho không có bản nhẹ thì tới ảnh gốc. Lưu ảnh về máy không đi qua đây. */
export function Photo({ src, alt = '', lazy, sharp, onSettled }: Props) {
  const urls = lightPhotoUrls(src);
  const last = urls.length - 1;
  const [state, setState] = useState({ src, at: 0, loaded: false });
  const { at, loaded } = state.src === src ? state : { at: 0, loaded: false };

  useEffect(() => {
    if (!sharp || !loaded || at === last) return;
    let wanted = true;
    const original = new Image();
    const swap = () => { if (wanted && original.naturalWidth) setState({ src, at: last, loaded: true }); };
    original.src = src;
    // Giải mã xong mới thay, để không lúc nào trống hình.
    original.decode().then(swap, swap);
    // Đã sang ảnh khác thì thôi, nhường mạng cho ảnh đang xem.
    return () => { wanted = false; original.src = ''; };
  }, [sharp, loaded, at, last, src]);

  // `loading` phải đứng trước `src`, nếu không Safari tải hết ảnh.
  return (
    <img loading={lazy ? 'lazy' : 'eager'} decoding="async" src={urls[at]} alt={alt} className={at < last ? 'light' : undefined}
      onLoad={() => { setState({ src, at, loaded: true }); onSettled?.(); }}
      onError={() => { if (at < last) setState({ src, at: at + 1, loaded: false }); else onSettled?.(); }} />
  );
}
