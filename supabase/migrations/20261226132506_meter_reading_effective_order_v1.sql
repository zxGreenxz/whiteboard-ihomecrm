-- Hoá đơn lập sớm mang ngày cuối kỳ. Lần chốt trả phòng sau đó mới là
-- số đầu cho khách kế tiếp. Ghi bù kỳ cũ vẫn xếp theo ngày của kỳ cũ.
-- Chỉ thay thứ tự trong tám truy vấn trong sáu hàm và hai truy vấn trong view. Không đổi dữ liệu, bộ lọc, cách lấy số ban đầu
-- của đồng hồ chưa ghi, quyền, hay cách đối chiếu chỉ số đã lên hoá đơn.
-- Lùi bằng migration mới khôi phục sáu hàm và view trước khi áp.
DO $va_than_ham$
DECLARE
  r record;
  fn oid;
  body_hash text;
  ddl text;
  i integer;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    -- Trigger đặt số đầu cho lần ghi tiếp theo.
    ('public.auto_populate_previous_reading()', 'f82612341883caee4e9099402bc8a188', '9c659d87bc686912528934a94d3a825e', ARRAY[
ARRAY[$v0a$ORDER BY reading_date DESC, created_at DESC$v0a$,
$v0b$ORDER BY LEAST(reading_date, (created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date) DESC, created_at DESC, id DESC$v0b$]
    ]),
    -- Chỉ v_prev và v_start. Giữ nguyên dòng trùng tháng và trung bình ba kỳ.
    ('public.meter_readings_plan_v1(uuid,date,jsonb,boolean)', '9e1af9c918bb91b100532ac6179a1d22', '8ebc2df2fc882b06024114d0a242392b', ARRAY[
ARRAY[$v0a$mr.deleted_at IS NULL
          ORDER BY mr.reading_date DESC,mr.created_at DESC$v0a$,
$v0b$mr.deleted_at IS NULL
          ORDER BY LEAST(mr.reading_date, (mr.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date) DESC, mr.created_at DESC, mr.id DESC$v0b$],
ARRAY[$v1a$mr.id<>v_ex) ORDER BY mr.reading_date DESC,mr.created_at DESC$v1a$,
$v1b$mr.id<>v_ex) ORDER BY LEAST(mr.reading_date, (mr.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date) DESC, mr.created_at DESC, mr.id DESC$v1b$]
    ]),
    -- Danh sách đồng hồ.
    ('public.meters_list_v1(uuid,uuid[],text,uuid)', '26941b7a7b18a455ee3589ef26b6267b', 'b09eccc3e79f2ff7687a9941176ad863', ARRAY[
ARRAY[$v0a$ORDER BY mr.reading_date DESC,mr.created_at DESC$v0a$,
$v0b$ORDER BY LEAST(mr.reading_date, (mr.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date) DESC, mr.created_at DESC, mr.id DESC$v0b$]
    ]),
    -- Biểu mẫu nhận cùng dòng cho cả số và ngày.
    ('public.get_meters_without_readings(uuid,uuid,uuid,text,text)', 'f9151065ddbfbacd3a85993c416e4c7b', 'dedd7aa987631b514979be98488b4216', ARRAY[
ARRAY[$v0a$ORDER BY mr.reading_date DESC, mr.created_at DESC
       LIMIT 1)$v0a$,
$v0b$ORDER BY LEAST(mr.reading_date, (mr.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date) DESC, mr.created_at DESC, mr.id DESC
       LIMIT 1)$v0b$],
ARRAY[$v1a$ORDER BY mr.reading_date DESC, mr.created_at DESC
     LIMIT 1)$v1a$,
$v1b$ORDER BY LEAST(mr.reading_date, (mr.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date) DESC, mr.created_at DESC, mr.id DESC
     LIMIT 1)$v1b$]
    ]),
    -- Số đầu trước khi xác nhận.
    ('public.copilot_preview_meter_reading_v1(uuid,jsonb)', '876c92d85919f39b7a2790c6fbf02aca', '462a7b85488cff81366c5c42d8713555', ARRAY[
ARRAY[$v0a$ORDER BY mr.reading_date DESC, mr.created_at DESC$v0a$,
$v0b$ORDER BY LEAST(mr.reading_date, (mr.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date) DESC, mr.created_at DESC, mr.id DESC$v0b$]
    ]),
    -- Mốc lưu vết trước khi ghi.
    ('public.copilot_execute_meter_reading_v1(text,jsonb)', '16fedd1d917c367454722acf36d4563a', 'dddb649faf671f5e2f84b741c58141c4', ARRAY[
ARRAY[$v0a$ORDER BY mr.reading_date DESC, mr.created_at DESC$v0a$,
$v0b$ORDER BY LEAST(mr.reading_date, (mr.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date) DESC, mr.created_at DESC, mr.id DESC$v0b$]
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
      RAISE EXCEPTION 'Thân hàm sau khi đổi thứ tự không khớp: %', r.signature USING ERRCODE = '55000';
    END IF;
  END LOOP;
END
$va_than_ham$;

-- Trang Công tơ lấy số và ngày từ cùng một lần ghi, theo quyền của người xem.
DO $view_order$
DECLARE
  old_path text := current_setting('search_path');
  before_hash constant text := 'f70bdc112e070735ded629233352d1c2';
  after_hash constant text := '21549a600a2b3aa0d9ee4f04eddefedc';
  v oid := to_regclass('public.meters_with_latest_reading');
  current_hash text;
  options text[];
BEGIN
  -- Dùng cùng cách hiện tên bảng khi đối chiếu pg_get_viewdef.
  PERFORM set_config('search_path', 'pg_catalog, public, pg_temp', true);
  SELECT md5(replace(pg_get_viewdef(c.oid,false),chr(13),'')),c.reloptions
    INTO current_hash,options FROM pg_class c WHERE c.oid=v AND c.relkind='v';
  IF current_hash IS NULL OR current_hash NOT IN (before_hash,after_hash)
     OR options IS DISTINCT FROM ARRAY['security_invoker=true'] THEN
    RAISE EXCEPTION 'Định nghĩa hoặc quyền của meters_with_latest_reading đã đổi.' USING ERRCODE='55000';
  END IF;
  IF current_hash=before_hash THEN
    CREATE OR REPLACE VIEW public.meters_with_latest_reading WITH (security_invoker = true) AS
     SELECT m.id,
        m.user_id,
        m.code,
        m.name,
        m.building_id,
        b.name AS building_name,
        m.room_id,
        r.name AS room_name,
        m.service_id,
        s.name AS service_name,
        m.meter_type,
        m.status,
        m.installation_date,
        m.initial_reading,
        ( SELECT meter_readings.current_reading
               FROM meter_readings
              WHERE ((meter_readings.meter_id = m.id) AND (meter_readings.deleted_at IS NULL))
              ORDER BY LEAST(meter_readings.reading_date, (meter_readings.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date) DESC, meter_readings.created_at DESC, meter_readings.id DESC
             LIMIT 1) AS latest_reading,
        ( SELECT meter_readings.reading_date
               FROM meter_readings
              WHERE ((meter_readings.meter_id = m.id) AND (meter_readings.deleted_at IS NULL))
              ORDER BY LEAST(meter_readings.reading_date, (meter_readings.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date) DESC, meter_readings.created_at DESC, meter_readings.id DESC
             LIMIT 1) AS latest_reading_date,
        ( SELECT count(*) AS count
               FROM meter_readings
              WHERE ((meter_readings.meter_id = m.id) AND (meter_readings.deleted_at IS NULL))) AS total_readings,
        m.location_note,
        m.manufacturer,
        m.model,
        m.serial_number,
        m.notes,
        m.created_at,
        m.updated_at
       FROM (((meters m
         LEFT JOIN buildings b ON ((b.id = m.building_id)))
         LEFT JOIN rooms r ON ((r.id = m.room_id)))
         LEFT JOIN services s ON ((s.id = m.service_id)))
      WHERE (m.deleted_at IS NULL)
      ORDER BY b.name, r.name, m.meter_type;

    IF NOT EXISTS (SELECT FROM pg_class c WHERE c.oid=v AND c.reloptions=options
      AND md5(replace(pg_get_viewdef(c.oid,false),chr(13),''))=after_hash) THEN
      RAISE EXCEPTION 'Kiểm lại meters_with_latest_reading không khớp.' USING ERRCODE='55000';
    END IF;
  END IF;
  PERFORM set_config('search_path', old_path, true);
END
$view_order$;
