// Khung hợp đồng — phiên C viết phần thân. Ô chọn vật tư dùng chung: tìm không dấu, hiện tồn, có thể tạo món mới.
import type { MatchMaterial, NewMaterialInput } from '@/types/materialFlow';

export interface MaterialSearchPickerProps {
  materials: readonly MatchMaterial[];
  value: string | null;
  /** Tên hiện khi đang chọn món mới chưa có trong danh mục. */
  newName?: string | null;
  onPick: (materialId: string) => void;
  /** Có hàm này thì danh sách có dòng «Tạo món mới “…”». */
  onCreate?: (material: NewMaterialInput) => void;
  /** Chữ gõ sẵn vào ô tìm khi mở. */
  initialQuery?: string;
  placeholder?: string;
  disabled?: boolean;
  invalid?: boolean;
  id?: string;
}

export default function MaterialSearchPicker(_props: MaterialSearchPickerProps) {
  return null;
}
