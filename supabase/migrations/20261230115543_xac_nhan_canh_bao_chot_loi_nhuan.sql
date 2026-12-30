-- =====================================================================
-- Màn Chốt lợi nhuận: lưu ai đã xác nhận giữ nguyên từng cảnh báo của một nhà, và lúc nào.
--
-- CHỦ CHỐT (30/12/2026): cảnh báo gom theo từng nhà, mỗi mục được xác nhận riêng. Mở lại hôm sau không phải làm từ đầu.
--   Trước đây chỉ có một ô đánh dấu chung trong hộp chốt và không lưu lại.
--
-- LUẬT
--   Mỗi lần xác nhận hoặc mở lại là một dòng mới, không sửa và không xoá dòng cũ. Trạng thái đang dùng là dòng sau cùng của
--   mỗi mục. `stamp` là dấu nội dung của cảnh báo lúc xác nhận: số liệu đổi thì dấu đổi, trình duyệt coi mục đó chưa xác nhận.
--   Người ghi và người đọc phải chốt được lợi nhuận của đúng nhà đó: cùng phép kiểm với bản xem trước chốt.
--
-- KHÔNG ĐỔI: số tiền, bản chốt, phân bổ, các hàm chốt. Phiếu chờ vẫn do máy chủ chặn khi ghi, không phụ thuộc bảng này.
-- CHẠY LẠI: vô hại. LÙI: DROP hai hàm public, hàm app_private rồi bảng (mất lịch sử xác nhận, không ảnh hưởng bản chốt).
-- =====================================================================
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS app_private.profit_close_review_marks (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  building_id uuid NOT NULL REFERENCES public.buildings(id) ON DELETE CASCADE,
  period_month date NOT NULL CHECK (EXTRACT(day FROM period_month) = 1),
  task_key text NOT NULL CHECK (char_length(task_key) BETWEEN 1 AND 120),
  stamp text NOT NULL CHECK (stamp ~ '^[0-9a-f]{8,64}$'),
  kept boolean NOT NULL,
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 300),
  answer text CHECK (char_length(answer) BETWEEN 1 AND 300),
  actor_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS profit_close_review_marks_latest_idx
  ON app_private.profit_close_review_marks (organization_id, period_month, building_id, task_key, id DESC);
ALTER TABLE app_private.profit_close_review_marks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app_private.profit_close_review_marks FROM PUBLIC, anon, authenticated, service_role;

-- Các mục đang giữ nguyên của những nhà đã qua kiểm quyền ở hàm gọi.
CREATE OR REPLACE FUNCTION app_private.profit_close_marks_of_v1(p_org uuid, p_period date, p_buildings uuid[])
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $fn$
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'building_id', m.building_id, 'key', m.task_key, 'stamp', m.stamp, 'answer', m.answer,
           'by', app_private.ie_actor_display_name_v1(m.actor_id), 'at', m.created_at) ORDER BY m.id), '[]'::jsonb)
    FROM (SELECT DISTINCT ON (x.building_id, x.task_key) x.*
            FROM app_private.profit_close_review_marks x
           WHERE x.organization_id = p_org AND x.period_month = p_period AND x.building_id = ANY (p_buildings)
           ORDER BY x.building_id, x.task_key, x.id DESC) m
   WHERE m.kept;
$fn$;

-- VOLATILE vì phép kiểm quyền chung giữ khoá dòng công ty và tư cách thành viên.
CREATE OR REPLACE FUNCTION public.profit_close_marks_v1(p_organization_id uuid, p_period_month date)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_buildings uuid[];
BEGIN
  IF p_period_month IS NULL OR EXTRACT(day FROM p_period_month) <> 1 THEN
    RAISE EXCEPTION 'Kỳ phải là ngày đầu tháng' USING ERRCODE = '22023';
  END IF;
  PERFORM public._profit_assert_authorized_v2(p_organization_id, 'shareholder_profit.lock');
  SELECT COALESCE(array_agg(b.id), '{}'::uuid[]) INTO v_buildings
    FROM public.buildings b
   WHERE b.organization_id = p_organization_id AND b.deleted_at IS NULL AND NOT b.is_virtual
     AND COALESCE(public.can_access_building(b.id), false)
     AND (public.is_super_admin() OR public.authorize_v2('shareholder_profit.lock', p_organization_id, 'BUILDING', b.id));
  RETURN jsonb_build_object('organization_id', p_organization_id, 'period_month', p_period_month,
    'marks', app_private.profit_close_marks_of_v1(p_organization_id, p_period_month, v_buildings));
