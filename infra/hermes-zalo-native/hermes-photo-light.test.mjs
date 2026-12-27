// Offline CI mounts worker/lib alone. These checks must run without the canvas binding.
import assert from 'node:assert/strict';
import test from 'node:test';
import { brightenRoomPhoto, liftRoomShadows } from '../../worker/lib/hermes-native-photo-light.js';
import { NATIVE_PHOTO_MAX_BYTES } from '../../worker/lib/hermes-native-media.js';

test('the shadow curve is monotonic, bounded and protects windows and black', () => {
  const ramp = Buffer.from(Array.from({ length: 256 }, (_, v) => [v, v, v, 255]).flat());
  liftRoomShadows(ramp);
  for (let v = 0; v < 256; v++) {
    const [r, g, b, a] = ramp.subarray(v * 4, v * 4 + 4);
    assert.deepEqual([r, g, b, a], [r, r, r, 255]);
    assert.ok(r >= v && r <= 255);
    if (v) assert.ok(r >= ramp[(v - 1) * 4]);
    if (v === 0 || v >= 240) assert.equal(r, v);
  }
  assert.ok(ramp[64 * 4] > 70);
});

test('room midtones brighten visibly, bounded repeat edits never clip the window', () => {
  const levels = [0, 1, 2, 99].map(level => {
    const pixels = Buffer.from(Array.from({ length: 256 }, (_, v) => [v, v, v, 255]).flat());
    liftRoomShadows(pixels, level);
    for (let v = 1; v <= 255; v++) {
      assert.ok(pixels[v * 4] >= pixels[(v - 1) * 4]);
      if (v >= 240) assert.equal(pixels[v * 4], v);
    }
    return pixels[128 * 4];
  });
  assert.ok(levels[0] >= 149 && levels[1] >= levels[0] + 7 && levels[2] > levels[1]);
  assert.equal(levels[2], levels[3]);
});

test('same hue, greater lift in a dark room than in sunlight', () => {
  function sample(background) {
    const pixels = Buffer.alloc(4 * 128, Buffer.from([background, background, background, 255]));
    pixels.set([20, 40, 60, 255], 0);
    liftRoomShadows(pixels);
    return pixels.subarray(0, 4);
  }
  const [r, g, b, a] = sample(35);
  assert.ok(r > sample(220)[0]);
  assert.ok(Math.abs(2 * r - g) <= 1 && Math.abs(3 * r - b) <= 2);
  assert.equal(a, 255);
});

test('only image Buffers enter the decoder and the native Zalo size ceiling is enforced', async () => {
  for (const value of [null, 'room.jpg', 'https://example.invalid/', new Uint8Array(128),
    Buffer.alloc(0), Buffer.from('<svg></svg>'), Buffer.from('GIF89a')]) {
    await assert.rejects(brightenRoomPhoto(value), { code: 'not_image' });
  }
  await assert.rejects(brightenRoomPhoto(Buffer.alloc(NATIVE_PHOTO_MAX_BYTES + 1)), { code: 'too_large' });
});

test('header dimensions are bounded before loading any codec', async () => {
  for (const [width, height] of [[31, 32], [32, 4097], [4097, 32], [2501, 2000]]) {
    const header = Buffer.alloc(24);
    header.write('89504e470d0a1a0a0000000d49484452', 0, 'hex');
    header.writeUInt32BE(width, 16);
    header.writeUInt32BE(height, 20);
    await assert.rejects(brightenRoomPhoto(header), { code: 'bad_dimensions' });
  }
});

test('reject invalid containers, animated WebP and a frame inconsistent with VP8X', async () => {
  const webp = Buffer.from('524946461c00000057454250565038580a000000000000003f00003f0000', 'hex');
  const frame = Buffer.concat([webp, Buffer.from('565038200a0000000000009d012a80008000', 'hex')]);
  frame.writeUInt32LE(frame.length - 8, 4);
  const animation = Buffer.from(frame);
  animation[20] |= 2;
  for (const data of [webp, frame, animation, Buffer.from('ffd8ffc0000b080040004001011100ffd9', 'hex'),
    Buffer.from('89504e470d0a1a0a0000000d494844520000004000000040', 'hex')]) {
    await assert.rejects(brightenRoomPhoto(data), { code: 'not_image' });
  }
});
