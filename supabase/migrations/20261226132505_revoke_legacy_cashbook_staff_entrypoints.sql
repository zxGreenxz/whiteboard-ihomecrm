-- Hai lệnh cũ không đi qua quy trình chốt sổ và đổi trạng thái thành viên.
-- Chỉ thu quyền gọi, giữ nguyên thân hàm và quyền hiện có của service_role.
DO $close_legacy$
DECLARE
  adjust_balance constant regprocedure := 'public.request_opening_balance_adjustment_v1(uuid,numeric,text,text)'::regprocedure;
  remove_staff constant regprocedure := 'public.delete_staff_member(uuid)'::regprocedure;
  service_balance constant boolean := has_function_privilege('service_role', adjust_balance, 'EXECUTE');
  service_staff constant boolean := has_function_privilege('service_role', remove_staff, 'EXECUTE');
  fn regprocedure;
BEGIN
  IF (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_catalog.pg_proc WHERE oid = adjust_balance AND prosecdef)
        IS DISTINCT FROM '1b5b07248a30c8a8d2f769b5685e6ac1'
     OR (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_catalog.pg_proc WHERE oid = remove_staff AND prosecdef)
        IS DISTINCT FROM '3a48512eb35d8c60eb8c3415e410b70c' THEN
    RAISE EXCEPTION 'Lệnh cũ đã đổi, kiểm tra lại trước khi thu quyền' USING ERRCODE = '55000';
  END IF;

  REVOKE ALL ON FUNCTION public.request_opening_balance_adjustment_v1(uuid,numeric,text,text) FROM PUBLIC, anon, authenticated;
  REVOKE ALL ON FUNCTION public.delete_staff_member(uuid) FROM PUBLIC, anon, authenticated;

  FOREACH fn IN ARRAY ARRAY[adjust_balance, remove_staff] LOOP
    IF has_function_privilege('authenticated', fn, 'EXECUTE') OR has_function_privilege('anon', fn, 'EXECUTE') THEN
      RAISE EXCEPTION 'Vẫn gọi được lệnh cũ %', fn USING ERRCODE = '55000';
    END IF;
  END LOOP;
  IF has_function_privilege('service_role', adjust_balance, 'EXECUTE') IS DISTINCT FROM service_balance
     OR has_function_privilege('service_role', remove_staff, 'EXECUTE') IS DISTINCT FROM service_staff THEN
    RAISE EXCEPTION 'Quyền service_role đã thay đổi' USING ERRCODE = '55000';
  END IF;
END
$close_legacy$;
