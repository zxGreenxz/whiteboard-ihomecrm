import { Link, useLocation } from 'react-router-dom';
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from '@/components/ui/breadcrumb';
import { Home } from 'lucide-react';
import { routeLabels } from './routeLabels';

// Parent group mapping - maps routes to their logical parent group per SUMMARY.md
const routeParentGroups: Record<string, { label: string; path?: string }[]> = {
  // Danh mục dữ liệu
  '/buildings': [{ label: 'Danh mục dữ liệu' }],
  '/apartments': [{ label: 'Danh mục dữ liệu' }],
  '/rooms': [{ label: 'Danh mục dữ liệu' }],
  '/services': [{ label: 'Danh mục dữ liệu' }],
  '/assets': [{ label: 'Danh mục dữ liệu' }],

  // Khách hàng
  '/leads': [{ label: 'Khách hàng' }],
  '/deposits': [{ label: 'Khách hàng' }],
  '/contracts': [{ label: 'Khách hàng' }],
  '/customers': [{ label: 'Khách hàng' }],
  '/tenants': [{ label: 'Khách hàng' }],
  '/vehicles': [{ label: 'Khách hàng' }],

  // Tài chính
  '/meter-readings': [{ label: 'Tài chính' }],
  '/invoices': [{ label: 'Tài chính' }],
  '/income-expense': [{ label: 'Tài chính' }],
  '/payments': [{ label: 'Tài chính' }],
  '/chi-tieu': [{ label: 'Tài chính' }],
};

/**
 * Checks if a path segment looks like a UUID (detail page).
 */
function isUuidSegment(segment: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(segment);
}

const Breadcrumbs = () => {
  const location = useLocation();
  const pathnames = location.pathname.split('/').filter((x) => x);

  // If on home page, don't show breadcrumbs
  if (pathnames.length === 0) {
    return (
      <Breadcrumb>
        <BreadcrumbList>
          <BreadcrumbItem>
            <BreadcrumbPage className="flex items-center gap-1">
              <Home className="h-4 w-4" />
              <span>Bảng tin</span>
            </BreadcrumbPage>
          </BreadcrumbItem>
        </BreadcrumbList>
      </Breadcrumb>
    );
  }

  // Build breadcrumb items from path segments
  const breadcrumbItems: { path: string; label: string; isLast: boolean }[] = [];

  // Check for parent group context on top-level pages
  const fullPath = location.pathname;
  const topLevelPath = `/${pathnames[0]}`;
  const parentGroups = routeParentGroups[topLevelPath];

  if (parentGroups) {
    parentGroups.forEach((group) => {
      breadcrumbItems.push({
        path: group.path || '#',
        label: group.label,
        isLast: false,
      });
    });
  }

  // Add path segments
  pathnames.forEach((segment, index) => {
    const path = `/${pathnames.slice(0, index + 1).join('/')}`;
    const isLast = index === pathnames.length - 1;

    // Skip UUID segments but show "Chi tiết" label
    if (isUuidSegment(segment)) {
      breadcrumbItems.push({ path, label: 'Chi tiết', isLast });
      return;
    }

    const label = routeLabels[path] || segment;
    breadcrumbItems.push({ path, label, isLast });
  });

  return (
    <Breadcrumb>
      <BreadcrumbList>
        {/* Home */}
        <BreadcrumbItem>
          <BreadcrumbLink asChild>
            <Link to="/" className="flex items-center gap-1">
              <Home className="h-4 w-4" />
              <span className="hidden sm:inline">Bảng tin</span>
            </Link>
          </BreadcrumbLink>
        </BreadcrumbItem>

        {/* Breadcrumb items */}
        {breadcrumbItems.map((item) => (
          <div key={item.path + item.label} className="flex items-center gap-2">
            <BreadcrumbSeparator />
            <BreadcrumbItem>
              {item.isLast ? (
                <BreadcrumbPage className="font-medium">
                  {item.label}
                </BreadcrumbPage>
              ) : item.path === '#' ? (
                <span className="text-muted-foreground text-sm">{item.label}</span>
              ) : (
                <BreadcrumbLink asChild>
                  <Link to={item.path}>{item.label}</Link>
                </BreadcrumbLink>
              )}
            </BreadcrumbItem>
          </div>
        ))}
      </BreadcrumbList>
    </Breadcrumb>
  );
};

export default Breadcrumbs;
