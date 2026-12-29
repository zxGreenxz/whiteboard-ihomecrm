// Run on the build machine. Only this folder's release files go to the OCR host.
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile, copyFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const output = join(here, '.build');
await mkdir(output, { recursive: true });
const manifest = JSON.parse(await readFile(join(root, 'src/lib/ocr/assets.json'), 'utf8'));
const dependencies = JSON.parse(await readFile(join(here, 'package.json'), 'utf8')).dependencies;
const app = JSON.parse(await readFile(join(root, 'package-lock.json'), 'utf8')).packages;
for (const [key, version] of Object.entries(dependencies)) {
  if (version !== app['node_modules/' + key].version) throw Error('Version mismatch: ' + key);
}
const models = {};
for (const name of ['ch_PP-OCRv5_det_mobile.onnx', 'latin_PP-OCRv5_rec_mobile.onnx', 'latin-dict.json']) {
  const bytes = await readFile(join(root, 'vendor/cccd-ocr', name));
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (digest !== manifest.files[name].sha256 || bytes.length !== manifest.files[name].bytes) {
    throw Error('Unexpected OCR model');
  }
  models[name] = digest;
  await writeFile(join(output, name), bytes);
}
await writeFile(join(output, 'models.json'), JSON.stringify(models));
for (const name of ['Apache-2.0.txt', 'rapidocr-model-card.md', 'clipper-source-with-licenses.js', 'Boost-1.0.txt']) {
  await copyFile(join(root, 'scripts/ocr/licenses', name), join(output, name));
}
// The browser and the server use identical boxes, confidence thresholds, parser and evidence.
await build({
  stdin: {
    contents: [
      "export { readOcrCard } from './src/lib/ocr/runtime';",
      "export { readImageDimensions } from './src/lib/ocr/imageBounds';",
      "export { readBillTime, billEvidence } from './src/lib/bank-reconcile/billTime';",
    ].join('\n'),
    resolveDir: root, loader: 'ts',
  },
  alias: { '@': join(root, 'src') },
  bundle: true, target: 'node22', platform: 'node', format: 'esm',
  outfile: join(output, 'shared.mjs'), legalComments: 'inline',
});
