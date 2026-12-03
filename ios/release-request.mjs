import assert from 'node:assert/strict';
import { appendFileSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function releaseRequested(message) {
  const [subject, ...body] = message.split(/\r?\n/);
  const title = /^Merge pull request #\d+ from /.test(subject)
    ? (body.find(line => line.trim()) ?? '').trim()
    : subject.trim();
  if (/^(?:revert|reapply) "/i.test(title)) return false;
  return /^upload testflight(?: \(#\d+\))?$/i.test(title) || /\[upload testflight\]/i.test(title);
}

export function publicBuildNumber(runNumber) {
  assert(Number.isSafeInteger(runNumber) && runNumber > 0 && runNumber < 99_970_000, 'Invalid CI run number');
  return [3 + Math.floor(runNumber / 10000), Math.floor(runNumber / 100) % 100, runNumber % 100].join('.');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const run = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')).workflow_run;
  appendFileSync(process.env.GITHUB_OUTPUT, `requested=${releaseRequested(run.head_commit.message)}\nbuild=${publicBuildNumber(run.run_number)}\n`);
}
