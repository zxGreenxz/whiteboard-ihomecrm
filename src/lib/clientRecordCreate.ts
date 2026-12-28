// Tạo một bản ghi KHÔNG PHẢI TIỀN (khách, danh mục) với mã do trình duyệt sinh.
//
// VÌ SAO
//   Trước đợt 4 (plan sửa khoá vĩnh viễn, 25/11/2026), tạo khách giữ một dấu «chờ đối chiếu» với
//   một KHOÁ CHUNG cho mọi bản ghi mới cùng loại: một lần rớt mạng chặn mọi lần tạo sau đó. Luật 5 của plan: dữ liệu
//   không phải tiền thì không khoá, báo lỗi rõ và cho thử lại. Chống trùng là việc của máy chủ: bảng `customers`
//   nhận cột `id` do trình duyệt gửi (đo production và thử trên TEST 25/11/2026), nên gửi lại ĐÚNG mã cũ thì
//   khoá chính chặn bản ghi thứ hai (23505), và đọc đúng mã cho biết chắc lần trước đã ghi hay chưa. Mọi chỉ mục
//   duy nhất của bảng này đều nằm trên `id` (production 25/11/2026), nên 23505 tự nó chứng minh mã đã có.
//
// CÁCH DÙNG
//   Mỗi lần tạo chọn mã qua `pickClientId`: lần gửi trước của cùng người (trùng SĐT, số giấy tờ hoặc tên chuẩn hoá,
//   để sửa SĐT hay sửa tên giữa hai lần vẫn nhận ra; sửa cả hai thì nhận ra nhờ dấu của form, `entryKey`) trong cùng
//   người dùng và công ty mà chưa biết chắc kết quả, kể cả lần còn đang gửi, thì dùng lại mã đó. Nhiều lần gửi trước cùng khớp thì hỏi
//   máy chủ mã nào đã ghi rồi mới chọn (`settleClientId`). Chọn nhầm người khác trùng tên chỉ dẫn tới một lần báo «đã có» cho mỗi lần
//   gửi trước (dòng đọc lại khác người đang tạo, xem `samePerson`), không bao giờ ghi đè hay trùng. Bộ nhớ này sống theo tab, không ghi
//   vào trình duyệt, không chặn gì: tải lại trang là quên.
//
// NẠP TĨNH, cùng màn hình (28/12/2026)
//   Trước đây phần này nạp lúc bấm Lưu. Mất mạng đúng lúc đó thì trang tự tải lại (`vite:preloadError`) và chữ đang gõ mất; chặn
//   việc tải lại cũng không cứu được, vì trình duyệt không bao giờ nạp lại một tệp đã hỏng trong cùng trang (đo trên WebKit và
//   Chromium). Nơi tạo bản ghi nhập thẳng từ đây, không `import()`.
import { supabase } from '@/integrations/supabase/client';
import { getSessionUser } from './authSession';
import { importInBackground } from './chunkReload';
import { FinancialAlreadyRecordedError, FinancialWorkflowError } from './financialWorkflowError';
import { PENDING_SETTLE_MS, financialPending, payloadFingerprint, pendingHasSettled } from './financialPending';
import { hasUnconfirmedResponse } from './operationOutcome';
import { savedBeforeEdit } from './sentFields';

// Đợt 9 (tạo mới ở màn thiết lập, `createRecordOnce`): production 26/11/2026, mọi bảng dưới đây có `id uuid default
// gen_random_uuid()`, các trigger BEFORE INSERT (`set_user_id_from_auth`, `autofill_org_strict`, sinh mã phiếu/mẫu/tên
// công tơ, `buildings_nguoi_dung_ten_theo_cong_ty_v1`) không đụng `new.id`. Vài bảng có chỉ mục duy nhất NGOÀI khoá chính
// (tên phòng trong toà, mã công tơ theo người, mã mẫu in theo người, mã phiếu vật tư): 23505 nêu tên chỉ mục đó thì không
// chứng minh mã đã có (xem `otherUniqueConstraint`).
export type ClientCreateTable =
  | 'customers'
  | 'rooms' | 'meters' | 'buildings' | 'vehicles' | 'areas'
  | 'assets' | 'asset_movements' | 'asset_maintenance'
  | 'services' | 'service_quotas'
  | 'material_purchases' | 'material_adjustments' | 'material_usages'
  | 'income_expense_templates';
type Row = { id: string };

