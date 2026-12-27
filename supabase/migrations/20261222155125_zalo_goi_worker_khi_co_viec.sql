-- =====================================================================
-- Database gọi Zalo worker khi có việc, thay cho worker hỏi hai bảng mỗi 2 giây.
--
-- VÌ SAO
--   Đo production 24 giờ tới 19:09 ngày 22/12/2026: worker gửi 159.928 lệnh, trong đó 81.730 lệnh chỉ để hỏi «có tin
--   nào cần gửi không» và «nick nào cần đăng nhập lại không», cho 909 tin gửi xong. Nhịp hỏi đều giữ kết nối PostgREST
--   không bao giờ rảnh để đóng.
--
-- LÀM GÌ
--   1. Trigger mức câu lệnh trên zalo_send_queue và zalo_accounts phát MỘT lời gọi vào kênh riêng tư `zalo-worker`:
--      'queue' = có tin tới hạn, 'accounts' = nick đổi. Lời gọi chỉ nêu loại việc, không có dữ liệu khách.
--      Nghe kênh riêng tư đi qua RLS của realtime.messages; bảng đó không có policy nào nên chỉ service_role nghe được.
--      Đừng thêm policy cho kênh này.
--   2. zalo_worker_heartbeat_v1: gia hạn lease (như lệnh PATCH cũ) và trả luôn việc tới hạn sớm nhất cùng dấu vân tay
--      danh sách nick. Lời gọi bị rớt thì nhịp này (5 giây một lần) thấy. Worker cũ không gọi hàm này nên vẫn chạy như cũ.
--
-- KHÔNG GỌI cho tin hẹn xa hơn 12 giây: nhịp 5 giây ở (2) báo trước giờ hẹn ít nhất hai lần, còn một đợt đăng phòng xếp
-- hàng trăm tin hẹn giờ thì đỡ hàng trăm lời gọi. Lần hoãn do chính worker ghi (15 giây trở lên) cũng không tự gọi lại
-- worker. Đổi nhịp trong worker/lib/lease.js thì xem lại số 12 này.
--
-- LỆNH GHI GỐC KHÔNG HỎNG VÌ LỜI GỌI: realtime.send tự nuốt lỗi, và khối EXCEPTION dưới đây nuốt phần còn lại. Cả hai
-- không bắt được query_canceled (57014), nên không được chờ khoá: realtime.messages bị khoá (Realtime tạo phân vùng ngày
-- trong lúc pg_dump đang chạy) thì LOCK … NOWAIT bỏ lời gọi ngay, không treo lệnh ghi tới khi bị huỷ. zalo_broadcast ghi
-- từng người một trong một lệnh, nên chờ dù chỉ 0,3 giây mỗi người cũng đủ quá hạn 8 giây. lock_timeout chặn phần còn lại.
-- =====================================================================
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION app_private.zalo_goi_worker_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' SET lock_timeout TO '300ms'
AS $$
DECLARE v_goi boolean := true;
BEGIN
  -- `moi` / `cu` là transition table khai ở từng trigger bên dưới.
  IF TG_TABLE_NAME = 'zalo_send_queue' AND TG_OP = 'INSERT' THEN
    SELECT EXISTS (
      SELECT 1 FROM moi WHERE moi.channel = 'personal' AND moi.status = 'queued'
        AND COALESCE(moi.not_before, '-infinity') <= clock_timestamp() + interval '12 seconds'
    ) INTO v_goi;
  ELSIF TG_TABLE_NAME = 'zalo_send_queue' THEN
    SELECT EXISTS (
      SELECT 1 FROM moi JOIN cu ON cu.id = moi.id
       WHERE moi.channel = 'personal' AND moi.status = 'queued'
         AND COALESCE(moi.not_before, '-infinity') <= clock_timestamp() + interval '12 seconds'
         AND (cu.status <> 'queued' OR cu.not_before IS DISTINCT FROM moi.not_before)
    ) INTO v_goi;
  ELSIF TG_OP = 'UPDATE' THEN
    -- Đúng các cột tick() trong worker/index.js đọc. qr_data, last_error, avatar_url đổi thì worker không cần biết.
    SELECT EXISTS (
      SELECT 1 FROM moi JOIN cu ON cu.id = moi.id
       WHERE (moi.user_id, moi.organization_id, moi.kind, moi.name, moi.status, moi.meta, moi.zalo_uid, moi.login_requested_at)
         IS DISTINCT FROM (cu.user_id, cu.organization_id, cu.kind, cu.name, cu.status, cu.meta, cu.zalo_uid, cu.login_requested_at)
    ) INTO v_goi;
  END IF;
  IF v_goi THEN
    LOCK TABLE realtime.messages IN ROW EXCLUSIVE MODE NOWAIT;
    PERFORM realtime.send('{}'::jsonb, CASE TG_TABLE_NAME WHEN 'zalo_send_queue' THEN 'queue' ELSE 'accounts' END, 'zalo-worker', true);
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'zalo_goi_worker_v1: %', SQLERRM;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION app_private.zalo_goi_worker_v1() FROM PUBLIC, anon, authenticated, service_role;

