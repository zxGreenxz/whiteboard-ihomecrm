import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

test('owner reminders · isolated synthetic ledger and gateway probes', { timeout: 360_000 }, () => {
  const cwd = fileURLToPath(new URL('.', import.meta.url));
  const env = Object.fromEntries(['PATH', 'SystemRoot', 'TEMP', 'TMP', 'TMPDIR', 'LANG']
    .filter(key => process.env[key]).map(key => [key, process.env[key]]));
  const result = spawnSync(process.platform === 'win32' ? 'python' : 'python3',
    ['-B', '-X', 'utf8', '-m', 'unittest', 'discover', '-s', 'tests'], {
      cwd, encoding: 'utf8', env, windowsHide: true, timeout: 350_000,
    });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stderr, /Ran [1-9]\d+ tests/);
});
