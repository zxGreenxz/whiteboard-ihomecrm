-- Đối soát 1–1. Không sửa phiếu, bút toán, payment hay công nợ.
-- Chỉ gieo khóa mới tạo. Chạy lại không khôi phục quyền đã bị gỡ.
WITH added AS (
  INSERT INTO public.permission_definitions(key,resource,action,sensitivity,permission_domain,
    scope_kinds,is_active,scope_match_mode,requires_cashbook_possession,accepted_possession_kinds,required_dimensions)
  SELECT 'bank_reconcile.'||a,'bank_reconcile',a,'MANAGE','TENANT','{ORGANIZATION}',true,'ANY_MATCH',false,'{}','{}'
  FROM unnest(ARRAY['view','confirm']) a
  ON CONFLICT (key) DO NOTHING RETURNING key
)
INSERT INTO public.role_permissions(organization_id,role_id,permission_key,effect)
SELECT r.organization_id,r.id,a.key,'ALLOW'
FROM public.organization_roles r CROSS JOIN added a
WHERE r.system_key='TENANT_OWNER' AND r.status='ACTIVE'
ON CONFLICT (organization_id,role_id,permission_key) DO NOTHING;

CREATE TABLE IF NOT EXISTS app_private.bank_settings (
  organization_id uuid NOT NULL PRIMARY KEY REFERENCES public.organizations(id),
  enabled boolean NOT NULL DEFAULT false,
  confirm_enabled boolean NOT NULL DEFAULT false,
  ai_enabled boolean NOT NULL DEFAULT false,
  days integer NOT NULL DEFAULT 1 CHECK (days IN (0,1,3)),
  max_delta integer NOT NULL DEFAULT 0 CHECK (max_delta IN (0,1000,5000,10000)),
  daily_limit integer NOT NULL DEFAULT 0 CHECK (daily_limit>=0),
  retention_days integer NOT NULL DEFAULT 90 CHECK (retention_days>0),
  vision_model text, rank_model text, ai_actor_id uuid,
  rev bigint NOT NULL DEFAULT 1 CHECK (rev>0),
  updated_by uuid NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (enabled OR NOT (confirm_enabled OR ai_enabled)),
  CHECK (NOT ai_enabled OR (daily_limit>0 AND ai_actor_id IS NOT NULL AND vision_model IS NOT NULL AND rank_model IS NOT NULL))
);

CREATE TABLE IF NOT EXISTS app_private.bank_receivers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id),
  bank_code text NOT NULL CHECK (length(bank_code) BETWEEN 1 AND 64),
  tail4 text CHECK (tail4 ~ '^[0-9]{3,4}$'),
  account_tag bytea CHECK (octet_length(account_tag)=32),
  account_id uuid NOT NULL, salt uuid NOT NULL DEFAULT gen_random_uuid(),
  valid tstzrange NOT NULL CHECK (NOT isempty(valid) AND lower_inc(valid) AND NOT upper_inc(valid) AND isfinite(lower(valid))),
  verified_by uuid NOT NULL, verified_at timestamptz NOT NULL DEFAULT now(), rev bigint NOT NULL DEFAULT 1,
  UNIQUE (organization_id,id), UNIQUE (organization_id,id,account_id),
  FOREIGN KEY (organization_id,account_id) REFERENCES public.accounts(organization_id,id)
);
CREATE INDEX IF NOT EXISTS bank_receivers_tag ON app_private.bank_receivers(bank_code,account_tag);
CREATE INDEX IF NOT EXISTS bank_receivers_book ON app_private.bank_receivers(organization_id,account_id);

CREATE TABLE IF NOT EXISTS app_private.bank_source_mappings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id),
  source_id uuid NOT NULL REFERENCES app_private.bank_event_sources(id),
  receiver_id uuid NOT NULL, channel text NOT NULL, sender_rule text NOT NULL, single_account boolean NOT NULL,
  valid tstzrange NOT NULL CHECK (NOT isempty(valid) AND lower_inc(valid) AND NOT upper_inc(valid) AND isfinite(lower(valid))),
  verified_by uuid NOT NULL, verified_at timestamptz NOT NULL DEFAULT now(),
  rev bigint NOT NULL DEFAULT 1, revoked_at timestamptz, monitor_at timestamptz NOT NULL DEFAULT now(),
  checked_at timestamptz, seen_at timestamptz, monitored_device uuid,
  UNIQUE (organization_id,id),
  FOREIGN KEY (organization_id,receiver_id) REFERENCES app_private.bank_receivers(organization_id,id)
);
CREATE INDEX IF NOT EXISTS bank_source_mappings_source ON app_private.bank_source_mappings(source_id,channel);
CREATE INDEX IF NOT EXISTS bank_source_mappings_receiver ON app_private.bank_source_mappings(organization_id,receiver_id);

CREATE TABLE IF NOT EXISTS app_private.bank_source_gaps (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id),
  mapping_id uuid NOT NULL, start_at timestamptz NOT NULL, end_at timestamptz, reason text NOT NULL,
  recover_at timestamptz CHECK (recover_at IS NULL OR (reason='heartbeat_lost' AND end_at IS NOT NULL)),
  CHECK (end_at>start_at), UNIQUE (organization_id,mapping_id,start_at),
  FOREIGN KEY (organization_id,mapping_id) REFERENCES app_private.bank_source_mappings(organization_id,id)
);
CREATE UNIQUE INDEX IF NOT EXISTS bank_source_gaps_open ON app_private.bank_source_gaps(organization_id,mapping_id) WHERE end_at IS NULL;

CREATE TABLE IF NOT EXISTS app_private.bank_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id),
  receiver_id uuid NOT NULL, account_id uuid NOT NULL, group_id uuid NOT NULL DEFAULT gen_random_uuid(),
  direction text NOT NULL DEFAULT 'in' CHECK (direction='in'),
  amount numeric NOT NULL CHECK (amount BETWEEN 1 AND 999999999999999999 AND trunc(amount)=amount),
  bank_at timestamptz, occurred_at timestamptz NOT NULL, received_at timestamptz NOT NULL,
  effective_at timestamptz NOT NULL, effective_day date NOT NULL,
  time_basis text NOT NULL CHECK (time_basis IN ('bank','occurred')), precision_code text NOT NULL,
  payer_name text CHECK (length(payer_name) BETWEEN 1 AND 100 AND payer_name ~ '^[A-Z ]+$'),
  ref_type text, ref_code text CHECK (ref_code ~ '^[A-Za-z0-9._/-]{1,64}$'),
  room_code text CHECK (room_code ~ '^([A-Z]-?)?[0-9]{2,3}$'),
  balance_tag bytea CHECK (octet_length(balance_tag)=32),
  balance_label text, balance_scope bytea CHECK (octet_length(balance_scope)=32),
  CHECK ((balance_tag IS NULL)=(balance_label IS NULL) AND (balance_tag IS NULL)=(balance_scope IS NULL)),
  dup_state text NOT NULL DEFAULT 'single' CHECK (dup_state IN ('single','merged','suspect','conflict')),
  state text NOT NULL DEFAULT 'active' CHECK (state IN ('active','held','retired')),
  rev bigint NOT NULL DEFAULT 1 CHECK (rev>0),
  CHECK ((ref_code IS NULL)=(ref_type IS NULL)),
  CHECK ((time_basis='bank')=(bank_at IS NOT NULL) AND isfinite(effective_at)
    AND effective_at=coalesce(bank_at,occurred_at) AND effective_day=(effective_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date),
  UNIQUE (organization_id,id), UNIQUE (organization_id,id,group_id,account_id),
  FOREIGN KEY (organization_id,receiver_id,account_id) REFERENCES app_private.bank_receivers(organization_id,id,account_id)
);
CREATE INDEX IF NOT EXISTS bank_tx_book ON app_private.bank_transactions(organization_id,account_id,effective_day,amount);
CREATE INDEX IF NOT EXISTS bank_tx_time ON app_private.bank_transactions(organization_id,receiver_id,amount,effective_at);
CREATE INDEX IF NOT EXISTS bank_tx_ref ON app_private.bank_transactions(organization_id,receiver_id,ref_type,ref_code);
CREATE INDEX IF NOT EXISTS bank_tx_group ON app_private.bank_transactions(organization_id,group_id);

