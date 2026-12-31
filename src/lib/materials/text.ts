// Tách tên phiếu chi thành từng món mua: «mua 5 bộ nhấn xả G03-12AB + băng keo» ⇒ nhấn xả ×5, băng keo.
// Tên phiếu được cắt thành mẩu một lần, các bước sau chỉ bỏ bớt mẩu nên không bao giờ làm vỡ chữ.
import { foldMaterialText, hasWord, itemWords, rawWords, readWords, sameWord, startsPhrase, type Word } from './words';

export { foldMaterialText } from './words';

export interface TitlePart {
  text: string;
  quantity: number | null;
  unit: string | null;
}

export interface TitlePlace {
  buildingCode?: string | null;
  buildingName?: string | null;
  roomName?: string | null;
  typeNames?: readonly string[];
}

type Kind = 'word' | 'number' | 'times' | 'length' | 'size' | 'price' | 'code' | 'break';

interface Token {
  text: string;
  kind: Kind;
  word: Word | null;
}

interface Segment {
  tokens: Token[];
  /** Phần trong ngoặc: chỉ lấy số lượng, không phải tên món. */
  aside: boolean;
  /** Đứng sau dấu « - »: có thể là phần nói rõ của đoạn trước. */
  dashed: boolean;
}

interface Item {
  tokens: Token[];
  quantity: number | null;
  unit: string | null;
  codes: string[];
  dashed: boolean;
}

const set = (text: string) => rawWords(text);
const LEADING = set('mua đặt thay thêm dư lắp gắn sửa');
const CONNECTORS = set('cho ở tại của lắp gắn');
const ADDRESS_NOUNS = set('phòng nhà toà tầng');
const PLACE_NOUNS = set('phòng nhà toà tầng khu kho xưởng sân hầm toilet hành');
const QUANTITY_UNITS = set('bộ cái chiếc cuộn cây gói hộp chai lọ thùng tấm viên đôi mét lít');
const CONTAINERS = set('chai cuộn gói lọ');
const GENERIC = 'vật tư, đồ, hàng, linh kiện, thiết bị, phụ kiện, các loại, lặt vặt, điện nước, điện, nước, online, shopee'.split(', ').map(set);
const [PURPOSE, COMBO, BUY] = [set('để')[0]!, set('combo')[0]!, set('mua')[0]!];
const NUMBER_WORDS: ReadonlyMap<string, number> = new Map([
  ['một', 1], ['mot', 1], ['hai', 2], ['ba', 3], ['bốn', 4], ['năm', 5], ['sáu', 6], ['bảy', 7], ['tám', 8], ['chín', 9], ['mười', 10],
]);

const isOneOf = (token: Token | undefined, words: readonly Word[]) => Boolean(token?.word && hasWord(words, token.word));
const isWord = (token: Token | undefined, word: Word) => Boolean(token?.word && sameWord(token.word, word));
const wordsOf = (tokens: readonly Token[]) => tokens.flatMap(token => (token.word ? [token.word] : []));
const textOf = (tokens: readonly Token[]) => tokens.map(token => token.text).join(' ');
const compact = (text: string | null | undefined) => foldMaterialText(text).replace(/[^\p{L}\p{N}]/gu, '');

/** Bỏ đuôi « - <loại chi>» và « - mua …»: đó là tên phiếu tổng, không phải món. */
function withoutParentTitle(title: string, typeNames: readonly string[]): string {
  const parts = title.split(/[^\S\n]+-[^\S\n]+/);
  const types = new Set(typeNames.map(compact));
  const cut = parts.findIndex((part, index) => index > 0 && (types.has(compact(part)) || isWord(readToken(part.trim().split(/\s+/)[0] ?? ''), BUY)));
  return (cut > 0 ? parts.slice(0, cut) : parts).join(' - ');
}

function kindOf(text: string): Kind {
  if (/^[-+;,()\n]$/.test(text) || /^(?:và|va)$/iu.test(text)) return 'break';
  if (/^\d+$/.test(text)) return 'number';
  if (/^x\d+$/iu.test(text)) return 'times';
  if (/^\d+(?:[.,]\d+)?m$/iu.test(text)) return 'length';
  if (/^\d[\d.,]*(?:k|đ|d|vnđ|vnd|tr)$/iu.test(text) || /^\d{1,3}(?:[.,]000)+$/.test(text)) return 'price';
  if (/^\d+(?:[.,]\d+)+$/.test(text) || /^\d+(?:[.,]\d+)?(?:cm|mm|ly|w|v|a|kg|g|l|inch|m\d+)$/iu.test(text)) return 'size';
  return /\p{N}/u.test(text) ? 'code' : 'word';
}

