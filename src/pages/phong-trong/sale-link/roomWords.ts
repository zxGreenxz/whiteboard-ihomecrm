/**
 * Đổi dữ liệu phòng thành chữ trên trang link cho sale. Chỉ là hàm thuần để kiểm bằng vitest; dữ liệu trong CRM giữ nguyên,
 * ở đây chỉ gom lại cho dễ đọc (chữ IN HOA, «NLMT», diện tích gõ lẫn trong loại phòng, «Khu phố» trong địa chỉ…).
 */
import type { Building, Room } from '../sampleData';
import { liftCell, salePolicyLines, shortAddress } from '../roomListTable';
import { bonusAmount, mentionsSalePay, readSaleNote } from './saleNote';

export type SaleGroup = 'ready' | 'soon' | 'pass';
export const SALE_GROUPS: { id: SaleGroup; name: string }[] = [
  { id: 'ready', name: 'Trống sẵn' },
  { id: 'soon', name: 'Sắp trống' },
  { id: 'pass', name: 'Khách pass phòng' },
];

export interface PriceRange { id: string; name: string; short: string; test: (price: number) => boolean }
export const ANY_PRICE: PriceRange = { id: 'all', name: 'Mọi giá', short: 'Mọi giá', test: () => true };
export const PRICE_RANGES: PriceRange[] = [
  ANY_PRICE,
  { id: 'lt4', name: 'Dưới 4 triệu', short: 'Dưới 4tr', test: (price) => price > 0 && price < 4 },
  { id: '4-5', name: '4 đến 5 triệu', short: '4–5tr', test: (price) => price >= 4 && price <= 5 },
  { id: 'gt5', name: 'Trên 5 triệu', short: 'Trên 5tr', test: (price) => price > 5 },
];

const lower = (text: string) => text.toLocaleLowerCase('vi-VN');
const upperFirst = (text: string) => text.charAt(0).toLocaleUpperCase('vi-VN') + text.slice(1);
const vnd = (amount: number) => `${Math.round(amount).toLocaleString('vi-VN')}đ`;

/** 3.75 → «3,75». Giá đăng giữ đủ số lẻ, không làm tròn. */
export const priceText = (price: number): string => String(Math.round(price * 1000) / 1000).replace('.', ',');

/** «Quận Gò Vấp» → «Gò Vấp»; «Quận 12» giữ nguyên vì đứng một mình số 12 không ai hiểu. */
const DISTRICT_WORD = String.raw`(?:(?:quận|huyện|thị xã|thành phố|tp)\s+|(?:q|h|tx|tp)\.\s*|q\s*(?=\d))`;
export const areaName = (district: string): string =>
  district.normalize('NFC').trim().replace(new RegExp(String.raw`^${DISTRICT_WORD}(?!\s|\d)`, 'iu'), '');

/** Số nhà, tên đường và phường: bỏ «Khu phố …», thành phố. */
export const placeText = (address: string): string =>
  shortAddress(address).split(', ')
    .filter((part) => !/^(?:khu phố|kp)\.?\s*\d*$/iu.test(part))
    .map((part) => part.replace(/^phường\s+/iu, 'P. '))
    .join(', ');

/** Địa chỉ kèm quận cũ; địa chỉ đã gõ sẵn quận thì không lặp lại. */
export function placeWithArea(address: string, district: string): string {
  const [place, area] = [placeText(address), areaName(district)];
  const bare = (name: string) => lower(name.normalize('NFC').trim()).replace(new RegExp(`^${DISTRICT_WORD}`, 'u'), '');
  return !area || place.split(', ').some((part) => bare(part) === bare(area)) ? place : `${place}, ${area}`;
}

const KEEP_CAPS = /^(?:\d*PN|WC|TV|LED)$/;
/** Chữ thường hết, trừ chữ viết tắt ai cũng quen; «NLMT» viết đủ. */
export function plainWords(text: string): string {
  return text.normalize('NFC')
    .replace(/nnmt/gi, 'nước nóng năng lượng mặt trời')
    .replace(/nlmt/gi, 'năng lượng mặt trời')
    .split(/([\s,.;:()/–-]+)/)
    .map((word) => (KEEP_CAPS.test(word) ? word : lower(word)))
    .join('').replace(/\s+/g, ' ').trim();
}