END
$fn$;

-- p_kept = true: giữ nguyên các mục. p_kept = false: mở lại. p_marks: [{"key","stamp","title","answer"}], tối đa 60 mục.
CREATE OR REPLACE FUNCTION public.profit_close_mark_v1(
  p_organization_id uuid, p_period_month date, p_building_id uuid, p_kept boolean, p_marks jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
SET lock_timeout = '5s'
AS $fn$
DECLARE
  v_mark jsonb;
  v_last app_private.profit_close_review_marks%ROWTYPE;
BEGIN
  IF p_period_month IS NULL OR EXTRACT(day FROM p_period_month) <> 1
     OR p_period_month > (pg_catalog.now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date THEN
    RAISE EXCEPTION 'Kỳ phải là ngày đầu của tháng đã bắt đầu' USING ERRCODE = '22023';
  END IF;
  IF p_kept IS NULL OR pg_catalog.jsonb_typeof(p_marks) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Thiếu mục cần xác nhận' USING ERRCODE = '22023';
  END IF;
  IF pg_catalog.jsonb_array_length(p_marks) NOT BETWEEN 1 AND 60 THEN
    RAISE EXCEPTION 'Mỗi lần xác nhận từ 1 tới 60 mục' USING ERRCODE = '22023';
  END IF;
  PERFORM public._profit_assert_authorized_v2(p_organization_id, 'shareholder_profit.lock');
  IF NOT EXISTS (
    SELECT FROM public.buildings b
     WHERE b.id = p_building_id AND b.organization_id = p_organization_id AND b.deleted_at IS NULL AND NOT b.is_virtual
       AND COALESCE(public.can_access_building(b.id), false)
       AND (public.is_super_admin() OR public.authorize_v2('shareholder_profit.lock', p_organization_id, 'BUILDING', b.id))
  ) THEN
    RAISE EXCEPTION 'Bạn không chốt được lợi nhuận của nhà này' USING ERRCODE = '42501';
  END IF;

  -- Bấm hai lần hoặc hai người cùng bấm: lượt sau thấy dòng của lượt trước, không ghi lặp.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('profit_close_marks:' || p_building_id::text || ':' || p_period_month::text, 0));
  FOR v_mark IN SELECT e.value FROM pg_catalog.jsonb_array_elements(p_marks) AS e(value) LOOP
    v_last := NULL;
    SELECT * INTO v_last FROM app_private.profit_close_review_marks x
     WHERE x.organization_id = p_organization_id AND x.period_month = p_period_month
       AND x.building_id = p_building_id AND x.task_key = v_mark->>'key'
     ORDER BY x.id DESC LIMIT 1;
    CONTINUE WHEN CASE WHEN p_kept
      THEN COALESCE(v_last.kept, false) AND v_last.stamp = v_mark->>'stamp'
      ELSE NOT COALESCE(v_last.kept, false) END;
    INSERT INTO app_private.profit_close_review_marks
      (organization_id, building_id, period_month, task_key, stamp, kept, title, answer, actor_id)
    VALUES (p_organization_id, p_building_id, p_period_month, v_mark->>'key', v_mark->>'stamp', p_kept,
      v_mark->>'title', NULLIF(v_mark->>'answer', ''), auth.uid());
  END LOOP;
  RETURN jsonb_build_object('organization_id', p_organization_id, 'period_month', p_period_month,
    'marks', app_private.profit_close_marks_of_v1(p_organization_id, p_period_month, ARRAY[p_building_id]));
END
$fn$;

ALTER FUNCTION app_private.profit_close_marks_of_v1(uuid, date, uuid[]) OWNER TO postgres;
ALTER FUNCTION public.profit_close_marks_v1(uuid, date) OWNER TO postgres;
ALTER FUNCTION public.profit_close_mark_v1(uuid, date, uuid, boolean, jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.profit_close_marks_of_v1(uuid, date, uuid[]) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.profit_close_marks_v1(uuid, date) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.profit_close_mark_v1(uuid, date, uuid, boolean, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.profit_close_marks_v1(uuid, date) TO authenticated;
GRANT EXECUTE ON FUNCTION public.profit_close_mark_v1(uuid, date, uuid, boolean, jsonb) TO authenticated;

COMMIT;
