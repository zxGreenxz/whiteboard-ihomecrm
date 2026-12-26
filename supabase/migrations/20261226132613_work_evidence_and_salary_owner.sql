-- KPI đọc chứng cứ tại nơi phát sinh. Không thêm trigger lên bảng tiền.
-- Tin gửi tay có mã do ứng dụng cấp. Bỏ tin lập lịch, bot và tin đến.
DO $zalo_index$
DECLARE
  old_timeout text := current_setting('lock_timeout');
BEGIN
  PERFORM set_config('lock_timeout', '2s', true);
  CREATE INDEX IF NOT EXISTS zalo_messages_sent_by_created_at_idx
    ON public.zalo_messages(sent_by, created_at) WHERE sent_by IS NOT NULL;
  PERFORM set_config('lock_timeout', old_timeout, true);
END
$zalo_index$;

-- Tab cũ vẫn có thể gửi lệnh sau khi giao diện đã gỡ nút điều chỉnh.
DO $close_v5$
DECLARE
  fn regprocedure := 'public.v5_apply_lock_adjustments(date)'::regprocedure;
  service_access boolean := has_function_privilege('service_role',fn,'EXECUTE');
BEGIN
  IF (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_catalog.pg_proc WHERE oid=fn)
     IS DISTINCT FROM '8401b6a45deedfdc8465b3152f20a880' THEN
    RAISE EXCEPTION 'Thân lệnh điều chỉnh lương đã đổi.' USING ERRCODE='55000';
  END IF;
  REVOKE EXECUTE ON FUNCTION public.v5_apply_lock_adjustments(date) FROM PUBLIC, anon, authenticated;
  IF has_function_privilege('anon',fn,'EXECUTE') OR has_function_privilege('authenticated',fn,'EXECUTE')
     OR has_function_privilege('service_role',fn,'EXECUTE') IS DISTINCT FROM service_access THEN
    RAISE EXCEPTION 'Quyền gọi lệnh điều chỉnh lương chưa đúng.' USING ERRCODE='55000';
  END IF;
END
$close_v5$;

