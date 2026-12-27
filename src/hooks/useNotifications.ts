import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from './useAuth';
import { useOrganization } from '@/contexts/OrganizationContext';
import { subscribeResilient } from '@/lib/realtime/subscribeResilient';
import { useRealtimeHealth, type RealtimeLinkState } from '@/lib/realtime/channelHealth';
import { khiDuocXem } from '@/lib/realtime/tabNghi';
import { suKienCanLamMoi, taoBoGomThongBao, type NotificationChangePayload } from '@/lib/notifications/realtimeSignal';
import { createBankPageRefresh, incomingOrg } from '@/lib/notifications/bankIncoming';
import { createCameraBellRelay } from '@/lib/notifications/cameraBell';

// Mọi dòng notifications đều mang organization_id (trigger autofill_org_strict
// fail-closed từ 15/09/2026, đo 0 dòng NULL) ⇒ đã chốt công ty thì MỌI thông báo —
// kể cả thông báo thường — chỉ hiện của công ty đó. Trước đây chỉ LIFECYCLE bị lọc
// nên người thuộc hai công ty thấy cả thông báo thường của công ty kia.
// Chưa chốt (null) giữ hành vi cũ: ẩn LIFECYCLE (link phụ thuộc công ty), dòng
// không có event phải qua được ngữ nghĩa NULL của SQL.
// hermes-parity:begin w2c-notifications — Hermes chép vùng này (public.notifications_inbox_v1: phạm vi công ty)
export function inboxScope(organizationId: string | null): string {
  return organizationId
    ? `organization_id.eq.${organizationId}`
    : 'metadata->>event.neq.LIFECYCLE,metadata->>event.is.null';
}
// hermes-parity:end w2c-notifications

// Types
export type NotificationType =
  | 'NEW_INVOICE'
  | 'PAYMENT_REMINDER'
  | 'OVERDUE_INVOICE'
  | 'CONTRACT_EXPIRING'
  | 'ISSUE_RESOLVED'
  | 'GENERAL_ANNOUNCEMENT'
  | 'DEPOSIT_SHORTFALL'
  | 'SALARY_BONUS'
  // Hai họ mới của bộ 5 sự kiện (E1…E5). Enum Postgres được bổ sung bằng migration
  // ALTER TYPE riêng; union TS đi trước nên UI đã có nhãn/màu sẵn khi dòng đầu tiên về.
  | 'ACTION_REQUIRED'
  | 'APPROVAL_RESULT'
  | 'CUSTOM';

export type NotificationChannel =
  | 'IN_APP'
  | 'EMAIL'
  | 'SMS'
  | 'ZALO'
  | 'PUSH';

export type NotificationStatus =
  | 'PENDING'
  | 'SENT'
  | 'FAILED'
  | 'CANCELLED'
  | 'READ';

export interface Notification {
  id: string;
  user_id: string;
  type: NotificationType;
  channel: NotificationChannel;
  recipient_tenant_ids?: string[];
  recipient_emails?: string[];
  recipient_phones?: string[];
  subject?: string;
  content: string;
  invoice_id?: string;
  contract_id?: string;
  issue_id?: string;
  job_id?: string | null;
  organization_id?: string | null;
  metadata?: Record<string, unknown> | null;
  scheduled_at?: string;
  sent_at?: string;
  status: NotificationStatus;
  error_message?: string;
  created_at: string;
}

export interface CreateNotificationInput {
  type: NotificationType;
  channel: NotificationChannel;
  recipient_tenant_ids?: string[];
  recipient_emails?: string[];
  recipient_phones?: string[];
  subject?: string;
  content: string;
  invoice_id?: string;
  contract_id?: string;
  issue_id?: string;
  scheduled_at?: string;
}

// Chỉ tải mã thao tác hộp thư cùng các trang sử dụng, giữ kênh Realtime ở đầu ứng dụng.
export {
  dongThongBaoHeDieuHanh, useMarkAsRead, useMarkAllAsRead, useCreateNotification,
  useDeleteNotification, useDeleteAllRead,
} from './useNotificationActions';

/**
 * Hook to fetch all notifications for the current user
 */
