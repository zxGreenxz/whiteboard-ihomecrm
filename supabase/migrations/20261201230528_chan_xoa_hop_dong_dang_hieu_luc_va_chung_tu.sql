-- Giữ hợp đồng đang hiệu lực và dấu vết tài chính/ký kết khi người dùng ẩn hợp đồng.
CREATE OR REPLACE FUNCTION app_private.guard_contract_soft_delete_v1()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
BEGIN
  IF OLD.status IN ('ACTIVE','EXTENDED') OR NEW.status IN ('ACTIVE','EXTENDED') THEN
    RAISE EXCEPTION 'Hợp đồng đang hiệu lực. Hãy xử lý qua luồng trả phòng hoặc thanh lý.'
      USING ERRCODE = '55000';
  END IF;

  IF coalesce(OLD.deposit_paid,0) <> 0 OR coalesce(NEW.deposit_paid,0) <> 0
    OR nullif(btrim(OLD.contract_file_url),'') IS NOT NULL OR nullif(btrim(NEW.contract_file_url),'') IS NOT NULL
    OR EXISTS (SELECT 1 FROM public.contract_deposit_links WHERE contract_id = OLD.id)
    OR EXISTS (SELECT 1 FROM public.deposits WHERE contract_id = OLD.id)
    OR EXISTS (SELECT 1 FROM public.income_expenses WHERE contract_id = OLD.id)
    OR EXISTS (SELECT 1 FROM public.invoices WHERE contract_id = OLD.id)
    OR EXISTS (SELECT 1 FROM public.excess_amounts WHERE contract_id = OLD.id)
    OR EXISTS (SELECT 1 FROM public.customer_credit_lots WHERE contract_id = OLD.id)
    OR EXISTS (SELECT 1 FROM public.contract_terminations WHERE contract_id = OLD.id)
    OR EXISTS (SELECT 1 FROM public.contract_exit_cases WHERE contract_id = OLD.id)
    OR EXISTS (SELECT 1 FROM public.contract_draft_signings WHERE contract_id = OLD.id)
    OR EXISTS (SELECT 1 FROM public.contract_transfers WHERE contract_id = OLD.id)
    OR EXISTS (SELECT 1 FROM public.contract_extensions WHERE contract_id = OLD.id OR new_contract_id = OLD.id)
    OR EXISTS (SELECT 1 FROM public.contract_transfer_links WHERE old_contract_id = OLD.id OR new_contract_id = OLD.id)
    OR EXISTS (SELECT 1 FROM public.room_reservations WHERE converted_contract_id = OLD.id)
  THEN
    RAISE EXCEPTION 'Hợp đồng có tiền cọc, chứng từ hoặc hồ sơ nghiệp vụ liên quan. Cần giữ hợp đồng để đối chiếu.'
      USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END
$function$;
REVOKE ALL ON FUNCTION app_private.guard_contract_soft_delete_v1() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS guard_contract_soft_delete ON public.contracts;
CREATE TRIGGER guard_contract_soft_delete BEFORE UPDATE OF deleted_at ON public.contracts
  FOR EACH ROW WHEN (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL)
  EXECUTE FUNCTION app_private.guard_contract_soft_delete_v1();
