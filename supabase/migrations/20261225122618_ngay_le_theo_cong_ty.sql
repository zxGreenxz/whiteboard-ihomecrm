-- =============================================================================
-- LƯƠNG: NGÀY LỄ CỦA CÔNG TY CÓ HIỆU LỰC DÙ AI THÊM (QUẢN TRỊ HAY CHỦ CÔNG TY)
--
-- VÌ SAO
--   Màn Lương ghi ngày lễ dưới tên người đăng nhập, còn các hàm dưới đây chỉ đọc ngày lễ mang tên quản trị hệ thống. Ngày lễ
--   Chủ công ty thêm vì vậy hiện trên lịch mà không có tác dụng ở thông báo thưởng, chuỗi ngày làm và kho khiên. Số ngày
--   chuẩn, điểm danh, đơn nghỉ và báo cáo kỳ đã dò theo công ty từ trước, nên cùng một ngày có chỗ tính lễ, có chỗ không.
--   Chiều ngược lại: ngày lễ của công ty này đang tính cả cho nhân viên công ty khác.
--
-- LÀM GÌ
--   Đổi điều kiện dò salary_holidays ở bốn hàm từ «do quản trị đứng tên» sang «thuộc đúng công ty». Bảng kê công việc đổi cùng
--   kiểu ở 20261225115743. Chỉ hỏi «có ngày lễ hay không», nên hai người cùng thêm một ngày vẫn là một ngày lễ.
--
-- KHÔNG ĐỔI public.v5_recompute_streak_legacy: chỉ dùng cho tháng trước mốc bắt đầu kho khiên, tức chuỗi đã ghi xong.
--
-- AN TOÀN CHẠY LẠI: ghim md5 thân trước và sau, thân lạ thì DỪNG, không đè; giữ chữ ký và ACL. KHÔNG sửa dòng dữ liệu nào,
-- không tính lại chuỗi đã ghi.
-- =============================================================================

BEGIN;

SET LOCAL lock_timeout = '15s';

DO $va_than_ham$
DECLARE
  r record; v_oid oid; v_md5 text; v_def text; i int;
