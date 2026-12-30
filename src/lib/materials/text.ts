// Khung hợp đồng — phiên B viết phần thân.

/**
 * Gấp chữ để so khớp: chữ thường, bỏ dấu tiếng Việt, đ ⇒ d, gộp khoảng trắng, cắt hai đầu.
 * Kết quả phải trùng từng ký tự với hàm máy chủ `public.hermes_name_fold_v1(text)`.
 */
export function foldMaterialText(_text: string | null | undefined): string {
  throw new Error('CHUA_VIET');
}

export interface TitlePart {
  /** Tên món đã bỏ chữ «mua», mã toà, mã phòng, số lượng. */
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

/** Tách tên phiếu chi thành từng món: «mua T Cầu + băng keo lụa» ⇒ hai món. */
export function splitVoucherTitle(_title: string, _place?: TitlePlace): TitlePart[] {
  throw new Error('CHUA_VIET');
}
