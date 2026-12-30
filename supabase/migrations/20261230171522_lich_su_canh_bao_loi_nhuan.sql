-- Căn cứ rà lợi nhuận, độc lập với thi hành lệnh chi. Mỗi thay đổi là một phiên bản.
-- Bản chốt lưu căn cứ đã đọc, kể cả khi người chốt không được xem chi tiết hạn mức.
-- Gỡ giao diện không cần xóa lịch sử. Không ghi vào số tiền, kỳ hay quyền duyệt.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS app_private.profit_alert_rules (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  building_id uuid NOT NULL REFERENCES public.buildings(id) ON DELETE CASCADE,
  fee_category text NOT NULL CHECK (fee_category IN ('tien_nha','dien','nuoc','internet','quan_ly','ve_sinh','cong_an','rac','thang_may','invoice','meter')),
  effective_month date NOT NULL CHECK (extract(day FROM effective_month)=1),
  due_day smallint CHECK (due_day BETWEEN 1 AND 31),
  suggested_amount numeric(15,0) CHECK (suggested_amount > 0 AND suggested_amount < 1000000000000000),
  applicable boolean,
  reason text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 1 AND 300),
  actor_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (fee_category NOT IN ('invoice','meter') OR (suggested_amount IS NULL AND applicable IS NULL))
);
CREATE INDEX IF NOT EXISTS profit_alert_rule_period_idx ON app_private.profit_alert_rules
  (organization_id, building_id, fee_category, effective_month DESC, id DESC);
ALTER TABLE app_private.profit_alert_rules ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app_private.profit_alert_rules FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS profit_alert_rules_org ON app_private.profit_alert_rules;
CREATE TRIGGER profit_alert_rules_org BEFORE INSERT ON app_private.profit_alert_rules
  FOR EACH ROW EXECUTE FUNCTION app_private.autofill_org_strict();

CREATE TABLE IF NOT EXISTS app_private.profit_alert_snapshots (
  revision_id uuid PRIMARY KEY REFERENCES public.profit_close_revisions(id) ON DELETE CASCADE,
  rules jsonb NOT NULL CHECK (jsonb_typeof(rules)='array')
);
ALTER TABLE app_private.profit_alert_snapshots ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app_private.profit_alert_snapshots FROM PUBLIC, anon, authenticated, service_role;

