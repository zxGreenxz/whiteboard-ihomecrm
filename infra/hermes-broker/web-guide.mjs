import { webReadKey, canReadWeb } from './web-read.mjs';
import { WEB_PAGES } from './web-pages.mjs';
import { DOMAIN_READS } from './domain-contract.mjs';
import { W2 } from './wave2-registry.mjs';

// This is navigation metadata, never a grant. Only items from the live
// catalog may be run. A related report is a starting point, not a writer.
const instructions = 'Muốn ghi, chỉ dùng mã trong actions. Gọi crm_action_list với page là phần trước dấu chấm của mã để lấy tham số. ' +
  'Các quyền trên trang là thông tin hướng dẫn. Không suy ra đã có quyền hay đã thực hiện. Báo cáo chỉ đọc.';
const equivalents = new Map([
  ['deposits.reschedule', 'deposits.edit'],
  ['income_expenses.approve_vouchers', 'income_expenses.approve'],
  ['income_expenses.statement_create', 'income_expenses.create'],
  ['thu_tien.collect_transfer', 'thu_tien.collect'],
]);
export function webGuide(page, available, read) {
  if (page === 'web') return {
    pages: WEB_PAGES.map(([key, title, route, rows]) => ({ page: 'web:' + key, title, route, count: rows.length })),
    huongDan: 'Gọi crm_action_list với page của trang cần xem để tra thao tác và báo cáo liên quan.',
  };
  const [, title, route, rows] = WEB_PAGES.find(([key]) => 'web:' + key === page);
  const rights = new Set(rows.map(([key]) => key));
  const allowed = permission => rights.has(permission) && read.includes(permission);
  const filter = webReadKey(page);
  const choices = {
    'dashboard.view': 'Số phòng, phòng đang ở, giữ chỗ và hợp đồng sắp hết hạn 30 ngày của một tòa.',
    'dashboard.view_finance': 'Doanh thu tháng hiện tại và tổng nợ của một tòa.',
    'thu_tien.report': 'Khoản bỏ qua khi thu tiền theo kỳ hóa đơn tháng hiện tại của một tòa.',
  };
  const hint = key => choices[key] ? choices[key] + ' Dùng search là UUID tòa từ crm_read_report buildings.' :
    key === 'users.view' ? 'Tìm thành viên hoạt động theo tên hoặc để trống. Tối đa 20 tên và mã thành viên, không phải mã tài khoản.' :
    key === 'sale_phong.view_analytics' ? 'Để search rỗng. Tổng tương tác của công ty trong 7 ngày tính cả hôm nay, giờ Việt Nam. Không tách theo tòa. Mở hộp cọc chưa có nghĩa là đặt cọc.' :
    key === 'templates.view' ? 'Tìm tên hoặc mã mẫu, tối đa 20 kết quả.' :
    key === 'areas.view' ? 'Tìm khu vực theo tên, tối đa 20 kết quả.' :
    key === 'auto_debt.view' ? 'Để search rỗng để đếm cấu hình và số đang bật.' :
    'Để search rỗng để xem thiết lập hiện tại.';
  const lookup = (key, subpage) => ({ tool:'crm_action_list', page:subpage,
    ...(choices[key] ? { requiredField:'search', source:'crm_read_report / buildings / buildingId' } : { search:'' }),hint:hint(key) });
  return { title, route, huongDan: instructions,
    ...(allowed(filter) && canReadWeb(read,filter) ? {lookup:lookup(filter,page)} : {}),
    ...(page==='web:sale_phong' && canReadWeb(read,'sale_phong.view_analytics') ?
      {analyticsLookup:lookup('sale_phong.view_analytics','web:sale_phong:analytics')} : {}),
    ...(page==='web:dashboard' && canReadWeb(read,'dashboard.view_finance') ?
      {financeLookup:lookup('dashboard.view_finance','web:dashboard:finance')} : {}),
    ...(page==='web:reports_finance' && read.includes('deposits.view') ?
      {relatedSummary:{tool:'crm_read_deposits_held',hint:'Tổng hợp cọc hợp đồng theo tòa. Không có danh sách chi tiết.'}} : {}),
    features: rows.map(([permission, label]) => ({ permission, label })),
    actions: available.filter(a => rights.has(equivalents.get(a.key) ?? a.key))
      .map(({ id, title }) => ({ action: id, title })),
    queries: Object.entries(DOMAIN_READS).filter(([, spec]) => allowed(spec.permission)).map(([name]) => 'crm_read_' + name),
    reports: Object.entries(W2.reports).filter(([, spec]) => allowed(spec.permission)).map(([id]) => id),
  };
}
