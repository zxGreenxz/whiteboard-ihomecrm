// =============================================================================
// StorageImage — <img> cho file trong bucket private.
// Nhận `value` là giá trị đã lưu (URL public cũ / path / blob / URL ngoài),
// tự đổi sang signed URL để hiển thị. Trong lúc đang ký hiển thị placeholder.
// Dùng thay cho <img src={...}> ở mọi nơi hiển thị ảnh từ Storage.
// =============================================================================

import { useState } from 'react';
import { ImageIcon, ImageOff } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useSignedUrlQuery } from '@/hooks/useSignedUrl';
import { isUnavailableTestMedia } from '@/lib/storage/testMedia';
import { TestMediaPlaceholder } from './test-media-placeholder';

type StorageImageProps = Omit<
  React.ImgHTMLAttributes<HTMLImageElement>,
  'src'
> & {
  /** Giá trị đã lưu (URL public cũ / path / blob / URL ngoài). */
  value?: string | null;
  /** Nội dung hiển thị khi không có ảnh / đang tải (mặc định: icon ảnh). */
  fallback?: React.ReactNode;
  /** TTL signed URL (giây). */
  ttl?: number;
};

export function StorageImage(props: StorageImageProps) {
  return <StoredImageContent key={props.value} {...props} />;
}

function StoredImageContent({
  value,
  fallback,
  ttl,
  className,
  alt = '',
  ...imgProps
}: StorageImageProps) {
  const { data: src, isError, canRefresh, refetch } = useSignedUrlQuery(value, ttl, { errorDisplay: 'inline' });
  const [failedSrc, setFailedSrc] = useState<string>();

  if (isUnavailableTestMedia(value)) return <TestMediaPlaceholder className={className} />;

  if (!src || src === failedSrc) {
    if (fallback !== undefined) return <>{fallback}</>;
    if (isError || failedSrc) {
      const message = 'Không tải được ảnh. Kiểm tra kết nối hoặc quyền xem.';
      return (
        <span role="img" aria-label={message} title={message}
          className={cn('flex items-center justify-center bg-muted text-muted-foreground', className)}>
          <ImageOff className="h-4 w-4 shrink-0" aria-hidden="true" />
        </span>
      );
    }
    return (
      <div
        className={cn(
          'flex items-center justify-center bg-muted text-muted-foreground',
          className
        )}
        aria-busy={!!value}
      >
        <ImageIcon className="h-4 w-4 opacity-50" />
      </div>
    );
  }

  // loading/decoding đặt TRƯỚC {...imgProps} để call site override được khi cần
  return (
    <img
      src={src}
      alt={alt}
      loading="lazy"
      decoding="async"
      className={className}
      {...imgProps}
      onError={event => {
        setFailedSrc(src);
        // Một lần cấp lại khi ảnh tải muộn hơn thời hạn của URL.
        if (canRefresh && !failedSrc) void refetch({ cancelRefetch: false });
        imgProps.onError?.(event);
      }}
    />
  );
}

export default StorageImage;
