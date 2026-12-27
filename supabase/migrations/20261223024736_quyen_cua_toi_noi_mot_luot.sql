-- Quyền của người đăng nhập (get_my_permissions_v2): nối bảng một lượt thay vì tìm lại cho từng quyền.
--
-- VÌ SAO: hầu hết màn gọi hàm này (725 lần trong 7 ngày). Quản trị hệ thống được trả lời ngay; người khác mất 150 tới 600 ms ở máy chủ.
--   Bản cũ quét lại danh sách cạnh quyền cho từng khoá quyền.
-- LÀM GÌ: chỉ thay thân app_private.all_scoped_keys_v3. Cùng luật: cấm thắng cho phép, cấm khẩn cấp, hạn dùng, vai, sổ đang giữ.
--   Thứ tự phần tử trong mảng giữ nguyên.
-- ĐÃ SO trên TEST: 21 tình huống quyền × 13 cặp người dùng và công ty đều giống; đối chiếu thêm với authorized_scope_v3 từng khoá: lệch 0.
-- LÙI LẠI: CREATE OR REPLACE bằng thân ở 20260915143713_get_my_permissions_v2_org_scoped.sql.
-- CHẠY LẠI: vô hại.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- Chặn nếu thân đang chạy khác bản đã rà: có người vá xen giữa thì dừng, không đè.
DO $truoc$
DECLARE v_than text;
BEGIN
  SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_than FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure('app_private.all_scoped_keys_v3(uuid)');
  IF v_than IS NULL OR v_than NOT IN ('43968e478fe94c5b0f9bdf02546634e6', 'e9264ca9eea61db6774459eac80a66f8') THEN
    RAISE EXCEPTION 'app_private.all_scoped_keys_v3(uuid) KHÁC thân đã rà (%)', COALESCE(v_than, 'không có hàm') USING ERRCODE = '55000';
  END IF;
END
$truoc$;

CREATE OR REPLACE FUNCTION app_private.all_scoped_keys_v3(p_org uuid)
 RETURNS TABLE(permission_key text, org_wide boolean, building_ids uuid[], cashbook_ids uuid[])
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'app_private', 'public'
AS $fn$
with

at as (select now() as ts),

org_ok as (
  select o.id
    from public.organizations o
   where o.id = p_org
     and o.status = 'ACTIVE'
),

membership as (
  select m.id, m.organization_id
    from public.organization_memberships m
    join org_ok o on o.id = m.organization_id
   cross join at
   where m.user_id = (select auth.uid())
     and m.status = 'ACTIVE'
     and m.revoked_at is null
     and coalesce(m.valid_from, '-infinity'::timestamptz) <= at.ts
     and (m.valid_to is null or m.valid_to > at.ts)
),

-- Cấm khẩn cấp: dòng có permission_key null là cấm TOÀN BỘ công ty.
emergency as (
  select d.permission_key
    from app_private.tenant_emergency_denies d
   cross join at
   where d.organization_id = p_org
     and d.active_from <= at.ts
     and (d.expires_at is null or d.expires_at > at.ts)
),
emergency_blanket as (
  select exists (select 1 from emergency where permission_key is null) as v
),

member_edges as materialized (
  select o.permission_key, o.effect, s.scope_type, s.building_id, s.cashbook_id, s.area_id
    from membership m
    join public.member_permission_overrides o
      on o.organization_id = m.organization_id
     and o.membership_id   = m.id
    join public.member_override_scopes mos
      on mos.organization_id = p_org and mos.override_id = o.id
    join public.authorization_scopes s
      on s.organization_id = p_org and s.id = mos.scope_id
   cross join at
   where o.revoked_at is null
     and (o.expires_at is null or o.expires_at > at.ts)
),

