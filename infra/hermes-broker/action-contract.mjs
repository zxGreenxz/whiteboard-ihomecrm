import { webReadKey, webSearch } from './web-read.mjs';
// Mặt tool của thao tác ghi dùng chung (Đợt 1 nền chung, docs/plans/hermes-crm/NEN-CHUNG-THAO-TAC-GHI.md mục 4).
// D1 = A (chủ chọn 21/10): ba tool chung crm_action_list / crm_action_run / crm_action_status (đo 1 830 B tools/list).
// Khuôn B (một tool cho mỗi trang, operation enum) sinh từ CÙNG danh mục: đổi ACTION_TOOL_SHAPE là đủ, lõi chạy,
// rào xác nhận, lý do và SQL không đổi. Câu đầu mỗi mô tả ≤ 60 ký tự có từ khoá ASCII: tool_search của Hermes xếp
// hạng BM25 trên token ASCII và chỉ hiện ~60 ký tự đầu (memory hermes-tool-search-bm25-ascii).
import { ACTION_ID } from './action-catalog.mjs';
import { WEB_ACTION_PAGES } from './web-action-spec.mjs';
import { WEB_PAGES } from './web-pages.mjs';
import { ACTION_INPUT_REASONS, ACTION_REASONS } from './action-reasons.mjs';

