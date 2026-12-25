// Danh mục thao tác ghi của trang THU CHI trên khung chung crm_action_* (Đợt 2; docs/plans/hermes-crm/THU-CHI-THAO-TAC-GHI.md mục 2).
// Thay họ crm_expense_* cũ (TC1: cùng khoá income_expenses.create, họ cũ đã gỡ khỏi connector). Mọi thao tác đi một RPC trang
// public.hermes_expense_write_v1 (vỏ INVOKER SQL-standard → bước ghi DEFINER gọi ĐÚNG hàm ghi web). Toà/phòng/hạng mục/sổ/mã
// phiếu là TÊN như người dùng nói; SQL giải dưới RLS người hỏi (D7). Tiền là số nguyên VND.
//   expense.create — phiếu CHI lập tay, mỗi khoản một phiếu, tối đa 30 khoản cho một lần đồng ý; luôn xem trước (money). Bản xem
//                    trước = chạy thử create_income_expense_v1 trong savepoint rồi lùi ⇒ nói đúng "vào sổ ngay" / "chờ duyệt vì …".
//                    Một đường thu chi (25/12/2026, công tắc thu_chi.mot_duong.v1 của SQL): kèm ảnh + người nhắn giữ sổ ⇒ Đã chi ngay, thiếu ⇒ Chưa chi.
//   expense.note   — ghi chú phiếu (append_income_expense_supplement_v1); không dính tiền ⇒ ghi thẳng (Q2, chính sách never).
//   expense.edit   — sửa phiếu CHI lập tay chưa chi (revise_pending_income_expense_v1); đổi tiền/hạng mục/sổ/toà ⇒ hàm web đòi lý do.
//   expense.cancel — huỷ phiếu CHI lập tay, bắt lý do; phiếu đã chi ⇒ tiền trả lại sổ (bút toán đảo), không khôi phục được.
//   Phiếu THU / phiếu hệ thống / phiếu con định kỳ (cờ TC5 tắt) ⇒ từ chối, chỉ đường web. Khoá income_expenses.edit/.cancel seed TẮT.
//   Ngoại lệ hẹp DUY NHẤT (05/12/2026, Đợt 4): phiếu THU cho khoản thu hồi của chính lệnh bảng kê Zalo (expense.statement_create, incomes),
//   chỉ sau bản xem trước + «ok» thật của người gửi do worker ghi nhận. Không thao tác nào khác (kể cả expense.create) nhận phiếu thu.
//   expense.approve — CHI ≤ 10 phiếu (Mốc 5; khoá income_expenses.approve_vouchers seed TẮT). Tên thao tác giữ nguyên; công ty còn bước duyệt
//                    (công tắc một đường thu chi TẮT) thì SQL hiểu là duyệt + chi như trước.
import { createActionCatalog, defineAction, param } from './action-catalog.mjs';

export const EXPENSE_RPC = 'hermes_expense_write_v1';
export const EXPENSE_CREATE_KEY = 'income_expenses.create';
export const EXPENSE_CREATE_MAX_ITEMS = 30;
// Đợt 4 bot Zalo (09/12/2026): trần ảnh kèm khi lập phiếu chi lẻ (photos của expense.create) — bằng trần của expense.attach_photos và của SQL
// hermes_expense_create_photos_v1 (20261209145315). Ảnh gắn vào phiếu cùng giao dịch với phiếu.
export const EXPENSE_CREATE_MAX_PHOTOS = 6;
// Khuôn ảnh tin nhắn (đã chuẩn bị bằng zalo_stage_voucher_photo) dùng chung cho expense.create và expense.approve.
const messagePhotos = param.list(param.record({ photoRef: param.text(37, 37), sha256: param.text(64, 64), mime: param.text(9, 10),
  bytes: param.int(1, 5 * 1024 * 1024) }), { min: 1, max: EXPENSE_CREATE_MAX_PHOTOS, optional: true });
// Review #611 Ni4: hai mã zimg_ cùng nội dung (người gửi gửi lại cùng một ảnh) ⇒ câu rõ thay vì invalid_request chung của adapter.
const repeatedPhotosProblem = photos => new Set(photos.map(image => image.sha256)).size === photos.length ? null : {
  detail: 'Hai ảnh trong photos có cùng nội dung (cùng sha256), chưa gửi gì; bỏ ảnh trùng rồi gọi lại', askUser: false };
