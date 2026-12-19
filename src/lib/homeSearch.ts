// Lõi THUẦN của ô «Tìm phòng, khách, hoá đơn…» trên trang chủ di động.
//
// Ba nhóm kết quả đi ba đường khác nhau, và file này quyết định đường nào chạy:
//   - Phòng   : khớp NGAY trên máy từ danh sách phòng đã tải (vài trăm phòng) — matchRooms.
//   - Khách   : hỏi máy chủ (customer_list_v1, tìm không dấu) — shouldSearchCustomers / customerSearchText.
//   - Hoá đơn : hỏi máy chủ (invoice_list_v1) theo phòng vừa khớp, số tiền hoặc chữ — planInvoiceSearch.
//
// Không gọi mạng, không đụng React: mọi quy tắc ở đây kiểm được bằng test đơn vị.

import { normalizeLoose, splitAliases } from "@/lib/textMatch";
import type { InvoiceFilters } from "@/types/invoice";

/** Số dòng hiện mỗi nhóm; phần còn lại báo bằng dòng «còn N kết quả khác». */
export const HOME_SEARCH_ROOM_LIMIT = 6;
export const HOME_SEARCH_CUSTOMER_LIMIT = 5;
export const HOME_SEARCH_INVOICE_LIMIT = 5;
/** Nhiều phòng cùng khớp hơn ngần này thì chưa tìm hoá đơn theo phòng (xem planInvoiceSearch). */
export const HOME_SEARCH_INVOICE_ROOM_CAP = 50;

const MAX_TOKENS = 6;
const MIN_SERVER_TEXT_LENGTH = 2;
const MIN_BUILDING_PREFIX_LENGTH = 2;
/** Chuỗi ngắn hơn ngần này không được coi là «gõ đúng trọn tên toà» (xem matchRooms). */
const MIN_EXACT_BUILDING_LENGTH = 3;
const HAS_LETTER = /[a-z]/;
const NO_MATCH = Number.POSITIVE_INFINITY;

/**
 * Mức khớp của một phòng, số nhỏ đứng trước:
 *   0 đúng tên phòng · 1 tên phòng bắt đầu bằng chữ đã gõ · 2 tên phòng chứa chữ đã gõ
 *   3 chỉ khớp toà (gõ «44TL» ⇒ các phòng của toà đó).
 */
export type RoomMatchTier = 0 | 1 | 2 | 3;
const TIER_BUILDING_ONLY: RoomMatchTier = 3;

/** Phần của một phòng mà bộ khớp cần; RoomWithRelations của useRooms thoả sẵn. */
export interface SearchableRoom {
  id: string;
  name?: string | null;
  code?: string | null;
  building?: { name?: string | null; code?: string | null } | null;
}

export interface RoomMatch<T extends SearchableRoom> {
  room: T;
  tier: RoomMatchTier;
}

export interface RoomSearchResult<T extends SearchableRoom> {
  /** Tối đa `limit` phòng, khớp chặt nhất trước; cùng mức thì giữ thứ tự danh sách gốc (toà rồi phòng). */
  matches: RoomMatch<T>[];
  /** Tổng số phòng khớp (để báo «còn N phòng khác»). */
  total: number;
  /** Phòng thuộc mức khớp chặt nhất — hoá đơn được tìm theo đúng nhóm này. */
  bestTierRoomIds: string[];
}

/** Bỏ dấu, hạ chữ thường rồi bỏ mọi ký tự không phải chữ/số: «A-01» ⇒ «a01», «LONDON 3» ⇒ «london3». */
export function compactSearchText(value: string | null | undefined): string {
  return normalizeLoose(value).replace(/[^a-z0-9]+/g, "");
}

