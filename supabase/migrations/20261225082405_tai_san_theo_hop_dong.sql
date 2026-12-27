-- Tài sản bàn giao dính liền với hợp đồng (chủ chốt 25/12/2026).
--
-- TRƯỚC ĐÂY: kho tài sản của phòng và hợp đồng không nối với nhau. Biên bản bàn giao (asset_handovers) bắt gõ JSON,
--   0 dòng trên production; ký, chuyển phòng, thanh lý không bước nào ghi lại đồ đạc.
-- LÀM GÌ:
--   1. asset_handovers giữ được một BẢN CHỤP đủ nghĩa: phòng, toà, tên khách, người làm, ảnh, lần chuyển phòng, hồ sơ trả
--      phòng. Thêm loại AGREED: danh sách ghi theo hợp đồng khi khách CHƯA tới ngày nhận phòng.
--   2. create_contract_v2 nhận khoá tuỳ chọn `assets` (và `asset_photos`), ghi bản chụp trong CÙNG giao dịch với hợp đồng.
--      Hợp đồng ký từ bản nháp gọi lại chính hàm này nên chỉ cần chuyển `assets` của nháp sang.
--   3. RPC record_asset_handover_v1 lập biên bản nhận hoặc trả (nhận phòng, chuyển phòng, thanh lý, bổ sung cho hợp đồng cũ);
--      void_asset_handover_v1 huỷ biên bản lập sai, dòng cũ vẫn còn để xem lại.
--   4. Biên bản không sửa, không xoá được từ web: thu quyền ghi trực tiếp, ghi chỉ qua các hàm ở trên. Từ lúc áp tới khi tải web
--      mới, riêng nút «Biên bản bàn giao» ở /assets của web cũ báo thiếu quyền (nút bắt gõ JSON, chưa ai dùng). Sau khi web mới lên, tab còn
--      chạy web cũ không mở được danh sách bản nháp hợp đồng nếu có nháp mang tài sản; tải lại trang là hết.
--   5. Sửa kèm: huỷ thanh lý nhầm hỏng ở bước trả lại trạng thái phòng (trigger đếm phòng thiếu search_path).
-- KHÔNG LÀM: không đụng công thức tiền, không tự trừ cọc, không thêm cột vào contracts và rooms (huỷ thanh lý nhầm so vân
--   tay nguyên dòng của hai bảng này). Danh sách trống không bao giờ chặn tạo hợp đồng, ký, chuyển phòng hay trả phòng.
-- AI DÙNG: web (tạo hợp đồng, chuyển phòng, thanh lý, chi tiết hợp đồng, trang phòng, trang Tài sản). Trợ lý Hermes vẫn ghi
--   được như cũ (contracts.handover chèn 6 cột trong hàm chủ sở hữu postgres); phòng, toà, tên do trigger tự điền. Còn hở: biên bản
--   đã huỷ vẫn chặn trợ lý lập lại cùng loại trong cùng ngày; vá ở migration riêng vì tệp này không thuộc diện soát của trợ lý.
-- LÙI LẠI: web lùi thì giữ khoá `assets` trong contractDraftPayloadSchema, không thì một nháp có tài sản làm hỏng cả danh sách
--   nháp. Database: chạy lại định nghĩa trước của create_contract_v2, sign_and_checkin_contract_draft_v1, save_contract_draft (bỏ đúng
--   mẩu có nhãn CONTRACT_ASSETS_V1) rồi tạo lại policy INSERT và GRANT INSERT ON public.asset_handovers TO authenticated. Cột mới để lại không hại.
-- CHẠY LẠI: vô hại.

DO $requires$
BEGIN
  IF to_regclass('public.asset_handovers') IS NULL OR to_regclass('public.assets') IS NULL
     OR to_regclass('public.contract_exit_cases') IS NULL OR to_regclass('public.contract_transfers') IS NULL
     OR to_regprocedure('app_private.has_building_perm_v1(uuid,text[])') IS NULL
     OR to_regprocedure('app_private.require_building_perm_v1(uuid,text,text[])') IS NULL
     OR to_regprocedure('public.org_today_v1(uuid)') IS NULL
     OR to_regprocedure('public.create_contract_v2(jsonb,text)') IS NULL
     OR to_regprocedure('public.save_contract_draft(uuid,uuid,uuid,jsonb,uuid,uuid,integer,uuid)') IS NULL
     OR to_regprocedure('public.sign_and_checkin_contract_draft_v1(uuid,uuid,integer,uuid,text,uuid,date,boolean,boolean,jsonb,jsonb,uuid,bigint,uuid[])') IS NULL
  THEN
    RAISE EXCEPTION 'tai_san_theo_hop_dong: thiếu bảng hoặc hàm nền' USING ERRCODE = '55000';
  END IF;
END
$requires$;

