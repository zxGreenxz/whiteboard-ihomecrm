-- Contract edits call this trigger with an empty search_path.
CREATE OR REPLACE FUNCTION public.check_contract_representative()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF NEW.is_representative THEN
    UPDATE public.contract_customers
       SET is_representative = false
     WHERE contract_id = NEW.contract_id
       AND id <> NEW.id
       AND is_representative;
  END IF;
  RETURN NEW;
END;
$$;