// Review #611 N1: ảnh chỉ đi kèm lô ĐÚNG MỘT khoản. Cổng chi của bot chỉ xét phiếu có ảnh hay không, nên gắn chung ảnh vào mọi phiếu của lô làm
// phiếu không có hoá đơn của mình vẫn qua cổng. Lô nhiều khoản: lập trước rồi gắn ảnh theo mã phiếu (expense.attach_photos), hoặc bảng kê.
// SQL kiểm lại (22023). Khuôn tham số không ràng chéo hai trường ⇒ runtime gọi hàm này ngay sau khi kiểm khuôn, trước mọi I/O (chưa giữ ảnh nào).
export const EXPENSE_CREATE_PHOTO_ITEMS = 1;
/** Câu hỏi lại cho expense.create kèm photos sai luật chéo (nhiều khoản, hai ảnh cùng nội dung) hoặc null. params đã qua validateActionParams. */
export function expenseCreatePhotosProblem(params) {
  if (params?.photos === undefined) return null;
  if (params.items.length !== EXPENSE_CREATE_PHOTO_ITEMS) return {
    detail: `Ảnh đi kèm chỉ nhận khi lập một phiếu, lô này có ${params.items.length} khoản nên chưa lập phiếu nào và chưa giữ ảnh nào; nhiều khoản `
      + 'thì hỏi người dùng lập các phiếu trước (gọi expense.create không kèm photos) rồi gắn ảnh theo mã phiếu bằng expense.attach_photos, hoặc gửi bảng kê',
    askUser: true };
  return repeatedPhotosProblem(params.photos);
}
/** Như trên cho expense.approve (một đường thu chi, 25/12/2026): ảnh kèm theo là chứng từ của MỌI phiếu trong lô nên không giới hạn số phiếu;
 * kèm ảnh nghĩa là chi, nên post=false đi cùng photos là hai ý trái nhau. */
export function expenseApprovePhotosProblem(params) {
  if (params?.photos === undefined) return null;
  if (params.post === false) return {
    detail: 'Có ảnh kèm thì expense.approve là chi phiếu, không đi cùng post=false; chưa gửi gì. Hỏi người dùng có chi luôn không: có thì gọi lại '
      + 'bỏ post, không thì gắn ảnh vào phiếu bằng expense.attach_photos', askUser: true };
  return repeatedPhotosProblem(params.photos);
}
/** Câu cho expense.approve bị SQL trả invalid_params. Chỉ có hai nghĩa: công ty còn bước duyệt (hoặc máy chủ bản cũ) nên chưa nhận ảnh kèm
 * lúc chi; hoặc phiếu chi không còn bước duyệt riêng nên không nhận post=false. Tham số khác đã qua khuôn ⇒ null (câu tĩnh). */
export function expenseApproveRefused(params) {
  if (params?.photos !== undefined) return {
    detail: 'CRM chưa nhận ảnh kèm lúc chi; chưa chi phiếu nào, chưa gắn ảnh nào. Gắn ảnh vào phiếu bằng expense.attach_photos rồi gọi lại '
      + 'expense.approve không kèm photos', askUser: false };
  if (params?.post === false) return {
    detail: 'Phiếu chi không còn bước duyệt riêng, chỉ có Chưa chi và Đã chi; chưa đổi phiếu nào. Hỏi người dùng có chi luôn không: có thì gọi '
      + 'lại bỏ post, không thì phiếu để nguyên Chưa chi', askUser: true };
  return null;
}

