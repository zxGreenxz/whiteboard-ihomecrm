-- Kho vật tư nối từ phiếu chi mua hàng tới công việc:
-- phiếu chi => phiếu nhập (một phiếu chi tối đa một phiếu nhập) => phiếu xuất của công việc hoặc của phòng.
-- Chỉ đọc bảng tiền: không thêm trigger, không đổi quyền, không ghi vào income_expenses. Chạy lại nhiều lần được.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- ===== 1. CỘT, BẢNG, QUYỀN =====

ALTER TABLE public.material_purchases
  ADD COLUMN IF NOT EXISTS income_expense_id uuid
    REFERENCES public.income_expenses(id) ON DELETE SET NULL;
ALTER TABLE public.material_purchases
  ADD COLUMN IF NOT EXISTS vendor_name text;
ALTER TABLE public.material_purchases
  ADD COLUMN IF NOT EXISTS outside_amount numeric(15,2) NOT NULL DEFAULT 0;
ALTER TABLE public.material_purchases
  ADD COLUMN IF NOT EXISTS voucher_total numeric(15,2);
ALTER TABLE public.material_purchases
  ADD COLUMN IF NOT EXISTS request_id uuid;

ALTER TABLE public.material_purchase_items
  ADD COLUMN IF NOT EXISTS line_no integer;
ALTER TABLE public.material_purchase_items
  ADD COLUMN IF NOT EXISTS source_text text;
-- Tiền của dòng đúng như trên phiếu chi. line_total có sẵn bằng số lượng nhân đơn giá đã làm tròn nên có thể lệch vài đồng.
ALTER TABLE public.material_purchase_items
  ADD COLUMN IF NOT EXISTS paid_amount numeric(15,2);
ALTER TABLE public.material_purchase_items
  ADD COLUMN IF NOT EXISTS used_usage_id uuid
    REFERENCES public.material_usages(id) ON DELETE SET NULL;
ALTER TABLE public.material_purchase_items
  ADD COLUMN IF NOT EXISTS used_quantity numeric(12,2) NOT NULL DEFAULT 0;
ALTER TABLE public.material_purchase_items
  ADD COLUMN IF NOT EXISTS used_added numeric(12,2) NOT NULL DEFAULT 0;
ALTER TABLE public.material_purchase_items
  ADD COLUMN IF NOT EXISTS used_unit_cost numeric(15,2) NOT NULL DEFAULT 0;

ALTER TABLE public.material_usages
  ADD COLUMN IF NOT EXISTS building_id uuid
    REFERENCES public.buildings(id) ON DELETE SET NULL;
ALTER TABLE public.material_usages
  ADD COLUMN IF NOT EXISTS room_id uuid
    REFERENCES public.rooms(id) ON DELETE SET NULL;

ALTER TABLE public.material_purchases
  DROP CONSTRAINT IF EXISTS material_purchases_outside_amount_nonnegative;
ALTER TABLE public.material_purchases
  ADD CONSTRAINT material_purchases_outside_amount_nonnegative
  CHECK (outside_amount >= 0);
ALTER TABLE public.material_purchase_items
  DROP CONSTRAINT IF EXISTS material_purchase_items_used_quantity_nonnegative;
ALTER TABLE public.material_purchase_items
  ADD CONSTRAINT material_purchase_items_used_quantity_nonnegative
  CHECK (used_quantity >= 0);
ALTER TABLE public.material_purchase_items
  DROP CONSTRAINT IF EXISTS material_purchase_items_used_added_valid;
ALTER TABLE public.material_purchase_items
  ADD CONSTRAINT material_purchase_items_used_added_valid
  CHECK (used_added >= 0 AND used_added <= used_quantity);

-- Không cho màn cũ xoá thẳng dòng đã cộng vào phiếu xuất. Luồng mới phải
-- thu hồi ba cột dùng ngay trước rồi mới xoá dòng.
CREATE OR REPLACE FUNCTION public.material_purchase_items_delete_guard_v1()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
BEGIN
  IF OLD.used_usage_id IS NOT NULL AND OLD.used_added > 0
    AND COALESCE(current_setting('app_private.demo_reset', true), '') <> 'on' THEN
    RAISE EXCEPTION 'Phiếu nhập này có món đã ghi dùng ngay. Tải lại trang rồi bấm «Gỡ khỏi kho».'
      USING ERRCODE = '23514';
  END IF;
  RETURN OLD;
END
$fn$;
CREATE OR REPLACE TRIGGER material_purchase_items_delete_guard
  BEFORE DELETE ON public.material_purchase_items
  FOR EACH ROW EXECUTE FUNCTION public.material_purchase_items_delete_guard_v1();

