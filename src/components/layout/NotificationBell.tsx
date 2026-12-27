import { PushSetupNotice } from "@/components/notifications/PushSetupNotice";
import { QueryRegion } from '@/components/errors/QueryRegion';
import { LoadingState } from '@/components/loading/LoadingState';
import { useState } from 'react';
import { Bell, CheckCheck, Settings, Trash2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
  useRecentNotifications,
  useNotificationConnectionStatus,
  useUnreadNotificationsCount,
  useMarkAsRead,
  useMarkAllAsRead,
  useDeleteNotification,
  useDeleteAllRead,
  type Notification,
} from '@/hooks/useNotifications';
import { formatDistanceToNow } from 'date-fns';
import { vi } from 'date-fns/locale';
import { cn } from '@/lib/utils';
import { useNavigate } from 'react-router-dom';
import { dichThongBao } from '@/lib/notifications/notificationTarget';
import { useMyPermissions } from '@/hooks/useMyPermissions';
import { useOrganization } from '@/contexts/OrganizationContext';

/**
 * Chờ chốt công ty rồi mới hỏi thông báo. Hỏi sớm thì câu trả lời (chưa lọc công ty) bị bỏ ngay khi công ty về và phải
 * hỏi lại, tức mỗi lần mở app thừa hai lệnh. Trong lúc chờ vẫn hiện đúng nút chuông, chưa có số.
 */
const NotificationBell = () => {
  const { isLoading } = useOrganization();
  if (!isLoading) return <CompanyNotificationBell />;
  return (
    <Button variant="ghost" size="icon" className="relative" aria-label="Thông báo" aria-busy>
      <Bell className="h-5 w-5" />
    </Button>
  );
};

