// Khung hợp đồng — phiên B viết phần thân.
import type { MatchMaterial, MaterialMatchData } from '@/types/materialFlow';

export interface MaterialMatch {
  material_id: string | null;
  kind: 'alias' | 'exact' | 'fuzzy' | 'none';
  /** 0..1 */
  score: number;
  /** Các món gần giống khác, xếp theo điểm, tối đa 3. */
  others: string[];
}

/** So một tên món với danh mục: tên đã học ⇒ trùng tên ⇒ gần giống. Không chắc thì trả `none`, không đoán bừa. */
export function matchMaterial(_text: string, _data: Pick<MaterialMatchData, 'materials' | 'aliases'>): MaterialMatch {
  throw new Error('CHUA_VIET');
}

/** Tìm vật tư khi gõ, không phân biệt dấu; ô trống thì trả danh mục theo tên. */
export function searchMaterials(_query: string, _materials: readonly MatchMaterial[], _limit?: number): MatchMaterial[] {
  throw new Error('CHUA_VIET');
}