export const EXPENSE_CREATE = defineAction({ id: 'expense.create', page: 'expense', key: EXPENSE_CREATE_KEY, class: 'money', rpc: EXPENSE_RPC,
  title: `Lập phiếu CHI (mỗi khoản một phiếu, tối đa ${EXPENSE_CREATE_MAX_ITEMS} khoản một lần đồng ý; photos ảnh Zalo chỉ khi lập MỘT khoản)`,
  params: { items: param.list(param.record({
    buildingName: param.name('building'), roomName: param.name('room', { optional: true }), amount: param.vnd(),
    content: param.text(1, 200), category: param.name('category', { optional: true }), payee: param.text(1, 100, { optional: true }),
    voucherDate: param.date({ optional: true }), voucherDatePhrase: param.text(1, 80, { optional: true, hint: 'NGUYÊN VĂN cụm ngày chi người dùng nói ("thứ hai tuần trước", "cuối tháng trước", "hôm qua"); connector tự đổi ra ngày, ghi đè voucherDate' }),
    period: param.month({ optional: true }), cashbook: param.name('cashbook', { optional: true }),
  }), { min: 1, max: EXPENSE_CREATE_MAX_ITEMS, ceiling: EXPENSE_CREATE_MAX_ITEMS }),
  photos: messagePhotos },
  // Lượt 13 (20261024094809): khoản thuộc luồng hệ thống (hoa hồng, thanh lý / trả tiền thừa cho khách, cọc, lương, chia lợi nhuận, chuyển
  // nội bộ) ⇒ web_only + link màn gốc. Connector cũ vẫn chuyển mã này (mọi mã rejected toàn cục), danh sách ở đây chỉ để crm_action_list nói đúng.
  reasons: ['system_voucher', 'web_only', 'period_locked', 'cashbook_not_held', 'not_allowed', 'state_changed', 'date_out_of_range', 'amount_out_of_range',
    'photo_unavailable', 'photo_upload_failed', 'photo_cleanup_failed'] });

// Lượt 16 (nghiệm thu C3d): mã phiếu bị dùng lại giữa các toà ⇒ buildingName (tuỳ chọn) = toà của phiếu, SQL 20261024210500 dùng để chọn đúng
// phiếu khi mã trùng (approve: một toà cho cả lô). SQL cũ bỏ qua khoá này (vẫn hỏi chọn phiếu như trước) ⇒ không phụ thuộc thứ tự phát hành.
export const EXPENSE_NOTE = defineAction({ id: 'expense.note', page: 'expense', key: EXPENSE_CREATE_KEY, class: 'reversible', rpc: EXPENSE_RPC,
  title: 'Ghi chú vào phiếu thu chi (ghi thẳng; mã trùng giữa các toà ⇒ kèm buildingName)',
  params: { voucherCode: param.name('voucher'), note: param.text(1, 1000), buildingName: param.name('building', { optional: true }) },
  reasons: ['not_found', 'not_allowed'] });

// Mốc 4: chỉ khuôn tham số đã có (name/vnd/text/date) — không thêm byte tools/list (khuôn nằm trong kết quả crm_action_list).
export const EXPENSE_EDIT = defineAction({ id: 'expense.edit', page: 'expense', key: 'income_expenses.edit', class: 'money', rpc: EXPENSE_RPC,
  title: 'Sửa phiếu CHI chưa chi (nêu ≥ 1 trường đổi; buildingName = toà của phiếu khi mã trùng, toà khác ⇒ chuyển toà)',
  params: { voucherCode: param.name('voucher'), amount: param.vnd({ optional: true }), category: param.name('category', { optional: true }),
    content: param.text(1, 200, { optional: true }), payee: param.text(1, 100, { optional: true }), voucherDate: param.date({ optional: true }),
    voucherDatePhrase: param.text(1, 80, { optional: true, hint: 'NGUYÊN VĂN cụm ngày chi người dùng nói ("thứ hai tuần trước", "cuối tháng trước", "hôm qua"); connector tự đổi ra ngày, ghi đè voucherDate' }),
    cashbook: param.name('cashbook', { optional: true }), buildingName: param.name('building', { optional: true }),
    roomName: param.name('room', { optional: true }), reason: param.text(8, 1000, { optional: true }) },
  reasons: ['not_found', 'not_pending', 'reason_required', 'system_voucher', 'web_only', 'period_locked', 'cashbook_not_held', 'not_allowed', 'state_changed'] });