BEGIN
  IF pg_catalog.to_regprocedure('app_private.v5_salary_org_of_user_v1(uuid)') IS NULL THEN
    RAISE EXCEPTION 'Thiếu app_private.v5_salary_org_of_user_v1' USING ERRCODE = '55000';
  END IF;
  FOR r IN SELECT * FROM (VALUES
    -- Thông báo thưởng lúc xong việc: cùng luật với bảng kê, theo công ty của việc.
    ('public.award_job_bonus(uuid)', '548576866b6fee6220d7cd53cb89870c', '052974685af0e7885bdea7eb19867d6b', ARRAY[
ARRAY[$v0a$    j.id,
    j.title,
$v0a$,
$v0b$    j.id,
    j.organization_id,
    j.title,
$v0b$],
ARRAY[$v1a$    WHERE h.user_id = v_owner AND h.holiday_date = v_job.ld
$v1a$,
$v1b$    WHERE h.organization_id = v_job.organization_id AND h.holiday_date = v_job.ld
$v1b$]
    ]),
    -- Chuỗi ngày làm và kho khiên: theo công ty của nhân viên. Số ngày chuẩn của tháng đã theo công ty từ 20260915074852, nên ngày lễ Chủ
    -- thêm bớt được ngày chuẩn mà chuỗi vẫn coi là ngày phải làm: nhân viên nghỉ lễ thì mất khiên hoặc đứt chuỗi.
    ('public.v5_recompute_streak(uuid,date)', '0a4a650e09d245b3a67502116ffc4924', 'a45c9eda02cf963628af40c495dc91ba', ARRAY[
ARRAY[$v0a$  v_owner UUID := (SELECT user_id FROM public.super_admins ORDER BY created_at LIMIT 1);
$v0a$,
$v0b$  -- Công ty tính ngày lễ. Người đã nghỉ không còn thành viên đang hoạt động: lấy công ty ghi trên hồ sơ, để tính lại tháng cũ không mất ngày lễ.
  v_cty_le UUID := COALESCE(app_private.v5_salary_org_of_user_v1(p_user), (SELECT p.organization_id FROM public.profiles p WHERE p.id = p_user));
$v0b$],
ARRAY[$v1a$h.user_id = v_owner AND h.holiday_date = v_d$v1a$,
$v1b$h.organization_id = v_cty_le AND h.holiday_date = v_d$v1b$]
    ]),
    ('public.v5_shield_bank(uuid,date)', '16722e40d9c809037ad1967725cb602f', 'b9d83ffa4b27c5fd476e85ee4e2406bc', ARRAY[
ARRAY[$v0a$  v_owner UUID := (SELECT user_id FROM public.super_admins ORDER BY created_at LIMIT 1);
$v0a$,
$v0b$  -- Công ty tính ngày lễ. Người đã nghỉ không còn thành viên đang hoạt động: lấy công ty ghi trên hồ sơ, để tính lại tháng cũ không mất ngày lễ.
  v_cty_le UUID := COALESCE(app_private.v5_salary_org_of_user_v1(p_user), (SELECT p.organization_id FROM public.profiles p WHERE p.id = p_user));
$v0b$],
ARRAY[$v1a$h.user_id = v_owner AND h.holiday_date = v_d$v1a$,
$v1b$h.organization_id = v_cty_le AND h.holiday_date = v_d$v1b$]
    ]),
    -- Lịch ngày làm ở màn lương của nhân viên: chỉ để hiện.
    ('public.get_salary_progress_v5(date)', '153c79958bbfa67c4ef86f1154ba584c', '74400c0f09e07c0a7175ecacb0596c65', ARRAY[
ARRAY[$v0a$              WHERE h.user_id=(SELECT user_id FROM public.super_admins ORDER BY created_at LIMIT 1)
$v0a$,
$v0b$              WHERE h.organization_id = COALESCE(app_private.v5_salary_org_of_user_v1(v_uid), (SELECT p.organization_id FROM public.profiles p WHERE p.id = v_uid))
$v0b$]
    ])
  ) AS t(ham, md5_cu, md5_moi, cap) LOOP
    v_oid := pg_catalog.to_regprocedure(r.ham);
    IF v_oid IS NULL THEN RAISE EXCEPTION 'Thiếu hàm %', r.ham USING ERRCODE = '55000'; END IF;
    SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_md5 FROM pg_catalog.pg_proc p WHERE p.oid = v_oid;
    CONTINUE WHEN v_md5 = r.md5_moi;
    IF v_md5 <> r.md5_cu THEN
      RAISE EXCEPTION 'Thân % không phải bản đã rà (đang có %, chờ %) — lấy lại định nghĩa rồi rà lại, không đè', r.ham, v_md5, r.md5_cu USING ERRCODE = '55000';
    END IF;
    v_def := replace(pg_catalog.pg_get_functiondef(v_oid), chr(13), '');
    FOR i IN 1 .. array_length(r.cap, 1) LOOP
      IF (length(v_def) - length(replace(v_def, r.cap[i][1], ''))) / length(r.cap[i][1]) <> 1 THEN
        RAISE EXCEPTION 'Đoạn neo % của % không xuất hiện đúng một lần', i, r.ham USING ERRCODE = '55000';
      END IF;
      v_def := replace(v_def, r.cap[i][1], r.cap[i][2]);
    END LOOP;
    EXECUTE v_def;
    SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_md5 FROM pg_catalog.pg_proc p WHERE p.oid = v_oid;
    IF v_md5 IS DISTINCT FROM r.md5_moi THEN
      RAISE EXCEPTION 'Sau khi vá, thân % không đúng bản mới (%)', r.ham, v_md5 USING ERRCODE = '55000';
    END IF;
  END LOOP;
END
$va_than_ham$;

COMMIT;
