// Route to label mapping - covers all routes in App.tsx
export const routeLabels: Record<string, string> = {
  // Theo dõi nhanh
  '/': 'Bảng tin',
  '/building-map': 'Sơ đồ toà nhà',

  // Kênh chat
  '/chat-zalo': 'Chat Zalo',

  // Danh mục dữ liệu
  '/buildings': 'Toà nhà',
  '/apartments': 'Căn hộ',
  '/rooms': 'Căn hộ',
  '/services': 'Dịch vụ',
  '/assets': 'Tài sản',

  // Khách hàng
  '/leads': 'Khách hẹn',
  '/deposits': 'Đặt cọc',
  '/contracts': 'Hợp đồng',
  '/customers': 'Khách hàng',
  '/tenants': 'Khách hàng',
  '/vehicles': 'Phương tiện',

  // Tài chính
  '/meter-readings': 'Ghi chỉ số',
  '/invoices': 'Hoá đơn',
  '/income-expense': 'Thu chi',
  '/payments': 'Thu chi',
  '/chi-tieu': 'Báo chi nhanh',

  // Công việc
  '/tasks': 'Công việc',

  // Thông báo
  '/notifications': 'Thông báo',

  // Báo cáo
  '/reports': 'Báo cáo',
  '/reports/real-estate': 'Báo cáo BĐS',
  '/reports/real-estate/vacant': 'Căn hộ trống',
  '/reports/real-estate/vacant-rooms': 'Căn hộ trống',
  '/reports/real-estate/expiring': 'Căn hộ sắp trống',
  '/reports/real-estate/expiring-contracts': 'Căn hộ sắp trống',
  '/reports/real-estate/renewals-transfers': 'Gia hạn, chuyển nhượng',
  '/reports/real-estate/occupancy': 'Tỉ lệ lấp đầy',
  '/reports/real-estate/promotions': 'Báo cáo khuyến mại',
  '/reports/real-estate/new-leases': 'Báo cáo cho thuê',
  '/reports/real-estate/terminations': 'Báo cáo bỏ trả',
  '/reports/finance': 'Báo cáo Tài chính',
  '/reports/finance/daily-cashbook': 'Sổ quỹ theo ngày',
  '/reports/finance/cash-book': 'Sổ quỹ theo ngày',
  '/reports/finance/cash-flow': 'Dòng tiền',
  '/reports/finance/profit-distribution': 'Báo cáo Lợi Nhuận',
  '/reports/finance/quyet-toan-van-hanh': 'Quyết toán vận hành',
  '/reports/finance/payment-schedule': 'Lịch thanh toán',
  '/reports/finance/overpayment': 'Tiền thừa',
  '/reports/finance/deposits': 'Danh sách tiền cọc',
  '/reports/finance/business-performance': 'Trung tâm Tài chính & Hiệu quả',
  '/reports/finance/analysis': 'Phân tích tài chính',
  '/reports/finance/ban-giao': 'Bàn giao tiền & Đối soát sổ',
  '/reports/finance/thu-ban-giao': 'Chu kỳ Thu — Bàn giao',

  // Cài đặt hệ thống
  '/settings': 'Cài đặt hệ thống',
  '/settings/general': 'Cài đặt chung',
  '/settings/categories': 'Danh mục khác',
  '/settings/categories/bank-accounts': 'Tài khoản ngân hàng',
  '/settings/categories/auto-debt': 'Gạch nợ tự động',
  '/settings/categories/income-expense-types': 'Loại thu chi',
  '/settings/categories/service-quotas': 'Định mức dịch vụ',
  '/settings/meters': 'Đồng hồ công tơ',
  '/quayso/admin': 'Quay số may mắn',
  '/settings/categories/suppliers': 'Nhà cung cấp',
  '/settings/categories/warehouses': 'Kho tài sản',
  '/settings/categories/asset-types': 'Loại tài sản',
  '/settings/categories/asset-movements': 'Lịch sử di chuyển',
  '/settings/categories/asset-maintenance': 'Lịch sử sửa chữa',
  '/settings/categories/hotlines': 'Quản lý Hotline',
  '/settings/categories/general': 'Danh mục chung',
  '/settings/categories/floors': 'Danh sách tầng',
  '/settings/categories/task-types': 'Loại công việc',
  '/settings/templates': 'Mẫu biểu',
  '/settings/signatures': 'Mẫu chữ ký',
  '/settings/organization': 'Tổ chức',
  '/settings/members': 'Thành viên',
  '/settings/roles': 'Mẫu vai trò',
  '/settings/hermes': 'Kết nối Hermes',
  '/settings/ai-routing': 'Nguồn AI',

  // Tài khoản
  '/account': 'Tài khoản',
  '/account/profile': 'Thông tin cá nhân',
  '/account/notifications': 'Cài đặt thông báo',
  '/account/subscription': 'Gói cước',

  // Thông tin khác
  '/faq': 'Câu hỏi thường gặp',
  '/changelog': 'Lịch sử cập nhật',
  '/app-guide': 'Hướng dẫn sử dụng App',
  '/materials': 'Kho vật tư',
  '/materials/purchases': 'Nhập kho',
  '/materials/usages': 'Xuất kho',
  '/materials/adjustments': 'Kiểm kê',
  '/admin/users': 'Quản lý tài khoản',
  '/settings/income-expense-types': 'Loại thu chi',
  '/settings/income-expense-templates': 'Mẫu thu chi',
  '/reports/real-estate/expense-ratio': 'Tỷ lệ chi phí',
  '/finance/chi-phi-theo-toa': 'Chi phí theo tòa',
  '/finance/refund-log': 'Lịch sử hoàn tiền',
  '/bien-dong-so-du': 'Biến động số dư',
  '/reports/coverage': 'Độ phủ dữ liệu',
  '/finance/cashbooks': 'Sổ quỹ',
  '/sale-phong': 'Sale phòng',
  '/finance/personal-wallet': 'Ví cá nhân',
  '/finance/salary': 'Bảng lương',
  '/finance/my-salary': 'Lương của tôi',
  '/dashboard': 'Bảng tin',
  '/cua-van-tay': 'Cửa vân tay',
  '/luu-tru': 'Lưu trữ của tôi',
};