-- Khoá dòng danh mục trước khi đọc tổng movement. Nếu hai giao dịch cùng lúc
-- tính lại một món, lượt sau phải đọc kết quả của lượt trước.
CREATE OR REPLACE FUNCTION public.recompute_material_stock(_material_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_in NUMERIC := 0;
  v_in_cost NUMERIC := 0;
  v_out NUMERIC := 0;
  v_adj_in NUMERIC := 0;
  v_adj_out NUMERIC := 0;
  v_avg NUMERIC := 0;
BEGIN
  PERFORM 1 FROM public.materials WHERE id = _material_id FOR NO KEY UPDATE;

  SELECT COALESCE(SUM(quantity), 0), COALESCE(SUM(line_total), 0)
    INTO v_in, v_in_cost
    FROM public.material_purchase_items WHERE material_id = _material_id;

  SELECT COALESCE(SUM(quantity), 0) INTO v_out
    FROM public.material_usage_items WHERE material_id = _material_id;

  SELECT COALESCE(SUM(ai.quantity), 0) INTO v_adj_in
    FROM public.material_adjustment_items ai
    JOIN public.material_adjustments a ON a.id = ai.adjustment_id
    WHERE ai.material_id = _material_id AND a.type = 'IN';

  SELECT COALESCE(SUM(ai.quantity), 0) INTO v_adj_out
    FROM public.material_adjustment_items ai
    JOIN public.material_adjustments a ON a.id = ai.adjustment_id
    WHERE ai.material_id = _material_id AND a.type = 'OUT';

  IF v_in > 0 THEN
    v_avg := v_in_cost / v_in;
  ELSE
    v_avg := 0;
  END IF;

  UPDATE public.materials
  SET on_hand = v_in - v_out + v_adj_in - v_adj_out,
      avg_unit_cost = v_avg,
      updated_at = now()
  WHERE id = _material_id;
END;
$$;

CREATE UNIQUE INDEX IF NOT EXISTS material_purchases_income_expense_uq
  ON public.material_purchases(income_expense_id)
  WHERE income_expense_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS material_purchase_items_used_usage_idx
  ON public.material_purchase_items(used_usage_id);

CREATE TABLE IF NOT EXISTS public.material_aliases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  alias_norm text NOT NULL CHECK (char_length(alias_norm) BETWEEN 2 AND 160),
  alias_text text NOT NULL,
  material_id uuid NOT NULL REFERENCES public.materials(id) ON DELETE CASCADE,
  hits integer NOT NULL DEFAULT 1 CHECK (hits >= 1),
  last_used_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS material_aliases_org_norm_uq
  ON public.material_aliases(organization_id, alias_norm);
CREATE INDEX IF NOT EXISTS material_aliases_material_idx
  ON public.material_aliases(material_id);

CREATE TABLE IF NOT EXISTS public.material_flow_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  income_expense_id uuid REFERENCES public.income_expenses(id) ON DELETE CASCADE,
  job_id uuid REFERENCES public.jobs(id) ON DELETE CASCADE,
  state text CHECK (state IN ('SKIP', 'WAITING') OR state IS NULL),
  note text,
  expected_on date,
  draft jsonb,
  ai jsonb,
  ai_key text,
  ai_model text,
  ai_at timestamptz,
  decided_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT material_flow_reviews_one_parent
    CHECK ((income_expense_id IS NOT NULL) <> (job_id IS NOT NULL)),
  CONSTRAINT material_flow_reviews_waiting_voucher
    CHECK (state IS DISTINCT FROM 'WAITING' OR income_expense_id IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS material_flow_reviews_voucher_uq
  ON public.material_flow_reviews(income_expense_id)
  WHERE income_expense_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS material_flow_reviews_job_uq
  ON public.material_flow_reviews(job_id)
  WHERE job_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS material_flow_reviews_org_idx
  ON public.material_flow_reviews(organization_id);

CREATE TABLE IF NOT EXISTS public.material_flow_settings (
  organization_id uuid PRIMARY KEY REFERENCES public.organizations(id) ON DELETE CASCADE,
  start_date date NOT NULL DEFAULT DATE '2026-12-31',
  voucher_type_ids uuid[] NOT NULL DEFAULT '{}'::uuid[],
  job_type_ids uuid[] NOT NULL DEFAULT '{}'::uuid[],
  updated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

REVOKE ALL ON TABLE public.material_aliases,
  public.material_flow_reviews, public.material_flow_settings
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.material_aliases,
  public.material_flow_reviews, public.material_flow_settings TO authenticated;
ALTER TABLE public.material_aliases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.material_flow_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.material_flow_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS material_aliases_select_rbac ON public.material_aliases;
DROP POLICY IF EXISTS material_aliases_insert_rbac ON public.material_aliases;
DROP POLICY IF EXISTS material_aliases_update_rbac ON public.material_aliases;
DROP POLICY IF EXISTS material_aliases_delete_rbac ON public.material_aliases;
DROP POLICY IF EXISTS material_aliases_super_admin_all ON public.material_aliases;
DROP POLICY IF EXISTS material_aliases_org_boundary ON public.material_aliases;
DROP POLICY IF EXISTS material_aliases_hide_sandbox_admin ON public.material_aliases;
CREATE POLICY material_aliases_select_rbac ON public.material_aliases
  FOR SELECT USING ((SELECT public.can_access_org_entity('materials', 'view')));
CREATE POLICY material_aliases_insert_rbac ON public.material_aliases
  FOR INSERT WITH CHECK ((SELECT public.can_access_org_entity('materials', 'create')));
CREATE POLICY material_aliases_update_rbac ON public.material_aliases
  FOR UPDATE USING ((SELECT public.can_access_org_entity('materials', 'edit'))
    OR (SELECT public.can_access_org_entity('materials', 'create')))
  WITH CHECK ((SELECT public.can_access_org_entity('materials', 'edit'))
    OR (SELECT public.can_access_org_entity('materials', 'create')));
CREATE POLICY material_aliases_delete_rbac ON public.material_aliases
  FOR DELETE USING ((SELECT public.can_access_org_entity('materials', 'delete')));
CREATE POLICY material_aliases_super_admin_all ON public.material_aliases
  FOR ALL USING ((SELECT public.is_super_admin()))
  WITH CHECK ((SELECT public.is_super_admin()));
CREATE POLICY material_aliases_org_boundary ON public.material_aliases
  AS RESTRICTIVE FOR ALL TO authenticated
  USING ((SELECT public.is_super_admin())
    OR organization_id IN (SELECT unnest(public.my_org_ids())))
  WITH CHECK ((SELECT public.is_super_admin())
    OR organization_id IN (SELECT unnest(public.my_org_ids())));
CREATE POLICY material_aliases_hide_sandbox_admin ON public.material_aliases
  AS RESTRICTIVE FOR SELECT TO authenticated
  USING (NOT ((SELECT public.is_super_admin())
    AND COALESCE(organization_id = ANY(public.sandbox_org_ids()), false)));

DROP POLICY IF EXISTS material_flow_reviews_select_rbac ON public.material_flow_reviews;
DROP POLICY IF EXISTS material_flow_reviews_insert_rbac ON public.material_flow_reviews;
DROP POLICY IF EXISTS material_flow_reviews_update_rbac ON public.material_flow_reviews;
DROP POLICY IF EXISTS material_flow_reviews_delete_rbac ON public.material_flow_reviews;
DROP POLICY IF EXISTS material_flow_reviews_parent_visible ON public.material_flow_reviews;
DROP POLICY IF EXISTS material_flow_reviews_super_admin_all ON public.material_flow_reviews;
DROP POLICY IF EXISTS material_flow_reviews_org_boundary ON public.material_flow_reviews;
DROP POLICY IF EXISTS material_flow_reviews_hide_sandbox_admin ON public.material_flow_reviews;
CREATE POLICY material_flow_reviews_select_rbac ON public.material_flow_reviews
  FOR SELECT USING ((SELECT public.can_access_org_entity('materials', 'view')));
CREATE POLICY material_flow_reviews_insert_rbac ON public.material_flow_reviews
  FOR INSERT WITH CHECK ((SELECT public.can_access_org_entity('materials', 'create'))
    OR (SELECT public.can_access_org_entity('materials', 'edit')));
CREATE POLICY material_flow_reviews_update_rbac ON public.material_flow_reviews
  FOR UPDATE USING ((SELECT public.can_access_org_entity('materials', 'create'))
    OR (SELECT public.can_access_org_entity('materials', 'edit')))
  WITH CHECK ((SELECT public.can_access_org_entity('materials', 'create'))
    OR (SELECT public.can_access_org_entity('materials', 'edit')));
CREATE POLICY material_flow_reviews_delete_rbac ON public.material_flow_reviews
  FOR DELETE USING ((SELECT public.can_access_org_entity('materials', 'delete')));
CREATE POLICY material_flow_reviews_parent_visible ON public.material_flow_reviews
  AS RESTRICTIVE FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public.income_expenses ie
      WHERE ie.id = material_flow_reviews.income_expense_id
        AND ie.organization_id = material_flow_reviews.organization_id)
    OR EXISTS (SELECT 1 FROM public.jobs j
      WHERE j.id = material_flow_reviews.job_id
        AND j.organization_id = material_flow_reviews.organization_id));
CREATE POLICY material_flow_reviews_super_admin_all ON public.material_flow_reviews
  FOR ALL USING ((SELECT public.is_super_admin()))
  WITH CHECK ((SELECT public.is_super_admin()));
CREATE POLICY material_flow_reviews_org_boundary ON public.material_flow_reviews
  AS RESTRICTIVE FOR ALL TO authenticated
  USING ((SELECT public.is_super_admin())
    OR organization_id IN (SELECT unnest(public.my_org_ids())))
  WITH CHECK ((SELECT public.is_super_admin())
    OR organization_id IN (SELECT unnest(public.my_org_ids())));
CREATE POLICY material_flow_reviews_hide_sandbox_admin ON public.material_flow_reviews
  AS RESTRICTIVE FOR SELECT TO authenticated
  USING (NOT ((SELECT public.is_super_admin())
    AND COALESCE(organization_id = ANY(public.sandbox_org_ids()), false)));

DROP POLICY IF EXISTS material_flow_settings_select_rbac ON public.material_flow_settings;
DROP POLICY IF EXISTS material_flow_settings_insert_rbac ON public.material_flow_settings;
DROP POLICY IF EXISTS material_flow_settings_update_rbac ON public.material_flow_settings;
DROP POLICY IF EXISTS material_flow_settings_delete_rbac ON public.material_flow_settings;
DROP POLICY IF EXISTS material_flow_settings_super_admin_all ON public.material_flow_settings;
DROP POLICY IF EXISTS material_flow_settings_org_boundary ON public.material_flow_settings;
DROP POLICY IF EXISTS material_flow_settings_hide_sandbox_admin ON public.material_flow_settings;
CREATE POLICY material_flow_settings_select_rbac ON public.material_flow_settings
  FOR SELECT USING ((SELECT public.can_access_org_entity('materials', 'view')));
CREATE POLICY material_flow_settings_insert_rbac ON public.material_flow_settings
  FOR INSERT WITH CHECK ((SELECT public.can_access_org_entity('materials', 'edit')));
CREATE POLICY material_flow_settings_update_rbac ON public.material_flow_settings
  FOR UPDATE USING ((SELECT public.can_access_org_entity('materials', 'edit')))
  WITH CHECK ((SELECT public.can_access_org_entity('materials', 'edit')));
CREATE POLICY material_flow_settings_delete_rbac ON public.material_flow_settings
  FOR DELETE USING ((SELECT public.can_access_org_entity('materials', 'edit')));
CREATE POLICY material_flow_settings_super_admin_all ON public.material_flow_settings
  FOR ALL USING ((SELECT public.is_super_admin()))
  WITH CHECK ((SELECT public.is_super_admin()));
CREATE POLICY material_flow_settings_org_boundary ON public.material_flow_settings
  AS RESTRICTIVE FOR ALL TO authenticated
  USING ((SELECT public.is_super_admin())
    OR organization_id IN (SELECT unnest(public.my_org_ids())))
  WITH CHECK ((SELECT public.is_super_admin())
    OR organization_id IN (SELECT unnest(public.my_org_ids())));
CREATE POLICY material_flow_settings_hide_sandbox_admin ON public.material_flow_settings
  AS RESTRICTIVE FOR SELECT TO authenticated
  USING (NOT ((SELECT public.is_super_admin())
    AND COALESCE(organization_id = ANY(public.sandbox_org_ids()), false)));

CREATE OR REPLACE TRIGGER trg_autofill_org_strict
  BEFORE INSERT ON public.material_aliases
  FOR EACH ROW EXECUTE FUNCTION app_private.autofill_org_strict();
CREATE OR REPLACE TRIGGER trg_autofill_org_strict
  BEFORE INSERT ON public.material_flow_reviews
  FOR EACH ROW EXECUTE FUNCTION app_private.autofill_org_strict();
CREATE OR REPLACE TRIGGER trg_autofill_org_strict
  BEFORE INSERT ON public.material_flow_settings
  FOR EACH ROW EXECUTE FUNCTION app_private.autofill_org_strict();
CREATE OR REPLACE TRIGGER zz_khoa_organization_id
  BEFORE UPDATE OF organization_id ON public.material_aliases
  FOR EACH ROW EXECUTE FUNCTION app_private.khoa_organization_id_v1('chan');
CREATE OR REPLACE TRIGGER zz_khoa_organization_id
  BEFORE UPDATE OF organization_id ON public.material_flow_reviews
  FOR EACH ROW EXECUTE FUNCTION app_private.khoa_organization_id_v1('chan');
CREATE OR REPLACE TRIGGER zz_khoa_organization_id
  BEFORE UPDATE OF organization_id ON public.material_flow_settings
  FOR EACH ROW EXECUTE FUNCTION app_private.khoa_organization_id_v1('chan');
CREATE OR REPLACE TRIGGER material_aliases_updated_at
  BEFORE UPDATE ON public.material_aliases
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE OR REPLACE TRIGGER material_flow_reviews_updated_at
  BEFORE UPDATE ON public.material_flow_reviews
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE OR REPLACE TRIGGER material_flow_settings_updated_at
  BEFORE UPDATE ON public.material_flow_settings
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- Bọc quyền xem trong SELECT để hỏi một lần cho mỗi câu thay vì mỗi dòng.
-- Lùi lại: bỏ phần SELECT nếu cần phục hồi cách hỏi quyền theo từng dòng.
ALTER POLICY materials_select_rbac ON public.materials
  USING ((SELECT public.can_access_org_entity('materials', 'view')));
ALTER POLICY material_categories_select_rbac ON public.material_categories
  USING ((SELECT public.can_access_org_entity('materials', 'view')));
ALTER POLICY material_purchases_select_rbac ON public.material_purchases
  USING ((SELECT public.can_access_org_entity('materials', 'view')));
ALTER POLICY material_purchase_items_select_rbac ON public.material_purchase_items
  USING ((SELECT public.can_access_org_entity('materials', 'view')));
ALTER POLICY material_usages_select_rbac ON public.material_usages
  USING ((SELECT public.can_access_org_entity('materials', 'view')));
ALTER POLICY material_usage_items_select_rbac ON public.material_usage_items
  USING ((SELECT public.can_access_org_entity('materials', 'view')));


-- ===== 2. HÀM ĐỌC =====

CREATE OR REPLACE FUNCTION public.material_flow_settings_v1(p_organization_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
DECLARE
  v_saved boolean;
  v_start date;
  v_voucher_types uuid[];
  v_job_types uuid[];
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Chưa đăng nhập.' USING ERRCODE = '42501';
  END IF;
  IF p_organization_id IS NULL
     OR NOT public.can_access_org_entity('materials', 'view')
     OR NOT ((SELECT public.is_super_admin())
       OR p_organization_id IN (SELECT unnest(public.my_org_ids()))) THEN
    RAISE EXCEPTION 'Tài khoản chưa có quyền xem kho vật tư.'
      USING ERRCODE = '42501';
  END IF;

  SELECT s.start_date, s.voucher_type_ids, s.job_type_ids
  INTO v_start, v_voucher_types, v_job_types
  FROM public.material_flow_settings s
  WHERE s.organization_id = p_organization_id;
  v_saved := FOUND;

  IF NOT v_saved THEN
    v_start := DATE '2026-12-31';
    SELECT COALESCE(array_agg(t.id ORDER BY t.id), '{}'::uuid[])
    INTO v_voucher_types
    FROM public.income_expense_types t
    WHERE t.organization_id = p_organization_id
      AND lower(t.type) = 'expense'
      AND t.rule_key IN ('vat_tu_dien_nuoc', 'dien_may');
    SELECT COALESCE(array_agg(t.id ORDER BY t.id), '{}'::uuid[])
    INTO v_job_types
    FROM public.job_types t
    WHERE t.organization_id = p_organization_id
      AND (t.is_repair OR public.hermes_name_fold_v1(t.name) LIKE 'thay%');
  END IF;

  RETURN jsonb_build_object(
    'organization_id', p_organization_id,
    'start_date', v_start,
    'voucher_type_ids', COALESCE(v_voucher_types, '{}'::uuid[]),
    'job_type_ids', COALESCE(v_job_types, '{}'::uuid[]),
    'is_default', NOT v_saved
  );
END
$fn$;
REVOKE ALL ON FUNCTION public.material_flow_settings_v1(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.material_flow_settings_v1(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.material_flow_vouchers_v1(
  p_organization_id uuid,
  p_ids uuid[],
  p_voucher_type_ids uuid[],
  p_job_type_ids uuid[]
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
WITH picked AS MATERIALIZED (
  SELECT a.ord, ie.id, COALESCE(ie.code, '') AS code, ie.name, ie.notes, ie.voucher_date,
    ie.total_amount, ie.approval_status, ie.deleted_at, ie.created_at,
    COALESCE(NULLIF(btrim(ie.creator_name), ''), cp.full_name) AS creator_name,
    ie.building_id, b.name AS building_name, b.code AS building_code,
    COALESCE(b.is_virtual, false) AS is_virtual, ie.room_id, rm.name AS room_name,
    ie.attachments, fr.id AS review_id, fr.state, fr.note, fr.expected_on,
    fr.draft, fr.ai, fr.ai_key, fr.ai_model, fr.ai_at, fr.decided_at,
    dp.full_name AS decided_by_name,
    CASE WHEN fr.state = 'WAITING'
      THEN GREATEST(ie.voucher_date, (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date)
      ELSE ie.voucher_date END + 10 AS jobs_until
  FROM unnest(COALESCE(p_ids, '{}'::uuid[])) WITH ORDINALITY a(id, ord)
  JOIN public.income_expenses ie ON ie.id = a.id
  LEFT JOIN public.buildings b ON b.id = ie.building_id
  LEFT JOIN public.rooms rm ON rm.id = ie.room_id
  LEFT JOIN public.profiles cp ON cp.id = ie.user_id
  LEFT JOIN public.material_flow_reviews fr ON fr.income_expense_id = ie.id
  LEFT JOIN public.profiles dp ON dp.id = fr.decided_by
  WHERE ie.organization_id = p_organization_id AND ie.type = 'EXPENSE'
), types AS MATERIALIZED (
  SELECT ii.income_expense_id AS voucher_id,
    bool_or(ii.income_expense_type_id = ANY (p_voucher_type_ids)) AS eligible,
    jsonb_agg(DISTINCT it.name) FILTER (WHERE it.name IS NOT NULL) AS names
  FROM public.income_expense_items ii
  LEFT JOIN public.income_expense_types it ON it.id = ii.income_expense_type_id
  WHERE ii.income_expense_id IN (SELECT id FROM picked)
  GROUP BY ii.income_expense_id
), all_photos AS MATERIALIZED (
  SELECT p.id AS voucher_id, x.value, 0 AS source, x.ord
  FROM picked p
  CROSS JOIN LATERAL jsonb_array_elements(
    CASE WHEN jsonb_typeof(p.attachments) = 'array' THEN p.attachments ELSE '[]'::jsonb END
  ) WITH ORDINALITY x(value, ord)
  UNION ALL
  SELECT bi.income_expense_id, x.value, 1, x.ord
  FROM public.income_expense_batch_items bi
  JOIN public.income_expense_batches eb ON eb.id = bi.batch_id
  CROSS JOIN LATERAL jsonb_array_elements(
    CASE WHEN jsonb_typeof(eb.attachments) = 'array' THEN eb.attachments ELSE '[]'::jsonb END
  ) WITH ORDINALITY x(value, ord)
  WHERE bi.income_expense_id IN (SELECT id FROM picked)
), photos AS MATERIALIZED (
  SELECT r.voucher_id, jsonb_agg(r.value ORDER BY r.pos) AS list
  FROM (
    SELECT q.voucher_id, q.value,
      row_number() OVER (PARTITION BY q.voucher_id ORDER BY q.source, q.ord) AS pos
    FROM (
      SELECT DISTINCT ON (voucher_id, value) voucher_id, value, source, ord
      FROM all_photos ORDER BY voucher_id, value, source, ord
    ) q
  ) r
  WHERE r.pos <= 6
  GROUP BY r.voucher_id
), purchases AS MATERIALIZED (
  SELECT mp.*, pr.full_name AS created_by_name
  FROM public.material_purchases mp
  LEFT JOIN public.profiles pr ON pr.id = mp.user_id
  WHERE mp.income_expense_id IN (SELECT id FROM picked)
), purchase_lines AS MATERIALIZED (
  SELECT pi.*, m.name AS material_name, m.unit
  FROM public.material_purchase_items pi
  JOIN public.materials m ON m.id = pi.material_id
  WHERE pi.purchase_id IN (SELECT id FROM purchases)
), receipts AS MATERIALIZED (
  SELECT mp.income_expense_id AS voucher_id, mp.voucher_total,
    jsonb_build_object('purchase_id', mp.id, 'code', mp.code,
      'purchase_date', mp.purchase_date, 'vendor_name', mp.vendor_name,
      'notes', mp.notes, 'outside_amount', mp.outside_amount,
      'voucher_total', mp.voucher_total, 'created_by_name', mp.created_by_name,
      'created_at', mp.created_at, 'lines', COALESCE(jsonb_agg(
        jsonb_build_object('id', l.id, 'material_id', l.material_id,
          'material_name', l.material_name, 'unit', l.unit,
          'quantity', l.quantity, 'unit_price', l.unit_price,
          'line_total', COALESCE(l.paid_amount, l.line_total), 'source_text', l.source_text,
          'used_quantity', still.used, 'used_added', l.used_added,
          'used_job_id', CASE WHEN still.used > 0 THEN u.job_id END,
          'used_job_title', CASE WHEN still.used > 0 THEN j.title END,
          'used_at_place', still.used > 0 AND u.job_id IS NULL)
        ORDER BY l.line_no NULLS LAST, l.material_name, l.id)
        FILTER (WHERE l.id IS NOT NULL), '[]')
    ) AS body
  FROM purchases mp
  LEFT JOIN purchase_lines l ON l.purchase_id = mp.id
  LEFT JOIN LATERAL (
    SELECT LEAST(l.used_quantity, COALESCE(sum(ui.quantity), 0)) AS used
    FROM public.material_usage_items ui
    WHERE ui.usage_id = l.used_usage_id AND ui.material_id = l.material_id
  ) still ON true
  LEFT JOIN public.material_usages u ON u.id = l.used_usage_id
  LEFT JOIN public.jobs j ON j.id = u.job_id
  GROUP BY mp.id, mp.income_expense_id, mp.code, mp.purchase_date,
    mp.vendor_name, mp.notes, mp.outside_amount, mp.voucher_total,
    mp.created_by_name, mp.created_at
), nearby_jobs AS MATERIALIZED (
  SELECT j.id, j.code, j.title, j.status, j.job_type_id, j.building_id,
    j.room_id, j.completion_time, j.assignee_name, j.assignee_id,
    (COALESCE(j.completion_time, j.deadline, j.created_at)
      AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS near_on
  FROM public.jobs j
  WHERE j.organization_id = p_organization_id
    AND j.status <> 'CANCELLED'
    AND j.job_type_id = ANY (p_job_type_ids)
    AND j.building_id IN (SELECT building_id FROM picked WHERE NOT is_virtual)
), candidates AS MATERIALIZED (
  SELECT c.* FROM (
    SELECT p.id AS voucher_id, j.*,
      (p.room_id IS NOT NULL AND j.room_id = p.room_id) AS same_room,
      row_number() OVER (PARTITION BY p.id ORDER BY (p.room_id IS NOT NULL
        AND j.room_id = p.room_id) DESC,
        abs(j.near_on - p.voucher_date), j.near_on DESC, j.code) AS pos
    FROM picked p
    JOIN nearby_jobs j ON j.building_id = p.building_id
      AND j.near_on BETWEEN p.voucher_date - 15 AND p.jobs_until
    WHERE NOT p.is_virtual
  ) c
  WHERE c.pos <= 8
), job_used AS MATERIALIZED (
  SELECT u.job_id, ui.material_id, m.name AS material_name, m.unit,
    SUM(ui.quantity) AS quantity
  FROM public.material_usages u
  JOIN public.material_usage_items ui ON ui.usage_id = u.id
  JOIN public.materials m ON m.id = ui.material_id
  WHERE u.job_id IN (SELECT id FROM candidates)
  GROUP BY u.job_id, ui.material_id, m.name, m.unit
), job_received AS MATERIALIZED (
  SELECT u.job_id, pi.material_id, mp.income_expense_id AS voucher_id,
    SUM(pi.used_quantity) AS need, SUM(pi.used_added) AS added
  FROM public.material_usages u
  JOIN public.material_purchase_items pi ON pi.used_usage_id = u.id
  JOIN public.material_purchases mp ON mp.id = pi.purchase_id
  WHERE u.job_id IN (SELECT id FROM candidates)
  GROUP BY u.job_id, pi.material_id, mp.income_expense_id
), candidate_used AS MATERIALIZED (
  SELECT c.voucher_id, ju.job_id,
    jsonb_agg(jsonb_build_object('material_id', ju.material_id,
      'material_name', ju.material_name, 'unit', ju.unit,
      'quantity', ju.quantity, 'manual_quantity', CASE WHEN r.added > 0
        THEN LEAST(GREATEST(ju.quantity - r.added - r.others, 0), r.need - r.added)
        ELSE GREATEST(ju.quantity - r.others, 0) END)
      ORDER BY ju.material_name, ju.material_id) AS list
  FROM candidates c
  JOIN job_used ju ON ju.job_id = c.id
  CROSS JOIN LATERAL (
    SELECT COALESCE(sum(jr.need) FILTER (WHERE jr.voucher_id = c.voucher_id), 0) AS need,
      COALESCE(sum(jr.added) FILTER (WHERE jr.voucher_id = c.voucher_id), 0) AS added,
      COALESCE(sum(jr.need) FILTER (WHERE jr.voucher_id IS DISTINCT FROM c.voucher_id), 0) AS others
    FROM job_received jr WHERE jr.job_id = ju.job_id AND jr.material_id = ju.material_id
  ) r
  GROUP BY c.voucher_id, ju.job_id
), jobs AS MATERIALIZED (
  SELECT c.voucher_id,
    jsonb_agg(jsonb_build_object('id', c.id, 'code', c.code,
      'title', c.title, 'status', c.status, 'type_id', c.job_type_id,
      'room_id', c.room_id, 'room_name', rm.name, 'same_room', c.same_room,
      'completed_at', c.completion_time, 'near_on', c.near_on,
      'assignee_name', COALESCE(NULLIF(btrim(c.assignee_name), ''), pr.full_name),
      'used', COALESCE(cu.list, '[]')) ORDER BY c.pos) AS list
  FROM candidates c
  LEFT JOIN public.rooms rm ON rm.id = c.room_id
  LEFT JOIN public.profiles pr ON pr.id = c.assignee_id
  LEFT JOIN candidate_used cu ON cu.voucher_id = c.voucher_id
    AND cu.job_id = c.id
  GROUP BY c.voucher_id
)
SELECT COALESCE(jsonb_agg(jsonb_build_object('id', p.id, 'code', p.code,
  'name', p.name, 'notes', p.notes, 'voucher_date', p.voucher_date,
  'total_amount', p.total_amount, 'approval_status', p.approval_status,
  'created_at', p.created_at, 'creator_name', p.creator_name,
  'building_id', p.building_id, 'building_name', p.building_name,
  'building_code', p.building_code, 'building_is_virtual', p.is_virtual,
  'room_id', p.room_id, 'room_name', p.room_name,
  'type_names', COALESCE(t.names, '[]'), 'eligible', COALESCE(t.eligible, false),
  'attachments', COALESCE(ph.list, '[]'), 'receipt', r.body,
  'review', CASE WHEN p.review_id IS NULL THEN NULL ELSE jsonb_build_object(
    'state', p.state, 'note', p.note, 'expected_on', p.expected_on,
    'draft', p.draft, 'ai', p.ai, 'ai_key', p.ai_key, 'ai_model', p.ai_model,
    'ai_at', p.ai_at, 'decided_by_name', p.decided_by_name,
    'decided_at', p.decided_at) END,
  'issue', CASE WHEN r.voucher_id IS NULL THEN NULL
    WHEN p.approval_status = 'CANCELLED' OR p.deleted_at IS NOT NULL
      THEN 'CANCELLED'
    WHEN r.voucher_total IS DISTINCT FROM p.total_amount THEN 'AMOUNT_CHANGED'
    ELSE NULL END, 'jobs', COALESCE(j.list, '[]')) ORDER BY p.ord), '[]')
FROM picked p
LEFT JOIN types t ON t.voucher_id = p.id
LEFT JOIN photos ph ON ph.voucher_id = p.id
LEFT JOIN receipts r ON r.voucher_id = p.id
LEFT JOIN jobs j ON j.voucher_id = p.id
$fn$;
REVOKE ALL ON FUNCTION public.material_flow_vouchers_v1(uuid, uuid[], uuid[], uuid[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.material_flow_vouchers_v1(uuid, uuid[], uuid[], uuid[])
  TO authenticated;

CREATE OR REPLACE FUNCTION public.material_flow_jobs_v1(
  p_organization_id uuid,
  p_ids uuid[],
  p_voucher_type_ids uuid[],
  p_job_type_ids uuid[]
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
WITH picked AS MATERIALIZED (
  SELECT a.ord, j.id, j.code, j.title, j.status, j.completion_time,
    j.job_type_id, jt.name AS type_name,
    j.building_id, b.name AS building_name, j.room_id, rm.name AS room_name,
    COALESCE(NULLIF(btrim(j.assignee_name), ''), ap.full_name) AS assignee_name,
    fr.id AS review_id, fr.state, fr.note, dp.full_name AS decided_by_name,
    fr.decided_at,
    (COALESCE(j.completion_time, j.deadline, j.created_at)
      AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS near_on
  FROM unnest(COALESCE(p_ids, '{}'::uuid[])) WITH ORDINALITY a(id, ord)
  JOIN public.jobs j ON j.id = a.id
  LEFT JOIN public.job_types jt ON jt.id = j.job_type_id
  LEFT JOIN public.buildings b ON b.id = j.building_id
  LEFT JOIN public.rooms rm ON rm.id = j.room_id
  LEFT JOIN public.profiles ap ON ap.id = j.assignee_id
  LEFT JOIN public.material_flow_reviews fr ON fr.job_id = j.id
  LEFT JOIN public.profiles dp ON dp.id = fr.decided_by
  WHERE j.organization_id = p_organization_id
), received AS MATERIALIZED (
  SELECT u.job_id, pi.material_id, SUM(pi.used_quantity) AS quantity
  FROM public.material_usages u
  JOIN public.material_purchase_items pi ON pi.used_usage_id = u.id
  WHERE u.job_id IN (SELECT id FROM picked)
  GROUP BY u.job_id, pi.material_id
), used_lines AS MATERIALIZED (
  SELECT u.job_id, ui.material_id, m.name AS material_name, m.unit,
    SUM(ui.quantity) AS quantity
  FROM public.material_usages u
  JOIN public.material_usage_items ui ON ui.usage_id = u.id
  JOIN public.materials m ON m.id = ui.material_id
  WHERE u.job_id IN (SELECT id FROM picked)
  GROUP BY u.job_id, ui.material_id, m.name, m.unit
), used AS MATERIALIZED (
  SELECT l.job_id, jsonb_agg(jsonb_build_object(
      'material_id', l.material_id, 'material_name', l.material_name,
      'unit', l.unit, 'quantity', l.quantity,
      'manual_quantity', GREATEST(l.quantity - COALESCE(r.quantity, 0), 0))
    ORDER BY l.material_name, l.material_id) AS list
  FROM used_lines l
  LEFT JOIN received r ON r.job_id = l.job_id AND r.material_id = l.material_id
  GROUP BY l.job_id
), nearby_vouchers AS MATERIALIZED (
  SELECT ie.id, ie.building_id, ie.room_id, ie.voucher_date, ie.created_at
  FROM public.income_expenses ie
  WHERE ie.organization_id = p_organization_id AND ie.type = 'EXPENSE'
    AND ie.deleted_at IS NULL AND ie.approval_status <> 'CANCELLED'
    AND ie.voucher_date >= (SELECT min(near_on) - 30 FROM picked)
    AND ie.voucher_date <= (SELECT max(near_on) + 10 FROM picked)
    AND ie.building_id IN (SELECT building_id FROM picked)
    AND EXISTS (SELECT 1 FROM public.income_expense_items ii
      WHERE ii.income_expense_id = ie.id
        AND ii.income_expense_type_id = ANY (p_voucher_type_ids))
    AND NOT EXISTS (SELECT 1 FROM public.material_purchases mp
      WHERE mp.income_expense_id = ie.id)
    AND NOT EXISTS (SELECT 1 FROM public.material_flow_reviews fr
      WHERE fr.income_expense_id = ie.id AND fr.state = 'SKIP')
), vouchers AS MATERIALIZED (
  SELECT p.id AS job_id, jsonb_agg(v.id
    ORDER BY v.voucher_date DESC, v.created_at DESC, v.id) AS list
  FROM picked p
  JOIN nearby_vouchers v ON v.building_id = p.building_id
    AND v.room_id IS NOT DISTINCT FROM p.room_id
    AND v.voucher_date BETWEEN p.near_on - 30 AND p.near_on + 10
  GROUP BY p.id
), place_usages AS MATERIALIZED (
  SELECT p.id AS job_id, u.id AS usage_id, u.usage_date
  FROM picked p
  JOIN public.material_usages u ON u.building_id = p.building_id
    AND u.room_id IS NOT DISTINCT FROM p.room_id
    AND u.usage_date BETWEEN p.near_on - 15 AND p.near_on + 15
  WHERE u.organization_id = p_organization_id AND u.job_id IS NULL
), sources AS MATERIALIZED (
  SELECT DISTINCT ON (pi.used_usage_id, pi.material_id)
     pi.used_usage_id AS usage_id, pi.material_id,
     COALESCE(ie.code, '(không mã)') AS code
  FROM public.material_purchase_items pi
  JOIN public.material_purchases mp ON mp.id = pi.purchase_id
  JOIN public.income_expenses ie ON ie.id = mp.income_expense_id
  WHERE pi.used_usage_id IN (SELECT usage_id FROM place_usages)
  ORDER BY pi.used_usage_id, pi.material_id, pi.id
), place_lines AS MATERIALIZED (
  SELECT pu.job_id, pu.usage_date, ui.material_id, m.name AS material_name,
    m.unit, s.code AS voucher_code, SUM(ui.quantity) AS quantity
  FROM place_usages pu
  JOIN public.material_usage_items ui ON ui.usage_id = pu.usage_id
  JOIN public.materials m ON m.id = ui.material_id
  LEFT JOIN sources s ON s.usage_id = ui.usage_id AND s.material_id = ui.material_id
  GROUP BY pu.job_id, pu.usage_date, ui.material_id, m.name, m.unit, s.code
), place_used AS MATERIALIZED (
  SELECT l.job_id, jsonb_agg(jsonb_build_object(
      'material_id', l.material_id, 'material_name', l.material_name,
      'unit', l.unit, 'quantity', l.quantity, 'usage_date', l.usage_date,
      'voucher_code', l.voucher_code)
    ORDER BY l.usage_date, l.material_name, l.material_id, l.voucher_code) AS list
  FROM place_lines l
  GROUP BY l.job_id
)
SELECT COALESCE(jsonb_agg(jsonb_build_object('id', p.id, 'code', p.code,
  'title', p.title, 'status', p.status, 'completed_at', p.completion_time,
  'type_id', p.job_type_id, 'type_name', p.type_name,
  'eligible', COALESCE(p.job_type_id = ANY (p_job_type_ids), false),
  'building_id', p.building_id, 'building_name', p.building_name,
  'room_id', p.room_id, 'room_name', p.room_name,
  'assignee_name', p.assignee_name,
  'review', CASE WHEN p.review_id IS NOT NULL THEN jsonb_build_object(
    'state', p.state, 'note', p.note, 'decided_by_name', p.decided_by_name,
    'decided_at', p.decided_at) END,
  'used', COALESCE(u.list, '[]'), 'voucher_ids', COALESCE(v.list, '[]'),
  'place_used', COALESCE(pu.list, '[]')) ORDER BY p.ord), '[]')
FROM picked p
LEFT JOIN used u ON u.job_id = p.id
LEFT JOIN vouchers v ON v.job_id = p.id
LEFT JOIN place_used pu ON pu.job_id = p.id
$fn$;
REVOKE ALL ON FUNCTION public.material_flow_jobs_v1(uuid, uuid[], uuid[], uuid[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.material_flow_jobs_v1(uuid, uuid[], uuid[], uuid[])
  TO authenticated;

CREATE OR REPLACE FUNCTION public.material_flow_pick_v1(
  p_organization_id uuid,
  p_start date,
  p_voucher_types uuid[],
  p_job_types uuid[],
  p_limit integer
)
RETURNS TABLE (voucher_ids uuid[], job_ids uuid[], counts jsonb)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
WITH received AS MATERIALIZED (
  SELECT mp.income_expense_id AS voucher_id, mp.voucher_total
  FROM public.material_purchases mp
  JOIN public.income_expenses ie ON ie.id = mp.income_expense_id
  WHERE mp.organization_id = p_organization_id
    AND mp.income_expense_id IS NOT NULL
    AND ie.type = 'EXPENSE'
), trouble AS MATERIALIZED (
  SELECT ie.id, ie.voucher_date, ie.created_at
  FROM received r
  JOIN public.income_expenses ie ON ie.id = r.voucher_id
  WHERE ie.deleted_at IS NOT NULL OR ie.approval_status = 'CANCELLED'
    OR r.voucher_total IS DISTINCT FROM ie.total_amount
), tracked AS MATERIALIZED (
  SELECT ie.id, ie.voucher_date, ie.created_at, fr.state
  FROM public.income_expenses ie
  LEFT JOIN public.material_flow_reviews fr ON fr.income_expense_id = ie.id
  WHERE ie.organization_id = p_organization_id AND ie.type = 'EXPENSE'
    AND ie.deleted_at IS NULL AND ie.approval_status <> 'CANCELLED'
    AND ie.voucher_date >= p_start AND fr.state IS DISTINCT FROM 'SKIP'
    AND ie.id NOT IN (SELECT voucher_id FROM received)
    AND EXISTS (SELECT 1 FROM public.income_expense_items ii
      WHERE ii.income_expense_id = ie.id
        AND ii.income_expense_type_id = ANY (p_voucher_types))
), done_jobs AS MATERIALIZED (
  SELECT x.id, x.done_at FROM (
    SELECT j.id, COALESCE(j.completion_time, j.deadline, j.created_at) AS done_at
    FROM public.jobs j
    WHERE j.organization_id = p_organization_id AND j.status = 'COMPLETED'
      AND j.job_type_id = ANY (p_job_types)
  ) x
  WHERE x.done_at >= (p_start::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')
), open_jobs AS MATERIALIZED (
  SELECT d.id, d.done_at
  FROM done_jobs d
  WHERE NOT EXISTS (SELECT 1 FROM public.material_flow_reviews fr
      WHERE fr.job_id = d.id AND fr.state = 'SKIP')
    AND NOT EXISTS (SELECT 1 FROM public.material_usages u
      JOIN public.material_usage_items ui ON ui.usage_id = u.id
      WHERE u.job_id = d.id)
), voucher_page AS (
  SELECT x.id, x.rank FROM (
    SELECT a.id, row_number() OVER (ORDER BY a.trouble DESC,
      a.voucher_date DESC, a.created_at DESC, a.id) AS rank
    FROM (SELECT id, voucher_date, created_at, true AS trouble FROM trouble
      UNION ALL
      SELECT id, voucher_date, created_at, false FROM tracked) a
  ) x WHERE x.rank <= p_limit
), job_page AS (
  SELECT x.id, x.rank FROM (
    SELECT o.id, row_number() OVER (ORDER BY o.done_at DESC, o.id) AS rank
    FROM open_jobs o
  ) x WHERE x.rank <= p_limit
)
SELECT COALESCE((SELECT array_agg(id ORDER BY rank) FROM voucher_page), '{}'),
  COALESCE((SELECT array_agg(id ORDER BY rank) FROM job_page), '{}'),
  jsonb_build_object('voucher_new', (SELECT count(*) FROM tracked WHERE state IS NULL),
    'voucher_waiting', (SELECT count(*) FROM tracked WHERE state = 'WAITING'),
    'voucher_issue', (SELECT count(*) FROM trouble), 'jobs', (SELECT count(*) FROM open_jobs));
$fn$;
REVOKE ALL ON FUNCTION public.material_flow_pick_v1(uuid, date, uuid[], uuid[], integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.material_flow_pick_v1(uuid, date, uuid[], uuid[], integer)
  TO authenticated;

CREATE OR REPLACE FUNCTION public.material_flow_inbox_v1(
  p_organization_id uuid,
  p_voucher_ids uuid[] DEFAULT NULL,
  p_job_ids uuid[] DEFAULT NULL,
  p_limit integer DEFAULT 60
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
DECLARE
  v_settings jsonb;
  v_voucher_types uuid[];
  v_job_types uuid[];
  v_limit integer := COALESCE(p_limit, 60);
  v_voucher_ids uuid[] := COALESCE(p_voucher_ids, '{}');
  v_jobs jsonb := '[]'::jsonb;
  v_vouchers jsonb := '[]'::jsonb;
  v_counts jsonb := jsonb_build_object('voucher_new', 0, 'voucher_waiting', 0, 'voucher_issue', 0, 'jobs', 0);
  v_named boolean := p_voucher_ids IS NOT NULL OR p_job_ids IS NOT NULL;
  v_pick record;
BEGIN
  IF v_limit < 0 OR v_limit > 200 THEN
    RAISE EXCEPTION 'Số lượng hiển thị không hợp lệ.' USING ERRCODE = '22023';
  END IF;
  IF COALESCE(cardinality(p_voucher_ids), 0) > 200
     OR COALESCE(cardinality(p_job_ids), 0) > 200 THEN
    RAISE EXCEPTION 'Mỗi danh sách chỉ được hỏi tối đa 200 mã.' USING ERRCODE = '22023';
  END IF;
  v_settings := public.material_flow_settings_v1(p_organization_id);
  SELECT ARRAY(SELECT x::uuid FROM jsonb_array_elements_text(v_settings->'voucher_type_ids') x ORDER BY x::uuid),
    ARRAY(SELECT x::uuid FROM jsonb_array_elements_text(v_settings->'job_type_ids') x ORDER BY x::uuid)
    INTO v_voucher_types, v_job_types;
  IF p_voucher_ids IS NULL AND p_job_ids IS NULL THEN
    SELECT * INTO v_pick FROM public.material_flow_pick_v1(
      p_organization_id, (v_settings->>'start_date')::date,
      v_voucher_types, v_job_types, v_limit);
    v_voucher_ids := v_pick.voucher_ids;
    v_counts := v_pick.counts;
    p_job_ids := v_pick.job_ids;
  END IF;
  IF v_limit > 0 AND p_job_ids IS NOT NULL THEN
    v_jobs := public.material_flow_jobs_v1(p_organization_id, p_job_ids, v_voucher_types, v_job_types);
    SELECT COALESCE(array_agg(id ORDER BY first_ord), '{}') INTO v_voucher_ids
    FROM (SELECT id, min(ord) AS first_ord FROM (
      SELECT id, row_number() OVER () AS ord FROM unnest(v_voucher_ids) id
      UNION ALL
      SELECT x.value::uuid, 1000 + row_number() OVER ()
      FROM jsonb_array_elements(v_jobs) j
      CROSS JOIN LATERAL jsonb_array_elements_text(j->'voucher_ids') x WHERE v_named
    ) all_ids GROUP BY id) ids;
  END IF;
  SELECT COALESCE(array_agg(id ORDER BY first_ord), '{}') INTO v_voucher_ids
  FROM (
    SELECT id, min(ord) AS first_ord
    FROM (
      SELECT id, row_number() OVER () AS ord
      FROM unnest(v_voucher_ids) id
    ) all_ids
    GROUP BY id
  ) ids;
  IF v_limit > 0 THEN
    v_vouchers := public.material_flow_vouchers_v1(p_organization_id, v_voucher_ids, v_voucher_types, v_job_types);
  END IF;
  RETURN jsonb_build_object('settings', v_settings, 'counts', v_counts,
    'vouchers', v_vouchers, 'jobs', CASE WHEN v_limit > 0 AND p_job_ids IS NOT NULL THEN v_jobs ELSE '[]'::jsonb END);
END
$fn$;
REVOKE ALL ON FUNCTION public.material_flow_inbox_v1(uuid, uuid[], uuid[], integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.material_flow_inbox_v1(uuid, uuid[], uuid[], integer)
  TO authenticated;

CREATE OR REPLACE FUNCTION public.material_match_data_v1(p_organization_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
DECLARE
  v_materials jsonb;
  v_aliases jsonb;
  v_history jsonb;
  v_categories jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Chưa đăng nhập.' USING ERRCODE = '42501';
  END IF;
  IF p_organization_id IS NULL
     OR NOT public.can_access_org_entity('materials', 'view')
     OR NOT ((SELECT public.is_super_admin())
       OR p_organization_id IN (SELECT unnest(public.my_org_ids()))) THEN
    RAISE EXCEPTION 'Tài khoản chưa có quyền xem kho vật tư.'
      USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', x.id,
    'code', x.code,
    'name', x.name,
    'unit', x.unit,
    'category_id', x.category_id,
    'category_name', x.category_name,
    'on_hand', x.on_hand,
    'avg_unit_cost', x.avg_unit_cost,
    'last_unit_price', x.last_unit_price,
    'last_purchase_on', x.last_purchase_on
  ) ORDER BY x.name, x.id), '[]'::jsonb)
  INTO v_materials
  FROM (
    SELECT m.id, m.code, m.name, m.unit, m.category_id, c.name AS category_name,
      m.on_hand, m.avg_unit_cost, lp.unit_price AS last_unit_price,
      lp.purchase_date AS last_purchase_on
    FROM public.materials m
    LEFT JOIN public.material_categories c ON c.id = m.category_id
    LEFT JOIN LATERAL (
      SELECT pi.unit_price, p.purchase_date
      FROM public.material_purchase_items pi
      JOIN public.material_purchases p ON p.id = pi.purchase_id
      WHERE pi.material_id = m.id
        AND pi.unit_price <> 0
      ORDER BY p.purchase_date DESC, p.created_at DESC, pi.id DESC
      LIMIT 1
    ) lp ON true
    WHERE m.organization_id = p_organization_id
      AND m.deleted_at IS NULL
  ) x;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'alias_norm', a.alias_norm, 'material_id', a.material_id, 'hits', a.hits
  ) ORDER BY a.alias_norm), '[]'::jsonb)
  INTO v_aliases
  FROM public.material_aliases a
  WHERE a.organization_id = p_organization_id;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'title', h.title,
    'type_id', h.type_id,
    'used_on', h.used_on,
    'items', h.items
  ) ORDER BY h.used_on DESC, h.title), '[]'::jsonb)
  INTO v_history
  FROM (
    SELECT g.title, g.type_id, g.used_on,
      jsonb_agg(jsonb_build_object(
        'material_id', g.material_id, 'quantity', g.quantity
      ) ORDER BY g.material_id) AS items
    FROM (
      SELECT j.id, j.title, j.job_type_id AS type_id, u.usage_date::text AS used_on,
        ui.material_id, SUM(ui.quantity) AS quantity
      FROM public.jobs j
      JOIN public.material_usages u ON u.job_id = j.id
      JOIN public.material_usage_items ui ON ui.usage_id = u.id
      WHERE j.organization_id = p_organization_id
      GROUP BY j.id, j.title, j.job_type_id, u.usage_date, ui.material_id
    ) g
    GROUP BY g.id, g.title, g.type_id, g.used_on
    UNION ALL
    SELECT j.title, j.job_type_id, (
      COALESCE(j.completion_time, j.deadline, j.created_at)
        AT TIME ZONE 'Asia/Ho_Chi_Minh')::date::text,
      '[]'::jsonb
    FROM public.jobs j
    JOIN public.material_flow_reviews fr ON fr.job_id = j.id
    WHERE j.organization_id = p_organization_id
      AND fr.state = 'SKIP'
      AND NOT EXISTS (SELECT 1 FROM public.material_usages u WHERE u.job_id = j.id)
    ORDER BY used_on DESC, title
    LIMIT 400
  ) h;

  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name)
    ORDER BY c.name, c.id), '[]'::jsonb)
  INTO v_categories
  FROM public.material_categories c
  WHERE c.organization_id = p_organization_id;

  RETURN jsonb_build_object(
    'materials', v_materials,
    'aliases', v_aliases,
    'job_history', v_history,
    'categories', v_categories
  );
END
$fn$;
REVOKE ALL ON FUNCTION public.material_match_data_v1(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.material_match_data_v1(uuid) TO authenticated;

-- ===== 3. HÀM GHI =====

-- Đã đăng nhập và có ít nhất một trong các quyền kho vật tư nêu trong p_actions.
CREATE OR REPLACE FUNCTION public.material_flow_require_v1(p_actions text[], p_message text)
RETURNS void
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Chưa đăng nhập.' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM unnest(p_actions) a(action)
    WHERE public.can_access_org_entity('materials', a.action)
  ) THEN
    RAISE EXCEPTION '%', p_message USING ERRCODE = '42501';
  END IF;
END
$fn$;

-- Đọc một mã từ JSON. Thiếu hoặc null thì trả null, để nơi gọi quyết định có bắt buộc hay không.
CREATE OR REPLACE FUNCTION public.material_flow_uuid_v1(p_value jsonb, p_label text)
RETURNS uuid
LANGUAGE plpgsql
IMMUTABLE
SECURITY INVOKER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
BEGIN
  IF COALESCE(jsonb_typeof(p_value), 'null') = 'null' THEN
    RETURN NULL;
  END IF;
  IF p_value #>> '{}' ~* '^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$' THEN
    RETURN (p_value #>> '{}')::uuid;
  END IF;
  RAISE EXCEPTION '% không đúng. Tải lại trang rồi thử lại.', p_label USING ERRCODE = '22023';
END
$fn$;

-- Đọc một danh sách mã từ JSON: bỏ trùng, thiếu hoặc null thì là danh sách rỗng.
CREATE OR REPLACE FUNCTION public.material_flow_uuids_v1(p_value jsonb, p_label text)
RETURNS uuid[]
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
  SELECT COALESCE(array_agg(DISTINCT public.material_flow_uuid_v1(x.value, p_label)), '{}')
  FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_value) = 'array' THEN p_value ELSE '[]' END) x(value)
$fn$;

-- Đọc một ngày dạng 2027-01-31, trong khoảng từ 2020 tới một năm nữa. Thiếu hoặc null thì trả null.
CREATE OR REPLACE FUNCTION public.material_flow_date_v1(p_value jsonb, p_message text)
RETURNS date
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
DECLARE
  v_text text := p_value #>> '{}';
  v_date date;
BEGIN
  IF v_text IS NULL THEN
    RETURN NULL;
  END IF;
  IF v_text ~ '^\d{4}-\d{2}-\d{2}$' THEN
    BEGIN
      v_date := v_text::date;
    EXCEPTION WHEN datetime_field_overflow THEN
      v_date := NULL;
    END;
  END IF;
  IF v_date BETWEEN DATE '2020-01-01' AND (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date + 366 THEN
    RETURN v_date;
  END IF;
  RAISE EXCEPTION '%', p_message USING ERRCODE = '22023';
END
$fn$;

-- Đọc số JSON mà không để số quá lớn làm lộ lỗi ép kiểu của Postgres.
CREATE OR REPLACE FUNCTION public.material_flow_number_v1(p_value jsonb)
RETURNS numeric
LANGUAGE plpgsql
IMMUTABLE
SECURITY INVOKER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
BEGIN
  IF jsonb_typeof(p_value) IS DISTINCT FROM 'number' THEN
    RETURN NULL;
  END IF;
  BEGIN
    RETURN (p_value #>> '{}')::numeric;
  EXCEPTION WHEN numeric_value_out_of_range OR invalid_text_representation THEN
    RETURN NULL;
  END;
END
$fn$;

-- Khoá tư vấn theo mã tăng dần tới hết giao dịch, để hai lượt cùng lúc không khoá chéo nhau.
-- Không khoá dòng của bảng tiền hay bảng việc: RLS sẽ giấu dòng với người không có quyền sửa bảng đó.
CREATE OR REPLACE FUNCTION public.material_flow_lock_v1(p_scope text, p_ids uuid[])
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
DECLARE
  v_id uuid;
BEGIN
  FOR v_id IN
    SELECT DISTINCT x.id
    FROM unnest(p_ids) x(id)
    WHERE x.id IS NOT NULL
    ORDER BY x.id
  LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended(p_scope || ':' || v_id::text, 0));
  END LOOP;
END
$fn$;

-- Kiểm từng dòng người dùng gửi lên và trả dòng đã chuẩn hoá. Món mới trùng tên một món đang dùng thì trả mã món đó;
-- còn lại material_id để trống, nghĩa là phải tạo món.
CREATE OR REPLACE FUNCTION public.material_flow_lines_v1(p_organization_id uuid, p_lines jsonb)
RETURNS TABLE (
  line_no integer,
  material_id uuid,
  new_name text,
  new_unit text,
  category_id uuid,
  quantity numeric,
  line_total numeric,
  source_text text,
  target text,
  job_id uuid,
  use_quantity numeric
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
DECLARE
  v_line jsonb;
  v_new jsonb;
  v_use jsonb;
BEGIN
  IF jsonb_typeof(p_lines) IS DISTINCT FROM 'array' OR p_lines = '[]' THEN
    RAISE EXCEPTION 'Chọn ít nhất một món để nhập kho.' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(p_lines) > 60 THEN
    RAISE EXCEPTION 'Mỗi phiếu nhập tối đa 60 món.' USING ERRCODE = '22023';
  END IF;

  FOR v_line, line_no IN
    SELECT x.value, x.ord
    FROM jsonb_array_elements(p_lines) WITH ORDINALITY x(value, ord)
    ORDER BY x.ord
  LOOP
    quantity := public.material_flow_number_v1(v_line -> 'quantity');
    IF quantity IS NULL OR quantity <= 0 OR quantity > 999999 OR quantity <> round(quantity, 2) THEN
      RAISE EXCEPTION 'Dòng %: số lượng phải lớn hơn 0 và có tối đa 2 số lẻ.', line_no USING ERRCODE = '22023';
    END IF;
    line_total := public.material_flow_number_v1(v_line -> 'line_total');
    IF line_total IS NULL OR line_total < 0 THEN
      RAISE EXCEPTION 'Dòng %: thành tiền phải là số từ 0 trở lên.', line_no USING ERRCODE = '22023';
    END IF;
    source_text := NULLIF(btrim(v_line ->> 'source_text'), '');

    v_new := v_line -> 'new_material';
    material_id := public.material_flow_uuid_v1(v_line -> 'material_id', format('Dòng %s: mã vật tư', line_no));
    new_name := NULL;
    new_unit := NULL;
    category_id := NULL;
    IF material_id IS NOT NULL THEN
      IF NOT EXISTS (
        SELECT 1
        FROM public.materials m
        WHERE m.id = material_flow_lines_v1.material_id
          AND m.organization_id = p_organization_id
          AND m.deleted_at IS NULL
      ) THEN
        RAISE EXCEPTION 'Dòng %: vật tư này không còn trong danh mục. Chọn món khác.', line_no USING ERRCODE = 'P0002';
      END IF;
    ELSE
      new_name := btrim(regexp_replace(v_new ->> 'name', '\s+', ' ', 'g'));
      new_unit := COALESCE(NULLIF(btrim(v_new ->> 'unit'), ''), 'cái');
      IF new_name IS NULL OR char_length(new_name) NOT BETWEEN 2 AND 120 THEN
        RAISE EXCEPTION 'Dòng %: chọn vật tư, hoặc đặt tên món mới từ 2 đến 120 ký tự.', line_no USING ERRCODE = '22023';
      END IF;
      category_id := public.material_flow_uuid_v1(v_new -> 'category_id', format('Dòng %s: mã nhóm vật tư', line_no));
      IF category_id IS NOT NULL AND NOT EXISTS (
        SELECT 1
        FROM public.material_categories c
        WHERE c.id = material_flow_lines_v1.category_id
          AND c.organization_id = p_organization_id
      ) THEN
        RAISE EXCEPTION 'Dòng %: nhóm vật tư không đúng. Chọn lại nhóm.', line_no USING ERRCODE = '22023';
      END IF;
      SELECT m.id
      INTO material_id
      FROM public.materials m
      WHERE m.organization_id = p_organization_id
        AND m.deleted_at IS NULL
        AND public.hermes_name_fold_v1(m.name) = public.hermes_name_fold_v1(new_name)
      ORDER BY m.created_at, m.id
      LIMIT 1;
    END IF;

    v_use := v_line -> 'use';
    target := v_use ->> 'target';
    use_quantity := public.material_flow_number_v1(v_use -> 'quantity');
    job_id := NULL;
    IF target = 'JOB' THEN
      job_id := public.material_flow_uuid_v1(v_use -> 'job_id', format('Dòng %s: mã công việc', line_no));
    END IF;
    IF COALESCE(jsonb_typeof(v_use), 'null') <> 'null' AND (
      COALESCE(target, '') NOT IN ('JOB', 'PLACE')
      OR (target = 'JOB' AND job_id IS NULL)
      OR COALESCE(use_quantity, 0) <= 0
      OR use_quantity <> round(use_quantity, 2)
    ) THEN
      RAISE EXCEPTION 'Dòng %: chọn nơi dùng và số lượng dùng ngay.', line_no USING ERRCODE = '22023';
    END IF;
    IF use_quantity > quantity THEN
      RAISE EXCEPTION 'Dòng %: số dùng ngay nhiều hơn số vừa mua.', line_no USING ERRCODE = '22023';
    END IF;
    RETURN NEXT;
  END LOOP;
END
$fn$;

-- Tạo các món chưa có trong danh mục, hai dòng cùng tên thì tạo một lần. Trả danh sách món vừa tạo.
CREATE OR REPLACE FUNCTION public.material_flow_create_materials_v1(p_organization_id uuid, p_lines jsonb)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
DECLARE
  v_created jsonb;
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM public.material_flow_lines_v1(p_organization_id, p_lines) l
    WHERE l.material_id IS NULL
  ) THEN
    RETURN '[]';
  END IF;
  -- Hai người cùng lúc nhập hai phiếu có cùng một món mới: người sau đợi rồi dùng món người trước vừa tạo.
  PERFORM public.material_flow_lock_v1('material_flow_write_v1', ARRAY[p_organization_id]);
  WITH created AS (
    INSERT INTO public.materials (organization_id, name, unit, category_id)
    SELECT DISTINCT ON (public.hermes_name_fold_v1(l.new_name)) p_organization_id, l.new_name, l.new_unit, l.category_id
    FROM public.material_flow_lines_v1(p_organization_id, p_lines) l
    WHERE l.material_id IS NULL
    ORDER BY public.hermes_name_fold_v1(l.new_name), l.line_no
    RETURNING id, name
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name) ORDER BY c.name), '[]')
  INTO v_created
  FROM created c;
  RETURN v_created;
END
$fn$;

-- Với từng cặp phiếu xuất và món: phiếu nhập này phải trả lại bao nhiêu, phần ghi tay
-- còn giữ bao nhiêu. p_lines là bộ dòng mới khi sửa, NULL là gỡ hẳn. Công thức có lời
-- giải ở docs/he-thong/09-kho-vat-tu.md, mục «Ghi tay, có nguồn và cộng thêm».
CREATE OR REPLACE FUNCTION public.material_flow_clear_pairs_v1(
  p_purchase_id uuid,
  p_organization_id uuid,
  p_lines jsonb,
  p_place_usage_id uuid
)
RETURNS jsonb
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
  WITH new_lines AS MATERIALIZED (
    SELECT l.*, CASE l.target
      WHEN 'JOB' THEN ju.id
      WHEN 'PLACE' THEN p_place_usage_id
    END AS usage_id
    FROM (SELECT p_lines AS lines WHERE p_lines IS NOT NULL) input
    CROSS JOIN LATERAL public.material_flow_lines_v1(p_organization_id, input.lines) l
    LEFT JOIN public.material_usages ju ON ju.job_id = l.job_id
  ), keys AS MATERIALIZED (
    SELECT pi.used_usage_id AS usage_id, pi.material_id
    FROM public.material_purchase_items pi
    WHERE pi.purchase_id = p_purchase_id AND pi.used_usage_id IS NOT NULL
    UNION
    SELECT nl.usage_id, nl.material_id
    FROM new_lines nl
    WHERE nl.usage_id IS NOT NULL AND nl.use_quantity IS NOT NULL
  ), old_values AS (
    SELECT pi.used_usage_id AS usage_id, pi.material_id,
      COALESCE(sum(pi.used_quantity), 0) AS cu_dung,
      COALESCE(sum(pi.used_added), 0) AS cu_cong,
      max(pi.used_unit_cost) AS unit_cost
    FROM public.material_purchase_items pi
    WHERE pi.purchase_id = p_purchase_id AND pi.used_usage_id IS NOT NULL
    GROUP BY pi.used_usage_id, pi.material_id
  ), new_values AS (
    SELECT nl.usage_id, nl.material_id,
      COALESCE(sum(nl.use_quantity), 0) AS moi
    FROM new_lines nl
    WHERE nl.usage_id IS NOT NULL
    GROUP BY nl.usage_id, nl.material_id
  ), current_values AS (
    SELECT ui.usage_id, ui.material_id, COALESCE(sum(ui.quantity), 0) AS r
    FROM public.material_usage_items ui
    WHERE (ui.usage_id, ui.material_id) IN (SELECT usage_id, material_id FROM keys)
    GROUP BY ui.usage_id, ui.material_id
  ), other_values AS (
    SELECT pi.used_usage_id AS usage_id, pi.material_id,
      COALESCE(sum(pi.used_quantity), 0) AS khac_dung,
      COALESCE(sum(pi.used_added), 0) AS khac_cong
    FROM public.material_purchase_items pi
    WHERE pi.purchase_id <> p_purchase_id
      AND pi.used_usage_id IS NOT NULL
      AND (pi.used_usage_id, pi.material_id) IN (SELECT usage_id, material_id FROM keys)
    GROUP BY pi.used_usage_id, pi.material_id
  ), base AS (
    SELECT k.usage_id, k.material_id,
      COALESCE(cv.r, 0) AS r,
      COALESCE(ov.cu_dung, 0) AS cu_dung,
      COALESCE(ov.cu_cong, 0) AS cu_cong,
      COALESCE(xv.khac_dung, 0) AS khac_dung,
      COALESCE(xv.khac_cong, 0) AS khac_cong,
      COALESCE(nv.moi, 0) AS moi,
      COALESCE(ov.unit_cost, 0) AS unit_cost
    FROM keys k
    LEFT JOIN current_values cv USING (usage_id, material_id)
    LEFT JOIN old_values ov USING (usage_id, material_id)
    LEFT JOIN new_values nv USING (usage_id, material_id)
    LEFT JOIN other_values xv USING (usage_id, material_id)
  ), with_keep AS (
    SELECT b.*, LEAST(b.cu_cong,
      GREATEST(b.moi - (b.cu_dung - b.cu_cong), 0)) AS giu
    FROM base b
  ), with_return AS (
    SELECT k.*, LEAST(k.r, k.cu_cong,
      GREATEST(k.r - k.khac_cong, k.giu)) AS tra
    FROM with_keep k
  ), with_left AS (
    SELECT t.*, GREATEST(t.r - t.tra - t.khac_dung, 0) AS du
    FROM with_return t
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'usage_id', usage_id, 'material_id', material_id, 'returned', tra,
    'manual', CASE WHEN cu_cong > 0 THEN LEAST(du, cu_dung - cu_cong) ELSE du END,
    'unit_cost', unit_cost
  ) ORDER BY usage_id, material_id), '[]')
  FROM with_left
$fn$;

-- Trả lại phần phiếu nhập này đã cộng vào phiếu xuất rồi xoá các dòng của nó.
-- Kết quả đưa số trả lại và phần ghi tay cho bước ghi dòng mới.
CREATE OR REPLACE FUNCTION public.material_flow_clear_receipt_v1(
  p_purchase_id uuid,
  p_lines jsonb DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
DECLARE
  v_organization_id uuid;
  v_usage_ids uuid[];
  v_job_ids uuid[];
  v_place_usage_id uuid;
  v_calc jsonb;
  v_alloc jsonb;
  v_expected integer;
  v_deleted integer;
  v_reduced integer;
  v_returned numeric;
BEGIN
  SELECT mp.organization_id
  INTO v_organization_id
  FROM public.material_purchases mp
  WHERE mp.id = p_purchase_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Không tìm thấy phiếu nhập này. Tải lại rồi thử lại.'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT array_agg(DISTINCT pi.used_usage_id), array_agg(DISTINCT u.job_id)
  INTO v_usage_ids, v_job_ids
  FROM public.material_purchase_items pi
  JOIN public.material_usages u ON u.id = pi.used_usage_id
  WHERE pi.purchase_id = p_purchase_id;
  PERFORM public.material_flow_lock_v1('save_job_material_usage_v1', v_job_ids);

  SELECT u.id
  INTO v_place_usage_id
  FROM public.material_usages u
  WHERE u.id = ANY (COALESCE(v_usage_ids, '{}'))
    AND u.job_id IS NULL
  ORDER BY u.id
  LIMIT 1;

  v_calc := public.material_flow_clear_pairs_v1(
    p_purchase_id, v_organization_id, p_lines, v_place_usage_id
  );

  WITH pairs AS (
    SELECT *
    FROM jsonb_to_recordset(v_calc) AS x(
      usage_id uuid, material_id uuid, returned numeric,
      manual numeric, unit_cost numeric
    )
    WHERE returned > 0
  ), rows AS (
    SELECT ui.id, ui.quantity, ui.unit_cost_at_usage, p.returned,
      p.unit_cost,
      sum(ui.quantity) OVER (PARTITION BY ui.usage_id, ui.material_id) AS pair_quantity,
      sum(ui.quantity * ui.unit_cost_at_usage) OVER (PARTITION BY ui.usage_id, ui.material_id) AS pair_cost,
      COALESCE(sum(ui.quantity) OVER (
        PARTITION BY ui.usage_id, ui.material_id
        ORDER BY ui.id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
      ), 0) AS before_quantity
    FROM public.material_usage_items ui
    JOIN pairs p ON p.usage_id = ui.usage_id
      AND p.material_id = ui.material_id
  ), allocated AS (
    SELECT r.*, LEAST(r.quantity,
      GREATEST(r.returned - r.before_quantity, 0)) AS returned_row,
      (r.pair_cost - r.returned * r.unit_cost) / NULLIF(r.pair_quantity - r.returned, 0) AS cost_left
    FROM rows r
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', id, 'quantity', quantity, 'returned_row', returned_row,
    'unit_cost', CASE WHEN cost_left >= 0 THEN round(cost_left, 2) ELSE unit_cost_at_usage END
  )), '[]')
  INTO v_alloc
  FROM allocated;

  v_expected := jsonb_array_length(v_alloc);
  DELETE FROM public.material_usage_items ui
  WHERE ui.id IN (
    SELECT x.id
    FROM jsonb_to_recordset(v_alloc) AS x(id uuid, quantity numeric, unit_cost numeric, returned_row numeric)
    WHERE x.returned_row >= x.quantity
  );
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  UPDATE public.material_usage_items ui
  SET quantity = ui.quantity - x.returned_row,
      unit_cost_at_usage = x.unit_cost
  FROM jsonb_to_recordset(v_alloc) AS x(id uuid, quantity numeric, unit_cost numeric, returned_row numeric)
  WHERE ui.id = x.id AND x.returned_row < x.quantity;
  GET DIAGNOSTICS v_reduced = ROW_COUNT;
  IF v_deleted + v_reduced <> v_expected THEN
    RAISE EXCEPTION 'Chưa trả lại được vật tư đã dùng: tài khoản chưa có quyền sửa phiếu xuất.'
      USING ERRCODE = '42501';
  END IF;

  -- Thu hồi ba cột trước khi xoá để trigger bảo vệ màn cũ không chặn luồng mới.
  UPDATE public.material_purchase_items pi
  SET used_usage_id = NULL, used_quantity = 0, used_added = 0
  WHERE pi.purchase_id = p_purchase_id;
  DELETE FROM public.material_purchase_items pi
  WHERE pi.purchase_id = p_purchase_id;
  IF EXISTS (SELECT 1 FROM public.material_purchase_items pi WHERE pi.purchase_id = p_purchase_id) THEN
    RAISE EXCEPTION 'Chưa gỡ được món của phiếu nhập: tài khoản chưa có quyền sửa phiếu nhập.' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(sum((x.value ->> 'returned')::numeric), 0)
  INTO v_returned
  FROM jsonb_array_elements(v_calc) x(value);
  RETURN jsonb_build_object(
    'returned', v_returned,
    'pairs', v_calc,
    'usage_ids', to_jsonb(COALESCE(v_usage_ids, '{}')),
    'place_usage_id', v_place_usage_id
  );
END
$fn$;

-- Ghi các dòng của phiếu nhập sau khi clear đã trả phần cũ. Phần manual trong
-- p_clear được trừ trước, nên used_added chỉ là phần cộng thật của lần này.
CREATE OR REPLACE FUNCTION public.material_flow_store_lines_v1(
  p_purchase_id uuid,
  p_lines jsonb,
  p_clear jsonb DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
DECLARE
  v_purchase record;
  v_place_usage_id uuid;
BEGIN
  SELECT mp.organization_id, mp.purchase_date, ie.code AS voucher_code, ie.building_id, ie.room_id
  INTO v_purchase
  FROM public.material_purchases mp
  JOIN public.income_expenses ie ON ie.id = mp.income_expense_id
  WHERE mp.id = p_purchase_id;

  v_place_usage_id := public.material_flow_uuid_v1(
    p_clear -> 'place_usage_id', 'Mã phiếu xuất tại phòng'
  );

  INSERT INTO public.material_usages (organization_id, job_id, usage_date)
  SELECT j.organization_id, j.id, COALESCE((j.completion_time AT TIME ZONE 'Asia/Ho_Chi_Minh')::date, v_purchase.purchase_date)
  FROM public.jobs j
  WHERE j.id IN (SELECT l.job_id FROM public.material_flow_lines_v1(v_purchase.organization_id, p_lines) l)
    AND NOT EXISTS (SELECT 1 FROM public.material_usages u WHERE u.job_id = j.id);

  IF EXISTS (
    SELECT 1
    FROM public.material_flow_lines_v1(v_purchase.organization_id, p_lines) l
    WHERE l.target = 'PLACE'
  ) THEN
    IF v_place_usage_id IS NULL THEN
      INSERT INTO public.material_usages (
        organization_id, usage_date, building_id, room_id, notes
      )
      VALUES (
        v_purchase.organization_id, v_purchase.purchase_date,
        v_purchase.building_id, v_purchase.room_id,
        'Dùng ngay theo phiếu chi '
          || COALESCE(v_purchase.voucher_code, '(không mã)')
      )
      RETURNING id INTO v_place_usage_id;
    ELSE
      UPDATE public.material_usages
      SET usage_date = v_purchase.purchase_date,
        building_id = v_purchase.building_id,
        room_id = v_purchase.room_id,
        notes = 'Dùng ngay theo phiếu chi '
          || COALESCE(v_purchase.voucher_code, '(không mã)')
      WHERE id = v_place_usage_id;
    END IF;
  END IF;

  WITH lines AS MATERIALIZED (
    SELECT l.*, CASE l.target WHEN 'JOB' THEN u.id WHEN 'PLACE' THEN v_place_usage_id END AS usage_id
    FROM public.material_flow_lines_v1(v_purchase.organization_id, p_lines) l
    LEFT JOIN public.material_usages u ON u.job_id = l.job_id
  ), recorded AS (
    SELECT ui.usage_id, ui.material_id, sum(ui.quantity) AS quantity
    FROM public.material_usage_items ui
    WHERE ui.usage_id IN (SELECT l.usage_id FROM lines l)
    GROUP BY ui.usage_id, ui.material_id
  ), received AS (
    SELECT pi.used_usage_id AS usage_id, pi.material_id, sum(pi.used_quantity) AS quantity
    FROM public.material_purchase_items pi
    WHERE pi.used_usage_id IN (SELECT l.usage_id FROM lines l)
      AND pi.purchase_id <> p_purchase_id
    GROUP BY pi.used_usage_id, pi.material_id
  ), cleared AS (
    SELECT x.usage_id, x.material_id, x.manual
    FROM jsonb_to_recordset(COALESCE(p_clear -> 'pairs', '[]')) AS x(
      usage_id uuid, material_id uuid, returned numeric,
      manual numeric, unit_cost numeric
    )
  ), needed AS (
    SELECT l.*,
      COALESCE(cl.manual,
        GREATEST(COALESCE(rec.quantity, 0) - COALESCE(got.quantity, 0), 0)
      ) AS by_hand,
      sum(l.use_quantity) OVER (PARTITION BY l.usage_id, l.material_id ORDER BY l.line_no) AS needed_so_far
    FROM lines l
    LEFT JOIN recorded rec ON rec.usage_id = l.usage_id AND rec.material_id = l.material_id
    LEFT JOIN received got ON got.usage_id = l.usage_id AND got.material_id = l.material_id
    LEFT JOIN cleared cl ON cl.usage_id = l.usage_id AND cl.material_id = l.material_id
  )
  INSERT INTO public.material_purchase_items (
    organization_id, purchase_id, line_no, material_id, quantity, unit_price, paid_amount, source_text,
    used_usage_id, used_quantity, used_added, used_unit_cost
  )
  SELECT v_purchase.organization_id, p_purchase_id, n.line_no, n.material_id, n.quantity, round(n.line_total / n.quantity, 2),
    n.line_total, left(n.source_text, 500), n.usage_id, COALESCE(n.use_quantity, 0),
    COALESCE(LEAST(n.use_quantity, GREATEST(n.needed_so_far - n.by_hand, 0)), 0),
    round(sum(n.line_total) OVER (PARTITION BY n.material_id) / sum(n.quantity) OVER (PARTITION BY n.material_id), 2)
  FROM needed n;

  WITH uses AS (
    SELECT pi.used_usage_id AS usage_id, pi.material_id, sum(pi.used_added) AS added,
      max(pi.used_unit_cost) AS unit_cost
    FROM public.material_purchase_items pi
    WHERE pi.purchase_id = p_purchase_id
      AND pi.used_usage_id IS NOT NULL
    GROUP BY pi.used_usage_id, pi.material_id
  ), first_lines AS (
    SELECT DISTINCT ON (ui.usage_id, ui.material_id) ui.id, uses.added, uses.unit_cost
    FROM uses
    JOIN public.material_usage_items ui
      ON ui.usage_id = uses.usage_id
      AND ui.material_id = uses.material_id
    ORDER BY ui.usage_id, ui.material_id, ui.id
  ), merged AS (
    UPDATE public.material_usage_items ui
    SET quantity = ui.quantity + f.added,
      unit_cost_at_usage = CASE
        WHEN ui.unit_cost_at_usage = 0 THEN f.unit_cost
        WHEN f.added <= 0 THEN ui.unit_cost_at_usage
        ELSE round((ui.quantity * ui.unit_cost_at_usage
          + f.added * f.unit_cost) / (ui.quantity + f.added), 2)
      END
    FROM first_lines f
    WHERE ui.id = f.id
    RETURNING ui.usage_id, ui.material_id
  )
  -- Người chỉ có quyền thêm không sửa được dòng có sẵn (merged không có dòng đó) nên ghi thêm một dòng cùng món.
  INSERT INTO public.material_usage_items (organization_id, usage_id, material_id, quantity, unit_cost_at_usage)
  SELECT v_purchase.organization_id, uses.usage_id, uses.material_id, uses.added, uses.unit_cost
  FROM uses
  WHERE uses.added > 0
    AND NOT EXISTS (
      SELECT 1
      FROM merged
      WHERE merged.usage_id = uses.usage_id
        AND merged.material_id = uses.material_id
    );

  INSERT INTO public.material_aliases AS known (organization_id, alias_norm, alias_text, material_id, created_by)
  SELECT DISTINCT ON (t.norm) v_purchase.organization_id, t.norm, left(t.source_text, 200), t.material_id, auth.uid()
  FROM (
    SELECT pi.line_no, pi.source_text, pi.material_id, m.name AS material_name, public.hermes_name_fold_v1(pi.source_text) AS norm
    FROM public.material_purchase_items pi
    JOIN public.materials m ON m.id = pi.material_id
    WHERE pi.purchase_id = p_purchase_id
  ) t
  WHERE char_length(t.norm) BETWEEN 3 AND 160
    AND t.norm <> public.hermes_name_fold_v1(t.material_name)
  ORDER BY t.norm, t.line_no
  ON CONFLICT (organization_id, alias_norm) DO UPDATE
  SET alias_text = excluded.alias_text,
    material_id = excluded.material_id,
    hits = CASE WHEN known.material_id = excluded.material_id THEN known.hits + 1 ELSE 1 END,
    last_used_at = now();
END
$fn$;

-- Chép nguyên hàm đang chạy (20261126180450), chỉ thêm một khối sau khi ghi các dòng mới.
CREATE OR REPLACE FUNCTION public.save_job_material_usage_v1(p_job_id uuid, p_usage_date date, p_notes text, p_items jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE
 SECURITY INVOKER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_id      uuid;
  v_deleted uuid;
  v_removed boolean := false;
  v_header  jsonb;
  v_items   jsonb := '[]'::jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Chưa đăng nhập' USING ERRCODE = '42501';
  END IF;
  IF p_job_id IS NULL THEN
    RAISE EXCEPTION 'Thiếu mã công việc' USING ERRCODE = '22023';
  END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) > 500 THEN
    RAISE EXCEPTION 'Danh sách vật tư phải là mảng (tối đa 500 dòng)' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_items) e
              WHERE jsonb_typeof(e) <> 'object'
                 OR jsonb_typeof(e -> 'material_id') IS DISTINCT FROM 'string'
                 OR jsonb_typeof(e -> 'quantity') IS DISTINCT FROM 'number'
                 OR jsonb_typeof(e -> 'unit_cost_at_usage') IS DISTINCT FROM 'number') THEN
    RAISE EXCEPTION 'Mỗi dòng cần material_id (chuỗi), quantity và unit_cost_at_usage (số)' USING ERRCODE = '22023';
  END IF;

  -- Khoá tư vấn theo công việc TRƯỚC khi tra phiếu: hai lần lưu đầu tiên cùng lúc không cùng tạo phiếu (lần sau thấy phiếu
  -- lần trước vừa tạo và đi nhánh sửa). Không khoá dòng công việc (sẽ đòi quyền sửa công việc).
  PERFORM pg_advisory_xact_lock(hashtextextended('save_job_material_usage_v1:' || p_job_id::text, 0));

  SELECT u.id INTO v_id FROM public.material_usages u WHERE u.job_id = p_job_id;

  IF v_id IS NOT NULL THEN
    -- Luồng hôm nay vốn UPDATE đầu phiếu: FOR UPDATE đòi đúng quyền đó (xem + sửa vật tư).
    PERFORM 1 FROM public.material_usages WHERE id = v_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Không sửa được phiếu xuất của công việc này: tài khoản chưa có quyền sửa, hoặc phiếu vừa bị xoá. Tải lại để kiểm tra.' USING ERRCODE = 'P0002';
    END IF;
    UPDATE public.material_usages SET usage_date = p_usage_date, notes = p_notes WHERE id = v_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Không sửa được phiếu xuất của công việc này: tài khoản chưa có quyền sửa, hoặc phiếu vừa bị xoá. Tải lại để kiểm tra.' USING ERRCODE = 'P0002';
    END IF;
    DELETE FROM public.material_usage_items WHERE usage_id = v_id;
    IF EXISTS (SELECT 1 FROM public.material_usage_items WHERE usage_id = v_id) THEN
      RAISE EXCEPTION 'Chưa gỡ được vật tư cũ của công việc: tài khoản chưa có quyền xoá dòng. Chưa lưu thay đổi nào.' USING ERRCODE = '42501';
    END IF;
    IF jsonb_array_length(p_items) = 0 THEN
      DELETE FROM public.material_usages WHERE id = v_id RETURNING id INTO v_deleted;
      v_removed := v_deleted IS NOT NULL;
    END IF;
  ELSIF jsonb_array_length(p_items) = 0 THEN
    RETURN jsonb_build_object('usage_id', NULL, 'usage', NULL, 'removed', false, 'items', '[]'::jsonb);
  ELSE
    INSERT INTO public.material_usages (job_id, usage_date, notes)
    VALUES (p_job_id, p_usage_date, p_notes)
    RETURNING id INTO v_id;
  END IF;

  IF jsonb_array_length(p_items) > 0 THEN
    WITH ins AS (
      INSERT INTO public.material_usage_items (usage_id, material_id, quantity, unit_cost_at_usage)
      SELECT v_id, (t.e ->> 'material_id')::uuid, (t.e ->> 'quantity')::numeric, (t.e ->> 'unit_cost_at_usage')::numeric
        FROM jsonb_array_elements(p_items) WITH ORDINALITY AS t(e, n)
       ORDER BY t.n
      RETURNING id, usage_id, material_id, quantity, unit_cost_at_usage
    )
    SELECT coalesce(jsonb_agg(jsonb_build_object('id', ins.id, 'usage_id', ins.usage_id, 'material_id', ins.material_id,
                                                 'quantity', ins.quantity, 'unit_cost_at_usage', ins.unit_cost_at_usage)
                              ORDER BY ins.material_id, ins.id), '[]'::jsonb)
      INTO v_items FROM ins;
  END IF;

  -- Phần thêm: người dùng hạ số ở phiếu xuất thì phần dùng ngay của các phiếu nhập nối vào đây hạ theo, phiếu cũ trước.
  -- Nhờ vậy gỡ hay sửa một phiếu nhập về sau chỉ trả lại đúng phần nó còn giữ, với đúng giá đang ghi ở phiếu xuất.
  IF NOT v_removed THEN
    WITH linked AS (
      SELECT pi.id, pi.used_quantity, COALESCE(rec.unit_cost, pi.used_unit_cost) AS unit_cost,
        GREATEST(COALESCE(rec.quantity, 0) - COALESCE(sum(pi.used_quantity) OVER (
          PARTITION BY pi.material_id ORDER BY mp.created_at DESC, mp.id DESC, pi.line_no, pi.id
          ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0), 0) AS con
      FROM public.material_purchase_items pi
      JOIN public.material_purchases mp ON mp.id = pi.purchase_id
      LEFT JOIN (
        SELECT ui.material_id, sum(ui.quantity) AS quantity,
          round(sum(ui.quantity * ui.unit_cost_at_usage) / sum(ui.quantity), 2) AS unit_cost
        FROM public.material_usage_items ui WHERE ui.usage_id = v_id GROUP BY ui.material_id
      ) rec ON rec.material_id = pi.material_id
      WHERE pi.used_usage_id = v_id
    )
    UPDATE public.material_purchase_items pi
    SET used_quantity = LEAST(l.used_quantity, l.con),
      used_added = GREATEST(pi.used_added - GREATEST(l.used_quantity - l.con, 0), 0),
      used_unit_cost = l.unit_cost
    FROM linked l
    WHERE pi.id = l.id;
  END IF;

  IF NOT v_removed THEN
    SELECT jsonb_build_object('id', u.id, 'job_id', u.job_id, 'code', u.code, 'usage_date', u.usage_date, 'notes', u.notes,
                              'organization_id', u.organization_id)
      INTO v_header FROM public.material_usages u WHERE u.id = v_id;
  END IF;
  RETURN jsonb_build_object('usage_id', v_id, 'usage', v_header, 'removed', v_removed, 'items', v_items);
END;
$function$;

-- Xoá câu trả lời «bỏ qua», «chờ hàng về» của một phiếu chi và của các việc vừa có vật tư. Giữ bản đọc AI.
CREATE OR REPLACE FUNCTION public.material_flow_answered_v1(p_voucher_id uuid, p_job_ids uuid[])
RETURNS void
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
  UPDATE public.material_flow_reviews
  SET state = NULL,
    note = NULL,
    expected_on = NULL,
    draft = NULL,
    decided_by = NULL,
    decided_at = NULL
  WHERE income_expense_id = p_voucher_id
    OR job_id = ANY (p_job_ids)
$fn$;

-- Kết quả của một lượt nhập, dựng từ các dòng đã lưu nên lượt bấm lại trả y như lượt đầu.
CREATE OR REPLACE FUNCTION public.material_flow_receive_result_v1(
  p_purchase_id uuid,
  p_replayed boolean,
  p_replaced boolean,
  p_created jsonb
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
  WITH lines AS (
    SELECT pi.*
    FROM public.material_purchase_items pi
    WHERE pi.purchase_id = p_purchase_id
  ), used AS (
    SELECT l.used_usage_id AS usage_id, u.job_id, l.material_id, min(l.line_no) AS line_no,
      sum(l.used_quantity) AS quantity, sum(l.used_added) AS added
    FROM lines l
    JOIN public.material_usages u ON u.id = l.used_usage_id
    GROUP BY l.used_usage_id, u.job_id, l.material_id
  )
  SELECT jsonb_build_object(
    'voucher_id', mp.income_expense_id,
    'purchase_id', mp.id,
    'purchase_code', mp.code,
    'replayed', p_replayed,
    'replaced', p_replaced,
    'line_count', (SELECT count(*) FROM lines),
    'used', (
      SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'usage_id', x.usage_id,
        'job_id', x.job_id,
        'material_id', x.material_id,
        'quantity', x.quantity,
        'added', x.added
      ) ORDER BY x.line_no), '[]')
      FROM used x
    ),
    'created_materials', p_created
  )
  FROM public.material_purchases mp
  WHERE mp.id = p_purchase_id
