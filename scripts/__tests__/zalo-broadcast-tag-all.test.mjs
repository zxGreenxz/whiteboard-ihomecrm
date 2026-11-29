import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { expect, test } from 'vitest';

test('broadcast lưu tag Zalo đúng vị trí và chỉ cho nhóm có quyền gửi', async () => {
  const db = new PGlite();
  const migration = await readFile(new URL('../../supabase/migrations/20261129102415_zalo_broadcast_tag_all.sql', import.meta.url), 'utf8');
  const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
  const group = id(1), dm = id(2), foreign = id(3), org = id(4);
  try {
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE SCHEMA auth;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT '${id(5)}'::uuid $$;
      CREATE FUNCTION public.zalo_can(text, uuid) RETURNS boolean LANGUAGE sql AS $$
        SELECT $1 = 'send' AND $2 = '${org}'::uuid $$;
      CREATE TABLE zalo_accounts (id uuid PRIMARY KEY, kind text);
      CREATE TABLE zalo_conversations (id uuid PRIMARY KEY, organization_id uuid, user_id uuid, account_id uuid,
        thread_type text, last_message_text text, last_message_at timestamptz, last_message_dir text, updated_at timestamptz);
      CREATE TABLE zalo_messages (id uuid DEFAULT gen_random_uuid() PRIMARY KEY, user_id uuid, organization_id uuid,
        conversation_id uuid, account_id uuid, direction text, msg_type text, body text, status text, sent_by uuid, sent_at timestamptz);
      CREATE TABLE zalo_send_queue (user_id uuid, organization_id uuid, conversation_id uuid,
        message_id uuid REFERENCES zalo_messages(id), account_id uuid, channel text, payload jsonb, status text);
      INSERT INTO zalo_accounts VALUES ('${id(6)}', 'personal');
      INSERT INTO zalo_conversations (id, organization_id, user_id, account_id, thread_type) VALUES
        ('${group}', '${org}', '${id(5)}', '${id(6)}', 'group'),
        ('${dm}', '${org}', '${id(5)}', '${id(6)}', 'user'),
        ('${foreign}', '${id(7)}', '${id(8)}', '${id(9)}', 'group');
    `);
    await db.exec(migration);
    await db.exec(migration);
    for (const [body, tag] of [
      ['@all Nhà nhận khách ngắn hạn', true],
      ['🏡 Nhà Nguyễn Kiệm 🗝️\n@all', true],
      ['Sale ơi @all, nhắn mình nhé!', true],
      ['@all', true],
      ['Nhà nhận khách ngắn hạn', false],
      ['sale@all.vn @alliance https://example.test/@all @all.vn', false],
    ]) {
      await db.exec('SET ROLE authenticated');
      const result = await db.query('SELECT public.zalo_broadcast($1::uuid[], $2) AS queued',
        ['{' + [group, dm, foreign].join(',') + '}', body]);
      expect(result.rows[0].queued).toBe(2);
      await db.exec('RESET ROLE');
      const { rows } = await db.query('SELECT conversation_id, payload FROM zalo_send_queue WHERE payload->>\'body\' = $1 ORDER BY conversation_id', [body]);
      const plain = { type: 'text', body };
      expect(rows).toEqual([
        { conversation_id: group, payload: tag ? { ...plain, mentions: [{ uid: '-1', pos: body.indexOf('@all'), len: 4 }] } : plain },
        { conversation_id: dm, payload: plain },
      ]);
    }
  } finally {
    await db.close();
  }
}, 30_000);