export const ACTION_TOOL_SHAPES = Object.freeze(['shared', 'page']);
export const ACTION_TOOL_SHAPE = 'shared';
export const EXPENSE_CREATE_BODY_MAX_BYTES = 65_536;
export const isExpenseBatchCreate = action => action === 'expense.create' || action === 'expense.statement_create';
// Trang crm_action_list lọc được. Đợt 3 học có kiểm duyệt: learning nhận lọc (như probe) nhưng KHÔNG vào enum `page` của tools/list —
// ba tool đang ở 1 999 / 2 000 B, và host không bật trang thì tools/list phải giữ nguyên từng byte (mô hình gọi learning.* theo skill
// chuẩn ihome-crm-bai-hoc / job cron, không cần lọc).
const LISTED_PAGES = Object.freeze(['expense', 'invoice', 'contract', 'task', 'learning']);
const ADVERTISED_PAGES = Object.freeze(LISTED_PAGES.filter(page => page !== 'learning'));
const WEB_GUIDES = new Set(['web', ...WEB_PAGES.map(([id]) => 'web:' + id)]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const freeze = value => {
  if (value && typeof value === 'object') { for (const item of Object.values(value)) freeze(item); Object.freeze(value); }
  return value;
};
// Tool ghi không khai idempotent: requestId tuỳ chọn, thiếu thì connector cấp mã mới ⇒ hai lời gọi y hệt là HAI lệnh.
const annotations = (write) => write
  ? { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false }
  : { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
// Lượt 12 Hợp đồng (rào đồng ý, consent-guard.mjs): thao tác không lùi được đòi thêm consentText = nguyên văn lời đồng ý ở lượt xác nhận.
// 31/10 (hướng dẫn chuẩn infra/hermes-skills): cách xử lý confirmation_required / needs_input nằm đủ ở huongDan của chính kết quả
// (CONFIRM_GUIDANCE, INPUT_GUIDANCE, CONSENT_*), mô tả chỉ nhắc "làm theo huongDan" ⇒ đủ byte cho tên tool cũ + từ khoá ý định
// mà vẫn giữ trần 2 000 B của ba tool (action-tools-budget / action-contract test).
const RUN_GUIDANCE = 'confirmation_required/needs_input = CHƯA ghi: làm theo huongDan. ' +
  'action_rejected: báo đúng detail; detail bảo xem trước lại thì gọi lại không kèm confirmToken, còn lại không thử lại. ' +
  'action_outcome_unknown: crm_action_status cùng requestId, không gọi lại.';

// Sự cố 31/10 (bot owner tìm crm_task_create đã nghỉ, tool_search rỗng ⇒ báo "không khả dụng"): mô tả nêu tên tool cũ mà họ này
// thay (catalog-names.mjs retiredToolNames; official-skills.test.mjs đòi đủ) và từ khoá ý định có dấu + không dấu (tool_search của
// Hermes là BM25 token ASCII, chữ có dấu bị cắt vụn — dạng không dấu mới khớp được). Trần: ba tool 1 997 B, trong tools/list kể cả dấu
// phẩy 1 999 / 2 000 B (31/10) ⇒ thêm tên cũ nào nữa thì co mô tả chỗ khác cùng PR (infra/hermes-skills/README.md).
export const ACTION_LIST_TOOL = freeze({
  name: 'crm_action_list',
  description: 'List CRM write actions: expense, invoice, contract, task. ' +
    'Gọi trước khi từ chối: tạo/giao/huỷ việc (tao giao huy viec), giữ/khoá phòng (giu khoa phong), ' +
    'gia hạn/báo trả HĐ (gia han bao tra hop dong), phiếu chi (phieu chi), thu tiền hoá đơn (thu tien hoa don).',
  inputSchema: { type: 'object', additionalProperties: false, properties: { page: { enum: [null, ...ADVERTISED_PAGES] } } },
  annotations: annotations(false),
});
// The original tool shape remains byte-for-byte stable for hosts that have
// not loaded the web domain. Validation always uses the closed list below.
const WEB_LIST_TOOL = freeze({
  ...ACTION_LIST_TOOL,
  description: 'CRM write actions. page=web: tra trang, quyền, báo cáo, cách ghi. ' +
    'Tạo/giao/huỷ việc (tao giao huy viec), giữ/khoá phòng (giu khoa phong), gia hạn/báo trả HĐ (gia han bao tra hop dong), ' +
    'phiếu chi (phieu chi), thu tiền hoá đơn (thu tien hoa don).',
  inputSchema: { type: 'object', additionalProperties: false, properties: { page: { type: ['string', 'null'] }, search: { type: 'string', maxLength: 100 } } },
});
const listTool = catalog => catalog.pages.some(page => WEB_ACTION_PAGES.includes(page)) ? WEB_LIST_TOOL : ACTION_LIST_TOOL;
export const ACTION_RUN_TOOL = freeze({
  name: 'crm_action_run',
  description: 'Run CRM write action (expense/invoice/contract/task). ' +
    'Thay crm_task_create/crm_task_input_options/crm_task_progress/crm_task_cancel/crm_expense_create/crm_expense_input_options. ' +
    'params theo crm_action_list; tên toà/phòng, tiền số nguyên VND. ' + RUN_GUIDANCE,
  inputSchema: { type: 'object', additionalProperties: false, required: ['action'], properties: {
    action: { type: 'string', pattern: ACTION_ID.source }, params: { type: 'object' },
    requestId: { type: 'string', format: 'uuid' }, confirmToken: { type: 'string' }, consentText: { type: 'string' } } },
  annotations: annotations(true),
});
export const ACTION_STATUS_TOOL = freeze({
  name: 'crm_action_status',
  description: 'CRM write action status by requestId. Thay crm_task_status/crm_expense_status.',
  inputSchema: { type: 'object', additionalProperties: false, required: ['requestId'], properties: { requestId: { type: 'string', format: 'uuid' } } },
  annotations: annotations(false),
});
// Câu đầu (≤ 60 ký tự, ASCII) của tool trang ở khuôn B.
const PAGE_LABELS = Object.freeze({
  ...Object.fromEntries(WEB_ACTION_PAGES.map(page => [page, 'CRM web action ' + page])),
  expense: 'Expense voucher action: create, edit, cancel, approve',
  invoice: 'Invoice payment action: adjust, cancel, meter reading',
  contract: 'Contract lease action: renew, notice, move-out, room lock',
  task: 'Task action: create, update, cancel, follow',
  learning: 'Learning review action: evening digest, approve, reject',
  probe: 'Probe write action for connector tests',
});
/** Khuôn B: một tool cho mỗi trang, operation = phần sau dấu chấm của mã thao tác. */
export function pageActionTool(page, operations) {
  if (!Object.hasOwn(PAGE_LABELS, page) || !Array.isArray(operations) || !operations.length) throw new TypeError('invalid_page_action_tool');
  return freeze({
    name: `crm_${page}_action`,
    description: `${PAGE_LABELS[page]}. ${RUN_GUIDANCE}`,
    inputSchema: { type: 'object', additionalProperties: false, required: ['operation'], properties: {
      operation: { enum: [...operations] }, params: { type: 'object' }, requestId: { type: 'string', format: 'uuid' }, confirmToken: { type: 'string' },
      consentText: { type: 'string' } } },
    annotations: annotations(true),
  });
}

/** Mọi định nghĩa tool của họ thao tác cho một danh mục + khuôn (để broker biết tên; liệt kê còn tuỳ quyền). */
export function actionTools(catalog, shape = ACTION_TOOL_SHAPE) {
  if (!ACTION_TOOL_SHAPES.includes(shape)) throw new TypeError('invalid_action_tool_shape');
  if (shape === 'shared') return [listTool(catalog), ACTION_RUN_TOOL, ACTION_STATUS_TOOL];
  const pages = catalog.pages.map(page => pageActionTool(page, catalog.ids.filter(id => catalog.actions[id].page === page).map(id => id.split('.')[1])));
  return [listTool(catalog), ...pages, ACTION_STATUS_TOOL];
}
/** Tên tool → {op, page?}; undefined nếu không phải tool của họ thao tác ở khuôn này. */
export function actionToolRoute(name, catalog, shape = ACTION_TOOL_SHAPE) {
  if (name === ACTION_LIST_TOOL.name) return { op: 'list' };
  if (name === ACTION_STATUS_TOOL.name) return { op: 'status' };
  if (shape === 'shared') return name === ACTION_RUN_TOOL.name ? { op: 'run' } : undefined;
  const match = typeof name === 'string' ? /^crm_([a-z_]+)_action$/.exec(name) : null;
  return match && catalog.pages.includes(match[1]) ? { op: 'run', page: match[1] } : undefined;
}
/** Tool nào của họ thao tác hiện với kết nối này: không có thao tác nào được cấp ⇒ không hiện gì. */
export function listedActionTools(catalog, effective, shape = ACTION_TOOL_SHAPE) {
  if (catalog.empty || !catalog.any(effective)) return [];
  if (shape === 'shared') return [listTool(catalog), ACTION_RUN_TOOL, ACTION_STATUS_TOOL];
  const pages = catalog.pages.filter(page => catalog.ids.some(id => catalog.actions[id].page === page && catalog.granted(effective, id)));
  return actionTools(catalog, shape).filter(tool => [ACTION_LIST_TOOL.name, ACTION_STATUS_TOOL.name].includes(tool.name) ||
    pages.some(page => tool.name === `crm_${page}_action`));
}

const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const onlyKeys = (value, keys) => plain(value) && Object.keys(value).every(key => keys.includes(key));
// Thu chi lượt 16 (nghiệm thu C3d: bot chép requestId thiếu một ký tự ⇒ invalid_request chung, crm_action_status hỏng theo): requestId sai
// khuôn UUID là lỗi riêng mang số ký tự đã gửi (không bao giờ chuỗi đã gửi) để broker nói rõ.
export class RequestIdShapeError extends TypeError {
  constructor(length) { super('invalid_action_envelope'); this.length = length; }
}
const requestIdOf = value => {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || !UUID.test(value)) throw new RequestIdShapeError(typeof value === 'string' ? Math.min([...value].length, 999) : null);
  return value.toLowerCase();
};
/** Câu tĩnh của invalid_request khi requestId sai khuôn (mcp-http chỉ chuyển đúng câu dựng bằng hàm này). */
export const requestIdShapeDetail = length => `requestId không đúng khuôn UUID (${Number.isSafeInteger(length) ? `${length} ký tự, cần 36` : 'không phải chuỗi'}) — ` +
  'chép NGUYÊN VĂN requestId mà bản xem trước / lệnh gốc trả về; lượt xác nhận kèm confirmToken thì requestId lấy theo token.';
export const isRequestIdShapeDetail = text => {
  if (typeof text !== 'string') return false;
  const count = /^requestId không đúng khuôn UUID \((\d{1,3}) ký tự, cần 36\)/.exec(text);
  return text === requestIdShapeDetail(count ? Number(count[1]) : null);
};
/** Phong bì đối số (đã tách confirmToken). Sai kiểu ở cấp phong bì ⇒ TypeError (invalid_request); mã thao tác lạ
 * KHÔNG lỗi ở đây — broker trả needs_input unknown_action. confirming (lượt 16): lượt có confirmToken — requestId sai khuôn không làm hỏng
 * phong bì (requestIdMalformed), vì requestId của lượt xác nhận lấy theo bản ghi của token. */
export function actionEnvelope(route, args, { confirming = false } = {}) {
  if (route?.op === 'list') {
    if (plain(args) && Object.hasOwn(args, 'search')) {
      const op = webReadKey(args.page);
      if (!onlyKeys(args, ['page', 'search']) || !webSearch(op, args.search)) throw new TypeError('invalid_action_envelope');
      return { op, page: args.page, search: args.search };
    }
    if (!onlyKeys(args, ['page']) || !(args.page === undefined || args.page === null || LISTED_PAGES.includes(args.page) ||
        WEB_GUIDES.has(args.page) || WEB_ACTION_PAGES.includes(args.page) || args.page === 'probe')) throw new TypeError('invalid_action_envelope');
    return { page: args.page ?? null };
  }
  if (route?.op === 'status') {
    if (!onlyKeys(args, ['requestId'])) throw new TypeError('invalid_action_envelope');
    const requestId = requestIdOf(args.requestId);
    if (requestId === undefined) throw new TypeError('invalid_action_envelope');
    return { requestId };
  }
  if (route?.op !== 'run') throw new TypeError('invalid_action_envelope');
  const selector = route.page === undefined ? 'action' : 'operation';
  if (!onlyKeys(args, [selector, 'params', 'requestId', 'consentText']) || typeof args[selector] !== 'string') throw new TypeError('invalid_action_envelope');
  const action = route.page === undefined ? args[selector].trim() : `${route.page}.${args[selector].trim()}`;
  const consentText = consentTextOf(args.consentText);
  let requestId, requestIdMalformed = false;
  try { requestId = requestIdOf(args.requestId); } catch (error) { if (!(confirming && error instanceof RequestIdShapeError)) throw error; requestIdMalformed = true; }
  return { action, params: paramsOf(args.params, action), requestId, ...(requestIdMalformed ? { requestIdMalformed } : {}), ...(consentText === undefined ? {} : { consentText }) };
}
// consentText (lượt 12 Hợp đồng): chỉ lượt xác nhận của thao tác không lùi được mới đọc; vắng / null / trống = không gửi. Không vào params
// hay khoá binding của token (người dùng đáp "ok" sau một câu chưa rõ vẫn xác nhận được đúng bản xem trước đó). Dài quá trần thì rào đồng ý
// trả consent_unclear, không phải lỗi phong bì.
function consentTextOf(value) {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || value.length > 4000) throw new TypeError('invalid_action_envelope');
  return value;
}
// Mô hình đôi khi gửi params là chuỗi JSON. Riêng bảng kê chi có thể chứa tới 30 dòng tiếng Việt.
function paramsOf(value, action) {
  if (typeof value !== 'string') return value;
  if (isExpenseBatchCreate(action) ? Buffer.byteLength(value) > EXPENSE_CREATE_BODY_MAX_BYTES : value.length > 4000) return value;
  if (!value.trim().startsWith('{')) return value;
  try { const parsed = JSON.parse(value); return plain(parsed) ? parsed : value; } catch { return value; }
}

