// =============================================================================
// vacant-rooms.js — lấy phòng trống của một công ty và đổ về shape Building/Room
// mà bộ dựng bảng (room-list-table.js) đang dùng.
//
// Đây là bản worker của src/pages/phong-trong/supabaseData.ts. Hai bản cùng đọc
// MỘT payload jsonb {areas, buildings, rooms, contact} nên phép map giống nhau;
// khác ba chỗ, đều do worker không phải trình duyệt:
//   • gọi `zalo_phong_trong_cho_worker_v1(org)` thay vì RPC theo token/theo
//     người dùng — worker chạy service-role, không có auth.uid();
//   • không dựng sơ đồ tầng (floors): ảnh bảng không vẽ sơ đồ;
//   • URL ảnh tự ghép từ SUPABASE_URL thay vì qua supabase-js client.
//
// KHÔNG có `saleBonus` ở đây, và đó là chủ ý: RPC phía DB đã không trả
// `sale_bonus_note`. Tiền thưởng sale là dữ liệu nội bộ, mà tin broadcast đi vào
// group Zalo hàng chục người — chặn ở tầng dữ liệu chắc hơn dặn tầng trên nhớ lọc.
// =============================================================================
import { sb, log, SUPABASE_URL } from './ctx.js';
import { roomSaleFacts } from './room-sale-facts.js';

/** Bucket PUBLIC chứa ảnh sale (phòng + toà) — khớp supabaseData.ts. */
const IMAGES_BUCKET = 'room-sale-images';

function urlAnh(pathOrUrl) {
  const s = String(pathOrUrl || '');
  if (!s) return '';
  if (/^https?:\/\//i.test(s) || s.startsWith('data:')) return s;
  return `${SUPABASE_URL}/storage/v1/object/public/${IMAGES_BUCKET}/${s.replace(/^\/+/, '')}`;
}

function publicRoomType(value, hasArea) {
  if (hasArea) return (value || '').trim();
  return (value || '').replace(/(?:phòng\s+)?\d+(?:[.,]\d+)?\s*m(?:²|2|\^2)(?![\p{L}\d])/giu, '')
    .replace(/^\s*[,·|–-]+|[,·|–-]+\s*$/g, '').replace(/\s{2,}/g, ' ').trim();
}

function dsAnh(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.map((x) => urlAnh(x)).filter(Boolean);
}

/** amenities trong DB có 3 dạng: mảng chuỗi, mảng object {name|label}, object cờ. */
function dsTienNghi(raw) {
  if (Array.isArray(raw)) {
    return raw
      .map((a) => (typeof a === 'string' ? a : a && typeof a === 'object' ? String(a.name ?? a.label ?? '') : String(a ?? '')))
      .filter(Boolean);
  }
  if (raw && typeof raw === 'object') return Object.keys(raw).filter((k) => raw[k]);
  return [];
}

/** "2026-09-05" → "5/9" (đúng định dạng cột TÌNH TRẠNG của bảng). */
function ngayNgan(d) {
  if (!d) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(d));
  return m ? `${Number(m[3])}/${Number(m[2])}` : String(d);
}

/**
 * Số để SẮP XẾP phòng (khớp roomSortNo của web, 06/12/2026): chữ số của MÃ phòng trước, rồi
 * của tên. Bản cũ lấy tên trước nên toà 950NK (tên «PARIS 5», mã «503») xếp như phòng 5.
 */
function soPhong(r, duPhong) {
  const so = String(r.code ?? '').replace(/\D/g, '') || String(r.name ?? '').replace(/\D/g, '');
  return so ? Number(so) : duPhong;
}

/**
 * Đổ payload RPC về Building[] (mỗi Building kèm rooms[]).
 * @param {object|null} payload
 * @returns {Array} buildings
 */
