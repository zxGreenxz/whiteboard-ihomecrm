-- Lập tối đa 30 phiếu chi từ một bản xem trước. Guard nằm trong hàm giải dưới
-- RLS, trước khi giải từng dòng. Giữ toàn bộ quy tắc hạch toán của bản 20261027140949.
DO $patch$
DECLARE
  resolver constant regprocedure := 'app_private.hermes_expense_resolve_core_v1(uuid,uuid[],text,jsonb)'::regprocedure;
  old_guard constant text := $guard$jsonb_array_length(p_params->'items') NOT BETWEEN 1 AND 5 THEN$guard$;
  new_guard constant text := $guard$jsonb_array_length(p_params->'items') NOT BETWEEN 1 AND 30 THEN$guard$;
  old_digest constant text := '4bd5eb7c0ffd8a7af7dc82fb83f3a90b';
  new_digest constant text := '5432d22759a7ae6b9c05ec06b8ea96d6';
  current_digest text;
BEGIN
  SELECT md5(replace(prosrc, chr(13), '')) INTO STRICT current_digest
    FROM pg_catalog.pg_proc WHERE oid = resolver;
  IF current_digest = new_digest THEN RETURN; END IF;
  IF current_digest <> old_digest THEN
    RAISE EXCEPTION 'hermes_expense_create_30_body_drift' USING ERRCODE = '55000';
  END IF;

  EXECUTE replace(pg_catalog.pg_get_functiondef(resolver), old_guard, new_guard);
  IF (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_catalog.pg_proc WHERE oid = resolver)
     IS DISTINCT FROM new_digest THEN
    RAISE EXCEPTION 'hermes_expense_create_30_body_mismatch' USING ERRCODE = '55000';
  END IF;
END
$patch$;
