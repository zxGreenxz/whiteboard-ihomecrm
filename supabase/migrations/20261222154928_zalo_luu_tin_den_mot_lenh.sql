-- Zalo: lưu một tin nhắn đến bằng MỘT lệnh database thay vì ba.
--
-- VÌ SAO
--   Mỗi tin đến, worker Zalo gọi database ba lần: đọc hội thoại, ghi tin, cập nhật tin cuối và số chưa đọc. Đo production 24 giờ tới
--   19:09 ngày 22/12/2026: 26.889 trên 159.928 lệnh của worker là ba lệnh này. Cùng ngày máy chủ database đứng 9 lần vì các loạt lệnh
--   tới cùng lúc làm mở quá nhiều kết nối.
--
-- LÀM GÌ
--   Thêm public.zalo_worker_ingest_message_v1, worker/lib/inbound.js (handleInbound) gọi nó. Trong một giao dịch: tìm hoặc tạo hội
--   thoại, ghi tin nếu chưa có, cập nhật tin cuối và số chưa đọc. Luật giữ nguyên như worker đang làm:
--     · tin trùng (cùng nick, cùng mã Zalo) không ghi lần hai và không cộng chưa đọc;
--     · tin thiếu mã Zalo vẫn lưu nhưng không cộng chưa đọc, vì không phân biệt được với lần gửi lại;
--     · tin do chính nick gửi đặt số chưa đọc về 0.
--   Hai chỗ khác bản cũ, đều là lỗi khi hai tin tới cùng lúc:
--     · số chưa đọc cộng ngay trong lệnh UPDATE; trước đây hai lượt cùng đọc một số cũ nên đếm thiếu;
--     · hai tin đầu tiên của một hội thoại mới đều được lưu; trước đây lượt tạo hội thoại sau vướng khoá duy nhất và bỏ mất tin.
--   Lỗi ở bất kỳ bước nào thì lùi trọn, worker báo lỗi chứ không coi là đã lưu.
--
-- QUYỀN
--   SECURITY INVOKER, chỉ service_role gọi được. Hàm tự kiểm nick thuộc đúng công ty. Chủ sở hữu dòng lấy từ zalo_accounts, không nhận
--   từ lời gọi. Mọi trigger trên hai bảng (điền công ty, chặn tin riêng Hermes, kiểm quan hệ, gắn hồ sơ CRM) và kênh realtime chạy như cũ.
--
-- KHOÁ
--   Ghi tin lấy KEY SHARE trên hội thoại và SHARE trên nick (trong trigger), sau đó UPDATE hội thoại lấy NO KEY UPDATE. KEY SHARE và
--   NO KEY UPDATE không chặn nhau nên hai tin cùng hội thoại chỉ xếp hàng ở lệnh UPDATE, không chờ chéo. ĐỪNG đổi thành FOR UPDATE.
--
-- THỨ TỰ PHÁT HÀNH: áp migration này trước, đưa worker mới lên sau. Worker cũ không gọi hàm này nên vẫn chạy bình thường.
-- LÙI LẠI: đưa worker cũ lên trước, rồi DROP FUNCTION public.zalo_worker_ingest_message_v1(uuid,uuid,jsonb,jsonb). Không đổi dữ liệu.
-- CHẠY LẠI: vô hại.

