import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromeBuildEnv } from '../scripts/test-env/chrome.mjs';
import { WEB_TEST } from '../scripts/test-env/cau-hinh.mjs';
import { TEST_SUPABASE_REF } from '../scripts/lib/gate-e2e-local-evidence.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
const env = chromeBuildEnv({ testRef: TEST_SUPABASE_REF, testPublishableKey: process.env.TEST_SUPABASE_PUBLISHABLE_KEY }, sha);
Object.assign(env, {
  VITE_SUPABASE_PROJECT_ID: TEST_SUPABASE_REF, VITE_MOBILE_WEB_ORIGIN: WEB_TEST,
  // Vite also loads the checked-in web .env. Do not send TEST uploads to production R2.
  VITE_STORAGE_GATEWAY: '', VITE_R2_PUBLIC_BASE: '', VITE_NETWORK_CENTER_MODE: 'off',
});
execFileSync(process.execPath, ['node_modules/vite/bin/vite.js', 'build'], { cwd: root, env, stdio: 'inherit' });

// The embedded bundle has no HTTP response headers. Apply the web CSP before scripts run.
const config = JSON.parse(readFileSync(new URL('../web-headers.json', import.meta.url)));
const headers = config.headers.find(rule => rule.source === '/(.*)').headers;
// Only TEST may receive authenticated CRM traffic from the signed beta.
const testUrl = env.VITE_SUPABASE_URL;
const nativeSources = new Map([
  ['connect-src', ["'self'", testUrl, testUrl.replace('https:', 'wss:'), 'https://api.geoapify.com',
    'https://us1.locationiq.com', 'https://photon.komoot.io', 'https://nominatim.openstreetmap.org',
    'https://provinces.open-api.vn', 'https://api.vietqr.io']],
  ['img-src', ["'self'", 'data:', 'blob:', testUrl, 'https://img.vietqr.io', 'https://tile.openstreetmap.org',
    'https://tile.openstreetmap.de', 'https://*.tile.openstreetmap.fr']],
  ['media-src', ["'self'", 'blob:', testUrl]],
  ['frame-src', ["'self'", testUrl]],
]);
const policy = headers.find(header => header.key.toLowerCase() === 'content-security-policy').value
  .split(';').map(directive => directive.trim()).filter(directive => directive && !directive.startsWith('frame-ancestors '))
  .map(directive => {
    const name = directive.split(' ')[0];
    return nativeSources.has(name) ? [name, ...nativeSources.get(name)].join(' ') : directive;
  })
  .join('; ').replaceAll('&', '&amp;').replaceAll('"', '&quot;');
const entry = new URL('../dist/index.html', import.meta.url);
const html = readFileSync(entry, 'utf8');
assert(html.includes('<head>') && html.includes(sha), 'Build is missing its entry point or Git SHA');
writeFileSync(entry, html.replace('<head>', `<head>\n    <meta http-equiv="Content-Security-Policy" content="${policy}" />`));
