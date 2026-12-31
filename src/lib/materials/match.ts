// So chữ người ta gõ với danh mục vật tư: tên đã học, trùng tên, rồi gần giống.
import type { MatchMaterial, MaterialMatchData } from '@/types/materialFlow';
import { foldMaterialText, hasWord, itemWords, likeness, readWords, startsPhrase, weighWords, type Word, type WordWeight } from './words';

export interface MaterialMatch {
  material_id: string | null;
  kind: 'alias' | 'exact' | 'fuzzy' | 'none';
  /** 0..1 */
  score: number;
  /** Mã các món gần nhất để người dùng chọn nhanh, tối đa 3. */
  others: string[];
}

interface CatalogEntry {
  material: MatchMaterial;
  /** Các cách gọi của món; cách đầu tiên là cả tên. */
  names: Word[][];
  /** Tên nói rõ là cả bộ: «Bộ vòi xịt», «Cụm vòi củ sen». */
  isSet: boolean;
}

interface Ranked {
  material: MatchMaterial;
  score: number;
  exact: boolean;
  /** Có thể chính là món này: không bên nào có chữ riêng đáng kể. */
  same: boolean;
  /** Đủ gần để đưa ra cho người chọn. */
  near: boolean;
}

/** Điểm từ mức này mới tự chọn món. */
export const PICK = 0.7;
/** Món đứng nhì phải kém ít nhất chừng này, không thì để người chọn. */
export const GAP = 0.12;
/** Chữ nặng từ mức này là chữ phân biệt: bên này có, bên kia không thì là món khác. */
const TELLING = 0.5;
const NEAR = 0.5;
const NEAR_INSIDE = 0.35;
const MAX_OTHERS = 3;

/** Chữ chỉ cả bộ («cụm» đã đổi thành «bộ» ở words.ts). «cụm vòi sen» là cả cụm, khác với «vòi sen». */
const SET = readWords('bộ')[0]!;
export const saysSet = (words: readonly Word[]) => hasWord(words, SET);

const catalogs = new WeakMap<readonly MatchMaterial[], { entries: CatalogEntry[]; weigh: WordWeight }>();

/** Một món có thể có vài cách gọi: «CB - cầu dao», «Vòi sen (bát sen)», «ốc nắp bồn cầu - mẫu 12AB». */
function namesOf(name: string): Word[][] {
  const inside = [...name.matchAll(/\(([^)]*)\)/g)].map(found => found[1] ?? '');
  const outside = name.replace(/\([^)]*\)/g, ' ');
  const [first = '', ...rest] = outside.split(/\s+-\s+/);
  const whole = itemWords(readWords(outside));
  if (!whole.length) return [readWords(name)];
  const isShortCode = /^\p{Lu}+$/u.test(first.trim());
  const variants = [first, ...rest, ...inside].map(text => itemWords(readWords(text)));
  return [whole, ...variants.filter((words, index) => words.length > 1 || (index === 0 && isShortCode && words.length === 1))];
}

/** Danh mục đã tách chữ; tính một lần cho mỗi lần tải danh mục. */
export function catalogOf(materials: readonly MatchMaterial[]) {
  const known = catalogs.get(materials);
  if (known) return known;
  const entries = materials.map((material): CatalogEntry => ({ material, names: namesOf(material.name), isSet: saysSet(readWords(material.name)) }));
  const catalog = { entries, weigh: weighWords(entries.map(entry => entry.names[0] ?? [])) };
  catalogs.set(materials, catalog);
  return catalog;
}

/** Mọi chữ phân biệt của `part` đều có trong `whole`. */
export function allTellingIn(part: readonly Word[], whole: readonly Word[], weigh: WordWeight): boolean {
  return part.every(word => weigh(word) < TELLING || hasWord(whole, word));
}

/** Hai cụm nói về cùng một thứ: cùng chữ đầu; chữ đầu nhẹ («vòi» của «vòi củ sen») thì được phép thiếu. */
export function sameHead(one: readonly Word[], two: readonly Word[], weigh: WordWeight): boolean {
  const [a, b] = [itemWords(one), itemWords(two)];
  const starts = (left: readonly Word[], right: readonly Word[]) => Boolean(left[0] && right[0] && hasWord([left[0]], right[0]));
  if (starts(a, b)) return true;
  if (!allTellingIn(a, b, weigh) && !allTellingIn(b, a, weigh)) return false;
  const light = (words: readonly Word[]) => words[0] !== undefined && weigh(words[0]) < TELLING;
  return (light(a) && starts(a.slice(1), b)) || (light(b) && starts(a, b.slice(1)));
}