const INPUT_GUIDANCE = 'CHƯA ghi. Hỏi lại người dùng theo detail (không đoán, không tự điền) rồi gọi lại crm_action_run.';
// 31/10 (SOUL dòng 15 + 22, review #369) + 01/11 (ma trận d31: bot hỏi lại lý do "khách ở tiếp", note "quyết toán sau" dù người dùng đã
// nói; review #377): invalid_params ⇒ sửa theo detail rồi gọi lại — phần BOT chọn (tên / kiểu tham số, định dạng ngày, tham số thừa); cụm
// người dùng nói VỀ chính tham số đó (lý do = vì sao) thì dùng / ghép nguyên văn, KHÔNG ghép câu yêu cầu, tên thao tác, chủ ngữ hay từ đệm
// cho đủ khuôn ("302 toà 80 huỷ báo trả, đổi ý" ⇒ không thành lý do "huỷ báo trả, đổi ý" — SOUL dòng 22 cấm "huỷ báo trả", "theo yêu cầu");
// tham số tuỳ chọn họ không nói thì bỏ (ngày thu của invoice.collect ⇒ hôm nay). Giá trị người dùng nói mà ngắn / sai khuôn (lý do chỉ
// "đổi ý", giữ phòng 8 giờ khi chỉ có 6 / 12 / 24) hoặc chưa nói ⇒ hỏi lại, không tự đổi: thao tác ghi thẳng ⇒ chữ / số bot tự đặt vào thẳng
// CRM. Lưới chặn thu tiền (collect-guard) gọi needsInput với askUser ⇒ INPUT_GUIDANCE, không bao giờ câu "sửa … gọi lại".
const PARAMS_GUIDANCE = 'CHƯA ghi. Sửa theo detail rồi gọi lại crm_action_run: phần do bot chọn (tên / kiểu tham số, định dạng ngày, tham số thừa); ' +
  'cụm người dùng nói VỀ chính tham số đó (lý do = vì sao, vd "khách ở tiếp") thì dùng hoặc ghép nguyên văn, KHÔNG ghép câu yêu cầu, tên thao tác, ' +
  'chủ ngữ hay từ đệm cho đủ khuôn; tham số tuỳ chọn họ không nói thì bỏ (vd ngày thu của invoice.collect ⇒ hôm nay). Giá trị người dùng nói mà ' +
  'ngắn / sai khuôn (vd lý do chỉ "đổi ý", giữ phòng 8 giờ) hoặc họ chưa nói ⇒ hỏi lại, không tự đổi, không bịa.';
