-- The manifest names one new DEMO organization and its unique slug. Include child
-- rows with no organization column (e.g. request details) by following catalog FKs.
DO $cleanup$
DECLARE
  target uuid := current_setting('test_fixture.organization')::uuid;
  marker text := current_setting('test_fixture.marker');
  r record; fk record; added bigint; changed bigint; foreign_row boolean;
BEGIN
  IF (SELECT ref FROM test_env.danh_dau) IS DISTINCT FROM 'hzulujxgonszuleqticb'
    OR marker IS DISTINCT FROM 'task8-'||target::text THEN RAISE EXCEPTION 'Invalid TEST fixture identity'; END IF;
  IF NOT EXISTS(SELECT FROM public.organizations WHERE id=target) THEN RETURN; END IF;
  IF NOT EXISTS(SELECT FROM public.organizations WHERE id=target AND is_demo AND slug=marker AND name=marker FOR UPDATE)
    THEN RAISE EXCEPTION 'DEMO fixture ownership changed'; END IF;
  CREATE TEMP TABLE owned_rent_rows(rel oid, physical_id tid, PRIMARY KEY(rel,physical_id)) ON COMMIT DROP;
  INSERT INTO owned_rent_rows SELECT tableoid,ctid FROM public.organizations WHERE id=target;
  FOR r IN SELECT c.oid rel FROM pg_class c JOIN pg_attribute a ON c.oid=a.attrelid AND a.attname='organization_id' AND NOT a.attisdropped
    WHERE c.relnamespace IN ('public'::regnamespace,'app_private'::regnamespace) AND c.relkind='r' LOOP
    EXECUTE format('INSERT INTO owned_rent_rows SELECT tableoid,ctid FROM %s WHERE organization_id=$1 ON CONFLICT DO NOTHING',r.rel::regclass) USING target;
  END LOOP;
  LOOP
    changed:=0;
    FOR fk IN SELECT k.conrelid child,k.confrelid parent,
        string_agg(format('c.%I=p.%I',ca.attname,pa.attname),' AND ' ORDER BY n.i) predicate,
        EXISTS(SELECT FROM pg_attribute a WHERE a.attrelid=k.conrelid AND a.attname='organization_id' AND NOT a.attisdropped) org_scoped
      FROM pg_constraint k JOIN pg_class c ON c.oid=k.conrelid
      CROSS JOIN LATERAL generate_subscripts(k.conkey,1) n(i)
      JOIN pg_attribute ca ON ca.attrelid=k.conrelid AND ca.attnum=k.conkey[n.i]
      JOIN pg_attribute pa ON pa.attrelid=k.confrelid AND pa.attnum=k.confkey[n.i]
      WHERE k.contype='f' AND c.relnamespace IN ('public'::regnamespace,'app_private'::regnamespace)
        AND k.confrelid IN (SELECT rel FROM owned_rent_rows) GROUP BY k.oid,k.conrelid,k.confrelid LOOP
      IF fk.org_scoped THEN
        EXECUTE format('SELECT EXISTS(SELECT FROM owned_rent_rows o JOIN %s p ON o.rel=p.tableoid AND o.physical_id=p.ctid JOIN %s c ON %s WHERE c.organization_id IS NOT NULL AND c.organization_id<>$1)',fk.parent::regclass,fk.child::regclass,fk.predicate) INTO foreign_row USING target;
        IF foreign_row THEN RAISE EXCEPTION 'Unrelated organization references rent support fixture (%)',fk.child::regclass; END IF;
      END IF;
      EXECUTE format('INSERT INTO owned_rent_rows SELECT c.tableoid,c.ctid FROM owned_rent_rows o JOIN %s p ON o.rel=p.tableoid AND o.physical_id=p.ctid JOIN %s c ON %s ON CONFLICT DO NOTHING',
        fk.parent::regclass,fk.child::regclass,fk.predicate);
      GET DIAGNOSTICS added=ROW_COUNT; changed:=changed+added;
    END LOOP;
    EXIT WHEN changed=0;
  END LOOP;
  CREATE TEMP TABLE rent_fixture_always_triggers ON COMMIT DROP AS
    SELECT o.rel, t.tgname name FROM (SELECT DISTINCT rel FROM owned_rent_rows) o JOIN pg_trigger t ON t.tgrelid=o.rel
    WHERE t.tgenabled='A' AND (t.tgrelid,t.tgname) IN (('public.income_expense_audit_log'::regclass,'a00_audit_log_guard'),
      ('public.approval_rule_sets'::regclass,'a00_rule_set_immutable'),('public.approval_rules'::regclass,'a00_rules_immutable'));
  FOR r IN SELECT * FROM rent_fixture_always_triggers ORDER BY rel,name LOOP
    EXECUTE format('ALTER TABLE %s DISABLE TRIGGER %I',r.rel::regclass,r.name);
  END LOOP;
  FOR r IN SELECT rel,count(*) AS expected FROM owned_rent_rows GROUP BY rel LOOP
    EXECUTE format('DELETE FROM %s c USING owned_rent_rows o WHERE o.rel=c.tableoid AND o.physical_id=c.ctid',r.rel::regclass);
    GET DIAGNOSTICS added=ROW_COUNT;
    IF added<>r.expected THEN RAISE EXCEPTION 'Concurrent change during TEST cleanup on %',r.rel::regclass; END IF;
  END LOOP;
  FOR r IN SELECT * FROM rent_fixture_always_triggers LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ALWAYS TRIGGER %I',r.rel::regclass,r.name);
  END LOOP;
END $cleanup$;