interface UnconfirmedCreate {
  id: string; matchKeys: string[]; at: number;
  /** Dấu vân tay nội dung của MỌI lần đã gửi mã này: chưa biết lần nào tới được máy chủ. */
  prints?: readonly string[];
  /** Lúc lần gửi gần nhất của mã này đứt giữa chừng; chưa có thì lệnh vẫn đang gửi. */
  lostAt?: number;
}
const unconfirmed = new Map<string, UnconfirmedCreate[]>();
/** Giữ tối đa chừng này lần gửi chưa rõ cho mỗi (bảng, người, công ty); cũ hơn một ngày thì bỏ. */
const MEMORY_LIMIT = 20;
const MEMORY_TTL_MS = 24 * 60 * 60_000;

/** Chuẩn hoá tên tiếng Việt để so: bỏ dấu, chữ thường, đ→d, gộp khoảng trắng. */
export function normalizeVietnameseName(value: unknown): string {
  return typeof value === 'string'
    ? value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/đ/g, 'd').trim().replace(/\s+/g, ' ')
    : '';
}
const digits = (value: unknown) => (typeof value === 'string' ? value.replace(/\D/g, '') : '');

/**
 * Khoá nhận dạng một người: SĐT (≥ 6 chữ số), số giấy tờ. Tên chuẩn hoá chỉ dùng khi không có SĐT, vì hai người
 * khác nhau trùng tên là chuyện thường.
 */
export function personMatchKeys(fields: { name?: unknown; phone?: unknown; idNumber?: unknown }): string[] {
  const keys: string[] = [];
  const phone = digits(fields.phone);
  if (phone.length >= 6) keys.push(`p:${phone}`);
  const idNumber = typeof fields.idNumber === 'string' ? fields.idNumber.trim() : '';
  if (idNumber) keys.push(`c:${idNumber}`);
  const name = normalizeVietnameseName(fields.name);
  if (name && phone.length < 6) keys.push(`n:${name}`);
  return keys;
}

/** Khoá để chọn lại mã trong bộ nhớ: như `personMatchKeys` nhưng luôn có tên (sửa SĐT giữa hai lần vẫn khớp). */
export function memoryMatchKeys(fields: { name?: unknown; phone?: unknown; idNumber?: unknown }): string[] {
  const keys = personMatchKeys(fields);
  const name = normalizeVietnameseName(fields.name);
  return name && !keys.includes(`n:${name}`) ? [...keys, `n:${name}`] : keys;
}

/** Cùng một người theo các trường nhận dạng: tên chuẩn hoá, SĐT (chữ số), số giấy tờ (trường nào có ở cả hai bên). */
export function samePerson(a: { name?: unknown; phone?: unknown; idNumber?: unknown }, b: { name?: unknown; phone?: unknown; idNumber?: unknown }): boolean {
  const same = (x: string, y: string) => !x || !y || x === y;
  const idA = typeof a.idNumber === 'string' ? a.idNumber.trim() : '';
  const idB = typeof b.idNumber === 'string' ? b.idNumber.trim() : '';
  return normalizeVietnameseName(a.name) === normalizeVietnameseName(b.name) && same(digits(a.phone), digits(b.phone)) && same(idA, idB);
}

const memoryKey = (table: ClientCreateTable, userId: string, organizationId: string) => `${table}|${userId}|${organizationId}`;
function liveEntries(key: string, now: number): UnconfirmedCreate[] {
  const entries = (unconfirmed.get(key) ?? []).filter(entry => now - entry.at < MEMORY_TTL_MS);
  if (entries.length) unconfirmed.set(key, entries); else unconfirmed.delete(key);
  return entries;
}

export interface ClientIdChoice {
  id: string;
  /** Mã này là của một lần gửi trước còn chưa biết chắc kết quả (đang gửi, hoặc chưa rõ). */
  reused: boolean;
  /** Dấu vân tay nội dung của các lần đã gửi mã này (nếu nơi gọi có nhớ). */
  prints?: readonly string[];
  /** Khoá của các lần đã gửi mã này. */
  matchKeys?: readonly string[];
}

/** Khoá của đúng một lần nhập: dấu của form (`e:`) hay mã bản nháp (`d:`). Trùng khoá này thì chắc chắn là bản ghi đang nhập ở đó. */
const isEntryKey = (key: string) => key.startsWith('e:') || key.startsWith('d:');