$fn$;

-- Nhập kho từ một phiếu chi, kèm phần dùng ngay. Gửi lại cùng request_id thì trả kết quả cũ, không ghi thêm.
-- Có expected_purchase_id thì thay các dòng của phiếu nhập đó.
CREATE OR REPLACE FUNCTION public.material_receive_voucher_v1(p jsonb)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
DECLARE
  v_voucher_id uuid;
  v_request_id uuid;
  v_expected_id uuid;
  v_organization_id uuid;
  v_voucher record;
  v_purchase record;
  v_purchase_id uuid;
  v_purchase_date date;
  v_outside numeric;
  v_lines_total numeric;
  v_has_place boolean;
  v_job_ids uuid[];
  v_created jsonb;
  v_clear jsonb;
BEGIN
  PERFORM public.material_flow_require_v1(ARRAY['create', 'edit'], 'Tài khoản chưa có quyền nhập kho vật tư.');
  v_voucher_id := public.material_flow_uuid_v1(p -> 'voucher_id', 'Mã phiếu chi');
  v_request_id := public.material_flow_uuid_v1(p -> 'request_id', 'Mã lượt bấm');
  v_expected_id := public.material_flow_uuid_v1(p -> 'expected_purchase_id', 'Mã phiếu nhập');
  IF v_voucher_id IS NULL OR v_request_id IS NULL THEN
    RAISE EXCEPTION 'Thiếu mã phiếu chi hoặc mã lượt bấm. Tải lại trang rồi thử lại.' USING ERRCODE = '22023';
  END IF;

  SELECT organization_id INTO v_organization_id
  FROM public.income_expenses
  WHERE id = v_voucher_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Không tìm thấy phiếu chi này, hoặc tài khoản không được xem.'
      USING ERRCODE = 'P0002';
  END IF;
  PERFORM public.material_flow_lock_v1(
    'material_flow_write_v1', ARRAY[v_organization_id]
  );
  SELECT ie.organization_id, ie.type, ie.total_amount,
    ie.approval_status = 'CANCELLED' OR ie.deleted_at IS NOT NULL AS is_cancelled,
    COALESCE(b.is_virtual, false) AS is_shared_store
  INTO v_voucher
  FROM public.income_expenses ie
  LEFT JOIN public.buildings b ON b.id = ie.building_id
  WHERE ie.id = v_voucher_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Không tìm thấy phiếu chi này, hoặc tài khoản không được xem.' USING ERRCODE = 'P0002';
  END IF;
  SELECT mp.id, mp.code, mp.request_id
  INTO v_purchase
  FROM public.material_purchases mp
  WHERE mp.income_expense_id = v_voucher_id;
  -- Xét trước mọi phép so tiền: bấm lại sau khi mất mạng phải nhận đúng kết quả cũ, dù phiếu chi vừa đổi.
  IF v_purchase.request_id = v_request_id THEN
    RETURN public.material_flow_receive_result_v1(v_purchase.id, true, false, '[]');
  END IF;

  IF v_voucher.type <> 'EXPENSE' THEN
    RAISE EXCEPTION 'Đây không phải phiếu chi nên không nhập kho được.' USING ERRCODE = '22023';
  END IF;
  IF v_voucher.is_cancelled THEN
    RAISE EXCEPTION 'Phiếu chi này đã huỷ nên không nhập kho được.' USING ERRCODE = '22023';
  END IF;
  IF v_purchase.id IS NULL AND v_expected_id IS NOT NULL THEN
    RAISE EXCEPTION 'Phiếu nhập của phiếu chi này không còn. Tải lại rồi thử lại.' USING ERRCODE = 'P0002';
  ELSIF v_purchase.id IS NOT NULL AND v_expected_id IS NULL THEN
    RAISE EXCEPTION 'Phiếu chi này đã nhập kho (mã %).', v_purchase.code USING ERRCODE = '23505';
  ELSIF v_purchase.id <> v_expected_id THEN
    RAISE EXCEPTION 'Phiếu nhập của phiếu chi này vừa đổi. Tải lại rồi thử lại.' USING ERRCODE = '23505';
  END IF;
  IF v_purchase.id IS NULL THEN
    PERFORM public.material_flow_require_v1(ARRAY['create'], 'Tài khoản chưa có quyền nhập kho vật tư.');
  ELSE
    PERFORM public.material_flow_require_v1(ARRAY['edit'], 'Phiếu chi này đã nhập kho. Tài khoản chưa có quyền sửa phiếu nhập.');
  END IF;
  IF to_jsonb(v_voucher.total_amount) IS DISTINCT FROM p -> 'expected_total' THEN
    RAISE EXCEPTION 'Số tiền phiếu chi vừa đổi. Tải lại rồi kiểm tra.' USING ERRCODE = '22023';
  END IF;

  v_purchase_date := public.material_flow_date_v1(p -> 'purchase_date', 'Chọn ngày mua hợp lệ.');
  IF v_purchase_date IS NULL THEN
    RAISE EXCEPTION 'Chọn ngày mua hợp lệ.' USING ERRCODE = '22023';
  END IF;
  v_outside := public.material_flow_number_v1(p -> 'outside_amount');
  IF v_outside IS NULL OR v_outside < 0 THEN
    RAISE EXCEPTION 'Tiền ngoài kho phải là số từ 0 trở lên.' USING ERRCODE = '22023';
  END IF;
  SELECT sum(l.line_total), COALESCE(bool_or(l.target = 'PLACE'), false), COALESCE(array_agg(DISTINCT l.job_id), '{}')
  INTO v_lines_total, v_has_place, v_job_ids
  FROM public.material_flow_lines_v1(v_voucher.organization_id, p -> 'lines') l;
  v_job_ids := array_remove(v_job_ids, NULL);
  IF v_lines_total + v_outside <> v_voucher.total_amount THEN
    RAISE EXCEPTION 'Tổng tiền các món và tiền ngoài kho lệch % đồng so với phiếu chi.',
      replace(to_char(abs(v_voucher.total_amount - v_lines_total - v_outside), 'FM999,999,999,999,990'), ',', '.')
      USING ERRCODE = '22023';
  END IF;
  IF v_has_place AND v_voucher.is_shared_store THEN
    RAISE EXCEPTION 'Phiếu này mua cho kho chung nên không ghi dùng tại phòng được.' USING ERRCODE = '22023';
  END IF;
  IF cardinality(v_job_ids) <> (
    SELECT count(*)
    FROM public.jobs j
    WHERE j.id = ANY (v_job_ids)
      AND j.organization_id = v_voucher.organization_id
      AND j.status <> 'CANCELLED'
  ) THEN
    RAISE EXCEPTION 'Công việc đã chọn không còn, đã huỷ, hoặc tài khoản không được xem.' USING ERRCODE = 'P0002';
  END IF;

  -- Khoá một lần cả việc mới nhận lẫn việc bản cũ đang cấp vật tư.
  PERFORM public.material_flow_lock_v1('save_job_material_usage_v1', v_job_ids || ARRAY(
    SELECT u.job_id
    FROM public.material_purchase_items pi
    JOIN public.material_usages u ON u.id = pi.used_usage_id
    WHERE pi.purchase_id = v_purchase.id
  ));
  v_created := public.material_flow_create_materials_v1(v_voucher.organization_id, p -> 'lines');
  IF v_purchase.id IS NULL THEN
    INSERT INTO public.material_purchases (
      organization_id, income_expense_id, purchase_date, vendor_name, notes, outside_amount, voucher_total, request_id
    )
    VALUES (
      v_voucher.organization_id, v_voucher_id, v_purchase_date, NULLIF(btrim(p ->> 'vendor_name'), ''),
      NULLIF(btrim(p ->> 'notes'), ''), v_outside, v_voucher.total_amount, v_request_id
    )
    RETURNING id INTO v_purchase_id;
  ELSE
    v_clear := public.material_flow_clear_receipt_v1(
      v_purchase.id, p -> 'lines'
    );
    UPDATE public.material_purchases
    SET purchase_date = v_purchase_date,
      vendor_name = NULLIF(btrim(p ->> 'vendor_name'), ''),
      notes = NULLIF(btrim(p ->> 'notes'), ''),
      outside_amount = v_outside,
      voucher_total = v_voucher.total_amount,
      request_id = v_request_id
    WHERE id = v_purchase.id
    RETURNING id INTO v_purchase_id;
  END IF;
  IF v_clear IS NULL THEN
    v_clear := '{}'::jsonb;
  END IF;
  PERFORM public.material_flow_store_lines_v1(
    v_purchase_id, p -> 'lines', v_clear
  );
  DELETE FROM public.material_usages u
  WHERE u.id IN (
    SELECT x.value::uuid
    FROM jsonb_array_elements_text(
      COALESCE(v_clear -> 'usage_ids', '[]'::jsonb)
    ) x(value)
  )
    AND NOT EXISTS (
      SELECT 1 FROM public.material_usage_items ui
      WHERE ui.usage_id = u.id
    );
  PERFORM public.material_flow_answered_v1(v_voucher_id, v_job_ids);
  RETURN public.material_flow_receive_result_v1(v_purchase_id, false, v_purchase.id IS NOT NULL, v_created);