role_edges as (
  select rp.permission_key, rp.effect, s.scope_type, s.building_id, s.cashbook_id, s.area_id
    from membership m
    join public.role_bindings rb
      on rb.organization_id = m.organization_id and rb.membership_id = m.id
    join public.organization_roles r
      on r.organization_id = rb.organization_id and r.id = rb.role_id
     and coalesce(r.status, 'ACTIVE') = 'ACTIVE'
    join public.role_permissions rp
      on rp.organization_id = rb.organization_id
     and rp.role_id         = rb.role_id
    join public.role_binding_scopes rbs
      on rbs.organization_id = rb.organization_id and rbs.role_binding_id = rb.id
    join public.authorization_scopes s
      on s.organization_id = rbs.organization_id and s.id = rbs.scope_id
   cross join at
   where coalesce(rb.valid_from, '-infinity'::timestamptz) <= at.ts
     and (rb.valid_to is null or rb.valid_to > at.ts)
),

edges as (
  select * from member_edges
  union all
  select * from role_edges
),

-- Chỉ xét khoá NGƯỜI GỌI CÓ CẠNH. Khoá không cạnh là DEFAULT_DENY, đưa vào chỉ
-- tốn công rồi lọc ra ở cuối.
perm as materialized (
  select pd.*
    from public.permission_definitions pd
   where pd.permission_domain = 'TENANT'
     and pd.is_active
     and exists (select 1 from org_ok)
     and pd.key in (select e.permission_key from edges e)
),

edge_buildings as materialized (
  select e.permission_key, e.effect, b.building_id
    from edges e
    join lateral (
      select e.building_id as building_id where e.scope_type = 'BUILDING'
      union all
      select ab.building_id
        from public.area_buildings ab
       where e.scope_type = 'AREA'
         and ab.organization_id = p_org
         and ab.area_id = e.area_id
    ) b on true
   where b.building_id is not null
),

deny_org as (
  select distinct e.permission_key
    from edges e
   where e.effect = 'DENY' and e.scope_type = 'ORGANIZATION'
),
deny_b as (
  select eb.permission_key, array_agg(distinct eb.building_id) as v
    from edge_buildings eb
   where eb.effect = 'DENY'
   group by eb.permission_key
),
deny_c as (
  select e.permission_key, array_agg(distinct e.cashbook_id) as v
    from edges e
   where e.effect = 'DENY' and e.scope_type = 'CASHBOOK' and e.cashbook_id is not null
   group by e.permission_key
),

allow_org as (
  select distinct e.permission_key
    from edges e
    join perm pd on pd.key = e.permission_key
   where e.effect = 'ALLOW'
     and e.scope_type = 'ORGANIZATION'
     and e.scope_type = any (pd.scope_kinds)
     and not pd.requires_cashbook_possession
),
allow_b as (
  select eb.permission_key, array_agg(distinct eb.building_id) as v
    from edge_buildings eb
    join perm pd on pd.key = eb.permission_key
   where eb.effect = 'ALLOW'
     and not pd.requires_cashbook_possession
     and ('BUILDING' = any (pd.scope_kinds) or 'AREA' = any (pd.scope_kinds))
   group by eb.permission_key
),
allow_c as (
  select e.permission_key, array_agg(distinct e.cashbook_id) as v
    from edges e
    join perm pd on pd.key = e.permission_key
   where e.effect = 'ALLOW'
     and e.scope_type = 'CASHBOOK'
     and e.cashbook_id is not null
     and 'CASHBOOK' = any (pd.scope_kinds)
   group by e.permission_key
),

-- Sổ ĐANG GIỮ — theo TỪNG khoá, vì `accepted_possession_kinds` khác nhau giữa
-- các khoá (CUSTODIAN / OPERATOR / KNOWER).
possessed as (
  select pd.key as permission_key, array_agg(distinct cp.cashbook_id) as v
    from public.cashbook_possession_bindings cp
    join membership m
      on m.organization_id = cp.organization_id and m.id = cp.membership_id
    join perm pd
      on cp.possession_kind = any (pd.accepted_possession_kinds)
   cross join at
   where cp.organization_id = p_org
     and cp.valid_from <= at.ts
     and (cp.valid_to is null or cp.valid_to > at.ts)
   group by pd.key
),

