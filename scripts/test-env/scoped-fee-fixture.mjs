import { randomUUID } from 'node:crypto';
import { lit } from './lib.mjs';

// Both buildings have a published price. Only the first belongs to this TEST employee's scope.
export function scopedFeeFixture(org, membershipId, ownerId) {
  const assigned = randomUUID(), other = randomUUID(), scope = randomUUID();
  const permissions = ['buildings.view', 'thu_tien.collect'].map(key => ({ key, id: randomUUID() }));
  const ids = [assigned, other].map(lit).join(',');
  const overrides = permissions.map(p => lit(p.id)).join(',');
  const assignedName = 'TEST phí ' + assigned.slice(0, 8);
  const otherName = 'TEST phí ' + other.slice(0, 8);
  const amount = 123456;
  const setupSql = `
    insert into public.buildings(id,user_id,organization_id,name,province,district,ward) values
      (${lit(assigned)},${lit(ownerId)},${lit(org)},${lit(assignedName)},'TEST','TEST','TEST'),
      (${lit(other)},${lit(ownerId)},${lit(org)},${lit(otherName)},'TEST','TEST','TEST');
    insert into app_private.special_fee_price_versions(organization_id,building_id,fee_category,effective_from_month,amount)
      values (${lit(org)},${lit(assigned)},'internet','2020-01-01',${amount}),(${lit(org)},${lit(other)},'internet','2020-01-01',234567);
    insert into public.authorization_scopes(id,organization_id,scope_type,building_id)
      values (${lit(scope)},${lit(org)},'BUILDING',${lit(assigned)});
    insert into public.member_permission_overrides(id,organization_id,membership_id,permission_key,effect,scope_mode,reason) values
      ${permissions.map(p => `(${lit(p.id)},${lit(org)},${lit(membershipId)},${lit(p.key)},'ALLOW','SCOPED','TEST phí theo tòa')`).join(',')};
    insert into public.member_override_scopes(organization_id,override_id,scope_id) values
      ${permissions.map(p => `(${lit(org)},${lit(p.id)},${lit(scope)})`).join(',')};
    `;
  const cleanupSql = `
      delete from public.member_override_scopes where override_id in (${overrides});
      delete from public.member_permission_overrides where id in (${overrides});
      delete from public.authorization_scopes where id=${lit(scope)};
      delete from app_private.special_fee_price_versions where building_id in (${ids});
      delete from public.buildings where id in (${ids});
    `;
  return { assigned, other, scope, permissionIds:permissions.map(permission=>permission.id), assignedName, otherName, amount, setupSql, cleanupSql };
}
