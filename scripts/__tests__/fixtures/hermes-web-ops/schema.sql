-- Synthetic rows only. External CRM permissions and workflow RPCs are test doubles.
CREATE SCHEMA app_private;
CREATE SCHEMA auth;
CREATE TYPE meter_type AS ENUM ('ELECTRICITY','WATER','GAS','OTHER');
CREATE TABLE buildings(id uuid DEFAULT gen_random_uuid(),organization_id uuid,name text,code text,user_id uuid,status text DEFAULT 'ACTIVE',province text,district text,ward text,street_address text,deleted_at timestamptz,is_virtual boolean DEFAULT false,updated_at timestamptz DEFAULT now());
CREATE TABLE floors(id uuid DEFAULT gen_random_uuid(),organization_id uuid,building_id uuid,floor_number integer,name text,user_id uuid,updated_at timestamptz DEFAULT now());
CREATE TABLE rooms(id uuid DEFAULT gen_random_uuid(),organization_id uuid,building_id uuid,floor integer,name text,status text DEFAULT 'AVAILABLE',rent_price numeric,deposit_amount numeric,updated_at timestamptz DEFAULT now(),deleted_at timestamptz);
CREATE TABLE areas(id uuid DEFAULT gen_random_uuid(),organization_id uuid,user_id uuid,name text,updated_at timestamptz DEFAULT now(),deleted_at timestamptz);
CREATE TABLE area_buildings(organization_id uuid,building_id uuid,area_id uuid);
CREATE TABLE staff_assignments(area_id uuid,building_id uuid,staff_id uuid,organization_id uuid,role_id uuid,permissions jsonb);
CREATE TABLE roles(id uuid,organization_id uuid,name text,permissions jsonb,is_system boolean DEFAULT false);
CREATE TABLE authorization_scopes(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),organization_id uuid,scope_type text,area_id uuid,building_id uuid UNIQUE);
CREATE TABLE member_override_scopes(organization_id uuid,scope_id uuid REFERENCES authorization_scopes(id));
CREATE TABLE role_binding_scopes(organization_id uuid,scope_id uuid REFERENCES authorization_scopes(id));
CREATE TABLE jobs(id uuid,organization_id uuid,building_id uuid,room_id uuid,assignee_id uuid,job_type_id uuid,status text,code text,updated_at timestamptz DEFAULT now());
CREATE TABLE job_types(id uuid,organization_id uuid,photo_required boolean,steps jsonb,updated_at timestamptz DEFAULT now());
CREATE TABLE room_reservations(id uuid,organization_id uuid,building_id uuid,room_id uuid,revision bigint,status text,hold_until date,intended_move_in_on date,topup_due_on date);
CREATE TABLE room_next_claims(reservation_id uuid,room_id uuid,organization_id uuid,status text);
CREATE TABLE organization_memberships(organization_id uuid,user_id uuid,status text);
CREATE TABLE customers(id uuid,organization_id uuid,full_name text,user_id uuid,notes text,deleted_at timestamptz,updated_at timestamptz DEFAULT now());
CREATE TABLE leads(id uuid,organization_id uuid,building_id uuid,room_id uuid,customer_name text,status text,contract_id uuid,deposit_id uuid,notes text,deleted_at timestamptz,updated_at timestamptz DEFAULT now());
CREATE TABLE meters(id uuid DEFAULT gen_random_uuid(),organization_id uuid,building_id uuid,room_id uuid,code text,location_note text,deleted_at timestamptz,updated_at timestamptz DEFAULT now(),meter_type meter_type,initial_reading numeric,service_id uuid,user_id uuid);
CREATE TABLE meter_readings(meter_id uuid,deleted_at timestamptz);
CREATE TABLE services(id uuid,organization_id uuid,fee_type text,name text,code text,is_default boolean,deleted_at timestamptz);
CREATE TABLE contracts(id uuid,deleted_at timestamptz,status text,room_id uuid);
CREATE TABLE contract_customers(customer_id uuid,contract_id uuid);
CREATE TABLE notifications(id uuid,user_id uuid,organization_id uuid,status text,channel text,push_state text,created_at timestamptz DEFAULT now());
CREATE TABLE income_expenses(id uuid,organization_id uuid,building_id uuid,room_id uuid,approval_status text,type text,deleted_at timestamptz);
CREATE TABLE assets(room_id uuid,building_id uuid,deleted_at timestamptz);
CREATE TABLE vehicles(room_id uuid,building_id uuid,deleted_at timestamptz);
CREATE TABLE invoices(room_id uuid,building_id uuid);
CREATE TABLE deposits(room_id uuid);
ALTER TABLE jobs ADD COLUMN user_id uuid;
ALTER TABLE area_buildings ADD COLUMN user_id uuid;
ALTER TABLE leads ADD COLUMN user_id uuid;
ALTER TABLE services ADD COLUMN user_id uuid;
ALTER TABLE income_expenses ADD COLUMN user_id uuid;
CREATE TABLE deny(k text);
CREATE TABLE receipts(released boolean);