const UNKNOWN_GUIDANCE = 'CHƯA ghi. Gọi crm_action_list để lấy đúng mã thao tác và khuôn tham số.';
// Đợt 1 xác nhận bằng mã (09/12/2026; sự cố 08/12: mô hình gõ lại 23 dòng params lệch một chữ ⇒ token bị đốt, 0 phiếu): lượt xác nhận chỉ gửi
// action + confirmToken; máy chủ ghi đúng bản đã xem trước (params, requestId theo bản ghi của token).
const CONSENT_GUIDANCE = 'CHƯA ghi; token xác nhận chưa dùng, còn hạn thì dùng lại được. Hỏi người dùng có đồng ý ghi không; họ đồng ý rõ thì gọi lại action + ' +
  'confirmToken (không cần params) kèm consentText = nguyên văn câu trả lời đó. Họ chỉ nói thêm chi tiết hay đổi nội dung thì không gửi xác nhận.';
// Review #606 N1 (người điều phối chốt 09/12/2026 — tiền hỏng theo hướng DỪNG): lượt kèm confirmToken mà params gửi kèm KHÁC bản đã xem ⇒
// connector không biết bên nào sai (chép lệch, token nhầm, hay người dùng vừa đổi) nên huỷ token đã trình và xử lý lượt đó như lượt xem trước
// mới với params vừa gửi; không bao giờ ghi theo token cũ. Kết quả mang câu tĩnh này đứng đầu huongDan.
export const REPLACED_NOTICE = 'Nội dung gửi kèm confirmToken khác bản xem trước trước đó nên CHƯA ghi gì; token cũ đã huỷ.';
const REPLACED_PREVIEW_NOTE = `${REPLACED_NOTICE} Đây là bản xem trước MỚI: đọc lại cho người dùng và xin đồng ý lại (lời đồng ý trước đó không tính cho bản này). `;
// Review #606 N2 + lượt 2: mọi thao tác chỉ giữ MỘT bản xem trước chờ xác nhận cho mỗi kết nối (bản mới thay bản cũ) ⇒ nói trước để mô
// hình không xem trước song song nhiều phòng / phiếu / lô của cùng thao tác. Thao tác khai đích (action-runtime.mjs PREVIEW_TARGETS): một
// bản cho mỗi đích ⇒ TARGET_PREVIEW_NOTE với danh từ đích tĩnh của bảng.
const SINGLE_PREVIEW_NOTE = ' Mỗi lúc chỉ MỘT bản xem trước của thao tác này còn hiệu lực: xem trước bản khác (kể cả phòng, phiếu, lô khác) thì ' +
  'token này huỷ — xác nhận xong bản này rồi mới xem trước bản sau.';
