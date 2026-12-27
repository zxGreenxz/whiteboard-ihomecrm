-- Hoá đơn của tháng đã chốt vẫn nhận tiền ở tháng thu đang mở.
-- Không hồi tố phiếu cũ. Dấu được quyết định một lần, lúc V5 lập phiếu đã duyệt.
ALTER TABLE public.income_expenses ADD COLUMN IF NOT EXISTS profit_recognition_month date;
COMMENT ON COLUMN public.income_expenses.profit_recognition_month IS
  'Tháng nhận tiền khi V5 thu nợ của tháng đã chốt. NULL giữ kỳ theo quy tắc ban đầu.';

CREATE OR REPLACE FUNCTION app_private.stamp_invoice_month_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $stamp$
DECLARE
  invoice_month date;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.profit_recognition_month IS DISTINCT FROM OLD.profit_recognition_month THEN
      RAISE EXCEPTION 'Không đổi kỳ lợi nhuận đã ghi.' USING ERRCODE = 'PT409';
    END IF;
    IF OLD.profit_recognition_month IS NOT NULL AND
       (NEW.invoice_id, NEW.building_id, NEW.voucher_date, NEW.system_source, NEW.type)
         IS DISTINCT FROM (OLD.invoice_id, OLD.building_id, OLD.voucher_date, OLD.system_source, OLD.type) THEN
      RAISE EXCEPTION 'Không đổi nguồn phiếu đã ghi vào lợi nhuận.' USING ERRCODE = 'PT409';
    END IF;
    RETURN NEW;
  END IF;

  NEW.profit_recognition_month := NULL;
  IF NEW.system_source = 'invoice.collection.v5' AND NEW.type = 'INCOME'
     AND NEW.invoice_id IS NOT NULL AND NEW.approval_status = 'APPROVED' AND NEW.deleted_at IS NULL THEN
    invoice_month := app_private.ie_invoice_month_v1(NEW.invoice_id);
    IF app_private.profit_month_locked_v1(NEW.building_id, invoice_month) THEN
      -- Luật khoá theo ngày phiếu vẫn kiểm như cũ. Không tìm tháng mở tiếp theo.
      NEW.profit_recognition_month := date_trunc('month', NEW.voucher_date)::date;
    END IF;
  END IF;
  RETURN NEW;
END
$stamp$;
REVOKE ALL ON FUNCTION app_private.stamp_invoice_month_v1() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS a01_stamp_invoice_month ON public.income_expenses;
CREATE TRIGGER a01_stamp_invoice_month
BEFORE INSERT OR UPDATE ON public.income_expenses FOR EACH ROW
EXECUTE FUNCTION app_private.stamp_invoice_month_v1();

-- Thay đúng tháng của phiếu trong các nguồn tính, không thêm trường vào nội dung băm.
DO $va_than_ham$
DECLARE
  r record;
  fn oid;
  body_hash text;
  ddl text;
  i integer;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fa_accrual_allocations(date,date,uuid[])', '757cbaa935e244c44ce201a930666e55', 'c1eee15c208081574f9623a59da8bf52', ARRAY[