END
$fn$;

-- Gỡ một phiếu chi khỏi kho: trả lại phần đã dùng rồi xoá phiếu nhập. Chạy được cả khi phiếu chi đã huỷ hoặc đã xoá.
CREATE OR REPLACE FUNCTION public.material_unreceive_voucher_v1(p_voucher_id uuid, p_purchase_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
DECLARE
  v_organization_id uuid;
  v_clear jsonb;
BEGIN
  PERFORM public.material_flow_require_v1(ARRAY['delete'], 'Tài khoản chưa có quyền gỡ phiếu nhập khỏi kho.');
  SELECT mp.organization_id
  INTO v_organization_id
  FROM public.material_purchases mp
  WHERE mp.id = p_purchase_id
    AND mp.income_expense_id = p_voucher_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Phiếu nhập này không còn. Tải lại rồi thử lại.'
      USING ERRCODE = 'P0002';
  END IF;
  PERFORM public.material_flow_lock_v1(
    'material_flow_write_v1', ARRAY[v_organization_id]
  );
  IF NOT EXISTS (
    SELECT 1
    FROM public.material_purchases mp
    WHERE mp.id = p_purchase_id
      AND mp.income_expense_id = p_voucher_id
  ) THEN
    RAISE EXCEPTION 'Phiếu nhập này không còn. Tải lại rồi thử lại.' USING ERRCODE = 'P0002';
  END IF;
  v_clear := public.material_flow_clear_receipt_v1(p_purchase_id, NULL);
  DELETE FROM public.material_usages u
  WHERE u.id IN (
    SELECT x.value::uuid
    FROM jsonb_array_elements_text(
      COALESCE(v_clear -> 'usage_ids', '[]'::jsonb)
    ) x(value)
  )
    AND NOT EXISTS (
      SELECT 1 FROM public.material_usage_items ui
      WHERE ui.usage_id = u.id
    );
  DELETE FROM public.material_purchases mp
  WHERE mp.id = p_purchase_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Chưa xoá được phiếu nhập: tài khoản chưa có quyền xoá.' USING ERRCODE = '42501';
  END IF;
  RETURN jsonb_build_object(
    'voucher_id', p_voucher_id,
    'purchase_id', p_purchase_id,
    'usage_removed', (v_clear ->> 'returned')::numeric
  );
END
$fn$;

-- Bộ vật tư mà màn hình đang thấy ở việc, gộp theo món để so với bộ đang ghi. NULL là màn hình cũ, không gửi kèm.
CREATE OR REPLACE FUNCTION public.material_flow_expected_used_v1(p jsonb)
RETURNS jsonb
LANGUAGE plpgsql
IMMUTABLE
SECURITY INVOKER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
BEGIN
  IF NOT (p ? 'expected_used') THEN
    RETURN NULL;
  END IF;
  IF jsonb_typeof(p -> 'expected_used') IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Vật tư đang ghi phải là một danh sách. Tải lại rồi thử lại.'
      USING ERRCODE = '22023';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM jsonb_array_elements(p -> 'expected_used') x(value)
    WHERE public.material_flow_uuid_v1(x.value -> 'material_id', 'Mã vật tư') IS NULL
      OR public.material_flow_number_v1(x.value -> 'quantity') IS NULL
      OR public.material_flow_number_v1(x.value -> 'quantity') <= 0
  ) THEN
    RAISE EXCEPTION 'Vật tư đang ghi không đúng. Tải lại rồi thử lại.'
      USING ERRCODE = '22023';
  END IF;
  RETURN (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'material_id', x.material_id, 'quantity', x.quantity
    ) ORDER BY x.material_id), '[]')
    FROM (
      SELECT (x.value ->> 'material_id')::uuid AS material_id,
        sum((x.value ->> 'quantity')::numeric) AS quantity
      FROM jsonb_array_elements(p -> 'expected_used') x(value)
      GROUP BY (x.value ->> 'material_id')::uuid
    ) x
  );
