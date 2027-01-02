// Việc này thường dùng vật tư gì: đọc tên việc, rồi xem những việc giống vậy trước đây đã dùng món nào.
import type { JobMaterialHistory, MatchMaterial } from '@/types/materialFlow';
import { allTellingIn, catalogOf, GAP, PICK, sameHead, saysSet } from './match';
import { itemWords, likeness, readWords, type Word } from './words';

export interface JobGuess {
  material_id: string;
  source: 'title' | 'history';
  /** Đủ chắc để tích sẵn. */
  checked: boolean;
  /** 0..1, để xếp món đáng tin lên trước. */
  score: number;
  reason: string;
}

/** Hai tên việc giống nhau từ mức này thì việc cũ được tính. */
const ALIKE = 0.8;
/** Từ mức này coi như cùng một tên việc; đủ ba việc cùng tên thì chỉ tính các việc đó. */
const SAME = 0.97;
/** Việc chỉ hao hao: món đã dùng thì đưa ra cho người chọn, không tích. */
const LOOSE = 0.5;
/** Món có tên trong việc mà việc giống vậy hiếm khi dùng tới thì không tích. */
const RARE = 0.3;
/** Món trong danh mục gần với tên việc, đủ để đưa ra cho người chọn. */
const NEAR = 0.5;

const pastMatters = new WeakMap<readonly JobMaterialHistory[], Word[][][]>();

/** Một việc có khi gồm vài chuyện: «sửa vòi xịt và thay T cầu». */
function matters(title: string): Word[][] {
  return title.split(/\s+và\s+|[,;+\n]/iu).map(part => readWords(part)).filter(words => itemWords(words).length);
}

/** Việc cũ đã tách chữ; tính một lần cho mỗi lần tải danh sách. */
function mattersOf(history: readonly JobMaterialHistory[]): Word[][][] {
  const known = pastMatters.get(history) ?? history.map(job => matters(job.title));
  pastMatters.set(history, known);
  return known;
}

/** Món được gọi tên trong một chuyện: đủ mọi chữ phân biệt của tên món, và cùng bắt đầu bằng một thứ. */
function guessByTitle(matter: readonly Word[], materials: readonly MatchMaterial[]) {
  const { entries, weigh } = catalogOf(materials);
  const words = itemWords(matter);
  const wantsSet = saysSet(matter);
  const found = entries.flatMap(({ material, names, isSet }) => {
    const best = names.filter(name => sameHead(name, words, weigh))
      .map(name => ({ full: allTellingIn(name, words, weigh), score: likeness(name, words, weigh) }))
      .sort((a, b) => Number(b.full) - Number(a.full) || b.score - a.score)[0];
    if (!best || (!best.full && best.score < NEAR)) return [];
    return [{ id: material.id, ...best, fits: isSet || !wantsSet, wholeSet: isSet && wantsSet && best.score >= PICK }];
  }).sort((a, b) => b.score - a.score);
  const [top, second] = found;
  const clear = top !== undefined && top.score - (second?.score ?? 0) >= GAP;
  return found.map(item => ({ ...item, sure: item === top && clear && item.fits && (item.full || item.score >= PICK) }));
}

/** Các việc giống vậy đã dùng món nào, mỗi món mấy lần. */
function pastUse(matter: readonly Word[], history: readonly JobMaterialHistory[], materials: readonly MatchMaterial[]) {
  const { weigh } = catalogOf(materials);
  const read = mattersOf(history);
  const scored = history.map((job, index) => ({
    job, score: Math.max(0, ...(read[index] ?? []).filter(other => sameHead(matter, other, weigh)).map(other => likeness(matter, other, weigh))),
  })).filter(item => item.score >= LOOSE).sort((a, b) => b.score - a.score);
  const same = scored.filter(item => item.score >= SAME);
  const alike = same.length >= 3 ? same : scored.filter(item => item.score >= ALIKE);
  const uses = new Map<string, number>();
  for (const { job } of alike) for (const id of new Set(job.items.map(item => item.material_id))) uses.set(id, (uses.get(id) ?? 0) + 1);
  return { total: alike.length, uses, scored };
}

function guessMatter(matter: Word[], history: readonly JobMaterialHistory[], materials: readonly MatchMaterial[]): JobGuess[] {
  const { total, uses, scored } = pastUse(matter, history, materials);
  const share = (id: string) => (uses.get(id) ?? 0) / Math.max(1, total);
  const usual = (id: string) => total >= 2 && (share(id) > 0.5 || (share(id) === 0.5 && total >= 4));
  const byTitle = guessByTitle(matter, materials).map((item): JobGuess => ({
    material_id: item.id, source: 'title', score: item.score,
    checked: item.sure && (item.wholeSet || total < 3 || share(item.id) >= RARE),
    reason: item.full ? 'Tên việc có ghi món này.' : 'Tên việc gần giống món này.',
  }));
  const byPast = [...uses].map(([id, count]): JobGuess => ({
    material_id: id, source: 'history', checked: usual(id), score: share(id), reason: `Đã dùng trong ${count} trên ${total} việc giống vậy.`,
  }));
  const loosely = scored.flatMap(({ job, score }) => job.items.map((item): JobGuess => ({
    material_id: item.material_id, source: 'history', checked: false, score: score / 2, reason: 'Đã dùng trong một việc gần giống.',
  })));
  return [...byTitle, ...byPast, ...loosely];
}

/** Món nên ghi cho việc này: món tích sẵn đứng trước, rồi tới món đáng tin hơn. Mỗi món một lần. */
export function guessJobMaterials(title: string, history: readonly JobMaterialHistory[], materials: readonly MatchMaterial[]): JobGuess[] {
  const better = (a: JobGuess, b: JobGuess) => Number(b.checked) - Number(a.checked) || b.score - a.score;
  const known = new Set(materials.map(item => item.id));
  const best = new Map<string, JobGuess>();
  for (const guess of matters(title).flatMap(matter => guessMatter(matter, history, materials)).sort(better)) {
    if (known.has(guess.material_id) && !best.has(guess.material_id)) best.set(guess.material_id, guess);
  }
  return [...best.values()];
}
