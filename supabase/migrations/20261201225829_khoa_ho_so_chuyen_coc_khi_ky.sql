-- The posting and the automatic link run in the same transaction. The link increments
-- early_terms.version once. Compare with what the operator saw before allowing the debit.
-- Completed requests return their stored receipt before reaching this block.
DO $patch$
DECLARE change record; definition text; replaced text;
BEGIN
  FOR change IN SELECT * FROM (VALUES
    ('public.create_contract_v2(jsonb,text)'::regprocedure,
      $old$PERFORM app_private.apply_exit_support_on_contract_create_v1(v_org,v_contract_id,p_payload->'transfer_support_amount',v_key);$old$,
      $new$IF p_payload ? 'transfer_support_amount' THEN
        DECLARE confirmed_amount numeric;
        BEGIN
          BEGIN
            confirmed_amount := (p_payload->>'transfer_support_amount')::numeric;
          EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
            RAISE EXCEPTION 'Số tiền khách cũ hỗ trợ khách mới không hợp lệ' USING ERRCODE='22023';
          END;
          IF confirmed_amount > 0 AND confirmed_amount::text NOT IN ('NaN','Infinity')
             AND round(confirmed_amount,2)=confirmed_amount AND NOT EXISTS (
               SELECT 1 FROM public.contract_exit_early_terms donor
               WHERE donor.organization_id=v_org AND donor.new_contract_id=v_contract_id
                 AND p_payload->'transfer_support_source' =
                     jsonb_build_object('exit_case_id',donor.exit_case_id,'version',donor.version-1)
             ) THEN
            RAISE EXCEPTION 'Hồ sơ khách cũ đã thay đổi. Tải lại hồ sơ rồi xác nhận số tiền hỗ trợ.'
              USING ERRCODE='PT409';
          END IF;
        END;
      END IF;
      PERFORM app_private.apply_exit_support_on_contract_create_v1(v_org,v_contract_id,p_payload->'transfer_support_amount',v_key);$new$),
    ('public.sign_and_checkin_contract_draft_v1(uuid,uuid,integer,uuid,text,uuid,date,boolean,boolean,jsonb,jsonb,uuid,bigint,uuid[])'::regprocedure,
      $old$'invoice_template_id','transfer_support_amount'$old$,
      $new$'invoice_template_id','transfer_support_amount','transfer_support_source'$new$),
    ('public.sign_and_checkin_contract_draft_v1(uuid,uuid,integer,uuid,text,uuid,date,boolean,boolean,jsonb,jsonb,uuid,bigint,uuid[])'::regprocedure,
      $old$p_creation_options-'first_invoice'-'deposit_receipts'-'existing_deposit_voucher_ids'-'transfer_support_amount'$old$,
      $new$p_creation_options-'first_invoice'-'deposit_receipts'-'existing_deposit_voucher_ids'-'transfer_support_amount'-'transfer_support_source'$new$),
    ('public.sign_and_checkin_contract_draft_v1(uuid,uuid,integer,uuid,text,uuid,date,boolean,boolean,jsonb,jsonb,uuid,bigint,uuid[])'::regprocedure,
      $old$v_result:=public.create_contract_v2(v_payload,'draft-sign:'||d.id::text);$old$,
      $new$IF p_creation_options ? 'transfer_support_source' THEN
        v_payload:=v_payload||jsonb_build_object('transfer_support_source',p_creation_options->'transfer_support_source');
      END IF;
      v_result:=public.create_contract_v2(v_payload,'draft-sign:'||d.id::text);$new$)
  ) AS changes(fn, old_text, new_text) LOOP
    definition:=pg_get_functiondef(change.fn);
    IF length(definition)-length(replace(definition,change.old_text,'')) <> length(change.old_text) THEN
      RAISE EXCEPTION 'Unexpected function definition in %',change.fn;
    END IF;
    IF strpos(definition,change.new_text)=0 THEN
      replaced:=replace(definition,change.old_text,change.new_text);
      EXECUTE replaced;
    END IF;
  END LOOP;
END $patch$;
