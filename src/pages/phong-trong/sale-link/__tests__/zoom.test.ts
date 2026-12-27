import { expect, it } from 'vitest';
import { fitImage, keepInFrame, RESET, zoomAround } from '../zoom';

const frame = { w: 400, h: 600 };

it('ảnh nhỏ hơn khung giữ cỡ thật, không bị kéo nhoè', () => {
  expect(fitImage(frame, { w: 200, h: 100 })).toEqual({ w: 200, h: 100 });
  expect(fitImage(frame, { w: 800, h: 600 })).toEqual({ w: 400, h: 300 });
  expect(fitImage(frame, { w: 600, h: 1200 })).toEqual({ w: 300, h: 600 });
});

it('ảnh cỡ thường nằm giữa; kéo quá mép thì dừng ở mép', () => {
  const base = { w: 400, h: 300 };
  expect(keepInFrame(RESET, frame, base)).toEqual({ s: 1, x: 0, y: 150 });
  expect(keepInFrame({ s: 3, x: 50, y: 50 }, frame, base)).toEqual({ s: 3, x: 0, y: 0 });
  expect(keepInFrame({ s: 3, x: -5000, y: -5000 }, frame, base)).toEqual({ s: 3, x: -800, y: -300 });
});

it('phóng quanh ngón tay: điểm đang chạm đứng yên', () => {
  const at = { x: 120, y: 80 };
  const zoom = zoomAround({ s: 1, x: 10, y: 20 }, at, 2.5);
  const under = (z: typeof zoom) => ({ x: (at.x - z.x) / z.s, y: (at.y - z.y) / z.s });
  expect(under(zoom)).toEqual(under({ s: 1, x: 10, y: 20 }));
});
