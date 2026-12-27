-- YC-01.e. Ghi bằng chứng báo vướng riêng, không đè ghi chú hoặc tự dời hạn.
BEGIN;

CREATE TABLE IF NOT EXISTS app_private.job_block_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  job_id uuid NOT NULL,
  job_version timestamptz NOT NULL,
  actor_id uuid NOT NULL,
  recipient_id uuid NOT NULL,
  note text NOT NULL CHECK (length(note) BETWEEN 1 AND 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(job_id, job_version, actor_id, note)
);
ALTER TABLE app_private.job_block_reports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE app_private.job_block_reports FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.report_job_blocked_v1(
  p_job uuid, p_note text, p_expected_updated_at timestamptz)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  j public.jobs%ROWTYPE;
  v_recipient uuid;
  v_id uuid;
  v_note text := btrim(p_note);
BEGIN
  SELECT * INTO j FROM public.jobs WHERE id=p_job AND assignee_id=v_uid
    AND organization_id=ANY(public.my_org_ids()) FOR UPDATE;
  IF NOT FOUND OR v_uid IS NULL OR NOT coalesce(app_private.org_active_member_v1(j.organization_id,v_uid),false)
     OR j.held_reason IS NOT NULL THEN
    RAISE EXCEPTION 'Chỉ người đang nhận việc mới báo được.' USING ERRCODE='42501',HINT='job_rule:not_assignee';
  END IF;
  IF NOT coalesce(app_private.org_work_flag_v1(j.organization_id,'postpone'),false) THEN
    RAISE EXCEPTION 'Chưa bật báo vướng.' USING ERRCODE='42501';
  END IF;
  IF v_note IS NULL OR length(v_note) NOT BETWEEN 1 AND 500 OR v_note !~ '[^[:space:]]' THEN
    RAISE EXCEPTION 'Ghi điều đang vướng, tối đa 500 ký tự.' USING ERRCODE='22023';
  END IF;
  IF j.status IS DISTINCT FROM 'IN_PROGRESS' OR p_expected_updated_at IS NULL OR j.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RAISE EXCEPTION 'Việc vừa thay đổi. Tải lại rồi thử lại.' USING ERRCODE='PT409',HINT='job_rule:stale';
  END IF;
  IF app_private.job_is_inspection_v1(j.id,j.organization_id,j.job_type_id) THEN
    RAISE EXCEPTION 'Hãy dùng Báo vướng tại lượt kiểm tra nhà.' USING ERRCODE='P0001',HINT='job_rule:inspection_only';
  END IF;
  IF j.user_id<>v_uid AND app_private.org_active_member_v1(j.organization_id,j.user_id)
     AND (j.building_id IS NULL OR app_private.duty_can_view_v1(j.user_id,j.building_id)) THEN
    v_recipient := j.user_id;
  ELSE
    v_recipient := app_private.job_system_actor_v1(j.organization_id);
  END IF;
  IF v_recipient IS NULL THEN RAISE EXCEPTION 'Chưa có người nhận báo vướng.' USING ERRCODE='55000'; END IF;
  INSERT INTO app_private.job_block_reports(organization_id,job_id,job_version,actor_id,recipient_id,note)
    VALUES(j.organization_id,j.id,j.updated_at,v_uid,v_recipient,v_note)
    ON CONFLICT (job_id,job_version,actor_id,note) DO NOTHING RETURNING id INTO v_id;
  IF v_id IS NULL THEN
    SELECT id INTO STRICT v_id FROM app_private.job_block_reports
      WHERE job_id=j.id AND job_version=j.updated_at AND actor_id=v_uid AND note=v_note;
  ELSE
    INSERT INTO public.notifications(organization_id,user_id,type,channel,status,subject,content,metadata)
      VALUES(j.organization_id,v_recipient,'ACTION_REQUIRED','IN_APP','PENDING',
        'Báo vướng · '||left(j.title,90),v_note,
        jsonb_build_object('event','JOB_BLOCKED','job_id',j.id,'report_id',v_id,'url','/my-day'));
  END IF;
  RETURN jsonb_build_object('job_id',j.id,'report_id',v_id);
END
$fn$;
ALTER FUNCTION public.report_job_blocked_v1(uuid,text,timestamptz) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.report_job_blocked_v1(uuid,text,timestamptz) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.report_job_blocked_v1(uuid,text,timestamptz) TO authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
