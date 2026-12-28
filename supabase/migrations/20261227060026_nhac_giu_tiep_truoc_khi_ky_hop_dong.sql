-- Chỉ đổi lời nhắc khi hết hạn giữ. Giữ nguyên điều kiện gửi và cách nối hồ sơ.
DO $nhac_giu_tiep$
DECLARE
  fn oid := to_regprocedure('app_private.exit_hold_expiry_tick_v1(timestamp with time zone)');
  current_hash text;
  ddl text;
  old_text constant text := $cu$||': hết hạn giữ, phòng đang rao lại; hợp đồng mới đầu tiên của phòng vẫn tự nối với hồ sơ trả phòng '
          ||COALESCE(r.contract_number,'')||'. Khách nhận còn thuê thì Giữ tiếp; khách nhận đã huỷ thì Mở bán lại rồi đổi trường hợp.'$cu$;
  new_text constant text := $moi$||': hết hạn giữ, phòng đang rao lại (hồ sơ trả phòng '
          ||COALESCE(r.contract_number,'')||'). Khách nhận còn thuê thì bấm Giữ tiếp TRƯỚC khi ký hợp đồng mới, ký trước thì hợp đồng không tự nối với hồ sơ. Khách nhận đã huỷ thì Mở bán lại rồi đổi trường hợp.'$moi$;
BEGIN
  SELECT md5(replace(p.prosrc, chr(13), '')) INTO current_hash FROM pg_catalog.pg_proc p WHERE p.oid = fn;
  IF current_hash = '1da6feaa9d8c1150e714c03b89215623' THEN RETURN; END IF;
  IF current_hash IS DISTINCT FROM '32607d204bed12663546865a9d132af2' THEN
    RAISE EXCEPTION 'Không khớp thân hàm nhắc hết hạn giữ' USING ERRCODE = '55000';
  END IF;
  ddl := replace(pg_get_functiondef(fn), chr(13), '');
  IF array_length(string_to_array(ddl, old_text), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Không tìm thấy đúng một lời nhắc hết hạn giữ' USING ERRCODE = '55000';
  END IF;
  EXECUTE replace(ddl, old_text, new_text);
  SELECT md5(replace(p.prosrc, chr(13), '')) INTO current_hash FROM pg_catalog.pg_proc p WHERE p.oid = fn;
  IF current_hash IS DISTINCT FROM '1da6feaa9d8c1150e714c03b89215623' THEN
    RAISE EXCEPTION 'Lời nhắc hết hạn giữ chưa khớp' USING ERRCODE = '55000';
  END IF;
END
$nhac_giu_tiep$;
