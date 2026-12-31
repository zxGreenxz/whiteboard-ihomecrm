// Luồng kho vật tư: phiếu chi mua hàng ⇒ nhập kho ⇒ dùng cho công việc.
// Hình dữ liệu chung của máy chủ (các hàm material_*_v1), phần tính (src/lib/materials) và giao diện.
// Tiền là đồng, số nguyên. Ngày là 'yyyy-mm-dd' theo giờ Việt Nam. Mốc giờ là ISO.

/** Loại chi, loại việc và ngày bắt đầu theo dõi của một công ty. Chưa lưu lần nào thì máy chủ trả mặc định. */
export interface MaterialFlowSettings {
  organization_id: string;
  /** Phiếu chi và công việc trước ngày này không vào danh sách «Cần ghi». */
  start_date: string;
  voucher_type_ids: string[];
  job_type_ids: string[];
  is_default: boolean;
}

/* ───────────── AI đọc phiếu ───────────── */

export type MaterialDocKind = 'shopee_order' | 'shop_bill' | 'bank_transfer' | 'product_photo' | 'other' | 'none';

export interface MaterialAiLine {
  /** Tên món như đọc được trên ảnh hoặc trong tên phiếu. */
  text: string;
  source: 'image' | 'title';
  /** Vật tư có sẵn mà AI chọn, đã đổi từ mã rút gọn về mã thật. */
  material_id: string | null;
  /** Tên gọn AI đề nghị khi danh mục chưa có món này. */
  new_name: string | null;
  unit: string | null;
  quantity: number | null;
  /** Tiền của cả dòng (không phải đơn giá). */
  line_total: number | null;
  /** goods = vật tư; asset = tài sản dùng lâu (máy giặt, tủ…); service = tiền công; fee = phí ship, phí khác. */
  kind: 'goods' | 'asset' | 'service' | 'fee';
  /** 0..1 */
  confidence: number;
}

export interface MaterialAiReading {
  version: 1;
  doc_kind: MaterialDocKind;
  /** Đơn đặt mạng còn chờ giao thì 'not_arrived'. */
  delivery: 'not_arrived' | 'arrived' | 'unknown';
  expected_on: string | null;
  vendor_name: string | null;
  /** Số tiền đọc được trên chứng từ cho đúng phiếu này. */
  document_total: number | null;
  lines: MaterialAiLine[];
  note: string | null;
}

/* ───────────── Bản nháp nhập kho ───────────── */

export interface NewMaterialInput {
  name: string;
  unit: string;
  category_id: string | null;
}

/** Phần dùng ngay của một dòng. `quantity` là TỔNG số món này việc đó cần, không phải số cộng thêm. */
export type LineUse =
  | { target: 'JOB'; job_id: string; quantity: number }
  /** Dùng ngay tại toà / phòng ghi trên phiếu chi, không kèm công việc. */
  | { target: 'PLACE'; quantity: number };

export interface ReceiptDraftLine {
  /** Khoá của dòng trên màn hình, không gửi lên máy chủ. */
  key: string;
  source_text: string;
  origin: 'title' | 'image' | 'manual' | 'saved';
  material_id: string | null;
  new_material: NewMaterialInput | null;
  /** Vì sao chọn món này. */
  match: 'alias' | 'exact' | 'fuzzy' | 'ai' | 'manual' | 'none';
  confidence: number;
  quantity: number | null;
  /** true: số lượng đoán là 1 vì chứng từ không ghi. */
  quantity_guessed: boolean;
  line_total: number | null;
  /** true: tiền chia ước tính từ tổng phiếu, chứng từ không ghi riêng từng món. */
  amount_estimated: boolean;
  use: LineUse | null;
  /** Số người dùng muốn dùng ngay, giữ nguyên trong lúc gõ lại số lượng mua; 'all' = dùng hết. Thiếu thì suy từ `use`. Không gửi lên máy chủ. */
  use_wanted?: number | 'all';
}

export interface ReceiptDraft {
  lines: ReceiptDraftLine[];
  /** Tiền trong phiếu chi không vào kho: phí ship, công thợ, đồ không phải vật tư. */
  outside_amount: number;
  vendor_name: string | null;
  purchase_date: string;
  notes: string | null;
  /** Việc nên làm: nhập kho, để chờ hàng về, không phải vật tư, hoặc cần người xem lại. */
  suggested: 'receive' | 'waiting' | 'skip' | 'review';
  /** Đủ chắc để vào nhóm «nhập các phiếu chắc chắn» mà không cần mở từng phiếu. */
  sure: boolean;
  /** Câu tiếng Việt ngắn nói vì sao chưa chắc. Rỗng khi `sure`. */
  reasons: string[];
}

export interface DraftProblem {
  /** Khoá dòng; null khi lỗi thuộc cả phiếu. */
  key: string | null;
  field: 'material' | 'quantity' | 'amount' | 'use' | 'total' | 'lines' | 'date';
  message: string;
}

