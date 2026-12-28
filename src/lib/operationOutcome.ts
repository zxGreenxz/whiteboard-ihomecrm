// Mã nằm ở `financialWorkflowError.ts`, tệp mà gần như màn nào cũng đã tải. Tách riêng thì thành một mảnh phải tải nữa, và danh sách
// mảnh trong gói mở app dài thêm hơn 400 byte (đo 28/12/2026, cửa bundle-inventory).
export { hasUnconfirmedResponse, isKnownRejectionCode } from './financialWorkflowError';