-- Hàng đợi toàn cục: chỉ biết công ty khi xác minh xong ánh xạ.
CREATE TABLE IF NOT EXISTS app_private.bank_transaction_events (
  event_id uuid PRIMARY KEY REFERENCES app_private.bank_inbound_events(id),
  source_id uuid NOT NULL REFERENCES app_private.bank_event_sources(id),
  bank_code text, tail4 text CHECK (tail4 ~ '^[0-9]{3,4}$'), account_tag bytea CHECK (octet_length(account_tag)=32),
  channel text NOT NULL, sender_rule text, direction text CHECK (direction IN ('in','out')),
  amount numeric CHECK (amount BETWEEN 1 AND 999999999999999999 AND trunc(amount)=amount), effective_day date,
  mapping_id uuid REFERENCES app_private.bank_source_mappings(id), map_rev bigint,
  tx_id uuid UNIQUE REFERENCES app_private.bank_transactions(id), parser_rev bigint NOT NULL,
  batch_id uuid, paused boolean NOT NULL DEFAULT false,
  state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','running','done','ignored','unmapped','failed','obsolete','unknown')),
  reason text, attempts integer NOT NULL DEFAULT 0 CHECK (attempts>=0), next_at timestamptz NOT NULL DEFAULT now(),
  scheduled boolean NOT NULL DEFAULT false,
  ticket uuid UNIQUE, ticket_until timestamptz, lease uuid UNIQUE, lease_until timestamptz,
  CHECK ((ticket IS NULL)=(ticket_until IS NULL) AND (lease IS NULL)=(lease_until IS NULL)),
  CHECK (state<>'done' OR tx_id IS NOT NULL),
  CHECK (direction IS DISTINCT FROM 'in' OR (amount IS NOT NULL AND effective_day IS NOT NULL)),
  CHECK (tx_id IS NULL OR (mapping_id IS NOT NULL AND map_rev IS NOT NULL AND direction IS NOT DISTINCT FROM 'in'
    AND amount IS NOT NULL AND effective_day IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS bank_events_observation ON app_private.bank_transaction_events(source_id,effective_day,amount);
CREATE INDEX IF NOT EXISTS bank_events_batch ON app_private.bank_transaction_events(batch_id,state);
CREATE INDEX IF NOT EXISTS bank_events_next ON app_private.bank_transaction_events(next_at) WHERE state='queued';
CREATE INDEX IF NOT EXISTS bank_events_ticket ON app_private.bank_transaction_events(ticket_until) WHERE ticket IS NOT NULL;
CREATE INDEX IF NOT EXISTS bank_events_lease ON app_private.bank_transaction_events(lease_until) WHERE state='running';

CREATE TABLE IF NOT EXISTS app_private.bank_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id),
  tx_id uuid NOT NULL, group_id uuid NOT NULL, voucher_id uuid NOT NULL,
  tender_id uuid, payment_id uuid, account_id uuid NOT NULL, snapshot jsonb NOT NULL,
  confirmed_by uuid NOT NULL, confirmed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  request_id uuid NOT NULL, input_hash bytea NOT NULL CHECK (octet_length(input_hash)=32),
  rev bigint NOT NULL DEFAULT 1, closed_at timestamptz, closed_by uuid, close_reason text, unlink_request_id uuid,
  payer_name text, payer_source text, contract_id uuid, customer_id uuid, room_id uuid, forgotten_at timestamptz, forgotten_by uuid,
  UNIQUE (organization_id,request_id), UNIQUE (organization_id,unlink_request_id),
  FOREIGN KEY (organization_id,tx_id) REFERENCES app_private.bank_transactions(organization_id,id),
  CHECK (snapshot ?& ARRAY['voucher','tx'] AND (snapshot->'voucher') ?& ARRAY['id','book','org','building','day','amount','posting','generation','method','revision']
    AND (snapshot->'tx') ?& ARRAY['id','receiver','mapping','group','amount','at']),
  CHECK ((snapshot->'voucher' @> jsonb_build_object('id',voucher_id,'org',organization_id,'book',account_id)
      AND snapshot->'tx' @> jsonb_build_object('id',tx_id,'group',group_id,'book',account_id)) IS TRUE),
  CHECK ((closed_at IS NULL)=(close_reason IS NULL) AND (closed_at IS NOT NULL OR closed_by IS NULL)),
  CHECK (closed_at IS NULL OR close_reason='expired' OR (closed_by IS NOT NULL AND unlink_request_id IS NOT NULL)),
  CHECK ((forgotten_at IS NULL)=(forgotten_by IS NULL) AND (forgotten_at IS NULL OR payer_name IS NULL)),
  CHECK (payer_name IS NULL OR (payer_source IS NOT NULL AND contract_id IS NOT NULL AND room_id IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS bank_open_tx ON app_private.bank_links(organization_id,tx_id) WHERE closed_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS bank_open_group ON app_private.bank_links(organization_id,group_id) WHERE closed_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS bank_open_voucher ON app_private.bank_links(organization_id,voucher_id) WHERE closed_at IS NULL;
CREATE INDEX IF NOT EXISTS bank_payers ON app_private.bank_links(organization_id,account_id,payer_name,contract_id);

CREATE TABLE IF NOT EXISTS app_private.bank_probes (
  organization_id uuid NOT NULL REFERENCES public.organizations(id),
  actor_id uuid NOT NULL, invoice_id uuid NOT NULL,
  amount numeric NOT NULL CHECK (amount BETWEEN 1 AND 999999999999999999 AND trunc(amount)=amount),
  seen_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- Chỉ đếm tạm sau kiểm RLS. FK vào hóa đơn sẽ tranh khóa với V5 khi dò lần đầu.
  PRIMARY KEY (organization_id,actor_id,invoice_id,amount)
);
CREATE INDEX IF NOT EXISTS bank_probes_recent ON app_private.bank_probes(organization_id,actor_id,seen_at);

CREATE TABLE IF NOT EXISTS app_private.bank_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id),
  actor_id uuid, action text NOT NULL, target_id uuid NOT NULL, request_id uuid,
  input_hash bytea CHECK (octet_length(input_hash)=32), reason text, before_rev bigint, after_rev bigint,
  meta jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (organization_id,action,request_id)
);

CREATE OR REPLACE FUNCTION app_private.bank_rec_guard_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  IF TG_TABLE_NAME='bank_transaction_events' THEN
    IF NOT EXISTS (SELECT FROM app_private.bank_inbound_events e WHERE e.id=NEW.event_id AND e.source_id=NEW.source_id)
      OR (NEW.tx_id IS NOT NULL AND NOT EXISTS (
        SELECT FROM app_private.bank_transactions t JOIN app_private.bank_source_mappings m
          ON m.organization_id=t.organization_id AND m.receiver_id=t.receiver_id
        WHERE t.id=NEW.tx_id AND m.id=NEW.mapping_id AND m.source_id=NEW.source_id AND m.channel=NEW.channel
          AND NEW.amount=t.amount AND NEW.effective_day=t.effective_day)) THEN
      RAISE check_violation;
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.organization_id IS NULL OR (TG_OP='UPDATE' AND NEW.organization_id<>OLD.organization_id)
    OR (TG_TABLE_NAME='bank_audit' AND TG_OP<>'INSERT') THEN RAISE check_violation; END IF;
  IF TG_TABLE_NAME='bank_links' THEN
    IF NEW.closed_at IS NULL AND NOT EXISTS (SELECT FROM app_private.bank_transactions t WHERE t.id=NEW.tx_id
      AND t.organization_id=NEW.organization_id AND t.account_id=NEW.account_id AND t.group_id=NEW.group_id) THEN
      RAISE check_violation;
    END IF;
  ELSIF TG_TABLE_NAME='bank_source_mappings' THEN
    IF NOT EXISTS (SELECT FROM app_private.bank_receivers r WHERE r.id=NEW.receiver_id
        AND r.organization_id=NEW.organization_id AND r.valid @> NEW.valid) THEN RAISE check_violation; END IF;
  ELSIF TG_TABLE_NAME='bank_transactions' THEN
    IF EXISTS (SELECT FROM app_private.bank_transactions t WHERE t.group_id=NEW.group_id
      AND t.organization_id=NEW.organization_id AND t.id<>NEW.id
      AND (t.receiver_id,t.amount,t.account_id)<>(NEW.receiver_id,NEW.amount,NEW.account_id))
      OR EXISTS (SELECT FROM app_private.bank_links l WHERE l.organization_id=NEW.organization_id AND l.tx_id=NEW.id
        AND l.closed_at IS NULL AND (l.group_id,l.account_id)<>(NEW.group_id,NEW.account_id)) THEN RAISE check_violation; END IF;
  END IF;
  RETURN NEW;
END
$fn$;

DO $isolate$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['bank_settings','bank_receivers','bank_source_mappings','bank_source_gaps',
    'bank_transactions','bank_transaction_events','bank_links','bank_probes','bank_audit'] LOOP
    EXECUTE format('ALTER TABLE app_private.%I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('REVOKE ALL ON app_private.%I FROM PUBLIC,anon,authenticated,service_role',t);
    EXECUTE format('CREATE OR REPLACE TRIGGER a00_bank_guard BEFORE INSERT OR UPDATE %s ON app_private.%I
      FOR EACH ROW EXECUTE FUNCTION app_private.bank_rec_guard_v1()',CASE WHEN t='bank_audit' THEN 'OR DELETE' ELSE '' END,t);
    CONTINUE WHEN t='bank_transaction_events';
    EXECUTE format('CREATE OR REPLACE TRIGGER autofill_org_strict BEFORE INSERT OR UPDATE ON app_private.%I
      FOR EACH ROW EXECUTE FUNCTION app_private.autofill_org_strict()',t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON app_private.%I',t||'_hide_sandbox_admin',t);
    EXECUTE format('CREATE POLICY %I ON app_private.%I AS RESTRICTIVE FOR ALL TO authenticated
      USING (NOT coalesce(public.is_super_admin() AND organization_id=ANY(public.sandbox_org_ids()),false))',
      t||'_hide_sandbox_admin',t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON app_private.%I',t||'_hide_demo_admin',t);
    EXECUTE format('CREATE POLICY %I ON app_private.%I AS RESTRICTIVE FOR ALL TO authenticated
      USING (NOT coalesce((public.is_admin() OR public.is_super_admin()) AND organization_id IN
        (SELECT id FROM public.organizations WHERE is_demo),false))',t||'_hide_demo_admin',t);
  END LOOP;
END
$isolate$;

-- Các hàm đọc lặp lại trong cùng một lần ghép dùng kế hoạch tham số hóa.
-- PostgreSQL chỉ dùng lại kế hoạch, vẫn đọc dữ liệu và quyền ở snapshot của từng lệnh.
CREATE OR REPLACE FUNCTION app_private.bank_rec_member_v1(o uuid)
RETURNS uuid LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp SET plan_cache_mode=force_generic_plan AS $fn$
BEGIN
  RETURN (SELECT m.id FROM public.organization_memberships m JOIN public.organizations g ON g.id=m.organization_id
  WHERE m.organization_id=o AND o=ANY(public.my_org_ids()) AND m.user_id=auth.uid()
    AND g.status='ACTIVE' AND m.status='ACTIVE' AND coalesce(m.valid_from,'-infinity')<=now()
    AND (m.valid_to IS NULL OR m.valid_to>now())
    AND NOT coalesce(public.is_super_admin() AND o=ANY(public.sandbox_org_ids()),false)
    AND NOT coalesce((public.is_admin() OR public.is_super_admin()) AND g.is_demo,false));
END
$fn$;

-- Tên vai tự đặt không chứng minh quyền chủ công ty.
CREATE OR REPLACE FUNCTION app_private.bank_rec_owner_v1(o uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp SET plan_cache_mode=force_generic_plan AS $fn$
BEGIN
  RETURN (SELECT app_private.ie_actor_is_company_owner_v1(o,auth.uid()) AND EXISTS (
    SELECT FROM public.role_bindings rb JOIN public.organization_roles r ON r.id=rb.role_id AND r.organization_id=o
    WHERE rb.organization_id=o AND rb.membership_id=app_private.bank_rec_member_v1(o)
      AND r.status='ACTIVE' AND r.system_key='TENANT_OWNER' AND coalesce(rb.valid_from,'-infinity')<=now()
      AND (rb.valid_to IS NULL OR rb.valid_to>now())));
END
$fn$;
ALTER FUNCTION app_private.bank_rec_owner_v1(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.bank_rec_owner_v1(uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION app_private.bank_rec_can_v1(o uuid,k text,b uuid,a uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp SET plan_cache_mode=force_generic_plan AS $fn$
BEGIN
  -- can_v3 chỉ xét DENY qua vai khi valid_to IS NULL.
  RETURN (SELECT app_private.can_v3(k,b,a) AND NOT EXISTS (
    SELECT FROM public.role_bindings rb
    JOIN public.role_permissions rp ON rp.role_id=rb.role_id AND rp.organization_id=rb.organization_id
    JOIN public.role_binding_scopes rs ON rs.role_binding_id=rb.id
    JOIN public.authorization_scopes s ON s.id=rs.scope_id
    WHERE rb.organization_id=o AND rb.membership_id=app_private.bank_rec_member_v1(o)
      AND rp.permission_key=k AND rp.effect='DENY' AND rb.valid_to>now() AND coalesce(rb.valid_from,'-infinity')<=now()
      AND app_private.scope_covers_v3(s.scope_type,s.building_id,s.cashbook_id,s.area_id,o,b,a)));
END
$fn$;

-- Cùng vai và RLS với ie_supplement_can_read_v1. Đọc cả tập một lần để xét cả đối thủ ngoài trang.
CREATE OR REPLACE FUNCTION app_private.bank_rec_visible_v1(o uuid,ids uuid[],read_books boolean)
RETURNS SETOF uuid LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path=pg_catalog,pg_temp SET row_security=on SET plan_cache_mode=force_generic_plan AS $fn$
BEGIN
  RETURN QUERY
  SELECT v.id FROM public.income_expenses v WHERE NOT read_books AND auth.uid() IS NOT NULL
    AND v.organization_id=o AND v.id=ANY(ids) AND v.type='INCOME'
  UNION ALL SELECT a.id FROM public.accounts a WHERE read_books AND auth.uid() IS NOT NULL
    AND a.organization_id=o AND a.id=ANY(ids);
END
$fn$;
DO $reader$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='ie_detail_reader' AND NOT rolcanlogin AND NOT rolbypassrls AND NOT rolsuper)
    OR has_schema_privilege('ie_detail_reader','app_private','CREATE') THEN RAISE EXCEPTION 'Unexpected receipt reader'; END IF;
  GRANT CREATE ON SCHEMA app_private TO ie_detail_reader;
  ALTER FUNCTION app_private.bank_rec_visible_v1(uuid,uuid[],boolean) OWNER TO ie_detail_reader;
  REVOKE CREATE ON SCHEMA app_private FROM ie_detail_reader;
END
$reader$;
REVOKE ALL ON FUNCTION app_private.bank_rec_visible_v1(uuid,uuid[],boolean) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION app_private.bank_rec_access_v1(o uuid,b uuid,a uuid,mode text)
RETURNS boolean LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp SET plan_cache_mode=force_generic_plan AS $fn$
BEGIN
  RETURN (SELECT EXISTS (
    SELECT FROM public.accounts ac JOIN public.buildings bl ON bl.id=b AND bl.organization_id=ac.organization_id
    CROSS JOIN (SELECT app_private.bank_rec_member_v1(o) AS id) m
    WHERE ac.organization_id=o AND ac.id=a AND NOT ac.is_virtual AND ac.deleted_at IS NULL
      AND m.id IS NOT NULL AND public.can_access_building(b)
      AND ac.id IN (SELECT app_private.bank_rec_visible_v1(o,ARRAY[a],true))
      AND (app_private.ie_has_cashbook_possession_v1(o,a,m.id)
        OR (mode IN ('view','confirm') AND app_private.bank_rec_owner_v1(o)))
      AND CASE WHEN mode IN ('TK','TT') THEN
        ac.stopped_at IS NULL AND bl.deleted_at IS NULL
        AND app_private.bank_rec_can_v1(o,'thu_tien.collect',b,NULL)
        AND app_private.bank_rec_can_v1(o,'thu_tien.collect',b,a)
        AND app_private.receiving_cashbook_allowed_v1(o,b,mode,m.id,a)
      ELSE mode IN ('view','confirm') AND app_private.bank_rec_can_v1(o,'bank_reconcile.view',b,a)
        AND (mode='view' OR app_private.bank_rec_can_v1(o,'bank_reconcile.confirm',b,a))
      END));
END
$fn$;

CREATE OR REPLACE FUNCTION app_private.bank_rec_name_v1(s text)
RETURNS text LANGUAGE sql STABLE STRICT SET search_path=pg_catalog,pg_temp AS $fn$
  WITH normalized AS (
    SELECT trim(regexp_replace(upper(translate(public.nrm_vn(s),'Đđ','DD')),'[[:space:]]+',' ','g')) AS value,
      -- TIEN PHONG cũng là tên người. Chỉ bỏ khi đi cùng động từ hoặc kỳ thu.
      '(CHUYEN (TIEN|KHOAN)|CK|THANH TOAN|((DONG|TRA|NOP|GUI|TT|THANH TOAN) TIEN PHONG( (THANG ?)?[0-9]+)?|TIEN PHONG (THANG( ?[0-9]+)?|[0-9]+)))' AS phrase
  ), cleaned AS (
    SELECT trim(regexp_replace(value,'^('||phrase||'( |$))+|((^| )'||phrase||')+$','', 'g')) AS name
    FROM normalized
  )
  SELECT name FROM cleaned WHERE length(name)<=100 AND name ~ '^[A-Z]{2,}( [A-Z]+){1,6}$'
    AND name !~ '\m(IGNORE|PROMPT|SELECT|INSTRUCTIONS?|SYSTEM|TRANSFER|BANK|DELETE|DROP|UPDATE|INSERT|OTP)\M'
    AND name <> 'KHACH HANG'
$fn$;

-- Tên trong nội dung chuyển khoản phải qua bộ lọc riêng, chặt hơn tên khách trong CRM.
CREATE OR REPLACE FUNCTION app_private.bank_rec_payer_v1(s text)
RETURNS text LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $fn$
  WITH normalized AS (
    SELECT trim(regexp_replace(upper(translate(public.nrm_vn(s),'Đđ','DD')),'[[:space:]]+',' ','g')) AS v
  ), parsed AS (
    SELECT regexp_replace(regexp_replace(v,'^(?:(?:(?:MBVCB|IBFT|FT|CT DEN)[ .:_/-]*\d+|\d+IBT[A-Z0-9]+|\d+)[ .:_/-]+)+',''),
      '[ :-]+(?:P\d{2,3}|(?:DA )?(?:CK|CHUYEN|THANH TOAN|NOP PHI|(?:TRA|NOP|DONG|GUI|TT)[ :-]+(?:TIEN|PHONG|COC|THANG|HOA DON|DIEN|NUOC|SO|P?\d+)))\M.*$','') AS name FROM normalized
    WHERE v !~ '\m(?:IGNORE|PROMPT|SYSTEM|INSTRUCTIONS?|ASSISTANT|SELECT|DELETE|DROP|UPDATE|INSERT|OTP|BO QUA|LENH AI)\M'
  )
  SELECT name FROM parsed WHERE length(name)<=100 AND name ~ '^[A-Z]{2,}( [A-Z]+){1,6}$'
    AND name !~ ' (?:THI|VAN)$'
    AND name !~ '^(?:DONG (?:TIEN|PHONG|COC|THANG|HOA DON|DIEN|NUOC|SO)|TRA|NOP|GUI|CHUYEN|CK|TT|THANH TOAN)\M'
    AND name !~ '\m(?:CUA HANG|SHOP|STORE|BANK|NGAN HANG|VIETCOMBANK|VCB|CONG TY|CTY|TNHH|DOANH NGHIEP|CO PHAN|DICH VU|NHA HANG|KHACH SAN|SIEU THI|QUAN AN|NGUOI THU|CHU NHA|KHACH HANG|NGUOI NHAN|THU HUONG|CHUYEN|GIAO DICH|NOI DUNG|THANG|CHO|TIEN THUE|DIEN NUOC|NAPAS|TRANSFER)\M'
    AND (name ~ '^(?:NGUYEN|TRAN|LE|PHAM|HOANG|HUYNH|PHAN|VU|VO|DANG|BUI|DO|HO|NGO|DUONG|LY|DINH|TRINH|MAI|TRUONG|CAO|LAM|LUU|LUONG|DOAN|DIEP|HA|TANG|THAI|TONG|PHUNG|CHAU|TA|LA|QUACH|TO|DAO|BACH|KIEU|TON|DONG|TRIEU|KHONG|VUONG|THACH|DAM|LAC|GIANG|KHUAT|HUA|LI|CHU|VAN|THIEU) '
      OR name ~ '^(?:MINH|BAO|ANH|THU|THUY|NGOC|KIM|GIA|THANH|QUOC|TUAN|NHU|HAI|HONG|NHAT|KHANH|DUC|QUANG|PHUONG|TRUC|THIEN|MY|YEN|XUAN) (?:AN|ANH|BAO|BINH|CHAU|CHI|DUNG|DUC|HA|HAI|HAN|HANG|HANH|HIEU|HOA|HOANG|HUY|HUONG|HUNG|KHANG|KHOA|LAN|LINH|LONG|MAI|MINH|NAM|NGA|NGOC|NHI|NHUNG|PHONG|PHUC|PHUONG|QUAN|QUYNH|SON|TAM|THAO|THU|THUY|TIEN|TRANG|TRINH|TU|TUAN|VY|Y)$')
$fn$;

CREATE OR REPLACE FUNCTION app_private.bank_rec_tail_v1(a text,b text)
RETURNS boolean LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $fn$
  SELECT right(a,least(length(a),length(b)))=right(b,least(length(a),length(b)))
$fn$;

-- Cùng tập với phieu_chuyen_so_v1, kể cả khi gọi từ worker không có auth.uid().
CREATE OR REPLACE FUNCTION app_private.bank_rec_excluded_v1(o uuid)
RETURNS SETOF uuid LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp SET plan_cache_mode=force_generic_plan AS $fn$
BEGIN
  RETURN QUERY
  WITH internal_type AS MATERIALIZED (
    SELECT t.id FROM public.income_expense_types t LEFT JOIN public.income_expense_types g ON g.id=t.merged_into_id
    WHERE 'noi_bo' IN (t.rule_key,g.rule_key)
      OR public.nrm_vn(t.name) IN ('ban giao tien mat','nhan ban giao tien mat','chuyen tien noi bo','nhan tien noi bo')
      OR public.nrm_vn(g.name) IN ('ban giao tien mat','nhan ban giao tien mat','chuyen tien noi bo','nhan tien noi bo')
  ), excluded AS MATERIALIZED (
    SELECT d.reversal_of_income_expense_id AS id FROM public.income_expenses d
      WHERE d.organization_id=o AND d.reversal_of_income_expense_id IS NOT NULL AND d.posting_status='POSTED'
    UNION SELECT i.income_expense_id FROM public.income_expense_items i
      JOIN public.income_expenses v ON v.id=i.income_expense_id AND v.organization_id=o
      WHERE i.income_expense_type_id IN (SELECT it.id FROM internal_type it)
    UNION SELECT v.id FROM public.income_expenses v WHERE v.organization_id=o AND
      (v.handover_transfer_id IS NOT NULL OR v.reversal_of_income_expense_id IS NOT NULL
        OR v.system_source IN ('handover.transfer','cashbook.transfer','cashbook.closing.diff'))
  )
  SELECT id FROM excluded;
END
$fn$;
ALTER FUNCTION app_private.bank_rec_excluded_v1(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.bank_rec_excluded_v1(uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION app_private.bank_rec_receipts_v1(o uuid,books uuid[],lo date,hi date,only_ids uuid[] DEFAULT NULL,amounts numeric[] DEFAULT NULL)
RETURNS TABLE(id uuid,book uuid,building uuid,day date,amount numeric,kind text,eligibility text,snapshot jsonb)
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp SET plan_cache_mode=force_generic_plan AS $fn$
BEGIN
  RETURN QUERY
  -- Cắt theo khóa phiếu trước các JOIN. Không để điều kiện tùy chọn làm mất chỉ mục id.
  WITH selected AS MATERIALIZED (
    SELECT v.id,v.account_id,v.building_id,v.payment_collection_id,v.payment_id,v.invoice_id,v.voucher_date,v.total_amount,
      v.approval_status,v.posting_status,v.active_posting_id_v2,v.system_source,v.change_amount,v.contract_id,
      v.room_id,v.organization_id,v.type,v.deleted_at,v.reversed_by_posting_id,v.attachments
    FROM public.income_expenses v
    WHERE only_ids IS NOT NULL AND v.organization_id=o AND v.id=ANY(only_ids)
    UNION ALL
    SELECT v.id,v.account_id,v.building_id,v.payment_collection_id,v.payment_id,v.invoice_id,v.voucher_date,v.total_amount,
      v.approval_status,v.posting_status,v.active_posting_id_v2,v.system_source,v.change_amount,v.contract_id,
      v.room_id,v.organization_id,v.type,v.deleted_at,v.reversed_by_posting_id,v.attachments
    FROM public.income_expenses v
    WHERE only_ids IS NULL AND v.organization_id=o AND v.type='INCOME' AND v.deleted_at IS NULL
      AND (books IS NULL OR v.account_id=ANY(books))
      -- Cả phiếu sai tiền so với tender/payment vẫn là đối thủ cần xét.
      AND (amounts IS NULL OR v.total_amount=ANY(amounts)
        OR v.id IN (SELECT t.voucher_id FROM public.invoice_payment_tenders t
          WHERE t.organization_id=o AND t.gross_amount=ANY(amounts))
        OR v.payment_id IN (SELECT p.id FROM public.payments p
          WHERE p.organization_id=o AND p.received_amount=ANY(amounts)))
  ), base AS (
    SELECT v.*,t.id AS tender,c.id AS batch,p.id AS pay,
      coalesce(c.collection_date,p.payment_date,v.voucher_date) AS paid_day,
      coalesce(t.gross_amount,p.received_amount,v.total_amount) AS received,
      coalesce(t.payment_method::text,p.payment_method::text,'manual') AS method,
      c.receipt_image_url AS batch_image,p.receipt_image_url AS pay_image,
      po.posting_generation,
      v.approval_status='APPROVED' AND v.posting_status='POSTED' AND po.id IS NOT NULL
        AND po.account_id=v.account_id AND po.direction='INCOME' AND po.event_kind='POSTING'
        AND po.gross_amount=v.total_amount AND v.total_amount>0 AND trunc(v.total_amount)=v.total_amount
        AND po.id NOT IN (SELECT rv.reversal_of_id FROM public.income_expense_postings rv
          WHERE rv.organization_id=o AND rv.reversal_of_id IS NOT NULL)
      AND CASE
        WHEN v.payment_collection_id IS NOT NULL OR t.id IS NOT NULL OR v.system_source='invoice.collection.v5'
          OR p.tender_id IS NOT NULL OR p.collection_id IS NOT NULL THEN
          t.id IS NOT NULL AND c.id IS NOT NULL AND t.collection_id=c.id AND t.account_id=v.account_id
          AND c.invoice_id=v.invoice_id AND inv.id IS NOT NULL AND c.status='ACTIVE'
          AND t.payment_method::text IN ('TK','TT') AND t.gross_amount=t.retained_amount
          AND t.retained_amount=v.total_amount AND t.change_amount=0 AND v.change_amount=0
          AND c.contract_id IS NOT DISTINCT FROM v.contract_id AND inv.contract_id IS NOT DISTINCT FROM v.contract_id
          AND inv.room_id IS NOT DISTINCT FROM v.room_id
          AND (c.receipt_image_url IS NULL OR NOT EXISTS (SELECT FROM public.invoice_payment_tenders shared
            WHERE shared.organization_id=o AND shared.collection_id=c.id AND shared.id<>t.id AND shared.payment_method::text IN ('TK','TT')))
          AND t.payment_id IS NOT DISTINCT FROM v.payment_id
          AND CASE WHEN v.payment_id IS NOT NULL THEN
            p.id IS NOT NULL AND p.tender_id=t.id AND p.collection_id=c.id AND p.invoice_id=c.invoice_id
            AND p.payment_method=t.payment_method AND p.payment_date=c.collection_date
            AND p.received_amount=t.gross_amount AND p.amount=t.applied_amount AND t.applied_amount>0
          ELSE t.applied_amount=0 AND t.credit_amount=t.retained_amount AND h.id IS NOT NULL AND c.contract_id=h.id
            AND NOT EXISTS (SELECT FROM public.payments px WHERE px.organization_id=o AND px.tender_id=t.id)
            AND (SELECT sum(al.amount)=t.credit_amount AND bool_and(al.accounting_class='CUSTOMER_CREDIT'
                    AND al.collection_id=c.id AND al.voucher_id=v.id)
                 FROM public.invoice_payment_allocations al WHERE al.organization_id=o AND al.tender_id=t.id)
          END
        WHEN v.payment_id IS NOT NULL THEN
          p.id IS NOT NULL AND inv.id IS NOT NULL AND p.invoice_id=v.invoice_id AND p.payment_method::text IN ('TK','TT')
          AND p.received_amount=v.total_amount AND NOT EXISTS (SELECT FROM public.income_expenses alt
            WHERE alt.organization_id=o AND alt.payment_id=p.id AND alt.id<>v.id)
        ELSE v.invoice_id IS NULL AND (v.system_source IS NULL OR v.system_source='contract.create.v2')
      END AS ready
    FROM selected v
    JOIN public.accounts a ON a.id=v.account_id AND a.organization_id=o AND NOT a.is_virtual AND a.deleted_at IS NULL
    JOIN public.buildings b ON b.id=v.building_id AND b.organization_id=o
    LEFT JOIN public.income_expense_postings po ON po.id=v.active_posting_id_v2 AND po.organization_id=o AND po.voucher_id=v.id
    LEFT JOIN public.invoice_payment_tenders t ON t.voucher_id=v.id AND t.organization_id=o
    LEFT JOIN public.invoice_payment_collections c ON c.id=v.payment_collection_id AND c.organization_id=o
    LEFT JOIN public.payments p ON p.id=v.payment_id AND p.organization_id=o
    LEFT JOIN public.invoices inv ON inv.id=v.invoice_id AND inv.organization_id=o AND inv.building_id=v.building_id
    LEFT JOIN public.contracts h ON h.id=v.contract_id AND h.organization_id=o AND h.room_id=v.room_id
    WHERE v.organization_id=o AND (books IS NULL OR v.account_id=ANY(books))
      AND v.type='INCOME' AND v.deleted_at IS NULL AND v.approval_status<>'CANCELLED'
      AND v.posting_status IS DISTINCT FROM 'REVERSED' AND (v.reversed_by_posting_id IS NULL OR v.active_posting_id_v2 IS NOT NULL)
      AND p.reversed_at IS NULL AND c.reversed_at IS NULL AND c.status IS DISTINCT FROM 'REVERSED'
      AND v.id NOT IN (SELECT app_private.bank_rec_excluded_v1(o))
      AND coalesce(c.collection_date,p.payment_date,v.voucher_date) BETWEEN lo AND hi
      AND (amounts IS NULL OR coalesce(t.gross_amount,p.received_amount,v.total_amount)=ANY(amounts))
  )
  SELECT v.id,v.account_id,v.building_id,v.paid_day,v.received,v.method,
    CASE WHEN v.method IN ('TM','CT') THEN 'not_applicable'
         WHEN v.ready THEN 'eligible' ELSE 'review' END,
    jsonb_build_object('id',v.id,'org',o,'book',v.account_id,'building',v.building_id,
      'tender',v.tender,'payment',v.payment_id,'collection',v.payment_collection_id,'invoice',v.invoice_id,
      'posting',v.active_posting_id_v2,'generation',v.posting_generation,'method',v.method,
      'day',v.paid_day,'voucherDay',v.voucher_date,'amount',trunc(v.received)::text,
      'contract',v.contract_id,'room',v.room_id,
      'revision',coalesce((SELECT max(r.revision_no) FROM public.income_expense_revisions r
        WHERE r.organization_id=o AND r.income_expense_id=v.id AND (r.kind='COLLECTION_METHOD' OR
          r.changed_fields && ARRAY['account_id','items','total_amount','posted_on','voucher_date','building_id','room_id','contract_id'])),0),
      'image',CASE WHEN v.batch_image IS NOT NULL OR v.pay_image IS NOT NULL OR v.attachments<>'[]' OR extra.images IS NOT NULL
          THEN encode(sha256(convert_to(jsonb_build_array(v.batch_image,v.pay_image,v.attachments,extra.images)::text,'UTF8')),'hex') END)
  FROM base v LEFT JOIN LATERAL (
    SELECT jsonb_agg(s.attachments ORDER BY s.id) AS images FROM public.income_expense_supplements s
    WHERE s.organization_id=o AND s.income_expense_id=v.id AND s.attachments<>'[]'
  ) extra ON true;
END
$fn$;

CREATE OR REPLACE FUNCTION app_private.bank_rec_buildings_v1(o uuid,a uuid)
RETURNS SETOF uuid LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $fn$
  SELECT b.id FROM public.buildings b WHERE b.organization_id=o AND a IN (b.default_account_id_tk,b.default_account_id_tt)
  UNION SELECT r.building_id FROM app_private.building_receiving_cashbooks r
    WHERE r.organization_id=o AND r.account_id=a AND r.payment_method IN ('TK','TT')
  -- Chỉ cần tập tòa của người gọi. Không dựng ảnh chụp hay tính phân bổ cho toàn lịch sử.
  UNION SELECT v.building_id FROM public.income_expenses v
    JOIN public.buildings b ON b.id=v.building_id AND b.organization_id=o
    LEFT JOIN public.invoice_payment_tenders t ON t.voucher_id=v.id AND t.organization_id=o
    LEFT JOIN public.payments p ON p.id=v.payment_id AND p.organization_id=o
    LEFT JOIN public.invoice_payment_collections c ON c.id=v.payment_collection_id AND c.organization_id=o
    WHERE v.organization_id=o AND v.account_id=a AND v.type='INCOME' AND v.deleted_at IS NULL
      AND v.approval_status<>'CANCELLED' AND v.posting_status IS DISTINCT FROM 'REVERSED'
      AND (v.reversed_by_posting_id IS NULL OR v.active_posting_id_v2 IS NOT NULL)
      AND p.reversed_at IS NULL AND c.reversed_at IS NULL AND c.status IS DISTINCT FROM 'REVERSED'
      AND coalesce(t.payment_method::text,p.payment_method::text,'manual') NOT IN ('TM','CT')
      AND v.id NOT IN (SELECT app_private.bank_rec_excluded_v1(o))
  UNION SELECT (l.snapshot->'voucher'->>'building')::uuid FROM app_private.bank_links l
    WHERE l.organization_id=o AND l.account_id=a AND l.closed_at IS NULL
$fn$;

CREATE OR REPLACE FUNCTION app_private.bank_rec_tx_v1(o uuid,books uuid[],only_ids uuid[] DEFAULT NULL)
RETURNS TABLE(id uuid,book uuid,gid uuid,day date,at_time timestamptz,amount numeric,payer text,
              conflict boolean,bank_time boolean,snapshot jsonb)
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp SET timezone='UTC' SET plan_cache_mode=force_generic_plan AS $fn$
BEGIN
  RETURN QUERY
  SELECT t.id,t.account_id,t.group_id,t.effective_day,t.effective_at,t.amount,
    app_private.bank_rec_name_v1(t.payer_name),t.dup_state='conflict',t.bank_at IS NOT NULL,
    jsonb_build_object('id',t.id,'receiver',r.id,'mapping',m.id,'group',t.group_id,'book',t.account_id,
      'amount',trunc(t.amount)::text,'at',t.effective_at,'basis',t.time_basis,'precision',t.precision_code,
      'event',e.event_id,'revisions',jsonb_build_array(t.rev,t.dup_state,m.rev,r.rev,e.map_rev),
      'evidence',encode(sha256(convert_to(jsonb_build_array(t.ref_type,t.ref_code,t.payer_name,t.room_code,t.balance_tag,t.balance_label,t.balance_scope)::text,'UTF8')),'hex'))
  FROM app_private.bank_transactions t
  JOIN app_private.bank_receivers r ON r.id=t.receiver_id AND r.organization_id=o AND r.account_id=t.account_id
  JOIN app_private.bank_transaction_events e ON e.tx_id=t.id AND e.direction='in' AND e.amount=t.amount
    AND e.effective_day=t.effective_day AND e.state IN ('done','queued','running')
  JOIN app_private.bank_source_mappings m ON m.id=e.mapping_id AND m.organization_id=o AND m.receiver_id=r.id
    AND m.source_id=e.source_id AND m.channel=e.channel AND m.sender_rule=e.sender_rule
  JOIN app_private.bank_event_sources s ON s.id=m.source_id AND (s.organization_id IS NULL OR s.organization_id=o)
  JOIN app_private.bank_inbound_events raw ON raw.id=e.event_id AND raw.source_id=s.id AND raw.event_type<>'gateway.test'
  WHERE t.organization_id=o AND (books IS NULL OR t.account_id=ANY(books)) AND (only_ids IS NULL OR t.id=ANY(only_ids)) AND t.direction='in' AND t.state='active'
    AND m.revoked_at IS NULL AND m.valid @> t.effective_at AND r.valid @> t.effective_at
    AND (e.bank_code IS NULL OR r.bank_code=e.bank_code)
    AND (e.tail4 IS NULL OR app_private.bank_rec_tail_v1(r.tail4,e.tail4)) AND (e.account_tag IS NULL OR r.account_tag=e.account_tag)
    AND (e.tail4 IS NOT NULL OR e.account_tag IS NOT NULL OR m.single_account);
END
$fn$;

-- Chèn khoản vào rồi gắn tin cùng giao dịch. Cuối giao dịch, quyền của RPC đã hết.
CREATE OR REPLACE FUNCTION app_private.bank_rec_event_guard_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE affected uuid[];
BEGIN
  IF TG_TABLE_NAME='bank_transactions' THEN
    affected:=ARRAY[NEW.id];
  ELSE
    affected:=ARRAY[OLD.tx_id,NEW.tx_id];
  END IF;
  IF EXISTS (
    SELECT FROM app_private.bank_transactions t
    WHERE t.id=ANY(affected) AND t.state='active' AND NOT EXISTS (
      SELECT FROM app_private.bank_transaction_events e
      JOIN app_private.bank_inbound_events raw ON raw.id=e.event_id AND raw.source_id=e.source_id
      JOIN app_private.bank_source_mappings m ON m.id=e.mapping_id AND m.source_id=e.source_id AND m.receiver_id=t.receiver_id
      JOIN app_private.bank_event_sources s ON s.id=e.source_id AND (s.organization_id IS NULL OR s.organization_id=t.organization_id)
      JOIN app_private.bank_receivers r ON r.id=t.receiver_id AND r.organization_id=t.organization_id AND r.valid @> t.effective_at
      WHERE e.tx_id=t.id AND (e.bank_code IS NULL OR r.bank_code=e.bank_code)
        AND (e.tail4 IS NULL OR app_private.bank_rec_tail_v1(r.tail4,e.tail4)) AND (e.account_tag IS NULL OR r.account_tag=e.account_tag)
        AND (e.tail4 IS NOT NULL OR e.account_tag IS NOT NULL OR m.single_account) AND e.state IN ('done','queued','running') AND e.direction='in'
        AND e.amount=t.amount AND e.effective_day=t.effective_day AND raw.event_type<>'gateway.test'
        AND m.organization_id=t.organization_id AND m.channel=e.channel AND m.sender_rule=e.sender_rule
        AND m.revoked_at IS NULL AND m.valid @> t.effective_at)
  ) THEN RAISE check_violation; END IF;
  RETURN NULL;
END
$fn$;
ALTER FUNCTION app_private.bank_rec_event_guard_v1() OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.bank_rec_event_guard_v1() FROM PUBLIC,anon,authenticated,service_role;
DROP TRIGGER IF EXISTS bank_active_tx ON app_private.bank_transactions;
CREATE CONSTRAINT TRIGGER bank_active_tx AFTER INSERT OR UPDATE ON app_private.bank_transactions
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app_private.bank_rec_event_guard_v1();
DROP TRIGGER IF EXISTS bank_linked_event ON app_private.bank_transaction_events;
CREATE CONSTRAINT TRIGGER bank_linked_event AFTER UPDATE OR DELETE ON app_private.bank_transaction_events
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app_private.bank_rec_event_guard_v1();

CREATE OR REPLACE FUNCTION app_private.bank_rec_link_state_v1(o uuid,ids uuid[])
RETURNS TABLE(link_id uuid,state text,reason text)
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp SET plan_cache_mode=force_generic_plan AS $fn$
BEGIN
  RETURN QUERY
  WITH links AS MATERIALIZED (
    SELECT l.* FROM app_private.bank_links l WHERE l.organization_id=o AND (ids IS NULL OR l.id=ANY(ids))
  ), examined AS (
    SELECT l.id,CASE
      WHEN l.closed_at IS NOT NULL THEN 'closed'
      WHEN v.id IS NULL OR v.deleted_at IS NOT NULL OR v.approval_status='CANCELLED'
        OR p.reversed_at IS NOT NULL OR c.reversed_at IS NOT NULL OR c.status='REVERSED'
        OR (v.active_posting_id_v2 IS NULL AND (v.posting_status='REVERSED' OR v.reversed_by_posting_id IS NOT NULL
          OR EXISTS (SELECT FROM public.income_expense_postings rv WHERE rv.organization_id=o
              AND rv.reversal_of_id=(l.snapshot->'voucher'->>'posting')::uuid))) THEN 'expired'
      WHEN r.eligibility='eligible' AND r.snapshot-'image'=(l.snapshot->'voucher')-'image'
        AND NOT t.conflict AND t.snapshot-'revisions'=(l.snapshot->'tx')-'revisions'
        AND NOT EXISTS (SELECT FROM app_private.bank_transactions x WHERE x.organization_id=o
          AND x.group_id=l.group_id AND x.state<>'retired' AND x.dup_state='conflict') THEN 'linked'
      ELSE 'review_held' END AS st
    FROM links l LEFT JOIN public.income_expenses v ON v.id=l.voucher_id AND v.organization_id=o
    LEFT JOIN public.payments p ON p.id=l.payment_id AND p.organization_id=o
    LEFT JOIN public.invoice_payment_collections c ON c.id=(l.snapshot->'voucher'->>'collection')::uuid AND c.organization_id=o
    LEFT JOIN app_private.bank_rec_receipts_v1(o,ARRAY(SELECT DISTINCT account_id FROM links),'-infinity','infinity',ARRAY(SELECT voucher_id FROM links)) r ON r.id=l.voucher_id
    LEFT JOIN app_private.bank_rec_tx_v1(o,ARRAY(SELECT DISTINCT account_id FROM links),ARRAY(SELECT tx_id FROM links)) t ON t.id=l.tx_id
  )
  SELECT e.id,e.st,CASE e.st WHEN 'expired' THEN 'reversed_or_deleted' WHEN 'review_held' THEN 'evidence_changed' END
  FROM examined e;
END
$fn$;

-- SQL 2 thay hàm này khi có lịch theo dõi. Chưa biết độ phủ thì không kết luận âm.
CREATE OR REPLACE FUNCTION app_private.bank_rec_coverage_v1(o uuid,a uuid,lo date,hi date)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $fn$
  SELECT jsonb_build_object('covered',false,'mapped',EXISTS (
    SELECT FROM app_private.bank_receivers r JOIN app_private.bank_source_mappings m
      ON m.organization_id=o AND m.receiver_id=r.id AND m.revoked_at IS NULL
    JOIN app_private.bank_event_sources s ON s.id=m.source_id AND (s.organization_id IS NULL OR s.organization_id=o)
    WHERE r.organization_id=o AND r.account_id=a AND m.valid && tstzrange(lo::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh',
      (hi+1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh','[)')))
$fn$;

-- SQL 2 thay cả hai hàm. Gom cửa sổ theo sổ để tránh quét lại nguồn mỗi ngày.
CREATE OR REPLACE FUNCTION app_private.bank_rec_windows_v1(o uuid,a uuid,starts date[],ends date[])
RETURNS TABLE(day date,coverage jsonb) LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $fn$
  SELECT lo,app_private.bank_rec_coverage_v1(o,a,lo,hi) FROM unnest(starts,ends) w(lo,hi)
$fn$;

CREATE OR REPLACE FUNCTION app_private.bank_rec_match_v1(o uuid,target_kind text,ids uuid[],draft jsonb,days integer,delta numeric,known jsonb DEFAULT '{}')
RETURNS TABLE(subject_id uuid,state text,match jsonb)
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp SET timezone='UTC' SET plan_cache_mode=force_generic_plan AS $fn$
BEGIN
  RETURN QUERY
  WITH targets_in AS MATERIALIZED (
    SELECT v.account_id AS book,coalesce(c.collection_date,p.payment_date,v.voucher_date) AS day,
      coalesce(t.gross_amount,p.received_amount,v.total_amount) AS amount
    FROM public.income_expenses v
    LEFT JOIN public.invoice_payment_tenders t ON t.organization_id=o AND t.voucher_id=v.id
    LEFT JOIN public.invoice_payment_collections c ON c.id=v.payment_collection_id AND c.organization_id=o
    LEFT JOIN public.payments p ON p.id=v.payment_id AND p.organization_id=o
    WHERE target_kind IN ('voucher','collector','label') AND v.organization_id=o AND v.id=ANY(ids)
    UNION ALL SELECT t.account_id,t.effective_day,t.amount FROM app_private.bank_transactions t
      WHERE target_kind='tx' AND t.organization_id=o AND t.id=ANY(ids)
    UNION ALL SELECT (draft->>'accountId')::uuid,(draft->>'day')::date,(draft->>'amount')::numeric WHERE target_kind='draft'
  ), books AS MATERIALIZED (
    -- Khi dò đúng tiền, các cạnh và cả hai tập đối thủ đều giữ nguyên số tiền.
    -- Với ngưỡng mở rộng, không cắt đối thủ theo số tiền của đích ban đầu.
    SELECT ARRAY(SELECT DISTINCT book FROM targets_in) AS a,min(day) AS lo,max(day) AS hi,
      CASE WHEN delta=0 AND cardinality(ids)<=100 THEN ARRAY(SELECT DISTINCT amount FROM targets_in) END AS amounts
    FROM targets_in
  ), direct_groups AS MATERIALIZED (
    SELECT DISTINCT x.group_id AS gid FROM app_private.bank_transactions x CROSS JOIN books b
    WHERE x.organization_id=o AND x.account_id=ANY(b.a) AND x.state='active'
      AND (b.amounts IS NULL OR x.amount=ANY(b.amounts))
      AND CASE WHEN target_kind='tx' THEN x.id=ANY(ids) ELSE x.effective_day BETWEEN b.lo-days AND b.hi+days END
  ), bounds AS MATERIALIZED (
    -- Nhóm có thể vắt qua nửa đêm. Mở biên theo mọi thành viên trước khi lấy đối thủ.
    SELECT least(min(t.effective_day)-days,(SELECT lo FROM books)) AS lo,
           greatest(max(t.effective_day)+days,(SELECT hi FROM books)) AS hi
    FROM app_private.bank_transactions t JOIN direct_groups g ON g.gid=t.group_id
    WHERE t.organization_id=o AND t.state='active'
  ), related AS MATERIALIZED (
    SELECT gid FROM direct_groups
    UNION SELECT x.group_id FROM app_private.bank_transactions x CROSS JOIN books b CROSS JOIN bounds d
    WHERE target_kind='tx' AND x.organization_id=o AND x.state='active' AND x.account_id=ANY(b.a)
      AND (b.amounts IS NULL OR x.amount=ANY(b.amounts)) AND x.effective_day BETWEEN d.lo-days AND d.hi+days
  ), tx AS MATERIALIZED (
    SELECT t.* FROM app_private.bank_rec_tx_v1(o,(SELECT a FROM books),ARRAY(
      SELECT x.id FROM app_private.bank_transactions x JOIN related g ON g.gid=x.group_id
      WHERE x.organization_id=o AND x.state='active')) t
  ), groups AS MATERIALIZED (
    SELECT t.gid,bool_or(t.conflict) AS conflict,
      jsonb_agg(jsonb_build_array(t.id,t.snapshot) ORDER BY t.id) AS members
    FROM tx t GROUP BY t.gid
  ), receipts AS MATERIALIZED (
    SELECT r.* FROM app_private.bank_rec_receipts_v1(o,(SELECT a FROM books),(SELECT lo FROM bounds),(SELECT hi FROM bounds),NULL,(SELECT amounts FROM books)) r
    UNION ALL SELECT (draft->>'invoiceId')::uuid,(draft->>'accountId')::uuid,(draft->>'buildingId')::uuid,
      (draft->>'day')::date,(draft->>'amount')::numeric,draft->>'method','eligible',draft WHERE target_kind='draft'
  ), relevant AS MATERIALIZED (
    SELECT l.*,v.building_id AS current_building,v.account_id AS current_book,
      (l.snapshot->'voucher'->>'building')::uuid AS old_building
    FROM app_private.bank_links l LEFT JOIN public.income_expenses v ON v.id=l.voucher_id AND v.organization_id=o
    WHERE l.organization_id=o AND l.closed_at IS NULL AND
      (l.voucher_id IN (SELECT id FROM receipts) OR l.group_id IN (SELECT gid FROM tx))
  ), links AS MATERIALIZED (
    SELECT l.*,ls.state AS st FROM relevant l
    JOIN app_private.bank_rec_link_state_v1(o,ARRAY(SELECT id FROM relevant)) ls ON ls.link_id=l.id
    WHERE ls.state IN ('linked','review_held')
  ), pairs AS MATERIALIZED (
    SELECT r.building,r.book FROM receipts r
    UNION SELECT old_building,account_id FROM links
    UNION SELECT current_building,current_book FROM links
  ), scope AS MATERIALIZED (
    -- known chỉ do RPC đã kiểm tra quyền truyền vào. Tòa/sổ còn lại kiểm đúng một lần.
    SELECT s.*,coalesce((known->>(s.book::text||s.building::text))::boolean,
      app_private.bank_rec_access_v1(o,s.building,s.book,'view')) AS allowed FROM pairs s
  ), visible AS MATERIALIZED (
    SELECT app_private.bank_rec_visible_v1(o,ARRAY(
      SELECT id FROM receipts UNION SELECT voucher_id FROM links),false) AS id
  ), readable_links AS MATERIALIZED (
    SELECT l.id FROM links l
    JOIN scope old ON old.building=l.old_building AND old.book=l.account_id AND old.allowed
    JOIN scope cur ON cur.building=l.current_building AND cur.book=l.current_book AND cur.allowed
    WHERE target_kind NOT IN ('label','collector','draft') AND l.voucher_id IN (SELECT id FROM visible)
  ), edges AS MATERIALIZED (
    -- Chọn một tin làm chứng cho một cạnh. Không cộng dồn chứng cứ từ nhiều tin.
    SELECT DISTINCT ON (r.id,t.gid) r.id AS vid,t.gid,t.id AS tid,t.book,t.amount AS incoming,r.amount AS paid,
      t.at_time,r.day,t.payer,t.amount-r.amount AS diff,r.snapshot AS vs,t.snapshot AS ts,
      r.eligibility='eligible' AND NOT g.conflict AS ready,
      (lv.id IS NULL AND lt.id IS NULL) AS free,lv.id AS vl,lt.id AS tl,
      (r.eligibility='review' OR g.conflict OR lv.st='review_held' OR lt.st='review_held') IS TRUE AS blocked,
      CASE WHEN target_kind='collector' THEN r.id=ANY(ids)
        WHEN target_kind='draft' AND r.id=ANY(ids) THEN true
        ELSE s.allowed AND r.id IN (SELECT id FROM visible) END IS TRUE AS visible
    FROM receipts r JOIN tx t ON t.book=r.book AND (CASE WHEN delta=0 THEN t.amount ELSE 0 END)
      =(CASE WHEN delta=0 THEN r.amount ELSE 0 END) AND t.day BETWEEN r.day-days AND r.day+days
      AND t.amount BETWEEN r.amount-delta AND r.amount+delta
    JOIN groups g ON g.gid=t.gid JOIN scope s ON s.building=r.building AND s.book=r.book
    LEFT JOIN links lv ON lv.voucher_id=r.id LEFT JOIN links lt ON lt.group_id=t.gid
    WHERE r.eligibility<>'not_applicable'
    ORDER BY r.id,t.gid,(t.id=lt.tx_id) DESC NULLS LAST,t.bank_time DESC,t.id
  ), degrees AS MATERIALIZED (
    SELECT e.*,
      count(*) FILTER (WHERE free AND diff=0) OVER v AS vd,
      count(*) FILTER (WHERE free AND diff=0) OVER g AS gd,
      bool_or(NOT visible) OVER g AS hidden,
      bool_or(blocked) OVER g OR bool_or(blocked) OVER v AS contested,
      jsonb_agg(jsonb_build_array(gid,tl)) OVER v AS vg,
      jsonb_agg(jsonb_build_array(vid,vl)) OVER g AS gv
    FROM edges e
    WINDOW v AS (PARTITION BY vid ORDER BY gid ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING),
           g AS (PARTITION BY gid ORDER BY vid ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING)
  ), targets AS MATERIALIZED (
    SELECT r.id,r.id AS endpoint,r.kind AS method,r.eligibility,r.book,r.day,r.snapshot AS snap,false AS conflict
    FROM receipts r WHERE target_kind<>'tx' AND r.id=ANY(ids)
      AND (target_kind<>'label' OR r.id IN (SELECT id FROM visible))
    UNION ALL
    SELECT t.id,t.gid,NULL,'eligible',t.book,t.day,t.snapshot,g.conflict
    FROM tx t JOIN groups g ON g.gid=t.gid WHERE target_kind='tx' AND t.id=ANY(ids)
  ), choices AS MATERIALIZED (
    SELECT d.*,jsonb_array_length(g.members) AS reports,CASE WHEN target_kind='tx' THEN d.gid ELSE d.vid END AS endpoint,
      CASE WHEN target_kind<>'label' THEN encode(sha256(convert_to(jsonb_build_array(d.vs,d.ts,g.members,d.vg,d.gv)::text,'UTF8')),'hex') END AS ver
    FROM degrees d JOIN groups g ON g.gid=d.gid
    WHERE (CASE WHEN target_kind='tx' THEN d.gid ELSE d.vid END) IN (SELECT t.endpoint FROM targets t)
  ), results AS MATERIALIZED (
    -- Tránh gom lại JSON ứng viên cho từng dòng đích.
    SELECT e.endpoint,bool_or(e.free) AS available,bool_or(e.contested) AS blocked,
      bool_or(e.hidden OR NOT e.visible) AS hidden,
      bool_or(e.ready AND e.free AND e.diff=0 AND e.vd=1 AND e.gd=1) AS unique_pair,
      bool_or(e.diff=0 AND (e.vd>1 OR e.gd>1)) AS ambiguous,
      jsonb_agg(CASE WHEN target_kind='label' THEN jsonb_build_object('delta',e.diff)
        ELSE jsonb_strip_nulls(jsonb_build_object(
        'id',CASE WHEN target_kind='tx' THEN e.vid ELSE e.tid END,'txId',e.tid,'voucherId',CASE WHEN target_kind<>'draft' THEN e.vid END,
        'at',e.at_time,'basis',e.ts->>'basis','day',e.day,'amount',trunc(CASE WHEN target_kind='tx' THEN e.paid ELSE e.incoming END)::text,
        'delta',trunc(e.diff)::text,'book',e.book,'payerName',e.payer,'version',e.ver,
        'selectable',e.free AND e.ready AND e.diff=0 AND NOT e.hidden AND NOT e.contested,
        'reports',e.reports,'used',NOT e.free,
        'usedVoucherId',CASE WHEN target_kind='voucher' AND e.tl IN (SELECT id FROM readable_links)
          THEN (SELECT l.voucher_id FROM links l WHERE l.id=e.tl AND l.voucher_id<>e.vid) END)) END ORDER BY e.free DESC,abs(e.diff),e.vid,e.gid)
        FILTER (WHERE e.visible) AS candidates
    FROM choices e GROUP BY e.endpoint
  ), coverage AS MATERIALIZED (
    SELECT x.book,c.day+days AS day,c.coverage
    FROM (SELECT t.book,array_agg(t.day-days ORDER BY t.day) AS starts,array_agg(t.day+days ORDER BY t.day) AS ends
      FROM (SELECT DISTINCT book,day FROM targets) t GROUP BY t.book) x
    CROSS JOIN LATERAL app_private.bank_rec_windows_v1(o,x.book,x.starts,x.ends) c
  ), assessed AS MATERIALIZED (
    SELECT t.*,r.candidates,r.hidden,r.ambiguous,c.coverage,
      CASE WHEN target_kind='collector' AND l.st='linked' THEN
        jsonb_build_object('amount',l.snapshot#>>'{tx,amount}','at',l.snapshot#>>'{tx,at}','basis',l.snapshot#>>'{tx,basis}') END AS confirmed,
      CASE WHEN l.id IS NOT NULL THEN l.st
        WHEN t.eligibility='not_applicable' OR (t.method='TT' AND NOT (c.coverage->>'mapped')::boolean) THEN 'not_applicable'
        WHEN t.eligibility='review' OR t.conflict OR r.hidden OR r.blocked THEN 'review'
        WHEN r.unique_pair THEN 'suggested'
        WHEN r.available THEN 'review'
        WHEN r.endpoint IS NOT NULL THEN 'used'
        WHEN target_kind='tx' THEN 'no_voucher'
        WHEN (c.coverage->>'covered')::boolean THEN 'not_seen' ELSE 'unavailable' END AS st,
      CASE WHEN l.id IN (SELECT id FROM readable_links)
        THEN jsonb_build_object('id',l.id,'rev',l.rev,'txId',l.tx_id,'voucherId',l.voucher_id,
          'confirmedBy',l.confirmed_by,'confirmedAt',l.confirmed_at,'forgotten',l.forgotten_at IS NOT NULL) END AS link
    FROM targets t LEFT JOIN results r ON r.endpoint=t.endpoint
    LEFT JOIN links l ON (CASE WHEN target_kind='tx' THEN l.group_id ELSE l.voucher_id END)=t.endpoint
    JOIN coverage c ON c.book=t.book AND c.day=t.day
  )
  SELECT a.id,a.st,CASE WHEN target_kind='label' THEN jsonb_build_object(
    'method',a.method,'mapped',a.coverage->'mapped','hasImage',a.snap->>'image' IS NOT NULL,'candidates',CASE WHEN a.hidden THEN '[]'::jsonb ELSE coalesce(a.candidates,'[]') END)
    ELSE jsonb_build_object('state',a.st,'method',a.method,'coverage',a.coverage,'ai',jsonb_build_object('state','off'),
    'version',CASE WHEN NOT coalesce(a.hidden,false) THEN a.candidates->0->>'version' END,
    'reasons',to_jsonb(array_remove(ARRAY[
      CASE WHEN a.st='suggested' THEN 'bank:exact_unique' END,
      CASE WHEN a.st='review' AND NOT coalesce(a.hidden,false) AND EXISTS (SELECT FROM jsonb_array_elements(a.candidates) e
        WHERE e->>'delta'<>'0') THEN 'bank:amount_difference' END,
      CASE WHEN a.method='manual' THEN 'crm:method_unspecified' END,
      CASE WHEN a.method='TT' AND a.st IN ('not_seen','unavailable') THEN 'may_settle_in_batch' END
    ],NULL)),
    'missing',to_jsonb(array_remove(ARRAY[
      CASE WHEN target_kind<>'tx' AND a.snap->>'image' IS NULL THEN 'receipt:image' END,
      CASE WHEN NOT coalesce(a.hidden,false) AND a.candidates IS NOT NULL AND a.candidates#>>'{0,payerName}' IS NULL
        THEN 'bank:payer' END],NULL)),
    'conflicts',to_jsonb(array_remove(ARRAY[
      CASE WHEN a.hidden THEN 'crm:review_required' WHEN a.ambiguous THEN 'crm:ambiguous' END,
      CASE WHEN a.eligibility='review' THEN 'crm:invalid_receipt' END,CASE WHEN a.conflict THEN 'bank:conflict' END
    ],NULL)),
    'candidates',CASE WHEN a.confirmed IS NOT NULL THEN jsonb_build_array(a.confirmed)
      WHEN a.hidden THEN '[]'::jsonb ELSE coalesce(a.candidates,'[]') END,
    'link',a.link) END
  FROM assessed a;
END
$fn$;

-- Người chỉ có C thấy tối đa một khoản đúng tiền. Không đưa định danh hay số đối thủ qua ranh giới này.
CREATE OR REPLACE FUNCTION app_private.bank_rec_redact_v1(m jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $fn$
  WITH safe AS (
    SELECT CASE WHEN m->>'state' IN ('suggested','not_applicable','not_seen','unavailable','linked')
      THEN m->>'state' ELSE 'review' END AS st
  )
  SELECT jsonb_build_object('state',st,'reasons','[]'::jsonb,'missing','[]'::jsonb,'conflicts','[]'::jsonb,
    'coverage',NULL,'ai',jsonb_build_object('state','off'),'link',NULL,
    'candidates',CASE WHEN st IN ('suggested','linked') THEN jsonb_build_array(jsonb_build_object(
      'at',m#>>'{candidates,0,at}','basis',m#>>'{candidates,0,basis}','amount',m#>>'{candidates,0,amount}')) ELSE '[]'::jsonb END)
  FROM safe
$fn$;

CREATE OR REPLACE FUNCTION app_private.bank_rec_input_v1(x jsonb,required text[],optional text[])
RETURNS void LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE k text; v text; j jsonb;
BEGIN
  IF jsonb_typeof(x) IS DISTINCT FROM 'object' OR NOT (x ?& required) OR x-(required||optional)<>'{}' THEN
    RAISE invalid_parameter_value;
  END IF;
  FOR k,j IN SELECT * FROM jsonb_each(x) LOOP
    v:=j#>>'{}';
    IF v IS NULL OR (CASE
      WHEN k IN ('voucherId','invoiceId','accountId','collectionId','txId','linkId','replaceLinkId','creatorId','draftHandle','payerProofId')
        THEN v::uuid IS NULL
      WHEN k IN ('buildingIds','roomIds','itemTypeIds','voucherIds','groupIds') THEN
        jsonb_array_length(j) NOT BETWEEN 1 AND 100 OR EXISTS (SELECT FROM jsonb_array_elements_text(j) z WHERE z::uuid IS NULL)
      WHEN k IN ('from','to','day') THEN v !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' OR NOT isfinite(v::date)
      WHEN k IN ('expectedPaid','amount') THEN v !~ '^(0|[1-9][0-9]{0,17})$' OR (k='amount' AND v='0')
      WHEN k IN ('minDiff','maxDiff') THEN v !~ '^-?[0-9]{1,5}$' OR abs(v::integer)>10000
      WHEN k='days' THEN v NOT IN ('0','1','3')
      WHEN k IN ('delta','maxDelta') THEN v NOT IN ('0','1000','5000','10000')
      WHEN k IN ('rev','replaceRev','imageRev','retentionDays','dailyLimit') THEN v !~ '^[0-9]{1,9}$' OR (k='retentionDays' AND v::integer=0)
      WHEN k IN ('enabled','confirmEnabled','aiEnabled','verified','hasImage') THEN jsonb_typeof(j)<>'boolean'
      WHEN k='version' THEN v !~ '^[a-f0-9]{64}$'
      WHEN k='method' THEN v NOT IN ('TK','TT')
      WHEN k='states' THEN jsonb_array_length(j) NOT BETWEEN 1 AND 7 OR EXISTS (
        SELECT FROM jsonb_array_elements_text(j) z WHERE z IS NULL OR z NOT IN
          ('linked','review_held','suggested','review','used','unavailable','not_seen'))
      WHEN k='state' THEN v NOT IN ('not_applicable','linked','review_held','suggested','review','used','no_voucher','unavailable','not_seen')
      WHEN k='sources' THEN jsonb_array_length(j) NOT BETWEEN 1 AND 100 OR EXISTS (
        SELECT FROM jsonb_array_elements(j) src WHERE jsonb_typeof(src)<>'string' OR length(btrim(src#>>'{}')) NOT BETWEEN 1 AND 128)
      WHEN k='period' THEN v !~ '^[0-9]{4}-[0-9]{2}$' OR (v||'-01')::date IS NULL
      WHEN k='partitions' THEN jsonb_array_length(j) NOT BETWEEN 1 AND 100
      WHEN k='txRevs' THEN jsonb_typeof(j)<>'object'
      ELSE jsonb_typeof(j)<>'string' OR length(btrim(v)) NOT BETWEEN 1 AND 128
    END) THEN RAISE invalid_parameter_value; END IF;
  END LOOP;
EXCEPTION WHEN data_exception THEN RAISE EXCEPTION 'Invalid input' USING ERRCODE='22023';
END
$fn$;

CREATE OR REPLACE FUNCTION app_private.bank_rec_enabled_v1(o uuid)
RETURNS app_private.bank_settings LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE s app_private.bank_settings;
BEGIN
  SELECT * INTO s FROM app_private.bank_settings WHERE organization_id=o;
  IF s.enabled IS NOT TRUE OR app_private.bank_rec_member_v1(o) IS NULL THEN RAISE insufficient_privilege; END IF;
  RETURN s;
END
$fn$;

CREATE OR REPLACE FUNCTION public.bank_rec_settings_v1(o uuid,q uuid,x jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE
  actor uuid:=auth.uid(); s app_private.bank_settings; owner_ok boolean; again boolean:=false;
  h bytea:=sha256(convert_to(x::text,'UTF8')); old_request app_private.bank_audit;
BEGIN
  IF actor IS NULL OR o IS NULL THEN RAISE insufficient_privilege; END IF;
  IF (q IS NULL)<>(x IS NULL) THEN RAISE invalid_parameter_value; END IF;
  IF q IS NOT NULL THEN
    PERFORM app_private.bank_rec_input_v1(x,'{rev}','{enabled,confirmEnabled,aiEnabled,days,maxDelta,dailyLimit,visionModel,rankModel,retentionDays}');
    IF app_private.bank_rec_member_v1(o) IS NULL AND public.is_super_admin() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
    IF app_private.lock_org_for_decision_v1(o) IS NULL THEN RAISE insufficient_privilege; END IF;
  END IF;
  owner_ok:=app_private.bank_rec_owner_v1(o);
  IF q IS NULL THEN
    IF app_private.bank_rec_member_v1(o) IS NULL THEN RAISE insufficient_privilege; END IF;
  ELSIF owner_ok IS NOT TRUE AND (public.is_super_admin() IS NOT TRUE OR x-'rev'<>'{"enabled":false}') THEN
    RAISE insufficient_privilege;
  END IF;
  SELECT * INTO s FROM app_private.bank_settings WHERE organization_id=o;
  -- Người thu chỉ cần biết có nên mở khối dò. Quyền ghép lấy từ từng dòng detail.
  IF q IS NULL AND owner_ok IS NOT TRUE AND public.is_super_admin() IS NOT TRUE THEN
    RETURN jsonb_build_object('ok',true,'data',jsonb_build_object('enabled',coalesce(s.enabled,false)));
  END IF;
  IF q IS NOT NULL THEN
    SELECT * INTO old_request FROM app_private.bank_audit WHERE organization_id=o AND action='settings' AND request_id=q;
    again:=FOUND;
    IF again THEN
      IF old_request.actor_id IS DISTINCT FROM actor OR old_request.input_hash IS DISTINCT FROM h THEN RAISE SQLSTATE 'PT409'; END IF;
    ELSE
      IF coalesce(s.rev,0)<>(x->>'rev')::bigint THEN RAISE SQLSTATE 'PT409'; END IF;
      -- Chưa có danh mục model được phép và đường ảnh đã che ở SQL 1.
      IF (x->>'aiEnabled')::boolean OR x ?| ARRAY['visionModel','rankModel'] THEN RAISE invalid_parameter_value; END IF;
      s.enabled:=coalesce((x->>'enabled')::boolean,s.enabled,false);
      IF NOT s.enabled AND (x->>'confirmEnabled')::boolean THEN RAISE invalid_parameter_value; END IF;
      INSERT INTO app_private.bank_settings(organization_id,enabled,confirm_enabled,days,max_delta,daily_limit,retention_days,rev,updated_by)
      VALUES (o,s.enabled,s.enabled AND coalesce((x->>'confirmEnabled')::boolean,s.confirm_enabled,false),
        coalesce((x->>'days')::int,s.days,1),coalesce((x->>'maxDelta')::int,s.max_delta,0),
        coalesce((x->>'dailyLimit')::int,s.daily_limit,0),coalesce((x->>'retentionDays')::int,s.retention_days,90),
        coalesce(s.rev,0)+1,actor)
      ON CONFLICT (organization_id) DO UPDATE SET enabled=excluded.enabled,confirm_enabled=excluded.confirm_enabled,
        ai_enabled=false,days=excluded.days,max_delta=excluded.max_delta,daily_limit=excluded.daily_limit,
        retention_days=excluded.retention_days,rev=excluded.rev,updated_at=clock_timestamp(),updated_by=actor
      RETURNING * INTO s;
      INSERT INTO app_private.bank_audit(organization_id,actor_id,action,target_id,request_id,input_hash,before_rev,after_rev)
      VALUES (o,actor,'settings',o,q,h,s.rev-1,s.rev);
    END IF;
  END IF;
  RETURN jsonb_build_object('ok',true,'data',jsonb_build_object(
    'canManage',owner_ok IS TRUE,'enabled',coalesce(s.enabled,false),'confirmEnabled',coalesce(s.confirm_enabled,false),'aiEnabled',coalesce(s.ai_enabled,false),
    'days',coalesce(s.days,1),'maxDelta',coalesce(s.max_delta,0),'rev',coalesce(s.rev,0),'replayed',again)
    || CASE WHEN owner_ok THEN jsonb_build_object('dailyLimit',coalesce(s.daily_limit,0),'retentionDays',coalesce(s.retention_days,90),
      'visionModel',s.vision_model,'rankModel',s.rank_model) ELSE '{}'::jsonb END);
END
$fn$;

CREATE OR REPLACE FUNCTION app_private.bank_rec_preview_core_v1(o uuid,x jsonb,visible boolean)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE
  actor uuid:=auth.uid(); s app_private.bank_settings; inv public.invoices; a uuid; money numeric; d date;
  total integer; per_invoice integer; at_probe timestamptz; m jsonb; v text; full_view boolean;
BEGIN
  IF auth.uid() IS NULL THEN RAISE insufficient_privilege; END IF;
  s:=app_private.bank_rec_enabled_v1(o);
  PERFORM app_private.bank_rec_input_v1(x,'{invoiceId,accountId,method,day,amount,expectedPaid,lineKey}','{imageRev,draftHandle}');
  a:=(x->>'accountId')::uuid; money:=(x->>'amount')::numeric; d:=(x->>'day')::date;
  SELECT * INTO inv FROM public.invoices WHERE organization_id=o AND id=(x->>'invoiceId')::uuid
    AND deleted_at IS NULL AND status IN ('APPROVED','PARTIAL_PAID','OVERDUE') AND total_amount>coalesce(paid_amount,0);
  IF NOT FOUND OR visible IS NOT TRUE OR app_private.bank_rec_access_v1(o,inv.building_id,a,x->>'method') IS NOT TRUE THEN
    RAISE insufficient_privilege;
  END IF;
  IF d>public.org_today_v1(o) THEN RAISE invalid_parameter_value; END IF;
  IF coalesce(inv.paid_amount,0)<>(x->>'expectedPaid')::numeric THEN RAISE SQLSTATE 'PT409'; END IF;

  at_probe:=clock_timestamp();
  DELETE FROM app_private.bank_probes WHERE organization_id=o AND actor_id=actor AND seen_at<=at_probe-interval '1 hour';
  SELECT count(*),count(*) FILTER (WHERE invoice_id=inv.id) INTO total,per_invoice
    FROM app_private.bank_probes WHERE organization_id=o AND actor_id=actor AND seen_at>at_probe-interval '1 hour'
      AND (invoice_id,amount)<>(inv.id,money);
  IF total>=300 OR per_invoice>=6 THEN RAISE SQLSTATE 'PT429'; END IF;
  INSERT INTO app_private.bank_probes(organization_id,actor_id,invoice_id,amount,seen_at)
    VALUES (o,actor,inv.id,money,at_probe)
  ON CONFLICT (organization_id,actor_id,invoice_id,amount) DO UPDATE SET seen_at=excluded.seen_at;

  full_view:=app_private.bank_rec_access_v1(o,inv.building_id,a,'view');
  SELECT CASE WHEN full_view THEN r.match ELSE app_private.bank_rec_redact_v1(r.match) END INTO m
  FROM app_private.bank_rec_match_v1(o,'draft',ARRAY[inv.id],x||jsonb_build_object('buildingId',inv.building_id),
    s.days,CASE WHEN full_view THEN s.max_delta ELSE 0 END,jsonb_build_object(a::text||inv.building_id::text,full_view)) r;
  v:=encode(sha256(convert_to(jsonb_build_array(o,actor,x,m)::text,'UTF8')),'hex');
  RETURN jsonb_build_object('ok',true,'data',jsonb_build_object('match',m,'version',v));
END
$fn$;


CREATE OR REPLACE FUNCTION app_private.bank_rec_detail_core_v1(o uuid,x jsonb,ids uuid[],books uuid[],own_batch boolean)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE
  s app_private.bank_settings; lines jsonb;
  m jsonb; d integer; spread numeric; line record;
BEGIN
  IF auth.uid() IS NULL THEN RAISE insufficient_privilege; END IF;
  s:=app_private.bank_rec_enabled_v1(o);
  IF x ? 'voucherId' THEN
    PERFORM app_private.bank_rec_input_v1(x,'{voucherId}','{days,delta}');
  ELSE
    PERFORM app_private.bank_rec_input_v1(x,'{collectionId,invoiceId}','{}');
    IF own_batch IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
  END IF;
  d:=coalesce((x->>'days')::integer,s.days); spread:=coalesce((x->>'delta')::numeric,s.max_delta);
  lines:='[]';
  FOR line IN
    WITH selected AS MATERIALIZED (
      SELECT ie.id,ie.account_id,ie.building_id,t.id AS tender,t.line_index,t.payment_method::text AS method
      FROM public.income_expenses ie LEFT JOIN public.invoice_payment_tenders t ON t.voucher_id=ie.id AND t.organization_id=o
      WHERE ie.organization_id=o AND ie.type='INCOME' AND ie.deleted_at IS NULL AND ie.id=ANY(ids)
        AND ie.account_id=ANY(books) AND ie.id IN (SELECT app_private.bank_rec_visible_v1(o,ids,false))
        AND (ie.id=(x->>'voucherId')::uuid OR (ie.payment_collection_id=(x->>'collectionId')::uuid
          AND ie.invoice_id=(x->>'invoiceId')::uuid AND t.collection_id=ie.payment_collection_id AND t.payment_method::text IN ('TK','TT')))
    ), pairs AS MATERIALIZED (
      SELECT p.*,app_private.bank_rec_access_v1(o,p.building_id,p.account_id,'view') AS full_view
      FROM (SELECT DISTINCT building_id,account_id FROM selected) p
    ), rights AS MATERIALIZED (
      SELECT p.*,p.full_view AND s.confirm_enabled
        AND app_private.bank_rec_can_v1(o,'bank_reconcile.confirm',p.building_id,p.account_id) AS can_act
      FROM pairs p
    ), methods AS MATERIALIZED (
      SELECT k.*,own_batch AND NOT x ? 'voucherId' AND
        app_private.bank_rec_access_v1(o,k.building_id,k.account_id,k.method) AS can_collect
      FROM (SELECT DISTINCT building_id,account_id,method FROM selected JOIN pairs USING(building_id,account_id)
        WHERE NOT full_view) k
    ), authorized AS MATERIALIZED (
      SELECT v.*,p.full_view,p.can_act,p.full_view OR k.can_collect AS allowed
      FROM selected v JOIN rights p USING(building_id,account_id)
      LEFT JOIN methods k USING(building_id,account_id,method)
    ), batches AS MATERIALIZED (
      SELECT full_view,array_agg(id) AS vouchers FROM authorized WHERE allowed GROUP BY full_view
    ), matches AS MATERIALIZED (
      SELECT r.* FROM batches b CROSS JOIN LATERAL app_private.bank_rec_match_v1(o,
        CASE WHEN b.full_view THEN 'voucher' ELSE 'collector' END,b.vouchers,NULL,d,CASE WHEN b.full_view THEN spread ELSE 0 END,
        (SELECT jsonb_object_agg(account_id::text||building_id::text,full_view) FROM pairs)) r
    )
    SELECT v.*,r.match FROM authorized v LEFT JOIN matches r ON r.subject_id=v.id ORDER BY v.line_index,v.id
  LOOP
    IF line.allowed IS NOT TRUE OR line.match IS NULL THEN RAISE insufficient_privilege; END IF;
    m:=CASE WHEN line.full_view THEN line.match ELSE app_private.bank_rec_redact_v1(line.match) END;
    -- Chỉ trả nhóm và phiên bản từng tin cho G có quyền cả sổ.
    IF x ? 'voucherId' AND line.can_act AND jsonb_array_length(m->'candidates')>0
      AND EXISTS (SELECT FROM app_private.bank_rec_buildings_v1(o,line.account_id))
      AND NOT EXISTS (SELECT FROM app_private.bank_rec_buildings_v1(o,line.account_id) b
        WHERE app_private.bank_rec_access_v1(o,b,line.account_id,'confirm') IS NOT TRUE) THEN
      SELECT jsonb_set(m,'{candidates}',jsonb_agg(e.item||jsonb_build_object(
        'groupId',t.group_id,'members',(SELECT jsonb_agg(jsonb_build_object(
          'txId',u.id,'rev',u.rev,'dupState',u.dup_state,'at',u.effective_at) ORDER BY u.id)
          FROM app_private.bank_transactions u WHERE u.organization_id=o AND u.account_id=line.account_id
            AND u.group_id=t.group_id AND u.state='active')) ORDER BY e.pos)) INTO m
      FROM jsonb_array_elements(m->'candidates') WITH ORDINALITY e(item,pos)
      JOIN app_private.bank_transactions t ON t.organization_id=o AND t.account_id=line.account_id AND t.id=(e.item->>'txId')::uuid;
    END IF;
    lines:=lines||(CASE WHEN line.full_view THEN jsonb_build_object('voucherId',line.id,'tenderId',line.tender) ELSE '{}'::jsonb END
      || CASE WHEN x ? 'voucherId' AND line.full_view THEN jsonb_build_object(
        'defaults',jsonb_build_object('days',s.days,'delta',s.max_delta)) ELSE '{}'::jsonb END
      || jsonb_build_object('match',m,'proofIds','[]'::jsonb,
        'canConfirm',line.can_act AND EXISTS (SELECT FROM jsonb_array_elements(m->'candidates') e WHERE (e->>'selectable')::boolean),
        'canUnlink',line.can_act AND m#>>'{link,id}' IS NOT NULL,'canForget',line.can_act AND m#>>'{link,forgotten}'='false'));
  END LOOP;
  IF lines='[]' THEN RAISE insufficient_privilege; END IF;
  RETURN jsonb_build_object('ok',true,'data',jsonb_build_object('lines',lines));
END
$fn$;


CREATE OR REPLACE FUNCTION app_private.bank_rec_page_check_v1(o uuid,f jsonb,c jsonb,n integer,incoming boolean)
RETURNS text LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE token text:=md5(jsonb_build_array(o,auth.uid(),f,incoming)::text);
BEGIN
  IF n IS NULL OR n NOT BETWEEN 1 AND 100 THEN RAISE invalid_parameter_value; END IF;
  IF incoming THEN
    PERFORM app_private.bank_rec_input_v1(f,'{from,to,accountId}','{txId,state,amount,days,delta,minDiff,maxDiff}');
  ELSIF f ? 'voucherIds' THEN
    PERFORM app_private.bank_rec_input_v1(f,'{voucherIds}','{}');
  ELSE
    PERFORM app_private.bank_rec_input_v1(f,'{from,to}',
      '{accountId,buildingIds,roomIds,state,states,amount,days,delta,minDiff,maxDiff,hasImage,verified,creatorId,sources,itemTypeIds,period,query}');
  END IF;
  IF f ?& ARRAY['states','state'] THEN RAISE invalid_parameter_value; END IF;
  IF (f->>'to')::date-(f->>'from')::date NOT BETWEEN 0 AND 89 OR (f->>'minDiff')::int>(f->>'maxDiff')::int THEN
    RAISE invalid_parameter_value;
  END IF;
  IF c IS NOT NULL THEN
    PERFORM app_private.bank_rec_input_v1(c,'{token,id,at}','{}');
    IF c->>'token'<>token OR (c->>'id')::uuid IS NULL OR NOT isfinite((c->>'at')::timestamptz) THEN RAISE invalid_parameter_value; END IF;
  END IF;
  RETURN token;
EXCEPTION WHEN data_exception THEN RAISE EXCEPTION 'Invalid input' USING ERRCODE='22023';
END
$fn$;

CREATE OR REPLACE FUNCTION app_private.bank_rec_page_v1(rows_in jsonb,c jsonb,n integer,token text,coverage jsonb)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $fn$
  WITH items AS MATERIALIZED (
    SELECT j->'row' AS item,j->>'state' AS st,(j->>'amount')::numeric AS amount,
      (j->>'at')::timestamptz AS ts,(j->>'id')::uuid AS id
    FROM jsonb_array_elements(rows_in) j
  ), page AS MATERIALIZED (
    SELECT * FROM items WHERE c IS NULL OR (ts,id)<((c->>'at')::timestamptz,(c->>'id')::uuid)
    ORDER BY ts DESC,id DESC LIMIT n+1
  )
  SELECT jsonb_build_object('ok',true,'data',jsonb_build_object('total',count(*),
    'amountTotal',trunc(coalesce(sum(amount),0))::text,'asOf',statement_timestamp(),'coverage',coverage,
    'byState',coalesce((SELECT jsonb_object_agg(st,cnt) FROM (SELECT st,count(*) AS cnt FROM items GROUP BY st) counts),'{}'),
    'rows',coalesce((SELECT jsonb_agg(p.item ORDER BY p.ts DESC,p.id DESC)
      FROM (SELECT * FROM page ORDER BY ts DESC,id DESC LIMIT n) p),'[]'),
    'next',CASE WHEN (SELECT count(*) FROM page)>n THEN
      (SELECT jsonb_build_object('at',ts,'id',id,'token',token) FROM page ORDER BY ts DESC,id DESC OFFSET n-1 LIMIT 1) END))
  FROM items
$fn$;

CREATE OR REPLACE FUNCTION app_private.bank_rec_diff_v1(f jsonb,m jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $fn$
  SELECT NOT (f ?| ARRAY['minDiff','maxDiff']) OR EXISTS (
    SELECT FROM jsonb_array_elements(m->'candidates') e
    WHERE (e->>'delta')::numeric BETWEEN coalesce((f->>'minDiff')::numeric,-10000) AND coalesce((f->>'maxDiff')::numeric,10000))
$fn$;

CREATE OR REPLACE FUNCTION app_private.bank_rec_vouchers_core_v1(o uuid,f jsonb,c jsonb,n integer,ids uuid[],books uuid[])
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET timezone='UTC' AS $fn$
DECLARE
  s app_private.bank_settings; token text; items jsonb; counts jsonb; d integer; spread numeric; a uuid; access_map jsonb;
BEGIN
  IF auth.uid() IS NULL THEN RAISE insufficient_privilege; END IF;
  s:=app_private.bank_rec_enabled_v1(o);
  token:=app_private.bank_rec_page_check_v1(o,f,c,n,false);
  d:=coalesce((f->>'days')::integer,s.days); spread:=coalesce((f->>'delta')::numeric,s.max_delta);
  a:=(f->>'accountId')::uuid;
  SELECT jsonb_object_agg(p.book::text||p.building::text,app_private.bank_rec_access_v1(o,p.building,p.book,'view'))
    INTO access_map FROM (
      SELECT DISTINCT v.account_id AS book,v.building_id AS building FROM public.income_expenses v
      WHERE v.organization_id=o AND v.id=ANY(ids) AND v.account_id=ANY(books)
        AND (a IS NULL OR v.account_id=a) AND v.building_id IS NOT NULL
    ) p;
  -- Danh sách trống vẫn phải có quyền với ít nhất một tòa của sổ.
  IF NOT EXISTS (SELECT FROM jsonb_each_text(access_map) WHERE value='true') AND
    NOT EXISTS (SELECT FROM unnest(books) book,LATERAL app_private.bank_rec_buildings_v1(o,book) b
      WHERE (a IS NULL OR a=book) AND NOT coalesce(access_map ? (book::text||b::text),false)
        AND app_private.bank_rec_access_v1(o,b,book,'view')) THEN RAISE insufficient_privilege; END IF;
  WITH base AS MATERIALIZED (
    SELECT v.id,v.code,v.account_id,v.building_id,v.total_amount,coalesce(po.posted_on,v.voucher_date) AS day
    FROM public.income_expenses v LEFT JOIN public.income_expense_postings po ON po.id=v.active_posting_id_v2
      AND v.posting_status='POSTED' AND po.organization_id=o
    WHERE (access_map->>(v.account_id::text||v.building_id::text))::boolean AND v.organization_id=o AND v.id=ANY(ids) AND v.account_id=ANY(books)
      AND v.type='INCOME' AND v.deleted_at IS NULL AND (a IS NULL OR v.account_id=a)
      AND (NOT f ? 'amount' OR v.total_amount=(f->>'amount')::numeric)
      AND (NOT f ? 'verified' OR (v.verified_at IS NOT NULL)=(f->>'verified')::boolean)
      AND (NOT f ? 'creatorId' OR v.user_id=(f->>'creatorId')::uuid)
      AND (NOT f ? 'buildingIds' OR f->'buildingIds' ? v.building_id::text)
      AND (NOT f ? 'roomIds' OR f->'roomIds' ? v.room_id::text)
      AND (NOT f ? 'sources' OR f->'sources' ? coalesce(v.system_source,'manual'))
      AND (NOT f ? 'query' OR strpos(public.nrm_vn(concat_ws(' ',v.name,v.code,v.payer_name)),public.nrm_vn(f->>'query'))>0)
      AND (NOT f ? 'itemTypeIds' OR EXISTS (SELECT FROM public.income_expense_items i WHERE i.organization_id=o
        AND i.income_expense_id=v.id AND f->'itemTypeIds' ? i.income_expense_type_id::text))
      AND (NOT f ? 'period' OR EXISTS (SELECT FROM public.income_expense_items i WHERE i.organization_id=o
        AND i.income_expense_id=v.id AND i.start_date<((f->>'period')||'-01')::date+interval '1 month'
        AND i.end_date>=((f->>'period')||'-01')::date))
  ), matched AS MATERIALIZED (
    -- Lọc trước khi JOIN. Với kế hoạch dùng lại, bộ lọc đắt có thể bị chạy cho từng cặp phiếu.
    SELECT * FROM app_private.bank_rec_match_v1(o,'label',ARRAY(SELECT id FROM base),NULL,d,spread,access_map) m
    WHERE (NOT f ? 'state' OR m.state=f->>'state') AND app_private.bank_rec_diff_v1(f,m.match)
  ), filtered AS MATERIALIZED (
    SELECT b.*,m.state,m.match->>'method' AS method,(m.match->>'mapped')::boolean AS mapped,(m.match->>'hasImage')::boolean AS has_image
    FROM base b JOIN matched m ON m.subject_id=b.id
  )
  SELECT jsonb_agg(jsonb_build_object('id',v.id,'at',v.day,'amount',v.total_amount,'state',v.state,
    'row',jsonb_build_object('voucherId',v.id,'day',v.day,'state',v.state,'hasImage',v.has_image,
      'method',v.method,'mapped',v.mapped,'code',v.code,'accountId',v.account_id,'buildingId',v.building_id,
      'amount',trunc(v.total_amount)::text))) INTO items
  FROM filtered v WHERE (NOT f ? 'hasImage' OR v.has_image=(f->>'hasImage')::boolean)
    AND (NOT f ? 'states' OR (v.method IN ('TK','TT') AND v.state<>'not_applicable'));
  IF f ? 'states' THEN
    -- Đếm toàn kỳ sau các bộ lọc khác, rồi mới chọn nhóm trạng thái và trang.
    SELECT coalesce(jsonb_object_agg(st,cnt),'{}') INTO counts FROM (
      SELECT j->>'state' AS st,count(*) AS cnt FROM jsonb_array_elements(items) j GROUP BY 1) g;
    SELECT jsonb_agg(j) INTO items FROM jsonb_array_elements(items) j WHERE f->'states' ? (j->>'state');
    RETURN jsonb_set(app_private.bank_rec_page_v1(items,c,n,token,CASE WHEN a IS NOT NULL THEN
      app_private.bank_rec_coverage_v1(o,a,(f->>'from')::date,(f->>'to')::date) ELSE '{"covered":false}'::jsonb END),
      '{data,byState}',counts);
  END IF;
  -- Nhãn là tập con đã qua RLS và quyền tòa/sổ. Không phân biệt phiếu thiếu với phiếu bị ẩn.
  RETURN app_private.bank_rec_page_v1(items,c,n,token,CASE WHEN a IS NOT NULL THEN
    app_private.bank_rec_coverage_v1(o,a,(f->>'from')::date,(f->>'to')::date) ELSE '{"covered":false}'::jsonb END);
END
$fn$;


-- Dò theo tập cho các dòng chưa có phiếu trên trang. Không dùng quyền thấy khách để suy ra
-- quyền thấy hợp đồng, hóa đơn hay phiếu lịch sử (và ngược lại).
CREATE OR REPLACE FUNCTION app_private.bank_rec_hints_v1(o uuid,a uuid,targets jsonb,buildings uuid[],
  contracts uuid[],invoices uuid[],parties uuid[])
RETURNS TABLE(tx uuid,hints jsonb,many boolean)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $fn$
  WITH requests AS MATERIALIZED (
    SELECT q.*,t.room_code FROM jsonb_to_recordset(targets) AS q(tx uuid,payer text,day date,money numeric)
    JOIN app_private.bank_transactions t ON t.id=q.tx AND t.organization_id=o AND t.account_id=a
  ), prior AS MATERIALIZED (
    SELECT l.* FROM app_private.bank_links l
    WHERE l.organization_id=o AND l.account_id=a AND l.closed_at IS NULL AND l.forgotten_at IS NULL
      AND l.payer_name IN (SELECT payer FROM requests)
  ), history AS MATERIALIZED (
    SELECT l.contract_id,l.room_id,l.payer_name,count(*) AS times,max(l.confirmed_at) AS last_at,
      array_agg(DISTINCT l.payer_source ORDER BY l.payer_source) AS sources
    FROM prior l JOIN app_private.bank_rec_link_state_v1(o,ARRAY(SELECT id FROM prior)) ls ON ls.link_id=l.id
    WHERE ls.state='linked' AND l.voucher_id IN (SELECT app_private.bank_rec_visible_v1(o,ARRAY(SELECT voucher_id FROM prior),false))
    GROUP BY l.contract_id,l.room_id,l.payer_name
  ), rooms AS MATERIALIZED (
    SELECT h.id,h.room_id,r.name AS room_name,r.building_id,regexp_replace(upper(trim(r.name)),'^P([0-9]{2,3})$','\1') AS code,h.start_date,coalesce(h.actual_end_date,h.end_date) AS end_date
    FROM public.contracts h JOIN public.rooms r ON r.organization_id=o AND r.id=h.room_id
    WHERE h.organization_id=o AND h.id=ANY(contracts) AND h.deleted_at IS NULL AND h.status<>'DRAFT'
      AND r.deleted_at IS NULL AND r.building_id=ANY(buildings)
  ), names AS MATERIALIZED (
    SELECT cc.contract_id,cc.customer_id,p.full_name AS customer_name,cc.is_representative,app_private.bank_rec_name_v1(p.full_name) AS name
    FROM public.contract_customers cc JOIN public.customers p ON p.id=cc.customer_id AND p.organization_id=o
    WHERE cc.organization_id=o AND cc.id=ANY(parties) AND p.deleted_at IS NULL
      AND cc.contract_id IN (SELECT id FROM rooms)
  ), named AS MATERIALIZED (
    SELECT contract_id,name,CASE WHEN count(*)=1 THEN (array_agg(customer_id))[1] END AS customer_id
    FROM names WHERE name IS NOT NULL GROUP BY contract_id,name
  ), due AS MATERIALIZED (
    SELECT i.id,i.contract_id,i.billing_month,i.total_amount-coalesce(i.paid_amount,0) AS amount
    FROM public.invoices i JOIN rooms h ON h.id=i.contract_id AND i.room_id=h.room_id AND i.building_id=h.building_id
    WHERE i.organization_id=o AND i.id=ANY(invoices) AND i.deleted_at IS NULL
      AND i.status IN ('APPROVED','PARTIAL_PAID','OVERDUE') AND i.total_amount>coalesce(i.paid_amount,0)
  ), options AS MATERIALIZED (
    SELECT q.tx,q.day,h.id,h.room_id,h.room_name,h.building_id,x.times,x.last_at,x.sources,i.id AS invoice,i.billing_month,
      CASE WHEN p.contract_id IS NOT NULL THEN p.customer_id ELSE rep.customer_id END AS customer_id,
      (q.room_code=h.code AND i.id IS NOT NULL) IS TRUE AS room_match,
      CASE WHEN x.times>0 THEN 'crm:confirmed_payer'
           WHEN p.contract_id IS NOT NULL THEN 'crm:name_and_due'
           ELSE 'crm:due_only' END AS basis
    FROM requests q JOIN rooms h ON q.day BETWEEN h.start_date AND h.end_date
    LEFT JOIN history x ON x.contract_id=h.id AND x.room_id=h.room_id AND x.payer_name=q.payer
    LEFT JOIN named p ON p.contract_id=h.id AND p.name=q.payer
    LEFT JOIN names rep ON rep.contract_id=h.id AND rep.is_representative
    LEFT JOIN due i ON i.contract_id=h.id AND i.amount=q.money
    WHERE x.times>0 OR i.id IS NOT NULL
  ), ranked AS (
    -- Mã phòng chỉ phân định trong tập đã qua quyền, hợp đồng và nợ. Giữ bằng chứng trái nhau.
    SELECT u.*,count(*) FILTER (WHERE room_match) OVER w AS hits,
      bool_or(room_match AND basis='crm:name_and_due') OVER w AS named_hit
    FROM options u WINDOW w AS (PARTITION BY u.tx)
  ), reasons AS (
    SELECT r.*,CASE WHEN room_match AND hits=1 AND basis='crm:due_only' THEN 'crm:room_and_due'
      ELSE basis END AS reason FROM ranked r
    WHERE NOT (hits=1 AND named_hit AND NOT room_match AND basis='crm:name_and_due')
  ), picked AS MATERIALIZED (
    SELECT p.* FROM (SELECT u.*,bool_or(reason<>'crm:due_only') OVER (PARTITION BY u.tx) AS strong FROM reasons u) p
    WHERE NOT strong OR reason<>'crm:due_only'
  ), counts AS MATERIALIZED (
    SELECT p.tx,count(*)>5 AND NOT bool_or(strong) AS many FROM picked p GROUP BY p.tx
  ), permitted AS MATERIALIZED (
    SELECT b,app_private.bank_rec_access_v1(o,b,a,'TK') OR app_private.bank_rec_access_v1(o,b,a,'TT') AS can_collect
    FROM (SELECT DISTINCT p.building_id AS b FROM picked p JOIN counts c USING(tx)
      WHERE NOT c.many AND p.invoice IS NOT NULL) scopes
  )
  SELECT c.tx,CASE WHEN c.many THEN '[]'::jsonb ELSE jsonb_agg(jsonb_build_object(
      'roomName',p.room_name,'customerName',(SELECT nm.customer_name FROM names nm
        WHERE nm.customer_id=p.customer_id AND nm.contract_id=p.id LIMIT 1),
      'roomId',p.room_id,'contractId',p.id,'customerId',p.customer_id,'buildingId',p.building_id,'invoiceId',p.invoice,'billingMonth',p.billing_month,
      'count',coalesce(p.times,0),'lastAt',p.last_at,'sources',coalesce(p.sources,'{}'),'reason',p.reason,
      'canOpen',p.invoice IS NOT NULL AND perm.can_collect AND NOT EXISTS (SELECT FROM public.contracts other
        WHERE other.organization_id=o AND other.room_id=p.room_id AND other.id<>p.id AND other.deleted_at IS NULL
          AND other.status<>'DRAFT' AND p.day BETWEEN other.start_date AND coalesce(other.actual_end_date,other.end_date)))
      ORDER BY p.times DESC NULLS LAST,p.id,p.invoice) FILTER (WHERE NOT c.many) END,c.many
  FROM counts c JOIN picked p USING(tx) LEFT JOIN permitted perm ON perm.b=p.building_id
  GROUP BY c.tx,c.many
$fn$;

CREATE OR REPLACE FUNCTION app_private.bank_rec_incoming_core_v1(o uuid,f jsonb,c jsonb,n integer,books uuid[],contracts uuid[],invoices uuid[],parties uuid[])
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET timezone='UTC' AS $fn$
DECLARE
  s app_private.bank_settings; token text; items jsonb; d integer; spread numeric; a uuid; show_members boolean; buildings uuid[]; access_map jsonb;
BEGIN
  IF auth.uid() IS NULL THEN RAISE insufficient_privilege; END IF;
  s:=app_private.bank_rec_enabled_v1(o);
  token:=app_private.bank_rec_page_check_v1(o,f,c,n,true);
  d:=coalesce((f->>'days')::integer,s.days); spread:=coalesce((f->>'delta')::numeric,s.max_delta);
  a:=(f->>'accountId')::uuid;
  IF (a=ANY(books)) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
  buildings:=ARRAY(SELECT app_private.bank_rec_buildings_v1(o,a));
  IF cardinality(buildings)=0 OR EXISTS (SELECT FROM unnest(buildings) b
    WHERE app_private.bank_rec_access_v1(o,b,a,'view') IS NOT TRUE) THEN RAISE insufficient_privilege; END IF;
  SELECT jsonb_object_agg(a::text||b::text,true) INTO access_map FROM unnest(buildings) b;
  show_members:=s.confirm_enabled AND NOT EXISTS (SELECT FROM unnest(buildings) b
    WHERE app_private.bank_rec_can_v1(o,'bank_reconcile.confirm',b,a) IS NOT TRUE);
  WITH tx AS MATERIALIZED (
    SELECT * FROM app_private.bank_rec_tx_v1(o,ARRAY[a])
  ), reps AS MATERIALIZED (
    SELECT DISTINCT ON (t.gid) t.* FROM tx t
    LEFT JOIN app_private.bank_links l ON l.organization_id=o AND l.tx_id=t.id AND l.closed_at IS NULL
    ORDER BY t.gid,(l.id IS NOT NULL) DESC,t.bank_time DESC,t.id
  ), targets AS MATERIALIZED (
    SELECT * FROM reps t WHERE t.day BETWEEN (f->>'from')::date AND (f->>'to')::date
      AND (NOT f ? 'amount' OR t.amount=(f->>'amount')::numeric)
      AND (NOT f ? 'txId' OR EXISTS (SELECT FROM tx x WHERE x.gid=t.gid AND x.id=(f->>'txId')::uuid))
  ), matched AS MATERIALIZED (
    SELECT * FROM app_private.bank_rec_match_v1(o,'tx',ARRAY(SELECT id FROM targets),NULL,d,spread,access_map) m
    WHERE (NOT f ? 'state' OR m.state=f->>'state') AND app_private.bank_rec_diff_v1(f,m.match)
  ), filtered AS MATERIALIZED (
    SELECT t.*,m.match,m.state
    FROM targets t JOIN matched m ON t.id=m.subject_id
  ), page AS MATERIALIZED (
    SELECT * FROM filtered t WHERE c IS NULL OR (t.at_time,t.id)<((c->>'at')::timestamptz,(c->>'id')::uuid)
    ORDER BY t.at_time DESC,t.id DESC LIMIT n
  ), hints AS MATERIALIZED (
    SELECT * FROM app_private.bank_rec_hints_v1(o,a,(SELECT jsonb_agg(jsonb_build_object(
      'tx',p.id,'day',p.day,'payer',p.payer,'money',p.amount)) FROM page p WHERE p.state='no_voucher'),
      buildings,contracts,invoices,parties)
  ), rendered AS MATERIALIZED (
    SELECT t.id,jsonb_build_object('groupId',t.gid,'txId',t.id,'amount',trunc(t.amount)::text,'at',t.at_time,'basis',t.snapshot->>'basis','payerName',t.payer,
      'match',CASE WHEN h.many THEN t.match||'{"missing":["room_unknown"],"reasons":["crm:many_same_due"]}'::jsonb
        WHEN h.tx IS NULL AND t.state='no_voucher' THEN jsonb_set(t.match,'{missing}','["room_unknown"]') ELSE t.match END,
      'roomHints',coalesce(h.hints,'[]'),
      'canOpen',h.tx IS NOT NULL AND jsonb_array_length(h.hints)=1 AND h.hints#>>'{0,reason}'<>'crm:due_only'
        AND (h.hints#>>'{0,canOpen}')::boolean,
      'members',CASE WHEN show_members THEN (SELECT jsonb_agg(jsonb_build_object('txId',x.id,'rev',x.rev,'dupState',x.dup_state,
        'usedByGroup',t.state IN ('linked','review_held') AND x.id<>t.id) ORDER BY x.id)
        FROM app_private.bank_transactions x WHERE x.organization_id=o AND x.group_id=t.gid AND x.state='active') END) AS item
    FROM page t LEFT JOIN hints h ON h.tx=t.id
  )
  SELECT jsonb_agg(jsonb_build_object('id',t.id,'at',t.at_time,'amount',t.amount,'state',t.state,'row',r.item)) INTO items
  FROM filtered t LEFT JOIN rendered r ON r.id=t.id;
  IF f ? 'txId' AND items IS NULL THEN RAISE insufficient_privilege; END IF;
  RETURN app_private.bank_rec_page_v1(items,c,n,token,app_private.bank_rec_coverage_v1(o,a,(f->>'from')::date,(f->>'to')::date));
END
$fn$;


-- Các lệnh ghi gọi sau lock_org, với quyền trên cả đích cũ và đích hiện tại.
CREATE OR REPLACE FUNCTION app_private.bank_rec_authorize_v1(o uuid,b uuid,a uuid)
RETURNS void LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  IF app_private.bank_rec_access_v1(o,b,a,'confirm') IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
  IF EXISTS (
    SELECT FROM unnest(ARRAY['bank_reconcile.view','bank_reconcile.confirm']) keys(k)
    WHERE (SELECT allowed FROM app_private.authorize_tenant_action_v3(auth.uid(),o,k,b,a)) IS NOT TRUE
  ) THEN RAISE insufficient_privilege; END IF;
END
$fn$;

CREATE OR REPLACE FUNCTION app_private.bank_rec_check_link_v1(o uuid,l app_private.bank_links)
RETURNS void LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE v public.income_expenses;
BEGIN
  SELECT * INTO v FROM public.income_expenses WHERE organization_id=o AND id=l.voucher_id;
  IF NOT FOUND OR l.organization_id IS DISTINCT FROM o OR app_private.ie_supplement_can_read_v1(v.id) IS NOT TRUE THEN
    RAISE insufficient_privilege;
  END IF;
  PERFORM app_private.bank_rec_authorize_v1(o,v.building_id,v.account_id);
  IF (v.building_id,v.account_id) IS DISTINCT FROM ((l.snapshot->'voucher'->>'building')::uuid,l.account_id) THEN
    PERFORM app_private.bank_rec_authorize_v1(o,(l.snapshot->'voucher'->>'building')::uuid,l.account_id);
  END IF;
END
$fn$;

CREATE OR REPLACE FUNCTION app_private.bank_rec_lock_v1(o uuid,vouchers uuid[],groups_in uuid[])
RETURNS void LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE vids uuid[]; gids uuid[]; batches uuid[]; pay_ids uuid[]; inv_ids uuid[]; book_ids uuid[]; receivers uuid[];
BEGIN
  SELECT vouchers||coalesce(array_agg(l.voucher_id),'{}'),groups_in||coalesce(array_agg(l.group_id),'{}')
    INTO vids,gids FROM app_private.bank_links l WHERE l.organization_id=o AND l.closed_at IS NULL
      AND (l.voucher_id=ANY(vouchers) OR l.group_id=ANY(groups_in));
  SELECT array_agg(v.payment_collection_id),array_agg(v.payment_id),array_agg(v.invoice_id),array_agg(v.account_id)
    INTO batches,pay_ids,inv_ids,book_ids FROM public.income_expenses v WHERE v.organization_id=o AND v.id=ANY(vids);
  SELECT array_agg(t.receiver_id),coalesce(book_ids,'{}')||coalesce(array_agg(t.account_id),'{}')
    INTO receivers,book_ids FROM app_private.bank_transactions t WHERE t.organization_id=o AND t.group_id=ANY(gids);
  -- Đường bổ sung/duyệt có thể giữ phiếu rồi xin SHARE công ty. Không xếp
  -- hàng sau người đang ghi tiền khi đã giữ khóa công ty. Vẫn lấy đủ FOR SHARE.
  PERFORM FROM public.invoice_payment_collections WHERE organization_id=o AND id=ANY(batches) ORDER BY id FOR SHARE NOWAIT;
  -- attach_payment_receipt_v1 giữ payment trước invoice, kể cả payment của đợt V5.
  -- Các đường V5 ghi/đảo đã tuần tự theo khóa công ty.
  PERFORM FROM public.payments WHERE organization_id=o AND id=ANY(pay_ids) ORDER BY id FOR SHARE NOWAIT;
  PERFORM FROM public.invoices WHERE organization_id=o AND id=ANY(inv_ids) ORDER BY id FOR SHARE NOWAIT;
  PERFORM FROM public.invoice_payment_tenders WHERE organization_id=o AND voucher_id=ANY(vids) ORDER BY id FOR SHARE NOWAIT;
  PERFORM FROM public.income_expenses WHERE organization_id=o AND id=ANY(vids) ORDER BY id FOR SHARE NOWAIT;
  PERFORM FROM public.income_expense_postings WHERE organization_id=o AND voucher_id=ANY(vids) ORDER BY id FOR SHARE NOWAIT;
  PERFORM FROM public.accounts WHERE organization_id=o AND id=ANY(book_ids) ORDER BY id FOR SHARE NOWAIT;
  PERFORM FROM app_private.bank_receivers WHERE organization_id=o AND id=ANY(receivers) ORDER BY id FOR UPDATE;
  PERFORM FROM app_private.bank_source_mappings WHERE organization_id=o AND receiver_id=ANY(receivers) ORDER BY id FOR UPDATE;
  PERFORM FROM app_private.bank_transactions WHERE organization_id=o AND group_id=ANY(gids) ORDER BY group_id,id FOR UPDATE;
  PERFORM FROM app_private.bank_links WHERE organization_id=o AND closed_at IS NULL
    AND (voucher_id=ANY(vids) OR group_id=ANY(gids)) ORDER BY id FOR UPDATE;
END
$fn$;

CREATE OR REPLACE FUNCTION app_private.bank_rec_expire_v1(o uuid,vouchers uuid[],groups_in uuid[])
RETURNS void LANGUAGE sql VOLATILE SET search_path=pg_catalog,pg_temp AS $fn$
  WITH expired AS (
    UPDATE app_private.bank_links l SET closed_at=clock_timestamp(),close_reason='expired',rev=l.rev+1
    FROM app_private.bank_rec_link_state_v1(o,ARRAY(SELECT k.id FROM app_private.bank_links k
      WHERE k.organization_id=o AND k.closed_at IS NULL AND (k.group_id=ANY(groups_in) OR k.voucher_id=ANY(vouchers)))) x
    WHERE x.link_id=l.id AND x.state='expired' AND l.organization_id=o AND l.closed_at IS NULL RETURNING l.id,l.rev
  )
  INSERT INTO app_private.bank_audit(organization_id,actor_id,action,target_id,before_rev,after_rev)
    SELECT o,auth.uid(),'expired',id,rev-1,rev FROM expired
$fn$;

-- Giữ thứ tự JOIN trong phạm vi quyết định để giới hạn thời gian lập kế hoạch
-- các phép kiểm quyền lặp lại dưới khóa. Dựng lại toàn bộ cạnh sau khi chờ.
CREATE OR REPLACE FUNCTION app_private.bank_rec_decide_v1(o uuid,q uuid,x jsonb,op text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog,pg_temp SET join_collapse_limit=1 AS $fn$
DECLARE actor uuid:=auth.uid(); h bytea:=sha256(convert_to(x::text,'UTF8')); s app_private.bank_settings;
  audit app_private.bank_audit; l app_private.bank_links; old_link app_private.bank_links;
  v public.income_expenses; t app_private.bank_transactions; r record; evidence record;
  vid uuid; tid uuid; d integer; spread numeric; reason_code text:=x->>'reason'; again boolean; st text;
  candidate jsonb; result jsonb; payer text; representative uuid; original_rev bigint; replacing boolean:=x ? 'replaceLinkId';
BEGIN
  IF actor IS NULL OR o IS NULL THEN RAISE insufficient_privilege; END IF;
  IF q IS NULL THEN RAISE invalid_parameter_value; END IF;
  IF op='confirm' THEN
    PERFORM app_private.bank_rec_input_v1(x,'{voucherId,txId,version,days,delta}','{reason,replaceLinkId,replaceRev}');
    IF (NOT replacing AND reason_code='wrong_pair') OR replacing<>(x ? 'replaceRev') OR (replacing AND reason_code IS NULL) OR
        reason_code NOT IN ('verified_independently','bank_reference','receipt_checked','wrong_pair') THEN RAISE invalid_parameter_value; END IF;
    vid:=(x->>'voucherId')::uuid; tid:=(x->>'txId')::uuid;
  ELSE
    PERFORM app_private.bank_rec_input_v1(x,'{action,linkId,rev,reason}','{}');
    IF x->>'action' NOT IN ('unlink','forget') OR reason_code NOT IN
      ('wrong_pair','wrong_payer','duplicate','receipt_changed','privacy','correction') THEN RAISE invalid_parameter_value; END IF;
  END IF;
  IF app_private.bank_rec_member_v1(o) IS NULL THEN RAISE insufficient_privilege; END IF;
  -- Kết nối vừa mở phải lập kế hoạch cho các hàm kiểm quyền và dò. Làm việc đó
  -- TRƯỚC khi giữ khóa công ty để người đang thu tiền không phải chờ. Kết quả ở đây
  -- bị bỏ đi: mọi phép kiểm và dò dưới khóa vẫn chạy lại đầy đủ.
  -- Chỉ gọi hàm STABLE. bank_rec_authorize_v1 khóa FOR SHARE dòng công ty, gọi ở đây
  -- thì hai người cùng ghép sẽ chờ lẫn nhau (40P01).
  IF op='confirm' AND EXISTS (SELECT FROM public.income_expenses z WHERE z.organization_id=o AND z.id=vid AND z.type='INCOME'
      AND app_private.bank_rec_access_v1(o,z.building_id,z.account_id,'confirm') AND app_private.ie_supplement_can_read_v1(z.id)) THEN
    PERFORM app_private.bank_rec_enabled_v1(o);
    PERFORM FROM app_private.bank_rec_match_v1(o,'voucher',ARRAY[vid],NULL,1,0);
    PERFORM FROM app_private.bank_rec_link_state_v1(o,ARRAY[vid]);
  END IF;
  PERFORM app_private.lock_org_for_decision_v1(o);
  IF auth.uid() IS NULL THEN RAISE insufficient_privilege; END IF;
  s:=app_private.bank_rec_enabled_v1(o);
  IF NOT s.confirm_enabled THEN RAISE insufficient_privilege; END IF;
  SELECT * INTO audit FROM app_private.bank_audit WHERE organization_id=o AND action=op AND request_id=q;
  again:=FOUND;
  IF again AND (audit.actor_id IS DISTINCT FROM actor OR audit.input_hash IS DISTINCT FROM h) THEN RAISE SQLSTATE 'PT409'; END IF;

  IF op='confirm' THEN
    SELECT * INTO v FROM public.income_expenses WHERE organization_id=o AND id=vid AND type='INCOME';
    IF NOT FOUND OR app_private.ie_supplement_can_read_v1(vid) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
    PERFORM app_private.bank_rec_authorize_v1(o,v.building_id,v.account_id);
    SELECT * INTO t FROM app_private.bank_transactions WHERE organization_id=o AND id=tid;
    IF NOT FOUND OR (t.account_id<>v.account_id AND NOT again) THEN RAISE insufficient_privilege; END IF;
    IF replacing THEN
      SELECT * INTO old_link FROM app_private.bank_links WHERE organization_id=o AND id=(x->>'replaceLinkId')::uuid
        AND (voucher_id=vid OR group_id=t.group_id);
      PERFORM app_private.bank_rec_check_link_v1(o,old_link);
    END IF;
  ELSE
    SELECT * INTO l FROM app_private.bank_links WHERE organization_id=o AND id=(x->>'linkId')::uuid;
    PERFORM app_private.bank_rec_check_link_v1(o,l);
    vid:=l.voucher_id; t.group_id:=l.group_id;
  END IF;
  IF again THEN
    SELECT * INTO l FROM app_private.bank_links WHERE organization_id=o AND id=audit.target_id;
    PERFORM app_private.bank_rec_check_link_v1(o,l);
  ELSE
    PERFORM app_private.bank_rec_lock_v1(o,ARRAY[vid],ARRAY[t.group_id]);
    IF op='confirm' THEN
      SELECT * INTO v FROM public.income_expenses WHERE organization_id=o AND id=vid AND type='INCOME';
      IF NOT FOUND OR v.account_id<>t.account_id OR app_private.ie_supplement_can_read_v1(vid) IS NOT TRUE THEN
        RAISE insufficient_privilege;
      END IF;
      PERFORM app_private.bank_rec_authorize_v1(o,v.building_id,v.account_id);
      PERFORM app_private.bank_rec_expire_v1(o,ARRAY[vid],ARRAY[t.group_id]);
      SELECT * INTO l FROM app_private.bank_links WHERE organization_id=o AND voucher_id=vid AND tx_id=tid AND closed_at IS NULL;
      IF replacing OR NOT FOUND OR (SELECT state FROM app_private.bank_rec_link_state_v1(o,ARRAY[l.id]))<>'linked' THEN
        d:=greatest(s.days,(x->>'days')::integer); spread:=greatest(s.max_delta,(x->>'delta')::numeric);
        SELECT m.match INTO result FROM app_private.bank_rec_match_v1(o,'voucher',ARRAY[vid],NULL,d,spread) m;
        SELECT e INTO candidate FROM jsonb_array_elements(result->'candidates') e WHERE e->>'txId'=tid::text;
        IF candidate->>'version' IS DISTINCT FROM x->>'version' THEN RAISE SQLSTATE 'PT409'; END IF;
        IF replacing THEN
          SELECT * INTO old_link FROM app_private.bank_links WHERE organization_id=o AND id=(x->>'replaceLinkId')::uuid;
          PERFORM app_private.bank_rec_check_link_v1(o,old_link);
          IF old_link.rev<>(x->>'replaceRev')::bigint OR old_link.closed_at IS NOT NULL THEN RAISE SQLSTATE 'PT409'; END IF;
          UPDATE app_private.bank_links SET closed_at=clock_timestamp(),closed_by=actor,close_reason='replaced',
            unlink_request_id=q,rev=rev+1 WHERE id=old_link.id AND organization_id=o;
          SELECT m.match INTO result FROM app_private.bank_rec_match_v1(o,'voucher',ARRAY[vid],NULL,d,spread) m;
          SELECT e INTO candidate FROM jsonb_array_elements(result->'candidates') e WHERE e->>'txId'=tid::text;
        END IF;
        IF (candidate->>'selectable')::boolean IS NOT TRUE OR result->>'state' NOT IN ('suggested','review')
          OR (result->>'state'='review' AND (reason_code IS NULL OR NOT (result->'conflicts' ? 'crm:ambiguous'))) THEN
          RAISE SQLSTATE 'PT409';
        END IF;
        SELECT * INTO r FROM app_private.bank_rec_receipts_v1(o,ARRAY[v.account_id],'-infinity','infinity',ARRAY[vid]) WHERE id=vid;
        SELECT * INTO evidence FROM app_private.bank_rec_tx_v1(o,ARRAY[v.account_id],ARRAY[tid]) WHERE id=tid;
        IF r.eligibility IS DISTINCT FROM 'eligible' OR evidence.id IS NULL OR evidence.conflict OR r.amount<>evidence.amount
          OR abs(r.day-evidence.day)>d THEN RAISE SQLSTATE 'PT409'; END IF;
        -- Học theo hợp đồng và phòng tại ngày chuyển. Đại diện chỉ để lưu dấu.
        SELECT evidence.payer,p.id INTO payer,representative
        FROM public.contracts h JOIN public.rooms rm ON rm.id=h.room_id AND rm.organization_id=o
        LEFT JOIN public.contract_customers cc ON cc.contract_id=h.id AND cc.organization_id=o AND cc.is_representative
        LEFT JOIN public.customers p ON p.id=cc.customer_id AND p.organization_id=o AND p.deleted_at IS NULL
        WHERE h.id=v.contract_id AND h.organization_id=o AND h.room_id=v.room_id AND h.deleted_at IS NULL
          AND rm.building_id=v.building_id AND rm.deleted_at IS NULL AND h.status<>'DRAFT'
          AND evidence.day BETWEEN h.start_date AND coalesce(h.actual_end_date,h.end_date);
        INSERT INTO app_private.bank_links(organization_id,tx_id,group_id,voucher_id,tender_id,payment_id,account_id,snapshot,
          confirmed_by,request_id,input_hash,payer_name,payer_source,contract_id,customer_id,room_id)
        VALUES(o,tid,evidence.gid,vid,(r.snapshot->>'tender')::uuid,v.payment_id,v.account_id,
          jsonb_build_object('voucher',r.snapshot,'tx',evidence.snapshot),actor,q,h,payer,
          CASE WHEN payer IS NOT NULL THEN 'bank' END,v.contract_id,representative,v.room_id)
        RETURNING * INTO l;
      ELSE
        PERFORM app_private.bank_rec_check_link_v1(o,l);
      END IF;
    ELSE
      SELECT * INTO l FROM app_private.bank_links WHERE organization_id=o AND id=(x->>'linkId')::uuid;
      PERFORM app_private.bank_rec_check_link_v1(o,l);
      IF l.closed_at IS NOT NULL OR l.rev<>(x->>'rev')::bigint THEN RAISE SQLSTATE 'PT409'; END IF;
      original_rev:=l.rev;
      IF x->>'action'='unlink' THEN
        UPDATE app_private.bank_links SET rev=rev+1,closed_at=clock_timestamp(),closed_by=actor,
          close_reason=reason_code,unlink_request_id=q WHERE id=l.id AND organization_id=o RETURNING * INTO l;
      ELSE
        IF l.forgotten_at IS NOT NULL THEN RAISE SQLSTATE 'PT409'; END IF;
        UPDATE app_private.bank_links SET rev=rev+1,forgotten_at=clock_timestamp(),forgotten_by=actor,payer_name=NULL,
          payer_source=NULL WHERE id=l.id AND organization_id=o RETURNING * INTO l;
      END IF;
    END IF;
    INSERT INTO app_private.bank_audit(organization_id,actor_id,action,target_id,request_id,input_hash,reason,before_rev,after_rev,meta)
      VALUES(o,actor,op,l.id,q,h,reason_code,original_rev,l.rev,jsonb_strip_nulls(jsonb_build_object(
        'action',coalesce(x->>'action',op),'replaced',old_link.id,'previousRev',old_link.rev)));
  END IF;
  SELECT state INTO st FROM app_private.bank_rec_link_state_v1(o,ARRAY[l.id]);
  RETURN jsonb_build_object('ok',true,'data',jsonb_build_object('linkId',l.id,'rev',l.rev,'state',st,'replayed',again));
EXCEPTION WHEN unique_violation OR lock_not_available THEN RAISE SQLSTATE 'PT409';
END
$fn$;

CREATE OR REPLACE FUNCTION public.bank_rec_confirm_v1(o uuid,q uuid,x jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  IF auth.uid() IS NULL THEN RAISE insufficient_privilege; END IF;
  RETURN app_private.bank_rec_decide_v1(o,q,x,'confirm');
END
$fn$;

CREATE OR REPLACE FUNCTION public.bank_rec_link_action_v1(o uuid,q uuid,x jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  IF auth.uid() IS NULL THEN RAISE insufficient_privilege; END IF;
  RETURN app_private.bank_rec_decide_v1(o,q,x,'link_action');
END
$fn$;

CREATE OR REPLACE FUNCTION public.bank_rec_duplicates_v1(o uuid,q uuid,x jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE actor uuid:=auth.uid(); h bytea:=sha256(convert_to(x::text,'UTF8')); s app_private.bank_settings;
  audit app_private.bank_audit; gids uuid[]; tids uuid[]; a uuid; b uuid; part jsonb; pieces uuid[]; assigned uuid;
  buildings uuid[]; groups_out jsonb:='[]'; expected jsonb; l app_private.bank_links; n integer; again boolean;
BEGIN
  IF actor IS NULL OR o IS NULL THEN RAISE insufficient_privilege; END IF;
  PERFORM app_private.bank_rec_input_v1(x,'{groupIds,txRevs,partitions,reason}','{}');
  IF q IS NULL OR x->>'reason' NOT IN ('different_transactions','same_transaction','correction') THEN RAISE invalid_parameter_value; END IF;
  gids:=ARRAY(SELECT v::uuid FROM jsonb_array_elements_text(x->'groupIds') v);
  tids:=ARRAY(SELECT v::uuid FROM jsonb_array_elements(x->'partitions') p CROSS JOIN LATERAL jsonb_array_elements_text(p) v);
  IF cardinality(tids) NOT BETWEEN 1 AND 100 OR cardinality(tids)<>(SELECT count(DISTINCT id) FROM unnest(tids) id) THEN
    RAISE invalid_parameter_value;
  END IF;
  IF app_private.bank_rec_member_v1(o) IS NULL THEN RAISE insufficient_privilege; END IF;
  PERFORM app_private.lock_org_for_decision_v1(o);
  IF auth.uid() IS NULL THEN RAISE insufficient_privilege; END IF;
  s:=app_private.bank_rec_enabled_v1(o);
  IF NOT s.confirm_enabled THEN RAISE insufficient_privilege; END IF;
  SELECT * INTO audit FROM app_private.bank_audit WHERE organization_id=o AND action='duplicates' AND request_id=q;
  again:=FOUND;
  SELECT t.account_id INTO a FROM app_private.bank_transactions t WHERE t.id=tids[1] AND t.organization_id=o;
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  buildings:=ARRAY(SELECT app_private.bank_rec_buildings_v1(o,a));
  IF cardinality(buildings)=0 THEN RAISE insufficient_privilege; END IF;
  FOREACH b IN ARRAY buildings LOOP
    PERFORM app_private.bank_rec_authorize_v1(o,b,a);
  END LOOP;
  IF EXISTS (SELECT FROM unnest(tids) AS input(tx) WHERE NOT EXISTS (
    SELECT FROM app_private.bank_transactions t WHERE t.id=input.tx AND t.organization_id=o AND t.account_id=a)) THEN
    RAISE insufficient_privilege;
  END IF;
  IF again THEN
    IF audit.actor_id IS DISTINCT FROM actor OR audit.input_hash IS DISTINCT FROM h THEN RAISE SQLSTATE 'PT409'; END IF;
    groups_out:=audit.meta->'groups';
    gids:=ARRAY(SELECT DISTINCT t.group_id FROM app_private.bank_transactions t WHERE t.organization_id=o AND t.id=ANY(tids));
  ELSE
    IF (SELECT count(DISTINCT t.group_id) FROM app_private.bank_transactions t
        WHERE t.organization_id=o AND t.account_id=a AND t.group_id=ANY(gids))<>cardinality(gids) THEN RAISE insufficient_privilege; END IF;
    PERFORM app_private.bank_rec_lock_v1(o,'{}',gids);
    PERFORM app_private.bank_rec_expire_v1(o,'{}',gids);
  END IF;
  FOR l IN SELECT * FROM app_private.bank_links WHERE organization_id=o AND group_id=ANY(gids) AND closed_at IS NULL LOOP
    PERFORM app_private.bank_rec_check_link_v1(o,l);
  END LOOP;
  IF NOT again THEN
    SELECT jsonb_object_agg(t.id::text,t.rev),count(DISTINCT (t.receiver_id,t.account_id,t.amount)) INTO expected,n
    FROM app_private.bank_transactions t WHERE t.organization_id=o AND t.group_id=ANY(gids) AND t.state='active';
    IF n<>1 OR expected IS DISTINCT FROM x->'txRevs'
       OR NOT expected ?& ARRAY(SELECT id::text FROM unnest(tids) id)
       OR (SELECT count(*) FROM jsonb_object_keys(expected))<>cardinality(tids)
       OR (SELECT count(*) FROM app_private.bank_rec_tx_v1(o,ARRAY[a]) t WHERE t.id=ANY(tids))<>cardinality(tids)
       OR EXISTS (SELECT FROM app_private.bank_transactions t WHERE t.organization_id=o AND t.group_id=ANY(gids)
         AND t.state='held') THEN RAISE SQLSTATE 'PT409'; END IF;

    -- Tin yếu nối nhiều nhóm phải xét đủ các nhóm liên quan trong cùng quyết định.
    -- Không thể giải phóng một bên của xung đột mã, kể cả ở ngoài cửa sổ ngày.
    IF EXISTS (SELECT FROM app_private.bank_transactions t WHERE t.organization_id=o
        AND t.id=ANY(tids) AND t.dup_state='conflict') AND (
      cardinality(gids)<2 OR x->>'reason'<>'correction' OR EXISTS (
        SELECT FROM app_private.bank_transactions u JOIN app_private.bank_transactions v
          ON v.organization_id=o AND v.receiver_id=u.receiver_id AND v.state<>'retired' AND NOT v.id=ANY(tids)
        WHERE u.organization_id=o AND u.id=ANY(tids) AND
          ((v.ref_type=u.ref_type AND v.ref_code=u.ref_code) OR
           (v.amount=u.amount AND abs(extract(epoch FROM v.effective_at-u.effective_at))<=
             CASE WHEN v.bank_at IS NULL OR u.bank_at IS NULL THEN 86400 ELSE 300 END))))
    THEN RAISE SQLSTATE 'PT409'; END IF;

    FOR part IN SELECT * FROM jsonb_array_elements(x->'partitions') LOOP
      pieces:=ARRAY(SELECT id::uuid FROM jsonb_array_elements_text(part) id);
      IF cardinality(pieces)=0 THEN RAISE invalid_parameter_value; END IF;
      -- Không tách cùng mã mạnh, không nối hai số dư hay hai mã mạnh khác nhau.
      IF EXISTS (SELECT FROM app_private.bank_transactions u JOIN app_private.bank_transactions v
          ON v.organization_id=o AND v.id=ANY(tids) AND u.id<>v.id
        WHERE u.organization_id=o AND u.id=ANY(pieces) AND
          ((v.id=ANY(pieces) AND ((u.balance_label=v.balance_label AND u.balance_scope=v.balance_scope AND u.balance_tag<>v.balance_tag) OR (u.ref_type=v.ref_type AND u.ref_code<>v.ref_code)))
           OR (NOT v.id=ANY(pieces) AND u.ref_type=v.ref_type AND u.ref_code=v.ref_code))) THEN RAISE SQLSTATE 'PT409'; END IF;
      SELECT count(*),(array_agg(k.group_id))[1] INTO n,assigned FROM app_private.bank_links k
        WHERE k.organization_id=o AND k.closed_at IS NULL AND k.tx_id=ANY(pieces);
      IF n>1 THEN RAISE SQLSTATE 'PT409'; END IF;
      assigned:=coalesce(assigned,gen_random_uuid());
      UPDATE app_private.bank_transactions SET group_id=assigned,rev=rev+1,
        dup_state=CASE WHEN cardinality(pieces)=1 THEN 'single' ELSE 'merged' END
      WHERE organization_id=o AND id=ANY(pieces);
      groups_out:=groups_out||jsonb_build_object('groupId',assigned,'txIds',part);
    END LOOP;
    INSERT INTO app_private.bank_audit(organization_id,actor_id,action,target_id,request_id,input_hash,reason,meta)
      VALUES(o,actor,'duplicates',a,q,h,x->>'reason',jsonb_build_object('before',gids,'groups',groups_out));
  END IF;
  RETURN jsonb_build_object('ok',true,'data',jsonb_build_object('groups',groups_out,'replayed',again));
EXCEPTION WHEN data_exception THEN RAISE EXCEPTION 'Invalid input' USING ERRCODE='22023';
  WHEN unique_violation OR lock_not_available THEN RAISE SQLSTATE 'PT409';
END
$fn$;

-- Vỏ INVOKER chỉ dò bằng khóa UUID. Để core kiểm tham số và trả mã lỗi chung
-- kể cả khi ID sai dạng, không ném lỗi ép kiểu kèm dữ liệu đầu vào.
CREATE OR REPLACE FUNCTION app_private.bank_rec_probe_core_v1(o uuid,x jsonb)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public
BEGIN ATOMIC
  SELECT app_private.bank_rec_preview_core_v1(o,x,
    EXISTS (SELECT FROM public.invoices i WHERE i.organization_id=o AND i.id=CASE WHEN pg_input_is_valid(x->>'invoiceId','uuid') THEN (x->>'invoiceId')::uuid END)
    AND EXISTS (SELECT FROM public.accounts a WHERE a.organization_id=o AND a.id=CASE WHEN pg_input_is_valid(x->>'accountId','uuid') THEN (x->>'accountId')::uuid END));
END;

-- Chờ hạn mức trước khi chụp quyền RLS. VOLATILE lấy snapshot mới sau khi chờ.
CREATE OR REPLACE FUNCTION public.bank_rec_preview_v1(o uuid,x jsonb)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public
BEGIN ATOMIC
  WITH gate AS MATERIALIZED (SELECT pg_advisory_xact_lock(hashtextextended(o::text||auth.uid()::text,0)))
  SELECT app_private.bank_rec_probe_core_v1(o,x) FROM gate;
END;

CREATE OR REPLACE FUNCTION public.bank_rec_detail_v1(o uuid,x jsonb)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public
BEGIN ATOMIC
  SELECT app_private.bank_rec_detail_core_v1(o,x,
    ARRAY(SELECT v.id FROM public.income_expenses v WHERE v.organization_id=o
      AND (v.id=CASE WHEN pg_input_is_valid(x->>'voucherId','uuid') THEN (x->>'voucherId')::uuid END
        OR v.payment_collection_id=CASE WHEN pg_input_is_valid(x->>'collectionId','uuid') THEN (x->>'collectionId')::uuid END)),
    ARRAY(SELECT a.id FROM public.accounts a WHERE a.organization_id=o),
    EXISTS (SELECT FROM public.invoice_payment_collections c JOIN public.invoices i ON i.id=c.invoice_id AND i.organization_id=o
      WHERE c.organization_id=o AND c.id=CASE WHEN pg_input_is_valid(x->>'collectionId','uuid') THEN (x->>'collectionId')::uuid END
        AND c.actor_id=auth.uid() AND i.id=CASE WHEN pg_input_is_valid(x->>'invoiceId','uuid') THEN (x->>'invoiceId')::uuid END));
END;

CREATE OR REPLACE FUNCTION public.bank_rec_vouchers_v1(o uuid,f jsonb,c jsonb,n integer)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public
BEGIN ATOMIC
  SELECT app_private.bank_rec_vouchers_core_v1(o,f,c,n,
    CASE WHEN f ? 'voucherIds' THEN
      ARRAY(SELECT v.id FROM public.phieu_thu_chi_v1 v
        WHERE v.organization_id=o AND v.type='INCOME' AND v.deleted_at IS NULL AND NOT v.phieu_noi_bo
          AND v.id=ANY(ARRAY(SELECT CASE WHEN pg_input_is_valid(item,'uuid') THEN item::uuid END
            FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(f->'voucherIds')='array'
              THEN f->'voucherIds' ELSE '[]'::jsonb END) x(item))))
    ELSE
      ARRAY(SELECT v.id FROM public.phieu_thu_chi_v1 v
        WHERE v.organization_id=o AND v.type='INCOME' AND v.deleted_at IS NULL AND NOT v.phieu_noi_bo
          AND v.ngay_tien::text BETWEEN f->>'from' AND f->>'to')
    END,
    ARRAY(SELECT a.id FROM public.accounts a WHERE a.organization_id=o));
END;

CREATE OR REPLACE FUNCTION public.bank_rec_incoming_v1(o uuid,f jsonb,c jsonb,n integer)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public
BEGIN ATOMIC
  SELECT app_private.bank_rec_incoming_core_v1(o,f,c,n,
    ARRAY(SELECT a.id FROM public.accounts a WHERE a.organization_id=o),
    ARRAY(SELECT h.id FROM public.contracts h
      JOIN public.rooms r ON r.id=h.room_id AND r.organization_id=o WHERE h.organization_id=o),
    ARRAY(SELECT i.id FROM public.invoices i WHERE i.organization_id=o AND i.deleted_at IS NULL
      AND i.status IN ('APPROVED','PARTIAL_PAID','OVERDUE') AND i.total_amount>coalesce(i.paid_amount,0)),
    ARRAY(SELECT cc.id FROM public.contract_customers cc JOIN public.customers p ON p.id=cc.customer_id
      WHERE cc.organization_id=o AND p.organization_id=o AND p.deleted_at IS NULL));
END;

ALTER FUNCTION app_private.bank_rec_guard_v1() OWNER TO postgres;
ALTER FUNCTION app_private.bank_rec_member_v1(uuid) OWNER TO postgres;
ALTER FUNCTION app_private.bank_rec_can_v1(uuid,text,uuid,uuid) OWNER TO postgres;
ALTER FUNCTION app_private.bank_rec_access_v1(uuid,uuid,uuid,text) OWNER TO postgres;
ALTER FUNCTION app_private.bank_rec_buildings_v1(uuid,uuid) OWNER TO postgres;
ALTER FUNCTION app_private.bank_rec_tail_v1(text,text) OWNER TO postgres;
ALTER FUNCTION app_private.bank_rec_payer_v1(text) OWNER TO postgres;
ALTER FUNCTION app_private.bank_rec_windows_v1(uuid,uuid,date[],date[]) OWNER TO postgres;
ALTER FUNCTION app_private.bank_rec_name_v1(text) OWNER TO postgres;
ALTER FUNCTION app_private.bank_rec_receipts_v1(uuid,uuid[],date,date,uuid[],numeric[]) OWNER TO postgres;
ALTER FUNCTION app_private.bank_rec_tx_v1(uuid,uuid[],uuid[]) OWNER TO postgres;
ALTER FUNCTION app_private.bank_rec_link_state_v1(uuid,uuid[]) OWNER TO postgres;
ALTER FUNCTION app_private.bank_rec_coverage_v1(uuid,uuid,date,date) OWNER TO postgres;
ALTER FUNCTION app_private.bank_rec_match_v1(uuid,text,uuid[],jsonb,integer,numeric,jsonb) OWNER TO postgres;
ALTER FUNCTION app_private.bank_rec_redact_v1(jsonb) OWNER TO postgres;
ALTER FUNCTION app_private.bank_rec_input_v1(jsonb,text[],text[]) OWNER TO postgres;
ALTER FUNCTION app_private.bank_rec_enabled_v1(uuid) OWNER TO postgres;
ALTER FUNCTION public.bank_rec_settings_v1(uuid,uuid,jsonb) OWNER TO postgres;
ALTER FUNCTION app_private.bank_rec_preview_core_v1(uuid,jsonb,boolean) OWNER TO postgres;
ALTER FUNCTION app_private.bank_rec_probe_core_v1(uuid,jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.bank_rec_probe_core_v1(uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION app_private.bank_rec_probe_core_v1(uuid,jsonb) TO authenticated;
ALTER FUNCTION public.bank_rec_preview_v1(uuid,jsonb) OWNER TO postgres;
ALTER FUNCTION app_private.bank_rec_detail_core_v1(uuid,jsonb,uuid[],uuid[],boolean) OWNER TO postgres;
ALTER FUNCTION public.bank_rec_detail_v1(uuid,jsonb) OWNER TO postgres;
ALTER FUNCTION app_private.bank_rec_page_check_v1(uuid,jsonb,jsonb,integer,boolean) OWNER TO postgres;
ALTER FUNCTION app_private.bank_rec_page_v1(jsonb,jsonb,integer,text,jsonb) OWNER TO postgres;
ALTER FUNCTION app_private.bank_rec_diff_v1(jsonb,jsonb) OWNER TO postgres;
ALTER FUNCTION app_private.bank_rec_vouchers_core_v1(uuid,jsonb,jsonb,integer,uuid[],uuid[]) OWNER TO postgres;
ALTER FUNCTION public.bank_rec_vouchers_v1(uuid,jsonb,jsonb,integer) OWNER TO postgres;
ALTER FUNCTION app_private.bank_rec_hints_v1(uuid,uuid,jsonb,uuid[],uuid[],uuid[],uuid[]) OWNER TO postgres;
ALTER FUNCTION app_private.bank_rec_incoming_core_v1(uuid,jsonb,jsonb,integer,uuid[],uuid[],uuid[],uuid[]) OWNER TO postgres;
ALTER FUNCTION public.bank_rec_incoming_v1(uuid,jsonb,jsonb,integer) OWNER TO postgres;
ALTER FUNCTION app_private.bank_rec_authorize_v1(uuid,uuid,uuid) OWNER TO postgres;
ALTER FUNCTION app_private.bank_rec_check_link_v1(uuid,app_private.bank_links) OWNER TO postgres;
ALTER FUNCTION app_private.bank_rec_lock_v1(uuid,uuid[],uuid[]) OWNER TO postgres;
ALTER FUNCTION app_private.bank_rec_expire_v1(uuid,uuid[],uuid[]) OWNER TO postgres;
ALTER FUNCTION app_private.bank_rec_decide_v1(uuid,uuid,jsonb,text) OWNER TO postgres;
ALTER FUNCTION public.bank_rec_confirm_v1(uuid,uuid,jsonb) OWNER TO postgres;
ALTER FUNCTION public.bank_rec_link_action_v1(uuid,uuid,jsonb) OWNER TO postgres;
ALTER FUNCTION public.bank_rec_duplicates_v1(uuid,uuid,jsonb) OWNER TO postgres;

REVOKE ALL ON FUNCTION app_private.bank_rec_guard_v1() FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.bank_rec_member_v1(uuid) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.bank_rec_can_v1(uuid,text,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.bank_rec_access_v1(uuid,uuid,uuid,text) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.bank_rec_buildings_v1(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.bank_rec_tail_v1(text,text) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.bank_rec_payer_v1(text) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.bank_rec_windows_v1(uuid,uuid,date[],date[]) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.bank_rec_name_v1(text) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.bank_rec_receipts_v1(uuid,uuid[],date,date,uuid[],numeric[]) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.bank_rec_tx_v1(uuid,uuid[],uuid[]) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.bank_rec_link_state_v1(uuid,uuid[]) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.bank_rec_coverage_v1(uuid,uuid,date,date) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.bank_rec_match_v1(uuid,text,uuid[],jsonb,integer,numeric,jsonb) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.bank_rec_redact_v1(jsonb) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.bank_rec_input_v1(jsonb,text[],text[]) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.bank_rec_enabled_v1(uuid) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.bank_rec_settings_v1(uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.bank_rec_preview_core_v1(uuid,jsonb,boolean) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.bank_rec_preview_v1(uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.bank_rec_detail_core_v1(uuid,jsonb,uuid[],uuid[],boolean) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.bank_rec_detail_v1(uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.bank_rec_page_check_v1(uuid,jsonb,jsonb,integer,boolean) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.bank_rec_page_v1(jsonb,jsonb,integer,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.bank_rec_diff_v1(jsonb,jsonb) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.bank_rec_vouchers_core_v1(uuid,jsonb,jsonb,integer,uuid[],uuid[]) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.bank_rec_vouchers_v1(uuid,jsonb,jsonb,integer) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.bank_rec_hints_v1(uuid,uuid,jsonb,uuid[],uuid[],uuid[],uuid[]) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.bank_rec_incoming_core_v1(uuid,jsonb,jsonb,integer,uuid[],uuid[],uuid[],uuid[]) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.bank_rec_incoming_v1(uuid,jsonb,jsonb,integer) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.bank_rec_authorize_v1(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.bank_rec_check_link_v1(uuid,app_private.bank_links) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.bank_rec_lock_v1(uuid,uuid[],uuid[]) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.bank_rec_expire_v1(uuid,uuid[],uuid[]) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.bank_rec_decide_v1(uuid,uuid,jsonb,text) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.bank_rec_confirm_v1(uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.bank_rec_link_action_v1(uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.bank_rec_duplicates_v1(uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.bank_rec_settings_v1(uuid,uuid,jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION app_private.bank_rec_preview_core_v1(uuid,jsonb,boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.bank_rec_preview_v1(uuid,jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION app_private.bank_rec_detail_core_v1(uuid,jsonb,uuid[],uuid[],boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.bank_rec_detail_v1(uuid,jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION app_private.bank_rec_vouchers_core_v1(uuid,jsonb,jsonb,integer,uuid[],uuid[]) TO authenticated;
GRANT EXECUTE ON FUNCTION public.bank_rec_vouchers_v1(uuid,jsonb,jsonb,integer) TO authenticated;
GRANT EXECUTE ON FUNCTION app_private.bank_rec_incoming_core_v1(uuid,jsonb,jsonb,integer,uuid[],uuid[],uuid[],uuid[]) TO authenticated;
GRANT EXECUTE ON FUNCTION public.bank_rec_incoming_v1(uuid,jsonb,jsonb,integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.bank_rec_confirm_v1(uuid,uuid,jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.bank_rec_link_action_v1(uuid,uuid,jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.bank_rec_duplicates_v1(uuid,uuid,jsonb) TO authenticated;

DO $verify$
DECLARE t text; rel regclass; k text;
BEGIN
  FOREACH t IN ARRAY ARRAY['bank_settings','bank_receivers','bank_source_mappings','bank_source_gaps',
    'bank_transactions','bank_transaction_events','bank_links','bank_probes','bank_audit'] LOOP
    rel:=('app_private.'||t)::regclass;
    IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid=rel)
       OR EXISTS (SELECT FROM unnest(ARRAY['authenticated','anon','service_role']) r
                  WHERE has_table_privilege(r,rel,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'))
       OR (t<>'bank_transaction_events' AND NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid=rel
           AND tgfoid='app_private.autofill_org_strict()'::regprocedure AND tgenabled='O')) THEN
      RAISE EXCEPTION 'Bank table isolation: %',t;
    END IF;
  END LOOP;
  FOREACH k IN ARRAY ARRAY['view','confirm'] LOOP
    IF NOT EXISTS (SELECT FROM public.permission_definitions WHERE key='bank_reconcile.'||k
      AND resource='bank_reconcile' AND action=k AND permission_domain='TENANT' AND sensitivity='MANAGE'
      AND scope_match_mode='ANY_MATCH' AND scope_kinds='{ORGANIZATION}' AND required_dimensions='{}'
      AND NOT requires_cashbook_possession AND accepted_possession_kinds='{}') THEN
      RAISE EXCEPTION 'Bank permission mismatch';
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM pg_index WHERE indexrelid IN ('app_private.bank_open_tx'::regclass,
    'app_private.bank_open_group'::regclass,'app_private.bank_open_voucher'::regclass)
    AND indisunique AND indisvalid AND pg_get_expr(indpred,indrelid)='(closed_at IS NULL)')<>3 THEN
    RAISE EXCEPTION 'Missing bank link invariant';
  END IF;
  IF has_schema_privilege('authenticated','app_private','USAGE') OR has_schema_privilege('anon','app_private','USAGE') THEN
    RAISE EXCEPTION 'Private schema exposed';
  END IF;
  IF EXISTS (SELECT FROM pg_proc p JOIN pg_namespace ns ON ns.oid=p.pronamespace
      WHERE ns.nspname IN ('public','app_private') AND p.proname=ANY(ARRAY[
        'bank_rec_event_guard_v1','bank_rec_owner_v1','bank_rec_visible_v1','bank_rec_guard_v1','bank_rec_member_v1','bank_rec_can_v1','bank_rec_access_v1',
        'bank_rec_tail_v1','bank_rec_payer_v1','bank_rec_windows_v1','bank_rec_buildings_v1','bank_rec_name_v1','bank_rec_excluded_v1','bank_rec_receipts_v1',
        'bank_rec_tx_v1','bank_rec_link_state_v1','bank_rec_coverage_v1','bank_rec_match_v1',
        'bank_rec_redact_v1','bank_rec_input_v1','bank_rec_enabled_v1','bank_rec_settings_v1',
        'bank_rec_probe_core_v1','bank_rec_preview_core_v1','bank_rec_preview_v1','bank_rec_detail_core_v1','bank_rec_detail_v1',
        'bank_rec_page_check_v1','bank_rec_page_v1','bank_rec_diff_v1','bank_rec_vouchers_core_v1',
        'bank_rec_vouchers_v1','bank_rec_hints_v1','bank_rec_incoming_core_v1','bank_rec_incoming_v1',
        'bank_rec_authorize_v1','bank_rec_check_link_v1','bank_rec_lock_v1','bank_rec_expire_v1',
        'bank_rec_decide_v1','bank_rec_confirm_v1','bank_rec_link_action_v1','bank_rec_duplicates_v1'])
      AND (p.proowner<>CASE WHEN p.proname='bank_rec_visible_v1' THEN 'ie_detail_reader'::regrole ELSE 'postgres'::regrole END OR has_function_privilege('anon',p.oid,'EXECUTE')
        OR has_function_privilege('service_role',p.oid,'EXECUTE')
        OR has_function_privilege('authenticated',p.oid,'EXECUTE')<>(ns.nspname='public' OR p.proname LIKE '%_core_v1'))) THEN
    RAISE EXCEPTION 'Bank function ACL mismatch';
  END IF;
END
$verify$;