END
$fn$;

-- Trả lời một việc đã dùng món gì, có thể kèm nhập kho các phiếu chi mua cho việc đó, trong cùng một lượt.
-- lines là bộ đầy đủ của việc; món vừa nhập mà màn hình chưa có mã (mới tạo) thì tự thêm vào bộ.
CREATE OR REPLACE FUNCTION public.material_job_answer_v1(p jsonb)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
DECLARE
  v_receive jsonb := CASE WHEN jsonb_typeof(p -> 'receive') = 'array' THEN p -> 'receive' ELSE '[]' END;
  v_lines jsonb := CASE WHEN jsonb_typeof(p -> 'lines') = 'array' THEN p -> 'lines' ELSE '[]' END;
  v_job_id uuid;
  v_organization_id uuid;
  v_job record;
  v_usage record;
  v_item jsonb;
  v_received jsonb := '[]';
  v_wanted jsonb;
  v_current jsonb;
  v_before jsonb;
  v_expected_used jsonb;
BEGIN
  PERFORM public.material_flow_require_v1(ARRAY['create', 'edit'], 'Tài khoản chưa có quyền ghi vật tư cho công việc.');
  v_job_id := public.material_flow_uuid_v1(p -> 'job_id', 'Mã công việc');
  IF jsonb_array_length(v_receive) > 10 THEN
    RAISE EXCEPTION 'Mỗi lượt nhập kèm tối đa 10 phiếu chi.' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM (
      SELECT public.material_flow_uuid_v1(x.value -> 'voucher_id', 'Mã phiếu chi') AS id
      FROM jsonb_array_elements(v_receive) x(value)
    ) ids
    GROUP BY ids.id
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'Một phiếu chi được gửi hai lần. Tải lại rồi thử lại.'
      USING ERRCODE = '22023';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM jsonb_array_elements(v_lines) x(value)
    WHERE public.material_flow_uuid_v1(x.value -> 'material_id', 'Mã vật tư') IS NULL
      OR public.material_flow_number_v1(x.value -> 'quantity') IS NULL
      OR public.material_flow_number_v1(x.value -> 'quantity') NOT BETWEEN 0.01 AND 999999
      OR public.material_flow_number_v1(x.value -> 'quantity') <> round(public.material_flow_number_v1(x.value -> 'quantity'), 2)
  ) THEN
    RAISE EXCEPTION 'Số lượng mỗi món đã dùng phải lớn hơn 0 và có tối đa 2 số lẻ.' USING ERRCODE = '22023';
  END IF;
  IF jsonb_path_exists(
    v_receive, '$[*].lines[*].use ? (@.target == "JOB" && @.job_id != $job)', jsonb_build_object('job', v_job_id)
  ) THEN
    RAISE EXCEPTION 'Phiếu chi đi kèm đang ghi dùng cho công việc khác. Tải lại rồi thử lại.' USING ERRCODE = '22023';
  END IF;

  v_expected_used := public.material_flow_expected_used_v1(p);

  SELECT j.organization_id INTO v_organization_id
  FROM public.jobs j
  WHERE j.id = v_job_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Công việc đã chọn không còn, đã huỷ, hoặc tài khoản không được xem.'
      USING ERRCODE = 'P0002';
  END IF;
  PERFORM public.material_flow_lock_v1(
    'material_flow_write_v1', ARRAY[v_organization_id]
  );
  PERFORM public.material_flow_lock_v1('save_job_material_usage_v1', ARRAY[v_job_id]);
  SELECT j.organization_id,
    (COALESCE(j.completion_time, now()) AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS used_on
  INTO v_job
  FROM public.jobs j
  WHERE j.id = v_job_id
    AND j.status <> 'CANCELLED';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Công việc đã chọn không còn, đã huỷ, hoặc tài khoản không được xem.' USING ERRCODE = 'P0002';
  END IF;

  -- Đọc trước khi nhập phiếu: nhập phiếu cũng ghi thêm vào việc này.
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'material_id', x.material_id, 'quantity', x.quantity
  ) ORDER BY x.material_id), '[]')
  INTO v_before
  FROM (
    SELECT ui.material_id, sum(ui.quantity) AS quantity
    FROM public.material_usage_items ui
    JOIN public.material_usages u ON u.id = ui.usage_id
    WHERE u.job_id = v_job_id
    GROUP BY ui.material_id
  ) x;
  FOR v_item IN SELECT x.value FROM jsonb_array_elements(v_receive) x(value)
  LOOP
    v_received := v_received || jsonb_build_array(public.material_receive_voucher_v1(v_item));
  END LOOP;

  WITH asked AS (
    SELECT (x.value ->> 'material_id')::uuid AS material_id, sum((x.value ->> 'quantity')::numeric) AS quantity
    FROM jsonb_array_elements(v_lines) x(value)
    GROUP BY 1
  ), just_received AS (
    SELECT (x.value ->> 'material_id')::uuid AS material_id, sum((x.value ->> 'quantity')::numeric) AS quantity
    FROM jsonb_path_query(v_received, '$[*].used[*]') x(value)
    WHERE x.value ->> 'job_id' = v_job_id::text
    GROUP BY 1
  ), wanted AS (
    SELECT asked.material_id, asked.quantity FROM asked
    UNION ALL
    SELECT r.material_id, r.quantity
    FROM just_received r
    WHERE NOT EXISTS (SELECT 1 FROM asked WHERE asked.material_id = r.material_id)
  )
  SELECT jsonb_agg(jsonb_build_object('material_id', w.material_id, 'quantity', w.quantity) ORDER BY w.material_id)
  INTO v_wanted
  FROM wanted w;
  IF v_wanted IS NULL THEN
    RAISE EXCEPTION 'Chọn món đã dùng, hoặc bấm «Không dùng vật tư».' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(v_wanted) <> (
    SELECT count(*)
    FROM jsonb_array_elements(v_wanted) x(value)
    JOIN public.materials m ON m.id = (x.value ->> 'material_id')::uuid
    WHERE m.organization_id = v_job.organization_id
      AND m.deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Một món đã chọn không còn trong danh mục. Tải lại rồi chọn lại.' USING ERRCODE = 'P0002';
  END IF;

  SELECT u.id, u.usage_date, u.notes
  INTO v_usage
  FROM public.material_usages u
  WHERE u.job_id = v_job_id;
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'material_id', x.material_id, 'quantity', x.quantity
  ) ORDER BY x.material_id), '[]')
  INTO v_current
  FROM (
    SELECT ui.material_id, sum(ui.quantity) AS quantity
    FROM public.material_usage_items ui
    WHERE ui.usage_id = v_usage.id
    GROUP BY ui.material_id
  ) x;
  IF v_expected_used IS NOT NULL
    AND v_before IS DISTINCT FROM v_expected_used
    AND v_before IS DISTINCT FROM v_wanted THEN
    RAISE EXCEPTION 'Vật tư của công việc vừa được người khác ghi. Tải lại rồi thử lại.'
      USING ERRCODE = '23505';
  END IF;
  -- Phiếu xuất đã đúng bộ này thì thôi: người chỉ có quyền thêm vẫn nhập kho và trả lời việc trong một chạm.
  IF v_current IS DISTINCT FROM v_wanted THEN
    PERFORM public.save_job_material_usage_v1(v_job_id, COALESCE(v_usage.usage_date, v_job.used_on), v_usage.notes, (
      SELECT jsonb_agg(x.value || jsonb_build_object(
        'unit_cost_at_usage', CASE
          WHEN COALESCE(old_qty.unit_cost, 0) = 0 -- chưa ghi, hoặc ghi lúc kho chưa có giá
            THEN COALESCE(m.avg_unit_cost, 0)
          WHEN (x.value ->> 'quantity')::numeric <= old_qty.quantity
            THEN old_qty.unit_cost
          ELSE round((old_qty.quantity * old_qty.unit_cost
            + ((x.value ->> 'quantity')::numeric - old_qty.quantity)
              * COALESCE(NULLIF(m.avg_unit_cost, 0), old_qty.unit_cost))
            / (x.value ->> 'quantity')::numeric, 2)
        END
      ))
      FROM jsonb_array_elements(v_wanted) x(value)
      JOIN public.materials m ON m.id = (x.value ->> 'material_id')::uuid
      LEFT JOIN LATERAL (
        SELECT sum(ui.quantity) AS quantity,
          round(sum(ui.quantity * ui.unit_cost_at_usage)
            / NULLIF(sum(ui.quantity), 0), 2) AS unit_cost
        FROM public.material_usage_items ui
        WHERE ui.usage_id = v_usage.id
          AND ui.material_id = m.id
      ) old_qty ON true
    ));
  END IF;
  PERFORM public.material_flow_answered_v1(NULL, ARRAY[v_job_id]);

  RETURN (
    SELECT jsonb_build_object('job_id', v_job_id, 'usage_id', x.usage_id, 'received', v_received,
      'lines', jsonb_agg(jsonb_build_object(
        'material_id', x.material_id,
        'quantity', x.quantity,
        'unit_cost_at_usage', x.unit_cost
      ) ORDER BY x.material_id))
    FROM (
      SELECT u.id AS usage_id, ui.material_id, sum(ui.quantity) AS quantity,
        round(sum(ui.quantity * ui.unit_cost_at_usage) / sum(ui.quantity), 2) AS unit_cost
      FROM public.material_usages u
      JOIN public.material_usage_items ui ON ui.usage_id = u.id
      WHERE u.job_id = v_job_id
      GROUP BY u.id, ui.material_id
    ) x
    GROUP BY x.usage_id
  );
