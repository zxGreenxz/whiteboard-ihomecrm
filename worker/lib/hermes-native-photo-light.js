// One static room photo at a time. The caller keeps the original and sends only
// the returned JPEG. No destination, filename, URL or prompt enters this module.
import { crc32 } from 'node:zlib';
import { exifOrientation, imageDetails, NATIVE_PHOTO_MAX_BYTES } from './hermes-native-media.js';

// A 5 MP frame costs ~20 MB per RGBA surface (decoder + canvas), plus
// compressed bytes and encoder scratch space. The worker shares a 384 MB cgroup.
const MAX_PIXELS = 5_000_000;
const MAX_SIDE = 4096;
let busy = false;
function fail(code = 'not_image') {
  throw Object.assign(new Error(code), { code });
}

function validateJpeg(bytes, takeExif) {
  if (bytes.at(-2) !== 0xff || bytes.at(-1) !== 0xd9) fail();
  let frame = false;
  for (let pos = 2; pos + 4 <= bytes.length;) {
    if (bytes[pos] !== 0xff) fail();
    if (bytes[pos + 1] === 0xff) { pos++; continue; }
    const type = bytes[pos + 1], length = bytes.readUInt16BE(pos + 2), end = pos + 2 + length;
    if (length < 2 || end > bytes.length) fail();
    if (type === 0xe1 && bytes.toString('latin1', pos + 4, pos + 10) === 'Exif\0\0') {
      takeExif(pos, end, pos + 10);
    }
    if (type === 0xc0 || type === 0xc1 || type === 0xc2) {
      if (frame || length < 11) fail();
      frame = true;
    }
    if (type === 0xda) {
      if (!frame || end >= bytes.length - 2) fail();
      return;
    }
    pos = end;
  }
  fail();
}

function validatePng(bytes, takeExif) {
  let pixels = false;
  for (let pos = 8; pos + 12 <= bytes.length;) {
    const size = bytes.readUInt32BE(pos), end = pos + 12 + size;
    const type = bytes.toString('latin1', pos + 4, pos + 8);
    if (end > bytes.length || crc32(bytes.subarray(pos + 4, end - 4)) !== bytes.readUInt32BE(end - 4)) fail();
    if ((pos === 8) !== (type === 'IHDR') || (type === 'IHDR' && size !== 13)) fail();
    if (['acTL', 'fcTL', 'fdAT'].includes(type)) fail();
    if (type === 'eXIf') takeExif(pos, end, pos + 8);
    if (type === 'IDAT' && size) pixels = true;
    if (type === 'IEND') {
      if (!pixels || size || end !== bytes.length) fail();
      return;
    }
    pos = end;
  }
  fail();
}

function validateWebp(bytes, takeExif, { width, height }) {
  if (bytes.readUInt32LE(4) + 8 !== bytes.length) fail();
  let frame = false;
  for (let pos = 12; pos < bytes.length;) {
    if (pos + 8 > bytes.length) fail();
    const type = bytes.toString('latin1', pos, pos + 4);
    const size = bytes.readUInt32LE(pos + 4), start = pos + 8, end = start + size + (size & 1);
    if (end > bytes.length || type === 'ANIM' || type === 'ANMF') fail();
    if (type === 'VP8X' && (pos !== 12 || size !== 10 || (bytes[start] & 2))) fail();
    if (type === 'EXIF') takeExif(pos, end, start + (bytes.toString('latin1', start, start + 6) === 'Exif\0\0' ? 6 : 0));
    if (type === 'VP8 ' || type === 'VP8L') {
      if (frame || size < 5) fail();
      // VP8X declares the canvas separately. Check the actual compressed frame
      // before handing either dimension to the native decoder.
      const packed = bytes.readUInt32LE(start + 1);
      if (type === 'VP8 ') {
        if (size < 10 || bytes.readUIntBE(start + 3, 3) !== 0x9d012a ||
            (bytes.readUInt16LE(start + 6) & 16383) !== width || (bytes.readUInt16LE(start + 8) & 16383) !== height) fail();
      } else if (bytes[start] !== 47 || (packed & 16383) + 1 !== width || ((packed >>> 14) & 16383) + 1 !== height) fail();
      frame = true;
    }
    pos = end;
  }
  if (!frame) fail();
}

