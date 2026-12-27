-- Các hàm ghi gọi từ RPC đã kiểm quyền. Kiểm thân trước và sau thay đổi.
DO $kiem_phu$
BEGIN
  IF EXISTS(SELECT 1 FROM pg_catalog.pg_proc WHERE
    oid=pg_catalog.to_regprocedure('app_private.reopen_exit_jobs_v1(uuid,uuid,uuid,timestamptz,timestamptz,boolean)')
    AND md5(replace(prosrc,chr(13),''))<>'0a579ffccc06c441021ddcad78e860c7') THEN
    RAISE EXCEPTION 'Đã có hàm mở việc khác bản này' USING ERRCODE='55000';
  END IF;
END $kiem_phu$;

-- Dùng cửa ghi hạn việc hiện có cả khi bật tính năng dời hạn. Không tính là nhân viên dời việc.
DO $ghi_han$
DECLARE c text;
BEGIN
  SELECT pg_catalog.pg_get_constraintdef(oid) INTO c FROM pg_catalog.pg_constraint
    WHERE conrelid='app_private.job_deadline_writer_xids'::regclass AND conname='job_deadline_writer_xids_writer_chk';
  IF md5(c)='6ce3d7616251279da5483e298b97192e' THEN
    ALTER TABLE app_private.job_deadline_writer_xids
      DROP CONSTRAINT job_deadline_writer_xids_writer_chk,
      ADD CONSTRAINT job_deadline_writer_xids_writer_chk CHECK (writer IN
        ('postpone_job_v1','decide_job_postpone_v1','set_job_deadline_owner_v1','reopen_exit_jobs_v1'));
  ELSIF c IS DISTINCT FROM $da_co$CHECK ((writer = ANY (ARRAY['postpone_job_v1'::text, 'decide_job_postpone_v1'::text, 'set_job_deadline_owner_v1'::text, 'reopen_exit_jobs_v1'::text])))$da_co$ THEN
    RAISE EXCEPTION 'Danh sách hàm ghi hạn việc đã đổi' USING ERRCODE='55000';
  END IF;
END $ghi_han$;

-- Mở chính việc mà hệ thống đã đóng do lần trả phòng hoặc nhận phòng này.
-- Trong cùng giao dịch, việc và hợp đồng đóng dấu bằng now(), còn hồ sơ dùng clock_timestamp() muộn hơn.
-- Chỉ nhận thêm đúng dấu lúc trả phòng, không mở rộng sang những ngày trước.
CREATE OR REPLACE FUNCTION app_private.reopen_exit_jobs_v1(
  p_org uuid, p_contract uuid, p_room uuid, p_since timestamptz, p_exit_stamp timestamptz, p_mistake boolean)
RETURNS void LANGUAGE plpgsql SET search_path TO ''
AS $function$
DECLARE target date; item record;
BEGIN
  FOR item IN
    SELECT s.id AS source_id, j.id AS job_id, j.deadline
    FROM public.job_sources s JOIN public.jobs j ON j.id=s.job_id AND j.organization_id=s.organization_id
    WHERE s.organization_id=p_org AND s.state='SYSTEM_CLOSED'
      AND j.source_kind='SYSTEM' AND j.status='COMPLETED'
      AND (j.system_closed_at>=p_since OR j.system_closed_at=p_exit_stamp)
      AND ((NOT p_mistake AND s.source_type IN ('DEPOSIT','ARRIVAL','RENEWAL_ASK','OVERDUE_CLOSE')
            AND s.source_ref_id=p_contract AND j.system_close_reason IN ('EXIT_CASE','SOURCE_GONE'))
        OR (p_mistake AND s.source_type IN ('CLEAN_ROOM','DECOR','DECOR_BACKLOG')
            AND j.room_id=p_room AND j.system_close_reason='NEW_TENANT'))
    ORDER BY s.id FOR UPDATE OF s,j
  LOOP
    IF target IS NULL THEN
      target:=app_private.org_next_workday_v1(p_org, public.org_today_v1(p_org)+1);
      IF target IS NULL THEN RAISE EXCEPTION 'Chưa có ngày làm việc tiếp theo.' USING ERRCODE='55000'; END IF;
    END IF;
    -- Việc chưa có người nhận phải về lại hàng chờ, không thì đội dọn và chủ không thấy.
    UPDATE public.jobs SET status='IN_PROGRESS',system_close_reason=NULL,system_closed_at=NULL,exclude_from_salary=false,
        held_reason=CASE WHEN assignee_id IS NULL THEN 'UNASSIGNED' END,
        held_at=CASE WHEN assignee_id IS NULL THEN now() END
      WHERE id=item.job_id AND organization_id=p_org;
    PERFORM app_private.job_deadline_write_v1(item.job_id,
      app_private.job_deadline_on_day_v1(p_org,item.deadline,target),'reopen_exit_jobs_v1',false);
    UPDATE public.job_sources SET state='OPEN',close_reason=NULL
      WHERE id=item.source_id AND organization_id=p_org;
  END LOOP;