CREATE FUNCTION sample_id(int) RETURNS uuid LANGUAGE sql AS $$SELECT ('00000000-0000-4000-8000-'||lpad($1::text,12,'0'))::uuid$$;
CREATE FUNCTION is_super_admin() RETURNS boolean LANGUAGE sql AS $$SELECT EXISTS(SELECT 1 FROM deny WHERE k='super')$$;
CREATE FUNCTION is_admin() RETURNS boolean LANGUAGE sql AS $$SELECT EXISTS(SELECT 1 FROM deny WHERE k='admin')$$;
CREATE FUNCTION demo_user_ids() RETURNS uuid[] LANGUAGE sql AS $$SELECT ARRAY[sample_id(10)]$$;
CREATE FUNCTION demo_building_ids() RETURNS uuid[] LANGUAGE sql AS $$SELECT ARRAY(SELECT sample_id(3) FROM deny WHERE k='site')$$;
CREATE FUNCTION sandbox_org_ids() RETURNS uuid[] LANGUAGE sql AS $$SELECT ARRAY(SELECT sample_id(1) FROM deny WHERE k='sandbox')$$;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$SELECT sample_id(2)$$;
CREATE FUNCTION current_visible_owner_ids() RETURNS uuid[] LANGUAGE sql AS $$SELECT ARRAY[sample_id(2),sample_id(10)]$$;
CREATE FUNCTION my_org_ids() RETURNS uuid[] LANGUAGE sql AS $$SELECT ARRAY[sample_id(1)]$$;
CREATE FUNCTION app_private.org_active_member_v1(uuid,uuid) RETURNS boolean LANGUAGE sql AS $$SELECT true$$;
CREATE FUNCTION can_access_building(uuid) RETURNS boolean LANGUAGE sql AS $$SELECT EXISTS (SELECT 1 FROM buildings WHERE id=$1 AND organization_id=sample_id(1))$$;
CREATE FUNCTION app_private.lock_org_for_decision_v1(uuid) RETURNS void LANGUAGE sql AS $$SELECT$$;
CREATE FUNCTION app_private.authorize_tenant_action_v3(uuid,uuid,text,uuid,uuid) RETURNS TABLE(allowed boolean)
  LANGUAGE sql AS $$SELECT NOT EXISTS(SELECT 1 FROM deny WHERE k=$3)$$;
CREATE FUNCTION app_private.authorized_scope_v3(text,uuid) RETURNS TABLE(org_wide boolean)
  LANGUAGE sql AS $$SELECT NOT EXISTS(SELECT 1 FROM deny WHERE k='no_org')$$;
CREATE FUNCTION app_private.job_is_inspection_v1(uuid,uuid,uuid) RETURNS boolean LANGUAGE sql AS $$SELECT false$$;
CREATE FUNCTION app_private.authorize_room_reservation_writer_v1(uuid,uuid,text) RETURNS void LANGUAGE sql AS $$SELECT$$;
CREATE FUNCTION app_private.reservation_receipt_projection_v1(uuid) RETURNS TABLE(released boolean) LANGUAGE sql AS $$SELECT released FROM receipts$$;
CREATE FUNCTION complete_job_v1(p_job uuid,p_photos jsonb,p_note text,p_expected_updated_at timestamptz) RETURNS jsonb LANGUAGE sql AS $$
  UPDATE jobs SET status='COMPLETED' WHERE id=$1 AND updated_at=$4 RETURNING jsonb_build_object('job_id',id,'status',status)$$;
