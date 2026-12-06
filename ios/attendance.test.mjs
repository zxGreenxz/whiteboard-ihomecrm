import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

test('Swift attendance schedule, queue replay and CRM receipts', { skip: process.platform !== 'darwin' }, () => {
  const temp = mkdtempSync(join(tmpdir(), 'ihome-attendance-'));
  try {
    const binary = join(temp, 'checks');
    execFileSync('xcrun', ['--sdk', 'macosx', 'swiftc', 'ios/iHomeCRM/AttendanceSchedule.swift',
      'ios/iHomeCRM/AttendanceStorage.swift', 'ios/iHomeCRM/AttendanceAPI.swift', 'ios/attendance-checks.swift',
      '-o', binary], { stdio: 'inherit' });
    execFileSync(binary, [], { stdio: 'inherit' });
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});