/** Các lần gửi chưa rõ có khoá trùng với lần tạo này: của chính form này trước, rồi trùng nhiều khoá hơn, rồi mới hơn. */
function pendingMatches(table: ClientCreateTable, userId: string, organizationId: string, matchKeys: readonly string[]): UnconfirmedCreate[] {
  const score = (entry: UnconfirmedCreate) => entry.matchKeys.reduce((sum, key) => sum + (!matchKeys.includes(key) ? 0 : isEntryKey(key) ? 100 : 1), 0);
  return [...liveEntries(memoryKey(table, userId, organizationId), Date.now())].reverse().filter(entry => score(entry) > 0).sort((a, b) => score(b) - score(a));
}

const asChoice = (entry?: Omit<UnconfirmedCreate, 'at'>): ClientIdChoice =>
  entry ? { id: entry.id, reused: true, prints: entry.prints, matchKeys: entry.matchKeys } : { id: crypto.randomUUID(), reused: false };

/** Chọn mã cho lần tạo này theo bộ nhớ: dùng lại mã của lần gửi chưa rõ khớp nhất, không có thì mã mới. */
export function pickClientId(table: ClientCreateTable, userId: string, organizationId: string, matchKeys: readonly string[]): ClientIdChoice {
  return asChoice(pendingMatches(table, userId, organizationId, matchKeys)[0]);
}

/** Dòng trên máy chủ so với thứ đang tạo: đúng hẳn, mới có phần đầu (các dòng con chưa ghi), hay là thứ khác. */
type SavedMatch = boolean | 'part';

interface CreateScope { table: ClientCreateTable; userId: string; organizationId: string; operation: string }

/**
 * Lệnh của mã này còn có thể tới máy chủ: đang gửi, hoặc mới đứt kết nối chưa quá 2 phút (cùng ngưỡng với dấu «chờ đối chiếu»). Mã đã
 * rời bộ nhớ trong lúc đang hỏi máy chủ là lần lưu khác vừa gửi xong nó, nên cũng tính.
 */
const mayStillLand = (entry?: UnconfirmedCreate) => entry?.lostAt === undefined || Math.abs(Date.now() - entry.lostAt) < PENDING_SETTLE_MS;

/**
 * Chọn mã khi NHIỀU lần gửi chưa rõ cùng khớp (khoá được gộp qua các lần sửa nên có thể giao nhau). Khoá chính chỉ chặn được bản ghi
 * thứ hai của ĐÚNG mã sắp gửi, nên hỏi máy chủ hết các mã đó rồi mới chọn:
 * - bản ghi đã có thì theo nó, thứ tự: mã của chính lần nhập này đã ghi thứ KHÁC (gửi bằng mã đó thì người dùng được báo bản ghi ấy trước),
 *   mã đã ghi đúng thứ đang tạo, mã khác đã ghi thứ khác. Còn mã chưa đọc được mà nó có thể đứng trước trong thứ tự này thì dừng, chưa gửi gì;
 * - chưa có thì chọn trong các mã mới có phần đầu (dòng tới trễ là cộng tồn, còn đầu phiếu tới trễ chỉ là phiếu rỗng), rồi mới tới mã chưa có gì.
 *   Lệnh còn có thể tới trễ thì phải dùng lại ĐÚNG mã của nó. Có từ hai lệnh như thế thì gửi mã nào cũng có thể ra hai bản: dừng và dặn đợi.
 */
