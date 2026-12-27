-- Không ghi lại phiên khi nhận lại cùng mẫu. Vẫn cập nhật ngay mốc mới,
-- địa chỉ, thiết bị và lưu lượng. v_clients tiếp tục đếm CTE upserted.
-- Chỉ thay mệnh đề của sessions trong đúng bản hàm đã biết, giữ owner và ACL.
DO $migration$
DECLARE
  v_oid regprocedure := 'app_private.network_center_worker_ingest_legacy_impl_v1(text,jsonb)'::regprocedure;
  v_def text := replace(pg_get_functiondef(v_oid), E'\r\n', E'\n');
  v_set text := $set$    ON CONFLICT (organization_id, building_id, session_key) DO UPDATE SET
      interface_id = EXCLUDED.interface_id,
      observed_mac = EXCLUDED.observed_mac,
      address_history = CASE
        WHEN EXCLUDED.address_history = '[]'::jsonb
          OR public.network_client_sessions.address_history @> EXCLUDED.address_history
          THEN public.network_client_sessions.address_history
        ELSE public.network_client_sessions.address_history || EXCLUDED.address_history
      END,
      hostname = EXCLUDED.hostname,
      connection_type = EXCLUDED.connection_type,
      last_seen_at = GREATEST(public.network_client_sessions.last_seen_at, EXCLUDED.last_seen_at),
      rx_bytes = GREATEST(public.network_client_sessions.rx_bytes, EXCLUDED.rx_bytes),
      tx_bytes = GREATEST(public.network_client_sessions.tx_bytes, EXCLUDED.tx_bytes)
$set$;
  v_tail text := $tail$    RETURNING id
  )
  SELECT count(*) INTO v_clients FROM upserted;$tail$;
  v_guard text := $guard$    WHERE EXCLUDED.last_seen_at > public.network_client_sessions.last_seen_at
       OR GREATEST(public.network_client_sessions.rx_bytes, EXCLUDED.rx_bytes)
            IS DISTINCT FROM public.network_client_sessions.rx_bytes
       OR GREATEST(public.network_client_sessions.tx_bytes, EXCLUDED.tx_bytes)
            IS DISTINCT FROM public.network_client_sessions.tx_bytes
       OR public.network_client_sessions.interface_id IS DISTINCT FROM EXCLUDED.interface_id
       OR public.network_client_sessions.observed_mac IS DISTINCT FROM EXCLUDED.observed_mac
       OR public.network_client_sessions.hostname IS DISTINCT FROM EXCLUDED.hostname
       OR public.network_client_sessions.connection_type IS DISTINCT FROM EXCLUDED.connection_type
       OR NOT (public.network_client_sessions.address_history @> EXCLUDED.address_history)
       -- Nếu một gói chứa khoá trùng, giữ nhánh UPDATE gốc để PostgreSQL
       -- vẫn từ chối cả gói (21000), kể cả khi CTE current bỏ qua mẫu cũ.
       OR EXISTS (
         SELECT 1 FROM valid AS batch
         GROUP BY batch.organization_id, batch.building_id, batch."sessionKey"
         HAVING count(*) > 1
       )
$guard$;
BEGIN
  IF strpos(v_def, v_set || v_guard || v_tail) > 0 THEN
    RETURN;
  END IF;
  IF cardinality(string_to_array(v_def, v_set || v_tail)) <> 2
     OR strpos(v_def, 'INSERT INTO public.network_client_sessions (') = 0 THEN
    RAISE EXCEPTION 'Unexpected session upsert in %', v_oid;
  END IF;
  EXECUTE replace(v_def, v_set || v_tail, v_set || v_guard || v_tail);
END
$migration$;
