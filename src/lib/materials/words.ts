// Chữ Việt dùng chung cho kho vật tư: cắt chữ, so chữ có dấu với chữ gõ không dấu, độ nặng của từng chữ.
// Hai danh sách dưới đây là nơi DUY NHẤT được viết chữ cụ thể. Tên món, tên việc không được nằm trong mã.

/** Cách gọi khác của cùng một thứ: chữ bên trái đổi thành chữ bên phải trước khi so. */
const SAME_THING: ReadonlyArray<readonly [string, string]> = [
  ['lavabo', 'bồn rửa mặt'],
  ['bình ắc quy', 'acquy'],
  ['ắc quy', 'acquy'],
  ['bình điện', 'acquy'],
  ['cầu dao', 'cb'],
  ['aptomat', 'cb'],
  ['bóng led', 'bóng đèn led'],
  ['nc', 'nước'],
  ['cụm', 'bộ'],
];

/** Chữ chung: động từ, tình trạng, hư từ, nơi chốn, đơn vị. Có hay không cũng không đổi món đang nói tới. */
const COMMON_PHRASES = [
  'mua, đặt, sửa, thay, làm, lắp, gắn, thêm, dư, kiểm tra, xử lý, thi công, vệ sinh, tháo, khoan',
  'hư, hỏng, bị, gãy, bể, vỡ, tét, rỉ, sét, rò, chảy, xì, nghẹt, tắc, lỏng, xệ, kẹt, bung, rớt, rơi, yếu, chậm, mất, thiếu',
  'rỉ nước, chảy nước, rò nước, xì nước, thoát nước, vô nước, có nước, khoá nước',
  'không, được, và, của, do, vì, lại, lên, ra, cho, với, tại, ở, chỗ, để, này, mới, loại, tốt, thế',
  'khách, phòng, nhà, toà, tầng, khu, toilet, nhà tắm, hành lang, nhà xe, văn phòng, cầu thang, sân thượng, tầng hầm',
  'bộ, cái, chiếc, cuộn, cây, gói, hộp, chai, lọ, thùng, tấm, viên, đôi, món, mét',
].flatMap(line => line.split(', '));

/** Một chữ: `base` bỏ dấu; `marked` có dấu (ngã viết thành hỏi vì hay gõ lẫn); `common` là chữ chung. */
export interface Word {
  base: string;
  marked: string;
  common: boolean;
}

export type WordWeight = (word: Word) => number;

const COMMON_WEIGHT = 0.1;
const FOLD_FROM = 'àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ';
const FOLD_TO = 'aaaaaaaaaaaaaaaaaeeeeeeeeeeeiiiiiooooooooooooooooouuuuuuuuuuuyyyyyd';
const FOLD = new Map([...FOLD_FROM].map((char, index) => [char, FOLD_TO[index] ?? char]));

/** Bỏ dấu, chữ thường, gộp khoảng trắng. Phải trùng từng chữ với hàm `hermes_name_fold_v1` của máy chủ. */
export function foldMaterialText(value: string | null | undefined): string {
  const lower = String(value ?? '').normalize('NFC').toLowerCase();
  return [...lower].map(char => FOLD.get(char) ?? char).join('').replace(/\s+/g, ' ').trim();
}

/** Cùng một chữ: bỏ dấu giống nhau, và dấu giống nhau hoặc một bên gõ không dấu. «tủ» khác «từ», «tu» là cả hai. */
export function sameWord(a: Word, b: Word): boolean {
  return a.base === b.base && (a.marked === b.marked || a.marked === a.base || b.marked === b.base);
}

export function hasWord(words: readonly Word[], wanted: Word): boolean {
  return words.some(word => sameWord(word, wanted));
}

/** Từ vị trí `start` có đúng cụm chữ này không. */
export function startsPhrase(words: readonly Word[], phrase: readonly Word[], start = 0): boolean {
  return phrase.length > 0 && phrase.every((part, offset) => {
    const word = words[start + offset];
    return word !== undefined && sameWord(word, part);
  });
}