-- Mốc quan sát chung. Không đọc lại hay cập nhật dữ liệu cũ khi triển khai.
CREATE TABLE IF NOT EXISTS app_private.profit_alert_legacy_start (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  started_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE app_private.profit_alert_legacy_start ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app_private.profit_alert_legacy_start FROM PUBLIC,anon,authenticated,service_role;

-- Chỉ ghi biến động. fee_category NULL là danh sách khoản ẩn của tòa.
-- Không đặt FK ngược về dữ liệu nguồn để việc nhập, xóa và chuyển khóa
-- không phụ thuộc thứ tự nhập nhà, tổ chức, người dùng hay tài khoản phí.
CREATE TABLE IF NOT EXISTS app_private.profit_alert_legacy_changes (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  organization_id uuid NOT NULL,
  building_id uuid NOT NULL,
  fee_category text,
  old_amount numeric,
  new_amount numeric,
  old_hidden text[],
  new_hidden text[],
  actor_id uuid DEFAULT auth.uid(),
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((fee_category IS NULL AND old_hidden IS NOT NULL AND new_hidden IS NOT NULL
           AND old_amount IS NULL AND new_amount IS NULL)
      OR (fee_category IS NOT NULL AND old_hidden IS NULL AND new_hidden IS NULL))
);
CREATE INDEX IF NOT EXISTS profit_alert_legacy_changes_idx ON app_private.profit_alert_legacy_changes
  (organization_id,building_id,fee_category,changed_at DESC,id DESC);
ALTER TABLE app_private.profit_alert_legacy_changes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app_private.profit_alert_legacy_changes FROM PUBLIC,anon,authenticated,service_role;
DROP TRIGGER IF EXISTS profit_alert_legacy_org ON app_private.profit_alert_legacy_changes;
CREATE TRIGGER profit_alert_legacy_org BEFORE INSERT ON app_private.profit_alert_legacy_changes
  FOR EACH ROW EXECUTE FUNCTION app_private.autofill_org_strict();

CREATE OR REPLACE FUNCTION app_private.profit_alert_watch_legacy_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $fn$
DECLARE
  o_org uuid; n_org uuid; o_house uuid; n_house uuid;
  o_fee text; n_fee text;
  o_amount numeric; n_amount numeric;
  o_hidden text[]; n_hidden text[];
  v_hidden boolean:=TG_TABLE_NAME='buildings';
  v_time timestamptz:=clock_timestamp();
BEGIN
  IF TG_OP<>'INSERT' THEN
    o_org:=OLD.organization_id;
    IF v_hidden THEN
      o_house:=OLD.id;
      o_hidden:=COALESCE(OLD.hidden_fixed_expenses,'{}'::text[]);
    ELSIF OLD.deleted_at IS NULL AND OLD.fee_category IS NOT NULL THEN
      o_house:=OLD.building_id; o_fee:=OLD.fee_category; o_amount:=OLD.default_amount;
    END IF;
  END IF;
  IF TG_OP<>'DELETE' THEN
    n_org:=NEW.organization_id;
    IF v_hidden THEN
      n_house:=NEW.id;
      n_hidden:=COALESCE(NEW.hidden_fixed_expenses,'{}'::text[]);
    ELSIF NEW.deleted_at IS NULL AND NEW.fee_category IS NOT NULL THEN
      n_house:=NEW.building_id; n_fee:=NEW.fee_category; n_amount:=NEW.default_amount;
    END IF;
  END IF;
  -- Khi đổi tòa, công ty hoặc loại phí, ghi tách hai phía, không mang giá
  -- và danh sách khoản ẩn của tòa cũ sang lịch sử tòa mới.
  IF (o_org,o_house,o_fee) IS DISTINCT FROM (n_org,n_house,n_fee) THEN
    IF o_org IS NOT NULL AND o_house IS NOT NULL
        AND (o_amount IS NOT NULL OR cardinality(o_hidden)>0) THEN
      INSERT INTO app_private.profit_alert_legacy_changes
        (organization_id,building_id,fee_category,old_amount,old_hidden,new_hidden,changed_at)
      VALUES (o_org,o_house,o_fee,o_amount,o_hidden,CASE WHEN v_hidden THEN '{}'::text[] END,v_time);
    END IF;
    o_amount:=NULL;
    o_hidden:=CASE WHEN v_hidden THEN '{}'::text[] END;
  END IF;
  IF n_org IS NOT NULL AND n_house IS NOT NULL AND
     (o_amount IS DISTINCT FROM n_amount OR o_hidden IS DISTINCT FROM n_hidden) THEN
    INSERT INTO app_private.profit_alert_legacy_changes
      (organization_id,building_id,fee_category,old_amount,new_amount,old_hidden,new_hidden,changed_at)
    VALUES (n_org,n_house,n_fee,o_amount,n_amount,o_hidden,n_hidden,v_time);
  END IF;
  RETURN NULL;
END
$fn$;
ALTER FUNCTION app_private.profit_alert_watch_legacy_v1() OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.profit_alert_watch_legacy_v1() FROM PUBLIC,anon,authenticated,service_role;
DROP TRIGGER IF EXISTS profit_alert_watch_fee ON public.building_fee_accounts;
CREATE TRIGGER profit_alert_watch_fee
  AFTER INSERT OR DELETE OR UPDATE OF organization_id,building_id,fee_category,default_amount,deleted_at
  ON public.building_fee_accounts FOR EACH ROW EXECUTE FUNCTION app_private.profit_alert_watch_legacy_v1();
DROP TRIGGER IF EXISTS profit_alert_watch_hidden ON public.buildings;
CREATE TRIGGER profit_alert_watch_hidden
  AFTER INSERT OR DELETE OR UPDATE OF organization_id,id,hidden_fixed_expenses
  ON public.buildings FOR EACH ROW EXECUTE FUNCTION app_private.profit_alert_watch_legacy_v1();
INSERT INTO app_private.profit_alert_legacy_start(singleton) VALUES(true) ON CONFLICT DO NOTHING;

-- Dùng giá trị sau thay đổi cuối cùng trước 00:00 đầu tháng kế tiếp ở Việt Nam.
-- Nếu chưa phát sinh thay đổi, dùng giá trị trước lần đầu hoặc cấu hình đang có.
-- NULL sau khi xóa một giá là dữ liệu hợp lệ, không được nhặt giá của tháng sau.
CREATE OR REPLACE FUNCTION app_private.profit_alert_legacy_v1(
  p_org uuid,p_house uuid,p_month date,k text,p_current_amount numeric,p_current_hidden boolean)
RETURNS TABLE(default_amount numeric,hidden boolean,history_incomplete boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $fn$
  WITH bound AS (
    SELECT (p_month+interval '1 month') AT TIME ZONE 'Asia/Ho_Chi_Minh' AS cutoff
  )
  SELECT CASE WHEN a.id IS NOT NULL THEN a.new_amount
              WHEN f.id IS NOT NULL THEN f.old_amount ELSE p_current_amount END,
         COALESCE(CASE WHEN h.id IS NOT NULL THEN k=ANY(h.new_hidden)
                       WHEN g.id IS NOT NULL THEN k=ANY(g.old_hidden) ELSE p_current_hidden END,false),
         COALESCE(bound.cutoff<=s.started_at,true)
    FROM bound
    LEFT JOIN app_private.profit_alert_legacy_start s ON s.singleton
    LEFT JOIN LATERAL (
      SELECT e.id,e.new_amount FROM app_private.profit_alert_legacy_changes e
      WHERE e.organization_id=p_org AND e.building_id=p_house AND e.fee_category=k AND e.changed_at<bound.cutoff
      ORDER BY e.changed_at DESC,e.id DESC LIMIT 1
    ) a ON true
    LEFT JOIN LATERAL (
      SELECT e.id,e.old_amount FROM app_private.profit_alert_legacy_changes e
      WHERE a.id IS NULL AND e.organization_id=p_org AND e.building_id=p_house AND e.fee_category=k
      ORDER BY e.changed_at,e.id LIMIT 1
    ) f ON true
    LEFT JOIN LATERAL (
      SELECT e.id,e.new_hidden FROM app_private.profit_alert_legacy_changes e
      WHERE e.organization_id=p_org AND e.building_id=p_house AND e.fee_category IS NULL AND e.changed_at<bound.cutoff
      ORDER BY e.changed_at DESC,e.id DESC LIMIT 1
    ) h ON true
    LEFT JOIN LATERAL (
      SELECT e.id,e.old_hidden FROM app_private.profit_alert_legacy_changes e
      WHERE h.id IS NULL AND e.organization_id=p_org AND e.building_id=p_house AND e.fee_category IS NULL
      ORDER BY e.changed_at,e.id LIMIT 1
    ) g ON true
$fn$;
ALTER FUNCTION app_private.profit_alert_legacy_v1(uuid,uuid,date,text,numeric,boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.profit_alert_legacy_v1(uuid,uuid,date,text,numeric,boolean) FROM PUBLIC,anon,authenticated,service_role;

-- Cùng ưu tiên như Chi phí theo tòa. Hàm nội bộ chỉ được gọi cho nhà đã kiểm quyền
-- hoặc từ bản ghi revision của chính máy chủ. Không dùng số dư sau các lần giữ chỗ.
CREATE OR REPLACE FUNCTION app_private.profit_alert_basis_v1(p_org uuid,p_house uuid,p_month date)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $fn$
 WITH kinds(k) AS (VALUES ('tien_nha'),('dien'),('nuoc'),('internet'),('quan_ly'),('ve_sinh'),('cong_an'),('rac'),('thang_may'),('invoice'),('meter')),
 src AS (
   SELECT b.id, k, r.id AS rule_id, r.due_day, r.applicable, r.suggested_amount,
     COALESCE(r.suggested_amount, hist.default_amount) AS suggestion,
     COALESCE(NOT r.applicable, hist.hidden, false) AS hidden,
     hist.history_incomplete AS legacy_incomplete,
     CASE WHEN k NOT IN ('invoice','meter') AND app_private.spend_route_v1(p_org)='CANONICAL'
           AND app_private.spend_switch_on_v1(p_org,b.id,k,p_month) THEN t.mode END AS mode,
     pv.amount AS price, pv.id AS price_id, cm.amount AS commitment, cm.id AS commitment_id,
     cv.ceiling_amount AS ceiling, cv.max_ratio_to_billed AS ratio, cv.id AS ceiling_id
   FROM public.buildings b CROSS JOIN kinds
   LEFT JOIN LATERAL (
     SELECT a.* FROM app_private.profit_alert_rules a
     WHERE a.organization_id=p_org AND a.building_id=p_house AND a.fee_category=k AND a.effective_month<=p_month
     ORDER BY a.effective_month DESC,a.id DESC LIMIT 1
   ) r ON true
   LEFT JOIN public.building_fee_accounts f ON f.organization_id=p_org AND f.building_id=p_house
      AND f.fee_category=k AND f.deleted_at IS NULL
   LEFT JOIN LATERAL app_private.profit_alert_legacy_v1(p_org,p_house,p_month,k,f.default_amount,
     COALESCE(k=ANY(b.hidden_fixed_expenses),false)) hist ON true
   LEFT JOIN LATERAL (
     SELECT CASE WHEN count(DISTINCT t.spend_mode)>1 THEN 'AMBIGUOUS' ELSE min(t.spend_mode) END AS mode
     FROM public.income_expense_types t
     WHERE t.organization_id=p_org AND t.type='expense' AND t.fee_category=k AND t.archived_at IS NULL
       AND (k NOT IN ('dien','nuoc') OR public.nrm_vn(t.name)=CASE WHEN k='dien' THEN 'dong tien dien' ELSE 'dong tien nuoc' END)
   ) t ON true
   LEFT JOIN LATERAL (
     SELECT p.amount,p.id FROM app_private.special_fee_price_versions p WHERE p.organization_id=p_org AND p.building_id=p_house
       AND p.fee_category=k AND p.status='PUBLISHED' AND p.effective_from_month<=p_month
     ORDER BY p.effective_from_month DESC LIMIT 1
   ) pv ON true
   LEFT JOIN app_private.spend_commitments cm ON cm.organization_id=p_org AND cm.building_id=p_house
     AND cm.fee_category=k AND cm.status='PUBLISHED' AND cm.period_month=p_month
   LEFT JOIN LATERAL (
     SELECT c.id,c.ceiling_amount,c.max_ratio_to_billed FROM app_private.utility_ceiling_versions c
     WHERE c.organization_id=p_org AND (c.building_id=p_house OR c.building_id IS NULL)
       AND c.utility_type=CASE k WHEN 'dien' THEN 'ELECTRIC' WHEN 'nuoc' THEN 'WATER' END
       AND c.status='PUBLISHED' AND c.effective_from_month<=p_month
     ORDER BY (c.building_id IS NOT NULL) DESC,c.effective_from_month DESC LIMIT 1
   ) cv ON true
   WHERE b.id=p_house AND b.organization_id=p_org
 ), resolved AS (
    SELECT src.*,CASE WHEN mode='AMBIGUOUS' THEN 'UNVERIFIED'
      WHEN mode='CAM_KET' AND commitment IS NOT NULL THEN 'COMMITMENT'
      WHEN mode='TRAN' AND k IN ('dien','nuoc') THEN CASE WHEN ceiling IS NULL THEN 'UNVERIFIED' ELSE 'CEILING' END
      WHEN price IS NOT NULL AND k NOT IN ('dien','nuoc') THEN 'PUBLISHED'
      ELSE 'SUGGESTION' END AS basis FROM src
 )
 SELECT COALESCE(jsonb_agg(jsonb_build_object(
  'buildingId',id,'feeCategory',k,'dueDay',due_day,'notApplicable',hidden,'defaultAmount',suggestion,
  'applicable',applicable,'suggestedAmount',suggested_amount,'ruleId',COALESCE(rule_id,0)::text,
  'publishedAmount',CASE WHEN k NOT IN ('dien','nuoc') THEN price END,
  'priceId',CASE WHEN k NOT IN ('dien','nuoc') THEN price_id::text END,
  'inherited',k NOT IN ('invoice','meter') AND (applicable IS NULL OR (suggested_amount IS NULL AND price IS NULL)),
  'legacyIncomplete',COALESCE(legacy_incomplete,false),
  'basis',basis,'amount',CASE basis WHEN 'PUBLISHED' THEN price WHEN 'COMMITMENT' THEN commitment WHEN 'CEILING' THEN ceiling END,
  'ceilingRatioPending',COALESCE(mode='TRAN' AND ratio IS NOT NULL,false),
  'sourceId',CASE basis WHEN 'PUBLISHED' THEN price_id::text WHEN 'COMMITMENT' THEN commitment_id::text WHEN 'CEILING' THEN ceiling_id::text END
 ) ORDER BY k),'[]'::jsonb) FROM resolved
$fn$;

CREATE OR REPLACE FUNCTION app_private.profit_alert_capture_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE
  v_rules jsonb;
BEGIN
  -- Chốt lại trực tiếp dùng chính căn cứ đã hiển thị khi rà bản đang khóa.
  -- Sau mở khóa hoặc đặt lại, lấy căn cứ hiện hành như lúc đọc kỳ mở.
  IF NEW.operation='RECLOSE' THEN
    SELECT s.rules INTO v_rules
    FROM public.profit_close_revisions r
    LEFT JOIN app_private.profit_alert_snapshots s ON s.revision_id=r.id
    WHERE r.organization_id=NEW.organization_id AND r.building_id=NEW.building_id
      AND r.period_month=NEW.period_month AND r.revision_number<NEW.revision_number
    ORDER BY r.revision_number DESC,r.created_at DESC LIMIT 1;
  END IF;
  INSERT INTO app_private.profit_alert_snapshots(revision_id,rules)
    VALUES (NEW.id,COALESCE(v_rules,app_private.profit_alert_basis_v1(NEW.organization_id,NEW.building_id,NEW.period_month)));
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  -- Căn cứ phụ trợ không được làm hỏng lần chốt. Thiếu bản lưu sẽ hiện rõ ở màn xem lại.
  RAISE WARNING 'profit_alert_snapshot_unavailable [%]',SQLSTATE;
  RETURN NEW;
END
$fn$;
DROP TRIGGER IF EXISTS profit_alert_capture ON public.profit_close_revisions;
CREATE TRIGGER profit_alert_capture AFTER INSERT ON public.profit_close_revisions
  FOR EACH ROW WHEN (NEW.operation IN ('CLOSE','RECLOSE')) EXECUTE FUNCTION app_private.profit_alert_capture_v1();

CREATE OR REPLACE FUNCTION public.profit_alert_settings_v1(p_org uuid,p_month date,p_house uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE
  v_manage boolean;
  v_rows jsonb;
  v_history jsonb := '[]'::jsonb;
BEGIN
  IF p_org IS NULL OR p_month IS NULL OR extract(day FROM p_month)<>1 THEN
    RAISE EXCEPTION 'Thiếu công ty hoặc sai kỳ áp dụng' USING ERRCODE='22023';
  END IF;
  IF auth.uid() IS NULL OR NOT COALESCE(p_org=ANY(public.my_org_ids()) OR public.is_super_admin(),false) THEN
    RAISE EXCEPTION 'Không có quyền xem công ty' USING ERRCODE='42501';
  END IF;
  v_manage:=COALESCE(public.is_super_admin() OR app_private.ie_actor_is_company_owner_v1(p_org,auth.uid()),false);
  WITH houses AS MATERIALIZED (
    SELECT b.id FROM public.buildings b
    WHERE b.organization_id=p_org AND b.deleted_at IS NULL AND NOT b.is_virtual
      AND (p_house IS NULL OR b.id=p_house) AND COALESCE(public.can_access_building(b.id),false)
  ), sources AS MATERIALIZED (
    SELECT h.id,app_private.profit_month_locked_v1(h.id,p_month) AS locked,s.rules IS NOT NULL AS frozen,
      COALESCE(r.created_at >= (SELECT started_at FROM app_private.profit_alert_legacy_start WHERE singleton),true) AS after_start,
      COALESCE(s.rules,app_private.profit_alert_basis_v1(p_org,h.id,p_month)) AS rules
    FROM houses h LEFT JOIN LATERAL (
      SELECT x.id,x.created_at FROM public.profit_close_revisions x
       WHERE x.organization_id=p_org AND x.building_id=h.id AND x.period_month=p_month
       ORDER BY x.revision_number DESC,x.created_at DESC LIMIT 1
    ) r ON true
    LEFT JOIN app_private.profit_alert_snapshots s ON s.revision_id=r.id
  ), safe AS (
    SELECT a.id,a.frozen,a.locked,a.after_start,
      -- Cùng phiên bản cho mọi vai trò. Không dùng số tiền giới hạn để tạo dấu.
      md5((e.item-'amount'-'ceilingRatioPending'-'legacyIncomplete')::text) AS version,
      CASE WHEN NOT v_manage AND e.item->>'basis' IN ('COMMITMENT','CEILING','UNVERIFIED')
        THEN (e.item-'sourceId') || jsonb_build_object('amount',NULL,'basis','UNVERIFIED','ceilingRatioPending',false)
        ELSE e.item END AS item
    FROM sources a CROSS JOIN LATERAL jsonb_array_elements(a.rules) e(item)
  )
  SELECT COALESCE(jsonb_agg((item-'sourceId'-'priceId'-'legacyIncomplete'-'inherited') || jsonb_build_object(
    'canReadLimits',v_manage,'version',version,'locked',locked,
    'historyIncomplete',(locked AND NOT frozen AND after_start)
      OR (COALESCE((item->>'inherited')::boolean,true)
        AND ((locked AND NOT frozen) OR COALESCE((item->>'legacyIncomplete')::boolean,false)))) ORDER BY id,item->>'feeCategory'),'[]'::jsonb)
  INTO v_rows FROM safe;
  IF p_house IS NOT NULL AND jsonb_array_length(v_rows)=0 THEN
    RAISE EXCEPTION 'Không có quyền xem nhà' USING ERRCODE='42501';
  END IF;
  IF p_house IS NOT NULL AND v_manage THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object('feeCategory',a.fee_category,'month',a.effective_month,
      'by',app_private.ie_actor_display_name_v1(a.actor_id),'at',a.created_at,'reason',a.reason,'dueDay',a.due_day,
      'applicable',a.applicable,'suggestedAmount',a.suggested_amount) ORDER BY a.id DESC),'[]'::jsonb)
      INTO v_history FROM app_private.profit_alert_rules a WHERE a.organization_id=p_org AND a.building_id=p_house;
  END IF;
  RETURN jsonb_build_object('org',p_org,'month',p_month,'canManage',v_manage,'rows',v_rows,'history',v_history);
END
$fn$;

CREATE OR REPLACE FUNCTION public.profit_alert_rule_save_v1(p_org uuid,p_house uuid,p_month date,p_fee text,p_due integer,
  p_amount numeric,p_active boolean,p_reason text,p_expected text)
RETURNS text LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' SET lock_timeout='5s'
AS $fn$
DECLARE
  v_last bigint;
  v_new bigint;
BEGIN
  IF auth.uid() IS NULL OR NOT COALESCE(public.is_super_admin() OR app_private.ie_actor_is_company_owner_v1(p_org,auth.uid()),false)
    OR NOT EXISTS (SELECT FROM public.buildings b WHERE b.id=p_house AND b.organization_id=p_org
      AND b.deleted_at IS NULL AND NOT b.is_virtual AND COALESCE(public.can_access_building(b.id),false)) THEN
    RAISE EXCEPTION 'Không có quyền sửa quy tắc nhà này' USING ERRCODE='42501';
  END IF;
  IF p_month IS NULL OR extract(day FROM p_month)<>1 OR p_fee IS NULL OR p_amount<>round(p_amount)
     OR NULLIF(btrim(p_reason),'') IS NULL THEN
    RAISE EXCEPTION 'Kiểm tra kỳ, khoản, giá và lý do' USING ERRCODE='22023';
  END IF;
  -- Cùng thứ tự khóa công ty/tháng với close và unlock. Sau khi chờ phải kiểm tra lại trạng thái kỳ.
  PERFORM pg_advisory_xact_lock(hashtext(p_org::text),hashtext(p_month::text));
  PERFORM pg_advisory_xact_lock(hashtextextended('profit-alert:'||p_house::text,0));
  IF app_private.profit_month_locked_v1(p_house,p_month) THEN
    RAISE EXCEPTION 'Tháng đã chốt. Chọn tháng hiệu lực khác.' USING ERRCODE='22023';
  END IF;
  SELECT id INTO v_last FROM app_private.profit_alert_rules WHERE organization_id=p_org AND building_id=p_house
    AND fee_category=p_fee AND effective_month<=p_month ORDER BY effective_month DESC,id DESC LIMIT 1;
  IF COALESCE(v_last,0)::text IS DISTINCT FROM p_expected THEN
    RAISE EXCEPTION 'Quy tắc đã đổi. Tải lại trước khi lưu.' USING ERRCODE='PT409';
  END IF;
  INSERT INTO app_private.profit_alert_rules(organization_id,building_id,fee_category,effective_month,due_day,
    suggested_amount,applicable,reason,actor_id)
  VALUES (p_org,p_house,p_fee,p_month,p_due,p_amount,p_active,btrim(p_reason),auth.uid()) RETURNING id INTO v_new;
  RETURN v_new::text;
END
$fn$;
ALTER FUNCTION app_private.profit_alert_basis_v1(uuid,uuid,date) OWNER TO postgres;
ALTER FUNCTION app_private.profit_alert_capture_v1() OWNER TO postgres;
ALTER FUNCTION public.profit_alert_settings_v1(uuid,date,uuid) OWNER TO postgres;
ALTER FUNCTION public.profit_alert_rule_save_v1(uuid,uuid,date,text,integer,numeric,boolean,text,text) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.profit_alert_basis_v1(uuid,uuid,date) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.profit_alert_capture_v1() FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.profit_alert_settings_v1(uuid,date,uuid) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.profit_alert_rule_save_v1(uuid,uuid,date,text,integer,numeric,boolean,text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.profit_alert_settings_v1(uuid,date,uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.profit_alert_rule_save_v1(uuid,uuid,date,text,integer,numeric,boolean,text,text) TO authenticated;
COMMIT;
