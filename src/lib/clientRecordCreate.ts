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
//   máy chủ mã nào đã ghi rồi mới chọn (`takeClientId`). Chọn nhầm người khác trùng tên chỉ dẫn tới một lần báo «đã có» cho mỗi lần
//   gửi trước (dòng đọc lại khác người đang tạo, xem `samePerson`), không bao giờ ghi đè hay trùng. Bộ nhớ này sống theo tab, không ghi
//   vào trình duyệt, không chặn gì: tải lại trang là quên.
//
// HAI LẦN LƯU CHỒNG NHAU trong một tab (đóng form khi lệnh cũ còn treo rồi lưu lại) dùng chung bộ nhớ này. Chỗ nào chọn mã thì chọn và
//   nhớ liền một mạch, không `await` ở giữa; điều gì đã hỏi máy chủ thì chỉ dùng khi bộ nhớ về mã đó chưa đổi từ lúc hỏi. Người dùng sửa
//   hay xoá trong danh sách thì bộ nhớ này không biết, nên bản ghi sắp dùng phải là thứ đọc SAU CÙNG.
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

/** Một mã, cùng khoá và dấu vân tay nội dung của MỌI lần đã gửi nó: chưa biết lần nào tới được máy chủ. */
interface SentId {
  id: string; matchKeys: readonly string[]; prints?: readonly string[];
  /** Đã có lần lưu ghi xong cả bản ghi. Khác `known`: các bước sau của lần khác không đổi được điều này. */
  written?: boolean;
}
/** Đổi gì, trừ `usedAt`, cũng thay bằng một đối tượng MỚI: khác đối tượng là đã có lần lưu khác đụng vào mã này. */
interface UnconfirmedCreate extends SentId {
  written: boolean;
  /** Số lần gửi mã này còn đang chờ trả lời. */
  sending: number;
  /** Có lần gửi đã dừng mà chưa rõ kết quả. */
  lost: boolean;
  /** Kết quả vừa rõ hoặc vừa báo người dùng; chỉ còn giữ vì lần lưu khác đang gửi chung mã, nên lần tạo mới không khớp với nó nữa. */
  known: boolean;
  /** Đã gửi lệnh gỡ phần đầu rỗng mà chưa rõ kết quả. Lệnh đó tới trễ sẽ xoá cả thứ ghi sau nó, nên phải đợi rồi mới dùng lại mã. */
  removing: boolean;
  /** Lúc một lần gửi bắt đầu hoặc dừng gần nhất. */
  at: number;
  /** Lúc gần nhất có lần bấm xét tới mã này. */
  usedAt: number;
}
const unconfirmed = new Map<string, readonly UnconfirmedCreate[]>();
/**
 * Một lần bấm đang hỏi máy chủ, hoặc đã phải dừng mà chưa gửi gì, cùng các mã nó phải xét. Lần lưu khác gửi mã nào thì mã đó cũng được ghi
 * vào đây, kể cả khi lần đó xong luôn và bộ nhớ chung đã quên mã; `pendingMatches` lọc lấy mã trùng khoá.
 */
interface Watch { key: string; press: string; entries: readonly UnconfirmedCreate[]; stopped: boolean }
/** Máy chủ trả lời gì về một mã. `asked`: mã lúc sắp hỏi, nay thành đối tượng khác thì câu trả lời đã cũ. `late`: lúc đó lệnh cũ còn có thể tới. */
interface Answer<T> { asked: UnconfirmedCreate; late: boolean; state: SavedMatch | 'missing' | 'unreadable' | 'deleted'; row?: T }
const watches = new Set<Watch>();
/** Lần gửi chưa rõ mà cả ngày không lần bấm nào xét tới thì bỏ. Không giới hạn số lần: bỏ bớt là quên mã còn đang cần, bấm lại sẽ ra bản thứ hai. */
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

/** Trường nhận dạng một khách. `type`: cá nhân hay tổ chức. */
export interface PersonFields { name?: unknown; phone?: unknown; idNumber?: unknown; type?: unknown }

/** Cùng một khách theo các trường nhận dạng: tên chuẩn hoá, rồi loại khách, SĐT (chữ số), số giấy tờ (trường nào có ở cả hai bên). */
export function samePerson(a: PersonFields, b: PersonFields): boolean {
  const same = (x: unknown, y: unknown) => !x || !y || x === y;
  const idA = typeof a.idNumber === 'string' ? a.idNumber.trim() : '';
  const idB = typeof b.idNumber === 'string' ? b.idNumber.trim() : '';
  return normalizeVietnameseName(a.name) === normalizeVietnameseName(b.name) && same(a.type, b.type) && same(digits(a.phone), digits(b.phone)) && same(idA, idB);
}

