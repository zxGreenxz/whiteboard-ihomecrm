-- Sau contract_receipt_foundation. Dùng cùng kết quả cho xem trước, chạy thử và ghi thật.
-- Tại đây guard đã khoá công ty, hợp đồng và từng tờ, kiểm toà, phòng và quyền thu.
-- Chỉ gom các dòng thu được. Tờ đã trả, nháp hoặc huỷ vẫn phải đi qua nhánh loại dòng của Hermes.
CREATE OR REPLACE FUNCTION app_private.bot_contract_groups_v1(p_org uuid,p_items jsonb,p_lines jsonb)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $groups$
  WITH chosen AS MATERIALIZED (
    SELECT x.n,i.id,i.contract_id,i.paid_amount,i.total_amount,i.updated_at,i.adjustment_revision,
      p_lines->(x.n::int-1)->'amount' amt
    FROM jsonb_array_elements(p_items) WITH ORDINALITY x(item,n)
    JOIN public.invoices i ON i.id=(x.item->>'invoiceId')::uuid
    WHERE i.organization_id=p_org AND i.contract_id IS NOT NULL AND i.deleted_at IS NULL
      AND i.status IN ('APPROVED','PARTIAL_PAID','OVERDUE')
  ), contracts AS (
    SELECT contract_id FROM chosen GROUP BY contract_id
    HAVING count(*)>1 OR bool_or(amt IS NULL OR amt='null'::jsonb)
  ), measured AS (
    -- Nếu không nhập số, mỗi tờ trong nhóm chỉ góp phần nợ thực còn ở tờ đó.
    SELECT c.*,CASE
      WHEN c.amt IS NULL OR c.amt='null'::jsonb THEN coalesce(d.outstanding,0)
      WHEN jsonb_typeof(c.amt)='number' THEN round((c.amt::text)::numeric)
      ELSE -1 END cash
    FROM contracts JOIN chosen c USING(contract_id)
    LEFT JOIN public.contract_collection_debts_v1(ARRAY(SELECT contract_id FROM contracts)) d
      ON d.contract_id=c.contract_id AND d.invoice_id=c.id
  ), amounts AS (
    -- Tờ trống số và không còn nợ riêng phải được xét loại riêng, kể cả khi có tờ khác cùng hợp đồng.
    SELECT m.*,min(n) OVER (PARTITION BY contract_id,
      CASE WHEN cash=0 AND (amt IS NULL OR amt='null'::jsonb) THEN n END) first_n
    FROM measured m
  ), grouped AS (
    SELECT first_n, sum(cash) gross,
      bool_or(cash<0 OR (cash=0 AND amt IS NOT NULL AND amt<>'null'::jsonb)) invalid,
      jsonb_agg(jsonb_build_array(n,id,amt,cash,paid_amount,total_amount,updated_at,adjustment_revision) ORDER BY n) source_rows
    FROM amounts GROUP BY first_n
  )
  SELECT coalesce(jsonb_object_agg(a.n::text,CASE WHEN a.n=a.first_n
    THEN jsonb_build_object('amount',g.gross,'invalid',g.invalid,'rows',g.source_rows)
    ELSE jsonb_build_object('skip',true) END),'{}'::jsonb)
  FROM amounts a JOIN grouped g USING(first_n)
$groups$;
REVOKE ALL ON FUNCTION app_private.bot_contract_groups_v1(uuid,jsonb,jsonb) FROM PUBLIC,anon,authenticated,service_role;