const TARGET_PREVIEW_NOTE = noun => ` Mỗi ${noun} chỉ MỘT bản xem trước của thao tác này còn hiệu lực: xem trước lại cùng ${noun} thì token cũ ` +
  `của ${noun} đó huỷ, chỉ token của bản mới dùng được; ${noun} khác giữ token riêng — xác nhận lần lượt đúng token của từng ${noun}.`;
// Bản xem trước của thao tác không lùi được (lượt 12 Hợp đồng): nói trước rằng lượt xác nhận phải kèm consentText.
const CONSENT_CONFIRM_NOTE = ' Thao tác KHÔNG lùi được: lượt xác nhận phải kèm consentText = NGUYÊN VĂN câu người dùng vừa đáp; họ chỉ bổ sung chi tiết (chưa nói ' +
  'đồng ý) thì hỏi lại "anh/chị đồng ý ghi không?", không gửi xác nhận.';
// PS-K03 (consent-guard.mjs): thao tác reversible có sàn xác nhận (contract.room_lock) cũng đòi consentText, nhưng không nói "không lùi được".
const CONSENT_CONFIRM_NOTE_REVERSIBLE = ' Lượt xác nhận phải kèm consentText = NGUYÊN VĂN câu người dùng vừa đáp SAU khi xem bản này; câu yêu cầu ban đầu, ' +
  'hay câu chỉ chọn / bổ sung giá trị (vd "12 tiếng đi em"), chưa phải đồng ý ⇒ hỏi lại "anh/chị đồng ý không?", không gửi xác nhận.';
const CONFIRM_GUIDANCE = 'CHƯA ghi. Đọc preview cho người dùng (toà, phòng, số tiền, ngày…); chỉ khi họ đồng ý rõ ràng SAU khi xem mới gọi lại crm_action_run ' +
  'CHỈ với action + confirmToken, KHÔNG gửi lại params (máy chủ ghi đúng bản đã xem). Token dùng một lần, hết hạn sau 10 phút; người dùng đổi nội dung thì gọi lại ' +
  'không kèm confirmToken để xem trước lại. Lỗi confirmation_invalid: gọi lại không kèm confirmToken để lấy bản xem trước mới.';
// Thu chi lượt 14 (nghiệm thu 24/10: xác nhận bị confirmation_invalid rồi bot ra bản xem trước mới, lặp): câu TĨNH nói phần nào lệch — danh
// sách đóng, mcp-http chỉ chuyển đúng các câu này (không chứa giá trị đã gửi). Đợt 1 xác nhận bằng mã: params khác bản đã xem không còn là
// confirmation_invalid (token huỷ, lượt đó ra bản xem trước mới — REPLACED_NOTICE) ⇒ bỏ câu "params".
export const CONFIRM_INVALID_DETAILS = Object.freeze({
  request: 'Token thuộc bản xem trước có requestId khác: xác nhận bằng ĐÚNG requestId mà bản xem trước trả về; gọi lại không kèm confirmToken để lấy bản xem trước mới.',
  expired: 'Token xác nhận đã quá 10 phút: gọi lại không kèm confirmToken để lấy bản xem trước mới.',
  unknown: 'Token xác nhận đã dùng (mỗi token một lần) hoặc không đúng: gọi lại không kèm confirmToken để lấy bản xem trước mới.',
  missing_request: 'Thiếu requestId: xác nhận phải gửi kèm requestId của bản xem trước.',
});
export const CONFIRM_INVALID_TEXTS = Object.freeze(Object.values(CONFIRM_INVALID_DETAILS));
/** Kết quả thường "cần thêm thông tin" (KHÔNG phải lỗi MCP — tránh rào 3 lần bị từ chối của Hermes). askUser = true ⇒ luôn
 * INPUT_GUIDANCE (hỏi lại người dùng), kể cả invalid_params — cho lưới chặn mà "tự sửa rồi gọi lại" là ghi sai (collect-guard). */
export function needsInput({ action, reason, detail, candidates, askUser = false }) {
  if (!ACTION_INPUT_REASONS.includes(reason)) throw new TypeError('invalid_needs_input_reason');
  return { outcome: 'needs_input', applied: false, action, reason, detail: typeof detail === 'string' && detail ? detail : ACTION_REASONS[reason].text,
    ...(Array.isArray(candidates) && candidates.length ? { candidates } : {}), huongDan: askUser === true ? INPUT_GUIDANCE : reason === 'unknown_action' ? UNKNOWN_GUIDANCE
      : reason === 'consent_unclear' ? CONSENT_GUIDANCE : reason === 'invalid_params' ? PARAMS_GUIDANCE : INPUT_GUIDANCE };
}
/** consent: false | true (thao tác không lùi được) | 'reversible' (thao tác lùi được có sàn xác nhận — consent-guard.mjs consentRequired).
 * single: bản xem trước này thay mọi bản cũ cùng thao tác (mặc định của runtime — review #606 N2 + lượt 2). target: danh từ đích (chuỗi
 * tĩnh của PREVIEW_TARGETS) ⇒ một bản cho mỗi đích, thắng single. replaced: lượt này là lượt kèm token mà params khác bản đã xem (review
 * #606 N1) ⇒ REPLACED_PREVIEW_NOTE đứng đầu huongDan. */
