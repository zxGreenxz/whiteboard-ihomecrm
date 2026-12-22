-- =====================================================================
-- Duyệt + chi, chi, đảo, huỷ nhiều phiếu cùng lúc trong một công ty: hết khoá chéo nhau (40P01).
--
-- VÌ SAO
--   «Chi nhanh» gửi 3 phiếu cùng lúc tới approve_and_post_income_expense_v2. Ngày 22/12/2026 nhật ký Postgres
--   production ghi 18 lần 40P01 ở hàm này trong chưa đầy 10 phút (giao dịch lỗi được lùi trọn, không ghi tiền hai lần).
--   Vòng chờ — đọc từ nhật ký, tái hiện bằng nhiều kết nối ở scripts/__tests__/ghi-so-khoa-cong-ty-truoc-sql.test.mjs:
--     1. authorize_tenant_action_v3 lấy dòng công ty FOR SHARE. Thân hàm đó ghi rõ hợp đồng gọi: phải gọi
--        lock_org_for_decision_v1 ở câu TRƯỚC — bốn hàm dưới đây chưa gọi;
--     2. ghi income_expense_postings kích trigger a00_rent_support_lifecycle (20260930113158), trigger gọi
--        lock_org_for_decision_v1 đòi FOR NO KEY UPDATE trên CHÍNH dòng công ty đó.
--   Hai lời gọi cùng giữ SHARE thì không bên nào nâng khoá được ⇒ chờ chéo, dù cùng sổ quỹ hay khác sổ quỹ.
--
-- LÀM GÌ
--   Bốn hàm dưới đây ghi bút toán khi mới giữ SHARE trên công ty, hoặc đã khoá sổ quỹ mà chưa khoá công ty. Thêm vào mỗi
--   hàm đúng MỘT câu: khoá công ty FOR NO KEY UPDATE ngay sau khi biết người gọi là thành viên công ty (hàm huỷ: hoặc
--   super admin). Thứ tự khoá của bốn hàm từ đây:
--       phiếu → công ty → sổ quỹ / bút toán / chứng từ.
--     public.approve_and_post_income_expense_v2             duyệt + chi
--     public.post_approved_income_expense_v2                chi phiếu đã duyệt; trước đây khoá sổ quỹ → công ty,
--                                                           ngược với hàm trên nên hai hàm cũng khoá chéo nhau
--     app_private.commission_reason_reverse_before_v1       thân của public.reverse_posted_income_expense_v2
--     app_private.commission_reason_cancel_flex_before_v1   thân của public.cancel_income_expense_flex_v1
--   Phiếu vẫn là khoá ĐẦU TIÊN: hơn 20 RPC duyệt / từ chối / huỷ / ghi chú đang khoá phiếu → công ty, đổi riêng bốn hàm
--   này thành công ty → phiếu sẽ tạo vòng chờ mới trên cùng một phiếu.
--   Phần còn lại của thân là nguyên văn production (pg_get_functiondef, 22/12/2026): không đổi chữ ký, quyền, phép
--   kiểm hay số tiền; chú thích thứ tự khoá trong post_approved_income_expense_v2 sửa theo thứ tự mới.
--
-- GIÁ PHẢI TRẢ
--   1. Lượt ghi sổ trong CÙNG công ty xếp hàng từ đầu hàm, thay vì từ lúc ghi bút toán như trước. Trong lúc đó, lệnh khác
--      cần khoá dòng công ty từ mức SHARE trở lên, kể cả hỏi quyền qua authorize_tenant_action_v3, ở công ty ấy cũng phải
--      chờ. Khác công ty không ảnh hưởng nhau.
--   2. Hàm khoá ngược chiều (sổ quỹ → công ty, hoặc công ty → phiếu) mà chạy trùng khoảnh khắc trên cùng sổ hay cùng phiếu
--      thì vẫn có thể gặp 40P01; bên thua được lùi trọn. Nhiều cặp đã vậy từ trước. Các cặp MỚI CÓ từ bản này, đo bằng
--      cách ép trùng thời điểm trên PostgreSQL 17:
--        · huỷ phiếu CHƯA chi với archive_cashbook_v1, set_cashbook_access_v2 (cùng sổ). Trước đây, khi người lập phiếu
--          hoặc chủ công ty huỷ, hàm chạm sổ quỹ trước; sau đó mới xin khoá công ty (phiếu chờ duyệt: trigger
--          z95_notify_ie_upd hỏi quyền người duyệt) hoặc thường không xin (phiếu đã duyệt), nên không ngược chiều;
--        · post_approved_income_expense_v2 với archive_cashbook_v1, set_cashbook_access_v2, ie_compat_insert_v2,
--          pay_utility_bill (cùng sổ). Hai hàm sau: lệnh INSERT phiếu khoá sổ quỹ trước qua trigger trg_ie_check_lock_ins,
--          tới lúc tự ghi sổ mới khoá công ty;
--        · duyệt + chi với set_cashbook_access_v2 (cùng sổ).
--      Cùng loại theo mã, chưa đo:
--        · huỷ phiếu chưa chi với các hàm chốt, mở lại, sửa số dư đầu của sổ quỹ;
--        · huỷ phiếu ĐÃ DUYỆT chưa chi với hàm khoá công ty trước phiếu như rent_support_salary_assign_before_v1 (cùng
--          phiếu); với phiếu chờ duyệt thì cặp này có từ trước;
--        · post_approved_income_expense_v2 với các hàm quản lý sổ quỹ còn lại, thanh lý hợp đồng, confirm_cash_handover,
--          pay_period_fee, pay_draft_fee_voucher, generate_recurring_vouchers;
--        · đảo với set_cashbook_access_v2.
--      Đây là những cặp đã thấy, không bảo đảm đủ. Đừng gỡ bằng cách chỉ khoá công ty khi phiếu đã ghi sổ: đã thử, bốn hàm
--      lại khoá chéo nhau.
--
-- CHƯA SỬA Ở ĐÂY (có từ trước, cùng gốc: giữ SHARE rồi nâng khoá)
--   · create_income_expense_v1, và create_company_wallet_voucher gọi nó: phiếu sinh ra đã duyệt và có sổ quỹ thì trigger
--     tự ghi sổ (a85, a85b) đòi nâng khoá, nên hai lượt lập phiếu cùng lúc vẫn khoá chéo nhau được.
--   · record_invoice_collection_v5, reverse_invoice_collection_v5, reverse_invoice_payment_v3 nâng khoá ngay trong thân;
--     undo_invoice_payment_compat_v1 gọi reverse_invoice_payment_v3.
--   Nhật ký Postgres production từ 17 giờ 15/12 tới 16 giờ 22/12/2026 không có ca 40P01 nào ở các hàm này.
-- =====================================================================