-- Kế hoạch web chạy bằng quyền người gọi. Dữ liệu riêng của cả nhóm chỉ đọc ở bước Hermes
-- đã kiểm quyền, không mở bảng hoặc cấp quyền gọi helper cho ứng dụng.
CREATE OR REPLACE FUNCTION app_private.bot_contract_warnings_v1(p_plan jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $warnings$
DECLARE
  org uuid:=(p_plan->>'organizationId')::uuid;
  contract uuid:=(p_plan->>'contractId')::uuid;
  v_gross numeric:=(p_plan->>'gross')::numeric;
  warnings jsonb;
  duplicate jsonb;
BEGIN
  -- Không cảnh báo theo số lẻ của một tờ trong nhóm. Giữ các cảnh báo khác đúng thứ tự.
  SELECT coalesce(jsonb_agg(w ORDER BY n),'[]'::jsonb) INTO warnings
    FROM jsonb_array_elements(p_plan->'warnings') WITH ORDINALITY x(w,n) WHERE w->>'code'<>'possible_duplicate';
  SELECT jsonb_build_object('code','possible_duplicate','grossAmount',s.amount,'createdAt',s.created_at,
    'collectorName',(SELECT p.full_name FROM public.profiles p WHERE p.id=s.actor_id))
    INTO duplicate
    FROM (
      SELECT r.gross amount,r.created_at,r.actor_id
        FROM app_private.contract_receipts r
        WHERE r.organization_id=org AND r.contract_id=contract AND r.reversed_at IS NULL
          AND r.result IS NOT NULL AND r.created_at>now()-interval '31 minutes'
      UNION ALL
      SELECT c.gross_amount,c.created_at,c.actor_id
        FROM public.invoice_payment_collections c
        WHERE c.organization_id=org AND c.status='ACTIVE'
          AND (c.contract_id=contract OR (c.contract_id IS NULL AND c.invoice_id=(p_plan->>'invoiceId')::uuid))
          AND c.created_at>now()-interval '31 minutes'
          AND NOT EXISTS (SELECT FROM app_private.receipt_parts rp WHERE rp.collection_id=c.id)
    ) s
    -- So cả tổng và số thu của từng dòng vừa nhập với lần thu trước của hợp đồng.
    -- sourceRows lưu số đã quy đổi ở vị trí 3, kể cả khi người dùng để trống.
    WHERE v_gross>0 AND s.amount>0 AND (round(s.amount)=round(v_gross) OR EXISTS (
      SELECT FROM jsonb_array_elements(p_plan->'sourceRows') AS src(line)
      WHERE round(s.amount)=round((src.line->>3)::numeric)
    ))
      AND abs(extract(epoch FROM (now()-s.created_at)))<=1800
    ORDER BY s.created_at DESC LIMIT 1;
  IF duplicate IS NOT NULL THEN warnings:=jsonb_build_array(duplicate)||warnings; END IF;
  RETURN warnings;
END
$warnings$;
REVOKE ALL ON FUNCTION app_private.bot_contract_warnings_v1(jsonb) FROM PUBLIC,anon,authenticated,service_role;

-- Tra các bút toán thuộc lần thu khi mở hộp huỷ.
CREATE INDEX IF NOT EXISTS income_expense_posting_lines_posting_id_idx
  ON public.income_expense_posting_lines (posting_id);

DO $va_than_ham$
DECLARE
  r record;
  fn oid;
  body_hash text;
  ddl text;
  i integer;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('app_private.hermes_invoice_action_step_v1(jsonb,text,text,uuid,jsonb,jsonb,text,jsonb)', '32e2fa9c359ae8e39608123ac3d7d473', '387e497112b0256345c419382fbcbeec', ARRAY[
ARRAY[$v0a$  v_building uuid; v_batch boolean; v_n int; v_res jsonb; v_amount jsonb; v_plan jsonb; v_plans jsonb; v_excluded jsonb; v_ex text;$v0a$,
$v0b$  v_building uuid; v_batch boolean; v_n int; v_res jsonb; v_amount jsonb; v_plan jsonb; v_plans jsonb; v_excluded jsonb; v_ex text;
  v_groups jsonb:='{}'::jsonb; v_group jsonb;$v0b$],
ARRAY[$v1a$  v_no_round:=COALESCE((v_resolved->>'noRounding')::boolean,false);$v1a$,
$v1b$  v_no_round:=COALESCE((v_resolved->>'noRounding')::boolean,false);
  IF app_private.collect_by_contract_enabled_v1(v_org) THEN
    v_groups:=app_private.bot_contract_groups_v1(v_org,v_resolved->'items',
      CASE WHEN v_batch THEN p_params->'items' ELSE jsonb_build_array(jsonb_build_object('amount',p_params->'amount')) END);
  END IF;$v1b$],
ARRAY[$v2a$      v_amount:=CASE WHEN v_batch THEN p_params->'items'->(v_n-1)->'amount' ELSE p_params->'amount' END;$v2a$,
$v2b$      v_group:=v_groups->v_n::text;
      CONTINUE WHEN v_group?'skip';
      IF (v_group->>'invalid')::boolean THEN
        RETURN jsonb_build_object('kind','rejected','reason','amount_out_of_range');
      END IF;
      v_amount:=CASE WHEN v_group IS NOT NULL THEN v_group->'amount'
        WHEN v_batch THEN p_params->'items'->(v_n-1)->'amount' ELSE p_params->'amount' END;$v2b$],
ARRAY[$v6a$        WHEN v_plan->'blockers' ? 'nothing_to_collect' THEN 'nothing_to_collect'$v6a$,
$v6b$        WHEN (v_group->>'amount')::numeric=0 AND (v_plan->>'carriedOut')::numeric>0 THEN 'debt_carried'
        WHEN (v_group->>'amount')::numeric=0 OR v_plan->'blockers' ? 'nothing_to_collect' THEN 'nothing_to_collect'$v6b$],
ARRAY[$v3a$      v_plans:=v_plans||jsonb_build_array(v_plan||jsonb_build_object('n',v_n,'roomName',v_res->>'roomName'));$v3a$,
$v3b$      IF v_group IS NOT NULL THEN v_plan:=v_plan||jsonb_build_object('sourceRows',v_group->'rows'); END IF;
      IF v_plan?'contractCollection' THEN
        v_plan:=jsonb_set(v_plan,'{warnings}',app_private.bot_contract_warnings_v1(v_plan));
      END IF;
      v_plans:=v_plans||jsonb_build_array(v_plan||jsonb_build_object('n',v_n,'roomName',v_res->>'roomName'));$v3b$],
ARRAY[$v4a$|| CASE WHEN p?'parts' THEN jsonb_build_array(p->'parts',p->'remaining') ELSE '[]'::jsonb END ORDER BY$v4a$,
$v4b$|| CASE WHEN p?'parts' THEN jsonb_build_array(p->'parts',p->'remaining') ELSE '[]'::jsonb END
        || CASE WHEN p?'sourceRows' THEN jsonb_build_array(p->'sourceRows') ELSE '[]'::jsonb END ORDER BY$v4b$],
ARRAY[$v5a$WHEN 'possible_duplicate' THEN format('Phòng %s: hoá đơn này vừa được thu %s lúc %s bởi %s — có thể THU TRÙNG; hỏi lại người dùng.',v_plan->>'roomName',$v5a$,
$v5b$WHEN 'possible_duplicate' THEN format(CASE WHEN v_plan?'contractCollection'
            THEN 'Phòng %s vừa thu %s cho hợp đồng này lúc %s bởi %s. Có thể THU TRÙNG, hãy hỏi lại người dùng.'
            ELSE 'Phòng %s: hoá đơn này vừa được thu %s lúc %s bởi %s — có thể THU TRÙNG; hỏi lại người dùng.' END,v_plan->>'roomName',$v5b$]
    ]),
    ('app_private.hermes_invoice_action_step_v2(jsonb,text,text,uuid,jsonb,jsonb,text,jsonb)', 'bd8626b43466807a088954ab0dd3825b', '12c8ecc8046e2525c1d4a9cddca66ef0', ARRAY[
ARRAY[$v0a$  v_building uuid; v_batch boolean; v_n int; v_res jsonb; v_amount jsonb; v_plan jsonb; v_plans jsonb; v_excluded jsonb; v_ex text;$v0a$,
$v0b$  v_building uuid; v_batch boolean; v_n int; v_res jsonb; v_amount jsonb; v_plan jsonb; v_plans jsonb; v_excluded jsonb; v_ex text;
  v_groups jsonb:='{}'::jsonb; v_group jsonb;$v0b$],
ARRAY[$v1a$  v_no_round:=COALESCE((v_resolved->>'noRounding')::boolean,false);$v1a$,
$v1b$  v_no_round:=COALESCE((v_resolved->>'noRounding')::boolean,false);
  IF app_private.collect_by_contract_enabled_v1(v_org) THEN
    v_groups:=app_private.bot_contract_groups_v1(v_org,v_resolved->'items',
      CASE WHEN v_batch THEN p_params->'items' ELSE jsonb_build_array(jsonb_build_object('amount',p_params->'amount')) END);
  END IF;$v1b$],
ARRAY[$v2a$      v_amount:=CASE WHEN v_batch THEN p_params->'items'->(v_n-1)->'amount' ELSE p_params->'amount' END;$v2a$,
$v2b$      v_group:=v_groups->v_n::text;
      CONTINUE WHEN v_group?'skip';
      IF (v_group->>'invalid')::boolean THEN
        RETURN jsonb_build_object('kind','rejected','reason','amount_out_of_range');
      END IF;
      v_amount:=CASE WHEN v_group IS NOT NULL THEN v_group->'amount'
        WHEN v_batch THEN p_params->'items'->(v_n-1)->'amount' ELSE p_params->'amount' END;$v2b$],
ARRAY[$v6a$        WHEN v_plan->'blockers' ? 'nothing_to_collect' THEN 'nothing_to_collect'$v6a$,
$v6b$        WHEN (v_group->>'amount')::numeric=0 AND (v_plan->>'carriedOut')::numeric>0 THEN 'debt_carried'
        WHEN (v_group->>'amount')::numeric=0 OR v_plan->'blockers' ? 'nothing_to_collect' THEN 'nothing_to_collect'$v6b$],
ARRAY[$v3a$      v_plans:=v_plans||jsonb_build_array(v_plan||jsonb_build_object('n',v_n,'roomName',v_res->>'roomName'));$v3a$,
$v3b$      IF v_group IS NOT NULL THEN v_plan:=v_plan||jsonb_build_object('sourceRows',v_group->'rows'); END IF;
      IF v_plan?'contractCollection' THEN
        v_plan:=jsonb_set(v_plan,'{warnings}',app_private.bot_contract_warnings_v1(v_plan));
      END IF;
      v_plans:=v_plans||jsonb_build_array(v_plan||jsonb_build_object('n',v_n,'roomName',v_res->>'roomName'));$v3b$],
ARRAY[$v4a$|| CASE WHEN p?'parts' THEN jsonb_build_array(p->'parts',p->'remaining') ELSE '[]'::jsonb END ORDER BY$v4a$,
$v4b$|| CASE WHEN p?'parts' THEN jsonb_build_array(p->'parts',p->'remaining') ELSE '[]'::jsonb END
        || CASE WHEN p?'sourceRows' THEN jsonb_build_array(p->'sourceRows') ELSE '[]'::jsonb END ORDER BY$v4b$],
ARRAY[$v5a$WHEN 'possible_duplicate' THEN format('Phòng %s: hoá đơn này vừa được thu %s lúc %s bởi %s — có thể THU TRÙNG; hỏi lại người dùng.',v_plan->>'roomName',$v5a$,
$v5b$WHEN 'possible_duplicate' THEN format(CASE WHEN v_plan?'contractCollection'
            THEN 'Phòng %s vừa thu %s cho hợp đồng này lúc %s bởi %s. Có thể THU TRÙNG, hãy hỏi lại người dùng.'
            ELSE 'Phòng %s: hoá đơn này vừa được thu %s lúc %s bởi %s — có thể THU TRÙNG; hỏi lại người dùng.' END,v_plan->>'roomName',$v5b$]
    ]),
    ('app_private.hermes_invoice_action_step_v3(jsonb,text,text,uuid,jsonb,jsonb,text,jsonb)', 'c39e750e5d0f52c51694a9e85a82e912', '3d40c77880e7c4eced7bfcb218b9e4fb', ARRAY[
ARRAY[$v0a$  v_building uuid; v_batch boolean; v_n int; v_res jsonb; v_amount jsonb; v_plan jsonb; v_plans jsonb; v_excluded jsonb; v_ex text;$v0a$,
$v0b$  v_building uuid; v_batch boolean; v_n int; v_res jsonb; v_amount jsonb; v_plan jsonb; v_plans jsonb; v_excluded jsonb; v_ex text;
  v_groups jsonb:='{}'::jsonb; v_group jsonb;$v0b$],
ARRAY[$v1a$  v_no_round:=COALESCE((v_resolved->>'noRounding')::boolean,false);$v1a$,
$v1b$  v_no_round:=COALESCE((v_resolved->>'noRounding')::boolean,false);
  IF app_private.collect_by_contract_enabled_v1(v_org) THEN
    v_groups:=app_private.bot_contract_groups_v1(v_org,v_resolved->'items',
      CASE WHEN v_batch THEN p_params->'items' ELSE jsonb_build_array(jsonb_build_object('amount',p_params->'amount')) END);
  END IF;$v1b$],
ARRAY[$v2a$      v_amount:=CASE WHEN v_batch THEN p_params->'items'->(v_n-1)->'amount' ELSE p_params->'amount' END;$v2a$,
$v2b$      v_group:=v_groups->v_n::text;
      CONTINUE WHEN v_group?'skip';
      IF (v_group->>'invalid')::boolean THEN
        RETURN jsonb_build_object('kind','rejected','reason','amount_out_of_range');
      END IF;
      v_amount:=CASE WHEN v_group IS NOT NULL THEN v_group->'amount'
        WHEN v_batch THEN p_params->'items'->(v_n-1)->'amount' ELSE p_params->'amount' END;$v2b$],
ARRAY[$v6a$        WHEN v_plan->'blockers' ? 'nothing_to_collect' THEN 'nothing_to_collect'$v6a$,
$v6b$        WHEN (v_group->>'amount')::numeric=0 AND (v_plan->>'carriedOut')::numeric>0 THEN 'debt_carried'
        WHEN (v_group->>'amount')::numeric=0 OR v_plan->'blockers' ? 'nothing_to_collect' THEN 'nothing_to_collect'$v6b$],
ARRAY[$v3a$      v_plans:=v_plans||jsonb_build_array(v_plan||jsonb_build_object('n',v_n,'roomName',v_res->>'roomName'));$v3a$,
$v3b$      IF v_group IS NOT NULL THEN v_plan:=v_plan||jsonb_build_object('sourceRows',v_group->'rows'); END IF;
      IF v_plan?'contractCollection' THEN
        v_plan:=jsonb_set(v_plan,'{warnings}',app_private.bot_contract_warnings_v1(v_plan));
      END IF;
      v_plans:=v_plans||jsonb_build_array(v_plan||jsonb_build_object('n',v_n,'roomName',v_res->>'roomName'));$v3b$],
ARRAY[$v4a$|| CASE WHEN p?'parts' THEN jsonb_build_array(p->'parts',p->'remaining') ELSE '[]'::jsonb END ORDER BY$v4a$,
$v4b$|| CASE WHEN p?'parts' THEN jsonb_build_array(p->'parts',p->'remaining') ELSE '[]'::jsonb END
        || CASE WHEN p?'sourceRows' THEN jsonb_build_array(p->'sourceRows') ELSE '[]'::jsonb END ORDER BY$v4b$],
ARRAY[$v5a$WHEN 'possible_duplicate' THEN format('Phòng %s: hoá đơn này vừa được thu %s lúc %s bởi %s — có thể THU TRÙNG; hỏi lại người dùng.',v_plan->>'roomName',$v5a$,
$v5b$WHEN 'possible_duplicate' THEN format(CASE WHEN v_plan?'contractCollection'
            THEN 'Phòng %s vừa thu %s cho hợp đồng này lúc %s bởi %s. Có thể THU TRÙNG, hãy hỏi lại người dùng.'
            ELSE 'Phòng %s: hoá đơn này vừa được thu %s lúc %s bởi %s — có thể THU TRÙNG; hỏi lại người dùng.' END,v_plan->>'roomName',$v5b$]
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
