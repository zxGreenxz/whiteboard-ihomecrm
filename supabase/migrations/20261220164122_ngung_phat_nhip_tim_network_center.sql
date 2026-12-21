-- The deployed Network Center client no longer subscribes to the heartbeat.
-- This removes only the publication binding. The source table and its grants stay in place.
DO $heartbeat$
DECLARE rel regclass := 'public.network_worker_building_status'::regclass;
BEGIN
  IF NOT EXISTS (SELECT FROM pg_publication WHERE pubname='supabase_realtime' AND NOT puballtables) THEN
    RAISE EXCEPTION 'Expected explicit supabase_realtime publication';
  END IF;
  IF EXISTS (SELECT FROM pg_publication_tables WHERE pubname='supabase_realtime'
             AND schemaname='public' AND tablename='network_worker_building_status') THEN
    IF to_regclass('realtime.subscription') IS NULL THEN
      RAISE EXCEPTION 'Cannot verify legacy subscribers';
    END IF;
    IF EXISTS (SELECT FROM realtime.subscription WHERE entity=rel) THEN
      RAISE EXCEPTION 'Network Center legacy subscribers still active';
    END IF;
    ALTER PUBLICATION supabase_realtime DROP TABLE public.network_worker_building_status;
  END IF;
  IF to_regclass('public.network_worker_building_status') IS DISTINCT FROM rel
    OR EXISTS (SELECT FROM pg_publication_tables WHERE pubname='supabase_realtime'
               AND schemaname='public' AND tablename='network_worker_building_status') THEN
    RAISE EXCEPTION 'Heartbeat publication selfcheck failed';
  END IF;
END $heartbeat$;
