import { execFileSync } from 'node:child_process';
import { chromeBuildEnv } from '../../scripts/test-env/chrome.mjs';
import { TEST_SUPABASE_REF } from '../../scripts/lib/gate-e2e-local-evidence.mjs';

const env = chromeBuildEnv({ testRef: TEST_SUPABASE_REF,
  testPublishableKey: process.env.TEST_SUPABASE_PUBLISHABLE_KEY }, process.env.GITHUB_SHA);
Object.assign(env, { VITE_SUPABASE_PROJECT_ID: TEST_SUPABASE_REF, VITE_STORAGE_GATEWAY: '',
  VITE_R2_PUBLIC_BASE: '', VITE_NETWORK_CENTER_MODE: 'off' });
execFileSync(process.execPath, [process.env.npm_execpath, 'run', 'build'],
  { env, stdio: 'inherit' });