CREATE FUNCTION soft_delete_customer(uuid) RETURNS void LANGUAGE sql AS $$UPDATE customers SET deleted_at=now() WHERE id=$1$$;
CREATE FUNCTION update_room_reservation_v1(uuid,uuid,bigint,text,text,jsonb,jsonb) RETURNS jsonb LANGUAGE sql AS $$
  UPDATE room_reservations SET status=CASE WHEN $5='CANCEL' THEN 'CANCELLED' ELSE 'HOLD' END,
    revision=revision+1,hold_until=($6->>'hold_until')::date
  WHERE id=$2 AND organization_id=$1 AND revision=$3 RETURNING to_jsonb(room_reservations)$$;
CREATE FUNCTION get_lead_deposit_income_v1(uuid,uuid) RETURNS uuid LANGUAGE sql AS $$SELECT sample_id(7)$$;
CREATE FUNCTION ie_has_deposit_item(uuid) RETURNS boolean LANGUAGE sql AS $$SELECT true$$;
CREATE FUNCTION app_private.reservation_deposit_is_settled_v1(uuid) RETURNS boolean LANGUAGE sql AS $$SELECT false$$;

INSERT INTO buildings VALUES (sample_id(3),sample_id(1),'A'),(sample_id(4),sample_id(1),'B'),(sample_id(9),sample_id(1),'Empty');
INSERT INTO authorization_scopes(organization_id,scope_type,building_id) SELECT organization_id,'BUILDING',id FROM buildings;
INSERT INTO authorization_scopes(organization_id,scope_type,area_id) VALUES(sample_id(1),'AREA',sample_id(6));
INSERT INTO floors VALUES (sample_id(6),sample_id(1),sample_id(3),2,'Second');
INSERT INTO rooms VALUES (sample_id(5),sample_id(1),sample_id(3),1,'101'),(sample_id(8),sample_id(1),sample_id(3),1,'102');
INSERT INTO roles VALUES (sample_id(12),sample_id(1),'Operator','{"areas":{"create":true,"edit":true}}');
INSERT INTO staff_assignments VALUES (NULL,NULL,sample_id(2),sample_id(1),sample_id(12),NULL);
INSERT INTO areas VALUES (sample_id(6),sample_id(1),sample_id(2),'North');
INSERT INTO area_buildings VALUES (sample_id(1),sample_id(3),sample_id(6)),(sample_id(1),sample_id(4),sample_id(6));
INSERT INTO jobs VALUES (sample_id(6),sample_id(1),sample_id(3),sample_id(5),sample_id(2),sample_id(6),'IN_PROGRESS','TEST');
INSERT INTO job_types VALUES (sample_id(6),sample_id(1),false,'[]');
INSERT INTO room_reservations VALUES (sample_id(6),sample_id(1),sample_id(3),sample_id(5),1,'HOLD');
INSERT INTO room_next_claims VALUES (sample_id(6),sample_id(5),sample_id(1),'LIVE');
INSERT INTO organization_memberships VALUES
  (sample_id(1),sample_id(10),'ACTIVE'),(sample_id(4),sample_id(10),'ACTIVE'),(sample_id(1),sample_id(11),'ACTIVE');
INSERT INTO customers VALUES (sample_id(6),sample_id(1),'Customer',sample_id(10));
INSERT INTO leads VALUES (sample_id(6),sample_id(1),sample_id(3),sample_id(5),'Lead','B1_LEAD');
INSERT INTO meters VALUES (sample_id(6),sample_id(1),sample_id(3),sample_id(5),'M1');
INSERT INTO services VALUES (sample_id(6),sample_id(1),'TIEN_DIEN','Electricity','ELEC',false);
INSERT INTO notifications VALUES (sample_id(6),sample_id(2),sample_id(1),'PENDING','IN_APP','SENT'),(sample_id(7),sample_id(2),sample_id(1),'READ','IN_APP','SENT');
INSERT INTO income_expenses VALUES (sample_id(7),sample_id(1),sample_id(3),sample_id(5),'APPROVED','INCOME');
