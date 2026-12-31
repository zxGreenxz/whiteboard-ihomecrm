import { describe, expect, it } from 'vitest';
import { matchMaterial, searchMaterials } from '@/lib/materials/match';
import type { MatchMaterial } from '@/types/materialFlow';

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

const catalog = [
  material('cap', 'Nắp bệ'),
  material('screw-cap', 'Ốc nắp bệ'),
  material('spray', 'Bình xịt côn trùng'),
  material('spray-nozzle', 'Vòi xịt côn trùng'),
  material('hot-cold', 'Vòi nóng - lạnh'),
  material('code', 'VX - van xả chậu (bộ van)'),
];

const choose = (text: string) => matchMaterial(text, { materials: catalog, aliases: [] });

describe('so khớp theo chữ', () => {
  it('nhận tên đầy đủ, tên viết tắt và cỡ chữ đang gõ', () => {
    expect(choose('nắp bệ')).toMatchObject({ material_id: 'cap', kind: 'exact' });
    expect(choose('VX')).toMatchObject({ material_id: 'code', kind: 'exact' });
    expect(searchMaterials('van x', catalog).map(item => item.id)).toContain('code');
  });

  it('không đổi sang món chỉ chung một chữ phân biệt', () => {
    expect(choose('nắp bệ')).not.toMatchObject({ material_id: 'screw-cap' });
    expect(choose('bình xịt côn trùng')).not.toMatchObject({ material_id: 'spray-nozzle' });
    expect(choose('khiêng tủ lạnh')).not.toMatchObject({ material_id: 'hot-cold' });
  });

  it('đưa món gần ra others nhưng món lạ không tự chọn', () => {
    const near = choose('xịt côn trùng');
    expect(near.material_id).toBeNull();
    expect(near.others).toEqual(expect.arrayContaining(['spray', 'spray-nozzle']));
    expect(choose('vật lạ hoàn toàn').others).toEqual([]);
  });
});