END
$fn$;

-- Ghi câu trả lời «bỏ qua» hoặc «chờ hàng về»; state null là đưa lại vào danh sách cần ghi.
CREATE OR REPLACE FUNCTION public.material_flow_decide_v1(p jsonb)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
DECLARE
  v_state text := p ->> 'state';
  v_note text := NULLIF(btrim(left(p ->> 'note', 500)), '');
  v_draft jsonb := NULLIF(p -> 'draft', 'null');
  v_expected_on date;
  v_voucher_ids uuid[];
  v_job_ids uuid[];
  v_organization_id uuid;
  v_changed integer;
BEGIN
  PERFORM public.material_flow_require_v1(ARRAY['create', 'edit'], 'Tài khoản chưa có quyền trả lời phần kho vật tư.');
  v_voucher_ids := public.material_flow_uuids_v1(p -> 'voucher_ids', 'Mã phiếu chi');
  v_job_ids := public.material_flow_uuids_v1(p -> 'job_ids', 'Mã công việc');
  v_expected_on := public.material_flow_date_v1(p -> 'expected_on', 'Chọn ngày hẹn nhận hàng hợp lệ.');
  IF cardinality(v_voucher_ids || v_job_ids) NOT BETWEEN 1 AND 200
    OR (cardinality(v_voucher_ids) > 0 AND cardinality(v_job_ids) > 0) THEN
    RAISE EXCEPTION 'Mỗi lượt chọn từ 1 đến 200 phiếu chi, hoặc từ 1 đến 200 công việc.' USING ERRCODE = '22023';
  END IF;
  IF v_state NOT IN ('SKIP', 'WAITING') OR (v_state = 'WAITING' AND cardinality(v_job_ids) > 0) THEN
    RAISE EXCEPTION 'Câu trả lời này không dùng được ở đây. Tải lại trang rồi thử lại.' USING ERRCODE = '22023';
  END IF;
  IF v_draft IS NOT NULL AND (cardinality(v_voucher_ids) <> 1 OR octet_length(v_draft::text) > 40960) THEN
    RAISE EXCEPTION 'Bản nháp chỉ lưu cho một phiếu chi và không quá dài.' USING ERRCODE = '22023';
  END IF;

  IF cardinality(v_voucher_ids) > 0 THEN
    SELECT organization_id INTO v_organization_id
    FROM public.income_expenses
    WHERE id = v_voucher_ids[1];
  ELSE
    SELECT organization_id INTO v_organization_id
    FROM public.jobs
    WHERE id = v_job_ids[1];
  END IF;
  IF v_organization_id IS NULL THEN
    RAISE EXCEPTION 'Có phiếu chi hoặc công việc không còn, hoặc tài khoản không được xem.'
      USING ERRCODE = 'P0002';
  END IF;
  PERFORM public.material_flow_lock_v1(
    'material_flow_write_v1', ARRAY[v_organization_id]
  );

  IF cardinality(v_voucher_ids) > 0 THEN
    IF v_state IS NOT NULL AND EXISTS (
      SELECT 1
      FROM public.material_purchases mp
      WHERE mp.income_expense_id = ANY (v_voucher_ids)
    ) THEN
      RAISE EXCEPTION 'Có phiếu chi đã nhập kho nên không bỏ qua hay chờ hàng được. Tải lại rồi thử lại.' USING ERRCODE = '22023';
    END IF;
    INSERT INTO public.material_flow_reviews (
      organization_id, income_expense_id, state, note, expected_on, draft, decided_by, decided_at
    )
    SELECT ie.organization_id, ie.id, v_state, v_note, v_expected_on, v_draft, auth.uid(), now()
    FROM public.income_expenses ie
    WHERE ie.id = ANY (v_voucher_ids)
      AND ie.type = 'EXPENSE'
    ON CONFLICT (income_expense_id) WHERE income_expense_id IS NOT NULL DO UPDATE
    SET state = excluded.state,
      note = excluded.note,
      expected_on = excluded.expected_on,
      draft = excluded.draft,
      decided_by = excluded.decided_by,
      decided_at = excluded.decided_at;
  ELSE
    PERFORM public.material_flow_lock_v1('save_job_material_usage_v1', v_job_ids);
    IF v_state IS NOT NULL AND EXISTS (
      SELECT 1
      FROM public.material_usages u
      JOIN public.material_usage_items ui ON ui.usage_id = u.id
      WHERE u.job_id = ANY (v_job_ids)
    ) THEN
      RAISE EXCEPTION 'Có công việc đã ghi vật tư nên không bỏ qua được. Tải lại rồi thử lại.' USING ERRCODE = '22023';
    END IF;
    INSERT INTO public.material_flow_reviews (organization_id, job_id, state, note, decided_by, decided_at)
    SELECT j.organization_id, j.id, v_state, v_note, auth.uid(), now()
    FROM public.jobs j
    WHERE j.id = ANY (v_job_ids)
    ON CONFLICT (job_id) WHERE job_id IS NOT NULL DO UPDATE
    SET state = excluded.state,
      note = excluded.note,
      decided_by = excluded.decided_by,
      decided_at = excluded.decided_at;
  END IF;
  GET DIAGNOSTICS v_changed = ROW_COUNT;
  IF v_changed <> cardinality(v_voucher_ids || v_job_ids) THEN
    RAISE EXCEPTION 'Có phiếu chi hoặc công việc không còn, hoặc tài khoản không được xem.' USING ERRCODE = 'P0002';
  END IF;
  RETURN jsonb_build_object('changed', v_changed);
