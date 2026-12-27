import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const balance = 'public.request_opening_balance_adjustment_v1(uuid,numeric,text,text)';
const staff = 'public.delete_staff_member(uuid)';
const membership = 'public.set_membership_status_v1(uuid,text,text)';
const closing = 'public.cashbook_closing_submit_v1(uuid,date,numeric,numeric)';
const files = readdirSync('supabase/migrations').filter(f => f.endsWith('_revoke_legacy_cashbook_staff_entrypoints.sql'));
const db = new PGlite();
const grants = async () => (await db.query(`
  SELECT name, has_function_privilege('authenticated', name, 'EXECUTE') AS web,
    has_function_privilege('anon', name, 'EXECUTE') AS anon,
    has_function_privilege('service_role', name, 'EXECUTE') AS service
  FROM unnest($1::text[]) AS f(name)`, [[balance, staff, membership, closing]])).rows;

beforeAll(async () => {
  expect(files).toHaveLength(1);
  const baseline = readFileSync('supabase/baseline/schema.sql', 'utf8').replaceAll('\r', '');
  const definition = name => {
    const start = baseline.indexOf(`CREATE FUNCTION public.${name}(`);
    expect(start).toBeGreaterThan(0);
    const sql = baseline.slice(start);
    const tag = /AS (\$\w*\$)/.exec(sql);
    const stop = sql.indexOf(`${tag[1]};`, tag.index + tag[0].length);
    expect(stop).toBeGreaterThan(0);
    return sql.slice(0, stop + tag[1].length + 1);
  };
  // Hai thân hàm trùng production, kể cả SECURITY DEFINER. Hai lệnh hợp lệ chỉ dùng để đối chiếu ACL.
  await db.exec(`
    CREATE ROLE authenticated;
    CREATE ROLE anon;
    CREATE ROLE service_role;
    CREATE SCHEMA app_private;
    CREATE TABLE app_private.canonical_write_operations(id uuid);
    ${definition('request_opening_balance_adjustment_v1')}
    ${definition('delete_staff_member')}
    CREATE FUNCTION ${membership} RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;
    CREATE FUNCTION ${closing} RETURNS int LANGUAGE sql AS $$ SELECT 2 $$;
    REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC;
    GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO authenticated;
    GRANT EXECUTE ON FUNCTION ${staff} TO service_role;
  `);
}, 30_000);

afterAll(async () => db.close());

describe('thu quyền hai lệnh cũ về sổ quỹ và nhân viên', () => {
  it('áp hai lượt, chỉ thu quyền web và giữ ACL từng lệnh của service_role', async () => {
    const sql = readFileSync(`supabase/migrations/${files[0]}`, 'utf8');
    const before = await grants();
    expect(before.map(x => [x.web, x.anon, x.service])).toEqual([
      [true, false, false], [true, false, true], [true, false, false], [true, false, false],
    ]);
    const expected = before.map(row => [balance, staff].includes(row.name) ? { ...row, web: false } : row);
    for (let pass = 0; pass < 2; pass++) {
      await db.exec(sql);
      expect(await grants()).toEqual(expected);
    }
    for (const role of ['authenticated', 'anon']) {
      await db.exec(`SET ROLE ${role}`);
      try {
        await expect(db.query("SELECT public.request_opening_balance_adjustment_v1(NULL,-700,'kiểm thử','test-00001')"))
          .rejects.toMatchObject({ code: '42501', message: expect.stringContaining('permission denied for function') });
        await expect(db.query('SELECT public.delete_staff_member(NULL)'))
          .rejects.toMatchObject({ code: '42501', message: expect.stringContaining('permission denied for function') });
      } finally {
        await db.exec('RESET ROLE');
      }
    }
  });

  it('còn quyền thừa kế thì dừng và lùi cả hai thay đổi', async () => {
    const sql = readFileSync(`supabase/migrations/${files[0]}`, 'utf8');
    await db.exec(`BEGIN;
      CREATE ROLE inherited_access;
      GRANT inherited_access TO authenticated;
      GRANT EXECUTE ON FUNCTION ${staff} TO inherited_access;
      GRANT EXECUTE ON FUNCTION ${balance} TO authenticated;
      SAVEPOINT before_revoke;`);
    try {
      await expect(db.exec(sql)).rejects.toMatchObject({ code: '55000', message: expect.stringContaining('Vẫn gọi được') });
      await db.exec('ROLLBACK TO before_revoke');
      expect((await grants()).slice(0, 2).every(x => x.web)).toBe(true);
    } finally {
      await db.exec('ROLLBACK');
    }
  });
});