-- PostgreSQL không cho transition table đi cùng nhiều sự kiện hay danh sách cột ⇒ mỗi sự kiện một trigger.
CREATE OR REPLACE TRIGGER zz_zalo_goi_worker_ins AFTER INSERT ON public.zalo_send_queue
  REFERENCING NEW TABLE AS moi FOR EACH STATEMENT EXECUTE FUNCTION app_private.zalo_goi_worker_v1();
CREATE OR REPLACE TRIGGER zz_zalo_goi_worker_upd AFTER UPDATE ON public.zalo_send_queue
  REFERENCING OLD TABLE AS cu NEW TABLE AS moi FOR EACH STATEMENT EXECUTE FUNCTION app_private.zalo_goi_worker_v1();
CREATE OR REPLACE TRIGGER zz_zalo_goi_worker_them_xoa AFTER INSERT OR DELETE ON public.zalo_accounts
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.zalo_goi_worker_v1();
CREATE OR REPLACE TRIGGER zz_zalo_goi_worker_upd AFTER UPDATE ON public.zalo_accounts
  REFERENCING OLD TABLE AS cu NEW TABLE AS moi FOR EACH STATEMENT EXECUTE FUNCTION app_private.zalo_goi_worker_v1();

-- p_heartbeat_at là giờ của worker, như lệnh PATCH cũ: claimLease cũng so hạn lease bằng giờ máy worker.
CREATE OR REPLACE FUNCTION public.zalo_worker_heartbeat_v1(p_instance_id uuid, p_heartbeat_at timestamptz, p_org_ids uuid[] DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path TO ''
AS $$
DECLARE v_due timestamptz; v_rev text;
BEGIN
  UPDATE public.zalo_worker_lease SET heartbeat_at = p_heartbeat_at
   WHERE id = 'singleton' AND instance_id = p_instance_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('held', false); END IF;
  -- Cùng điều kiện với câu đọc việc trong worker/index.js.
  SELECT min(COALESCE(q.not_before, q.created_at)) INTO v_due FROM public.zalo_send_queue q
   WHERE q.channel = 'personal' AND q.status = 'queued' AND (p_org_ids IS NULL OR q.organization_id = ANY (p_org_ids));
  SELECT md5(COALESCE(string_agg(ROW(a.id, a.user_id, a.organization_id, a.name, a.status, a.meta, a.zalo_uid, a.login_requested_at)::text, '|' ORDER BY a.id), ''))
    INTO v_rev FROM public.zalo_accounts a
   WHERE a.kind = 'personal' AND (p_org_ids IS NULL OR a.organization_id = ANY (p_org_ids));
  RETURN jsonb_build_object('held', true, 'queue_due_at', v_due, 'accounts_rev', v_rev);
END $$;
REVOKE ALL ON FUNCTION public.zalo_worker_heartbeat_v1(uuid, timestamptz, uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.zalo_worker_heartbeat_v1(uuid, timestamptz, uuid[]) TO service_role;

NOTIFY pgrst, 'reload schema';