-- ───────────────────────────── 1. Bản chụp ─────────────────────────────
ALTER TABLE public.asset_handovers
  ADD COLUMN IF NOT EXISTS building_id uuid,
  ADD COLUMN IF NOT EXISTS room_id uuid,
  ADD COLUMN IF NOT EXISTS building_name text,
  ADD COLUMN IF NOT EXISTS room_name text,
  ADD COLUMN IF NOT EXISTS customer_name text,
  ADD COLUMN IF NOT EXISTS actor_name text,
  ADD COLUMN IF NOT EXISTS photos jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS transfer_id uuid,
  ADD COLUMN IF NOT EXISTS exit_case_id uuid,
  ADD COLUMN IF NOT EXISTS request_id uuid,
  ADD COLUMN IF NOT EXISTS request_hash text,
  ADD COLUMN IF NOT EXISTS voided_at timestamptz,
  ADD COLUMN IF NOT EXISTS voided_by uuid,
  ADD COLUMN IF NOT EXISTS void_reason text;

ALTER TABLE public.asset_handovers DROP CONSTRAINT IF EXISTS asset_handovers_type_check;
ALTER TABLE public.asset_handovers ADD CONSTRAINT asset_handovers_type_check
  CHECK (type IN ('AGREED','CHECK_IN','CHECK_OUT'));
ALTER TABLE public.asset_handovers DROP CONSTRAINT IF EXISTS asset_handovers_photos_check;
ALTER TABLE public.asset_handovers ADD CONSTRAINT asset_handovers_photos_check
  CHECK (jsonb_typeof(photos) = 'array');
ALTER TABLE public.asset_handovers DROP CONSTRAINT IF EXISTS asset_handovers_void_check;
ALTER TABLE public.asset_handovers ADD CONSTRAINT asset_handovers_void_check
  CHECK ((voided_at IS NULL) = (void_reason IS NULL));

CREATE UNIQUE INDEX IF NOT EXISTS asset_handovers_request_id_key ON public.asset_handovers (request_id) WHERE request_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS asset_handovers_room_idx ON public.asset_handovers (room_id, created_at DESC);
CREATE INDEX IF NOT EXISTS asset_handovers_exit_case_idx ON public.asset_handovers (exit_case_id) WHERE exit_case_id IS NOT NULL;
-- Lịch sử theo từng món: items @> {"items":[{"asset_id":"…"}]}
CREATE INDEX IF NOT EXISTS asset_handovers_items_idx ON public.asset_handovers USING gin (items jsonb_path_ops);

COMMENT ON COLUMN public.asset_handovers.items IS
  'Bản chụp {"version":1,"items":[{asset_id,name,quantity,unit,condition,note,result?,affected_quantity?}]}. Dòng do trợ lý Hermes ghi là CHUỖI JSON {"items":["1 bàn"]}: nơi đọc phải chịu được cả hai.';
COMMENT ON COLUMN public.asset_handovers.exit_case_id IS
  'Hồ sơ trả phòng. Cố ý KHÔNG có khoá ngoại: huỷ thanh lý nhầm xoá cứng dòng contract_exit_cases, biên bản phải ở lại (đánh dấu voided_at).';

-- Phòng, toà, tên khách, người làm: máy chủ tự chụp lúc ghi, mọi đường ghi đều qua đây.
CREATE OR REPLACE FUNCTION app_private.asset_handover_fill_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $fn$
BEGIN
  IF NEW.room_id IS NULL THEN
    SELECT c.room_id INTO NEW.room_id FROM public.contracts c WHERE c.id = NEW.contract_id;
  END IF;
  SELECT r.building_id, r.name, b.name INTO NEW.building_id, NEW.room_name, NEW.building_name
    FROM public.rooms r JOIN public.buildings b ON b.id = r.building_id
   WHERE r.id = NEW.room_id AND r.organization_id = NEW.organization_id;
  IF NEW.building_id IS NULL THEN
    RAISE EXCEPTION 'Biên bản tài sản không khớp phòng của hợp đồng' USING ERRCODE = '22023';
  END IF;
  IF NEW.customer_name IS NULL THEN
    SELECT cu.full_name INTO NEW.customer_name
      FROM public.contract_customers cc JOIN public.customers cu ON cu.id = cc.customer_id
     WHERE cc.contract_id = NEW.contract_id
     ORDER BY COALESCE(cc.is_representative, false) DESC, cc.created_at LIMIT 1;
  END IF;
  IF NEW.actor_name IS NULL THEN
    SELECT p.full_name INTO NEW.actor_name FROM public.profiles p WHERE p.id = NEW.user_id;
  END IF;
  RETURN NEW;
END
$fn$;
DROP TRIGGER IF EXISTS trg_fill_asset_handover ON public.asset_handovers;
CREATE TRIGGER trg_fill_asset_handover BEFORE INSERT ON public.asset_handovers
  FOR EACH ROW EXECUTE FUNCTION app_private.asset_handover_fill_v1();

-- Dòng có sẵn (production 0 dòng; TEST và DEMO có thể có) nhận phòng hiện tại của hợp đồng.
DROP TRIGGER IF EXISTS trg_guard_asset_handover ON public.asset_handovers;
UPDATE public.asset_handovers h
   SET room_id = r.id, building_id = b.id, room_name = r.name, building_name = b.name
  FROM public.contracts c JOIN public.rooms r ON r.id = c.room_id JOIN public.buildings b ON b.id = r.building_id
 WHERE c.id = h.contract_id AND h.room_id IS NULL;
ALTER TABLE public.asset_handovers ALTER COLUMN room_id SET NOT NULL, ALTER COLUMN building_id SET NOT NULL;

DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'asset_handovers_room_id_fkey' AND conrelid = 'public.asset_handovers'::regclass) THEN
    ALTER TABLE public.asset_handovers ADD CONSTRAINT asset_handovers_room_id_fkey FOREIGN KEY (room_id) REFERENCES public.rooms(id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'asset_handovers_building_id_fkey' AND conrelid = 'public.asset_handovers'::regclass) THEN
    ALTER TABLE public.asset_handovers ADD CONSTRAINT asset_handovers_building_id_fkey FOREIGN KEY (building_id) REFERENCES public.buildings(id);
  END IF;
END
$fk$;

-- Sau khi ghi, chỉ được đánh dấu huỷ đúng một lần. Nội dung không đổi được, kể cả từ hàm nội bộ.
CREATE OR REPLACE FUNCTION app_private.guard_asset_handover_v1()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
BEGIN
  IF OLD.voided_at IS NOT NULL OR NEW.voided_at IS NULL
     OR (to_jsonb(NEW) - '{voided_at,voided_by,void_reason}'::text[]) IS DISTINCT FROM (to_jsonb(OLD) - '{voided_at,voided_by,void_reason}'::text[]) THEN
    RAISE EXCEPTION 'Biên bản tài sản đã ghi thì không sửa được. Lập biên bản mới hoặc huỷ biên bản này.' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$fn$;
CREATE TRIGGER trg_guard_asset_handover BEFORE UPDATE ON public.asset_handovers
  FOR EACH ROW EXECUTE FUNCTION app_private.guard_asset_handover_v1();

-- Đọc theo toà đã chụp trên biên bản, không theo phòng hiện tại của hợp đồng. Ghi chỉ qua hàm.
DROP POLICY IF EXISTS asset_handovers_select_rbac ON public.asset_handovers;
CREATE POLICY asset_handovers_select_rbac ON public.asset_handovers FOR SELECT TO authenticated
  USING (public.can_access_building(building_id));
DROP POLICY IF EXISTS asset_handovers_insert_rbac ON public.asset_handovers;
DROP POLICY IF EXISTS asset_handovers_update_rbac ON public.asset_handovers;
DROP POLICY IF EXISTS asset_handovers_delete_rbac ON public.asset_handovers;
REVOKE ALL ON public.asset_handovers FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.asset_handovers TO authenticated;

-- ───────────────────────────── 2. Hàm nội bộ ─────────────────────────────
-- Kiểm và chuẩn hoá danh sách món. Không đọc bảng nào: dùng chung cho bản nháp, tạo hợp đồng và lập biên bản.
CREATE OR REPLACE FUNCTION app_private.asset_handover_items_v1(p_items jsonb, p_type text)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog AS $fn$
DECLARE
  v_line jsonb; v_out jsonb := '[]'::jsonb; v_no integer := 0;
  v_name text; v_qty numeric; v_affected numeric; v_result text; v_condition text; v_asset text; v_seen text[] := '{}';