async function settleClientId<T extends Row>({ table, userId, organizationId, operation }: CreateScope, entries: readonly UnconfirmedCreate[], matchKeys: readonly string[], isSaved: (row: T) => SavedMatch | Promise<SavedMatch>): Promise<ClientIdChoice> {
  // Xét TRƯỚC khi hỏi: lệnh cũ tới nơi trong lúc đang đọc thì kết quả đọc không có nó, dù đọc xong thì nó đã quá hạn.
  const lateAtStart = entries.filter(mayStillLand);
  const checked = await Promise.all(entries.map(async entry => {
    const read = await readRecordById<T>(table, entry.id);
    const own = entry.matchKeys.some(key => isEntryKey(key) && matchKeys.includes(key));
    return { entry, own, state: read.state !== 'found' ? read.state : isDeleted(read.row) ? 'deleted' as const : await isSaved(read.row) };
  }));
  const pick = (state: SavedMatch | 'missing' | 'unreadable', own = false) => checked.find(item => item.state === state && (item.own || !own));
  const known = pick(false, true) ?? pick('unreadable', true) ?? pick(true) ?? pick('unreadable') ?? pick(false);
  if (known?.state === 'unreadable') throw unknownOutcome(operation, known.entry.id, undefined);
  // Xét lại theo bộ nhớ lúc này: lần lưu khác chạy chồng lên có thể vừa chọn một mã. Từ đây tới lúc nhớ mã được chọn không có bước chờ nào.
  const latest = (entry: UnconfirmedCreate) => unconfirmed.get(memoryKey(table, userId, organizationId))?.find(item => item.id === entry.id);
  const late = checked.filter(item => (item.state === 'missing' || item.state === 'part') && (lateAtStart.includes(item.entry) || mayStillLand(latest(item.entry))));
  const choose = (picked: UnconfirmedCreate) => {
    const { id, matchKeys: keys, prints } = latest(picked) ?? picked;
    const entry = { id, matchKeys: keys, prints };
    rememberUnconfirmed(table, userId, organizationId, entry);
    return asChoice(entry);
  };
  // Nhận bản ghi của lần khác trong khi lệnh của CHÍNH lần nhập này còn trên đường thì bản ghi của nó tới sau mà không ai được báo.
  if (known && !(known.state === true && late.some(item => item.own))) return choose(known.entry);
  const open = pick('part') ? 'part' : 'missing';
  const racing = late.filter(item => item.state === open);
  if (known || racing.length > 1) {
    throw new FinancialWorkflowError(`Chưa ${operation}: lần lưu trước vừa mất kết nối và có thể còn đang tới máy chủ. Chưa gửi thêm gì để khỏi tạo trùng. Đợi khoảng 2 phút rồi bấm lưu lại.`, 'failure', []);
  }
  const chosen = racing[0] ?? pick(open);
  return chosen ? choose(chosen.entry) : asChoice();
}

/**
 * Khoá để nhớ cùng một mã: gộp với khoá của các lần trước. Chưa biết lần nào tới được máy chủ, nên A chưa rõ rồi sửa thành B vẫn phải
 * nhận ra A khi A được nhập lại ở form khác.
 */
export const joinMatchKeys = (choice: ClientIdChoice, matchKeys: readonly string[]): string[] => [...new Set([...(choice.matchKeys ?? []), ...matchKeys])];

/** Nhớ mã của một lần gửi chưa biết chắc kết quả (ghi TRƯỚC khi gửi, để lần bấm khi lệnh cũ còn treo cũng dùng lại). */
export function rememberUnconfirmed(table: ClientCreateTable, userId: string, organizationId: string, entry: Omit<UnconfirmedCreate, 'at' | 'lostAt'>): void {
  const key = memoryKey(table, userId, organizationId);
  const kept = liveEntries(key, Date.now()).filter(item => item.id !== entry.id);
  unconfirmed.set(key, [...kept, { ...entry, at: Date.now() }].slice(-MEMORY_LIMIT));
}

/** Lần gửi của mã này đã dừng mà chưa rõ kết quả: từ lúc này tính thời gian lệnh còn có thể tới trễ. */
export function markLost(table: ClientCreateTable, userId: string, organizationId: string, id: string): void {
  const key = memoryKey(table, userId, organizationId);
  const entry = unconfirmed.get(key)?.find(item => item.id === id);
  if (entry) entry.lostAt = Date.now();
}

/** Đã biết chắc kết quả của mã này (đã ghi, máy chủ từ chối rõ, hoặc đã báo người dùng): quên nó. */
export function forgetUnconfirmed(table: ClientCreateTable, userId: string, organizationId: string, id: string): void {
  const key = memoryKey(table, userId, organizationId);
  const kept = (unconfirmed.get(key) ?? []).filter(item => item.id !== id);
  if (kept.length) unconfirmed.set(key, kept); else unconfirmed.delete(key);
}

/**
 * Phần đối chiếu dấu «chờ đối chiếu» của bản trước đợt 4, hoặc `null` khi máy này không còn dấu nào ở khoá đó. Gần như không máy nào
 * còn dấu, nên xem trong máy trước rồi mới nạp mã: mất mạng lúc bấm Lưu không dính tới phần này. Còn dấu mà không nạp được thì dừng,
 * vì bỏ qua dấu là có thể tạo trùng đúng bản ghi của lần trước.
 */
