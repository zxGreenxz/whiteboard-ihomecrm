-- Worker Zalo: đọc gộp mọi dòng mà các phép kiểm trước khi gửi MỘT tin cần, bằng một lệnh.
--
-- TRIỆU CHỨNG: 24 giờ tới 19:09 ngày 22/12/2026 mỗi tin gửi đi tốn khoảng 24 lệnh database, gần hết là lệnh đọc lẻ của
--   scope-guard, automation-delivery, automation-content-guard, sale-batch-guard và thứ tự các phần của phòng. Các loạt
--   lệnh đó góp phần làm máy chủ dữ liệu cạn bộ nhớ chín lần trong ngày.
-- SỬA: thêm một hàm CHỈ ĐỌC. Worker nêu đúng khoá nó cần (p_need), hàm trả về dòng tương ứng.
--   HÀM NÀY KHÔNG CHỨA LUẬT: không quyết định tin nào được gửi, không phân tích payload, không lọc bớt dòng sai phạm vi
--   (dòng của công ty khác vẫn trả về kèm organization_id để JavaScript từ chối đúng lý do). Luật chỉ có một bản, ở worker/lib.
--   Kiểm ảnh và danh sách phòng gọi lại nguyên hai hàm đang chạy.
-- KHÔNG ĐỔI: nhận việc, xin phép gửi, chốt kết quả và dừng đợt (bốn hàm ghi chặn gửi trùng) giữ nguyên.
-- QUYỀN: SECURITY INVOKER, chỉ service_role gọi được.
-- LÙI LẠI: chạy lại bản worker trước rồi DROP FUNCTION. Bản worker trước không gọi hàm này nên áp trước không ảnh hưởng gì.
-- CHẠY LẠI: vô hại.

