import { describe, expect, it } from 'vitest';
import { guessJobMaterials } from '@/lib/materials/jobHistory';
import type { JobMaterialHistory, MatchMaterial } from '@/types/materialFlow';

const material = (id: string, name: string): MatchMaterial => ({
  id,
  code: null,
  name,
  unit: 'cái',
  category_id: null,
  category_name: null,
  on_hand: 0,
  avg_unit_cost: 0,
  last_unit_price: null,
  last_purchase_on: null,
});

const materials = [material('green-valve', 'van xanh'), material('red-valve', 'van đỏ'), material('rare-cap', 'nắp tím')];
const oldJob = (title: string, ids: string[]): JobMaterialHistory => ({
  title,
  type_id: 'repair',
  used_on: '2026-12-20',
  items: ids.map(material_id => ({ material_id, quantity: 1 })),
});

describe('lịch sử việc', () => {
  it('đủ ba việc cùng tên thì không lấy việc chỉ gần giống', () => {
    const history = [
      oldJob('sửa van xanh', ['green-valve']),
      oldJob('sửa van xanh', ['green-valve']),
      oldJob('sửa van xanh', []),
      oldJob('sửa van đỏ', ['red-valve']),
    ];
    const guesses = guessJobMaterials('sửa van xanh', history, materials);
    expect(guesses.find(item => item.material_id === 'green-valve')?.checked).toBe(true);
    expect(guesses.find(item => item.material_id === 'red-valve')?.checked).toBe(false);
  });

  it('việc trả lời không dùng vật tư vẫn nằm trong mẫu số', () => {
    const history = [
      oldJob('sửa van đỏ', ['green-valve']),
      oldJob('sửa van đỏ', ['green-valve']),
      oldJob('sửa van đỏ', []),
      oldJob('sửa van đỏ', []),
    ];
    const guesses = guessJobMaterials('sửa van đỏ', history, materials);
    const guess = guesses.find(item => item.material_id === 'green-valve' && item.source === 'history');
    expect(guess?.checked).toBe(true);
    expect(guess?.reason).toContain('2 trên 4');
  });

  it('món được gọi tên nhưng lịch sử dùng quá hiếm thì không tích', () => {
    const history = [
      oldJob('sửa nắp tím', ['rare-cap']),
      oldJob('sửa nắp tím', []),
      oldJob('sửa nắp tím', []),
      oldJob('sửa nắp tím', []),
    ];
    const guess = guessJobMaterials('sửa nắp tím', history, materials).find(item => item.material_id === 'rare-cap');
    expect(guess?.checked).toBe(false);
  });
});