const AREA_IN_TYPE = /(?:phòng\s+)?\d+(?:[.,]\d+)?(?:\s*[-–—]\s*\d+(?:[.,]\d+)?)?\s*m(?:²|2|\^2)(?![\p{L}\d])/giu;
/** Tách ở dấu phẩy, trừ dấu phẩy thập phân («nệm 1,6m»). */
const byComma = (text: string): string[] => text.split(/,(?!\d)/).map((part) => part.trim()).filter(Boolean);

/** Loại phòng, bỏ diện tích gõ kèm vì diện tích đã ghi riêng. */
function roomKind(room: Pick<Room, 'type' | 'area'>): string {
  const type = room.area > 0 ? room.type.replace(AREA_IN_TYPE, ' ') : room.type;
  return byComma(plainWords(type.replace(/[()]/g, ', ').replace(/\s[-–—]\s/g, ', '))).join(', ');
}

/** Chữ đã khai ở toà thắng cờ thang máy, giống ảnh danh sách gửi Zalo. */
const hasLift = (building: Building): boolean =>
  (liftCell(building)?.kind ?? (building.imageTerms?.elevator ? 'elevator' : 'stairs')) === 'elevator';

/** «Tầng 4 có thang máy, 20 m², cửa sổ giếng trời». */
export function featureText(room: Room, building: Building): string {
  return [
    `Tầng ${room.floor}${room.floor > 1 && hasLift(building) ? ' có thang máy' : ''}`,
    room.area > 0 ? `${room.area} m²` : '',
    roomKind(room),
  ].filter(Boolean).join(', ');
}

const words = (text: string) => lower(text).split(/[^\p{L}\d]+/u).filter(Boolean);
/** Mô tả riêng của phòng; bỏ khi rỗng hoặc khi chỉ lặp lại loại phòng. */
export function noteText(room: Room): string {
  const text = (room.description ?? '').normalize('NFC').replace(/^(?:tầng|lầu)\s*\d+\s*[—–:,-]+\s*/iu, '').trim();
  const known = new Set([...words(roomKind(room)), 'có', 'phòng']);
  return words(text).every((word) => known.has(word)) ? '' : text;
}

/** «máy lạnh, giường, nệm»; rỗng khi toà chưa khai. */
export function amenitiesText(room: Pick<Room, 'amenities'>): string {
  return [...new Set(room.amenities.flatMap((item) => item.split(/\.\s+/)).flatMap(byComma).map(plainWords).filter(Boolean))].join(', ');
}

/** '2026-12-31' → «31/12». */
const dayText = (day: string | null | undefined): string => {
  const found = /^\d{4}-(\d{2})-(\d{2})/.exec(day ?? '');
  return found ? `${found[2]}/${found[1]}` : '';
};

/** Phòng còn đang dọn xếp vào «Sắp trống»: khách chưa vào ở được ngay. */
export function saleGroup(room: Room): SaleGroup {
  if (room.status === 'pass') return 'pass';
  return room.status === 'free' && room.saleFact?.kind !== 'preparing' ? 'ready' : 'soon';
}

/** Chữ trên nhãn ảnh. */
export function statusText(room: Room): string {
  if (room.status === 'pass') return room.passAvailDate ? `Khách pass từ ${room.passAvailDate}` : 'Khách pass';
  if (saleGroup(room) === 'ready') return 'Trống sẵn';
  const day = dayText(room.saleFact?.availableOn) || room.availDate;
  if (room.saleFact?.kind === 'preparing') return day ? `Đang chuẩn bị, dự kiến ${day}` : 'Đang chuẩn bị';
  if (room.saleFact?.kind === 'confirm_notice') return 'Cần hỏi lại ngày trống';
  return day ? `Trống từ ${day}` : 'Sắp trống';
}

/** Ngày trống xa nhất đứng sau; chưa rõ ngày thì xếp cuối nhóm. */
export function byDateThenPrice(a: Room, b: Room): number {
  const day = (room: Room) => (saleGroup(room) === 'soon' ? room.saleFact?.availableOn ?? '9999' : '');
  return day(a).localeCompare(day(b)) || a.price - b.price || a.code.localeCompare(b.code, 'vi', { numeric: true });
}