function compare(wanted: readonly Word[], name: readonly Word[], weigh: WordWeight): Omit<Ranked, 'material'> {
  const score = likeness(wanted, name, weigh);
  const [wantedInside, nameInside] = [allTellingIn(wanted, name, weigh), allTellingIn(name, wanted, weigh)];
  const headThere = name[0] !== undefined && (weigh(name[0]) < TELLING || hasWord(wanted, name[0]));
  return {
    score, exact: wanted.length === name.length && startsPhrase(wanted, name),
    same: headThere && (wantedInside || nameInside),
    near: wantedInside || nameInside ? score >= NEAR_INSIDE : score >= NEAR && sameHead(wanted, name, weigh),
  };
}

export function rankMaterials(text: string, materials: readonly MatchMaterial[]): Ranked[] {
  const { entries, weigh } = catalogOf(materials);
  const words = readWords(text);
  const wanted = itemWords(words);
  if (!wanted.length) return [];
  return entries.map(({ material, names, isSet }): Ranked => {
    const best = names.map(name => compare(wanted, name, weigh)).reduce((a, b) => (b.score > a.score ? b : a));
    const fits = isSet || !saysSet(words);
    return { material, ...best, exact: best.exact && fits, same: best.same && fits };
  }).sort((a, b) => b.score - a.score || a.material.name.localeCompare(b.material.name, 'vi'));
}

function learnedMaterial(text: string, data: Pick<MaterialMatchData, 'materials' | 'aliases'>): string | null {
  const folded = foldMaterialText(text);
  const learned = data.aliases.filter(alias => alias.alias_norm === folded && data.materials.some(item => item.id === alias.material_id));
  return learned.sort((a, b) => b.hits - a.hits)[0]?.material_id ?? null;
}

export function matchMaterial(text: string, data: Pick<MaterialMatchData, 'materials' | 'aliases'>): MaterialMatch {
  const learned = learnedMaterial(text, data);
  if (learned) return { material_id: learned, kind: 'alias', score: 1, others: [] };
  const ranked = rankMaterials(text, data.materials);
  const result = (picked: Ranked | null, kind: MaterialMatch['kind']): MaterialMatch => ({
    material_id: picked?.material.id ?? null, kind, score: kind === 'exact' ? 1 : (picked ?? ranked[0])?.score ?? 0,
    others: ranked.filter(item => (item.near || item.exact) && item !== picked).slice(0, MAX_OTHERS).map(item => item.material.id),
  });
  const exact = ranked.filter(item => item.exact);
  if (exact.length) return exact.length === 1 ? result(exact[0]!, 'exact') : result(null, 'none');
  const [top, second] = ranked.filter(item => item.same);
  const clear = top !== undefined && top.score >= PICK && top.score - (second?.score ?? 0) >= GAP;
  return clear ? result(top, 'fuzzy') : result(null, 'none');
}

/** Ô tìm vật tư: món có đủ các chữ đang gõ (gõ dở chữ cuối cũng được); không có thì các món gần giống. */
export function searchMaterials(query: string, materials: readonly MatchMaterial[], limit = 20): MatchMaterial[] {
  const typed = foldMaterialText(query).split(' ').filter(Boolean);
  const byName = [...materials].sort((a, b) => a.name.localeCompare(b.name, 'vi'));
  if (!typed.length) return byName.slice(0, limit);
  const scores = new Map(rankMaterials(query, materials).map(item => [item.material.id, item]));
  const partsOf = (item: MatchMaterial) => foldMaterialText(`${item.name} ${item.code ?? ''}`).split(/[^\p{L}\p{N}]+/u);
  const full = byName.filter(item => {
    const parts = partsOf(item);
    return typed.every(word => parts.some(part => part.startsWith(word)));
  });
  const found = full.length ? full : byName.filter(item => scores.get(item.id)?.near);
  return found.sort((a, b) => (scores.get(b.id)?.score ?? 0) - (scores.get(a.id)?.score ?? 0)).slice(0, limit);
}