/* ───────────── Danh sách «Cần ghi» (material_flow_inbox_v1) ───────────── */

export interface FlowReview {
  /** WAITING = hàng chưa về; SKIP = không phải vật tư / việc không dùng vật tư; null = chưa quyết. */
  state: 'SKIP' | 'WAITING' | null;
  note: string | null;
  expected_on: string | null;
  draft: ReceiptDraft | null;
  ai: MaterialAiReading | null;
  /** Dấu của nội dung phiếu lúc AI đọc (materialAiKey). Khác dấu hiện tại thì bản đọc đã cũ. */
  ai_key: string | null;
  ai_model: string | null;
  ai_at: string | null;
  decided_by_name: string | null;
  decided_at: string | null;
}

export interface FlowReceiptLine {
  id: string;
  material_id: string;
  material_name: string;
  unit: string;
  quantity: number;
  unit_price: number;
  line_total: number;
  source_text: string | null;
  /** Số món đã ghi dùng ngay từ dòng này; 0 = cất kho. */
  used_quantity: number;
  /** Phần thật sự cộng thêm vào phiếu xuất (việc đã ghi sẵn món này thì không cộng trùng). */
  used_added: number;
  used_job_id: string | null;
  used_job_title: string | null;
  /** true: dùng ngay tại toà / phòng của phiếu chi, không kèm việc. */
  used_at_place: boolean;
}

export interface FlowReceipt {
  purchase_id: string;
  code: string;
  purchase_date: string;
  vendor_name: string | null;
  notes: string | null;
  outside_amount: number;
  /** Số tiền phiếu chi lúc nhập kho; khác số tiền hiện tại thì phiếu chi đã bị sửa. */
  voucher_total: number;
  created_by_name: string | null;
  created_at: string;
  lines: FlowReceiptLine[];
}

export interface FlowUsedMaterial {
  material_id: string;
  material_name: string;
  unit: string;
  quantity: number;
  /** Phần ghi tay, không đến từ phiếu nhập nào. Chỉ phần này được trừ vào số cần khi nhập kho. Thiếu thì coi như ghi tay hết. */
  manual_quantity?: number;
}

/** Công việc có thể nhận vật tư của phiếu chi: cùng toà, gần ngày phiếu. */
export interface FlowCandidateJob {
  id: string;
  code: string;
  title: string;
  status: string;
  type_id: string | null;
  room_id: string | null;
  room_name: string | null;
  same_room: boolean;
  completed_at: string | null;
  /** Ngày dùng để so gần xa: lúc xong, chưa xong thì hạn, không có hạn thì lúc tạo. */
  near_on: string;
  assignee_name: string | null;
  /** Vật tư việc này đã ghi. */
  used: FlowUsedMaterial[];
}

export interface FlowVoucher {
  id: string;
  code: string;
  name: string;
  notes: string | null;
  voucher_date: string;
  total_amount: number;
  /** Trạng thái phiếu chi trên máy chủ (đã chi, chưa chi, CANCELLED…). */
  approval_status: string;
  created_at: string;
  creator_name: string | null;
  building_id: string | null;
  building_name: string | null;
  building_code: string | null;
  /** Toà ảo như «Kho Văn Phòng Chung»: mua về để kho, không phải mua cho một toà thật. */
  building_is_virtual: boolean;
  room_id: string | null;
  room_name: string | null;
  type_names: string[];
  /** Ảnh chứng từ như lưu trên phiếu; phiếu con của phiếu tổng lấy thêm ảnh chung. Tối đa 6. */
  attachments: string[];
  /** Phiếu CHI có loại chi đang theo dõi. */
  eligible: boolean;
  review: FlowReview | null;
  receipt: FlowReceipt | null;
  /** CANCELLED: phiếu chi đã huỷ mà vật tư còn trong kho. AMOUNT_CHANGED: tiền phiếu đổi sau khi nhập. */
  issue: 'CANCELLED' | 'AMOUNT_CHANGED' | null;
  jobs: FlowCandidateJob[];
}

/** Công việc đã xong mà chưa trả lời dùng vật tư gì (hoặc việc được hỏi đích danh). */
export interface FlowJob {
  id: string;
  code: string;
  title: string;
  status: string;
  completed_at: string | null;
  type_id: string | null;
  type_name: string | null;
  /** Loại việc đang theo dõi vật tư. */
  eligible: boolean;
  building_id: string | null;
  building_name: string | null;
  room_id: string | null;
  room_name: string | null;
  assignee_name: string | null;
  review: Pick<FlowReview, 'state' | 'note' | 'decided_by_name' | 'decided_at'> | null;
  /** Vật tư đã ghi cho việc. */
  used: FlowUsedMaterial[];
  /** Phiếu chi chưa nhập kho mua cho đúng phòng này (đầy đủ trong `vouchers`). */
  voucher_ids: string[];
  /** Món vừa ghi dùng tại đúng phòng này mà không kèm việc, để khỏi trừ hai lần. */
  place_used: Array<FlowUsedMaterial & { usage_date: string; voucher_code: string | null }>;
}