export function confirmationRequired({ action, requestId, preview, warnings, confirmToken, expiresAt, consent = false, single = false, target, replaced = false }) {
  const base = consent === 'reversible' ? `${CONFIRM_GUIDANCE}${CONSENT_CONFIRM_NOTE_REVERSIBLE}` : consent ? `${CONFIRM_GUIDANCE}${CONSENT_CONFIRM_NOTE}` : CONFIRM_GUIDANCE;
  const scopeNote = typeof target === 'string' ? TARGET_PREVIEW_NOTE(target) : single ? SINGLE_PREVIEW_NOTE : '';
  return { outcome: 'confirmation_required', applied: false, action, requestId, preview, warnings, confirmToken, expiresAt,
    huongDan: `${replaced ? REPLACED_PREVIEW_NOTE : ''}${base}${scopeNote}` };
}
/** Review #606 N1: lượt thay (token đã huỷ) không ra bản xem trước mà ra needs_input (params mới sai khuôn, tên chưa giải…) ⇒ câu
 * REPLACED_NOTICE đứng đầu huongDan; phần còn lại của kết quả giữ nguyên. */
export function withReplacedNotice(result) {
  return { ...result, huongDan: `${REPLACED_NOTICE} ${result.huongDan}` };
}

// Đợt 3: lệnh bảng kê Zalo chờ xác nhận. Không có confirmToken: chỉ tin «ok» thật của người gửi, gắn vào đúng tin xem trước có
// dòng xác nhận (mã) của máy chủ, do worker ghi nhận, mở được lần ghi; mô hình gọi lại với đúng kế hoạch sau khi kênh báo đã xác nhận.
// Đợt 1 xác nhận bằng mã (09/12/2026; sự cố 08/12: lượt ghi sau «ok» phải gõ lại y nguyên mọi dòng, lệch một chữ là bản xem trước mới):
// lượt ghi chỉ gửi orderId. Đợt 3a (09/12/2026, phương án A): bản giữ kế hoạch chuyển xuống SQL (hàm gắn, 20261209083407) — params chỉ
// {orderId} ⇒ SQL áp đúng kế hoạch đã gắn; ảnh lấy theo photoRef của kế hoạch đó (ảnh đã chuẩn bị sống 5 phút — voucher-photo.mjs ⇒ báo
// photo_unavailable thì chuẩn bị lại các ảnh rồi gọi lại vẫn CHỈ {orderId}).
const STATEMENT_ORDER_ONLY = 'khi đó gọi lại với params CHỈ {"orderId"} (CRM giữ đúng kế hoạch đã xem trước, không gõ lại các dòng; báo ảnh hết '
  + 'hạn thì chuẩn bị lại các ảnh của lệnh bằng zalo_stage_voucher_photo rồi gọi lại vẫn chỉ {"orderId"}); ';
// Đợt 4 (05/12/2026) + Đợt 3a: connector dựng sẵn cả tin xem trước (tinXemTruoc: phiếu chi và phiếu thu tách riêng, thực trả, sổ và hạng mục
// từng dòng, chỗ số đọc trên ảnh lệch các dòng, nghi trùng, dòng xác nhận CUỐI) từ bản xem trước đã kiểm khuôn — cả khi không có dòng thu hồi;
// mô hình gửi NGUYÊN VĂN như tin learning.digest. preview chỉ còn phần tóm tắt (số phiếu, số đọc, ngày lập, nghi trùng) để giữ kết quả gọn.
export const STATEMENT_REPLY_GUIDANCE = 'CHƯA ghi phiếu nào. Gửi người dùng ĐÚNG MỘT tin: tinXemTruoc chép NGUYÊN VĂN, không thêm, bớt '
  + 'hay sửa chữ, số, dấu, mã (dòng cuối là dongXacNhan; thiếu hoặc sửa dòng này thì «ok» không có hiệu lực). Không gọi lại thao tác này cho tới '
  + 'khi kênh báo người gửi đã xác nhận; ' + STATEMENT_ORDER_ONLY + 'người dùng sửa nội dung thì gọi lại với kế hoạch đã sửa để lấy bản xem trước '
  + 'và dòng xác nhận mới.';
export function statementAwaitingReply({ action, requestId, preview, text }) {
  const { voucherCount, totals, voucherDate, duplicates, incomes, incomeTotal, incomeMode, line } = preview;
  return { outcome: 'awaiting_reply', applied: false, action, requestId,
    preview: { voucherCount, ...(incomes === undefined ? {} : { incomeCount: incomes.length, incomeMode, incomeTotal }), totals, voucherDate, duplicates },
    tinXemTruoc: text, dongXacNhan: line, huongDan: STATEMENT_REPLY_GUIDANCE };
}
// Đợt 3a: tên / hạng mục / sổ của NHIỀU dòng bảng kê chưa giải ⇒ SQL gom mọi chỗ vào problems ⇒ MỘT câu hỏi cho người gửi.
export const STATEMENT_PROBLEMS_HEAD = n => `Bảng kê còn ${n} chỗ chưa tự giải được; CHƯA ghi phiếu nào. Hỏi người gửi ĐÚNG MỘT tin gộp mọi chỗ dưới `
  + 'đây (không hỏi từng chỗ một), rồi gọi lại với kế hoạch đã sửa theo câu trả lời:';