export function useNotifications() {
  const { data: user } = useAuth();
  const { selectedOrganizationId } = useOrganization();

  return useQuery({
    queryKey: ['notifications', user?.id, selectedOrganizationId],
    queryFn: async () => {
      if (!user?.id) throw new Error('User not authenticated');

      // hermes-parity:begin w2c-notifications — Hermes chép vùng này (public.notifications_inbox_v1)
      const { data, error } = await supabase
        .from('notifications')
        .select('*')
        // Lọc user_id tường minh: RLS đã ép own-row từ 29/07/2026, đây là lớp bảo hiểm
        // + tránh quét thừa. Xem migration 20260729130000_notifications_rls_own_row.sql.
        .eq('user_id', user.id)
        .eq('channel', 'IN_APP')
        // CANCELLED = việc đã xong (hoá đơn đã thu, bàn giao đã xác nhận…): server tự
        // đóng dòng nhắc thay vì xoá, để sự kiện UPDATE vẫn tới chuông. Ẩn khỏi hộp thư.
        .neq('status', 'CANCELLED')
        .or(inboxScope(selectedOrganizationId))
        .order('created_at', { ascending: false })
        // Cap an toàn: trang thông báo không cần kéo toàn bộ lịch sử.
        .limit(200);
      // hermes-parity:end w2c-notifications

      if (error) throw error;
      return data as Notification[];
    },
    enabled: !!user?.id,
    staleTime: 1000 * 30, // 30 seconds - refresh frequently for real-time feel
  });
}

/**
 * Hook to fetch unread notifications count
 */
export function useUnreadNotificationsCount() {
  const { data: user } = useAuth();
  const { selectedOrganizationId } = useOrganization();

  return useQuery({
    queryKey: ['notifications', 'unread-count', user?.id, selectedOrganizationId],
    queryFn: async () => {
      if (!user?.id) throw new Error('User not authenticated');

      // Dùng PENDING làm cờ chưa đọc. Hôm nay bảng chỉ có PENDING/READ nên tương đương
      // `!= READ`; nếu sau này có dòng SENT/FAILED thì phải xem lại (đã ghi trong plan).
      // hermes-parity:begin w2c-notifications — Hermes chép vùng này (public.notifications_inbox_v1: chưa đọc = PENDING)
      const { count, error } = await supabase
        .from('notifications')
        .select('*', { count: 'exact', head: true })
        .eq('user_id', user.id)
        .eq('channel', 'IN_APP')
        .or(inboxScope(selectedOrganizationId))
        .eq('status', 'PENDING');
      // hermes-parity:end w2c-notifications

      if (error) throw error;
      return count || 0;
    },
    enabled: !!user?.id,
    staleTime: 1000 * 30, // 30 seconds
    // Toàn app tắt refetchOnWindowFocus có chủ ý (QueryProvider). Riêng số chưa đọc
    // + danh sách thả xuống thì rẻ (head count + 10 dòng) và là thứ người dùng nhìn
    // đầu tiên khi quay lại tab: bù cho sự kiện realtime đã lỡ lúc tab ngủ.
    refetchOnWindowFocus: true,
  });
}

/**
 * Hook to fetch recent unread notifications (for dropdown)
 */
export function useRecentNotifications(limit: number = 5) {
  const { data: user } = useAuth();
  const { selectedOrganizationId } = useOrganization();

  return useQuery({
    queryKey: ['notifications', 'recent', user?.id, limit, selectedOrganizationId],
    queryFn: async () => {
      if (!user?.id) throw new Error('User not authenticated');

      const { data, error } = await supabase
        .from('notifications')
        .select('*')
        .eq('user_id', user.id)
        .eq('channel', 'IN_APP')
        // Cùng tập với hộp thư (vùng parity ở trên): việc đã xong thì không hiện.
        .neq('status', 'CANCELLED')
        .or(inboxScope(selectedOrganizationId))
        .order('created_at', { ascending: false })
        .limit(limit);

      if (error) throw error;
      return data as Notification[];
    },
    enabled: !!user?.id,
    staleTime: 1000 * 30,
    refetchOnWindowFocus: true,
  });
}

