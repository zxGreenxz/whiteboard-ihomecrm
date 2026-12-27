import { loadSupabaseAdminConfig } from '../../scripts/apply-accounting-rollout.mjs';
import { runQuery } from '../../scripts/lib/v5-collection-harness.mjs';
import { queryTestFixture, testPublicApi } from './test-project-sql';

export function collectionFixtureAdmin(): {
  projectRef: string;
  query: <Row extends object = Record<string, unknown>>(sql: string) => Promise<Row[]>;
} {
  if (process.env.TEST_ENV_ONLY === '1') {
    const { url } = testPublicApi();
    return { projectRef: new URL(url).hostname.split('.')[0], query: queryTestFixture };
  }
  const config = loadSupabaseAdminConfig();
  return {
    projectRef: config.projectRef,
    query: <Row extends object = Record<string, unknown>>(sql: string): Promise<Row[]> => runQuery(sql,config),
  };
}
