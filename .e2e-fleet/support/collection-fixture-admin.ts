import { readFileSync } from 'node:fs';
import { loadSupabaseAdminConfig } from '../../scripts/apply-accounting-rollout.mjs';
import { runQuery } from '../../scripts/lib/v5-collection-harness.mjs';
import { queryTestFixture, testPublicApi } from './test-project-sql';

export function collectionFixtureAdmin() {
  if (process.env.TEST_ENV_ONLY === '1') {
    const { url } = testPublicApi();
    return { projectRef: new URL(url).hostname.split('.')[0], query: queryTestFixture };
  }
  const config = loadSupabaseAdminConfig({
    readFile: (path: string | URL, encoding: BufferEncoding) =>
      readFileSync(String(path).includes('CLAUDE.local.md') && process.env.IHOMECRM_SECRET_FILE
        ? process.env.IHOMECRM_SECRET_FILE : path, encoding),
  });
  return {
    projectRef: config.projectRef,
    query: <Row extends object = Record<string, unknown>>(sql: string): Promise<Row[]> => runQuery(sql,config),
  };
}