export const EXPENSE_CANCEL = defineAction({ id: 'expense.cancel', page: 'expense', key: 'income_expenses.cancel', class: 'irreversible', rpc: EXPENSE_RPC,
  title: 'Huỷ phiếu CHI lập tay (bắt lý do; đã chi ⇒ tiền trả lại sổ; mã trùng giữa các toà ⇒ kèm buildingName)',
  params: { voucherCode: param.name('voucher'), reason: param.text(8, 1000), buildingName: param.name('building', { optional: true }) },
  reasons: ['not_found', 'not_pending', 'system_voucher', 'web_only', 'strict_mode', 'period_locked', 'cashbook_not_held', 'not_allowed', 'state_changed'] });

// Mốc 5: chi ≤ 10 phiếu (Q8). Khoá Hermes income_expenses.approve_vouchers (seed TẮT), quyền CRM do SQL xét. Một đường thu chi (25/12/2026):
// phiếu chi chỉ còn Chưa chi / Đã chi, nên thao tác này là CHI: tiền ra khỏi sổ cashbook (không nêu ⇒ sổ duy nhất người nhắn giữ, nhiều sổ ⇒ SQL
// hỏi lại), photos là ảnh tin nhắn làm chứng từ cho mọi phiếu của lô (đường ảnh của expense.create). Công tắc TẮT hoặc SQL cũ: cashbook bị bỏ qua
// (chi từ sổ của phiếu, bản xem trước nêu tên sổ), photos bị từ chối, post mặc định true, chưa có ảnh / không giữ sổ ⇒ SQL hạ "chỉ duyệt" và nói rõ
// trong bản xem trước (TC4). Không nêu cashbook / photos ⇒ params y như bản trước.
export const EXPENSE_APPROVE_MAX = 10;
export const EXPENSE_APPROVE = defineAction({ id: 'expense.approve', page: 'expense', key: 'income_expenses.approve_vouchers', class: 'money', rpc: EXPENSE_RPC,
  // Lượt 14: mã trùng giữa các toà ⇒ dùng voucherId của dòng báo cáo expense_vouchers (SQL 20261024120211 nhận UUID).
  title: 'Chi phiếu CHI: tiền ra khỏi sổ người nhắn đang giữ (≤ 10 mã / voucherId của báo cáo; mã trùng ⇒ buildingName)',
  params: { voucherCodes: param.list(param.name('voucher'), { min: 1, max: EXPENSE_APPROVE_MAX }),
    cashbook: param.name('cashbook', { optional: true, hint: 'sổ quỹ chi ra như người dùng nói; họ không nêu thì bỏ trống, CRM tự lấy hoặc hỏi lại' }),
    photos: messagePhotos,
    post: param.bool({ optional: true, hint: 'bỏ trống = chi; false = chỉ duyệt, chỉ khi công ty còn bước duyệt' }),
    buildingName: param.name('building', { optional: true }) },
  reasons: ['not_found', 'not_pending', 'system_voucher', 'web_only', 'evidence_required', 'cashbook_not_held', 'period_locked', 'not_allowed', 'state_changed',
    'photo_unavailable', 'photo_upload_failed', 'photo_cleanup_failed'] });

export const EXPENSE_ADD_PHOTO = defineAction({ id: 'expense.add_photo', page: 'expense', key: 'income_expenses.add_photo',
  class: 'reversible', confirm: 'always', rpc: 'hermes_expense_photo_write_v1',
  title: 'Gắn ảnh Zalo đã chọn vào phiếu thu/chi có sẵn, sau khi xác nhận đúng phiếu và ảnh',
  params: { voucherCode: param.name('voucher'), buildingName: param.name('building', { optional: true }),
    photoRef: param.text(37, 37), sha256: param.text(64, 64), mime: param.text(9, 10),
    bytes: param.int(1, 5 * 1024 * 1024) },
  reasons: ['not_found', 'not_allowed', 'state_changed', 'photo_unavailable', 'photo_upload_failed', 'photo_cleanup_failed'] });

export const EXPENSE_ATTACH_PHOTOS = defineAction({ id: 'expense.attach_photos', page: 'expense', key: 'income_expenses.add_photo',
  class: 'reversible', rpc: 'hermes_voucher_photo_batch_v1',
  title: 'Bổ sung cùng các ảnh Zalo đã chọn cho từng phiếu trong một yêu cầu',
  params: {
    vouchers: param.list(param.record({ voucherCode: param.name('voucher'), buildingName: param.name('building', { optional: true }) }), { max: 10 }),
    photos: param.list(param.record({ photoRef: param.text(37, 37), sha256: param.text(64, 64),
      mime: param.text(9, 10), bytes: param.int(1, 5 * 1024 * 1024) }), { max: 6 }),
  },
  reasons: EXPENSE_ADD_PHOTO.reasons });

