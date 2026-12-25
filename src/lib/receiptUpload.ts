import { currentPhotoOwner } from './storage/photoResume';
import type { SavedPhoto } from './storage/photoStore';
import { MAX_ATTACHMENT_BYTES, MAX_IMAGE_SOURCE_BYTES } from './evidenceUpload';
import { canCompressPhoto } from './imageCompress';
// =============================================
// Upload ảnh chứng từ thanh toán — dùng chung giữa useUploadPaymentReceipt
// (đính ảnh vào payment đã có) và form thu tiền /thu-tien (đính lúc thu).
//
// Bucket 'payment-receipts' (private — hiển thị lại qua
// StorageImage/useSignedUrl), path {uid}/{uuid}_receipt.{ext} khớp policy
// INSERT theo folder = auth.uid(). KHÔNG có fallback: bucket 'documents'
// từng được dùng làm fallback KHÔNG tồn tại trên production (audit 02/09/2026)
// nên nhánh đó chỉ che mờ lỗi thật của payment-receipts.
// =============================================

import { getSessionUser } from '@/lib/authSession';
import { withAuthBootstrapTimeout } from '@/lib/authBootstrap';
import { uploadFile } from '@/lib/storage';
import type { UploadProgress } from './storage/resilientUpload';

/** Trả message lỗi nếu file không hợp lệ, null nếu OK. */
export const validateReceiptFile = (file: File): string | null => {
  if (!file.type.startsWith('image/')) {
    return 'Vui lòng chọn file ảnh (jpg, png, gif…)';
  }
  if (canCompressPhoto(file.type)) return file.size > MAX_IMAGE_SOURCE_BYTES ? 'Ảnh gốc tối đa 25MB' : null;
  if (file.size > MAX_ATTACHMENT_BYTES) {
    return 'Kích thước file không được vượt quá 5MB';
  }
  return null;
};

const receipts = new WeakMap<File, { owner: string; field: string; url: string }>();
export function restoredReceipt(url: string, item: SavedPhoto) {
  if (item.field) receipts.set(item.file, { owner: item.owner, field: item.field, url });
  return item.file;
}

/** Upload lên Storage, trả public URL. Throw lỗi thật của bucket nếu fail. */
export const uploadReceiptToStorage = async (
  file: File, invoiceId?: string, onProgress?: (progress: UploadProgress) => void, signal?: AbortSignal,
): Promise<string> => {
  const invalid = validateReceiptFile(file);
  if (invalid) throw new Error(invalid);
  const user = await withAuthBootstrapTimeout(getSessionUser());
  if (!user) throw new Error('Not authenticated');

  const field = invoiceId ? 'invoice:' + invoiceId : undefined;
  const restored = receipts.get(file);
  if (restored) {
    if (restored.field !== field || restored.owner !== currentPhotoOwner() || !restored.owner.startsWith(user.id + ':')) {
      throw new Error('Chọn lại ảnh cho đúng hóa đơn và tài khoản.');
    }
    return restored.url;
  }
  const ext = (file.name.split('.').pop() || 'png').toLowerCase();
  const fileName = `${user.id}/${crypto.randomUUID()}_receipt.${ext}`;
  return uploadFile('payment-receipts', fileName, file, {
    ...(field && { field }), imagePolicy: 'evidence',
    resilient: { onProgress, signal }, maxBytes: MAX_ATTACHMENT_BYTES,
  });
};
