-- rooms.images remains the single published set, including when edited in the
-- existing quick editor. Private alternatives never reach public pages or Zalo.
CREATE TABLE IF NOT EXISTS app_private.room_sale_albums_v1 (
  room_id uuid PRIMARY KEY REFERENCES public.rooms(id) ON DELETE CASCADE,
  organization_id uuid NOT NULL REFERENCES public.organizations(id),
  published_name text NOT NULL,
  alternatives jsonb NOT NULL CHECK (jsonb_typeof(alternatives) = 'array'),
  updated_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE app_private.room_sale_albums_v1 OWNER TO postgres;
ALTER TABLE app_private.room_sale_albums_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app_private.room_sale_albums_v1 FROM PUBLIC, anon, authenticated, service_role;

-- Array order is intentional: the first album is the default. Existing rooms
-- without a metadata row have exactly one live, editable album without backfill.
CREATE OR REPLACE FUNCTION public.get_room_sale_albums_v1(p_organization_id uuid, p_room_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, app_private
AS $fn$
DECLARE
  albums jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT COALESCE(p_organization_id = ANY(public.my_org_ids()),false) THEN
    RAISE EXCEPTION 'Không có quyền quản lý ảnh phòng' USING ERRCODE='42501';
  END IF;
  SELECT jsonb_build_array(jsonb_build_object(
    'name',coalesce(a.published_name,'Bộ ảnh ban đầu'),'images',coalesce(nullif(r.images,'null'::jsonb),'[]'::jsonb)
  )) || coalesce(a.alternatives,'[]'::jsonb)
  INTO albums
  FROM public.rooms r
  JOIN public.buildings b ON b.id=r.building_id AND b.organization_id=r.organization_id
  LEFT JOIN app_private.room_sale_albums_v1 a ON a.room_id=r.id AND a.organization_id=r.organization_id
  WHERE r.id=p_room_id AND r.organization_id=p_organization_id
    AND r.deleted_at IS NULL AND b.deleted_at IS NULL AND NOT b.is_virtual
    AND public.can_access_building(b.id)
    AND (app_private.sale_room_can_edit_v1(p_organization_id,b.id)
      OR app_private.sale_room_can_v1(p_organization_id,b.id,'sale_phong.manage_images'));
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Không có quyền quản lý ảnh phòng' USING ERRCODE='42501';
  END IF;
  RETURN jsonb_build_object('room_id',p_room_id,'albums',albums,'revision',md5(albums::text));
END
$fn$;
ALTER FUNCTION public.get_room_sale_albums_v1(uuid,uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.get_room_sale_albums_v1(uuid,uuid) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.get_room_sale_albums_v1(uuid,uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.save_room_sale_albums_v1(
  p_organization_id uuid, p_room_id uuid, p_expected_revision text, p_albums jsonb
)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, app_private
AS $fn$
DECLARE
  room_row public.rooms%ROWTYPE;
  snapshot jsonb;
  album jsonb;
  item jsonb;
  path text;
  names text[] := '{}';
  published jsonb;
BEGIN
  -- Authorize before taking any locks, then re-read under the same locks as
  -- update_room_sale_info_v1. The revision covers the alternatives too.
  PERFORM public.get_room_sale_albums_v1(p_organization_id,p_room_id);
  IF p_expected_revision IS NULL OR p_albums IS NULL OR jsonb_typeof(p_albums)<>'array'
    OR jsonb_array_length(p_albums)=0 THEN
    RAISE EXCEPTION 'Thiếu bộ ảnh phòng hoặc phiên bản' USING ERRCODE='22023';
  END IF;
  FOR album IN SELECT value FROM jsonb_array_elements(p_albums) LOOP
    IF jsonb_typeof(album)<>'object' OR album - 'name' - 'images' <> '{}'::jsonb
      OR jsonb_typeof(album->'name') IS DISTINCT FROM 'string'
      OR length(btrim(album->>'name')) NOT BETWEEN 1 AND 80
      OR album->>'name' <> btrim(album->>'name') OR album->>'name' ~ '[[:cntrl:]]'
      OR lower(album->>'name') = ANY(names)
      OR jsonb_typeof(album->'images') IS DISTINCT FROM 'array'
      OR jsonb_array_length(album->'images') NOT BETWEEN 1 AND 50 THEN
      RAISE EXCEPTION 'Bộ ảnh phải có tên riêng và từ 1 đến 50 tệp' USING ERRCODE='22023';
    END IF;
    names := array_append(names,lower(album->>'name'));
    FOR item IN SELECT value FROM jsonb_array_elements(album->'images') LOOP
      path := item#>>'{}';
      IF jsonb_typeof(item)<>'string' OR length(btrim(path))=0 OR length(path)>2048
        OR path ~ '[[:cntrl:]]' OR path ~ '^//' OR path ~ '(^|/)\.\.(/|$)'
        OR (path ~ ':' AND path !~ '^https://[^/@[:space:]]+(/|$)') THEN
        RAISE EXCEPTION 'Ảnh phải là đường dẫn kho hoặc HTTPS hợp lệ' USING ERRCODE='22023';
      END IF;
    END LOOP;
  END LOOP;
  SELECT * INTO room_row FROM public.rooms
    WHERE id=p_room_id AND organization_id=p_organization_id AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Phòng đã thay đổi' USING ERRCODE='PT409'; END IF;
  PERFORM app_private.lock_org_for_decision_v1(p_organization_id);
  snapshot := public.get_room_sale_albums_v1(p_organization_id,p_room_id);
  IF NOT coalesce(app_private.sale_room_authorize_edit_v1(p_organization_id,room_row.building_id),false)
    AND NOT EXISTS (SELECT 1 FROM app_private.authorize_tenant_action_v3(
      auth.uid(),p_organization_id,'sale_phong.manage_images',room_row.building_id,NULL) a WHERE a.allowed) THEN
    RAISE EXCEPTION 'Quyền quản lý ảnh đã thay đổi' USING ERRCODE='42501';
  END IF;
  IF snapshot->'albums'=p_albums THEN RETURN snapshot; END IF;
  IF p_expected_revision IS DISTINCT FROM snapshot->>'revision' THEN
    RAISE EXCEPTION 'Bộ ảnh đã thay đổi. Tải lại để đối chiếu.' USING ERRCODE='PT409';
  END IF;
  published := p_albums->0->'images';
  IF published IS DISTINCT FROM snapshot->'albums'->0->'images' THEN
    IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements_text(published) AS photo(url)
      WHERE split_part(split_part(url,'?',1),'#',1) !~* '\.mp4$') THEN
      RAISE EXCEPTION 'Bộ mặc định cần ít nhất một ảnh' USING ERRCODE='22023';
    END IF;
    IF jsonb_array_length(published)>12 THEN
      RAISE EXCEPTION 'Zalo chỉ nhận tối đa 12 tệp mỗi bộ mặc định' USING ERRCODE='22023';
    END IF;
    PERFORM public.update_room_sale_info_v1(p_organization_id,p_room_id,md5(to_jsonb(room_row)::text),
      gen_random_uuid(),jsonb_build_object('images',published));
  END IF;
  INSERT INTO app_private.room_sale_albums_v1 AS a(room_id,organization_id,published_name,alternatives,updated_by)
    VALUES(p_room_id,p_organization_id,p_albums->0->>'name',p_albums-0,auth.uid())
    ON CONFLICT (room_id) DO UPDATE SET published_name=excluded.published_name,
      alternatives=excluded.alternatives,updated_by=excluded.updated_by,updated_at=clock_timestamp()
    WHERE a.organization_id=excluded.organization_id;
  snapshot := public.get_room_sale_albums_v1(p_organization_id,p_room_id);
  IF snapshot->'albums' IS DISTINCT FROM p_albums THEN
    RAISE EXCEPTION 'Chưa xác nhận được bộ ảnh phòng' USING ERRCODE='PT409';
  END IF;
  RETURN snapshot;
END
$fn$;
ALTER FUNCTION public.save_room_sale_albums_v1(uuid,uuid,text,jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.save_room_sale_albums_v1(uuid,uuid,text,jsonb) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.save_room_sale_albums_v1(uuid,uuid,text,jsonb) TO authenticated;
