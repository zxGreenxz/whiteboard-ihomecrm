// Hai RPC ghi hoá đơn và hàm quyết toán chuyển phòng chạy đúng thân migration.
// Dùng số liệu thử chưa thu, chưa hỗ trợ. Không dựng cả hệ thống phân bổ kế toán.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { thanHamSong, mauVaCua } from './than-ham-song.mjs';
import { electricMigration, installStatements, org } from './room-transfer-test-fixture.mjs';

export async function installInvoiceWriters(db) {
  await db.exec(`
    DROP FUNCTION public.update_invoice_v1;
    DROP FUNCTION public.adjust_invoice_v2;
    CREATE DOMAIN public.invoice_item_type AS text;
    CREATE DOMAIN public.invoice_status AS text;
    ALTER TABLE invoices ADD rent_support_request_id uuid;
    ALTER TABLE invoice_items ADD organization_id uuid DEFAULT '${org}', ADD created_at timestamptz DEFAULT now();
    ALTER TABLE payments ADD invoice_id uuid, ADD collection_id uuid, ADD rounding_amount numeric, ADD amount numeric;
    ALTER TABLE invoice_payment_collections ADD invoice_id uuid, ADD rounding_amount numeric;
    ALTER TABLE income_expenses ADD rounding_amount numeric;
    CREATE TABLE app_private.rent_support_invoice_update_requests(organization_id uuid, actor_id uuid,
      request_id uuid, invoice_id uuid, payload_hash text, result jsonb);
    CREATE TABLE invoice_adjustments(organization_id uuid,invoice_id uuid,revision bigint,idempotency_key text,
      request_fingerprint text,reason text,before_snapshot jsonb,after_snapshot jsonb,before_total numeric,
      after_total numeric,delta numeric,adjusted_by uuid);
    CREATE TABLE finance_invoice_components(id uuid,manifest_id uuid,component_kind text,amount numeric);
    CREATE TABLE finance_invoice_component_allocations(invoice_id uuid,collection_id uuid,component_id uuid,amount numeric);
    CREATE FUNCTION app_private.invoice_rent_support_lock_v1(uuid) RETURNS void LANGUAGE sql AS $$ SELECT $$;
    CREATE FUNCTION app_private.invoice_rent_support_items_open_v1(uuid) RETURNS void LANGUAGE sql AS $$ SELECT $$;
    CREATE FUNCTION app_private.invoice_rent_support_items_close_v1(uuid) RETURNS void LANGUAGE sql AS $$ SELECT $$;
    CREATE FUNCTION app_private.meter_capture_assert_invoice_facts_v1(uuid) RETURNS void LANGUAGE sql AS $$ SELECT $$;
    CREATE FUNCTION app_private.sync_finance_invoice_components_v1(uuid) RETURNS uuid LANGUAGE sql AS $$ SELECT $1 $$;
    CREATE FUNCTION app_private.invoice_component_manifest_matches_v1(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
    CREATE FUNCTION app_private.assert_previous_debt_sources_v1(uuid,uuid,uuid,jsonb) RETURNS void LANGUAGE sql AS $$ SELECT $$;
    CREATE FUNCTION app_private.invoice_rent_support_before_v1(uuid,uuid,text,text,jsonb,numeric,numeric,jsonb)
      RETURNS jsonb LANGUAGE sql AS $$ SELECT null::jsonb $$;
    CREATE FUNCTION app_private.can_edit_invoice_building_v1(uuid) RETURNS boolean LANGUAGE sql AS $$
      SELECT public.can_do_on_building('invoices','edit',$1) $$;
    CREATE FUNCTION public.recompute_invoice_for_id(uuid) RETURNS void LANGUAGE sql AS $$ SELECT $$;
    CREATE FUNCTION public.fixture_meter() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$;
    CREATE CONSTRAINT TRIGGER meter_capture_invoice_items_consistent AFTER INSERT OR DELETE ON invoice_items
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.fixture_meter();
  `);
  await installUpdateInvoice(db);
  for (const name of ['app_private.normalize_invoice_adjustment_items_v2','public.adjust_invoice_v2','app_private.settle_room_transfer_invoice_v1']) {
    await db.exec(thanHamSong(name).sql);
  }
}

export async function installUpdateInvoice(db) {
  // Chữ ký update_invoice_v1 được thêm tham số bằng SQL động. Chạy đúng ba đoạn đó
  // trước khi vá, kiểm cả hai dấu của thân hàm bằng cùng cách với migration A.
  await installStatements(db,'20260915074716_hoa_don_guard_huy_no_keo_subtotal_ngay',[
    'CREATE OR REPLACE FUNCTION public.update_invoice_v1(',
  ]);
  await installStatements(db,'20260930065906_invoice_rent_support_claims',[
    'DO $migration$ DECLARE f text; old regprocedure; args text; anchor text; BEGIN',
    'DO $migration$ DECLARE r record; f text; anchor text; ending text; invoice_var text; BEGIN',
  ]);
  await installStatements(db,'20261023145747_meter_capture_invoice_facts_guard',[
    'DO $$ DECLARE p record;v_definition text;v_anchor text;v_return text;BEGIN',
  ]);
  const patch = mauVaCua(electricMigration('dien_chuyen_phong')).find(v => v.ten === 'public.update_invoice_v1');
  const { sql, body } = (await db.query(`SELECT pg_get_functiondef(oid) sql,prosrc body
    FROM pg_proc WHERE oid='public.update_invoice_v1'::regproc`)).rows[0];
  const md5 = text => createHash('md5').update(text).digest('hex');
  assert.equal(md5(body),patch.md5Cu);
  let next = sql;
  for (const [a,b] of patch.cap) {
    assert.equal(next.split(a).length,2);
    next = next.replace(a,() => b);
  }
  await db.exec(next);
  assert.equal((await db.query("SELECT md5(prosrc) m FROM pg_proc WHERE oid='public.update_invoice_v1'::regproc")).rows[0].m,patch.md5Moi);
}