export interface Cost { name: string; price: string; unit: string }
export function monthlyCosts(building: Building): Cost[] {
  const rates: [string, number | null | undefined, string][] = [
    ['Điện', building.elecRate, 'mỗi kWh'],
    ['Nước', building.imageTerms?.water, 'mỗi người'],
    ['Dịch vụ', building.imageTerms?.service, 'mỗi phòng'],
  ];
  return rates.flatMap(([name, rate, unit]) => (rate && rate > 0 ? [{ name, price: vnd(rate), unit }] : []));
}

const UNIT_PRICE = /\d\s*(?:k|đ|d|đồng|vnđ|vnd|nghìn|ngàn|tr|triệu)?\s*\/\s*\p{L}/iu;
const UTILITY = /(?:^|[^\p{L}])(?:điện|nước|dịch\s*vụ|p?dv)(?!\p{L})|\/\s*(?:kwh?|số|ký|khối|m3|m³)(?!\p{L})/iu;
const isUtilityPrice = (part: string): boolean =>
  UNIT_PRICE.test(part) && !/sạc/iu.test(part) && UTILITY.test(part.replace(/xe(?:\s+(?:máy|đạp))?\s+điện|nước\s+nóng/giu, ' '));
/** «12/3 Đường Mẫu», «12LD», «Nhà thang bộ»: tên toà gõ trước giá điện của toà đó. */
const NAMES_BUILDING = /^(?!24\/)\d+(?:\/\d+)*\p{L}?\s+(?:\p{Lu}\p{L}*\s+\p{Lu}|(?!PN$|WC$)\p{Lu}{2,}$)|^\d+(?!PN$)\p{Lu}{2,}$|^(?:Nhà|nhà|Toà|toà|Tòa|tòa)\s+(?:có\s+)?thang\s/u;

/**
 * Quy định chung chủ tự gõ. Toà đã có đủ giá riêng thì bỏ giá điện, nước, dịch vụ gõ trong này để không hiện hai giá khác
 * nhau; giá khác (xe thứ hai, thú cưng, thêm người) giữ lại.
 */
export function houseRules(building: Building): string[] {
  const priced = monthlyCosts(building).length === 3;
  return salePolicyLines(building.salePolicy).flatMap((line) => {
    let parts = byComma(line.normalize('NFC'));
    if (priced && parts.some(isUtilityPrice)) {
      parts = parts.flatMap((part) => part.split(/\.\s+/)).filter((part, index, all) =>
        part && !isUtilityPrice(part) && !(NAMES_BUILDING.test(part) && all.slice(index).some(isUtilityPrice)));
    }
    const text = parts.join(', ').replace(/\bfree\b/gi, 'miễn phí').replace(/\p{Lu}{2,}/gu, (word) => (KEEP_CAPS.test(word) ? word : lower(word)));
    return parts.length ? [upperFirst(byComma(text).map((part) => part.charAt(0).toLocaleLowerCase('vi-VN') + part.slice(1)).join(', '))] : [];
  });
}

