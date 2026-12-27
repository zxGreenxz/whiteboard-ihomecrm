import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { thanHamSong } from '../lib/than-ham-song.mjs';

const file = readdirSync('supabase/migrations').find(name => name.endsWith('_guard_direct_invoice_collection.sql'));
const migration = readFileSync(`supabase/migrations/${file}`, 'utf8');
let db;
beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE SCHEMA app_private;
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role;
    CREATE TABLE public.organizations(id uuid PRIMARY KEY, status text);
    INSERT INTO public.organizations VALUES ('00000000-0000-0000-0000-000000000001', 'ACTIVE');
    CREATE FUNCTION app_private.org_timezone_v1(uuid) RETURNS text LANGUAGE sql AS $$
      SELECT CASE WHEN extract(hour FROM now() AT TIME ZONE 'UTC') = 0 THEN 'Asia/Ho_Chi_Minh' ELSE 'UTC' END
    $$;
    CREATE TYPE invoice_state AS ENUM ('DRAFT','PENDING_APPROVAL','APPROVED','PAID','PARTIAL_PAID','OVERDUE','CANCELLED');
    CREATE TYPE invoice_kind AS ENUM ('MONTHLY','SETTLEMENT');
    CREATE TABLE public.invoices (
      id int PRIMARY KEY, status invoice_state NOT NULL, paid_amount numeric NOT NULL DEFAULT 0, paid_date date,
      kind invoice_kind NOT NULL DEFAULT 'MONTHLY', notes text, due_date date, deleted_at timestamptz, organization_id uuid
    );
    CREATE TABLE public.payments (
      id int PRIMARY KEY, invoice_id int, amount numeric, collection_id int, receipt_image_url text,
      reversed_at timestamptz, updated_at timestamptz, extra text
    );
    CREATE VIEW public.active_payments WITH (security_invoker=true) AS
      SELECT * FROM public.payments WHERE reversed_at IS NULL;
    -- Cấp đủ quyền để chỉ trigger mới có thể từ chối, kể cả qua view và khi thêm cột.
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO authenticated, anon;
    INSERT INTO public.invoices(id,status) VALUES (1,'APPROVED'), (2,'DRAFT'), (8,'PENDING_APPROVAL');
    INSERT INTO public.payments(id,invoice_id,amount) VALUES (1,1,2000), (2,1,2000);
    CREATE FUNCTION public.can_coc_thu() RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
      INSERT INTO public.payments(id,invoice_id,amount) VALUES (10,10,4000000);
      UPDATE public.invoices SET status='PAID', paid_amount=4000000, paid_date=current_date WHERE id=10
    $$;
  `);
  await db.exec(thanHamSong('app_private.invoice_overdue_tick_v1').sql);
  await db.exec(thanHamSong('public.guard_invoice_derived_columns').sql);
  await db.exec(`CREATE TRIGGER a00_invoice_derived_guard BEFORE UPDATE ON public.invoices
    FOR EACH ROW EXECUTE FUNCTION public.guard_invoice_derived_columns()`);
  await db.exec(migration);
  await db.exec(migration);
}, 90000);
afterAll(() => db?.close());

async function asRole(role, fn) {
  await db.exec(`SET ROLE ${role}`);
  try { await fn(); } finally { await db.exec('RESET ROLE'); }
}

const denied = sql => expect(db.query(sql)).rejects.toMatchObject({
  code: '42501', message: 'Muốn ghi đã thu thì bấm Thu tiền để tiền vào sổ quỹ.',
});

describe.each(['authenticated', 'anon'])('ghi trực tiếp với vai %s', role => {
  it.each(['payments', 'active_payments'])('cấm thêm, sửa ngoài ảnh và xoá qua %s', table => asRole(role, async () => {
    await denied(`INSERT INTO public.${table}(id,invoice_id,amount) VALUES(3,1,4000000)`);
    for (const edit of ['amount=1', 'collection_id=2', 'invoice_id=2', 'reversed_at=now()', "extra='x'"]) {
      await denied(`UPDATE public.${table} SET ${edit}, receipt_image_url='anh' WHERE id=1`);
    }
    await denied(`DELETE FROM public.${table} WHERE id=1`);
    expect((await db.query('SELECT id, amount::int, receipt_image_url FROM public.payments WHERE id IN (1,3)')).rows)
      .toEqual([{ id: 1, amount: 2000, receipt_image_url: null }]);
  }));

  it('không chèn hoá đơn đã thu, quá hạn, có tiền hoặc ngày thu', () => asRole(role, async () => {
    for (const values of ["'PAID',0,NULL", "'PARTIAL_PAID',0,NULL", "'OVERDUE',0,NULL", "'CANCELLED',0,NULL",
      "'DRAFT',1,NULL", "'APPROVED',-1,NULL", "'APPROVED',0,current_date"]) {
      await denied(`INSERT INTO public.invoices(id,status,paid_amount,paid_date) VALUES(3,${values})`);
    }
  }));

  it('không lập thẳng hoá đơn thanh lý', () => asRole(role, async () => {
    await denied("INSERT INTO public.invoices(id,status,kind) VALUES(7,'DRAFT','SETTLEMENT')");
    expect((await db.query('SELECT id FROM public.invoices WHERE id=7')).rows).toHaveLength(0);
  }));

  it('không biến nháp tháng thành hoá đơn thanh lý', () => asRole(role, async () => {
    await denied("UPDATE public.invoices SET kind='SETTLEMENT' WHERE id=2");
    expect((await db.query('SELECT kind FROM public.invoices WHERE id=2')).rows).toEqual([{ kind: 'MONTHLY' }]);
  }));

  it('chặn sửa riêng số đã thu của nháp trước chốt cột dẫn xuất', () => asRole(role, async () => {
    await denied('UPDATE public.invoices SET paid_amount=1 WHERE id=2');
    expect((await db.query('SELECT paid_amount::int FROM public.invoices WHERE id=2')).rows).toEqual([{ paid_amount: 0 }]);
  }));

  it.each([[2, 'DRAFT'], [8, 'PENDING_APPROVAL']])('tờ %i còn ở %s không tự ghi đã thu hay quá hạn', (id, initial) => asRole(role, async () => {
    for (const status of ['PAID', 'PARTIAL_PAID', 'OVERDUE']) {
      await denied(`UPDATE public.invoices SET status='${status}' WHERE id=${id}`);
    }
    expect((await db.query('SELECT status FROM public.invoices WHERE id=$1', [id])).rows).toEqual([{ status: initial }]);
  }));

  it('chỉ đổi trạng thái khi duyệt nháp hoặc chờ duyệt', () => asRole(role, async () => {
    for (const status of ['PAID', 'PARTIAL_PAID', 'OVERDUE', 'DRAFT', 'CANCELLED']) {
      await denied(`UPDATE public.invoices SET status='${status}' WHERE id=1`);
    }
    await denied("UPDATE public.invoices SET status='PENDING_APPROVAL' WHERE id=2");
    await denied("UPDATE public.invoices SET status='APPROVED', paid_amount=1 WHERE id=2");
    await denied("UPDATE public.invoices SET paid_date=current_date WHERE id=2");
    await denied("UPDATE public.invoices SET status='APPROVED', paid_date=current_date WHERE id=2");
    expect((await db.query('SELECT status, paid_date FROM public.invoices WHERE id=2')).rows)
      .toEqual([{ status: 'DRAFT', paid_date: null }]);
    expect((await db.query('SELECT status FROM public.invoices WHERE id=1')).rows).toEqual([{ status: 'APPROVED' }]);
  }));
});

it('vẫn lập, ghi chú, duyệt nháp và chờ duyệt, gắn ảnh lần thu cũ', () => asRole('authenticated', async () => {
  await db.exec(`
    INSERT INTO public.invoices(id,status) VALUES (4,'DRAFT'), (5,'PENDING_APPROVAL'), (6,'APPROVED');
    UPDATE public.invoices SET notes='Đã kiểm' WHERE id=4;
    UPDATE public.invoices SET status='APPROVED' WHERE id IN (4,5);
    UPDATE public.payments SET receipt_image_url='anh', updated_at=now() WHERE id=2;
  `);
  expect((await db.query("SELECT id FROM public.invoices WHERE id BETWEEN 4 AND 6 AND status='APPROVED' ORDER BY id")).rows)
    .toEqual([{ id: 4 }, { id: 5 }, { id: 6 }]);
  expect((await db.query('SELECT notes FROM public.invoices WHERE id=4')).rows[0].notes).toBe('Đã kiểm');
  expect((await db.query('SELECT receipt_image_url FROM public.payments WHERE id=2')).rows[0].receipt_image_url).toBe('anh');
}));

it('hàm SECURITY DEFINER mô phỏng cấn cọc vẫn ghi được, không mở quyền trực tiếp', () => asRole('authenticated', async () => {
  await db.exec("INSERT INTO public.invoices(id,status) VALUES (10,'APPROVED'); SELECT public.can_coc_thu()");
  expect((await db.query('SELECT i.status,p.collection_id FROM public.invoices i JOIN public.payments p ON i.id=p.invoice_id WHERE i.id=10')).rows)
    .toEqual([{ status: 'PAID', collection_id: null }]);
  await denied('DELETE FROM public.payments WHERE id=10');
}));

it('lịch đêm vẫn đổi trạng thái quá hạn bằng thân hàm thật', async () => {
  await db.exec(`INSERT INTO public.invoices(id,status,due_date,organization_id)
    SELECT 11,'APPROVED',current_date-3,id FROM public.organizations`);
  expect((await db.query('SELECT app_private.invoice_overdue_tick_v1() AS n')).rows[0].n).toBe(1);
  expect((await db.query('SELECT status FROM public.invoices WHERE id=11')).rows[0].status).toBe('OVERDUE');
});
