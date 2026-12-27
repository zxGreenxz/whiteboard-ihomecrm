-- Chỉ chặn sửa trạng thái trực tiếp qua API. Không can thiệp luồng ký,
-- chuyển phòng, bàn giao hay đối soát cọc chạy bằng hàm nghiệp vụ.
CREATE OR REPLACE FUNCTION app_private.guard_manual_room_status_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $guard$
BEGIN
  IF pg_trigger_depth() > 1 THEN RETURN NEW; END IF;
  IF OLD.organization_id IS NULL OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
    OR NEW.building_id IS DISTINCT FROM OLD.building_id OR OLD.deleted_at IS NOT NULL
    OR NEW.deleted_at IS NOT NULL OR NEW.id IS DISTINCT FROM OLD.id THEN
    RAISE EXCEPTION 'Hãy đổi trạng thái riêng trên phòng hiện tại.' USING ERRCODE='PT409';
  END IF;
  PERFORM app_private.require_building_perm_v1(OLD.building_id, 'đổi trạng thái phòng', 'rooms.edit');
  -- UPDATE đã khoá dòng phòng. Kiểm cả những hợp đồng không hiện với vai trò này.
  IF OLD.status IN ('OCCUPIED','RESERVED') OR NEW.status IN ('OCCUPIED','RESERVED')
    OR EXISTS (SELECT 1 FROM public.contracts c WHERE c.room_id=OLD.id
      AND c.organization_id=OLD.organization_id AND c.deleted_at IS NULL
      AND c.status IN ('ACTIVE','EXTENDED') AND c.actual_end_date IS NULL)
    OR EXISTS (SELECT 1 FROM public.room_next_claims h WHERE h.room_id=OLD.id
      AND h.organization_id=OLD.organization_id AND h.status='LIVE')
    OR public.room_has_holding_deposit(OLD.id)
    OR EXISTS (SELECT 1 FROM public.contract_exit_cases e WHERE e.room_at_handover_id=OLD.id
      AND e.organization_id=OLD.organization_id AND e.state='PENDING')
    OR EXISTS (SELECT 1 FROM public.room_turnovers t WHERE t.room_id=OLD.id
      AND t.organization_id=OLD.organization_id AND t.status='PENDING')
    OR app_private.room_sale_lock_open_id_v1(OLD.organization_id,OLD.id) IS NOT NULL THEN
    RAISE EXCEPTION 'Phòng đang thuê, giữ chỗ hoặc chờ xử lý. Hãy kiểm tra lại hồ sơ phòng.' USING ERRCODE='PT409';
  END IF;
  RETURN NEW;
END;
$guard$;
REVOKE ALL ON FUNCTION app_private.guard_manual_room_status_v1() FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE TRIGGER guard_manual_room_status_v1
BEFORE UPDATE OF status ON public.rooms FOR EACH ROW
WHEN (current_user IN ('authenticated','anon') AND OLD.status IS DISTINCT FROM NEW.status)
EXECUTE FUNCTION app_private.guard_manual_room_status_v1();

-- Sửa một lần đúng tập đã xác minh. Vân tay chung ràng buộc công ty, toà, tên,
-- UUID và phiên bản từng phòng/hợp đồng. Không đưa định danh thật vào mã nguồn.
-- Dữ liệu khác, bản đã sửa, hoặc thay đổi dù chỉ một phiên bản đều không khớp.
DO $repair$
DECLARE
  approved CONSTANT text := 'a47e46e270d0d3d818a8c7424a4f549106a82d4f1ed26d71ebb5db5a79e2bfed';
  ids uuid[];
  fingerprint text;
  affected integer;
BEGIN
  SELECT array_agg(r.id ORDER BY r.id) INTO ids
  FROM public.rooms r
  JOIN public.buildings b ON b.id=r.building_id AND b.organization_id=r.organization_id
  JOIN public.contracts c ON c.room_id=r.id AND c.organization_id=r.organization_id
  WHERE r.status='AVAILABLE' AND r.deleted_at IS NULL AND b.deleted_at IS NULL
    AND c.status IN ('ACTIVE','EXTENDED') AND c.deleted_at IS NULL
  GROUP BY r.organization_id,r.building_id
  HAVING count(*)=5 AND count(DISTINCT r.id)=5 AND
    encode(sha256(convert_to(string_agg(concat_ws('|',r.organization_id,r.building_id,b.name,r.id,r.name,extract(epoch from r.updated_at),c.id,extract(epoch from c.updated_at)),',' order by r.id),'UTF8')),'hex') = approved;
  IF ids IS NULL THEN RETURN; END IF;

  PERFORM 1 FROM public.rooms r WHERE r.id=ANY(ids) ORDER BY r.id FOR UPDATE;
  PERFORM 1 FROM public.contracts c WHERE c.room_id=ANY(ids) AND c.deleted_at IS NULL ORDER BY c.id FOR UPDATE;
  SELECT encode(sha256(convert_to(string_agg(concat_ws('|',r.organization_id,r.building_id,b.name,r.id,r.name,extract(epoch from r.updated_at),c.id,extract(epoch from c.updated_at)),',' order by r.id),'UTF8')),'hex')
  INTO fingerprint
  FROM public.rooms r
  JOIN public.buildings b ON b.id=r.building_id AND b.organization_id=r.organization_id
  JOIN public.organizations o ON o.id=r.organization_id AND NOT o.is_demo AND o.status='ACTIVE'
  JOIN public.contracts c ON c.room_id=r.id AND c.organization_id=r.organization_id
  WHERE r.id=ANY(ids) AND r.status='AVAILABLE' AND r.deleted_at IS NULL
    AND b.status='ACTIVE' AND b.deleted_at IS NULL AND NOT b.is_virtual
    AND r.sale_status_note IS NULL AND r.sale_status_note_key IS NULL
    AND c.status='ACTIVE' AND c.deleted_at IS NULL AND c.actual_end_date IS NULL
    AND c.expected_move_out_date IS NULL AND public.org_today_v1(r.organization_id) BETWEEN c.start_date AND c.end_date
    AND NOT EXISTS (SELECT 1 FROM public.contracts x WHERE x.room_id=r.id AND x.id<>c.id
      AND x.status IN ('ACTIVE','EXTENDED') AND x.deleted_at IS NULL)
    AND NOT EXISTS (SELECT 1 FROM public.contract_exit_cases e
      WHERE e.contract_id=c.id OR (e.room_at_handover_id=r.id AND e.state='PENDING'))
    AND NOT EXISTS (SELECT 1 FROM public.room_next_claims h WHERE h.room_id=r.id AND h.status='LIVE')
    AND NOT EXISTS (SELECT 1 FROM public.room_turnovers t WHERE t.room_id=r.id AND t.status='PENDING')
    AND NOT EXISTS (SELECT 1 FROM public.room_pass_listings pl WHERE pl.room_id=r.id AND pl.active)
    AND NOT public.room_has_holding_deposit(r.id)
    AND app_private.room_sale_lock_open_id_v1(r.organization_id,r.id) IS NULL;
  IF fingerprint IS DISTINCT FROM approved THEN
    RAISE EXCEPTION 'Điều kiện đồng bộ phòng đã thay đổi';
  END IF;
  UPDATE public.rooms SET status='OCCUPIED' WHERE id=ANY(ids) AND status='AVAILABLE';
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected<>5 OR (SELECT count(*) FROM public.rooms WHERE id=ANY(ids) AND status='OCCUPIED')<>5 THEN
    RAISE EXCEPTION 'Không thể xác nhận đủ phòng sau đồng bộ';
  END IF;
END;
$repair$;
