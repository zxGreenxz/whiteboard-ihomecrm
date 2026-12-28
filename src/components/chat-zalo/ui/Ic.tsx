import type { LucideIcon } from 'lucide-react';
import clsx from 'clsx';

const SIZE = { md: '', sm: 'n', xs: 'n2', lg: 'to' } as const;

interface Props {
  icon: LucideIcon;
  /** md 22 px, sm 18 px, xs 15 px, lg 27 px. */
  size?: keyof typeof SIZE;
  /** Nét dày, dùng cho mũi tên trong nút tròn. */
  bold?: boolean;
  /** Màu riêng, ví dụ màu nhãn đặt trong Zalo. Bỏ trống thì theo màu chữ. */
  color?: string;
  className?: string;
}

/** Biểu tượng của Chat Zalo. Chữ đi kèm hoặc aria-label của nút nói thay hình, nên hình luôn ẩn với trình đọc màn hình. */
export default function Ic({ icon: Icon, size = 'md', bold, color, className }: Props) {
  return <Icon className={clsx('i', SIZE[size], bold && 'net', className)} style={color ? { color } : undefined} aria-hidden="true" focusable="false" />;
}
