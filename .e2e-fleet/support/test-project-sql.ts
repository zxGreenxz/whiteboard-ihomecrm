import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { laWebTest } from '../specs/auth';

interface QueryResult { rows: Record<string, unknown>[]; fields: unknown[] }
interface FixtureClient {
  connect(): Promise<void>;
  query(sql: string, values?: string[]): Promise<QueryResult | QueryResult[]>;
  end(): Promise<void>;
}
const { Client } = createRequire(import.meta.url)('pg') as { Client: new(options: object) => FixtureClient };
const TEST_REF = 'hzulujxgonszuleqticb';
const DEMO_ORG = 'dddd0000-0000-4000-8000-000000000001';

function assertTestTarget() {
  if (process.env.TEST_SUPABASE_REF !== TEST_REF || !laWebTest()) {
    throw new Error('Fixture yêu cầu web TEST và đúng TEST_SUPABASE_REF.');
  }
}

export function testPublicApi() {
  assertTestTarget();
  const key = process.env.TEST_SUPABASE_PUBLISHABLE_KEY || '';
  if (!/^sb_publishable_[A-Za-z0-9_-]+$/.test(key)) {
    let claims: { role?: string; ref?: string } = {};
    try { claims = JSON.parse(Buffer.from(key.split('.')[1], 'base64url').toString()); } catch { /* Key is not a JWT. */ }
    if (claims?.role !== 'anon' || claims.ref !== TEST_REF) throw new Error('Cần publishable/anon key của TEST.');
  }
  return { url: `https://${TEST_REF}.supabase.co`, key };
}

export async function queryTestFixture<T = Record<string, unknown>>(query: string, readOnly = false): Promise<T[]> {
  assertTestTarget();
  const host = process.env.TEST_SUPABASE_POOLER_HOST || '';
  const password = process.env.TEST_SUPABASE_DB_PASSWORD;
  if (!/^[a-z0-9-]+\.pooler\.supabase\.com$/.test(host) || !password) {
    throw new Error('Cần TEST_SUPABASE_POOLER_HOST và TEST_SUPABASE_DB_PASSWORD của TEST.');
  }
  const client = new Client({
    host, port: 5432, database: 'postgres', user: `postgres.${TEST_REF}`, password,
    ssl: { rejectUnauthorized: true, ca: readFileSync(new URL('../../infra/hermes-broker/certs/supabase-ca-2021.crt', import.meta.url)) },
    connectionTimeoutMillis: 15_000, statement_timeout: 60_000,
  });
  try {
    await client.connect();
    const marker = await client.query(
      `SELECT (SELECT ref FROM test_env.danh_dau) = $1
        AND EXISTS(SELECT 1 FROM public.organizations WHERE id = $2 AND is_demo) AS verified`,
      [TEST_REF, DEMO_ORG],
    );
    if (Array.isArray(marker) || marker.rows[0]?.verified !== true) throw new Error('Dấu project TEST hoặc tổ chức DEMO không khớp.');
    if (readOnly) await client.query('BEGIN READ ONLY');
    const results = await client.query(query);
    if (readOnly) await client.query('COMMIT');
    // Một số fixture đặt claims, đọc báo cáo rồi ROLLBACK trong cùng phiên.
    const last = Array.isArray(results) ? results.reverse().find(result => result.fields.length > 0) : results;
    return (last?.rows ?? []) as T[];
  } finally {
    await client.end();
  }
}
