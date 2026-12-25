import { WEB_ACTIONS_SPEC } from '../../infra/hermes-broker/web-action-spec.mjs';

// Hermes-only keys have no CRM catalog entry and need their own label. CRM keys
// keep the shared catalog label; a hint states where the Hermes tool is
// narrower than the CRM page. Display text only: never a grant or a choice.
const LABELS: Readonly<Record<string, string>> = Object.freeze({
  'deposits.reschedule': 'Đổi lịch giữ chỗ, có xem trước',
  'assistant.context.read': 'Xem thông tin phiên và quyền của tôi',
  'assistant.memory.read': 'Xem ghi nhớ công việc CRM được phép',
  'assistant.memory.write': 'Lưu, sửa và quên ghi nhớ công việc CRM của tôi',
  'assistant.memory.supervise': 'Hermes tổng: tra ghi nhớ công việc được chia sẻ của người khác (theo quyền xem người dùng)',
  // Đợt 2: web không có khoá catalog cho hai màn này.
  'assistant.salary.self': 'Xem lương của tôi (như trang Lương của tôi)',
  'assistant.bank_events.read': 'Xem biến động số dư (chỉ super admin, như trang Biến động số dư)',
  // Đợt 1 nền chung thao tác ghi: hai khoá riêng Hermes (seed TẮT; chỉ hiện ở màn tạo kết nối khi đã bật).
  'income_expenses.add_photo': 'Gắn ảnh chứng từ từ Zalo vào một hoặc nhiều phiếu thu chi',
  'income_expenses.statement_create': 'Lập phiếu chi từ một tin Zalo riêng kèm bảng kê và ảnh chứng từ',
  'income_expenses.approve_vouchers': 'Chi phiếu CHI lập tay từ sổ mình giữ (Hermes, tối đa 10 phiếu, luôn xem trước)',
  'assistant.action_probe': 'Thao tác thử của Hermes (chỉ môi trường TEST, chỉ ghi biên nhận)',
  // Đợt 3 Hoá đơn: khoá riêng Hermes của thu tiền (seed TẮT); quyền CRM giao vào là Thu tiền.
  'thu_tien.collect_transfer': 'Ghi khách đã chuyển khoản / thanh toán POS (Hermes, không tiền mặt, có xem trước)',
  // Khoá riêng Hermes của báo cọc / thu thêm có tiền (seed TẮT). Từ 05/11 (#390) crm_sale_action gỡ hai thao tác đó: không công cụ nào dùng khoá.
  'deposits.zalo_confirmed_receipt': 'Lập phiếu cọc và giữ phòng sau khi người dùng xác nhận trên Zalo riêng',
  // Trang Khách hẹn đã gỡ khỏi web (22/12/2026) nên catalog CRM không còn nhãn; registry Hermes đã tắt năm khoá này
  // (20261222225800_hermes_leads_disable_v1). Giữ nhãn vì connector còn khai khoá: bật lại thì màn cấu hình vẫn hiện đúng tên.
  'leads.view': 'Tra khách hẹn (trang Khách hẹn đã gỡ khỏi web)',
  'leads.create': 'Tạo khách hẹn (trang Khách hẹn đã gỡ khỏi web, nên bỏ chọn)',
  'leads.edit': 'Sửa ghi chú khách hẹn (trang Khách hẹn đã gỡ khỏi web, nên bỏ chọn)',
  'leads.delete': 'Xoá khách hẹn (trang Khách hẹn đã gỡ khỏi web, nên bỏ chọn)',
  'leads.convert': 'Chuyển đổi khách hẹn (trang Khách hẹn đã gỡ khỏi web, nên bỏ chọn)',
  'deposits.create_receipt': 'Đã gỡ: báo cọc / thu thêm cọc có tiền (Hermes không còn làm, không công cụ nào dùng khoá này); làm trên web, trang Quản lý cọc (/deposits)',
  // Đợt 3 học có kiểm duyệt: khoá riêng Hermes (seed TẮT); quyền CRM giao vào là users.edit, như trang Bài học chờ duyệt.
  'assistant.learning_review': 'Tin tối "Bài học Hermes chờ duyệt" và duyệt / bỏ bài học qua Zalo (Hermes, luôn xem trước)',
  // Đợt 5 bot Zalo: khoá riêng Hermes (seed TẮT); chỉ tạo đề xuất chờ duyệt, không áp cho ai trước khi quản trị duyệt.
  'assistant.learning_propose': 'Đề xuất quy tắc chung cho cả công ty qua Zalo (Hermes, luôn xem trước; chỉ áp dụng sau khi quản trị duyệt ở tab Bài học)',
});
const HINTS: Readonly<Record<string, string>> = Object.freeze({
  'users.view': 'Hermes: tra tên và mã thành viên đang hoạt động, tối đa 20 kết quả',
  'sale_phong.view_analytics': 'Hermes: thống kê tương tác Sale của công ty trong bảy ngày',
  'dashboard.view': 'Hermes: tóm tắt phòng và hợp đồng theo một tòa được phép xem',
  'dashboard.view_finance': 'Hermes: các chỉ số hóa đơn của một tòa được phép xem',
  'thu_tien.report': 'Hermes: báo cáo làm tròn của một tòa trong tháng hiện tại',
  'auto_debt.view': 'Hermes: xem tình trạng cấu hình công nợ tự động, ẩn số tài khoản',
  'areas.view': 'Hermes: tìm khu vực theo tên hoặc mã',
  'templates.view': 'Hermes: tìm mẫu theo tên hoặc mã, không tải nội dung',
  'settings.view': 'Hermes: xem cài đặt nhắc hợp đồng sắp hết hạn',
  'sale_phong.view': 'Hermes: số ngày báo trước phòng sắp trống',
  ...Object.fromEntries(WEB_ACTIONS_SPEC.map(({ key, title }: { key: string; title: string }) => [key, 'Hermes: ' + title + ', có xem trước'])),
  'tasks.edit': 'Hermes: ghi cập nhật tiến độ công việc (theo dõi/nhắc dùng Xem + Tạo công việc)',
  'tasks.delete': 'Hermes: huỷ công việc khi bạn yêu cầu rõ',
  'customers.create': 'Hermes: tạo khách cá nhân chưa gắn tòa; cần phạm vi Toàn tổ chức',
  'leads.create': 'Hermes: tạo khách hẹn mới chưa gắn tòa; cần phạm vi Toàn tổ chức',
  // Đợt 2 Thu chi: CRM quyết trạng thái phiếu như web (25/12/2026: đủ ảnh và người lập giữ sổ thì Đã chi, thiếu thì Chưa chi).
  'income_expenses.create': 'Hermes: lập phiếu CHI lập tay (luôn xem trước; đủ ảnh và người lập giữ sổ quỹ thì vào sổ ngay, thiếu thì để Chưa chi) và ghi chú phiếu',
  'income_expenses.approve': 'Hermes: không công cụ nào dùng khoá này; chi phiếu qua Hermes dùng khoá riêng "Chi phiếu CHI lập tay từ sổ mình giữ"',
  'rooms.edit': 'Hermes: sửa thông tin Sale phòng theo phiên bản hiện tại; chữ công khai cần duyệt trước',
  'sale_phong.edit': 'Hermes: cập nhật thông tin Sale và chương trình có thời hạn trực tiếp; xem trước nội dung công khai',
  'sale_phong.manage_images': 'Hermes: thay danh sách ảnh phòng bằng URL HTTPS đã tải lên',
  'sale_phong.lock_room': 'Hermes: lock tạm 6/12/24 giờ qua trang Hợp đồng; gỡ lock do bạn tạo, người có quyền Tạo phiếu cọc ở tòa gỡ được cả lock của người khác',
  'deposits.create': 'Hermes: tra phòng và lập phiếu giữ chỗ khi có quyền xác nhận cọc qua Zalo riêng; thu thêm cọc làm trên web, trang Quản lý cọc (/deposits)',
  'deposits.edit': 'Hermes: chỉ tra danh sách phòng và yêu cầu cũ; sửa cọc làm trên web, trang Quản lý cọc (/deposits)',
  'income_expenses.view': 'Hermes: tra phiếu thu/chi, không gồm hạng mục hạn chế, lương, cổ đông',
  'meter_readings.view': 'Hermes: tra chỉ số công tơ theo ngày đọc',
  'deposits.view': 'Hermes: chỉ tổng cọc đang giữ theo tòa, không có chi tiết khách',
  'reports_finance.analysis': 'Hermes: lãi lỗ theo tòa trong kỳ tối đa 366 ngày',
  // Đợt 2 (báo cáo qua mục lục crm_read_report_list): đúng phần web cho bạn xem, giao phạm vi kết nối.
  'reports_finance.payment_schedule': 'Hermes: lịch thanh toán hoá đơn theo tòa được chọn',
  'reports_finance.overpayment': 'Hermes: hoá đơn thu thừa theo tòa được chọn',
  'reports_finance.deposits_report': 'Hermes: báo cáo cọc theo tòa được chọn',
  'thu_tien.view': 'Hermes: thu tiền theo kỳ (đã thu, còn nợ, người thu)',
  'reports_finance.daily_cashbook': 'Hermes: sổ quỹ theo ngày của sổ bạn được xem',
  'reports_finance.cash_flow': 'Hermes: dòng tiền theo tháng, quý',
  'reports_finance.handover_report': 'Hermes: báo cáo bàn giao tiền',
  'reports_finance.collection_cycle': 'Hermes: thu và bàn giao theo chu kỳ',
  'cashbooks.view': 'Hermes: sổ quỹ và chốt sổ bạn được xem; không trả số tài khoản',
  'income_expenses.restricted_view': 'Hermes: lãi lỗ có khoản hạn chế (Hiệu quả kinh doanh) như web',
  'reports_finance.profit_distribution': 'Hermes: BC Doanh thu chi phí, phân bổ lợi nhuận như web',
  'shareholder_profit.view': 'Hermes: lợi nhuận cổ đông đúng phần web cho bạn xem',
  'personal_finance.view': 'Hermes: ví cá nhân của chính bạn',
  'vehicles.view': 'Hermes: tra xe; tên, SĐT chủ xe cần quyền xem khách hàng',
  'materials.view': 'Hermes: kho vật tư (tồn, nhập, xuất, kiểm kê)',
  'warehouses.view': 'Hermes: danh mục kho tài sản',
  'salary.view': 'Hermes: lương người khác khi web cho bạn xem bảng lương',
  'notifications.view': 'Hermes: thông báo của chính bạn',
  'network_center.view': 'Hermes: Network Center (router, cổng, sự cố, thiết bị); tên khách cần quyền xem khách hàng',
  'buildings.view': 'Hermes: tòa, khu, tầng',
  'meters.view': 'Hermes: danh sách công tơ',
  'suppliers.view': 'Hermes: tên nhà cung cấp, không SĐT/địa chỉ',
  'hotline.view': 'Hermes: hotline nội bộ',
  'task_types.view': 'Hermes: loại công việc, không thưởng/lương',
  'service_quotas.view': 'Hermes: định mức dịch vụ',
  'categories.view': 'Hermes: loại thu chi, ẩn hạng mục hạn chế, lương, cổ đông',
  'reports_real_estate.vacant_rooms': 'Hermes: báo cáo phòng trống',
  'reports_real_estate.expiring': 'Hermes: báo cáo hợp đồng sắp hết hạn',
  'reports_real_estate.renewals_transfers': 'Hermes: báo cáo gia hạn, nhượng',
  'reports_real_estate.promotions': 'Hermes: báo cáo khuyến mãi',
  'reports_real_estate.new_leases': 'Hermes: báo cáo hợp đồng mới',
  'reports_real_estate.terminations': 'Hermes: báo cáo thanh lý',
  'reports_real_estate.expense_ratio': 'Hermes: báo cáo tỷ lệ chi phí',
  // Đợt 1 nền chung thao tác ghi (seed TẮT, bật theo từng trang): phần Hermes làm, luôn qua bản xem trước nếu có tiền.
  'income_expenses.edit': 'Hermes: sửa phiếu Chưa chi, có xem trước',
  'income_expenses.cancel': 'Hermes: huỷ phiếu chi lập tay, bắt lý do, có xem trước',
  'meter_readings.create': 'Hermes: ghi chỉ số điện nước, chống trùng tháng, có xem trước',
  'invoices.edit': 'Hermes: điều chỉnh hoá đơn (dòng không có chỉ số), có xem trước',
  'invoices.cancel': 'Hermes: huỷ hoá đơn chưa thu, có xem trước',
  'invoices.approve': 'Hermes: xác nhận đã kiểm tra điều chỉnh hoá đơn do người khác làm (không phải duyệt hoá đơn), có xem trước',
  'contracts.terminate': 'Hermes: báo trả phòng và ghi nhận trả phòng (quyết toán vẫn trên web), có xem trước',
  'contracts.renew': 'Hermes: gia hạn hợp đồng giữ giá, có xem trước',
  'contracts.edit': 'Hermes: thêm, bớt người ở trong hợp đồng, có xem trước',
  'contracts.create': 'Hermes: soạn nháp hợp đồng; người ký trên web',
  'contracts.transfer': 'Hermes: chuyển phòng, có xem trước',
});
const own = (map: Readonly<Record<string, string>>, key: string) => Object.prototype.hasOwnProperty.call(map, key);
export const hermesCapabilityLabel = (key: string): string => (own(LABELS, key) ? LABELS[key] : key);
export const hermesCapabilityHint = (key: string): string | undefined => (own(HINTS, key) ? HINTS[key] : undefined);
