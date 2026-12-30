import { canUse, type PermsLike } from '@/lib/permissionPages';
import type { ActionKey } from '@/lib/permissions';

export function canShowSurface(item: { href?: string; superAdminOnly?: boolean; module?: string; action?: ActionKey }, permissions: PermsLike, superAdmin: unknown, email?: string): boolean {
  // Ẩn lối vào trên các nick DEMO công khai. Máy chủ luôn kiểm tra tư cách thành viên theo uid.
  if (item.href === '/luu-tru' && /^demo\..+@username\.ihomecrm\.local$/iu.test(email ?? '')) return false;
  if (item.superAdminOnly) return superAdmin === true;
  return !item.module || canUse(permissions, item.module, item.action ?? 'view');
}