export async function loadLegacyPendingExit(namespace: string, businessKey: string) {
  let marked = false;
  try {
    const user = await getSessionUser();
    const organizationId = globalThis.localStorage.getItem('ihomecrm.selectedOrganizationId');
    const pending = user && organizationId ? financialPending.read({ namespace, businessKey, userId: user.id, organizationId }) : null;
    marked = !!pending && pendingHasSettled(pending, new Date());
  } catch { /* Không đọc được phiên hay dấu: như không có dấu, cùng cách `settleLegacyPending` xử lý. */ }
  if (!marked) return null;
  try { return await importInBackground(() => import('./legacyPendingExit')); }
  catch (error) {
    throw new FinancialWorkflowError('Máy này còn giữ một lần tạo chưa rõ kết quả từ bản cũ mà chưa tải được phần đối chiếu. Chưa gửi gì. Kiểm tra mạng, tải lại trang rồi tạo lại.', 'failure', [], error);
  }
}

/** Xoá cả bộ nhớ (test, đổi tài khoản). */
export function forgetUnconfirmedCreates(): void {
  unconfirmed.clear();
}

export const isUniqueViolation = (error: unknown): boolean =>
  !!error && typeof error === 'object' && String((error as { code?: unknown }).code ?? '') === '23505';

/**
 * 23505 nêu tên một chỉ mục duy nhất KHÁC khoá chính `<bảng>_pkey` (tên phòng trong toà, mã công tơ…): một bản ghi khác
 * đã giữ giá trị đó. Không nêu được tên chỉ mục thì trả `false` (coi như khoá chính, như trước đợt 9).
 */
export function otherUniqueConstraint(error: unknown, table: ClientCreateTable): boolean {
  if (!isUniqueViolation(error)) return false;
  const fields = error as { message?: unknown; details?: unknown };
  const match = /unique constraint "([^"]+)"/.exec(`${String(fields.message ?? '')} ${String(fields.details ?? '')}`);
  return !!match && match[1] !== `${table}_pkey`;
}

export type RecordRead<T> = { state: 'found'; row: T } | { state: 'missing' } | { state: 'unreadable' };

/** Đọc đúng bản ghi theo mã. `missing` = đọc được nhưng không thấy (chưa có, hoặc RLS ẩn); `unreadable` = đọc hỏng. */
export async function readRecordById<T extends Row>(table: ClientCreateTable, id: string): Promise<RecordRead<T>> {
  try {
    const { data, error } = await supabase.from(table).select('*').eq('id', id).maybeSingle();
    if (error) return { state: 'unreadable' };
    if (!data) return { state: 'missing' };
    return (data as { id?: unknown }).id === id ? { state: 'found', row: data as unknown as T } : { state: 'unreadable' };
  } catch {
    /* Lỗi mạng khi đọc lại: không kết luận được, nơi gọi coi là chưa rõ. */
    return { state: 'unreadable' };
  }
}

const isDeleted = (row: unknown) => {
  const value = row && typeof row === 'object' ? (row as { deleted_at?: unknown }).deleted_at : null;
  return typeof value === 'string' && value !== '';
};

export type ClientCreateOutcome<T> =
  | { row: T; replayed: boolean; deleted?: false }
  /** Mã này đã có nhưng bản ghi đã bị xoá (mềm): lần trước đã tạo rồi bị xoá. Nơi gọi tạo lại bằng mã mới nếu cần. */
  | { row: T; replayed: true; deleted: true };

const unknownOutcome = (operation: string, id: string, cause: unknown) => new FinancialWorkflowError(
  `Chưa xác nhận được kết quả ${operation}. Giữ nguyên thông tin rồi bấm lưu lại: máy gửi lại đúng mã này nên không tạo trùng.`,
  'unknown', [{ id, label: 'Mã bản ghi đang chờ xác nhận' }], cause,
);

/**
 * Chèn một dòng mang mã `id`. Kết quả:
 * - `{row, replayed:false}`: máy chủ trả dòng vừa chèn.
 * - `{row, replayed:true}`: dòng mang mã này đã có (lần gửi trước đã ghi), đọc đúng mã thấy nó; `deleted` nếu đã bị xoá.
 * - ném `FinancialAlreadyRecordedError`: mã đã có (23505) nhưng người này không đọc thấy dòng đó.
 * - ném `FinancialWorkflowError('unknown')`: chưa rõ kết quả và chưa đọc được. Gửi lại ĐÚNG mã này là an toàn.
 * - ném lỗi gốc: máy chủ từ chối rõ.
 */