/**
 * Realtime chuông thông báo — KÊNH RIÊNG, cố ý KHÔNG nhét vào hub
 * `useRealtimeDataSync.ts`. Bốn lý do (§E.1):
 *
 *  1. Hub không có chỗ khai `filter`: `SyncEntry` chỉ có `table/keys/domain` và nó
 *     subscribe `{event:'*', schema, table}`. Không filter ⇒ MỖI thông báo của bất kỳ
 *     ai cũng đánh thức toàn bộ máy đang mở app và bắt họ refetch 200 dòng.
 *  2. Một lệnh invalidate `['notifications']` đã phủ cả 3 query key của file này
 *     (chúng dùng chung prefix), không cần bảng ánh xạ của hub.
 *  3. Debounce 800 ms của hub trì hoãn chuông một cách vô ích.
 *  4. `SyncTable` là union ĐÓNG — thêm 1 ca đặc thù vào đó là sửa cấu trúc dùng chung.
 *
 * An toàn dữ liệu: Realtime áp RLS của người đăng ký, và từ 20260729130000 policy
 * `notifications` đã là own-row, nên filter `user_id=eq.<uid>` chỉ là lớp thứ hai.
 *
 * Nghe '*' (21/10/2026, C1): đọc/xoá ở THIẾT BỊ KHÁC và mọi UPDATE phía server
 * (dòng gộp E1 đổi số, LIFECYCLE, v5 tự đánh dấu đọc, nhắc bị huỷ khi việc xong)
 * đều phải tới chuông. Bản cũ chỉ nghe INSERT với lập luận "đọc/xoá là do chính
 * máy này gây ra" — sai khi có hai thiết bị, sai với mọi UPDATE từ server.
 * Sự kiện vẫn chỉ là TÍN HIỆU: lọc bằng `suKienCanLamMoi` (bỏ UPDATE cột push_*
 * của hàng đợi drain) rồi gom 300 ms / trần 1 s (`taoBoGomThongBao`), sau đó mới
 * invalidate — xem realtimeSignal.ts vì sao không gom thì markAll là bão refetch.
 * DELETE tới được qua filter user_id vì bảng để REPLICA IDENTITY FULL (gói B2).
 *
 * Tab ẩn (23/12/2026) chỉ giữ một lượt làm tươi, hiện lại mới chạy. Kênh này KHÔNG phải
 * đường báo ra màn hình khoá: thông báo hệ thống do Web Push + service worker hiện, kể
 * cả khi tab đã ngắt kênh (tabNghi.ts), nên không cần giữ riêng kênh cho tab ẩn.
 *
 * Vòng đời kênh (bắt kịp sau rớt/ngủ máy, dựng lại khi server đóng, trạng thái cho
 * dải cảnh báo) do `subscribeResilient` lo — id 'notif' trong store channelHealth.
 */
export const NOTIF_CHANNEL_ID = 'notif';

/**
 * Trạng thái kênh chuông cho popover. MỘT nguồn: store channelHealth (id 'notif')
 * — store riêng cũ đã bỏ để dải cảnh báo layout và chuông không bao giờ lệch nhau.
 * Chưa có kênh (chưa đăng nhập / vừa dọn) ⇒ 'connecting'.
 */
export function useNotificationConnectionStatus(): RealtimeLinkState {
  return useRealtimeHealth().channels[NOTIF_CHANNEL_ID] ?? 'connecting';
}