END $function$;
REVOKE ALL ON FUNCTION app_private.reopen_exit_jobs_v1(uuid,uuid,uuid,timestamptz,timestamptz,boolean) FROM PUBLIC,anon,authenticated,service_role;

DO $va_than_ham$
DECLARE
  r record; fn oid; body_hash text; ddl text; i int;
BEGIN
  IF (SELECT md5(replace(prosrc,chr(13),'')) FROM pg_catalog.pg_proc
      WHERE oid=pg_catalog.to_regprocedure('app_private.reopen_exit_jobs_v1(uuid,uuid,uuid,timestamptz,timestamptz,boolean)'))
    IS DISTINCT FROM '0a579ffccc06c441021ddcad78e860c7' THEN
    RAISE EXCEPTION 'Thân hàm mở việc không khớp' USING ERRCODE='55000';
  END IF;
  FOR r IN SELECT * FROM (VALUES
    ('public.reverse_contract_forfeit_v1(uuid,text,text,boolean)', '70c38f9aed7f053a07b7c18e9e89c441', 'c60da33e9bdddf4ca3da5f22d9981593', ARRAY[
ARRAY[$v0a$  debts jsonb:='[]';$v0a$, $v0b$  v_duplicate text; v_ready public.room_turnovers%ROWTYPE;
  debts jsonb:='[]';$v0b$],
ARRAY[$v1a$      debts:=debts||jsonb_build_array($v1a$, $v1b$      IF old_inv.deleted_at IS NULL AND old_inv.status<>'CANCELLED' AND inv.status='CANCELLED' THEN
        SELECT coalesce(i.invoice_number,i.billing_month) INTO v_duplicate
          FROM public.invoices i
          WHERE i.organization_id=org AND i.contract_id=c.id AND i.id<>inv.id
            AND i.billing_month=old_inv.billing_month AND i.kind=old_inv.kind
            AND i.deleted_at IS NULL AND i.status<>'CANCELLED'
            AND i.id IS DISTINCT FROM settlement AND i.id IS DISTINCT FROM extra
          ORDER BY i.created_at,i.id LIMIT 1;
        IF FOUND THEN
          RAISE EXCEPTION 'Tháng % đã có hoá đơn %. Huỷ hoá đơn đó trước rồi lùi bỏ cọc.',old_inv.billing_month,v_duplicate
            USING ERRCODE='55000';
        END IF;
      END IF;
      debts:=debts||jsonb_build_array($v1b$],
ARRAY[$v2a$    PERFORM app_private.turnover_notice_sync_v1(c.id);$v2a$, $v2b$    -- Nhắc dọn có thể chưa gắn hợp đồng. Ghi sự kiện giống đường lưu trạng thái phòng.
    FOR rec IN SELECT t.* FROM public.room_turnovers t
      WHERE t.organization_id=org AND t.room_id=room.id AND t.status='PENDING' FOR UPDATE LOOP
      UPDATE public.room_turnovers SET status='READY',version=version+1,updated_by=actor,
        updated_at=clock_timestamp(),reason='Lùi bỏ cọc' WHERE id=rec.id RETURNING * INTO v_ready;
      INSERT INTO public.room_turnover_events(organization_id,turnover_id,room_id,epoch,version,actor_id,previous_state,new_state,reason)
        VALUES(org,rec.id,room.id,v_ready.epoch,v_ready.version,actor,to_jsonb(rec),to_jsonb(v_ready),'Lùi bỏ cọc');
    END LOOP;
    PERFORM app_private.reopen_exit_jobs_v1(org,c.id,room.id,coalesce(old_case.created_at,snap.captured_at),
      (after_row#>>'{contract,updated_at}')::timestamptz,false);
    PERFORM app_private.turnover_notice_sync_v1(c.id);$v2b$],
ARRAY[$v3a$INTO stamps FROM public.income_expenses v WHERE v.id IN(rev,off_id);$v3a$, $v3b$INTO stamps FROM public.income_expenses v
    WHERE v.id IN(rev,off_id) OR (v.organization_id=org AND EXISTS (
      SELECT 1 FROM public.invoice_payment_collections pc
      WHERE pc.id=v.payment_collection_id AND pc.organization_id=org AND pc.contract_id=c.id
        AND pc.invoice_id IN(settlement,extra) AND pc.status='REVERSED'));$v3b$]
    ]),
    ('public.cancel_contract_exit_case_v1(uuid,bigint,text)', 'c7918f3df3de59f5ba8dd8ec10727a74', '7dd4057bb653e8138af628d608ba5682', ARRAY[
ARRAY[$v4a$ PERFORM app_private.turnover_notice_sync_v1(c.id);$v4a$, $v4b$ -- Nếu đã quyết toán rồi lùi bỏ cọc, lấy dấu hợp đồng trước lần quyết toán ấy.
 PERFORM app_private.reopen_exit_jobs_v1(org,c.id,r.id,e.created_at,coalesce((
   SELECT (s.before_state#>>'{contract,updated_at}')::timestamptz
   FROM app_private.contract_forfeit_snapshots s
   WHERE s.case_id=e.id AND s.contract_id=c.id AND s.organization_id=org AND s.reversed_at IS NOT NULL
   ORDER BY s.captured_at LIMIT 1),c.updated_at),false);
 PERFORM app_private.turnover_notice_sync_v1(c.id);$v4b$]
    ]),
    ('public.cancel_mistaken_contract_v1(uuid,timestamp with time zone,text,text,boolean)', 'ff8e50e299cc4b18b5a69ef39eaddbeb', '942a2fd417cf6036d413b16940b72374', ARRAY[
ARRAY[$v5a$before_change jsonb; answer jsonb; room_reserved boolean;$v5a$, $v5b$before_change jsonb; answer jsonb; room_reserved boolean; v_hold boolean;$v5b$],
ARRAY[$v6a$  IF EXISTS(SELECT FROM public.contract_deposit_links l WHERE l.contract_id=c.id AND NOT l.income_expense_id=ANY(keep_ids))$v6a$, $v6b$  IF EXISTS(SELECT FROM public.contract_deposit_links l
       JOIN public.income_expenses x ON x.id=l.income_expense_id AND x.organization_id=l.organization_id
       WHERE l.contract_id=c.id AND l.organization_id=org AND NOT l.income_expense_id=ANY(keep_ids)
         AND x.deleted_at IS NULL AND x.approval_status IS DISTINCT FROM 'CANCELLED')$v6b$],
ARRAY[$v7a$    UPDATE public.room_next_claims SET status='LIVE',consumed_contract_id=NULL,updated_at=clock_timestamp()$v7a$, $v7b$    -- Không làm sống lại một lượt giữ chỗ đã hết phiếu cọc hiệu lực.
    v_hold:=EXISTS(SELECT FROM app_private.reservation_receipt_projection_v1(reservation.id) p
      WHERE NOT p.released);
    UPDATE public.room_next_claims SET status=CASE WHEN v_hold THEN 'LIVE' ELSE 'CANCELLED' END,
      consumed_contract_id=NULL,updated_at=clock_timestamp()$v7b$],
ARRAY[$v8a$    UPDATE public.room_reservations SET status='HOLD',converted_contract_id=NULL,revision=revision+1,updated_at=clock_timestamp()$v8a$, $v8b$    UPDATE public.room_reservations SET status=CASE WHEN v_hold THEN 'HOLD' ELSE 'CANCELLED' END,
      converted_contract_id=NULL,revision=revision+1,updated_at=clock_timestamp()$v8b$],
ARRAY[$v9a$  answer:=answer||jsonb_build_object('cancelled',true,'reserved',room_reserved);$v9a$, $v9b$  PERFORM app_private.reopen_exit_jobs_v1(org,c.id,r.id,c.created_at,NULL,true);
  DELETE FROM app_private.work_room_state w WHERE w.org=c.organization_id AND w.room=r.id;
  answer:=answer||jsonb_build_object('cancelled',true,'reserved',room_reserved);$v9b$]
    ])
  ) AS t(signature, md5_cu, md5_moi, cap) LOOP
    fn := pg_catalog.to_regprocedure(r.signature);
    SELECT md5(replace(p.prosrc, chr(13), '')) INTO body_hash FROM pg_catalog.pg_proc p WHERE p.oid=fn;
    CONTINUE WHEN body_hash=r.md5_moi;
    IF body_hash IS DISTINCT FROM r.md5_cu THEN
      RAISE EXCEPTION 'Thiếu hàm hoặc thân hàm đã đổi: %', r.signature USING ERRCODE='55000';
    END IF;
    ddl := replace(pg_catalog.pg_get_functiondef(fn), chr(13), '');
    FOR i IN 1 .. array_length(r.cap, 1) LOOP
      IF (length(ddl) - length(replace(ddl,r.cap[i][1],''))) / length(r.cap[i][1]) <> 1 THEN
        RAISE EXCEPTION 'Đoạn neo % của % không xuất hiện đúng một lần', i, r.signature USING ERRCODE='55000';
      END IF;
      ddl := replace(ddl,r.cap[i][1],r.cap[i][2]);
    END LOOP;
    EXECUTE ddl;
    SELECT md5(replace(p.prosrc, chr(13), '')) INTO body_hash FROM pg_catalog.pg_proc p WHERE p.oid=fn;
    IF body_hash IS DISTINCT FROM r.md5_moi THEN
      RAISE EXCEPTION 'Thân hàm sau khi vá không khớp: %', r.signature USING ERRCODE='55000';
    END IF;
  END LOOP;
END
$va_than_ham$;