function readToken(text: string): Token {
  const kind = kindOf(text);
  return { text, kind, word: kind === 'word' ? rawWords(text)[0] ?? null : null };
}

function readTokens(title: string): Token[] {
  const spaced = title.normalize('NFC')
    .replace(/(\p{L})\s*[-/]\s*(?=lạnh)/giu, '$1 ')
    .replace(/(\p{L})[-/](?=\p{L}+(?:\s|$))/gu, '$1 ')
    .replace(/(^|\s)(?:x|sl)\s*:?\s+(?=\d)/giu, '$1x')
    .replace(/,(?!\d)|[+;()\n]/g, mark => ` ${mark === '\n' ? '+' : mark} `);
  return spaced.split(/\s+/).map(part => part.replace(/[.:!?]+$/, '')).filter(Boolean).map(readToken);
}

function cutSegments(tokens: readonly Token[]): Segment[] {
  const segments: Segment[] = [{ tokens: [], aside: false, dashed: false }];
  for (const token of tokens) {
    if (token.kind === 'break') segments.push({ tokens: [], aside: token.text === '(', dashed: token.text === '-' });
    else segments[segments.length - 1]!.tokens.push(token);
  }
  return segments.filter(segment => segment.tokens.length);
}

/** «1 bóng 55k», «35.000đ»: giá ghi kèm, không phải tên món. */
function withoutPrices(tokens: readonly Token[]): Token[] {
  const drop = new Set<number>();
  tokens.forEach((token, index) => {
    if (token.kind !== 'price') return;
    drop.add(index);
    if (tokens[index - 1]?.kind === 'word' && tokens[index - 2]?.kind === 'number') drop.add(index - 1).add(index - 2);
  });
  return tokens.filter((_, index) => !drop.has(index));
}

/** Cắt phần chỉ mục đích («để gắn camera…») và nơi chốn («cho phòng 302», «nhà 331EF», «G03-12AB»), nhớ lại mã nơi chốn. */
function withoutPlace(tokens: readonly Token[], place: TitlePlace): { tokens: Token[]; codes: string[] } {
  const names = [place.roomName, place.buildingName].map(name => (name ?? '').split(/\s+/).filter(Boolean))
    .filter(name => name.length > 1);
  const cut = tokens.findIndex((token, index) => {
    if (!index) return false;
    const next = tokens[index + 1];
    const nextIsCode = next?.kind === 'code' || next?.kind === 'number';
    return isWord(token, PURPOSE) || (isOneOf(token, ADDRESS_NOUNS) && nextIsCode)
      || (isOneOf(token, CONNECTORS) && (next?.kind === 'code' || isOneOf(next, PLACE_NOUNS)));
  });
  const kept = cut < 0 ? [...tokens] : tokens.slice(0, cut);
  for (const name of names) {
    const at = kept.findIndex((_, start) => name.every((part, offset) => compact(kept[start + offset]?.text) === compact(part)));
    if (at > 0) kept.splice(at, name.length);
  }
  return {
    tokens: kept.filter(token => token.kind !== 'code'),
    codes: tokens.filter(token => token.kind === 'code').map(token => token.text),
  };
}

function numberOf(token: Token | undefined): number | null {
  if (token?.kind === 'number') return Number(token.text);
  if (token?.kind === 'times') return Number(token.text.slice(1));
  return token?.word ? NUMBER_WORDS.get(token.text.toLowerCase()) ?? null : null;
}

/** Lấy số lượng ra khỏi tên món: «5 bộ …», «hai bình …», «5m dây», «… x10», «… 3 cái». */
function takeQuantity(tokens: readonly Token[]): Pick<Item, 'tokens' | 'quantity' | 'unit'> {
  if (tokens.some(token => isWord(token, COMBO))) return { tokens: [...tokens], quantity: null, unit: null };
  const [first, second] = tokens;
  if (first?.kind === 'length' && tokens.length > 1) {
    return { tokens: tokens.slice(1), quantity: Number.parseFloat(first.text.replace(',', '.')), unit: 'mét' };
  }
  const at = tokens.findIndex((token, index) => token.kind === 'times' || (index === 0 && numberOf(token) !== null && tokens.length > 1)
    || (token.kind === 'number' && isOneOf(tokens[index + 1], QUANTITY_UNITS)));
  if (at >= 0) {
    const hasUnit = isOneOf(tokens[at + 1], QUANTITY_UNITS);
    return {
      tokens: tokens.filter((_, index) => index !== at && !(hasUnit && index === at + 1)),
      quantity: numberOf(tokens[at]), unit: hasUnit ? tokens[at + 1]!.text.toLowerCase() : null,
    };
  }
  if (isOneOf(first, CONTAINERS) && second) return { tokens: tokens.slice(1), quantity: null, unit: first!.text.toLowerCase() };
  return { tokens: [...tokens], quantity: null, unit: null };
}

