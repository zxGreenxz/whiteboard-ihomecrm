import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';

const db = new PGlite({ extensions: { pgcrypto } });
const migration = readFileSync('supabase/migrations/20261226132221_phan_loai_loi_lien_ket_moi.sql', 'utf8');
const actor = randomUUID(), org = randomUUID(), role = randomUUID(), scope = randomUUID();
const otherScope = randomUUID(), invite = randomUUID();

beforeAll(async () => {
  await db.exec(`
    CREATE SCHEMA extensions;
    CREATE EXTENSION pgcrypto WITH SCHEMA extensions;
    CREATE SCHEMA auth;
    CREATE SCHEMA app_private;
    CREATE ROLE authenticated;
    CREATE ROLE anon;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS
      $$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    CREATE TABLE auth.users(id uuid PRIMARY KEY, email text);
    CREATE TABLE organization_invitations(id uuid PRIMARY KEY, organization_id uuid, email_normalized text,
      token_hash text UNIQUE, status text, expires_at timestamptz, intended_member_type text,
      intended_role_id uuid, intended_scope_ids uuid[], invited_by uuid, accepted_by uuid);
    CREATE TABLE organization_memberships(id uuid PRIMARY KEY, organization_id uuid, user_id uuid,
      member_type text, status text, valid_from timestamptz, invited_by uuid, activated_at timestamptz, version int);
    CREATE TABLE role_bindings(id uuid PRIMARY KEY, organization_id uuid, membership_id uuid,
      role_id uuid, valid_from timestamptz, version int);
    CREATE TABLE authorization_scopes(id uuid PRIMARY KEY, organization_id uuid);
    CREATE TABLE role_binding_scopes(organization_id uuid, role_binding_id uuid, scope_id uuid);
    CREATE TABLE audit_log(organization_id uuid, event_type text, resource_id uuid);
    CREATE FUNCTION app_private.append_authz_audit_v1(uuid,text,text,uuid,jsonb,jsonb,text)
      RETURNS void LANGUAGE sql AS $$ INSERT INTO audit_log VALUES ($1,$2,$4) $$;
  `);
  await db.exec(migration);
  await db.exec(migration);
  await db.query("INSERT INTO auth.users VALUES ($1, 'Person@example.invalid')", [actor]);
  await db.query('INSERT INTO authorization_scopes VALUES ($1,$2),($3,$4)', [scope, org, otherScope, randomUUID()]);
}, 30000);
afterAll(() => db.close());

beforeEach(async () => {
  await db.exec('BEGIN');
  await db.query("SELECT set_config('request.jwt.claim.sub', $1, true)", [actor]);
  await db.query(`INSERT INTO organization_invitations
      (id, organization_id, email_normalized, token_hash, status, expires_at, intended_member_type,
       intended_role_id, intended_scope_ids, invited_by)
    VALUES ($1,$2,'person@example.invalid',encode(extensions.digest('invite','sha256'),'hex'),
      'PENDING',now()+interval '1 day','STAFF',$3,ARRAY[$4::uuid,$5::uuid],$6)`,
  [invite, org, role, scope, otherScope, randomUUID()]);
});
afterEach(() => db.exec('ROLLBACK'));

const accept = (token = 'invite') => db.query('SELECT public.accept_organization_invitation_v1($1) AS result', [token]);
async function denied(code, token, message) {
  await db.exec('SAVEPOINT rejection');
  await expect(accept(token)).rejects.toMatchObject({ code, message });
  await db.exec('ROLLBACK TO SAVEPOINT rejection');
}

it('chỉ cho phép vai trò đã đăng nhập và vẫn đòi danh tính người nhận', async () => {
  const { rows } = await db.query(`SELECT has_function_privilege('anon', oid, 'execute') AS guest,
      has_function_privilege('authenticated', oid, 'execute') AS member, prosecdef, provolatile
    FROM pg_proc WHERE oid='public.accept_organization_invitation_v1(text)'::regprocedure`);
  expect(rows).toEqual([{ guest: false, member: true, prosecdef: true, provolatile: 'v' }]);
  await db.exec("SELECT set_config('request.jwt.claim.sub','',true)");
  await denied('42501', 'invite', expect.stringContaining('Hãy đăng nhập'));
});

