import { useMemo, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { cn, normalizeVietnamese } from '@/lib/utils';
import { prefetchOnIntent } from '@/lib/prefetchIntent';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Skeleton } from '@/components/ui/skeleton';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { useAuth, useLogout } from '@/hooks/useAuth';
import { useProfile } from '@/hooks/useProfile';
import {
  SIDEBAR_EASING,
  SIDEBAR_FULL_WIDTH,
  SIDEBAR_RAIL_WIDTH,
  SIDEBAR_TRANSITION_MS,
} from './useSidebarState';
import { useMyPermissions } from '@/hooks/useMyPermissions';
import { useIsSuperAdmin } from '@/hooks/useIsAdmin';
import { useIsCompanyOwner } from '@/hooks/useIsCompanyOwner';
import { useWorkAISettingsAccess } from './useWorkAISettingsAccess';
import { canShowSurface } from '@/lib/superAdminSurface';
import { canUse } from '@/lib/permissionPages';
import type { ActionKey } from '@/lib/permissions';
import { navFieldsFor } from '@/app/capabilities/surfaceAdapters';
import SidebarMenuArranger from './SidebarMenuArranger';
import {
  dropEmpty,
  projectMenu,
  resolveMenuLayout,
  type ViewSection,
} from './sidebarMenuLayout';
import type { SidebarMenuPreference } from './useSidebarMenu';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible';
import {
  Grid3x3,
  Building2,
  Home,
  Wrench,
  Users,
  DollarSign,
  FileText,
  User,
  Car,
  Gauge,
  Receipt,
  HandCoins,
  Banknote,
  CreditCard,
  Package,
  BarChart3,
  Settings,
  UserCog,
  ChevronDown,
  Map,
  Bell,
  List,
  ClipboardList,
  UserCircle,
  HelpCircle,
  History,
  Smartphone,
  Wallet,
  TrendingUp,
  PieChart,
  Calendar,
  Coins,
  Share2,
  MessageSquare,
  Bot,
  BookCheck,
  BriefcaseBusiness,
  SlidersHorizontal,
  Sparkles,
  Search,
  X,
  Landmark,
  ShieldCheck,
  PanelLeft,
  Pin,
  PinOff,
  LogOut,
  Network,
  BadgeCheck,
  Handshake,
  Fingerprint,
  FolderLock,
  Sun,
  Folder,
} from 'lucide-react';

interface NavItem {
  title: string;
  keywords?: string;
  href: string;
  icon: React.ComponentType<{ className?: string }>;
  /**
   * Quyền cần để THẤY mục này trên sidebar — phải khớp đúng (module, action)
   * mà route guard <RequirePermission> dùng trong App.tsx. Thiếu quyền → ẩn
   * khỏi sidebar (không hiện rồi bấm-bị-đá-về-trang-chủ). Bỏ trống `module` =
   * luôn hiện (vd Bảng chính, trang tài khoản cá nhân).
   */
  module?: string;
  /** Action cần — mặc định "view". */
  action?: ActionKey;
  superAdminOnly?: boolean;
  workAISettingsOnly?: boolean;
  /** Chỉ hiện cho chủ công ty hoặc super admin (cờ hiển thị — RPC của trang mới là hàng rào). */
  requiresCompanyOwnerOrSuperAdmin?: boolean;
  /**
   * Với NHÂN VIÊN (không phải admin của module): mở `selfHref` ở TAB MỚI thay vì
   * điều hướng in-app. Dùng cho "Bảng lương" → trang "Lương của tôi" trọn-màn QUEST.
   * Admin (lock/manage_salary/distribute) vẫn vào trang quản lý in-app như cũ.
   */
  selfHref?: string;
}

/**
 * `id` của mục chính và của nhóm nằm trong cách sắp xếp mỗi người đã lưu (xem
 * sidebarMenuLayout.ts). Đổi chữ hiển thị thì tự do; đổi `id` là làm mất chỗ đã xếp.
 */
interface NavSection {
  id: string;
  title: string;
  icon: React.ComponentType<{ className?: string }>;
  items: NavItem[];
}

interface NavGroup {
  id: string;
  label: string;
  items: (NavItem | NavSection)[];
}

