-- Khách trả thêm lúc trả phòng. Chỉ dùng sổ đã xét quyền của người thu.
DO $va_than_ham$
DECLARE
  r record;
  fn oid;
  body_hash text;
  ddl text;
  i integer;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.terminate_contract_move_out(uuid,date,numeric,numeric,numeric,numeric,text,jsonb,text,uuid,jsonb)', '0420bf7649e1306b1ed1308bddaed9c9', '221de01c884c9f9ecb333c3e87ddbc06', ARRAY[
ARRAY[$v0a$    v_receipt_account := COALESCE(
      p_receipt_account_id,
      public._collector_thu_account(auth.uid()),
      public._termination_pick_account(v_owner, v_building)
    );

    IF v_receipt_account IS NULL THEN
      RAISE EXCEPTION 'Cannot resolve an active real receipt account in the contract organization'
        USING ERRCODE = '42501';
    END IF;$v0a$,
$v0b$    -- Chỉ chọn sổ ở đây. Sổ đã chọn trên màn hình luôn được xét quyền như trước.
    v_receipt_account := COALESCE(
      p_receipt_account_id,
      (app_private.receiving_cashbook_ids_v1(
        v_org, NULL, 'TM', app_private.member_of_org_v1(v_org, auth.uid())
      ))[1],
      (SELECT a.id FROM public.accounts a
       WHERE a.organization_id = v_org AND a.user_id = auth.uid()
         AND a.deleted_at IS NULL AND a.stopped_at IS NULL
         AND NOT a.is_virtual AND btrim(a.name) LIKE '%Thu'
       ORDER BY a.is_default DESC NULLS LAST, a.created_at, a.id
       LIMIT 1)
    );

    IF v_receipt_account IS NULL THEN
      RAISE EXCEPTION 'Chọn sổ nhận tiền'
        USING ERRCODE = '22023', HINT = 'job_rule:termination_receipt_account';
    END IF;$v0b$],
ARRAY[$v1a$    WHERE account_row.id = v_receipt_account
      AND account_row.organization_id = v_org
      AND account_row.deleted_at IS NULL$v1a$,
$v1b$    WHERE account_row.id = v_receipt_account
      AND account_row.organization_id = v_org
      AND account_row.deleted_at IS NULL AND account_row.stopped_at IS NULL$v1b$],
ARRAY[$v2a$    IF NOT FOUND THEN
      RAISE EXCEPTION 'Cannot resolve an active real receipt account in the contract organization'$v2a$,
$v2b$    IF NOT FOUND THEN
      IF EXISTS (SELECT 1 FROM public.accounts a WHERE a.id = v_receipt_account AND a.organization_id = v_org
                 AND a.deleted_at IS NULL AND NOT a.is_virtual AND a.stopped_at IS NOT NULL) THEN
        RAISE EXCEPTION 'Sổ nhận tiền này đã ngưng dùng. Chọn sổ khác.'
          USING ERRCODE = '22023', HINT = 'job_rule:termination_receipt_account';
      END IF;
      RAISE EXCEPTION 'Cannot resolve an active real receipt account in the contract organization'$v2b$]
    ]),
    ('public.terminate_contract_move_out_impl(uuid,date,numeric,numeric,numeric,numeric,text,jsonb,text,uuid,jsonb)', 'cd14dfe71b9444e2001e8e7aa0efc594', '42a0cdcfabae1f583387dc66856d380c', ARRAY[
ARRAY[$v0a$  v_acc_op    uuid;   -- sổ vận hành (fallback nhận tiền thật)$v0a$,
$v0b$  v_acc_op    uuid;   -- sổ vận hành của toà, chỉ dùng trong kết quả$v0b$],
ARRAY[$v1a$  -- Sổ NHẬN "khách trả thêm" (tiền thật): form chọn > sổ %Thu của người bấm > sổ vận hành toà.
  v_acc_rcpt := COALESCE(p_receipt_account_id, public._collector_thu_account(auth.uid()), v_acc_op);$v1a$,
$v1b$  -- Hàm ngoài đã chọn, khoá và xét quyền sổ này.
  v_acc_rcpt := p_receipt_account_id;$v1b$],
ARRAY[$v2a$  v_S           := v_pool + v_owed - v_charges;$v2a$,
$v2b$  v_S           := v_pool + v_owed - v_charges;
  IF v_S < 0 AND p_shortfall_mode = 'PAID' AND v_acc_rcpt IS NULL THEN
    RAISE EXCEPTION 'Chọn sổ nhận tiền'
      USING ERRCODE = '22023', HINT = 'job_rule:termination_receipt_account';
  END IF;$v2b$]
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