BEGIN
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' THEN
    RAISE EXCEPTION 'Danh sách tài sản không hợp lệ' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(p_items) > 200 THEN
    RAISE EXCEPTION 'Danh sách tài sản tối đa 200 dòng' USING ERRCODE = '22023';
  END IF;
  FOR v_line IN SELECT value FROM jsonb_array_elements(p_items) LOOP
    v_no := v_no + 1;
    IF jsonb_typeof(v_line) <> 'object' OR EXISTS (SELECT 1 FROM jsonb_object_keys(v_line) k
         WHERE k NOT IN ('asset_id','name','quantity','unit','condition','note','result','affected_quantity')) THEN
      RAISE EXCEPTION 'Tài sản dòng % không hợp lệ', v_no USING ERRCODE = '22023';
    END IF;
    v_name := btrim(COALESCE(v_line->>'name', ''));
    IF char_length(v_name) NOT BETWEEN 1 AND 200 THEN
      RAISE EXCEPTION 'Tài sản dòng %: cần tên, tối đa 200 ký tự', v_no USING ERRCODE = '22023';
    END IF;
    IF jsonb_typeof(v_line->'quantity') IS DISTINCT FROM 'number' THEN
      RAISE EXCEPTION 'Tài sản dòng %: cần số lượng', v_no USING ERRCODE = '22023';
    END IF;
    v_qty := (v_line->>'quantity')::numeric;
    IF v_qty <> trunc(v_qty) OR v_qty NOT BETWEEN 1 AND 9999 THEN
      RAISE EXCEPTION 'Tài sản dòng %: số lượng phải là số nguyên từ 1 tới 9999', v_no USING ERRCODE = '22023';
    END IF;
    v_condition := COALESCE(v_line->>'condition', 'GOOD');
    IF v_condition NOT IN ('NEW','GOOD','FAIR','POOR','BROKEN') THEN
      RAISE EXCEPTION 'Tài sản dòng %: tình trạng không hợp lệ', v_no USING ERRCODE = '22023';
    END IF;
    IF char_length(COALESCE(v_line->>'unit', '')) > 30 OR char_length(COALESCE(v_line->>'note', '')) > 500 THEN
      RAISE EXCEPTION 'Tài sản dòng %: đơn vị hoặc ghi chú quá dài', v_no USING ERRCODE = '22023';
    END IF;
    v_asset := NULLIF(v_line->>'asset_id', '');
    IF v_asset IS NOT NULL AND v_asset !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      RAISE EXCEPTION 'Tài sản dòng %: mã tài sản không hợp lệ', v_no USING ERRCODE = '22023';
    END IF;
    IF lower(v_asset) = ANY(v_seen) THEN
      RAISE EXCEPTION 'Tài sản dòng %: «%» đã có ở dòng trên', v_no, v_name USING ERRCODE = '22023';
    END IF;
    IF v_asset IS NOT NULL THEN v_seen := v_seen || lower(v_asset); END IF;
    v_out := v_out || jsonb_build_array(jsonb_build_object('asset_id', lower(v_asset), 'name', v_name, 'quantity', v_qty::integer,
      'unit', COALESCE(NULLIF(btrim(v_line->>'unit'), ''), 'cái'), 'condition', v_condition, 'note', btrim(COALESCE(v_line->>'note', ''))));
    IF p_type = 'CHECK_OUT' THEN
      v_result := COALESCE(v_line->>'result', 'OK');
      IF v_result NOT IN ('OK','DAMAGED','MISSING') THEN
        RAISE EXCEPTION 'Tài sản dòng %: kết quả kiểm phải là đủ, hư hoặc mất', v_no USING ERRCODE = '22023';
      END IF;
      IF v_result = 'OK' THEN
        v_affected := 0;
      ELSE
        IF COALESCE(jsonb_typeof(v_line->'affected_quantity'), 'null') NOT IN ('null','number') THEN
          RAISE EXCEPTION 'Tài sản dòng %: số lượng hư hoặc mất không hợp lệ', v_no USING ERRCODE = '22023';
        END IF;
        v_affected := COALESCE((v_line->>'affected_quantity')::numeric, v_qty);
        IF v_affected <> trunc(v_affected) OR v_affected NOT BETWEEN 1 AND v_qty THEN
          RAISE EXCEPTION 'Tài sản dòng %: số lượng hư hoặc mất phải từ 1 tới %', v_no, v_qty::integer USING ERRCODE = '22023';
        END IF;
      END IF;
      v_out := jsonb_set(v_out, ARRAY[(v_no - 1)::text], (v_out->(v_no - 1)) || jsonb_build_object('result', v_result, 'affected_quantity', v_affected::integer));
    ELSIF COALESCE(v_line->>'result', 'OK') <> 'OK' THEN
      RAISE EXCEPTION 'Tài sản dòng %: chỉ biên bản trả phòng mới ghi hư hoặc mất', v_no USING ERRCODE = '22023';
    END IF;
  END LOOP;
  RETURN v_out;
END
$fn$;