/** Cắt thành chữ, bỏ mã phòng, cỡ, số («G03», «60cm», «4.0») vì chúng không nói đó là món gì. */
export function rawWords(text: string | null | undefined): Word[] {
  const found = String(text ?? '').normalize('NFC').toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  return found.filter(part => !/\p{N}/u.test(part)).map(part => ({
    base: foldMaterialText(part), marked: part.normalize('NFD').replace(/\u0303/g, '\u0309').normalize('NFC'), common: false,
  }));
}

/** Xếp các cụm theo chữ đầu để mỗi chữ chỉ dò vài cụm, cụm dài đứng trước. */
function byFirstWord<T>(entries: ReadonlyArray<readonly [Word[], T]>): Map<string, Array<readonly [Word[], T]>> {
  const index = new Map<string, Array<readonly [Word[], T]>>();
  for (const entry of [...entries].sort((a, b) => b[0].length - a[0].length)) {
    const first = entry[0][0]?.base ?? '';
    index.set(first, [...(index.get(first) ?? []), entry]);
  }
  return index;
}

const SYNONYMS = byFirstWord(SAME_THING.map(([from, to]) => [rawWords(from), rawWords(to)] as const));
const COMMON = byFirstWord(COMMON_PHRASES.map(phrase => [rawWords(phrase), true] as const));

/** Các chữ của một tên: đã đổi cách gọi khác về một cách gọi, đã đánh dấu chữ chung. */
export function readWords(text: string | null | undefined): Word[] {
  const raw = rawWords(text);
  const words: Word[] = [];
  for (let at = 0; at < raw.length;) {
    const found = SYNONYMS.get(raw[at]!.base)?.find(([from]) => startsPhrase(raw, from, at));
    words.push(...(found ? found[1] : [raw[at]!]).map(word => ({ ...word })));
    at += found ? found[0].length : 1;
  }
  words.forEach((word, at) => {
    const phrase = COMMON.get(word.base)?.find(([part]) => startsPhrase(words, part, at))?.[0] ?? [];
    for (const part of words.slice(at, at + phrase.length)) part.common = true;
  });
  return words;
}

/** Các chữ nói đó là món gì (bỏ chữ chung). */
export const itemWords = (words: readonly Word[]): Word[] => words.filter(word => !word.common);

/** Chữ có trong nhiều tên của danh mục thì nhẹ, chữ hiếm hoặc chưa gặp thì nặng, chữ chung nhẹ nhất. 0..1. */
export function weighWords(names: ReadonlyArray<readonly Word[]>): WordWeight {
  const seen = new Map<string, number>();
  const bases = names.flatMap(name => [...new Set(name.map(word => word.base))]);
  for (const base of bases) seen.set(base, (seen.get(base) ?? 0) + 1);
  const full = Math.log(1 + Math.max(1, names.length));
  return word => (word.common ? COMMON_WEIGHT : Math.log(1 + names.length / (1 + (seen.get(word.base) ?? 0))) / full);
}

/** Phần (tính theo độ nặng) các chữ của `part` có mặt trong `whole`, 0..1. */
export function coverage(part: readonly Word[], whole: readonly Word[], weigh: WordWeight): number {
  let total = 0;
  let shared = 0;
  for (const word of part) {
    const weight = weigh(word);
    total += weight;
    if (hasWord(whole, word)) shared += weight;
  }
  return total ? shared / total : 0;
}

/** Hai tên giống nhau tới đâu, tính cả hai chiều: thiếu chữ hay thừa chữ đều kéo điểm xuống. 0..1. */
export function likeness(a: readonly Word[], b: readonly Word[], weigh: WordWeight): number {
  const forward = coverage(a, b, weigh);
  const backward = coverage(b, a, weigh);
  return forward + backward ? 2 * forward * backward / (forward + backward) : 0;
}