DO $va_than_ham$
DECLARE
  r record;
  fn oid;
  body_hash text;
  ddl text;
  i integer;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('app_private.work_ai_day_v1(uuid,uuid,date)', '6392bfbb13a6fda856576a527c0b30c4', '6849e121d24692b5fd8584c3f9459f94', ARRAY[
ARRAY[$v0a$ ), minutes AS ($v0a$,
$v0b$  UNION ALL
  SELECT 'crm_invoices',i.created_at FROM public.invoices i,bounds
   WHERE i.organization_id=p_org AND i.user_id=p_actor AND i.kind IS DISTINCT FROM 'SETTLEMENT'
     AND i.created_at>=lo AND i.created_at<hi
  UNION ALL
  SELECT 'crm_meter_readings',r.created_at FROM public.meter_readings r,bounds
   WHERE r.organization_id=p_org AND coalesce(r.recorded_by,r.user_id)=p_actor AND r.created_at>=lo AND r.created_at<hi
  UNION ALL
  SELECT 'crm_income_expenses',e.created_at FROM public.income_expenses e,bounds
   WHERE e.organization_id=p_org AND e.user_id=p_actor AND e.repeat_parent_id IS NULL
     -- Các bút toán tự sinh này đứng tên người lập hoá đơn hoặc người giao tiền.
     AND e.payment_collection_id IS NULL AND e.system_source IS DISTINCT FROM 'invoice.collection.reverse.v5'
     AND coalesce(e.system_source,'') NOT LIKE 'termination.%'
     AND NOT (coalesce(e.system_source,'')='handover.transfer' AND e.type='EXPENSE')
     -- Cấn tiền phòng vào lương và phiếu ghi nhận tiền dư: đứng tên người lập hoá đơn, không phải người bấm.
     AND e.payment_id IS NULL AND e.system_source IS DISTINCT FROM 'customer_credit.recognition'
     AND e.created_at>=lo AND e.created_at<hi
  UNION ALL
  SELECT 'crm_deposits',x.created_at FROM public.deposits x,bounds
   WHERE x.organization_id=p_org AND x.user_id=p_actor AND x.created_at>=lo AND x.created_at<hi
  UNION ALL
  SELECT 'crm_contract_drafts',c.created_at FROM public.contract_drafts c,bounds
   WHERE c.organization_id=p_org AND c.created_by=p_actor AND c.created_at>=lo AND c.created_at<hi
  UNION ALL
  SELECT 'crm_room_turnover_events',t.created_at FROM public.room_turnover_events t,bounds
   WHERE t.organization_id=p_org AND t.actor_id=p_actor AND t.created_at>=lo AND t.created_at<hi
  UNION ALL
  SELECT 'crm_zalo_messages',z.created_at FROM public.zalo_messages z,bounds
   WHERE z.organization_id=p_org AND z.sent_by=p_actor AND z.direction='out'
     AND z.created_at>=lo AND z.created_at<hi
     AND z.client_dedup_key ~ '^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}(:[0-9]+)?$'
 ), minutes AS ($v0b$]
    ]),
    ('app_private.work_blocks_v1(uuid,uuid,date,timestamp with time zone)', '5e6f7af83fb6f762e43c00b88b258910', 'efffa47da1087219a208046eb882df25', ARRAY[
ARRAY[$v0a$   lag(p.slot_at) OVER(ORDER BY p.slot_at) prev$v0a$,
$v0b$   lag(p.slot_at) OVER(ORDER BY p.slot_at) prev,
   lead(p.nearest_building_id) OVER(ORDER BY p.slot_at) following_bid,
   lead(p.slot_at) OVER(ORDER BY p.slot_at) next_slot$v0b$],
ARRAY[$v3a$p.slot_at>=b.lo AND p.slot_at<b.hi$v3a$,
$v3b$p.slot_at>=b.lo-interval '30 minutes' AND p.slot_at<=b.hi+interval '30 minutes'$v3b$],
ARRAY[$v1a$ ), slots AS ($v1a$,
$v1b$ ), home AS MATERIALIZED (
  -- Phòng ghi trong cấu hình lương được ưu tiên. Chỉ đếm dấu hợp lệ trong 30 ngày trước đó.
  SELECT coalesce((
    SELECT r.building_id FROM public.manager_salary_config c
    JOIN public.rooms r ON r.id=c.room_id AND r.organization_id=c.organization_id
    WHERE c.organization_id=o AND c.staff_id=u AND c.is_active
      AND c.effective_from<=d AND (c.effective_to IS NULL OR c.effective_to>=d)
    ORDER BY c.effective_from DESC,c.updated_at DESC,c.id LIMIT 1
  ),(
    -- Cùng toà, cùng ngày có đủ dấu sáng và tối mới tính là một ngày.
    -- Thiếu căn cứ hoặc hai toà cùng đứng đầu thì không tự loại toà nào.
    WITH paired_days AS (
      SELECT h.nearest_building_id bid,(h.slot_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date local_day
      FROM app_private.gps_checkin_pings h
      WHERE h.organization_id=o AND h.user_id=u AND h.slot_at>=(d-30)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'
        AND h.slot_at<d::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'
        AND extract(hour FROM h.slot_at AT TIME ZONE 'Asia/Ho_Chi_Minh') IN (8,21)
        AND h.fix_status='fresh' AND NOT coalesce(h.is_mock,false) AND h.nearest_distance_m<=100 AND h.accuracy_m<=100
        AND h.nearest_building_id IS NOT NULL
      GROUP BY h.nearest_building_id,local_day
      HAVING count(DISTINCT extract(hour FROM h.slot_at AT TIME ZONE 'Asia/Ho_Chi_Minh'))=2
    ), home_candidates AS (
      SELECT bid FROM paired_days GROUP BY bid HAVING count(*)>=10
      ORDER BY count(*) DESC FETCH FIRST ROW WITH TIES
    )
    SELECT (array_agg(bid))[1] FROM home_candidates HAVING count(*)=1
  )) bid
 ), evidence_points AS (
  SELECT ts,k FROM ev
  UNION ALL
  SELECT p.slot_at,'gps' FROM gps p CROSS JOIN home h
   WHERE p.bid IS NOT NULL AND p.bid IS DISTINCT FROM h.bid
     AND ((p.bid=p.prior AND p.slot_at-p.prev>interval '0' AND p.slot_at-p.prev<=interval '30 minutes')
       OR (p.bid=p.following_bid AND p.next_slot-p.slot_at>interval '0' AND p.next_slot-p.slot_at<=interval '30 minutes'))
 ), slots AS ($v1b$],
ARRAY[$v2a$LEFT JOIN ev e ON e.ts>=t$v2a$,
$v2b$LEFT JOIN evidence_points e ON e.ts>=t$v2b$]
    ]),
    ('app_private.work_outcomes_v1(uuid,uuid,date)', 'cccfbd375a94e9f27d6bd763a3de3898', '12303141fa0745d6291b28471cd4ca12', ARRAY[
ARRAY[$v0a$m.organization_id=o AND m.user_id=u$v0a$,
$v0b$m.organization_id=o AND m.staff_id=u$v0b$]
    ]),
    ('app_private.rescore_work_action_v1()', '992c3b82732659201aaa2015692de6da', '2af532671c8e98548f73f49453454ea0', ARRAY[
ARRAY[$v0a$m.user_id=target AND m.period_month$v0a$,
$v0b$m.staff_id=target AND m.period_month$v0b$]
    ])
  ) AS t(signature, before_hash, after_hash, edits) LOOP
    fn := pg_catalog.to_regprocedure(r.signature);
    SELECT md5(replace(p.prosrc, chr(13), '')) INTO body_hash FROM pg_catalog.pg_proc p WHERE p.oid = fn;
    CONTINUE WHEN body_hash = r.after_hash;
    IF body_hash IS DISTINCT FROM r.before_hash THEN
      RAISE EXCEPTION 'Thiếu hàm hoặc thân hàm đã đổi: %', r.signature USING ERRCODE = '55000';
    END IF;

    ddl := replace(pg_catalog.pg_get_functiondef(fn), chr(13), '');
    FOR i IN 1 .. array_length(r.edits, 1) LOOP
      IF (length(ddl) - length(replace(ddl, r.edits[i][1], ''))) / length(r.edits[i][1]) <> 1 THEN
        RAISE EXCEPTION 'Đoạn neo % của % không xuất hiện đúng một lần', i, r.signature USING ERRCODE = '55000';
      END IF;
      ddl := replace(ddl, r.edits[i][1], r.edits[i][2]);
    END LOOP;
    EXECUTE ddl;

    SELECT md5(replace(p.prosrc, chr(13), '')) INTO body_hash FROM pg_catalog.pg_proc p WHERE p.oid = fn;
    IF body_hash IS DISTINCT FROM r.after_hash THEN
      RAISE EXCEPTION 'Thân hàm sau khi vá không khớp: %', r.signature USING ERRCODE = '55000';
    END IF;
  END LOOP;
END
$va_than_ham$;