// Đợt 3a: kết quả đã ghi kèm tinKetQua (máy chủ dựng) ⇒ gửi nguyên văn.
export const STATEMENT_APPLIED_GUIDANCE = 'ĐÃ ghi. Gửi người dùng ĐÚNG MỘT tin: result.tinKetQua chép NGUYÊN VĂN (không thêm, bớt hay sửa chữ, số).';

export const NAME_FIELDS = Object.freeze(['building', 'room', 'jobType', 'customer', 'person', 'voucher', 'invoice', 'category', 'cashbook', 'job',
  'recurrence']);
// unspecified (trang Công việc, Đợt 2b): người dùng chưa nêu trường này (wanted rỗng); candidates là gợi ý để hỏi lại một câu (Q31).
export const NAME_WHYS = Object.freeze(['ambiguous', 'outside_scope', 'not_visible', 'unspecified']);
const LABELS = Object.freeze({ building: 'toà', room: 'phòng', jobType: 'loại việc', customer: 'khách', person: 'người', voucher: 'phiếu', invoice: 'hoá đơn',
  category: 'hạng mục', cashbook: 'sổ quỹ', job: 'việc', recurrence: 'việc định kỳ' });
const CONTROL = /[\x00-\x1f\x7f-\x9f\p{Zl}\p{Zp}]/gu;
const quoted = (value, max = 60) => `'${String(value).replace(CONTROL, ' ').trim().slice(0, max)}'`;
const LIST_PARAM = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
/** detail của name_unresolved từ kết quả hàm giải tên SQL (hermes_write_name_resolve_v1): chỉ chuỗi mô hình gửi + ứng viên mà
 * RLS của người hỏi đã cho thấy. why: ambiguous (≥ 2 trong phạm vi được ghi) / outside_scope (thấy nhưng ngoài phạm vi toà của
 * khoá ghi) / not_visible. Không bao giờ nói "không có": hàm INVOKER không biết điều đó (RLS có thể ẩn đối tượng có thật).
 * listParam (Thu chi lượt 20): tên tham số DANH SÁCH chứa các tên này, chỉ khi thao tác luôn xem trước (runtime suy từ danh mục).
 * ask (review #595, learning.propose): tên chưa nêu luôn hỏi người dùng chọn — không tự chọn gợi ý (quy tắc DẠY cho cả công ty; ứng viên
 * xếp theo thứ tự danh mục, không theo độ khớp). */