it.each([null, '   '])('giữ nguyên lỗi thiếu mã cho %j', async (value) => {
  await denied('22023', value, expect.stringContaining('Thiếu mã'));
});

it('không cho tài khoản chưa có email nhận lời mời', async () => {
  await db.exec('UPDATE auth.users SET email=NULL');
  await denied('42501', 'invite', expect.stringContaining('chưa có email'));
});

it('không cấp trùng cho thành viên đang hoạt động', async () => {
  await db.query("INSERT INTO organization_memberships (id, organization_id, user_id, status) VALUES ($1,$2,$3,'ACTIVE')",
    [randomUUID(), org, actor]);
  await denied('23505', 'invite', expect.stringContaining('đã là thành viên'));
  const { rows } = await db.query('SELECT status, accepted_by FROM organization_invitations');
  expect(rows).toEqual([{ status: 'PENDING', accepted_by: null }]);
});

it.each([
  ['không tồn tại', 'PENDING', false, 'other', 'PT404', 'không tồn tại'],
  ['vừa hết hạn', 'PENDING', true, 'invite', 'PT410', 'đã hết hạn'],
  ['đã đánh dấu hết hạn', 'EXPIRED', true, 'invite', 'PT410', 'đã hết hạn'],
  ['hết hạn theo trạng thái dù ngày kết thúc còn xa', 'EXPIRED', false, 'invite', 'PT410', 'đã hết hạn'],
  ['thu hồi trước khi hết hạn rồi mở sau hạn', 'REVOKED', true, 'invite', 'PT409', 'đã bị thu hồi'],
  ['đã thu hồi hoặc cấp lại', 'REVOKED', false, 'invite', 'PT409', 'đã bị thu hồi'],
  ['đã dùng và đã qua hạn', 'ACCEPTED', true, 'invite', 'PT409', 'đã được dùng'],
])('phân loại đúng liên kết %s', async (_, state, expired, token, code, message) => {
  await db.query('UPDATE organization_invitations SET status=$1, expires_at=CASE WHEN $2 THEN now() ELSE expires_at END', [state, expired]);
  await denied(code, token, expect.stringContaining(message));
});

it.each(['ACCEPTED', 'REVOKED', 'EXPIRED', 'PENDING'])('không lộ trạng thái %s khi sai email', async (state) => {
  await db.query('UPDATE organization_invitations SET status=$1, expires_at=now()', [state]);
  await db.exec("UPDATE auth.users SET email='someone@example.invalid'");
  await denied('42501', 'invite', expect.stringContaining('email khác'));
});

it('cấp quyền đúng một lần, chỉ trong phạm vi tổ chức mời', async () => {
  await db.exec('SET LOCAL ROLE authenticated');
  const { rows: [{ result }] } = await accept('  invite  ');
  expect(result).toEqual({ membershipId: expect.any(String), organizationId: org, memberType: 'STAFF' });
  await denied('PT409', 'invite', expect.stringContaining('đã được dùng'));
  await db.exec('RESET ROLE');
  const { rows } = await db.query(`SELECT m.user_id, m.organization_id, m.id, m.status, b.role_id,
      s.scope_id, i.accepted_by, i.status AS invite_state, a.event_type
    FROM organization_memberships m
    JOIN role_bindings b ON b.membership_id=m.id AND b.organization_id=m.organization_id
    JOIN role_binding_scopes s ON s.role_binding_id=b.id AND s.organization_id=b.organization_id
    JOIN audit_log a ON a.resource_id=m.id AND a.organization_id=m.organization_id
    JOIN organization_invitations i ON i.organization_id=m.organization_id`);
  expect(rows).toEqual([{ user_id: actor, organization_id: org, id: result.membershipId, status: 'ACTIVE',
    role_id: role, scope_id: scope, accepted_by: actor, invite_state: 'ACCEPTED', event_type: 'INVITATION_ACCEPTED' }]);
});
