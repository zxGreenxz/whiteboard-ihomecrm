-- PostgREST trả 4xx cho liên kết không dùng được. Giữ kiểm email trước trạng thái,
-- khóa lời mời và toàn bộ bước cấp quyền của RPC gốc (20260726010000).
create or replace function public.accept_organization_invitation_v1(p_token text)
returns jsonb
language plpgsql
security definer
set search_path to 'pg_catalog', 'public', 'app_private', 'extensions'
as $fn$
declare
  v_actor uuid := (select auth.uid());
  v_email text;
  v_inv   public.organization_invitations%rowtype;
  v_memb  uuid := gen_random_uuid();
  v_bind  uuid;
begin
  if v_actor is null then
    raise exception 'Hãy đăng nhập bằng đúng email đã nhận lời mời, rồi mở lại đường dẫn.'
      using errcode = '42501';
  end if;
  if nullif(btrim(coalesce(p_token,'')), '') is null then
    raise exception 'Thiếu mã lời mời.' using errcode = '22023';
  end if;

  select lower(u.email) into v_email from auth.users u where u.id = v_actor;
  if v_email is null then
    raise exception 'Tài khoản của bạn chưa có email nên không nhận lời mời được.' using errcode = '42501';
  end if;

  select * into v_inv from public.organization_invitations
   where token_hash = encode(extensions.digest(btrim(p_token), 'sha256'), 'hex')
   for update;
  if not found then
    raise exception 'Lời mời không tồn tại. Hãy sao chép lại đường dẫn hoặc xin mời lại.'
      using errcode = 'PT404';
  end if;

  -- Kiểm email TRƯỚC vòng đời: không tiết lộ trạng thái lời mời cho người lạ.
  if v_inv.email_normalized <> v_email then
    raise exception 'Lời mời này dành cho một địa chỉ email khác.' using errcode = '42501';
  end if;
  -- Mã đã dùng hoặc thu hồi vẫn là xung đột kể cả khi đã qua hạn.
  if v_inv.status = 'EXPIRED' or (v_inv.status = 'PENDING' and v_inv.expires_at <= now()) then
    raise exception 'Lời mời đã hết hạn. Hãy xin người quản lý mời lại.' using errcode = 'PT410';
  end if;
  if v_inv.status <> 'PENDING' then
    raise exception 'Lời mời này đã được dùng hoặc đã bị thu hồi.' using errcode = 'PT409';
  end if;
  if exists (select 1 from public.organization_memberships m
              where m.organization_id = v_inv.organization_id
                and m.user_id = v_actor and m.status = 'ACTIVE') then
    raise exception 'Bạn đã là thành viên của tổ chức này rồi.' using errcode = '23505';
  end if;

  insert into public.organization_memberships
    (id, organization_id, user_id, member_type, status, valid_from, invited_by, activated_at, version)
  values (v_memb, v_inv.organization_id, v_actor, v_inv.intended_member_type, 'ACTIVE',
          now(), v_inv.invited_by, now(), 1);

  if v_inv.intended_role_id is not null then
    v_bind := gen_random_uuid();
    insert into public.role_bindings (id, organization_id, membership_id, role_id, valid_from, version)
    values (v_bind, v_inv.organization_id, v_memb, v_inv.intended_role_id, now(), 1);
    insert into public.role_binding_scopes (organization_id, role_binding_id, scope_id)
    select v_inv.organization_id, v_bind, s.id
      from unnest(v_inv.intended_scope_ids) as t(sid)
      join public.authorization_scopes s on s.id = t.sid and s.organization_id = v_inv.organization_id;
  end if;

  update public.organization_invitations
     set status = 'ACCEPTED', accepted_by = v_actor
   where id = v_inv.id;

  perform app_private.append_authz_audit_v1(
    v_inv.organization_id, 'INVITATION_ACCEPTED', 'organization_membership', v_memb, null,
    jsonb_build_object('member_type', v_inv.intended_member_type, 'role_id', v_inv.intended_role_id), null);

  return jsonb_build_object('membershipId', v_memb, 'organizationId', v_inv.organization_id,
                            'memberType', v_inv.intended_member_type);
end
$fn$;

revoke all on function public.accept_organization_invitation_v1(text) from public, anon;
grant execute on function public.accept_organization_invitation_v1(text) to authenticated;
