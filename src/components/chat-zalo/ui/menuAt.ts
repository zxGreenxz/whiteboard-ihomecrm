/** Chỗ bấm trên máy tính, tính theo khung nhìn. */
export interface MenuAt { x: number; y: number }

/** Ngay dưới nút vừa bấm. */
export function menuUnder(button: Element): MenuAt {
  const rect = button.getBoundingClientRect();
  return { x: rect.left, y: rect.bottom + 4 };
}