const WORD_SEPARATOR = /[\s\-_/.,;:|·]+/;
/** Từ đệm người ta quen gõ trước số phòng / tên toà («phòng 101», «p 101», «toà 44TL»). */
const FILLER_WORDS: ReadonlySet<string> = new Set(["phong", "p", "toa"]);
/**
 * «P101», «p.101»: chữ «p» dính liền trước số phòng. Đòi ít nhất hai chữ số để mã toà kiểu «P3»
 * không bị đọc thành «3» rồi khớp mọi phòng có số 3.
 */
const ROOM_PREFIX = /^p(?=\d{2})/;

function tokenize(query: string, separator: RegExp): string[] {
  const tokens = normalizeLoose(query)
    .split(separator)
    .map((part) => part.replace(/[^a-z0-9]+/g, ""))
    .filter((part) => part.length > 0);
  // Bỏ từ đệm, trừ khi cả chuỗi chỉ có từ đệm (gõ «p» để tìm các phòng tên bắt đầu bằng P).
  const meaningful = tokens.filter((token) => !FILLER_WORDS.has(token));
  return (meaningful.length > 0 ? meaningful : tokens).slice(0, MAX_TOKENS);
}

/**
 * Vài cách đọc cho cùng một chuỗi, phòng khớp theo cách nào tốt hơn thì lấy:
 *   - chỉ tách ở khoảng trắng: giữ được tên phòng có gạch («A-01» ⇒ một từ «a01»);
 *   - tách cả ở gạch/chấm/phẩy: đọc được «101-44TL» là phòng 101 của toà 44TL;
 *   - bỏ chữ «p» dính trước số: «P101» vẫn ra phòng «101» (toà đặt tên «P101» thì khớp ở cách đầu).
 */