CREATE OR REPLACE FUNCTION public.zalo_worker_ingest_message_v1(
  p_account_id uuid,
  p_organization_id uuid,
  p_conversation jsonb,  -- thread_id, thread_type; peer_name và peer_zalo_uid chỉ dùng khi phải tạo hội thoại
  p_message jsonb        -- direction, msg_type, body, media_url, media_label, media_meta, zalo_msg_id, cli_msg_id, zalo_raw, created_at
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_owner   uuid;
  v_conv    record;
  v_created boolean := false;
  v_new     boolean;
  v_unread  integer;
  v_thread  text := p_conversation->>'thread_id';
  v_msg_id  text := p_message->>'zalo_msg_id';
  v_out     boolean := (p_message->>'direction') = 'out';
  v_at      timestamptz := COALESCE((p_message->>'created_at')::timestamptz, now());
BEGIN
  IF v_thread IS NULL OR v_out IS NULL THEN
    RAISE EXCEPTION 'Tin Zalo thiếu hội thoại hoặc chiều gửi' USING ERRCODE = '22023';
  END IF;
  SELECT a.user_id INTO v_owner FROM public.zalo_accounts a
   WHERE a.id = p_account_id AND a.organization_id = p_organization_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Nick Zalo không thuộc công ty này' USING ERRCODE = '42501';
  END IF;

  SELECT c.id, c.user_id, c.organization_id, c.is_sale_partner INTO v_conv
    FROM public.zalo_conversations c WHERE c.account_id = p_account_id AND c.thread_id = v_thread;
  IF NOT FOUND THEN
    INSERT INTO public.zalo_conversations AS c(user_id, organization_id, account_id, thread_id, thread_type, peer_name, peer_zalo_uid, kind)
    VALUES (v_owner, p_organization_id, p_account_id, v_thread, p_conversation->>'thread_type',
      p_conversation->>'peer_name', p_conversation->>'peer_zalo_uid', 'unknown')
    ON CONFLICT (account_id, thread_id) DO NOTHING
    RETURNING c.id, c.user_id, c.organization_id, c.is_sale_partner INTO v_conv;
    v_created := FOUND;
    IF NOT v_created THEN
      -- Một tin khác vừa tạo hội thoại này; ON CONFLICT đã chờ nó xong nên câu đọc mới thấy dòng đó.
      SELECT c.id, c.user_id, c.organization_id, c.is_sale_partner INTO STRICT v_conv
        FROM public.zalo_conversations c WHERE c.account_id = p_account_id AND c.thread_id = v_thread;
    END IF;
  END IF;

  -- JSON null phải thành NULL của SQL, nếu không cột jsonb sẽ giữ chữ 'null'.
  INSERT INTO public.zalo_messages(user_id, organization_id, conversation_id, account_id, direction, msg_type, body,
    media_url, media_label, media_meta, zalo_msg_id, cli_msg_id, zalo_raw, status, created_at)
  VALUES (v_owner, p_organization_id, v_conv.id, p_account_id, p_message->>'direction', p_message->>'msg_type', p_message->>'body',
    p_message->>'media_url', p_message->>'media_label', NULLIF(p_message->'media_meta', 'null'::jsonb), v_msg_id,
    p_message->>'cli_msg_id', NULLIF(p_message->'zalo_raw', 'null'::jsonb), CASE WHEN v_out THEN 'sent' ELSE 'delivered' END, v_at)
  ON CONFLICT (account_id, zalo_msg_id) DO NOTHING;
  v_new := FOUND;

  UPDATE public.zalo_conversations c
     SET last_message_text = COALESCE(NULLIF(p_message->>'body', ''), '[Tin nhắn]'),
         last_message_at   = v_at,
         last_message_dir  = p_message->>'direction',
         unread_count      = CASE WHEN v_out THEN 0 WHEN v_new AND v_msg_id IS NOT NULL THEN c.unread_count + 1 ELSE c.unread_count END
   WHERE c.id = v_conv.id
  RETURNING c.unread_count INTO STRICT v_unread;

  RETURN jsonb_build_object(
    'conversation', jsonb_build_object('id', v_conv.id, 'unread_count', v_unread, 'user_id', v_conv.user_id,
      'organization_id', v_conv.organization_id, 'is_sale_partner', v_conv.is_sale_partner),
    'conversation_created', v_created,
    'message_new', v_new);
END
$function$;

COMMENT ON FUNCTION public.zalo_worker_ingest_message_v1(uuid, uuid, jsonb, jsonb) IS
  'Worker Zalo lưu một tin đến trong một giao dịch: tìm hoặc tạo hội thoại, ghi tin nếu chưa có, cập nhật tin cuối và số chưa đọc. Chỉ service_role.';
REVOKE ALL ON FUNCTION public.zalo_worker_ingest_message_v1(uuid, uuid, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.zalo_worker_ingest_message_v1(uuid, uuid, jsonb, jsonb) TO service_role;