const CompanyNotificationBell = () => {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  // Allow-list URL cần quyền của người bấm (route bị chặn → hạ về /my-day).
  const { data: perms } = useMyPermissions();

  // Queries
  const recentQuery = useRecentNotifications(10);
  const { data: notifications = [], isLoading } = recentQuery;
  const connection = useNotificationConnectionStatus();
  const countQuery = useUnreadNotificationsCount();
  const { data: unreadCount = 0 } = countQuery;

  // Mutations
  const markAsReadMutation = useMarkAsRead();
  const markAllAsReadMutation = useMarkAllAsRead();
  const deleteNotificationMutation = useDeleteNotification();
  const deleteAllReadMutation = useDeleteAllRead();

  const handleNotificationClick = (notification: Notification) => {
    // Chưa đọc = PENDING (cùng định nghĩa với số đếm và Hermes).
    if (notification.status === 'PENDING') {
      markAsReadMutation.mutate(notification.id);
    }

    // metadata.url trước, rồi mới tới đường suy từ invoice_id/contract_id — CẢ HAI
    // đều qua allow-list + kiểm quyền (dichThongBao). Nhánh issue_id đã bị XOÁ: route
    // /issues/:id KHÔNG tồn tại, bấm vào chỉ đóng dropdown như app đơ.
    const url = dichThongBao(notification, perms);
    if (url) {
      navigate(url);
      setOpen(false);
    }
  };

  const handleMarkAllAsRead = () => {
    markAllAsReadMutation.mutate();
  };

  const handleDeleteAllRead = () => {
    deleteAllReadMutation.mutate();
  };

  const handleDeleteNotification = (
    e: React.MouseEvent,
    notificationId: string
  ) => {
    e.stopPropagation();
    deleteNotificationMutation.mutate(notificationId);
  };

  const getNotificationIcon = (type: Notification['type']) => {
    switch (type) {
      case 'ACTION_REQUIRED':
        return '🛎️';
      case 'APPROVAL_RESULT':
        return '✅';
      case 'NEW_INVOICE':
        return '📄';
      case 'PAYMENT_REMINDER':
        return '⏰';
      case 'OVERDUE_INVOICE':
        return '⚠️';
      case 'CONTRACT_EXPIRING':
        return '📅';
      case 'ISSUE_RESOLVED':
        return '✅';
      case 'GENERAL_ANNOUNCEMENT':
        return '📢';
      case 'DEPOSIT_SHORTFALL':
        return '⚠️';
      case 'SALARY_BONUS':
        return '🎉';
      default:
        return '🔔';
    }
  };

  const getNotificationColor = (type: Notification['type']) => {
    switch (type) {
      // Amber = "còn việc phải làm", khớp badge Chờ duyệt của phiếu thu chi.
      case 'ACTION_REQUIRED':
        return 'text-amber-600';
      case 'APPROVAL_RESULT':
        return 'text-emerald-600';
      case 'NEW_INVOICE':
        return 'text-blue-600';
      case 'PAYMENT_REMINDER':
        return 'text-orange-600';
      case 'OVERDUE_INVOICE':
        return 'text-red-600';
      case 'CONTRACT_EXPIRING':
        return 'text-purple-600';
      case 'ISSUE_RESOLVED':
        return 'text-green-600';
      case 'GENERAL_ANNOUNCEMENT':
        return 'text-gray-600';
      case 'DEPOSIT_SHORTFALL':
        return 'text-amber-700';
      case 'SALARY_BONUS':
        return 'text-emerald-600';
      default:
        return 'text-gray-600';
    }
  };

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className="relative" aria-label={countQuery.isError ? "Thông báo: chưa tải được số chưa đọc" : "Thông báo"}>
          {countQuery.isError && <span className="absolute -right-1 -top-1 text-destructive" aria-hidden>!</span>}
          <Bell className="h-5 w-5" />
          {unreadCount > 0 && (
            <Badge
              variant="destructive"
              className="absolute -top-1 -right-1 h-5 min-w-[20px] rounded-full p-0 flex items-center justify-center text-xs"
            >
              {unreadCount > 99 ? '99+' : unreadCount}
            </Badge>
          )}
        </Button>
      </DropdownMenuTrigger>

      <DropdownMenuContent align="end" className="w-[380px]">
        {/* Header */}
        <DropdownMenuLabel className="flex items-center justify-between">
          <span className="font-semibold">Thông báo</span>
          <div className="flex items-center gap-1">
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7"
              aria-label="Cài đặt thông báo"
              title="Cài đặt thông báo"
              onClick={() => {
                navigate('/account/notifications');
                setOpen(false);
              }}
            >
              <Settings className="h-4 w-4" />
            </Button>
            {unreadCount > 0 && (
              <Button
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs"
                onClick={handleMarkAllAsRead}
                disabled={markAllAsReadMutation.isPending}
              >
                <CheckCheck className="h-3 w-3 mr-1" />
                Đánh dấu đã đọc
              </Button>
            )}
            {notifications.some((n) => n.status === 'READ') && (
              <Button
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs text-red-600 hover:text-red-700"
                onClick={handleDeleteAllRead}
                disabled={deleteAllReadMutation.isPending}
              >
                <Trash2 className="h-3 w-3 mr-1" />
                Xóa đã đọc
              </Button>
            )}
          </div>
        </DropdownMenuLabel>
        <PushSetupNotice menu />

        <DropdownMenuSeparator />

        {connection === 'interrupted' && <p role="status" className="px-3 py-2 text-xs text-amber-700">Kết nối cập nhật thông báo đang gián đoạn. Dùng Tải lại để xem thông báo mới.</p>}
        <Button type="button" variant="ghost" size="sm" onClick={() => { void recentQuery.refetch(); void countQuery.refetch(); }}>Tải lại thông báo</Button>
        {/* Notifications List */}
        <QueryRegion label="thông báo" queries={[recentQuery, countQuery]} skeleton="list" rows={4}>
        <ScrollArea className="h-[400px]">
          {isLoading ? (
            <LoadingState label="thông báo" variant="list" rows={4} className="p-2" />
          ) : notifications.length === 0 ? (
            <div className="p-8 text-center">
              <Bell className="h-12 w-12 mx-auto mb-3 text-muted-foreground/50" />
              <p className="text-sm text-muted-foreground">
                Chưa có thông báo nào
              </p>
            </div>
          ) : (
            <div className="space-y-1 p-1">
              {notifications.map((notification) => (
                <DropdownMenuItem
                  key={notification.id}
                  className={cn(
                    'cursor-pointer p-3 flex-col items-start gap-2',
                    notification.status === 'PENDING'
                      ? 'bg-blue-50/50'
                      : 'bg-white'
                  )}
                  onClick={() => handleNotificationClick(notification)}
                >
                  <div className="flex items-start gap-3 w-full">
                    {/* Icon */}
                    <div className="flex-shrink-0 text-2xl">
                      {getNotificationIcon(notification.type)}
                    </div>

                    {/* Content */}
                    <div className="flex-1 min-w-0">
                      {/* Subject */}
                      {notification.subject && (
                        <p
                          className={cn(
                            'text-sm font-medium mb-1',
                            getNotificationColor(notification.type)
                          )}
                        >
                          {notification.subject}
                        </p>
                      )}

                      {/* Content */}
                      <p className={cn("text-sm text-gray-700", notification.metadata?.merged === true
                        ? "whitespace-pre-wrap break-words" : "line-clamp-2")}>
                        {notification.content}
                      </p>

                      {/* Time */}
                      <p className="text-xs text-muted-foreground mt-1">
                        {formatDistanceToNow(new Date(notification.created_at), {
                          addSuffix: true,
                          locale: vi,
                        })}
                      </p>
                    </div>

                    {/* Actions */}
                    <div className="flex-shrink-0 flex items-center gap-1">
                      {notification.status === 'PENDING' && (
                        <div className="h-2 w-2 rounded-full bg-blue-600" />
                      )}
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-6 w-6 text-gray-400 hover:text-red-600"
                        onClick={(e) =>
                          handleDeleteNotification(e, notification.id)
                        }
                      >
                        <X className="h-3 w-3" />
                      </Button>
                    </div>
                  </div>
                </DropdownMenuItem>
              ))}
            </div>
          )}
        </ScrollArea>
        </QueryRegion>

        {/* Footer */}
        {notifications.length > 0 && (
          <>
            <DropdownMenuSeparator />
            <div className="p-2">
              <Button
                variant="ghost"
                className="w-full text-xs text-primary hover:text-primary"
                onClick={() => {
                  navigate('/notifications');
                  setOpen(false);
                }}
              >
                Xem tất cả thông báo
              </Button>
            </div>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

export default NotificationBell;