// Navigation configuration.
//
// Mỗi mục khai báo (module, action) ĐÚNG bằng quyền route guard
// <RequirePermission> trong App.tsx kiểm — sidebar tự ẩn mục thiếu quyền (xem
// useMyPermissions + canUse bên dưới). Mục KHÔNG có guard ở route (Bảng chính,
// trang tài khoản cá nhân, FAQ…) thì bỏ `module` để luôn hiện.
//
// EXPORT có chủ đích: test đối chiếu cần đọc cấu trúc này như DỮ LIỆU. Trước đây
// nó là biến nội bộ nên test buộc phải regex trên mã nguồn — một cách kiểm vừa
// dễ vỡ khi format đổi, vừa có thể tự khớp vào chính comment của mình.
export const navigationGroups: NavGroup[] = [
  {
    id: 'theo-doi-nhanh',
    label: 'THEO DÕI NHANH',
    items: [
      // Bảng chính cũng là trang chủ trên máy tính. Từng ô tự ẩn theo quyền.
      { title: 'Bảng chính', href: '/bang-chinh', icon: Grid3x3 },
      // Hôm nay: ô đầu tiên của launcher điện thoại nhưng trước 19/11/2026 không có mục nào trên
      // máy tính. Route /my-day không bọc RequirePermission (ai đăng nhập cũng có ngày công của
      // mình) ⇒ không khai `module`, luôn hiện như ô launcher.
      { title: 'Hôm nay', href: '/my-day', icon: Sun },
      { title: 'Lưu trữ của tôi', href: '/luu-tru', icon: FolderLock, requiresCompanyOwnerOrSuperAdmin: true },
      ...navFieldsFor('map').map((x) => ({ ...x, icon: Map }) satisfies NavItem),
    ],
  },
  {
    id: 'kenh-chat',
    label: 'KÊNH CHAT',
    items: [
      ...navFieldsFor('chat-zalo').map((x) => ({ ...x, icon: MessageSquare }) satisfies NavItem),
    ],
  },
  {
    id: 'quan-ly-van-hanh',
    label: 'QUẢN LÝ & VẬN HÀNH',
    items: [
      {
        id: 'danh-muc-du-lieu',
        title: 'Danh mục dữ liệu',
        icon: Building2,
        items: [
          // "Khu vực" không còn trang riêng — chỉ là nhãn nhóm toà nhà, quản lý
          // bằng dialog trong trang Toà nhà; mọi ô lọc chọn theo khu vực qua
          // BuildingMultiSelect (click tên khu = chọn cả nhóm toà).
          ...navFieldsFor('buildings').map((x) => ({ ...x, icon: Building2 }) satisfies NavItem),
          ...navFieldsFor('rooms').map((x) => ({ ...x, icon: Home }) satisfies NavItem),
          ...navFieldsFor('services').map((x) => ({ ...x, icon: Wrench }) satisfies NavItem),
          ...navFieldsFor('sale-phong').map((x) => ({ ...x, icon: Share2 }) satisfies NavItem),
          ...navFieldsFor('assets').map((x) => ({ ...x, icon: Package }) satisfies NavItem),
          ...navFieldsFor('materials').map((x) => ({ ...x, icon: Package }) satisfies NavItem),
        ],
      },
      {
        id: 'khach-hang',
        title: 'Khách hàng',
        icon: Users,
        items: [
          ...navFieldsFor('deposits').map((x) => ({ ...x, icon: DollarSign }) satisfies NavItem),
          ...navFieldsFor('contracts').map((x) => ({ ...x, icon: FileText }) satisfies NavItem),
          ...navFieldsFor('customers').map((x) => ({ ...x, icon: User }) satisfies NavItem),
          ...navFieldsFor('vehicles').map((x) => ({ ...x, icon: Car }) satisfies NavItem),
        ],
      },
      {
        id: 'tai-chinh',
        title: 'Tài chính',
        icon: CreditCard,
        items: [
          ...navFieldsFor('meters').map((x) => ({ ...x, icon: Gauge }) satisfies NavItem),
          ...navFieldsFor('invoices').map((x) => ({ ...x, icon: Receipt }) satisfies NavItem),
          ...navFieldsFor('thu-tien').map((x) => ({ ...x, icon: HandCoins }) satisfies NavItem),
          // Đóng tiền Tập trung theo Kỳ (tách khỏi overlay của /thu-tien).
          { title: 'Thanh toán', href: '/thanh-toan', icon: Banknote, module: 'thu_tien', action: 'collect' },
          ...navFieldsFor('cashbook').map((x) => ({ ...x, icon: CreditCard }) satisfies NavItem),
          ...navFieldsFor('funds').map((x) => ({ ...x, icon: Wallet }) satisfies NavItem),
          ...navFieldsFor('bank-events').map((x) => ({ ...x, icon: Landmark }) satisfies NavItem),
          // Cấu hình giá phí cố định theo toà — nguồn gợi ý số tiền cho /thanh-toan.
          { title: 'Chi phí theo tòa', href: '/finance/chi-phi-theo-toa', icon: BadgeCheck, module: 'thu_tien', action: 'collect' },
          ...navFieldsFor('salary').map((x) => ({ ...x, icon: HandCoins, selfHref: '/finance/my-salary' }) satisfies NavItem),
          ...navFieldsFor('personal-wallet').map((x) => ({ ...x, icon: Coins }) satisfies NavItem),
        ],
      },
      ...navFieldsFor('network-center').map((f) => ({ ...f, icon: Network }) satisfies NavItem),
      ...navFieldsFor('door-access').map((x) => ({ ...x, icon: Fingerprint }) satisfies NavItem),
      ...navFieldsFor('tasks').map((x) => ({ ...x, icon: ClipboardList }) satisfies NavItem),
      ...navFieldsFor('notifications').map((x) => ({ ...x, icon: Bell }) satisfies NavItem),
    ],
  },
  {
    id: 'bao-cao',
    label: 'BÁO CÁO',
    items: [
      ...navFieldsFor('reports').map((x) => ({ ...x, icon: BarChart3 }) satisfies NavItem),
      {
        id: 'bao-cao-tai-chinh',
        title: 'Báo cáo tài chính',
        icon: CreditCard,
        items: [
          // Mỗi báo cáo gate theo action riêng của module reports_finance —
          // khớp đúng RequirePermission của route tương ứng trong App.tsx.
          { title: 'Dòng tiền', href: '/reports/finance/cash-flow', icon: TrendingUp, module: 'reports_finance', action: 'cash_flow' },
          { title: 'Báo cáo Lợi Nhuận', href: '/reports/finance/profit-distribution', icon: PieChart, module: 'reports_finance', action: 'profit_distribution' },
          { title: 'Quyết toán vận hành', href: '/reports/finance/quyet-toan-van-hanh', icon: Handshake, requiresCompanyOwnerOrSuperAdmin: true },
          { title: 'Lịch thanh toán', href: '/reports/finance/payment-schedule', icon: Calendar, module: 'reports_finance', action: 'payment_schedule' },
          ...navFieldsFor('overpayment').map((x) => ({ ...x, icon: Coins }) satisfies NavItem),
          { title: 'Danh sách tiền cọc', href: '/reports/finance/deposits', icon: Wallet, module: 'reports_finance', action: 'deposits_report' },
        ],
      },
    ],
  },
  {
    id: 'cai-dat-he-thong',
    label: 'CÀI ĐẶT HỆ THỐNG',
    items: [
      {
        id: 'cai-dat-van-phong',
        title: 'Văn phòng',
        icon: BriefcaseBusiness,
        items: [
          { title: 'Tổ chức', href: '/settings/organization', icon: Landmark, module: 'users', keywords: 'công ty' },
          ...navFieldsFor('templates').map((x) => ({ ...x, icon: FileText, keywords: 'chữ ký hợp đồng hóa đơn' }) satisfies NavItem),
        ],
      },
      {
        id: 'cai-dat-quan-ly',
        title: 'Quản lý',
        icon: SlidersHorizontal,
        items: [
          ...navFieldsFor('settings').map((x) => ({ ...x, icon: Settings, keywords: 'logo hợp đồng hóa đơn thu chi thông báo' }) satisfies NavItem),
          { title: 'Danh mục khác', href: '/settings/categories', icon: List, module: 'categories' },
        ],
      },
      {
        id: 'cai-dat-nguoi-dung',
        title: 'Người dùng',
        icon: Users,
        items: [
          { title: 'Thành viên', href: '/settings/members', icon: UserCog, module: 'users', keywords: 'nhân viên phân quyền' },
          { title: 'Mẫu vai trò', href: '/settings/roles', icon: ShieldCheck, module: 'users', keywords: 'phân quyền' },
        ],
      },
      {
        id: 'cai-dat-ai',
        title: 'AI',
        icon: Sparkles,
        items: [
          // Kết nối cá nhân: route cần đăng nhập, backend kiểm quyền và chủ sở hữu.
          { title: 'Kết nối Hermes', href: '/settings/hermes', icon: Bot, keywords: 'trợ lý bot Zalo' },
          { title: 'Bài học chờ duyệt', href: '/settings/hermes?tab=bai-hoc', icon: BookCheck, module: 'users', action: 'edit', keywords: 'Hermes' },
          { title: 'AI công việc', href: '/my-day/ai?tab=settings', icon: ClipboardList, workAISettingsOnly: true, keywords: 'gán nick Zalo gợi ý đánh giá lịch trình ảnh' },
          { title: 'Nguồn AI', href: '/settings/ai-routing', icon: Settings, superAdminOnly: true, keywords: 'model ghi nhanh ví đồng hồ giọng nói' },
        ],
      },
    ],
  },
  {
    id: 'tai-khoan',
    label: 'TÀI KHOẢN',
    items: [
      {
        id: 'tai-khoan',
        title: 'Tài khoản',
        icon: UserCircle,
        items: [
          // Trang cá nhân — không gate quyền, luôn hiện.
          { title: 'Thông tin cá nhân', href: '/account/profile', icon: User },
          { title: 'Gói cước', href: '/account/subscription', icon: CreditCard },
        ],
      },
    ],
  },
];