// The signed Zalo event and the corresponding CRM grant fix the statement and the two source photos.
// 04/12/2026 (the bot used the service date printed on the photo as the voucher date): vouchers default to today (Vietnam time) and
// count in the month they are entered; the service date belongs in the content. No row carries a date or period
// (STATEMENT_ROW_DATE_FIELDS); one voucherDate / period for the WHOLE table (STATEMENT_TABLE_DATE_FIELDS) is bound only when the
// command message itself says it (SQL 20261204065232 checks the latest command at bind). Change the decision here and in the
// table_keys / row_keys constants of the SQL plan builder.
export const STATEMENT_ROW_DATE_FIELDS = Object.freeze(['voucherDate', 'voucherDatePhrase', 'period']);
export const STATEMENT_TABLE_DATE_FIELDS = Object.freeze(['voucherDate', 'period']);
const statementFields = Object.fromEntries(Object.entries(EXPENSE_CREATE.params.items.item.fields)
  .filter(([key]) => !STATEMENT_ROW_DATE_FIELDS.includes(key)));
const statementTableDates = Object.fromEntries(STATEMENT_TABLE_DATE_FIELDS.map(key => [key, EXPENSE_CREATE.params.items.item.fields[key]]));
// 05/12/2026 (Đợt 4): dòng thu hồi / bù trừ của bảng kê (vd thợ mua lại máy lạnh cũ) ⇒ mỗi dòng một phiếu THU, cùng lệnh, cùng giao dịch với
// các phiếu chi, sau bản xem trước + «ok» thật. Không có sổ, ngày, người nộp trên dòng: sổ và ngày lập là của các phiếu chi trong bảng.
// Tổng các dòng = −totals.offset; số dòng chi + số dòng thu hồi ≤ 30. Không gửi incomes ⇒ như Đợt 3 (khoản thu hồi lập trên web).
// Đợt 3b (09/12/2026): một dòng thu hồi chia cho nhiều toà ⇒ các dòng incomes liền nhau CÙNG sourceRow, mỗi dòng một toà, part 1..n (2 ≤ n ≤ 6);
// dòng không chia không gửi part. Đối chiếu số tính theo dòng gốc (tổng các phần), totals.count vẫn là số dòng CHI.
export const STATEMENT_INCOME_FIELDS = Object.freeze(['sourceRow', 'buildingName', 'roomName', 'amount', 'content', 'category', 'part']);
const statementIncomeFields = Object.fromEntries(STATEMENT_INCOME_FIELDS.map(key => [key,
  key === 'sourceRow' ? param.int(1, Number.MAX_SAFE_INTEGER) : key === 'part' ? param.int(1, 6, { optional: true })
    : EXPENSE_CREATE.params.items.item.fields[key]]));