all_buildings as (
  select coalesce(array_agg(b.id order by b.id), '{}'::uuid[]) as v
    from public.buildings b
   where b.organization_id = p_org and b.deleted_at is null
),
all_cashbooks as (
  select coalesce(array_agg(a.id order by a.id), '{}'::uuid[]) as v
    from public.accounts a
   where a.organization_id = p_org and a.deleted_at is null
),

resolved as (
  select pd.key,
    (select exists (select 1 from membership)) and not (select v from emergency_blanket) and em.permission_key is null as pass,
    coalesce('BUILDING' = any (pd.required_dimensions), false) as needs_building,
    coalesce('CASHBOOK' = any (pd.required_dimensions), false) as needs_cashbook,
    coalesce(pd.requires_cashbook_possession, false) as needs_possession,
    dorg.permission_key is not null as d_org, coalesce(db.v,'{}'::uuid[]) as d_b, coalesce(dc.v,'{}'::uuid[]) as d_c,
    aorg.permission_key is not null as a_org, coalesce(ab.v,'{}'::uuid[]) as a_b, coalesce(ac.v,'{}'::uuid[]) as a_c, coalesce(po.v,'{}'::uuid[]) as poss,
    (select v from all_buildings) as all_b, (select v from all_cashbooks) as all_c
  from perm pd
  left join (select distinct permission_key from emergency where permission_key is not null) em on em.permission_key = pd.key
  left join deny_org dorg on dorg.permission_key = pd.key
  left join deny_b db on db.permission_key = pd.key
  left join deny_c dc on dc.permission_key = pd.key
  left join allow_org aorg on aorg.permission_key = pd.key
  left join allow_b ab on ab.permission_key = pd.key
  left join allow_c ac on ac.permission_key = pd.key
  left join possessed po on po.permission_key = pd.key
)
select r.key,
  case when not r.pass or r.needs_building or r.needs_cashbook or r.d_org or cardinality(r.d_b) > 0 or cardinality(r.d_c) > 0 then false else r.a_org end as org_wide,
  case when not r.pass or r.d_org or r.needs_possession or r.needs_cashbook then '{}'::uuid[]
       when r.a_org and cardinality(r.d_b) = 0 then r.all_b
       else coalesce((select array_agg(distinct t.b) from unnest(case when r.a_org then r.all_b else r.a_b end) as t(b) where not (t.b = any (r.d_b))), '{}'::uuid[]) end as building_ids,
  case when not r.pass or r.d_org or r.needs_building then '{}'::uuid[]
       when not r.needs_possession and r.a_org and cardinality(r.d_c) = 0 then r.all_c
       else coalesce((select array_agg(distinct t.c) from unnest(case when r.needs_possession then array(select x from unnest(r.a_c) as u(x) where x = any (r.poss)) when r.a_org then r.all_c else r.a_c end) as t(c) where not (t.c = any (r.d_c))), '{}'::uuid[]) end as cashbook_ids
from resolved r;
$fn$;

-- Nghiệm thu: đúng thân, đúng chủ, đúng quyền gọi. CREATE OR REPLACE giữ chủ, quyền và chú thích cũ.
DO $sau$
DECLARE r record;
BEGIN
  SELECT md5(replace(p.prosrc, chr(13), '')) AS than, p.prosecdef, p.provolatile, p.proconfig, pg_catalog.pg_get_userbyid(p.proowner) AS chu,
         pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') AS web_goi, pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') AS khach_goi
    INTO r FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure('app_private.all_scoped_keys_v3(uuid)');
  IF r.than IS DISTINCT FROM 'e9264ca9eea61db6774459eac80a66f8' OR NOT r.prosecdef OR r.provolatile <> 's' OR r.chu <> 'postgres'
     OR r.web_goi IS DISTINCT FROM true OR r.khach_goi THEN
    RAISE EXCEPTION 'Nghiệm thu app_private.all_scoped_keys_v3(uuid) không đạt: %', r USING ERRCODE = '55000';
  END IF;
END
$sau$;
COMMIT;
