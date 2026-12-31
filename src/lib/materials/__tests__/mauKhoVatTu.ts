// Dữ liệu giả dùng chung cho các bài nghiệm thu luồng kho vật tư. Mã toà, phòng, người, giá đều bịa.
import type {
  FlowCandidateJob, FlowJob, FlowReview, FlowVoucher, JobMaterialHistory, MatchMaterial, MaterialAiLine,
  MaterialAiReading, MaterialMatchData,
} from '@/types/materialFlow';

const mon = (id: string, name: string, unit: string, lastPrice: number | null, onHand = 0): MatchMaterial => ({
  id, code: null, name, unit, category_id: null, category_name: null, on_hand: onHand,
  avg_unit_cost: lastPrice ?? 0, last_unit_price: lastPrice, last_purchase_on: lastPrice ? '2026-11-20' : null,
});

export const DANH_MUC: MatchMaterial[] = [
  mon('acquy', 'Acquy cửa vân tay', 'cái', 300_000),
  mon('am', 'Ấm Siêu Tốc', 'cái', 150_000),
  mon('bep-hn', 'Bếp Hồng Ngoại', 'cái', null),
  mon('bep-tu', 'Bếp TỪ', 'cái', null),
  mon('bo-xit', 'Bộ vòi xịt toilet', 'bộ', 110_000, 4),
  mon('xa-chen', 'bộ xả bồn rửa chén', 'cái', 81_000),
  mon('xa-mat', 'bộ xả bồn rửa mặt', 'cái', 46_000),
  mon('nhan-xa', 'bộ nhấn xả bồn cầu', 'bộ', 61_000),
  mon('cb', 'CB - cầu dao', 'cái', 76_000),
  mon('sen-lanh', 'Cụm vòi củ sen lạnh', 'cái', 92_000),
  mon('sen-nong', 'Cụm vòi củ sen nóng - lạnh', 'cái', 260_000, 2),
  mon('dau-xit', 'đầu vòi xịt toilet', 'cái', 41_000, 8),
  mon('day-dien', 'dây điện', 'mét', 12_000),
  mon('day-sen', 'dây sen', 'cái', 33_000, -10),
  mon('dong-ho', 'đồng hồ điện', 'cái', 180_000),
  mon('o-cam', 'ổ cắm điện', 'cái', 34_000),
  mon('bong-den', 'bóng đèn', 'cái', 28_000, 3),
  mon('ban-nguyet', 'đèn bán nguyệt', 'cái', 65_000),
  mon('bang-keo', 'băng keo lụa', 'cuộn', 20_000),
  mon('ong-cap', 'ống cấp nước', 'cái', 24_000, -5),
  mon('quat', 'quạt treo tường', 'cái', 240_000, -1),
  mon('t-cau', 'T cầu', 'cái', 60_000, 10),
  mon('the-tu', 'thẻ từ cửa vân tay', 'cái', 13_000, 3),
  mon('tui-thom', 'Túi thơm', 'cái', null, 5),
  mon('voi-bep', 'Vòi bếp ngắn', 'cái', 98_000, 6),
  mon('rua-chen', 'vòi nước bồn rửa chén', 'cái', 97_000, 8),
  mon('rua-mat', 'vòi nước bồn rửa mặt', 'cái', 91_000),
  mon('bat-sen', 'Vòi sen (bát sen)', 'cái', 72_000, 13),
];

export const duLieu = (thay: Partial<MaterialMatchData> = {}): MaterialMatchData => ({
  materials: DANH_MUC, aliases: [], job_history: [], categories: [], ...thay,
});

export const phieu = (thay: Partial<FlowVoucher> = {}): FlowVoucher => ({
  id: 'pc-1', code: 'PC-1', name: 'mua bộ xả bồn rửa chén G03-12AB', notes: null, voucher_date: '2026-12-31',
  total_amount: 80_000, approval_status: 'APPROVED', created_at: '2026-12-31T02:00:00Z', creator_name: 'Người Một',
  building_id: 'toa-1', building_name: 'Toà 12AB', building_code: '12AB', building_is_virtual: false,
  room_id: 'phong-1', room_name: 'G03', type_names: ['Mua đồ điện nước'], attachments: ['anh-1.jpg'], eligible: true,
  review: null, receipt: null, issue: null, jobs: [], ...thay,
});

export const viecGan = (thay: Partial<FlowCandidateJob> = {}): FlowCandidateJob => ({
  id: 'cv-1', code: 'CV-1', title: 'sửa thay bộ xả bồn rửa chén bị rỉ nước', status: 'COMPLETED', type_id: 'loai-sua',
  room_id: 'phong-1', room_name: 'G03', same_room: true, completed_at: '2026-12-31T04:00:00Z', near_on: '2026-12-31',
  assignee_name: 'Người Hai', used: [], ...thay,
});

export const viec = (thay: Partial<FlowJob> = {}): FlowJob => ({
  id: 'cv-1', code: 'CV-1', title: 'sửa thay bộ xả bồn rửa chén bị rỉ nước', status: 'COMPLETED',
  completed_at: '2026-12-31T04:00:00Z', type_id: 'loai-sua', type_name: 'sửa', eligible: true,
  building_id: 'toa-1', building_name: 'Toà 12AB', room_id: 'phong-1', room_name: 'G03', assignee_name: 'Người Hai',
  review: null, used: [], voucher_ids: [], place_used: [], ...thay,
});

export const quyetDinh = (thay: Partial<FlowReview> = {}): FlowReview => ({
  state: null, note: null, expected_on: null, draft: null, ai: null, ai_key: null, ai_model: null, ai_at: null,
  decided_by_name: null, decided_at: null, ...thay,
});

export const dongAi = (thay: Partial<MaterialAiLine> = {}): MaterialAiLine => ({
  text: 'bộ xả bồn rửa chén', source: 'title', material_id: null, new_name: null, unit: null, quantity: null,
  line_total: null, kind: 'goods', confidence: 0.9, ...thay,
});

export const banDocAi = (thay: Partial<MaterialAiReading> = {}): MaterialAiReading => ({
  version: 1, doc_kind: 'bank_transfer', delivery: 'unknown', expected_on: null, vendor_name: null,
  document_total: null, lines: [], note: null, ...thay,
});

export const viecCu = (title: string, items: string[], used_on = '2026-11-15'): JobMaterialHistory => ({
  title, type_id: 'loai-sua', used_on, items: items.map(material_id => ({ material_id, quantity: 1 })),
});