ARRAY[$v0a$CASE
             WHEN voucher.invoice_id IS NOT NULL AND invoice.billing_month$v0a$,
$v0b$CASE WHEN voucher.profit_recognition_month IS NOT NULL THEN voucher.profit_recognition_month
             WHEN voucher.invoice_id IS NOT NULL AND invoice.billing_month$v0b$]
    ]),
    ('app_private.current_profit_building_source_hash_v1(uuid)', '366110557ac4e6c4ec2b6c0176ba3f89', '804c5b653212dacd632411a10484f984', ARRAY[
ARRAY[$v0a$CASE
        WHEN voucher.invoice_id IS NOT NULL
         AND invoice.billing_month$v0a$,
$v0b$CASE WHEN voucher.profit_recognition_month IS NOT NULL THEN voucher.profit_recognition_month
        WHEN voucher.invoice_id IS NOT NULL
         AND invoice.billing_month$v0b$]
    ]),
    ('app_private.current_profit_building_source_hash_v2(uuid)', 'd6ae0f1d091c8ce47f05faecd4cdb51c', 'd1ac7784d46f13c5c4bb3506af64225e', ARRAY[
ARRAY[$v0a$CASE
        WHEN voucher.invoice_id IS NOT NULL
         AND invoice.billing_month$v0a$,
$v0b$CASE WHEN voucher.profit_recognition_month IS NOT NULL THEN voucher.profit_recognition_month
        WHEN voucher.invoice_id IS NOT NULL
         AND invoice.billing_month$v0b$]
    ]),
    ('app_private.landlord_kqkd_lines_v1(uuid,date,date)', '49436bd471a400b50312de135ee4d27b', 'fdf67608c789e4a04b8ca272aafb6a68', ARRAY[
ARRAY[$v0a$CASE
             WHEN v.invoice_id IS NOT NULL AND inv.billing_month$v0a$,
$v0b$CASE WHEN v.profit_recognition_month IS NOT NULL THEN v.profit_recognition_month
             WHEN v.invoice_id IS NOT NULL AND inv.billing_month$v0b$]
    ]),
    ('app_private.landlord_kqkd_lines_v2(uuid,date,date)', 'e5d3c9bcc38b48e0efed870498ea1f0d', '811a321ed1473d33889eec5607d608aa', ARRAY[
ARRAY[$v0a$CASE
             WHEN v.invoice_id IS NOT NULL AND inv.billing_month$v0a$,
$v0b$CASE WHEN v.profit_recognition_month IS NOT NULL THEN v.profit_recognition_month
             WHEN v.invoice_id IS NOT NULL AND inv.billing_month$v0b$]
    ]),
    ('app_private.effective_profit_contributions_v2(uuid,date)', 'cc82437d5b8c7acf81788635d82c24f0', 'a49b848b569a3ac544299a77aba167d2', ARRAY[
ARRAY[$v0a$CASE
             WHEN ie.invoice_id IS NOT NULL AND inv.billing_month$v0a$,
$v0b$CASE WHEN ie.profit_recognition_month IS NOT NULL THEN ie.profit_recognition_month
             WHEN ie.invoice_id IS NOT NULL AND inv.billing_month$v0b$]
    ]),
    ('app_private.hermes_pnl_pending_v1(date,date,uuid[],boolean)', 'f06acb00e7437f5f2556000229af8111', '2f8afda8b0a8972da70b3c3458116ef5', ARRAY[
ARRAY[$v0a$CASE WHEN voucher.invoice_id IS NOT NULL AND invoice.billing_month$v0a$,
$v0b$CASE WHEN voucher.profit_recognition_month IS NOT NULL THEN voucher.profit_recognition_month WHEN voucher.invoice_id IS NOT NULL AND invoice.billing_month$v0b$]
    ]),
    ('public.profit_report_month_rows_v1(text,uuid[],uuid[],text,text,boolean)', '426355e4d1b90c40a45df3c66028f51b', '3339a5437f3faaaef8fa69310ea6c5ae', ARRAY[
ARRAY[$v0a$Phiếu gắn hoá đơn xếp theo tháng của HOÁ ĐƠN.$v0a$,
$v0b$Phiếu gắn hoá đơn theo tháng đã ghi, còn lại theo tháng hoá đơn.$v0b$],
ARRAY[$v1a$           (SELECT r.name FROM public.rooms r WHERE r.id = v.room_id) AS phong,$v1a$,
$v1b$           (SELECT r.name FROM public.rooms r WHERE r.id = v.room_id) AS phong,
           (SELECT i.billing_month FROM public.invoices i WHERE i.id = v.invoice_id) AS invoice_month,
           pg_catalog.to_char(v.profit_recognition_month,'YYYY-MM') AS recognition_month,$v1b$],
ARRAY[$v2a$n.id = v.invoice_id AND n.billing_month = p_month$v2a$,
$v2b$n.id = v.invoice_id
                  AND COALESCE(pg_catalog.to_char(v.profit_recognition_month,'YYYY-MM'), n.billing_month) = p_month$v2b$],
ARRAY[$v3a$'t', u.da_tinh$v3a$,
$v3b$'t', u.da_tinh,
             'im', u.invoice_month, 'rm', u.recognition_month$v3b$],
ARRAY[$v4a$               'invoice_id', d.value->'header'->'invoice_id',$v4a$,
$v4b$               'invoice_id', d.value->'header'->'invoice_id',
               'invoice_month', v_ung->(d.value->'header'->>'id')->'im',
               'profit_recognition_month', v_ung->(d.value->'header'->>'id')->'rm',$v4b$]
    ]),
    ('app_private.assert_period_open_for_edit_v1(uuid,text)', 'ebd936685f01a1380ef561b75b3144cb', '7eaf79545dcb3cb97797001e9821029c', ARRAY[
ARRAY[$v0a$  IF v_row.invoice_id IS NOT NULL THEN$v0a$,
$v0b$  IF v_row.profit_recognition_month IS NOT NULL THEN
    PERFORM app_private.assert_profit_month_open_v2(v_row.building_id, v_row.profit_recognition_month, p_action);
  ELSIF v_row.invoice_id IS NOT NULL THEN$v0b$]
    ]),
    ('app_private.ie_invoice_locked_month_v1(public.income_expenses,date,boolean)', '49cc34af9ffbc74edd1fe96aec2551af', '7cea1d0f4b11a52594d4f7b5a6221004', ARRAY[
ARRAY[$v0a$  SELECT p_inv_month$v0a$,
$v0b$  SELECT COALESCE(p_row.profit_recognition_month, p_inv_month)$v0b$],
ARRAY[$v1a$     AND pm.period_month = p_inv_month$v1a$,
$v1b$     AND pm.period_month = COALESCE(p_row.profit_recognition_month, p_inv_month)$v1b$],
ARRAY[$v2a$              AND CASE WHEN p_row.type = 'EXPENSE' AND p_inv_month >= public.profit_unpaid_expense_since_v1()$v2a$,
$v2b$              AND CASE WHEN p_row.type = 'EXPENSE' AND COALESCE(p_row.profit_recognition_month, p_inv_month) >= public.profit_unpaid_expense_since_v1()$v2b$]
    ]),
    ('app_private.ie_profit_period_locked_month_v1(public.income_expenses,boolean)', '558b8f23126f1aa7e5fb70d7b66ca0b6', 'ebb72b53bb6bcc81ad363367d569a308', ARRAY[
ARRAY[$v0a$  v_hd := app_private.ie_invoice_month_v1(p_row.invoice_id);$v0a$,
$v0b$  v_hd := COALESCE(p_row.profit_recognition_month, app_private.ie_invoice_month_v1(p_row.invoice_id));$v0b$]
    ]),
    ('app_private.guard_ie_item_profit_period_v1()', '032bc8042f4a88b54aa91d92138934a5', '2a4853c4660fa673d14f6cae9559a1c9', ARRAY[
ARRAY[$v0a$      v_hd := app_private.ie_invoice_month_v1(v_p.invoice_id);
      v_m := CASE WHEN v_hd < v_tu THEN NULL$v0a$,
$v0b$      v_hd := COALESCE(v_p.profit_recognition_month, app_private.ie_invoice_month_v1(v_p.invoice_id));
      v_m := CASE WHEN v_hd < v_tu THEN NULL$v0b$],
ARRAY[$v1a$      v_hd := app_private.ie_invoice_month_v1(v_p.invoice_id);
      v_m := CASE WHEN v_hd IS NOT NULL$v1a$,
$v1b$      v_hd := COALESCE(v_p.profit_recognition_month, app_private.ie_invoice_month_v1(v_p.invoice_id));
      v_m := CASE WHEN v_hd IS NOT NULL$v1b$]
    ]),
    ('app_private.guard_profit_month_lock_pending_v1()', 'b6467cd634727a804d2d0db7f89aa823', '0d031fe87bee16d4e2e49c06fe352c6a', ARRAY[
ARRAY[$v0a$                  AND app_private.ie_invoice_month_v1(ie.invoice_id) IS NULL$v0a$,
$v0b$                  AND COALESCE(ie.profit_recognition_month, app_private.ie_invoice_month_v1(ie.invoice_id)) IS NULL$v0b$],
ARRAY[$v1a$                  AND app_private.ie_invoice_month_v1(ie.invoice_id) = date_trunc('month', NEW.period_month)::date))$v1a$,
$v1b$                  AND COALESCE(ie.profit_recognition_month, app_private.ie_invoice_month_v1(ie.invoice_id)) = date_trunc('month', NEW.period_month)::date))$v1b$]
    ]),
    ('public.profit_post_lock_vouchers_v1(date,date,uuid[])', '8ea1f26e6bad5980eb5eb78c04a82f17', 'd452c5facac199058885266cb3988f73', ARRAY[
ARRAY[$v0a$     WHERE (ln.income <> 0 OR ln.expense <> 0)$v0a$,
$v0b$     WHERE (ln.income <> 0 OR ln.expense <> 0)
       AND (v.profit_recognition_month IS NULL OR v.profit_recognition_month = ln.month)$v0b$]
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
      RAISE EXCEPTION 'Thân hàm sau khi vá không khớp: %', r.signature USING ERRCODE = '55000';
    END IF;
  END LOOP;
END
$va_than_ham$;

DO $ky_doi_chieu$
DECLARE
  old_path text := current_setting('search_path');
  v regclass := 'app_private.finance_v2_pnl_parity_v1'::regclass;
  body text;
  old_case text := 'WHEN ((ie.invoice_id IS NOT NULL) AND (inv.billing_month ~ ';
  new_case text := 'WHEN (ie.profit_recognition_month IS NOT NULL) THEN ie.profit_recognition_month
                    WHEN ((ie.invoice_id IS NOT NULL) AND (inv.billing_month ~ ';
BEGIN
  -- Giữ nguyên quyền, tên cột và cách cộng. Chỉ đổi tháng ở nhánh đối chiếu cũ.
  PERFORM set_config('search_path','pg_catalog,public,pg_temp',true);
  body := pg_get_viewdef(v,false);
  IF md5(body) = '6e9457c3d1b5416f611da06a993d5dfd' THEN
    EXECUTE 'CREATE OR REPLACE VIEW app_private.finance_v2_pnl_parity_v1 WITH (security_invoker=true) AS '
      || replace(body,old_case,new_case);
  END IF;
  IF md5(pg_get_viewdef(v,false)) IS DISTINCT FROM '26ebd32bbd33dbbc28dc4cbef83b71aa' THEN
    RAISE EXCEPTION 'Định nghĩa % không khớp',v USING ERRCODE='55000';
  END IF;
  PERFORM set_config('search_path',old_path,true);
END
$ky_doi_chieu$;
