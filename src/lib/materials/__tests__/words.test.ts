import { describe, expect, it } from 'vitest';
import {
  coverage,
  foldMaterialText,
  itemWords,
  likeness,
  readWords,
  sameWord,
  startsPhrase,
  weighWords,
} from '@/lib/materials/words';

const bases = (text: string) => readWords(text).map(word => word.base);

describe('chữ dùng chung', () => {
  it('gấp chữ, khoảng trắng và chữ hỏi/ngã theo cùng quy tắc', () => {
    expect(foldMaterialText('  Ống   NƯỚC  ')).toBe('ong nuoc');
    const tu = readWords('tủ')[0]!;
    const tuKhongDau = readWords('tu')[0]!;
    const tuKhacDau = readWords('từ')[0]!;
    expect(sameWord(tu, tuKhacDau)).toBe(false);
    expect(sameWord(tu, tuKhongDau)).toBe(true);
    expect(sameWord(tuKhongDau, tuKhacDau)).toBe(true);
  });

  it('đổi cách gọi và đánh dấu đúng cụm chữ chung', () => {
    expect(bases('lavabo')).toEqual(['bon', 'rua', 'mat']);
    expect(itemWords(readWords('rỉ nước'))).toEqual([]);
    expect(bases('ống nước')).toEqual(['ong', 'nuoc']);
    expect(startsPhrase(readWords('bồn rửa mặt nhỏ'), readWords('bồn rửa mặt'))).toBe(true);
  });

  it('tính trọng số theo chữ, không theo chuỗi con', () => {
    const names = [readWords('van xanh'), readWords('van đỏ'), readWords('ống tím')];
    const weigh = weighWords(names);
    const common = readWords('rỉ')[0]!;
    const rare = readWords('xanh')[0]!;
    expect(weigh(common)).toBeLessThan(weigh(rare));
    expect(coverage(readWords('van xanh'), readWords('van xanh'), weigh)).toBeCloseTo(1);
    expect(likeness(readWords('van xanh'), readWords('van xanh'), weigh)).toBeCloseTo(1);
  });
});
