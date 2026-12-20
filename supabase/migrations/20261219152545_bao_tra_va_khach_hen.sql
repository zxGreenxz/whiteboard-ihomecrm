-- KH-04. Hai writer và attach_deposit_income_v1 đều đã khóa tổ chức.
-- Cùng định nghĩa nguồn còn mở với close_empty_deposit_reservation_v1:
-- lượt HOLD/LIVE còn phiếu, chưa hủy hoặc tất toán. Ngày trùng nhau hợp lệ.
CREATE OR REPLACE FUNCTION app_private.assert_notice_before_paid_hold_v1(
  p_org uuid, p_room uuid, p_departure date
) RETURNS void LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = '' AS $fn$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.room_next_claims n
    JOIN public.room_reservations r ON r.id=n.reservation_id
      AND r.organization_id=n.organization_id AND r.room_id=n.room_id
    JOIN public.reservation_receipts rr ON rr.reservation_id=r.id AND rr.organization_id=r.organization_id
    JOIN public.income_expenses ie ON ie.id=rr.source_voucher_id AND ie.organization_id=r.organization_id
    WHERE n.organization_id=p_org AND n.room_id=p_room AND n.status='LIVE' AND r.status='HOLD'
      AND ie.deleted_at IS NULL AND ie.approval_status IS DISTINCT FROM 'CANCELLED'
      AND NOT app_private.reservation_deposit_is_settled_v1(ie.id)
      AND (p_departure IS NULL OR r.intended_move_in_on IS NULL OR p_departure>r.intended_move_in_on)
  ) THEN
    RAISE EXCEPTION '[NOTICE_PAID_HOLD] Lịch báo trả xung đột với lượt giữ phòng có phiếu cọc. Kiểm tra ngày vào và phiếu cọc của khách kế tiếp.'
      USING ERRCODE='PT409';
  END IF;
END $fn$;
REVOKE ALL ON FUNCTION app_private.assert_notice_before_paid_hold_v1(uuid,uuid,date) FROM PUBLIC,anon,authenticated,service_role;

-- Chỉ chen kiểm tra sau kiểm quyền, mã phát lại và phiên bản, trước ghi.
-- Chuyển phòng cũng tạm hủy báo trả nhưng khách rời phòng cũ trong giao dịch.
DO $patch$
DECLARE
  seam record;
  body text;
BEGIN
  FOR seam IN SELECT * FROM (VALUES
    ('public.set_contract_move_out_notice_v1(uuid,uuid,timestamptz,date,text)'::regprocedure,
      $a$IF v_previous IS DISTINCT FROM p_expected_move_out_date THEN$a$,
      $b$IF v_previous IS DISTINCT FROM p_expected_move_out_date THEN
    PERFORM app_private.assert_notice_before_paid_hold_v1(p_organization_id,v_contract.room_id,p_expected_move_out_date);$b$),
    ('app_private.apply_contract_notice_transition_v1(uuid,uuid,timestamptz,text,text,uuid,text,jsonb)'::regprocedure,
      $a$v_prior:=c.expected_move_out_date;$a$,
      $b$v_prior:=c.expected_move_out_date;
  IF p_operation='RENEW' THEN
    PERFORM app_private.assert_notice_before_paid_hold_v1(p_org,c.room_id,CASE WHEN p_choice='KEEP' THEN v_prior ELSE NULL END);
  END IF;$b$)
  ) AS changes(fn, before_sql, after_sql) LOOP
    body:=pg_get_functiondef(seam.fn);
    IF strpos(body,seam.after_sql)>0 THEN CONTINUE; END IF;
    IF strpos(body,'app_private.lock_org_for_decision_v1(')=0
       OR length(body)-length(replace(body,seam.before_sql,''))<>length(seam.before_sql) THEN
      RAISE EXCEPTION 'Unexpected contract notice definition for %',seam.fn;
    END IF;
    EXECUTE replace(body,seam.before_sql,seam.after_sql);
  END LOOP;
END $patch$;

-- KH-05. Cho phép xóa mềm một lần. Giữ SELECT của luồng đối chiếu khi
-- lần xóa trước đã thành công nhưng mất phản hồi. Không mở rộng quyền.
DROP POLICY IF EXISTS leads_update_live_rows ON public.leads;
CREATE POLICY leads_update_live_rows ON public.leads AS RESTRICTIVE
  FOR UPDATE TO authenticated USING (deleted_at IS NULL) WITH CHECK (true);

