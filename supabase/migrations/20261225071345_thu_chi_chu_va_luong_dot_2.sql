-- =============================================================================
-- THU CHI ĐỢT 2: CHỮ TRẠNG THÁI PHIẾU
--
-- VÌ SAO
--   1. Phiếu chi chỉ còn Chưa chi / Đã chi, phiếu thu Chờ thu / Đã thu, nhưng chuông, ghi chú phiếu hoàn khách
--      và bản xem trước của trợ lý còn nói «chờ duyệt», «đã duyệt».
--
-- LÀM GÌ
--   1. Đổi chữ ở 8 hàm và nhãn 6 thao tác của trợ lý. Không đổi luật nào.
--
-- AN TOÀN CHẠY LẠI: vá có ghim md5 trước và sau, thân lạ thì dừng.
-- KHÔNG sửa dòng dữ liệu tiền nào.
-- =============================================================================

BEGIN;

SET LOCAL lock_timeout = '15s';

-- ---------------------------------------------------------------------------
-- 1. CHỮ
-- ---------------------------------------------------------------------------
-- Vá thân hàm đang chạy: ghim md5 trước và sau. Thân đã là bản mới thì bỏ qua, thân lạ thì DỪNG, không đè.
DO $va_than_ham$
DECLARE
  r record; v_oid oid; v_md5 text; v_def text; i int;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    -- Chuông: luôn nói theo trạng thái phiếu, không còn «chờ bạn duyệt».
    ('app_private.notify_ie_pending_refresh_v1(uuid,uuid)', 'dfd26750c0a5592b3a022d1feb32db29', '6e529cfb6817a554d88081ffaeb4019c', ARRAY[
ARRAY[$v0a$  v_mot    boolean := app_private.thu_chi_mot_duong_v1(p_org);  -- 25/12/2026
$v0a$,
$v0b$$v0b$],
ARRAY[$v1a$case when not v_mot then 'Phiếu chờ bạn duyệt' when v_thu > 0 then$v1a$,
$v1b$case when v_thu > 0 then$v1b$],
ARRAY[$v2a$case when not v_mot then ' phiếu đang chờ bạn duyệt · tổng ' when v_thu > 0 then$v2a$,
$v2b$case when v_thu > 0 then$v2b$]
    ]),
    -- Thông báo kết quả phiếu: chi / ghi nhận / huỷ. Phiếu thu nói Chờ thu.
    ('app_private.notify_ie_lifecycle_v1()', '7d68092fa667847dfe829d9d47ff8a49', 'ba60ea01bb6164392640f0eeece82cb2', ARRAY[
ARRAY[$v0a$case when v_mot then 'Phiếu đã chi' else 'Phiếu đã được duyệt' end$v0a$,
$v0b$case when v_mot then 'Phiếu đã chi' else 'Phiếu đã ghi nhận' end$v0b$],
ARRAY[$v1a$case when v_mot then ' chi.' else ' duyệt.' end$v1a$,
$v1b$case when v_mot then ' chi.' else ' ghi nhận.' end$v1b$],
ARRAY[$v2a$case when not v_mot then 'Phiếu bị huỷ khi đang chờ duyệt'
                        when OLD.approval_status = 'APPROVED' then 'Phiếu đã chi bị huỷ' else 'Phiếu chưa chi bị huỷ' end$v2a$,
$v2b$case when OLD.approval_status = 'APPROVED' then 'Phiếu đã chi bị huỷ'
                        when NEW.type = 'EXPENSE' then 'Phiếu chưa chi bị huỷ' else 'Phiếu chờ thu bị huỷ' end$v2b$],
ARRAY[$v3a$'Không cần duyệt nữa'$v3a$,
$v3b$case when NEW.type = 'EXPENSE' then 'Phiếu chưa chi bị huỷ' else 'Phiếu chờ thu bị huỷ' end$v3b$],
ARRAY[$v4a$' huỷ, bạn không cần duyệt.'$v4a$,
$v4b$' huỷ, bạn không cần xử lý nữa.'$v4b$],
ARRAY[$v5a$' phiếu chờ duyệt vừa bị '$v5a$,
$v5b$' phiếu đang chờ vừa bị '$v5b$]
    ]),
    -- Ghi chú phiếu hoàn khách khi thanh lý: ghi chú nằm lại sau khi chi nên không ghi trạng thái.
    ('public.terminate_contract_move_out_impl(uuid,date,numeric,numeric,numeric,numeric,text,jsonb,text,uuid,jsonb)', '210353e9a442eaa6d8b2eb3cb612cc8b', '30220cd020f595cbfbae58a504158f4b', ARRAY[
ARRAY[$v0a$Phiếu chi hoàn khách (tiền thật). CHỌN SỔ QUỸ chi tiền (Sửa phiếu) rồi mới duyệt được.$v0a$,
$v0b$Phiếu chi hoàn khách (tiền thật). Người giữ sổ bấm Chi, chọn sổ và thêm ảnh.$v0b$],
ARRAY[$v1a$(phiếu chi chờ duyệt — chọn sổ quỹ khi duyệt)$v1a$,
$v1b$(phiếu chi, chọn sổ khi bấm Chi)$v1b$]
    ]),
    -- Ô phí đã có phiếu: hàm đếm cả phiếu chưa chi nên bỏ chữ «được duyệt».
    ('public.preview_special_fees_v1(text,uuid[])', '594f53efbe338f7995109806457c3b9c', '8f0706155af6b3ef83ab45721bea8f85', ARRAY[
ARRAY[$v0a$'Kỳ này đã có phiếu chi được duyệt'$v0a$,
$v0b$'Kỳ này đã có phiếu chi'$v0b$]
    ]),
    -- Trợ lý: phiếu giữ chỗ là phiếu thu, trạng thái Chờ thu.
    ('public.copilot_preview_reservation_deposit_v1(uuid,jsonb)', '109aae4a1190a821101d85cd5ffa70e6', 'b4e7cae08806e87b85b6f762dfc50c8e', ARRAY[
ARRAY[$v0a$'Chờ duyệt (PENDING_APPROVAL) — chưa vào sổ quỹ'$v0a$,
$v0b$'Chờ thu, chưa vào sổ quỹ'$v0b$]
    ]),
    -- Trợ lý: phiếu chi lương sinh ở Chưa chi.
    ('public.copilot_preview_salary_chi_luong_v1(uuid,jsonb)', '82e14928465373c81f777f56507d4e0f', '2b48e31204ba128f038cc7928702e3a2', ARRAY[
ARRAY[$v0a$'Se tao phieu chi luong UNAPPROVED va NOP vao hang cho duyet (khong tu duyet, khong tu chi tien). KHONG ho tro can tru tien phong qua Copilot — lam tren giao dien thuong neu can.'$v0a$,
$v0b$'Tạo phiếu chi lương ở Chưa chi, tiền chưa ra khỏi sổ quỹ. Không trừ tiền phòng ở đây, cần thì làm ở trang Lương.'$v0b$]
    ]),
    -- Trợ lý: phiếu hoàn cọc sinh ở Chưa chi.
    ('public.copilot_preview_termination_hoan_coc_v1(uuid,jsonb)', '85108e4e40ea4597a7f59e171447eef7', '4618aa190f6451efc4545a15817f8d5e', ARRAY[
ARRAY[$v0a$'Se sinh phieu chi hoan coc o trang thai CHO DUYET — tien chi ra khoi ket khi co nguoi duyet'$v0a$,
$v0b$'Tạo phiếu chi hoàn cọc ở Chưa chi, tiền chỉ ra khỏi sổ khi người giữ sổ bấm Chi'$v0b$]
    ]),
    -- Trợ lý: phiếu chi mới ở Chưa chi, phiếu thu mới ở Chờ thu.
    ('public.copilot_preview_income_expense_legacy_v1(uuid,jsonb)', '3539fa9762fba216eedc35da3a616ef8', 'ea530c2c8a07c49dae2819b931e13670', ARRAY[
ARRAY[$v0a$'trang_thai', 'CHO DUYET'$v0a$,
$v0b$'trang_thai', CASE WHEN v_loai = 'THU' THEN 'Chờ thu' ELSE 'Chưa chi' END$v0b$]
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

-- Nhãn thao tác của trợ lý, khớp src/copilot/plan/actionCatalog.ts. Phiếu chi không đi các thao tác duyệt / vào sổ nữa
-- (app_private.copilot_chan_phieu_chi_v1) nên nhãn chỉ còn phiếu thu.
UPDATE app_private.copilot_action_registry r
   SET label_vi = n.nhan
  FROM (VALUES
    ('income_expense.duyet',        'Duyệt phiếu thu'),
    ('income_expense.duyet_vao_so', 'Duyệt và vào sổ phiếu thu'),
    ('income_expense.vao_so',       'Vào sổ phiếu thu đã duyệt'),
    ('income_expense.nop_ho_so',    'Nộp phiếu thu vào hộp chờ duyệt'),
    ('reservation_deposit.create',  'Tạo phiếu giữ chỗ chờ thu'),
    ('salary.chi_luong',            'Lập phiếu chi lương (Chưa chi)')
  ) AS n(ma, nhan)
 WHERE r.action_id = n.ma AND r.label_vi IS DISTINCT FROM n.nhan;

COMMIT;
