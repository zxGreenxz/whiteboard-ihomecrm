/** Phép tính cho màn xem ảnh lớn: ảnh nằm ở (x, y) trong khung, to gấp `s` lần cỡ thường. */
export interface Size { w: number; h: number }
export interface Point { x: number; y: number }
export interface Zoom extends Point { s: number }

export const RESET: Zoom = { s: 1, x: 0, y: 0 };

/** Cỡ thường: vừa khung và không quá cỡ thật của ảnh, nên không bao giờ nhoè. */
export function fitImage(frame: Size, image: Size): Size {
  const k = Math.min(1, frame.w / image.w, frame.h / image.h);
  return { w: image.w * k, h: image.h * k };
}

const place = (at: number, frame: number, image: number) =>
  image <= frame ? (frame - image) / 2 : Math.min(0, Math.max(frame - image, at));

/** Giữ ảnh trong khung: nhỏ hơn khung thì nằm giữa, to hơn thì mép ảnh không rời mép khung. */
export const keepInFrame = (zoom: Zoom, frame: Size, base: Size): Zoom => ({
  s: zoom.s,
  x: place(zoom.x, frame.w, base.w * zoom.s),
  y: place(zoom.y, frame.h, base.h * zoom.s),
});

/** Đổi cỡ mà điểm `at` dưới ngón tay hoặc con trỏ đứng yên. */
export function zoomAround(zoom: Zoom, at: Point, s: number): Zoom {
  const k = s / zoom.s;
  return { s, x: at.x - (at.x - zoom.x) * k, y: at.y - (at.y - zoom.y) * k };
}