-- KH-08. Hai trường đều tùy chọn. Nếu gửi cả hai, kiểm lại quan hệ tại lúc
-- lưu kể cả khi một tab cũ gửi lại đúng cặp trước khi phòng chuyển tòa.
CREATE OR REPLACE FUNCTION app_private.validate_lead_room_building_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $fn$
BEGIN
  IF NEW.deleted_at IS NULL AND NEW.room_id IS NOT NULL AND NEW.building_id IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM public.rooms r WHERE r.id=NEW.room_id AND r.building_id=NEW.building_id
       AND r.organization_id=NEW.organization_id AND r.deleted_at IS NULL
     ) THEN
    RAISE EXCEPTION 'Căn hộ không còn thuộc tòa đã chọn. Vui lòng tải lại và chọn căn hộ.'
      USING ERRCODE='22023';
  END IF;
  RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION app_private.validate_lead_room_building_v1() FROM PUBLIC,anon,authenticated,service_role;
DROP TRIGGER IF EXISTS check_lead_room_building ON public.leads;
CREATE TRIGGER check_lead_room_building BEFORE INSERT OR UPDATE OF building_id,room_id,organization_id ON public.leads
  FOR EACH ROW EXECUTE FUNCTION app_private.validate_lead_room_building_v1();

-- KH-04 chiều khách kế tiếp. update_room_reservation_v1 đã khóa phòng, tổ chức
-- và lượt giữ. Kiểm sau quyền, phát lại, phiên bản và HOLD/LIVE. Không cản sửa
-- ghi chú trên lịch cũ. Ngày vào được trùng ngày báo trả như attach_deposit_income_v1.
DO $arrival$
DECLARE
  writer regprocedure := 'public.update_room_reservation_v1(uuid,uuid,bigint,text,text,jsonb,jsonb)'::regprocedure;
  body text := pg_get_functiondef(writer);
  anchor text := $a$IF p_action='UPDATE' AND NOT EXISTS(SELECT 1 FROM public.reservation_receipts WHERE reservation_id=r.id)$a$;
  guard text := $b$IF p_action='UPDATE' AND p_changes ? 'intended_move_in_on' THEN
   DECLARE arrival date := NULLIF(p_changes->>'intended_move_in_on','')::date;
   BEGIN
     IF arrival IS DISTINCT FROM r.intended_move_in_on
       AND EXISTS (
         SELECT 1 FROM public.reservation_receipts rr
         JOIN public.income_expenses ie ON ie.id=rr.source_voucher_id AND ie.organization_id=rr.organization_id
         WHERE rr.reservation_id=r.id AND rr.organization_id=r.organization_id
           AND ie.deleted_at IS NULL AND ie.approval_status IS DISTINCT FROM 'CANCELLED'
           AND NOT app_private.reservation_deposit_is_settled_v1(ie.id)
       )
       AND EXISTS (
         SELECT 1 FROM public.contracts c
         JOIN public.rooms rm ON rm.id=c.room_id AND rm.organization_id=c.organization_id
         WHERE c.organization_id=r.organization_id AND c.room_id=r.room_id
           AND c.deleted_at IS NULL AND c.status IN ('ACTIVE','EXTENDED')
         GROUP BY rm.status
         HAVING arrival IS NULL OR rm.status NOT IN ('AVAILABLE','RESERVED','OCCUPIED')
           OR count(*)<>1 OR bool_or(c.expected_move_out_date IS NULL
             OR c.actual_end_date IS NOT NULL OR arrival<c.expected_move_out_date)
       ) THEN
       RAISE EXCEPTION 'Phòng đang thuê. Ngày vào của khách kế tiếp không được để trống hoặc sớm hơn ngày báo trả.'
         USING ERRCODE='PT409';
     END IF;
   END;
 END IF;
 $b$;
BEGIN
  IF strpos(body,guard||anchor)>0 THEN RETURN; END IF;
  IF length(body)-length(replace(body,anchor,''))<>length(anchor)
     OR split_part(body,anchor,1) NOT LIKE '%FOR NO KEY UPDATE%app_private.lock_org_for_decision_v1(%app_private.authorize_room_reservation_writer_v1(%FOR UPDATE%RETURN h.response%r.revision<>p_expected_revision%r.status<>''HOLD''%status=''LIVE''%'
  THEN RAISE EXCEPTION 'Unexpected reservation writer definition for %',writer; END IF;
  EXECUTE replace(body,anchor,guard||anchor);
END $arrival$;
