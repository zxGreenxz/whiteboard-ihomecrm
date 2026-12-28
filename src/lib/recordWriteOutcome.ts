// Cửa vào cho nơi ghi bản ghi không phải tiền. Mã nằm ở hai tệp mà gần như màn nào cũng đã tải: tách riêng thì thêm một mảnh phải
// tải và ~180 byte trong gói mở app (cửa bundle-inventory). Nhập TĨNH từ đây, đừng `import()` lúc bấm Lưu: mất mạng đúng lúc đó thì
// trang tự tải lại và chữ đang gõ mất.
export { confirmedRecordBatch, confirmedRecordId, recordWriteBlocked, repeatableWrite, settleZeroRowDelete } from './financialWorkflowError';
export { recordWriteMessage, recordWriteNotice } from './friendlyError';