interface SidebarProps {
  className?: string;
  onNavigate?: () => void;
  /**
   * Thu về RAIL 72px chỉ-icon. Mặc định false = panel 264px đầy đủ (drawer
   * mobile và mọi chỗ render sidebar không có chrome thu gọn).
   */
  collapsed?: boolean;
  /** Panel đang NỔI ĐÈ lên nội dung (mở tạm bằng chuột, chưa ghim) → đổ bóng. */
  floating?: boolean;
  /** Đã ghim mở — đổi icon nút ghim + aria-pressed. */
  pinned?: boolean;
  /** Thời lượng chuyển động; 0 khi user bật prefers-reduced-motion. */
  durationMs?: number;
  onToggle?: () => void;
  onPointerEnter?: () => void;
  onPointerLeave?: () => void;
  /**
   * Chuông thông báo. Truyền từ MainLayout để Sidebar không kéo theo hook
   * notifications (và supabase client) vào những nơi chỉ render cây điều hướng.
   */
  notificationSlot?: React.ReactNode;
  /**
   * Cách sắp xếp menu của tài khoản. Truyền từ MainLayout, cùng lý do với
   * `notificationSlot`. Không truyền ⇒ menu mặc định, không có nút «Sắp xếp menu».
   */
  menu?: SidebarMenuPreference;
}