export const EXPENSE_STATEMENT = defineAction({ id: 'expense.statement_create', page: 'expense',
  key: 'income_expenses.statement_create', class: 'money', rpc: 'hermes_expense_statement_v1',
  title: 'Lập các phiếu chi (và phiếu thu cho dòng thu hồi của chính bảng) kèm ảnh từ lệnh Zalo riêng đã được CRM xác thực',
  params: {
    orderId: param.text(36, 36, { hint: 'UUID của lệnh lập bảng kê trong sự kiện Zalo đã ghép' }),
    items: param.list(param.record({ sourceRow: param.int(1, Number.MAX_SAFE_INTEGER), ...statementFields }),
      { min: 1, max: EXPENSE_CREATE_MAX_ITEMS, ceiling: EXPENSE_CREATE_MAX_ITEMS }),
    incomes: param.list(param.record(statementIncomeFields),
      { min: 1, max: EXPENSE_CREATE_MAX_ITEMS, ceiling: EXPENSE_CREATE_MAX_ITEMS, optional: true }),
    // Đợt 3b: 1..6 ảnh (ảnh bảng kê, có thể kèm ảnh chuyển khoản); mọi ảnh gắn vào mọi phiếu.
    photos: param.list(EXPENSE_ATTACH_PHOTOS.params.photos.item, { min: 1, max: 6 }),
    // paid âm (thu hồi lớn hơn chi) qua được khuôn để expenseStatementTotalsProblem nói đúng lý do từ chối (review #588 Nit 2).
    // Đợt 3a (09/12/2026): expense / offset / paid là số ĐỌC trên ảnh, đọc không được ⇒ null (bỏ khỏi params); lệch hay thiếu không bị từ
    // chối ở đây: SQL so với tổng các dòng, chưa khớp ⇒ bản xem trước nêu chỗ lệch + «ok» (20261209083407).
    totals: param.record({ count: param.int(1, EXPENSE_CREATE_MAX_ITEMS), expense: param.int(1, Number.MAX_SAFE_INTEGER, { optional: true }),
      offset: param.int(-Number.MAX_SAFE_INTEGER, 0, { optional: true }),
      paid: param.int(-Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER, { optional: true }) }),
    ...statementTableDates,
  },
  reasons: [...new Set([...EXPENSE_CREATE.reasons, ...EXPENSE_ADD_PHOTO.reasons, 'request_conflict'])] });

// Đợt 3b (09/12/2026): huỷ CẢ ĐỢT bảng kê vừa ghi (mã BK- trong tin kết quả) — luôn xem trước + confirmToken + câu ĐÁP THUẦN (review #612
// N1, action-runtime.mjs replyFloored); chỉ đợt của chính người gửi, cùng cuộc trò chuyện, trong 24 giờ; tất cả hoặc không (SQL
// 20261209144613, hermes_statement_cancel_v1). Review #612 Q1: khoá Hermes của huỷ phiếu (income_expenses.cancel, như expense.cancel) —
// kết nối tắt quyền huỷ phiếu của bot thì không huỷ được đợt; runtime còn đòi kết nối dùng được expense.statement_create.
export const EXPENSE_STATEMENT_CANCEL = defineAction({ id: 'expense.statement_cancel', page: 'expense', key: 'income_expenses.cancel',
  class: 'irreversible', rpc: 'hermes_expense_statement_cancel_v1', title: 'Huỷ cả đợt bảng kê vừa lập qua Zalo',
  params: { batchCode: param.text(9, 9, { optional: true, hint: 'mã đợt BK-… ở dòng cuối tin kết quả; không Trả lời tin đó thì bỏ trống' }),
    // Review #612 N3: tin Trả lời một tin bot mà kênh báo không còn mã đợt ⇒ true (CRM không tự chọn đợt nào).
    staleReply: param.bool({ optional: true, hint: 'true khi kênh báo tin Trả lời không còn mã đợt' }) },
  reasons: ['statement_batch_none', 'statement_batch_ambiguous', 'statement_batch_expired', 'statement_reply_stale', 'statement_cancelled',
    'statement_cancel_blocked', 'not_allowed', 'state_changed', 'request_conflict'] });

export const EXPENSE_ACTIONS = Object.freeze([EXPENSE_CREATE, EXPENSE_NOTE, EXPENSE_EDIT, EXPENSE_CANCEL, EXPENSE_APPROVE, EXPENSE_ADD_PHOTO, EXPENSE_ATTACH_PHOTOS, EXPENSE_STATEMENT,
  EXPENSE_STATEMENT_CANCEL]);
// Họ tool phiếu chi cũ đã gỡ khỏi connector (TC1): tên cũ → thao tác thay trên khung chung (…_status ⇒ crm_action_status, còn lại
// ⇒ crm_action_run). Không quảng bá, gọi thẳng bị từ chối (action-tools-budget.test.mjs); catalog-names.mjs liệt kê thành tên nghỉ hưu.
export const EXPENSE_RETIRED_TOOLS = Object.freeze({ crm_expense_input_options: EXPENSE_CREATE.id, crm_expense_create: EXPENSE_CREATE.id,
  crm_expense_status: EXPENSE_CREATE.id });
export const expenseCatalog = () => createActionCatalog(EXPENSE_ACTIONS);