END
$fn$;

-- Lưu bản AI đọc phiếu chi để lần sau và người khác mở ra không phải đọc lại.
CREATE OR REPLACE FUNCTION public.material_ai_save_v1(p_voucher_id uuid, p_ai_key text, p_ai jsonb, p_model text)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
BEGIN
  PERFORM public.material_flow_require_v1(ARRAY['create', 'edit'], 'Tài khoản chưa có quyền lưu bản đọc AI.');
  IF jsonb_typeof(p_ai) IS DISTINCT FROM 'object' OR octet_length(p_ai::text) > 20480 THEN
    RAISE EXCEPTION 'Bản đọc AI không đúng khuôn hoặc quá dài.' USING ERRCODE = '22023';
  END IF;
  IF COALESCE(char_length(p_ai_key), 0) NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'Mã bản đọc AI không đúng. Tải lại trang rồi thử lại.' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.material_flow_reviews (organization_id, income_expense_id, ai, ai_key, ai_model, ai_at)
  SELECT ie.organization_id, ie.id, p_ai, p_ai_key, left(p_model, 120), now()
  FROM public.income_expenses ie
  WHERE ie.id = p_voucher_id
    AND ie.type = 'EXPENSE'
  ON CONFLICT (income_expense_id) WHERE income_expense_id IS NOT NULL DO UPDATE
  SET ai = excluded.ai,
    ai_key = excluded.ai_key,
    ai_model = excluded.ai_model,
    ai_at = excluded.ai_at;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Không tìm thấy phiếu chi này, hoặc tài khoản không được xem.' USING ERRCODE = 'P0002';
  END IF;
  RETURN jsonb_build_object('saved', true);
