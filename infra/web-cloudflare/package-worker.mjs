// Reuse the existing Vite 5 / VitePress outputs, leaving the app and mobile builds intact.
import { createHash } from 'node:crypto';
import { encoder, encoderInfo, parts } from './ocr.mjs';
import { readFile, readdir, mkdir, writeFile } from 'node:fs/promises';
import { parseEnv } from 'node:util';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { bindings, triggers } from 'cf/config';
import { cleanBuildOutputDir, getWorkerBundleDir, getWorkerAssetsDir, writeAssets, writeRootConfig, writeWorkerConfig } from '@cloudflare/build-output-utils';
import { jobs } from './schedules.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const stage = process.argv[2];
const targets = {
  production: ['ihomecrm', 'chillhome.io.vn', 'agiang.chillhome.io.vn', 'cgiang.chillhome.io.vn'],
  preview: ['ihomecrm-preview', 'preview.chillhome.io.vn'],
  test: ['ihomecrm-test', 'test.chillhome.io.vn'],
  docs: ['ihomecrm-docs', 'docs.chillhome.io.vn'],
};
if (!Object.hasOwn(targets, stage)) throw new Error('Expected production, preview, test or docs');
const [name, ...domains] = targets[stage];
const docs = stage === 'docs';
const production = stage === 'production';
const isPreview = process.argv.includes('--preview');
if (isPreview && (production || docs)) throw new Error('Only the TEST build may be previewed');
const sha = process.env.GITHUB_SHA || process.env.VITE_BUILD_SHA;
if (!/^[a-f0-9]{40}$/.test(sha ?? '')) throw new Error('Missing release SHA');
const sourceDirectory = join(root, docs ? 'docs-site/.vitepress/dist' : 'dist');
const entry = await readFile(join(sourceDirectory, 'index.html'), 'utf8');
if (!docs && !entry.includes('name="build-sha" content="' + sha + '"')) throw new Error('Build SHA mismatch');
// Refuse to package a production client for a TEST Worker (or the reverse).
if (!docs) {
  const folder = join(sourceDirectory, 'assets');
  const urls = new Set();
  for (const path of await readdir(folder)) {
    if (!path.endsWith('.js')) continue;
    const js = await readFile(join(folder, path), 'utf8');
    for (const match of js.matchAll(/https:\/\/([a-z0-9]{20})\.supabase\.co/g)) urls.add(match[1]);
  }
  if (!urls.has(production ? 'tryymsxyyckgbrmmvozx' : 'hzulujxgonszuleqticb') ||
      urls.has(production ? 'hzulujxgonszuleqticb' : 'tryymsxyyckgbrmmvozx')) {
    throw new Error('Supabase project mismatch in built client');
  }
}
const enabled = production && process.env.SALARY_CRON === 'enabled';
const env = {
  ASSETS: bindings.assets(), STAGE: bindings.text(stage), RELEASE_SHA: bindings.text(sha),
};
if (production) {
  const settings = parseEnv(await readFile(join(root, '.env'), 'utf8'));
  if (settings.VITE_SUPABASE_URL !== 'https://tryymsxyyckgbrmmvozx.supabase.co' || !settings.VITE_SUPABASE_PUBLISHABLE_KEY) throw new Error('Unexpected production database');
  Object.assign(env, {
    VITE_SUPABASE_URL: bindings.text(settings.VITE_SUPABASE_URL),
    VITE_SUPABASE_PUBLISHABLE_KEY: bindings.text(settings.VITE_SUPABASE_PUBLISHABLE_KEY),
    SALARY_CRON: bindings.text(enabled ? 'enabled' : 'disabled'),
    GOONG_API_KEY: bindings.secret(), CRON_SECRET: bindings.secret(), HERMES_UPSTREAM_ORIGIN: bindings.secret(),
  });
} else if (docs) {
  Object.assign(env, { DOCS_PASSWORD: bindings.secret(), DEMO_RESET_SECRET: bindings.secret() });
} else {
  Object.assign(env, { PREVIEW_PASSWORD: bindings.secret(), PREVIEW_AUTOMATION_KEY: bindings.secret() });
}

await cleanBuildOutputDir(root);
const bundle = getWorkerBundleDir(root);
await mkdir(bundle, { recursive: true });
await build({
  entryPoints: [join(root, 'infra/web-cloudflare', docs ? 'docs.mjs' : 'app.mjs')],
  outfile: join(bundle, 'index.mjs'), format: 'esm', platform: 'neutral',
  bundle: true, target: 'es2022', external: ['node:*'],
});
await writeAssets({ root, sourceDirectory, filter: path => !path.endsWith('.map') && '/' + path !== encoder });
if (!docs) {
  const bytes = await readFile(join(sourceDirectory, encoder));
  if (bytes.length !== encoderInfo.bytes || createHash('sha256').update(bytes).digest('hex') !== encoderInfo.sha256) {
    throw new Error('OCR model differs from the pinned manifest');
  }
  const half = Math.ceil(bytes.length / 2);
  for (const [index, part] of parts.entries()) {
    await writeFile(join(getWorkerAssetsDir(root), part), bytes.subarray(index * half, (index + 1) * half));
  }
}
await writeWorkerConfig({ root, config: {
  name, domains, env, workersDev: production, previewUrls: false,
  compatibilityDate: '2026-12-19', compatibilityFlags: ['nodejs_compat'],
  assets: { runWorkerFirst: true, htmlHandling: docs ? 'auto-trailing-slash' : 'none', notFoundHandling: 'none' },
  triggers: enabled ? Array.from(jobs.keys(), schedule => triggers.scheduled({ schedule })) : [],
  observability: { enabled: true, redactQueryString: true, logs: { enabled: true, invocationLogs: false },
    traces: { enabled: true, headSamplingRate: 0.01 } },
}, manifest: { type: 'complete', mainModule: 'index.mjs', modules: { 'index.mjs': { type: 'esm' } } } });
await writeRootConfig({ root, buildContext: { mode: stage, isPreview } });
console.log('Prepared ' + name + ' at ' + sha.slice(0, 12) + ' (salary cron ' + (enabled ? 'on' : 'off') + ')');
