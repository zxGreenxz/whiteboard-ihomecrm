import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import sharp from 'sharp';
import { billEvidence, readBillTime, readImageDimensions, readOcrCard } from './.build/shared.mjs';

const require = createRequire(import.meta.url);
sharp.cache(false);
sharp.concurrency(1);
const asset = name => readFile(new URL('./.build/' + name, import.meta.url));
async function initialize() {
  const ort = require('onnxruntime-web');
  ort.env.wasm.numThreads = 1;
  ort.env.logLevel = 'fatal';
  // Emscripten 4.12 returns itself from .then(). Awaiting that object would
  // keep resolving the same thenable forever. Only wait for its ready event.
  const cv = require('@techstark/opencv-js');
  await new Promise(ready => cv.then(() => ready()));
  const models = JSON.parse(await asset('models.json'));
  const verified = async name => {
    const bytes = await asset(name);
    if (createHash('sha256').update(bytes).digest('hex') !== models[name]) throw Error('Invalid model');
    return bytes;
  };
  const session = async name => ort.InferenceSession.create(await verified(name), {
    executionProviders: ['wasm'], logSeverityLevel: 4,
  });
  const latin = JSON.parse(await verified('latin-dict.json'));
  const det = await session('ch_PP-OCRv5_det_mobile.onnx');
  const rec = await session('latin_PP-OCRv5_rec_mobile.onnx');
  return { ort, cv, det, rec, latin };
}

let engine;
export async function scan(bytes, expected) {
  // Only the three image formats checked by the browser. Reject animation,
  // malformed images and oversized allocations before running inference.
  const bounds = readImageDimensions(bytes.subarray(0, 512 * 1024));
  if (!bounds || bounds.width * bounds.height > 8_000_000 || bytes.length > 12 * 1024 * 1024) return null;
  let image;
  try {
    const input = sharp(bytes, { limitInputPixels: 8_000_000, failOn: 'warning' });
    const info = await input.metadata();
    if (!['jpeg', 'webp', 'png'].includes(info.format) || (info.pages ?? 1) !== 1 ||
        info.width !== bounds.width || info.height !== bounds.height) return null;
    const { data, info: out } = await input.rotate().flatten({ background: '#fff' })
      .toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    if (out.width * out.height !== bounds.width * bounds.height || out.channels !== 4) return null;
    image = { width: out.width, height: out.height, data };
  } catch {
    return null;
  }
  engine ??= initialize();
  const runtime = await engine;
  const result = await readOcrCard(image, runtime, performance.now() + 95_000, 'lines');
  if (result.status !== 'lines') return null;
  const stamp = readBillTime(result.lines, expected);
  if (stamp.status !== 'success') return null;
  return billEvidence(stamp, new Blob([bytes]));
}
