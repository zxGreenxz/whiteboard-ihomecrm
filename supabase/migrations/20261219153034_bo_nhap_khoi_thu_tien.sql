-- Giữ nguyên hai nhóm phòng theo ngày. Chỉ hiển thị hóa đơn được phép thu và hóa đơn đã thu.
DO $patch$
DECLARE
  fn regprocedure := 'public.thu_tien_collection_v1'::regproc::oid::regprocedure;
  body text := replace(pg_get_functiondef(fn), chr(13), '');
  original text;
  revised text;
BEGIN
  IF md5(body) = '544015744fc082f9e2f75d6ed97942fe' THEN RETURN; END IF;
  IF md5(body) <> 'bc43fb80c1840f7d544b2f98b7d07311' THEN
    RAISE EXCEPTION 'Hàm % khác phiên bản đã đối chiếu', fn USING ERRCODE = '55000';
  END IF;
  FOR original, revised IN SELECT * FROM (VALUES
    ($old$i.status::text<>'CANCELLED'$old$, $new$i.status::text NOT IN ('CANCELLED','DRAFT')$new$)
  ) edits
  LOOP
    IF array_length(string_to_array(body,original),1) <> 2 THEN
      RAISE EXCEPTION 'Sai điểm nối %', fn USING ERRCODE = '55000';
    END IF;
    body := replace(body,original,revised);
  END LOOP;
  EXECUTE body;
  IF md5(pg_get_functiondef(fn)) <> '544015744fc082f9e2f75d6ed97942fe' THEN
    RAISE EXCEPTION 'Sai kết quả cập nhật %', fn USING ERRCODE = '55000';
  END IF;
END
$patch$;