export interface MaterialFlowCounts {
  voucher_new: number;
  voucher_waiting: number;
  voucher_issue: number;
  jobs: number;
}

export interface MaterialFlowInbox {
  settings: MaterialFlowSettings;
  counts: MaterialFlowCounts;
  vouchers: FlowVoucher[];
  jobs: FlowJob[];
}

/* ───────────── Danh mục để so khớp (material_match_data_v1) ───────────── */

export interface MatchMaterial {
  id: string;
  code: string | null;
  name: string;
  unit: string;
  category_id: string | null;
  category_name: string | null;
  on_hand: number;
  avg_unit_cost: number;
  last_unit_price: number | null;
  last_purchase_on: string | null;
}

export interface MaterialAlias {
  /** Chữ đã gấp bằng foldMaterialText / hermes_name_fold_v1. */
  alias_norm: string;
  material_id: string;
  hits: number;
}

export interface JobMaterialHistory {
  title: string;
  type_id: string | null;
  used_on: string;
  items: Array<{ material_id: string; quantity: number }>;
}

export interface MaterialMatchData {
  materials: MatchMaterial[];
  aliases: MaterialAlias[];
  /** Tối đa 400 việc gần nhất có ghi vật tư. */
  job_history: JobMaterialHistory[];
  categories: Array<{ id: string; name: string }>;
}

/* ───────────── Ghi ───────────── */

export interface ReceiveVoucherLine {
  material_id: string | null;
  new_material: NewMaterialInput | null;
  quantity: number;
  line_total: number;
  source_text: string | null;
  use: LineUse | null;
}

/** material_receive_voucher_v1 */
export interface ReceiveVoucherInput {
  /** Sinh một lần cho mỗi lượt bấm; bấm lại vì rớt mạng thì gửi lại y nguyên. */
  request_id: string;
  voucher_id: string;
  /** Số tiền phiếu chi mà màn hình đang hiện; máy chủ từ chối nếu phiếu vừa đổi tiền. */
  expected_total: number;
  /** Phiếu nhập đang có mà màn hình thấy; null = phiếu chi chưa nhập kho. */
  expected_purchase_id: string | null;
  purchase_date: string;
  vendor_name: string | null;
  notes: string | null;
  outside_amount: number;
  lines: ReceiveVoucherLine[];
}

export interface ReceiveVoucherResult {
  voucher_id: string;
  purchase_id: string;
  purchase_code: string;
  /** true: lần bấm trước đã ghi, lần này không ghi thêm. */
  replayed: boolean;
  /** true: thay phiếu nhập đã có. */
  replaced: boolean;
  line_count: number;
  used: Array<{ usage_id: string; job_id: string | null; material_id: string; quantity: number; added: number }>;
  created_materials: Array<{ id: string; name: string }>;
}

export interface UnreceiveVoucherResult {
  voucher_id: string;
  purchase_id: string;
  /** Số món đã trả lại khỏi các phiếu xuất. */
  usage_removed: number;
}

/** material_job_answer_v1 */
export interface JobAnswerInput {
  job_id: string;
  /** Bộ vật tư ĐẦY ĐỦ của việc sau khi ghi, gồm cả món lấy từ `receive`. */
  lines: Array<{ material_id: string; quantity: number }>;
  /** Phiếu chi nhập kho cùng lúc; mỗi phiếu có dòng `use` trỏ về đúng việc này. */
  receive: ReceiveVoucherInput[];
  /** Vật tư đã ghi mà màn hình đang thấy; rỗng = chưa ghi gì. Máy chủ từ chối khi người khác vừa ghi khác đi. */
  expected_used?: Array<{ material_id: string; quantity: number }>;
}

export interface JobAnswerResult {
  job_id: string;
  usage_id: string | null;
  lines: Array<{ material_id: string; quantity: number; unit_cost_at_usage: number }>;
  received: ReceiveVoucherResult[];
}

/** material_flow_decide_v1. Đúng một trong hai danh sách có phần tử. */
export interface FlowDecideInput {
  voucher_ids?: string[];
  job_ids?: string[];
  /** null = trả về danh sách «Cần ghi». WAITING chỉ dùng cho phiếu chi. */
  state: 'SKIP' | 'WAITING' | null;
  note?: string | null;
  /** Chỉ khi gửi đúng một phiếu chi. */
  expected_on?: string | null;
  draft?: ReceiptDraft | null;
}

export interface FlowDecideResult {
  changed: number;
}