/** Phần của sale. Trang link ai có đường dẫn cũng xem được, nhưng tin chép gửi khách không có phần này. */
export interface SalePay {
  /** Một dòng trên thẻ phòng: «Hoa hồng 30–40%, thưởng 200K». */
  line: string;
  rows: { name: string; value: string }[];
}
export function salePay(room: Room, building: Building): SalePay {
  const { bonus } = readSaleNote(room.saleNote, room.price);
  const amount = bonusAmount(bonus);
  // Khách tự sang phòng thì mức chia theo khách đó khai, không theo bảng hoa hồng của toà.
  const tiers = room.status === 'pass' ? [] : building.imageTerms?.tiers ?? [];
  const rates = [...new Set(tiers.map((tier) => tier.rate_percent))].sort((a, b) => a - b).map((rate) => rate.toLocaleString('vi-VN'));
  const range = rates.length > 1 ? `${rates[0]}–${rates[rates.length - 1]}` : rates[0];
  const short = amount ? `thưởng ${amount % 1_000_000 ? `${(amount / 1000).toLocaleString('vi-VN')}K` : `${amount / 1_000_000} triệu`}` : bonus;
  const passPolicy = room.status === 'pass' ? room.passSalePolicy?.trim() ?? '' : '';
  return {
    line: upperFirst([range ? `hoa hồng ${range}%` : '', short, passPolicy].filter(Boolean).join(', ')),
    rows: [
      ...tiers.map(({ min_months: from, max_months: to, rate_percent: rate }) => ({
        name: `Hợp đồng ${from === to ? from : `${from} đến ${to}`} tháng`, value: `${rate.toLocaleString('vi-VN')}%`,
      })),
      ...(bonus ? [{ name: 'Thưởng thêm', value: amount ? vnd(amount) : bonus }] : []),
      ...(passPolicy ? [{ name: 'Khách đang ở chia', value: passPolicy }] : []),
    ],
  };
}

/** Dòng xanh trên thẻ phòng. */
export function dealText(room: Room): string {
  const { deal, promo } = readSaleNote(room.saleNote, room.price);
  return [deal ? `Còn ${priceText(deal.price)} triệu cho hợp đồng tới ${deal.until}` : '', promo].filter(Boolean).join(', ');
}

/** Dòng xanh có chữ mà tin chép gửi khách không có: phải nhắc sale tự ghi thêm. */
export function offerLeftOut(room: Room): boolean {
  const { deal, promo, toCustomer } = readSaleNote(room.saleNote, room.price);
  return deal !== toCustomer.deal || promo !== toCustomer.promo;
}

/** Ai mở cửa cho khách xem phòng khách đang nhờ sang lại. */
export function passContact(room: Room, building: Building): { byTenant: boolean; title: string; name: string; phone: string } | null {
  if (room.status !== 'pass') return null;
  const phone = room.passContactPhone?.trim() ?? '';
  if (phone && !room.passContactManager) {
    return { byTenant: true, title: 'Hẹn xem: gọi khách đang ở', name: room.passContactName?.trim() || 'Khách đang ở', phone };
  }
  return { byTenant: false, title: 'Hẹn xem: gọi quản lý', name: building.manager || `Quản lý toà ${building.name}`, phone: building.phone };
}

export const roomTitle = (room: Pick<Room, 'code' | 'buildingName'>): string => `Phòng ${room.code} · ${room.buildingName}`;

/**
 * Tin chép gửi khách. Không có hoa hồng, thưởng của sale hay số của khách đang ở; địa chỉ chỉ ghi số nhà ngoài hẻm
 * (12/3 → 12) để khách hẹn qua sale.
 */
export function customerText(room: Room, building: Building): string {
  const { deal, promo } = readSaleNote(room.saleNote, room.price).toCustomer;
  const note = noteText(room);
  const amenities = amenitiesText(room);
  const costs = monthlyCosts(building).map(({ name, price, unit }) => `${name} ${price}/${unit.replace('mỗi ', '')}`);
  const status = saleGroup(room) === 'ready' ? 'Trống sẵn, vào ở ngay'
    : room.status === 'pass' ? (room.passAvailDate ? `Trống từ ${room.passAvailDate}` : '')
      : room.saleFact?.kind === 'confirm_notice' ? 'Sắp trống' : statusText(room);
  return [
    [roomTitle(room), areaName(building.district)].filter(Boolean).join(', '),
    room.price > 0 ? `Giá ${priceText(room.price)} triệu/tháng` : '',
    deal ? `Hợp đồng tới ${deal.until} còn ${priceText(deal.price)} triệu/tháng` : '',
    promo ? `Ưu đãi: ${promo}` : '',
    status,
    featureText(room, building),
    mentionsSalePay(note) ? '' : note,
    amenities ? `Có: ${amenities}` : '',
    costs.map((cost, index) => (index ? lower(cost.charAt(0)) + cost.slice(1) : cost)).join(', '),
    `Địa chỉ: ${placeText(room.buildingAddr).replace(/^(\d+)\/\S*/, '$1')}`,
  ].filter(Boolean).join('\n');
}
