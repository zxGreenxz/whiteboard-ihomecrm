import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromeBuildEnv } from '../scripts/test-env/chrome.mjs';
import { WEB_TEST } from '../scripts/test-env/cau-hinh.mjs';
import { TEST_SUPABASE_REF } from '../scripts/lib/gate-e2e-local-evidence.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();

// The embedded bundle has no HTTP response headers. Apply the web CSP before scripts run.
const config = JSON.parse(readFileSync(new URL('../web-headers.json', import.meta.url)));
const headers = config.headers.find(rule => rule.source === '/(.*)').headers;
// Only TEST may receive authenticated CRM traffic from the signed beta.
function contentSecurityPolicy(testUrl) {
  const nativeSources = new Map([
    ['connect-src', ["'self'", testUrl, testUrl.replace('https:', 'wss:'), 'https://api.geoapify.com',
      'https://us1.locationiq.com', 'https://photon.komoot.io', 'https://nominatim.openstreetmap.org',
      'https://provinces.open-api.vn', 'https://api.vietqr.io']],
    ['img-src', ["'self'", 'data:', 'blob:', testUrl, 'https://img.vietqr.io', 'https://tile.openstreetmap.org',
      'https://tile.openstreetmap.de', 'https://*.tile.openstreetmap.fr']],
    ['media-src', ["'self'", 'blob:', testUrl]],
    ['frame-src', ["'self'", testUrl]],
  ]);
  return headers.find(header => header.key.toLowerCase() === 'content-security-policy').value
    .split(';').map(directive => directive.trim()).filter(directive => directive && !directive.startsWith('frame-ancestors '))
    .map(directive => {
      const name = directive.split(' ')[0];
      return nativeSources.has(name) ? [name, ...nativeSources.get(name)].join(' ') : directive;
    })
    .join('; ').replaceAll('&', '&amp;').replaceAll('"', '&quot;');
}
const destinations = [{
  directory: 'free', ref: TEST_SUPABASE_REF, key: process.env.TEST_SUPABASE_PUBLISHABLE_KEY, web: WEB_TEST,
}];
const second = {
  directory: 'greenx', ref: process.env.GREENX_TEST_SUPABASE_REF, key: process.env.GREENX_TEST_PUBLISHABLE_KEY,
  web: process.env.GREENX_TEST_WEB_ORIGIN,
};
if (second.ref || second.key || second.web || process.env.IOS_REQUIRE_GREENX === 'true') {
  assert(second.ref && second.key && second.web, 'Configure all three Greenx TEST variables');
  assert(second.ref !== TEST_SUPABASE_REF, 'The two TEST projects must be independent');
  assert.equal(second.web, 'https://ihomecrm-git-test-greenx-zxgreenxzs-projects.vercel.app', 'Use the dedicated Greenx TEST deployment for links');
  if (process.env.IOS_REQUIRE_GREENX === 'true') {
    const origin = chromeBuildEnv({ testRef: second.ref, testPublishableKey: second.key }, sha).VITE_SUPABASE_URL;
    const preview = await fetch(second.web, { redirect: 'error', signal: AbortSignal.timeout(20000) });
    assert(preview.ok, 'The Greenx TEST web deployment is unavailable');
    const directives = (preview.headers.get('content-security-policy') ?? '').split(';')
      .map(directive => directive.trim().split(/\s+/));
    for (const name of ['connect-src', 'img-src', 'media-src', 'frame-src']) {
      const sources = directives.find(([type]) => type === name) ?? [];
      assert(sources.includes(origin), `Greenx Preview ${name} must allow its own Supabase host`);
      if (name === 'connect-src') assert(sources.includes(origin.replace('https:', 'wss:')), 'Allow Greenx Realtime on Preview');
    }
  }
  destinations.push(second);
}

// A new staging directory prevents old assets from being signed if configuration changes.
const staging = fileURLToPath(new URL('./web-assets', import.meta.url));
assert.equal(staging, join(root, 'mobile', 'web-assets'));
rmSync(staging, { recursive: true, force: true });
mkdirSync(staging, { recursive: true });
// cap sync requires a root index. The native bridge serves the chosen subdirectory.
writeFileSync(join(staging, 'index.html'), '<!doctype html><html lang="vi"><title>iHome CRM</title></html>');
for (const target of destinations) {
  const env = chromeBuildEnv({ testRef: target.ref, testPublishableKey: target.key }, sha);
  Object.assign(env, {
    VITE_SUPABASE_PROJECT_ID: target.ref, VITE_MOBILE_WEB_ORIGIN: target.web, VITE_IOS_TEST_PROJECT: target.directory,
    VITE_STORAGE_GATEWAY: '', VITE_R2_PUBLIC_BASE: '', VITE_NETWORK_CENTER_MODE: 'off',
  });
  const output = join(staging, target.directory);
  execFileSync(process.execPath, ['node_modules/vite/bin/vite.js', 'build', '--outDir', output], { cwd: root, env, stdio: 'inherit' });
  const entry = join(output, 'index.html');
  const html = readFileSync(entry, 'utf8');
  assert(html.includes('<head>') && html.includes(sha), 'Build is missing its entry point or Git SHA');
  writeFileSync(entry, html.replace('<head>', `<head>\n    <meta http-equiv="Content-Security-Policy" content="${contentSecurityPolicy(env.VITE_SUPABASE_URL)}" />`));
}