export async function insertWithClientId<T extends Row>(table: ClientCreateTable, id: string, payload: Record<string, unknown>, operation: string): Promise<ClientCreateOutcome<T>> {
  let response: { data: unknown; error: unknown };
  try {
    response = await supabase.from(table).insert({ ...payload, id } as never).select().single();
  } catch (error) {
    response = { data: null, error };
  }
  const { data, error } = response;
  // Biên nhận dương: máy chủ trả dòng vừa chèn. Mã khác mã đã gửi (máy chủ không giữ mã do trình duyệt sinh) vẫn là
  // dòng đã tạo thật, nên nhận nó, không coi là chưa rõ để rồi tạo thêm.
  const receiptId = data && typeof data === 'object' ? (data as { id?: unknown }).id : undefined;
  if (!error && typeof receiptId === 'string' && receiptId) return { row: data as unknown as T, replayed: false };
  const uniqueViolation = isUniqueViolation(error);
  if (error && !uniqueViolation && !hasUnconfirmedResponse(error)) throw error;
  // Không lỗi mà không có dòng, lỗi mạng, hay trùng mã: đọc đúng mã mới biết lần gửi đã ghi chưa.
  const read = await readRecordById<T>(table, id);
  if (read.state === 'found') return isDeleted(read.row) ? { row: read.row, replayed: true, deleted: true } : { row: read.row, replayed: true };
  // Trùng một chỉ mục khác khoá chính mà mã này không có trên máy chủ: bản ghi KHÁC đã giữ giá trị đó (tên phòng, mã công
  // tơ…). Lời từ chối rõ, trả nguyên lỗi gốc để nơi gọi báo (và tra bản ghi đó nếu muốn).
  if (read.state === 'missing' && otherUniqueConstraint(error, table)) throw error;
  if (uniqueViolation && read.state === 'missing') {
    throw new FinancialAlreadyRecordedError(`Mã ${id} đã có trên máy chủ (lần gửi trước đã ghi) nhưng bạn không xem được bản ghi đó. Nhờ quản lý kiểm tra; bấm lưu lại nếu vẫn muốn tạo thêm.`, [id]);
  }
  throw unknownOutcome(operation, id, error);
}

export interface CreateWithMemoryInput {
  table: ClientCreateTable;
  userId: string;
  organizationId: string;
  payload: Record<string, unknown>;
  /** Trường nhận dạng của bản ghi đang tạo, để so với dòng đọc lại và để chọn lại mã. */
  person: { name?: unknown; phone?: unknown; idNumber?: unknown };
  /** Dấu của một lần nhập trên form: sửa cả tên lẫn SĐT giữa hai lần bấm vẫn là cùng một khách đang nhập. */
  entryKey?: string;
  /** Đọc trường nhận dạng từ một dòng của bảng. */
  personOf: (row: Record<string, unknown>) => { name?: unknown; phone?: unknown; idNumber?: unknown };
  operation: string;
  /** Tên hiển thị trong câu báo khi lần trước đã ghi với thông tin khác. */
  describe: (row: Record<string, unknown>) => string;
  /** Câu thêm vào khi lần trước đã ghi với thông tin khác (ví dụ «xe chưa được lưu»). */
  alreadyNote?: string;
  /** Nơi gọi tự giữ mã cho từng bản ghi (nhập Excel theo dòng): dùng đúng mã này, không tra bộ nhớ. */
  clientId?: string;
}

export type CreateWithMemoryOutcome<T> = { row: T; replayed: boolean; clientId: string };

/**
 * Tạo một bản ghi; mã của lần gửi chưa biết chắc kết quả được nhớ (từ TRƯỚC khi gửi) để lần bấm sau của cùng người
 * gửi lại đúng mã. Dòng đọc lại mang thông tin khác thứ đang tạo (người dùng sửa giữa hai lần): không ghi gì thêm,
 * ném `FinancialAlreadyRecordedError` nêu mã bản ghi đã có; lần bấm sau là lượt mới. Dòng đã bị xoá: tạo lại bằng mã mới.
 */