export function useNotificationsRealtime() {
  const queryClient = useQueryClient();
  const { data: user } = useAuth();
  const uid = user?.id ?? null;

  useEffect(() => {
    if (!uid) return;
    const bankOrgs = new Set<string>();
    const bankPages = createBankPageRefresh(queryClient, uid);
    const cameraBells = createCameraBellRelay(queryClient, uid);
    let stopped = false;
    const lamMoi = (resync = false) => {
      // Nếu lượt đọc đầu đang bay, invalidateQueries sẽ dùng lại chính lượt đó.
      // Đọc bù sau khi nó xong để không bỏ qua tin ngay lúc đăng nhập.
      const firstReads = queryClient.getQueryCache().findAll({ queryKey: ['notifications'], type: 'active' })
        .filter(q => q.state.data === undefined && q.state.fetchStatus === 'fetching' && q.promise);
      for (const q of firstReads) {
        void q.promise?.then(() => {
          if (!stopped && q.isActive() && queryClient.getQueryCache().get(q.queryHash) === q)
            return queryClient.invalidateQueries({ queryKey: q.queryKey, exact: true }, { cancelRefetch: false });
        }, () => undefined);
      }
      void queryClient.invalidateQueries({ queryKey: ['notifications'] });
      cameraBells.flush(resync);
      if (resync || bankOrgs.size) bankPages.refresh(resync ? undefined : bankOrgs);
      bankOrgs.clear();
    };
    /** Lượt làm tươi đang bị giữ vì tab chưa được xem; gọi để huỷ. */
    let boGiu: (() => void) | null = null;
    const boGom = taoBoGomThongBao(() => {
      boGiu ??= khiDuocXem(() => {
        boGiu = null;
        lamMoi();
      });
    });
    const boViecCho = () => {
      boGom.huy();
      cameraBells.clear();
      bankOrgs.clear();
      boGiu?.();
      boGiu = null;
    };

    const stop = subscribeResilient({
      id: NOTIF_CHANNEL_ID,
      topic: `notif-${uid}`,
      resyncOnFirstReady: true,
      bind: (channel) =>
        channel.on(
          'postgres_changes',
          {
            event: '*',
            schema: 'public',
            table: 'notifications',
            filter: `user_id=eq.${uid}`,
          },
          (payload: NotificationChangePayload) => {
            const org = incomingOrg(payload, uid);
            cameraBells.record(payload);
            if (org) bankOrgs.add(org);
            if (org || suKienCanLamMoi(payload)) boGom.day();
          },
        ),
      // Sau gián đoạn/ngủ máy: làm tươi NGAY, không chờ gom — đây là lần bù duy nhất.
      onResync: () => {
        boViecCho();
        lamMoi(true);
      },
    });

    return () => {
      stopped = true;
      boViecCho();
      bankPages.stop();
      stop();
    };
  }, [uid, queryClient]);
}

/**
 * Bọc hook trên thành component rỗng để mount cạnh `<RealtimeDataSync />` trong
 * `src/App.tsx` (cùng khuôn với hub). Đặt TRONG QueryClientProvider.
 */
export function NotificationsRealtime(): null {
  useNotificationsRealtime();
  return null;
}

/**
 * Helper function to create notification content based on type
 */
export function getNotificationContent(
  type: NotificationType,
  data: {
    tenantName?: string;
    amount?: number;
    invoiceNumber?: string;
    contractNumber?: string;
    dueDate?: string;
    daysLeft?: number;
    roomName?: string;
    issueTitle?: string;
  }
): { subject: string; content: string } {
  switch (type) {
    case 'NEW_INVOICE':
      return {
        subject: 'Hóa đơn mới',
        content: `Hóa đơn ${data.invoiceNumber} đã được tạo cho ${data.tenantName}. Số tiền: ${data.amount?.toLocaleString('vi-VN')}đ. Hạn thanh toán: ${data.dueDate}.`,
      };
    case 'PAYMENT_REMINDER':
      return {
        subject: 'Nhắc nhở thanh toán',
        content: `Hóa đơn ${data.invoiceNumber} sẽ đến hạn vào ${data.dueDate}. Vui lòng thanh toán ${data.amount?.toLocaleString('vi-VN')}đ.`,
      };
    case 'OVERDUE_INVOICE':
      return {
        subject: 'Hóa đơn quá hạn',
        content: `Hóa đơn ${data.invoiceNumber} đã quá hạn thanh toán. Vui lòng liên hệ với ${data.tenantName} để thu hồi nợ.`,
      };
    case 'CONTRACT_EXPIRING':
      return {
        subject: 'Hợp đồng sắp hết hạn',
        content: `Hợp đồng ${data.contractNumber} của ${data.tenantName} (căn hộ ${data.roomName}) sẽ hết hạn trong ${data.daysLeft} ngày. Vui lòng liên hệ để gia hạn.`,
      };
    case 'ISSUE_RESOLVED':
      return {
        subject: 'Công việc đã được giải quyết',
        content: `Công việc "${data.issueTitle}" tại căn hộ ${data.roomName} đã được giải quyết thành công.`,
      };
    case 'GENERAL_ANNOUNCEMENT':
      return {
        subject: 'Thông báo chung',
        content: 'Thông báo mới từ quản lý.',
      };
    default:
      return {
        subject: 'Thông báo',
        content: '',
      };
  }
}
