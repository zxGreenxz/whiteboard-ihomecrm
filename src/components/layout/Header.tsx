import { useAuth, useLogout } from '@/hooks/useAuth';
import { useProfile } from '@/hooks/useProfile';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Building2, Home, User, Bell, LogOut, Menu } from 'lucide-react';
import { Link, useLocation } from 'react-router-dom';
import { routeLabels } from './routeLabels';
import NotificationBell from './NotificationBell';

interface HeaderProps {
  pageTitle?: string;
  menuOpen?: boolean;
  onMenuClick?: () => void;
  /** false khi bố cục đã dựng chuông ở sidebar (desktop) — mỗi trang chỉ một chuông. */
  showNotifications?: boolean;
}

const Header = ({ pageTitle, menuOpen, onMenuClick, showNotifications = true }: HeaderProps) => {
  const { data: user } = useAuth();
  const { data: profile } = useProfile();
  const logoutMutation = useLogout();
  const { pathname } = useLocation();
  const title = pageTitle || routeLabels[pathname] || 'iHomeCRM';

  const handleLogout = () => {
    logoutMutation.mutate();
  };

  // Get user initials for avatar fallback
  const getUserInitials = () => {
    if (profile?.full_name) {
      const names = profile.full_name.split(' ');
      if (names.length >= 2) {
        return `${names[0][0]}${names[names.length - 1][0]}`.toUpperCase();
      }
      return profile.full_name.substring(0, 2).toUpperCase();
    }
    return user?.email?.substring(0, 2).toUpperCase() || 'U';
  };

  return (
    <header className="crm-mobile-bar w-full border-b bg-white shadow-sm">
      <div className="flex h-16 items-center px-2 gap-1 md:px-4 md:gap-4">
        {/* Mobile Menu Button */}
        <Button
          variant="ghost"
          size="icon"
          className="shrink-0 lg:hidden"
          aria-label="Mở menu"
          aria-expanded={menuOpen}
          onClick={onMenuClick}
        >
          <Menu className="h-5 w-5" />
        </Button>

        {/* Logo — bấm để về trang chủ (trên mobile là Home launcher). */}
        <Link to="/" className="flex items-center gap-2 font-semibold" aria-label="Về trang chủ">
          <Home className="h-10 w-10 p-2.5 text-primary md:hidden" />
          <div className="h-9 w-9 rounded-lg bg-primary hidden md:flex items-center justify-center shadow-sm">
            <Building2 className="h-5 w-5 text-white" />
          </div>
          <div className="hidden md:flex md:flex-col">
            <span className="text-lg font-bold text-primary">CRM</span>
            <span className="text-[10px] text-muted-foreground -mt-1">Quản lý bất động sản</span>
          </div>
        </Link>

        <div className="min-w-0 flex-1">
          <span className="line-clamp-2 text-center text-base font-bold leading-tight md:hidden">{title}</span>
        </div>

        {/* Right Section */}
        <div className="flex items-center md:gap-2">
          {/* Notifications */}
          {showNotifications && <NotificationBell />}

          {/* User Menu */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" aria-label="Menu tài khoản" className="relative h-10 gap-2 px-1 md:px-2 hover:bg-accent">
                <Avatar className="h-8 w-8 ring-2 ring-primary/20">
                  <AvatarImage src={profile?.avatar_url || undefined} />
                  <AvatarFallback className="bg-primary text-white text-xs font-semibold">
                    {getUserInitials()}
                  </AvatarFallback>
                </Avatar>
                <div className="hidden md:flex md:flex-col md:items-start md:text-left">
                  <span className="text-sm font-medium">
                    {profile?.full_name || 'User'}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {profile?.email || user?.email}
                  </span>
                </div>
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent className="w-56" align="end">
              <DropdownMenuLabel>
                <div className="flex flex-col space-y-1">
                  <p className="text-sm font-medium leading-none">
                    {profile?.full_name || 'User'}
                  </p>
                  <p className="text-xs leading-none text-muted-foreground">
                    {profile?.email || user?.email}
                  </p>
                </div>
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuItem asChild>
                <Link to="/account/profile" className="min-h-11"><User className="mr-2 h-4 w-4" />Tài khoản</Link>
              </DropdownMenuItem>
              <DropdownMenuItem asChild>
                <Link to="/account/notifications" className="min-h-11"><Bell className="mr-2 h-4 w-4" />Cài đặt thông báo</Link>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                className="text-red-600 focus:text-red-600"
                onClick={handleLogout}
                disabled={logoutMutation.isPending}
              >
                <LogOut className="mr-2 h-4 w-4" />
                <span>{logoutMutation.isPending ? 'Đang đăng xuất...' : 'Đăng xuất'}</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
    </header>
  );
};

export default Header;