BEGIN;

DO $kiem_truoc$
DECLARE
  r record;
  f record;
BEGIN
  -- Câu thêm vào chỉ chữa được 40P01 khi hàm khoá công ty lấy đúng mức mà trigger ghi bút toán sẽ đòi.
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
                  WHERE p.oid = pg_catalog.to_regprocedure('app_private.lock_org_for_decision_v1(uuid)')
                    AND p.prosrc ~* 'for\s+no\s+key\s+update\s*;?\s*$') THEN
    RAISE EXCEPTION 'lock_org_for_decision_v1 không còn khoá công ty FOR NO KEY UPDATE — rà lại trước khi áp' USING ERRCODE = '55000';
  END IF;
  FOR r IN SELECT * FROM (VALUES
    ('public.approve_and_post_income_expense_v2(jsonb)', '20fe3cb99668dc5f283ec4a3a5018996', '342cdd182fd1687abd0290e3cd0f72e3', '{"search_path=pg_catalog, public, app_private"}', 'authenticated,service_role'),
    ('public.post_approved_income_expense_v2(jsonb)', '6e25865cd1aec905360b2ef3b67186c3', 'c4a559f8572fba51044b15d22106a96a', '{"search_path=pg_catalog, public, app_private"}', 'authenticated,service_role'),
    ('app_private.commission_reason_reverse_before_v1(uuid,uuid,date,text,text)', 'aaf92651f1666bb8fbff41766791f60a', 'ceb43a476339c7a4a14761f67986fdbc', '{"search_path=pg_catalog, public, app_private"}', ''),
    ('app_private.commission_reason_cancel_flex_before_v1(uuid,text,bigint,bigint)', '7a27b74acb537bf89973bd67980ee30f', 'ac13f9b286acc92534b7d2448b1750f7', '{"search_path=pg_catalog, app_private, public"}', '')
  ) AS t(ham, md5_cu, md5_moi, cau_hinh, quyen) LOOP
    SELECT md5(replace(p.prosrc, chr(13), '')) AS than, p.prosecdef AS bao_mat, p.proconfig::text AS cau_hinh,
           COALESCE((SELECT string_agg(g.vai, ',' ORDER BY g.vai)
                       FROM (SELECT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_catalog.pg_get_userbyid(a.grantee)::text END AS vai
                               FROM pg_catalog.aclexplode(COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
                              WHERE a.privilege_type = 'EXECUTE' AND a.grantee <> p.proowner) g), '') AS quyen
      INTO f FROM pg_catalog.pg_proc p WHERE p.oid = pg_catalog.to_regprocedure(r.ham);
    IF NOT FOUND OR f.than NOT IN (r.md5_cu, r.md5_moi) THEN
      RAISE EXCEPTION 'Thân % không phải bản production đã rà ngày 22/12/2026 — lấy lại định nghĩa rồi rà lại, không đè', r.ham USING ERRCODE = '55000';
    END IF;
    IF NOT f.bao_mat OR f.cau_hinh IS DISTINCT FROM r.cau_hinh THEN
      RAISE EXCEPTION '% lệch SECURITY / search_path so với production', r.ham USING ERRCODE = '55000';
    END IF;
    -- Thiếu quyền ⇒ PR khác vừa thu; dư quyền (database dựng lại từ baseline --no-acl) thì REVOKE/GRANT bên dưới kéo về đúng.
    IF r.quyen <> '' AND NOT string_to_array(f.quyen, ',') @> string_to_array(r.quyen, ',') THEN
      RAISE EXCEPTION '% thiếu quyền EXECUTE so với production (đang có: %)', r.ham, f.quyen USING ERRCODE = '55000';
    END IF;
  END LOOP;
END
$kiem_truoc$;

CREATE OR REPLACE FUNCTION public.approve_and_post_income_expense_v2(input jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_uid uuid;
  v_mid uuid;
  v_ie public.income_expenses;
  v_voucher uuid := (input->>'subjectId')::uuid;
  v_cashbook uuid := (input->>'cashbookId')::uuid;
  v_posted_on date := (input->>'postedOn')::date;
  v_idem text := input->>'idempotencyKey';
  v_exp_appr bigint := (input->>'expectedApprovalVersion')::bigint;
  v_exp_post bigint := (input->>'expectedPostingVersion')::bigint;
  v_evidence uuid[] := ARRAY(SELECT jsonb_array_elements_text(COALESCE(input->'evidenceIds','[]'::jsonb))::uuid);
  v_hash text := md5(input::text);
  v_op app_private.canonical_write_operations;
  v_posting_id uuid;
  v_new_appr bigint;
  v_new_post bigint;
  v_commission_post_context uuid;
  v_resp jsonb;
BEGIN
  IF COALESCE(input->>'subjectKind','VOUCHER') <> 'VOUCHER' THEN
    RAISE EXCEPTION 'approve_and_post_income_expense_v2: only VOUCHER subjects are supported here' USING ERRCODE = '22023';
  END IF;
  IF v_voucher IS NULL OR v_cashbook IS NULL OR v_posted_on IS NULL OR v_idem IS NULL THEN
    RAISE EXCEPTION 'approve_and_post_income_expense_v2: subjectId, cashbookId, postedOn, idempotencyKey are required' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_ie FROM public.income_expenses ie WHERE ie.id = v_voucher FOR UPDATE;
  IF NOT FOUND OR v_ie.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'approve_and_post_income_expense_v2: voucher % not found', v_voucher USING ERRCODE = 'P0002';
  END IF;

  SELECT r.user_id, r.membership_id INTO v_uid, v_mid
  FROM app_private.resolve_finance_actor_v2(v_ie.organization_id) r;

  -- khoa-cong-ty-truoc-so-quy-v1: thứ tự khoá chung của các hàm ghi sổ / đảo / huỷ phiếu là PHIẾU, CÔNG TY rồi mới
  -- tới sổ quỹ, bút toán, chứng từ. Khoá công ty ngay ở mức FOR NO KEY UPDATE: authorize_tenant_action_v3 bên dưới
  -- chỉ lấy FOR SHARE, còn trigger a00_rent_support_lifecycle lúc ghi bút toán đòi FOR NO KEY UPDATE trên cùng dòng;
  -- hai lời gọi cùng giữ SHARE rồi cùng nâng khoá thì chờ chéo nhau (40P01).
  PERFORM app_private.lock_org_for_decision_v1(v_ie.organization_id);

  v_op := app_private.finance_v2_begin_canonical_op(
    v_ie.organization_id, 'income_expense.approve_and_post.v2', v_voucher::text, v_uid, v_mid,
    v_idem, v_hash, v_voucher);
  IF v_op.completed_at IS NOT NULL THEN
    RETURN COALESCE(v_op.response_payload, '{}'::jsonb);
  END IF;

  PERFORM app_private.assert_income_expense_flow_owner_v2(v_voucher, 'CANONICAL_INCOME_EXPENSE');

  -- Approver capability + committed birth boundary.
  IF NOT (SELECT allowed FROM app_private.authorize_tenant_action_v3(
            v_uid, v_ie.organization_id, 'income_expenses.approve', v_ie.building_id, NULL)) THEN
    RAISE EXCEPTION 'approve_and_post_income_expense_v2: income_expenses.approve required in scope' USING ERRCODE = '42501';
  END IF;
  PERFORM app_private.assert_committed_birth_boundary_v2(v_ie.birth_operation_id, v_voucher);

  -- Lock cashbook + CUSTODIAN of the exact cashbook.
  PERFORM 1 FROM public.accounts a WHERE a.id = v_cashbook AND a.organization_id = v_ie.organization_id
    AND a.deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'approve_and_post_income_expense_v2: cashbook % not found', v_cashbook USING ERRCODE = '42501';
  END IF;
  PERFORM app_private.assert_cashbook_access_v2(v_ie.organization_id, v_cashbook, 'CUSTODIAN', v_mid);

  IF v_ie.posting_mode IS DISTINCT FROM 'CASHBOOK' THEN
    RAISE EXCEPTION 'approve_and_post_income_expense_v2: only CASHBOOK vouchers can be posted' USING ERRCODE = '55000';
  END IF;
  IF v_ie.approval_status IS DISTINCT FROM 'UNAPPROVED' OR COALESCE(v_ie.review_state, '') NOT IN ('PENDING','CHANGES_REQUESTED')
     OR v_ie.posting_status IS DISTINCT FROM 'UNPOSTED' THEN
    RAISE EXCEPTION 'approve_and_post_income_expense_v2: voucher not approvable+postable (%, %, %)',
      v_ie.approval_status, v_ie.review_state, v_ie.posting_status USING ERRCODE = '55000';
  END IF;
  IF v_ie.approval_version <> v_exp_appr OR v_ie.posting_version <> v_exp_post THEN
    RAISE EXCEPTION 'approve_and_post_income_expense_v2: version mismatch' USING ERRCODE = '55000';
  END IF;
  IF NOT app_private.finance_v2_is_cashbook_period_open(v_ie.organization_id, v_cashbook, v_posted_on) THEN
    RAISE EXCEPTION 'approve_and_post_income_expense_v2: posted_on % is inside a locked cashbook period', v_posted_on USING ERRCODE = '55000';
  END IF;

  v_new_appr := v_ie.approval_version + 1;
  UPDATE public.income_expenses ie
     SET approval_status = 'APPROVED', approved_by = v_uid, approved_at = now(),
         review_state = 'RESOLVED', approval_version = v_new_appr, updated_at = now()
   WHERE ie.id = v_voucher;
  -- Reload with the fresh approval_version so the posting snapshots it.
  SELECT * INTO v_ie FROM public.income_expenses ie WHERE ie.id = v_voucher;

  UPDATE public.approval_requests ar
     SET state = 'APPROVED', outcome_kind = 'APPROVED',
         closed_by_membership_id = v_mid, closed_at = now()
   WHERE ar.organization_id = v_ie.organization_id
     AND ar.subject_type = 'INCOME_EXPENSE' AND ar.subject_id = v_voucher
     AND ar.state = 'PENDING_APPROVAL';

  v_posting_id := app_private.finance_v2_post_manual_voucher(
    v_ie, v_uid, v_mid, v_cashbook, v_posted_on, v_evidence, v_idem);


  -- commission-canonical-first-post-v1: private context after successful posting.
  -- Never accept a client reason/context; ordinary first payment is not an edit.
  IF v_ie.posting_status = 'UNPOSTED' AND app_private.is_commission_voucher_v1(v_voucher) THEN
    v_commission_post_context := app_private.begin_commission_reason_v1(
      v_voucher, v_ie.contract_id, v_ie.commission_kind, 'POST', NULL);
  END IF;
  v_new_post := v_ie.posting_version + 1;
  UPDATE public.income_expenses ie
     SET active_posting_id_v2 = v_posting_id, posting_status = 'POSTED',
         -- 7ah: stamp so quy TIEN THAT SU DI QUA len header (het "-" va het so sai)
         account_id = v_cashbook,
         posting_id = v_posting_id, posted_at_v2 = now(),
         posting_version = v_new_post, updated_at = now()
   WHERE ie.id = v_voucher;


  DELETE FROM app_private.commission_reason_contexts WHERE context_id = v_commission_post_context;
  v_resp := jsonb_build_object('voucherId', v_voucher, 'postingId', v_posting_id,
                               'approvalStatus', 'APPROVED', 'postingStatus', 'POSTED',
                               'approvalVersion', v_new_appr, 'postingVersion', v_new_post);
  PERFORM app_private.finance_v2_finish_canonical_op(
    v_ie.organization_id, 'income_expense.approve_and_post.v2', v_voucher::text, v_uid, v_idem, v_voucher,
    v_resp, 'APPROVED_AND_POSTED', v_ie.review_version, v_new_appr, v_new_post);
  PERFORM app_private.finance_v2_log_event(v_ie.organization_id, 'income_expense.approve_and_post.v2', v_voucher, v_uid, v_idem);
  RETURN v_resp;
END
$function$;
REVOKE ALL ON FUNCTION public.approve_and_post_income_expense_v2(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.approve_and_post_income_expense_v2(jsonb) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.post_approved_income_expense_v2(input jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_uid uuid;
  v_mid uuid;
  v_ie public.income_expenses;
  v_voucher uuid := (input->>'subjectId')::uuid;
  v_cashbook uuid := (input->>'cashbookId')::uuid;
  v_posted_on date := (input->>'postedOn')::date;
  v_idem text := input->>'idempotencyKey';
  v_exp_appr bigint := (input->>'expectedApprovalVersion')::bigint;
  v_exp_post bigint := (input->>'expectedPostingVersion')::bigint;
  v_evidence uuid[] := ARRAY(SELECT jsonb_array_elements_text(COALESCE(input->'evidenceIds','[]'::jsonb))::uuid);
  v_hash text := md5(input::text);
  v_op app_private.canonical_write_operations;
  v_posting_id uuid;
  v_new_post bigint;
  v_commission_post_context uuid;
  v_resp jsonb;
  v_live_posting uuid;
BEGIN
  IF COALESCE(input->>'subjectKind','VOUCHER') <> 'VOUCHER' THEN
    RAISE EXCEPTION 'post_approved_income_expense_v2: only VOUCHER subjects are supported here' USING ERRCODE = '22023';
  END IF;
  IF v_voucher IS NULL OR v_cashbook IS NULL OR v_posted_on IS NULL OR v_idem IS NULL THEN
    RAISE EXCEPTION 'post_approved_income_expense_v2: subjectId, cashbookId, postedOn, idempotencyKey are required' USING ERRCODE = '22023';
  END IF;

  -- Fixed lock order: voucher, then organization, then cashbook account.
  SELECT * INTO v_ie FROM public.income_expenses ie WHERE ie.id = v_voucher FOR UPDATE;
  IF NOT FOUND OR v_ie.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'post_approved_income_expense_v2: voucher % not found', v_voucher USING ERRCODE = 'P0002';
  END IF;

  SELECT r.user_id, r.membership_id INTO v_uid, v_mid
  FROM app_private.resolve_finance_actor_v2(v_ie.organization_id) r;

  -- khoa-cong-ty-truoc-so-quy-v1: cùng thứ tự với approve_and_post_income_expense_v2 (lý do ghi ở đó).
  PERFORM app_private.lock_org_for_decision_v1(v_ie.organization_id);

  v_op := app_private.finance_v2_begin_canonical_op(
    v_ie.organization_id, 'income_expense.post.v2', v_voucher::text, v_uid, v_mid,
    v_idem, v_hash, v_voucher);
  IF v_op.completed_at IS NOT NULL THEN
    RETURN COALESCE(v_op.response_payload, '{}'::jsonb);
  END IF;

  PERFORM app_private.assert_income_expense_flow_owner_v2(v_voucher, 'CANONICAL_INCOME_EXPENSE');

  PERFORM 1 FROM public.accounts a WHERE a.id = v_cashbook AND a.organization_id = v_ie.organization_id
    AND a.deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'post_approved_income_expense_v2: cashbook % not found', v_cashbook USING ERRCODE = '42501';
  END IF;

  -- CUSTODIAN of the exact cashbook; no approve capability needed.
  PERFORM app_private.assert_cashbook_access_v2(v_ie.organization_id, v_cashbook, 'CUSTODIAN', v_mid);

  IF v_ie.posting_mode IS DISTINCT FROM 'CASHBOOK' THEN
    RAISE EXCEPTION 'post_approved_income_expense_v2: only CASHBOOK vouchers can be posted' USING ERRCODE = '55000';
  END IF;

  -- CHỐT CHẶN GHI SỔ TRÙNG (bổ sung 02/08/2026).
  -- Cờ header từng bị backfill 23/07 bỏ quên (POSTING có thật nhưng
  -- posting_status = UNPOSTED/NULL), nên chỉ tin cờ là chưa đủ: hỏi thẳng SỰ
  -- THẬT ở bảng bút toán. Còn bút toán POSTING nào chưa bị đảo ⇒ tiền đã nằm
  -- trong sổ, ghi tiếp là nhân đôi.
  SELECT p.id INTO v_live_posting
  FROM public.income_expense_postings p
  WHERE p.voucher_id = v_voucher
    AND p.event_kind = 'POSTING'
    AND NOT EXISTS (
      SELECT 1 FROM public.income_expense_postings r
      WHERE r.reversal_of_id = p.id)
  LIMIT 1;
  IF v_live_posting IS NOT NULL THEN
    RAISE EXCEPTION 'Phiếu này đã có bút toán ghi sổ (%) chưa bị đảo — tiền đã nằm trong sổ, không ghi sổ lần nữa. Muốn ghi lại thì đảo bút toán cũ trước.',
      v_live_posting USING ERRCODE = '55000';
  END IF;

  -- COALESCE để nhánh NULL không lọt: `NULL NOT IN (...)` ra NULL, không phải TRUE.
  IF v_ie.approval_status <> 'APPROVED'
     OR COALESCE(v_ie.posting_status, 'X') NOT IN ('UNPOSTED', 'REVERSED') THEN
    RAISE EXCEPTION 'post_approved_income_expense_v2: voucher must be APPROVED + UNPOSTED/REVERSED (%, %)',
      v_ie.approval_status, COALESCE(v_ie.posting_status, '(null)') USING ERRCODE = '55000';
  END IF;
  IF v_ie.approval_version <> v_exp_appr OR v_ie.posting_version <> v_exp_post THEN
    RAISE EXCEPTION 'post_approved_income_expense_v2: version mismatch' USING ERRCODE = '55000';
  END IF;
  IF NOT app_private.finance_v2_is_cashbook_period_open(v_ie.organization_id, v_cashbook, v_posted_on) THEN
    RAISE EXCEPTION 'post_approved_income_expense_v2: posted_on % is inside a locked cashbook period', v_posted_on USING ERRCODE = '55000';
  END IF;

  v_posting_id := app_private.finance_v2_post_manual_voucher(
    v_ie, v_uid, v_mid, v_cashbook, v_posted_on, v_evidence, v_idem);


  -- commission-canonical-first-post-v1: private context after successful posting.
  -- Never accept a client reason/context; ordinary first payment is not an edit.
  IF v_ie.posting_status = 'UNPOSTED' AND app_private.is_commission_voucher_v1(v_voucher) THEN
    v_commission_post_context := app_private.begin_commission_reason_v1(
      v_voucher, v_ie.contract_id, v_ie.commission_kind, 'POST', NULL);
  END IF;
  v_new_post := v_ie.posting_version + 1;
  UPDATE public.income_expenses ie
     SET active_posting_id_v2 = v_posting_id, posting_status = 'POSTED',
         -- 7ah: stamp so quy TIEN THAT SU DI QUA len header (het "-" va het so sai)
         account_id = v_cashbook,
         reversed_by_posting_id = NULL,
         posting_id = v_posting_id, posted_at_v2 = now(),
         posting_version = v_new_post, updated_at = now()
   WHERE ie.id = v_voucher;


  DELETE FROM app_private.commission_reason_contexts WHERE context_id = v_commission_post_context;
  v_resp := jsonb_build_object('voucherId', v_voucher, 'postingId', v_posting_id,
                               'postingStatus', 'POSTED', 'postingVersion', v_new_post);
  PERFORM app_private.finance_v2_finish_canonical_op(
    v_ie.organization_id, 'income_expense.post.v2', v_voucher::text, v_uid, v_idem, v_voucher,
    v_resp, 'POSTED', v_ie.review_version, v_ie.approval_version, v_new_post);
  PERFORM app_private.finance_v2_log_event(v_ie.organization_id, 'income_expense.post.v2', v_voucher, v_uid, v_idem);
  RETURN v_resp;
END
$function$;
REVOKE ALL ON FUNCTION public.post_approved_income_expense_v2(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.post_approved_income_expense_v2(jsonb) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION app_private.commission_reason_reverse_before_v1(p_voucher uuid, p_cashbook uuid, p_posted_on date, p_reason text, p_idempotency_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_uid uuid; v_mid uuid; v_ie public.income_expenses;
  v_orig public.income_expense_postings;
  v_hash text := md5(jsonb_build_object('v', p_voucher, 'cb', p_cashbook, 'on', p_posted_on, 'r', p_reason)::text);
  v_op app_private.canonical_write_operations;
  v_rev_id uuid := gen_random_uuid();
  v_line record;
  v_new_post bigint;
  v_resp jsonb;
BEGIN
  IF p_reason IS NULL OR length(btrim(p_reason)) = 0 THEN
    RAISE EXCEPTION 'reverse_posted_income_expense_v2: reason is required' USING ERRCODE = '22023';
  END IF;
  IF p_cashbook IS NULL OR p_posted_on IS NULL OR p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'reverse_posted_income_expense_v2: cashbook, postedOn and idempotency key are required' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_ie FROM public.income_expenses ie WHERE ie.id = p_voucher FOR UPDATE;
  IF NOT FOUND OR v_ie.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'reverse_posted_income_expense_v2: voucher % not found', p_voucher USING ERRCODE = 'P0002';
  END IF;
  SELECT r.user_id, r.membership_id INTO v_uid, v_mid FROM app_private.resolve_finance_actor_v2(v_ie.organization_id) r;

  -- khoa-cong-ty-truoc-so-quy-v1: cùng thứ tự với approve_and_post_income_expense_v2 (lý do ghi ở đó).
  PERFORM app_private.lock_org_for_decision_v1(v_ie.organization_id);

  PERFORM app_private.reservation_authorize_reversal_v1(p_voucher,p_cashbook);
  v_op := app_private.finance_v2_begin_canonical_op(
    v_ie.organization_id, 'income_expense.reverse.v2', p_voucher::text, v_uid, v_mid,
    p_idempotency_key, v_hash, p_voucher);
  IF v_op.completed_at IS NOT NULL THEN RETURN COALESCE(v_op.response_payload, '{}'::jsonb); END IF;

  PERFORM app_private.assert_income_expense_flow_owner_v2(p_voucher, 'CANONICAL_INCOME_EXPENSE');

  -- Reverse capability + CUSTODIAN of the exact cashbook.
  IF NOT (SELECT allowed FROM app_private.authorize_tenant_action_v3(
            v_uid, v_ie.organization_id, 'income_expenses.reverse', v_ie.building_id, NULL)) THEN
    RAISE EXCEPTION 'reverse_posted_income_expense_v2: income_expenses.reverse required in scope' USING ERRCODE = '42501';
  END IF;
  PERFORM 1 FROM public.accounts a WHERE a.id = p_cashbook AND a.organization_id = v_ie.organization_id
    AND a.deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'reverse_posted_income_expense_v2: cashbook % not found', p_cashbook USING ERRCODE = '42501';
  END IF;
  PERFORM app_private.assert_cashbook_access_v2(v_ie.organization_id, p_cashbook, 'CUSTODIAN', v_mid);

  IF v_ie.approval_status <> 'APPROVED' OR v_ie.posting_status <> 'POSTED' OR v_ie.active_posting_id_v2 IS NULL THEN
    RAISE EXCEPTION 'reverse_posted_income_expense_v2: only an APPROVED+POSTED voucher can be reversed (%, %)',
      v_ie.approval_status, v_ie.posting_status USING ERRCODE = '55000';
  END IF;
  IF NOT app_private.finance_v2_is_cashbook_period_open(v_ie.organization_id, p_cashbook, p_posted_on) THEN
    RAISE EXCEPTION 'reverse_posted_income_expense_v2: posted_on % is inside a locked cashbook period', p_posted_on USING ERRCODE = '55000';
  END IF;

  SELECT * INTO v_orig FROM public.income_expense_postings p WHERE p.id = v_ie.active_posting_id_v2 FOR UPDATE;
  IF NOT FOUND OR v_orig.event_kind <> 'POSTING' THEN
    RAISE EXCEPTION 'reverse_posted_income_expense_v2: active posting not found for voucher %', p_voucher USING ERRCODE = '55000';
  END IF;
  IF v_orig.account_id <> p_cashbook THEN
    RAISE EXCEPTION 'reverse_posted_income_expense_v2: cashbook does not match the original posting' USING ERRCODE = '55000';
  END IF;

  -- New REVERSAL event (original is never mutated).
  INSERT INTO public.income_expense_postings (
    id, organization_id, voucher_id, posting_subject_kind, posting_subject_id,
    direction, account_id, gross_amount, voucher_amount_snapshot, amount_basis,
    net_cash_effect, posted_on, posted_by_membership_id, posted_by_user_id,
    approval_version, event_kind, idempotency_key, source_kind, posting_generation,
    reversal_of_id, reversal_reason, created_at
  ) VALUES (
    v_rev_id, v_orig.organization_id, v_orig.voucher_id, v_orig.posting_subject_kind, v_orig.posting_subject_id,
    v_orig.direction, v_orig.account_id, v_orig.gross_amount, v_orig.voucher_amount_snapshot, v_orig.amount_basis,
    -v_orig.net_cash_effect, p_posted_on, v_mid, v_uid,
    v_orig.approval_version, 'REVERSAL', p_idempotency_key || ':reversal', 'MANUAL', v_orig.posting_generation,
    v_orig.id, p_reason, now()
  );

  -- Opposing signed lines for every original line.
  FOR v_line IN
    SELECT * FROM public.income_expense_posting_lines l WHERE l.posting_id = v_orig.id
  LOOP
    INSERT INTO public.income_expense_posting_lines (
      id, organization_id, posting_id, account_id, line_kind, signed_amount, created_at
    ) VALUES (
      gen_random_uuid(), v_line.organization_id, v_rev_id, v_line.account_id, 'REVERSAL', -v_line.signed_amount, now()
    );
  END LOOP;

  v_new_post := v_ie.posting_version + 1;
  UPDATE public.income_expenses ie
     SET active_posting_id_v2 = NULL, posting_status = 'REVERSED',
         reversed_by_posting_id = v_rev_id, posting_version = v_new_post, updated_at = now()
   WHERE ie.id = p_voucher;

  v_resp := jsonb_build_object('voucherId', p_voucher, 'reversalPostingId', v_rev_id,
                               'postingStatus', 'REVERSED', 'postingVersion', v_new_post);
  PERFORM app_private.finance_v2_finish_canonical_op(
    v_ie.organization_id, 'income_expense.reverse.v2', p_voucher::text, v_uid, p_idempotency_key,
    p_voucher, v_resp, 'REVERSED', v_ie.review_version, v_ie.approval_version, v_new_post);
  PERFORM app_private.finance_v2_log_event(v_ie.organization_id, 'income_expense.reverse.v2', p_voucher, v_uid, p_idempotency_key);
  RETURN v_resp;
END
$function$;
REVOKE ALL ON FUNCTION app_private.commission_reason_reverse_before_v1(uuid,uuid,date,text,text) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION app_private.commission_reason_cancel_flex_before_v1(p_voucher uuid, p_reason text, p_expected_approval_version bigint DEFAULT NULL::bigint, p_expected_posting_version bigint DEFAULT NULL::bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'app_private', 'public'
AS $function$
DECLARE
  v public.income_expenses%ROWTYPE;
  v_actor uuid := auth.uid();
  v_membership uuid;
  v_is_super boolean;
  v_reason text := btrim(COALESCE(p_reason, ''));
  v_active public.income_expense_postings%ROWTYPE;
  v_rev uuid;
  v_sum numeric;
  v_kind text;
  v_next_posting text;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'Chưa đăng nhập' USING ERRCODE = '42501'; END IF;
  IF char_length(v_reason) < 8 THEN
    RAISE EXCEPTION 'Phải ghi lý do huỷ (ít nhất 8 ký tự) để còn đối soát về sau.'
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v FROM public.income_expenses WHERE id = p_voucher AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Phiếu không tồn tại' USING ERRCODE = 'P0002'; END IF;

  -- Kiểm THÀNH VIÊN ngay sau khi tìm thấy phiếu: mọi thông điệp phía dưới
  -- (đã huỷ chưa, system_source gì, tên sổ quỹ, ngày chốt) đều là thông tin
  -- của tổ chức sở hữu phiếu — người ngoài không được nghe.
  IF NOT public.is_super_admin() AND NOT EXISTS (
    SELECT 1 FROM public.organization_memberships m0
     WHERE m0.user_id = v_actor AND m0.organization_id = v.organization_id
       AND m0.status = 'ACTIVE'
  ) THEN
    RAISE EXCEPTION 'Không thuộc tổ chức của phiếu' USING ERRCODE = '42501';
  END IF;

  IF v.approval_status = 'CANCELLED' THEN
    RETURN jsonb_build_object('id', p_voucher, 'changed', false, 'reason', 'đã huỷ trước đó');
  END IF;

  -- khoa-cong-ty-truoc-so-quy-v1: cùng thứ tự với approve_and_post_income_expense_v2 (lý do ghi ở đó).
  PERFORM app_private.lock_org_for_decision_v1(v.organization_id);

  IF NOT app_private.ie_flex_mode_enabled_v1(v.organization_id) THEN
    RAISE EXCEPTION '[STRICT_MODE] Tổ chức đang bật Chuẩn kế toán — dùng đường Hoàn tác rồi Huỷ như cũ.'
      USING ERRCODE = '55000';
  END IF;

  PERFORM app_private.assert_manual_voucher_v1(p_voucher, 'huỷ');
  PERFORM app_private.assert_period_open_for_edit_v1(p_voucher, 'huỷ');

  v_is_super := public.is_super_admin();
  SELECT m.id INTO v_membership FROM public.organization_memberships m
   WHERE m.user_id = v_actor AND m.organization_id = v.organization_id AND m.status = 'ACTIVE' LIMIT 1;
  IF v_membership IS NULL AND NOT v_is_super THEN
    RAISE EXCEPTION 'Không thuộc tổ chức của phiếu' USING ERRCODE = '42501';
  END IF;

  -- Quyền: huỷ thu chi trên toà + đang GIỮ đúng sổ. Chủ tổ chức / super admin
  -- được vào thẳng (quyết định #4). Chế độ linh hoạt nới TRẠNG THÁI, không nới
  -- quyền: income_expenses.cancel vẫn là điều kiện như đường cũ.
  -- Người TẠO phiếu được huỷ phiếu của chính mình (yêu cầu của chủ 29/07).
  IF NOT v_is_super AND NOT app_private.is_org_owner_v1(v.organization_id, v_actor)
     AND v.user_id IS DISTINCT FROM v_actor THEN
    DECLARE v_allowed boolean;
    BEGIN
      SELECT allowed INTO v_allowed FROM app_private.authorize_tenant_action_v3(
        v_actor, v.organization_id, 'income_expenses.cancel', v.building_id, v.account_id);
      IF NOT COALESCE(v_allowed, false) THEN
        RAISE EXCEPTION 'Không có quyền huỷ phiếu thu chi trên toà này' USING ERRCODE = '42501';
      END IF;
      IF v.account_id IS NOT NULL THEN
        PERFORM app_private.assert_cashbook_access_v2(
          v.organization_id, v.account_id, 'CUSTODIAN', v_membership);
      END IF;
    END;
  END IF;

  IF COALESCE(v.has_restricted_item, false)
     AND v.user_id IS DISTINCT FROM v_actor
     AND NOT public.can_view_restricted_ie() AND NOT v_is_super THEN
    RAISE EXCEPTION 'Phiếu chứa hạng mục hạn chế — không có quyền huỷ' USING ERRCODE = '42501';
  END IF;

  IF p_expected_approval_version IS NOT NULL
     AND COALESCE(v.approval_version, 1) <> p_expected_approval_version THEN
    RAISE EXCEPTION 'Phiếu vừa được người khác thay đổi — hãy tải lại' USING ERRCODE = 'PT409';
  END IF;
  IF p_expected_posting_version IS NOT NULL
     AND COALESCE(v.posting_version, 1) <> p_expected_posting_version THEN
    RAISE EXCEPTION 'Phiếu vừa được người khác ghi sổ — hãy tải lại' USING ERRCODE = 'PT409';
  END IF;

  -- Token: vừa qua được trigger đóng băng, vừa TẮT cầu a85 để nó không đảo
  -- chồng lên bút toán mà hàm này sắp tự viết.
  INSERT INTO app_private.ie_transition_authorization (income_expense_id, xid, purpose)
  VALUES (p_voucher, pg_current_xact_id(), 'FINANCE_V2_LIFECYCLE')
  ON CONFLICT (income_expense_id) DO UPDATE
    SET xid = excluded.xid, purpose = excluded.purpose, granted_at = now();

  v_kind := 'CANCELLED_UNPOSTED';
  v_next_posting := CASE WHEN v.posting_mode = 'NON_CASH' THEN 'NOT_APPLICABLE' ELSE 'UNPOSTED' END;

  IF COALESCE(v.posting_status, 'UNPOSTED') = 'POSTED' THEN
    SELECT * INTO v_active FROM public.income_expense_postings p
     WHERE p.id = v.active_posting_id_v2 FOR UPDATE;

    IF v_active.id IS NULL THEN
      -- Phiếu POSTED mà con trỏ rỗng là ca thật: nhánh BRIDGE_UNRESOLVED_POSTER
      -- của cầu a85 ghi dòng ngoại lệ rồi trả về mà không tạo posting.
      RAISE EXCEPTION 'Phiếu ghi nhận đã ghi sổ nhưng không tìm thấy bút toán gốc — báo quản trị trước khi huỷ.'
        USING ERRCODE = '55000';
    END IF;
    IF v_active.event_kind <> 'POSTING' THEN
      RAISE EXCEPTION 'Bút toán đang trỏ tới không phải bút toán gốc' USING ERRCODE = '55000';
    END IF;

    INSERT INTO public.income_expense_postings
      (organization_id, voucher_id, posting_subject_kind, posting_subject_id, direction,
       account_id, gross_amount, voucher_amount_snapshot, amount_basis, net_cash_effect,
       posted_on, posted_by_membership_id, posted_by_user_id, approval_version,
       event_kind, idempotency_key, source_kind, posting_generation, reversal_of_id, reversal_reason)
    VALUES
      (v_active.organization_id, v_active.voucher_id, v_active.posting_subject_kind,
       v_active.posting_subject_id, v_active.direction, v_active.account_id,
       v_active.gross_amount, v_active.voucher_amount_snapshot, v_active.amount_basis,
       -v_active.net_cash_effect, public.org_today_v1(NULL),
       COALESCE(v_membership, v_active.posted_by_membership_id), v_actor,
       COALESCE(v.approval_version, 1), 'REVERSAL',
       'flexcancel:' || v_active.id::text, 'MANUAL', v_active.posting_generation,
       v_active.id, v_reason)
    RETURNING id INTO v_rev;

    INSERT INTO public.income_expense_posting_lines
      (organization_id, posting_id, account_id, line_kind, signed_amount)
    SELECT l.organization_id, v_rev, l.account_id, 'REVERSAL', -l.signed_amount
    FROM public.income_expense_posting_lines l
    WHERE l.posting_id = v_active.id;

    -- Hậu điều kiện: mọi bút toán của phiếu này phải triệt tiêu về 0.
    SELECT COALESCE(sum(l.signed_amount), 0) INTO v_sum
    FROM public.income_expense_posting_lines l
    JOIN public.income_expense_postings p ON p.id = l.posting_id
    WHERE p.posting_subject_kind = 'VOUCHER' AND p.posting_subject_id = p_voucher;
    IF v_sum <> 0 THEN
      RAISE EXCEPTION 'Huỷ phiếu nhưng bút toán không triệt tiêu (còn lệch %) — dừng lại', v_sum
        USING ERRCODE = '55000';
    END IF;

    v_kind := 'CANCELLED_AFTER_POSTING';
    v_next_posting := 'REVERSED';
  END IF;

  UPDATE public.income_expenses SET
    approval_status = 'CANCELLED',
    review_state = 'RESOLVED',
    posting_status = v_next_posting,
    cancellation_kind = v_kind,
    active_posting_id_v2 = CASE WHEN v_rev IS NOT NULL THEN NULL ELSE active_posting_id_v2 END,
    reversed_by_posting_id = COALESCE(v_rev, reversed_by_posting_id),
    approval_version = COALESCE(approval_version, 1) + 1,
    posting_version = COALESCE(posting_version, 1) + CASE WHEN v_rev IS NOT NULL THEN 1 ELSE 0 END
  WHERE id = p_voucher;

  DELETE FROM app_private.ie_transition_authorization WHERE income_expense_id = p_voucher;

  INSERT INTO app_private.income_expense_cancellations
    (income_expense_id, organization_id, cancelled_by, cancel_reason, cancellation_kind,
     created_at_snap, approved_at_snap, amount_snap, cashbook_snap)
  VALUES
    (p_voucher, v.organization_id, v_actor, v_reason, v_kind,
     v.created_at, v.approved_at, v.total_amount, v.account_id)
  ON CONFLICT (income_expense_id) DO NOTHING;

  PERFORM app_private.append_income_expense_event_v1(
    v.organization_id, p_voucher, 'CANCELLED', v_actor, NULL,
    v.approval_status, 'CANCELLED', v_reason);

  RETURN jsonb_build_object(
    'id', p_voucher, 'changed', true,
    'cancellation_kind', v_kind,
    'reversal_posting_id', v_rev
  );
END
$function$;
REVOKE ALL ON FUNCTION app_private.commission_reason_cancel_flex_before_v1(uuid,text,bigint,bigint) FROM PUBLIC, anon, authenticated, service_role;

DO $kiem_sau$
DECLARE
  r record;
  f record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.approve_and_post_income_expense_v2(jsonb)', '20fe3cb99668dc5f283ec4a3a5018996', '342cdd182fd1687abd0290e3cd0f72e3', '{"search_path=pg_catalog, public, app_private"}', 'authenticated,service_role'),
    ('public.post_approved_income_expense_v2(jsonb)', '6e25865cd1aec905360b2ef3b67186c3', 'c4a559f8572fba51044b15d22106a96a', '{"search_path=pg_catalog, public, app_private"}', 'authenticated,service_role'),
    ('app_private.commission_reason_reverse_before_v1(uuid,uuid,date,text,text)', 'aaf92651f1666bb8fbff41766791f60a', 'ceb43a476339c7a4a14761f67986fdbc', '{"search_path=pg_catalog, public, app_private"}', ''),
    ('app_private.commission_reason_cancel_flex_before_v1(uuid,text,bigint,bigint)', '7a27b74acb537bf89973bd67980ee30f', 'ac13f9b286acc92534b7d2448b1750f7', '{"search_path=pg_catalog, app_private, public"}', '')
  ) AS t(ham, md5_cu, md5_moi, cau_hinh, quyen) LOOP
    SELECT p.prosrc AS src, p.prosecdef AS bao_mat, p.proconfig::text AS cau_hinh,
           COALESCE((SELECT string_agg(g.vai, ',' ORDER BY g.vai)
                       FROM (SELECT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_catalog.pg_get_userbyid(a.grantee)::text END AS vai
                               FROM pg_catalog.aclexplode(COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
                              WHERE a.privilege_type = 'EXECUTE' AND a.grantee <> p.proowner) g), '') AS quyen
      INTO f FROM pg_catalog.pg_proc p WHERE p.oid = pg_catalog.to_regprocedure(r.ham);
    IF NOT FOUND OR md5(replace(f.src, chr(13), '')) <> r.md5_moi THEN
      RAISE EXCEPTION 'Sau khi thay, thân % không đúng bản mới', r.ham USING ERRCODE = '55000';
    END IF;
    IF NOT f.bao_mat OR f.cau_hinh IS DISTINCT FROM r.cau_hinh OR f.quyen IS DISTINCT FROM r.quyen THEN
      RAISE EXCEPTION 'Sau khi thay, % lệch SECURITY / search_path / quyền (%)', r.ham, f.quyen USING ERRCODE = '55000';
    END IF;
  END LOOP;
END
$kiem_sau$;

COMMIT;
