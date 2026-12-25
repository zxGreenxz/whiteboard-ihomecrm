// =============================================================================
// useSignedUrl — đổi giá trị ảnh đã lưu (URL public cũ / path) thành signed URL
// để hiển thị file trong bucket private. Cache theo giá trị qua React Query và
// tự làm mới trước khi signed URL hết hạn.
// =============================================================================

import { useQuery } from '@tanstack/react-query';
import { isUnavailableTestMedia, TEST_MEDIA_PLACEHOLDER } from '@/lib/storage/testMedia';
import {
  parseStorageRef,
  createSignedUrlFromStored,
  SIGNED_URL_TTL,
} from '@/lib/storage';

/**
 * Trả về URL hiển thị được:
 *  - rỗng/undefined  → undefined
 *  - blob:/data:/URL ngoài → trả nguyên (không cần ký)
 *  - file Storage    → undefined khi đang ký, signed URL khi xong
 */
export function useSignedUrlQuery(
  value?: string | null,
  expiresIn: number = SIGNED_URL_TTL,
  options: {errorDisplay?: "inline"} = {},
) {
  const v = value || '';
  const ref = parseStorageRef(v);
  const isStorage = !!ref;
  const privateVoucherUrl = (ref?.bucket === 'income-expense-attachments' || ref?.bucket === 'payment-receipts')
    && v.includes('/object/public/');
  const unavailableInTest = isUnavailableTestMedia(v);

  const query = useQuery({
    meta:{label:"ảnh hoặc tệp đính kèm",...options},
    queryKey: ['signed-url', v, expiresIn],
    enabled: !!v && isStorage && !unavailableInTest,
    queryFn: async () => {
      const url = await createSignedUrlFromStored(v, expiresIn);
      // Kho chứng từ là riêng tư. Khi ký lỗi, URL public cũ không mở được.
      // Cho Query thử lại thay vì lưu URL hỏng như một lần ký thành công.
      if (privateVoucherUrl && url === v) throw new Error('Không mở được ảnh chứng từ.');
      return url;
    },
    staleTime: Math.max(0, (expiresIn - 300) * 1000), // làm mới trước khi hết hạn 5'
    gcTime: expiresIn * 1000,
    retry: 1,
  });

  return {...query,data:unavailableInTest ? TEST_MEDIA_PLACEHOLDER : !v ? undefined : !isStorage ? v : query.data};
}

/** Compatibility for image-only callers; error-aware views use useSignedUrlQuery. */
export function useSignedUrl(value?: string | null,expiresIn: number = SIGNED_URL_TTL): string | undefined {
  return useSignedUrlQuery(value,expiresIn).data;
}