/** Bỏ các chữ quá chung đứng đầu: «vật tư bóng đèn» ⇒ «bóng đèn». */
function withoutGeneric(tokens: readonly Token[]): Token[] {
  const lead = tokens.findIndex(token => !token.word);
  const words = wordsOf(lead < 0 ? tokens : tokens.slice(0, lead));
  const phrase = GENERIC.find(part => startsPhrase(words, part));
  return phrase ? withoutGeneric(tokens.slice(phrase.length)) : [...tokens];
}

function dropWhile(tokens: readonly Token[], words: readonly Word[]): Token[] {
  const from = tokens.findIndex(token => !isOneOf(token, words));
  return from < 0 ? [] : tokens.slice(from);
}

const namesItem = (tokens: readonly Token[]) => itemWords(readWords(textOf(withoutGeneric(tokens)))).length > 0;

/** Chữ này có nói rõ món gì không, hay chỉ ghi chung như «vật tư điện», «đồ nước». */
export const namesAnItem = (text: string): boolean => namesItem(readTokens(text));

function readItem(segment: Segment, place: TitlePlace): Item {
  const located = withoutPlace(withoutPrices(dropWhile(segment.tokens, LEADING)), place);
  const counted = takeQuantity(located.tokens);
  const named = withoutGeneric(counted.tokens);
  const vague = !namesItem(counted.tokens);
  const purposed = segment.tokens.some((token, index) => index > 0 && isWord(token, PURPOSE));
  let tokens = named.length ? named : counted.tokens;
  if (vague) tokens = purposed ? counted.tokens : counted.tokens.filter(token => token.kind === 'size');
  return { tokens: segment.aside ? [] : tokens, quantity: counted.quantity, unit: counted.unit, codes: located.codes, dashed: segment.dashed };
}

/** Đoạn không có tên món («- 5 cái», «- 304-512GH», «, 60cm») là phần nói thêm của món đứng trước. */
function joinLoose(items: readonly Item[]): Item[] {
  const joined: Item[] = [];
  for (const item of items) {
    const last = joined[joined.length - 1];
    if (wordsOf(item.tokens).length || !last) {
      const heading = last && item.dashed && last.quantity === null && wordsOf(last.tokens).every(word => hasWord(wordsOf(item.tokens), word));
      if (heading) joined.pop();
      joined.push(heading && !item.codes.length ? { ...item, codes: last.codes } : { ...item });
      continue;
    }
    last.tokens = [...last.tokens, ...item.tokens];
    last.quantity ??= item.quantity;
    last.unit ??= item.unit;
    if (!last.codes.length) last.codes = item.codes;
  }
  return joined;
}

/** true: ghi đúng toà / phòng của phiếu; false: ghi nơi khác; null: không ghi hoặc không đủ để biết. */
function isHere(codes: readonly string[], place: TitlePlace): boolean | null {
  const buildings = `${place.buildingCode ?? ''},${place.buildingName ?? ''}`.split(',').map(compact).filter(Boolean);
  const room = compact(place.roomName);
  if (!codes.length || !buildings.length) return null;
  const parts = codes.map(code => code.split('-').map(compact));
  if (parts.some(part => part.some(piece => buildings.includes(piece)) || part.length === 1 && part[0] === room)) return true;
  return parts.every(part => part.length === 1 && /^\p{L}?\d{1,3}$/u.test(part[0]!)) && !room ? null : false;
}

export function splitVoucherTitle(title: string, place: TitlePlace = {}): TitlePart[] {
  const tokens = readTokens(withoutParentTitle(title ?? '', place.typeNames ?? []));
  const items = joinLoose(cutSegments(tokens).map(segment => readItem(segment, place))).filter(item => item.tokens.length);
  const kept = items.filter(item => isHere(item.codes, place) !== false);
  return (kept.length ? kept : items).map(item => ({ text: textOf(item.tokens), quantity: item.quantity, unit: item.unit }));
}

/** Các phòng được nhắc trong tên phiếu: «mua sen 204-12AB» ⇒ «204». */
export function roomsInTitle(title: string | null | undefined): string[] {
  return readTokens(title ?? '').filter(token => token.kind === 'code' || token.kind === 'number')
    .map(token => foldMaterialText(token.text.split('-')[0]));
}