const memoryKey = (table: ClientCreateTable, userId: string, organizationId: string) => `${table}|${userId}|${organizationId}`;
const liveEntries = (entries: readonly UnconfirmedCreate[] = []) => entries.filter(entry => Date.now() - entry.usedAt < MEMORY_TTL_MS);
const markUsed = (entries: readonly UnconfirmedCreate[]) => { for (const entry of entries) entry.usedAt = Date.now(); };

export interface ClientIdChoice {
  id: string;
  /** Mã này là của một lần gửi trước còn chưa biết chắc kết quả (đang gửi, hoặc chưa rõ). */
  reused: boolean;
}

/** Khoá của đúng một lần nhập: dấu của form (`e:`) hay mã bản nháp (`d:`). Trùng khoá này thì chắc chắn là bản ghi đang nhập ở đó. */
const isEntryKey = (key: string) => key.startsWith('e:') || key.startsWith('d:');

/**
 * Các lần gửi chưa rõ có khoá trùng với lần tạo này: của chính form này trước, rồi trùng nhiều khoá hơn, rồi mới hơn. `before`: các mã
 * lần bấm này đã xét từ trước, giữ lại cả khi lần lưu khác vừa gửi xong và quên chúng. Không ai đổi gì thì hỏi lại vẫn phải ra đúng thứ tự cũ:
 * hai bản giống hệt nhau mà đổi chỗ thì `takeClientId` đọc lại bản này rồi bản kia mãi.
 */
function pendingMatches(key: string, matchKeys: readonly string[], before: readonly UnconfirmedCreate[] = []): UnconfirmedCreate[] {
  const live = liveEntries(unconfirmed.get(key)).filter(entry => !entry.known).reverse();
  const score = (entry: UnconfirmedCreate) => entry.matchKeys.reduce((sum, item) => sum + (!matchKeys.includes(item) ? 0 : isEntryKey(item) ? 100 : 1), 0);
  return [...live, ...before.filter(old => !live.some(entry => entry.id === old.id))]
    .filter(entry => score(entry) > 0).sort((a, b) => score(b) - score(a));
}

/** Mã của lần gửi chưa rõ khớp nhất với lần tạo này, không có thì mã mới. */
export function pickClientId(table: ClientCreateTable, userId: string, organizationId: string, matchKeys: readonly string[]): ClientIdChoice {
  const [match] = pendingMatches(memoryKey(table, userId, organizationId), matchKeys);
  return match ? { id: match.id, reused: true } : { id: crypto.randomUUID(), reused: false };
}

/** Dòng trên máy chủ so với thứ đang tạo: đúng hẳn, mới có phần đầu (các dòng con chưa ghi), hay là thứ khác. */
type SavedMatch = boolean | 'part';

interface CreateScope { table: ClientCreateTable; userId: string; organizationId: string; operation: string }
/** Mã đã chọn cho một lần bấm. `row`: vừa đọc thấy bản ghi mang mã đó. Có rồi thì khỏi gửi: nó vừa bị người dùng xoá thì gửi lại là dựng nó dậy. */
type SentChoice<T> = SentId & ClientIdChoice & { row?: T };

/** Lệnh đứt kết nối chưa quá 2 phút (cùng ngưỡng với dấu «chờ đối chiếu») thì còn có thể tới máy chủ. Lệnh đang gửi được xét riêng lúc chọn mã. */
const mayStillLand = ({ at }: UnconfirmedCreate) => Math.abs(Date.now() - at) < PENDING_SETTLE_MS;

