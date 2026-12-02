-- The financial writer still reconciles the physical RESERVED flag when the last
-- receipt closes. Sale and transfer holds independently decide whether the room
-- can be offered again; report them without pinning that physical flag.
CREATE OR REPLACE FUNCTION app_private.reservation_room_availability_blockers_v1(
  p_room uuid, p_exclude_voucher uuid DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE
  blockers jsonb := app_private.reservation_room_blockers_v1(p_room,p_exclude_voucher);
  org uuid;
BEGIN
  SELECT r.organization_id INTO org FROM public.rooms r WHERE r.id=p_room AND r.deleted_at IS NULL;
  IF org IS NULL OR blockers ? 'UNRELATED_HOLD' THEN RETURN blockers; END IF;

  IF app_private.room_exit_hold_open_v1(org,p_room) IS NOT NULL
     OR app_private.room_sale_lock_open_id_v1(org,p_room) IS NOT NULL
     OR EXISTS (
       SELECT 1 FROM public.room_next_claims c
       WHERE c.organization_id=org AND c.room_id=p_room AND c.status='LIVE'
         AND NOT EXISTS (
           SELECT 1 FROM public.reservation_receipts rr
           WHERE rr.reservation_id=c.reservation_id AND rr.source_voucher_id=p_exclude_voucher
         )
     ) THEN
    blockers := blockers || '["UNRELATED_HOLD"]'::jsonb;
  END IF;
  RETURN blockers;
END
$fn$;
ALTER FUNCTION app_private.reservation_room_availability_blockers_v1(uuid,uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.reservation_room_availability_blockers_v1(uuid,uuid)
  FROM PUBLIC,anon,authenticated,service_role;

-- Preserve the existing RPC signatures, grants, refund evidence and posting rules.
DO $readers$
DECLARE
  reader record;
  definition text;
BEGIN
  FOR reader IN SELECT * FROM (VALUES
    ('public.preview_reservation_settlement_v1(uuid)'::regprocedure,
     'app_private.reservation_room_blockers_v1(v.room_id,v.id)',
     'app_private.reservation_room_availability_blockers_v1(v.room_id,v.id)'),
    ('app_private.reservation_settlement_json_v1(uuid)'::regprocedure,
     'app_private.reservation_room_blockers_v1(s.room_id)',
     'app_private.reservation_room_availability_blockers_v1(s.room_id,s.source_voucher_id)')
  ) AS r(signature,old_call,new_call) LOOP
    definition := pg_get_functiondef(reader.signature);
    IF strpos(definition,reader.new_call)>0 AND strpos(definition,reader.old_call)=0 THEN CONTINUE; END IF;
    IF length(definition)-length(replace(definition,reader.old_call,''))<>length(reader.old_call)
       OR strpos(definition,reader.new_call)>0 THEN
      RAISE EXCEPTION 'Unexpected room availability call in %',reader.signature;
    END IF;
    EXECUTE replace(definition,reader.old_call,reader.new_call);
  END LOOP;
END
$readers$;
