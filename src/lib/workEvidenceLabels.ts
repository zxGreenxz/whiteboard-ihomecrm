/** Mã chứng cứ của work_ai_day_v1 và work_blocks_v1, dùng chung trên hai màn. */
export const workEvidenceLabels: Record<string, string> = {
  call: "Cuộc gọi",
  job_done: "Xong việc",
  inspection: "Kiểm tra nhà",
  session_open: "Kiểm tra nhà",
  session_done: "Kiểm tra nhà",
  session_photos: "Kiểm tra nhà",
  cash: "Thu tiền",
  payment: "Thu tiền",
  gps: "Vị trí",
  checkin: "Điểm danh",
  crm_action: "Thao tác CRM",
  crm_contracts: "Hợp đồng",
  crm_rooms: "Phòng",
  crm_customers: "Khách hàng",
  crm_invoices: "Lập hoá đơn",
  crm_meter_readings: "Ghi điện nước",
  crm_income_expenses: "Lập phiếu thu chi",
  crm_deposits: "Lập phiếu cọc",
  crm_contract_drafts: "Lập nháp hợp đồng",
  crm_room_turnover_events: "Cập nhật bàn giao phòng",
  crm_zalo_messages: "Gửi tin Zalo",
};

/** Nhận xét lịch trình phân biệt từng bước, Sổ ngày gộp chung một lượt kiểm tra. */
export const workTimelineLabels: Record<string, string> = {
  ...workEvidenceLabels,
  session_open: "Bắt đầu kiểm tra",
  session_photos: "Ảnh kiểm tra",
  session_done: "Xong lượt",
};