const Sidebar = ({
  className,
  onNavigate,
  collapsed = false,
  floating = false,
  pinned = false,
  durationMs = SIDEBAR_TRANSITION_MS,
  onToggle,
  onPointerEnter,
  onPointerLeave,
  notificationSlot,
  menu,
}: SidebarProps) => {
  const location = useLocation();
  const queryClient = useQueryClient();
  const { data: perms, isLoading: permsLoading, isError: permsError } = useMyPermissions();
  const { data: user } = useAuth();
  const { data: profile } = useProfile();
  const logoutMutation = useLogout();

  // Chữ mờ nhanh hơn width một nhịp để không thấy chữ "bò" theo mép panel.
  const fadeMs = durationMs === 0 ? 0 : 140;
  const fadeLabel = cn(
    'transition-opacity [transition-duration:var(--sb-fade)]',
    collapsed && 'pointer-events-none opacity-0'
  );

  const getUserInitials = () => {
    if (profile?.full_name) {
      const names = profile.full_name.trim().split(/\s+/);
      if (names.length >= 2) {
        return `${names[0][0]}${names[names.length - 1][0]}`.toUpperCase();
      }
      return profile.full_name.substring(0, 2).toUpperCase();
    }
    return user?.email?.substring(0, 2).toUpperCase() || 'U';
  };

  const superAdmin = useIsSuperAdmin();
  const companyOwner = useIsCompanyOwner();
  const workAISettings = useWorkAISettingsAccess(user?.id, companyOwner.isSuccess && companyOwner.data === true);

  // Admin Bảng lương = có quyền chốt/quản lý/chi lương (hoặc superadmin). Nhân viên
  // thường (self-view) sẽ mở "Lương của tôi" ở tab mới thay vì vào trang quản lý.
  const salaryAdmin =
    !!perms?.__superadmin ||
    canUse(perms, 'salary', 'lock') ||
    canUse(perms, 'salary', 'manage_salary') ||
    canUse(perms, 'salary', 'distribute');

  // Mục chỉ hiện khi có quyền XEM tương ứng (đúng quyền route guard kiểm).
  // Mục không khai báo `module` (Bảng chính, trang cá nhân) luôn hiện.
  const canShow = (item: NavItem) => {
    if (item.workAISettingsOnly) return workAISettings;
    if (permsError && item.module && item.href.startsWith('/settings/')) return false;
    if (item.requiresCompanyOwnerOrSuperAdmin) {
      return superAdmin.data === true || companyOwner.data === true;
    }
    return canShowSurface(item, perms, !superAdmin.isError && !superAdmin.isLoading && !superAdmin.isPending && superAdmin.data === true);
  };

  const tab = new URLSearchParams(location.search).get('tab');
  const isActive = (href: string) => {
    if (location.pathname === '/') return href === '/bang-chinh';
    if (location.pathname === '/settings/hermes' && tab === 'bai-hoc' && !permsError && canUse(perms, 'users', 'edit')) {
      return href === '/settings/hermes?tab=bai-hoc';
    }
    if (location.pathname === '/my-day/ai' && tab === 'settings' && workAISettings) return href === '/my-day/ai?tab=settings';
    return location.pathname === href || location.pathname.startsWith(href + '/');
  };

  const layout = useMemo(() => resolveMenuLayout(navigationGroups, menu?.saved ?? null), [menu?.saved]);

  // Mục chứa trang đang mở tự bung (kể cả khi trang đó không hiện trên menu); bấm tay
  // thì theo lựa chọn của người dùng. Tính lúc vẽ chứ không chốt lúc mount: cách sắp
  // xếp đã lưu có thể về sau khung đầu.
  const [toggledSections, setToggledSections] = useState<Record<string, boolean>>({});
  const openSectionIds = layout.groups.flatMap((group) =>
    group.entries.flatMap((entry) =>
      entry.kind === 'section' && (toggledSections[entry.id] ?? entry.pages.some(isActive)) ? [entry.id] : []
    )
  );

  // Xếp theo lựa chọn của người dùng rồi lọc theo quyền: ẩn mục thiếu quyền, ẩn luôn
  // section/nhóm rỗng (không còn mục con nào để hiện).
  const visibleGroups = dropEmpty(projectMenu<NavItem, NavSection>(layout, navigationGroups, canShow).groups);
  const [search, setSearch] = useState<string | null>(null);
  const words = normalizeVietnamese(search ?? '').trim().split(/\s+/).filter(Boolean);
  // Chỉ tìm trong các mục sau khi lọc quyền và áp dụng tuỳ chọn ẩn của tài khoản.
  const matches = words.length && !collapsed ? visibleGroups.find(g => g.id === 'cai-dat-he-thong')?.entries
    .flatMap(entry => {
      const pages = entry.kind === 'section' ? entry.pages : [entry.page];
      const group = entry.kind === 'section' ? entry.title : '';
      return pages.filter(item => {
        const text = normalizeVietnamese([group, item.title, item.keywords].join(' '));
        return words.every(word => word === 'ai' ? text.split(' ').includes(word) : text.includes(word));
      });
    }) : null;

  const renderNavItem = (item: NavItem) => {
    const active = isActive(item.href);
    const Icon = item.icon;

    const inner = (
      <Button
        variant="ghost"
        className={cn(
          'w-full justify-start gap-2 text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground',
          active && 'bg-sidebar-accent text-sidebar-primary font-medium'
        )}
        // Ở rail chỉ còn icon: nhãn phải có title để vẫn đọc được khi hover.
        title={collapsed ? item.title : undefined}
      >
        <Icon className="h-4 w-4 shrink-0" />
        <span className={cn('truncate text-sm', fadeLabel)}>{item.title}</span>
      </Button>
    );

    // Nhân viên (không phải admin module): mở trang self-view ở TAB MỚI.
    if (item.selfHref && !salaryAdmin) {
      return (
        <a key={item.href} href={item.selfHref} target="_blank" rel="noopener noreferrer">
          {inner}
        </a>
      );
    }

    // Nạp nền theo ý định: rê chuột/focus vào mục → có sẵn màn trước khi bấm
    // (màn nào và nạp gì: xem prefetchOnIntent; href khác no-op).
    return (
      <Link
        key={item.href}
        to={item.href}
        aria-current={active ? 'page' : undefined}
        onClick={() => { setSearch(null); onNavigate?.(); }}
        onPointerEnter={() => prefetchOnIntent(queryClient, item.href)}
        onFocus={() => prefetchOnIntent(queryClient, item.href)}
      >
        {inner}
      </Link>
    );
  };

  const renderSection = (section: ViewSection<NavItem, NavSection>) => {
    const isOpen = openSectionIds.includes(section.id);
    // Mục chính do người dùng tự thêm không có biểu tượng riêng.
    const Icon = section.def?.icon ?? Folder;
    const hasActiveItem = section.pages.some((item) => isActive(item.href));

    return (
      <Collapsible
        key={section.id}
        // Ở rail, menu con XỔ DỌC không dùng được (icon con thụt lề sẽ lệch trục
        // icon cha). Thu hết về một hàng icon; rê chuột bung panel là mở lại.
        open={isOpen && !collapsed}
        onOpenChange={() => setToggledSections((prev) => ({ ...prev, [section.id]: !isOpen }))}
      >
        <CollapsibleTrigger asChild>
          <Button
            variant="ghost"
            className={cn(
              'w-full justify-between gap-2 text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground',
              hasActiveItem && 'text-sidebar-primary'
            )}
            title={collapsed ? section.title : undefined}
          >
            <div className="flex min-w-0 items-center gap-2">
              <Icon className="h-4 w-4 shrink-0" />
              <span className={cn('truncate text-sm font-medium', fadeLabel)}>
                {section.title}
              </span>
            </div>
            <ChevronDown
              className={cn(
                'h-4 w-4 shrink-0 transition-transform',
                isOpen && !collapsed && 'rotate-180',
                fadeLabel
              )}
            />
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent className="space-y-1 pl-4 pt-1">
          {section.pages.map((item) => renderNavItem(item))}
        </CollapsibleContent>
      </Collapsible>
    );
  };

  const toggleLabel = pinned ? 'Thu gọn sidebar (Ctrl/⌘ + B)' : 'Ghim sidebar mở (Ctrl/⌘ + B)';

  return (
    <aside
      className={cn(
        'flex h-full flex-col overflow-hidden border-r border-sidebar-border bg-sidebar text-sidebar-foreground',
        className
      )}
      style={{
        width: collapsed ? SIDEBAR_RAIL_WIDTH : SIDEBAR_FULL_WIDTH,
        // Chỉ animate width/box-shadow/opacity — không đụng tới nội dung bên trong.
        transitionProperty: 'width, box-shadow',
        transitionDuration: `${durationMs}ms`,
        transitionTimingFunction: SIDEBAR_EASING,
        boxShadow: floating ? '0 20px 44px -18px rgba(6, 40, 28, 0.42)' : undefined,
      }}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
    >
      {/*
        Bọc trong khối RỘNG CỐ ĐỊNH 264px: khi aside co về rail, mọi thứ bên
        trong bị xén chứ KHÔNG bố trí lại → icon giữ nguyên toạ độ X tuyệt đối,
        chỉ phần chữ mờ dần. Đây là chi tiết quyết định cảm giác "mượt".
      */}
      <div
        className="flex h-full flex-col"
        style={{ width: SIDEBAR_FULL_WIDTH, ['--sb-fade' as string]: `${fadeMs}ms` }}
      >
        {/*
          Logo + nút ghim (thay cho thanh header trên cùng đã bỏ ở desktop).
          Không có `onToggle` (drawer mobile) thì cả ô logo là link về trang chủ
          và bỏ hẳn nút ghim — chỗ đó dành cho nút đóng của Sheet.
        */}
        <div className="flex h-[60px] flex-none items-center gap-2 border-b border-sidebar-border pl-5 pr-3">
          {onToggle ? (
            <button
              type="button"
              onClick={onToggle}
              aria-expanded={!collapsed}
              aria-label={toggleLabel}
              title={toggleLabel}
              className="grid h-8 w-8 flex-none place-items-center rounded-lg bg-primary text-white shadow-sm transition-opacity hover:opacity-90"
            >
              <PanelLeft className="h-[18px] w-[18px]" />
            </button>
          ) : (
            <Link
              to="/"
              aria-label="Về trang chủ"
              className="grid h-8 w-8 flex-none place-items-center rounded-lg bg-primary text-white shadow-sm"
            >
              <PanelLeft className="h-[18px] w-[18px]" />
            </Link>
          )}
          <Link
            to="/"
            aria-label="Về trang chủ"
            className={cn('flex min-w-0 flex-1 flex-col leading-tight', fadeLabel)}
            tabIndex={collapsed ? -1 : undefined}
          >
            <span className="truncate text-[15px] font-bold text-primary">CRM</span>
            <span className="-mt-0.5 truncate text-[10px] text-muted-foreground">
              Quản lý bất động sản
            </span>
          </Link>
          {onToggle && (
            <button
              type="button"
              onClick={onToggle}
              aria-pressed={pinned}
              aria-label={toggleLabel}
              title={toggleLabel}
              tabIndex={collapsed ? -1 : undefined}
              className={cn(
                'grid h-[30px] w-[30px] flex-none place-items-center rounded-md border border-sidebar-border transition-colors hover:bg-sidebar-accent hover:text-sidebar-primary',
                pinned ? 'bg-primary/10 text-primary' : 'text-muted-foreground',
                fadeLabel
              )}
            >
              {pinned ? (
                <PinOff className="h-[15px] w-[15px]" />
              ) : (
                <Pin className="h-[15px] w-[15px]" />
              )}
            </button>
          )}
        </div>

        <ScrollArea className="flex-1 px-3 py-4">
          {permsLoading || menu?.waiting ? (
            // Chưa biết quyền hoặc cách sắp xếp — hiện skeleton thay vì nháy toàn bộ menu rồi co lại.
            <div className="space-y-2 px-1">
              {Array.from({ length: 8 }).map((_, i) => (
                <Skeleton key={i} className="h-8 w-full" />
              ))}
            </div>
          ) : (
            <nav className="space-y-4">
              {visibleGroups.map((group) => (
                <div key={group.id} className="relative">
                  <p
                    className={cn(
                      'px-3 mb-1 text-xs font-semibold text-sidebar-foreground/50 uppercase tracking-wider truncate',
                      fadeLabel
                    )}
                  >
                    {group.label}
                  </p>
                  {group.id === 'cai-dat-he-thong' && !collapsed && <>
                    <button
                      type="button"
                      aria-label={search === null ? 'Tìm cài đặt' : 'Đóng tìm kiếm cài đặt'}
                      aria-expanded={search !== null}
                      className="absolute -top-2 right-1 grid size-8 place-items-center rounded-md text-sidebar-foreground/70 hover:bg-sidebar-accent"
                      onClick={() => setSearch(search === null ? '' : null)}
                    >
                      {search === null ? <Search className="size-4" /> : <X className="size-4" />}
                    </button>
                    {search !== null && <input type="search" autoFocus aria-label="Tìm cài đặt" placeholder="Tìm cài đặt…"
                      className="my-2 h-10 w-full rounded-md border bg-background px-3 text-base lg:text-sm"
                      value={search} onChange={event => setSearch(event.target.value)}
                      onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); setSearch(null); } }} />}
                  </>}
                  <div className="space-y-1">
                    {group.id === 'cai-dat-he-thong' && matches
                      ? matches.length ? matches.map(renderNavItem) : <p role="status" className="px-3 py-2 text-sm text-muted-foreground">Không tìm thấy cài đặt</p>
                      : group.entries.map((entry) =>
                      entry.kind === 'section' ? renderSection(entry) : renderNavItem(entry.page)
                    )}
                  </div>
                </div>
              ))}
            </nav>
          )}
        </ScrollArea>

        {/* Footer: liên kết phụ + chuông + tài khoản */}
        <div className="flex-none border-t border-sidebar-border py-2">
          {menu && !permsLoading && (
            <SidebarMenuArranger
              menu={menu}
              defaults={navigationGroups}
              initial={layout}
              canShow={canShow}
              initialOpen={openSectionIds}
              collapsed={collapsed}
              fadeLabel={fadeLabel}
            />
          )}
          <div className={cn('flex items-center gap-3 px-4 pb-1', fadeLabel)}>
            <Link
              to="/faq"
              tabIndex={collapsed ? -1 : undefined}
              className="flex items-center gap-1 text-xs text-sidebar-foreground/70 hover:text-sidebar-foreground"
            >
              <HelpCircle className="h-3 w-3" />
              FAQ
            </Link>
            <Link
              to="/changelog"
              tabIndex={collapsed ? -1 : undefined}
              className="flex items-center gap-1 text-xs text-sidebar-foreground/70 hover:text-sidebar-foreground"
            >
              <History className="h-3 w-3" />
              Lịch sử
            </Link>
            <Link
              to="/app-guide"
              tabIndex={collapsed ? -1 : undefined}
              className="flex items-center gap-1 text-xs text-sidebar-foreground/70 hover:text-sidebar-foreground"
            >
              <Smartphone className="h-3 w-3" />
              Hướng dẫn App
            </Link>
          </div>

          {/*
            Chuông nằm ở x=36 (trùng trục icon điều hướng) nên huy hiệu chưa đọc
            VẪN THẤY ĐƯỢC khi sidebar đang ở rail.
          */}
          {notificationSlot && <div className="px-4 pt-1.5">{notificationSlot}</div>}

          <div className="flex items-center gap-1 px-3">
            <Link
              to="/account/profile"
              tabIndex={collapsed ? -1 : undefined}
              className="flex min-w-0 flex-1 items-center gap-3 rounded-md px-2 py-1.5 transition-colors hover:bg-sidebar-accent"
              title={profile?.email || user?.email || 'Tài khoản của bạn'}
            >
              <Avatar className="h-8 w-8 flex-none ring-2 ring-primary/20">
                <AvatarImage src={profile?.avatar_url || undefined} />
                <AvatarFallback className="bg-primary text-xs font-semibold text-white">
                  {getUserInitials()}
                </AvatarFallback>
              </Avatar>
              <span className={cn('flex min-w-0 flex-col leading-tight', fadeLabel)}>
                <span className="truncate text-[13px] font-semibold">
                  {profile?.full_name || 'User'}
                </span>
                <span className="truncate text-[10px] text-muted-foreground">
                  {profile?.email || user?.email}
                </span>
              </span>
            </Link>
            <button
              type="button"
              onClick={() => logoutMutation.mutate()}
              disabled={logoutMutation.isPending}
              tabIndex={collapsed ? -1 : undefined}
              aria-label="Đăng xuất"
              title="Đăng xuất"
              className={cn(
                'grid h-8 w-8 flex-none place-items-center rounded-md text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive disabled:opacity-50',
                fadeLabel
              )}
            >
              <LogOut className="h-[17px] w-[17px]" />
            </button>
          </div>
        </div>
      </div>
    </aside>
  );
};

export default Sidebar;