export async function createWithClientMemory<T extends Row>(input: CreateWithMemoryInput): Promise<CreateWithMemoryOutcome<T>> {
  const matchKeys = [...memoryMatchKeys(input.person), ...(input.entryKey ? [`e:${input.entryKey}`] : [])];
  const { table, userId, organizationId } = input;
  const earlier = input.clientId ? [] : pendingMatches(table, userId, organizationId, matchKeys);
  // Chỉ chờ khi phải hỏi máy chủ: không khớp hoặc khớp một lần thì chọn và nhớ mã ngay, để hai lần bấm liền nhau dùng chung một mã.
  const choice: ClientIdChoice = input.clientId ? { id: input.clientId, reused: false }
    : earlier.length < 2 ? asChoice(earlier[0])
      : await settleClientId<T>(input, earlier, matchKeys, row => samePerson(input.personOf(row as unknown as Record<string, unknown>), input.person));
  const print = payloadFingerprint(input.payload);
  let prints = [...(choice.prints ?? []), print];
  rememberUnconfirmed(table, userId, organizationId, { id: choice.id, matchKeys: joinMatchKeys(choice, matchKeys), prints });
  let id = choice.id;
  let outcome: ClientCreateOutcome<T>;
  try {
    outcome = await insertWithClientId<T>(table, id, input.payload, input.operation);
    if (outcome.deleted) {
      // Lần trước đã tạo rồi bị xoá: bản ghi đó không còn dùng được. Lần bấm này là một lần tạo mới, mã mới.
      forgetUnconfirmed(table, userId, organizationId, id);
      id = crypto.randomUUID();
      prints = [print];
      rememberUnconfirmed(table, userId, organizationId, { id, matchKeys, prints });
      outcome = await insertWithClientId<T>(table, id, input.payload, input.operation);
    }
  } catch (error) {
    // Máy chủ từ chối rõ một mã mới (chưa từng gửi trước đó) hoặc đã báo mã đã có: quên mã. Mã của lần gửi trước còn
    // chưa rõ thì giữ, vì lời từ chối của lần này không nói gì về lần trước.
    const settled = error instanceof FinancialAlreadyRecordedError || (!(error instanceof FinancialWorkflowError) && !hasUnconfirmedResponse(error) && !choice.reused);
    (settled ? forgetUnconfirmed : markLost)(table, userId, organizationId, id);
    throw error;
  }
  forgetUnconfirmed(table, userId, organizationId, id);
  const row = outcome.row as unknown as Record<string, unknown>;
  if (outcome.replayed && !input.clientId && (!samePerson(input.personOf(row), input.person) || savedBeforeEdit(row, input.payload, prints))) {
    throw new FinancialAlreadyRecordedError(
      `${input.describe(row)} đã được tạo ở lần gửi trước với thông tin lúc đó (mã ${outcome.row.id}). Mở bản ghi đó để kiểm tra và sửa nếu cần; bấm lưu lại nếu vẫn muốn tạo thêm.${input.alreadyNote ? ` ${input.alreadyNote}` : ''}`,
      [outcome.row.id],
    );
  }
  return { row: outcome.row, replayed: outcome.replayed, clientId: id };
}

export interface CreateRecordOnceInput {
  table: ClientCreateTable;
  userId: string;
  organizationId: string;
  /**
   * Khoá nhận ra «cùng một bản ghi đang tạo» giữa hai lần bấm trong tab (ví dụ `toà|tên chuẩn hoá`). Lần gửi trước còn
   * chưa rõ mang cùng khoá thì gửi lại ĐÚNG mã đó. Không có khoá (mảng rỗng) thì mỗi lần bấm là một mã mới.
   */
  matchKeys: readonly string[];
  /** Dòng gửi đi, đã bọc `withOrg(...)` ở nơi gọi. Không chứa `id`. */
  payload: Record<string, unknown>;
  operation: string;
  /** Dòng đọc lại của lần gửi trước có đúng là thứ đang tạo không (so các trường người dùng nhập). */
  sameAs: (row: Record<string, unknown>) => boolean;
  /**
   * Khi nhiều lần gửi chưa rõ cùng khớp: dòng này có đúng là bản ghi đang tạo, KỂ CẢ phần con của nó, không. Không khai thì dùng
   * `sameAs`. Không đọc được phần con thì ném lỗi chưa rõ: lần bấm đó chưa gửi gì.
   */
  isSaved?: (row: Record<string, unknown>) => Promise<SavedMatch>;
  /** Tên hiển thị trong câu báo khi lần trước đã ghi với thông tin khác. */
  describe: (row: Record<string, unknown>) => string;
}