CREATE OR REPLACE FUNCTION app_private.asset_handover_photos_v1(p_photos jsonb)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog AS $fn$
BEGIN
  IF p_photos IS NULL OR jsonb_typeof(p_photos) = 'null' THEN RETURN '[]'::jsonb; END IF;
  IF jsonb_typeof(p_photos) <> 'array' THEN
    RAISE EXCEPTION 'Danh sách ảnh không hợp lệ' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(p_photos) > 30 THEN
    RAISE EXCEPTION 'Mỗi biên bản tối đa 30 ảnh' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_photos) e
     WHERE jsonb_typeof(e) <> 'string' OR char_length(e#>>'{}') > 600
       OR (e#>>'{}') !~ '^https?://[^[:space:]?#]+/income-expense-attachments/[^[:space:]?#]+$') THEN
    RAISE EXCEPTION 'Ảnh bàn giao phải tải lên từ web trước khi lưu' USING ERRCODE = '22023';
  END IF;
  RETURN p_photos;
END
$fn$;

-- Ghi một biên bản. NƠI GỌI phải kiểm quyền trước. Với biên bản nhận phòng: món thêm tay được đưa vào tài sản của phòng, món có
-- sẵn cập nhật số lượng và tình trạng; mỗi việc chỉ làm khi người bấm có quyền tài sản tương ứng ở toà.
CREATE OR REPLACE FUNCTION app_private.write_asset_handover_v1(p_org uuid, p_contract uuid, p_room uuid, p_type text, p_on date,
  p_items jsonb, p_photos jsonb, p_notes text, p_transfer uuid, p_exit_case uuid, p_request uuid, p_hash text)
RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, app_private AS $fn$
DECLARE
  v_uid uuid := auth.uid(); v_items jsonb; v_out jsonb := '[]'::jsonb; v_line jsonb; v_building uuid; v_id uuid;
  v_can_create boolean; v_can_edit boolean; v_asset public.assets%ROWTYPE; v_used uuid[];
BEGIN
  v_items := app_private.asset_handover_items_v1(p_items, p_type);
  IF jsonb_array_length(v_items) = 0 THEN
    RAISE EXCEPTION 'Danh sách tài sản đang trống' USING ERRCODE = '22023';
  END IF;
  -- Khoá phòng trước tài sản, cùng thứ tự với create_contract_v2 (phòng, hợp đồng, rồi mới tới đây).
  SELECT building_id INTO v_building FROM public.rooms WHERE id = p_room AND organization_id = p_org FOR KEY SHARE;
  IF v_building IS NULL THEN RAISE EXCEPTION 'Không tìm thấy phòng' USING ERRCODE = '22023'; END IF;
  v_can_create := p_type = 'CHECK_IN' AND app_private.has_building_perm_v1(v_building, 'assets.create');
  v_can_edit := p_type = 'CHECK_IN' AND app_private.has_building_perm_v1(v_building, 'assets.edit');
  SELECT COALESCE(array_agg((e->>'asset_id')::uuid), '{}') INTO v_used FROM jsonb_array_elements(v_items) e WHERE e->>'asset_id' IS NOT NULL;
  -- Chỉ biên bản nhận mới sửa kho nên chỉ nó khoá món đồ, theo thứ tự id. Biên bản trả của khách cũ không chờ biên bản nhận của khách mới.
  PERFORM 1 FROM public.assets a WHERE p_type = 'CHECK_IN' AND a.id = ANY(v_used) AND a.organization_id = p_org ORDER BY a.id FOR UPDATE;
  FOR v_line IN SELECT value FROM jsonb_array_elements(v_items) LOOP
    v_asset := NULL;
    IF v_line->>'asset_id' IS NOT NULL THEN
      SELECT * INTO v_asset FROM public.assets a WHERE a.id = (v_line->>'asset_id')::uuid AND a.organization_id = p_org;
      IF v_asset.id IS NULL THEN
        RAISE EXCEPTION 'Tài sản «%» không thuộc công ty này', v_line->>'name' USING ERRCODE = '22023';
      END IF;
    ELSIF p_type = 'CHECK_IN' THEN
      -- Gõ tay một món phòng đã có thì nối vào món đó, không tạo trùng.
      SELECT * INTO v_asset FROM public.assets a
       WHERE a.organization_id = p_org AND a.room_id = p_room AND a.deleted_at IS NULL
         AND lower(btrim(a.name)) = lower(v_line->>'name') AND NOT a.id = ANY(v_used)
       ORDER BY a.created_at, a.id LIMIT 1 FOR UPDATE;
      IF v_asset.id IS NULL AND v_can_create THEN
        INSERT INTO public.assets (organization_id, user_id, building_id, room_id, name, quantity, condition, description)
        VALUES (p_org, v_uid, v_building, p_room, v_line->>'name', (v_line->>'quantity')::integer,
          (v_line->>'condition')::public.asset_condition, NULLIF(v_line->>'note', ''))
        RETURNING * INTO v_asset;
      END IF;
      IF v_asset.id IS NOT NULL THEN
        v_used := v_used || v_asset.id;
        v_line := jsonb_set(v_line, '{asset_id}', to_jsonb(v_asset.id));
      END IF;
    END IF;
    IF v_can_edit AND v_asset.id IS NOT NULL AND v_asset.room_id = p_room AND v_asset.deleted_at IS NULL
       AND (v_asset.quantity IS DISTINCT FROM (v_line->>'quantity')::integer OR v_asset.condition::text IS DISTINCT FROM v_line->>'condition') THEN
      UPDATE public.assets SET quantity = (v_line->>'quantity')::integer, condition = (v_line->>'condition')::public.asset_condition
       WHERE id = v_asset.id;
    END IF;
    v_out := v_out || jsonb_build_array(v_line);
  END LOOP;
  INSERT INTO public.asset_handovers (organization_id, user_id, contract_id, room_id, type, handover_date, items, photos, notes,
    transfer_id, exit_case_id, request_id, request_hash)
  VALUES (p_org, v_uid, p_contract, p_room, p_type, p_on, jsonb_build_object('version', 1, 'items', v_out),
    app_private.asset_handover_photos_v1(p_photos), NULLIF(btrim(p_notes), ''), p_transfer, p_exit_case, p_request, p_hash)
  RETURNING id INTO v_id;
  RETURN v_id;
END
$fn$;

-- Gọi từ create_contract_v2, sau khi hàm đó đã kiểm quyền contracts.create. Chưa tới ngày bắt đầu thì chỉ ghi danh sách theo hợp
-- đồng (AGREED): khách chưa nhận phòng, chưa có gì để gọi là đã bàn giao.
CREATE OR REPLACE FUNCTION app_private.record_contract_assets_on_create_v1(p_org uuid, p_contract uuid, p_room uuid, p_start date, p_payload jsonb)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, app_private AS $fn$
BEGIN
  IF COALESCE(jsonb_typeof(p_payload->'assets'), 'null') = 'null' OR p_payload->'assets' = '[]'::jsonb THEN RETURN; END IF;
  PERFORM app_private.write_asset_handover_v1(p_org, p_contract, p_room,
    CASE WHEN p_start <= public.org_today_v1(p_org) THEN 'CHECK_IN' ELSE 'AGREED' END,
    p_start, p_payload->'assets', p_payload->'asset_photos', NULL, NULL, NULL, NULL, NULL);
END
$fn$;

-- Huỷ thanh lý nhầm xoá cứng hồ sơ trả phòng: khách vẫn ở, biên bản trả phòng của hồ sơ đó hết hiệu lực theo.
CREATE OR REPLACE FUNCTION app_private.void_asset_handover_on_exit_cancel_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $fn$
BEGIN
  UPDATE public.asset_handovers SET voided_at = clock_timestamp(), voided_by = auth.uid(), void_reason = 'Huỷ thanh lý nhầm'
   WHERE exit_case_id = OLD.id AND voided_at IS NULL;
  RETURN NULL;
END
$fn$;
DROP TRIGGER IF EXISTS void_asset_handover_on_exit_cancel ON public.contract_exit_cases;
CREATE TRIGGER void_asset_handover_on_exit_cancel AFTER DELETE ON public.contract_exit_cases
  FOR EACH ROW EXECUTE FUNCTION app_private.void_asset_handover_on_exit_cancel_v1();

-- cancel_contract_exit_case_v1 chạy với search_path rỗng, còn trigger đếm phòng này (2025) gọi tên bảng trần và không khai
-- search_path: trả phòng về trạng thái cũ là chết 42P01 «relation "buildings" does not exist». Chưa ai bấm huỷ thanh lý nhầm trên
-- production nên chưa lộ. Khai search_path cho chính trigger, không đổi thân.
ALTER FUNCTION public.update_building_total_rooms() SET search_path = public, pg_temp;

-- ───────────────────────────── 3. RPC ─────────────────────────────
CREATE OR REPLACE FUNCTION public.record_asset_handover_v1(p_organization_id uuid, p_contract_id uuid, p_room_id uuid, p_type text,
  p_handover_date date, p_items jsonb, p_request_id uuid, p_photos jsonb DEFAULT '[]'::jsonb, p_notes text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, app_private AS $fn$
DECLARE
  v_uid uuid := auth.uid(); v_contract record; v_building uuid; v_hash text; v_old public.asset_handovers%ROWTYPE;
  v_transfer uuid; v_exit uuid; v_id uuid; v_today date;
BEGIN
  IF v_uid IS NULL OR NOT COALESCE(p_organization_id = ANY(public.my_org_ids()), false) THEN
    RAISE EXCEPTION 'Không có quyền ở công ty này' USING ERRCODE = '42501';
  END IF;
  IF p_contract_id IS NULL OR p_room_id IS NULL OR p_request_id IS NULL OR p_handover_date IS NULL
     OR COALESCE(p_type, '') NOT IN ('AGREED','CHECK_IN','CHECK_OUT') OR char_length(COALESCE(p_notes, '')) > 2000 THEN
    RAISE EXCEPTION 'Thông tin biên bản tài sản không hợp lệ' USING ERRCODE = '22023';
  END IF;
  SELECT building_id INTO v_building FROM public.rooms WHERE id = p_room_id AND organization_id = p_organization_id;
  IF v_building IS NULL THEN RAISE EXCEPTION 'Không tìm thấy phòng' USING ERRCODE = '42501'; END IF;
  PERFORM app_private.require_building_perm_v1(v_building, 'lập biên bản tài sản', VARIADIC CASE WHEN p_type = 'CHECK_OUT'
    THEN ARRAY['contracts.handover','contracts.terminate','contracts.transfer'] ELSE ARRAY['contracts.handover','contracts.create','contracts.transfer'] END);
  -- Khoá hợp đồng để hai lần bấm cùng mã xếp hàng, và để không ghi chen vào lúc huỷ thanh lý nhầm. Không ghi gì vào dòng này.
  SELECT c.id, c.room_id, c.status, c.start_date INTO v_contract FROM public.contracts c
   WHERE c.id = p_contract_id AND c.organization_id = p_organization_id AND c.deleted_at IS NULL FOR UPDATE;
  IF v_contract.id IS NULL THEN RAISE EXCEPTION 'Không tìm thấy hợp đồng' USING ERRCODE = '42501'; END IF;
  v_hash := md5(jsonb_build_object('contract', p_contract_id, 'room', p_room_id, 'type', p_type, 'on', p_handover_date,
    'items', p_items, 'photos', p_photos, 'notes', p_notes, 'actor', v_uid)::text);
  SELECT * INTO v_old FROM public.asset_handovers WHERE request_id = p_request_id;
  IF v_old.id IS NOT NULL THEN
    IF v_old.request_hash IS DISTINCT FROM v_hash OR v_old.organization_id <> p_organization_id THEN
      RAISE EXCEPTION 'Mã yêu cầu đã dùng cho biên bản khác' USING ERRCODE = '23505';
    END IF;
    RETURN to_jsonb(v_old) - 'request_hash';
  END IF;
  -- Người khác đang ký hợp đồng ở phòng này thì báo bấm lại, KHÔNG chờ: lượt ký giữ phòng rồi có thể khoá tới chính hợp đồng cũ này
  -- (tiền khách cũ hỗ trợ khách mới), chờ là hai bên chờ chéo nhau. Bấm lại dùng cùng mã nên không ghi hai lần.
  BEGIN
    PERFORM 1 FROM public.rooms WHERE id = p_room_id AND organization_id = p_organization_id FOR KEY SHARE NOWAIT;
  EXCEPTION WHEN lock_not_available THEN
    RAISE EXCEPTION 'Phòng đang có người ký hợp đồng. Chờ vài giây rồi bấm lưu lại.' USING ERRCODE = '55000';
  END;
  IF v_contract.status = 'DRAFT' THEN RAISE EXCEPTION 'Hợp đồng chưa ký' USING ERRCODE = '55000'; END IF;
  -- Biên bản nhận cập nhật tài sản của phòng, nên chỉ nhận cho hợp đồng còn hiệu lực ở đúng phòng đang ở.
  IF p_type <> 'CHECK_OUT' AND v_contract.status IN ('TERMINATED','TRANSFERRED','EXPIRED') THEN
    RAISE EXCEPTION 'Hợp đồng đã kết thúc, chỉ lập được biên bản trả phòng' USING ERRCODE = '55000';
  END IF;
  v_today := public.org_today_v1(p_organization_id);
  IF p_type = 'AGREED' THEN
    IF v_contract.start_date <= v_today OR p_handover_date <> v_contract.start_date THEN
      RAISE EXCEPTION 'Đã tới ngày nhận phòng: lập biên bản nhận phòng' USING ERRCODE = '22023';
    END IF;
  ELSIF p_handover_date > v_today OR p_handover_date < v_today - 3660 THEN
    RAISE EXCEPTION 'Ngày bàn giao không được ở tương lai' USING ERRCODE = '22023';
  END IF;
  -- Phòng phải là phòng hiện tại của hợp đồng; riêng biên bản trả được lập cho phòng cũ của một lần chuyển phòng đã ghi.
  IF v_contract.room_id = p_room_id AND p_type = 'CHECK_OUT' THEN
    IF v_contract.status IN ('ACTIVE','EXTENDED') THEN
      RAISE EXCEPTION 'Khách còn đang thuê phòng này. Trả phòng trước rồi mới lập biên bản trả.' USING ERRCODE = '55000';
    END IF;
    SELECT e.id INTO v_exit FROM public.contract_exit_cases e
     WHERE e.contract_id = p_contract_id AND e.organization_id = p_organization_id AND e.room_at_handover_id = p_room_id AND e.state <> 'CANCELLED';
  ELSE
    SELECT t.id INTO v_transfer FROM public.contract_transfers t
     WHERE t.contract_id = p_contract_id AND t.organization_id = p_organization_id AND t.status = 'COMPLETED'
       AND t.old_room_id IS DISTINCT FROM t.new_room_id
       AND p_room_id = CASE WHEN p_type = 'CHECK_OUT' THEN t.old_room_id ELSE t.new_room_id END
     ORDER BY t.transfer_date DESC, t.created_at DESC LIMIT 1;
    IF v_contract.room_id <> p_room_id AND (p_type <> 'CHECK_OUT' OR v_transfer IS NULL) THEN
      RAISE EXCEPTION 'Phòng này không phải phòng của hợp đồng' USING ERRCODE = '22023';
    END IF;
  END IF;
  v_id := app_private.write_asset_handover_v1(p_organization_id, p_contract_id, p_room_id, p_type, p_handover_date, p_items, p_photos, p_notes,
    v_transfer, v_exit, p_request_id, v_hash);
  RETURN (SELECT to_jsonb(h) - 'request_hash' FROM public.asset_handovers h WHERE h.id = v_id);
END
$fn$;

CREATE OR REPLACE FUNCTION public.void_asset_handover_v1(p_organization_id uuid, p_handover_id uuid, p_reason text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, app_private AS $fn$
DECLARE v_row public.asset_handovers%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL OR NOT COALESCE(p_organization_id = ANY(public.my_org_ids()), false) THEN
    RAISE EXCEPTION 'Không có quyền ở công ty này' USING ERRCODE = '42501';
  END IF;
  IF char_length(btrim(COALESCE(p_reason, ''))) NOT BETWEEN 1 AND 500 THEN
    RAISE EXCEPTION 'Cần ghi lý do huỷ biên bản, tối đa 500 ký tự' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_row FROM public.asset_handovers WHERE id = p_handover_id AND organization_id = p_organization_id FOR UPDATE;
  IF v_row.id IS NULL THEN RAISE EXCEPTION 'Không tìm thấy biên bản' USING ERRCODE = '42501'; END IF;
  PERFORM app_private.require_building_perm_v1(v_row.building_id, 'huỷ biên bản tài sản', 'contracts.handover');
  IF v_row.voided_at IS NULL THEN
    UPDATE public.asset_handovers SET voided_at = clock_timestamp(), voided_by = auth.uid(), void_reason = btrim(p_reason)
     WHERE id = v_row.id RETURNING * INTO v_row;
  END IF;
  RETURN to_jsonb(v_row) - 'request_hash';
END
$fn$;

-- ───────────────────────────── 4. Nối vào ba hàm hợp đồng ─────────────────────────────
-- Vá trên thân ĐANG sống: mốc phải xuất hiện đúng một lần; chạy lại thì thấy nhãn CONTRACT_ASSETS_V1 và bỏ qua.
DO $patch$
DECLARE change record; definition text;
BEGIN
  FOR change IN SELECT * FROM (VALUES
    (1, 'public.create_contract_v2(jsonb,text)'::regprocedure,
      $old$  v_response := jsonb_build_object($old$,
      $new$  -- CONTRACT_ASSETS_V1
  PERFORM app_private.record_contract_assets_on_create_v1(v_org,v_contract_id,v_room_id,v_start_date,p_payload);
  v_response := jsonb_build_object($new$),
    (2, 'public.sign_and_checkin_contract_draft_v1(uuid,uuid,integer,uuid,text,uuid,date,boolean,boolean,jsonb,jsonb,uuid,bigint,uuid[])'::regprocedure,
      $old$v_result:=public.create_contract_v2(v_payload,'draft-sign:'||d.id::text);$old$,
      $new$/* CONTRACT_ASSETS_V1 */ IF v_terms ? 'assets' THEN v_payload:=v_payload||jsonb_build_object('assets',v_terms->'assets'); END IF;
      v_result:=public.create_contract_v2(v_payload,'draft-sign:'||d.id::text);$new$),
    (3, 'public.save_contract_draft(uuid,uuid,uuid,jsonb,uuid,uuid,integer,uuid)'::regprocedure,
      $old$k NOT IN ('form','customers','services','use_custom_services','owner','editor_state','rent_support')$old$,
      $new$k NOT IN ('form','customers','services','use_custom_services','owner','editor_state','rent_support','assets')$new$),
    (4, 'public.save_contract_draft(uuid,uuid,uuid,jsonb,uuid,uuid,integer,uuid)'::regprocedure,
      $old$  IF p_payload ? 'editor_state' THEN PERFORM$old$,
      $new$  /* CONTRACT_ASSETS_V1 */ IF p_payload ? 'assets' THEN PERFORM app_private.asset_handover_items_v1(p_payload->'assets','AGREED'); END IF;
  IF p_payload ? 'editor_state' THEN PERFORM$new$)
  ) AS changes(no, fn, old_text, new_text) ORDER BY no LOOP
    definition := pg_get_functiondef(change.fn);
    IF strpos(definition, change.new_text) > 0 THEN CONTINUE; END IF;
    IF length(definition) - length(replace(definition, change.old_text, '')) <> length(change.old_text) THEN
      RAISE EXCEPTION 'tai_san_theo_hop_dong: mốc % không còn đúng một chỗ trong %', change.no, change.fn USING ERRCODE = '55000';
    END IF;
    EXECUTE replace(definition, change.old_text, change.new_text);
  END LOOP;
END
$patch$;

-- Đặt lại DEMO xoá hợp đồng trước biên bản: có biên bản là vướng khoá ngoại. Đưa biên bản lên trước.
UPDATE public.demo_reset_tables
   SET seq = 185, predicate = 'user_id IN (SELECT id FROM _du) OR contract_id IN (SELECT id FROM contracts WHERE user_id IN (SELECT id FROM _du))'
 WHERE tbl = 'asset_handovers' AND seq <> 185;

-- ───────────────────────────── 5. Quyền ─────────────────────────────
DO $acl$
DECLARE v_signature text;
BEGIN
  FOREACH v_signature IN ARRAY ARRAY[
    'app_private.asset_handover_fill_v1()', 'app_private.guard_asset_handover_v1()', 'app_private.asset_handover_items_v1(jsonb,text)',
    'app_private.asset_handover_photos_v1(jsonb)', 'app_private.void_asset_handover_on_exit_cancel_v1()',
    'app_private.write_asset_handover_v1(uuid,uuid,uuid,text,date,jsonb,jsonb,text,uuid,uuid,uuid,text)',
    'app_private.record_contract_assets_on_create_v1(uuid,uuid,uuid,date,jsonb)',
    'public.record_asset_handover_v1(uuid,uuid,uuid,text,date,jsonb,uuid,jsonb,text)', 'public.void_asset_handover_v1(uuid,uuid,text)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO postgres', v_signature);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', v_signature);
    IF v_signature LIKE 'public.%' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', v_signature); END IF;
  END LOOP;
END
$acl$;

DO $check$
BEGIN
  IF strpos(pg_get_functiondef('public.create_contract_v2(jsonb,text)'::regprocedure), 'app_private.record_contract_assets_on_create_v1(') = 0
     OR strpos(pg_get_functiondef('public.sign_and_checkin_contract_draft_v1(uuid,uuid,integer,uuid,text,uuid,date,boolean,boolean,jsonb,jsonb,uuid,bigint,uuid[])'::regprocedure), $x$jsonb_build_object('assets',v_terms->'assets')$x$) = 0
     OR strpos(pg_get_functiondef('public.save_contract_draft(uuid,uuid,uuid,jsonb,uuid,uuid,integer,uuid)'::regprocedure), 'app_private.asset_handover_items_v1(') = 0 THEN
    RAISE EXCEPTION 'tai_san_theo_hop_dong: chưa nối đủ ba hàm hợp đồng' USING ERRCODE = '55000';
  END IF;
  IF has_table_privilege('authenticated', 'public.asset_handovers', 'INSERT') OR has_table_privilege('authenticated', 'public.asset_handovers', 'UPDATE')
     OR has_table_privilege('authenticated', 'public.asset_handovers', 'DELETE') OR has_table_privilege('anon', 'public.asset_handovers', 'SELECT') THEN
    RAISE EXCEPTION 'tai_san_theo_hop_dong: biên bản còn ghi thẳng được từ web' USING ERRCODE = '55000';
  END IF;
END
$check$;

NOTIFY pgrst, 'reload schema';