/**
 * Chọn mã cho một lần bấm và nhớ nó là đang gửi. Không khớp hoặc khớp một lần gửi trước thì chọn ngay, không chờ gì, để hai lần bấm liền
 * nhau dùng chung một mã.
 *
 * NHIỀU lần gửi trước cùng khớp (khoá được gộp qua các lần sửa nên có thể giao nhau) thì phải hỏi máy chủ hết các mã đó rồi mới chọn, vì
 * khoá chính chỉ chặn được bản ghi thứ hai của ĐÚNG mã sắp gửi. Trong lúc hỏi mà lần lưu khác đổi một mã thì hỏi lại mã đó, không bao giờ
 * dùng câu trả lời cũ. Riêng mã chưa ai ghi xong mà đang được lần khác gửi thì khỏi hỏi lại, coi như lần đó sắp ghi. Đọc thấy bản ghi sắp
 * dùng rồi mà còn phải đợi mã khác thì đọc lại đúng nó rồi xét lại từ đầu. Rồi chọn:
 * - bản ghi đã có thì theo nó, khỏi gửi, thứ tự: mã của chính lần nhập này đã ghi thứ KHÁC (người dùng được báo bản ghi ấy trước), mã đã ghi
 *   đúng thứ đang tạo, mã khác đã ghi thứ khác. Còn mã chưa đọc được mà nó có thể đứng trước trong thứ tự này thì dừng, chưa gửi gì. Lần lưu
 *   khác vừa ghi xong thứ khác và đã báo người dùng thì không tính;
 * - chưa có thì chọn trong các mã mới có phần đầu (dòng tới trễ là cộng tồn, còn đầu phiếu tới trễ chỉ là phiếu rỗng), rồi mới tới mã chưa có gì.
 *   Lệnh còn có thể tới trễ thì phải dùng lại ĐÚNG mã của nó, và mã lần lưu khác đang gửi thì luôn tính vì lần đó sẽ ghi cả phần con.
 *   Có từ hai lệnh như thế thì gửi mã nào cũng có thể ra hai bản: dừng và dặn đợi.
 * Mã đã ghi xong mà nay đọc không thấy là có người xoá: không gửi lệnh tạo bằng mã đó nữa, kẻo dòng cũ của nó dính vào bản mới.
 * Lệnh gỡ một mã còn có thể tới (thứ vừa đọc được hay sắp ghi vào đó sẽ bị xoá), hay lệnh cũ còn có thể dựng lại bản đã xoá, thì cũng dừng
 * và dặn đợi, dù mới chỉ khớp một mã.
 */
async function takeClientId<T extends Row>({ table, userId, organizationId, operation }: CreateScope, matchKeys: readonly string[], isSaved: (row: T) => SavedMatch | Promise<SavedMatch>, prints: readonly string[] = []): Promise<SentChoice<T>> {
  const key = memoryKey(table, userId, organizationId);
  const take = (entry?: UnconfirmedCreate, row?: T): SentChoice<T> => ({ reused: !!entry, row, ...rememberUnconfirmed(table, userId, organizationId,
    { id: entry?.id ?? crypto.randomUUID(), matchKeys: [...entry?.matchKeys ?? [], ...matchKeys], prints: [...entry?.prints ?? [], ...prints], written: entry?.written }) });
  const press = `${key}|${matchKeys.find(isEntryKey) ?? matchKeys.join()}`;
  const stopped = [...watches].find(item => item.press === press && item.stopped);
  if (stopped) watches.delete(stopped);
  let entries = pendingMatches(key, matchKeys, liveEntries(stopped?.entries));
  markUsed(entries);
  const isOwn = (entry: UnconfirmedCreate) => entry.matchKeys.some(item => isEntryKey(item) && matchKeys.includes(item));
  // Mã không phải của lần nhập này: lần lưu khác đã ghi xong và đã báo người dùng. Lần nhập không có dấu riêng thì chưa chắc là của ai.
  const toldOthers = (entry: UnconfirmedCreate) => entry.known || (entry.written && matchKeys.some(isEntryKey));
  // Mã đã có lần lưu ghi xong thì phải hỏi, dù chỉ khớp mình nó: có thể là thứ khác trùng tên, hoặc bản đó đã bị xoá.
  if (entries.length < 2 && !entries[0]?.removing && !entries[0]?.written) return take(entries[0]);

  const answers = new Map<string, Answer<T>>();
  // `entries` luôn giữ đối tượng mới nhất của mỗi mã, kể cả mã mà bộ nhớ chung đã quên.
  const isFresh = (entry: UnconfirmedCreate) => answers.get(entry.id)?.asked === entry;
  const mustAsk = (entry: UnconfirmedCreate) => !isFresh(entry) && (entry.written || !entry.sending || !answers.has(entry.id));
  const watch: Watch = { key, press, entries, stopped: false };
  watches.add(watch);
  try {
    for (let next = entries; ;) {
      const asking = next;
      await Promise.all(asking.map(async asked => {
        // Xét TRƯỚC khi hỏi: lệnh cũ tới nơi trong lúc đang đọc thì kết quả đọc không có nó, dù đọc xong thì nó đã quá hạn.
        const late = (asked.sending > 0 || asked.lost) && mayStillLand(asked);
        const read = await readRecordById<T>(table, asked.id);
        answers.set(asked.id, read.state !== 'found' ? { asked, late, state: read.state } : { asked, late, row: read.row, state: isDeleted(read.row) ? 'deleted' : await isSaved(read.row) });
      }));
      entries = watch.entries = pendingMatches(key, matchKeys, watch.entries);
      next = entries.filter(mustAsk);
      if (next.length) continue;
      // Từ đây tới lúc nhớ mã được chọn không có bước chờ nào.
      const checked = entries.map(entry => {
        const answer = isFresh(entry) ? answers.get(entry.id) : undefined;
        const late = entry.sending > 0 || !!answer?.late;
        const gone = answer?.state === 'missing' && entry.written;
        return { entry, row: answer?.row, state: gone ? 'deleted' as const : answer?.state ?? 'missing', late, unsettled: late && (entry.removing || gone), own: isOwn(entry) };
      });
      const pick = (state: SavedMatch | 'missing' | 'unreadable', own = false) => checked.find(item => item.state === state && (item.own || !own));
      const known = pick(false, true) ?? pick('unreadable', true) ?? pick(true) ?? pick('unreadable') ?? checked.find(item => item.state === false && !toldOthers(item.entry));
      if (known?.state === 'unreadable') throw unknownOutcome(operation, known.entry.id, undefined);
      const landing = checked.filter(item => item.late && (item.state === 'missing' || item.state === 'part'));
      // Nhận bản ghi của lần khác trong khi lệnh của CHÍNH lần nhập này còn trên đường thì bản ghi của nó tới sau mà không ai được báo.
      const accept = !!known && !(known.state === true && landing.some(item => item.own));
      const open = pick('part') ? 'part' : 'missing';
      const racing = landing.filter(item => item.entry.sending || item.state === open);
      if (checked.some(item => item.unsettled) || (!accept && (known || racing.length > 1))) {
        throw new FinancialWorkflowError(`Chưa ${operation}: lần lưu trước vừa mất kết nối và có thể còn đang tới máy chủ. Chưa gửi thêm gì để khỏi tạo trùng. Đợi khoảng 2 phút rồi bấm lưu lại.`, 'failure', []);
      }
      const chosen = accept ? known : racing[0] ?? pick(open);
      if (chosen?.row && asking.some(item => item !== chosen.entry)) { next = [chosen.entry]; continue; }
      watches.delete(watch);
      return take(chosen?.entry, chosen?.row);
    }
  } catch (error) {
    watch.stopped = true;
    markUsed(watch.entries);
    throw error;
  }
}

