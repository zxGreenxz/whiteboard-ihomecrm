// Ship exactly the Build Output that passed smoke. Only variable names are
// written to the dotenv template, cf resolves their values from the process.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { getWorkerConfigPath } from '@cloudflare/build-output-utils';

const targets = {
  production: ['production', 'ihomecrm', ['GOONG_API_KEY', 'HERMES_UPSTREAM_ORIGIN', 'CRON_SECRET']],
  docs: ['production', 'ihomecrm-docs', ['DOCS_PASSWORD', 'DEMO_RESET_SECRET']],
  preview: ['main', 'ihomecrm-preview', ['PREVIEW_PASSWORD', 'PREVIEW_AUTOMATION_KEY']],
  test: ['test-env', 'ihomecrm-test', ['PREVIEW_PASSWORD', 'PREVIEW_AUTOMATION_KEY']],
};
const config = JSON.parse(await readFile(getWorkerConfigPath(process.cwd()), 'utf8'));
const stage = config.env.STAGE.value;
const [branch, name, keys] = targets[stage];
assert.equal(config.name, name);
assert.deepEqual(Object.keys(config.env).filter(k => config.env[k].type === 'secret').sort(), keys.sort());
assert.equal(config.env.RELEASE_SHA.value, process.env.GITHUB_SHA);
assert.equal(process.env.GITHUB_REF, 'refs/heads/' + branch);
assert.equal(process.env.GITHUB_REPOSITORY, 'zxGreenxz/whiteboard-ihomecrm');
assert.equal(process.env.GITHUB_EVENT_NAME, 'push');
for (const key of [...keys, 'CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID']) {
  if (!process.env[key]?.trim()) throw new Error('Missing ' + key);
}
if (stage === 'production') {
  assert.equal(config.env.SALARY_CRON.value, 'enabled', 'Retire the previous scheduler before enabling production');
  assert.equal(config.triggers.length, 2);
}
const ref = 'refs/heads/' + branch;
const remoteHead = () => execFileSync('git', ['ls-remote', '--exit-code', 'origin', ref], { encoding: 'utf8' }).split(/\s/)[0];
const remote = remoteHead();
assert.equal(remote, process.env.GITHUB_SHA, 'Superseded deployment');
const template = '.cloudflare/keys.env';
await writeFile(template, keys.map(key => key + '=').join('\n') + '\n');
// The GitHub tokens only edit the named Workers. A full deploy also issues
// domain writes. Keep routes and schedules under the operator's cf profile.
const cli = 'node_modules/cf/bin/cf';
const cf = (...args) => execFileSync(process.execPath, [cli, 'workers', ...args], {
  encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 16 * 1024 * 1024,
});
const tag = remote.slice(0, 12) + '-' + randomUUID().slice(0, 12);
cf('versions', 'create', '--prebuilt', '--secrets-file', template, '--tag', tag, '--message', branch + ' ' + remote);
// Version creation may only write a human summary to stderr. Resolve our unique
// upload through the API, never by taking the newest version from another run.
const uploads = JSON.parse(cf('versions', 'list', '--worker', name))
  .filter(v => v.annotations?.['workers/tag'] === tag);
assert.equal(uploads.length, 1, 'Cannot identify the uploaded version');
const version = uploads[0];
assert.match(version.id, /^[0-9a-f-]{36}$/i);
assert.equal(version.annotations['workers/message'], branch + ' ' + remote);
for (const key of keys) assert.ok(Object.hasOwn(version.env, key), 'Missing binding ' + key);
assert.ok(version.assets, 'Missing static assets');
assert.equal(remoteHead(), remote, 'Superseded during upload');
cf('deployments', 'create', '--worker', name, '--strategy', 'percentage',
  '--versions', JSON.stringify([{ version_id: version.id, percentage: 100 }]));
const [active] = JSON.parse(cf('deployments', 'list', '--worker', name)).deployments;
assert.equal(active.versions.length, 1);
assert.equal(active.versions[0].version_id, version.id);
assert.equal(active.versions[0].percentage, 100);
console.log(name + ' serving ' + remote);