function tokenizations(query: string): string[][] {
  const bySpace = tokenize(query, /\s+/);
  const variants = [bySpace, tokenize(query, WORD_SEPARATOR), bySpace.map((token) => token.replace(ROOM_PREFIX, ""))];
  const seen = new Set<string>();
  return variants.filter((tokens) => {
    const key = tokens.join(" ");
    if (tokens.length === 0 || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

interface RoomIndexEntry<T extends SearchableRoom> {
  room: T;
  name: string;
  code: string;
  buildingName: string;
  buildingAliases: string[];
  /** Từng từ của tên toà («DEMO Toà B» ⇒ demo, toa, b) — chỉ dùng để THU HẸP khi đã có từ khớp tên phòng. */
  buildingWords: string[];
}

export type RoomSearchIndex<T extends SearchableRoom> = ReadonlyArray<RoomIndexEntry<T>>;

/** Chuẩn hoá một lần cho cả danh sách; gõ mỗi phím chỉ còn so chuỗi. */
export function buildRoomSearchIndex<T extends SearchableRoom>(rooms: readonly T[]): RoomSearchIndex<T> {
  return rooms.map((room) => {
    const name = compactSearchText(room.name);
    const code = compactSearchText(room.code);
    return {
      room,
      name,
      code: code === name ? "" : code,
      buildingName: compactSearchText(room.building?.name),
      // Mã toà có thể là nhiều bí danh cách nhau dấu phẩy («Chung, VP»).
      buildingAliases: splitAliases(room.building?.code).map(compactSearchText).filter(Boolean),
      buildingWords: normalizeLoose(room.building?.name).split(WORD_SEPARATOR).map(compactSearchText).filter(Boolean),
    };
  });
}

const HAS_DIGIT = /\d/;

function roomTokenScore<T extends SearchableRoom>(token: string, entry: RoomIndexEntry<T>): number {
  if (token === entry.name || (entry.code !== "" && token === entry.code)) return 0;
  if (entry.name.startsWith(token) || (entry.code !== "" && entry.code.startsWith(token))) return 1;
  // «Chứa» chỉ áp cho từ có chữ số («101» ⇒ «P101»). Từ toàn chữ mà cho khớp ở giữa thì gõ tên
  // người («lin») sẽ lôi cả phòng «BERLIN» ra, và hoá đơn bị tìm theo phòng thay vì theo tên.
  if (HAS_DIGIT.test(token) && (entry.name.includes(token) || (entry.code !== "" && entry.code.includes(token)))) {
    return 2;
  }
  return NO_MATCH;
}

function buildingTokenScore<T extends SearchableRoom>(token: string, entry: RoomIndexEntry<T>): number {
  if (token === entry.buildingName || entry.buildingAliases.includes(token)) return 0;
  if (token.length < MIN_BUILDING_PREFIX_LENGTH) return NO_MATCH;
  if (entry.buildingName.startsWith(token) || entry.buildingAliases.some((alias) => alias.startsWith(token))) {
    return 1;
  }
  return NO_MATCH;
}

/** Khớp một TỪ trong tên toà nhiều từ: đúng cả từ, hoặc (từ 2 ký tự) là đầu của một từ. */
function buildingWordMatches<T extends SearchableRoom>(token: string, entry: RoomIndexEntry<T>): boolean {
  if (entry.buildingWords.includes(token)) return true;
  return token.length >= MIN_BUILDING_PREFIX_LENGTH && entry.buildingWords.some((word) => word.startsWith(token));
}

/**
 * Mọi từ phải khớp phòng hoặc toà. Từ chỉ khớp toà dùng để thu hẹp; mức khớp là của các từ
 * rơi vào tên phòng. Không từ nào rơi vào tên phòng ⇒ «chỉ khớp toà», và khi đó mọi từ phải khớp
 * TÊN/BÍ DANH toà tính từ đầu: khớp lẻ một từ giữa tên («văn» trong «Kho Văn Phòng») chỉ được
 * dùng để thu hẹp, không đủ để lôi cả toà ra — đó thường là tên người.
 */
function tierForTokens<T extends SearchableRoom>(tokens: readonly string[], entry: RoomIndexEntry<T>): number {
  let worstRoomOnly = -1;
  let bestEither = NO_MATCH;
  let leansOnBuildingWord = false;
  for (const token of tokens) {
    const roomScore = roomTokenScore(token, entry);
    const byName = buildingTokenScore(token, entry) !== NO_MATCH;
    const building = byName || buildingWordMatches(token, entry);
    if (roomScore === NO_MATCH) {
      if (!building) return NO_MATCH;
      if (!byName) leansOnBuildingWord = true;
    } else if (building) bestEither = Math.min(bestEither, roomScore);
    else worstRoomOnly = Math.max(worstRoomOnly, roomScore);
  }
  if (worstRoomOnly >= 0) return worstRoomOnly;
  if (bestEither !== NO_MATCH) return bestEither;
  return leansOnBuildingWord ? NO_MATCH : TIER_BUILDING_ONLY;
}

function tierForEntry<T extends SearchableRoom>(
  whole: string,
  variants: readonly string[][],
  entry: RoomIndexEntry<T>,
): number {
  if (entry.name === "") return NO_MATCH;
  // «london 3», «a 01»: gõ rời vẫn là đúng tên phòng.
  if (whole === entry.name || (entry.code !== "" && whole === entry.code)) return 0;
  // Tên toà nhiều từ («Kho Văn Phòng»): gõ liền từ đầu tên («kho van») là khớp toà. Chỉ nhận từ
  // ĐẦU tên — cho khớp từng từ ở giữa thì «văn», «phong» (tên người) sẽ lôi cả toà này ra.
  let best: number =
    whole.length >= MIN_BUILDING_PREFIX_LENGTH && entry.buildingName.startsWith(whole) ? TIER_BUILDING_ONLY : NO_MATCH;
  for (const tokens of variants) best = Math.min(best, tierForTokens(tokens, entry));
  return best;
}

/**
 * Khớp phòng theo tên phòng, có thể kèm tên/mã toà theo thứ tự bất kỳ:
 * «101», «44TL 101», «101-44TL», «a01», «london 3», «44TL».
 */
export function matchRooms<T extends SearchableRoom>(
  index: RoomSearchIndex<T>,
  query: string,
  limit: number = HOME_SEARCH_ROOM_LIMIT,
): RoomSearchResult<T> {
  const variants = tokenizations(query);
  if (variants.length === 0) return { matches: [], total: 0, bestTierRoomIds: [] };
  const whole = compactSearchText(query);
  // Gõ ĐÚNG TRỌN tên một toà («DEMO Toà B») là đang hỏi toà đó. Không có chốt này thì chuỗi còn bị
  // đọc thành «toà DEMO… + phòng bắt đầu bằng B», và phòng «B-03» của toà khác chen lên đầu.
  // Chỉ áp cho tên có chữ và đủ dài: «102» hay «B» trước hết là tên / đầu tên phòng, dù có một toà
  // trùng tên — chốt ở đó sẽ gạt mất «102A», «B-01» của các toà khác.
  const namesABuilding =
    whole.length >= MIN_EXACT_BUILDING_LENGTH &&
    HAS_LETTER.test(whole) &&
    index.some((entry) => entry.buildingName === whole);

  const hits: RoomMatch<T>[] = [];
  for (const entry of index) {
    const tier = tierForEntry(whole, variants, entry);
    if (tier === NO_MATCH) continue;
    // Phòng của toà khác chỉ được giữ khi TÊN PHÒNG đúng bằng chuỗi đã gõ (mức 0).
    if (namesABuilding && tier !== 0 && entry.buildingName !== whole) continue;
    hits.push({ room: entry.room, tier: tier as RoomMatchTier });
  }
  if (hits.length === 0) return { matches: [], total: 0, bestTierRoomIds: [] };

  // Array.prototype.sort ổn định ⇒ trong cùng mức, thứ tự toà → phòng của danh sách gốc được giữ.
  hits.sort((a, b) => a.tier - b.tier);
  const bestTier = hits[0]?.tier;
  return {
    matches: hits.slice(0, Math.max(0, limit)),
    total: hits.length,
    bestTierRoomIds: hits.filter((hit) => hit.tier === bestTier).map((hit) => hit.room.id),
  };
}

const PHONE_LIKE = /^\+?\d[\d\s.\-()]*$/;
const AMOUNT_LIKE = /^(\d[\d\s.,]*?)\s*(đ|d|vnd|vnđ)?$/i;
/** Số tiền gõ trần phải từ 5 chữ số (≥ 10.000đ); ngắn hơn thường là một đoạn của số hoá đơn. */
const MIN_BARE_AMOUNT_DIGITS = 5;
/** Có ghi đơn vị («5000đ») thì 4 chữ số cũng là tiền. */
const MIN_LABELLED_AMOUNT_DIGITS = 4;
/** Chuỗi toàn số ngắn hơn ngần này là số phòng gõ dở, không đem tìm trong số hoá đơn. */
const MIN_NUMERIC_TEXT_LENGTH = 4;
/** Số điện thoại: từ 9 chữ số, bắt đầu bằng 0 hoặc «+». */
const MIN_PHONE_DIGITS = 9;

function looksLikePhone(text: string): boolean {
  if (!PHONE_LIKE.test(text)) return false;
  const digits = text.replace(/\D+/g, "");
  return digits.length >= MIN_PHONE_DIGITS && (text.startsWith("+") || digits.startsWith("0"));
}

/** Tên gọi có thể chỉ là một chữ (Ý, Y). Vẫn dành 1–3 chữ số cho số phòng. */
export function shouldSearchCustomers(query: string): boolean {
  const text = query.trim().normalize("NFC");
  if (text.length < MIN_SERVER_TEXT_LENGTH) return /^\p{L}$/u.test(text);
  return !/^\d{1,3}$/.test(text);
}

/**
 * Chuỗi gửi cho customer_list_v1. SĐT trong hệ thống lưu liền số, nên «0901 234 567» hay
 * «0901.234.567» phải bỏ dấu ngăn trước khi so; giữ dấu tên để máy chủ ưu tiên đúng chính tả trước các biến thể không dấu.
 */
export function customerSearchText(query: string): string {
  const text = query.trim().normalize("NFC").replace(/\s+/g, " ");
  if (PHONE_LIKE.test(text)) {
    const digits = text.replace(/\D+/g, "");
    if (digits.length >= 4) return digits;
  }
  return text;
}

/**
 * customer_list_v1 xếp hạng trên toàn bộ kết quả trước khi lấy 5 khách (đúng họ tên,
 * đúng tên cuối có dấu, đúng tên cuối bỏ dấu, từ khác, khớp một phần). Giữ nguyên thứ tự đó.
 * Chỉ đưa nhóm Khách lên trên Phòng khi khớp trọn tên gọi, kể cả tên ghép như «Minh An».
 */
export function matchesCustomerNameEnd(fullName: string, query: string): boolean {
  const suffix = normalizeLoose(query).replace(/[\s-]+/g, " ");
  if (!/\p{L}/u.test(suffix)) return false;
  const name = normalizeLoose(fullName).replace(/[\s-]+/g, " ");
  return name === suffix || name.endsWith(` ${suffix}`);
}

/**
 * Chọn MỘT cách tìm hoá đơn cho chuỗi đang gõ (cùng thứ tự ưu tiên với ô tìm của trang Hoá đơn):
 *   1. có phòng khớp  ⇒ hoá đơn của các phòng khớp chặt nhất (kỳ mới nhất trước); quá nhiều phòng
 *                        cùng khớp thì chưa tìm, đợi gõ thêm;
 *   2. là số tiền     ⇒ hoá đơn có tổng tiền xấp xỉ số đó (máy chủ cho lệch ±5.000đ). Số tiền là
 *                        từ 5 chữ số không bắt đầu bằng 0, hoặc từ 4 chữ số có ghi «đ»/«vnd»;
 *   3. còn lại        ⇒ số hoá đơn hoặc tên khách chứa chuỗi đó (kể cả đoạn số «2611», «00042»).
 * Trả `null` khi chuỗi chưa đủ để hỏi máy chủ, hoặc là số điện thoại: invoice_list_v1 chỉ so số
 * hoá đơn và tên khách nên SĐT không bao giờ khớp — hỏi chỉ tốn một lượt và hiện khung chờ vô ích.
 */
export function planInvoiceSearch(query: string, bestTierRoomIds: readonly string[]): InvoiceFilters | null {
  const text = query.trim();
  if (text === "") return null;
  if (bestTierRoomIds.length > 0) {
    // Quá nhiều phòng cùng khớp (mới gõ «1»): cắt bớt danh sách phòng sẽ cho ra «hoá đơn mới nhất»
    // của một phần tuỳ tiện mà trông như đủ. Thà chưa tìm hoá đơn, đợi gõ thêm.
    if (bestTierRoomIds.length > HOME_SEARCH_INVOICE_ROOM_CAP) return null;
    return { room_ids: [...bestTierRoomIds] };
  }
  if (looksLikePhone(text)) return null;
  const numeric = AMOUNT_LIKE.exec(text);
  if (numeric) {
    const digits = (numeric[1] ?? "").replace(/[\s.,]/g, "");
    const labelled = numeric[2] !== undefined;
    const minDigits = labelled ? MIN_LABELLED_AMOUNT_DIGITS : MIN_BARE_AMOUNT_DIGITS;
    // Bắt đầu bằng 0 không phải số tiền (số điện thoại, đuôi số hoá đơn «00042»).
    if (digits.length >= minDigits && !digits.startsWith("0")) {
      const value = Number(digits);
      if (Number.isSafeInteger(value) && value > 0) return { amount_target: value };
    }
    // Không phải tiền: «2611», «00042» là một đoạn của số hoá đơn ⇒ tìm theo chữ như dưới.
    if (digits.length < MIN_NUMERIC_TEXT_LENGTH) return null;
  }
  if (text.length < MIN_SERVER_TEXT_LENGTH) return null;
  return { search: text };
}