END
$fn$;

-- Lưu ngày bắt đầu theo dõi, các loại chi và loại việc được hỏi. Danh sách rỗng nghĩa là không theo dõi gì.
CREATE OR REPLACE FUNCTION public.material_flow_settings_save_v1(
  p_organization_id uuid,
  p_start_date date,
  p_voucher_type_ids uuid[],
  p_job_type_ids uuid[]
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
DECLARE
  v_voucher_type_ids uuid[] := ARRAY(SELECT DISTINCT x.id FROM unnest(p_voucher_type_ids) x(id) ORDER BY x.id);
  v_job_type_ids uuid[] := ARRAY(SELECT DISTINCT x.id FROM unnest(p_job_type_ids) x(id) ORDER BY x.id);
BEGIN
  PERFORM public.material_flow_require_v1(ARRAY['edit'], 'Tài khoản chưa có quyền đổi cài đặt kho vật tư.');
  IF NOT (SELECT public.is_super_admin()) AND p_organization_id <> ALL (public.my_org_ids()) THEN
    RAISE EXCEPTION 'Tài khoản không thuộc công ty này.' USING ERRCODE = '42501';
  END IF;
  -- Người không xem được danh mục thấy danh sách trống; cho lưu thì họ ghi đè thành không theo dõi gì.
  IF NOT (public.can_access_org_entity('categories', 'view') AND public.can_access_org_entity('task_types', 'view')) THEN
    RAISE EXCEPTION 'Tài khoản chưa xem được danh mục loại chi và loại việc nên chưa đổi được cài đặt này.' USING ERRCODE = '42501';
  END IF;
  IF p_start_date IS NULL OR p_start_date < DATE '2020-01-01' THEN
    RAISE EXCEPTION 'Chọn ngày bắt đầu theo dõi hợp lệ.' USING ERRCODE = '22023';
  END IF;
  IF cardinality(v_voucher_type_ids) > 200 OR cardinality(v_job_type_ids) > 200 THEN
    RAISE EXCEPTION 'Mỗi danh sách chọn tối đa 200 loại.' USING ERRCODE = '22023';
  END IF;
  IF cardinality(v_voucher_type_ids) <> (
    SELECT count(*)
    FROM public.income_expense_types t
    WHERE t.id = ANY (v_voucher_type_ids)
      AND t.organization_id = p_organization_id
      AND t.type = 'expense'
  ) OR cardinality(v_job_type_ids) <> (
    SELECT count(*)
    FROM public.job_types t
    WHERE t.id = ANY (v_job_type_ids)
      AND t.organization_id = p_organization_id
  ) THEN
    RAISE EXCEPTION 'Có loại chi hoặc loại việc không thuộc công ty này. Tải lại rồi chọn lại.' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.material_flow_settings (organization_id, start_date, voucher_type_ids, job_type_ids, updated_by)
  VALUES (p_organization_id, p_start_date, v_voucher_type_ids, v_job_type_ids, auth.uid())
  ON CONFLICT (organization_id) DO UPDATE
  SET start_date = excluded.start_date,
    voucher_type_ids = excluded.voucher_type_ids,
    job_type_ids = excluded.job_type_ids,
    updated_by = excluded.updated_by;
  RETURN public.material_flow_settings_v1(p_organization_id);
END
$fn$;

-- Màn «Phiếu nhập» cũ: phiếu lấy từ phiếu chi phải sửa ở bảng Nhập kho của phiếu chi, vì còn phần đã dùng cho công việc.
CREATE OR REPLACE FUNCTION public.replace_material_purchase_v1(p_purchase_id uuid, p_purchase_date date, p_supplier_id uuid, p_notes text, p_items jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE
 SECURITY INVOKER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_header jsonb;
  v_items  jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Chưa đăng nhập' USING ERRCODE = '42501';
  END IF;
  IF p_purchase_id IS NULL THEN
    RAISE EXCEPTION 'Thiếu mã phiếu nhập' USING ERRCODE = '22023';
  END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) > 500 THEN
    RAISE EXCEPTION 'Danh sách dòng phải là mảng (tối đa 500 dòng)' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_items) e
              WHERE jsonb_typeof(e) <> 'object'
                 OR jsonb_typeof(e -> 'material_id') IS DISTINCT FROM 'string'
                 OR jsonb_typeof(e -> 'quantity') IS DISTINCT FROM 'number'
                 OR jsonb_typeof(e -> 'unit_price') IS DISTINCT FROM 'number') THEN
    RAISE EXCEPTION 'Mỗi dòng cần material_id (chuỗi), quantity và unit_price (số)' USING ERRCODE = '22023';
  END IF;

  -- Luồng hôm nay vốn UPDATE đầu phiếu: FOR UPDATE đòi đúng quyền đó (xem + sửa vật tư). Khoá đầu phiếu cũng chặn lệnh
  -- chèn dòng song song vào phiếu này (khoá ngoại cần khoá chia sẻ trên đầu phiếu) tới khi giao dịch này xong.
  PERFORM 1 FROM public.material_purchases WHERE id = p_purchase_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Không tìm thấy phiếu nhập này hoặc tài khoản chưa có quyền sửa. Tải lại danh sách để kiểm tra.' USING ERRCODE = 'P0002';
  END IF;

  IF EXISTS (SELECT 1 FROM public.material_purchases WHERE id = p_purchase_id AND income_expense_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Phiếu nhập này lấy từ phiếu chi. Mở «Nhập kho» của phiếu chi để sửa.' USING ERRCODE = '22023';
  END IF;

  UPDATE public.material_purchases
     SET purchase_date = p_purchase_date, supplier_id = p_supplier_id, notes = p_notes
   WHERE id = p_purchase_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Không tìm thấy phiếu nhập này hoặc tài khoản chưa có quyền sửa. Tải lại danh sách để kiểm tra.' USING ERRCODE = 'P0002';
  END IF;

  DELETE FROM public.material_purchase_items WHERE purchase_id = p_purchase_id;
  IF EXISTS (SELECT 1 FROM public.material_purchase_items WHERE purchase_id = p_purchase_id) THEN
    RAISE EXCEPTION 'Chưa gỡ được các dòng cũ của phiếu nhập: tài khoản chưa có quyền xoá dòng. Chưa lưu thay đổi nào.' USING ERRCODE = '42501';
  END IF;

  WITH ins AS (
    INSERT INTO public.material_purchase_items (purchase_id, material_id, quantity, unit_price)
    SELECT p_purchase_id, (t.e ->> 'material_id')::uuid, (t.e ->> 'quantity')::numeric, (t.e ->> 'unit_price')::numeric
      FROM jsonb_array_elements(p_items) WITH ORDINALITY AS t(e, n)
     ORDER BY t.n
    RETURNING id, purchase_id, material_id, quantity, unit_price
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', ins.id, 'purchase_id', ins.purchase_id, 'material_id', ins.material_id,
                                               'quantity', ins.quantity, 'unit_price', ins.unit_price)
                            ORDER BY ins.material_id, ins.id), '[]'::jsonb)
    INTO v_items FROM ins;

  -- Đầu phiếu đọc SAU khi trigger tính lại tổng từ mọi dòng.
  SELECT jsonb_build_object('id', p.id, 'organization_id', p.organization_id, 'code', p.code, 'purchase_date', p.purchase_date,
                            'supplier_id', p.supplier_id, 'notes', p.notes, 'total', p.total)
    INTO v_header FROM public.material_purchases p WHERE p.id = p_purchase_id;
  RETURN jsonb_build_object('purchase', v_header, 'items', v_items);
END;
$function$;

REVOKE ALL ON FUNCTION
  public.material_flow_require_v1(text[], text),
  public.material_flow_uuid_v1(jsonb, text),
  public.material_flow_uuids_v1(jsonb, text),
  public.material_flow_date_v1(jsonb, text),
  public.material_flow_number_v1(jsonb),
  public.material_flow_lock_v1(text, uuid[]),
  public.material_flow_lines_v1(uuid, jsonb),
  public.material_flow_create_materials_v1(uuid, jsonb),
  public.material_flow_clear_pairs_v1(uuid, uuid, jsonb, uuid),
  public.material_flow_clear_receipt_v1(uuid, jsonb),
  public.material_flow_store_lines_v1(uuid, jsonb, jsonb),
  public.material_flow_expected_used_v1(jsonb),
  public.material_flow_answered_v1(uuid, uuid[]),
  public.material_flow_receive_result_v1(uuid, boolean, boolean, jsonb),
  public.material_receive_voucher_v1(jsonb),
  public.material_unreceive_voucher_v1(uuid, uuid),
  public.material_job_answer_v1(jsonb),
  public.material_flow_decide_v1(jsonb),
  public.material_ai_save_v1(uuid, text, jsonb, text),
  public.material_flow_settings_save_v1(uuid, date, uuid[], uuid[]),
  public.replace_material_purchase_v1(uuid, date, uuid, text, jsonb),
  public.material_purchase_items_delete_guard_v1()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION
  public.material_flow_require_v1(text[], text),
  public.material_flow_uuid_v1(jsonb, text),
  public.material_flow_uuids_v1(jsonb, text),
  public.material_flow_date_v1(jsonb, text),
  public.material_flow_number_v1(jsonb),
  public.material_flow_lock_v1(text, uuid[]),
  public.material_flow_lines_v1(uuid, jsonb),
  public.material_flow_create_materials_v1(uuid, jsonb),
  public.material_flow_clear_pairs_v1(uuid, uuid, jsonb, uuid),
  public.material_flow_clear_receipt_v1(uuid, jsonb),
  public.material_flow_store_lines_v1(uuid, jsonb, jsonb),
  public.material_flow_expected_used_v1(jsonb),
  public.material_flow_answered_v1(uuid, uuid[]),
  public.material_flow_receive_result_v1(uuid, boolean, boolean, jsonb),
  public.material_receive_voucher_v1(jsonb),
  public.material_unreceive_voucher_v1(uuid, uuid),
  public.material_job_answer_v1(jsonb),
  public.material_flow_decide_v1(jsonb),
  public.material_ai_save_v1(uuid, text, jsonb, text),
  public.material_flow_settings_save_v1(uuid, date, uuid[], uuid[]),
  public.replace_material_purchase_v1(uuid, date, uuid, text, jsonb),
  public.material_purchase_items_delete_guard_v1()
  TO authenticated;

COMMIT;
