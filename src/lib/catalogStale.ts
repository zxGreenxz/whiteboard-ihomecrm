/**
 * Danh mục ít đổi (loại thu chi, toà, phòng): chuyển màn trong 5 phút thì dùng lại, không hỏi máy chủ. Sửa danh mục vẫn
 * thấy ngay: hook ghi tự báo hết hạn, và toà, phòng còn được realtime báo khi máy khác sửa.
 */
export const CATALOG_STALE_MS = 5 * 60_000;
