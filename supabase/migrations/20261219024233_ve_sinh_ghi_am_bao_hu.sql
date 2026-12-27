-- Mỗi bản ghi âm dùng đúng tên ảnh do máy chủ cấp, thêm đuôi .voice.
-- Không công khai kho, không cấp thêm quyền ghi hay mở rộng người xem.
DO $media$
BEGIN
  UPDATE storage.buckets
     SET allowed_mime_types = ARRAY(
       SELECT DISTINCT t FROM unnest(allowed_mime_types || ARRAY['audio/webm','audio/mp4','audio/ogg']) t
       ORDER BY t)
   WHERE id = 'cleaning-evidence' AND NOT public AND file_size_limit <= 5242880
     AND 'image/jpeg' = ANY(allowed_mime_types);
  IF NOT FOUND THEN RAISE EXCEPTION 'Cần kiểm tra kho riêng của đội vệ sinh'; END IF;
END $media$;

CREATE OR REPLACE FUNCTION app_private.work_read_photo_v1(p_path text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
  SELECT auth.uid() IS NOT NULL AND EXISTS (
    SELECT 1 FROM app_private.work_crew_file f
    WHERE f.name = CASE WHEN right(p_path,6) = '.voice' THEN left(p_path,-6) ELSE p_path END
      AND (f.name = p_path OR (f.action = 'issue' AND p_path = f.name || '.voice'))
      AND f.consumed_at IS NOT NULL
      AND f.org = ANY(public.my_org_ids())
      AND app_private.org_active_member_v1(f.org,auth.uid())
      AND app_private.ie_actor_is_company_owner_v1(f.org,auth.uid())
  )
$fn$;
REVOKE ALL ON FUNCTION app_private.work_read_photo_v1(text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION app_private.work_read_photo_v1(text) TO authenticated;
