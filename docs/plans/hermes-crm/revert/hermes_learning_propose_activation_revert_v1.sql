-- REVERT of 20261205164035_hermes_learning_propose_activation_v1.sql — prepared 05/12/2026 next to the forward file; NOT a migration
-- (docs/plans/hermes-crm/revert/). Returns learning.propose (Đợt 5 bot Zalo, company rules, docs/plans/hermes-crm/HOC-CO-KIEM-DUYET.md
-- mục 7) to its state BEFORE the activation:
--  (1) assistant.learning_propose OFF again (as seeded by 20261205153214) ⇒ inherit_crm connections lose the key (projection trigger);
--  (2) the learning.propose policy row is deleted ⇒ the action leaves the live SQL catalog (the shared guard refuses it).
-- Not touched: proposals already created (pending ones stay reviewable on the web and through learning.decide), active company rules and
-- keywords already approved (stop them on the web if needed), receipts and audit rows.
-- Legacy fence (NEN-CHUNG-THAO-TAC-GHI.md mục 8.3): refuses while an ACTIVE legacy_allowlist connection still holds
-- assistant.learning_propose (its token renewal is checked against the registry and would start failing).
-- TO APPLY: copy into supabase/migrations under the name `node scripts/tao-ten-migration.mjs hermes_learning_propose_activation_revert_v1`
-- gives; add its provenance entry and doc counts like the forward file; TEST lane, then production. Idempotent.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';

DO $revert_propose$
DECLARE
  required_keys constant text[]:=ARRAY['assistant.learning_propose'];
  legacy int;
BEGIN
  IF to_regclass('app_private.hermes_capabilities') IS NULL OR to_regclass('app_private.hermes_connections') IS NULL
    OR to_regclass('app_private.hermes_action_policies') IS NULL THEN
    RAISE EXCEPTION 'hermes_learning_propose_revert_dependencies_missing';
  END IF;
  PERFORM 1 FROM app_private.hermes_capabilities WHERE capability=ANY(required_keys) ORDER BY capability FOR UPDATE;
  IF (SELECT count(*) FROM app_private.hermes_capabilities WHERE capability=ANY(required_keys) AND mode='action')<>1 THEN
    RAISE EXCEPTION 'hermes_learning_propose_revert_registry_invalid';
  END IF;
  SELECT count(*) INTO legacy FROM app_private.hermes_connections h
   WHERE h.state='ACTIVE' AND h.permission_mode='legacy_allowlist' AND h.action_capabilities && required_keys;
  IF legacy>0 THEN
    RAISE EXCEPTION 'hermes_learning_propose_revert_blocked: % kết nối legacy_allowlist ACTIVE còn giữ assistant.learning_propose',legacy
      USING HINT='Thu hẹp, chuyển inherit_crm hoặc thu hồi các kết nối đó trước; tắt registry sẽ làm gia hạn token của chúng thất bại.';
  END IF;

  DELETE FROM app_private.hermes_action_policies WHERE action='learning.propose';
  UPDATE app_private.hermes_capabilities SET enabled=false
    WHERE capability=ANY(required_keys) AND mode='action' AND enabled;

  IF EXISTS(SELECT 1 FROM app_private.hermes_capabilities WHERE capability=ANY(required_keys) AND mode='action' AND enabled)
    OR EXISTS(SELECT 1 FROM app_private.hermes_action_policies WHERE action='learning.propose') THEN
    RAISE EXCEPTION 'hermes_learning_propose_revert_incomplete';
  END IF;
END
$revert_propose$;
COMMIT;
NOTIFY pgrst,'reload schema';