/**
 * Ghi lại một bước của một lần gửi. Trả lại mã với mọi khoá, mọi dấu nội dung của các lần đã gửi nó. `sent` là bắt đầu; các bước sau là lúc
 * dừng, mỗi lần gửi đúng một bước:
 * - `lost`: chưa rõ kết quả. `refused`: máy chủ từ chối rõ. `part`: chắc chắn phần đầu còn đó mà chưa có phần con.
 * - `removed`: đã gỡ phần đầu. Bỏ hẳn mã, kể cả khi phần con của lần trước còn trên đường: phần đầu không còn thì khoá ngoại chặn nó, còn dùng
 *   lại mã thì nó dính vào bản ghi mới (dòng nhập kho cũ thành dòng xuất).
 * - `known`: đã rõ cả bản ghi (đã ghi, hoặc đã báo người dùng), lần tạo sau không dùng lại mã này.
 * - `told`: đã báo người dùng là phần đầu bản ghi khác thứ lần này đang tạo, còn phần con thì chưa rõ. Chỉ lần nhập này thôi dùng mã đó.
 * Riêng `removing` là lúc sắp gửi lệnh gỡ, lần gửi vẫn chưa dừng.
 * Các lần lưu chồng nhau có thể gửi chung một mã, nên chỉ quên mã khi không lần nào còn đang gửi hay chưa rõ: máy chủ từ chối lần này không
 * nói gì về lần kia.
 */
