// Hộp thoại chỉ nhân viên có quyền mới mở (cọc nhanh, khoá phòng). Trang công khai /r/:token
// nạp lười MỘT điểm này thay vì từng hộp: khách không tải mã biểu mẫu/tiền cọc, và hai hộp
// gom chung một chunk nên entry chỉ thêm một tên tệp vào bảng preload (gate:bundle, 06/12/2026).
export { QuickDepositModal } from "./QuickDepositModal";
export { LockRoomModal } from "./LockRoomModal";