// Native decoders differ on automatic orientation (notably JPEG vs PNG).
// Remove the source tag on a copy and apply it once, including mirror cases.
function prepare(bytes) {
  if (!Buffer.isBuffer(bytes)) fail();
  if (bytes.length > NATIVE_PHOTO_MAX_BYTES) fail('too_large');
  const details = imageDetails(bytes);
  const { width, height, extension } = details;
  if (Math.min(width, height) < 32 || Math.max(width, height) > MAX_SIDE || width * height > MAX_PIXELS) fail('bad_dimensions');
  let source = bytes, orientation = 1;
  function takeExif(pos, end, start) {
    if (source !== bytes || start >= end) fail();
    orientation = exifOrientation(bytes.subarray(start, end));
    source = Buffer.concat([bytes.subarray(0, pos), bytes.subarray(end)]);
    if (extension === 'webp') {
      source.writeUInt32LE(source.length - 8, 4);
      if (source.toString('latin1', 12, 16) === 'VP8X') source[20] &= ~8;
    }
  }
  if (extension === 'jpg') validateJpeg(bytes, takeExif);
  else if (extension === 'png') validatePng(bytes, takeExif);
  else validateWebp(bytes, takeExif, details);
  return { source, orientation, width, height };
}

// Opaque RGBA. Compute a bounded gain from a sample of the room's luminance.
// The same multiplier on R/G/B preserves hue. Fade the lift quadratically
// towards the brightest channel to avoid clipping bright windows and lamps.
export function liftRoomShadows(pixels, level = 0) {
  let sum = 0, count = 0;
  const stride = 4 * Math.max(1, Math.floor(pixels.length / (4 * 65536)));
  for (let i = 0; i < pixels.length; i += stride) {
    sum += 0.2126 * pixels[i] + 0.7152 * pixels[i + 1] + 0.0722 * pixels[i + 2];
    count++;
  }
  // At average luminance 128, map middle grey to 150 / 159 / 168.
  // Even the strongest curve is monotone; leave channels >= 240 alone.
  const base = Math.min(1.1, Math.max(0.16, (232 - sum / count) / 130));
  const strength = base + 0.32 * Math.min(2, Math.max(0, level));
  const gain = Float64Array.from({ length: 256 }, (_, v) => 1 + strength * Math.max(0, 1 - v / 240) ** 2);
  for (let i = 0; i < pixels.length; i += 4) {
    const g = gain[Math.max(pixels[i], pixels[i + 1], pixels[i + 2])];
    pixels[i] = Math.round(pixels[i] * g);
    pixels[i + 1] = Math.round(pixels[i + 1] * g);
    pixels[i + 2] = Math.round(pixels[i + 2] * g);
  }
}

// Estimate a warm cast only on bright, low-chroma surfaces. A timber floor
// or a few lamps must not make an otherwise neutral room turn blue.
export function neutralizeWarmth(pixels) {
  let warm = 0, count = 0;
  for (let i = 0; i < pixels.length; i += 32) {
    const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2];
    if (g < 130 || Math.max(r, g, b) >= 246 || Math.max(r, g, b) - Math.min(r, g, b) > 40) continue;
    warm += (r + g) * 0.5 - b;
    count++;
  }
  if (count < pixels.length / 640) return;
  const correction = Math.min(0.09, Math.max(0, warm / count / 210));
  if (!correction) return;
  for (let i = 0; i < pixels.length; i += 4) {
    const k = correction * Math.max(0, Math.min(1, (255 - Math.max(pixels[i], pixels[i+1], pixels[i+2])) / 32));
    pixels[i] = Math.round(pixels[i] * (1 - k * 0.40));
    pixels[i + 2] = Math.min(255, Math.round(pixels[i + 2] * (1 + k * 0.60)));
  }
}

export async function brightenRoomPhoto(bytes, level = 0, { neutral = false } = {}) {
  if (busy) fail('busy');
  busy = true;
  let canvas;
  try {
    const { source, orientation, width: w, height: h } = prepare(bytes);
    // Native bridge tests mount worker/lib without worker/node_modules.
    const { createCanvas, loadImage } = await import('@napi-rs/canvas');
    const image = await loadImage(source).catch(() => fail());
    if (image.width !== w || image.height !== h) fail('bad_dimensions');
    canvas = orientation >= 5 ? createCanvas(h, w) : createCanvas(w, h);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const transforms = [
      null, [1, 0, 0, 1, 0, 0], [-1, 0, 0, 1, w, 0], [-1, 0, 0, -1, w, h], [1, 0, 0, -1, 0, h],
      [0, 1, 1, 0, 0, 0], [0, 1, -1, 0, h, 0], [0, -1, -1, 0, h, w], [0, -1, 1, 0, 0, w],
    ];
    ctx.transform(...transforms[orientation]);
    ctx.drawImage(image, 0, 0);
    // The native pixel buffer is writable. No extra full-frame ImageData copy.
    const pixels = canvas.data();
    if (neutral) neutralizeWarmth(pixels);
    liftRoomShadows(pixels, level);
    const result = await canvas.encode('jpeg', 93);
    if (result.length > NATIVE_PHOTO_MAX_BYTES) fail('too_large');
    return result;
  } finally {
    busy = false;
    // Drop the native backing surface between album frames without waiting for GC.
    if (canvas) canvas.width = 1;
  }
}