export function recordStep(table: ClientCreateTable, userId: string, organizationId: string, sent: SentId, step: 'sent' | 'removing' | 'removed' | 'lost' | 'refused' | 'part' | 'known' | 'told'): SentId {
  const key = memoryKey(table, userId, organizationId);
  const live = liveEntries(unconfirmed.get(key));
  const old = live.find(item => item.id === sent.id);
  const both = (a: readonly string[] = [], b: readonly string[] = []) => [...new Set([...a, ...b])];
  const id = sent.id;
  const matchKeys = step === 'told' ? (old?.matchKeys ?? []).filter(item => !sent.matchKeys.includes(item)) : both(old?.matchKeys, sent.matchKeys);
  const prints = both(old?.prints, sent.prints);
  const sending = Math.max(0, (old?.sending ?? 0) + (step === 'sent' ? 1 : step === 'removing' ? 0 : -1));
  const lost = step === 'lost' || step === 'part' || (step !== 'known' && step !== 'removed' && !!old?.lost);
  const known = step === 'known', written = known || !!old?.written || !!sent.written;
  const removing = step === 'removing' || (step === 'lost' && !!old?.removing);
  const entry: UnconfirmedCreate = { id, matchKeys, prints, sending, lost, known, written, removing, at: Date.now(), usedAt: Date.now() };
  for (const watch of watches) {
    if (watch.key === key) watch.entries = [...step === 'removed' ? [] : [entry], ...watch.entries.filter(item => item.id !== id)];
  }
  // Không có khoá thì lần sau không nhận ra được: khỏi nhớ.
  const kept = matchKeys.length && (sending || lost) ? [entry] : [];
  unconfirmed.set(key, [...live.filter(item => item !== old), ...kept]);
  return { id, matchKeys, prints };
}

/** Nhớ mã của một lần gửi chưa biết chắc kết quả (ghi TRƯỚC khi gửi, để lần bấm khi lệnh cũ còn treo cũng dùng lại). */
export function rememberUnconfirmed(table: ClientCreateTable, userId: string, organizationId: string, sent: SentId): SentId {
  return recordStep(table, userId, organizationId, sent, 'sent');
}

/** Lần lưu khác cũng đang gửi mã này, hoặc đã ghi xong nó: lần đang hỏi không được gỡ bản ghi. */
export function usedByOthers(table: ClientCreateTable, userId: string, organizationId: string, id: string): boolean {
  const entry = unconfirmed.get(memoryKey(table, userId, organizationId))?.find(item => item.id === id);
  return !!entry && (entry.sending > 1 || entry.written);
}