export interface CreateRecordOnceOutcome<T> extends CreateWithMemoryOutcome<T> {
  /** Lần tạo này dùng lại mã của một lần gửi trước còn chưa rõ. */
  prior: boolean;
  /** Mọi khoá của mã này, kể cả của các lần gửi trước. */
  matchKeys: string[];
}

/**
 * Đợt 9: tạo một bản ghi thiết lập (toà, xe, khu vực, tài sản, dịch vụ, định mức, phiếu vật tư, mẫu in…) bằng mã do trình
 * duyệt sinh, như `createWithClientMemory` nhưng nhận ra «cùng bản ghi» bằng `matchKeys` thay cho SĐT / tên người. Không
 * giữ dấu bền nào: nơi gọi bọc bằng `repeatableWrite` để kết quả chưa rõ thành lời báo «bấm lại», và lần bấm lại gửi
 * đúng mã cũ nên khoá chính chặn bản thứ hai. Kết quả:
 * - `{row, replayed:false}`: vừa tạo.
 * - `{row, replayed:true}`: lần gửi trước đã ghi đúng thứ này (mã cũ); không ghi thêm.
 * - ném `FinancialAlreadyRecordedError`: lần gửi trước đã ghi nhưng với thông tin khác (người dùng sửa giữa hai lần), hoặc
 *   mã đã có mà không đọc thấy. Câu báo nêu mã; lần bấm sau là lượt mới.
 * - ném `FinancialWorkflowError('unknown')`: chưa rõ và chưa đọc được; mã được nhớ để lần bấm sau gửi lại đúng mã.
 * - ném lỗi gốc: máy chủ từ chối rõ (kể cả trùng tên / mã với một bản ghi KHÁC).
 */
export async function createRecordOnce<T extends Row>(input: CreateRecordOnceInput): Promise<CreateRecordOnceOutcome<T>> {
  const { table, userId, organizationId } = input;
  const earlier = pendingMatches(table, userId, organizationId, input.matchKeys);
  const choice = earlier.length < 2 ? asChoice(earlier[0])
    : await settleClientId<T>(input, earlier, input.matchKeys, row => (input.isSaved ?? input.sameAs)(row as unknown as Record<string, unknown>));
  let matchKeys = joinMatchKeys(choice, input.matchKeys);
  let prior = choice.reused;
  if (matchKeys.length) rememberUnconfirmed(table, userId, organizationId, { id: choice.id, matchKeys });
  let id = choice.id;
  let outcome: ClientCreateOutcome<T>;
  try {
    outcome = await insertWithClientId<T>(table, id, input.payload, input.operation);
    if (outcome.deleted) {
      // Lần trước đã tạo rồi bị xoá: lần bấm này là một lần tạo mới, mã mới.
      forgetUnconfirmed(table, userId, organizationId, id);
      id = crypto.randomUUID();
      matchKeys = [...input.matchKeys];
      prior = false;
      if (matchKeys.length) rememberUnconfirmed(table, userId, organizationId, { id, matchKeys });
      outcome = await insertWithClientId<T>(table, id, input.payload, input.operation);
    }
  } catch (error) {
    // Như `createWithClientMemory`: mã mới bị từ chối rõ, hoặc máy chủ đã báo mã đã có ⇒ quên. Mã của lần gửi trước còn
    // chưa rõ thì giữ: lời từ chối của lần này không nói gì về lần trước.
    const settled = error instanceof FinancialAlreadyRecordedError || (!(error instanceof FinancialWorkflowError) && !hasUnconfirmedResponse(error) && !choice.reused);
    (settled ? forgetUnconfirmed : markLost)(table, userId, organizationId, id);
    throw error;
  }
  forgetUnconfirmed(table, userId, organizationId, id);
  const row = outcome.row as unknown as Record<string, unknown>;
  if (outcome.replayed && !input.sameAs(row)) {
    throw new FinancialAlreadyRecordedError(
      `${input.describe(row)} đã được tạo ở lần gửi trước với thông tin lúc đó (mã ${outcome.row.id}). Mở bản ghi đó để kiểm tra và sửa nếu cần; bấm lưu lại nếu vẫn muốn tạo thêm.`,
      [outcome.row.id],
    );
  }
  return { row: outcome.row, replayed: outcome.replayed, clientId: id, prior, matchKeys };
}