export function mapPayloadSangToa(payload) {
  if (!payload || !Array.isArray(payload.buildings)) return [];

  const tenLienHe = payload.contact?.name || 'Quản lý hệ thống';
  const sdtLienHe = payload.contact?.phone || '';
  const chinhSachChung = (payload.sale_policy || '').trim();

  const phongTheoToa = new Map();
  for (const r of payload.rooms ?? []) {
    const arr = phongTheoToa.get(r.building_id) ?? [];
    arr.push(r);
    phongTheoToa.set(r.building_id, arr);
  }

  return payload.buildings.map((b) => {
    // Khu vực chỉ theo địa lý (khớp supabaseData.ts): KHÔNG lùi về `payload.areas` — đó là cụm
    // quản lý nội bộ (HUY, JOEY, NATHAN…), toà trống quận từng hiện «JOEY» cho khách. Không lấy phường.
    const quan = String(b.district ?? '').trim() || 'Khác';
    const diaChi = b.address || quan;
    const tho = phongTheoToa.get(b.id) ?? [];

    const rooms = tho.map((rr, i) => {
      const status = rr.status_public;
      const saleFact = roomSaleFacts({ status, state: rr.sale_state, today: rr.sale_today,
        availableOn: rr.avail_date, expectedReadyOn: rr.expected_ready_on });
      return {
        id: rr.id,
        no: soPhong(rr, (rr.floor ?? 1) * 100 + i + 1),
        code: rr.code || rr.name || String(rr.id).slice(0, 6),
        buildingId: b.id,
        buildingName: b.name,
        buildingArea: quan,
        buildingAddr: diaChi,
        floor: rr.floor ?? 1,
        type: publicRoomType(rr.room_type, (rr.area ?? 0) > 0),
        // Phòng khách pass: giá của khách đè giá thuê gốc (khớp supabaseData.ts).
        price: ((status === 'pass' && rr.pass_price != null ? rr.pass_price : rr.rent_price) ?? 0) / 1_000_000,
        area: Math.round(rr.area ?? 0),
        status,
        amenities: dsTienNghi(rr.amenities),
        availDate: status === 'soon' ? ngayNgan(saleFact.availableOn) : null,
        saleFact,
        images: dsAnh(rr.images),
        description: rr.description || null,
        saleNote: rr.sale_note || null,
        passContactName: rr.pass_contact_name || null,
        passContactPhone: rr.pass_contact_phone || null,
        passSalePolicy: rr.pass_sale_policy || null,
        passAvailDate: status === 'pass' ? ngayNgan(rr.pass_avail_date) : null,
        passContactManager: !!rr.pass_contact_manager,
      };
    });

    return {
      id: b.id,
      code: b.code || '',
      name: b.name,
      area: quan,
      district: quan,
      address: diaChi,
      manager: (b.public_contact_name || '').trim() || tenLienHe,
      phone: (b.public_contact_phone || '').trim() || sdtLienHe,
      // Cấp tài khoản, chép giống nhau trên mọi toà (khớp supabaseData.ts):
      // bảng ảnh đọc để in ô liên hệ và khối chính sách sale chung.
      hotline: sdtLienHe.trim(),
      salePolicy: chinhSachChung,
      mapUrl: (b.public_map_url || '').trim() || null,
      ...(b.image_terms ? { imageTerms: b.image_terms } : {}),
      elecRate: typeof b.elec_rate === 'number' ? b.elec_rate : (b.elec_rate ? Number(b.elec_rate) : null),
      liftLabel: (b.public_lift_type || '').trim() || null,
      lift: !!b.public_lift_type && /máy/i.test(b.public_lift_type),
      policy: '',
      images: dsAnh(b.images),
      floors: [],
      rooms,
      freeCount: rooms.length,
      total: rooms.length,
    };
  });
}

// Chỉ gộp các lần SOẠN đang chờ cùng một RPC. Không giữ dữ liệu sau khi
// RPC kết thúc, không dùng cho bước đối chiếu cuối hoặc kiểm tra trước gửi.
const pendingDrafts = new Map();
async function readRoomPayload(organizationId) {
  const { data, error } = await sb.rpc('zalo_phong_trong_cho_worker_v1', {
    p_organization_id: organizationId,
  });
  if (error) throw new Error(`Không đọc được phòng trống: ${error.message}`);
  if (!Array.isArray(data?.rooms) || !Array.isArray(data?.buildings)) {
    throw new Error('Danh sách phòng trống chưa đầy đủ');
  }
  return data;
}

/**
 * Đọc phòng trống của một công ty — đúng danh sách trang Sale Phòng/link chia sẻ
 * (RPC gộp `get_public_available_rooms` của từng chủ có link còn hiệu lực).
 * @param {string} organizationId
 * @param {{draft?:boolean}} [options]
 * @returns {Promise<{buildings: Array, rooms: Array, hotline: string, trangSale: number|null}>}
 *          `rooms` là danh sách PHẲNG đã kèm tên/địa chỉ toà — engine dùng nó để
 *          soạn tin chi tiết và để tính vân tay thay đổi. `trangSale` = số trang
 *          sale đọc được; 0 nghĩa là công ty chưa có link chia sẻ (không phải hết
 *          phòng); null khi RPC cũ chưa trả khoá này.
 */
export async function docPhongTrong(organizationId, { draft = false } = {}) {
  if (draft && !pendingDrafts.has(organizationId)) {
    pendingDrafts.set(organizationId, readRoomPayload(organizationId)
      .finally(() => pendingDrafts.delete(organizationId)));
  }
  const data = await (draft ? pendingDrafts.get(organizationId) : readRoomPayload(organizationId));
  // Mỗi nơi soạn lọc phòng độc lập, không dùng chung mảng có thể sửa.
  const buildings = mapPayloadSangToa(data);
  const rooms = buildings.flatMap((b) => b.rooms);
  const hotline = data?.contact?.phone || buildings.find((b) => b.phone)?.phone || '';
  log('phòng trống org', String(organizationId).slice(0, 8), '→', rooms.length, 'phòng /', buildings.length, 'toà');
  const trangSale = Number.isInteger(data?.pages) ? data.pages : null;
  return { buildings, rooms, hotline, trangSale };
}
