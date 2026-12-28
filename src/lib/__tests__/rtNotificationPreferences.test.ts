import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { ID, apChuoiThanhVien, taoDbThongBao } from './fixtures/notificationPipelineDb';

it('hai chuông mới tuân theo lựa chọn cá nhân và công ty, không đổi quyền chọn của các họ cũ', async () => {
  const db = await taoDbThongBao();
  try {
    await apChuoiThanhVien(db);
    const { org, chu, nhanVien } = ID;
    const sql = readFileSync('supabase/migrations/20261227153010_tin_hieu_tuc_thi_ihome.sql', 'utf8');
    const part = sql.slice(sql.indexOf('-- BEGIN rt_preferences'), sql.indexOf('-- END rt_preferences'));
    expect(part).toContain('rt_bell_enabled_v1');
    await db.exec('BEGIN;'+part+part+'COMMIT;');
    const enabled = async (who: string, kind: string) =>
      (await db.query<{ ok: boolean }>('SELECT app_private.rt_bell_enabled_v1($1,$2,$3) ok', [org,who,kind])).rows[0].ok;
    expect(await enabled(chu,'sale')).toBe(true);
    expect(await enabled(chu,'bank')).toBe(true);
    expect(await enabled(chu,'other')).toBe(false);
    // Cố định khung đẩy về máy ở trạng thái đóng. Hai chuông trong app vẫn nhận.
    await db.exec(`CREATE OR REPLACE FUNCTION app_private.notification_window_open_v1(
      p_user uuid,p_org uuid,p_event text,p_at timestamptz) RETURNS boolean LANGUAGE sql AS 'SELECT false';`);
    expect(await enabled(chu,'sale')).toBe(true);
    expect(await enabled(chu,'bank')).toBe(true);
    await db.query('INSERT INTO public.notification_preferences(user_id,organization_id,event_key,in_app) VALUES ($1,$2,$3,false)', [chu,org,'SALE_DEPOSIT_INBOX']);
    expect(await enabled(chu,'sale')).toBe(false);
    expect(await enabled(chu,'bank')).toBe(true);
    expect(await enabled(nhanVien,'sale')).toBe(true);
    const prefs = await db.query<{ r: Record<string, {in_app:boolean}> }>(
      'SELECT app_private.notification_prefs_read_v1($1,$2) r', [chu,org]);
    expect(prefs.rows[0].r.SALE_DEPOSIT_INBOX.in_app).toBe(false);
    expect(prefs.rows[0].r.BANK_INCOMING.in_app).toBe(true);
    await db.query(`INSERT INTO app_private.notification_org_config(organization_id,events)
      VALUES ($1,'{"BANK_INCOMING":{"enabled":false}}'::jsonb)
      ON CONFLICT(organization_id) DO UPDATE SET events=excluded.events`, [org]);
    expect(await enabled(chu,'bank')).toBe(false);
    expect(await enabled(nhanVien,'bank')).toBe(false);
    expect((await db.query(`SELECT app_private.notification_group_v1('BANK_INCOMING') bank,
      app_private.notification_group_v1('SALE_DEPOSIT_INBOX') sale,app_private.notification_group_v1('E6a') old_group`)).rows)
      .toEqual([{ bank:'approval',sale:'rooms',old_group:'cash' }]);
  } finally { await db.close(); }
}, 45_000);