export function nameUnresolvedDetail({ field, wanted, why, candidates = [], more = false, listParam, ask = false }) {
  if (!Object.hasOwn(LABELS, field) || typeof wanted !== 'string' || !Array.isArray(candidates) || !(why === undefined || NAME_WHYS.includes(why)) ||
      !(listParam === undefined || (typeof listParam === 'string' && LIST_PARAM.test(listParam))) || typeof ask !== 'boolean') throw new TypeError('invalid_name_detail');
  const label = LABELS[field], Label = `${label[0].toUpperCase()}${label.slice(1)}`;
  const names = candidates.slice(0, 8).map(entry => entry.buildingName ? `${entry.name} (${entry.buildingName})` : entry.name).map(name => String(name).replace(CONTROL, ' ').trim());
  const list = `${names.join(', ')}${more || candidates.length > 8 ? ', …' : ''}`;
  const kind = why ?? (candidates.length ? 'ambiguous' : 'not_visible');
  // C3n (nghiệm thu TC c3m/c3n A14): hạng mục chi có ĐÚNG MỘT gợi ý ⇒ xem trước ngay với gợi ý đó (bản xem trước nêu hạng mục) rồi hỏi đồng ý
  // MỘT lần — người dùng vẫn quyết trên bản xem trước; hỏi riêng "chọn hạng mục X?" rồi mới xem trước làm thừa một lượt hỏi.
  if (!ask && kind === 'unspecified' && field === 'category' && names.length === 1 && !more)
    return `Chưa nêu ${label}; gợi ý duy nhất: ${list} — gọi lại NGAY với category = gợi ý này để lấy bản xem trước rồi hỏi người dùng đồng ý một lần (nêu rõ hạng mục); họ muốn hạng mục khác thì xem trước lại.`;
  // Thu chi lượt 20 (nghiệm thu c3q A04: "sơn lại tường phòng 302" ⇒ gợi ý "Sửa chữa xây dựng, Mua đồ điện máy", câu "hỏi người dùng chọn một"
  // ⇒ người dùng đáp "ok", bot hỏi mãi): NHIỀU gợi ý hạng mục ⇒ như C3n — xem trước ngay với gợi ý hợp nội dung nhất, bản xem trước nêu hạng mục
  // đã chọn và gợi ý còn lại, người dùng vẫn quyết trên bản xem trước. Gợi ý xếp theo độ khớp (gợi ý của hàm dùng chung, rồi số từ nội dung
  // trùng, bằng nhau thì thứ tự danh mục — public.hermes_expense_category_pick_v1). CHỈ hạng mục: người, toà, phòng, sổ, khách … vẫn hỏi chọn.
  if (!ask && kind === 'unspecified' && field === 'category' && names.length)
    return `Chưa nêu ${label}; gợi ý: ${list} (gợi ý đầu khớp nhất) — gọi lại NGAY với category = gợi ý hợp nội dung nhất để lấy bản xem trước, nêu rõ hạng mục đã chọn và gợi ý còn lại; người dùng muốn hạng mục khác thì xem trước lại.`;
  // Công việc (nghiệm thu c3s 28/10 CV-B01: "kiểm đồng hồ điện các toà Nathan quản lý" ⇒ gợi ý loại việc "check, checkin, decor, giặt, làm", câu
  // "hỏi người dùng chọn một" ⇒ người dùng đáp "ok", thừa hai lượt): loại việc cũng là phân loại như hạng mục ⇒ xem trước ngay với loại hợp nội
  // dung nhất, bản xem trước nêu loại việc, người dùng vẫn quyết trên bản xem trước. Gợi ý loại việc KHÔNG xếp theo độ khớp ⇒ không nói "gợi ý đầu".
  if (!ask && kind === 'unspecified' && field === 'jobType' && names.length)
    return `Chưa nêu ${label}; gợi ý: ${list} — gọi lại NGAY với jobType = gợi ý hợp nội dung việc nhất để lấy bản xem trước, nêu rõ loại việc đã chọn; người dùng muốn loại khác thì xem trước lại.`;
  if (kind === 'unspecified') return names.length ? `Chưa nêu ${label}; gợi ý: ${list} — hỏi người dùng chọn một, không tự chọn.` : `Chưa nêu ${label}; hỏi người dùng.`;
  // outside_scope: câu tĩnh, không bao giờ nêu tên ứng viên (SQL không trả tên ngoài phạm vi được ghi; review #253).
  if (kind === 'outside_scope') return `${Label} ${quoted(wanted)} nằm ngoài phạm vi toà mà kết nối được ghi; không làm được ở đó, báo người dùng.`;
  // Thu chi lượt 20 (nghiệm thu c3q G02: lô duyệt 4 mã, mã trùng ⇒ hỏi người dùng từng mã một): mã phiếu mơ hồ của một tham số DANH SÁCH ở thao
  // tác luôn xem trước (expense.approve) — SQL 20261027140949 gom mọi mã mơ hồ của lô vào MỘT kết quả (wanted nối các mã, ứng viên theo từng mã).
  // Bản xem trước nêu từng phiếu ⇒ tự chọn theo bộ lọc người dùng vừa nêu rồi gọi lại ngay là an toàn; chỉ hỏi khi không suy ra được.
  if (kind === 'ambiguous' && names.length && field === 'voucher' && listParam !== undefined)
    return `Mã phiếu ${quoted(wanted, 200)} khớp nhiều phiếu: ${list} — mỗi mã trên chọn MỘT phiếu rồi gọi lại ${listParam} (mã khác giữ nguyên), ghi mã đó dạng ` +
      `'MÃ dd/mm/yyyy' (vd 'PC2610777 05/10/2026') hoặc chép nguyên nhãn ứng viên. Nếu vừa đọc danh sách theo bộ lọc người dùng nêu (vd "dưới 1 triệu", ` +
      'toà, ngày) thì chọn phiếu khớp bộ lọc và gọi lại NGAY — bản xem trước nêu từng phiếu để người dùng đồng ý một lần; chỉ hỏi người dùng chọn khi ' +
      `không suy ra được.${more || candidates.length > 8 ? ' Còn ứng viên chưa nêu: mã chưa có ứng viên ở trên sẽ được nêu ở lượt gọi sau; phiếu cần chọn ' +
        'không có trong danh sách thì ghi kèm ngày / toà.' : ''}`;
  // Thu chi lượt 11 (nghiệm thu): mã phiếu bị dùng lại giữa các toà ⇒ chỉ mã thì không chọn được; SQL nhận mã kèm ngày / toà (hoặc nguyên nhãn
  // ứng viên). Hạng mục là danh mục của cả công ty (không theo toà) ⇒ "không thấy" nghĩa là không có trong danh mục chi dùng được qua bot.
  if (kind === 'ambiguous' && names.length && field === 'voucher')
    return `${Label} ${quoted(wanted)} khớp nhiều: ${list} — hỏi người dùng chọn một, rồi gọi lại với voucherCode kèm ngày hoặc toà của phiếu (vd 'PC2610777 05/10') hoặc chép nguyên nhãn ứng viên.`;
  if (kind === 'ambiguous' && names.length) return `${Label} ${quoted(wanted)} khớp nhiều: ${list} — hỏi người dùng nêu rõ.`;
  if (field === 'category') return `Không có hạng mục ${quoted(wanted)} trong danh mục chi dùng được qua bot (hạng mục hệ thống, hạn chế, cọc, chuyển nội bộ chỉ lập trên web); hỏi người dùng nêu hạng mục khác.`;
  return `Không thấy ${label} ${quoted(wanted)} trong phạm vi quyền của anh/chị; hỏi lại người dùng.`;
}