CREATE OR REPLACE FUNCTION public.zalo_worker_send_facts_v1(p_org uuid, p_need jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path TO 'pg_catalog', 'public'
AS $fn$
DECLARE
  v_out jsonb := '{}'::jsonb;
  v_row jsonb;
  n jsonb;
  v_waiting boolean := false;
BEGIN
  IF jsonb_typeof(p_need) IS DISTINCT FROM 'object'
     OR EXISTS (SELECT 1 FROM jsonb_object_keys(p_need) k WHERE k NOT IN ('account', 'conversation', 'thread', 'target', 'messages',
       'attachments', 'forward', 'automation', 'lock', 'oneshot', 'batch', 'parts', 'rooms')) THEN
    RAISE EXCEPTION 'zalo_worker_send_facts_v1: p_need không hợp lệ' USING ERRCODE = '22023';
  END IF;

  -- Phạm vi của lệnh: tài khoản, hội thoại, tin đích, tin sẽ ghi biên nhận, ảnh.
  IF p_need ? 'account' THEN
    v_row := NULL;
    SELECT jsonb_build_object('id', a.id, 'user_id', a.user_id, 'organization_id', a.organization_id, 'status', a.status)
      INTO v_row FROM public.zalo_accounts a WHERE a.id = (p_need->>'account')::uuid;
    v_out := v_out || jsonb_build_object('account', v_row);
  END IF;

  IF p_need ? 'conversation' THEN
    v_row := NULL;
    SELECT jsonb_build_object('id', c.id, 'account_id', c.account_id, 'organization_id', c.organization_id,
        'thread_id', c.thread_id, 'thread_type', c.thread_type, 'is_sale_partner', c.is_sale_partner)
      INTO v_row FROM public.zalo_conversations c WHERE c.id = (p_need->>'conversation')::uuid;
    v_out := v_out || jsonb_build_object('conversation', v_row);
  END IF;

  IF p_need ? 'thread' THEN
    n := p_need->'thread';
    v_row := NULL;
    SELECT jsonb_build_object('id', c.id, 'account_id', c.account_id, 'organization_id', c.organization_id,
        'thread_id', c.thread_id, 'thread_type', c.thread_type)
      INTO v_row FROM public.zalo_conversations c
     WHERE c.account_id = (n->>'account')::uuid AND c.thread_id = n->>'thread_id';
    v_out := v_out || jsonb_build_object('thread', v_row);
  END IF;

  IF p_need ? 'target' THEN
    n := p_need->'target';
    v_row := NULL;
    SELECT jsonb_build_object('id', m.id, 'conversation_id', m.conversation_id, 'direction', m.direction, 'sent_by', m.sent_by)
      INTO v_row FROM public.zalo_messages m
     WHERE m.account_id = (n->>'account')::uuid AND m.zalo_msg_id = n->>'zalo_msg_id';
    v_out := v_out || jsonb_build_object('target', v_row);
  END IF;

  IF p_need ? 'messages' THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id', m.id, 'account_id', m.account_id, 'organization_id', m.organization_id,
        'conversation_id', m.conversation_id, 'direction', m.direction)), '[]'::jsonb)
      INTO v_row FROM public.zalo_messages m
     WHERE m.id = ANY (ARRAY(SELECT i::uuid FROM jsonb_array_elements_text(p_need->'messages') i));
    v_out := v_out || jsonb_build_object('messages', v_row);
  END IF;

  IF p_need ? 'attachments' THEN
    -- Một lệnh cho cả danh sách; từng ảnh vẫn do đúng hàm phạm vi đang chạy trả lời, theo thứ tự đã hỏi.
    n := p_need->'attachments';
    SELECT COALESCE(jsonb_agg(public.zalo_worker_attachment_allowed_v1(p_org, (n->>'account')::uuid, i.item->>'bucket', i.item->>'path')
        ORDER BY i.ord), '[]'::jsonb)
      INTO v_row FROM jsonb_array_elements(n->'items') WITH ORDINALITY AS i(item, ord);
    v_out := v_out || jsonb_build_object('attachments', v_row);
  END IF;

  IF p_need ? 'forward' THEN
    -- Tin nguồn của lệnh chuyển tiếp, kèm tài khoản và hội thoại của chính các tin đó.
    WITH src AS (
      SELECT m.id, m.account_id, m.organization_id, m.conversation_id, m.msg_type, m.media_url, m.media_meta, m.media_label,
          m.body, m.status, m.hidden_at
        FROM public.zalo_messages m
       WHERE m.id = ANY (ARRAY(SELECT i::uuid FROM jsonb_array_elements_text(p_need->'forward') i))
    )
    SELECT jsonb_build_object(
        'rows', COALESCE((SELECT jsonb_agg(to_jsonb(src)) FROM src), '[]'::jsonb),
        'accounts', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', a.id, 'organization_id', a.organization_id))
          FROM public.zalo_accounts a WHERE a.id IN (SELECT account_id FROM src)), '[]'::jsonb),
        'conversations', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', c.id, 'account_id', c.account_id, 'organization_id', c.organization_id))
          FROM public.zalo_conversations c WHERE c.id IN (SELECT conversation_id FROM src)), '[]'::jsonb))
      INTO v_row;
    v_out := v_out || jsonb_build_object('forward', v_row);
  END IF;

  -- Điều kiện của tin tự động: cấu hình, nhóm Lock, lượt gửi một lần, lần dừng khẩn cấp.
  IF p_need ? 'automation' THEN
    n := p_need->'automation';
    v_row := NULL;
    SELECT jsonb_build_object('enabled', a.enabled, 'config', a.config)
        || CASE WHEN n->'stats' = 'true'::jsonb THEN jsonb_build_object('stats', a.stats) ELSE '{}'::jsonb END
      INTO v_row FROM public.zalo_automations a WHERE a.organization_id = p_org AND a.kind = n->>'kind';
    v_out := v_out || jsonb_build_object('automation', v_row);
  END IF;

  IF p_need ? 'lock' THEN
    -- Hai tài khoản có thể trỏ tới cùng một nhóm qua hai hội thoại, nên tra lần báo Lock trước theo thread.
    n := p_need->'lock';
    v_row := NULL;
    SELECT jsonb_build_object('code', r.code, 'name', r.name, 'building_id', r.building_id, 'building', jsonb_build_object('name', b.name))
      INTO v_row FROM public.rooms r JOIN public.buildings b ON b.id = r.building_id
     WHERE r.organization_id = p_org AND r.id = (n->>'room')::uuid AND r.deleted_at IS NULL
       AND b.organization_id = p_org AND b.is_virtual = false AND b.deleted_at IS NULL;
    v_out := v_out || jsonb_build_object('lock', jsonb_build_object('room', v_row, 'already_sent', EXISTS (
      SELECT 1 FROM public.zalo_send_queue q JOIN public.zalo_conversations c ON c.id = q.conversation_id
       WHERE q.organization_id = p_org AND q.id <> (n->>'job')::uuid
         AND c.thread_id = (SELECT x.thread_id FROM public.zalo_conversations x WHERE x.id = (n->>'conversation')::uuid)
         AND q.payload->>'tu_dong' = 'true' AND q.payload->>'automation_request_key' LIKE n->>'like'
         AND (q.provider_started_at IS NOT NULL OR q.status = 'sent'))));
  END IF;

  IF p_need ? 'oneshot' THEN
    v_row := NULL;
    SELECT jsonb_build_object('organization_id', o.organization_id, 'status', o.status, 'recipients', to_jsonb(o.recipients))
      INTO v_row FROM public.zalo_automation_oneshots o WHERE o.id = (p_need->>'oneshot')::uuid;
    v_out := v_out || jsonb_build_object('oneshot', jsonb_build_object('row', v_row,
      'last_stop', (SELECT max(r.created_at) FROM public.zalo_automation_runs r
        WHERE r.organization_id = p_org AND r.kind = 'broadcast_vacant' AND r.mode = 'stopped'),
      'last_save', (SELECT max(a.updated_at) FROM public.zalo_automations a WHERE a.organization_id = p_org)));
  END IF;

  -- Phanh của đợt đăng phòng và thứ tự các phần của một phòng.
  IF p_need ? 'batch' THEN
    n := p_need->'batch';
    -- `payload ? 'sale_batch_id'` đã nằm trong phép so bằng bên dưới; ghi ra để dùng được zalo_sale_batch_live_job_idx.
    SELECT COALESCE(jsonb_agg(to_jsonb(e) - 'created_at' ORDER BY e.created_at), '[]'::jsonb) INTO v_row FROM (
      SELECT q.id, q.status, q.not_before, q.processing_instance_id, q.provider_started_at, q.message_id,
          q.payload->'message_ids' AS message_ids, q.organization_id, q.account_id, q.conversation_id, q.created_at
        FROM public.zalo_send_queue q
       WHERE q.organization_id = p_org AND q.account_id = (n->>'account')::uuid AND q.conversation_id = (n->>'conversation')::uuid
         AND q.payload ? 'sale_batch_id' AND q.payload->>'sale_batch_id' = n->>'id'
         AND q.status IN ('queued', 'processing') AND q.created_at < (n->>'created_at')::timestamptz
       ORDER BY q.created_at LIMIT 100) e;
    v_waiting := v_row <> '[]'::jsonb;
    v_row := jsonb_build_object('earlier', v_row,
      'halted', EXISTS (SELECT 1 FROM public.zalo_automation_runs r
        WHERE r.organization_id = p_org AND r.kind = 'broadcast_vacant' AND r.mode = 'failed'
          AND r.detail->>'sale_batch' = n->>'id' AND r.detail->>'auto_halt' = 'true'
          AND (n->>'since' IS NULL OR r.created_at >= (n->>'since')::timestamptz)),
      'outcomes', (SELECT COALESCE(jsonb_agg(jsonb_build_object('status', d.status, 'last_error', d.last_error)
            ORDER BY d.processed_at DESC), '[]'::jsonb) FROM (
          SELECT q.status, q.last_error, q.processed_at FROM public.zalo_send_queue q
           WHERE q.organization_id = p_org AND q.payload->>'sale_batch_id' = n->>'id' AND q.status IN ('sent', 'failed')
             AND q.processed_at IS NOT NULL AND (n->>'since' IS NULL OR q.created_at >= (n->>'since')::timestamptz)
           ORDER BY q.processed_at DESC LIMIT (n->>'window')::integer) d));
    IF n->'held' = 'true'::jsonb THEN
      v_row := v_row || jsonb_build_object('last_provider_started_at', (SELECT max(q.provider_started_at) FROM public.zalo_send_queue q
        WHERE q.organization_id = p_org AND q.account_id = (n->>'account')::uuid AND q.conversation_id = (n->>'conversation')::uuid
          AND q.payload->>'sale_batch_id' = n->>'id' AND q.provider_started_at IS NOT NULL
          AND (n->>'since' IS NULL OR q.created_at >= (n->>'since')::timestamptz)));
    END IF;
    v_out := v_out || jsonb_build_object('batch', v_row);
  END IF;

  IF p_need ? 'parts' THEN
    n := p_need->'parts';
    IF n ? 'like' THEN
      -- failed < processing < queued < sent: một dòng đầu đủ biết cả lô có lỗi, còn chờ hay đã đủ.
      SELECT COALESCE(jsonb_agg(d.status), '[]'::jsonb) INTO v_row FROM (
        SELECT q.status FROM public.zalo_send_queue q
         WHERE q.organization_id = p_org AND q.account_id = (n->>'account')::uuid AND q.conversation_id = (n->>'conversation')::uuid
           AND q.payload->>'automation_request_key' LIKE n->>'like'
         ORDER BY q.status LIMIT 1) d;
    ELSE
      SELECT COALESCE(jsonb_agg(q.status), '[]'::jsonb) INTO v_row FROM public.zalo_send_queue q
       WHERE q.organization_id = p_org AND q.account_id = (n->>'account')::uuid AND q.conversation_id = (n->>'conversation')::uuid
         AND q.payload->>'automation_request_key' = ANY (ARRAY(SELECT jsonb_array_elements_text(n->'keys')))
         AND q.created_at < (n->>'before')::timestamptz;
    END IF;
    v_out := v_out || jsonb_build_object('parts', v_row);
  END IF;

  -- Danh sách phòng là phần nặng nhất: worker xin bỏ qua khi tin còn phải chờ tin trước của đợt.
  IF p_need ? 'rooms' THEN
    IF p_need->>'rooms' = 'unless_waiting' AND v_waiting THEN
      v_out := v_out || '{"rooms":{"skipped":true}}'::jsonb;
    ELSE
      v_out := v_out || jsonb_build_object('rooms', public.zalo_phong_trong_cho_worker_v1(p_org));
    END IF;
  END IF;

  RETURN v_out;
END
$fn$;

COMMENT ON FUNCTION public.zalo_worker_send_facts_v1(uuid, jsonb) IS
  'Worker Zalo đọc một lần mọi dòng mà các phép kiểm trước khi gửi một tin cần (worker/lib/send-facts.js). Chỉ đọc, không chứa luật.';
REVOKE ALL ON FUNCTION public.zalo_worker_send_facts_v1(uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.zalo_worker_send_facts_v1(uuid, jsonb) TO service_role;

-- Tự kiểm: sai ở đâu thì lùi cả migration.
DO $sau$
DECLARE f regprocedure := 'public.zalo_worker_send_facts_v1(uuid,jsonb)'::regprocedure;
BEGIN
  IF NOT has_function_privilege('service_role', f, 'EXECUTE') OR has_function_privilege('anon', f, 'EXECUTE')
     OR has_function_privilege('authenticated', f, 'EXECUTE')
     OR (SELECT prosecdef OR provolatile <> 's' FROM pg_proc WHERE oid = f) THEN
    RAISE EXCEPTION 'zalo_worker_send_facts_v1: quyền hoặc tính chỉ đọc không như dự kiến' USING ERRCODE = '55000';
  END IF;
END
$sau$;
