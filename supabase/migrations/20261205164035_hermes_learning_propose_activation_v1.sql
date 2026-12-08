-- Hermes: bật learning.propose — Đợt 5 bot Zalo, QUY TẮC CÔNG TY (docs/plans/hermes-crm/HOC-CO-KIEM-DUYET.md mục 7).
-- Thứ tự phát hành: 20261205153214_hermes_learning_company_rules_v1 đã áp (bước con learning.propose, lõi áp quy tắc, kho quy tắc chữ, khoá
-- assistant.learning_propose seed TẮT); web đã promote (nhãn khoá, hai loại đề xuất mới, tab Bài học có "Quy tắc đang áp dụng");
-- connector có trang learning bản mới (learning.propose, nhãn loại mới của tin tối — thiếu nhãn thì tin tối 21:00 hỏng — và companyRules
-- của crm_auth_context) chạy với cấu hình host `"actionPages": [..., "learning"]`; RỒI mới áp file này; sau đó skill chuẩn ihome-crm-bai-hoc
-- / ihome-crm-ghi-chung và SOUL (điều phối viên).
-- File này:
--  (1) chèn ĐÚNG một dòng chính sách: learning.propose reversible + always, quyền CRM buildings.view (mọi nhân viên có; bước SQL chỉ tạo
--      đề xuất CHỜ, luôn xem trước dù chính sách là gì). Dòng có sẵn khác bản này (ON CONFLICT giữ dòng cũ) hoặc thao tác khác dùng khoá
--      này ⇒ dừng, không nhận im lặng;
--  (2) bật khoá assistant.learning_propose.
-- Không đổi quyền CRM, chính sách công ty, loại trừ hay phạm vi kết nối: RPC trang vẫn giao registry ∩ trần công ty ∩ khoá kết nối ∩ quyền
-- CRM thật mỗi lượt. Trigger hermes_registry_projection_v2 chiếu lại khoá cho kết nối inherit_crm; kết nối legacy_allowlist giữ nguyên.
-- Idempotent (INSERT … ON CONFLICT DO NOTHING; UPDATE … AND NOT enabled), không DROP, không ghi bảng nghiệp vụ. Lùi:
-- docs/plans/hermes-crm/revert/hermes_learning_propose_activation_revert_v1.sql (tắt khoá + xoá dòng; rào legacy_allowlist).
-- Chưa áp TEST/production.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='120s';

DO $activate_propose$
DECLARE
  required_keys constant text[]:=ARRAY['assistant.learning_propose'];
  signature text;
BEGIN
  IF to_regclass('app_private.hermes_capabilities') IS NULL
    OR to_regclass('app_private.hermes_connections') IS NULL
    OR to_regclass('app_private.hermes_action_policies') IS NULL
    OR to_regclass('app_private.hermes_action_receipts') IS NULL
    OR to_regclass('app_private.hermes_learning_proposals') IS NULL
    OR to_regclass('app_private.hermes_company_rules') IS NULL THEN
    RAISE EXCEPTION 'hermes_learning_propose_activation_dependencies_missing';
  END IF;

  FOREACH signature IN ARRAY ARRAY[
    -- Khung thao tác chung (M1).
    'public.hermes_action_capabilities_v1(uuid)',
    'public.hermes_action_status_v1(jsonb,uuid)',
    'app_private.hermes_action_guard_v1(jsonb,text)',
    'app_private.hermes_action_receipt_begin_v1(jsonb,text,uuid,jsonb)',
    'app_private.hermes_action_receipt_finish_v1(jsonb,text,uuid,jsonb,text,text)',
    'app_private.hermes_action_reason_v1(text,text,text)',
    -- RPC trang và tầng DEFINER nó gắn OID; bước con learning.propose + lõi áp quy tắc (20261205153214).
    'public.hermes_learning_action_v1(jsonb,text,text,uuid,jsonb,jsonb,text)',
    'app_private.hermes_learning_action_step_v1(jsonb,text,text,uuid,jsonb,jsonb,text)',
    'app_private.hermes_learning_propose_step_v1(jsonb,text,uuid,jsonb,jsonb,text)',
    'app_private.hermes_learning_apply_v1(uuid,uuid,uuid[],text,text,uuid,text)',
    'app_private.hermes_company_rules_guard_v1()',
    'public.hermes_company_rules_v1(uuid)',
    -- Chiếu lại khoá cho kết nối inherit_crm.
    'app_private.hermes_refresh_registry_projection_v2()',
    'app_private.hermes_project_connection_limits_v2()'
  ] LOOP
    IF to_regprocedure(signature) IS NULL THEN
      RAISE EXCEPTION 'hermes_learning_propose_activation_function_missing: %',signature;
    END IF;
  END LOOP;

  IF NOT EXISTS(SELECT 1 FROM pg_trigger
    WHERE tgrelid='app_private.hermes_capabilities'::regclass
      AND tgname='hermes_registry_projection_v2' AND NOT tgisinternal AND tgenabled='O'
      AND tgfoid='app_private.hermes_refresh_registry_projection_v2()'::regprocedure)
    OR NOT EXISTS(SELECT 1 FROM pg_trigger
    WHERE tgrelid='app_private.hermes_connections'::regclass
      AND tgname='hermes_connection_limits_projection_v2' AND NOT tgisinternal AND tgenabled='O'
      AND tgfoid='app_private.hermes_project_connection_limits_v2()'::regprocedure) THEN
    RAISE EXCEPTION 'hermes_learning_propose_activation_projection_missing';
  END IF;

  PERFORM 1 FROM app_private.hermes_capabilities
    WHERE capability=ANY(required_keys) ORDER BY capability FOR UPDATE;
  IF (SELECT count(*) FROM app_private.hermes_capabilities
      WHERE capability=ANY(required_keys) AND mode='action')<>1 THEN
    RAISE EXCEPTION 'hermes_learning_propose_activation_registry_invalid';
  END IF;

  INSERT INTO app_private.hermes_action_policies(action,capability,crm_permission,action_class,confirm,private_only) VALUES
    ('learning.propose','assistant.learning_propose','buildings.view','reversible','always',true)
    ON CONFLICT(action) DO NOTHING;
  IF (SELECT count(*) FROM app_private.hermes_action_policies
      WHERE (action,capability,crm_permission,action_class,confirm,private_only) IN (
        ('learning.propose','assistant.learning_propose','buildings.view','reversible','always',true)))<>1
    OR EXISTS(SELECT 1 FROM app_private.hermes_action_policies
      WHERE capability=ANY(required_keys) AND action<>'learning.propose') THEN
    RAISE EXCEPTION 'hermes_learning_propose_activation_policy_invalid';
  END IF;

  UPDATE app_private.hermes_capabilities SET enabled=true
    WHERE capability=ANY(required_keys) AND mode='action' AND NOT enabled;

  IF (SELECT count(*) FROM app_private.hermes_capabilities
      WHERE capability=ANY(required_keys) AND mode='action' AND enabled)<>1 THEN
    RAISE EXCEPTION 'hermes_learning_propose_activation_incomplete';
  END IF;
END
$activate_propose$;
COMMIT;
NOTIFY pgrst,'reload schema';
