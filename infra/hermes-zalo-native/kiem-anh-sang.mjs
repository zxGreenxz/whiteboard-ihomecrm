// Run after installing worker dependencies: node --test infra/hermes-zalo-native/kiem-anh-sang.mjs
// No files, accounts, network or production media. Only synthetic canvas frames.
import assert from 'node:assert/strict';
import test from 'node:test';
import { crc32 } from 'node:zlib';
import { createRequire } from 'node:module';
import { brightenRoomPhoto, neutralizeWarmth } from '../../worker/lib/hermes-native-photo-light.js';
import { blendBed } from '../../worker/lib/hermes-native-photo-bed.js';
import { imageDetails } from '../../worker/lib/hermes-native-media.js';
const { createCanvas, loadImage } = createRequire(new URL('../../worker/package.json', import.meta.url))('@napi-rs/canvas');

test('warm cast reduced on light walls only when requested, no cast introduced on neutral or saturated surfaces', () => {
  for (const [color, warm] of [[[205,198,180,255],true],[[160,160,160,255],false],[[180,105,50,255],false]]) {
    const pixels = Buffer.alloc(4 * 512, Buffer.from(color));
    neutralizeWarmth(pixels);
    if (warm) assert.ok(pixels[2]>color[2] && pixels[0]<color[0] && pixels[1]===color[1]);
    else assert.deepEqual([...pixels.subarray(0,4)],color);
  }
});

test('a reference edit only changes the bedding area and rejects a different room', async () => {
  const src = createCanvas(512,384), ctx = src.getContext('2d');
  ctx.fillStyle = '#909090';
  ctx.fillRect(0,0,512,384);
  const original = src.encodeSync('jpeg',96);
  const proposal = color => {
    ctx.fillStyle = color;
    ctx.fillRect(0,0,512,384);
    return { polygon:[[200,400],[800,400],[800,900],[200,900]], png:src.encodeSync('png').toString('base64') };
  };
  const result = await blendBed(original,proposal('#a0a0a0'));
  ctx.drawImage(await loadImage(result),0,0);
  const at = (x,y) => ctx.getImageData(x,y,1,1).data[0];
  assert.ok(Math.abs(at(32,32)-144)<3 && Math.abs(at(475,252)-144)<3);
  assert.ok(Math.abs(at(240,250)-160)<3);
  await assert.rejects(blendBed(original,proposal('#101010')), /bed_mismatch/);
  await assert.rejects(blendBed(original,{...proposal('#959595'),polygon:[[0,0],[1000,0],[1000,1000],[0,1000]]}),/bed_mask/);
});

function fixture(format) {
  const canvas = createCanvas(192, 128);
  const ctx = canvas.getContext('2d');
  for (const [i, color] of ['#353535', '#777777', '#b4b4b4', '#fafafa'].entries()) {
    ctx.fillStyle = color;
    ctx.fillRect(i % 2 * 96, Math.floor(i / 2) * 64, 96, 64);
  }
  return canvas.encodeSync(format, 97);
}
function orient(bytes, value, format) {
  const tiff = Buffer.from('4d4d002a00000008000101120003000000010001000000000000', 'hex');
  tiff.writeUInt16BE(value, 18);
  if (format === 'jpeg') {
    return Buffer.concat([bytes.subarray(0, 2), Buffer.from('ffe10022457869660000', 'hex'), tiff, bytes.subarray(2)]);
  }
  if (format === 'png') {
    const chunk = Buffer.concat([Buffer.from('0000001a65584966', 'hex'), tiff, Buffer.alloc(4)]);
    chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
    return Buffer.concat([bytes.subarray(0, 33), chunk, bytes.subarray(33)]);
  }
  const chunks = bytes.toString('latin1', 12, 16) === 'VP8X' ? [bytes] :
    [bytes.subarray(0, 12), Buffer.from('565038580a00000000000000bf00007f0000', 'hex'), bytes.subarray(12)];
  const webp = Buffer.concat([...chunks, Buffer.from('455849461a000000', 'hex'), tiff]);
  webp.writeUInt32LE(webp.length - 8, 4);
  webp[20] |= 8;
  return webp;
}
async function quadrants(jpeg, w, h) {
  assert.equal(Buffer.isBuffer(jpeg), true);
  assert.deepEqual(imageDetails(jpeg), { extension: 'jpg', width: w, height: h });
  assert.equal(jpeg.includes(Buffer.from('Exif\0\0')), false);
  const image = await loadImage(jpeg);
  const ctx = createCanvas(w, h).getContext('2d');
  ctx.drawImage(image, 0, 0);
  return [0, 1, 2, 3].map(i => ctx.getImageData(w * (i % 2 ? 0.75 : 0.25), h * (i > 1 ? 0.75 : 0.25), 1, 1).data[0]);
}
for (const format of ['jpeg', 'png', 'webp']) {
  test(format + ' source unchanged, brighter shadows and protected highlights', async () => {
    const bytes = fixture(format), before = Buffer.from(bytes);
    const result = await brightenRoomPhoto(bytes);
    assert.deepEqual(bytes, before);
    const [dark, mid, light, bright] = await quadrants(result, 192, 128);
    assert.ok(dark >= 57 && dark < 90, String(dark));
    assert.ok(mid > 120 && mid < 150, String(mid));
    assert.ok(light >= 178 && light < 199, String(light));
    assert.ok(bright >= 247 && bright <= 253, String(bright));
    await assert.rejects(brightenRoomPhoto(bytes.subarray(0, -10)), { code: 'not_image' });
  });
  test(format + ' rotates and mirrors EXIF once, always preserving the frame', async () => {
    const expected = ['0123', '1032', '3210', '2301', '0213', '2031', '3120', '1302'];
    for (let i = 1; i <= 8; i++) {
      const bytes = orient(fixture(format), i, format), before = Buffer.from(bytes);
      const result = await brightenRoomPhoto(bytes);
      assert.deepEqual(bytes, before);
      const sample = await quadrants(result, i >= 5 ? 128 : 192, i >= 5 ? 192 : 128);
      const sorted = [...sample].sort((x, y) => x - y);
      assert.equal(sample.map(v => sorted.indexOf(v)).join(''), expected[i - 1], 'orientation ' + i);
    }
  });
}

test('one native frame at a time, with slot released on completion', async () => {
  const src = fixture('jpeg');
  const first = brightenRoomPhoto(src);
  await assert.rejects(brightenRoomPhoto(src), { code: 'busy' });
  const firstCopy = await first;
  const secondCopy = await brightenRoomPhoto(src);
  assert.deepEqual(firstCopy, secondCopy);
});