/** Đã biết chắc kết quả của mã này (đã ghi, hoặc đã báo người dùng): lần tạo sau không dùng lại nó. */
export function forgetUnconfirmed(table: ClientCreateTable, userId: string, organizationId: string, id: string): SentId {
  return recordStep(table, userId, organizationId, { id, matchKeys: [] }, 'known');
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
  watches.clear();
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

/**
 * Gửi lệnh tạo bằng mã đã chọn, rồi nhớ hay quên mã theo kết quả. `matchKeys`, `prints`: của riêng lần bấm này. `sameHead`: chỉ khai khi bản
 * ghi còn phần con do nơi gọi ghi tiếp; khi đó phần đầu đúng thì mã vẫn tính là đang gửi, nơi gọi ghi bước dừng bằng `recordStep`.
 */
async function sendOnce<T extends Row>({ table, userId, organizationId, operation, payload }: CreateScope & { payload: Record<string, unknown> }, { row, ...choice }: SentChoice<T>, matchKeys: readonly string[], prints?: readonly string[], sameHead?: (row: T) => boolean): Promise<{ outcome: ClientCreateOutcome<T>; sent: SentChoice<T> }> {
  let sent: SentChoice<T> = choice;
  // Đã báo người dùng một bản ghi còn phần con thì phần con đó vẫn chưa rõ: chỉ lần nhập này thôi dùng mã ấy.
  const told = () => (sameHead ? recordStep(table, userId, organizationId, { id: sent.id, matchKeys }, 'told') : recordStep(table, userId, organizationId, sent, 'known'));
  try {
    let outcome: ClientCreateOutcome<T> = row ? { row, replayed: true } : await insertWithClientId<T>(table, sent.id, payload, operation);
    if (outcome.deleted) {
      // Lần trước đã tạo rồi bị xoá: bản ghi đó không còn dùng được. Lần bấm này là một lần tạo mới, mã mới.
      forgetUnconfirmed(table, userId, organizationId, sent.id);
      sent = { reused: false, ...rememberUnconfirmed(table, userId, organizationId, { id: crypto.randomUUID(), matchKeys, prints }) };
      outcome = await insertWithClientId<T>(table, sent.id, payload, operation);
    }
    if (sameHead) {
      const { id } = outcome.row;
      if (outcome.replayed && !sameHead(outcome.row)) told();
      else if (id !== sent.id) {
        // Máy chủ đặt mã khác mã đã gửi: từ đây nhớ theo mã của máy chủ.
        recordStep(table, userId, organizationId, sent, 'known');
        recordStep(table, userId, organizationId, { id, matchKeys }, 'sent');
      }
      return { outcome, sent };
    }
    // Lần lưu khác có thể đã dùng chung mã trong lúc chờ: lấy khoá và dấu nội dung của mọi lần đã gửi nó.
    return { outcome, sent: { ...sent, ...recordStep(table, userId, organizationId, sent, 'known') } };
  } catch (error) {
    if (error instanceof FinancialAlreadyRecordedError) told();
    else recordStep(table, userId, organizationId, sent, error instanceof FinancialWorkflowError || hasUnconfirmedResponse(error) ? 'lost' : 'refused');
    throw error;
  }
}

export interface CreateWithMemoryInput {
  table: ClientCreateTable;
  userId: string;
  organizationId: string;
  payload: Record<string, unknown>;
  /** Trường nhận dạng của bản ghi đang tạo, để so với dòng đọc lại và để chọn lại mã. */
  person: PersonFields;
  /** Dấu của một lần nhập trên form: sửa cả tên lẫn SĐT giữa hai lần bấm vẫn là cùng một khách đang nhập. */
  entryKey?: string;
  /** Đọc trường nhận dạng từ một dòng của bảng. */
  personOf: (row: Record<string, unknown>) => PersonFields;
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
  const prints = [payloadFingerprint(input.payload)];
  const choice: SentChoice<T> = input.clientId
    ? { reused: false, ...rememberUnconfirmed(input.table, input.userId, input.organizationId, { id: input.clientId, matchKeys, prints }) }
    : await takeClientId<T>(input, matchKeys, row => samePerson(input.personOf(row as unknown as Record<string, unknown>), input.person), prints);
  const { outcome, sent } = await sendOnce<T>(input, choice, matchKeys, prints);
  const row = outcome.row as unknown as Record<string, unknown>;
  if (outcome.replayed && !input.clientId && (!samePerson(input.personOf(row), input.person) || savedBeforeEdit(row, input.payload, sent.prints ?? prints))) {
    throw new FinancialAlreadyRecordedError(
      `${input.describe(row)} đã được tạo ở lần gửi trước với thông tin lúc đó (mã ${outcome.row.id}). Mở bản ghi đó để kiểm tra và sửa nếu cần; bấm lưu lại nếu vẫn muốn tạo thêm.${input.alreadyNote ? ` ${input.alreadyNote}` : ''}`,
      [outcome.row.id],
    );
  }
  return { row: outcome.row, replayed: outcome.replayed, clientId: sent.id };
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
   * Chỉ khai khi bản ghi còn phần con do nơi gọi ghi tiếp. Nhiều lần gửi chưa rõ cùng khớp thì hỏi: dòng này có đúng là bản ghi đang tạo,
   * KỂ CẢ phần con của nó, không. Không đọc được phần con thì ném lỗi chưa rõ: lần bấm đó chưa gửi gì. Có khai thì tạo xong phần đầu, mã
   * vẫn tính là đang gửi; nơi gọi ghi xong phần con rồi báo bước dừng bằng `recordStep`.
   */
  isSaved?: (row: Record<string, unknown>) => Promise<SavedMatch>;
  /** Tên hiển thị trong câu báo khi lần trước đã ghi với thông tin khác. */
  describe: (row: Record<string, unknown>) => string;
}

export interface CreateRecordOnceOutcome<T> extends CreateWithMemoryOutcome<T> {
  /** Lần tạo này dùng lại mã của một lần gửi trước còn chưa rõ. */
  prior: boolean;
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
  const choice = await takeClientId<T>(input, input.matchKeys, row => (input.isSaved ?? input.sameAs)(row as unknown as Record<string, unknown>));
  const { outcome, sent } = await sendOnce<T>(input, choice, input.matchKeys, undefined, input.isSaved && (row => input.sameAs(row as unknown as Record<string, unknown>)));
  const row = outcome.row as unknown as Record<string, unknown>;
  if (outcome.replayed && !input.sameAs(row)) {
    throw new FinancialAlreadyRecordedError(
      `${input.describe(row)} đã được tạo ở lần gửi trước với thông tin lúc đó (mã ${outcome.row.id}). Mở bản ghi đó để kiểm tra và sửa nếu cần; bấm lưu lại nếu vẫn muốn tạo thêm.`,
      [outcome.row.id],
    );
  }
  return { row: outcome.row, replayed: outcome.replayed, clientId: sent.id, prior: sent.reused };
}
